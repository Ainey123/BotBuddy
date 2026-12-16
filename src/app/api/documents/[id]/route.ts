import { del } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { clearRagMemoryCache } from "@/lib/cache";
import { query, withUserTransaction } from "@/lib/db";
import { requireOwnerForMutation } from "@/lib/owner-guard";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const patchDocSchema = z.object({
  title: z.string().trim().min(2).max(240).optional(),
  documentFamily: z.string().trim().min(2).max(200).optional(),
  edition: z.string().trim().min(1).max(120).optional(),
  versionNumber: z.number().int().min(1).max(1000).optional(),
  editionYear: z.number().int().min(1990).max(2100).optional().nullable(),
  publicationDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable()
    .or(z.literal("")),
  lifecycleStatus: z.enum(["latest", "archived", "draft"]).optional(),
  category: z
    .enum([
      "architectural_manual",
      "boq",
      "technical_spec",
      "material_spec",
      "electrical_manual",
      "furniture_spec",
      "construction_drawing",
      "other",
    ])
    .optional(),
  documentType: z.string().trim().min(1).max(60).optional(),
  isApproved: z.boolean().optional(),
  storageKey: z.string().trim().max(1000).optional().nullable(),
  status: z.enum(["uploading", "queued", "processing", "ready", "failed"]).optional(),
  errorMessage: z.string().max(1000).optional().nullable(),
});

function formatDateOnly(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

class ActiveDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActiveDocumentError";
  }
}

class DocumentNotFoundError extends Error {
  constructor() {
    super("Document not found.");
    this.name = "DocumentNotFoundError";
  }
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid document ID." }, { status: 400 });
  }

  const docRes = await query<{
    id: string;
    user_id: string;
    bank_id: string;
    bank_name: string;
    title: string;
    original_filename: string;
    document_family: string | null;
    edition: string;
    version_number: number;
    edition_year: number | null;
    publication_date: Date | string | null;
    lifecycle_status: string;
    category: string;
    document_type: string;
    is_approved: boolean;
    file_hash: string;
    file_size_bytes: string;
    mime_type: string;
    storage_key: string | null;
    storage_provider: string;
    page_count: number;
    processed_pages: number;
    ocr_pages_count: number;
    visual_pages_count: number;
    chunk_count: number;
    boq_item_count: string;
    status: string;
    error_message: string | null;
    metadata: Record<string, unknown>;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT d.*, b.name AS bank_name,
            (SELECT count(*)::text FROM botbuddy_boq_items bi WHERE bi.document_id = d.id) AS boq_item_count
     FROM botbuddy_documents d
     JOIN botbuddy_banks b ON b.id = d.bank_id
     WHERE d.id = $1 AND d.user_id = $2`,
    [id, auth.user.id]
  );

  if (docRes.rows.length === 0) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const [sectionsRes, boqSampleRes, jobsRes] = await Promise.all([
    query<{
      section_title: string;
      first_page: number;
      page_count: string;
    }>(
      `SELECT section_title, MIN(page_number) AS first_page, COUNT(*)::text AS page_count
       FROM botbuddy_document_pages
       WHERE document_id = $1 AND user_id = $2 AND section_title IS NOT NULL
       GROUP BY section_title
       ORDER BY MIN(page_number) ASC
       LIMIT 60`,
      [id, auth.user.id]
    ),
    query<{
      id: string;
      page_number: number;
      row_index: number;
      section_heading: string | null;
      item_no: string | null;
      description: string;
      unit: string | null;
      quantity: string | null;
      rate: string | null;
      total: string | null;
      raw_row: string;
    }>(
      `SELECT id, page_number, row_index, section_heading, item_no, description,
              unit, quantity, rate, total, raw_row
       FROM botbuddy_boq_items
       WHERE document_id = $1 AND user_id = $2
       ORDER BY page_number ASC, row_index ASC
       LIMIT 50`,
      [id, auth.user.id]
    ),
    query<{
      id: string;
      status: string;
      total_pages: number;
      processed_pages: number;
      updated_at: Date;
    }>(
      `SELECT id, status, total_pages, processed_pages, updated_at
       FROM botbuddy_document_processing_jobs
       WHERE document_id = $1 AND user_id = $2
       ORDER BY created_at DESC
       LIMIT 3`,
      [id, auth.user.id]
    ),
  ]);

  const r = docRes.rows[0];
  return NextResponse.json({
    document: {
      id: r.id,
      userId: r.user_id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      title: r.title,
      originalFilename: r.original_filename,
      documentFamily: r.document_family || r.title,
      edition: r.edition,
      versionNumber: r.version_number || 1,
      editionYear: r.edition_year,
      publicationDate: formatDateOnly(r.publication_date),
      lifecycleStatus: r.lifecycle_status || "latest",
      category: r.category || "architectural_manual",
      documentType: r.document_type || "manual",
      isApproved: r.is_approved !== false,
      fileHash: r.file_hash,
      fileSizeBytes: Number(r.file_size_bytes),
      mimeType: r.mime_type,
      // Never expose raw private Blob URL directly to clients
      hasStoredFile: Boolean(r.storage_key),
      storageProvider: r.storage_provider,
      pageCount: r.page_count,
      processedPages: r.processed_pages,
      ocrPagesCount: r.ocr_pages_count,
      visualPagesCount: r.visual_pages_count,
      chunkCount: r.chunk_count,
      boqItemCount: Number(r.boq_item_count || 0),
      status: r.status,
      errorMessage: r.error_message,
      metadata: r.metadata || {},
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    },
    sections: sectionsRes.rows.map((s) => ({
      title: s.section_title,
      firstPage: s.first_page,
      pageCount: Number(s.page_count),
    })),
    boqItems: boqSampleRes.rows.map((b) => ({
      id: b.id,
      pageNumber: b.page_number,
      rowIndex: b.row_index,
      sectionHeading: b.section_heading,
      itemNo: b.item_no,
      description: b.description,
      unit: b.unit,
      quantity: b.quantity !== null ? Number(b.quantity) : null,
      rate: b.rate !== null ? Number(b.rate) : null,
      total: b.total !== null ? Number(b.total) : null,
      rawRow: b.raw_row,
    })),
    recentJobs: jobsRes.rows.map((j) => ({
      id: j.id,
      status: j.status,
      totalPages: j.total_pages,
      processedPages: j.processed_pages,
      updatedAt: j.updated_at.toISOString(),
    })),
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const ownerDeny = await requireOwnerForMutation(req, auth.user);
  if (ownerDeny) return ownerDeny;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid document ID." }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = patchDocSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid update payload." }, { status: 400 });
    }

    const sets: string[] = [];
    const params: unknown[] = [];

    if (parsed.data.title !== undefined) {
      params.push(parsed.data.title);
      sets.push(`title = $${params.length}`);
    }
    if (parsed.data.documentFamily !== undefined) {
      params.push(parsed.data.documentFamily);
      sets.push(`document_family = $${params.length}`);
    }
    if (parsed.data.edition !== undefined) {
      params.push(parsed.data.edition);
      sets.push(`edition = $${params.length}`);
    }
    if (parsed.data.versionNumber !== undefined) {
      params.push(parsed.data.versionNumber);
      sets.push(`version_number = $${params.length}`);
    }
    if (parsed.data.editionYear !== undefined) {
      params.push(parsed.data.editionYear);
      sets.push(`edition_year = $${params.length}`);
    }
    if (parsed.data.publicationDate !== undefined) {
      params.push(parsed.data.publicationDate || null);
      sets.push(`publication_date = $${params.length}::date`);
    }
    if (parsed.data.lifecycleStatus !== undefined) {
      params.push(parsed.data.lifecycleStatus);
      sets.push(`lifecycle_status = $${params.length}`);
    }
    if (parsed.data.category !== undefined) {
      params.push(parsed.data.category);
      sets.push(`category = $${params.length}`);
    }
    if (parsed.data.documentType !== undefined) {
      params.push(parsed.data.documentType);
      sets.push(`document_type = $${params.length}`);
    }
    if (parsed.data.isApproved !== undefined) {
      params.push(parsed.data.isApproved);
      sets.push(`is_approved = $${params.length}`);
    }
    if (parsed.data.storageKey !== undefined) {
      params.push(parsed.data.storageKey);
      sets.push(`storage_key = $${params.length}`);
    }
    if (parsed.data.status !== undefined) {
      params.push(parsed.data.status);
      sets.push(`status = $${params.length}`);
    }
    if (parsed.data.errorMessage !== undefined) {
      params.push(parsed.data.errorMessage);
      sets.push(`error_message = $${params.length}`);
    }

    if (sets.length === 0) {
      return NextResponse.json({ error: "No fields provided." }, { status: 400 });
    }

    params.push(id, auth.user.id);
    const updatedDoc = await withUserTransaction(auth.user.id, async (client) => {
      const res = await client.query<{
        id: string;
        bank_id: string;
        document_family: string | null;
        lifecycle_status: string;
        status: string;
      }>(
        `UPDATE botbuddy_documents
         SET ${sets.join(", ")}, updated_at = NOW()
         WHERE id = $${params.length - 1} AND user_id = $${params.length}
         RETURNING id, bank_id, document_family, lifecycle_status, status`,
        params
      );

      if (res.rows.length === 0) return null;
      const doc = res.rows[0];

      // If promoted to 'latest', automatically archive other 'latest' editions in the same family
      if (parsed.data.lifecycleStatus === "latest" && doc.document_family) {
        await client.query(
          `UPDATE botbuddy_documents
           SET lifecycle_status = 'archived', updated_at = NOW()
           WHERE user_id = $1
             AND bank_id = $2
             AND id <> $3
             AND LOWER(document_family) = LOWER($4)
             AND lifecycle_status = 'latest'`,
          [auth.user.id, doc.bank_id, doc.id, doc.document_family]
        );
      }

      // If marked failed, also close out any active running job so failed docs can be cleanly deleted
      if (parsed.data.status === "failed") {
        await client.query(
          `UPDATE botbuddy_document_processing_jobs
           SET status = 'failed', updated_at = NOW(), completed_at = NOW()
           WHERE document_id = $1 AND user_id = $2 AND status IN ('queued', 'running')`,
          [doc.id, auth.user.id]
        );
      }

      return doc;
    });

    if (!updatedDoc) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    clearRagMemoryCache();
    return NextResponse.json({
      updated: true,
      id: updatedDoc.id,
      status: updatedDoc.status,
      lifecycleStatus: updatedDoc.lifecycle_status,
    });
  } catch (err) {
    console.error("Patch document error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to update document." }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const ownerDeny = await requireOwnerForMutation(req, auth.user);
  if (ownerDeny) return ownerDeny;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid document ID." }, { status: 400 });
  }

  try {
    // 1. Transactional DB verification, active-job guard, and exclusive cleanup
    const txResult = await withUserTransaction(auth.user.id, async (client) => {
      const lockRes = await client.query<{
        id: string;
        bank_id: string;
        bank_name: string;
        title: string;
        edition: string;
        version_number: number;
        status: string;
        storage_key: string | null;
        updated_at: Date;
      }>(
        `SELECT d.id, d.bank_id, b.name AS bank_name, d.title, d.edition,
                d.version_number, d.status, d.storage_key, d.updated_at
         FROM botbuddy_documents d
         JOIN botbuddy_banks b ON b.id = d.bank_id
         WHERE d.id = $1 AND d.user_id = $2
         FOR UPDATE OF d`,
        [id, auth.user.id]
      );

      if (lockRes.rows.length === 0) {
        throw new DocumentNotFoundError();
      }
      const doc = lockRes.rows[0];

      // Prevent deletion while an active upload/processing operation is running
      // (a 15-minute freshness window ensures genuinely active jobs are protected
      // while abandoned/crashed uploads can still be cleaned up later)
      const isRecentlyActiveStatus =
        (doc.status === "uploading" ||
          doc.status === "queued" ||
          doc.status === "processing") &&
        Date.now() - doc.updated_at.getTime() < 15 * 60_000;

      const activeJobRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status
         FROM botbuddy_document_processing_jobs
         WHERE document_id = $1
           AND user_id = $2
           AND status IN ('queued', 'running')
           AND updated_at > NOW() - INTERVAL '15 minutes'
         LIMIT 1`,
        [doc.id, auth.user.id]
      );

      if (isRecentlyActiveStatus || activeJobRes.rows.length > 0) {
        throw new ActiveDocumentError(
          `Cannot delete "${doc.title}" while it is currently being uploaded or processed. Please wait until processing finishes.`
        );
      }

      // Collect private Blob URLs exclusively belonging to this document
      const pageImgsRes = await client.query<{
        thumbnail_storage_key: string | null;
        preview_storage_key: string | null;
      }>(
        `SELECT thumbnail_storage_key, preview_storage_key
         FROM botbuddy_document_pages
         WHERE document_id = $1 AND user_id = $2
           AND (thumbnail_storage_key IS NOT NULL OR preview_storage_key IS NOT NULL)`,
        [doc.id, auth.user.id]
      );

      const blobUrlSet = new Set<string>();
      if (doc.storage_key && doc.storage_key.startsWith("http")) {
        blobUrlSet.add(doc.storage_key);
      }
      for (const row of pageImgsRes.rows) {
        if (row.thumbnail_storage_key?.startsWith("http")) {
          blobUrlSet.add(row.thumbnail_storage_key);
        }
        if (row.preview_storage_key?.startsWith("http")) {
          blobUrlSet.add(row.preview_storage_key);
        }
      }

      // Guard against deleting any Blob URL shared by another document row (defensive check)
      const candidateUrls = Array.from(blobUrlSet);
      let exclusiveBlobUrls = candidateUrls;
      if (candidateUrls.length > 0) {
        const sharedRes = await client.query<{ url: string }>(
          `SELECT storage_key AS url FROM botbuddy_documents
           WHERE id <> $1 AND storage_key = ANY($2::text[])
           UNION
           SELECT thumbnail_storage_key AS url FROM botbuddy_document_pages
           WHERE document_id <> $1 AND thumbnail_storage_key = ANY($2::text[])
           UNION
           SELECT preview_storage_key AS url FROM botbuddy_document_pages
           WHERE document_id <> $1 AND preview_storage_key = ANY($2::text[])`,
          [doc.id, candidateUrls]
        );
        const sharedSet = new Set(sharedRes.rows.map((r) => r.url));
        exclusiveBlobUrls = candidateUrls.filter((u) => !sharedSet.has(u));
      }

      // Delete exclusive child rows explicitly for accurate removed counts & full safety
      const delBoq = await client.query(
        "DELETE FROM botbuddy_boq_items WHERE document_id = $1 AND user_id = $2",
        [doc.id, auth.user.id]
      );
      const delEmbed = await client.query(
        "DELETE FROM botbuddy_document_embeddings WHERE document_id = $1 AND user_id = $2",
        [doc.id, auth.user.id]
      );
      const delChunks = await client.query(
        "DELETE FROM botbuddy_document_chunks WHERE document_id = $1 AND user_id = $2",
        [doc.id, auth.user.id]
      );
      const delPages = await client.query(
        "DELETE FROM botbuddy_document_pages WHERE document_id = $1 AND user_id = $2",
        [doc.id, auth.user.id]
      );
      const delJobs = await client.query(
        "DELETE FROM botbuddy_document_processing_jobs WHERE document_id = $1 AND user_id = $2",
        [doc.id, auth.user.id]
      );

      // Detach conversation pointers to this deleted document (never delete conversations)
      await client.query(
        `UPDATE botbuddy_conversations
         SET document_id = CASE WHEN document_id = $1 THEN NULL ELSE document_id END,
             compare_document_id = CASE WHEN compare_document_id = $1 THEN NULL ELSE compare_document_id END,
             updated_at = NOW()
         WHERE user_id = $2 AND (document_id = $1 OR compare_document_id = $1)`,
        [doc.id, auth.user.id]
      );

      // Invalidate cached RAG answers for this bank so deleted content is never served
      await client.query(
        "DELETE FROM botbuddy_rag_cache WHERE user_id = $1 AND bank_id = $2",
        [auth.user.id, doc.bank_id]
      );

      // Finally remove ONLY this single document row
      await client.query(
        "DELETE FROM botbuddy_documents WHERE id = $1 AND user_id = $2",
        [doc.id, auth.user.id]
      );

      return {
        doc,
        exclusiveBlobUrls,
        removedCounts: {
          pages: delPages.rowCount || 0,
          chunks: delChunks.rowCount || 0,
          embeddings: delEmbed.rowCount || 0,
          boqItems: delBoq.rowCount || 0,
          jobs: delJobs.rowCount || 0,
        },
      };
    });

    // Clear in-memory RAG LRU cache immediately
    clearRagMemoryCache();

    // 2. Remove exclusive private Vercel Blob files AFTER DB commit;
    // handle partial Blob deletion failures gracefully without failing the whole request
    let blobsDeleted = 0;
    let blobsFailed = 0;
    const blobErrors: string[] = [];

    if (txResult.exclusiveBlobUrls.length > 0 && process.env.BLOB_READ_WRITE_TOKEN) {
      for (let i = 0; i < txResult.exclusiveBlobUrls.length; i += 100) {
        const batch = txResult.exclusiveBlobUrls.slice(i, i + 100);
        try {
          await del(batch);
          blobsDeleted += batch.length;
        } catch {
          // Retry each URL individually so one missing/failing blob does not skip the rest
          for (const url of batch) {
            try {
              await del(url);
              blobsDeleted += 1;
            } catch (singleErr) {
              blobsFailed += 1;
              if (blobErrors.length < 3) {
                blobErrors.push(
                  singleErr instanceof Error ? singleErr.message : "Blob delete error"
                );
              }
            }
          }
        }
      }
    } else if (txResult.exclusiveBlobUrls.length > 0) {
      blobsFailed = txResult.exclusiveBlobUrls.length;
      blobErrors.push("BLOB_READ_WRITE_TOKEN is not configured; storage files were not purged.");
    }

    const warning =
      blobsFailed > 0
        ? `Database records were removed, but ${blobsFailed} of ${txResult.exclusiveBlobUrls.length} private storage file(s) could not be deleted automatically.`
        : null;

    return NextResponse.json({
      deleted: true,
      id: txResult.doc.id,
      title: txResult.doc.title,
      bankName: txResult.doc.bank_name,
      edition: txResult.doc.edition,
      versionNumber: txResult.doc.version_number,
      removedCounts: txResult.removedCounts,
      blobsDeleted,
      blobsFailed,
      warning,
      message: warning
        ? `Deleted "${txResult.doc.title}" (${txResult.doc.edition}) from database with a storage cleanup warning.`
        : `Successfully deleted "${txResult.doc.title}" (${txResult.doc.edition}) along with its PDF, ${txResult.removedCounts.pages} page(s), ${txResult.removedCounts.chunks} chunk(s), ${txResult.removedCounts.embeddings} embedding(s), and ${txResult.removedCounts.boqItems} BOQ item(s).`,
    });
  } catch (err) {
    if (err instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof ActiveDocumentError) {
      return NextResponse.json({ error: err.message, active: true }, { status: 409 });
    }
    console.error("Delete document error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json(
      { error: "Failed to delete document. All database changes were rolled back." },
      { status: 500 }
    );
  }
}
