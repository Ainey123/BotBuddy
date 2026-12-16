"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileText,
  Loader2,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { UI_COPY } from "@/lib/i18n";
import { getPdfJs, renderPdfPageToDataUrl } from "@/lib/pdf-client";
import type { Language } from "@/types/botbuddy";

interface PdfViewerModalProps {
  documentId: string;
  documentTitle: string;
  bankName?: string;
  initialPage?: number;
  language: Language;
  onClose: () => void;
  onVisionUpdated?: () => void;
}

interface PageMeta {
  pageNumber: number;
  pageLabel: string | null;
  sectionTitle: string | null;
  extractedText: string;
  ocrText: string;
  visionSummary: string;
  extractionMethod: string;
  hasVisualContent: boolean;
}

export function PdfViewerModal({
  documentId,
  documentTitle,
  bankName,
  initialPage = 1,
  language,
  onClose,
  onVisionUpdated,
}: PdfViewerModalProps) {
  const t = UI_COPY[language].viewer;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfDocRef = useRef<any>(null);

  const [pageNumber, setPageNumber] = useState(Math.max(1, initialPage));
  const [jumpInput, setJumpInput] = useState(String(Math.max(1, initialPage)));
  const [totalPages, setTotalPages] = useState(0);
  const [zoom, setZoom] = useState(1.1);
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [renderingPage, setRenderingPage] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const [pageMeta, setPageMeta] = useState<PageMeta | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [runningVision, setRunningVision] = useState(false);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"vision" | "text">("vision");

  // Load PDF document via authenticated Range-capable endpoint
  useEffect(() => {
    let cancelled = false;

    async function loadPdf() {
      setLoadingPdf(true);
      setPdfError(null);
      try {
        const pdfjs = await getPdfJs();
        const loadingTask = pdfjs.getDocument({
          url: `/api/documents/${documentId}/file`,
          withCredentials: true,
          disableAutoFetch: true,
          disableStream: false,
          rangeChunkSize: 65536 * 4,
        });
        const doc = await loadingTask.promise;
        if (cancelled) {
          doc.destroy?.();
          return;
        }
        pdfDocRef.current = doc;
        setTotalPages(doc.numPages);
        setPageNumber((prev) => Math.min(Math.max(1, prev), doc.numPages));
      } catch (err) {
        if (!cancelled) {
          setPdfError(
            err instanceof Error
              ? err.message
              : "Could not load original PDF binary. Extracted page content is still available."
          );
        }
      } finally {
        if (!cancelled) setLoadingPdf(false);
      }
    }

    loadPdf();
    return () => {
      cancelled = true;
      if (pdfDocRef.current) {
        pdfDocRef.current.destroy?.();
        pdfDocRef.current = null;
      }
    };
  }, [documentId]);

  // Fetch stored page text + Vision OCR metadata
  const fetchPageMeta = useCallback(
    async (pg: number) => {
      setLoadingMeta(true);
      setVisionError(null);
      try {
        const res = await fetch(`/api/documents/${documentId}/pages?page=${pg}`);
        if (res.ok) {
          const data = await res.json();
          setPageMeta(data.page || null);
        }
      } catch {
        setPageMeta(null);
      } finally {
        setLoadingMeta(false);
      }
    },
    [documentId]
  );

  const goToPage = useCallback(
    (nextPage: number) => {
      const clamped =
        totalPages > 0 ? Math.min(Math.max(1, nextPage), totalPages) : Math.max(1, nextPage);
      setPageNumber(clamped);
      setJumpInput(String(clamped));
    },
    [totalPages]
  );

  // Render active page onto canvas & load page metadata
  useEffect(() => {
    let cancelled = false;
    async function render() {
      await Promise.resolve();
      if (cancelled) return;
      void fetchPageMeta(pageNumber);
      if (!pdfDocRef.current || !canvasRef.current) return;
      setRenderingPage(true);
      try {
        const page = await pdfDocRef.current.getPage(pageNumber);
        if (cancelled) return;
        const containerWidth = Math.min(window.innerWidth - 48, 860);
        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = Math.min(1.6, Math.max(0.55, containerWidth / baseViewport.width));
        const finalScale = fitScale * zoom;
        const viewport = page.getViewport({ scale: finalScale });

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.ceil(viewport.width * dpr);
        canvas.height = Math.ceil(viewport.height * dpr);
        canvas.style.width = `${Math.ceil(viewport.width)}px`;
        canvas.style.height = `${Math.ceil(viewport.height)}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, viewport.width, viewport.height);

        await page.render({ canvasContext: ctx, viewport }).promise;
        page.cleanup?.();
      } catch {
        // Ignore transient cancellation render errors
      } finally {
        if (!cancelled) setRenderingPage(false);
      }
    }

    void render();
    return () => {
      cancelled = true;
    };
  }, [pageNumber, zoom, totalPages, fetchPageMeta]);

  async function handleRunVisionOnPage() {
    if (!pdfDocRef.current) return;
    setRunningVision(true);
    setVisionError(null);
    try {
      const imageDataUrl = await renderPdfPageToDataUrl(
        pdfDocRef.current,
        pageNumber,
        1700,
        0.86
      );
      const res = await fetch(
        `/api/documents/${documentId}/pages/${pageNumber}/vision`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageDataUrl }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setVisionError(data.error || "Vision inspection failed.");
        return;
      }
      if (data.readOnly) {
        setPageMeta((prev) => ({
          pageNumber,
          pageLabel: prev?.pageLabel || null,
          sectionTitle: data.sectionTitle || prev?.sectionTitle || null,
          extractedText: prev?.extractedText || "",
          ocrText: data.extractedText || "",
          visionSummary: data.visionSummary || "",
          extractionMethod: "vision",
          hasVisualContent: true,
        }));
      } else {
        await fetchPageMeta(pageNumber);
        onVisionUpdated?.();
      }
      setActiveTab("vision");
    } catch {
      setVisionError("Unable to inspect page with Vision AI.");
    } finally {
      setRunningVision(false);
    }
  }

  function handleJumpSubmit(e: React.FormEvent) {
    e.preventDefault();
    const num = Number.parseInt(jumpInput, 10);
    if (Number.isFinite(num) && num >= 1) {
      goToPage(num);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="w-full max-w-6xl h-[94vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden">
        {/* Top Toolbar */}
        <div className="px-3 sm:px-5 py-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-elevated)]">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-teal-500 shrink-0" />
              <h3 className="font-semibold text-sm truncate">{documentTitle}</h3>
              {bankName && (
                <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-500/15 text-teal-600 dark:text-teal-300 border border-teal-500/25 shrink-0">
                  {bankName}
                </span>
              )}
            </div>
            {pageMeta?.sectionTitle && (
              <p className="text-xs text-[var(--text-secondary)] truncate mt-0.5">
                {pageMeta.sectionTitle}
                {pageMeta.pageLabel ? ` · Sheet ${pageMeta.pageLabel}` : ""}
              </p>
            )}
          </div>

          {/* Navigation & Zoom Controls */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              disabled={pageNumber <= 1}
              onClick={() => goToPage(pageNumber - 1)}
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] disabled:opacity-40 hover:bg-[var(--bg-elevated)] cursor-pointer"
              title={t.prev}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <form onSubmit={handleJumpSubmit} className="flex items-center gap-1">
              <input
                type="number"
                min={1}
                max={totalPages || 5000}
                value={jumpInput}
                onChange={(e) => setJumpInput(e.target.value)}
                aria-label={t.jumpToPage}
                className="w-14 text-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-xs font-mono"
              />
              <span className="text-xs text-[var(--text-secondary)] font-mono">
                / {totalPages || "?"}
              </span>
            </form>

            <button
              type="button"
              disabled={totalPages > 0 && pageNumber >= totalPages}
              onClick={() => goToPage(pageNumber + 1)}
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] disabled:opacity-40 hover:bg-[var(--bg-elevated)] cursor-pointer"
              title={t.next}
            >
              <ChevronRight className="h-4 w-4" />
            </button>

            <div className="hidden sm:flex items-center gap-1 ml-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
                className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                title={t.zoomOut}
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="text-xs font-mono w-11 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
                className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                title={t.zoomIn}
              >
                <ZoomIn className="h-4 w-4" />
              </button>
            </div>

            <a
              href={`/api/documents/${documentId}/file?download=1`}
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)]"
              title={t.downloadPdf}
            >
              <Download className="h-4 w-4" />
            </a>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-red-500/15 hover:text-red-500 cursor-pointer"
              title={t.close}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Main Split: PDF Canvas + Vision/Text Inspector */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Canvas Viewport */}
          <div className="flex-1 min-h-0 overflow-auto bg-slate-900/90 flex items-start justify-center p-3 sm:p-5 relative">
            {loadingPdf ? (
              <div className="flex flex-col items-center justify-center my-auto gap-3 text-slate-300">
                <Loader2 className="h-8 w-8 animate-spin text-teal-400" />
                <span className="text-sm">Streaming private PDF page {pageNumber}...</span>
              </div>
            ) : pdfError ? (
              <div className="max-w-md my-auto rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200 text-center">
                {pdfError}
              </div>
            ) : (
              <div className="relative inline-block shadow-2xl rounded-lg overflow-hidden bg-white">
                {renderingPage && (
                  <div className="absolute inset-0 bg-black/25 flex items-center justify-center z-10">
                    <Loader2 className="h-6 w-6 animate-spin text-white" />
                  </div>
                )}
                <canvas ref={canvasRef} className="block max-w-full h-auto" />
              </div>
            )}
          </div>

          {/* Right / Bottom Inspector */}
          <aside className="w-full lg:w-96 h-64 lg:h-auto border-t lg:border-t-0 lg:border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col shrink-0">
            <div className="p-3 border-b border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  PDF Page {pageNumber}
                </span>
                {pageMeta?.extractionMethod && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-500/15 text-teal-600 dark:text-teal-300">
                    {pageMeta.extractionMethod.toUpperCase()}
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={runningVision || loadingPdf || Boolean(pdfError)}
                onClick={handleRunVisionOnPage}
                className="w-full rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white text-xs font-semibold py-2 px-3 flex items-center justify-center gap-2 transition cursor-pointer"
              >
                {runningVision ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t.inspectingVision}
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" />
                    {t.inspectWithVision}
                  </>
                )}
              </button>

              {visionError && (
                <p className="text-xs text-red-500">{visionError}</p>
              )}

              <div className="flex rounded-lg bg-[var(--bg-elevated)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setActiveTab("vision")}
                  className={`flex-1 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    activeTab === "vision"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  <Sparkles className="h-3 w-3 inline mr-1" />
                  {t.visionSummary}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("text")}
                  className={`flex-1 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    activeTab === "text"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {t.extractedText}
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3.5 text-xs leading-relaxed">
              {loadingMeta ? (
                <div className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Loading page intelligence...
                </div>
              ) : activeTab === "vision" ? (
                pageMeta?.visionSummary || pageMeta?.ocrText ? (
                  <div className="space-y-3 whitespace-pre-wrap">
                    {pageMeta.visionSummary && (
                      <div className="p-2.5 rounded-xl bg-teal-500/10 border border-teal-500/20">
                        <div className="font-semibold text-teal-600 dark:text-teal-300 mb-1">
                          Visual Overview
                        </div>
                        {pageMeta.visionSummary}
                      </div>
                    )}
                    {pageMeta.ocrText && (
                      <div>
                        <div className="font-semibold text-[var(--text-secondary)] mb-1">
                          Vision / OCR Transcript
                        </div>
                        <div className="font-mono text-[11px] bg-[var(--bg-elevated)] p-2.5 rounded-xl">
                          {pageMeta.ocrText}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[var(--text-secondary)]">
                    {language === "ur"
                      ? "Is page par Vision AI abhi nahi chala. Drawings, labels aur material swatches parhne ke liye upar button dabayein."
                      : "No Vision AI transcript stored for this page yet. Click the button above to inspect architectural drawings, material boards, or scanned labels."}
                  </p>
                )
              ) : pageMeta?.extractedText ? (
                <pre className="whitespace-pre-wrap font-mono text-[11px] text-[var(--text-primary)]">
                  {pageMeta.extractedText}
                </pre>
              ) : (
                <p className="text-[var(--text-secondary)]">
                  No raw PDF text found on this page. Use Vision AI above to OCR this page.
                </p>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
