import { del } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { UUID_REGEX } from "@/lib/access-control";
import { requireAuth, requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

const updateBankSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  shortCode: z.string().trim().max(20).optional().nullable(),
  logoUrl: z.string().trim().url().max(500).optional().nullable().or(z.literal("")),
  description: z.string().trim().max(600).optional().nullable(),
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Bank not found." }, { status: 404 });
  }
  if (!auth.isSuperAdmin && auth.user.bankId !== id) {
    return NextResponse.json({ error: "Bank not found." }, { status: 404 });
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
    `SELECT id, user_id, name, short_code, logo_url, description, accent_color, created_at, updated_at
     FROM botbuddy_banks
     WHERE id = $1 AND user_id = $2`,
    [id, auth.orgOwnerId]
  );

  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Bank not found." }, { status: 404 });
  }
  const r = res.rows[0];
  return NextResponse.json({
    bank: {
      id: r.id,
      userId: r.user_id,
      name: r.name,
      shortCode: r.short_code,
      logoUrl: r.logo_url,
      description: r.description,
      accentColor: r.accent_color,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    },
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Bank not found." }, { status: 404 });
  }

  try {
    const body = await req.json();
    const parsed = updateBankSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid bank update." }, { status: 400 });
    }

    const sets: string[] = [];
    const params: unknown[] = [];

    if (parsed.data.name !== undefined) {
      params.push(parsed.data.name);
      sets.push(`name = $${params.length}`);
    }
    if (parsed.data.shortCode !== undefined) {
      params.push(parsed.data.shortCode || null);
      sets.push(`short_code = $${params.length}`);
    }
    if (parsed.data.logoUrl !== undefined) {
      params.push(parsed.data.logoUrl || null);
      sets.push(`logo_url = $${params.length}`);
    }
    if (parsed.data.description !== undefined) {
      params.push(parsed.data.description || null);
      sets.push(`description = $${params.length}`);
    }
    if (parsed.data.accentColor !== undefined) {
      params.push(parsed.data.accentColor);
      sets.push(`accent_color = $${params.length}`);
    }

    if (sets.length === 0) {
      return NextResponse.json({ error: "No fields provided." }, { status: 400 });
    }

    params.push(id, auth.orgOwnerId);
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
      `UPDATE botbuddy_banks
       SET ${sets.join(", ")}, updated_at = NOW()
       WHERE id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING id, user_id, name, short_code, logo_url, description, accent_color, created_at, updated_at`,
      params
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: "Bank not found." }, { status: 404 });
    }

    const r = res.rows[0];
    return NextResponse.json({
      bank: {
        id: r.id,
        userId: r.user_id,
        name: r.name,
        shortCode: r.short_code,
        logoUrl: r.logo_url,
        description: r.description,
        accentColor: r.accent_color,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      },
    });
  } catch (err) {
    console.error("Update bank error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to update bank." }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: "Bank not found." }, { status: 404 });
  }

  try {
    const [blobsRes, pageImgsRes] = await Promise.all([
      query<{ storage_key: string | null }>(
        `SELECT storage_key FROM botbuddy_documents
         WHERE bank_id = $1 AND user_id = $2 AND storage_key IS NOT NULL`,
        [id, auth.orgOwnerId]
      ),
      query<{
        thumbnail_storage_key: string | null;
        preview_storage_key: string | null;
      }>(
        `SELECT thumbnail_storage_key, preview_storage_key
         FROM botbuddy_document_pages
         WHERE bank_id = $1 AND user_id = $2
           AND (thumbnail_storage_key IS NOT NULL OR preview_storage_key IS NOT NULL)`,
        [id, auth.orgOwnerId]
      ),
    ]);

    const delRes = await query<{ id: string }>(
      `DELETE FROM botbuddy_banks
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [id, auth.orgOwnerId]
    );

    if (delRes.rows.length === 0) {
      return NextResponse.json({ error: "Bank not found." }, { status: 404 });
    }

    const keys: string[] = [];
    for (const r of blobsRes.rows) {
      if (r.storage_key?.startsWith("http")) keys.push(r.storage_key);
    }
    for (const r of pageImgsRes.rows) {
      if (r.thumbnail_storage_key?.startsWith("http")) keys.push(r.thumbnail_storage_key);
      if (r.preview_storage_key?.startsWith("http")) keys.push(r.preview_storage_key);
    }
    if (keys.length > 0 && process.env.BLOB_READ_WRITE_TOKEN) {
      for (let i = 0; i < keys.length; i += 100) {
        await del(keys.slice(i, i + 100)).catch(() => {});
      }
    }

    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    console.error("Delete bank error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to delete bank." }, { status: 500 });
  }
}
