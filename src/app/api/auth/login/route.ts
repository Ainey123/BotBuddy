import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createSessionToken, setSessionCookie, verifyPassword } from "@/lib/auth";
import { query } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

export async function POST(req: NextRequest) {
  try {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const rl = checkRateLimit(`login:${ip}`, 25, 15 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many sign-in attempts. Please wait a few minutes." },
        { status: 429 }
      );
    }

    const body = await req.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Please enter a valid email and password." }, { status: 400 });
    }

    const email = parsed.data.email.toLowerCase();
    const res = await query<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      preferred_language: "en" | "ur";
      preferred_theme: "light" | "dark" | "system";
      created_at: Date;
    }>(
      `SELECT id, email, password_hash, full_name, preferred_language, preferred_theme, created_at
       FROM botbuddy_users
       WHERE email = $1`,
      [email]
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }

    const row = res.rows[0];
    const ok = await verifyPassword(parsed.data.password, row.password_hash);
    if (!ok) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }

    const token = await createSessionToken(row.id, row.email);
    await setSessionCookie(token);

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
    console.error("Login error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Sign-in failed." }, { status: 500 });
  }
}
