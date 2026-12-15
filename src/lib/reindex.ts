import crypto from "crypto";
import { formatVectorLiteral, query } from "@/lib/db";
import { EMBEDDING_MODEL, embedTexts } from "@/lib/gemini";
import { chunkPageContent } from "@/lib/pdf-heuristics";

export interface ReindexResult {
  documentId: string;
  documentTitle: string;
  totalChunks: number;
  reindexedChunks: number;
  skippedChunks: number;
  model: string;
}

/**
 * Safely regenerates embeddings for a document using the active Gemini free-tier
 * embedding model (`gemini-embedding-001`) WITHOUT deleting uploaded PDFs in
 * Vercel Blob or deleting stored extracted/OCR page text.
 *
 * Resumable: chunks already embedded with the target model are skipped unless
 * `force` is true.
 */
export async function reindexDocumentEmbeddings(params: {
  documentId: string;
  userId?: string;
  force?: boolean;
}): Promise<ReindexResult> {
  const docSql = params.userId
    ? `SELECT d.id, d.user_id, d.bank_id, b.name AS bank_name, d.title, d.edition
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE d.id = $1 AND d.user_id = $2`
    : `SELECT d.id, d.user_id, d.bank_id, b.name AS bank_name, d.title, d.edition
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE d.id = $1`;

  const docRes = await query<{
    id: string;
    user_id: string;
    bank_id: string;
    bank_name: string;
    title: string;
    edition: string;
  }>(docSql, params.userId ? [params.documentId, params.userId] : [params.documentId]);

  if (docRes.rows.length === 0) {
    throw new Error("Document not found.");
  }
  const doc = docRes.rows[0];

  // Ensure chunks exist for every stored page that has text/OCR/vision content
  const pagesWithoutChunks = await query<{
    page_number: number;
    page_label: string | null;
    section_title: string | null;
    extracted_text: string;
    ocr_text: string;
    vision_summary: string;
    has_garbled_text: boolean;
  }>(
    `SELECT p.page_number, p.page_label, p.section_title, p.extracted_text,
            p.ocr_text, p.vision_summary, p.has_garbled_text
     FROM botbuddy_document_pages p
     WHERE p.document_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM botbuddy_document_chunks c
         WHERE c.document_id = p.document_id AND c.page_number = p.page_number
       )
     ORDER BY p.page_number ASC`,
    [doc.id]
  );

  for (const p of pagesWithoutChunks.rows) {
    const combinedParts: string[] = [];
    if (p.vision_summary) combinedParts.push(`Visual Overview:\n${p.vision_summary}`);
    if (p.ocr_text) combinedParts.push(`Vision/OCR Extracted Content:\n${p.ocr_text}`);
    if (p.extracted_text && (!p.has_garbled_text || !p.ocr_text)) {
      combinedParts.push(p.extracted_text);
    }
    const combinedText = combinedParts.join("\n\n").trim();
    if (!combinedText) continue;

    const chunks = chunkPageContent({
      text: combinedText,
      pageNumber: p.page_number,
      sectionTitle: p.section_title,
      pageLabel: p.page_label,
    });

    for (const ch of chunks) {
      const embeddingInput = `Bank: ${doc.bank_name} | Document: ${doc.title} (${doc.edition})\n${ch.content}`;
      const contentHash = crypto.createHash("sha256").update(embeddingInput).digest("hex");
      await query(
        `INSERT INTO botbuddy_document_chunks (
          user_id, bank_id, document_id, page_number, chunk_index,
          section_title, content, content_hash, token_count
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          doc.user_id,
          doc.bank_id,
          doc.id,
          p.page_number,
          ch.chunkIndex,
          ch.sectionTitle,
          ch.content,
          contentHash,
          ch.tokenEstimate,
        ]
      );
    }
  }

  // Fetch chunks needing embedding regeneration
  const allChunksRes = await query<{
    id: string;
    content: string;
    current_model: string | null;
  }>(
    `SELECT c.id, c.content, e.model AS current_model
     FROM botbuddy_document_chunks c
     LEFT JOIN botbuddy_document_embeddings e ON e.chunk_id = c.id
     WHERE c.document_id = $1
     ORDER BY c.page_number ASC, c.chunk_index ASC`,
    [doc.id]
  );

  const totalChunks = allChunksRes.rows.length;
  const targets = params.force
    ? allChunksRes.rows
    : allChunksRes.rows.filter((r) => r.current_model !== EMBEDDING_MODEL);
  const skippedChunks = totalChunks - targets.length;

  let reindexedChunks = 0;
  const batchSize = 20;

  for (let i = 0; i < targets.length; i += batchSize) {
    const slice = targets.slice(i, i + batchSize);
    const inputs = slice.map(
      (r) => `Bank: ${doc.bank_name} | Document: ${doc.title} (${doc.edition})\n${r.content}`
    );
    const vectors = await embedTexts(inputs, "RETRIEVAL_DOCUMENT");

    for (let j = 0; j < slice.length; j++) {
      await query(
        `INSERT INTO botbuddy_document_embeddings (
          user_id, bank_id, document_id, chunk_id, model, embedding
        )
        VALUES ($1, $2, $3, $4, $5, $6::vector)
        ON CONFLICT (chunk_id) DO UPDATE SET
          model = EXCLUDED.model,
          embedding = EXCLUDED.embedding,
          created_at = NOW()`,
        [
          doc.user_id,
          doc.bank_id,
          doc.id,
          slice[j].id,
          EMBEDDING_MODEL,
          formatVectorLiteral(vectors[j]),
        ]
      );
      reindexedChunks += 1;
    }
  }

  await query(
    `UPDATE botbuddy_documents
     SET chunk_count = $1,
         status = CASE WHEN processed_pages > 0 THEN 'ready' ELSE status END,
         error_message = NULL,
         updated_at = NOW()
     WHERE id = $2`,
    [totalChunks, doc.id]
  );

  return {
    documentId: doc.id,
    documentTitle: doc.title,
    totalChunks,
    reindexedChunks,
    skippedChunks,
    model: EMBEDDING_MODEL,
  };
}
