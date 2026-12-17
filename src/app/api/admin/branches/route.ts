import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, hashPassword, requireSuperAdmin } from "@/lib/auth";
import { query, withUserTransaction } from "@/lib/db";

const createBranchSchema = z.object({
  bankId: z.string().uuid(),
  name: z.string().trim().min(2).max(160),
  branchCode: z.string().trim().min(1).max(40),
  location: z.string().trim().max(200).optional().default(""),
  cluster: z.string().trim().max(120).optional().default(""),
  status: z.enum(["active", "inactive"]).optional().default("active"),
  // Optional initial branch login credentials
  username: z
    .string()
    .trim()
    .min(3)
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, "Username may only contain letters, numbers, ., _, and -")
    .optional()
    .or(z.literal("")),
  initialPassword: z
    .string()
    .min(4, "PIN / password must be at least 4 characters")
    .max(128)
    .optional()
    .or(z.literal("")),
  userFullName: z.string().trim().max(120).optional(),
});

export async function GET(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim().toLowerCase();
  const bankId = searchParams.get("bankId") || "";
  const status = searchParams.get("status") || "";

  const params: unknown[] = [auth.orgOwnerId];
  const where = ["br.user_id = $1"];
  if (bankId && bankId !== "all") {
    params.push(bankId);
    where.push(`br.bank_id = $${params.length}::uuid`);
  }
  if (status === "active" || status === "inactive") {
    params.push(status);
    where.push(`br.status = $${params.length}`);
  }

  const res = await query<{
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
      br.location, br.cluster, br.status,
      (SELECT u.username FROM botbuddy_users u
       WHERE u.branch_id = br.id AND u.role = 'branch_user'
       ORDER BY u.created_at ASC LIMIT 1) AS primary_username,
      (SELECT count(*)::text FROM botbuddy_users u
       WHERE u.branch_id = br.id AND u.role = 'branch_user') AS user_count,
      (SELECT count(DISTINCT d.id)::text FROM botbuddy_documents d
       WHERE d.user_id = br.user_id AND (
         d.branch_id = br.id
         OR EXISTS (SELECT 1 FROM botbuddy_branch_documents bd WHERE bd.document_id = d.id AND bd.branch_id = br.id)
         OR EXISTS (
           SELECT 1 FROM botbuddy_package_documents pd
           JOIN botbuddy_document_packages pkg ON pkg.id = pd.package_id
           WHERE pd.document_id = d.id AND pkg.branch_id = br.id
         )
         OR EXISTS (
           SELECT 1 FROM botbuddy_document_packages pkg
           WHERE pkg.manual_document_id = d.id AND pkg.branch_id = br.id
         )
       )) AS doc_count,
      (SELECT count(*)::text FROM botbuddy_document_packages p WHERE p.branch_id = br.id) AS pkg_count,
      (SELECT MAX(u.last_login_at) FROM botbuddy_users u WHERE u.branch_id = br.id) AS last_login_at,
      br.created_at, br.updated_at
     FROM botbuddy_branches br
     JOIN botbuddy_banks bk ON bk.id = br.bank_id
     WHERE ${where.join(" AND ")}
     ORDER BY br.created_at DESC`,
    params
  );

  let branches = res.rows.map((r) => ({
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

  if (q) {
    branches = branches.filter((b) =>
      [b.name, b.branchCode, b.bankName, b.location, b.cluster, b.primaryUsername || ""]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }

  return NextResponse.json({ branches });
}

export async function POST(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createBranchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid branch details." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const bankRes = await query<{ id: string; name: string }>(
      "SELECT id, name FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
      [d.bankId, auth.orgOwnerId]
    );
    if (bankRes.rows.length === 0) {
      return NextResponse.json({ error: "Selected bank not found." }, { status: 404 });
    }

    const codeUpper = d.branchCode.toUpperCase();
    const wantLogin = Boolean(d.username && d.username.trim());
    if (wantLogin && (!d.initialPassword || d.initialPassword.length < 4)) {
      return NextResponse.json(
        { error: "Initial PIN / password must be at least 4 characters when creating a branch login." },
        { status: 400 }
      );
    }

    const passwordHash = wantLogin && d.initialPassword
      ? await hashPassword(d.initialPassword)
      : null;

    const result = await withUserTransaction(auth.orgOwnerId, async (client) => {
      const brIns = await client.query<{
        id: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO botbuddy_branches (
          user_id, bank_id, name, branch_code, location, cluster, status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, created_at, updated_at`,
        [auth.orgOwnerId, d.bankId, d.name, codeUpper, d.location, d.cluster, d.status]
      );
      const branchId = brIns.rows[0].id;

      let createdUser: { id: string; username: string; email: string } | null = null;
      if (wantLogin && d.username && passwordHash) {
        const cleanUsername = d.username.trim().toLowerCase();
        const syntheticEmail = `${cleanUsername}@branch.botbuddy.local`;
        const uIns = await client.query<{ id: string }>(
          `INSERT INTO botbuddy_users (
            email, username, password_hash, full_name, role, branch_id,
            is_active, preferred_language, preferred_theme
          )
          VALUES ($1, $2, $3, $4, 'branch_user', $5, TRUE, 'en', 'dark')
          RETURNING id`,
          [
            syntheticEmail,
            cleanUsername,
            passwordHash,
            d.userFullName?.trim() || `${d.name} (${codeUpper})`,
            branchId,
          ]
        );
        createdUser = { id: uIns.rows[0].id, username: cleanUsername, email: syntheticEmail };
      }

      return { branchId, brRow: brIns.rows[0], createdUser };
    });

    const ip = getRequestIp(req);
    await logAuditEvent({
      actor: auth.user,
      branchId: result.branchId,
      action: "branch_create",
      targetType: "branch",
      targetId: result.branchId,
      summary: `Created branch "${d.name}" (${codeUpper}) under ${bankRes.rows[0].name}.`,
      metadata: {
        bankName: bankRes.rows[0].name,
        branchCode: codeUpper,
        location: d.location,
        cluster: d.cluster,
        status: d.status,
      },
      ipAddress: ip,
    });

    if (result.createdUser) {
      await logAuditEvent({
        actor: auth.user,
        branchId: result.branchId,
        action: "user_create",
        targetType: "user",
        targetId: result.createdUser.id,
        summary: `Created initial branch login "${result.createdUser.username}" for ${d.name} (${codeUpper}).`,
        metadata: { username: result.createdUser.username },
        ipAddress: ip,
      });
    }

    return NextResponse.json(
      {
        branch: {
          id: result.branchId,
          bankId: d.bankId,
          bankName: bankRes.rows[0].name,
          name: d.name,
          branchCode: codeUpper,
          location: d.location,
          cluster: d.cluster,
          status: d.status,
          primaryUsername: result.createdUser?.username || null,
          userCount: result.createdUser ? 1 : 0,
          documentCount: 0,
          packageCount: 0,
          lastLoginAt: null,
          createdAt: result.brRow.created_at.toISOString(),
          updatedAt: result.brRow.updated_at.toISOString(),
        },
        createdUser: result.createdUser
          ? { id: result.createdUser.id, username: result.createdUser.username }
          : null,
      },
      { status: 201 }
    );
  } catch (err) {
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === "23505") {
      const detail = (err as { detail?: string })?.detail || "";
      return NextResponse.json(
        {
          error: detail.includes("username") || detail.includes("email")
            ? "That login username is already taken. Choose a unique username."
            : "A branch with that Branch Code already exists for this bank.",
        },
        { status: 409 }
      );
    }
    console.error("Create branch error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to create branch." }, { status: 500 });
  }
}
