import {
  appendAccessibleDocumentsClause,
  type ResolvedPackageScope,
} from "@/lib/access-control";
import { getCachedQueryEmbeddingLiteral } from "@/lib/cache";
import { query } from "@/lib/db";
import { EMBEDDING_MODEL } from "@/lib/gemini";
import type {
  BoqItemRecord,
  Citation,
  ConversationMode,
  DocumentCategory,
  DocumentLifecycleStatus,
  DocumentSourceFormat,
  DocumentSourceType,
  PackageDocRole,
  PageSearchResult,
  UserProfile,
  VisualRegion,
} from "@/types/botbuddy";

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
  [/\b(?:fees?|charges?|rate|qimat|kharcha|kitna|total|taadad|miqdar)\b/gi, "boq quantity rate total amount unit cost schedule"],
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
  worksheetPatterns: string[];
  drawingPageHints: number[];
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

  const q = rawQuery.toLowerCase();
  const worksheetPatterns = new Set<string>();
  if (/\belectrical|bijli|wiring|light(?:s|ing)?|db\b|switch|cable|earthing|fan|socket/.test(q)) {
    worksheetPatterns.add("%ELECTRIC%");
  }
  if (/\bplumb|sanitary|water|pipe|toilet|washroom|drain|sewer/.test(q)) {
    worksheetPatterns.add("%PLUMB%");
  }
  if (/\bair\s*cond|aircond|hvac|\bac\b|ton\b|split|cassette|inverter|cooling|refrigerant|copper/.test(q)) {
    worksheetPatterns.add("%AIRCOND%");
    worksheetPatterns.add("%HVAC%");
    if (/\bton\b|\bac\b|split|cassette/.test(q)) {
      worksheetPatterns.add("%OSI%");
    }
  }
  if (/\bcivil|interior|tile|floor|paint|glass|gypsum|ceiling|door|partition|granite|marble|corian|furniture|wood|masonry/.test(q)) {
    worksheetPatterns.add("%CIVIL%");
  }
  if (/\bit\s*&\s*t|\bit&t\b|\bit\b|network|data|cat6|rack|ups|telephone|voice|lan|server/.test(q)) {
    worksheetPatterns.add("%IT&T%");
    worksheetPatterns.add("%IT & T%");
  }
  if (/\bsecurity|cctv|camera|dvr|nvr|alarm|biometric|access\s*control|fire|bas\b|vault|locker/.test(q)) {
    worksheetPatterns.add("%SECURITY%");
  }
  if (/\bosi\b|outside\s*item|epd/.test(q)) {
    worksheetPatterns.add("%OSI%");
  }
  if (/\bqot\b/.test(q)) {
    worksheetPatterns.add("%QOT%");
  }
  if (/\bapproval\s*note|approval/.test(q)) {
    worksheetPatterns.add("%APPROVAL%");
  }
  if (/\bsummary|grand\s*total|total\s*cost|total\s*amount|overall\s*total|budget|pst\b/.test(q)) {
    worksheetPatterns.add("%SUMMARY%");
    worksheetPatterns.add("%QOT%");
  }

  const drawingPageHints = new Set<number>();
  if (/\bmumty|store\b/.test(q)) {
    drawingPageHints.add(2);
    drawingPageHints.add(4);
    drawingPageHints.add(9);
  }
  if (/\bcovered\s*area|ground\s*floor|plot\s*size|banking\s*hall|furniture|it\/?ups|ups\s*room|it\s*room|locker|teller|entrance|passage|layout|lop\b/.test(q)) {
    drawingPageHints.add(1);
    drawingPageHints.add(3);
  }
  if (/\bceiling|rcp|ton\b|\bac\b|air\s*cond|light(?:ing)?\s*layout|ch\b/.test(q)) {
    drawingPageHints.add(8);
  }
  if (/\bcctv|camera/.test(q)) {
    drawingPageHints.add(5);
  }
  if (/\bbas\b|alarm|smoke|sensor/.test(q)) {
    drawingPageHints.add(6);
    drawingPageHints.add(7);
  }

  return {
    pageNumbers: Array.from(new Set(pageNumbers)),
    pageLabels: Array.from(new Set(pageLabels)),
    sectionCodes: Array.from(new Set(sectionCodes)),
    worksheetPatterns: Array.from(worksheetPatterns),
    drawingPageHints: Array.from(drawingPageHints),
  };
}

interface CandidateRow {
  chunk_id: string;
  content: string;
  page_number: number;
  section_title: string | null;
  source_type: DocumentSourceType | null;
  worksheet_name: string | null;
  source_format: DocumentSourceFormat | null;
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
  document_family: string | null;
  edition: string;
  version_number: number;
  publication_date: Date | string | null;
  lifecycle_status: DocumentLifecycleStatus;
  category: DocumentCategory;
  bank_id: string;
  bank_name: string;
  score: number;
}

const PAGE_SELECT_COLS = `
  c.id AS chunk_id,
  c.content,
  c.page_number,
  c.section_title,
  COALESCE(c.source_type, p.source_type, 'pdf_page') AS source_type,
  COALESCE(c.worksheet_name, p.worksheet_name) AS worksheet_name,
  COALESCE(d.source_format, 'pdf') AS source_format,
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
  d.document_family,
  d.edition,
  d.version_number,
  d.publication_date,
  d.lifecycle_status,
  d.category,
  b.id AS bank_id,
  b.name AS bank_name
`;

function formatDateOnly(val: Date | string | null): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

async function retrieveForScope(params: {
  userId: string;
  user?: UserProfile;
  bankId: string;
  documentId?: string | null;
  documentIds?: string[] | null;
  latestOnly?: boolean;
  categoryFilter?: string | null;
  question: string;
  vectorLiteralPromise: Promise<{ vectorLiteral: string; cacheHit: boolean }>;
  limit: number;
  docRoleTag?: PackageDocRole | null;
}): Promise<RetrievedPassage[]> {
  if (params.documentIds && params.documentIds.length === 0) {
    return [];
  }

  const ftsQuery = buildKeywordQuery(params.question);
  const targets = detectExplicitTargets(params.question);

  const scopeClauses: string[] = [
    "c.user_id = $1",
    "c.bank_id = $2",
    "d.status IN ('ready', 'processing')",
    "d.is_approved = TRUE",
  ];
  const baseParams: unknown[] = [params.userId, params.bankId];

  if (params.user) {
    scopeClauses.push(appendAccessibleDocumentsClause(params.user, "d", baseParams));
  }

  if (params.documentIds && params.documentIds.length > 0) {
    baseParams.push(params.documentIds);
    scopeClauses.push(`c.document_id = ANY($${baseParams.length}::uuid[])`);
  } else if (params.documentId) {
    baseParams.push(params.documentId);
    scopeClauses.push(`c.document_id = $${baseParams.length}`);
  } else if (params.latestOnly) {
    // Strictly isolate Latest approved editions — never mix archived older versions!
    scopeClauses.push(`d.lifecycle_status = 'latest'`);
  }

  if (params.categoryFilter && params.categoryFilter !== "all") {
    if (params.categoryFilter === "manuals") {
      scopeClauses.push(
        `d.category IN ('architectural_manual', 'electrical_manual')`
      );
    } else if (params.categoryFilter === "specs_drawings") {
      scopeClauses.push(
        `d.category IN ('technical_spec', 'material_spec', 'furniture_spec', 'construction_drawing')`
      );
    } else {
      baseParams.push(params.categoryFilter);
      scopeClauses.push(`d.category = $${baseParams.length}`);
    }
  }

  const wherePrefix = scopeClauses.join(" AND ");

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
        WHERE ${wherePrefix}
          AND e.model = $${modelParamIndex}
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
            WHERE ${wherePrefix}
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
    targets.sectionCodes.length > 0 ||
    targets.worksheetPatterns.length > 0 ||
    targets.drawingPageHints.length > 0
      ? (async () => {
          const conds: string[] = [];
          const directParams: unknown[] = [...baseParams];

          if (targets.pageNumbers.length > 0) {
            directParams.push(targets.pageNumbers);
            conds.push(`(COALESCE(c.source_type, 'pdf_page') = 'pdf_page' AND c.page_number = ANY($${directParams.length}::int[]))`);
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
          if (targets.worksheetPatterns.length > 0) {
            directParams.push(targets.worksheetPatterns);
            conds.push(
              `(COALESCE(c.source_type, 'pdf_page') = 'excel_sheet' AND COALESCE(c.worksheet_name, '') ILIKE ANY($${directParams.length}::text[]))`
            );
          }
          if (targets.drawingPageHints.length > 0) {
            directParams.push(targets.drawingPageHints);
            conds.push(
              `(d.category = 'construction_drawing' AND c.page_number = ANY($${directParams.length}::int[]))`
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
            WHERE ${wherePrefix}
              AND (${conds.join(" OR ")})
            ORDER BY c.page_number ASC, c.chunk_index ASC
            LIMIT 14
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

    const isExcel = item.row.source_type === "excel_sheet";
    const hasPreview =
      !isExcel && Boolean(item.row.thumbnail_storage_key || item.row.preview_storage_key);

    selected.push({
      chunkId: item.row.chunk_id,
      content: item.row.content,
      visionSummary: item.row.vision_summary,
      citation: {
        documentId: item.row.document_id,
        documentTitle: item.row.document_title,
        documentFamily: item.row.document_family,
        edition: item.row.edition,
        versionNumber: item.row.version_number,
        publicationDate: formatDateOnly(item.row.publication_date),
        lifecycleStatus: item.row.lifecycle_status,
        category: item.row.category,
        sourceFormat: item.row.source_format || "pdf",
        sourceType: item.row.source_type || "pdf_page",
        worksheetName: item.row.worksheet_name,
        docRole: params.docRoleTag ?? null,
        bankId: item.row.bank_id,
        bankName: item.row.bank_name,
        pageNumber: item.row.page_number,
        sectionTitle: item.row.section_title,
        pageLabel: item.row.page_label,
        extractionMethod: item.row.extraction_method || "text",
        hasVisualContent: Boolean(item.row.has_visual_content),
        excerpt: item.row.content.slice(0, 260).replace(/\s+/g, " ").trim(),
        score: Number((item.vectorScore || item.rrfScore * 20).toFixed(3)),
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

interface BoqSqlRow {
  id: string;
  document_id: string;
  document_title: string;
  edition: string;
  page_number: number;
  row_index: number;
  worksheet_name: string | null;
  sheet_index: number | null;
  row_type: "item" | "section_total" | "grand_total" | "note" | "osi" | null;
  source_row_number: number | null;
  section_heading: string | null;
  item_no: string | null;
  description: string;
  unit: string | null;
  quantity: string | null;
  rate: string | null;
  total: string | null;
  raw_row: string;
  metadata: Record<string, unknown> | null;
}

/**
 * Retrieves structured BOQ rows strictly within the selected bank / branch / document scope
 * so quantity, unit, rate, total, and BOQ-vs-Manual answers use exact numbers.
 */
export async function retrieveBoqItemsForScope(params: {
  userId: string;
  user?: UserProfile;
  bankId: string;
  documentIds?: string[];
  latestOnly?: boolean;
  question: string;
  limit?: number;
}): Promise<BoqItemRecord[]> {
  if (params.documentIds && params.documentIds.length === 0) return [];
  const limit = Math.min(95, Math.max(5, params.limit ?? 35));
  const where: string[] = [
    "i.user_id = $1",
    "i.bank_id = $2",
    "d.status IN ('ready', 'processing')",
    "d.is_approved = TRUE",
  ];
  const sqlParams: unknown[] = [params.userId, params.bankId];

  if (params.user) {
    where.push(appendAccessibleDocumentsClause(params.user, "d", sqlParams));
  }

  if (params.documentIds && params.documentIds.length > 0) {
    sqlParams.push(params.documentIds);
    where.push(`i.document_id = ANY($${sqlParams.length}::uuid[])`);
  } else if (params.latestOnly) {
    where.push(`d.lifecycle_status = 'latest'`);
  }

  const targets = detectExplicitTargets(params.question);
  const baseWhere = where.join(" AND ");

  // 1. If the question clearly targets specific Excel worksheet(s) (e.g. ELECTRICAL, AIRCONDTIONING, PLUMBING),
  //    return ALL rows from those matching worksheets + grand/section totals cleanly (never truncated to just 10 FTS hits!).
  if (targets.worksheetPatterns.length > 0) {
    const wsParams = [...sqlParams, targets.worksheetPatterns, limit];
    const wsRes = await query<BoqSqlRow>(
      `SELECT i.*, d.title AS document_title, d.edition
       FROM botbuddy_boq_items i
       JOIN botbuddy_documents d ON d.id = i.document_id
       WHERE ${baseWhere}
         AND (
           COALESCE(i.worksheet_name, '') ILIKE ANY($${wsParams.length - 1}::text[])
           OR (i.row_type = 'grand_total' AND COALESCE(i.worksheet_name, '') ILIKE '%SUMMARY%')
         )
       ORDER BY (COALESCE(i.worksheet_name, '') ILIKE '%OSI%') ASC,
                COALESCE(i.sheet_index, i.page_number) ASC,
                i.row_index ASC
       LIMIT $${wsParams.length}`,
      wsParams
    ).catch(() => ({ rows: [] as BoqSqlRow[] }));

    if (wsRes.rows.length > 0) {
      return wsRes.rows.map(mapBoqRow);
    }
  }

  const kw = buildKeywordQuery(params.question);
  const isSummaryQuery =
    /\b(all|total|sum|summary|calculate|grand|compare|boq|items?|list|complete|entire|sab|tamam|kul|kitna)\b/i.test(
      params.question
    );

  // 2. For specific BOQ item lookups, rank by FTS while keeping grand/section totals
  if (kw && !isSummaryQuery) {
    const ftsParams = [...sqlParams, kw, limit];
    const ftsRes = await query<BoqSqlRow>(
      `SELECT i.*, d.title AS document_title, d.edition
       FROM botbuddy_boq_items i
       JOIN botbuddy_documents d ON d.id = i.document_id
       WHERE ${baseWhere}
         AND (
           i.search_vector @@ websearch_to_tsquery('english', $${ftsParams.length - 1})
           OR i.row_type = 'grand_total'
         )
       ORDER BY (i.row_type = 'grand_total') ASC,
                ts_rank_cd(i.search_vector, websearch_to_tsquery('english', $${ftsParams.length - 1})) DESC,
                COALESCE(i.sheet_index, i.page_number) ASC, i.row_index ASC
       LIMIT $${ftsParams.length}`,
      ftsParams
    ).catch(() => ({ rows: [] as BoqSqlRow[] }));

    if (ftsRes.rows.length > 0) {
      return ftsRes.rows.map(mapBoqRow);
    }
  }

  // 3. Fallback: prioritize summary/grand totals + ordered rows up to limit
  const allParams = [...sqlParams, limit];
  const allRes = await query<BoqSqlRow>(
    `SELECT i.*, d.title AS document_title, d.edition
     FROM botbuddy_boq_items i
     JOIN botbuddy_documents d ON d.id = i.document_id
     WHERE ${baseWhere}
     ORDER BY (i.row_type IN ('grand_total', 'section_total')) DESC,
              COALESCE(i.sheet_index, i.page_number) ASC, i.row_index ASC
     LIMIT $${allParams.length}`,
    allParams
  );

  return allRes.rows.map(mapBoqRow);
}

function mapBoqRow(r: BoqSqlRow): BoqItemRecord {
  return {
    id: r.id,
    documentId: r.document_id,
    documentTitle: r.document_title,
    edition: r.edition,
    pageNumber: r.page_number,
    rowIndex: r.row_index,
    worksheetName: r.worksheet_name,
    sheetIndex: r.sheet_index,
    rowType: r.row_type || "item",
    sourceRowNumber: r.source_row_number,
    sectionHeading: r.section_heading,
    itemNo: r.item_no,
    description: r.description,
    unit: r.unit,
    quantity: r.quantity !== null ? Number(r.quantity) : null,
    rate: r.rate !== null ? Number(r.rate) : null,
    total: r.total !== null ? Number(r.total) : null,
    rawRow: r.raw_row,
    metadata: r.metadata || {},
  };
}

export async function retrieveEvidenceForChat(params: {
  userId: string;
  user?: UserProfile;
  mode: ConversationMode;
  bankId: string;
  compareBankId?: string | null;
  documentId?: string | null;
  documentIds?: string[] | null;
  compareDocumentId?: string | null;
  packageScope?: ResolvedPackageScope | null;
  categoryFilter?: string | null;
  question: string;
}): Promise<{ passages: RetrievedPassage[]; boqItems: BoqItemRecord[] }> {
  const vectorLiteralPromise = getCachedQueryEmbeddingLiteral(params.question);

  // Linked Branch Document Package Mode: retrieve BOQ + Manual + LOP + Supporting in parallel!
  if (params.mode === "package_linked" && params.packageScope) {
    const pkg = params.packageScope;
    if (pkg.allIds.length === 0) {
      return { passages: [], boqItems: [] };
    }
    const [boqPassages, manualPassages, lopPassages, supportingPassages, boqItems] =
      await Promise.all([
        pkg.boqIds.length > 0
          ? retrieveForScope({
              userId: params.userId,
              user: params.user,
              bankId: pkg.bankId,
              documentIds: pkg.boqIds,
              question: params.question,
              vectorLiteralPromise,
              limit: 8,
              docRoleTag: "boq",
            })
          : Promise.resolve([]),
        pkg.manualIds.length > 0
          ? retrieveForScope({
              userId: params.userId,
              user: params.user,
              bankId: pkg.bankId,
              documentIds: pkg.manualIds,
              question: params.question,
              vectorLiteralPromise,
              limit: 6,
              docRoleTag: "manual",
            })
          : Promise.resolve([]),
        pkg.lopIds.length > 0
          ? retrieveForScope({
              userId: params.userId,
              user: params.user,
              bankId: pkg.bankId,
              documentIds: pkg.lopIds,
              question: params.question,
              vectorLiteralPromise,
              limit: 6,
              docRoleTag: "lop",
            })
          : Promise.resolve([]),
        pkg.supportingIds.length > 0
          ? retrieveForScope({
              userId: params.userId,
              user: params.user,
              bankId: pkg.bankId,
              documentIds: pkg.supportingIds,
              question: params.question,
              vectorLiteralPromise,
              limit: 3,
              docRoleTag: "supporting",
            })
          : Promise.resolve([]),
        pkg.boqIds.length > 0
          ? retrieveBoqItemsForScope({
              userId: params.userId,
              user: params.user,
              bankId: pkg.bankId,
              documentIds: pkg.boqIds,
              question: params.question,
              limit: 90,
            })
          : Promise.resolve([]),
      ]);

    return {
      passages: [...boqPassages, ...manualPassages, ...lopPassages, ...supportingPassages],
      boqItems,
    };
  }

  if (params.mode === "compare_banks" && params.compareBankId) {
    const [bankA, bankB] = await Promise.all([
      retrieveForScope({
        userId: params.userId,
        user: params.user,
        bankId: params.bankId,
        latestOnly: true,
        categoryFilter: params.categoryFilter,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
      retrieveForScope({
        userId: params.userId,
        user: params.user,
        bankId: params.compareBankId,
        latestOnly: true,
        categoryFilter: params.categoryFilter,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
    ]);
    return { passages: [...bankA, ...bankB], boqItems: [] };
  }

  const resolvedPrimaryIds =
    params.documentIds && params.documentIds.length > 0
      ? Array.from(new Set(params.documentIds))
      : params.documentId
      ? [params.documentId]
      : [];

  if (
    params.mode === "compare_boq_manual" &&
    resolvedPrimaryIds.length > 0 &&
    params.compareDocumentId
  ) {
    const perBoqLimit = Math.max(3, Math.ceil(10 / resolvedPrimaryIds.length));
    const [perBoqPassages, manualPassages, boqItems] = await Promise.all([
      Promise.all(
        resolvedPrimaryIds.map((boqId) =>
          retrieveForScope({
            userId: params.userId,
            user: params.user,
            bankId: params.bankId,
            documentId: boqId,
            question: params.question,
            vectorLiteralPromise,
            limit: perBoqLimit,
            docRoleTag: "boq",
          })
        )
      ),
      retrieveForScope({
        userId: params.userId,
        user: params.user,
        bankId: params.bankId,
        documentId: params.compareDocumentId,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
        docRoleTag: "manual",
      }),
      retrieveBoqItemsForScope({
        userId: params.userId,
        user: params.user,
        bankId: params.bankId,
        documentIds: [...resolvedPrimaryIds, params.compareDocumentId],
        question: params.question,
        limit: Math.min(90, Math.max(40, resolvedPrimaryIds.length * 30)),
      }),
    ]);
    return {
      passages: [...perBoqPassages.flat(), ...manualPassages],
      boqItems,
    };
  }

  if (
    params.mode === "compare_documents" &&
    params.documentId &&
    params.compareDocumentId
  ) {
    const [docA, docB, boqItems] = await Promise.all([
      retrieveForScope({
        userId: params.userId,
        user: params.user,
        bankId: params.bankId,
        documentId: params.documentId,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
      retrieveForScope({
        userId: params.userId,
        user: params.user,
        bankId: params.bankId,
        documentId: params.compareDocumentId,
        question: params.question,
        vectorLiteralPromise,
        limit: 6,
      }),
      retrieveBoqItemsForScope({
        userId: params.userId,
        user: params.user,
        bankId: params.bankId,
        documentIds: [params.documentId, params.compareDocumentId],
        question: params.question,
        limit: 40,
      }),
    ]);
    return { passages: [...docA, ...docB], boqItems };
  }

  const latestOnly = params.mode === "latest_version";
  const singleDocId = params.mode === "single_document" ? params.documentId : null;

  const [passages, boqItems] = await Promise.all([
    retrieveForScope({
      userId: params.userId,
      user: params.user,
      bankId: params.bankId,
      documentId: singleDocId,
      latestOnly,
      categoryFilter: params.categoryFilter,
      question: params.question,
      vectorLiteralPromise,
      limit: 8,
    }),
    retrieveBoqItemsForScope({
      userId: params.userId,
      user: params.user,
      bankId: params.bankId,
      documentIds: singleDocId ? [singleDocId] : undefined,
      latestOnly,
      question: params.question,
      limit: 45,
    }),
  ]);

  return { passages, boqItems };
}

export async function searchDocuments(params: {
  userId: string;
  user?: UserProfile;
  queryText: string;
  bankId?: string | null;
  documentId?: string | null;
  category?: string | null;
  lifecycleStatus?: string | null;
  pageNumber?: number | null;
  sectionFilter?: string | null;
  limit?: number;
}): Promise<PageSearchResult[]> {
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 50);
  const filters: string[] = [
    "p.user_id = $1",
    "d.status IN ('ready', 'processing')",
    "d.is_approved = TRUE",
  ];
  const sqlParams: unknown[] = [params.userId];
  if (params.user) {
    filters.push(appendAccessibleDocumentsClause(params.user, "d", sqlParams));
  }

  if (params.bankId) {
    sqlParams.push(params.bankId);
    filters.push(`p.bank_id = $${sqlParams.length}`);
  }
  if (params.documentId) {
    sqlParams.push(params.documentId);
    filters.push(`p.document_id = $${sqlParams.length}`);
  }
  if (params.category && params.category !== "all") {
    sqlParams.push(params.category);
    filters.push(`d.category = $${sqlParams.length}`);
  }
  if (params.lifecycleStatus && params.lifecycleStatus !== "all") {
    sqlParams.push(params.lifecycleStatus);
    filters.push(`d.lifecycle_status = $${sqlParams.length}`);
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
      version_number: number;
      lifecycle_status: DocumentLifecycleStatus;
      category: DocumentCategory;
      source_format: DocumentSourceFormat | null;
      source_type: DocumentSourceType | null;
      worksheet_name: string | null;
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
        d.version_number,
        d.lifecycle_status,
        d.category,
        COALESCE(d.source_format, 'pdf') AS source_format,
        COALESCE(p.source_type, 'pdf_page') AS source_type,
        p.worksheet_name,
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
      ORDER BY d.version_number DESC, p.page_number ASC
      LIMIT $${sqlParams.length}`,
      sqlParams
    );

    return res.rows.map((r) => ({
      documentId: r.document_id,
      documentTitle: r.document_title,
      edition: r.edition,
      versionNumber: r.version_number,
      lifecycleStatus: r.lifecycle_status,
      category: r.category,
      sourceFormat: r.source_format || "pdf",
      sourceType: r.source_type || "pdf_page",
      worksheetName: r.worksheet_name,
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
    version_number: number;
      lifecycle_status: DocumentLifecycleStatus;
      category: DocumentCategory;
      source_format: DocumentSourceFormat | null;
      source_type: DocumentSourceType | null;
      worksheet_name: string | null;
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
        d.version_number,
        d.lifecycle_status,
        d.category,
        COALESCE(d.source_format, 'pdf') AS source_format,
        COALESCE(p.source_type, 'pdf_page') AS source_type,
        p.worksheet_name,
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
      versionNumber: r.version_number,
      lifecycleStatus: r.lifecycle_status,
      category: r.category,
      sourceFormat: r.source_format || "pdf",
      sourceType: r.source_type || "pdf_page",
      worksheetName: r.worksheet_name,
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
