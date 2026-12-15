"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Crop,
  ExternalLink,
  FileText,
  Loader2,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { Citation, VisualRegion } from "@/types/botbuddy";

interface PageImageLightboxProps {
  citation: Citation;
  onClose: () => void;
  onOpenOriginalPdf: () => void;
}

export function PageImageLightbox({
  citation,
  onClose,
  onOpenOriginalPdf,
}: PageImageLightboxProps) {
  const fullUrl =
    citation.previewUrl ||
    `/api/documents/${citation.documentId}/pages/${citation.pageNumber}/image?variant=full`;

  const [zoom, setZoom] = useState(1);
  const [activeRegion, setActiveRegion] = useState<VisualRegion | null>(null);
  const [loading, setLoading] = useState(true);
  const [imgError, setImgError] = useState(false);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const regions: VisualRegion[] =
    citation.visualRegions && citation.visualRegions.length > 0
      ? citation.visualRegions
      : [
          { label: "Top-Left", x: 0, y: 0, w: 55, h: 55 },
          { label: "Top-Right", x: 45, y: 0, w: 55, h: 55 },
          { label: "Bottom-Left", x: 0, y: 45, w: 55, h: 55 },
          { label: "Bottom-Right", x: 45, y: 45, w: 55, h: 55 },
        ];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(3.5, Number((z + 0.25).toFixed(2))));
      }
      if (e.key === "-") {
        setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Draw crisp real-pixel crop onto canvas when a region crop is selected
  useEffect(() => {
    if (!activeRegion || !loadedImg || !cropCanvasRef.current) return;
    const canvas = cropCanvasRef.current;
    const sx = Math.round((activeRegion.x / 100) * loadedImg.naturalWidth);
    const sy = Math.round((activeRegion.y / 100) * loadedImg.naturalHeight);
    const sw = Math.max(
      1,
      Math.round((activeRegion.w / 100) * loadedImg.naturalWidth)
    );
    const sh = Math.max(
      1,
      Math.round((activeRegion.h / 100) * loadedImg.naturalHeight)
    );
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, sw, sh);
    ctx.drawImage(loadedImg, sx, sy, sw, sh, 0, 0, sw, sh);
  }, [activeRegion, loadedImg]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-6xl h-[94vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header Bar */}
        <div className="px-3.5 sm:px-5 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-teal-500/15 text-teal-600 dark:text-teal-300 border border-teal-500/30">
                {citation.bankName}
              </span>
              <h3 className="font-bold text-sm truncate">
                {citation.documentTitle}
              </h3>
              <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300">
                PDF Page {citation.pageNumber}
                {citation.pageLabel ? ` · ${citation.pageLabel}` : ""}
              </span>
            </div>
            {citation.sectionTitle && (
              <p className="text-xs text-[var(--text-secondary)] truncate mt-0.5">
                {citation.sectionTitle} · {citation.edition}
              </p>
            )}
          </div>

          {/* Zoom & Actions */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() =>
                setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))
              }
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 cursor-pointer"
              title="Zoom Out"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <span className="text-xs font-mono w-12 text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() =>
                setZoom((z) => Math.min(3.5, Number((z + 0.25).toFixed(2))))
              }
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 cursor-pointer"
              title="Zoom In"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setActiveRegion(null);
              }}
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 cursor-pointer"
              title="Reset View"
            >
              <RotateCcw className="h-4 w-4" />
            </button>

            <a
              href={fullUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-xs font-semibold inline-flex items-center gap-1"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Full Image</span>
            </a>

            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenOriginalPdf();
              }}
              className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Open PDF p.{citation.pageNumber}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-red-500/15 hover:text-red-500 cursor-pointer"
              title="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Region Crop Presets Toolbar */}
        <div className="px-3.5 sm:px-5 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center gap-1.5 overflow-x-auto">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1 shrink-0 mr-1">
            <Crop className="h-3.5 w-3.5 text-teal-500" />
            Region Focus:
          </span>
          <button
            type="button"
            onClick={() => {
              setActiveRegion(null);
              setZoom(1);
            }}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap transition cursor-pointer ${
              !activeRegion
                ? "bg-teal-600 text-white"
                : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Maximize2 className="h-3 w-3 inline mr-1" />
            Full Page
          </button>
          {regions.map((reg) => {
            const isSelected = activeRegion?.label === reg.label;
            return (
              <button
                key={reg.label}
                type="button"
                onClick={() => {
                  setActiveRegion(reg);
                  setZoom(1);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap transition cursor-pointer ${
                  isSelected
                    ? "bg-teal-600 text-white"
                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {reg.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable Zoomable Viewport */}
        <div className="flex-1 min-h-0 overflow-auto bg-slate-950/95 flex items-start justify-center p-3 sm:p-6">
          {loading && !imgError && (
            <div className="my-auto flex flex-col items-center gap-2 text-slate-300">
              <Loader2 className="h-7 w-7 animate-spin text-teal-400" />
              <span className="text-xs">
                Loading high-resolution PDF page {citation.pageNumber}...
              </span>
            </div>
          )}

          {imgError && (
            <div className="my-auto max-w-md rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-center text-sm text-amber-200 space-y-3">
              <p>High-resolution preview is not available for this page.</p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenOriginalPdf();
                }}
                className="px-4 py-2 rounded-xl bg-teal-600 text-white text-xs font-semibold cursor-pointer"
              >
                Open Original PDF at Page {citation.pageNumber}
              </button>
            </div>
          )}

          {/* Hidden/visible backing image for full display + pixel-accurate region crop */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={fullUrl}
            alt={`${citation.documentTitle} — PDF Page ${citation.pageNumber}`}
            onLoad={(e) => {
              setLoadedImg(e.currentTarget);
              setLoading(false);
            }}
            onError={() => {
              setLoading(false);
              setImgError(true);
            }}
            style={{
              width: `${Math.round(zoom * 100)}%`,
              maxWidth: zoom <= 1 ? "100%" : "none",
            }}
            className={`rounded-lg shadow-2xl bg-white transition-all duration-150 ${
              loading || imgError || activeRegion ? "hidden" : "block"
            }`}
          />

          {activeRegion && !loading && !imgError && (
            <div className="inline-block rounded-lg shadow-2xl bg-white overflow-hidden">
              <canvas
                ref={cropCanvasRef}
                style={{
                  width: `${Math.round(zoom * 100)}%`,
                  maxWidth: zoom <= 1 ? "920px" : "none",
                  height: "auto",
                }}
                className="block"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
