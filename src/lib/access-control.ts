import { query } from "@/lib/db";
import type { UserProfile } from "@/types/botbuddy";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Single source of truth for strict server-side document access control.
 * - Super Admin: sees every document owned by the organization.
 * - Branch User: sees ONLY approved, non-failed documents explicitly scoped to their
 *   authenticated branch (NEVER derived from browser-sent branchId!) via:
 *     1) `d.branch_id = $branchId`
 *     2) `botbuddy_branch_documents` explicit assignment
 *     3) `botbuddy_package_documents` inside an `active` package of their branch
 *     4) `botbuddy_document_packages.manual_document_id` inside an `active` package of their branch
 *
 * Unassigned global library documents (`branch_id IS NULL`) remain strictly hidden from
 * branch users until explicitly linked by Super Admin.
 */
export function appendAccessibleDocumentsClause(
  user: UserProfile,
  docAlias: string,
  params: unknown[]
): string {
  if (user.role === "super_admin") {
    return "TRUE";
  }
  if (!user.branchId) {
    return "FALSE";
  }
  params.push(user.branchId);
  const idx = params.length;
  return `(
    ${docAlias}.is_approved = TRUE
    AND ${docAlias}.status IN ('ready', 'processing')
    AND (
      ${docAlias}.branch_id = $${idx}::uuid
      OR EXISTS (
        SELECT 1 FROM botbuddy_branch_documents bd
        WHERE bd.document_id = ${docAlias}.id AND bd.branch_id = $${idx}::uuid
      )
      OR EXISTS (
        SELECT 1 FROM botbuddy_package_documents pd
        JOIN botbuddy_document_packages pkg ON pkg.id = pd.package_id
        WHERE pd.document_id = ${docAlias}.id
          AND pkg.branch_id = $${idx}::uuid
          AND pkg.status = 'active'
      )
      OR EXISTS (
        SELECT 1 FROM botbuddy_document_packages pkg
        WHERE pkg.manual_document_id = ${docAlias}.id
          AND pkg.branch_id = $${idx}::uuid
          AND pkg.status = 'active'
      )
    )
  )`;
}

export async function canUserAccessDocument(
  user: UserProfile,
  orgOwnerId: string,
  documentId: string
): Promise<boolean> {
  if (!UUID_REGEX.test(documentId)) return false;
  const params: unknown[] = [documentId, orgOwnerId];
  const accessClause = appendAccessibleDocumentsClause(user, "d", params);
  const res = await query<{ id: string }>(
    `SELECT d.id FROM botbuddy_documents d
     WHERE d.id = $1 AND d.user_id = $2 AND ${accessClause}
     LIMIT 1`,
    params
  );
  return res.rows.length > 0;
}

export async function getAccessibleDocumentIdsSet(
  user: UserProfile,
  orgOwnerId: string
): Promise<Set<string>> {
  const params: unknown[] = [orgOwnerId];
  const accessClause = appendAccessibleDocumentsClause(user, "d", params);
  const res = await query<{ id: string }>(
    `SELECT d.id FROM botbuddy_documents d
     WHERE d.user_id = $1 AND ${accessClause}`,
    params
  );
  return new Set(res.rows.map((r) => r.id));
}

export interface ResolvedPackageScope {
  packageId: string;
  title: string;
  projectRef: string;
  bankId: string;
  bankName: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  status: string;
  manualDocumentId: string | null;
  manualDocumentTitle: string | null;
  manualDocumentEdition: string | null;
  boqIds: string[];
  manualIds: string[];
  lopIds: string[];
  supportingIds: string[];
  allIds: string[];
  roleByDocId: Map<string, "boq" | "manual" | "lop" | "supporting">;
}

/**
 * Loads a package's linked documents strictly checking tenant & branch authorization.
 * Returns null if the package doesn't exist or belongs to another branch (or is inactive for branch users).
 */
export async function resolvePackageScopeForUser(
  user: UserProfile,
  orgOwnerId: string,
  packageId: string
): Promise<ResolvedPackageScope | null> {
  if (!UUID_REGEX.test(packageId)) return null;

  const pkgParams: unknown[] = [packageId, orgOwnerId];
  let branchCheck = "";
  if (user.role !== "super_admin") {
    if (!user.branchId) return null;
    pkgParams.push(user.branchId);
    branchCheck = `AND p.branch_id = $${pkgParams.length}::uuid AND p.status = 'active'`;
  }

  const pkgRes = await query<{
    id: string;
    title: string;
    project_ref: string;
    bank_id: string;
    bank_name: string;
    branch_id: string;
    branch_name: string;
    branch_code: string;
    status: string;
    manual_document_id: string | null;
    manual_title: string | null;
    manual_edition: string | null;
  }>(
    `SELECT p.id, p.title, p.project_ref, p.bank_id, bk.name AS bank_name,
            p.branch_id, br.name AS branch_name, br.branch_code, p.status,
            p.manual_document_id, m.title AS manual_title, m.edition AS manual_edition
     FROM botbuddy_document_packages p
     JOIN botbuddy_banks bk ON bk.id = p.bank_id
     JOIN botbuddy_branches br ON br.id = p.branch_id
     LEFT JOIN botbuddy_documents m ON m.id = p.manual_document_id
     WHERE p.id = $1 AND p.user_id = $2 ${branchCheck}
     LIMIT 1`,
    pkgParams
  );

  if (pkgRes.rows.length === 0) return null;
  const pkg = pkgRes.rows[0];

  const linksRes = await query<{
    document_id: string;
    doc_role: "boq" | "manual" | "lop" | "supporting";
  }>(
    `SELECT pd.document_id, pd.doc_role
     FROM botbuddy_package_documents pd
     JOIN botbuddy_documents d ON d.id = pd.document_id
     WHERE pd.package_id = $1
       AND d.is_approved = TRUE
       AND d.status IN ('ready', 'processing')
     ORDER BY pd.sort_order ASC, pd.created_at ASC`,
    [pkg.id]
  );

  const boqSet = new Set<string>();
  const manualSet = new Set<string>();
  const lopSet = new Set<string>();
  const supportingSet = new Set<string>();
  const roleByDocId = new Map<string, "boq" | "manual" | "lop" | "supporting">();

  if (pkg.manual_document_id) {
    manualSet.add(pkg.manual_document_id);
    roleByDocId.set(pkg.manual_document_id, "manual");
  }

  for (const l of linksRes.rows) {
    if (l.doc_role === "boq") {
      boqSet.add(l.document_id);
      roleByDocId.set(l.document_id, "boq");
    } else if (l.doc_role === "manual") {
      manualSet.add(l.document_id);
      roleByDocId.set(l.document_id, "manual");
    } else if (l.doc_role === "lop") {
      lopSet.add(l.document_id);
      roleByDocId.set(l.document_id, "lop");
    } else {
      supportingSet.add(l.document_id);
      roleByDocId.set(l.document_id, "supporting");
    }
  }

  const allIds = Array.from(
    new Set([...boqSet, ...manualSet, ...lopSet, ...supportingSet])
  );

  return {
    packageId: pkg.id,
    title: pkg.title,
    projectRef: pkg.project_ref,
    bankId: pkg.bank_id,
    bankName: pkg.bank_name,
    branchId: pkg.branch_id,
    branchName: pkg.branch_name,
    branchCode: pkg.branch_code,
    status: pkg.status,
    manualDocumentId: pkg.manual_document_id,
    manualDocumentTitle: pkg.manual_title,
    manualDocumentEdition: pkg.manual_edition,
    boqIds: Array.from(boqSet),
    manualIds: Array.from(manualSet),
    lopIds: Array.from(lopSet),
    supportingIds: Array.from(supportingSet),
    allIds,
    roleByDocId,
  };
}
