import crypto from "crypto";
import { formatVectorLiteral, query } from "@/lib/db";
import { EMBEDDING_MODEL, embedTexts } from "@/lib/gemini";
import type { Citation, Language } from "@/types/botbuddy";

interface LruEntry<T> {
  value: T;
  expiresAt: number;
}

class MemoryLru<T> {
  private map = new Map<string, LruEntry<T>>();
  constructor(private readonly maxEntries: number) {}

  get(key: string): T | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.map.delete(key);
      return null;
    }
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
}

export interface CachedRagResult {
  answer: string;
  citations: Citation[];
  model: string;
  scopeVersion: string;
}

declare global {
  var __botbuddyEmbedLru: MemoryLru<string> | undefined;
  var __botbuddyRagLru: MemoryLru<CachedRagResult> | undefined;
}

function getEmbedLru(): MemoryLru<string> {
  if (!globalThis.__botbuddyEmbedLru) {
    globalThis.__botbuddyEmbedLru = new MemoryLru<string>(250);
  }
  return globalThis.__botbuddyEmbedLru;
}

function getRagLru(): MemoryLru<CachedRagResult> {
  if (!globalThis.__botbuddyRagLru) {
    globalThis.__botbuddyRagLru = new MemoryLru<CachedRagResult>(200);
  }
  return globalThis.__botbuddyRagLru;
}

export function clearRagMemoryCache(): void {
  globalThis.__botbuddyRagLru = new MemoryLru<CachedRagResult>(200);
}

export function normalizeQueryKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/**
 * Returns the pgvector literal string `[...]` for a search/chat query.
 * Reuses L1 in-memory cache -> L2 persistent Neon `botbuddy_query_embeddings` ->
 * calls Gemini `gemini-embedding-001` ONLY on a true cache miss!
 */
export async function getCachedQueryEmbeddingLiteral(
  rawQuery: string
): Promise<{ vectorLiteral: string; cacheHit: boolean }> {
  const normalized = normalizeQueryKey(rawQuery);
  const queryHash = sha256Hex(normalized);
  const memKey = `${EMBEDDING_MODEL}:${queryHash}`;

  const memHit = getEmbedLru().get(memKey);
  if (memHit) {
    return { vectorLiteral: memHit, cacheHit: true };
  }

  // L2 Neon query embedding cache
  try {
    const dbRes = await query<{ vec_text: string }>(
      `SELECT embedding::text AS vec_text
       FROM botbuddy_query_embeddings
       WHERE query_hash = $1 AND model = $2`,
      [queryHash, EMBEDDING_MODEL]
    );
    if (dbRes.rows.length > 0 && dbRes.rows[0].vec_text) {
      const literal = dbRes.rows[0].vec_text;
      getEmbedLru().set(memKey, literal, 30 * 60_000);
      // Fire-and-forget usage bump
      void query(
        `UPDATE botbuddy_query_embeddings
         SET hit_count = hit_count + 1, last_used_at = NOW()
         WHERE query_hash = $1 AND model = $2`,
        [queryHash, EMBEDDING_MODEL]
      ).catch(() => {});
      return { vectorLiteral: literal, cacheHit: true };
    }
  } catch {
    // Graceful degradation if cache table unavailable
  }

  // True miss: call Gemini free-tier embedding once and store in L1 + L2
  const [embedding] = await embedTexts([rawQuery], "RETRIEVAL_QUERY");
  const literal = formatVectorLiteral(embedding);
  getEmbedLru().set(memKey, literal, 30 * 60_000);

  void query(
    `INSERT INTO botbuddy_query_embeddings (query_hash, model, query_text, embedding)
     VALUES ($1, $2, $3, $4::vector)
     ON CONFLICT (query_hash, model) DO UPDATE SET
       hit_count = botbuddy_query_embeddings.hit_count + 1,
       last_used_at = NOW()`,
    [queryHash, EMBEDDING_MODEL, normalized.slice(0, 500), literal]
  ).catch(() => {});

  return { vectorLiteral: literal, cacheHit: false };
}

/**
 * Computes a fast document-version fingerprint for the active bank scope.
 * Automatically invalidates cached answers whenever ANY document in the scope
 * is uploaded, replaced, re-indexed, preview-updated, vision-updated, or deleted.
 */
export async function getBankScopeVersion(
  userId: string,
  bankIds: string[]
): Promise<string> {
  const res = await query<{
    doc_count: string;
    max_updated: string | null;
    total_pages: string;
    total_ocr: string;
    total_chunks: string;
  }>(
    `SELECT
       COUNT(*)::text AS doc_count,
       COALESCE(MAX(updated_at)::text, 'none') AS max_updated,
       COALESCE(SUM(processed_pages), 0)::text AS total_pages,
       COALESCE(SUM(ocr_pages_count), 0)::text AS total_ocr,
       COALESCE(SUM(chunk_count), 0)::text AS total_chunks
     FROM botbuddy_documents
     WHERE user_id = $1 AND bank_id = ANY($2::uuid[]) AND status IN ('ready', 'processing')`,
    [userId, bankIds]
  );
  const r = res.rows[0];
  return `${r?.doc_count || 0}|${r?.max_updated || "none"}|${r?.total_pages || 0}|${r?.total_ocr || 0}|${r?.total_chunks || 0}|${EMBEDDING_MODEL}`;
}

export function buildRagCacheKey(params: {
  userId: string;
  mode: string;
  bankId: string;
  branchId?: string | null;
  packageId?: string | null;
  compareBankId?: string | null;
  documentId?: string | null;
  documentIds?: string[] | null;
  compareDocumentId?: string | null;
  categoryFilter?: string | null;
  language: Language;
  question: string;
  scopeVersion: string;
  historyContextKey?: string;
}): string {
  const sortedDocIds =
    params.documentIds && params.documentIds.length > 0
      ? [...params.documentIds].sort().join(",")
      : "-";
  const payload = [
    params.userId,
    params.mode,
    params.bankId,
    params.branchId || "-",
    params.packageId || "-",
    params.compareBankId || "-",
    params.documentId || "-",
    sortedDocIds,
    params.compareDocumentId || "-",
    params.categoryFilter || "all",
    params.language,
    normalizeQueryKey(params.question),
    params.historyContextKey || "-",
    params.scopeVersion,
  ].join("||");
  return sha256Hex(payload);
}

export async function getCachedRagAnswer(
  cacheKey: string,
  userId: string
): Promise<CachedRagResult | null> {
  const l1 = getRagLru().get(cacheKey);
  if (l1) return l1;

  try {
    const res = await query<{
      answer: string;
      citations: Citation[];
      model: string;
      scope_version: string;
    }>(
      `SELECT answer, citations, model, scope_version
       FROM botbuddy_rag_cache
       WHERE cache_key = $1 AND user_id = $2 AND expires_at > NOW()`,
      [cacheKey, userId]
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    const result: CachedRagResult = {
      answer: row.answer,
      citations: Array.isArray(row.citations) ? row.citations : [],
      model: row.model,
      scopeVersion: row.scope_version,
    };
    getRagLru().set(cacheKey, result, 15 * 60_000);
    void query(
      `UPDATE botbuddy_rag_cache
       SET hit_count = hit_count + 1, last_used_at = NOW()
       WHERE cache_key = $1`,
      [cacheKey]
    ).catch(() => {});
    return result;
  } catch {
    return null;
  }
}

export async function setCachedRagAnswer(params: {
  cacheKey: string;
  userId: string;
  bankId: string;
  scopeVersion: string;
  language: Language;
  question: string;
  answer: string;
  citations: Citation[];
  model: string;
  ttlHours?: number;
}): Promise<void> {
  const ttlHours = params.ttlHours ?? 24;
  const result: CachedRagResult = {
    answer: params.answer,
    citations: params.citations,
    model: params.model,
    scopeVersion: params.scopeVersion,
  };
  getRagLru().set(params.cacheKey, result, 15 * 60_000);

  try {
    await query(
      `INSERT INTO botbuddy_rag_cache (
         cache_key, user_id, bank_id, scope_version, language,
         question, answer, citations, model, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, NOW() + ($10 || ' hours')::interval)
       ON CONFLICT (cache_key) DO UPDATE SET
         answer = EXCLUDED.answer,
         citations = EXCLUDED.citations,
         model = EXCLUDED.model,
         expires_at = EXCLUDED.expires_at,
         last_used_at = NOW()`,
      [
        params.cacheKey,
        params.userId,
        params.bankId,
        params.scopeVersion,
        params.language,
        params.question.slice(0, 600),
        params.answer,
        JSON.stringify(params.citations),
        params.model,
        String(ttlHours),
      ]
    );
  } catch {
    // Non-fatal cache write error
  }
}
