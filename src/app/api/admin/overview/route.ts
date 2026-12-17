import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  try {
    const res = await query<{
      total_branches: string;
      active_branches: string;
      inactive_branches: string;
      total_branch_users: string;
      total_documents: string;
      total_boqs: string;
      total_lops: string;
      total_packages: string;
      active_packages: string;
      total_conversations: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM botbuddy_branches WHERE user_id = $1) AS total_branches,
        (SELECT count(*)::text FROM botbuddy_branches WHERE user_id = $1 AND status = 'active') AS active_branches,
        (SELECT count(*)::text FROM botbuddy_branches WHERE user_id = $1 AND status = 'inactive') AS inactive_branches,
        (SELECT count(*)::text FROM botbuddy_users WHERE role = 'branch_user') AS total_branch_users,
        (SELECT count(*)::text FROM botbuddy_documents WHERE user_id = $1) AS total_documents,
        (SELECT count(*)::text FROM botbuddy_documents WHERE user_id = $1 AND category = 'boq') AS total_boqs,
        (SELECT count(*)::text FROM botbuddy_documents WHERE user_id = $1 AND category = 'construction_drawing') AS total_lops,
        (SELECT count(*)::text FROM botbuddy_document_packages WHERE user_id = $1) AS total_packages,
        (SELECT count(*)::text FROM botbuddy_document_packages WHERE user_id = $1 AND status = 'active') AS active_packages,
        (SELECT count(*)::text FROM botbuddy_conversations) AS total_conversations`,
      [auth.orgOwnerId]
    );
    const s = res.rows[0];
    return NextResponse.json({
      stats: {
        totalBranches: Number(s?.total_branches || 0),
        activeBranches: Number(s?.active_branches || 0),
        inactiveBranches: Number(s?.inactive_branches || 0),
        totalBranchUsers: Number(s?.total_branch_users || 0),
        totalDocuments: Number(s?.total_documents || 0),
        totalBoqs: Number(s?.total_boqs || 0),
        totalLops: Number(s?.total_lops || 0),
        totalPackages: Number(s?.total_packages || 0),
        activePackages: Number(s?.active_packages || 0),
        totalConversations: Number(s?.total_conversations || 0),
      },
    });
  } catch (err) {
    console.error("Admin overview error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to load admin overview." }, { status: 500 });
  }
}
