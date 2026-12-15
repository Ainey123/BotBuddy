import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { query } from "@/lib/db";
import { GeminiRateLimitError, generateGroundedAnswer } from "@/lib/gemini";
import { retrieveEvidenceForChat } from "@/lib/rag";
import { checkRateLimit } from "@/lib/rate-limit";
import type { Citation } from "@/types/botbuddy";

export const maxDuration = 60;

const chatSchema = z.object({
  conversationId: z.string().uuid().optional().nullable(),
  bankId: z.string().uuid(),
  compareBankId: z.string().uuid().optional().nullable(),
  documentId: z.string().uuid().optional().nullable(),
  compareDocumentId: z.string().uuid().optional().nullable(),
  mode: z
    .enum(["single_bank", "single_document", "compare_documents", "compare_banks"])
    .default("single_bank"),
  language: z.enum(["en", "ur"]).default("en"),
  question: z.string().trim().min(1).max(4000),
  regenerate: z.boolean().optional().default(false),
  liveVisionImages: z
    .array(
      z.object({
        bankName: z.string(),
        documentTitle: z.string(),
        pageNumber: z.number().int().min(1),
        sectionTitle: z.string().nullable().optional(),
        imageDataUrl: z.string().startsWith("data:image/").max(3_500_000),
      })
    )
    .max(3)
    .optional(),
});

export async function POST(req: NextRequest) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const rl = checkRateLimit(`chat:${auth.user.id}`, 60, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded. Please wait a moment before sending another question." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const parsed = chatSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid chat request." },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Validate ownership of primary bank
    const bankRes = await query<{ id: string; name: string }>(
      "SELECT id, name FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
      [data.bankId, auth.user.id]
    );
    if (bankRes.rows.length === 0) {
      return NextResponse.json({ error: "Selected bank not found." }, { status: 404 });
    }
    const primaryBank = bankRes.rows[0];

    let compareBankName: string | null = null;
    if (data.mode === "compare_banks") {
      if (!data.compareBankId || data.compareBankId === data.bankId) {
        return NextResponse.json(
          { error: "Please select a second bank for cross-bank comparison." },
          { status: 400 }
        );
      }
      const cbRes = await query<{ id: string; name: string }>(
        "SELECT id, name FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
        [data.compareBankId, auth.user.id]
      );
      if (cbRes.rows.length === 0) {
        return NextResponse.json({ error: "Comparison bank not found." }, { status: 404 });
      }
      compareBankName = cbRes.rows[0].name;
    }

    // Create or reuse conversation
    let conversationId = data.conversationId || null;
    if (conversationId) {
      const checkConv = await query<{ id: string }>(
        "SELECT id FROM botbuddy_conversations WHERE id = $1 AND user_id = $2",
        [conversationId, auth.user.id]
      );
      if (checkConv.rows.length === 0) {
        conversationId = null;
      }
    }

    if (!conversationId) {
      const autoTitle =
        data.question.length > 72 ? `${data.question.slice(0, 72)}...` : data.question;
      const convIns = await query<{ id: string }>(
        `INSERT INTO botbuddy_conversations (
          user_id, bank_id, compare_bank_id, document_id, compare_document_id,
          mode, title, language
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id`,
        [
          auth.user.id,
          data.bankId,
          data.mode === "compare_banks" ? data.compareBankId : null,
          data.documentId || null,
          data.mode === "compare_documents" ? data.compareDocumentId || null : null,
          data.mode,
          autoTitle,
          data.language,
        ]
      );
      conversationId = convIns.rows[0].id;
    } else {
      await query(
        `UPDATE botbuddy_conversations
         SET bank_id = $1,
             compare_bank_id = $2,
             document_id = $3,
             compare_document_id = $4,
             mode = $5,
             language = $6,
             updated_at = NOW()
         WHERE id = $7 AND user_id = $8`,
        [
          data.bankId,
          data.mode === "compare_banks" ? data.compareBankId : null,
          data.documentId || null,
          data.mode === "compare_documents" ? data.compareDocumentId || null : null,
          data.mode,
          data.language,
          conversationId,
          auth.user.id,
        ]
      );
    }

    // Fetch recent history for follow-up context
    const histRes = await query<{ id: string; role: "user" | "assistant"; content: string }>(
      `SELECT id, role, content
       FROM botbuddy_messages
       WHERE conversation_id = $1 AND user_id = $2 AND role IN ('user', 'assistant')
       ORDER BY created_at DESC
       LIMIT 10`,
      [conversationId, auth.user.id]
    );
    const orderedHistory = [...histRes.rows].reverse();

    if (data.regenerate && orderedHistory.length > 0) {
      const last = orderedHistory[orderedHistory.length - 1];
      if (last.role === "assistant") {
        await query("DELETE FROM botbuddy_messages WHERE id = $1 AND user_id = $2", [
          last.id,
          auth.user.id,
        ]);
        orderedHistory.pop();
      }
    }

    // Save user message unless regenerating existing turn
    let userMessageId: string | null = null;
    if (!data.regenerate) {
      const userMsgIns = await query<{ id: string }>(
        `INSERT INTO botbuddy_messages (user_id, conversation_id, role, content, language, citations)
         VALUES ($1, $2, 'user', $3, $4, '[]'::jsonb)
         RETURNING id`,
        [auth.user.id, conversationId, data.question, data.language]
      );
      userMessageId = userMsgIns.rows[0].id;
    }

    // Build context-aware retrieval query for follow-up questions
    const lastUserTurn = [...orderedHistory]
      .reverse()
      .find((m) => m.role === "user")?.content;
    const isShortFollowUp =
      data.question.split(/\s+/).length <= 7 &&
      Boolean(lastUserTurn) &&
      !/\b(page|section|material|board|elements|design|banking hall|hvac|mep)\b/i.test(data.question);
    const retrievalQuery = isShortFollowUp
      ? `${lastUserTurn} — Follow-up: ${data.question}`
      : data.question;

    // Hybrid Semantic + Full-Text + Exact-Page RAG Retrieval strictly scoped to selected bank(s)
    const passages = await retrieveEvidenceForChat({
      userId: auth.user.id,
      mode: data.mode,
      bankId: data.bankId,
      compareBankId: data.compareBankId,
      documentId: data.documentId,
      compareDocumentId: data.compareDocumentId,
      question: retrievalQuery,
    });

    // Deduplicate citations by (documentId, pageNumber) keeping highest score
    const citationMap = new Map<string, Citation>();
    for (const p of passages) {
      const key = `${p.citation.documentId}:${p.citation.pageNumber}`;
      const prev = citationMap.get(key);
      if (!prev || p.citation.score > prev.score) {
        citationMap.set(key, p.citation);
      }
    }
    const uniqueCitations = Array.from(citationMap.values()).sort(
      (a, b) => b.score - a.score
    );

    const generated = await generateGroundedAnswer({
      question: data.question,
      language: data.language,
      mode: data.mode,
      primaryBankName: primaryBank.name,
      compareBankName,
      evidence: passages.map((p) => ({
        citation: p.citation,
        content: p.content,
        visionSummary: p.visionSummary,
      })),
      history: orderedHistory.map((m) => ({ role: m.role, content: m.content })),
      liveVisionImages: data.liveVisionImages?.map((img) => ({
        bankName: img.bankName,
        documentTitle: img.documentTitle,
        pageNumber: img.pageNumber,
        sectionTitle: img.sectionTitle ?? null,
        imageDataUrl: img.imageDataUrl,
      })),
    });

    const assistantIns = await query<{ id: string; created_at: Date }>(
      `INSERT INTO botbuddy_messages (
        user_id, conversation_id, role, content, language, citations, metadata
      )
      VALUES ($1, $2, 'assistant', $3, $4, $5::jsonb, $6::jsonb)
      RETURNING id, created_at`,
      [
        auth.user.id,
        conversationId,
        generated.answer,
        data.language,
        JSON.stringify(uniqueCitations),
        JSON.stringify({
          model: generated.model,
          evidenceCount: passages.length,
          usedLiveVision: Boolean(data.liveVisionImages && data.liveVisionImages.length > 0),
          usage: generated.usage || null,
        }),
      ]
    );

    await query("UPDATE botbuddy_conversations SET updated_at = NOW() WHERE id = $1", [
      conversationId,
    ]);

    return NextResponse.json({
      conversationId,
      userMessageId,
      message: {
        id: assistantIns.rows[0].id,
        conversationId,
        role: "assistant",
        content: generated.answer,
        language: data.language,
        citations: uniqueCitations,
        metadata: {
          model: generated.model,
          evidenceCount: passages.length,
          usedLiveVision: Boolean(data.liveVisionImages && data.liveVisionImages.length > 0),
        },
        createdAt: assistantIns.rows[0].created_at.toISOString(),
      },
    });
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
    const rawMsg = err instanceof Error ? err.message : "unknown";
    console.error("Chat API error:", rawMsg);
    return NextResponse.json(
      { error: "Unable to generate AI response. Please try again." },
      { status: 500 }
    );
  }
}
