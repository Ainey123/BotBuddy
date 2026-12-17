import { NextRequest, NextResponse } from "next/server";
import { UUID_REGEX } from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";
import type { Citation, ConversationMode } from "@/types/botbuddy";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }

  // Branch users can ONLY inspect their own conversations; Super Admin can audit any branch conversation
  const ownerFilter = auth.isSuperAdmin ? "TRUE" : "c.user_id = $2";
  const params: unknown[] = auth.isSuperAdmin ? [id] : [id, auth.user.id];

  const convRes = await query<{
    id: string;
    user_id: string;
    username: string | null;
    user_full_name: string | null;
    branch_id: string | null;
    branch_name: string | null;
    branch_code: string | null;
    package_id: string | null;
    package_title: string | null;
    bank_id: string | null;
    bank_name: string | null;
    compare_bank_id: string | null;
    compare_bank_name: string | null;
    document_id: string | null;
    document_title: string | null;
    compare_document_id: string | null;
    compare_document_title: string | null;
    mode: ConversationMode;
    title: string;
    language: "en" | "ur";
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
      c.*,
      u.username,
      u.full_name AS user_full_name,
      br.name AS branch_name,
      br.branch_code,
      pk.title AS package_title,
      b.name AS bank_name,
      cb.name AS compare_bank_name,
      d.title AS document_title,
      cd.title AS compare_document_title
     FROM botbuddy_conversations c
     LEFT JOIN botbuddy_users u ON u.id = c.user_id
     LEFT JOIN botbuddy_branches br ON br.id = c.branch_id
     LEFT JOIN botbuddy_document_packages pk ON pk.id = c.package_id
     LEFT JOIN botbuddy_banks b ON b.id = c.bank_id
     LEFT JOIN botbuddy_banks cb ON cb.id = c.compare_bank_id
     LEFT JOIN botbuddy_documents d ON d.id = c.document_id
     LEFT JOIN botbuddy_documents cd ON cd.id = c.compare_document_id
     WHERE c.id = $1 AND ${ownerFilter}`,
    params
  );

  if (convRes.rows.length === 0) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }

  const msgRes = await query<{
    id: string;
    conversation_id: string;
    role: "user" | "assistant" | "system";
    content: string;
    language: "en" | "ur";
    citations: Citation[];
    metadata: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT id, conversation_id, role, content, language, citations, metadata, created_at
     FROM botbuddy_messages
     WHERE conversation_id = $1
     ORDER BY created_at ASC`,
    [id]
  );

  const c = convRes.rows[0];
  return NextResponse.json({
    conversation: {
      id: c.id,
      userId: c.user_id,
      username: c.username,
      userFullName: c.user_full_name,
      branchId: c.branch_id,
      branchName: c.branch_name,
      branchCode: c.branch_code,
      packageId: c.package_id,
      packageTitle: c.package_title,
      bankId: c.bank_id,
      bankName: c.bank_name,
      compareBankId: c.compare_bank_id,
      compareBankName: c.compare_bank_name,
      documentId: c.document_id,
      documentTitle: c.document_title,
      compareDocumentId: c.compare_document_id,
      compareDocumentTitle: c.compare_document_title,
      mode: c.mode,
      title: c.title,
      language: c.language === "ur" ? "ur" : "en",
      createdAt: c.created_at.toISOString(),
      updatedAt: c.updated_at.toISOString(),
    },
    messages: msgRes.rows.map((m) => ({
      id: m.id,
      conversationId: m.conversation_id,
      role: m.role,
      content: m.content,
      language: m.language === "ur" ? "ur" : "en",
      citations: Array.isArray(m.citations) ? m.citations : [],
      metadata: m.metadata || {},
      createdAt: m.created_at.toISOString(),
    })),
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }

  const check = await query<{ id: string }>(
    auth.isSuperAdmin
      ? "SELECT id FROM botbuddy_conversations WHERE id = $1"
      : "SELECT id FROM botbuddy_conversations WHERE id = $1 AND user_id = $2",
    auth.isSuperAdmin ? [id] : [id, auth.user.id]
  );
  if (check.rows.length === 0) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  if (body.clearMessages === true) {
    await query("DELETE FROM botbuddy_messages WHERE conversation_id = $1", [id]);
    await query("UPDATE botbuddy_conversations SET updated_at = NOW() WHERE id = $1", [id]);
    return NextResponse.json({ cleared: true });
  }

  if (typeof body.title === "string" && body.title.trim()) {
    await query(
      "UPDATE botbuddy_conversations SET title = $1, updated_at = NOW() WHERE id = $2",
      [body.title.trim().slice(0, 200), id]
    );
    return NextResponse.json({ updated: true });
  }

  return NextResponse.json({ error: "No valid action provided." }, { status: 400 });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }

  const res = await query<{ id: string }>(
    auth.isSuperAdmin
      ? "DELETE FROM botbuddy_conversations WHERE id = $1 RETURNING id"
      : "DELETE FROM botbuddy_conversations WHERE id = $1 AND user_id = $2 RETURNING id",
    auth.isSuperAdmin ? [id] : [id, auth.user.id]
  );
  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }
  return NextResponse.json({ deleted: true, id });
}
