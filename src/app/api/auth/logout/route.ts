import { NextRequest, NextResponse } from "next/server";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, getSessionUser, revokeCurrentSession } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  await revokeCurrentSession();
  if (user) {
    await logAuditEvent({
      actor: user,
      action: "logout",
      targetType: "user",
      targetId: user.id,
      branchId: user.branchId,
      summary: `User "${user.username || user.email}" signed out.`,
      ipAddress: getRequestIp(req),
    });
  }
  return NextResponse.json({ ok: true });
}
