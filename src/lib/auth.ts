import bcrypt from "bcryptjs";
import crypto from "crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import type { Language, UserProfile, UserRole } from "@/types/botbuddy";

export const SESSION_COOKIE_NAME = "botbuddy_session";
const LEGACY_OWNER_COOKIE_NAME = "botbuddy_owner";
export const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

declare global {
  var __botbuddyOrgOwnerCache: { id: string; expiresAt: number } | undefined;
}

export function invalidateDefaultWorkspaceCache(): void {
  globalThis.__botbuddyOrgOwnerCache = undefined;
}

function getJwtSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be configured with at least 32 characters.");
  }
  return new TextEncoder().encode(secret);
}

function verifyOwnerKeyHeader(req?: NextRequest): boolean {
  if (!req) return false;
  const expected = process.env.OWNER_INGEST_KEY?.trim();
  if (!expected || expected.length < 16) return false;
  const direct = req.headers.get("x-owner-key")?.trim();
  const authHeader = req.headers.get("authorization");
  const bearer = authHeader?.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const candidate = direct || bearer;
  if (!candidate) return false;
  const h1 = crypto.createHash("sha256").update(candidate).digest();
  const h2 = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(h1, h2);
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (!hash || !hash.startsWith("$2")) return Promise.resolve(false);
  return bcrypt.compare(password, hash);
}

export function getRequestIp(req?: NextRequest | Request): string {
  if (!req) return "unknown";
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim().slice(0, 64);
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim().slice(0, 64);
  return "local";
}

/**
 * Returns the primary organization Super Admin user ID that owns the shared catalog
 * of banks, documents, branches, and packages. Preserves all existing production data.
 */
export async function getOrgOwnerId(): Promise<string> {
  const cached = globalThis.__botbuddyOrgOwnerCache;
  if (cached && cached.expiresAt > Date.now()) {
    return cached.id;
  }
  const res = await query<{ id: string }>(
    `SELECT id FROM botbuddy_users
     WHERE role = 'super_admin' OR email = 'workspace@botbuddy.local'
     ORDER BY (email = 'workspace@botbuddy.local') DESC, created_at ASC
     LIMIT 1`
  );
  if (res.rows.length === 0) {
    throw new Error("Super Admin organization account is not initialized.");
  }
  const id = res.rows[0].id;
  globalThis.__botbuddyOrgOwnerCache = { id, expiresAt: Date.now() + 5 * 60_000 };
  return id;
}

interface JoinedUserRow {
  id: string;
  email: string;
  username: string | null;
  full_name: string;
  role: UserRole;
  branch_id: string | null;
  branch_name: string | null;
  branch_code: string | null;
  branch_status: string | null;
  bank_id: string | null;
  bank_name: string | null;
  is_active: boolean;
  last_login_at: Date | null;
  preferred_language: Language;
  preferred_theme: "light" | "dark" | "system";
  created_at: Date;
}

function mapUserRow(row: JoinedUserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    fullName: row.full_name,
    role: row.role === "super_admin" ? "super_admin" : "branch_user",
    branchId: row.branch_id,
    branchName: row.branch_name,
    branchCode: row.branch_code,
    bankId: row.bank_id,
    bankName: row.bank_name,
    isActive: row.is_active !== false,
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    preferredLanguage: row.preferred_language === "ur" ? "ur" : "en",
    preferredTheme: row.preferred_theme || "dark",
    createdAt: row.created_at.toISOString(),
  };
}

export async function createDbSession(params: {
  user: UserProfile;
  req?: NextRequest;
  ttlSeconds?: number;
}): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const ttl = params.ttlSeconds ?? SESSION_TTL_SECONDS;
  const rawSecret = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawSecret).digest("hex");
  const expiresAt = new Date(Date.now() + ttl * 1000);
  const ip = getRequestIp(params.req);
  const ua = (params.req?.headers.get("user-agent") || "").slice(0, 300);

  const ins = await query<{ id: string }>(
    `INSERT INTO botbuddy_sessions (
      user_id, token_hash, role, branch_id, ip_address, user_agent, expires_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id`,
    [params.user.id, tokenHash, params.user.role, params.user.branchId, ip, ua, expiresAt]
  );

  const sessionId = ins.rows[0].id;
  const token = await new SignJWT({
    sub: params.user.id,
    sid: sessionId,
    jti: rawSecret,
    role: params.user.role,
    branchId: params.user.branchId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(getJwtSecret());

  return { token, sessionId, expiresAt };
}

export async function setSessionCookie(token: string, maxAge = SESSION_TTL_SECONDS): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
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
  cookieStore.set(LEGACY_OWNER_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

export async function revokeCurrentSession(): Promise<void> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (token) {
      const { payload } = await jwtVerify(token, getJwtSecret());
      const sid = typeof payload.sid === "string" ? payload.sid : null;
      if (sid) {
        await query(
          "UPDATE botbuddy_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL",
          [sid]
        );
      }
    }
  } catch {
    // Token already invalid/expired
  }
  await clearSessionCookie();
}

export async function revokeUserSessions(userId: string): Promise<void> {
  await query(
    "UPDATE botbuddy_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL",
    [userId]
  );
}

export async function revokeBranchSessions(branchId: string): Promise<void> {
  await query(
    "UPDATE botbuddy_sessions SET revoked_at = NOW() WHERE branch_id = $1 AND revoked_at IS NULL",
    [branchId]
  );
}

async function loadSuperAdminProfile(): Promise<UserProfile | null> {
  const res = await query<JoinedUserRow>(
    `SELECT u.id, u.email, u.username, u.full_name, u.role, u.branch_id,
            NULL::text AS branch_name, NULL::text AS branch_code, NULL::text AS branch_status,
            NULL::uuid AS bank_id, NULL::text AS bank_name,
            u.is_active, u.last_login_at, u.preferred_language, u.preferred_theme, u.created_at
     FROM botbuddy_users u
     WHERE u.role = 'super_admin' AND u.is_active = TRUE
     ORDER BY (u.email = 'workspace@botbuddy.local') DESC, u.created_at ASC
     LIMIT 1`
  );
  if (res.rows.length === 0) return null;
  return mapUserRow(res.rows[0]);
}

/**
 * Strictly resolves the currently authenticated user from the signed HttpOnly session cookie
 * AND verifies the server-side `botbuddy_sessions` row is active, unexpired, and not revoked.
 *
 * Also supports server-to-server CLI automation via `x-owner-key` / `Authorization: Bearer`
 * matching `OWNER_INGEST_KEY` (never exposed to browser code or public endpoints).
 *
 * Returns `null` when unauthenticated — NEVER falls back to a public workspace!
 */
export async function getSessionUser(req?: NextRequest): Promise<UserProfile | null> {
  // 1. Server-side CLI/automation header auth (Super Admin only)
  if (verifyOwnerKeyHeader(req)) {
    return loadSuperAdminProfile();
  }

  // 2. Signed HttpOnly session cookie backed by revocable DB session
  try {
    let token: string | undefined;
    if (req) {
      token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
    }
    if (!token) {
      const cookieStore = await cookies();
      token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    }
    if (!token) return null;

    const { payload } = await jwtVerify(token, getJwtSecret());
    const userId = typeof payload.sub === "string" ? payload.sub : null;
    const sessionId = typeof payload.sid === "string" ? payload.sid : null;
    const rawJti = typeof payload.jti === "string" ? payload.jti : null;
    if (!userId || !sessionId || !rawJti) return null;

    const tokenHash = crypto.createHash("sha256").update(rawJti).digest("hex");
    const res = await query<JoinedUserRow & { session_id: string }>(
      `SELECT s.id AS session_id,
              u.id, u.email, u.username, u.full_name, u.role, u.branch_id,
              b.name AS branch_name, b.branch_code, b.status AS branch_status,
              b.bank_id, bk.name AS bank_name,
              u.is_active, u.last_login_at, u.preferred_language, u.preferred_theme, u.created_at
       FROM botbuddy_sessions s
       JOIN botbuddy_users u ON u.id = s.user_id
       LEFT JOIN botbuddy_branches b ON b.id = u.branch_id
       LEFT JOIN botbuddy_banks bk ON bk.id = b.bank_id
       WHERE s.id = $1
         AND s.user_id = $2
         AND s.token_hash = $3
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()
         AND u.is_active = TRUE
       LIMIT 1`,
      [sessionId, userId, tokenHash]
    );

    if (res.rows.length === 0) return null;
    const row = res.rows[0];

    // Branch users MUST belong to an active branch — deactivated branches lose access immediately
    if (row.role === "branch_user" && (!row.branch_id || row.branch_status !== "active")) {
      return null;
    }

    // Touch last_seen_at asynchronously (non-blocking)
    void query(
      "UPDATE botbuddy_sessions SET last_seen_at = NOW() WHERE id = $1 AND last_seen_at < NOW() - INTERVAL '2 minutes'",
      [sessionId]
    ).catch(() => {});

    return mapUserRow(row);
  } catch {
    return null;
  }
}

export async function requireAuth(req?: NextRequest): Promise<
  | { user: UserProfile; orgOwnerId: string; isSuperAdmin: boolean; error?: never }
  | { user?: never; orgOwnerId?: never; isSuperAdmin?: never; error: NextResponse }
> {
  const user = await getSessionUser(req);
  if (!user) {
    return {
      error: NextResponse.json(
        { error: "Authentication required. Please sign in to continue.", authRequired: true },
        { status: 401 }
      ),
    };
  }
  const orgOwnerId = user.role === "super_admin" ? user.id : await getOrgOwnerId();
  return { user, orgOwnerId, isSuperAdmin: user.role === "super_admin" };
}

export async function requireSuperAdmin(req?: NextRequest): Promise<
  | { user: UserProfile; orgOwnerId: string; error?: never }
  | { user?: never; orgOwnerId?: never; error: NextResponse }
> {
  const auth = await requireAuth(req);
  if (auth.error) return auth;
  if (auth.user.role !== "super_admin") {
    return {
      error: NextResponse.json(
        { error: "Forbidden: Super Admin privileges are required for this action." },
        { status: 403 }
      ),
    };
  }
  return { user: auth.user, orgOwnerId: auth.orgOwnerId };
}

export async function findUserForLogin(identifier: string): Promise<
  (JoinedUserRow & { password_hash: string }) | null
> {
  const clean = identifier.trim().toLowerCase();
  const res = await query<JoinedUserRow & { password_hash: string }>(
    `SELECT u.id, u.email, u.username, u.password_hash, u.full_name, u.role, u.branch_id,
            b.name AS branch_name, b.branch_code, b.status AS branch_status,
            b.bank_id, bk.name AS bank_name,
            u.is_active, u.last_login_at, u.preferred_language, u.preferred_theme, u.created_at
     FROM botbuddy_users u
     LEFT JOIN botbuddy_branches b ON b.id = u.branch_id
     LEFT JOIN botbuddy_banks bk ON bk.id = b.bank_id
     WHERE LOWER(COALESCE(u.username, '')) = $1 OR LOWER(u.email) = $1
     LIMIT 1`,
    [clean]
  );
  return res.rows[0] || null;
}

export function toPublicUserProfile(row: JoinedUserRow): UserProfile {
  return mapUserRow(row);
}
