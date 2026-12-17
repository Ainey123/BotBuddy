import { NextRequest, NextResponse } from "next/server";
import type { UserProfile } from "@/types/botbuddy";

/**
 * Legacy-compatible guard retained for clean transitions.
 * Strictly allows mutations ONLY for authenticated `super_admin` users.
 * Branch users are strictly read-only.
 */
export async function requireOwnerForMutation(
  _req: NextRequest,
  user: UserProfile
): Promise<NextResponse | null> {
  if (user.role !== "super_admin") {
    return NextResponse.json(
      {
        error:
          "Forbidden: only Super Admin can upload, edit, archive, replace, or delete documents and banks.",
        superAdminRequired: true,
      },
      { status: 403 }
    );
  }
  return null;
}

export async function isOwnerRequest(
  _req?: NextRequest,
  user?: UserProfile | null
): Promise<boolean> {
  return user?.role === "super_admin";
}
