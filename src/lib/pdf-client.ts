"use client";

import { analyzePageCharacteristics } from "@/lib/pdf-heuristics";

type PdfJsModule = typeof import("pdfjs-dist");
let pdfjsPromise: Promise<PdfJsModule> | null = null;

export async function getPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist").then((mod) => {
      if (typeof window !== "undefined") {
        mod.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      }
      return mod;
    });
  }
  return pdfjsPromise;
}

export async function computeFileSha256(file: File): Promise<string> {
  // For huge files (>120 MB) on mobile browsers, hash head + middle + tail + size
  // to stay fast & memory-safe while remaining collision-resistant; for <=120 MB hash full file!
  if (file.size <= 120 * 1024 * 1024) {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  const chunkLen = 4 * 1024 * 1024;
  const head = await file.slice(0, chunkLen).arrayBuffer();
  const midStart = Math.max(0, Math.floor(file.size / 2) - chunkLen / 2);
  const mid = await file.slice(midStart, midStart + chunkLen).arrayBuffer();
  const tail = await file.slice(Math.max(0, file.size - chunkLen)).arrayBuffer();
  const meta = new TextEncoder().encode(`|size:${file.size}|name:${file.name}|`);

  const combined = new Uint8Array(
    head.byteLength + mid.byteLength + tail.byteLength + meta.byteLength
  );
  let offset = 0;
  for (const part of [
    new Uint8Array(head),
    new Uint8Array(mid),
    new Uint8Array(tail),
    meta,
  ]) {
    combined.set(part, offset);
    offset += part.byteLength;
  }
  const digest = await crypto.subtle.digest("SHA-256", combined.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface ExtractedPdfPagePayload {
  pageNumber: number;
  rawText: string;
  hasEmbeddedImages: boolean;
  sectionTitle: string | null;
  pageLabel: string | null;
  imageDataUrl: string | null;
  forceVision: boolean;
}

/**
 * Renders a single pdfjs page to a crisp JPEG data URL suitable for Gemini Vision OCR.
 */
export async function renderPdfPageToDataUrl(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdfDoc: any,
  pageNumber: number,
  maxDimension = 1600,
  quality = 0.84
): Promise<string> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(
    2.2,
    Math.max(1.0, maxDimension / Math.max(baseViewport.width, baseViewport.height))
  );
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    page.cleanup?.();
    throw new Error("Canvas 2D context unavailable.");
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  page.cleanup?.();
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

/**
 * Extracts text with layout preservation (reconstructing line breaks & tables using Y coordinates)
 * and checks operator lists to detect embedded raster images / scanned drawings.
 */
export async function extractSinglePdfPage(params: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdfDoc: any;
  pageNumber: number;
  carrySection: string | null;
  enableAutoVisionRender?: boolean;
  maxAutoVisionRemaining?: number;
}): Promise<{
  payload: ExtractedPdfPagePayload;
  nextSection: string | null;
  usedVisionRender: boolean;
}> {
  const pdfjs = await getPdfJs();
  const page = await params.pdfDoc.getPage(params.pageNumber);
  const textContent = await page.getTextContent();

  // Reconstruct lines using vertical Y positions so tables & columns stay structured
  const items = (textContent.items as Array<{ str?: string; transform?: number[] }>).filter(
    (it) => typeof it.str === "string" && it.str.length > 0
  );

  const lines: string[] = [];
  let currentLine = "";
  let lastY: number | null = null;

  for (const item of items) {
    const text = item.str || "";
    const y = item.transform ? Math.round(item.transform[5]) : null;
    if (lastY !== null && y !== null && Math.abs(y - lastY) > 5) {
      if (currentLine.trim()) lines.push(currentLine.trim());
      currentLine = text;
    } else {
      currentLine = currentLine ? `${currentLine} ${text}` : text;
    }
    if (y !== null) lastY = y;
  }
  if (currentLine.trim()) lines.push(currentLine.trim());
  const rawText = lines.join("\n").replace(/[ \t]{2,}/g, " ");

  // Detect embedded images via operator list
  let hasEmbeddedImages = false;
  try {
    const ops = await page.getOperatorList();
    const OPS = pdfjs.OPS;
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageMaskXObject
      ) {
        hasEmbeddedImages = true;
        break;
      }
    }
  } catch {
    hasEmbeddedImages = rawText.trim().length < 60;
  }

  page.cleanup?.();

  const analysis = analyzePageCharacteristics(rawText, params.pageNumber, hasEmbeddedImages);
  const nextSection = analysis.detectedSection || params.carrySection;

  let imageDataUrl: string | null = null;
  let usedVisionRender = false;

  const canRenderVision =
    params.enableAutoVisionRender !== false &&
    (params.maxAutoVisionRemaining ?? 999) > 0 &&
    analysis.needsAutoVisionOcr;

  if (canRenderVision) {
    try {
      imageDataUrl = await renderPdfPageToDataUrl(params.pdfDoc, params.pageNumber, 1550, 0.84);
      usedVisionRender = true;
    } catch {
      imageDataUrl = null;
    }
  }

  return {
    payload: {
      pageNumber: params.pageNumber,
      rawText,
      hasEmbeddedImages,
      sectionTitle: nextSection,
      pageLabel: analysis.detectedPageLabel,
      imageDataUrl,
      forceVision: usedVisionRender,
    },
    nextSection,
    usedVisionRender,
  };
}
