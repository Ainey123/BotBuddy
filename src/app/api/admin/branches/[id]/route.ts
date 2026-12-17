import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { UUID_REGEX } from "@/lib/access-control";
import { logAuditEvent } from "@/lib/audit";
import {
  getRequestIp,
  requireSuperAdmin,
  revokeBranchSessions,
} from "@/lib/auth";
import { query } from "@/lib/db";

const updateBranchSchema = z.object({
  bankId: z.string().uuid().optional(),
  name: z.string().trim().min(2).max(160).optional(),
  branchCode: z.string().trim().min(1).max(40).optional(),
  location: z.string().trim().max(200).optional(),
  cluster: z.string().trim().max(120).optional(),
  status: z.enum(["active", "inactive"]).optional(),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Invalid branch ID." }, { status: 400 });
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
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT br.*, bk.name AS bank_name
     FROM botbuddy_branches br
     JOIN botbuddy_banks bk ON bk.id = br.bank_id
     WHERE br.id = $1 AND br.user_id = $2`,
    [id, auth.orgOwnerId]
  );
  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Branch not found." }, { status: 404 });
  }
  const r = res.rows[0];
  return NextResponse.json({
    branch: {
      id: r.id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      name: r.name,
      branchCode: r.branch_code,
      location: r.location,
      cluster: r.cluster,
      status: r.status,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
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
    return NextResponse.json({ error: "Invalid branch ID." }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = updateBranchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid branch update." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const sets: string[] = [];
    const params: unknown[] = [];
    if (d.bankId !== undefined) {
      params.push(d.bankId);
      sets.push(`bank_id = $${params.length}::uuid`);
    }
    if (d.name !== undefined) {
      params.push(d.name);
      sets.push(`name = $${params.length}`);
    }
    if (d.branchCode !== undefined) {
      params.push(d.branchCode.toUpperCase());
      sets.push(`branch_code = $${params.length}`);
    }
    if (d.location !== undefined) {
      params.push(d.location);
      sets.push(`location = $${params.length}`);
    }
    if (d.cluster !== undefined) {
      params.push(d.cluster);
      sets.push(`cluster = $${params.length}`);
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
      name: string;
      branch_code: string;
      status: "active" | "inactive";
    }>(
      `UPDATE botbuddy_branches
       SET ${sets.join(", ")}, updated_at = NOW()
       WHERE id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING id, name, branch_code, status`,
      params
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: "Branch not found." }, { status: 404 });
    }
    const updated = res.rows[0];

    // Immediately terminate all active sessions for users of a deactivated branch
    if (d.status === "inactive") {
      await revokeBranchSessions(id);
    }

    await logAuditEvent({
      actor: auth.user,
      branchId: id,
      action:
        d.status === "inactive"
          ? "branch_deactivate"
          : d.status === "active"
          ? "branch_activate"
          : "branch_update",
      targetType: "branch",
      targetId: id,
      summary:
        d.status === "inactive"
          ? `Deactivated branch "${updated.name}" (${updated.branch_code}) and revoked active branch sessions.`
          : d.status === "active"
          ? `Activated branch "${updated.name}" (${updated.branch_code}).`
          : `Updated branch "${updated.name}" (${updated.branch_code}).`,
      metadata: d as Record<string, unknown>,
      ipAddress: getRequestIp(req),
    });

    return NextResponse.json({ updated: true, branch: updated });
  } catch (err) {
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === "23505") {
      return NextResponse.json(
        { error: "Another branch under this bank already uses that Branch Code." },
        { status: 409 }
      );
    }
    console.error("Update branch error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to update branch." }, { status: 500 });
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
    return NextResponse.json({ error: "Invalid branch ID." }, { status: 400 });
  }

  await revokeBranchSessions(id);
  const res = await query<{ id: string; name: string; branch_code: string }>(
    `DELETE FROM botbuddy_branches
     WHERE id = $1 AND user_id = $2
     RETURNING id, name, branch_code`,
    [id, auth.orgOwnerId]
  );
  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Branch not found." }, { status: 404 });
  }
  // Note: botbuddy_documents.branch_id is ON DELETE SET NULL so no shared PDFs are lost accidentally;
  // also move orphaned branch users to inactive
  await query(
    "UPDATE botbuddy_users SET is_active = FALSE WHERE role = 'branch_user' AND branch_id IS NULL"
  );
  await logAuditEvent({
    actor: auth.user,
    action: "branch_deactivate",
    targetType: "branch",
    targetId: id,
    summary: `Deleted branch "${res.rows[0].name}" (${res.rows[0].branch_code}).`,
    ipAddress: getRequestIp(req),
  });
  return NextResponse.json({ deleted: true, id });
}
