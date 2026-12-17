import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getSessionUser,
  hashPassword,
  requireAuth,
  verifyPassword,
} from "@/lib/auth";
import { query } from "@/lib/db";

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  preferredLanguage: z.enum(["en", "ur"]).optional(),
  preferredTheme: z.enum(["light", "dark", "system"]).optional(),
  currentPassword: z.string().min(1).max(200).optional(),
  newPassword: z.string().min(4, "PIN / password must be at least 4 characters").max(200).optional(),
});

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) {
    return NextResponse.json({ user: null }, { status: 200 });
  }
  return NextResponse.json({ user });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = updateProfileSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid preference values." },
        { status: 400 }
      );
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (parsed.data.fullName !== undefined && auth.user.role === "super_admin") {
      params.push(parsed.data.fullName);
      updates.push(`full_name = $${params.length}`);
    }
    if (parsed.data.preferredLanguage !== undefined) {
      params.push(parsed.data.preferredLanguage);
      updates.push(`preferred_language = $${params.length}`);
    }
    if (parsed.data.preferredTheme !== undefined) {
      params.push(parsed.data.preferredTheme);
      updates.push(`preferred_theme = $${params.length}`);
    }

    // Optional self-service password change for Super Admin only (branch passwords managed by Super Admin)
    if (parsed.data.newPassword) {
      if (auth.user.role !== "super_admin") {
        return NextResponse.json(
          { error: "Contact Super Admin to reset your branch password." },
          { status: 403 }
        );
      }
      if (!parsed.data.currentPassword) {
        return NextResponse.json(
          { error: "Current password is required to change your password." },
          { status: 400 }
        );
      }
      const pwRes = await query<{ password_hash: string }>(
        "SELECT password_hash FROM botbuddy_users WHERE id = $1",
        [auth.user.id]
      );
      const valid = await verifyPassword(
        parsed.data.currentPassword,
        pwRes.rows[0]?.password_hash || ""
      );
      if (!valid) {
        return NextResponse.json({ error: "Current password is incorrect." }, { status: 403 });
      }
      const nextHash = await hashPassword(parsed.data.newPassword);
      params.push(nextHash);
      updates.push(`password_hash = $${params.length}`);
    }

    if (updates.length > 0) {
      params.push(auth.user.id);
      await query(
        `UPDATE botbuddy_users SET ${updates.join(", ")}, updated_at = NOW() WHERE id = $${params.length}`,
        params
      );
    }

    const refreshed = await getSessionUser(req);
    return NextResponse.json({ user: refreshed || auth.user });
  } catch (err) {
    console.error("Profile update error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Unable to save preferences." }, { status: 500 });
  }
}
