import { del } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";
import { requireOwnerForMutation } from "@/lib/owner-guard";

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

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const { id } = await context.params;

  const docRes = await query<{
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
    `SELECT d.*, b.name AS bank_name
     FROM botbuddy_documents d
     JOIN botbuddy_banks b ON b.id = d.bank_id
     WHERE d.id = $1 AND d.user_id = $2`,
    [id, auth.user.id]
  );

  if (docRes.rows.length === 0) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const sectionsRes = await query<{
    section_title: string;
    first_page: number;
    page_count: string;
  }>(
    `SELECT section_title, MIN(page_number) AS first_page, COUNT(*)::text AS page_count
     FROM botbuddy_document_pages
     WHERE document_id = $1 AND user_id = $2 AND section_title IS NOT NULL
     GROUP BY section_title
     ORDER BY MIN(page_number) ASC`,
    [id, auth.user.id]
  );

  const r = docRes.rows[0];
  return NextResponse.json({
    document: {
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
    },
    sections: sectionsRes.rows.map((s) => ({
      title: s.section_title,
      firstPage: s.first_page,
      pageCount: Number(s.page_count),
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
    const res = await query<{
      id: string;
      bank_id: string;
      document_family: string;
      lifecycle_status: string;
      status: string;
    }>(
      `UPDATE botbuddy_documents
       SET ${sets.join(", ")}, updated_at = NOW()
       WHERE id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING id, bank_id, document_family, lifecycle_status, status`,
      params
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    const updatedDoc = res.rows[0];
    // If promoted to 'latest', automatically archive other 'latest' editions in the same family
    if (parsed.data.lifecycleStatus === "latest" && updatedDoc.document_family) {
      await query(
        `UPDATE botbuddy_documents
         SET lifecycle_status = 'archived', updated_at = NOW()
         WHERE user_id = $1
           AND bank_id = $2
           AND id <> $3
           AND LOWER(document_family) = LOWER($4)
           AND lifecycle_status = 'latest'`,
        [auth.user.id, updatedDoc.bank_id, updatedDoc.id, updatedDoc.document_family]
      );
    }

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

  try {
    const pageImgsRes = await query<{
      thumbnail_storage_key: string | null;
      preview_storage_key: string | null;
    }>(
      `SELECT thumbnail_storage_key, preview_storage_key
       FROM botbuddy_document_pages
       WHERE document_id = $1 AND user_id = $2
         AND (thumbnail_storage_key IS NOT NULL OR preview_storage_key IS NOT NULL)`,
      [id, auth.user.id]
    );

    const res = await query<{ id: string; storage_key: string | null }>(
      `DELETE FROM botbuddy_documents
       WHERE id = $1 AND user_id = $2
       RETURNING id, storage_key`,
      [id, auth.user.id]
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    const keysToDelete: string[] = [];
    const storageKey = res.rows[0].storage_key;
    if (storageKey && storageKey.startsWith("http")) keysToDelete.push(storageKey);
    for (const row of pageImgsRes.rows) {
      if (row.thumbnail_storage_key?.startsWith("http")) {
        keysToDelete.push(row.thumbnail_storage_key);
      }
      if (row.preview_storage_key?.startsWith("http")) {
        keysToDelete.push(row.preview_storage_key);
      }
    }
    if (keysToDelete.length > 0 && process.env.BLOB_READ_WRITE_TOKEN) {
      for (let i = 0; i < keysToDelete.length; i += 100) {
        await del(keysToDelete.slice(i, i + 100)).catch(() => {});
      }
    }

    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    console.error("Delete document error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to delete document." }, { status: 500 });
  }
}
