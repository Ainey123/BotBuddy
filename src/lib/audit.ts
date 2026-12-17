import { query } from "@/lib/db";
import type { UserProfile } from "@/types/botbuddy";

const SENSITIVE_KEY_RE =
  /password|passwd|secret|token|api[-_]?key|owner[-_]?key|hash|authorization|cookie|credential/i;

function sanitizeMetadata(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
      continue;
    }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = sanitizeMetadata(v);
    } else if (typeof v === "string" && v.length > 400) {
      out[k] = `${v.slice(0, 400)}…`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export type AuditAction =
  | "admin_login"
  | "branch_login"
  | "login_failed"
  | "logout"
  | "branch_create"
  | "branch_update"
  | "branch_activate"
  | "branch_deactivate"
  | "user_create"
  | "user_update"
  | "password_reset"
  | "document_upload"
  | "document_replace"
  | "document_archive"
  | "document_update"
  | "document_delete"
  | "package_create"
  | "package_update"
  | "package_archive"
  | "package_delete"
  | "package_link_doc"
  | "package_unlink_doc"
  | "package_replace_doc";

export async function logAuditEvent(params: {
  actor?: Pick<UserProfile, "id" | "username" | "email" | "role" | "branchId"> | null;
  actorUsernameFallback?: string | null;
  branchId?: string | null;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}): Promise<void> {
  try {
    const actorUsername =
      params.actor?.username ||
      params.actor?.email ||
      params.actorUsernameFallback ||
      "anonymous";
    const safeMeta = sanitizeMetadata(params.metadata || {});
    await query(
      `INSERT INTO botbuddy_audit_logs (
        actor_user_id, actor_username, actor_role, branch_id,
        action, target_type, target_id, summary, metadata, ip_address
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        params.actor?.id || null,
        actorUsername,
        params.actor?.role || null,
        params.branchId ?? params.actor?.branchId ?? null,
        params.action,
        params.targetType || null,
        params.targetId || null,
        params.summary.slice(0, 500),
        JSON.stringify(safeMeta),
        (params.ipAddress || "unknown").slice(0, 64),
      ]
    );
  } catch (err) {
    // Never break the primary request because of an audit-log hiccup
    console.error("Audit log write failed:", err instanceof Error ? err.message : "unknown");
  }
}
