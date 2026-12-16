import { put } from "@vercel/blob";
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import {
  detectBoqContent,
  extractBoqItemsFromText,
  formatBoqItemsAsMarkdownTable,
} from "@/lib/boq-parser";
import { formatVectorLiteral, query } from "@/lib/db";
import {
  analyzePageImageWithVision,
  EMBEDDING_MODEL,
  embedTexts,
  GeminiRateLimitError,
} from "@/lib/gemini";
import { requireOwnerForMutation } from "@/lib/owner-guard";
import { analyzePageCharacteristics, chunkPageContent } from "@/lib/pdf-heuristics";
import { checkRateLimit } from "@/lib/rate-limit";
import type { BoqItemRecord } from "@/types/botbuddy";

export const maxDuration = 60;

const visualRegionSchema = z.object({
  label: z.string().max(80),
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  w: z.number().min(1).max(100),
  h: z.number().min(1).max(100),
});

const pageInputSchema = z.object({
  pageNumber: z.number().int().min(1).max(5000),
  rawText: z.string().max(120_000).default(""),
  hasEmbeddedImages: z.boolean().optional().default(false),
  sectionTitle: z.string().max(240).optional().nullable(),
  pageLabel: z.string().max(60).optional().nullable(),
  imageDataUrl: z.string().max(3_500_000).optional().nullable(),
  thumbnailDataUrl: z.string().max(600_000).optional().nullable(),
  previewDataUrl: z.string().max(2_500_000).optional().nullable(),
  imageWidth: z.number().int().min(1).max(10000).optional().nullable(),
  imageHeight: z.number().int().min(1).max(10000).optional().nullable(),
  visualRegions: z.array(visualRegionSchema).max(8).optional(),
  forceVision: z.boolean().optional().default(false),
});

const batchSchema = z.object({
  pages: z.array(pageInputSchema).min(1).max(25),
  isFinalBatch: z.boolean().optional().default(false),
  totalPages: z.number().int().min(1).max(5000).optional(),
});

function decodeImageDataUrl(
  dataUrl: string
): { buffer: Buffer; mimeType: string; ext: string } | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1];
  const ext = mimeType.includes("webp")
    ? "webp"
    : mimeType.includes("png")
    ? "png"
    : "jpg";
  return { buffer: Buffer.from(match[2], "base64"), mimeType, ext };
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const ownerDeny = await requireOwnerForMutation(req, auth.user);
  if (ownerDeny) return ownerDeny;
  const { id: documentId } = await context.params;

  const rl = checkRateLimit(`process-batch:${auth.user.id}`, 240, 10 * 60_000);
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
      version_number: number;
      category: string;
      page_count: number;
    }>(
      `SELECT d.id, d.bank_id, b.name AS bank_name, d.title, d.edition, d.version_number, d.category, d.page_count
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE d.id = $1 AND d.user_id = $2`,
      [documentId, auth.user.id]
    );

    if (docRes.rows.length === 0) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    const doc = docRes.rows[0];
    const pageNumbers = parsed.data.pages.map((p) => p.pageNumber);

    // Fetch existing processed pages so we NEVER re-run OCR/Vision on already-processed pages!
    const existingPagesRes = await query<{
      page_number: number;
      ocr_text: string;
      vision_summary: string;
      extraction_method: "text" | "ocr" | "vision" | "hybrid";
      thumbnail_storage_key: string | null;
      preview_storage_key: string | null;
    }>(
      `SELECT page_number, ocr_text, vision_summary, extraction_method,
              thumbnail_storage_key, preview_storage_key
       FROM botbuddy_document_pages
       WHERE document_id = $1 AND user_id = $2 AND page_number = ANY($3::int[])`,
      [doc.id, auth.user.id, pageNumbers]
    );
    const existingPageMap = new Map(
      existingPagesRes.rows.map((r) => [r.page_number, r])
    );

    // Upload page thumbnails & HD previews to Private Vercel Blob in parallel
    const blobStorageEnabled = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
    const uploadedImages = new Map<
      number,
      { thumbUrl: string | null; previewUrl: string | null }
    >();

    if (blobStorageEnabled) {
      await Promise.all(
        parsed.data.pages.map(async (p) => {
          const existing = existingPageMap.get(p.pageNumber);
          const basePath = `botbuddy/${auth.user.id}/${doc.bank_id}/${doc.id}/pages/p-${String(
            p.pageNumber
          ).padStart(4, "0")}`;

          let thumbUrl = existing?.thumbnail_storage_key || null;
          let previewUrl = existing?.preview_storage_key || null;

          const uploads: Array<Promise<void>> = [];
          if (p.thumbnailDataUrl && !thumbUrl) {
            const decoded = decodeImageDataUrl(p.thumbnailDataUrl);
            if (decoded) {
              uploads.push(
                put(`${basePath}-thumb.${decoded.ext}`, decoded.buffer, {
                  access: "private",
                  contentType: decoded.mimeType,
                  addRandomSuffix: false,
                  allowOverwrite: true,
                })
                  .then((b) => {
                    thumbUrl = b.url;
                  })
                  .catch(() => {})
              );
            }
          }
          if (p.previewDataUrl && !previewUrl) {
            const decoded = decodeImageDataUrl(p.previewDataUrl);
            if (decoded) {
              uploads.push(
                put(`${basePath}-full.${decoded.ext}`, decoded.buffer, {
                  access: "private",
                  contentType: decoded.mimeType,
                  addRandomSuffix: false,
                  allowOverwrite: true,
                })
                  .then((b) => {
                    previewUrl = b.url;
                  })
                  .catch(() => {})
              );
            }
          }
          if (uploads.length > 0) await Promise.all(uploads);
          uploadedImages.set(p.pageNumber, { thumbUrl, previewUrl });
        })
      );
    }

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
      const existing = existingPageMap.get(p.pageNumber);
      const alreadyHasVision = Boolean(
        existing && (existing.ocr_text.trim().length > 0 || existing.vision_summary.trim().length > 0)
      );

      const analysis = analyzePageCharacteristics(
        p.rawText,
        p.pageNumber,
        p.hasEmbeddedImages
      );

      let sectionTitle = p.sectionTitle || analysis.detectedSection || null;
      const pageLabel = p.pageLabel || analysis.detectedPageLabel || null;
      let ocrText = existing?.ocr_text || "";
      let visionSummary = existing?.vision_summary || "";
      let extractionMethod: "text" | "ocr" | "vision" | "hybrid" =
        existing?.extraction_method || "text";

      const visionImageSource = p.imageDataUrl || p.previewDataUrl || null;
      const hasValidImage =
        typeof visionImageSource === "string" &&
        visionImageSource.startsWith("data:image/");

      const isBoqDocOrPage = doc.category === "boq" || detectBoqContent(analysis.cleanText);
      const textBoqItems: BoqItemRecord[] = isBoqDocOrPage
        ? extractBoqItemsFromText(analysis.cleanText, p.pageNumber, sectionTitle)
        : [];
      let pageBoqItems: BoqItemRecord[] = textBoqItems;

      // Also trigger Vision OCR for scanned/sparse BOQ pages where text extraction found 0 rows
      const needsBoqVision =
        isBoqDocOrPage && textBoqItems.length === 0 && hasValidImage;

      // Never re-run OCR/Vision on pages that were already successfully OCR'd
      if (
        !alreadyHasVision &&
        hasValidImage &&
        (p.forceVision || analysis.needsAutoVisionOcr || needsBoqVision)
      ) {
        try {
          const vision = await analyzePageImageWithVision({
            imageDataUrl: visionImageSource!,
            bankName: doc.bank_name,
            documentTitle: doc.title,
            pageNumber: p.pageNumber,
            rawTextHint: analysis.cleanText,
            isBoq: isBoqDocOrPage,
          });
          ocrText = vision.extractedText;
          visionSummary = [
            vision.summary,
            vision.materialsAndSpecs.length > 0
              ? `Key Materials / Specifications: ${vision.materialsAndSpecs.join("; ")}`
              : "",
            vision.hasUnreadableDetails
              ? "Note: Some fine labels, quantities, or dimensions on this page were too small to read reliably."
              : "",
          ]
            .filter(Boolean)
            .join("\n");
          if (vision.detectedSection && !sectionTitle) {
            sectionTitle = vision.detectedSection;
          }
          if (vision.boqItems && vision.boqItems.length > 0) {
            pageBoqItems = vision.boqItems.map((it, idx) => ({
              pageNumber: p.pageNumber,
              rowIndex: idx,
              sectionHeading: it.sectionHeading || sectionTitle,
              itemNo: it.itemNo,
              description: it.description,
              unit: it.unit,
              quantity: it.quantity,
              rate: it.rate,
              total: it.total,
              rawRow: [it.itemNo, it.description, it.unit, it.quantity, it.rate, it.total]
                .filter((x) => x !== null && x !== undefined)
                .join(" | "),
            }));
          } else if (isBoqDocOrPage && ocrText) {
            pageBoqItems = extractBoqItemsFromText(ocrText, p.pageNumber, sectionTitle);
          }
          extractionMethod =
            analysis.cleanText.length > 80 && !analysis.hasGarbledText
              ? "hybrid"
              : "vision";
          batchOcrUsed += 1;
        } catch (visionErr) {
          if (visionErr instanceof GeminiRateLimitError) {
            throw visionErr;
          }
          console.error(
            `Vision OCR failed on page ${p.pageNumber}:`,
            visionErr instanceof Error ? visionErr.message : "unknown"
          );
        }
      }

      // Persist structured BOQ items cleanly per page (preserving exact quantities/units/rates/totals)
      if (isBoqDocOrPage) {
        await query(
          "DELETE FROM botbuddy_boq_items WHERE document_id = $1 AND page_number = $2 AND user_id = $3",
          [doc.id, p.pageNumber, auth.user.id]
        );
        for (const item of pageBoqItems) {
          await query(
            `INSERT INTO botbuddy_boq_items (
              user_id, bank_id, document_id, page_number, row_index,
              section_heading, item_no, description, unit, quantity, rate, total, raw_row
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [
              auth.user.id,
              doc.bank_id,
              doc.id,
              p.pageNumber,
              item.rowIndex,
              item.sectionHeading,
              item.itemNo,
              item.description,
              item.unit,
              item.quantity,
              item.rate,
              item.total,
              item.rawRow.slice(0, 1000),
            ]
          );
        }
      }

      if (
        analysis.hasVisualContent ||
        extractionMethod === "vision" ||
        extractionMethod === "hybrid"
      ) {
        batchVisualPages += 1;
      }

      const boqMarkdown =
        pageBoqItems.length > 0 ? formatBoqItemsAsMarkdownTable(pageBoqItems) : "";

      const combinedParts: string[] = [];
      if (visionSummary) combinedParts.push(`Visual Overview:\n${visionSummary}`);
      if (boqMarkdown) combinedParts.push(boqMarkdown);
      if (ocrText) combinedParts.push(`Vision/OCR Extracted Content:\n${ocrText}`);
      if (analysis.cleanText && (!analysis.hasGarbledText || !ocrText)) {
        combinedParts.push(analysis.cleanText);
      }
      const combinedText = combinedParts.join("\n\n").trim();

      const imgs = uploadedImages.get(p.pageNumber);
      const regions =
        p.visualRegions && p.visualRegions.length > 0
          ? p.visualRegions
          : analysis.visualRegions;

      await query(
        `INSERT INTO botbuddy_document_pages (
          user_id, bank_id, document_id, page_number, page_label, section_title,
          extracted_text, ocr_text, vision_summary, extraction_method,
          has_visual_content, is_scanned, has_garbled_text, char_count,
          thumbnail_storage_key, preview_storage_key, image_width, image_height, visual_regions
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb)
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
          thumbnail_storage_key = COALESCE(EXCLUDED.thumbnail_storage_key, botbuddy_document_pages.thumbnail_storage_key),
          preview_storage_key = COALESCE(EXCLUDED.preview_storage_key, botbuddy_document_pages.preview_storage_key),
          image_width = COALESCE(EXCLUDED.image_width, botbuddy_document_pages.image_width),
          image_height = COALESCE(EXCLUDED.image_height, botbuddy_document_pages.image_height),
          visual_regions = CASE
            WHEN jsonb_array_length(EXCLUDED.visual_regions) > 0 THEN EXCLUDED.visual_regions
            ELSE botbuddy_document_pages.visual_regions
          END,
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
          imgs?.thumbUrl || null,
          imgs?.previewUrl || null,
          p.imageWidth ?? null,
          p.imageHeight ?? null,
          JSON.stringify(regions),
        ]
      );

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

    let insertedChunkCount = 0;
    if (allChunksToInsert.length > 0) {
      const uniqueHashes = Array.from(
        new Set(allChunksToInsert.map((c) => c.contentHash))
      );
      const cachedRes = await query<{ content_hash: string; embedding_text: string }>(
        `SELECT DISTINCT ON (c.content_hash) c.content_hash, e.embedding::text AS embedding_text
         FROM botbuddy_document_chunks c
         JOIN botbuddy_document_embeddings e ON e.chunk_id = c.id
         WHERE c.user_id = $1 AND e.model = $2 AND c.content_hash = ANY($3::text[])`,
        [auth.user.id, EMBEDDING_MODEL, uniqueHashes]
      );
      const cachedMap = new Map(
        cachedRes.rows.map((r) => [r.content_hash, r.embedding_text])
      );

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

    const aggRes = await query<{
      pages_done: string;
      ocr_done: string;
      visual_done: string;
      chunks_done: string;
      boq_done: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1) AS pages_done,
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1 AND extraction_method IN ('ocr', 'vision', 'hybrid')) AS ocr_done,
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1 AND has_visual_content = TRUE) AS visual_done,
        (SELECT count(*)::text FROM botbuddy_document_chunks WHERE document_id = $1) AS chunks_done,
        (SELECT count(*)::text FROM botbuddy_boq_items WHERE document_id = $1) AS boq_done`,
      [doc.id]
    );

    const pagesDone = Number(aggRes.rows[0]?.pages_done || 0);
    const ocrDone = Number(aggRes.rows[0]?.ocr_done || 0);
    const visualDone = Number(aggRes.rows[0]?.visual_done || 0);
    const chunksDone = Number(aggRes.rows[0]?.chunks_done || 0);
    const boqDone = Number(aggRes.rows[0]?.boq_done || 0);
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
      boqItemCount: boqDone,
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
