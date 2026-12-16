import type { BoqItemRecord } from "@/types/botbuddy";

const BOQ_HEADER_RE =
  /\b(?:bill\s+of\s+quantit(?:y|ies)|b\.?o\.?q\.?|schedule\s+of\s+quantit(?:y|ies)|qty\.?\s+unit|unit\s+qty|rate\s+amount|item\s*no\.?\s+description)\b/i;

const UNIT_PATTERN =
  "(?:Sq\\.?\\s*ft|Sft|Sq\\.?\\s*m|Sqm|Sq\\.?\\s*yd|Syd|Rft|R\\.?\\s*ft|Rm|R\\.?\\s*m|Cu\\.?\\s*ft|Cft|Cu\\.?\\s*m|Cum|Cu\\.?\\s*yd|Nos\\.?|No\\.?|Each|Ea|Job|Jobs|Lot|Lots|Kg|Kgs|Ton|Tons|MT|Mtr|Mtrs|Meter|Meters|M|Ft|Feet|Inch|Inches|Ltr|Ltrs|Litre|Litres|Liter|Liters|Gal|Gallon|Gallons|Set|Sets|Pair|Pairs|Pcs|Pc|Point|Points|Pts|Coil|Coils|Drum|Drums|Length|Lengths|Bundle|Bundles|Pack|Packs|Carton|Cartons|Can|Cans|Tin|Tins|L\\.?\\s*S\\.?|Lump\\s*Sum|Day|Days|Hr|Hrs|Month|Months|Bag|Bags|Box|Boxes|Roll|Rolls|Sheet|Sheets|Panel|Panels|Board|Boards|Fixture|Fixtures|Circuit|Circuits|Port|Ports|Rack|Racks|Way|Ways|TR|KW|KVA|Unit|Units)";

const NUMBER_TOKEN = "(?:PKR|Rs\\.?|\\$)?\\s*(\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)";

function parseNumericToken(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^\d.-]/g, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === ".") return null;
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function detectBoqContent(rawText: string): boolean {
  if (!rawText) return false;
  if (BOQ_HEADER_RE.test(rawText)) return true;
  const unitHits = (
    rawText.match(new RegExp(`\\b${UNIT_PATTERN}\\b`, "gi")) || []
  ).length;
  const numHits = (rawText.match(/\b\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\b/g) || []).length;
  return unitHits >= 3 && numHits >= 3;
}

/**
 * Extracts structured BOQ line items from layout-preserved PDF text without
 * ever inventing missing quantities, rates, or totals (missing numbers remain null).
 */
export function extractBoqItemsFromText(
  rawText: string,
  pageNumber: number,
  defaultSection: string | null
): BoqItemRecord[] {
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const items: BoqItemRecord[] = [];
  let activeHeading = defaultSection;

  // Pattern A: Pipe-delimited Markdown / CSV-like table row
  // | Item | Description | Unit | Qty | Rate | Total |
  const unitRegex = new RegExp(`^${UNIT_PATTERN}$`, "i");

  // Pattern B: Space-separated tabular BOQ row with Unit + 1 to 3 trailing numeric columns
  // e.g., "1.2 Supply & installation of Smoke Grey Corian counter top  Sq.ft  145.5  4,500  654,750"
  const rowWithUnitRe = new RegExp(
    `^(?:([A-Z]?\\d+(?:\\.\\d+){0,3}[a-z]?)\\s+)?(.{4,240}?)\\s+(${UNIT_PATTERN})\\s+${NUMBER_TOKEN}(?:\\s+${NUMBER_TOKEN})?(?:\\s+${NUMBER_TOKEN})?$`,
    "i"
  );

  // Pattern C: Row where Qty precedes Unit: "1.2 Supply ... 145 Sq.ft 4,500 652,500"
  const rowQtyBeforeUnitRe = new RegExp(
    `^(?:([A-Z]?\\d+(?:\\.\\d+){0,3}[a-z]?)\\s+)?(.{4,240}?)\\s+${NUMBER_TOKEN}\\s+(${UNIT_PATTERN})(?:\\s+${NUMBER_TOKEN})?(?:\\s+${NUMBER_TOKEN})?$`,
    "i"
  );

  for (const line of lines) {
    // Skip table header & total summary lines
    if (
      /^(?:sr\.?\s*no|item\s*no|s\.?\s*no|description\s+unit|total\s+amount|grand\s+total|sub[\s-]*total|carried\s+forward|brought\s+forward)/i.test(
        line
      )
    ) {
      continue;
    }

    // Track section headings inside BOQ (e.g., "SECTION 1: CIVIL & MASONRY WORKS", "A. FLOORING")
    if (
      /^(?:section|bill|part|division|[A-Z]\.|[0-9]+\.)\s+[A-Z][A-Z\s&/,()-]{4,80}$/.test(
        line
      ) &&
      !/\d{3,}/.test(line)
    ) {
      activeHeading = line;
      continue;
    }

    // Pipe-delimited row check
    if (line.includes("|") && !/^\|?[\s:-]+\|/.test(line)) {
      const cells = line
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim());
      if (cells.length >= 4) {
        let unitIdx = cells.findIndex((c) => unitRegex.test(c));
        // Fallback for standard 6-column pipe rows: Item | Description | Unit | Qty | Rate | Total
        if (
          unitIdx < 1 &&
          cells.length >= 6 &&
          /^[A-Za-z./\s]{1,14}$/.test(cells[2]) &&
          (parseNumericToken(cells[3]) !== null ||
            parseNumericToken(cells[4]) !== null ||
            parseNumericToken(cells[5]) !== null)
        ) {
          unitIdx = 2;
        }
        if (unitIdx >= 1) {
          const itemNo = unitIdx >= 2 ? cells[0] || null : null;
          const desc =
            unitIdx >= 2 ? cells.slice(1, unitIdx).join(" ").trim() : cells[0];
          const unit = cells[unitIdx];
          const nums = cells.slice(unitIdx + 1).map((c) => parseNumericToken(c));
          const quantity = nums[0] ?? null;
          const rate = nums[1] ?? null;
          const total = nums[2] ?? null;
          if (desc.length >= 3) {
            items.push({
              pageNumber,
              rowIndex: items.length,
              sectionHeading: activeHeading,
              itemNo,
              description: desc,
              unit,
              quantity,
              rate,
              total,
              rawRow: line,
            });
            continue;
          }
        }
      }
    }

    const m1 = line.match(rowWithUnitRe);
    if (m1) {
      const itemNo = m1[1] || null;
      const description = m1[2].replace(/[-–—:|]+$/, "").trim();
      const unit = m1[3];
      const quantity = parseNumericToken(m1[4]);
      const rate = parseNumericToken(m1[5]);
      const total = parseNumericToken(m1[6]);
      if (description.length >= 3 && (quantity !== null || rate !== null || total !== null)) {
        items.push({
          pageNumber,
          rowIndex: items.length,
          sectionHeading: activeHeading,
          itemNo,
          description,
          unit,
          quantity,
          rate,
          total,
          rawRow: line,
        });
        continue;
      }
    }

    const m2 = line.match(rowQtyBeforeUnitRe);
    if (m2) {
      const itemNo = m2[1] || null;
      const description = m2[2].replace(/[-–—:|]+$/, "").trim();
      const quantity = parseNumericToken(m2[3]);
      const unit = m2[4];
      const rate = parseNumericToken(m2[5]);
      const total = parseNumericToken(m2[6]);
      if (description.length >= 3 && quantity !== null) {
        items.push({
          pageNumber,
          rowIndex: items.length,
          sectionHeading: activeHeading,
          itemNo,
          description,
          unit,
          quantity,
          rate,
          total,
          rawRow: line,
        });
      }
    }
  }

  return items;
}

export function formatBoqItemsAsMarkdownTable(items: BoqItemRecord[]): string {
  if (items.length === 0) return "";
  const header =
    "| Item No | Section | Description | Unit | Quantity | Rate | Total |\n|---|---|---|---|---:|---:|---:|";
  const rows = items.map((it) => {
    const clean = (s: string | null) => (s || "—").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
    const num = (v: number | null) =>
      v === null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 4 });
    return `| ${clean(it.itemNo)} | ${clean(it.sectionHeading)} | ${clean(it.description)} | ${clean(it.unit)} | ${num(it.quantity)} | ${num(it.rate)} | ${num(it.total)} |`;
  });
  return `Structured BOQ Table:\n${header}\n${rows.join("\n")}`;
}
