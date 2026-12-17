import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextRequest, NextResponse } from "next/server";
import { getOrgOwnerId, getSessionUser } from "@/lib/auth";
import { query } from "@/lib/db";

const MAX_PDF_BYTES = 260 * 1024 * 1024; // 260 MB

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as HandleUploadBody;

    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const user = await getSessionUser(request);
        if (!user) {
          throw new Error("Unauthorized: please sign in to upload documents.");
        }
        if (user.role !== "super_admin") {
          throw new Error("Forbidden: only Super Admin can upload documents.");
        }

        const orgOwnerId = await getOrgOwnerId();
        let bankId = "";
        let documentId = "";
        if (clientPayload) {
          try {
            const parsed = JSON.parse(clientPayload) as {
              bankId?: string;
              documentId?: string;
            };
            bankId = parsed.bankId || "";
            documentId = parsed.documentId || "";
          } catch {
            throw new Error("Invalid upload metadata.");
          }
        }

        const expectedPrefix = `botbuddy/${orgOwnerId}/`;
        if (!pathname.startsWith(expectedPrefix) && !pathname.startsWith(`botbuddy/${user.id}/`)) {
          throw new Error("Invalid upload pathname scope.");
        }

        if (bankId) {
          const bankCheck = await query<{ id: string }>(
            "SELECT id FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
            [bankId, orgOwnerId]
          );
          if (bankCheck.rows.length === 0) {
            throw new Error("Bank access denied.");
          }
        }

        return {
          allowedContentTypes: ["application/pdf"],
          maximumSizeInBytes: MAX_PDF_BYTES,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify({
            userId: orgOwnerId,
            bankId,
            documentId,
          }),
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        if (!tokenPayload) return;
        try {
          const payload = JSON.parse(tokenPayload) as {
            userId?: string;
            documentId?: string;
          };
          if (payload.userId && payload.documentId) {
            await query(
              `UPDATE botbuddy_documents
               SET storage_key = $1, storage_provider = 'vercel_blob', updated_at = NOW()
               WHERE id = $2 AND user_id = $3`,
              [blob.url, payload.documentId, payload.userId]
            );
          }
        } catch (err) {
          console.error(
            "onUploadCompleted update failed:",
            err instanceof Error ? err.message : "unknown"
          );
        }
      },
    });

    return NextResponse.json(jsonResponse);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Blob upload authorization failed.";
    const lower = message.toLowerCase();
    const status = lower.includes("forbidden")
      ? 403
      : lower.includes("unauthorized")
      ? 401
      : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
