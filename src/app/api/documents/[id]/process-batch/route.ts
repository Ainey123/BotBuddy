import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { formatVectorLiteral, query } from "@/lib/db";
import {
  analyzePageImageWithVision,
  EMBEDDING_MODEL,
  embedTexts,
  GeminiRateLimitError,
} from "@/lib/gemini";
import { analyzePageCharacteristics, chunkPageContent } from "@/lib/pdf-heuristics";
import { checkRateLimit } from "@/lib/rate-limit";

export const maxDuration = 60;

const pageInputSchema = z.object({
  pageNumber: z.number().int().min(1).max(5000),
  rawText: z.string().max(120_000).default(""),
  hasEmbeddedImages: z.boolean().optional().default(false),
  sectionTitle: z.string().max(240).optional().nullable(),
  pageLabel: z.string().max(60).optional().nullable(),
  imageDataUrl: z.string().max(3_500_000).optional().nullable(),
  forceVision: z.boolean().optional().default(false),
});

const batchSchema = z.object({
  pages: z.array(pageInputSchema).min(1).max(25),
  isFinalBatch: z.boolean().optional().default(false),
  totalPages: z.number().int().min(1).max(5000).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const { id: documentId } = await context.params;

  const rl = checkRateLimit(`process-batch:${auth.user.id}`, 180, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Processing rate limit reached. Please pause briefly and retry." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid page batch payload." },
        { status: 400 }
      );
    }

    const docRes = await query<{
      id: string;
      bank_id: string;
      bank_name: string;
      title: string;
      edition: string;
      page_count: number;
    }>(
      `SELECT d.id, d.bank_id, b.name AS bank_name, d.title, d.edition, d.page_count
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE d.id = $1 AND d.user_id = $2`,
      [documentId, auth.user.id]
    );

    if (docRes.rows.length === 0) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    const doc = docRes.rows[0];
    const allChunksToInsert: Array<{
      pageNumber: number;
      chunkIndex: number;
      sectionTitle: string | null;
      content: string;
      contentHash: string;
      tokenEstimate: number;
      embeddingInput: string;
    }> = [];

    let batchOcrUsed = 0;
    let batchVisualPages = 0;

    for (const p of parsed.data.pages) {
      const analysis = analyzePageCharacteristics(
        p.rawText,
        p.pageNumber,
        p.hasEmbeddedImages
      );

      let sectionTitle = p.sectionTitle || analysis.detectedSection || null;
      const pageLabel = p.pageLabel || analysis.detectedPageLabel || null;
      let ocrText = "";
      let visionSummary = "";
      let extractionMethod: "text" | "ocr" | "vision" | "hybrid" = "text";

      const hasValidImage =
        typeof p.imageDataUrl === "string" && p.imageDataUrl.startsWith("data:image/");

      if (hasValidImage && (p.forceVision || analysis.needsAutoVisionOcr)) {
        try {
          const vision = await analyzePageImageWithVision({
            imageDataUrl: p.imageDataUrl!,
            bankName: doc.bank_name,
            documentTitle: doc.title,
            pageNumber: p.pageNumber,
            rawTextHint: analysis.cleanText,
          });
          ocrText = vision.extractedText;
          visionSummary = [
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
          if (vision.detectedSection && !sectionTitle) {
            sectionTitle = vision.detectedSection;
          }
          extractionMethod = analysis.cleanText.length > 80 && !analysis.hasGarbledText ? "hybrid" : "vision";
          batchOcrUsed += 1;
        } catch (visionErr) {
          console.error(
            `Vision OCR failed on page ${p.pageNumber}:`,
            visionErr instanceof Error ? visionErr.message : "unknown"
          );
        }
      }

      if (analysis.hasVisualContent || extractionMethod === "vision" || extractionMethod === "hybrid") {
        batchVisualPages += 1;
      }

      // Build clean combined text for chunking (discard garbled raw text when Vision OCR succeeded)
      const combinedParts: string[] = [];
      if (visionSummary) combinedParts.push(`Visual Overview:\n${visionSummary}`);
      if (ocrText) combinedParts.push(`Vision/OCR Extracted Content:\n${ocrText}`);
      if (analysis.cleanText && (!analysis.hasGarbledText || !ocrText)) {
        combinedParts.push(analysis.cleanText);
      }
      const combinedText = combinedParts.join("\n\n").trim();

      // Upsert page row
      await query(
        `INSERT INTO botbuddy_document_pages (
          user_id, bank_id, document_id, page_number, page_label, section_title,
          extracted_text, ocr_text, vision_summary, extraction_method,
          has_visual_content, is_scanned, has_garbled_text, char_count
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT (document_id, page_number) DO UPDATE SET
          page_label = COALESCE(EXCLUDED.page_label, botbuddy_document_pages.page_label),
          section_title = COALESCE(EXCLUDED.section_title, botbuddy_document_pages.section_title),
          extracted_text = EXCLUDED.extracted_text,
          ocr_text = CASE WHEN EXCLUDED.ocr_text <> '' THEN EXCLUDED.ocr_text ELSE botbuddy_document_pages.ocr_text END,
          vision_summary = CASE WHEN EXCLUDED.vision_summary <> '' THEN EXCLUDED.vision_summary ELSE botbuddy_document_pages.vision_summary END,
          extraction_method = EXCLUDED.extraction_method,
          has_visual_content = EXCLUDED.has_visual_content,
          is_scanned = EXCLUDED.is_scanned,
          has_garbled_text = EXCLUDED.has_garbled_text,
          char_count = EXCLUDED.char_count,
          updated_at = NOW()`,
        [
          auth.user.id,
          doc.bank_id,
          doc.id,
          p.pageNumber,
          pageLabel,
          sectionTitle,
          analysis.cleanText,
          ocrText,
          visionSummary,
          extractionMethod,
          analysis.hasVisualContent,
          analysis.isScannedOrSparse,
          analysis.hasGarbledText,
          combinedText.length,
        ]
      );

      // Clear previous chunks for this page before inserting updated chunks
      await query(
        "DELETE FROM botbuddy_document_chunks WHERE document_id = $1 AND page_number = $2 AND user_id = $3",
        [doc.id, p.pageNumber, auth.user.id]
      );

      const pageChunks = chunkPageContent({
        text: combinedText,
        pageNumber: p.pageNumber,
        sectionTitle,
        pageLabel,
      });

      for (const ch of pageChunks) {
        const embeddingInput = `Bank: ${doc.bank_name} | Document: ${doc.title} (${doc.edition})\n${ch.content}`;
        const contentHash = crypto
          .createHash("sha256")
          .update(embeddingInput)
          .digest("hex");
        allChunksToInsert.push({
          pageNumber: p.pageNumber,
          chunkIndex: ch.chunkIndex,
          sectionTitle: ch.sectionTitle,
          content: ch.content,
          contentHash,
          tokenEstimate: ch.tokenEstimate,
          embeddingInput,
        });
      }
    }

    // Reuse cached embeddings for identical content hashes within this user's workspace
    let insertedChunkCount = 0;
    if (allChunksToInsert.length > 0) {
      const uniqueHashes = Array.from(new Set(allChunksToInsert.map((c) => c.contentHash)));
      const cachedRes = await query<{ content_hash: string; embedding_text: string }>(
        `SELECT DISTINCT ON (c.content_hash) c.content_hash, e.embedding::text AS embedding_text
         FROM botbuddy_document_chunks c
         JOIN botbuddy_document_embeddings e ON e.chunk_id = c.id
         WHERE c.user_id = $1 AND e.model = $2 AND c.content_hash = ANY($3::text[])`,
        [auth.user.id, EMBEDDING_MODEL, uniqueHashes]
      );
      const cachedMap = new Map(cachedRes.rows.map((r) => [r.content_hash, r.embedding_text]));

      const missingIndices: number[] = [];
      const missingTexts: string[] = [];
      allChunksToInsert.forEach((ch, idx) => {
        if (!cachedMap.has(ch.contentHash)) {
          missingIndices.push(idx);
          missingTexts.push(ch.embeddingInput);
        }
      });

      const generatedVectors =
        missingTexts.length > 0
          ? await embedTexts(missingTexts, "RETRIEVAL_DOCUMENT")
          : [];
      const vectorLiterals: string[] = new Array(allChunksToInsert.length);
      allChunksToInsert.forEach((ch, idx) => {
        const cached = cachedMap.get(ch.contentHash);
        if (cached) vectorLiterals[idx] = cached;
      });
      missingIndices.forEach((origIdx, genIdx) => {
        vectorLiterals[origIdx] = formatVectorLiteral(generatedVectors[genIdx]);
      });

      for (let i = 0; i < allChunksToInsert.length; i++) {
        const ch = allChunksToInsert[i];
        const chunkRes = await query<{ id: string }>(
          `INSERT INTO botbuddy_document_chunks (
            user_id, bank_id, document_id, page_number, chunk_index,
            section_title, content, content_hash, token_count
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          RETURNING id`,
          [
            auth.user.id,
            doc.bank_id,
            doc.id,
            ch.pageNumber,
            ch.chunkIndex,
            ch.sectionTitle,
            ch.content,
            ch.contentHash,
            ch.tokenEstimate,
          ]
        );

        await query(
          `INSERT INTO botbuddy_document_embeddings (
            user_id, bank_id, document_id, chunk_id, model, embedding
          )
          VALUES ($1, $2, $3, $4, $5, $6::vector)`,
          [
            auth.user.id,
            doc.bank_id,
            doc.id,
            chunkRes.rows[0].id,
            EMBEDDING_MODEL,
            vectorLiterals[i],
          ]
        );
        insertedChunkCount += 1;
      }
    }

    // Recompute accurate totals from DB
    const aggRes = await query<{
      pages_done: string;
      ocr_done: string;
      visual_done: string;
      chunks_done: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1) AS pages_done,
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1 AND extraction_method IN ('ocr', 'vision', 'hybrid')) AS ocr_done,
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1 AND has_visual_content = TRUE) AS visual_done,
        (SELECT count(*)::text FROM botbuddy_document_chunks WHERE document_id = $1) AS chunks_done`,
      [doc.id]
    );

    const pagesDone = Number(aggRes.rows[0]?.pages_done || 0);
    const ocrDone = Number(aggRes.rows[0]?.ocr_done || 0);
    const visualDone = Number(aggRes.rows[0]?.visual_done || 0);
    const chunksDone = Number(aggRes.rows[0]?.chunks_done || 0);
    const totalPages = parsed.data.totalPages || doc.page_count;
    const isComplete = parsed.data.isFinalBatch || pagesDone >= totalPages;
    const nextStatus = isComplete ? "ready" : "processing";

    await query(
      `UPDATE botbuddy_documents
       SET page_count = $1,
           processed_pages = $2,
           ocr_pages_count = $3,
           visual_pages_count = $4,
           chunk_count = $5,
           status = $6,
           error_message = NULL,
           updated_at = NOW()
       WHERE id = $7`,
      [totalPages, pagesDone, ocrDone, visualDone, chunksDone, nextStatus, doc.id]
    );

    await query(
      `UPDATE botbuddy_document_processing_jobs
       SET processed_pages = $1,
           total_pages = $2,
           status = $3,
           completed_at = CASE WHEN $3 = 'completed' THEN NOW() ELSE completed_at END,
           updated_at = NOW()
       WHERE id = (
         SELECT id FROM botbuddy_document_processing_jobs
         WHERE document_id = $4
         ORDER BY created_at DESC
         LIMIT 1
       )`,
      [pagesDone, totalPages, isComplete ? "completed" : "running", doc.id]
    );

    return NextResponse.json({
      ok: true,
      documentId: doc.id,
      status: nextStatus,
      processedPages: pagesDone,
      totalPages,
      ocrPagesCount: ocrDone,
      visualPagesCount: visualDone,
      chunkCount: chunksDone,
      batchChunksInserted: insertedChunkCount,
      batchOcrUsed,
      batchVisualPages,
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
    console.error("Process batch error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to process PDF batch." },
      { status: 500 }
    );
  }
}
