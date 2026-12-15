import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import {
  EMBEDDING_MODEL,
  GEMINI_CHAT_MODEL,
  GEMINI_VISION_MODEL,
} from "@/lib/gemini";

export async function GET() {
  try {
    const res = await query<{ ok: number; has_vector: boolean }>(
      `SELECT 1 AS ok, EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'vector') AS has_vector`
    );
    return NextResponse.json({
      status: "ok",
      database: "connected",
      pgvector: Boolean(res.rows[0]?.has_vector),
      blobStorageConfigured: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
      aiProvider: "google-gemini-free-tier",
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      models: {
        chat: GEMINI_CHAT_MODEL,
        vision: GEMINI_VISION_MODEL,
        embedding: EMBEDDING_MODEL,
      },
    });
  } catch {
    return NextResponse.json(
      { status: "degraded", database: "error" },
      { status: 503 }
    );
  }
}
