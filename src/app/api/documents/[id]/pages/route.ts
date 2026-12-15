import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const { id: documentId } = await context.params;
  const { searchParams } = new URL(req.url);
  const pageParam = searchParams.get("page");

  if (pageParam) {
    const pageNumber = Number.parseInt(pageParam, 10);
    if (!Number.isFinite(pageNumber) || pageNumber < 1) {
      return NextResponse.json({ error: "Invalid page number." }, { status: 400 });
    }

    const res = await query<{
      page_number: number;
      page_label: string | null;
      section_title: string | null;
      extracted_text: string;
      ocr_text: string;
      vision_summary: string;
      extraction_method: string;
      has_visual_content: boolean;
      is_scanned: boolean;
      has_garbled_text: boolean;
    }>(
      `SELECT page_number, page_label, section_title, extracted_text, ocr_text,
              vision_summary, extraction_method, has_visual_content, is_scanned, has_garbled_text
       FROM botbuddy_document_pages
       WHERE document_id = $1 AND page_number = $2 AND user_id = $3`,
      [documentId, pageNumber, auth.user.id]
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ page: null });
    }
    const r = res.rows[0];
    return NextResponse.json({
      page: {
        pageNumber: r.page_number,
        pageLabel: r.page_label,
        sectionTitle: r.section_title,
        extractedText: r.extracted_text,
        ocrText: r.ocr_text,
        visionSummary: r.vision_summary,
        extractionMethod: r.extraction_method,
        hasVisualContent: r.has_visual_content,
        isScanned: r.is_scanned,
        hasGarbledText: r.has_garbled_text,
      },
    });
  }

  const listRes = await query<{
    page_number: number;
    page_label: string | null;
    section_title: string | null;
    extraction_method: string;
    has_visual_content: boolean;
    char_count: number;
  }>(
    `SELECT page_number, page_label, section_title, extraction_method, has_visual_content, char_count
     FROM botbuddy_document_pages
     WHERE document_id = $1 AND user_id = $2
     ORDER BY page_number ASC`,
    [documentId, auth.user.id]
  );

  return NextResponse.json({
    pages: listRes.rows.map((r) => ({
      pageNumber: r.page_number,
      pageLabel: r.page_label,
      sectionTitle: r.section_title,
      extractionMethod: r.extraction_method,
      hasVisualContent: r.has_visual_content,
      charCount: r.char_count,
    })),
  });
}
