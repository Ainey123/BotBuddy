import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

const createConvSchema = z.object({
  bankId: z.string().uuid(),
  compareBankId: z.string().uuid().optional().nullable(),
  documentId: z.string().uuid().optional().nullable(),
  compareDocumentId: z.string().uuid().optional().nullable(),
  mode: z
    .enum([
      "single_bank",
      "latest_version",
      "single_document",
      "compare_documents",
      "compare_boq_manual",
      "compare_banks",
    ])
    .default("latest_version"),
  title: z.string().trim().min(1).max(200).optional(),
  language: z.enum(["en", "ur"]).default("en"),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const bankId = searchParams.get("bankId");

  const params: unknown[] = [auth.user.id];
  const where = ["c.user_id = $1"];
  if (bankId) {
    params.push(bankId);
    where.push(`c.bank_id = $${params.length}`);
  }

  const res = await query<{
    id: string;
    user_id: string;
    bank_id: string | null;
    bank_name: string | null;
    compare_bank_id: string | null;
    compare_bank_name: string | null;
    document_id: string | null;
    document_title: string | null;
    compare_document_id: string | null;
    compare_document_title: string | null;
    mode: "single_bank" | "single_document" | "compare_documents" | "compare_banks";
    title: string;
    language: "en" | "ur";
    message_count: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
      c.*,
      b.name AS bank_name,
      cb.name AS compare_bank_name,
      d.title AS document_title,
      cd.title AS compare_document_title,
      (SELECT count(*)::text FROM botbuddy_messages m WHERE m.conversation_id = c.id) AS message_count
     FROM botbuddy_conversations c
     LEFT JOIN botbuddy_banks b ON b.id = c.bank_id
     LEFT JOIN botbuddy_banks cb ON cb.id = c.compare_bank_id
     LEFT JOIN botbuddy_documents d ON d.id = c.document_id
     LEFT JOIN botbuddy_documents cd ON cd.id = c.compare_document_id
     WHERE ${where.join(" AND ")}
     ORDER BY c.updated_at DESC
     LIMIT 60`,
    params
  );

  return NextResponse.json({
    conversations: res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      compareBankId: r.compare_bank_id,
      compareBankName: r.compare_bank_name,
      documentId: r.document_id,
      documentTitle: r.document_title,
      compareDocumentId: r.compare_document_id,
      compareDocumentTitle: r.compare_document_title,
      mode: r.mode,
      title: r.title,
      language: r.language === "ur" ? "ur" : "en",
      messageCount: Number(r.message_count),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createConvSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid conversation payload." }, { status: 400 });
    }

    const d = parsed.data;
    const bankCheck = await query<{ id: string; name: string }>(
      "SELECT id, name FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
      [d.bankId, auth.user.id]
    );
    if (bankCheck.rows.length === 0) {
      return NextResponse.json({ error: "Bank not found." }, { status: 404 });
    }

    const title = d.title || `${bankCheck.rows[0].name} — New Session`;
    const created = await query<{
      id: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO botbuddy_conversations (
        user_id, bank_id, compare_bank_id, document_id, compare_document_id,
        mode, title, language
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING id, created_at, updated_at`,
      [
        auth.user.id,
        d.bankId,
        d.compareBankId || null,
        d.documentId || null,
        d.compareDocumentId || null,
        d.mode,
        title,
        d.language,
      ]
    );

    return NextResponse.json(
      {
        conversation: {
          id: created.rows[0].id,
          userId: auth.user.id,
          bankId: d.bankId,
          bankName: bankCheck.rows[0].name,
          compareBankId: d.compareBankId || null,
          documentId: d.documentId || null,
          compareDocumentId: d.compareDocumentId || null,
          mode: d.mode,
          title,
          language: d.language,
          messageCount: 0,
          createdAt: created.rows[0].created_at.toISOString(),
          updatedAt: created.rows[0].updated_at.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("Create conversation error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to create conversation." }, { status: 500 });
  }
}
