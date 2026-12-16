"use client";

import React, { useEffect, useState } from "react";
import {
  Calendar,
  Eye,
  FileText,
  Hash,
  Layers,
  Loader2,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import { formatBytes } from "@/lib/upload-pdf-client";
import {
  DOCUMENT_CATEGORIES,
  type BoqItemRecord,
  type DocumentCategory,
  type Language,
} from "@/types/botbuddy";

interface DocumentDetailsModalProps {
  documentId: string;
  language: Language;
  onClose: () => void;
  onOpenViewer: (doc: {
    id: string;
    title: string;
    bankName?: string;
    page?: number;
  }) => void;
}

interface DetailsPayload {
  document: {
    id: string;
    bankName: string;
    title: string;
    originalFilename: string;
    documentFamily: string;
    edition: string;
    versionNumber: number;
    publicationDate: string | null;
    lifecycleStatus: string;
    category: DocumentCategory;
    documentType: string;
    fileHash: string;
    fileSizeBytes: number;
    hasStoredFile: boolean;
    pageCount: number;
    processedPages: number;
    ocrPagesCount: number;
    visualPagesCount: number;
    chunkCount: number;
    boqItemCount: number;
    status: string;
    errorMessage: string | null;
    createdAt: string;
    updatedAt: string;
  };
  sections: Array<{ title: string; firstPage: number; pageCount: number }>;
  boqItems: BoqItemRecord[];
  recentJobs: Array<{
    id: string;
    status: string;
    totalPages: number;
    processedPages: number;
    updatedAt: string;
  }>;
}

function getCategoryLabel(cat: DocumentCategory, lang: Language): string {
  const found = DOCUMENT_CATEGORIES.find((c) => c.value === cat);
  if (!found) return cat;
  return lang === "ur" ? found.labelUr : found.labelEn;
}

function formatNum(val: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function DocumentDetailsModal({
  documentId,
  language,
  onClose,
  onOpenViewer,
}: DocumentDetailsModalProps) {
  const [data, setData] = useState<DetailsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/documents/${documentId}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed to load document details.");
        if (active) setData(json as DetailsPayload);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Unable to load details.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [documentId]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[90vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 sm:px-6 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText className="h-5 w-5 text-teal-500 shrink-0" />
            <h3 className="font-bold text-sm sm:text-base truncate">
              {data?.document.title || "Document Details"}
            </h3>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {data?.document && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenViewer({
                    id: data.document.id,
                    title: data.document.title,
                    bankName: data.document.bankName,
                    page: 1,
                  });
                }}
                className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5" />
                View PDF
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:text-red-500 cursor-pointer"
              aria-label="Close details"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-5 text-xs">
          {loading && (
            <div className="py-12 flex items-center justify-center gap-2 text-[var(--text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin text-teal-500" />
              Loading document metadata & extracted BOQ rows...
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-red-500 dark:text-red-300">
              {error}
            </div>
          )}

          {data?.document && (
            <>
              {/* Metadata Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-3">
                  <div className="text-[10px] uppercase tracking-wide text-[var(--text-secondary)]">
                    Bank & Category
                  </div>
                  <div className="font-bold text-sm mt-1">{data.document.bankName}</div>
                  <div className="text-[11px] text-teal-600 dark:text-teal-300 mt-0.5">
                    {getCategoryLabel(data.document.category, language)}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-3">
                  <div className="text-[10px] uppercase tracking-wide text-[var(--text-secondary)]">
                    Edition / Version
                  </div>
                  <div className="font-bold text-sm mt-1">
                    v{data.document.versionNumber} · {data.document.edition}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-0.5 truncate">
                    Family: {data.document.documentFamily} ({data.document.lifecycleStatus.toUpperCase()})
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-3">
                  <div className="text-[10px] uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1">
                    <Calendar className="h-3 w-3" />
                    Dates & Size
                  </div>
                  <div className="font-semibold text-xs mt-1">
                    Uploaded: {new Date(data.document.createdAt).toLocaleString()}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                    {data.document.publicationDate
                      ? `Published: ${data.document.publicationDate} · `
                      : ""}
                    {formatBytes(data.document.fileSizeBytes)}
                  </div>
                </div>
              </div>

              {/* Index Counts */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">Pages Indexed</div>
                  <div className="font-mono font-bold text-base mt-0.5">
                    {data.document.processedPages} / {data.document.pageCount}
                  </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2.5">
                  <div className="text-[10px] text-[var(--text-secondary)] flex items-center gap-1">
                    <Layers className="h-3 w-3" /> Chunks / Vectors
                  </div>
                  <div className="font-mono font-bold text-base mt-0.5">
                    {data.document.chunkCount}
                  </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2.5">
                  <div className="text-[10px] text-[var(--text-secondary)] flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-teal-500" /> Vision / OCR Pages
                  </div>
                  <div className="font-mono font-bold text-base mt-0.5">
                    {data.document.ocrPagesCount}
                  </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2.5">
                  <div className="text-[10px] text-[var(--text-secondary)] flex items-center gap-1">
                    <Table2 className="h-3 w-3 text-amber-500" /> Extracted BOQ Items
                  </div>
                  <div className="font-mono font-bold text-base mt-0.5">
                    {data.document.boqItemCount}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)] bg-[var(--bg-elevated)]/40 rounded-xl px-3 py-2 border border-[var(--border-subtle)]">
                <span>
                  Original File: <strong className="text-[var(--text-primary)]">{data.document.originalFilename}</strong>
                </span>
                <span className="inline-flex items-center gap-1 font-mono">
                  <Hash className="h-3 w-3" />
                  SHA-256: {data.document.fileHash.slice(0, 16)}…
                </span>
                <span>
                  Private Storage: {data.document.hasStoredFile ? "Secured (Vercel Blob)" : "None"}
                </span>
              </div>

              {data.document.errorMessage && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-red-500 dark:text-red-300">
                  Last error: {data.document.errorMessage}
                </div>
              )}

              {/* Extracted BOQ Table Preview */}
              {data.boqItems.length > 0 && (
                <div className="space-y-2">
                  <div className="font-semibold text-xs flex items-center gap-1.5">
                    <Table2 className="h-4 w-4 text-amber-500" />
                    Extracted BOQ Table (showing {data.boqItems.length} of {data.document.boqItemCount} rows)
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-2.5 py-2 font-semibold">Item #</th>
                          <th className="px-2.5 py-2 font-semibold">Description</th>
                          <th className="px-2.5 py-2 font-semibold">Unit</th>
                          <th className="px-2.5 py-2 font-semibold text-right">Qty</th>
                          <th className="px-2.5 py-2 font-semibold text-right">Rate</th>
                          <th className="px-2.5 py-2 font-semibold text-right">Total</th>
                          <th className="px-2.5 py-2 font-semibold text-center">Page</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {data.boqItems.map((row) => (
                          <tr key={row.id || `${row.pageNumber}-${row.rowIndex}`}>
                            <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">
                              {row.itemNo || "—"}
                            </td>
                            <td className="px-2.5 py-1.5 min-w-[200px]">{row.description}</td>
                            <td className="px-2.5 py-1.5 whitespace-nowrap">{row.unit || "—"}</td>
                            <td className="px-2.5 py-1.5 font-mono text-right whitespace-nowrap">
                              {formatNum(row.quantity)}
                            </td>
                            <td className="px-2.5 py-1.5 font-mono text-right whitespace-nowrap">
                              {formatNum(row.rate)}
                            </td>
                            <td className="px-2.5 py-1.5 font-mono text-right whitespace-nowrap font-semibold">
                              {formatNum(row.total)}
                            </td>
                            <td className="px-2.5 py-1.5 text-center font-mono">
                              <button
                                type="button"
                                onClick={() => {
                                  onClose();
                                  onOpenViewer({
                                    id: data.document.id,
                                    title: data.document.title,
                                    bankName: data.document.bankName,
                                    page: row.pageNumber,
                                  });
                                }}
                                className="text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                              >
                                p.{row.pageNumber}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Detected Sections */}
              {data.sections.length > 0 && (
                <div className="space-y-2">
                  <div className="font-semibold text-xs">
                    Detected Sections ({data.sections.length})
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-52 overflow-y-auto pr-1">
                    {data.sections.map((sec) => (
                      <button
                        key={`${sec.title}-${sec.firstPage}`}
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenViewer({
                            id: data.document.id,
                            title: data.document.title,
                            bankName: data.document.bankName,
                            page: sec.firstPage,
                          });
                        }}
                        className="flex items-center justify-between gap-2 text-left rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 hover:border-teal-500/50 px-3 py-1.5 cursor-pointer transition"
                      >
                        <span className="truncate font-medium">{sec.title}</span>
                        <span className="font-mono text-[10px] text-amber-600 dark:text-amber-300 shrink-0">
                          p.{sec.firstPage} ({sec.pageCount}p)
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
