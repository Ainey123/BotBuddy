import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const [statsRes, recentDocsRes] = await Promise.all([
      query<{
        total_banks: string;
        total_documents: string;
        indexed_pages: string;
        total_conversations: string;
      }>(
        `SELECT
          (SELECT count(*)::text FROM botbuddy_banks WHERE user_id = $1) AS total_banks,
          (SELECT count(*)::text FROM botbuddy_documents WHERE user_id = $1) AS total_documents,
          (SELECT COALESCE(SUM(processed_pages), 0)::text FROM botbuddy_documents WHERE user_id = $1) AS indexed_pages,
          (SELECT count(*)::text FROM botbuddy_conversations WHERE user_id = $1) AS total_conversations`,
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
         WHERE d.user_id = $1
         ORDER BY d.created_at DESC
         LIMIT 8`,
        [auth.user.id]
      ),
    ]);

    const s = statsRes.rows[0];
    return NextResponse.json({
      stats: {
        totalBanks: Number(s?.total_banks || 0),
        totalDocuments: Number(s?.total_documents || 0),
        indexedPages: Number(s?.indexed_pages || 0),
        totalConversations: Number(s?.total_conversations || 0),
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
