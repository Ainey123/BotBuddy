import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, hashPassword, requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

const createUserSchema = z.object({
  branchId: z.string().uuid(),
  username: z
    .string()
    .trim()
    .min(3)
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, "Username may only contain letters, numbers, ., _, and -"),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200).optional().or(z.literal("")),
  password: z.string().min(4, "PIN / password must be at least 4 characters").max(128),
  isActive: z.boolean().optional().default(true),
});

export async function GET(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const branchId = searchParams.get("branchId") || "";
  const params: unknown[] = [];
  const where = ["u.role = 'branch_user'"];
  if (branchId && branchId !== "all") {
    params.push(branchId);
    where.push(`u.branch_id = $${params.length}::uuid`);
  }

  const res = await query<{
    id: string;
    email: string;
    username: string | null;
    full_name: string;
    role: "branch_user";
    branch_id: string | null;
    branch_name: string | null;
    branch_code: string | null;
    bank_name: string | null;
    is_active: boolean;
    last_login_at: Date | null;
    created_at: Date;
  }>(
    `SELECT u.id, u.email, u.username, u.full_name, u.role, u.branch_id,
            br.name AS branch_name, br.branch_code, bk.name AS bank_name,
            u.is_active, u.last_login_at, u.created_at
     FROM botbuddy_users u
     LEFT JOIN botbuddy_branches br ON br.id = u.branch_id
     LEFT JOIN botbuddy_banks bk ON bk.id = br.bank_id
     WHERE ${where.join(" AND ")}
     ORDER BY u.created_at DESC`,
    params
  );

  return NextResponse.json({
    users: res.rows.map((r) => ({
      id: r.id,
      email: r.email,
      username: r.username,
      fullName: r.full_name,
      role: r.role,
      branchId: r.branch_id,
      branchName: r.branch_name,
      branchCode: r.branch_code,
      bankName: r.bank_name,
      isActive: r.is_active !== false,
      lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createUserSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid user details." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const brRes = await query<{ id: string; name: string; branch_code: string }>(
      "SELECT id, name, branch_code FROM botbuddy_branches WHERE id = $1 AND user_id = $2",
      [d.branchId, auth.orgOwnerId]
    );
    if (brRes.rows.length === 0) {
      return NextResponse.json({ error: "Selected branch not found." }, { status: 404 });
    }

    const cleanUsername = d.username.toLowerCase();
    const cleanEmail = (d.email || `${cleanUsername}@branch.botbuddy.local`).toLowerCase();
    const passwordHash = await hashPassword(d.password);

    const ins = await query<{ id: string; created_at: Date }>(
      `INSERT INTO botbuddy_users (
        email, username, password_hash, full_name, role, branch_id,
        is_active, preferred_language, preferred_theme
      )
      VALUES ($1, $2, $3, $4, 'branch_user', $5, $6, 'en', 'dark')
      RETURNING id, created_at`,
      [cleanEmail, cleanUsername, passwordHash, d.fullName, d.branchId, d.isActive]
    );

    await logAuditEvent({
      actor: auth.user,
      branchId: d.branchId,
      action: "user_create",
      targetType: "user",
      targetId: ins.rows[0].id,
      summary: `Created branch user "${cleanUsername}" for ${brRes.rows[0].name} (${brRes.rows[0].branch_code}).`,
      metadata: { username: cleanUsername, fullName: d.fullName },
      ipAddress: getRequestIp(req),
    });

    return NextResponse.json(
      {
        user: {
          id: ins.rows[0].id,
          username: cleanUsername,
          email: cleanEmail,
          fullName: d.fullName,
          role: "branch_user",
          branchId: d.branchId,
          branchName: brRes.rows[0].name,
          branchCode: brRes.rows[0].branch_code,
          isActive: d.isActive,
          lastLoginAt: null,
          createdAt: ins.rows[0].created_at.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === "23505") {
      return NextResponse.json(
        { error: "That username or email is already registered." },
        { status: 409 }
      );
    }
    console.error("Create branch user error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to create branch login." }, { status: 500 });
  }
}
