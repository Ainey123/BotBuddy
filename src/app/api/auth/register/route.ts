import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createSessionToken, hashPassword, setSessionCookie } from "@/lib/auth";
import { query } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";

const registerSchema = z.object({
  email: z.string().trim().email().max(200),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  fullName: z.string().trim().min(2).max(120),
  preferredLanguage: z.enum(["en", "ur"]).optional().default("en"),
});

export async function POST(req: NextRequest) {
  try {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const rl = checkRateLimit(`register:${ip}`, 12, 15 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many registration attempts. Please try again shortly." },
        { status: 429 }
      );
    }

    const body = await req.json();
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid registration details." },
        { status: 400 }
      );
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await query<{ id: string }>(
      "SELECT id FROM botbuddy_users WHERE email = $1",
      [email]
    );
    if (existing.rows.length > 0) {
      return NextResponse.json(
        { error: "An account with this email already exists." },
        { status: 409 }
      );
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const created = await query<{
      id: string;
      email: string;
      full_name: string;
      preferred_language: "en" | "ur";
      preferred_theme: "light" | "dark" | "system";
      created_at: Date;
    }>(
      `INSERT INTO botbuddy_users (email, password_hash, full_name, preferred_language, preferred_theme)
       VALUES ($1, $2, $3, $4, 'dark')
       RETURNING id, email, full_name, preferred_language, preferred_theme, created_at`,
      [email, passwordHash, parsed.data.fullName, parsed.data.preferredLanguage]
    );

    const row = created.rows[0];
    const token = await createSessionToken(row.id, row.email);
    await setSessionCookie(token);

    return NextResponse.json(
      {
        user: {
          id: row.id,
          email: row.email,
          fullName: row.full_name,
          preferredLanguage: row.preferred_language,
          preferredTheme: row.preferred_theme,
          createdAt: row.created_at.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("Register error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Unable to create account." }, { status: 500 });
  }
}
