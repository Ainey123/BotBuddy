import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

/**
 * Consolidated single-round-trip bootstrap endpoint for BotBuddy UI.
 * Replaces 5 separate initial API calls with 1 parallel Neon batch.
 */
export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const [banksRes, docsRes, convRes] = await Promise.all([
      query<{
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
         LEFT JOIN botbuddy_documents d ON d.bank_id = b.id
         WHERE b.user_id = $1
         GROUP BY b.id
         ORDER BY b.created_at ASC`,
        [auth.user.id]
      ),
      query<{
        id: string;
        user_id: string;
        bank_id: string;
        bank_name: string;
        title: string;
        original_filename: string;
        edition: string;
        edition_year: number | null;
        file_hash: string;
        file_size_bytes: string;
        mime_type: string;
        storage_key: string | null;
        storage_provider: string;
        page_count: number;
        processed_pages: number;
        ocr_pages_count: number;
        visual_pages_count: number;
        chunk_count: number;
        status: string;
        error_message: string | null;
        metadata: Record<string, unknown>;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT d.*, b.name AS bank_name
         FROM botbuddy_documents d
         JOIN botbuddy_banks b ON b.id = d.bank_id
         WHERE d.user_id = $1
         ORDER BY d.created_at DESC
         LIMIT 50`,
        [auth.user.id]
      ),
      query<{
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
         WHERE c.user_id = $1
         ORDER BY c.updated_at DESC
         LIMIT 40`,
        [auth.user.id]
      ),
    ]);

    const banks = banksRes.rows.map((r) => ({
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
    }));

    const documents = docsRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      title: r.title,
      originalFilename: r.original_filename,
      edition: r.edition,
      editionYear: r.edition_year,
      fileHash: r.file_hash,
      fileSizeBytes: Number(r.file_size_bytes),
      mimeType: r.mime_type,
      storageKey: r.storage_key,
      storageProvider: r.storage_provider,
      pageCount: r.page_count,
      processedPages: r.processed_pages,
      ocrPagesCount: r.ocr_pages_count,
      visualPagesCount: r.visual_pages_count,
      chunkCount: r.chunk_count,
      status: r.status,
      errorMessage: r.error_message,
      metadata: r.metadata || {},
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    }));

    const conversations = convRes.rows.map((r) => ({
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
    }));

    const indexedPages = documents.reduce((acc, d) => acc + d.processedPages, 0);

    return NextResponse.json({
      user: auth.user,
      stats: {
        totalBanks: banks.length,
        totalDocuments: documents.length,
        indexedPages,
        totalConversations: conversations.length,
      },
      banks,
      documents,
      conversations,
    });
  } catch (err) {
    console.error("Workspace bootstrap error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to load workspace." }, { status: 500 });
  }
}
