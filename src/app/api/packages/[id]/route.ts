import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { UUID_REGEX } from "@/lib/access-control";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, requireAuth, requireSuperAdmin } from "@/lib/auth";
import { clearRagMemoryCache } from "@/lib/cache";
import { query } from "@/lib/db";

const updatePackageSchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  description: z.string().trim().max(1500).optional(),
  projectRef: z.string().trim().max(80).optional(),
  manualDocumentId: z.string().uuid().optional().nullable(),
  status: z.enum(["active", "archived", "draft"]).optional(),
});

function formatDateOnly(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid package ID." }, { status: 400 });
  }

  const params: unknown[] = [id, auth.orgOwnerId];
  let branchGuard = "";
  if (auth.user.role === "branch_user") {
    if (!auth.user.branchId) {
      return NextResponse.json({ error: "Package not found." }, { status: 404 });
    }
    params.push(auth.user.branchId);
    branchGuard = `AND p.branch_id = $${params.length}::uuid AND p.status = 'active'`;
  }

  const pkgRes = await query<{
    id: string;
    bank_id: string;
    bank_name: string;
    branch_id: string;
    branch_name: string;
    branch_code: string;
    title: string;
    description: string;
    project_ref: string;
    manual_document_id: string | null;
    manual_title: string | null;
    manual_edition: string | null;
    manual_version: number | null;
    status: "active" | "archived" | "draft";
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT p.*, bk.name AS bank_name, br.name AS branch_name, br.branch_code,
            m.title AS manual_title, m.edition AS manual_edition, m.version_number AS manual_version
     FROM botbuddy_document_packages p
     JOIN botbuddy_banks bk ON bk.id = p.bank_id
     JOIN botbuddy_branches br ON br.id = p.branch_id
     LEFT JOIN botbuddy_documents m ON m.id = p.manual_document_id
     WHERE p.id = $1 AND p.user_id = $2 ${branchGuard}
     LIMIT 1`,
    params
  );

  if (pkgRes.rows.length === 0) {
    return NextResponse.json({ error: "Package not found." }, { status: 404 });
  }
  const p = pkgRes.rows[0];

  const linksRes = await query<{
    link_id: string;
    doc_role: "boq" | "manual" | "lop" | "supporting";
    sort_order: number;
    notes: string | null;
    doc_id: string;
    user_id: string;
    bank_id: string;
    bank_name: string;
    branch_id: string | null;
    source_format: "pdf" | "xls" | "xlsx";
    title: string;
    original_filename: string;
    document_family: string | null;
    edition: string;
    version_number: number;
    edition_year: number | null;
    publication_date: Date | string | null;
    lifecycle_status: "latest" | "archived" | "draft";
    category: string;
    document_type: string;
    is_approved: boolean;
    file_hash: string;
    file_size_bytes: string;
    mime_type: string;
    storage_provider: string;
    page_count: number;
    processed_pages: number;
    ocr_pages_count: number;
    visual_pages_count: number;
    chunk_count: number;
    boq_item_count: string;
    worksheet_count: string;
    status: string;
    error_message: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
      pd.id AS link_id, pd.doc_role, pd.sort_order, pd.notes,
      d.id AS doc_id, d.user_id, d.bank_id, bk.name AS bank_name, d.branch_id,
      d.source_format, d.title, d.original_filename, d.document_family,
      d.edition, d.version_number, d.edition_year, d.publication_date,
      d.lifecycle_status, d.category, d.document_type, d.is_approved,
      d.file_hash, d.file_size_bytes, d.mime_type, d.storage_provider,
      d.page_count, d.processed_pages, d.ocr_pages_count, d.visual_pages_count,
      d.chunk_count, d.status, d.error_message, d.created_at, d.updated_at,
      (SELECT count(*)::text FROM botbuddy_boq_items bi WHERE bi.document_id = d.id) AS boq_item_count,
      (SELECT count(*)::text FROM botbuddy_document_worksheets ws WHERE ws.document_id = d.id) AS worksheet_count
     FROM botbuddy_package_documents pd
     JOIN botbuddy_documents d ON d.id = pd.document_id
     JOIN botbuddy_banks bk ON bk.id = d.bank_id
     WHERE pd.package_id = $1
     ORDER BY pd.doc_role ASC, pd.sort_order ASC, pd.created_at ASC`,
    [p.id]
  );

  const documents = linksRes.rows.map((r) => ({
    linkId: r.link_id,
    packageId: p.id,
    documentId: r.doc_id,
    docRole: r.doc_role,
    sortOrder: r.sort_order,
    notes: r.notes,
    document: {
      id: r.doc_id,
      userId: r.user_id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      branchId: r.branch_id,
      sourceFormat: r.source_format || "pdf",
      title: r.title,
      originalFilename: r.original_filename,
      documentFamily: r.document_family || r.title,
      edition: r.edition,
      versionNumber: r.version_number || 1,
      editionYear: r.edition_year,
      publicationDate: formatDateOnly(r.publication_date),
      lifecycleStatus: r.lifecycle_status || "latest",
      category: r.category,
      documentType: r.document_type,
      isApproved: r.is_approved !== false,
      fileHash: r.file_hash,
      fileSizeBytes: Number(r.file_size_bytes),
      mimeType: r.mime_type,
      storageKey: null,
      storageProvider: r.storage_provider,
      pageCount: r.page_count,
      processedPages: r.processed_pages,
      ocrPagesCount: r.ocr_pages_count,
      visualPagesCount: r.visual_pages_count,
      chunkCount: r.chunk_count,
      boqItemCount: Number(r.boq_item_count || 0),
      worksheetCount: Number(r.worksheet_count || 0),
      status: r.status,
      errorMessage: r.error_message,
      metadata: {},
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    },
  }));

  return NextResponse.json({
    package: {
      id: p.id,
      bankId: p.bank_id,
      bankName: p.bank_name,
      branchId: p.branch_id,
      branchName: p.branch_name,
      branchCode: p.branch_code,
      title: p.title,
      description: p.description,
      projectRef: p.project_ref,
      manualDocumentId: p.manual_document_id,
      manualDocumentTitle: p.manual_title,
      manualDocumentEdition: p.manual_edition,
      manualDocumentVersion: p.manual_version,
      status: p.status,
      boqCount: documents.filter((d) => d.docRole === "boq").length,
      lopCount: documents.filter((d) => d.docRole === "lop").length,
      supportingCount: documents.filter((d) => d.docRole === "supporting").length,
      documents,
      createdAt: p.created_at.toISOString(),
      updatedAt: p.updated_at.toISOString(),
    },
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid package ID." }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = updatePackageSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid package update." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const sets: string[] = [];
    const params: unknown[] = [];
    if (d.title !== undefined) {
      params.push(d.title);
      sets.push(`title = $${params.length}`);
    }
    if (d.description !== undefined) {
      params.push(d.description);
      sets.push(`description = $${params.length}`);
    }
    if (d.projectRef !== undefined) {
      params.push(d.projectRef);
      sets.push(`project_ref = $${params.length}`);
    }
    if (d.manualDocumentId !== undefined) {
      params.push(d.manualDocumentId || null);
      sets.push(`manual_document_id = $${params.length}`);
    }
    if (d.status !== undefined) {
      params.push(d.status);
      sets.push(`status = $${params.length}`);
    }
    if (sets.length === 0) {
      return NextResponse.json({ error: "No fields provided." }, { status: 400 });
    }

    params.push(id, auth.orgOwnerId);
    const res = await query<{
      id: string;
      title: string;
      branch_id: string;
      bank_id: string;
      status: string;
    }>(
      `UPDATE botbuddy_document_packages
       SET ${sets.join(", ")}, updated_at = NOW()
       WHERE id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING id, title, branch_id, bank_id, status`,
      params
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: "Package not found." }, { status: 404 });
    }
    const updated = res.rows[0];
    clearRagMemoryCache();
    await query("DELETE FROM botbuddy_rag_cache WHERE bank_id = $1", [updated.bank_id]);

    await logAuditEvent({
      actor: auth.user,
      branchId: updated.branch_id,
      action: d.status === "archived" ? "package_archive" : "package_update",
      targetType: "package",
      targetId: id,
      summary:
        d.status === "archived"
          ? `Archived document package "${updated.title}".`
          : `Updated document package "${updated.title}".`,
      metadata: d as Record<string, unknown>,
      ipAddress: getRequestIp(req),
    });

    return NextResponse.json({ updated: true, id, status: updated.status });
  } catch (err) {
    console.error("Update package error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to update package." }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid package ID." }, { status: 400 });
  }

  // Safely deletes package & link rows only — underlying documents & shared bank manuals stay intact!
  const res = await query<{ id: string; title: string; branch_id: string }>(
    `DELETE FROM botbuddy_document_packages
     WHERE id = $1 AND user_id = $2
     RETURNING id, title, branch_id`,
    [id, auth.orgOwnerId]
  );
  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Package not found." }, { status: 404 });
  }
  clearRagMemoryCache();
  await logAuditEvent({
    actor: auth.user,
    branchId: res.rows[0].branch_id,
    action: "package_delete",
    targetType: "package",
    targetId: id,
    summary: `Deleted document package "${res.rows[0].title}" (underlying documents preserved).`,
    ipAddress: getRequestIp(req),
  });
  return NextResponse.json({ deleted: true, id });
}
