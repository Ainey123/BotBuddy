import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSuperAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

const checkDuplicatesSchema = z.object({
  items: z
    .array(
      z.object({
        clientId: z.string().min(1).max(120),
        bankId: z.string().uuid(),
        branchId: z.string().uuid().optional().nullable(),
        fileHash: z.string().trim().min(16).max(128),
      })
    )
    .min(1)
    .max(50),
});

/**
 * Super-Admin-only pre-flight SHA-256 duplicate check for multi-PDF / multi-BOQ batch uploads.
 * Scoped per (bank, branch/library, fileHash) so separate branches can upload identical templates if needed.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = checkDuplicatesSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid duplicate check payload." }, { status: 400 });
    }

    const uniqueHashes = Array.from(new Set(parsed.data.items.map((i) => i.fileHash)));
    const existingRes = await query<{
      id: string;
      bank_id: string;
      branch_id: string | null;
      bank_name: string;
      title: string;
      edition: string;
      version_number: number;
      file_hash: string;
      status: string;
      page_count: number;
    }>(
      `SELECT d.id, d.bank_id, d.branch_id, b.name AS bank_name, d.title, d.edition,
              d.version_number, d.file_hash, d.status, d.page_count
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE d.user_id = $1
         AND d.file_hash = ANY($2::text[])
         AND d.status <> 'failed'`,
      [auth.orgOwnerId, uniqueHashes]
    );

    const byScopeAndHash = new Map<string, (typeof existingRes.rows)[number]>();
    for (const row of existingRes.rows) {
      byScopeAndHash.set(`${row.bank_id}:${row.branch_id || ""}:${row.file_hash}`, row);
    }

    const duplicates: Record<
      string,
      {
        id: string;
        bankName: string;
        title: string;
        edition: string;
        versionNumber: number;
        status: string;
        pageCount: number;
      }
    > = {};

    for (const item of parsed.data.items) {
      const match = byScopeAndHash.get(`${item.bankId}:${item.branchId || ""}:${item.fileHash}`);
      if (match) {
        duplicates[item.clientId] = {
          id: match.id,
          bankName: match.bank_name,
          title: match.title,
          edition: match.edition,
          versionNumber: match.version_number || 1,
          status: match.status,
          pageCount: match.page_count,
        };
      }
    }

    return NextResponse.json({ duplicates });
  } catch (err) {
    console.error("Duplicate check error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Duplicate check failed." }, { status: 500 });
  }
}
