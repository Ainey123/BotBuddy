import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

const MAX_FILE_SIZE_BYTES = 260 * 1024 * 1024; // 260 MB

const createDocumentSchema = z.object({
  bankId: z.string().uuid(),
  title: z.string().trim().min(2).max(240),
  originalFilename: z.string().trim().min(1).max(260),
  edition: z.string().trim().min(1).max(120).optional().default("Standard Edition"),
  editionYear: z.number().int().min(1990).max(2100).optional().nullable(),
  fileHash: z.string().trim().min(16).max(128),
  fileSizeBytes: z.number().int().positive().max(MAX_FILE_SIZE_BYTES),
  pageCount: z.number().int().min(1).max(5000),
  storageKey: z.string().trim().max(1000).optional().nullable(),
  replaceDocumentId: z.string().uuid().optional().nullable(),
  allowDuplicate: z.boolean().optional().default(false),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(req.url);
    const bankId = searchParams.get("bankId");
    const status = searchParams.get("status");
    const search = searchParams.get("q")?.trim();
    const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(50, Math.max(1, Number.parseInt(searchParams.get("pageSize") || "25", 10) || 25));
    const offset = (page - 1) * pageSize;

    const where: string[] = ["d.user_id = $1"];
    const params: unknown[] = [auth.user.id];

    if (bankId) {
      params.push(bankId);
      where.push(`d.bank_id = $${params.length}`);
    }
    if (status) {
      params.push(status);
      where.push(`d.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      where.push(
        `(d.title ILIKE $${params.length} OR d.edition ILIKE $${params.length} OR d.original_filename ILIKE $${params.length} OR b.name ILIKE $${params.length})`
      );
    }

    const countRes = await query<{ total: string }>(
      `SELECT count(*)::text AS total
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE ${where.join(" AND ")}`,
      params
    );

    params.push(pageSize, offset);
    const res = await query<{
      id: string;
      user_id: string;
      bank_id: string;
      bank_name: string;
      title: string;
      original_filename: string;
      edition: string;
      edition_year: number | null;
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
      status: string;
      error_message: string | null;
      metadata: Record<string, unknown>;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT
        d.*, b.name AS bank_name
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE ${where.join(" AND ")}
       ORDER BY d.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return NextResponse.json({
      total: Number(countRes.rows[0]?.total || 0),
      page,
      pageSize,
      documents: res.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        bankId: r.bank_id,
        bankName: r.bank_name,
        title: r.title,
        originalFilename: r.original_filename,
        edition: r.edition,
        editionYear: r.edition_year,
        fileHash: r.file_hash,
        fileSizeBytes: Number(r.file_size_bytes),
        mimeType: r.mime_type,
        storageKey: r.storage_key,
        storageProvider: r.storage_provider,
        pageCount: r.page_count,
        processedPages: r.processed_pages,
        ocrPagesCount: r.ocr_pages_count,
        visualPagesCount: r.visual_pages_count,
        chunkCount: r.chunk_count,
        status: r.status,
        errorMessage: r.error_message,
        metadata: r.metadata || {},
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      })),
    });
  } catch (err) {
    console.error("List documents error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to load documents." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createDocumentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid document metadata." },
        { status: 400 }
      );
    }

    const data = parsed.data;
    if (!data.originalFilename.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ error: "Only PDF files are accepted." }, { status: 400 });
    }

    // Verify bank ownership
    const bankCheck = await query<{ id: string; name: string }>(
      "SELECT id, name FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
      [data.bankId, auth.user.id]
    );
    if (bankCheck.rows.length === 0) {
      return NextResponse.json({ error: "Selected bank not found." }, { status: 404 });
    }

    // Duplicate detection by SHA-256 hash within the same user + bank (ignore failed uploads so user can retry cleanly)
    if (!data.allowDuplicate && !data.replaceDocumentId) {
      const dupCheck = await query<{
        id: string;
        title: string;
        edition: string;
        status: string;
        page_count: number;
      }>(
        `SELECT id, title, edition, status, page_count
         FROM botbuddy_documents
         WHERE user_id = $1 AND bank_id = $2 AND file_hash = $3 AND status <> 'failed'
         LIMIT 1`,
        [auth.user.id, data.bankId, data.fileHash]
      );
      if (dupCheck.rows.length > 0) {
        return NextResponse.json(
          {
            duplicate: true,
            existingDocument: dupCheck.rows[0],
            error: `This exact PDF is already uploaded under ${bankCheck.rows[0].name} as "${dupCheck.rows[0].title}" (${dupCheck.rows[0].edition}).`,
          },
          { status: 409 }
        );
      }
    }

    // If replacing an existing document in-place, clear its previous pages/chunks cleanly
    if (data.replaceDocumentId) {
      const existing = await query<{ id: string }>(
        "SELECT id FROM botbuddy_documents WHERE id = $1 AND user_id = $2 AND bank_id = $3",
        [data.replaceDocumentId, auth.user.id, data.bankId]
      );
      if (existing.rows.length === 0) {
        return NextResponse.json({ error: "Document to replace was not found." }, { status: 404 });
      }

      await query("DELETE FROM botbuddy_document_pages WHERE document_id = $1 AND user_id = $2", [
        data.replaceDocumentId,
        auth.user.id,
      ]);
      await query("DELETE FROM botbuddy_document_chunks WHERE document_id = $1 AND user_id = $2", [
        data.replaceDocumentId,
        auth.user.id,
      ]);

      const updated = await query<{
        id: string;
        status: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `UPDATE botbuddy_documents
         SET title = $1,
             original_filename = $2,
             edition = $3,
             edition_year = $4,
             file_hash = $5,
             file_size_bytes = $6,
             page_count = $7,
             storage_key = COALESCE($8, storage_key),
             processed_pages = 0,
             ocr_pages_count = 0,
             visual_pages_count = 0,
             chunk_count = 0,
             status = 'processing',
             error_message = NULL,
             updated_at = NOW()
         WHERE id = $9 AND user_id = $10
         RETURNING id, status, created_at, updated_at`,
        [
          data.title,
          data.originalFilename,
          data.edition,
          data.editionYear ?? null,
          data.fileHash,
          data.fileSizeBytes,
          data.pageCount,
          data.storageKey || null,
          data.replaceDocumentId,
          auth.user.id,
        ]
      );

      await query(
        `INSERT INTO botbuddy_document_processing_jobs
          (user_id, bank_id, document_id, status, total_pages, processed_pages, started_at)
         VALUES ($1, $2, $3, 'running', $4, 0, NOW())`,
        [auth.user.id, data.bankId, data.replaceDocumentId, data.pageCount]
      );

      return NextResponse.json({
        document: {
          id: updated.rows[0].id,
          bankId: data.bankId,
          bankName: bankCheck.rows[0].name,
          title: data.title,
          edition: data.edition,
          pageCount: data.pageCount,
          status: updated.rows[0].status,
        },
      });
    }

    const created = await query<{
      id: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO botbuddy_documents (
        user_id, bank_id, title, original_filename, edition, edition_year,
        file_hash, file_size_bytes, mime_type, storage_key, storage_provider,
        page_count, status
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'application/pdf', $9, 'vercel_blob', $10, 'processing')
      RETURNING id, created_at, updated_at`,
      [
        auth.user.id,
        data.bankId,
        data.title,
        data.originalFilename,
        data.edition,
        data.editionYear ?? null,
        data.fileHash,
        data.fileSizeBytes,
        data.storageKey || null,
        data.pageCount,
      ]
    );

    const docId = created.rows[0].id;
    await query(
      `INSERT INTO botbuddy_document_processing_jobs
        (user_id, bank_id, document_id, status, total_pages, processed_pages, started_at)
       VALUES ($1, $2, $3, 'running', $4, 0, NOW())`,
      [auth.user.id, data.bankId, docId, data.pageCount]
    );

    return NextResponse.json(
      {
        document: {
          id: docId,
          bankId: data.bankId,
          bankName: bankCheck.rows[0].name,
          title: data.title,
          originalFilename: data.originalFilename,
          edition: data.edition,
          editionYear: data.editionYear ?? null,
          fileHash: data.fileHash,
          fileSizeBytes: data.fileSizeBytes,
          pageCount: data.pageCount,
          processedPages: 0,
          status: "processing",
          createdAt: created.rows[0].created_at.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("Create document error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to initialize document upload." }, { status: 500 });
  }
}
