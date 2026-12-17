import { NextRequest, NextResponse } from "next/server";
import { canUserAccessDocument, UUID_REGEX } from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import { searchDocuments } from "@/lib/rag";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(req.url);
    const q = searchParams.get("q") || "";
    const rawBankId = searchParams.get("bankId") || null;
    const rawDocumentId = searchParams.get("documentId") || null;
    const category = searchParams.get("category") || null;
    const lifecycleStatus = searchParams.get("lifecycleStatus") || null;
    const section = searchParams.get("section") || null;
    const pageRaw = searchParams.get("pageNumber");
    const pageNumber = pageRaw ? Number.parseInt(pageRaw, 10) : null;
    const limit = Number.parseInt(searchParams.get("limit") || "25", 10) || 25;

    // For branch users, ignore any browser-supplied bankId and strictly scope to their branch's bank & docs
    const bankId = auth.isSuperAdmin
      ? rawBankId && UUID_REGEX.test(rawBankId)
        ? rawBankId
        : null
      : auth.user.bankId || null;

    if (!auth.isSuperAdmin && !bankId) {
      return NextResponse.json({ results: [] });
    }

    const documentId =
      rawDocumentId && UUID_REGEX.test(rawDocumentId) ? rawDocumentId : null;
    if (documentId && !(await canUserAccessDocument(auth.user, auth.orgOwnerId, documentId))) {
      return NextResponse.json({ results: [] });
    }

    const results = await searchDocuments({
      userId: auth.orgOwnerId,
      user: auth.user,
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
