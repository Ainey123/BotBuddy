import { put } from "@vercel/blob";
import { execFileSync } from "child_process";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import os from "os";
import path from "path";
import { analyzePageCharacteristics } from "../src/lib/pdf-heuristics";
import type { DocumentCategory, DocumentLifecycleStatus } from "../src/types/botbuddy";

dotenv.config({ path: ".env.local" });

interface CliArgs {
  file: string;
  bank: string;
  title?: string;
  family?: string;
  edition?: string;
  version?: number;
  pubDate?: string;
  category: DocumentCategory;
  documentType?: string;
  lifecycleStatus: DocumentLifecycleStatus;
  url: string;
  enableVision: boolean;
  maxVisionPages: number;
}

function parseCliArgs(): CliArgs {
  const argv = process.argv.slice(2);
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        map.set(key, "true");
      } else {
        map.set(key, next);
        i++;
      }
    }
  }

  const file = map.get("file");
  const bank = map.get("bank");
  if (!file || !bank) {
    printUsage();
    throw new Error("Both --file <path-to.pdf> and --bank <bank-name-or-id> are required.");
  }

  const validCategories = new Set<DocumentCategory>([
    "architectural_manual",
    "boq",
    "technical_spec",
    "material_spec",
    "electrical_manual",
    "furniture_spec",
    "construction_drawing",
    "other",
  ]);
  const rawCat = (map.get("category") || "architectural_manual") as DocumentCategory;
  const category = validCategories.has(rawCat) ? rawCat : "architectural_manual";

  const rawStatus = (map.get("status") || "latest") as DocumentLifecycleStatus;
  const lifecycleStatus: DocumentLifecycleStatus =
    rawStatus === "archived" || rawStatus === "draft" ? rawStatus : "latest";

  return {
    file: path.resolve(file),
    bank,
    title: map.get("title"),
    family: map.get("family"),
    edition: map.get("edition"),
    version: map.get("version") ? Number.parseInt(map.get("version")!, 10) : undefined,
    pubDate: map.get("pubDate"),
    category,
    documentType: map.get("type"),
    lifecycleStatus,
    url: (map.get("url") || process.env.BOTBUDDY_URL || "https://botbuddy-rouge.vercel.app").replace(
      /\/+$/,
      ""
    ),
    enableVision: map.get("no-vision") !== "true",
    maxVisionPages: map.get("max-vision")
      ? Number.parseInt(map.get("max-vision")!, 10)
      : 12,
  };
}

function printUsage() {
  console.log(`
BotBuddy Owner-Only CLI Document Ingester
=========================================
Uses OWNER_INGEST_KEY from .env.local to securely upload, archive previous versions,
render page previews, extract BOQ tables, run Gemini Free-Tier Vision OCR, and index embeddings.

Usage:
  npm run ingest -- --file "<path/to/doc.pdf>" --bank "UBL" [options]

Options:
  --file <path>        Absolute or relative path to the PDF file (required)
  --bank <name|id>     Bank name (e.g., "UBL", "Bank Alfalah") or bank UUID (required)
  --title <text>       Display title (defaults to filename)
  --family <text>      Document family name for version grouping (e.g., "UBL Branch Design Manual")
  --edition <text>     Edition label (e.g., "3rd Edition 2026", "BOQ Rev 2")
  --version <int>      Version number (e.g., 1, 2, 3 — auto-increments if omitted)
  --pubDate <YYYY-MM-DD> Publication date
  --category <cat>     architectural_manual | boq | technical_spec | material_spec |
                       electrical_manual | furniture_spec | construction_drawing | other
  --status <status>    latest (default; auto-archives older editions) | archived | draft
  --url <baseUrl>      Target BotBuddy server URL (default: https://botbuddy-rouge.vercel.app)
  --max-vision <n>     Max auto-Vision pages for free-tier budget (default: 12)
  --no-vision          Disable automatic Gemini Vision OCR during ingest
`);
}

interface ExtractedPyPage {
  pageNumber: number;
  text: string;
  width: number;
  height: number;
  thumbPath: string;
  fullPath: string;
}

function extractPdfViaPython(pdfPath: string, outDir: string): ExtractedPyPage[] {
  const pyScript = `
import json, os, sys, pypdfium2 as pdfium
from PIL import Image

pdf_path, out_dir = sys.argv[1], sys.argv[2]
doc = pdfium.PdfDocument(pdf_path)
pages = []

for idx in range(len(doc)):
    pg = idx + 1
    page = doc[idx]
    textpage = page.get_textpage()
    raw_text = textpage.get_text_range() or ""
    textpage.close()

    w_pt, h_pt = page.get_size()
    max_dim = 1480 if len(doc) <= 40 or pg <= 14 else 1180
    scale = min(2.2, max(0.85, max_dim / max(w_pt, h_pt)))
    bmp = page.render(scale=scale)
    pil = bmp.to_pil().convert("RGB")
    bmp.close()

    fw, fh = pil.size
    full_path = os.path.join(out_dir, f"p-{pg:04d}-full.jpg")
    pil.save(full_path, format="JPEG", quality=82, optimize=True)

    thumb_ratio = min(1.0, 480.0 / max(fw, fh))
    tw, th = max(1, int(round(fw * thumb_ratio))), max(1, int(round(fh * thumb_ratio)))
    thumb = pil.resize((tw, th), Image.Resampling.LANCZOS)
    thumb_path = os.path.join(out_dir, f"p-{pg:04d}-thumb.webp")
    thumb.save(thumb_path, format="WEBP", quality=74, method=4)

    pages.append({
        "pageNumber": pg,
        "text": raw_text,
        "width": fw,
        "height": fh,
        "thumbPath": thumb_path,
        "fullPath": full_path,
    })

doc.close()
with open(os.path.join(out_dir, "extracted.json"), "w", encoding="utf-8") as f:
    json.dump(pages, f)
print(f"Extracted and rendered {len(pages)} PDF pages.")
`;
  const scriptFile = path.join(outDir, "extract.py");
  fs.writeFileSync(scriptFile, pyScript, "utf8");
  const out = execFileSync("python", [scriptFile, pdfPath, outDir], { encoding: "utf8" });
  console.log(out.trim());
  return JSON.parse(
    fs.readFileSync(path.join(outDir, "extracted.json"), "utf8")
  ) as ExtractedPyPage[];
}

async function run() {
  const args = parseCliArgs();
  const ownerKey = (process.env.OWNER_INGEST_KEY || "").trim();
  const blobToken = (process.env.BLOB_READ_WRITE_TOKEN || "").trim();

  if (!ownerKey) {
    throw new Error("OWNER_INGEST_KEY is not configured in .env.local.");
  }
  if (!blobToken) {
    throw new Error("BLOB_READ_WRITE_TOKEN is not configured in .env.local.");
  }
  if (!fs.existsSync(args.file)) {
    throw new Error(`PDF file not found: ${args.file}`);
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-owner-key": ownerKey,
  };

  console.log(`Connecting to ${args.url} as owner...`);
  const wsRes = await fetch(`${args.url}/api/workspace`, { headers: { "x-owner-key": ownerKey } });
  if (!wsRes.ok) {
    throw new Error(`Failed to fetch workspace (${wsRes.status})`);
  }
  const ws = (await wsRes.json()) as {
    isOwner: boolean;
    user: { id: string };
    banks: Array<{ id: string; name: string; shortCode: string | null }>;
  };
  if (!ws.isOwner) {
    throw new Error("OWNER_INGEST_KEY was rejected by the target server.");
  }

  let targetBank = ws.banks.find(
    (b) =>
      b.id === args.bank ||
      b.name.toLowerCase() === args.bank.toLowerCase() ||
      (b.shortCode && b.shortCode.toLowerCase() === args.bank.toLowerCase())
  );

  if (!targetBank) {
    console.log(`Bank "${args.bank}" not found — creating new bank profile...`);
    const createBankRes = await fetch(`${args.url}/api/banks`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: args.bank }),
    });
    const bankData = await createBankRes.json();
    if (!createBankRes.ok) {
      throw new Error(bankData.error || "Failed creating bank.");
    }
    targetBank = bankData.bank;
  }

  if (!targetBank) throw new Error("Unable to resolve bank.");
  console.log(`Target Bank: ${targetBank.name} (${targetBank.id})`);

  const pdfBuffer = fs.readFileSync(args.file);
  const fileHash = crypto.createHash("sha256").update(pdfBuffer).digest("hex");
  const filename = path.basename(args.file);
  const title = args.title || filename.replace(/\.pdf$/i, "").replace(/_/g, " ").trim();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botbuddy-ingest-"));
  try {
    const pages = extractPdfViaPython(args.file, tmpDir);
    const totalPages = pages.length;

    console.log(`Initializing versioned document "${title}" (${totalPages} pages, category=${args.category})...`);
    const initRes = await fetch(`${args.url}/api/documents`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        bankId: targetBank.id,
        title,
        originalFilename: filename,
        documentFamily: args.family || undefined,
        edition: args.edition || "Standard Edition",
        versionNumber: args.version,
        publicationDate: args.pubDate || null,
        lifecycleStatus: args.lifecycleStatus,
        category: args.category,
        documentType: args.documentType,
        fileHash,
        fileSizeBytes: pdfBuffer.length,
        pageCount: totalPages,
      }),
    });
    const initData = await initRes.json();
    if (!initRes.ok) {
      throw new Error(initData.error || `Document init failed (${initRes.status})`);
    }
    const docId = initData.document.id as string;
    console.log(
      `Document initialized: ${docId} (v${initData.document.versionNumber}, status=${initData.document.lifecycleStatus})`
    );

    const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const blobKey = `botbuddy/${ws.user.id}/${targetBank.id}/${docId}-${safeFilename}`;
    console.log(`Uploading PDF (${(pdfBuffer.length / (1024 * 1024)).toFixed(2)} MB) to Private Vercel Blob...`);
    const uploaded = await put(blobKey, pdfBuffer, {
      access: "private",
      contentType: "application/pdf",
      addRandomSuffix: false,
      allowOverwrite: true,
      token: blobToken,
    });

    await fetch(`${args.url}/api/documents/${docId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ storageKey: uploaded.url }),
    });

    // Index in batches of 4 pages
    let carrySection: string | null = null;
    let visionBudget = args.enableVision ? args.maxVisionPages : 0;
    const BATCH_SIZE = 4;

    for (let start = 0; start < pages.length; start += BATCH_SIZE) {
      const slice = pages.slice(start, start + BATCH_SIZE);
      const batchPages = slice.map((p) => {
        const analysis = analyzePageCharacteristics(p.text, p.pageNumber, true);
        const sectionTitle = analysis.detectedSection || carrySection;
        if (analysis.detectedSection) carrySection = analysis.detectedSection;

        const thumbDataUrl = `data:image/webp;base64,${fs.readFileSync(p.thumbPath).toString("base64")}`;
        const previewDataUrl = `data:image/jpeg;base64,${fs.readFileSync(p.fullPath).toString("base64")}`;
        const shouldRunVision =
          args.enableVision &&
          visionBudget > 0 &&
          (analysis.needsAutoVisionOcr || (args.category === "boq" && p.text.trim().length < 180));
        if (shouldRunVision) visionBudget--;

        return {
          pageNumber: p.pageNumber,
          pageLabel: analysis.detectedPageLabel,
          sectionTitle,
          rawText: analysis.cleanText,
          hasEmbeddedImages: analysis.hasVisualContent || p.text.trim().length < 180,
          forceVision: shouldRunVision,
          imageDataUrl: shouldRunVision ? previewDataUrl : null,
          thumbnailDataUrl: thumbDataUrl,
          previewDataUrl,
          imageWidth: p.width,
          imageHeight: p.height,
          visualRegions: analysis.visualRegions,
        };
      });

      const isFinalBatch = start + BATCH_SIZE >= pages.length;
      for (let attempt = 0; attempt < 4; attempt++) {
        const res = await fetch(`${args.url}/api/documents/${docId}/process-batch`, {
          method: "POST",
          headers,
          body: JSON.stringify({ pages: batchPages, totalPages, isFinalBatch }),
        });
        const data = await res.json();
        if (res.ok) {
          console.log(
            `Indexed pages ${slice[0].pageNumber}-${slice[slice.length - 1].pageNumber}/${totalPages} · chunks=${data.chunkCount} · ocr=${data.ocrPagesCount} · boqItems=${data.boqItemCount}`
          );
          break;
        }
        if (res.status === 429 && attempt < 3) {
          const waitSec = Math.min(40, Math.max(10, data.retryAfterSeconds || 15));
          console.log(`Rate limit hit — waiting ${waitSec}s before retrying...`);
          await new Promise((r) => setTimeout(r, waitSec * 1000));
          continue;
        }
        throw new Error(data.error || `Batch indexing failed (${res.status})`);
      }
    }

    console.log(`\nSUCCESS: "${title}" is live and indexed under ${targetBank.name} (id=${docId}).`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("Ingest failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
