import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAccessibleDocumentsClause } from "@/lib/access-control";
import { requireAuth, requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

const createBankSchema = z.object({
  name: z.string().trim().min(2).max(120),
  shortCode: z.string().trim().max(20).optional().nullable(),
  logoUrl: z.string().trim().url().max(500).optional().nullable().or(z.literal("")),
  description: z.string().trim().max(600).optional().nullable(),
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .default("#0f766e"),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const params: unknown[] = [auth.orgOwnerId];
    const docAccess = appendAccessibleDocumentsClause(auth.user, "d", params);
    let bankFilter = "";
    if (!auth.isSuperAdmin) {
      if (!auth.user.bankId) {
        return NextResponse.json({ banks: [] });
      }
      params.push(auth.user.bankId);
      bankFilter = `AND b.id = $${params.length}::uuid`;
    }

    const res = await query<{
      id: string;
      user_id: string;
      name: string;
      short_code: string | null;
      logo_url: string | null;
      description: string | null;
      accent_color: string;
      doc_count: string;
      ready_doc_count: string;
      total_pages: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT
        b.id, b.user_id, b.name, b.short_code, b.logo_url, b.description, b.accent_color,
        b.created_at, b.updated_at,
        COUNT(d.id)::text AS doc_count,
        COUNT(d.id) FILTER (WHERE d.status = 'ready')::text AS ready_doc_count,
        COALESCE(SUM(d.page_count), 0)::text AS total_pages
       FROM botbuddy_banks b
       LEFT JOIN botbuddy_documents d ON d.bank_id = b.id AND d.user_id = $1 AND ${docAccess}
       WHERE b.user_id = $1 ${bankFilter}
       GROUP BY b.id
       ORDER BY b.created_at ASC`,
      params
    );

    return NextResponse.json({
      banks: res.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        name: r.name,
        shortCode: r.short_code,
        logoUrl: r.logo_url,
        description: r.description,
        accentColor: r.accent_color,
        documentCount: Number(r.doc_count),
        readyDocumentCount: Number(r.ready_doc_count),
        totalPages: Number(r.total_pages),
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      })),
    });
  } catch (err) {
    console.error("List banks error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to load banks." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createBankSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid bank details." },
        { status: 400 }
      );
    }

    const dup = await query<{ id: string }>(
      "SELECT id FROM botbuddy_banks WHERE user_id = $1 AND LOWER(name) = LOWER($2)",
      [auth.orgOwnerId, parsed.data.name]
    );
    if (dup.rows.length > 0) {
      return NextResponse.json(
        { error: `Bank "${parsed.data.name}" already exists in your workspace.` },
        { status: 409 }
      );
    }

    const res = await query<{
      id: string;
      user_id: string;
      name: string;
      short_code: string | null;
      logo_url: string | null;
      description: string | null;
      accent_color: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO botbuddy_banks (user_id, name, short_code, logo_url, description, accent_color)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, name, short_code, logo_url, description, accent_color, created_at, updated_at`,
      [
        auth.orgOwnerId,
        parsed.data.name,
        parsed.data.shortCode || null,
        parsed.data.logoUrl || null,
        parsed.data.description || null,
        parsed.data.accentColor,
      ]
    );

    const r = res.rows[0];
    return NextResponse.json(
      {
        bank: {
          id: r.id,
          userId: r.user_id,
          name: r.name,
          shortCode: r.short_code,
          logoUrl: r.logo_url,
          description: r.description,
          accentColor: r.accent_color,
          documentCount: 0,
          readyDocumentCount: 0,
          totalPages: 0,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("Create bank error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to create bank." }, { status: 500 });
  }
}
