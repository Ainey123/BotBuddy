import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/auth";
import { GeminiRateLimitError } from "@/lib/gemini";
import { reindexDocumentEmbeddings } from "@/lib/reindex";
import { checkRateLimit } from "@/lib/rate-limit";

export const maxDuration = 60;

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id } = await context.params;

  const rl = checkRateLimit(`reindex:${auth.user.id}`, 20, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Re-index rate limit reached. Please wait briefly." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const force = Boolean(body?.force);

    const result = await reindexDocumentEmbeddings({
      documentId: id,
      userId: auth.orgOwnerId,
      force,
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof GeminiRateLimitError) {
      return NextResponse.json(
        { error: err.message, retryAfterSeconds: err.retryAfterSeconds },
        {
          status: 429,
          headers: { "Retry-After": String(err.retryAfterSeconds) },
        }
      );
    }
    const msg = err instanceof Error ? err.message : "Re-indexing failed.";
    return NextResponse.json(
      { error: msg },
      { status: msg === "Document not found." ? 404 : 500 }
    );
  }
}
