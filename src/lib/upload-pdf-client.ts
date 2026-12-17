"use client";

import { upload } from "@vercel/blob/client";
import {
  computeFileSha256,
  extractSinglePdfPage,
  getPdfJs,
} from "@/lib/pdf-client";
import type {
  DocumentCategory,
  DocumentLifecycleStatus,
  PackageDocRole,
} from "@/types/botbuddy";

export interface PdfUploadProgress {
  stage: string;
  percent: number;
  pagesDone: number;
  totalPages: number;
  ocrPages: number;
  chunksCreated: number;
  boqItemCount?: number;
}

export class DuplicateDocumentError extends Error {
  readonly duplicate = true;
  readonly existingDocument?: {
    id: string;
    title: string;
    edition: string;
    status: string;
    page_count?: number;
  };

  constructor(
    message: string,
    existingDocument?: {
      id: string;
      title: string;
      edition: string;
      status: string;
      page_count?: number;
    }
  ) {
    super(message);
    this.name = "DuplicateDocumentError";
    this.existingDocument = existingDocument;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function inferPdfMetadata(filename: string): {
  title: string;
  edition: string;
  year: number;
} {
  const base = filename.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim();
  const yearMatch = base.match(/\b(20\d{2}|19\d{2})\b/);
  const edMatch = base.match(
    /\b((?:first|second|third|fourth|fifth|revised|updated|\d+(?:st|nd|rd|th))\s+edition(?:\s+20\d{2})?|v\d+(?:\.\d+)?|rev(?:ision)?\s*\d+)\b/i
  );
  return {
    title: base,
    edition: edMatch
      ? edMatch[1].trim()
      : yearMatch
      ? `Edition ${yearMatch[1]}`
      : "Standard Edition",
    year: yearMatch ? Number.parseInt(yearMatch[1], 10) : new Date().getFullYear(),
  };
}

export async function uploadAndIndexPdf(params: {
  file: File;
  userId: string;
  bankId: string;
  branchId?: string | null;
  packageId?: string | null;
  docRole?: PackageDocRole | null;
  title?: string;
  documentFamily?: string;
  edition?: string;
  versionNumber?: number;
  editionYear?: number | null;
  publicationDate?: string | null;
  lifecycleStatus?: DocumentLifecycleStatus;
  category?: DocumentCategory;
  documentType?: string;
  enableAutoVision?: boolean;
  precomputedHash?: string;
  onProgress: (p: PdfUploadProgress) => void;
}): Promise<{
  documentId: string;
  title: string;
  totalPages: number;
  ocrPages: number;
  chunksCreated: number;
  boqItemCount: number;
}> {
  const { file, userId, bankId, onProgress } = params;
  if (!file.name.toLowerCase().endsWith(".pdf")) {
    throw new Error("Only PDF (.pdf) documents are supported.");
  }
  if (file.size > 260 * 1024 * 1024) {
    throw new Error("Maximum supported PDF size is 260 MB.");
  }

  const inferred = inferPdfMetadata(file.name);
  const docTitle = (params.title || "").trim() || inferred.title;
  const docEdition = (params.edition || "").trim() || inferred.edition;
  const docYear = params.editionYear ?? inferred.year;

  let createdDocId: string | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pdfDoc: any = null;

  try {
    onProgress({
      stage: "Reading PDF & computing SHA-256 fingerprint...",
      percent: 4,
      pagesDone: 0,
      totalPages: 0,
      ocrPages: 0,
      chunksCreated: 0,
    });

    const fileHash = params.precomputedHash || (await computeFileSha256(file));
    const pdfjs = await getPdfJs();
    const fileUrl = URL.createObjectURL(file);
    try {
      pdfDoc = await pdfjs.getDocument({ url: fileUrl }).promise;
    } finally {
      URL.revokeObjectURL(fileUrl);
    }
    const totalPages: number = pdfDoc.numPages;

    onProgress({
      stage: `Checking duplicates & initializing versioned index (${totalPages} pages)...`,
      percent: 8,
      pagesDone: 0,
      totalPages,
      ocrPages: 0,
      chunksCreated: 0,
    });

    const initRes = await fetch("/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId,
        branchId: params.branchId || null,
        packageId: params.packageId || null,
        docRole: params.docRole || null,
        title: docTitle,
        originalFilename: file.name,
        documentFamily: params.documentFamily?.trim() || undefined,
        edition: docEdition,
        versionNumber: params.versionNumber,
        editionYear: docYear,
        publicationDate: params.publicationDate || null,
        lifecycleStatus: params.lifecycleStatus || "latest",
        category: params.category || "architectural_manual",
        documentType: params.documentType,
        fileHash,
        fileSizeBytes: file.size,
        pageCount: totalPages,
      }),
    });

    const initData = await initRes.json();
    if (!initRes.ok) {
      if (initRes.status === 409 && initData.duplicate) {
        throw new DuplicateDocumentError(
          initData.error || "This exact PDF is already uploaded for this bank.",
          initData.existingDocument
        );
      }
      throw new Error(initData.error || "Failed to initialize document.");
    }
    createdDocId = initData.document.id as string;

    onProgress({
      stage: `Uploading PDF (${formatBytes(file.size)}) to private storage...`,
      percent: 12,
      pagesDone: 0,
      totalPages,
      ocrPages: 0,
      chunksCreated: 0,
    });

    const safeFilename = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const blobPathname = `botbuddy/${userId}/${bankId}/${createdDocId}-${safeFilename}`;

    const uploadedBlob = await upload(blobPathname, file, {
      access: "private",
      handleUploadUrl: "/api/documents/blob-upload",
      multipart: file.size > 4 * 1024 * 1024,
      contentType: "application/pdf",
      clientPayload: JSON.stringify({ bankId, documentId: createdDocId }),
      onUploadProgress: (evt) => {
        const pct = Math.min(35, 12 + Math.round((evt.percentage / 100) * 23));
        onProgress({
          stage: `Uploading PDF: ${Math.round(evt.percentage)}% (${formatBytes(evt.loaded)} / ${formatBytes(evt.total)})`,
          percent: pct,
          pagesDone: 0,
          totalPages,
          ocrPages: 0,
          chunksCreated: 0,
        });
      },
    });

    await fetch(`/api/documents/${createdDocId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storageKey: uploadedBlob.url }),
    });

    // Batch 4 pages per POST so compressed thumbnails + HD previews stay comfortably under 4.5 MB
    const BATCH_SIZE = 4;
    const enableAutoVision = params.enableAutoVision !== false;
    let carrySection: string | null = null;
    // Cap auto-Vision pages per upload to respect Gemini free-tier RPM/RPD cleanly;
    // users can run on-demand Vision AI on any extra page directly in the PDF viewer or chat!
    let autoVisionBudget = enableAutoVision
      ? params.category === "boq"
        ? 25
        : 12
      : 0;
    let totalOcr = 0;
    let totalChunks = 0;
    let totalBoqItems = 0;

    for (let start = 1; start <= totalPages; start += BATCH_SIZE) {
      const end = Math.min(totalPages, start + BATCH_SIZE - 1);
      const batchPages = [];

      for (let pg = start; pg <= end; pg++) {
        onProgress({
          stage: `Reading page ${pg} of ${totalPages}${carrySection ? ` · ${carrySection}` : ""}...`,
          percent: 35 + Math.round(((pg - 1) / totalPages) * 60),
          pagesDone: pg - 1,
          totalPages,
          ocrPages: totalOcr,
          chunksCreated: totalChunks,
        });

        const extracted = await extractSinglePdfPage({
          pdfDoc,
          pageNumber: pg,
          carrySection,
          enableAutoVisionRender: enableAutoVision,
          maxAutoVisionRemaining: autoVisionBudget,
        });
        carrySection = extracted.nextSection;
        if (extracted.usedVisionRender) autoVisionBudget -= 1;
        batchPages.push(extracted.payload);
      }

      const hasVisionInBatch = batchPages.some((bp) => bp.forceVision);
      onProgress({
        stage: hasVisionInBatch
          ? `Running Gemini Vision OCR & embeddings for pages ${start}-${end} of ${totalPages}...`
          : `Indexing pages ${start}-${end} of ${totalPages} with Gemini embeddings...`,
        percent: 35 + Math.round((end / totalPages) * 60),
        pagesDone: start - 1,
        totalPages,
        ocrPages: totalOcr,
        chunksCreated: totalChunks,
      });

      // Handle Gemini free-tier 429 rate limits gracefully with retry countdown
      let batchData: {
        ocrPagesCount?: number;
        chunkCount?: number;
        boqItemCount?: number;
        error?: string;
        retryAfterSeconds?: number;
      } = {};
      let batchOk = false;

      for (let attempt = 0; attempt < 3; attempt++) {
        const batchRes = await fetch(`/api/documents/${createdDocId}/process-batch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pages: batchPages,
            totalPages,
            isFinalBatch: end >= totalPages,
          }),
        });
        batchData = await batchRes.json();

        if (batchRes.ok) {
          batchOk = true;
          break;
        }

        if (batchRes.status === 429 && attempt < 2) {
          const waitSec = Math.min(35, Math.max(8, batchData.retryAfterSeconds || 15));
          onProgress({
            stage: `Gemini free-tier rate limit — pausing ${waitSec}s before retrying pages ${start}-${end}...`,
            percent: 35 + Math.round(((start - 1) / totalPages) * 60),
            pagesDone: start - 1,
            totalPages,
            ocrPages: totalOcr,
            chunksCreated: totalChunks,
          });
          await new Promise((r) => setTimeout(r, waitSec * 1000));
          continue;
        }

        throw new Error(batchData.error || `Failed indexing pages ${start}-${end}.`);
      }

      if (!batchOk) {
        throw new Error(batchData.error || `Failed indexing pages ${start}-${end}.`);
      }

      totalOcr = batchData.ocrPagesCount ?? totalOcr;
      totalChunks = batchData.chunkCount ?? totalChunks;
      totalBoqItems = batchData.boqItemCount ?? totalBoqItems;

      onProgress({
        stage: `Indexed ${end} / ${totalPages} pages (${totalOcr} Vision/OCR, ${totalChunks} chunks${totalBoqItems > 0 ? `, ${totalBoqItems} BOQ items` : ""})`,
        percent: 35 + Math.round((end / totalPages) * 63),
        pagesDone: end,
        totalPages,
        ocrPages: totalOcr,
        chunksCreated: totalChunks,
        boqItemCount: totalBoqItems,
      });
    }

    onProgress({
      stage: "Indexed & Ready",
      percent: 100,
      pagesDone: totalPages,
      totalPages,
      ocrPages: totalOcr,
      chunksCreated: totalChunks,
      boqItemCount: totalBoqItems,
    });

    return {
      documentId: createdDocId,
      title: docTitle,
      totalPages,
      ocrPages: totalOcr,
      chunksCreated: totalChunks,
      boqItemCount: totalBoqItems,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Upload failed.";
    if (createdDocId) {
      await fetch(`/api/documents/${createdDocId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "failed", errorMessage: message }),
      }).catch(() => {});
    }
    throw err;
  } finally {
    if (pdfDoc) pdfDoc.destroy?.();
  }
}
