import { get } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { canUserAccessDocument } from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

/**
 * Authorized private PDF page image endpoint.
 * Streams compressed thumbnails (?variant=thumb) or high-res previews (?variant=full)
 * strictly from Private Vercel Blob after verifying branch-level document access.
 * Never exposes private Blob URLs or access tokens to the client.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string; page: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  const { id: documentId, page: pageParam } = await context.params;
  const pageNumber = Number.parseInt(pageParam, 10);
  if (!Number.isFinite(pageNumber) || pageNumber < 1 || pageNumber > 5000) {
    return NextResponse.json({ error: "Invalid page number." }, { status: 400 });
  }

  if (!(await canUserAccessDocument(auth.user, auth.orgOwnerId, documentId))) {
    return NextResponse.json({ error: "Page not found." }, { status: 404 });
  }

  const variant =
    new URL(req.url).searchParams.get("variant") === "full" ? "full" : "thumb";

  const res = await query<{
    thumbnail_storage_key: string | null;
    preview_storage_key: string | null;
  }>(
    `SELECT thumbnail_storage_key, preview_storage_key
     FROM botbuddy_document_pages
     WHERE document_id = $1 AND page_number = $2 AND user_id = $3`,
    [documentId, pageNumber, auth.orgOwnerId]
  );

  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Page not found." }, { status: 404 });
  }

  const row = res.rows[0];
  const storageKey =
    variant === "full"
      ? row.preview_storage_key || row.thumbnail_storage_key
      : row.thumbnail_storage_key || row.preview_storage_key;

  if (!storageKey) {
    return NextResponse.json(
      { error: "Preview image not generated for this page yet." },
      { status: 404 }
    );
  }

  try {
    const ifNoneMatch = req.headers.get("if-none-match") || undefined;
    const blobResult = await get(storageKey, {
      access: "private",
      ifNoneMatch,
    });

    if (!blobResult) {
      return NextResponse.json({ error: "Preview image unavailable." }, { status: 404 });
    }

    if (blobResult.statusCode === 304 || !blobResult.stream) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          "Cache-Control": "private, max-age=86400, stale-while-revalidate=604800",
          ...(blobResult.blob?.etag ? { ETag: blobResult.blob.etag } : {}),
        },
      });
    }

    const contentType =
      blobResult.blob?.contentType ||
      (storageKey.endsWith(".webp") ? "image/webp" : "image/jpeg");

    const headers = new Headers();
    headers.set("Content-Type", contentType);
    headers.set(
      "Cache-Control",
      "private, max-age=86400, stale-while-revalidate=604800"
    );
    if (blobResult.blob?.etag) {
      headers.set("ETag", blobResult.blob.etag);
    }
    if (blobResult.blob?.size) {
      headers.set("Content-Length", String(blobResult.blob.size));
    }

    return new NextResponse(blobResult.stream, { status: 200, headers });
  } catch (err) {
    console.error(
      "Page image proxy error:",
      err instanceof Error ? err.message : "unknown"
    );
    return NextResponse.json(
      { error: "Unable to load page preview image." },
      { status: 502 }
    );
  }
}
