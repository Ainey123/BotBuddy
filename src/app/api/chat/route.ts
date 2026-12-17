import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getAccessibleDocumentIdsSet,
  resolvePackageScopeForUser,
  type ResolvedPackageScope,
} from "@/lib/access-control";
import { requireAuth } from "@/lib/auth";
import {
  buildRagCacheKey,
  getBankScopeVersion,
  getCachedRagAnswer,
  setCachedRagAnswer,
} from "@/lib/cache";
import { query } from "@/lib/db";
import {
  GeminiRateLimitError,
  generateGroundedAnswer,
  streamGroundedAnswer,
} from "@/lib/gemini";
import { retrieveEvidenceForChat } from "@/lib/rag";
import { checkRateLimit } from "@/lib/rate-limit";
import type { Citation } from "@/types/botbuddy";

export const maxDuration = 60;

const chatSchema = z.object({
  conversationId: z.string().uuid().optional().nullable(),
  bankId: z.string().uuid().optional().nullable(),
  packageId: z.string().uuid().optional().nullable(),
  compareBankId: z.string().uuid().optional().nullable(),
  documentId: z.string().uuid().optional().nullable(),
  documentIds: z.array(z.string().uuid()).max(20).optional().nullable(),
  compareDocumentId: z.string().uuid().optional().nullable(),
  categoryFilter: z.string().max(40).optional().nullable(),
  mode: z
    .enum([
      "package_linked",
      "single_bank",
      "latest_version",
      "single_document",
      "compare_documents",
      "compare_boq_manual",
      "compare_banks",
    ])
    .default("latest_version"),
  language: z.enum(["en", "ur"]).default("en"),
  question: z.string().trim().min(1).max(4000),
  regenerate: z.boolean().optional().default(false),
  stream: z.boolean().optional().default(false),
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

function formatSseEvent(payload: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  const rl = checkRateLimit(`chat:${auth.user.id}`, 80, 10 * 60_000);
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
    const wantsStream =
      data.stream || (req.headers.get("accept") || "").includes("text/event-stream");

    // STRICT SERVER-SIDE BRANCH ISOLATION (never trust browser-sent branchId/bankId/docIds!)
    if (!auth.isSuperAdmin && data.mode === "compare_banks") {
      return NextResponse.json(
        { error: "Cross-bank comparison is only available to Super Admin." },
        { status: 403 }
      );
    }

    let packageScope: ResolvedPackageScope | null = null;
    if (data.mode === "package_linked" || data.packageId) {
      if (data.packageId) {
        packageScope = await resolvePackageScopeForUser(
          auth.user,
          auth.orgOwnerId,
          data.packageId
        );
        if (!packageScope) {
          return NextResponse.json(
            { error: "Selected document package was not found or is not accessible to your branch." },
            { status: 404 }
          );
        }
      } else if (data.mode === "package_linked" && !auth.isSuperAdmin && auth.user.branchId) {
        // Default to latest active package for this authenticated branch
        const latestPkg = await query<{ id: string }>(
          `SELECT id FROM botbuddy_document_packages
           WHERE user_id = $1 AND branch_id = $2 AND status = 'active'
           ORDER BY updated_at DESC LIMIT 1`,
          [auth.orgOwnerId, auth.user.branchId]
        );
        if (latestPkg.rows.length > 0) {
          packageScope = await resolvePackageScopeForUser(
            auth.user,
            auth.orgOwnerId,
            latestPkg.rows[0].id
          );
        }
      }
      if (data.mode === "package_linked" && !packageScope) {
        return NextResponse.json(
          { error: "No active document package is assigned to this branch yet." },
          { status: 404 }
        );
      }
    }

    const resolvedBankId = auth.isSuperAdmin
      ? packageScope?.bankId || data.bankId || null
      : auth.user.bankId || null;

    if (!resolvedBankId) {
      return NextResponse.json(
        { error: "A valid bank or branch package is required." },
        { status: auth.isSuperAdmin ? 400 : 403 }
      );
    }

    const resolvedCompareBankId = auth.isSuperAdmin ? data.compareBankId || null : null;
    if (data.mode === "compare_banks") {
      if (!resolvedCompareBankId || resolvedCompareBankId === resolvedBankId) {
        return NextResponse.json(
          { error: "Please select a second bank for cross-bank comparison." },
          { status: 400 }
        );
      }
    }

    // IDOR Guard: if a branch user explicitly passes ANY documentId / documentIds / compareDocumentId,
    // verify EVERY SINGLE ONE is inside their authenticated branch's accessible document set!
    const primaryIds =
      data.documentIds && data.documentIds.length > 0
        ? Array.from(new Set(data.documentIds))
        : data.documentId
        ? [data.documentId]
        : [];
    const requestedDocIds = Array.from(
      new Set([...primaryIds, data.compareDocumentId].filter((x): x is string => Boolean(x)))
    );

    if (!auth.isSuperAdmin && requestedDocIds.length > 0) {
      const accessibleSet = await getAccessibleDocumentIdsSet(auth.user, auth.orgOwnerId);
      for (const reqDocId of requestedDocIds) {
        if (!accessibleSet.has(reqDocId)) {
          return NextResponse.json(
            { error: "Forbidden: requested document is outside your branch's authorized workspace." },
            { status: 403 }
          );
        }
      }
    }

    const bankIdsToScope =
      data.mode === "compare_banks" && resolvedCompareBankId
        ? [resolvedBankId, resolvedCompareBankId]
        : [resolvedBankId];

    // Bank validation + Scope version + Optional Conversation/History lookup in parallel
    const [banksRes, baseScopeVersion, existingConvAndHist] = await Promise.all([
      query<{ id: string; name: string }>(
        `SELECT id, name FROM botbuddy_banks
         WHERE id = ANY($1::uuid[]) AND user_id = $2`,
        [bankIdsToScope, auth.orgOwnerId]
      ),
      getBankScopeVersion(auth.orgOwnerId, bankIdsToScope),
      data.conversationId
        ? Promise.all([
            query<{ id: string }>(
              "SELECT id FROM botbuddy_conversations WHERE id = $1 AND user_id = $2",
              [data.conversationId, auth.user.id]
            ),
            query<{ id: string; role: "user" | "assistant"; content: string }>(
              `SELECT id, role, content
               FROM botbuddy_messages
               WHERE conversation_id = $1 AND user_id = $2 AND role IN ('user', 'assistant')
               ORDER BY created_at DESC
               LIMIT 8`,
              [data.conversationId, auth.user.id]
            ),
          ])
        : Promise.resolve(null),
    ]);

    const scopeVersion = packageScope
      ? `${baseScopeVersion}|pkg:${packageScope.packageId}:${packageScope.allIds.slice().sort().join(",")}`
      : baseScopeVersion;

    const primaryBank = banksRes.rows.find((b) => b.id === resolvedBankId);
    if (!primaryBank) {
      return NextResponse.json({ error: "Selected bank not found." }, { status: 404 });
    }

    let compareBankName: string | null = null;
    if (data.mode === "compare_banks") {
      const cb = banksRes.rows.find((b) => b.id === resolvedCompareBankId);
      if (!cb) {
        return NextResponse.json({ error: "Comparison bank not found." }, { status: 404 });
      }
      compareBankName = cb.name;
    }

    let conversationId: string | null = null;
    let orderedHistory: Array<{ id: string; role: "user" | "assistant"; content: string }> = [];

    if (existingConvAndHist && existingConvAndHist[0].rows.length > 0) {
      conversationId = existingConvAndHist[0].rows[0].id;
      orderedHistory = [...existingConvAndHist[1].rows].reverse();
    }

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

    const resolvedBranchId = auth.user.branchId || packageScope?.branchId || null;

    if (!conversationId) {
      const autoTitle =
        data.question.length > 72 ? `${data.question.slice(0, 72)}...` : data.question;
      const convIns = await query<{ id: string }>(
        `INSERT INTO botbuddy_conversations (
          user_id, branch_id, package_id, bank_id, compare_bank_id, document_id, compare_document_id,
          mode, title, language
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING id`,
        [
          auth.user.id,
          resolvedBranchId,
          packageScope?.packageId || null,
          resolvedBankId,
          data.mode === "compare_banks" ? resolvedCompareBankId : null,
          data.documentId || null,
          data.mode === "compare_documents" || data.mode === "compare_boq_manual"
            ? data.compareDocumentId || null
            : null,
          data.mode,
          autoTitle,
          data.language,
        ]
      );
      conversationId = convIns.rows[0].id;
    } else {
      void query(
        `UPDATE botbuddy_conversations
         SET branch_id = COALESCE($1, branch_id),
             package_id = $2,
             bank_id = $3,
             compare_bank_id = $4,
             document_id = $5,
             compare_document_id = $6,
             mode = $7,
             language = $8,
             updated_at = NOW()
         WHERE id = $9 AND user_id = $10`,
        [
          resolvedBranchId,
          packageScope?.packageId || null,
          resolvedBankId,
          data.mode === "compare_banks" ? resolvedCompareBankId : null,
          data.documentId || null,
          data.mode === "compare_documents" || data.mode === "compare_boq_manual"
            ? data.compareDocumentId || null
            : null,
          data.mode,
          data.language,
          conversationId,
          auth.user.id,
        ]
      ).catch(() => {});
    }

    const hasLiveVision = Boolean(data.liveVisionImages && data.liveVisionImages.length > 0);
    const lastUserTurn = [...orderedHistory]
      .reverse()
      .find((m) => m.role === "user")?.content;
    const isShortFollowUp =
      data.question.split(/\s+/).length <= 7 &&
      Boolean(lastUserTurn) &&
      !/\b(page|section|material|board|elements|design|banking hall|hvac|mep|floor|plan|drawing|boq|electrical|mumty|covered|area|ton|ups|it|lop)\b/i.test(
        data.question
      );
    const retrievalQuery = isShortFollowUp
      ? `${lastUserTurn} — Follow-up: ${data.question}`
      : data.question;

    const canUseCache = !data.regenerate && !hasLiveVision;
    const cacheKey = buildRagCacheKey({
      userId: auth.user.id,
      mode: data.mode,
      bankId: resolvedBankId,
      branchId: resolvedBranchId,
      packageId: packageScope?.packageId || null,
      compareBankId: resolvedCompareBankId,
      documentId: data.documentId,
      documentIds: primaryIds.length > 0 ? primaryIds : null,
      compareDocumentId: data.compareDocumentId,
      categoryFilter: data.categoryFilter,
      language: data.language,
      question: retrievalQuery,
      scopeVersion,
      historyContextKey: isShortFollowUp ? lastUserTurn : "",
    });

    const [userMsgRes, cachedHit] = await Promise.all([
      !data.regenerate
        ? query<{ id: string }>(
            `INSERT INTO botbuddy_messages (user_id, conversation_id, role, content, language, citations)
             VALUES ($1, $2, 'user', $3, $4, '[]'::jsonb)
             RETURNING id`,
            [auth.user.id, conversationId, data.question, data.language]
          )
        : Promise.resolve({ rows: [] as Array<{ id: string }> }),
      canUseCache ? getCachedRagAnswer(cacheKey, auth.user.id) : Promise.resolve(null),
    ]);

    const userMessageId = userMsgRes.rows[0]?.id || null;

    if (cachedHit) {
      const assistantIns = await query<{ id: string; created_at: Date }>(
        `INSERT INTO botbuddy_messages (
          user_id, conversation_id, role, content, language, citations, metadata
        )
        VALUES ($1, $2, 'assistant', $3, $4, $5::jsonb, $6::jsonb)
        RETURNING id, created_at`,
        [
          auth.user.id,
          conversationId,
          cachedHit.answer,
          data.language,
          JSON.stringify(cachedHit.citations),
          JSON.stringify({
            model: cachedHit.model,
            cached: true,
            evidenceCount: cachedHit.citations.length,
          }),
        ]
      );

      const messagePayload = {
        id: assistantIns.rows[0].id,
        conversationId,
        role: "assistant" as const,
        content: cachedHit.answer,
        language: data.language,
        citations: cachedHit.citations,
        metadata: {
          model: cachedHit.model,
          cached: true,
          evidenceCount: cachedHit.citations.length,
        },
        createdAt: assistantIns.rows[0].created_at.toISOString(),
      };

      if (wantsStream) {
        const sseStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              formatSseEvent({
                type: "meta",
                conversationId,
                userMessageId,
                citations: cachedHit.citations,
                cached: true,
              })
            );
            controller.enqueue(
              formatSseEvent({ type: "delta", delta: cachedHit.answer })
            );
            controller.enqueue(
              formatSseEvent({
                type: "done",
                conversationId,
                userMessageId,
                cached: true,
                message: messagePayload,
              })
            );
            controller.close();
          },
        });
        return new NextResponse(sseStream, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
          },
        });
      }

      return NextResponse.json({
        conversationId,
        userMessageId,
        cached: true,
        message: messagePayload,
      });
    }

    const [{ passages, boqItems }, docLabelsRes] = await Promise.all([
      retrieveEvidenceForChat({
        userId: auth.orgOwnerId,
        user: auth.user,
        mode: data.mode,
        bankId: resolvedBankId,
        compareBankId: resolvedCompareBankId,
        documentId: data.documentId,
        documentIds: primaryIds.length > 0 ? primaryIds : null,
        compareDocumentId: data.compareDocumentId,
        packageScope,
        categoryFilter: data.categoryFilter,
        question: retrievalQuery,
      }),
      requestedDocIds.length > 0
        ? query<{ id: string; title: string; edition: string; version_number: number }>(
            "SELECT id, title, edition, version_number FROM botbuddy_documents WHERE id = ANY($1::uuid[]) AND user_id = $2",
            [requestedDocIds, auth.orgOwnerId]
          )
        : Promise.resolve({
            rows: [] as Array<{
              id: string;
              title: string;
              edition: string;
              version_number: number;
            }>,
          }),
    ]);

    const formatDocLbl = (id?: string | null) => {
      if (!id) return null;
      const found = docLabelsRes.rows.find((d) => d.id === id);
      return found ? `${found.title} (${found.edition}, v${found.version_number})` : null;
    };

    const citationMap = new Map<string, Citation>();
    for (const p of passages) {
      const key = `${p.citation.documentId}:${p.citation.sourceType || "pdf_page"}:${p.citation.pageNumber}`;
      const prev = citationMap.get(key);
      if (!prev || p.citation.score > prev.score) {
        citationMap.set(key, p.citation);
      }
    }
    const uniqueCitations = Array.from(citationMap.values()).sort(
      (a, b) => b.score - a.score
    );

    const primaryDocLabel =
      primaryIds.length > 1
        ? primaryIds
            .map((id) => formatDocLbl(id))
            .filter((x): x is string => Boolean(x))
            .join("; ")
        : formatDocLbl(data.documentId);

    const packageContext =
      data.mode === "package_linked" && packageScope
        ? {
            title: packageScope.title,
            projectRef: packageScope.projectRef,
            branchName: packageScope.branchName,
            branchCode: packageScope.branchCode,
            hasBoq: packageScope.boqIds.length > 0,
            hasManual: packageScope.manualIds.length > 0,
            manualLabel: packageScope.manualDocumentTitle
              ? `${packageScope.manualDocumentTitle}${
                  packageScope.manualDocumentEdition ? ` (${packageScope.manualDocumentEdition})` : ""
                }`
              : null,
            hasLop: packageScope.lopIds.length > 0,
          }
        : null;

    const ragInput = {
      question: data.question,
      language: data.language,
      mode: data.mode,
      primaryBankName: primaryBank.name,
      compareBankName,
      primaryDocLabel,
      compareDocLabel: formatDocLbl(data.compareDocumentId),
      packageContext,
      evidence: passages.map((p) => ({
        citation: p.citation,
        content: p.content,
        visionSummary: p.visionSummary,
      })),
      boqItems,
      history: orderedHistory.map((m) => ({ role: m.role, content: m.content })),
      liveVisionImages: data.liveVisionImages?.map((img) => ({
        bankName: img.bankName,
        documentTitle: img.documentTitle,
        pageNumber: img.pageNumber,
        sectionTitle: img.sectionTitle ?? null,
        imageDataUrl: img.imageDataUrl,
      })),
    };

    if (wantsStream) {
      const capturedConvId = conversationId;
      const sseStream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            controller.enqueue(
              formatSseEvent({
                type: "meta",
                conversationId: capturedConvId,
                userMessageId,
                citations: uniqueCitations,
                cached: false,
              })
            );

            const generated = await streamGroundedAnswer(ragInput, (delta) => {
              controller.enqueue(formatSseEvent({ type: "delta", delta }));
            });

            const assistantIns = await query<{ id: string; created_at: Date }>(
              `INSERT INTO botbuddy_messages (
                user_id, conversation_id, role, content, language, citations, metadata
              )
              VALUES ($1, $2, 'assistant', $3, $4, $5::jsonb, $6::jsonb)
              RETURNING id, created_at`,
              [
                auth.user.id,
                capturedConvId,
                generated.answer,
                data.language,
                JSON.stringify(uniqueCitations),
                JSON.stringify({
                  model: generated.model,
                  cached: false,
                  evidenceCount: passages.length,
                  boqItemCount: boqItems.length,
                  usedLiveVision: hasLiveVision,
                  packageId: packageScope?.packageId || null,
                  usage: generated.usage || null,
                }),
              ]
            );

            await Promise.all([
              query("UPDATE botbuddy_conversations SET updated_at = NOW() WHERE id = $1", [
                capturedConvId,
              ]),
              canUseCache && generated.answer.length > 0
                ? setCachedRagAnswer({
                    cacheKey,
                    userId: auth.user.id,
                    bankId: resolvedBankId,
                    scopeVersion,
                    language: data.language,
                    question: retrievalQuery,
                    answer: generated.answer,
                    citations: uniqueCitations,
                    model: generated.model,
                  })
                : Promise.resolve(),
            ]);

            controller.enqueue(
              formatSseEvent({
                type: "done",
                conversationId: capturedConvId,
                userMessageId,
                cached: false,
                message: {
                  id: assistantIns.rows[0].id,
                  conversationId: capturedConvId,
                  role: "assistant",
                  content: generated.answer,
                  language: data.language,
                  citations: uniqueCitations,
                  metadata: {
                    model: generated.model,
                    cached: false,
                    evidenceCount: passages.length,
                    boqItemCount: boqItems.length,
                    usedLiveVision: hasLiveVision,
                    packageId: packageScope?.packageId || null,
                  },
                  createdAt: assistantIns.rows[0].created_at.toISOString(),
                },
              })
            );
          } catch (streamErr) {
            const msg =
              streamErr instanceof GeminiRateLimitError
                ? streamErr.message
                : "Unable to generate AI response. Please try again.";
            controller.enqueue(formatSseEvent({ type: "error", error: msg }));
          } finally {
            controller.close();
          }
        },
      });

      return new NextResponse(sseStream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }

    const generated = await generateGroundedAnswer(ragInput);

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
          cached: false,
          evidenceCount: passages.length,
          boqItemCount: boqItems.length,
          usedLiveVision: hasLiveVision,
          packageId: packageScope?.packageId || null,
          usage: generated.usage || null,
        }),
      ]
    );

    await Promise.all([
      query("UPDATE botbuddy_conversations SET updated_at = NOW() WHERE id = $1", [
        conversationId,
      ]),
      canUseCache && generated.answer.length > 0
        ? setCachedRagAnswer({
            cacheKey,
            userId: auth.user.id,
            bankId: resolvedBankId,
            scopeVersion,
            language: data.language,
            question: retrievalQuery,
            answer: generated.answer,
            citations: uniqueCitations,
            model: generated.model,
          })
        : Promise.resolve(),
    ]);

    return NextResponse.json({
      conversationId,
      userMessageId,
      cached: false,
      message: {
        id: assistantIns.rows[0].id,
        conversationId,
        role: "assistant",
        content: generated.answer,
        language: data.language,
        citations: uniqueCitations,
        metadata: {
          model: generated.model,
          cached: false,
          evidenceCount: passages.length,
          boqItemCount: boqItems.length,
          usedLiveVision: hasLiveVision,
          packageId: packageScope?.packageId || null,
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
