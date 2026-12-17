import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { canUserAccessDocument } from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import { formatVectorLiteral, query } from "@/lib/db";
import {
  analyzePageImageWithVision,
  EMBEDDING_MODEL,
  embedTexts,
  GeminiRateLimitError,
} from "@/lib/gemini";
import { chunkPageContent } from "@/lib/pdf-heuristics";
import { checkRateLimit } from "@/lib/rate-limit";

export const maxDuration = 60;

const visionBodySchema = z.object({
  imageDataUrl: z.string().startsWith("data:image/").max(4_500_000),
  question: z.string().trim().max(500).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; page: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id: documentId, page: pageParam } = await context.params;
  const pageNumber = Number.parseInt(pageParam, 10);

  if (!Number.isFinite(pageNumber) || pageNumber < 1 || pageNumber > 5000) {
    return NextResponse.json({ error: "Invalid page number." }, { status: 400 });
  }

  if (!(await canUserAccessDocument(auth.user, auth.orgOwnerId, documentId))) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const rl = checkRateLimit(`vision-page:${auth.user.id}`, 40, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Vision analysis rate limit reached. Please wait briefly." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const parsed = visionBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Valid rendered page image is required." }, { status: 400 });
    }

    const docRes = await query<{
      id: string;
      bank_id: string;
      bank_name: string;
      title: string;
      edition: string;
    }>(
      `SELECT d.id, d.bank_id, b.name AS bank_name, d.title, d.edition
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE d.id = $1 AND d.user_id = $2`,
      [documentId, auth.orgOwnerId]
    );

    if (docRes.rows.length === 0) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    const doc = docRes.rows[0];

    const pageRes = await query<{
      extracted_text: string;
      section_title: string | null;
      page_label: string | null;
      has_garbled_text: boolean;
    }>(
      `SELECT extracted_text, section_title, page_label, has_garbled_text
       FROM botbuddy_document_pages
       WHERE document_id = $1 AND page_number = $2 AND user_id = $3`,
      [doc.id, pageNumber, auth.orgOwnerId]
    );

    const existing = pageRes.rows[0];
    const vision = await analyzePageImageWithVision({
      imageDataUrl: parsed.data.imageDataUrl,
      bankName: doc.bank_name,
      documentTitle: doc.title,
      pageNumber,
      rawTextHint: existing?.extracted_text,
      specificQuestion: parsed.data.question,
    });

    const sectionTitle = existing?.section_title || vision.detectedSection || null;
    const pageLabel = existing?.page_label || null;
    const visionSummary = [
      vision.summary,
      vision.materialsAndSpecs.length > 0
        ? `Key Materials / Specifications: ${vision.materialsAndSpecs.join("; ")}`
        : "",
      vision.hasUnreadableDetails
        ? "Note: Some fine labels or dimensions on this page were too small to read reliably."
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const combinedText = [
      visionSummary ? `Visual Overview:\n${visionSummary}` : "",
      vision.extractedText ? `Vision/OCR Extracted Content:\n${vision.extractedText}` : "",
      existing?.extracted_text && !existing.has_garbled_text ? existing.extracted_text : "",
    ]
      .filter(Boolean)
      .join("\n\n")
      .trim();

    const canPersistToSharedDb = auth.isSuperAdmin;

    // Branch users receive live read-only Vision inspection without modifying approved DB records
    if (!canPersistToSharedDb) {
      return NextResponse.json({
        ok: true,
        readOnly: true,
        pageNumber,
        sectionTitle,
        visionSummary,
        extractedText: vision.extractedText,
        materialsAndSpecs: vision.materialsAndSpecs,
        hasUnreadableDetails: vision.hasUnreadableDetails,
      });
    }

    await query(
      `INSERT INTO botbuddy_document_pages (
        user_id, bank_id, document_id, page_number, page_label, section_title,
        extracted_text, ocr_text, vision_summary, extraction_method,
        has_visual_content, char_count
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'vision', TRUE, $10)
      ON CONFLICT (document_id, page_number) DO UPDATE SET
        section_title = COALESCE(EXCLUDED.section_title, botbuddy_document_pages.section_title),
        ocr_text = EXCLUDED.ocr_text,
        vision_summary = EXCLUDED.vision_summary,
        extraction_method = 'vision',
        has_visual_content = TRUE,
        char_count = EXCLUDED.char_count,
        updated_at = NOW()`,
      [
        auth.orgOwnerId,
        doc.bank_id,
        doc.id,
        pageNumber,
        pageLabel,
        sectionTitle,
        existing?.extracted_text || "",
        vision.extractedText,
        visionSummary,
        combinedText.length,
      ]
    );

    // Refresh chunks + embeddings for this page so future RAG queries immediately use Vision OCR!
    await query(
      "DELETE FROM botbuddy_document_chunks WHERE document_id = $1 AND page_number = $2 AND user_id = $3",
      [doc.id, pageNumber, auth.orgOwnerId]
    );

    const chunks = chunkPageContent({
      text: combinedText,
      pageNumber,
      sectionTitle,
      pageLabel,
    });

    if (chunks.length > 0) {
      const inputs = chunks.map(
        (ch) => `Bank: ${doc.bank_name} | Document: ${doc.title} (${doc.edition})\n${ch.content}`
      );
      const vectors = await embedTexts(inputs, "RETRIEVAL_DOCUMENT");

      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        const contentHash = crypto.createHash("sha256").update(inputs[i]).digest("hex");
        const chunkIns = await query<{ id: string }>(
          `INSERT INTO botbuddy_document_chunks (
            user_id, bank_id, document_id, page_number, chunk_index,
            section_title, content, content_hash, token_count
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          RETURNING id`,
          [
            auth.orgOwnerId,
            doc.bank_id,
            doc.id,
            pageNumber,
            ch.chunkIndex,
            ch.sectionTitle,
            ch.content,
            contentHash,
            ch.tokenEstimate,
          ]
        );
        await query(
          `INSERT INTO botbuddy_document_embeddings (
            user_id, bank_id, document_id, chunk_id, model, embedding
          )
          VALUES ($1, $2, $3, $4, $5, $6::vector)`,
          [
            auth.orgOwnerId,
            doc.bank_id,
            doc.id,
            chunkIns.rows[0].id,
            EMBEDDING_MODEL,
            formatVectorLiteral(vectors[i]),
          ]
        );
      }
    }

    await query(
      `UPDATE botbuddy_documents
       SET ocr_pages_count = (
             SELECT count(*) FROM botbuddy_document_pages
             WHERE document_id = $1 AND extraction_method IN ('ocr', 'vision', 'hybrid')
           ),
           chunk_count = (SELECT count(*) FROM botbuddy_document_chunks WHERE document_id = $1),
           updated_at = NOW()
       WHERE id = $1`,
      [doc.id]
    );

    return NextResponse.json({
      ok: true,
      pageNumber,
      sectionTitle,
      visionSummary,
      extractedText: vision.extractedText,
      materialsAndSpecs: vision.materialsAndSpecs,
      hasUnreadableDetails: vision.hasUnreadableDetails,
    });
  } catch (err) {
    if (err instanceof GeminiRateLimitError) {
      return NextResponse.json(
        { error: err.message, retryAfterSeconds: err.retryAfterSeconds },
        {
          status: 429,
          headers: { "Retry-After": String(err.retryAfterSeconds) },
        }
      );
    }
    console.error("On-demand Vision OCR error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Vision AI page inspection failed." }, { status: 500 });
  }
}
