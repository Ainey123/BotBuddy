import { put } from "@vercel/blob";
import bcrypt from "bcryptjs";
import { execFileSync } from "child_process";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import os from "os";
import path from "path";
import { Client } from "pg";
import { formatVectorLiteral } from "../src/lib/db";
import { parseExcelBoqWorkbook } from "../src/lib/excel-boq-parser";
import {
  analyzePageImageWithVision,
  EMBEDDING_MODEL,
  embedTexts,
  GEMINI_VISION_MODEL,
  GeminiRateLimitError,
  getGeminiClient,
} from "../src/lib/gemini";
import { chunkPageContent } from "../src/lib/pdf-heuristics";

dotenv.config({ path: ".env.local" });

const LOP_PDF_PATH =
  process.env.MIDH_RANJHA_PDF_PATH ||
  (fs.existsSync(
    path.join(process.env.USERPROFILE || "", "Downloads", "REVISED WORKING MIDH RANJHA BRANCH.pdf")
  )
    ? path.join(process.env.USERPROFILE || "", "Downloads", "REVISED WORKING MIDH RANJHA BRANCH.pdf")
    : "C:/Users/SL LAPTOP/.gemini/antigravity/brain/c5d0b68b-8460-4972-8334-9c6b8e164d3b/.user_uploaded/media_1797492505916_e7f99622.pdf");

const BOQ_XLS_PATH =
  process.env.MIDH_RANJHA_BOQ_PATH ||
  (fs.existsSync(
    path.join(
      process.env.USERPROFILE || "",
      "Downloads",
      "Copy of BOQ for Renovation of UBL (ABEP-2026) Midh Ranjha Branch.13.xls"
    )
  )
    ? path.join(
        process.env.USERPROFILE || "",
        "Downloads",
        "Copy of BOQ for Renovation of UBL (ABEP-2026) Midh Ranjha Branch.13.xls"
      )
    : "C:/Users/SL LAPTOP/.gemini/antigravity/brain/c5d0b68b-8460-4972-8334-9c6b8e164d3b/.user_uploaded/media_1797492500068_5c08f068.xls");

const LOP_FILENAME = "REVISED WORKING MIDH RANJHA BRANCH.pdf";
const BOQ_FILENAME = "Copy of BOQ for Renovation of UBL (ABEP-2026) Midh Ranjha Branch.13.xls";

const SHEET_METADATA: Record<number, { code: string; title: string }> = {
  1: { code: "ID-001", title: "Ground Floor Furniture Layout" },
  2: { code: "ID-002", title: "Mumty Floor Layout Plan" },
  3: { code: "ID-003", title: "Ground Floor Working Plan" },
  4: { code: "ID-004", title: "Mumty Floor Working Plan" },
  5: { code: "ID-005", title: "Ground Floor Security Camera Layout Plan" },
  6: { code: "ID-006", title: "Ground Floor BAS Layout Plan" },
  7: { code: "ID-007", title: "Mumty Floor BAS Layout Plan" },
  8: { code: "ID-008", title: "Ground Floor Ceiling Layout Plan" },
  9: { code: "ID-009", title: "Mumty Ceiling Plan" },
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function appendEnvVarIfMissing(key: string, value: string) {
  const envPath = path.resolve(".env.local");
  const current = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  const re = new RegExp(`^${key}=`, "m");
  if (re.test(current)) return;
  const suffix = current.endsWith("\n") || current.length === 0 ? "" : "\n";
  fs.writeFileSync(envPath, `${current}${suffix}${key}=${value}\n`, "utf8");
}

function randomPassword(len = 18): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

async function runVisionWithBackoff(
  params: Parameters<typeof analyzePageImageWithVision>[0]
) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await analyzePageImageWithVision(params);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const is503 = msg.includes("503") || msg.includes("UNAVAILABLE") || msg.includes("high demand");
      if ((err instanceof GeminiRateLimitError || is503) && attempt < 5) {
        const waitSec =
          err instanceof GeminiRateLimitError
            ? Math.min(65, Math.max(12, err.retryAfterSeconds + 3))
            : Math.min(30, 5 * (attempt + 1));
        console.log(
          `  [${is503 ? "503" : "429"}] Page ${params.pageNumber}: waiting ${waitSec}s before retry...`
        );
        await sleep(waitSec * 1000);
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Vision OCR retries exhausted for page ${params.pageNumber}`);
}

async function embedWithBackoff(texts: string[]) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await embedTexts(texts, "RETRIEVAL_DOCUMENT");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = /503|UNAVAILABLE|high demand|fetch failed|TIMEOUT|ECONNRESET|ENOTFOUND|network/i.test(msg);
      if ((err instanceof GeminiRateLimitError || isTransient) && attempt < 5) {
        const waitSec =
          err instanceof GeminiRateLimitError
            ? Math.min(70, Math.max(18, err.retryAfterSeconds + 5))
            : Math.min(30, 5 * (attempt + 1));
        console.log(
          `  [${isTransient ? "net/503" : "429"}] Embeddings batch (${texts.length}): waiting ${waitSec}s...`
        );
        await sleep(waitSec * 1000);
        continue;
      }
      throw err;
    }
  }
  throw new Error("Embedding retries exhausted");
}

async function main() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error("BLOB_READ_WRITE_TOKEN missing.");
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY missing.");
  if (!fs.existsSync(LOP_PDF_PATH)) throw new Error(`LOP PDF not found: ${LOP_PDF_PATH}`);
  if (!fs.existsSync(BOQ_XLS_PATH)) throw new Error(`BOQ Excel not found: ${BOQ_XLS_PATH}`);

  const db = new Client({
    connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  });
  await db.connect();

  try {
    // 1. Resolve Super Admin & UBL Bank
    const adminRes = await db.query<{ id: string }>(
      `SELECT id FROM botbuddy_users
       WHERE role = 'super_admin' OR email = 'workspace@botbuddy.local'
       ORDER BY (email = 'workspace@botbuddy.local') DESC, created_at ASC LIMIT 1`
    );
    if (adminRes.rows.length === 0) throw new Error("Super Admin account not found.");
    const orgOwnerId = adminRes.rows[0].id;

    const ublRes = await db.query<{ id: string }>(
      "SELECT id FROM botbuddy_banks WHERE user_id = $1 AND LOWER(name) = 'ubl' LIMIT 1",
      [orgOwnerId]
    );
    if (ublRes.rows.length === 0) throw new Error("UBL bank not found.");
    const ublBankId = ublRes.rows[0].id;

    // 2. Ensure Branch: Midh Ranjha Branch (ABEP)
    const brIns = await db.query<{ id: string }>(
      `INSERT INTO botbuddy_branches (
        user_id, bank_id, name, branch_code, location, cluster, status
      )
      VALUES ($1, $2, 'Midh Ranjha Branch', 'ABEP', 'Midh Ranjha, Sargodha', 'Sargodha', 'active')
      ON CONFLICT (user_id, bank_id, branch_code) DO UPDATE SET
        name = EXCLUDED.name,
        location = EXCLUDED.location,
        cluster = EXCLUDED.cluster,
        status = 'active',
        updated_at = NOW()
      RETURNING id`,
      [orgOwnerId, ublBankId]
    );
    const branchId = brIns.rows[0].id;
    console.log(`[OK] Branch Midh Ranjha (ABEP): ${branchId}`);

    // 3. Ensure Branch Login User: ubl_midhranjha_abep (random password persisted ONLY to .env.local)
    const username = "ubl_midhranjha_abep";
    const existingUser = await db.query<{ id: string }>(
      "SELECT id FROM botbuddy_users WHERE LOWER(username) = $1 LIMIT 1",
      [username]
    );
    let branchPw = process.env.MIDH_RANJHA_BRANCH_PASSWORD || process.env.MIDH_RANJHA_TEST_PASSWORD || "";
    if (!branchPw) {
      branchPw = randomPassword(18);
      appendEnvVarIfMissing("MIDH_RANJHA_BRANCH_USERNAME", username);
      appendEnvVarIfMissing("MIDH_RANJHA_BRANCH_PASSWORD", branchPw);
    } else {
      appendEnvVarIfMissing("MIDH_RANJHA_BRANCH_USERNAME", username);
      appendEnvVarIfMissing("MIDH_RANJHA_BRANCH_PASSWORD", branchPw);
    }
    const pwHash = await bcrypt.hash(branchPw, 12);
    if (existingUser.rows.length === 0) {
      await db.query(
        `INSERT INTO botbuddy_users (
          email, username, password_hash, full_name, role, branch_id,
          is_active, preferred_language, preferred_theme
        )
        VALUES ($1, $2, $3, 'Midh Ranjha Branch (ABEP)', 'branch_user', $4, TRUE, 'en', 'dark')`,
        [`${username}@branch.botbuddy.local`, username, pwHash, branchId]
      );
      console.log(`[OK] Created branch user "${username}" (credentials saved in .env.local).`);
    } else {
      await db.query(
        `UPDATE botbuddy_users
         SET branch_id = $1, is_active = TRUE, password_hash = $2, updated_at = NOW()
         WHERE id = $3`,
        [branchId, pwHash, existingUser.rows[0].id]
      );
      console.log(`[OK] Updated branch user "${username}" (credentials synced with .env.local).`);
    }

    // 4. Ensure Package: UBL Midh Ranjha Branch — ABEP-2026 (manual_document_id = NULL explicitly!)
    const pkgTitle = "UBL Midh Ranjha Branch — ABEP-2026";
    const pkgExisting = await db.query<{ id: string; manual_document_id: string | null }>(
      `SELECT id, manual_document_id FROM botbuddy_document_packages
       WHERE user_id = $1 AND branch_id = $2 AND project_ref = 'ABEP-2026' LIMIT 1`,
      [orgOwnerId, branchId]
    );
    let packageId: string;
    if (pkgExisting.rows.length === 0) {
      const pkgIns = await db.query<{ id: string }>(
        `INSERT INTO botbuddy_document_packages (
          user_id, bank_id, branch_id, title, description, project_ref,
          manual_document_id, status
        )
        VALUES (
          $1, $2, $3, $4,
          'Renovation project package for UBL Midh Ranjha Branch (ABEP-2026, Cluster: Sargodha). Contains LOP working drawings (9 pages) and renovation BOQ Excel workbook (10 worksheets). Select applicable UBL Design Manual edition explicitly when ready.',
          'ABEP-2026', NULL, 'active'
        )
        RETURNING id`,
        [orgOwnerId, ublBankId, branchId, pkgTitle]
      );
      packageId = pkgIns.rows[0].id;
      console.log(`[OK] Created package "${pkgTitle}" (manual_document_id=NULL): ${packageId}`);
    } else {
      packageId = pkgExisting.rows[0].id;
      console.log(
        `[OK] Existing package "${pkgTitle}": ${packageId} (manual_document_id=${pkgExisting.rows[0].manual_document_id ?? "NULL"})`
      );
    }

    // =========================================================================
    // FILE 1: LOP / WORKING DRAWINGS (9-page PDF)
    // =========================================================================
    const pdfBuf = fs.readFileSync(LOP_PDF_PATH);
    const pdfHash = crypto.createHash("sha256").update(pdfBuf).digest("hex");
    const lopTitle = "REVISED WORKING MIDH RANJHA BRANCH";

    const lopDocRes = await db.query<{
      id: string;
      status: string;
      processed_pages: number;
      storage_key: string | null;
    }>(
      `SELECT id, status, processed_pages, storage_key
       FROM botbuddy_documents
       WHERE user_id = $1 AND bank_id = $2 AND branch_id = $3 AND file_hash = $4 AND status <> 'failed'
       LIMIT 1`,
      [orgOwnerId, ublBankId, branchId, pdfHash]
    );

    let lopDocId: string;
    let lopStorageKey: string | null = null;
    if (lopDocRes.rows.length === 0) {
      const ins = await db.query<{ id: string }>(
        `INSERT INTO botbuddy_documents (
          user_id, bank_id, branch_id, visibility_scope, source_format,
          title, original_filename, document_family, edition, version_number,
          edition_year, lifecycle_status, category, document_type, is_approved,
          file_hash, file_size_bytes, mime_type, storage_provider, page_count, status
        )
        VALUES (
          $1, $2, $3, 'branch', 'pdf',
          $4, $5, $4, 'Revised Working 2026', 1,
          2026, 'latest', 'construction_drawing', 'drawing', TRUE,
          $6, $7, 'application/pdf', 'vercel_blob', 9, 'processing'
        )
        RETURNING id`,
        [orgOwnerId, ublBankId, branchId, lopTitle, LOP_FILENAME, pdfHash, pdfBuf.length]
      );
      lopDocId = ins.rows[0].id;
      console.log(`[NEW] LOP document row created: ${lopDocId}`);
    } else {
      lopDocId = lopDocRes.rows[0].id;
      lopStorageKey = lopDocRes.rows[0].storage_key;
      console.log(`[EXIST] LOP document row: ${lopDocId} (status=${lopDocRes.rows[0].status})`);
    }

    if (!lopStorageKey) {
      console.log("  Uploading 9-page LOP PDF to Private Vercel Blob...");
      const blob = await put(
        `botbuddy/${orgOwnerId}/${ublBankId}/${lopDocId}-REVISED_WORKING_MIDH_RANJHA_BRANCH.pdf`,
        pdfBuf,
        {
          access: "private",
          contentType: "application/pdf",
          addRandomSuffix: false,
          allowOverwrite: true,
        }
      );
      await db.query("UPDATE botbuddy_documents SET storage_key = $1 WHERE id = $2", [
        blob.url,
        lopDocId,
      ]);
      console.log("  [OK] LOP PDF uploaded privately.");
    }

    // Check which LOP pages already have OCR/Vision + previews
    const existingLopPages = await db.query<{
      page_number: number;
      ocr_text: string;
      thumbnail_storage_key: string | null;
      preview_storage_key: string | null;
    }>(
      `SELECT page_number, ocr_text, thumbnail_storage_key, preview_storage_key
       FROM botbuddy_document_pages WHERE document_id = $1`,
      [lopDocId]
    );
    const lopPageMap = new Map(existingLopPages.rows.map((r) => [r.page_number, r]));
    const needsLopWork = Array.from({ length: 9 }, (_, i) => i + 1).some((pg) => {
      const r = lopPageMap.get(pg);
      return !r || !r.thumbnail_storage_key || !r.preview_storage_key || (r.ocr_text?.trim().length || 0) < 350;
    });

    if (needsLopWork) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botbuddy-midh-"));
      try {
        const pyScript = `
import json, os, sys, pypdfium2 as pdfium
from PIL import Image

pdf_path, out_dir = sys.argv[1], sys.argv[2]
doc = pdfium.PdfDocument(pdf_path)
meta = []
for i in range(len(doc)):
    pg = i + 1
    page = doc[i]
    textpage = page.get_textpage()
    raw_text = textpage.get_text_range() or ""
    textpage.close()
    w_pt, h_pt = page.get_size()
    # High-res 2200px longest side for crisp architectural drawing labels & dimensions
    scale = min(3.0, max(1.0, 2200.0 / max(w_pt, h_pt)))
    bmp = page.render(scale=scale)
    pil = bmp.to_pil().convert("RGB")
    bmp.close()
    fw, fh = pil.size
    full_path = os.path.join(out_dir, f"p-{pg:04d}-full.jpg")
    pil.save(full_path, format="JPEG", quality=88, optimize=True)

    thumb_ratio = min(1.0, 520.0 / max(fw, fh))
    tw, th = max(1, int(round(fw * thumb_ratio))), max(1, int(round(fh * thumb_ratio)))
    thumb = pil.resize((tw, th), Image.Resampling.LANCZOS)
    thumb_path = os.path.join(out_dir, f"p-{pg:04d}-thumb.webp")
    thumb.save(thumb_path, format="WEBP", quality=78, method=4)

    meta.append({
        "pageNumber": pg,
        "width": fw,
        "height": fh,
        "rawText": raw_text,
        "thumbPath": thumb_path,
        "fullPath": full_path,
    })
doc.close()
with open(os.path.join(out_dir, "meta.json"), "w", encoding="utf-8") as f:
    json.dump(meta, f)
print(f"Rendered {len(meta)} LOP pages.")
`;
        const pyFile = path.join(tmpDir, "render_lop.py");
        fs.writeFileSync(pyFile, pyScript, "utf8");
        console.log("  Rendering 9 architectural LOP pages (2200px HD JPEG + WebP thumb)...");
        console.log("  " + execFileSync("python", [pyFile, LOP_PDF_PATH, tmpDir], { encoding: "utf8" }).trim());

        const rendered = JSON.parse(
          fs.readFileSync(path.join(tmpDir, "meta.json"), "utf8")
        ) as Array<{
          pageNumber: number;
          width: number;
          height: number;
          rawText: string;
          thumbPath: string;
          fullPath: string;
        }>;

        for (const item of rendered) {
          const pg = item.pageNumber;
          const metaInfo = SHEET_METADATA[pg] || { code: `P-${pg}`, title: `Drawing Page ${pg}` };
          const existing = lopPageMap.get(pg);
          if (existing?.thumbnail_storage_key && existing?.preview_storage_key && (existing.ocr_text?.trim().length || 0) >= 350) {
            console.log(`  [SKIP] Page ${pg}/9 already has previews & Vision OCR (${existing.ocr_text.length} chars).`);
            continue;
          }

          let thumbUrl = existing?.thumbnail_storage_key || null;
          let fullUrl = existing?.preview_storage_key || null;
          const basePath = `botbuddy/${orgOwnerId}/${ublBankId}/${lopDocId}/pages/p-${String(pg).padStart(4, "0")}`;

          const fullBuf = fs.readFileSync(item.fullPath);
          if (!thumbUrl) {
            const tb = await put(`${basePath}-thumb.webp`, fs.readFileSync(item.thumbPath), {
              access: "private",
              contentType: "image/webp",
              addRandomSuffix: false,
              allowOverwrite: true,
            });
            thumbUrl = tb.url;
          }
          if (!fullUrl) {
            const fb = await put(`${basePath}-full.jpg`, fullBuf, {
              access: "private",
              contentType: "image/jpeg",
              addRandomSuffix: false,
              allowOverwrite: true,
            });
            fullUrl = fb.url;
          }

          let ocrText = existing?.ocr_text || "";
          let visionSummary = "";
          if (ocrText.trim().length < 350) {
            console.log(`  Running Gemini Vision spatial OCR on Page ${pg}/9 (${metaInfo.code} — ${metaInfo.title})...`);
            const ai = getGeminiClient();
            const b64 = fullBuf.toString("base64");
            const spatialPrompt = `Inspect this architectural CAD drawing: ${metaInfo.code} — ${metaInfo.title} (PDF Page ${pg} of 9, UBL Midh Ranjha Branch ABEP-2026).
Write a thorough, accurate plain-text technical breakdown (NOT JSON) covering:
1. Overall plot size, covered area (SFT), ceiling height (C.H), floor level, entrance orientation.
2. Exact 2D spatial location of EVERY room & zone (front/rear/left/right relative to entrance and sheet orientation), exact room dimensions, and WHICH rooms/corridors are immediately adjacent to it — especially the IT/UPS room, Locker Room, Vault, Staircase, Passage width, Teller counter, Banking Hall, Manager/BDO, Kitchen, Toilets, ATM, DB Board.
3. All callouts, counts (e.g., cash counters, AC tonnages, cameras, sensors, doors), and general notes.
4. Any unreadable fine labels (state clearly without guessing). Never invent numbers.`;
            let plainText = "";
            for (let attempt = 0; attempt < 6; attempt++) {
              try {
                const resp = await ai.models.generateContent({
                  model: GEMINI_VISION_MODEL,
                  contents: [
                    {
                      role: "user",
                      parts: [
                        { text: spatialPrompt },
                        { inlineData: { mimeType: "image/jpeg", data: b64 } },
                      ],
                    },
                  ],
                  config: { temperature: 0.1, maxOutputTokens: 2500 },
                });
                plainText = (resp.text || "").trim();
                break;
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                if (attempt < 5 && /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|fetch failed|TIMEOUT|ECONNRESET/i.test(msg)) {
                  const waitSec = msg.includes("429") ? 25 : 6 * (attempt + 1);
                  console.log(`  [retry] Page ${pg} Vision: waiting ${waitSec}s...`);
                  await sleep(waitSec * 1000);
                  continue;
                }
                throw err;
              }
            }
            if (plainText.length < 150) {
              const vision = await runVisionWithBackoff({
                imageDataUrl: `data:image/jpeg;base64,${b64}`,
                bankName: "UBL",
                documentTitle: `${lopTitle} — ${metaInfo.code} ${metaInfo.title}`,
                pageNumber: pg,
                rawTextHint: item.rawText.slice(0, 1000),
              });
              plainText = [vision.summary, vision.extractedText].filter(Boolean).join("\n\n");
            }
            ocrText = plainText;
            visionSummary = plainText.slice(0, 600);
            await sleep(2500);
          }

          const cleanRaw = item.rawText.replace(/\s+/g, " ").trim();
          const sectionTitle = `${metaInfo.code} — ${metaInfo.title}`;
          const combined = [
            `Drawing Sheet: ${sectionTitle} (PDF Page ${pg} of 9, UBL Midh Ranjha Branch ABEP-2026)`,
            visionSummary ? `Visual Overview:\n${visionSummary}` : "",
            ocrText ? `Vision/OCR Extracted Content:\n${ocrText}` : "",
            cleanRaw ? `Raw PDF Text:\n${cleanRaw}` : "",
          ]
            .filter(Boolean)
            .join("\n\n");

          await db.query(
            `INSERT INTO botbuddy_document_pages (
              user_id, bank_id, document_id, page_number, page_label, section_title,
              source_type, extracted_text, ocr_text, vision_summary, extraction_method,
              has_visual_content, is_scanned, has_garbled_text, char_count,
              thumbnail_storage_key, preview_storage_key, image_width, image_height, visual_regions
            )
            VALUES (
              $1, $2, $3, $4, $5, $6,
              'pdf_page', $7, $8, $9, 'vision',
              TRUE, FALSE, FALSE, $10,
              $11, $12, $13, $14, '[]'::jsonb
            )
            ON CONFLICT (document_id, page_number) DO UPDATE SET
              page_label = EXCLUDED.page_label,
              section_title = EXCLUDED.section_title,
              extracted_text = EXCLUDED.extracted_text,
              ocr_text = CASE WHEN EXCLUDED.ocr_text <> '' THEN EXCLUDED.ocr_text ELSE botbuddy_document_pages.ocr_text END,
              vision_summary = CASE WHEN EXCLUDED.vision_summary <> '' THEN EXCLUDED.vision_summary ELSE botbuddy_document_pages.vision_summary END,
              extraction_method = 'vision',
              has_visual_content = TRUE,
              char_count = EXCLUDED.char_count,
              thumbnail_storage_key = EXCLUDED.thumbnail_storage_key,
              preview_storage_key = EXCLUDED.preview_storage_key,
              image_width = EXCLUDED.image_width,
              image_height = EXCLUDED.image_height,
              updated_at = NOW()`,
            [
              orgOwnerId,
              ublBankId,
              lopDocId,
              pg,
              metaInfo.code,
              sectionTitle,
              cleanRaw,
              ocrText,
              visionSummary,
              combined.length,
              thumbUrl,
              fullUrl,
              item.width,
              item.height,
            ]
          );

          await db.query(
            "DELETE FROM botbuddy_document_chunks WHERE document_id = $1 AND page_number = $2",
            [lopDocId, pg]
          );

          const chunks = chunkPageContent({
            text: combined,
            pageNumber: pg,
            sectionTitle,
            pageLabel: metaInfo.code,
          });
          if (chunks.length > 0) {
            const inputs = chunks.map(
              (ch) => `Bank: UBL | Branch: Midh Ranjha (ABEP-2026) | LOP Drawing: ${lopTitle} | ${sectionTitle}\n${ch.content}`
            );
            const vectors = await embedWithBackoff(inputs);
            for (let i = 0; i < chunks.length; i++) {
              const ch = chunks[i];
              const contentHash = crypto.createHash("sha256").update(inputs[i]).digest("hex");
              const chIns = await db.query<{ id: string }>(
                `INSERT INTO botbuddy_document_chunks (
                  user_id, bank_id, document_id, page_number, chunk_index,
                  section_title, source_type, content, content_hash, token_count
                )
                VALUES ($1, $2, $3, $4, $5, $6, 'pdf_page', $7, $8, $9)
                RETURNING id`,
                [
                  orgOwnerId,
                  ublBankId,
                  lopDocId,
                  pg,
                  ch.chunkIndex,
                  sectionTitle,
                  ch.content,
                  contentHash,
                  ch.tokenEstimate,
                ]
              );
              await db.query(
                `INSERT INTO botbuddy_document_embeddings (
                  user_id, bank_id, document_id, chunk_id, model, embedding
                )
                VALUES ($1, $2, $3, $4, $5, $6::vector)`,
                [orgOwnerId, ublBankId, lopDocId, chIns.rows[0].id, EMBEDDING_MODEL, formatVectorLiteral(vectors[i])]
              );
            }
          }
          console.log(`  [OK] Page ${pg}/9 indexed (${chunks.length} chunk(s), ${ocrText.length} OCR chars).`);
        }

        await db.query(
          `UPDATE botbuddy_documents
           SET page_count = 9,
               processed_pages = 9,
               ocr_pages_count = 9,
               visual_pages_count = 9,
               chunk_count = (SELECT count(*) FROM botbuddy_document_chunks WHERE document_id = $1),
               status = 'ready',
               error_message = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [lopDocId]
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } else {
      console.log("  [SKIP] All 9 LOP pages already have previews & Vision OCR.");
    }

    await db.query(
      `INSERT INTO botbuddy_package_documents (package_id, document_id, doc_role, sort_order)
       VALUES ($1, $2, 'lop', 1)
       ON CONFLICT (package_id, document_id, doc_role) DO NOTHING`,
      [packageId, lopDocId]
    );

    // =========================================================================
    // FILE 2: EXCEL BOQ (.xls, 10 worksheets)
    // =========================================================================
    const xlsBuf = fs.readFileSync(BOQ_XLS_PATH);
    const xlsHash = crypto.createHash("sha256").update(xlsBuf).digest("hex");
    const boqTitle = "BOQ for Renovation of UBL (ABEP-2026) Midh Ranjha Branch";

    const existingBoq = await db.query<{ id: string; status: string }>(
      `SELECT id, status FROM botbuddy_documents
       WHERE user_id = $1 AND bank_id = $2 AND branch_id = $3 AND file_hash = $4
       ORDER BY (status = 'ready') DESC, created_at DESC
       LIMIT 1`,
      [orgOwnerId, ublBankId, branchId, xlsHash]
    );

    let boqDocId: string;
    if (existingBoq.rows.length > 0 && existingBoq.rows[0].status === "ready") {
      boqDocId = existingBoq.rows[0].id;
      console.log(`[SKIP] Excel BOQ already ingested & ready: ${boqDocId}`);
    } else if (existingBoq.rows.length > 0) {
      // Resume partial .xls upload (worksheets & 416 BOQ items already stored — only embed chunks!)
      boqDocId = existingBoq.rows[0].id;
      console.log(`[RESUME] Finishing embeddings for partial Excel BOQ: ${boqDocId}`);
      const parsed = parseExcelBoqWorkbook(xlsBuf, BOQ_FILENAME);
      await db.query("DELETE FROM botbuddy_document_chunks WHERE document_id = $1", [boqDocId]);
      const allChunks: Array<{
        sheetIndex: number;
        sheetName: string;
        chunkIndex: number;
        sectionTitle: string | null;
        content: string;
        contentHash: string;
        tokenEstimate: number;
        embeddingInput: string;
      }> = [];
      for (const ws of parsed.worksheets) {
        for (const ch of ws.chunks) {
          const embeddingInput = `Bank: UBL | Branch: Midh Ranjha (ABEP-2026) | Excel BOQ: ${boqTitle} | Worksheet: ${ws.sheetName}\n${ch.content}`;
          const contentHash = crypto.createHash("sha256").update(embeddingInput).digest("hex");
          allChunks.push({
            sheetIndex: ws.sheetIndex,
            sheetName: ws.sheetName,
            chunkIndex: ch.chunkIndex,
            sectionTitle: ch.sectionTitle,
            content: ch.content,
            contentHash,
            tokenEstimate: ch.tokenEstimate,
            embeddingInput,
          });
        }
      }
      const vecMap = new Map<string, string>();
      const uniqueInputs = Array.from(new Map(allChunks.map((c) => [c.contentHash, c])).values());
      console.log(`  Generating ${uniqueInputs.length} Gemini embeddings (batched + backoff)...`);
      for (let i = 0; i < uniqueInputs.length; i += 12) {
        const slice = uniqueInputs.slice(i, i + 12);
        const vecs = await embedWithBackoff(slice.map((s) => s.embeddingInput));
        slice.forEach((s, idx) => vecMap.set(s.contentHash, formatVectorLiteral(vecs[idx])));
        if (i + 12 < uniqueInputs.length) await sleep(1500);
      }
      for (let start = 0; start < allChunks.length; start += 25) {
        const slice = allChunks.slice(start, start + 25);
        const cVals: string[] = [];
        const cParams: unknown[] = [];
        for (const ch of slice) {
          const b = cParams.length;
          cParams.push(orgOwnerId, ublBankId, boqDocId, ch.sheetIndex, ch.chunkIndex, ch.sectionTitle, ch.sheetName, ch.content, ch.contentHash, ch.tokenEstimate);
          cVals.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, 'excel_sheet', $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10})`);
        }
        const chIns = await db.query<{ id: string }>(
          `INSERT INTO botbuddy_document_chunks (user_id, bank_id, document_id, page_number, chunk_index, section_title, source_type, worksheet_name, content, content_hash, token_count) VALUES ${cVals.join(", ")} RETURNING id`,
          cParams
        );
        const eVals: string[] = [];
        const eParams: unknown[] = [];
        slice.forEach((ch, idx) => {
          const vec = vecMap.get(ch.contentHash);
          const cid = chIns.rows[idx]?.id;
          if (!vec || !cid) return;
          const b = eParams.length;
          eParams.push(orgOwnerId, ublBankId, boqDocId, cid, EMBEDDING_MODEL, vec);
          eVals.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}::vector)`);
        });
        if (eVals.length > 0) {
          await db.query(
            `INSERT INTO botbuddy_document_embeddings (user_id, bank_id, document_id, chunk_id, model, embedding) VALUES ${eVals.join(", ")}`,
            eParams
          );
        }
      }
      await db.query(
        `UPDATE botbuddy_documents SET processed_pages = $1, chunk_count = $2, status = 'ready', error_message = NULL, updated_at = NOW() WHERE id = $3`,
        [parsed.sheetCount, allChunks.length, boqDocId]
      );
      console.log(`[OK] Resumed & completed Excel BOQ: ${boqDocId}`);
    } else {
      console.log("Parsing native Excel .xls BOQ workbook (10 worksheets)...");
      const parsed = parseExcelBoqWorkbook(xlsBuf, BOQ_FILENAME);
      console.log(
        `  Parsed ${parsed.sheetCount} sheets, ${parsed.totalBoqItems} items, ${parsed.totalSectionTotals} totals, images=${parsed.hasEmbeddedImages}.`
      );

      const ins = await db.query<{ id: string }>(
        `INSERT INTO botbuddy_documents (
          user_id, bank_id, branch_id, visibility_scope, source_format,
          title, original_filename, document_family, edition, version_number,
          edition_year, lifecycle_status, category, document_type, is_approved,
          file_hash, file_size_bytes, mime_type, storage_provider,
          page_count, processed_pages, status, metadata
        )
        VALUES (
          $1, $2, $3, 'branch', 'xls',
          $4, $5, $4, 'BOQ Rev 13 (ABEP-2026)', 1,
          2026, 'latest', 'boq', 'boq', TRUE,
          $6, $7, 'application/vnd.ms-excel', 'vercel_blob',
          $8, 0, 'processing', $9::jsonb
        )
        RETURNING id`,
        [
          orgOwnerId,
          ublBankId,
          branchId,
          boqTitle,
          BOQ_FILENAME,
          xlsHash,
          xlsBuf.length,
          parsed.sheetCount,
          JSON.stringify({
            sheetNames: parsed.worksheets.map((w) => w.sheetName),
            hasEmbeddedImages: parsed.hasEmbeddedImages,
            totalBoqItems: parsed.totalBoqItems,
            totalSectionTotals: parsed.totalSectionTotals,
          }),
        ]
      );
      boqDocId = ins.rows[0].id;

      const safeName = BOQ_FILENAME.replace(/[^a-zA-Z0-9._-]/g, "_");
      const xlsBlob = await put(
        `botbuddy/${orgOwnerId}/${ublBankId}/${boqDocId}-${safeName}`,
        xlsBuf,
        {
          access: "private",
          contentType: "application/vnd.ms-excel",
          addRandomSuffix: false,
          allowOverwrite: true,
        }
      );
      await db.query("UPDATE botbuddy_documents SET storage_key = $1 WHERE id = $2", [
        xlsBlob.url,
        boqDocId,
      ]);

      const allChunks: Array<{
        sheetIndex: number;
        sheetName: string;
        chunkIndex: number;
        sectionTitle: string | null;
        content: string;
        contentHash: string;
        tokenEstimate: number;
        embeddingInput: string;
      }> = [];

      for (const ws of parsed.worksheets) {
        await db.query(
          `INSERT INTO botbuddy_document_worksheets (
            user_id, bank_id, document_id, sheet_index, sheet_name, sheet_type,
            row_count, col_count, has_embedded_images, ocr_notes, summary_json, raw_markdown
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)`,
          [
            orgOwnerId,
            ublBankId,
            boqDocId,
            ws.sheetIndex,
            ws.sheetName,
            ws.sheetType,
            ws.rowCount,
            ws.colCount,
            ws.hasEmbeddedImages,
            ws.ocrNotes,
            JSON.stringify(ws.summaryJson),
            ws.rawMarkdown.slice(0, 250_000),
          ]
        );

        await db.query(
          `INSERT INTO botbuddy_document_pages (
            user_id, bank_id, document_id, page_number, page_label, section_title,
            source_type, worksheet_name, extracted_text, ocr_text, vision_summary,
            extraction_method, has_visual_content, is_scanned, has_garbled_text, char_count
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'excel_sheet', $7, $8, '', $9, 'text', $10, FALSE, FALSE, $11)`,
          [
            orgOwnerId,
            ublBankId,
            boqDocId,
            ws.sheetIndex,
            `Sheet ${ws.sheetIndex}`,
            ws.sheetName,
            ws.sheetName,
            ws.rawMarkdown.slice(0, 180_000),
            ws.ocrNotes || "",
            ws.hasEmbeddedImages,
            ws.rawMarkdown.length,
          ]
        );

        for (const it of ws.items) {
          await db.query(
            `INSERT INTO botbuddy_boq_items (
              user_id, bank_id, document_id, page_number, row_index,
              worksheet_name, sheet_index, row_type, source_row_number,
              section_heading, item_no, description, unit, quantity, rate, total,
              raw_row, metadata
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb)`,
            [
              orgOwnerId,
              ublBankId,
              boqDocId,
              ws.sheetIndex,
              it.rowIndex,
              ws.sheetName,
              ws.sheetIndex,
              it.rowType || "item",
              it.sourceRowNumber ?? null,
              it.sectionHeading,
              it.itemNo,
              it.description,
              it.unit,
              it.quantity,
              it.rate,
              it.total,
              it.rawRow.slice(0, 1200),
              JSON.stringify(it.metadata || {}),
            ]
          );
        }

        for (const ch of ws.chunks) {
          const embeddingInput = `Bank: UBL | Branch: Midh Ranjha (ABEP-2026) | Excel BOQ: ${boqTitle} | Worksheet: ${ws.sheetName}\n${ch.content}`;
          const contentHash = crypto.createHash("sha256").update(embeddingInput).digest("hex");
          allChunks.push({
            sheetIndex: ws.sheetIndex,
            sheetName: ws.sheetName,
            chunkIndex: ch.chunkIndex,
            sectionTitle: ch.sectionTitle,
            content: ch.content,
            contentHash,
            tokenEstimate: ch.tokenEstimate,
            embeddingInput,
          });
        }
      }

      console.log(`  Generating ${allChunks.length} Gemini embeddings for Excel BOQ chunks...`);
      const vecMap = new Map<string, string>();
      const uniqueInputs = Array.from(new Map(allChunks.map((c) => [c.contentHash, c])).values());
      for (let i = 0; i < uniqueInputs.length; i += 12) {
        const slice = uniqueInputs.slice(i, i + 12);
        const vecs = await embedWithBackoff(slice.map((s) => s.embeddingInput));
        slice.forEach((s, idx) => vecMap.set(s.contentHash, formatVectorLiteral(vecs[idx])));
        if (i + 12 < uniqueInputs.length) await sleep(1500);
      }

      for (const ch of allChunks) {
        const chIns = await db.query<{ id: string }>(
          `INSERT INTO botbuddy_document_chunks (
            user_id, bank_id, document_id, page_number, chunk_index,
            section_title, source_type, worksheet_name, content, content_hash, token_count
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'excel_sheet', $7, $8, $9, $10)
          RETURNING id`,
          [
            orgOwnerId,
            ublBankId,
            boqDocId,
            ch.sheetIndex,
            ch.chunkIndex,
            ch.sectionTitle,
            ch.sheetName,
            ch.content,
            ch.contentHash,
            ch.tokenEstimate,
          ]
        );
        const vec = vecMap.get(ch.contentHash);
        if (vec) {
          await db.query(
            `INSERT INTO botbuddy_document_embeddings (
              user_id, bank_id, document_id, chunk_id, model, embedding
            )
            VALUES ($1, $2, $3, $4, $5, $6::vector)`,
            [orgOwnerId, ublBankId, boqDocId, chIns.rows[0].id, EMBEDDING_MODEL, vec]
          );
        }
      }

      await db.query(
        `UPDATE botbuddy_documents
         SET processed_pages = $1, chunk_count = $2, status = 'ready',
             error_message = NULL, updated_at = NOW()
         WHERE id = $3`,
        [parsed.sheetCount, allChunks.length, boqDocId]
      );
      console.log(`[OK] Excel BOQ ingested: ${boqDocId}`);
    }

    await db.query(
      `INSERT INTO botbuddy_package_documents (package_id, document_id, doc_role, sort_order)
       VALUES ($1, $2, 'boq', 0)
       ON CONFLICT (package_id, document_id, doc_role) DO NOTHING`,
      [packageId, boqDocId]
    );
    await db.query("UPDATE botbuddy_document_packages SET updated_at = NOW() WHERE id = $1", [
      packageId,
    ]);
    await db.query("DELETE FROM botbuddy_rag_cache WHERE bank_id = $1", [ublBankId]);

    // Final Verification Summary
    const verify = await db.query(
      `SELECT
        (SELECT count(*) FROM botbuddy_document_pages WHERE document_id = $1) AS lop_pages,
        (SELECT count(*) FROM botbuddy_document_pages WHERE document_id = $1 AND thumbnail_storage_key IS NOT NULL AND preview_storage_key IS NOT NULL) AS lop_previews,
        (SELECT count(*) FROM botbuddy_document_pages WHERE document_id = $1 AND ocr_text <> '') AS lop_ocr,
        (SELECT count(*) FROM botbuddy_document_embeddings WHERE document_id = $1) AS lop_embeds,
        (SELECT count(*) FROM botbuddy_document_worksheets WHERE document_id = $2) AS boq_sheets,
        (SELECT count(*) FROM botbuddy_boq_items WHERE document_id = $2) AS boq_rows,
        (SELECT count(*) FROM botbuddy_boq_items WHERE document_id = $2 AND row_type IN ('item','osi')) AS boq_items,
        (SELECT count(*) FROM botbuddy_boq_items WHERE document_id = $2 AND row_type IN ('section_total','grand_total')) AS boq_totals,
        (SELECT count(*) FROM botbuddy_document_embeddings WHERE document_id = $2) AS boq_embeds,
        (SELECT count(*) FROM botbuddy_package_documents WHERE package_id = $3) AS pkg_links,
        (SELECT manual_document_id FROM botbuddy_document_packages WHERE id = $3) AS pkg_manual_id,
        (SELECT count(*) FROM botbuddy_documents WHERE id = '22aec95d-7f02-4124-959e-14bb83c3a90d') AS existing_ubl_manual`,
      [lopDocId, boqDocId, packageId]
    );
    console.log("\n=== MIDH RANJHA INGESTION VERIFICATION ===");
    console.log(JSON.stringify(verify.rows[0], null, 2));
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error("Midh Ranjha ingestion failed:", err);
  process.exit(1);
});
