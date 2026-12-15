import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

async function main() {
  const { query, getDbPool } = await import("../src/lib/db");
  const { EMBEDDING_MODEL } = await import("../src/lib/gemini");
  const { reindexDocumentEmbeddings } = await import("../src/lib/reindex");

  const force = process.argv.includes("--force");
  console.log(
    `[reindex] Scanning Neon documents for safe embedding migration -> ${EMBEDDING_MODEL} (force=${force})...`
  );

  const docs = await query<{
    id: string;
    title: string;
    page_count: number;
    processed_pages: number;
  }>(
    `SELECT id, title, page_count, processed_pages
     FROM botbuddy_documents
     WHERE processed_pages > 0
     ORDER BY created_at ASC`
  );

  if (docs.rows.length === 0) {
    console.log("[reindex] No existing indexed documents found. Nothing to regenerate.");
    await getDbPool().end();
    return;
  }

  let totalReindexed = 0;
  let totalSkipped = 0;

  for (const doc of docs.rows) {
    console.log(`[reindex] Processing "${doc.title}" (${doc.processed_pages} pages)...`);
    const res = await reindexDocumentEmbeddings({
      documentId: doc.id,
      force,
    });
    totalReindexed += res.reindexedChunks;
    totalSkipped += res.skippedChunks;
    console.log(
      `  -> totalChunks=${res.totalChunks}, regenerated=${res.reindexedChunks}, skipped=${res.skippedChunks}`
    );
  }

  console.log(
    `[reindex] Complete! Regenerated ${totalReindexed} embeddings (skipped ${totalSkipped} already on ${EMBEDDING_MODEL}). Uploaded PDFs & extracted page text were preserved.`
  );
  await getDbPool().end();
}

main().catch((err) => {
  console.error("[reindex] Failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
