"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Hash,
  Layers,
  Loader2,
  Search,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import { formatBytes } from "@/lib/upload-pdf-client";
import {
  DOCUMENT_CATEGORIES,
  type BoqItemRecord,
  type DocumentCategory,
  type DocumentSourceFormat,
  type Language,
  type WorksheetRecord,
} from "@/types/botbuddy";

interface DocumentDetailsModalProps {
  documentId: string;
  initialSheet?: number | null;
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
    branchName?: string | null;
    branchCode?: string | null;
    sourceFormat?: DocumentSourceFormat;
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
    worksheetCount?: number;
    status: string;
    errorMessage: string | null;
    createdAt: string;
    updatedAt: string;
  };
  sections: Array<{ title: string; firstPage: number; pageCount: number }>;
  worksheets?: WorksheetRecord[];
  boqItems: BoqItemRecord[];
}

function getCategoryLabel(cat: DocumentCategory, lang: Language): string {
  const found = DOCUMENT_CATEGORIES.find((c) => c.value === cat);
  if (!found) return cat;
  return lang === "ur" ? found.labelUr : found.labelEn;
}

function formatNum(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function DocumentDetailsModal({
  documentId,
  initialSheet,
  language,
  onClose,
  onOpenViewer,
}: DocumentDetailsModalProps) {
  const [data, setData] = useState<DetailsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeSheet, setActiveSheet] = useState<number | null>(initialSheet ?? null);
  const [rowFilter, setRowFilter] = useState("");

  useEffect(() => {
    let active = true;
    const qs = activeSheet !== null ? `?sheet=${activeSheet}` : "";
    fetch(`/api/documents/${documentId}${qs}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed to load document details.");
        if (active) {
          const payload = json as DetailsPayload;
          setData(payload);
        }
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
  }, [documentId, activeSheet]);

  const worksheets = useMemo(() => data?.worksheets || [], [data]);
  const isExcel =
    data?.document.sourceFormat === "xls" ||
    data?.document.sourceFormat === "xlsx" ||
    worksheets.length > 0;

  const activeWorksheetObj = useMemo(() => {
    if (worksheets.length === 0) return null;
    if (activeSheet !== null) {
      return worksheets.find((w) => w.sheetIndex === activeSheet) || null;
    }
    return null;
  }, [worksheets, activeSheet]);

  const filteredBoqRows = useMemo(() => {
    const rows = data?.boqItems || [];
    const q = rowFilter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      [r.itemNo || "", r.description, r.sectionHeading || "", r.unit || "", r.worksheetName || ""]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [data, rowFilter]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[92vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 sm:px-6 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {isExcel ? (
              <FileSpreadsheet className="h-5 w-5 text-emerald-500 shrink-0" />
            ) : (
              <FileText className="h-5 w-5 text-teal-500 shrink-0" />
            )}
            <h3 className="font-bold text-sm sm:text-base truncate">
              {data?.document.title || "Document Details"}
            </h3>
            {isExcel && data?.document.sourceFormat && (
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[10px] font-bold uppercase shrink-0">
                {data.document.sourceFormat}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {data?.document && isExcel && data.document.hasStoredFile && (
              <a
                href={`/api/documents/${data.document.id}/file?download=1`}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5" />
                Download Excel
              </a>
            )}
            {data?.document && !isExcel && (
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
          {loading && !data && (
            <div className="py-12 flex items-center justify-center gap-2 text-[var(--text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin text-teal-500" />
              Loading document metadata & structured tables...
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
                    Bank, Branch & Category
                  </div>
                  <div className="font-bold text-sm mt-1">
                    {data.document.bankName}
                    {data.document.branchName
                      ? ` · ${data.document.branchName} (${data.document.branchCode})`
                      : " · Shared Library"}
                  </div>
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
                  <div className="text-[10px] text-[var(--text-secondary)]">
                    {isExcel ? "Worksheets" : "Pages Indexed"}
                  </div>
                  <div className="font-mono font-bold text-base mt-0.5">
                    {isExcel
                      ? worksheets.length || data.document.pageCount
                      : `${data.document.processedPages} / ${data.document.pageCount}`}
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
                    <Sparkles className="h-3 w-3 text-teal-500" />{" "}
                    {isExcel ? "Source Format" : "Vision / OCR Pages"}
                  </div>
                  <div className="font-mono font-bold text-base mt-0.5 uppercase">
                    {isExcel ? data.document.sourceFormat || "XLS" : data.document.ocrPagesCount}
                  </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2.5">
                  <div className="text-[10px] text-[var(--text-secondary)] flex items-center gap-1">
                    <Table2 className="h-3 w-3 text-amber-500" /> Structured BOQ Rows
                  </div>
                  <div className="font-mono font-bold text-base mt-0.5">
                    {data.document.boqItemCount}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)] bg-[var(--bg-elevated)]/40 rounded-xl px-3 py-2 border border-[var(--border-subtle)]">
                <span>
                  Original File:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {data.document.originalFilename}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1 font-mono">
                  <Hash className="h-3 w-3" />
                  SHA-256: {data.document.fileHash.slice(0, 16)}…
                </span>
                <span>
                  Private Storage:{" "}
                  {data.document.hasStoredFile ? "Secured (Vercel Blob)" : "None"}
                </span>
              </div>

              {/* Interactive Excel Worksheet Tabs */}
              {worksheets.length > 0 && (
                <div className="space-y-2.5">
                  <div className="font-semibold text-xs flex items-center gap-1.5">
                    <FileSpreadsheet className="h-4 w-4 text-emerald-500" />
                    Excel Worksheets ({worksheets.length}) — click a sheet tab to inspect
                  </div>
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                    <button
                      type="button"
                      onClick={() => {
                        setLoading(true);
                        setActiveSheet(null);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold border whitespace-nowrap cursor-pointer ${
                        activeSheet === null
                          ? "bg-emerald-600 text-white border-emerald-600"
                          : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      All Sheets ({data.document.boqItemCount})
                    </button>
                    {worksheets.map((ws) => (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => {
                          setLoading(true);
                          setActiveSheet(ws.sheetIndex);
                        }}
                        className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold border whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
                          activeSheet === ws.sheetIndex
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <span>
                          {ws.sheetIndex}. {ws.sheetName}
                        </span>
                        <span className="text-[9px] opacity-80 uppercase font-mono">
                          {ws.sheetType}
                        </span>
                      </button>
                    ))}
                  </div>

                  {activeWorksheetObj && activeWorksheetObj.hasEmbeddedImages && (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300 flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>
                        {activeWorksheetObj.ocrNotes ||
                          "This worksheet contains embedded images; inspect the original Excel file to verify any graphic-only content."}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Extracted BOQ / Worksheet Table */}
              {data.boqItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-xs flex items-center gap-1.5">
                      <Table2 className="h-4 w-4 text-amber-500" />
                      {activeWorksheetObj
                        ? `Worksheet: "${activeWorksheetObj.sheetName}" (${filteredBoqRows.length} rows)`
                        : `Structured BOQ Rows (showing ${filteredBoqRows.length} of ${data.document.boqItemCount})`}
                      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-500" />}
                    </div>
                    <div className="relative w-64 max-w-full">
                      <Search className="h-3.5 w-3.5 text-[var(--text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={rowFilter}
                        onChange={(e) => setRowFilter(e.target.value)}
                        placeholder="Filter rows by item, desc, unit..."
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8 pr-2.5 py-1 text-[11px] outline-none focus:border-teal-500"
                      />
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] overflow-x-auto max-h-[380px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-[var(--bg-elevated)] text-[var(--text-secondary)] sticky top-0">
                        <tr>
                          {isExcel && <th className="px-2 py-2 font-semibold">Row</th>}
                          {isExcel && activeSheet === null && (
                            <th className="px-2 py-2 font-semibold">Worksheet</th>
                          )}
                          <th className="px-2.5 py-2 font-semibold">Item #</th>
                          <th className="px-2.5 py-2 font-semibold">Description</th>
                          <th className="px-2.5 py-2 font-semibold">Unit</th>
                          <th className="px-2.5 py-2 font-semibold text-right">Qty</th>
                          <th className="px-2.5 py-2 font-semibold text-right">Rate</th>
                          <th className="px-2.5 py-2 font-semibold text-right">Total</th>
                          {!isExcel && (
                            <th className="px-2.5 py-2 font-semibold text-center">Page</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {filteredBoqRows.map((row) => {
                          const isTotal =
                            row.rowType === "grand_total" || row.rowType === "section_total";
                          return (
                            <tr
                              key={row.id || `${row.pageNumber}-${row.rowIndex}`}
                              className={
                                row.rowType === "grand_total"
                                  ? "bg-emerald-500/10 font-bold"
                                  : row.rowType === "section_total"
                                  ? "bg-amber-500/10 font-semibold"
                                  : ""
                              }
                            >
                              {isExcel && (
                                <td className="px-2 py-1.5 font-mono text-[10px] text-[var(--text-secondary)]">
                                  {row.sourceRowNumber ?? row.rowIndex + 1}
                                </td>
                              )}
                              {isExcel && activeSheet === null && (
                                <td className="px-2 py-1.5 whitespace-nowrap text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                  {row.worksheetName || `Sheet ${row.pageNumber}`}
                                </td>
                              )}
                              <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">
                                {row.itemNo || (isTotal ? "TOTAL" : "—")}
                              </td>
                              <td className="px-2.5 py-1.5 min-w-[220px]">{row.description}</td>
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
                              {!isExcel && (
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
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Detected PDF Sections */}
              {!isExcel && data.sections.length > 0 && (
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
