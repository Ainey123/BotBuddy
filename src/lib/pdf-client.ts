"use client";

import { analyzePageCharacteristics } from "@/lib/pdf-heuristics";
import type { VisualRegion } from "@/types/botbuddy";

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
  thumbnailDataUrl: string | null;
  previewDataUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  visualRegions: VisualRegion[];
  forceVision: boolean;
}

function encodeCanvasCompact(canvas: HTMLCanvasElement, quality: number): string {
  // Prefer WebP when supported by browser for 35% smaller thumbnails; fallback to JPEG
  try {
    const webp = canvas.toDataURL("image/webp", quality);
    if (webp.startsWith("data:image/webp")) return webp;
  } catch {
    // Fallback to JPEG
  }
  return canvas.toDataURL("image/jpeg", quality);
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
 * Renders a PDF page ONCE to produce BOTH:
 * 1) High-resolution preview (for architectural drawings, material boards, tables & lightbox zoom)
 * 2) Compressed thumbnail (for instant lazy-loaded inline chat display)
 */
export async function renderPdfPageThumbAndPreview(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdfDoc: any,
  pageNumber: number,
  highRes: boolean
): Promise<{
  thumbnailDataUrl: string;
  previewDataUrl: string;
  width: number;
  height: number;
}> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const maxDim = highRes ? 1480 : 1120;
  const scale = Math.min(
    2.0,
    Math.max(0.85, maxDim / Math.max(baseViewport.width, baseViewport.height))
  );
  const viewport = page.getViewport({ scale });

  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = Math.ceil(viewport.width);
  fullCanvas.height = Math.ceil(viewport.height);
  const fullCtx = fullCanvas.getContext("2d");
  if (!fullCtx) {
    page.cleanup?.();
    throw new Error("Canvas 2D context unavailable.");
  }

  fullCtx.fillStyle = "#ffffff";
  fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
  await page.render({ canvasContext: fullCtx, viewport }).promise;
  page.cleanup?.();

  const width = fullCanvas.width;
  const height = fullCanvas.height;
  const previewDataUrl = fullCanvas.toDataURL("image/jpeg", highRes ? 0.82 : 0.76);

  // Downscale cleanly to fast compressed thumbnail (~480px max dimension)
  const thumbRatio = Math.min(1, 480 / Math.max(width, height));
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = Math.max(1, Math.round(width * thumbRatio));
  thumbCanvas.height = Math.max(1, Math.round(height * thumbRatio));
  const thumbCtx = thumbCanvas.getContext("2d");
  let thumbnailDataUrl = previewDataUrl;
  if (thumbCtx) {
    thumbCtx.fillStyle = "#ffffff";
    thumbCtx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
    thumbCtx.drawImage(fullCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
    thumbnailDataUrl = encodeCanvasCompact(thumbCanvas, 0.72);
  }

  fullCanvas.width = 0;
  fullCanvas.height = 0;
  thumbCanvas.width = 0;
  thumbCanvas.height = 0;

  return { thumbnailDataUrl, previewDataUrl, width, height };
}

/**
 * Extracts text with layout preservation, detects visual/drawing/garbled sheets,
 * and generates both thumbnail & HD preview images for every PDF page.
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

  const canRunVision =
    params.enableAutoVisionRender !== false &&
    (params.maxAutoVisionRemaining ?? 999) > 0 &&
    analysis.needsAutoVisionOcr;

  // Always generate a real thumbnail + preview image for EVERY PDF page during ingestion
  let thumbnailDataUrl: string | null = null;
  let previewDataUrl: string | null = null;
  let imageWidth: number | null = null;
  let imageHeight: number | null = null;

  try {
    const rendered = await renderPdfPageThumbAndPreview(
      params.pdfDoc,
      params.pageNumber,
      analysis.hasVisualContent || canRunVision
    );
    thumbnailDataUrl = rendered.thumbnailDataUrl;
    previewDataUrl = rendered.previewDataUrl;
    imageWidth = rendered.width;
    imageHeight = rendered.height;
  } catch {
    thumbnailDataUrl = null;
    previewDataUrl = null;
  }

  return {
    payload: {
      pageNumber: params.pageNumber,
      rawText,
      hasEmbeddedImages,
      sectionTitle: nextSection,
      pageLabel: analysis.detectedPageLabel,
      // Reuse the rendered HD preview image directly for Vision OCR (zero double-rendering!)
      imageDataUrl: canRunVision ? previewDataUrl : null,
      thumbnailDataUrl,
      previewDataUrl,
      imageWidth,
      imageHeight,
      visualRegions: analysis.visualRegions,
      forceVision: Boolean(canRunVision && previewDataUrl),
    },
    nextSection,
    usedVisionRender: Boolean(canRunVision && previewDataUrl),
  };
}
