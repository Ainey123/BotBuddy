import * as XLSX from "xlsx";
import type { BoqItemRecord } from "@/types/botbuddy";

export type ExcelSheetType = "summary" | "boq" | "osi" | "approval" | "other";

export interface ParsedExcelChunk {
  chunkIndex: number;
  sectionTitle: string | null;
  content: string;
  tokenEstimate: number;
}

export interface ParsedExcelWorksheet {
  sheetIndex: number;
  sheetName: string;
  sheetType: ExcelSheetType;
  rowCount: number;
  colCount: number;
  hasEmbeddedImages: boolean;
  ocrNotes: string | null;
  headerNotes: string[];
  sectionTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  grandTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  items: BoqItemRecord[];
  rawMarkdown: string;
  chunks: ParsedExcelChunk[];
  summaryJson: Record<string, unknown>;
}

export interface ParsedExcelWorkbook {
  sheetCount: number;
  totalBoqItems: number;
  totalSectionTotals: number;
  hasEmbeddedImages: boolean;
  worksheets: ParsedExcelWorksheet[];
}

function cleanCell(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return "";
    return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(4)));
  }
  return String(val)
    .replace(/\r\n/g, "\n")
    .replace(/\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseExcelNum(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const s = String(val)
    .replace(/(?:PKR|Rs\.?|USD|\$)/gi, "")
    .replace(/,/g, "")
    .trim();
  if (!s || s === "-" || s === "—" || s === "." || /^n\/?a$/i.test(s)) return null;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function fmtNum(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  return val.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function escapePipe(s: string): string {
  return s.replace(/\|/g, "/").trim();
}

function trimMatrix(rawRows: unknown[][]): { rows: unknown[][]; maxCol: number } {
  // Trim trailing empty cells per row and find global rightmost populated column
  let maxCol = 0;
  let lastNonEmptyRow = -1;
  for (let r = 0; r < rawRows.length; r++) {
    const row = Array.isArray(rawRows[r]) ? rawRows[r] : [];
    // Cap scan at 40 columns so pathological 255-col Excel exports don't waste memory
    const scanLimit = Math.min(row.length, 40);
    let rowLast = -1;
    for (let c = 0; c < scanLimit; c++) {
      if (cleanCell(row[c]) !== "") {
        rowLast = c;
      }
    }
    if (rowLast >= 0) {
      lastNonEmptyRow = r;
      if (rowLast + 1 > maxCol) maxCol = rowLast + 1;
    }
  }
  if (lastNonEmptyRow < 0) return { rows: [], maxCol: 0 };
  const trimmed = rawRows
    .slice(0, lastNonEmptyRow + 1)
    .map((row) => (Array.isArray(row) ? row.slice(0, maxCol) : []));
  return { rows: trimmed, maxCol };
}

function classifySheet(name: string, rows: unknown[][]): ExcelSheetType {
  const lower = name.toLowerCase();
  if (/\bosi\b|owner\s+supplied/i.test(lower)) return "osi";
  if (/approval\s+note|financial\s+approval/i.test(lower)) return "approval";
  if (/summary|qot/i.test(lower)) return "summary";

  const headText = rows
    .slice(0, 12)
    .map((r) => r.map(cleanCell).join(" "))
    .join(" ")
    .toLowerCase();

  if (/\bunit\b/.test(headText) && /\bqty\b|quantity/.test(headText) && /\brate\b/.test(headText)) {
    return "boq";
  }
  if (/osi\s+items|delivery\s+to\s+epd|delivery\s+to\s+branch/i.test(headText)) {
    return "osi";
  }
  if (/cost\s+summary|total\s+cost\s+of\s+b\.?o\.?q/i.test(headText)) {
    return "summary";
  }
  if (/civil|electrical|plumbing|air\s*cond|hvac|it\s*&?\s*t|security|mep|furniture/i.test(lower)) {
    return "boq";
  }
  return "other";
}

function detectWorkbookEmbeddedImages(
  buffer: Buffer,
  isXlsx: boolean,
  wb: XLSX.WorkBook
): { workbookHasImages: boolean; sheetImageFlags: Map<string, boolean> } {
  const sheetImageFlags = new Map<string, boolean>();
  let workbookHasImages = false;

  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name] as unknown as Record<string, unknown> | undefined;
    const imgs = ws?.["!images"];
    const has = Array.isArray(imgs) && imgs.length > 0;
    sheetImageFlags.set(name, has);
    if (has) workbookHasImages = true;
  }

  // For .xlsx (ZIP archive), check for `xl/media/` central directory entries
  if (isXlsx && !workbookHasImages) {
    if (buffer.indexOf(Buffer.from("xl/media/")) !== -1) {
      workbookHasImages = true;
    }
  }

  return { workbookHasImages, sheetImageFlags };
}

function buildSectionChunks(params: {
  filename: string;
  sheetIndex: number;
  sheetCount: number;
  sheetName: string;
  sheetType: ExcelSheetType;
  headerNotes: string[];
  sections: Array<{ heading: string; lines: string[] }>;
}): ParsedExcelChunk[] {
  const MAX_CHUNK_CHARS = 2100;
  const chunks: ParsedExcelChunk[] = [];
  const headerBanner = [
    `Excel Workbook: ${params.filename}`,
    `Worksheet ${params.sheetIndex} of ${params.sheetCount}: "${params.sheetName}" (Type: ${params.sheetType.toUpperCase()})`,
    params.headerNotes.length > 0 ? `Sheet Notes: ${params.headerNotes.join(" | ")}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  for (const sec of params.sections) {
    if (sec.lines.length === 0) continue;
    const secPrefix = `${headerBanner}\nSection: ${sec.heading}\n`;
    let current = secPrefix;
    let bodyCount = 0;

    for (const line of sec.lines) {
      const candidate = `${current}${line}\n`;
      if (candidate.length > MAX_CHUNK_CHARS && bodyCount > 0) {
        const trimmed = current.trim();
        chunks.push({
          chunkIndex: chunks.length,
          sectionTitle: `${params.sheetName} — ${sec.heading}`.slice(0, 220),
          content: trimmed,
          tokenEstimate: Math.ceil(trimmed.length / 4),
        });
        current = `${secPrefix}${line}\n`;
        bodyCount = 1;
      } else {
        current = candidate;
        bodyCount += 1;
      }
    }

    if (bodyCount > 0) {
      const trimmed = current.trim();
      chunks.push({
        chunkIndex: chunks.length,
        sectionTitle: `${params.sheetName} — ${sec.heading}`.slice(0, 220),
        content: trimmed,
        tokenEstimate: Math.ceil(trimmed.length / 4),
      });
    }
  }

  return chunks;
}

function parseOsiSheet(
  sheetIndex: number,
  sheetName: string,
  rows: unknown[][]
): {
  headerNotes: string[];
  items: BoqItemRecord[];
  sectionTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  grandTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  sectionsForChunks: Array<{ heading: string; lines: string[] }>;
  rawMarkdown: string;
} {
  const headerNotes: string[] = [];
  const items: BoqItemRecord[] = [];
  const sectionTotals: Array<{ label: string; amount: number | null; rowNumber: number }> = [];
  const grandTotals: Array<{ label: string; amount: number | null; rowNumber: number }> = [];

  // Find header row containing "Item Description" (may appear twice for side-by-side tables!)
  let headerRowIdx = -1;
  const blockStarts: number[] = [];
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const starts: number[] = [];
    rows[r].forEach((cell, c) => {
      if (/^item\s+description$/i.test(cleanCell(cell))) {
        starts.push(c);
      }
    });
    if (starts.length > 0) {
      headerRowIdx = r;
      blockStarts.push(...starts);
      break;
    }
  }

  for (let r = 0; r < (headerRowIdx > 0 ? headerRowIdx : Math.min(rows.length, 10)); r++) {
    const vals = rows[r].map(cleanCell).filter(Boolean);
    if (vals.length > 0) headerNotes.push(vals.join(" — "));
  }

  if (headerRowIdx === -1) {
    return parseGenericSummarySheet(sheetIndex, sheetName, rows);
  }

  const blockTitles: string[] = blockStarts.map((startCol, idx) => {
    for (let r = headerRowIdx - 1; r >= Math.max(0, headerRowIdx - 4); r--) {
      const candidate = cleanCell(rows[r]?.[startCol]);
      if (/section\s+[ab]|delivery/i.test(candidate)) return candidate;
    }
    return idx === 0 ? "SECTION A: Delivery to EPD" : "SECTION B: Delivery to Branch";
  });

  const sectionsForChunks: Array<{ heading: string; lines: string[] }> = [];
  const mdParts: string[] = [`## Worksheet: ${sheetName} (Owner Supplied Items)`];
  if (headerNotes.length > 0) mdParts.push(headerNotes.map((n) => `> ${n}`).join("\n"));

  blockStarts.forEach((startCol, bIdx) => {
    const nextStart = blockStarts[bIdx + 1] ?? rows[headerRowIdx].length;
    const headerSlice = rows[headerRowIdx].slice(startCol, nextStart).map(cleanCell);
    const findRel = (re: RegExp) => {
      const i = headerSlice.findIndex((h) => re.test(h));
      return i >= 0 ? startCol + i : -1;
    };

    const descCol = startCol;
    const priceCol = findRel(/approved\s*price|unit\s*rate|price/i);
    const stdQtyCol = findRel(/standard\s*qty|standard\s*quantity/i);
    const reqQtyCol = findRel(/requested\s*qty|requested\s*quantity/i);
    const diffCol = findRel(/difference/i);
    const costCol = findRel(/^cost$|amount|total/i);

    const heading = blockTitles[bIdx];
    const tableLines: string[] = [
      "| Row | Item Description | Approved Price | Standard Qty | Requested Qty | Difference | Cost |",
      "|---:|---|---:|---:|---:|---:|---:|",
    ];
    const chunkLines: string[] = [];

    for (let r = headerRowIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const desc = cleanCell(row[descCol]);
      if (!desc) continue;
      if (/^(poc\s+from|branch\s*\/\s*delivery|cell\s*:)/i.test(desc)) continue;

      const price = priceCol >= 0 ? parseExcelNum(row[priceCol]) : null;
      const stdQty = stdQtyCol >= 0 ? parseExcelNum(row[stdQtyCol]) : null;
      const reqQty = reqQtyCol >= 0 ? parseExcelNum(row[reqQtyCol]) : null;
      const diff = diffCol >= 0 ? parseExcelNum(row[diffCol]) : null;
      const cost = costCol >= 0 ? parseExcelNum(row[costCol]) : null;

      if (/^total\s+cost\s+of\s+osi/i.test(desc)) {
        // In the workbook the total amount may sit in the diff or cost column; pick first non-zero number
        const totalCandidates = [cost, diff, price].filter(
          (x): x is number => x !== null && x > 0
        );
        const totalVal = totalCandidates[0] ?? cost ?? diff ?? null;
        grandTotals.push({ label: desc, amount: totalVal, rowNumber: r + 1 });
        items.push({
          pageNumber: sheetIndex,
          sheetIndex,
          worksheetName: sheetName,
          rowIndex: items.length,
          rowType: "grand_total",
          sourceRowNumber: r + 1,
          sectionHeading: heading,
          itemNo: null,
          description: desc,
          unit: null,
          quantity: null,
          rate: null,
          total: totalVal,
          rawRow: `${desc} | ${fmtNum(totalVal)}`,
          metadata: { diff, cost },
        });
        tableLines.push(
          `| ${r + 1} | **${escapePipe(desc)}** | — | — | — | — | **${fmtNum(totalVal)}** |`
        );
        chunkLines.push(`Row ${r + 1} [GRAND TOTAL]: ${desc} = ${fmtNum(totalVal)}`);
        continue;
      }

      if (price === null && stdQty === null && reqQty === null && cost === null) continue;

      items.push({
        pageNumber: sheetIndex,
        sheetIndex,
        worksheetName: sheetName,
        rowIndex: items.length,
        rowType: "osi",
        sourceRowNumber: r + 1,
        sectionHeading: heading,
        itemNo: null,
        description: desc,
        unit: "No.",
        quantity: reqQty ?? stdQty,
        rate: price,
        total: cost,
        rawRow: `${desc} | Price: ${fmtNum(price)} | StdQty: ${fmtNum(stdQty)} | ReqQty: ${fmtNum(reqQty)} | Diff: ${fmtNum(diff)} | Cost: ${fmtNum(cost)}`,
        metadata: {
          approvedPrice: price,
          standardQty: stdQty,
          requestedQty: reqQty,
          difference: diff,
          cost,
        },
      });

      tableLines.push(
        `| ${r + 1} | ${escapePipe(desc)} | ${fmtNum(price)} | ${fmtNum(stdQty)} | ${fmtNum(reqQty)} | ${fmtNum(diff)} | ${fmtNum(cost)} |`
      );
      chunkLines.push(
        `Row ${r + 1}: ${desc} | Approved Price: ${fmtNum(price)} | Standard Qty: ${fmtNum(stdQty)} | Requested Qty: ${fmtNum(reqQty)} | Diff: ${fmtNum(diff)} | Cost: ${fmtNum(cost)}`
      );
    }

    mdParts.push(`### ${heading}\n${tableLines.join("\n")}`);
    sectionsForChunks.push({ heading, lines: chunkLines });
  });

  return {
    headerNotes: headerNotes.slice(0, 6),
    items,
    sectionTotals,
    grandTotals,
    sectionsForChunks,
    rawMarkdown: mdParts.join("\n\n"),
  };
}

function parseGenericSummarySheet(
  sheetIndex: number,
  sheetName: string,
  rows: unknown[][]
): {
  headerNotes: string[];
  items: BoqItemRecord[];
  sectionTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  grandTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  sectionsForChunks: Array<{ heading: string; lines: string[] }>;
  rawMarkdown: string;
} {
  const headerNotes: string[] = [];
  const items: BoqItemRecord[] = [];
  const sectionTotals: Array<{ label: string; amount: number | null; rowNumber: number }> = [];
  const grandTotals: Array<{ label: string; amount: number | null; rowNumber: number }> = [];
  const mdLines: string[] = [`## Worksheet: ${sheetName}`];
  const chunkLines: string[] = [];

  for (let r = 0; r < rows.length; r++) {
    const cleaned = rows[r].map(cleanCell);
    const nonEmpty = cleaned.filter(Boolean);
    if (nonEmpty.length === 0) continue;

    // Trim trailing empty cells per line
    let last = cleaned.length - 1;
    while (last >= 0 && !cleaned[last]) last--;
    const display = cleaned.slice(0, last + 1).map((c) => escapePipe(c || "—"));
    mdLines.push(`- **Row ${r + 1}:** ${display.join(" | ")}`);
    chunkLines.push(`Row ${r + 1}: ${cleaned.slice(0, last + 1).join(" | ")}`);

    if (r < 4 && nonEmpty.length <= 3) {
      headerNotes.push(nonEmpty.join(" — "));
    }

    const joined = nonEmpty.join(" ");
    const numericVals = rows[r]
      .slice(1)
      .map(parseExcelNum)
      .filter((n): n is number => n !== null);
    const lastNum = numericVals.length > 0 ? numericVals[numericVals.length - 1] : null;
    const isGrand =
      /total\s+cost\s+of\s+b\.?o\.?q|over\s*all\s+project\s+cost|project\s+cost\s+without\s+osi|grand\s+total/i.test(
        joined
      );
    const isSecTotal =
      !isGrand &&
      /^(?:[0-9]+\.?[0-9]*\s+)?(?:civil|plumbing|electrical|air\s*conditioning|it\s*&?\s*t|security)|tax|per\s+sq\s*ft|area/i.test(
        joined
      );

    if (isGrand && lastNum !== null) {
      grandTotals.push({ label: nonEmpty[0], amount: lastNum, rowNumber: r + 1 });
      items.push({
        pageNumber: sheetIndex,
        sheetIndex,
        worksheetName: sheetName,
        rowIndex: items.length,
        rowType: "grand_total",
        sourceRowNumber: r + 1,
        sectionHeading: sheetName,
        itemNo: cleanCell(rows[r][0]) || null,
        description: nonEmpty.filter((x) => parseExcelNum(x) === null).join(" — ") || joined,
        unit: null,
        quantity: null,
        rate: null,
        total: lastNum,
        rawRow: cleaned.slice(0, last + 1).join(" | "),
      });
    } else if (isSecTotal && lastNum !== null) {
      const labelText =
        cleanCell(rows[r][1]) || nonEmpty.find((x) => parseExcelNum(x) === null) || joined;
      sectionTotals.push({ label: labelText, amount: lastNum, rowNumber: r + 1 });
      items.push({
        pageNumber: sheetIndex,
        sheetIndex,
        worksheetName: sheetName,
        rowIndex: items.length,
        rowType: "section_total",
        sourceRowNumber: r + 1,
        sectionHeading: sheetName,
        itemNo: cleanCell(rows[r][0]) || null,
        description: labelText,
        unit: /area/i.test(labelText) ? "SFT" : null,
        quantity: /area/i.test(labelText) ? lastNum : null,
        rate: /per\s+sq/i.test(labelText) ? lastNum : null,
        total: /area/i.test(labelText) ? null : lastNum,
        rawRow: cleaned.slice(0, last + 1).join(" | "),
      });
    }
  }

  return {
    headerNotes: headerNotes.slice(0, 6),
    items,
    sectionTotals,
    grandTotals,
    sectionsForChunks: [{ heading: "Summary & Notes", lines: chunkLines }],
    rawMarkdown: mdLines.join("\n"),
  };
}

function parseBoqSheet(
  sheetIndex: number,
  sheetName: string,
  rows: unknown[][]
): {
  headerNotes: string[];
  items: BoqItemRecord[];
  sectionTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  grandTotals: Array<{ label: string; amount: number | null; rowNumber: number }>;
  sectionsForChunks: Array<{ heading: string; lines: string[] }>;
  rawMarkdown: string;
} {
  // Detect header row (Unit + Qty + Rate/Amount)
  let headerRowIdx = -1;
  let snoCol = 0;
  let descCol = 1;
  let unitCol = 2;
  let qtyCol = 3;
  let rateCol = 4;
  let amountCol = 5;

  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const cells = rows[r].map((c) => cleanCell(c).toLowerCase());
    const uIdx = cells.findIndex((c) => /^unit$/i.test(c));
    const qIdx = cells.findIndex((c) => /^qty\.?$|^quantity$/i.test(c));
    const rtIdx = cells.findIndex((c) => /final\s*rate|^rate$|unit\s*rate/i.test(c));
    const amIdx = cells.findIndex((c) => /^amount$|^total$|total\s*amount/i.test(c));
    if (uIdx >= 1 && qIdx >= 2 && (rtIdx >= 3 || amIdx >= 3)) {
      headerRowIdx = r;
      unitCol = uIdx;
      qtyCol = qIdx;
      rateCol = rtIdx >= 0 ? rtIdx : qIdx + 1;
      amountCol = amIdx >= 0 ? amIdx : rateCol + 1;
      const sIdx = cells.findIndex((c, i) => i < uIdx && /^s\.?\s*no\.?$|^sr\.?$|^item/i.test(c));
      if (sIdx >= 0) {
        snoCol = sIdx;
        descCol = sIdx + 1 < uIdx ? sIdx + 1 : sIdx;
      } else {
        snoCol = 0;
        descCol = uIdx >= 2 ? 1 : 0;
      }
      break;
    }
  }

  if (headerRowIdx === -1) {
    return parseGenericSummarySheet(sheetIndex, sheetName, rows);
  }

  const headerNotes: string[] = [];
  for (let r = 0; r < headerRowIdx; r++) {
    const vals = rows[r].map(cleanCell).filter(Boolean);
    if (vals.length > 0) headerNotes.push(vals.join(" — "));
  }

  const items: BoqItemRecord[] = [];
  const sectionTotals: Array<{ label: string; amount: number | null; rowNumber: number }> = [];
  const grandTotals: Array<{ label: string; amount: number | null; rowNumber: number }> = [];

  const sectionsMap = new Map<string, string[]>();
  const ensureSection = (sec: string) => {
    if (!sectionsMap.has(sec)) sectionsMap.set(sec, []);
    return sectionsMap.get(sec)!;
  };

  let activeSection = sheetName;
  let activeParentItemNo: string | null = null;
  let activeParentTitle = "";
  const mdLines: string[] = [
    `## Worksheet: ${sheetName}`,
    ...(headerNotes.length > 0 ? [headerNotes.map((n) => `> ${n}`).join("\n")] : []),
    "| Row | S.No | Description | Unit | Qty | Final Rate | Amount |",
    "|---:|---|---|---|---:|---:|---:|",
  ];

  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    const sno = cleanCell(row[snoCol]);
    const desc = cleanCell(row[descCol]);
    const unit = cleanCell(row[unitCol]);
    const qty = parseExcelNum(row[qtyCol]);
    const rate = parseExcelNum(row[rateCol]);
    const amount = parseExcelNum(row[amountCol]);

    const combinedText = `${sno} ${desc}`.trim();
    if (!combinedText && qty === null && rate === null && amount === null) continue;

    // Detect TOTAL / GRAND TOTAL rows
    const isTotalLine =
      /^(?:total\s+cost|total\s+amount|grand\s+total|sub[\s-]*total|total$)/i.test(sno) ||
      /^(?:total\s+cost|total\s+amount|grand\s+total|sub[\s-]*total|total$)/i.test(desc);

    if (isTotalLine) {
      const label = combinedText || "Total";
      const val = amount ?? rate ?? qty ?? null;
      const isGrand =
        /total\s+cost\s+of|grand\s+total/i.test(label) ||
        (/^total$/i.test(label) && r >= rows.length - 3);
      if (isGrand) {
        grandTotals.push({ label, amount: val, rowNumber: r + 1 });
      } else {
        sectionTotals.push({ label, amount: val, rowNumber: r + 1 });
      }
      items.push({
        pageNumber: sheetIndex,
        sheetIndex,
        worksheetName: sheetName,
        rowIndex: items.length,
        rowType: isGrand ? "grand_total" : "section_total",
        sourceRowNumber: r + 1,
        sectionHeading: activeSection,
        itemNo: null,
        description: label,
        unit: null,
        quantity: null,
        rate: null,
        total: val,
        rawRow: `${label} | ${fmtNum(val)}`,
      });
      mdLines.push(`| ${r + 1} | — | **${escapePipe(label)}** | — | — | — | **${fmtNum(val)}** |`);
      ensureSection(activeSection).push(
        `Row ${r + 1} [${isGrand ? "GRAND TOTAL" : "SECTION TOTAL"}]: ${label} = ${fmtNum(val)}`
      );
      activeParentTitle = "";
      activeParentItemNo = null;
      continue;
    }

    // Detect SECTION header rows (e.g. "SECTION - A : GENERAL WIRING & ACCESSORIES")
    if (
      /^section\s*[-:]/i.test(sno) ||
      /^section\s*[-:]/i.test(desc)
    ) {
      activeSection = combinedText.replace(/\s+/g, " ").trim();
      activeParentTitle = "";
      activeParentItemNo = null;
      mdLines.push(`| ${r + 1} | — | **${escapePipe(activeSection)}** | — | — | — | — |`);
      continue;
    }

    // Detect parent heading row (no unit, no qty, no rate — carries context for sub-items!)
    const hasNumericSpec = qty !== null || rate !== null || (amount !== null && amount !== 0);
    if (!unit && !hasNumericSpec && combinedText.length >= 2) {
      if (sno) activeParentItemNo = sno;
      activeParentTitle = desc.slice(0, 140);
      mdLines.push(
        `| ${r + 1} | ${escapePipe(sno || "—")} | *${escapePipe(desc)}* | — | — | — | — |`
      );
      ensureSection(activeSection).push(
        `Row ${r + 1} [Group ${sno || "-"}]: ${desc}`
      );
      continue;
    }

    // Detect note/continuation line with zero numbers and a unit/desc (rare, like row 46b in Civil)
    const isSubItem =
      !sno ||
      /^[a-z]\)|^[a-z]$|^i{1,3}v?\)|^vi{0,3}\)|^\d+\.\d+$/i.test(sno) ||
      /^(?:i+|v?i*)\)/i.test(desc);

    const fullDescription =
      isSubItem && activeParentTitle && desc.length < 180
        ? `[${activeParentTitle.slice(0, 80)}] ${desc}`
        : desc || activeParentTitle || sno;

    const effectiveItemNo =
      sno || (activeParentItemNo ? `${activeParentItemNo}` : null);

    items.push({
      pageNumber: sheetIndex,
      sheetIndex,
      worksheetName: sheetName,
      rowIndex: items.length,
      rowType: "item",
      sourceRowNumber: r + 1,
      sectionHeading: activeSection,
      itemNo: effectiveItemNo,
      description: fullDescription.slice(0, 1200),
      unit: unit || null,
      quantity: qty,
      rate,
      total: amount,
      rawRow: `${sno} | ${desc} | ${unit} | Qty: ${fmtNum(qty)} | Rate: ${fmtNum(rate)} | Amount: ${fmtNum(amount)}`,
      metadata: {
        shortDescription: desc.slice(0, 400),
        parentItem: activeParentTitle || null,
      },
    });

    mdLines.push(
      `| ${r + 1} | ${escapePipe(sno || "—")} | ${escapePipe(desc)} | ${escapePipe(unit || "—")} | ${fmtNum(qty)} | ${fmtNum(rate)} | ${fmtNum(amount)} |`
    );
    ensureSection(activeSection).push(
      `Row ${r + 1} | S.No: ${effectiveItemNo || "-"} | ${fullDescription.slice(0, 320)} | Unit: ${unit || "—"} | Qty: ${fmtNum(qty)} | Rate: ${fmtNum(rate)} | Amount: ${fmtNum(amount)}`
    );
  }

  const sectionsForChunks = Array.from(sectionsMap.entries()).map(([heading, lines]) => ({
    heading,
    lines,
  }));

  return {
    headerNotes: headerNotes.slice(0, 6),
    items,
    sectionTotals,
    grandTotals,
    sectionsForChunks,
    rawMarkdown: mdLines.join("\n"),
  };
}

export function parseExcelBoqWorkbook(
  buffer: Buffer,
  filename: string
): ParsedExcelWorkbook {
  const isXlsx = filename.toLowerCase().endsWith(".xlsx");
  const wb = XLSX.read(buffer, {
    type: "buffer",
    cellDates: false,
    cellFormula: false,
  });

  const { workbookHasImages, sheetImageFlags } = detectWorkbookEmbeddedImages(
    buffer,
    isXlsx,
    wb
  );

  const worksheets: ParsedExcelWorksheet[] = [];
  let totalBoqItems = 0;
  let totalSectionTotals = 0;
  const sheetCount = wb.SheetNames.length;

  wb.SheetNames.forEach((sheetName, idx) => {
    const sheetIndex = idx + 1;
    const ws = wb.Sheets[sheetName];
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: "",
      raw: true,
    });
    const { rows, maxCol } = trimMatrix(rawRows);
    const sheetType = classifySheet(sheetName, rows);
    const hasEmbeddedImages = Boolean(sheetImageFlags.get(sheetName));

    const parsed =
      sheetType === "osi"
        ? parseOsiSheet(sheetIndex, sheetName, rows)
        : sheetType === "boq"
        ? parseBoqSheet(sheetIndex, sheetName, rows)
        : parseGenericSummarySheet(sheetIndex, sheetName, rows);

    const ocrNotes =
      hasEmbeddedImages && rows.length < 3
        ? "This worksheet contains embedded image(s) with minimal tabular cell text. Inspect or upload rendered image for Gemini Vision OCR."
        : null;

    const chunks = buildSectionChunks({
      filename,
      sheetIndex,
      sheetCount,
      sheetName,
      sheetType,
      headerNotes: parsed.headerNotes,
      sections: parsed.sectionsForChunks,
    });

    const itemCount = parsed.items.filter(
      (i) => i.rowType === "item" || i.rowType === "osi"
    ).length;
    totalBoqItems += itemCount;
    totalSectionTotals += parsed.sectionTotals.length + parsed.grandTotals.length;

    worksheets.push({
      sheetIndex,
      sheetName,
      sheetType,
      rowCount: rows.length,
      colCount: maxCol,
      hasEmbeddedImages,
      ocrNotes,
      headerNotes: parsed.headerNotes,
      sectionTotals: parsed.sectionTotals,
      grandTotals: parsed.grandTotals,
      items: parsed.items,
      rawMarkdown: parsed.rawMarkdown,
      chunks,
      summaryJson: {
        sheetType,
        itemCount,
        sectionTotals: parsed.sectionTotals,
        grandTotals: parsed.grandTotals,
        headerNotes: parsed.headerNotes,
      },
    });
  });

  return {
    sheetCount,
    totalBoqItems,
    totalSectionTotals,
    hasEmbeddedImages: workbookHasImages,
    worksheets,
  };
}
