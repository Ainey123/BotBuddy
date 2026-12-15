import { getCachedQueryEmbeddingLiteral } from "@/lib/cache";
import { query } from "@/lib/db";
import { EMBEDDING_MODEL } from "@/lib/gemini";
import type { Citation, PageSearchResult, VisualRegion } from "@/types/botbuddy";

export interface RetrievedPassage {
  chunkId: string;
  content: string;
  visionSummary: string | null;
  citation: Citation;
}

const ROMAN_URDU_EXPANSIONS: Array<[RegExp, string]> = [
  [/\b(?:farsh|zameen)\b/gi, "floor flooring tile granite marble"],
  [/\b(?:deewar|diwar)\b/gi, "wall finish paint cladding"],
  [/\b(?:chhat|chat)\b/gi, "ceiling rcp lighting"],
  [/\b(?:roshni|bijli|light(?:s|ing)?)\b/gi, "lighting electrical luminaires lux"],
  [/\b(?:darwaza|gate)\b/gi, "door entrance glass facade"],
  [/\b(?:naqsha|naksha|drawing)\b/gi, "floor plan layout drawing elevation"],
  [/\b(?:paimaish|size|lambai|chorai|unchai)\b/gi, "dimension height width depth measurement"],
  [/\b(?:rang|color|colour)\b/gi, "color palette finish shade"],
  [/\b(?:kursi|mez|furniture)\b/gi, "furniture desk counter seating teller"],
  [/\b(?:board|sign|signage)\b/gi, "signage fascia logo branding material board"],
  [/\b(?:hawa|ac|cooling)\b/gi, "hvac air conditioning ventilation mep"],
  [/\b(?:material|sama?an|cheez(?:ain|ein)?)\b/gi, "material board specification finish corian laminate tile granite marble"],
  [/\b(?:hall|kamra|room)\b/gi, "banking hall lobby area room layout"],
  [/\b(?:fees?|charges?|rate)\b/gi, "fee schedule charges tariff"],
];

function buildKeywordQuery(rawQuery: string): string {
  const expanded = rawQuery.replace(/[^\w\s'-]/g, " ");
  const extras: string[] = [];
  for (const [pattern, boost] of ROMAN_URDU_EXPANSIONS) {
    if (pattern.test(expanded)) {
      extras.push(boost);
    }
  }
  const combined = `${expanded} ${extras.join(" ")}`.trim();
  const stopWords = new Set([
    "the", "and", "for", "with", "that", "this", "what", "are", "from", "into",
    "have", "about", "there", "their", "which", "would", "could", "should",
    "mein", "main", "kya", "hain", "hai", "liye", "diye", "gaye", "gayi",
    "par", "per", "aur", "ka", "ki", "ke", "ko", "se", "batao", "batayein",
    "batain", "manual", "please", "tell", "give", "show",
  ]);
  const tokens = combined
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/^['-]+|['-]+$/g, ""))
    .filter((t) => t.length >= 2 && !stopWords.has(t));

  const unique = Array.from(new Set(tokens)).slice(0, 18);
  return unique.join(" OR ");
}

function detectExplicitTargets(rawQuery: string): {
  pageNumbers: number[];
  pageLabels: string[];
  sectionCodes: string[];
} {
  const pageNumbers: number[] = [];
  const pageMatches = rawQuery.matchAll(/\b(?:page|pg|p\.?)\s*(?:no\.?|number|#)?\s*(\d{1,4})\b/gi);
  for (const m of pageMatches) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > 0 && n <= 5000) pageNumbers.push(n);
  }

  const pageLabels: string[] = [];
  const labelMatches = rawQuery.matchAll(/\b([A-Z]{1,3}-\d{1,3}[A-Z]?)\b/g);
  for (const m of labelMatches) {
    pageLabels.push(m[1].toUpperCase());
  }

  const sectionCodes: string[] = [];
  const secMatches = rawQuery.matchAll(/\bsection\s*[:\-]?\s*([A-Z0-9]{1,3})\b/gi);
  for (const m of secMatches) {
    sectionCodes.push(`Section ${m[1].toUpperCase()}`);
  }

  return {
    pageNumbers: Array.from(new Set(pageNumbers)),
    pageLabels: Array.from(new Set(pageLabels)),
    sectionCodes: Array.from(new Set(sectionCodes)),
  };
}

interface CandidateRow {
  chunk_id: string;
  content: string;
  page_number: number;
  section_title: string | null;
  page_label: string | null;
  extraction_method: "text" | "ocr" | "vision" | "hybrid";
  has_visual_content: boolean;
  vision_summary: string | null;
  thumbnail_storage_key: string | null;
  preview_storage_key: string | null;
  image_width: number | null;
  image_height: number | null;
  visual_regions: VisualRegion[] | null;
  document_id: string;
  document_title: string;
  edition: string;
  bank_id: string;
  bank_name: string;
  score: number;
}

const PAGE_SELECT_COLS = `
  c.id AS chunk_id,
  c.content,
  c.page_number,
  c.section_title,
  p.page_label,
  p.extraction_method,
  p.has_visual_content,
  p.vision_summary,
  p.thumbnail_storage_key,
  p.preview_storage_key,
  p.image_width,
  p.image_height,
  p.visual_regions,
  d.id AS document_id,
  d.title AS document_title,
  d.edition,
  b.id AS bank_id,
  b.name AS bank_name
`;

async function retrieveForScope(params: {
  userId: string;
  bankId: string;
  documentId?: string | null;
  question: string;
  vectorLiteralPromise: Promise<{ vectorLiteral: string; cacheHit: boolean }>;
  limit: number;
}): Promise<RetrievedPassage[]> {
  const ftsQuery = buildKeywordQuery(params.question);
  const targets = detectExplicitTargets(params.question);

  const scopeFilter = params.documentId
    ? `AND c.bank_id = $2 AND c.document_id = $3`
    : `AND c.bank_id = $2`;

  const baseParams: unknown[] = params.documentId
    ? [params.userId, params.bankId, params.documentId]
    : [params.userId, params.bankId];

  // Run Vector (chained on cached/fresh query embedding), Full-Text Search,
  // and Direct Page/Section lookups ALL IN PARALLEL!
  const vectorPromise: Promise<CandidateRow[]> = params.vectorLiteralPromise.then(
    async ({ vectorLiteral }) => {
      const vecParamIndex = baseParams.length + 1;
      const modelParamIndex = baseParams.length + 2;
      const vectorSql = `
        SELECT
          ${PAGE_SELECT_COLS},
          (1 - (e.embedding <=> $${vecParamIndex}::vector))::float AS score
        FROM botbuddy_document_embeddings e
        JOIN botbuddy_document_chunks c ON c.id = e.chunk_id
        JOIN botbuddy_documents d ON d.id = c.document_id
        JOIN botbuddy_banks b ON b.id = c.bank_id
        LEFT JOIN botbuddy_document_pages p
          ON p.document_id = c.document_id AND p.page_number = c.page_number
        WHERE c.user_id = $1
          AND e.model = $${modelParamIndex}
          AND d.status IN ('ready', 'processing')
          ${scopeFilter}
        ORDER BY e.embedding <=> $${vecParamIndex}::vector ASC
        LIMIT 20
      `;
      const res = await query<CandidateRow>(vectorSql, [
        ...baseParams,
        vectorLiteral,
        EMBEDDING_MODEL,
      ]);
      return res.rows;
    }
  );

  const ftsPromise: Promise<CandidateRow[]> =
    ftsQuery.length > 0
      ? (async () => {
          const ftsParamIndex = baseParams.length + 1;
          const ftsSql = `
            SELECT
              ${PAGE_SELECT_COLS},
              ts_rank_cd(c.search_vector, websearch_to_tsquery('english', $${ftsParamIndex}))::float AS score
            FROM botbuddy_document_chunks c
            JOIN botbuddy_documents d ON d.id = c.document_id
            JOIN botbuddy_banks b ON b.id = c.bank_id
            LEFT JOIN botbuddy_document_pages p
              ON p.document_id = c.document_id AND p.page_number = c.page_number
            WHERE c.user_id = $1
              AND d.status IN ('ready', 'processing')
              ${scopeFilter}
              AND c.search_vector @@ websearch_to_tsquery('english', $${ftsParamIndex})
            ORDER BY score DESC
            LIMIT 20
          `;
          try {
            const res = await query<CandidateRow>(ftsSql, [...baseParams, ftsQuery]);
            return res.rows;
          } catch {
            return [];
          }
        })()
      : Promise.resolve([]);

  const directPromise: Promise<CandidateRow[]> =
    targets.pageNumbers.length > 0 ||
    targets.pageLabels.length > 0 ||
    targets.sectionCodes.length > 0
      ? (async () => {
          const conds: string[] = [];
          const directParams: unknown[] = [...baseParams];

          if (targets.pageNumbers.length > 0) {
            directParams.push(targets.pageNumbers);
            conds.push(`c.page_number = ANY($${directParams.length}::int[])`);
          }
          if (targets.pageLabels.length > 0) {
            directParams.push(targets.pageLabels);
            conds.push(
              `UPPER(COALESCE(p.page_label, '')) = ANY($${directParams.length}::text[])`
            );
          }
          if (targets.sectionCodes.length > 0) {
            const secPatterns = targets.sectionCodes.map((s) => `${s}%`);
            directParams.push(secPatterns);
            conds.push(
              `COALESCE(c.section_title, '') ILIKE ANY($${directParams.length}::text[])`
            );
          }

          const directSql = `
            SELECT
              ${PAGE_SELECT_COLS},
              1.0::float AS score
            FROM botbuddy_document_chunks c
            JOIN botbuddy_documents d ON d.id = c.document_id
            JOIN botbuddy_banks b ON b.id = c.bank_id
            LEFT JOIN botbuddy_document_pages p
              ON p.document_id = c.document_id AND p.page_number = c.page_number
            WHERE c.user_id = $1
              AND d.status IN ('ready', 'processing')
              ${scopeFilter}
              AND (${conds.join(" OR ")})
            ORDER BY c.page_number ASC, c.chunk_index ASC
            LIMIT 10
          `;
          const res = await query<CandidateRow>(directSql, directParams);
          return res.rows;
        })()
      : Promise.resolve([]);

  const [vectorRows, ftsRows, directRows] = await Promise.all([
    vectorPromise,
    ftsPromise,
    directPromise,
  ]);

  // Reciprocal Rank Fusion (RRF)
  const fused = new Map<
    string,
    { row: CandidateRow; rrfScore: number; vectorScore: number }
  >();

  const addRanked = (rows: CandidateRow[], weight: number, isVector: boolean) => {
    rows.forEach((row, idx) => {
      const existing = fused.get(row.chunk_id);
      const contrib = weight / (45 + idx + 1);
      if (existing) {
        existing.rrfScore += contrib;
        if (isVector) existing.vectorScore = Math.max(existing.vectorScore, row.score);
      } else {
        fused.set(row.chunk_id, {
          row,
          rrfScore: contrib + (isVector ? Math.max(0, row.score) * 0.025 : 0),
          vectorScore: isVector ? row.score : 0,
        });
      }
    });
  };

  addRanked(vectorRows, 1.0, true);
  addRanked(ftsRows, 0.85, false);
  addRanked(directRows, 1.35, false);

  const sorted = Array.from(fused.values()).sort((a, b) => b.rrfScore - a.rrfScore);

  const hasKeywordOrDirect = ftsRows.length > 0 || directRows.length > 0;
  const minVectorThreshold = hasKeywordOrDirect ? 0.16 : 0.24;

  const selected: RetrievedPassage[] = [];
  const perPageCount = new Map<string, number>();

  for (const item of sorted) {
    if (selected.length >= params.limit) break;
    if (
      item.vectorScore > 0 &&
      item.vectorScore < minVectorThreshold &&
      item.rrfScore < 0.028
    ) {
      continue;
    }

    const pageKey = `${item.row.document_id}:${item.row.page_number}`;
    const used = perPageCount.get(pageKey) || 0;
    const maxPerPage = targets.pageNumbers.includes(item.row.page_number) ? 4 : 2;
    if (used >= maxPerPage) continue;
    perPageCount.set(pageKey, used + 1);

    const hasPreview = Boolean(
      item.row.thumbnail_storage_key || item.row.preview_storage_key
    );

    selected.push({
      chunkId: item.row.chunk_id,
      content: item.row.content,
      visionSummary: item.row.vision_summary,
      citation: {
        documentId: item.row.document_id,
        documentTitle: item.row.document_title,
        edition: item.row.edition,
        bankId: item.row.bank_id,
        bankName: item.row.bank_name,
        pageNumber: item.row.page_number,
        sectionTitle: item.row.section_title,
        pageLabel: item.row.page_label,
        extractionMethod: item.row.extraction_method || "text",
        hasVisualContent: Boolean(item.row.has_visual_content),
        excerpt: item.row.content.slice(0, 260).replace(/\s+/g, " ").trim(),
        score: Number((item.vectorScore || item.rrfScore * 20).toFixed(3)),
        // Serve page previews strictly via authorized server route (never expose Blob URLs!)
        thumbnailUrl: hasPreview
          ? `/api/documents/${item.row.document_id}/pages/${item.row.page_number}/image?variant=thumb`
          : null,
        previewUrl: hasPreview
          ? `/api/documents/${item.row.document_id}/pages/${item.row.page_number}/image?variant=full`
          : null,
        imageWidth: item.row.image_width,
        imageHeight: item.row.image_height,
        visualRegions: Array.isArray(item.row.visual_regions)
          ? item.row.visual_regions
          : [],
      },
    });
  }

  return selected;
}

export async function retrieveEvidenceForChat(params: {
  userId: string;
  mode: "single_bank" | "single_document" | "compare_documents" | "compare_banks";
  bankId: string;
  compareBankId?: string | null;
  documentId?: string | null;
  compareDocumentId?: string | null;
  question: string;
}): Promise<RetrievedPassage[]> {
  // Single shared promise — FTS & Direct lookups run immediately in parallel with embedding!
  const vectorLiteralPromise = getCachedQueryEmbeddingLiteral(params.question);

  if (params.mode === "compare_banks" && params.compareBankId) {
    const [bankA, bankB] = await Promise.all([
      retrieveForScope({
        userId: params.userId,
        bankId: params.bankId,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
      retrieveForScope({
        userId: params.userId,
        bankId: params.compareBankId,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
    ]);
    return [...bankA, ...bankB];
  }

  if (
    params.mode === "compare_documents" &&
    params.documentId &&
    params.compareDocumentId
  ) {
    const [docA, docB] = await Promise.all([
      retrieveForScope({
        userId: params.userId,
        bankId: params.bankId,
        documentId: params.documentId,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
      retrieveForScope({
        userId: params.userId,
        bankId: params.bankId,
        documentId: params.compareDocumentId,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
    ]);
    return [...docA, ...docB];
  }

  return retrieveForScope({
    userId: params.userId,
    bankId: params.bankId,
    documentId: params.mode === "single_document" ? params.documentId : null,
    question: params.question,
    vectorLiteralPromise,
    limit: 8,
  });
}

export async function searchDocuments(params: {
  userId: string;
  queryText: string;
  bankId?: string | null;
  documentId?: string | null;
  pageNumber?: number | null;
  sectionFilter?: string | null;
  limit?: number;
}): Promise<PageSearchResult[]> {
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 50);
  const filters: string[] = ["p.user_id = $1", "d.status IN ('ready', 'processing')"];
  const sqlParams: unknown[] = [params.userId];

  if (params.bankId) {
    sqlParams.push(params.bankId);
    filters.push(`p.bank_id = $${sqlParams.length}`);
  }
  if (params.documentId) {
    sqlParams.push(params.documentId);
    filters.push(`p.document_id = $${sqlParams.length}`);
  }
  if (params.pageNumber) {
    sqlParams.push(params.pageNumber);
    filters.push(`p.page_number = $${sqlParams.length}`);
  }
  if (params.sectionFilter) {
    sqlParams.push(`%${params.sectionFilter}%`);
    filters.push(`COALESCE(p.section_title, '') ILIKE $${sqlParams.length}`);
  }

  const trimmed = params.queryText.trim();
  const numericPage = /^\d{1,4}$/.test(trimmed) ? Number.parseInt(trimmed, 10) : null;

  if (!trimmed) {
    sqlParams.push(limit);
    const res = await query<{
      document_id: string;
      document_title: string;
      edition: string;
      bank_id: string;
      bank_name: string;
      page_number: number;
      section_title: string | null;
      page_label: string | null;
      has_visual_content: boolean;
      extraction_method: string;
      combined_text: string;
    }>(
      `SELECT
        d.id AS document_id,
        d.title AS document_title,
        d.edition,
        b.id AS bank_id,
        b.name AS bank_name,
        p.page_number,
        p.section_title,
        p.page_label,
        p.has_visual_content,
        p.extraction_method,
        COALESCE(NULLIF(p.vision_summary, ''), NULLIF(p.ocr_text, ''), p.extracted_text, '') AS combined_text
      FROM botbuddy_document_pages p
      JOIN botbuddy_documents d ON d.id = p.document_id
      JOIN botbuddy_banks b ON b.id = p.bank_id
      WHERE ${filters.join(" AND ")}
      ORDER BY p.page_number ASC
      LIMIT $${sqlParams.length}`,
      sqlParams
    );

    return res.rows.map((r) => ({
      documentId: r.document_id,
      documentTitle: r.document_title,
      edition: r.edition,
      bankId: r.bank_id,
      bankName: r.bank_name,
      pageNumber: r.page_number,
      sectionTitle: r.section_title,
      pageLabel: r.page_label,
      hasVisualContent: r.has_visual_content,
      extractionMethod: r.extraction_method,
      snippet: r.combined_text.slice(0, 320).replace(/\s+/g, " ").trim(),
      score: 1,
    }));
  }

  const kwQuery = buildKeywordQuery(trimmed);
  const likePattern = `%${trimmed}%`;
  sqlParams.push(kwQuery || trimmed);
  const ftsIdx = sqlParams.length;
  sqlParams.push(likePattern);
  const likeIdx = sqlParams.length;
  sqlParams.push(numericPage);
  const numIdx = sqlParams.length;
  sqlParams.push(limit);
  const limIdx = sqlParams.length;

  const res = await query<{
    document_id: string;
    document_title: string;
    edition: string;
    bank_id: string;
    bank_name: string;
    page_number: number;
    section_title: string | null;
    page_label: string | null;
    has_visual_content: boolean;
    extraction_method: string;
    snippet: string;
    score: number;
  }>(
    `SELECT DISTINCT ON (p.document_id, p.page_number)
      d.id AS document_id,
      d.title AS document_title,
      d.edition,
      b.id AS bank_id,
      b.name AS bank_name,
      p.page_number,
      p.section_title,
      p.page_label,
      p.has_visual_content,
      p.extraction_method,
      LEFT(COALESCE(NULLIF(p.ocr_text, ''), p.extracted_text, p.vision_summary, ''), 340) AS snippet,
      (
        CASE WHEN $${numIdx}::int IS NOT NULL AND p.page_number = $${numIdx}::int THEN 5.0 ELSE 0.0 END
        + CASE WHEN COALESCE(p.section_title, '') ILIKE $${likeIdx} THEN 2.0 ELSE 0.0 END
        + CASE WHEN COALESCE(p.page_label, '') ILIKE $${likeIdx} THEN 3.0 ELSE 0.0 END
        + COALESCE(ts_rank_cd(c.search_vector, websearch_to_tsquery('english', $${ftsIdx})), 0.0)
      )::float AS score
    FROM botbuddy_document_pages p
    JOIN botbuddy_documents d ON d.id = p.document_id
    JOIN botbuddy_banks b ON b.id = p.bank_id
    LEFT JOIN botbuddy_document_chunks c
      ON c.document_id = p.document_id AND c.page_number = p.page_number
    WHERE ${filters.join(" AND ")}
      AND (
        ($${numIdx}::int IS NOT NULL AND p.page_number = $${numIdx}::int)
        OR COALESCE(p.section_title, '') ILIKE $${likeIdx}
        OR COALESCE(p.page_label, '') ILIKE $${likeIdx}
        OR COALESCE(p.extracted_text, '') ILIKE $${likeIdx}
        OR COALESCE(p.ocr_text, '') ILIKE $${likeIdx}
        OR COALESCE(p.vision_summary, '') ILIKE $${likeIdx}
        OR (c.search_vector IS NOT NULL AND c.search_vector @@ websearch_to_tsquery('english', $${ftsIdx}))
      )
    ORDER BY p.document_id, p.page_number, score DESC
    LIMIT $${limIdx}`,
    sqlParams
  );

  return res.rows
    .sort((a, b) => b.score - a.score)
    .map((r) => ({
      documentId: r.document_id,
      documentTitle: r.document_title,
      edition: r.edition,
      bankId: r.bank_id,
      bankName: r.bank_name,
      pageNumber: r.page_number,
      sectionTitle: r.section_title,
      pageLabel: r.page_label,
      hasVisualContent: r.has_visual_content,
      extractionMethod: r.extraction_method,
      snippet: r.snippet.replace(/\s+/g, " ").trim(),
      score: Number(r.score.toFixed(3)),
    }));
}
