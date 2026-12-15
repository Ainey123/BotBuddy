import { put } from "@vercel/blob";
import { execFileSync } from "child_process";
import dotenv from "dotenv";
import fs from "fs";
import os from "os";
import path from "path";
import { Client } from "pg";
import { analyzePageCharacteristics } from "../src/lib/pdf-heuristics";

dotenv.config({ path: ".env.local" });

const PDF_PATH =
  process.env.UBL_PDF_PATH ||
  path.join(
    process.env.USERPROFILE || "",
    "Downloads",
    "UBL BRANCH DESIGN MANUAL SECOND EDITION 2025.pdf"
  );

/**
 * Safely generates and stores compressed WebP thumbnails + high-resolution JPEG previews
 * for every page of an already-indexed PDF document WITHOUT touching existing PDFs,
 * extracted text, OCR text, chunks, or embeddings.
 *
 * Skips any page that already has both thumbnail_storage_key and preview_storage_key
 * unless --force is passed.
 */
async function backfillPreviews() {
  const force = process.argv.includes("--force");
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    throw new Error("BLOB_READ_WRITE_TOKEN is required.");
  }
  if (!fs.existsSync(PDF_PATH)) {
    throw new Error(`PDF not found at ${PDF_PATH}`);
  }

  const db = new Client({
    connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  });
  await db.connect();

  try {
    const docRes = await db.query<{
      id: string;
      user_id: string;
      bank_id: string;
      title: string;
      page_count: number;
    }>(
      `SELECT id, user_id, bank_id, title, page_count
       FROM botbuddy_documents
       WHERE title ILIKE '%UBL BRANCH DESIGN MANUAL%'
       ORDER BY created_at DESC
       LIMIT 1`
    );

    if (docRes.rows.length === 0) {
      throw new Error("UBL Branch Design Manual document row not found in Neon.");
    }
    const doc = docRes.rows[0];
    console.log(`Target doc: ${doc.title} (${doc.id}, ${doc.page_count} pages)`);

    const pagesRes = await db.query<{
      page_number: number;
      extracted_text: string;
      has_visual_content: boolean;
      thumbnail_storage_key: string | null;
      preview_storage_key: string | null;
    }>(
      `SELECT page_number, extracted_text, has_visual_content,
              thumbnail_storage_key, preview_storage_key
       FROM botbuddy_document_pages
       WHERE document_id = $1
       ORDER BY page_number ASC`,
      [doc.id]
    );

    const todoPages = pagesRes.rows.filter(
      (p) => force || !p.thumbnail_storage_key || !p.preview_storage_key
    );
    console.log(
      `Pages needing previews: ${todoPages.length} / ${pagesRes.rows.length} (force=${force})`
    );

    if (todoPages.length === 0) {
      console.log("All pages already have preview images!");
      return;
    }

    // Render needed pages cleanly to a temp directory using pypdfium2 + Pillow
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botbuddy-previews-"));
    try {
      const pageListJson = JSON.stringify(
        todoPages.map((p) => ({
          pageNumber: p.page_number,
          highRes: p.has_visual_content || p.page_number <= 14,
          extraCrisp: p.page_number === 7 || p.page_number === 6,
        }))
      );
      const specFile = path.join(tmpDir, "spec.json");
      fs.writeFileSync(specFile, pageListJson, "utf8");

      const pyScript = `
import json, os, sys, pypdfium2 as pdfium
from PIL import Image

pdf_path, spec_file, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
specs = json.load(open(spec_file, "r", encoding="utf-8"))
doc = pdfium.PdfDocument(pdf_path)
meta = []

for item in specs:
    pg = item["pageNumber"]
    if pg < 1 or pg > len(doc):
        continue
    page = doc[pg - 1]
    w_pt, h_pt = page.get_size()
    max_dim = 1850 if item["extraCrisp"] else (1420 if item["highRes"] else 1080)
    scale = min(2.4, max(0.85, max_dim / max(w_pt, h_pt)))
    bmp = page.render(scale=scale)
    pil = bmp.to_pil().convert("RGB")
    bmp.close()

    fw, fh = pil.size
    full_path = os.path.join(out_dir, f"p-{pg:04d}-full.jpg")
    pil.save(full_path, format="JPEG", quality=88 if item["extraCrisp"] else (80 if item["highRes"] else 75), optimize=True)

    thumb_ratio = min(1.0, 480.0 / max(fw, fh))
    tw, th = max(1, int(round(fw * thumb_ratio))), max(1, int(round(fh * thumb_ratio)))
    thumb = pil.resize((tw, th), Image.Resampling.LANCZOS)
    thumb_path = os.path.join(out_dir, f"p-{pg:04d}-thumb.webp")
    thumb.save(thumb_path, format="WEBP", quality=74, method=4)

    meta.append({"pageNumber": pg, "width": fw, "height": fh, "thumbPath": thumb_path, "fullPath": full_path})

doc.close()
with open(os.path.join(out_dir, "meta.json"), "w", encoding="utf-8") as f:
    json.dump(meta, f)
print(f"Rendered {len(meta)} pages successfully.")
`;
      const pyFile = path.join(tmpDir, "render.py");
      fs.writeFileSync(pyFile, pyScript, "utf8");
      console.log("Rendering WebP thumbnails & HD JPEG previews with pdfium...");
      const renderOut = execFileSync("python", [pyFile, PDF_PATH, specFile, tmpDir], {
        encoding: "utf8",
      });
      console.log(renderOut.trim());

      const rendered = JSON.parse(
        fs.readFileSync(path.join(tmpDir, "meta.json"), "utf8")
      ) as Array<{
        pageNumber: number;
        width: number;
        height: number;
        thumbPath: string;
        fullPath: string;
      }>;

      const textByPage = new Map(
        pagesRes.rows.map((p) => [p.page_number, p])
      );

      // Upload to Private Vercel Blob & update Neon in parallel batches of 10 pages
      const CONCURRENCY = 10;
      let doneCount = 0;

      for (let i = 0; i < rendered.length; i += CONCURRENCY) {
        const slice = rendered.slice(i, i + CONCURRENCY);
        await Promise.all(
          slice.map(async (item) => {
            const basePath = `botbuddy/${doc.user_id}/${doc.bank_id}/${doc.id}/pages/p-${String(
              item.pageNumber
            ).padStart(4, "0")}`;

            const thumbBuf = fs.readFileSync(item.thumbPath);
            const fullBuf = fs.readFileSync(item.fullPath);

            const [thumbBlob, fullBlob] = await Promise.all([
              put(`${basePath}-thumb.webp`, thumbBuf, {
                access: "private",
                contentType: "image/webp",
                addRandomSuffix: false,
                allowOverwrite: true,
              }),
              put(`${basePath}-full.jpg`, fullBuf, {
                access: "private",
                contentType: "image/jpeg",
                addRandomSuffix: false,
                allowOverwrite: true,
              }),
            ]);

            const row = textByPage.get(item.pageNumber);
            const analysis = analyzePageCharacteristics(
              row?.extracted_text || "",
              item.pageNumber,
              Boolean(row?.has_visual_content)
            );

            await db.query(
              `UPDATE botbuddy_document_pages
               SET thumbnail_storage_key = $1,
                   preview_storage_key = $2,
                   image_width = $3,
                   image_height = $4,
                   visual_regions = $5::jsonb,
                   updated_at = NOW()
               WHERE document_id = $6 AND page_number = $7`,
              [
                thumbBlob.url,
                fullBlob.url,
                item.width,
                item.height,
                JSON.stringify(analysis.visualRegions),
                doc.id,
                item.pageNumber,
              ]
            );
          })
        );

        doneCount += slice.length;
        if (doneCount % 40 === 0 || doneCount === rendered.length) {
          console.log(
            `Uploaded & linked previews: ${doneCount} / ${rendered.length} pages`
          );
        }
      }

      // Bump updated_at to invalidate any older pre-image RAG cache entries
      await db.query("UPDATE botbuddy_documents SET updated_at = NOW() WHERE id = $1", [
        doc.id,
      ]);
      console.log(
        `SUCCESS! All ${rendered.length} page previews stored privately & linked to Neon.`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    await db.end();
  }
}

backfillPreviews().catch((err) => {
  console.error("Backfill failed:", err);
  process.exit(1);
});
