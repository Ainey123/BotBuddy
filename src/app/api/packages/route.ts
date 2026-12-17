import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { UUID_REGEX } from "@/lib/access-control";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, requireAuth, requireSuperAdmin } from "@/lib/auth";
import { query, withUserTransaction } from "@/lib/db";

const createPackageSchema = z.object({
  bankId: z.string().uuid(),
  branchId: z.string().uuid(),
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(1500).optional().default(""),
  projectRef: z.string().trim().max(80).optional().default(""),
  manualDocumentId: z.string().uuid().optional().nullable(),
  status: z.enum(["active", "archived", "draft"]).optional().default("active"),
  documentLinks: z
    .array(
      z.object({
        documentId: z.string().uuid(),
        docRole: z.enum(["boq", "manual", "lop", "supporting"]),
        notes: z.string().max(300).optional().nullable(),
      })
    )
    .max(50)
    .optional()
    .default([]),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const bankId = searchParams.get("bankId") || "";
  const status = searchParams.get("status") || "";
  const requestedBranchId = searchParams.get("branchId") || "";

  const params: unknown[] = [auth.orgOwnerId];
  const where = ["p.user_id = $1"];

  // STRICT SERVER-SIDE BRANCH ISOLATION: NEVER trust browser-sent branchId for branch users!
  if (auth.user.role === "branch_user") {
    if (!auth.user.branchId) {
      return NextResponse.json({ packages: [] });
    }
    params.push(auth.user.branchId);
    where.push(`p.branch_id = $${params.length}::uuid`);
    where.push(`p.status = 'active'`);
  } else {
    if (requestedBranchId && requestedBranchId !== "all" && UUID_REGEX.test(requestedBranchId)) {
      params.push(requestedBranchId);
      where.push(`p.branch_id = $${params.length}::uuid`);
    }
    if (bankId && bankId !== "all" && UUID_REGEX.test(bankId)) {
      params.push(bankId);
      where.push(`p.bank_id = $${params.length}::uuid`);
    }
    if (status === "active" || status === "archived" || status === "draft") {
      params.push(status);
      where.push(`p.status = $${params.length}`);
    }
  }

  const res = await query<{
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
     WHERE ${where.join(" AND ")}
     ORDER BY p.status = 'active' DESC, p.updated_at DESC`,
    params
  );

  return NextResponse.json({
    packages: res.rows.map((r) => ({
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
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createPackageSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid package details." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const brRes = await query<{ id: string; name: string; branch_code: string; bank_id: string }>(
      "SELECT id, name, branch_code, bank_id FROM botbuddy_branches WHERE id = $1 AND user_id = $2",
      [d.branchId, auth.orgOwnerId]
    );
    if (brRes.rows.length === 0) {
      return NextResponse.json({ error: "Selected branch not found." }, { status: 404 });
    }
    const branch = brRes.rows[0];
    const resolvedBankId = branch.bank_id || d.bankId;

    const created = await withUserTransaction(auth.orgOwnerId, async (client) => {
      const ins = await client.query<{ id: string; created_at: Date; updated_at: Date }>(
        `INSERT INTO botbuddy_document_packages (
          user_id, bank_id, branch_id, title, description, project_ref,
          manual_document_id, status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, created_at, updated_at`,
        [
          auth.orgOwnerId,
          resolvedBankId,
          d.branchId,
          d.title,
          d.description,
          d.projectRef,
          d.manualDocumentId || null,
          d.status,
        ]
      );
      const pkgId = ins.rows[0].id;

      for (let i = 0; i < d.documentLinks.length; i++) {
        const link = d.documentLinks[i];
        await client.query(
          `INSERT INTO botbuddy_package_documents (package_id, document_id, doc_role, sort_order, notes)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (package_id, document_id, doc_role) DO NOTHING`,
          [pkgId, link.documentId, link.docRole, i, link.notes || null]
        );
      }

      return { id: pkgId, createdAt: ins.rows[0].created_at, updatedAt: ins.rows[0].updated_at };
    });

    await logAuditEvent({
      actor: auth.user,
      branchId: d.branchId,
      action: "package_create",
      targetType: "package",
      targetId: created.id,
      summary: `Created document package "${d.title}" (${d.projectRef || "no ref"}) for ${branch.name} (${branch.branch_code}).`,
      metadata: {
        projectRef: d.projectRef,
        manualLinked: Boolean(d.manualDocumentId),
        linkedDocCount: d.documentLinks.length,
      },
      ipAddress: getRequestIp(req),
    });

    return NextResponse.json(
      {
        package: {
          id: created.id,
          bankId: resolvedBankId,
          branchId: d.branchId,
          title: d.title,
          description: d.description,
          projectRef: d.projectRef,
          manualDocumentId: d.manualDocumentId || null,
          status: d.status,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("Create package error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to create document package." }, { status: 500 });
  }
}
