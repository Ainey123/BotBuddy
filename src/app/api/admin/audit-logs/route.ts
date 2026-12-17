import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const action = searchParams.get("action") || "";
  const branchId = searchParams.get("branchId") || "";
  const limit = Math.min(200, Math.max(10, Number.parseInt(searchParams.get("limit") || "100", 10) || 100));

  const params: unknown[] = [];
  const where: string[] = ["TRUE"];
  if (action && action !== "all") {
    params.push(action);
    where.push(`l.action = $${params.length}`);
  }
  if (branchId && branchId !== "all") {
    params.push(branchId);
    where.push(`l.branch_id = $${params.length}::uuid`);
  }
  params.push(limit);

  const res = await query<{
    id: string;
    actor_user_id: string | null;
    actor_username: string | null;
    actor_role: string | null;
    branch_id: string | null;
    branch_name: string | null;
    action: string;
    target_type: string | null;
    target_id: string | null;
    summary: string;
    metadata: Record<string, unknown>;
    ip_address: string | null;
    created_at: Date;
  }>(
    `SELECT l.*, br.name AS branch_name
     FROM botbuddy_audit_logs l
     LEFT JOIN botbuddy_branches br ON br.id = l.branch_id
     WHERE ${where.join(" AND ")}
     ORDER BY l.created_at DESC
     LIMIT $${params.length}`,
    params
  );

  return NextResponse.json({
    logs: res.rows.map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      actorUsername: r.actor_username,
      actorRole: r.actor_role,
      branchId: r.branch_id,
      branchName: r.branch_name,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      summary: r.summary,
      metadata: r.metadata || {},
      ipAddress: r.ip_address,
      createdAt: r.created_at.toISOString(),
    })),
  });
}
