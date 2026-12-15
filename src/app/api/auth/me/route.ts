import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getSessionUser,
  invalidateDefaultWorkspaceCache,
  requireAuth,
} from "@/lib/auth";
import { query } from "@/lib/db";

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  preferredLanguage: z.enum(["en", "ur"]).optional(),
  preferredTheme: z.enum(["light", "dark", "system"]).optional(),
});

export async function GET() {
  const user = await getSessionUser();
  return NextResponse.json({ user });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = updateProfileSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid preference values." }, { status: 400 });
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (parsed.data.fullName !== undefined) {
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

    if (updates.length === 0) {
      return NextResponse.json({ user: auth.user });
    }

    params.push(auth.user.id);
    const res = await query<{
      id: string;
      email: string;
      full_name: string;
      preferred_language: "en" | "ur";
      preferred_theme: "light" | "dark" | "system";
      created_at: Date;
    }>(
      `UPDATE botbuddy_users
       SET ${updates.join(", ")}, updated_at = NOW()
       WHERE id = $${params.length}
       RETURNING id, email, full_name, preferred_language, preferred_theme, created_at`,
      params
    );

    const row = res.rows[0];
    invalidateDefaultWorkspaceCache();
    return NextResponse.json({
      user: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        preferredLanguage: row.preferred_language === "ur" ? "ur" : "en",
        preferredTheme: row.preferred_theme || "dark",
        createdAt: row.created_at.toISOString(),
      },
    });
  } catch (err) {
    console.error("Profile update error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Unable to save preferences." }, { status: 500 });
  }
}
