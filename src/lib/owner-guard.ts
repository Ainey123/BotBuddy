import crypto from "crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import type { UserProfile } from "@/types/botbuddy";

export const OWNER_COOKIE_NAME = "botbuddy_owner";
const OWNER_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const SHARED_WORKSPACE_EMAIL = "workspace@botbuddy.local";

function getOwnerSecret(): string | null {
  const key = process.env.OWNER_INGEST_KEY?.trim();
  return key && key.length >= 16 ? key : null;
}

function getSigningBytes(): Uint8Array {
  const secret = process.env.AUTH_SECRET || process.env.OWNER_INGEST_KEY || "";
  if (secret.length < 32) {
    throw new Error("AUTH_SECRET / OWNER_INGEST_KEY must be configured.");
  }
  return new TextEncoder().encode(secret);
}

export function verifyOwnerKeyString(candidate: string): boolean {
  const expected = getOwnerSecret();
  if (!expected || !candidate) return false;
  const h1 = crypto.createHash("sha256").update(candidate.trim()).digest();
  const h2 = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(h1, h2);
}

export async function setOwnerSessionCookie(): Promise<void> {
  const ownerKey = getOwnerSecret();
  if (!ownerKey) {
    throw new Error("OWNER_INGEST_KEY is not configured on the server.");
  }
  const keyFingerprint = crypto
    .createHash("sha256")
    .update(ownerKey)
    .digest("hex")
    .slice(0, 16);

  const token = await new SignJWT({ role: "owner", fp: keyFingerprint })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${OWNER_TTL_SECONDS}s`)
    .sign(getSigningBytes());

  const cookieStore = await cookies();
  cookieStore.set(OWNER_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: OWNER_TTL_SECONDS,
  });
}

export async function clearOwnerSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(OWNER_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

export async function isOwnerRequest(req?: NextRequest): Promise<boolean> {
  const expected = getOwnerSecret();
  if (!expected) return false;

  // 1. Check explicit header (`x-owner-key` or `Authorization: Bearer <OWNER_INGEST_KEY>`)
  if (req) {
    const directHeader = req.headers.get("x-owner-key");
    if (directHeader && verifyOwnerKeyString(directHeader)) {
      return true;
    }
    const authHeader = req.headers.get("authorization");
    if (authHeader?.toLowerCase().startsWith("bearer ")) {
      const bearer = authHeader.slice(7).trim();
      if (verifyOwnerKeyString(bearer)) return true;
    }
  }

  // 2. Check signed HttpOnly owner cookie
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(OWNER_COOKIE_NAME)?.value;
    if (!token) return false;
    const { payload } = await jwtVerify(token, getSigningBytes());
    const expectedFp = crypto
      .createHash("sha256")
      .update(expected)
      .digest("hex")
      .slice(0, 16);
    return payload.role === "owner" && payload.fp === expectedFp;
  } catch {
    return false;
  }
}

/**
 * Enforces owner-only document/bank mutation protection on the shared public workspace.
 * Public visitors have read-only access to approved bank manuals and BOQs.
 * Isolated per-user test accounts (non-shared workspace) remain governed by their own user_id.
 */
export async function requireOwnerForMutation(
  req: NextRequest,
  user: UserProfile
): Promise<NextResponse | null> {
  if (user.email !== SHARED_WORKSPACE_EMAIL) {
    return null;
  }

  const ok = await isOwnerRequest(req);
  if (!ok) {
    return NextResponse.json(
      {
        error:
          "Read-only public access: uploading, editing, re-indexing, or deleting shared bank manuals requires owner ingestion authorization.",
        ownerRequired: true,
      },
      { status: 403 }
    );
  }
  return null;
}
