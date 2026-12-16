import { put } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";
import { requireOwnerForMutation } from "@/lib/owner-guard";

export const maxDuration = 60;

const previewItemSchema = z.object({
  pageNumber: z.number().int().min(1).max(5000),
  thumbnailDataUrl: z.string().startsWith("data:image/").max(600_000),
  previewDataUrl: z.string().startsWith("data:image/").max(2_500_000),
  imageWidth: z.number().int().min(1).max(10000).optional().nullable(),
  imageHeight: z.number().int().min(1).max(10000).optional().nullable(),
  visualRegions: z
    .array(
      z.object({
        label: z.string().max(80),
        x: z.number().min(0).max(100),
        y: z.number().min(0).max(100),
        w: z.number().min(1).max(100),
        h: z.number().min(1).max(100),
      })
    )
    .max(8)
    .optional(),
});

const previewsBatchSchema = z.object({
  pages: z.array(previewItemSchema).min(1).max(12),
});

function decodeDataUrl(dataUrl: string): { buffer: Buffer; mimeType: string; ext: string } {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) throw new Error("Invalid base64 image data URL.");
  const mimeType = match[1];
  const ext = mimeType.includes("webp")
    ? "webp"
    : mimeType.includes("png")
    ? "png"
    : "jpg";
  return { buffer: Buffer.from(match[2], "base64"), mimeType, ext };
}

/**
 * Attaches compressed thumbnails & HD previews to already-indexed PDF pages
 * WITHOUT re-running OCR, re-chunking, or regenerating embeddings.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;
  const ownerDeny = await requireOwnerForMutation(req, auth.user);
  if (ownerDeny) return ownerDeny;
  const { id: documentId } = await context.params;

  try {
    const body = await req.json();
    const parsed = previewsBatchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid previews payload." },
        { status: 400 }
      );
    }

    const docRes = await query<{ id: string; bank_id: string }>(
      "SELECT id, bank_id FROM botbuddy_documents WHERE id = $1 AND user_id = $2",
      [documentId, auth.user.id]
    );
    if (docRes.rows.length === 0) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    const { bank_id: bankId } = docRes.rows[0];

    const updatedPages: number[] = [];

    await Promise.all(
      parsed.data.pages.map(async (item) => {
        const thumb = decodeDataUrl(item.thumbnailDataUrl);
        const full = decodeDataUrl(item.previewDataUrl);

        const basePath = `botbuddy/${auth.user.id}/${bankId}/${documentId}/pages/p-${String(
          item.pageNumber
        ).padStart(4, "0")}`;

        const [thumbBlob, fullBlob] = await Promise.all([
          put(`${basePath}-thumb.${thumb.ext}`, thumb.buffer, {
            access: "private",
            contentType: thumb.mimeType,
            addRandomSuffix: false,
            allowOverwrite: true,
          }),
          put(`${basePath}-full.${full.ext}`, full.buffer, {
            access: "private",
            contentType: full.mimeType,
            addRandomSuffix: false,
            allowOverwrite: true,
          }),
        ]);

        await query(
          `UPDATE botbuddy_document_pages
           SET thumbnail_storage_key = $1,
               preview_storage_key = $2,
               image_width = COALESCE($3, image_width),
               image_height = COALESCE($4, image_height),
               visual_regions = CASE
                 WHEN $5::jsonb IS NOT NULL AND jsonb_array_length($5::jsonb) > 0 THEN $5::jsonb
                 ELSE visual_regions
               END,
               updated_at = NOW()
           WHERE document_id = $6 AND page_number = $7 AND user_id = $8`,
          [
            thumbBlob.url,
            fullBlob.url,
            item.imageWidth ?? null,
            item.imageHeight ?? null,
            item.visualRegions ? JSON.stringify(item.visualRegions) : null,
            documentId,
            item.pageNumber,
            auth.user.id,
          ]
        );
        updatedPages.push(item.pageNumber);
      })
    );

    // Bump document updated_at so RAG caches pick up newly available page preview URLs
    await query(
      "UPDATE botbuddy_documents SET updated_at = NOW() WHERE id = $1 AND user_id = $2",
      [documentId, auth.user.id]
    );

    return NextResponse.json({
      ok: true,
      documentId,
      updatedPages: updatedPages.sort((a, b) => a - b),
    });
  } catch (err) {
    console.error("Save previews error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json(
      { error: "Failed to store page previews." },
      { status: 500 }
    );
  }
}
