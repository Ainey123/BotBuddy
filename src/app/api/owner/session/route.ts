import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";

/**
 * Legacy owner-session endpoint kept read-only for compatibility.
 * Authentication now uses real Super Admin / Branch User sessions via /api/auth/login.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  return NextResponse.json({ isOwner: user?.role === "super_admin" });
}

export async function POST() {
  return NextResponse.json(
    {
      error:
        "Owner key browser unlock has been replaced by Super Admin login at /api/auth/login.",
    },
    { status: 403 }
  );
}

export async function DELETE() {
  return NextResponse.json({ ok: true, isOwner: false });
}
