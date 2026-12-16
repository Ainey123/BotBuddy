import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { searchDocuments } from "@/lib/rag";

export async function GET(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(req.url);
    const q = searchParams.get("q") || "";
    const bankId = searchParams.get("bankId") || null;
    const documentId = searchParams.get("documentId") || null;
    const category = searchParams.get("category") || null;
    const lifecycleStatus = searchParams.get("lifecycleStatus") || null;
    const section = searchParams.get("section") || null;
    const pageRaw = searchParams.get("pageNumber");
    const pageNumber = pageRaw ? Number.parseInt(pageRaw, 10) : null;
    const limit = Number.parseInt(searchParams.get("limit") || "25", 10) || 25;

    const results = await searchDocuments({
      userId: auth.user.id,
      queryText: q,
      bankId,
      documentId,
      category,
      lifecycleStatus,
      sectionFilter: section,
      pageNumber: pageNumber && Number.isFinite(pageNumber) ? pageNumber : null,
      limit,
    });

    return NextResponse.json({ results });
  } catch (err) {
    console.error("Document search error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Search failed." }, { status: 500 });
  }
}
