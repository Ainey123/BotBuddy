import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAccessibleDocumentsClause, UUID_REGEX } from "@/lib/access-control";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, requireAuth, requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

const MAX_FILE_SIZE_BYTES = 260 * 1024 * 1024; // 260 MB

const CATEGORY_VALUES = [
  "architectural_manual",
  "boq",
  "technical_spec",
  "material_spec",
  "electrical_manual",
  "furniture_spec",
  "construction_drawing",
  "other",
] as const;

const createDocumentSchema = z.object({
  bankId: z.string().uuid(),
  branchId: z.string().uuid().optional().nullable(),
  packageId: z.string().uuid().optional().nullable(),
  docRole: z.enum(["boq", "manual", "lop", "supporting"]).optional().nullable(),
  title: z.string().trim().min(2).max(240),
  originalFilename: z.string().trim().min(1).max(260),
  documentFamily: z.string().trim().min(2).max(200).optional(),
  edition: z.string().trim().min(1).max(120).optional().default("1st Edition"),
  versionNumber: z.number().int().min(1).max(1000).optional(),
  editionYear: z.number().int().min(1990).max(2100).optional().nullable(),
  publicationDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable()
    .or(z.literal("")),
  lifecycleStatus: z.enum(["latest", "archived", "draft"]).optional().default("latest"),
  category: z.enum(CATEGORY_VALUES).optional().default("architectural_manual"),
  documentType: z.string().trim().min(1).max(60).optional(),
  isApproved: z.boolean().optional().default(true),
  fileHash: z.string().trim().min(16).max(128),
  fileSizeBytes: z.number().int().positive().max(MAX_FILE_SIZE_BYTES),
  pageCount: z.number().int().min(1).max(5000),
  storageKey: z.string().trim().max(1000).optional().nullable(),
  allowDuplicate: z.boolean().optional().default(false),
});

function inferDocumentType(category: string): string {
  switch (category) {
    case "boq":
      return "boq";
    case "architectural_manual":
    case "electrical_manual":
      return "manual";
    case "technical_spec":
    case "material_spec":
    case "furniture_spec":
      return "specification";
    case "construction_drawing":
      return "drawing";
    default:
      return "other";
  }
}

function inferDocRole(category: string): "boq" | "manual" | "lop" | "supporting" {
  if (category === "boq") return "boq";
  if (category === "construction_drawing") return "lop";
  if (category === "architectural_manual" || category === "electrical_manual") return "manual";
  return "supporting";
}

function inferFamilyName(title: string): string {
  return (
    title
      .replace(/\b(?:first|second|third|fourth|fifth|\d+(?:st|nd|rd|th))\s+edition\b/gi, "")
      .replace(/\b(?:v|ver|version|rev|edition)\s*\.?\s*\d+(?:\.\d+)?\b/gi, "")
      .replace(/\b(19|20)\d{2}\b/g, "")
      .replace(/[-–—_()]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || title.trim()
  );
}

function formatDateOnly(val: Date | string | null): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(req.url);
    const bankId = searchParams.get("bankId");
    const status = searchParams.get("status");
    const category = searchParams.get("category");
    const lifecycleStatus = searchParams.get("lifecycleStatus");
    const documentFamily = searchParams.get("documentFamily");
    const requestedBranchId = searchParams.get("branchId");
    const visibilityScope = searchParams.get("visibilityScope");
    const search = searchParams.get("q")?.trim();
    const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(
      100,
      Math.max(1, Number.parseInt(searchParams.get("pageSize") || "50", 10) || 50)
    );
    const offset = (page - 1) * pageSize;

    const params: unknown[] = [auth.orgOwnerId];
    const accessClause = appendAccessibleDocumentsClause(auth.user, "d", params);
    const where: string[] = ["d.user_id = $1", accessClause];

    if (bankId && bankId !== "all" && UUID_REGEX.test(bankId)) {
      params.push(bankId);
      where.push(`d.bank_id = $${params.length}`);
    }
    if (auth.isSuperAdmin) {
      if (requestedBranchId === "library") {
        where.push(`d.branch_id IS NULL`);
      } else if (requestedBranchId && requestedBranchId !== "all" && UUID_REGEX.test(requestedBranchId)) {
        params.push(requestedBranchId);
        const bi = params.length;
        where.push(`(
          d.branch_id = $${bi}::uuid
          OR EXISTS (SELECT 1 FROM botbuddy_branch_documents bd WHERE bd.document_id = d.id AND bd.branch_id = $${bi}::uuid)
          OR EXISTS (SELECT 1 FROM botbuddy_package_documents pd JOIN botbuddy_document_packages pk ON pk.id = pd.package_id WHERE pd.document_id = d.id AND pk.branch_id = $${bi}::uuid)
          OR EXISTS (SELECT 1 FROM botbuddy_document_packages pk WHERE pk.manual_document_id = d.id AND pk.branch_id = $${bi}::uuid)
        )`);
      }
      if (visibilityScope === "library" || visibilityScope === "branch") {
        params.push(visibilityScope);
        where.push(`d.visibility_scope = $${params.length}`);
      }
    }
    if (status && status !== "all") {
      params.push(status);
      where.push(`d.status = $${params.length}`);
    }
    if (category && category !== "all") {
      params.push(category);
      where.push(`d.category = $${params.length}`);
    }
    if (lifecycleStatus && lifecycleStatus !== "all") {
      params.push(lifecycleStatus);
      where.push(`d.lifecycle_status = $${params.length}`);
    }
    if (documentFamily) {
      params.push(documentFamily);
      where.push(`d.document_family = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      where.push(
        `(d.title ILIKE $${params.length} OR d.edition ILIKE $${params.length} OR COALESCE(d.document_family, '') ILIKE $${params.length} OR d.original_filename ILIKE $${params.length} OR b.name ILIKE $${params.length} OR COALESCE(br.name, '') ILIKE $${params.length})`
      );
    }

    const countRes = await query<{ total: string }>(
      `SELECT count(*)::text AS total
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       LEFT JOIN botbuddy_branches br ON br.id = d.branch_id
       WHERE ${where.join(" AND ")}`,
      params
    );

    params.push(pageSize, offset);
    const res = await query<{
      id: string;
      user_id: string;
      bank_id: string;
      bank_name: string;
      branch_id: string | null;
      branch_name: string | null;
      branch_code: string | null;
      visibility_scope: "library" | "branch" | null;
      source_format: "pdf" | "xls" | "xlsx" | null;
      title: string;
      original_filename: string;
      document_family: string | null;
      edition: string;
      version_number: number;
      edition_year: number | null;
      publication_date: Date | string | null;
      lifecycle_status: "latest" | "archived" | "draft";
      category: (typeof CATEGORY_VALUES)[number];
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
      metadata: Record<string, unknown>;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT
        d.*, b.name AS bank_name, br.name AS branch_name, br.branch_code,
        (SELECT count(*)::text FROM botbuddy_boq_items bi WHERE bi.document_id = d.id) AS boq_item_count,
        (SELECT count(*)::text FROM botbuddy_document_worksheets dw WHERE dw.document_id = d.id) AS worksheet_count
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       LEFT JOIN botbuddy_branches br ON br.id = d.branch_id
       WHERE ${where.join(" AND ")}
       ORDER BY d.lifecycle_status = 'latest' DESC, d.version_number DESC, d.created_at DESC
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
        branchId: r.branch_id,
        branchName: r.branch_name,
        branchCode: r.branch_code,
        visibilityScope: r.visibility_scope || (r.branch_id ? "branch" : "library"),
        sourceFormat: r.source_format || "pdf",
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
  const auth = await requireSuperAdmin(req);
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
      return NextResponse.json({ error: "Only PDF files are accepted on this endpoint." }, { status: 400 });
    }

    const bankCheck = await query<{ id: string; name: string }>(
      "SELECT id, name FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
      [data.bankId, auth.orgOwnerId]
    );
    if (bankCheck.rows.length === 0) {
      return NextResponse.json({ error: "Selected bank not found." }, { status: 404 });
    }

    let resolvedBranchId = data.branchId || null;
    if (data.packageId) {
      const pkgCheck = await query<{ id: string; branch_id: string }>(
        "SELECT id, branch_id FROM botbuddy_document_packages WHERE id = $1 AND user_id = $2",
        [data.packageId, auth.orgOwnerId]
      );
      if (pkgCheck.rows.length === 0) {
        return NextResponse.json({ error: "Selected package not found." }, { status: 404 });
      }
      if (!resolvedBranchId && data.docRole !== "manual") {
        resolvedBranchId = pkgCheck.rows[0].branch_id;
      }
    }

    if (resolvedBranchId) {
      const brCheck = await query<{ id: string }>(
        "SELECT id FROM botbuddy_branches WHERE id = $1 AND user_id = $2",
        [resolvedBranchId, auth.orgOwnerId]
      );
      if (brCheck.rows.length === 0) {
        return NextResponse.json({ error: "Selected branch not found." }, { status: 404 });
      }
    }

    if (!data.allowDuplicate) {
      const dupCheck = await query<{
        id: string;
        title: string;
        edition: string;
        status: string;
        page_count: number;
      }>(
        `SELECT id, title, edition, status, page_count
         FROM botbuddy_documents
         WHERE user_id = $1 AND bank_id = $2
           AND COALESCE(branch_id::text, '') = COALESCE($3::text, '')
           AND file_hash = $4 AND status <> 'failed'
         LIMIT 1`,
        [auth.orgOwnerId, data.bankId, resolvedBranchId, data.fileHash]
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

    const familyName = (data.documentFamily || "").trim() || inferFamilyName(data.title);
    const docType = (data.documentType || "").trim() || inferDocumentType(data.category);
    const pubDate = data.publicationDate ? data.publicationDate : null;
    const visibilityScope = resolvedBranchId ? "branch" : "library";

    const familyRes = await query<{ max_ver: string | null }>(
      `SELECT MAX(version_number)::text AS max_ver
       FROM botbuddy_documents
       WHERE user_id = $1 AND bank_id = $2
         AND COALESCE(branch_id::text, '') = COALESCE($3::text, '')
         AND LOWER(COALESCE(document_family, title)) = LOWER($4)
         AND status <> 'failed'`,
      [auth.orgOwnerId, data.bankId, resolvedBranchId, familyName]
    );
    const existingMaxVersion = Number(familyRes.rows[0]?.max_ver || 0);
    const resolvedVersionNumber =
      data.versionNumber ?? (existingMaxVersion > 0 ? existingMaxVersion + 1 : 1);

    let resolvedLifecycle: "latest" | "archived" | "draft" = data.lifecycleStatus;
    if (resolvedLifecycle === "latest" && existingMaxVersion > 0) {
      if (resolvedVersionNumber >= existingMaxVersion) {
        await query(
          `UPDATE botbuddy_documents
           SET lifecycle_status = 'archived', updated_at = NOW()
           WHERE user_id = $1
             AND bank_id = $2
             AND COALESCE(branch_id::text, '') = COALESCE($3::text, '')
             AND LOWER(COALESCE(document_family, title)) = LOWER($4)
             AND lifecycle_status = 'latest'`,
          [auth.orgOwnerId, data.bankId, resolvedBranchId, familyName]
        );
      } else {
        resolvedLifecycle = "archived";
      }
    }

    const created = await query<{ id: string; created_at: Date; updated_at: Date }>(
      `INSERT INTO botbuddy_documents (
        user_id, bank_id, branch_id, visibility_scope, source_format,
        title, original_filename, document_family,
        edition, version_number, edition_year, publication_date,
        lifecycle_status, category, document_type, is_approved,
        file_hash, file_size_bytes, mime_type, storage_key, storage_provider,
        page_count, status
      )
      VALUES (
        $1, $2, $3, $4, 'pdf',
        $5, $6, $7,
        $8, $9, $10, $11::date,
        $12, $13, $14, $15,
        $16, $17, 'application/pdf', $18, 'vercel_blob',
        $19, 'processing'
      )
      RETURNING id, created_at, updated_at`,
      [
        auth.orgOwnerId,
        data.bankId,
        resolvedBranchId,
        visibilityScope,
        data.title,
        data.originalFilename,
        familyName,
        data.edition,
        resolvedVersionNumber,
        data.editionYear ?? (pubDate ? Number.parseInt(pubDate.slice(0, 4), 10) : null),
        pubDate,
        resolvedLifecycle,
        data.category,
        docType,
        data.isApproved,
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
      [auth.orgOwnerId, data.bankId, docId, data.pageCount]
    );

    if (data.packageId) {
      const role = data.docRole || inferDocRole(data.category);
      await query(
        `INSERT INTO botbuddy_package_documents (package_id, document_id, doc_role)
         VALUES ($1, $2, $3)
         ON CONFLICT (package_id, document_id, doc_role) DO NOTHING`,
        [data.packageId, docId, role]
      );
      if (role === "manual") {
        await query(
          `UPDATE botbuddy_document_packages
           SET manual_document_id = $1, updated_at = NOW()
           WHERE id = $2 AND user_id = $3`,
          [docId, data.packageId, auth.orgOwnerId]
        );
      } else {
        await query(
          "UPDATE botbuddy_document_packages SET updated_at = NOW() WHERE id = $1",
          [data.packageId]
        );
      }
    }

    await logAuditEvent({
      actor: auth.user,
      branchId: resolvedBranchId,
      action: "document_upload",
      targetType: "document",
      targetId: docId,
      summary: `Initialized PDF upload "${data.title}" (${data.edition}, ${data.pageCount} pages, ${data.category}).`,
      metadata: {
        bankName: bankCheck.rows[0].name,
        category: data.category,
        visibilityScope,
        packageId: data.packageId || null,
        pageCount: data.pageCount,
      },
      ipAddress: getRequestIp(req),
    });

    return NextResponse.json(
      {
        document: {
          id: docId,
          bankId: data.bankId,
          bankName: bankCheck.rows[0].name,
          branchId: resolvedBranchId,
          visibilityScope,
          sourceFormat: "pdf",
          title: data.title,
          originalFilename: data.originalFilename,
          documentFamily: familyName,
          edition: data.edition,
          versionNumber: resolvedVersionNumber,
          editionYear: data.editionYear ?? null,
          publicationDate: pubDate,
          lifecycleStatus: resolvedLifecycle,
          category: data.category,
          documentType: docType,
          isApproved: data.isApproved,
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
