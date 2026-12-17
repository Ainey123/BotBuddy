import { put } from "@vercel/blob";
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { UUID_REGEX } from "@/lib/access-control";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, requireSuperAdmin } from "@/lib/auth";
import { clearRagMemoryCache } from "@/lib/cache";
import { formatVectorLiteral, query } from "@/lib/db";
import { parseExcelBoqWorkbook } from "@/lib/excel-boq-parser";
import { EMBEDDING_MODEL, embedTexts, GeminiRateLimitError } from "@/lib/gemini";

export const maxDuration = 60;

const MAX_EXCEL_BYTES = 25 * 1024 * 1024; // 25 MB

export async function POST(req: NextRequest) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    const bankId = String(formData.get("bankId") || "").trim();
    const branchIdRaw = String(formData.get("branchId") || "").trim();
    const packageIdRaw = String(formData.get("packageId") || "").trim();
    const docRoleRaw = String(formData.get("docRole") || "boq").trim();
    const titleRaw = String(formData.get("title") || "").trim();
    const familyRaw = String(formData.get("documentFamily") || "").trim();
    const editionRaw = String(formData.get("edition") || "BOQ Rev 1").trim();
    const versionRaw = String(formData.get("versionNumber") || "").trim();
    const pubDateRaw = String(formData.get("publicationDate") || "").trim();
    const lifecycleRaw = String(formData.get("lifecycleStatus") || "latest").trim();

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Excel workbook file (.xls or .xlsx) is required." }, { status: 400 });
    }
    const lowerName = file.name.toLowerCase();
    const isXls = lowerName.endsWith(".xls");
    const isXlsx = lowerName.endsWith(".xlsx");
    if (!isXls && !isXlsx) {
      return NextResponse.json(
        { error: "Only native Excel (.xls or .xlsx) files are accepted on this endpoint." },
        { status: 415 }
      );
    }
    if (file.size === 0 || file.size > MAX_EXCEL_BYTES) {
      return NextResponse.json(
        { error: "Excel file must be between 1 byte and 25 MB." },
        { status: 400 }
      );
    }
    if (!UUID_REGEX.test(bankId)) {
      return NextResponse.json({ error: "Valid bankId is required." }, { status: 400 });
    }
    const branchId = branchIdRaw && UUID_REGEX.test(branchIdRaw) ? branchIdRaw : null;
    const packageId = packageIdRaw && UUID_REGEX.test(packageIdRaw) ? packageIdRaw : null;
    const docRole =
      docRoleRaw === "supporting" || docRoleRaw === "manual" || docRoleRaw === "lop"
        ? docRoleRaw
        : "boq";

    const bankRes = await query<{ id: string; name: string }>(
      "SELECT id, name FROM botbuddy_banks WHERE id = $1 AND user_id = $2",
      [bankId, auth.orgOwnerId]
    );
    if (bankRes.rows.length === 0) {
      return NextResponse.json({ error: "Selected bank not found." }, { status: 404 });
    }
    const bankName = bankRes.rows[0].name;

    const buffer = Buffer.from(await file.arrayBuffer());
    const fileHash = crypto.createHash("sha256").update(buffer).digest("hex");

    // Duplicate check scoped by (orgOwner, bank, branch/library, file_hash)
    const dupCheck = await query<{ id: string; title: string; edition: string; status: string }>(
      `SELECT id, title, edition, status
       FROM botbuddy_documents
       WHERE user_id = $1 AND bank_id = $2
         AND COALESCE(branch_id::text, '') = COALESCE($3::text, '')
         AND file_hash = $4 AND status <> 'failed'
       LIMIT 1`,
      [auth.orgOwnerId, bankId, branchId, fileHash]
    );
    if (dupCheck.rows.length > 0) {
      return NextResponse.json(
        {
          duplicate: true,
          existingDocument: dupCheck.rows[0],
          error: `This exact Excel workbook is already uploaded as "${dupCheck.rows[0].title}" (${dupCheck.rows[0].edition}).`,
        },
        { status: 409 }
      );
    }

    // Parse all worksheets natively via SheetJS
    const parsed = parseExcelBoqWorkbook(buffer, file.name);
    if (parsed.sheetCount === 0) {
      return NextResponse.json(
        { error: "No worksheets were found inside this Excel workbook." },
        { status: 400 }
      );
    }

    const sourceFormat = isXlsx ? "xlsx" : "xls";
    const mimeType = isXlsx
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "application/vnd.ms-excel";
    const title = titleRaw || file.name.replace(/\.xlsx?$/i, "").trim();
    const familyName = familyRaw || title;
    const lifecycleStatus =
      lifecycleRaw === "archived" || lifecycleRaw === "draft" ? lifecycleRaw : "latest";
    const pubDate = /^\d{4}-\d{2}-\d{2}$/.test(pubDateRaw) ? pubDateRaw : null;

    // Auto-increment version within (bank, branch, family) & auto-archive older latest editions
    const famRes = await query<{ max_ver: string | null }>(
      `SELECT MAX(version_number)::text AS max_ver
       FROM botbuddy_documents
       WHERE user_id = $1 AND bank_id = $2
         AND COALESCE(branch_id::text, '') = COALESCE($3::text, '')
         AND LOWER(COALESCE(document_family, title)) = LOWER($4)
         AND status <> 'failed'`,
      [auth.orgOwnerId, bankId, branchId, familyName]
    );
    const existingMax = Number(famRes.rows[0]?.max_ver || 0);
    const parsedVer = Number.parseInt(versionRaw, 10);
    const versionNumber =
      Number.isFinite(parsedVer) && parsedVer > 0
        ? parsedVer
        : existingMax > 0
        ? existingMax + 1
        : 1;

    let resolvedLifecycle: "latest" | "archived" | "draft" = lifecycleStatus;
    if (resolvedLifecycle === "latest" && existingMax > 0) {
      if (versionNumber >= existingMax) {
        await query(
          `UPDATE botbuddy_documents
           SET lifecycle_status = 'archived', updated_at = NOW()
           WHERE user_id = $1 AND bank_id = $2
             AND COALESCE(branch_id::text, '') = COALESCE($3::text, '')
             AND LOWER(COALESCE(document_family, title)) = LOWER($4)
             AND lifecycle_status = 'latest'`,
          [auth.orgOwnerId, bankId, branchId, familyName]
        );
      } else {
        resolvedLifecycle = "archived";
      }
    }

    const docIns = await query<{ id: string }>(
      `INSERT INTO botbuddy_documents (
        user_id, bank_id, branch_id, visibility_scope, source_format,
        title, original_filename, document_family, edition, version_number,
        edition_year, publication_date, lifecycle_status, category, document_type,
        is_approved, file_hash, file_size_bytes, mime_type, storage_provider,
        page_count, processed_pages, status, metadata
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, $10,
        $11, $12::date, $13, 'boq', 'boq',
        TRUE, $14, $15, $16, 'vercel_blob',
        $17, 0, 'processing', $18::jsonb
      )
      RETURNING id`,
      [
        auth.orgOwnerId,
        bankId,
        branchId,
        branchId ? "branch" : "library",
        sourceFormat,
        title,
        file.name,
        familyName,
        editionRaw,
        versionNumber,
        pubDate ? Number.parseInt(pubDate.slice(0, 4), 10) : new Date().getFullYear(),
        pubDate,
        resolvedLifecycle,
        fileHash,
        file.size,
        mimeType,
        parsed.sheetCount,
        JSON.stringify({
          sheetNames: parsed.worksheets.map((w) => w.sheetName),
          hasEmbeddedImages: parsed.hasEmbeddedImages,
          totalBoqItems: parsed.totalBoqItems,
          totalSectionTotals: parsed.totalSectionTotals,
        }),
      ]
    );
    const documentId = docIns.rows[0].id;

    // Upload original Excel workbook binary to Private Vercel Blob
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const blobKey = `botbuddy/${auth.orgOwnerId}/${bankId}/${documentId}-${safeName}`;
      const uploaded = await put(blobKey, buffer, {
        access: "private",
        contentType: mimeType,
        addRandomSuffix: false,
        allowOverwrite: true,
      });
      await query(
        "UPDATE botbuddy_documents SET storage_key = $1, updated_at = NOW() WHERE id = $2",
        [uploaded.url, documentId]
      );
    }

    // Track processing job
    const jobIns = await query<{ id: string }>(
      `INSERT INTO botbuddy_document_processing_jobs
        (user_id, bank_id, document_id, status, total_pages, processed_pages, started_at)
       VALUES ($1, $2, $3, 'running', $4, 0, NOW())
       RETURNING id`,
      [auth.orgOwnerId, bankId, documentId, parsed.sheetCount]
    );
    const jobId = jobIns.rows[0].id;

    try {
      const allChunksToInsert: Array<{
        sheetIndex: number;
        sheetName: string;
        chunkIndex: number;
        sectionTitle: string | null;
        content: string;
        contentHash: string;
        tokenEstimate: number;
        embeddingInput: string;
      }> = [];

      let totalRowsStored = 0;

      for (const ws of parsed.worksheets) {
        // 1. Insert worksheet record
        await query(
          `INSERT INTO botbuddy_document_worksheets (
            user_id, bank_id, document_id, sheet_index, sheet_name, sheet_type,
            row_count, col_count, has_embedded_images, ocr_notes, summary_json, raw_markdown
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)`,
          [
            auth.orgOwnerId,
            bankId,
            documentId,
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

        // 2. Mirror worksheet into botbuddy_document_pages with source_type='excel_sheet'
        //    so search & metadata views stay cleanly unified while distinguishing Excel vs PDF!
        await query(
          `INSERT INTO botbuddy_document_pages (
            user_id, bank_id, document_id, page_number, page_label, section_title,
            source_type, worksheet_name, extracted_text, ocr_text, vision_summary,
            extraction_method, has_visual_content, is_scanned, has_garbled_text, char_count
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'excel_sheet', $7, $8, '', $9, 'text', $10, FALSE, FALSE, $11)`,
          [
            auth.orgOwnerId,
            bankId,
            documentId,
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

        // 3. Batch-insert structured BOQ / OSI / Total rows (50 rows/query -> ~20x faster on remote Neon)
        const ROW_BATCH = 50;
        for (let start = 0; start < ws.items.length; start += ROW_BATCH) {
          const slice = ws.items.slice(start, start + ROW_BATCH);
          const vals: string[] = [];
          const params: unknown[] = [];
          for (const it of slice) {
            const base = params.length;
            params.push(
              auth.orgOwnerId,
              bankId,
              documentId,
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
              JSON.stringify(it.metadata || {})
            );
            vals.push(
              `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, $${base + 15}, $${base + 16}, $${base + 17}, $${base + 18}::jsonb)`
            );
          }
          await query(
            `INSERT INTO botbuddy_boq_items (
              user_id, bank_id, document_id, page_number, row_index,
              worksheet_name, sheet_index, row_type, source_row_number,
              section_heading, item_no, description, unit, quantity, rate, total,
              raw_row, metadata
            )
            VALUES ${vals.join(", ")}`,
            params
          );
          totalRowsStored += slice.length;
        }

        // 4. Queue section chunks for batch embedding
        for (const ch of ws.chunks) {
          const embeddingInput = `Bank: ${bankName} | Excel BOQ: ${title} (${editionRaw}) | Worksheet: ${ws.sheetName}\n${ch.content}`;
          const contentHash = crypto.createHash("sha256").update(embeddingInput).digest("hex");
          allChunksToInsert.push({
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

      // Generate embeddings in batches of 20 (reusing cached content_hash vectors when available)
      const EMBED_BATCH = 20;
      const vectorMap = new Map<string, string>();
      if (allChunksToInsert.length > 0) {
        const uniqueHashes = Array.from(new Set(allChunksToInsert.map((c) => c.contentHash)));
        const cached = await query<{ content_hash: string; vec: string }>(
          `SELECT DISTINCT ON (c.content_hash) c.content_hash, e.embedding::text AS vec
           FROM botbuddy_document_chunks c
           JOIN botbuddy_document_embeddings e ON e.chunk_id = c.id
           WHERE c.user_id = $1 AND e.model = $2 AND c.content_hash = ANY($3::text[])`,
          [auth.orgOwnerId, EMBEDDING_MODEL, uniqueHashes]
        );
        for (const r of cached.rows) vectorMap.set(r.content_hash, r.vec);

        const missing = allChunksToInsert.filter((c) => !vectorMap.has(c.contentHash));
        for (let i = 0; i < missing.length; i += EMBED_BATCH) {
          const slice = missing.slice(i, i + EMBED_BATCH);
          const vectors = await embedTexts(
            slice.map((s) => s.embeddingInput),
            "RETRIEVAL_DOCUMENT"
          );
          slice.forEach((s, idx) => {
            vectorMap.set(s.contentHash, formatVectorLiteral(vectors[idx]));
          });
        }

        // Batch-insert chunks + embeddings (25 chunks/query) to stay well under Vercel 60s limit
        const CHUNK_BATCH = 25;
        for (let start = 0; start < allChunksToInsert.length; start += CHUNK_BATCH) {
          const slice = allChunksToInsert.slice(start, start + CHUNK_BATCH);
          const cVals: string[] = [];
          const cParams: unknown[] = [];
          for (const ch of slice) {
            const b = cParams.length;
            cParams.push(
              auth.orgOwnerId,
              bankId,
              documentId,
              ch.sheetIndex,
              ch.chunkIndex,
              ch.sectionTitle,
              ch.sheetName,
              ch.content,
              ch.contentHash,
              ch.tokenEstimate
            );
            cVals.push(
              `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, 'excel_sheet', $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10})`
            );
          }
          const chIns = await query<{ id: string }>(
            `INSERT INTO botbuddy_document_chunks (
              user_id, bank_id, document_id, page_number, chunk_index,
              section_title, source_type, worksheet_name, content, content_hash, token_count
            )
            VALUES ${cVals.join(", ")}
            RETURNING id`,
            cParams
          );

          const eVals: string[] = [];
          const eParams: unknown[] = [];
          slice.forEach((ch, idx) => {
            const vec = vectorMap.get(ch.contentHash);
            const chunkId = chIns.rows[idx]?.id;
            if (!vec || !chunkId) return;
            const b = eParams.length;
            eParams.push(auth.orgOwnerId, bankId, documentId, chunkId, EMBEDDING_MODEL, vec);
            eVals.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}::vector)`);
          });
          if (eVals.length > 0) {
            await query(
              `INSERT INTO botbuddy_document_embeddings (
                user_id, bank_id, document_id, chunk_id, model, embedding
              )
              VALUES ${eVals.join(", ")}`,
              eParams
            );
          }
        }
      }

      // Mark document & job ready
      await query(
        `UPDATE botbuddy_documents
         SET processed_pages = $1, chunk_count = $2, status = 'ready',
             error_message = NULL, updated_at = NOW()
         WHERE id = $3`,
        [parsed.sheetCount, allChunksToInsert.length, documentId]
      );
      await query(
        `UPDATE botbuddy_document_processing_jobs
         SET processed_pages = $1, status = 'completed', completed_at = NOW(), updated_at = NOW()
         WHERE id = $2`,
        [parsed.sheetCount, jobId]
      );

      // Link directly to package if requested
      if (packageId) {
        await query(
          `INSERT INTO botbuddy_package_documents (package_id, document_id, doc_role)
           VALUES ($1, $2, $3)
           ON CONFLICT (package_id, document_id, doc_role) DO NOTHING`,
          [packageId, documentId, docRole]
        );
        await query(
          "UPDATE botbuddy_document_packages SET updated_at = NOW() WHERE id = $1",
          [packageId]
        );
      }

      await query("DELETE FROM botbuddy_rag_cache WHERE bank_id = $1", [bankId]);
      clearRagMemoryCache();

      await logAuditEvent({
        actor: auth.user,
        branchId,
        action: "document_upload",
        targetType: "document",
        targetId: documentId,
        summary: `Uploaded Excel BOQ "${title}" (${parsed.sheetCount} worksheets, ${parsed.totalBoqItems} items, ${allChunksToInsert.length} chunks).`,
        metadata: {
          sourceFormat,
          sheetCount: parsed.sheetCount,
          boqItemCount: parsed.totalBoqItems,
          totalRowsStored,
          packageId,
        },
        ipAddress: getRequestIp(req),
      });

      return NextResponse.json(
        {
          documentId,
          title,
          sourceFormat,
          sheetCount: parsed.sheetCount,
          boqItemCount: parsed.totalBoqItems,
          totalRowsStored,
          chunksCreated: allChunksToInsert.length,
          hasEmbeddedImages: parsed.hasEmbeddedImages,
          worksheets: parsed.worksheets.map((w) => ({
            sheetIndex: w.sheetIndex,
            sheetName: w.sheetName,
            sheetType: w.sheetType,
            rowCount: w.rowCount,
            itemCount: w.items.filter((i) => i.rowType === "item" || i.rowType === "osi").length,
            grandTotals: w.grandTotals,
          })),
        },
        { status: 201 }
      );
    } catch (innerErr) {
      const msg = innerErr instanceof Error ? innerErr.message : "Excel indexing failed.";
      await query(
        "UPDATE botbuddy_documents SET status = 'failed', error_message = $1, updated_at = NOW() WHERE id = $2",
        [msg, documentId]
      );
      await query(
        "UPDATE botbuddy_document_processing_jobs SET status = 'failed', error_message = $1, completed_at = NOW(), updated_at = NOW() WHERE id = $2",
        [msg, jobId]
      );
      throw innerErr;
    }
  } catch (err) {
    if (err instanceof GeminiRateLimitError) {
      return NextResponse.json(
        { error: err.message, retryAfterSeconds: err.retryAfterSeconds },
        { status: 429, headers: { "Retry-After": String(err.retryAfterSeconds) } }
      );
    }
    console.error("Excel BOQ upload error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to upload Excel BOQ." },
      { status: 500 }
    );
  }
}
