import { NextRequest, NextResponse } from "next/server";
import { appendAccessibleDocumentsClause } from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";
import type {
  ConversationMode,
  DocumentCategory,
  DocumentLifecycleStatus,
  DocumentSourceFormat,
  DocumentVisibilityScope,
} from "@/types/botbuddy";

function formatDateOnly(val: Date | string | null): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

/**
 * Consolidated single-round-trip bootstrap endpoint for BotBuddy UI.
 * Strictly requires an authenticated session (returns 401 when signed out).
 * For branch users, all banks, branches, packages, and documents are strictly scoped
 * to their server-side authenticated branch — never trusting browser-sent parameters.
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const bankParams: unknown[] = [auth.orgOwnerId];
    const bankDocAccess = appendAccessibleDocumentsClause(auth.user, "d", bankParams);
    let bankFilter = "";
    if (!auth.isSuperAdmin) {
      if (auth.user.bankId) {
        bankParams.push(auth.user.bankId);
        bankFilter = `AND b.id = $${bankParams.length}::uuid`;
      } else {
        bankFilter = "AND FALSE";
      }
    }

    const docParams: unknown[] = [auth.orgOwnerId];
    const docAccess = appendAccessibleDocumentsClause(auth.user, "d", docParams);

    const branchParams: unknown[] = [auth.orgOwnerId];
    const branchDocAccess = appendAccessibleDocumentsClause(auth.user, "d", branchParams);
    let branchFilter = "";
    if (!auth.isSuperAdmin) {
      if (auth.user.branchId) {
        branchParams.push(auth.user.branchId);
        branchFilter = `AND br.id = $${branchParams.length}::uuid`;
      } else {
        branchFilter = "AND FALSE";
      }
    }

    const pkgParams: unknown[] = [auth.orgOwnerId];
    let pkgFilter = "";
    if (!auth.isSuperAdmin) {
      if (auth.user.branchId) {
        pkgParams.push(auth.user.branchId);
        pkgFilter = `AND p.branch_id = $${pkgParams.length}::uuid AND p.status = 'active'`;
      } else {
        pkgFilter = "AND FALSE";
      }
    }

    const [banksRes, branchesRes, pkgsRes, docsRes, convRes] = await Promise.all([
      query<{
        id: string;
        user_id: string;
        name: string;
        short_code: string | null;
        logo_url: string | null;
        description: string | null;
        accent_color: string;
        doc_count: string;
        ready_doc_count: string;
        total_pages: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT
          b.id, b.user_id, b.name, b.short_code, b.logo_url, b.description, b.accent_color,
          b.created_at, b.updated_at,
          COUNT(d.id)::text AS doc_count,
          COUNT(d.id) FILTER (WHERE d.status = 'ready')::text AS ready_doc_count,
          COALESCE(SUM(d.page_count), 0)::text AS total_pages
         FROM botbuddy_banks b
         LEFT JOIN botbuddy_documents d ON d.bank_id = b.id AND d.user_id = $1 AND ${bankDocAccess}
         WHERE b.user_id = $1 ${bankFilter}
         GROUP BY b.id
         ORDER BY b.created_at ASC`,
        bankParams
      ),
      query<{
        id: string;
        bank_id: string;
        bank_name: string;
        name: string;
        branch_code: string;
        location: string;
        cluster: string;
        status: "active" | "inactive";
        primary_username: string | null;
        user_count: string;
        doc_count: string;
        pkg_count: string;
        last_login_at: Date | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT
          br.id, br.bank_id, bk.name AS bank_name, br.name, br.branch_code,
          br.location, br.cluster, br.status, br.created_at, br.updated_at,
          (SELECT u.username FROM botbuddy_users u WHERE u.branch_id = br.id AND u.role = 'branch_user' ORDER BY u.is_active DESC, u.created_at ASC LIMIT 1) AS primary_username,
          (SELECT count(*)::text FROM botbuddy_users u WHERE u.branch_id = br.id AND u.role = 'branch_user') AS user_count,
          (SELECT count(DISTINCT d.id)::text FROM botbuddy_documents d
             WHERE d.user_id = $1 AND ${branchDocAccess}
               AND (
                 d.branch_id = br.id
                 OR EXISTS (SELECT 1 FROM botbuddy_branch_documents bd WHERE bd.document_id = d.id AND bd.branch_id = br.id)
                 OR EXISTS (SELECT 1 FROM botbuddy_package_documents pd JOIN botbuddy_document_packages pk ON pk.id = pd.package_id WHERE pd.document_id = d.id AND pk.branch_id = br.id)
                 OR EXISTS (SELECT 1 FROM botbuddy_document_packages pk WHERE pk.manual_document_id = d.id AND pk.branch_id = br.id)
               )) AS doc_count,
          (SELECT count(*)::text FROM botbuddy_document_packages pk WHERE pk.branch_id = br.id) AS pkg_count,
          (SELECT MAX(u.last_login_at) FROM botbuddy_users u WHERE u.branch_id = br.id) AS last_login_at
         FROM botbuddy_branches br
         JOIN botbuddy_banks bk ON bk.id = br.bank_id
         WHERE br.user_id = $1 ${branchFilter}
         ORDER BY br.status = 'active' DESC, br.created_at DESC`,
        branchParams
      ),
      query<{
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
        boq_count: string;
        lop_count: string;
        supporting_count: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT
          p.id, p.bank_id, bk.name AS bank_name, p.branch_id,
          br.name AS branch_name, br.branch_code,
          p.title, p.description, p.project_ref,
          p.manual_document_id, m.title AS manual_title, m.edition AS manual_edition,
          m.version_number AS manual_version, p.status,
          (SELECT count(*)::text FROM botbuddy_package_documents pd WHERE pd.package_id = p.id AND pd.doc_role = 'boq') AS boq_count,
          (SELECT count(*)::text FROM botbuddy_package_documents pd WHERE pd.package_id = p.id AND pd.doc_role = 'lop') AS lop_count,
          (SELECT count(*)::text FROM botbuddy_package_documents pd WHERE pd.package_id = p.id AND pd.doc_role = 'supporting') AS supporting_count,
          p.created_at, p.updated_at
         FROM botbuddy_document_packages p
         JOIN botbuddy_banks bk ON bk.id = p.bank_id
         JOIN botbuddy_branches br ON br.id = p.branch_id
         LEFT JOIN botbuddy_documents m ON m.id = p.manual_document_id
         WHERE p.user_id = $1 ${pkgFilter}
         ORDER BY p.status = 'active' DESC, p.updated_at DESC
         LIMIT 200`,
        pkgParams
      ),
      query<{
        id: string;
        user_id: string;
        bank_id: string;
        bank_name: string;
        branch_id: string | null;
        branch_name: string | null;
        branch_code: string | null;
        visibility_scope: DocumentVisibilityScope | null;
        source_format: DocumentSourceFormat | null;
        title: string;
        original_filename: string;
        document_family: string | null;
        edition: string;
        version_number: number;
        edition_year: number | null;
        publication_date: Date | string | null;
        lifecycle_status: DocumentLifecycleStatus;
        category: DocumentCategory;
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
         WHERE d.user_id = $1 AND ${docAccess}
         ORDER BY d.lifecycle_status = 'latest' DESC, d.version_number DESC, d.created_at DESC
         LIMIT 200`,
        docParams
      ),
      query<{
        id: string;
        user_id: string;
        branch_id: string | null;
        branch_name: string | null;
        branch_code: string | null;
        package_id: string | null;
        package_title: string | null;
        bank_id: string | null;
        bank_name: string | null;
        compare_bank_id: string | null;
        compare_bank_name: string | null;
        document_id: string | null;
        document_title: string | null;
        compare_document_id: string | null;
        compare_document_title: string | null;
        mode: ConversationMode;
        title: string;
        language: "en" | "ur";
        message_count: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT
          c.*,
          br.name AS branch_name,
          br.branch_code,
          pk.title AS package_title,
          b.name AS bank_name,
          cb.name AS compare_bank_name,
          d.title AS document_title,
          cd.title AS compare_document_title,
          (SELECT count(*)::text FROM botbuddy_messages m WHERE m.conversation_id = c.id) AS message_count
         FROM botbuddy_conversations c
         LEFT JOIN botbuddy_branches br ON br.id = c.branch_id
         LEFT JOIN botbuddy_document_packages pk ON pk.id = c.package_id
         LEFT JOIN botbuddy_banks b ON b.id = c.bank_id
         LEFT JOIN botbuddy_banks cb ON cb.id = c.compare_bank_id
         LEFT JOIN botbuddy_documents d ON d.id = c.document_id
         LEFT JOIN botbuddy_documents cd ON cd.id = c.compare_document_id
         WHERE c.user_id = $1
         ORDER BY c.updated_at DESC
         LIMIT 50`,
        [auth.user.id]
      ),
    ]);

    const banks = banksRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.name,
      shortCode: r.short_code,
      logoUrl: r.logo_url,
      description: r.description,
      accentColor: r.accent_color,
      documentCount: Number(r.doc_count),
      readyDocumentCount: Number(r.ready_doc_count),
      totalPages: Number(r.total_pages),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    }));

    const branches = branchesRes.rows.map((r) => ({
      id: r.id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      name: r.name,
      branchCode: r.branch_code,
      location: r.location,
      cluster: r.cluster,
      status: r.status,
      primaryUsername: r.primary_username,
      userCount: Number(r.user_count || 0),
      documentCount: Number(r.doc_count || 0),
      packageCount: Number(r.pkg_count || 0),
      lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    }));

    const packages = pkgsRes.rows.map((r) => ({
      id: r.id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      branchId: r.branch_id,
      branchName: r.branch_name,
      branchCode: r.branch_code,
      title: r.title,
      description: r.description,
      projectRef: r.project_ref,
      manualDocumentId: r.manual_document_id,
      manualDocumentTitle: r.manual_title,
      manualDocumentEdition: r.manual_edition,
      manualDocumentVersion: r.manual_version,
      status: r.status,
      boqCount: Number(r.boq_count || 0),
      lopCount: Number(r.lop_count || 0),
      supportingCount: Number(r.supporting_count || 0),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    }));

    const documents = docsRes.rows.map((r) => ({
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
    }));

    const conversations = convRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      branchId: r.branch_id,
      branchName: r.branch_name,
      branchCode: r.branch_code,
      packageId: r.package_id,
      packageTitle: r.package_title,
      bankId: r.bank_id,
      bankName: r.bank_name,
      compareBankId: r.compare_bank_id,
      compareBankName: r.compare_bank_name,
      documentId: r.document_id,
      documentTitle: r.document_title,
      compareDocumentId: r.compare_document_id,
      compareDocumentTitle: r.compare_document_title,
      mode: r.mode,
      title: r.title,
      language: r.language === "ur" ? "ur" : "en",
      messageCount: Number(r.message_count),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    }));

    const indexedPages = documents.reduce((acc, d) => acc + d.processedPages, 0);

    return NextResponse.json({
      user: auth.user,
      isOwner: auth.isSuperAdmin,
      stats: {
        totalBanks: banks.length,
        totalDocuments: documents.length,
        totalPackages: packages.length,
        indexedPages,
        totalConversations: conversations.length,
      },
      banks,
      branches,
      packages,
      documents,
      conversations,
    });
  } catch (err) {
    console.error("Workspace bootstrap error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to load workspace." }, { status: 500 });
  }
}
