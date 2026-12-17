import { NextRequest, NextResponse } from "next/server";
import { appendAccessibleDocumentsClause } from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const docParams: unknown[] = [auth.orgOwnerId];
    const docAccess = appendAccessibleDocumentsClause(auth.user, "d", docParams);

    const recentParams: unknown[] = [auth.orgOwnerId];
    const recentAccess = appendAccessibleDocumentsClause(auth.user, "d", recentParams);

    const bankCountPromise = auth.isSuperAdmin
      ? query<{ c: string }>("SELECT count(*)::text AS c FROM botbuddy_banks WHERE user_id = $1", [
          auth.orgOwnerId,
        ])
      : Promise.resolve({ rows: [{ c: auth.user.bankId ? "1" : "0" }] });

    const [bankRes, docStatsRes, convRes, recentDocsRes] = await Promise.all([
      bankCountPromise,
      query<{ total_documents: string; indexed_pages: string }>(
        `SELECT count(*)::text AS total_documents,
                COALESCE(SUM(d.processed_pages), 0)::text AS indexed_pages
         FROM botbuddy_documents d
         WHERE d.user_id = $1 AND ${docAccess}`,
        docParams
      ),
      query<{ total_conversations: string }>(
        `SELECT count(*)::text AS total_conversations
         FROM botbuddy_conversations
         WHERE user_id = $1`,
        [auth.user.id]
      ),
      query<{
        id: string;
        bank_id: string;
        bank_name: string;
        title: string;
        edition: string;
        page_count: number;
        processed_pages: number;
        ocr_pages_count: number;
        visual_pages_count: number;
        status: string;
        created_at: Date;
      }>(
        `SELECT
          d.id, d.bank_id, b.name AS bank_name, d.title, d.edition,
          d.page_count, d.processed_pages, d.ocr_pages_count, d.visual_pages_count,
          d.status, d.created_at
         FROM botbuddy_documents d
         JOIN botbuddy_banks b ON b.id = d.bank_id
         WHERE d.user_id = $1 AND ${recentAccess}
         ORDER BY d.created_at DESC
         LIMIT 8`,
        recentParams
      ),
    ]);

    return NextResponse.json({
      stats: {
        totalBanks: Number(bankRes.rows[0]?.c || 0),
        totalDocuments: Number(docStatsRes.rows[0]?.total_documents || 0),
        indexedPages: Number(docStatsRes.rows[0]?.indexed_pages || 0),
        totalConversations: Number(convRes.rows[0]?.total_conversations || 0),
      },
      recentDocuments: recentDocsRes.rows.map((r) => ({
        id: r.id,
        bankId: r.bank_id,
        bankName: r.bank_name,
        title: r.title,
        edition: r.edition,
        pageCount: r.page_count,
        processedPages: r.processed_pages,
        ocrPagesCount: r.ocr_pages_count,
        visualPagesCount: r.visual_pages_count,
        status: r.status,
        createdAt: r.created_at.toISOString(),
      })),
    });
  } catch (err) {
    console.error("Dashboard error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to load dashboard." }, { status: 500 });
  }
}
