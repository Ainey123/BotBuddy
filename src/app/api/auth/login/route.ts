import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAuditEvent } from "@/lib/audit";
import {
  createDbSession,
  findUserForLogin,
  getRequestIp,
  setSessionCookie,
  toPublicUserProfile,
  verifyPassword,
} from "@/lib/auth";
import { query } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";

const loginSchema = z
  .object({
    identifier: z.string().trim().min(1).max(200).optional(),
    username: z.string().trim().min(1).max(200).optional(),
    email: z.string().trim().min(1).max(200).optional(),
    password: z.string().min(1).max(200),
  })
  .refine((d) => Boolean(d.identifier || d.username || d.email), {
    message: "Username or email is required.",
  });

export async function POST(req: NextRequest) {
  const ip = getRequestIp(req);
  try {
    const rl = checkRateLimit(`login:${ip}`, 20, 15 * 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many sign-in attempts. Please wait 15 minutes and try again." },
        { status: 429 }
      );
    }

    const body = await req.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please enter a valid username/email and password." },
        { status: 400 }
      );
    }

    const identifier = (
      parsed.data.identifier ||
      parsed.data.username ||
      parsed.data.email ||
      ""
    )
      .trim()
      .toLowerCase();

    const userRow = await findUserForLogin(identifier);

    // Persistent DB-backed lockout (survives serverless cold starts, protects short numeric PINs)
    const candidateNames = Array.from(
      new Set(
        [identifier, userRow?.username?.toLowerCase(), userRow?.email?.toLowerCase()].filter(
          (v): v is string => Boolean(v)
        )
      )
    );
    const failStats = await query<{ acct_fails: string; ip_fails: string }>(
      `SELECT
         COUNT(*) FILTER (
           WHERE LOWER(COALESCE(actor_username, '')) = ANY($1::text[])
              OR ($3::text IS NOT NULL AND target_id = $3::text)
         )::text AS acct_fails,
         COUNT(*) FILTER (
           WHERE $2 NOT IN ('unknown', 'local') AND ip_address = $2
         )::text AS ip_fails
       FROM botbuddy_audit_logs
       WHERE action = 'login_failed'
         AND created_at >= NOW() - INTERVAL '15 minutes'`,
      [candidateNames, ip.slice(0, 64), userRow?.id ?? null]
    );
    const acctFails = Number(failStats.rows[0]?.acct_fails || 0);
    const ipFails = Number(failStats.rows[0]?.ip_fails || 0);
    if (acctFails >= 10 || ipFails >= 25) {
      return NextResponse.json(
        { error: "Too many failed sign-in attempts. Please wait 15 minutes and try again." },
        { status: 429 }
      );
    }

    if (!userRow) {
      await logAuditEvent({
        actorUsernameFallback: identifier,
        action: "login_failed",
        summary: `Failed login attempt for unknown username/email "${identifier}".`,
        ipAddress: ip,
      });
      return NextResponse.json({ error: "Invalid username or password." }, { status: 401 });
    }

    const ok = await verifyPassword(parsed.data.password, userRow.password_hash);
    if (!ok) {
      await logAuditEvent({
        actorUsernameFallback: userRow.username || userRow.email,
        branchId: userRow.branch_id,
        action: "login_failed",
        targetType: "user",
        targetId: userRow.id,
        summary: `Failed login attempt (wrong password) for "${userRow.username || userRow.email}".`,
        ipAddress: ip,
      });
      return NextResponse.json({ error: "Invalid username or password." }, { status: 401 });
    }

    if (!userRow.is_active) {
      return NextResponse.json(
        { error: "This account has been deactivated. Contact Super Admin." },
        { status: 403 }
      );
    }

    if (
      userRow.role === "branch_user" &&
      (!userRow.branch_id || userRow.branch_status !== "active")
    ) {
      return NextResponse.json(
        { error: "Your assigned branch is currently inactive. Contact Super Admin." },
        { status: 403 }
      );
    }

    const profile = toPublicUserProfile(userRow);
    const { token, expiresAt } = await createDbSession({ user: profile, req });
    await setSessionCookie(token);

    await query("UPDATE botbuddy_users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1", [
      profile.id,
    ]);

    await logAuditEvent({
      actor: profile,
      action: profile.role === "super_admin" ? "admin_login" : "branch_login",
      targetType: "user",
      targetId: profile.id,
      branchId: profile.branchId,
      summary:
        profile.role === "super_admin"
          ? `Super Admin "${profile.username || profile.email}" signed in.`
          : `Branch user "${profile.username || profile.email}" signed in to ${profile.branchName} (${profile.branchCode}).`,
      ipAddress: ip,
    });

    return NextResponse.json({
      user: { ...profile, lastLoginAt: new Date().toISOString() },
      expiresAt: expiresAt.toISOString(),
    });
  } catch (err) {
    console.error("Login error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Sign-in failed." }, { status: 500 });
  }
}
