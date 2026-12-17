import { get, head } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { canUserAccessDocument } from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";

export async function HEAD(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;

  if (!(await canUserAccessDocument(auth.user, auth.orgOwnerId, id))) {
    return new NextResponse(null, { status: 404 });
  }

  const docRes = await query<{
    storage_key: string | null;
    file_size_bytes: string;
    original_filename: string;
    mime_type: string | null;
  }>(
    `SELECT storage_key, file_size_bytes, original_filename, mime_type
     FROM botbuddy_documents
     WHERE id = $1 AND user_id = $2`,
    [id, auth.orgOwnerId]
  );

  if (docRes.rows.length === 0 || !docRes.rows[0].storage_key) {
    return new NextResponse(null, { status: 404 });
  }

  let size = Number(docRes.rows[0].file_size_bytes);
  try {
    const meta = await head(docRes.rows[0].storage_key);
    if (meta?.size) size = meta.size;
  } catch {
    // Use DB size fallback
  }

  return new NextResponse(null, {
    status: 200,
    headers: {
      "Content-Type": docRes.rows[0].mime_type || "application/pdf",
      "Content-Length": String(size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=300",
    },
  });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;

  if (!(await canUserAccessDocument(auth.user, auth.orgOwnerId, id))) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const docRes = await query<{
    storage_key: string | null;
    original_filename: string;
    file_size_bytes: string;
    mime_type: string | null;
    source_format: string | null;
  }>(
    `SELECT storage_key, original_filename, file_size_bytes, mime_type, source_format
     FROM botbuddy_documents
     WHERE id = $1 AND user_id = $2`,
    [id, auth.orgOwnerId]
  );

  if (docRes.rows.length === 0) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const storageKey = docRes.rows[0].storage_key;
  if (!storageKey) {
    return NextResponse.json(
      { error: "Source file binary is not attached to this document." },
      { status: 404 }
    );
  }

  try {
    const rangeHeader = req.headers.get("range");
    const isExcel =
      docRes.rows[0].source_format === "xls" || docRes.rows[0].source_format === "xlsx";
    const download = new URL(req.url).searchParams.get("download") === "1" || isExcel;

    const result = await get(storageKey, {
      access: "private",
      headers: rangeHeader ? { Range: rangeHeader } : undefined,
    });

    if (!result || result.statusCode === 304 || !result.stream) {
      return new NextResponse(null, { status: 304 });
    }

    const responseHeaders = new Headers();
    responseHeaders.set("Content-Type", docRes.rows[0].mime_type || "application/pdf");
    responseHeaders.set("Accept-Ranges", "bytes");
    responseHeaders.set("Cache-Control", "private, max-age=300");

    const safeName = docRes.rows[0].original_filename.replace(/["\r\n]/g, "_");
    responseHeaders.set(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${safeName}"`
    );

    const contentRange = result.headers.get("content-range");
    const contentLength = result.headers.get("content-length");
    if (contentRange) responseHeaders.set("Content-Range", contentRange);
    if (contentLength) {
      responseHeaders.set("Content-Length", contentLength);
    } else if (result.blob?.size) {
      responseHeaders.set("Content-Length", String(result.blob.size));
    }

    const status = contentRange ? 206 : 200;
    return new NextResponse(result.stream, { status, headers: responseHeaders });
  } catch (err) {
    console.error("Private file stream error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Unable to stream private document." }, { status: 502 });
  }
}
