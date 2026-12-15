import type { VisualRegion } from "@/types/botbuddy";

export interface PageAnalysis {
  isScannedOrSparse: boolean;
  hasGarbledText: boolean;
  hasVisualContent: boolean;
  needsAutoVisionOcr: boolean;
  detectedSection: string | null;
  detectedPageLabel: string | null;
  cleanText: string;
  visualRegions: VisualRegion[];
}

const VISUAL_BOARD_PATTERNS = [
  /material\s*board/i,
  /color\s*palett?e/i,
  /colour\s*palett?e/i,
  /elements?\s+of\s+design/i,
  /design\s+intent/i,
  /finish(?:es)?\s+schedule/i,
  /material\s+specification/i,
  /brand\s+guideline/i,
  /signage\s+detail/i,
  /furniture\s+schedule/i,
  /mood\s*board/i,
];

const DRAWING_PATTERNS = [
  /\bfloor\s*plan\b/i,
  /\belevation\b/i,
  /\bfurniture\s*layout\b/i,
  /\belectrical\s*(?:layout|plan|drawing)\b/i,
  /\bhvac\b/i,
  /\bmep\b/i,
  /\bplumbing\b/i,
  /\bceiling\s*plan\b/i,
  /\brcp\b/i,
  /\bsection\s+[a-z]-[a-z]\b/i,
  /\bisometric\b/i,
  /\bdetail\s*[-:]?\s*\d/i,
  /\bscale\s*[:=]/i,
  /\bconsultant\s*:/i,
  /\bdrawing\s*(?:no|title)\b/i,
  /\bsignage\b/i,
  /\bfacade\b/i,
  /\bbanking\s*hall\b/i,
];

const COMMON_ENGLISH_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "shall",
  "bank", "branch", "design", "manual", "page", "section", "floor", "wall",
  "material", "glass", "wood", "tile", "marble", "granite", "paint", "light",
  "lighting", "hall", "area", "door", "window", "plan", "layout", "detail",
  "note", "notes", "scale", "title", "edition", "second", "first", "date",
  "width", "height", "depth", "mm", "inch", "feet", "minimum", "maximum",
  "counter", "teller", "manager", "waiting", "atm", "lobby", "vault", "hvac",
  "electrical", "ceiling", "color", "colour", "finish", "laminate", "corian",
  "steel", "aluminum", "aluminium", "signage", "logo", "facade", "entrance",
]);

/**
 * Detects garbled PDF font encoding (broken ToUnicode CMap / shifted glyph tables)
 * common in CAD/Corel/Illustrator architectural PDFs (e.g. "MDWHULDO" instead of "MATERIAL").
 */
export function detectGarbledText(text: string): boolean {
  if (!text || text.length < 40) return false;

  // Replacement characters or Private Use Area glyphs
  const weirdChars = (text.match(/[\uFFFD\uE000-\uF8FF\x00-\x08\x0B\x0C\x0E-\x1F]/g) || []).length;
  if (weirdChars >= 3) return true;

  // Check alphabetic words >= 4 chars
  const words = text.match(/[A-Za-z]{4,}/g) || [];
  if (words.length < 12) return false;

  let consonantHeavy = 0;
  let knownWords = 0;
  let weirdCaseMixed = 0;

  for (const w of words) {
    const lower = w.toLowerCase();
    if (COMMON_ENGLISH_WORDS.has(lower)) {
      knownWords++;
    }
    // 5+ consecutive consonants is extremely rare in real English words
    if (/[bcdfghjklmnpqrstvwxyz]{5,}/i.test(w)) {
      consonantHeavy++;
    }
    // Random internal uppercase after lowercase like "aBcDeF" or "MDWHUL" followed by odd glyphs
    if (/[a-z][A-Z][a-z][A-Z]/.test(w)) {
      weirdCaseMixed++;
    }
  }

  // Also check suspicious tokens with embedded punctuation like "12$3", "VSHFL", etc.
  const suspiciousTokens = (text.match(/\b[A-Z]{5,}\b/g) || []).filter((tok) => {
    const vowelCount = (tok.match(/[AEIOUY]/g) || []).length;
    return vowelCount === 0 || vowelCount / tok.length < 0.14;
  }).length;

  const consonantRatio = consonantHeavy / words.length;
  const knownRatio = knownWords / words.length;

  if (consonantHeavy >= 5 && consonantRatio >= 0.08) return true;
  if (suspiciousTokens >= 4) return true;
  if (weirdCaseMixed >= 4) return true;
  if (words.length >= 30 && knownRatio < 0.05 && consonantHeavy >= 3) return true;

  return false;
}

export function extractSectionAndLabel(
  text: string
): { section: string | null; pageLabel: string | null } {
  const normalized = text.replace(/\r/g, "\n").trim();
  const singleLine = normalized.replace(/\s+/g, " ");

  let section: string | null = null;

  // Pattern 1: "DESIGN INTENT AND COLOR PALLET SECTION : B" or "PREAMBLE SECTION : A"
  const m1 = singleLine.match(
    /([A-Z][A-Z0-9\s,&/()-]{3,70}?)\s+SECTION\s*[:\-]\s*([A-Z0-9]{1,4})\b/
  );
  if (m1) {
    const titlePart = m1[1].trim().replace(/\s+/g, " ");
    const codePart = m1[2].trim();
    if (titlePart.length >= 3 && titlePart.length <= 70) {
      section = `Section ${codePart} — ${toTitleCase(titlePart)}`;
    }
  }

  // Pattern 2: "SECTION : B - DESIGN INTENT" or "Section B: Design Intent"
  if (!section) {
    const m2 = singleLine.match(
      /\bSECTION\s*[:\-]?\s*([A-Z0-9]{1,4})\s*[:\-—–]\s*([A-Za-z][A-Za-z0-9\s,&/()-]{3,70})/i
    );
    if (m2) {
      section = `Section ${m2[1].toUpperCase()} — ${toTitleCase(m2[2].trim())}`;
    }
  }

  // Pattern 3: Standalone divider page with "SECTION : X"
  if (!section && singleLine.length < 120) {
    const m3 = singleLine.match(/\bSECTION\s*[:\-]\s*([A-Z0-9]{1,4})\b/i);
    if (m3) {
      const rest = singleLine.replace(m3[0], "").trim();
      section = rest
        ? `Section ${m3[1].toUpperCase()} — ${toTitleCase(rest)}`
        : `Section ${m3[1].toUpperCase()}`;
    }
  }

  // Pattern 4: Table of Contents
  if (!section && /\bTABLE\s+OF\s+CONTENTS\b/i.test(singleLine)) {
    section = "Table of Contents";
  }

  // Extract page code label like "A-01", "B-02", "C-14", "EL-03", "MEP-01"
  let pageLabel: string | null = null;
  const labelMatch = singleLine.match(/\b([A-Z]{1,3}-\d{1,3}[A-Z]?)\b/);
  if (labelMatch) {
    pageLabel = labelMatch[1];
  }

  return { section, pageLabel };
}

function toTitleCase(input: string): string {
  return input
    .toLowerCase()
    .split(/\s+/)
    .map((w) => {
      if (["ubl", "hbl", "mcb", "hvac", "mep", "atm", "rcp", "it", "cctv", "ups"].includes(w)) {
        return w.toUpperCase();
      }
      if (["and", "of", "the", "for", "in", "on", "to", "with"].includes(w)) {
        return w;
      }
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ")
    .replace(/^[a-z]/, (c) => c.toUpperCase());
}

export function analyzePageCharacteristics(
  rawText: string,
  pageNumber: number,
  hasEmbeddedImages: boolean
): PageAnalysis {
  const cleanText = rawText
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Strip common CAD title-block boilerplate to measure real body text
  const withoutBoilerplate = cleanText
    .replace(/SCALE\s*CONSULTANT\s*:?\s*TITLE/gi, "")
    .replace(/PAGE-?NO\s*:?/gi, "")
    .replace(/SECOND\s+EDITION|FIRST\s+EDITION/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  const isScannedOrSparse = withoutBoilerplate.length < 55 && hasEmbeddedImages;
  const hasGarbledText = detectGarbledText(cleanText);
  const dimensionMatches = (cleanText.match(/\d+['’]-?\d*["”]?|\d+\s*(?:mm|cm|ft|sq\.?ft)/gi) || []).length;
  const isDrawingText = DRAWING_PATTERNS.some((re) => re.test(cleanText)) || dimensionMatches >= 6;
  const isVisualBoard = VISUAL_BOARD_PATTERNS.some((re) => re.test(cleanText));
  const hasVisualContent = isDrawingText || isVisualBoard || hasEmbeddedImages || isScannedOrSparse;

  // Automatically trigger Vision OCR during ingestion for:
  // 1) Scanned/image-only pages with sparse text (excluding pure title cover dividers < 35 chars without complex images)
  // 2) Pages with corrupted/garbled font encoding (e.g. Material Board page 7!)
  // 3) High-value visual boards (Material Board, Color Palette, Elements of Design, Signage/Finish boards)
  const isSimpleSectionDivider =
    /\bSECTION\s*[:\-]\s*[A-Z0-9]{1,3}\b/i.test(cleanText) && cleanText.length < 80;

  const needsAutoVisionOcr =
    hasGarbledText ||
    (isScannedOrSparse && !isSimpleSectionDivider && pageNumber > 1) ||
    (isVisualBoard && !isSimpleSectionDivider);

  const { section, pageLabel } = extractSectionAndLabel(cleanText);
  const visualRegions = inferDefaultVisualRegions(cleanText, isVisualBoard, isDrawingText);

  return {
    isScannedOrSparse,
    hasGarbledText,
    hasVisualContent,
    needsAutoVisionOcr,
    detectedSection: section,
    detectedPageLabel: pageLabel,
    cleanText,
    visualRegions,
  };
}

export function inferDefaultVisualRegions(
  text: string,
  isVisualBoard: boolean,
  isDrawing: boolean
): VisualRegion[] {
  if (/material\s*board/i.test(text)) {
    return [
      { label: "Material Legend (01–22)", x: 84, y: 12, w: 16, h: 61 },
      { label: "Corian & Laminates (01–08)", x: 4, y: 5, w: 80, h: 43 },
      { label: "Stone, Tile & Fabric (09–17)", x: 25, y: 42, w: 58, h: 53 },
      { label: "Brand Paints (18–22)", x: 5, y: 52, w: 23, h: 44 },
      { label: "Title Block (B-02)", x: 84, y: 69, w: 16, h: 30 },
    ];
  }
  if (isVisualBoard) {
    return [
      { label: "Upper Graphic Panel", x: 0, y: 8, w: 100, h: 48 },
      { label: "Lower Detail Panel", x: 0, y: 48, w: 100, h: 52 },
    ];
  }
  if (isDrawing) {
    return [
      { label: "Top-Left Plan", x: 0, y: 0, w: 56, h: 56 },
      { label: "Top-Right Plan", x: 44, y: 0, w: 56, h: 56 },
      { label: "Bottom-Left Plan", x: 0, y: 44, w: 56, h: 56 },
      { label: "Title Block & Notes", x: 52, y: 52, w: 48, h: 48 },
    ];
  }
  return [
    { label: "Upper Half", x: 0, y: 0, w: 100, h: 54 },
    { label: "Lower Half", x: 0, y: 46, w: 100, h: 54 },
  ];
}

export interface TextChunk {
  chunkIndex: number;
  content: string;
  sectionTitle: string | null;
  pageNumber: number;
  tokenEstimate: number;
}

/**
 * Splits a page's combined (extracted + OCR/Vision) content into meaningful,
 * table-preserving chunks with light overlap.
 */
export function chunkPageContent(params: {
  text: string;
  pageNumber: number;
  sectionTitle: string | null;
  pageLabel: string | null;
  maxChars?: number;
  overlapChars?: number;
}): TextChunk[] {
  const maxChars = params.maxChars ?? 1350;
  const overlapChars = params.overlapChars ?? 180;
  const text = params.text.trim();
  if (!text) return [];

  const headerPrefix = [
    params.sectionTitle ? `Section: ${params.sectionTitle}` : null,
    params.pageLabel ? `Page Code: ${params.pageLabel}` : null,
    `PDF Page: ${params.pageNumber}`,
  ]
    .filter(Boolean)
    .join(" | ");

  // If the entire page fits comfortably in one chunk, keep tables/specs intact!
  if (text.length <= maxChars) {
    const content = `[${headerPrefix}]\n${text}`;
    return [
      {
        chunkIndex: 0,
        content,
        sectionTitle: params.sectionTitle,
        pageNumber: params.pageNumber,
        tokenEstimate: Math.ceil(content.length / 4),
      },
    ];
  }

  // Split by paragraphs / table blocks first
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const chunks: TextChunk[] = [];
  let buffer = "";

  const flush = () => {
    const trimmed = buffer.trim();
    if (!trimmed) return;
    const content = `[${headerPrefix}]\n${trimmed}`;
    chunks.push({
      chunkIndex: chunks.length,
      content,
      sectionTitle: params.sectionTitle,
      pageNumber: params.pageNumber,
      tokenEstimate: Math.ceil(content.length / 4),
    });
  };

  for (const block of blocks) {
    if (buffer.length + block.length + 2 <= maxChars) {
      buffer = buffer ? `${buffer}\n\n${block}` : block;
    } else if (block.length > maxChars) {
      // Split large single block by lines (preserving table rows / bullet lines)
      if (buffer) {
        flush();
        buffer = buffer.slice(-overlapChars);
      }
      const lines = block.split("\n");
      for (const line of lines) {
        if (buffer.length + line.length + 1 <= maxChars) {
          buffer = buffer ? `${buffer}\n${line}` : line;
        } else {
          if (buffer) {
            flush();
            buffer = buffer.slice(-overlapChars);
          }
          if (line.length > maxChars) {
            // Hard-wrap very long single line
            for (let i = 0; i < line.length; i += maxChars - overlapChars) {
              const slice = line.slice(i, i + maxChars);
              buffer = slice;
              flush();
              buffer = "";
            }
          } else {
            buffer = line;
          }
        }
      }
    } else {
      flush();
      const tail = buffer.slice(-overlapChars);
      buffer = tail ? `${tail}\n\n${block}` : block;
    }
  }

  if (buffer.trim()) {
    flush();
  }

  return chunks;
}
