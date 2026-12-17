import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const branchId = searchParams.get("branchId") || "";
  const params: unknown[] = [];
  const where = ["TRUE"];
  if (branchId && branchId !== "all") {
    params.push(branchId);
    where.push(`c.branch_id = $${params.length}::uuid`);
  }

  const res = await query<{
    id: string;
    user_id: string;
    username: string | null;
    user_full_name: string | null;
    branch_id: string | null;
    branch_name: string | null;
    branch_code: string | null;
    package_id: string | null;
    package_title: string | null;
    bank_id: string | null;
    bank_name: string | null;
    mode: string;
    title: string;
    language: "en" | "ur";
    message_count: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT c.id, c.user_id, u.username, u.full_name AS user_full_name,
            c.branch_id, br.name AS branch_name, br.branch_code,
            c.package_id, p.title AS package_title,
            c.bank_id, bk.name AS bank_name,
            c.mode, c.title, c.language,
            (SELECT count(*)::text FROM botbuddy_messages m WHERE m.conversation_id = c.id) AS message_count,
            c.created_at, c.updated_at
     FROM botbuddy_conversations c
     JOIN botbuddy_users u ON u.id = c.user_id
     LEFT JOIN botbuddy_branches br ON br.id = c.branch_id
     LEFT JOIN botbuddy_document_packages p ON p.id = c.package_id
     LEFT JOIN botbuddy_banks bk ON bk.id = c.bank_id
     WHERE ${where.join(" AND ")}
     ORDER BY c.updated_at DESC
     LIMIT 120`,
    params
  );

  return NextResponse.json({
    conversations: res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      userFullName: r.user_full_name,
      branchId: r.branch_id,
      branchName: r.branch_name,
      branchCode: r.branch_code,
      packageId: r.package_id,
      packageTitle: r.package_title,
      bankId: r.bank_id,
      bankName: r.bank_name,
      mode: r.mode,
      title: r.title,
      language: r.language === "ur" ? "ur" : "en",
      messageCount: Number(r.message_count || 0),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
  });
}
