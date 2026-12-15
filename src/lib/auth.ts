import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import type { Language, UserProfile } from "@/types/botbuddy";

export const SESSION_COOKIE_NAME = "botbuddy_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days
const DEFAULT_WORKSPACE_EMAIL = "workspace@botbuddy.local";
const WORKSPACE_CACHE_TTL_MS = 5 * 60_000;

declare global {
  var __botbuddyDefaultUserCache:
    | { user: UserProfile; expiresAt: number }
    | undefined;
}

export function invalidateDefaultWorkspaceCache(): void {
  globalThis.__botbuddyDefaultUserCache = undefined;
}

function getJwtSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be configured with at least 32 characters.");
  }
  return new TextEncoder().encode(secret);
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function createSessionToken(userId: string, email: string): Promise<string> {
  return new SignJWT({ sub: userId, email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(getJwtSecret());
}

export async function setSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

/**
 * Returns or automatically creates the open BotBuddy workspace profile so users
 * can open the chatbot directly, upload PDFs, and ask questions with zero login barrier.
 */
export async function getOrCreateDefaultWorkspaceUser(): Promise<UserProfile> {
  const cached = globalThis.__botbuddyDefaultUserCache;
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const existing = await query<{
    id: string;
    email: string;
    full_name: string;
    preferred_language: Language;
    preferred_theme: "light" | "dark" | "system";
    created_at: Date;
  }>(
    `SELECT id, email, full_name, preferred_language, preferred_theme, created_at
     FROM botbuddy_users
     WHERE email = $1`,
    [DEFAULT_WORKSPACE_EMAIL]
  );

  let row = existing.rows[0];
  if (!row) {
    const inserted = await query<{
      id: string;
      email: string;
      full_name: string;
      preferred_language: Language;
      preferred_theme: "light" | "dark" | "system";
      created_at: Date;
    }>(
      `INSERT INTO botbuddy_users (email, password_hash, full_name, preferred_language, preferred_theme)
       VALUES ($1, $2, 'BotBuddy Workspace', 'en', 'dark')
       ON CONFLICT (email) DO UPDATE SET updated_at = NOW()
       RETURNING id, email, full_name, preferred_language, preferred_theme, created_at`,
      [DEFAULT_WORKSPACE_EMAIL, "direct-workspace-no-password-login"]
    );
    row = inserted.rows[0];

    // Seed initial default bank workspaces so first-time users can upload PDFs immediately
    await query(
      `INSERT INTO botbuddy_banks (user_id, name, short_code, description, accent_color)
       VALUES
         ($1, 'UBL', 'UBL', 'United Bank Limited — Branch Design Manuals, Guidelines & Policies', '#0284c7'),
         ($1, 'Bank Alfalah', 'BAFL', 'Bank Alfalah Limited — Branch Standards, Manuals & Guidelines', '#dc2626')
       ON CONFLICT (user_id, name) DO NOTHING`,
      [row.id]
    );
  }

  const profile: UserProfile = {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    preferredLanguage: row.preferred_language === "ur" ? "ur" : "en",
    preferredTheme: row.preferred_theme || "dark",
    createdAt: row.created_at.toISOString(),
  };
  globalThis.__botbuddyDefaultUserCache = {
    user: profile,
    expiresAt: Date.now() + WORKSPACE_CACHE_TTL_MS,
  };
  return profile;
}

export async function getSessionUser(): Promise<UserProfile | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (token) {
      const { payload } = await jwtVerify(token, getJwtSecret());
      const userId = typeof payload.sub === "string" ? payload.sub : null;
      if (userId) {
        const res = await query<{
          id: string;
          email: string;
          full_name: string;
          preferred_language: Language;
          preferred_theme: "light" | "dark" | "system";
          created_at: Date;
        }>(
          `SELECT id, email, full_name, preferred_language, preferred_theme, created_at
           FROM botbuddy_users
           WHERE id = $1`,
          [userId]
        );
        if (res.rows.length > 0) {
          const row = res.rows[0];
          return {
            id: row.id,
            email: row.email,
            fullName: row.full_name,
            preferredLanguage: row.preferred_language === "ur" ? "ur" : "en",
            preferredTheme: row.preferred_theme || "dark",
            createdAt: row.created_at.toISOString(),
          };
        }
      }
    }
  } catch {
    // Fall back to direct default workspace below
  }

  try {
    return await getOrCreateDefaultWorkspaceUser();
  } catch {
    return null;
  }
}

export async function requireAuth(): Promise<
  { user: UserProfile; error?: never } | { user?: never; error: NextResponse }
> {
  const user = await getSessionUser();
  if (!user) {
    return {
      error: NextResponse.json(
        { error: "Workspace database unavailable." },
        { status: 503 }
      ),
    };
  }
  return { user };
}
