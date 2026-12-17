import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { UUID_REGEX } from "@/lib/access-control";
import { logAuditEvent } from "@/lib/audit";
import {
  getRequestIp,
  hashPassword,
  requireSuperAdmin,
  revokeUserSessions,
} from "@/lib/auth";
import { query } from "@/lib/db";

const patchUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  isActive: z.boolean().optional(),
  branchId: z.string().uuid().optional(),
  newPassword: z.string().min(4, "PIN / password must be at least 4 characters").max(128).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid user ID." }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = patchUserSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid user update." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const sets: string[] = [];
    const params: unknown[] = [];
    if (d.fullName !== undefined) {
      params.push(d.fullName);
      sets.push(`full_name = $${params.length}`);
    }
    if (d.isActive !== undefined) {
      params.push(d.isActive);
      sets.push(`is_active = $${params.length}`);
    }
    if (d.branchId !== undefined) {
      params.push(d.branchId);
      sets.push(`branch_id = $${params.length}::uuid`);
    }
    if (d.newPassword) {
      const hash = await hashPassword(d.newPassword);
      params.push(hash);
      sets.push(`password_hash = $${params.length}`);
    }

    if (sets.length === 0) {
      return NextResponse.json({ error: "No fields provided." }, { status: 400 });
    }

    params.push(id);
    const res = await query<{
      id: string;
      username: string | null;
      email: string;
      branch_id: string | null;
      is_active: boolean;
    }>(
      `UPDATE botbuddy_users
       SET ${sets.join(", ")}, updated_at = NOW()
       WHERE id = $${params.length} AND role = 'branch_user'
       RETURNING id, username, email, branch_id, is_active`,
      params
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: "Branch user not found." }, { status: 404 });
    }

    const target = res.rows[0];
    if (d.newPassword || d.isActive === false || d.branchId !== undefined) {
      await revokeUserSessions(id);
    }

    await logAuditEvent({
      actor: auth.user,
      branchId: target.branch_id,
      action: d.newPassword ? "password_reset" : "user_update",
      targetType: "user",
      targetId: id,
      summary: d.newPassword
        ? `Reset password for branch user "${target.username || target.email}" and revoked active sessions.`
        : `Updated branch user "${target.username || target.email}" (active=${target.is_active}).`,
      metadata: { isActive: d.isActive, branchChanged: Boolean(d.branchId) },
      ipAddress: getRequestIp(req),
    });

    return NextResponse.json({ updated: true, id, isActive: target.is_active });
  } catch (err) {
    console.error("Update user error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to update branch user." }, { status: 500 });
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
    return NextResponse.json({ error: "Invalid user ID." }, { status: 400 });
  }
  if (id === auth.user.id) {
    return NextResponse.json({ error: "Cannot delete Super Admin account." }, { status: 400 });
  }

  await revokeUserSessions(id);
  const res = await query<{ id: string; username: string | null; branch_id: string | null }>(
    "DELETE FROM botbuddy_users WHERE id = $1 AND role = 'branch_user' RETURNING id, username, branch_id",
    [id]
  );
  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Branch user not found." }, { status: 404 });
  }
  await logAuditEvent({
    actor: auth.user,
    branchId: res.rows[0].branch_id,
    action: "user_update",
    targetType: "user",
    targetId: id,
    summary: `Deleted branch user "${res.rows[0].username || id}".`,
    ipAddress: getRequestIp(req),
  });
  return NextResponse.json({ deleted: true, id });
}
