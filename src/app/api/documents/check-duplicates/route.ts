import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";
import { requireOwnerForMutation } from "@/lib/owner-guard";

const checkDuplicatesSchema = z.object({
  items: z
    .array(
      z.object({
        clientId: z.string().min(1).max(120),
        bankId: z.string().uuid(),
        fileHash: z.string().trim().min(16).max(128),
      })
    )
    .min(1)
    .max(50),
});

/**
 * Owner-only pre-flight SHA-256 duplicate check for multi-PDF / multi-BOQ batch uploads.
 * Prevents uploading and reprocessing files that already exist under the target bank.
 */
export async function POST(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const ownerDeny = await requireOwnerForMutation(req, auth.user);
  if (ownerDeny) return ownerDeny;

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
      bank_name: string;
      title: string;
      edition: string;
      version_number: number;
      file_hash: string;
      status: string;
      page_count: number;
    }>(
      `SELECT d.id, d.bank_id, b.name AS bank_name, d.title, d.edition,
              d.version_number, d.file_hash, d.status, d.page_count
       FROM botbuddy_documents d
       JOIN botbuddy_banks b ON b.id = d.bank_id
       WHERE d.user_id = $1
         AND d.file_hash = ANY($2::text[])
         AND d.status <> 'failed'`,
      [auth.user.id, uniqueHashes]
    );

    const byBankAndHash = new Map<string, (typeof existingRes.rows)[number]>();
    for (const row of existingRes.rows) {
      byBankAndHash.set(`${row.bank_id}:${row.file_hash}`, row);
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
      const match = byBankAndHash.get(`${item.bankId}:${item.fileHash}`);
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
