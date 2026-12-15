"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileSearch,
  FileText,
  FileUp,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { UI_COPY } from "@/lib/i18n";
import {
  formatBytes,
  inferPdfMetadata,
  uploadAndIndexPdf,
} from "@/lib/upload-pdf-client";
import type {
  BankRecord,
  DocumentRecord,
  Language,
  PageSearchResult,
  UserProfile,
} from "@/types/botbuddy";

interface DocumentsViewProps {
  user: UserProfile;
  banks: BankRecord[];
  documents: DocumentRecord[];
  language: Language;
  initialBankId?: string | null;
  onRefresh: () => Promise<void>;
  onOpenViewer: (doc: {
    id: string;
    title: string;
    bankName?: string;
    page?: number;
  }) => void;
}

interface UploadProgressState {
  active: boolean;
  stage: string;
  percent: number;
  pagesDone: number;
  totalPages: number;
  ocrPages: number;
  chunksCreated: number;
}

export function DocumentsView({
  user,
  banks,
  documents,
  language,
  initialBankId,
  onRefresh,
  onOpenViewer,
}: DocumentsViewProps) {
  const t = UI_COPY[language].documents;

  const [selectedBankId, setSelectedBankId] = useState(
    initialBankId || banks[0]?.id || ""
  );
  const [filterBankId, setFilterBankId] = useState(initialBankId || "all");
  const [title, setTitle] = useState("");
  const [edition, setEdition] = useState("Second Edition 2025");
  const [editionYear, setEditionYear] = useState(String(new Date().getFullYear()));
  const [replaceDocId, setReplaceDocId] = useState<string>("");
  const [enableAutoVision, setEnableAutoVision] = useState(true);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const [progress, setProgress] = useState<UploadProgressState>({
    active: false,
    stage: "",
    percent: 0,
    pagesDone: 0,
    totalPages: 0,
    ocrPages: 0,
    chunksCreated: 0,
  });
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  // Document-level & content search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPageNumber, setSearchPageNumber] = useState("");
  const [searchSection, setSearchSection] = useState("");
  const [searchDocId, setSearchDocId] = useState("all");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<PageSearchResult[] | null>(null);

  // Delete confirmation & safe re-index state
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<DocumentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reindexingId, setReindexingId] = useState<string | null>(null);

  const activeBankId = selectedBankId || banks[0]?.id || "";

  const bankDocumentsForReplace = useMemo(
    () => documents.filter((d) => d.bankId === activeBankId),
    [documents, activeBankId]
  );

  const filteredDocuments = useMemo(() => {
    return documents.filter((d) => {
      if (filterBankId !== "all" && d.bankId !== filterBankId) return false;
      return true;
    });
  }, [documents, filterBankId]);

  function handleFilePicked(file: File | null) {
    setUploadError(null);
    setUploadSuccess(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setUploadError("Only PDF (.pdf) documents are supported.");
      return;
    }
    if (file.size > 260 * 1024 * 1024) {
      setUploadError("Maximum supported PDF size is 260 MB.");
      return;
    }
    setSelectedFile(file);
    const inferred = inferPdfMetadata(file.name);
    if (!replaceDocId) {
      setTitle(inferred.title);
    }
    setEdition(inferred.edition);
    setEditionYear(String(inferred.year));
  }

  async function handleUploadAndProcess(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile || !activeBankId) {
      setUploadError("Please select both a bank and a PDF file.");
      return;
    }

    setUploadError(null);
    setUploadSuccess(null);
    setProgress({
      active: true,
      stage: "Preparing PDF upload...",
      percent: 2,
      pagesDone: 0,
      totalPages: 0,
      ocrPages: 0,
      chunksCreated: 0,
    });

    try {
      const result = await uploadAndIndexPdf({
        file: selectedFile,
        userId: user.id,
        bankId: activeBankId,
        title: title.trim() || selectedFile.name.replace(/\.pdf$/i, ""),
        edition: edition.trim() || "Standard Edition",
        editionYear: Number.parseInt(editionYear, 10) || null,
        replaceDocumentId: replaceDocId || null,
        enableAutoVision,
        onProgress: (p) => setProgress({ active: true, ...p }),
      });

      setProgress({
        active: false,
        stage: "Completed",
        percent: 100,
        pagesDone: result.totalPages,
        totalPages: result.totalPages,
        ocrPages: result.ocrPages,
        chunksCreated: result.chunksCreated,
      });

      setUploadSuccess(
        `"${result.title}" (${result.totalPages} pages, ${result.ocrPages} Gemini Vision/OCR pages, ${result.chunksCreated} semantic chunks) is indexed and ready!`
      );
      setSelectedFile(null);
      setTitle("");
      setReplaceDocId("");
      await onRefresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed.";
      setUploadError(message);
      setProgress((p) => ({ ...p, active: false }));
      await onRefresh();
    }
  }

  async function handleSafeReindex(doc: DocumentRecord) {
    setReindexingId(doc.id);
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}/reindex`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false }),
      });
      const data = await res.json();
      if (!res.ok) {
        setUploadError(data.error || "Safe re-indexing failed.");
      } else {
        setUploadSuccess(
          `Safely re-indexed "${doc.title}" with ${data.model} (${data.reindexedChunks} regenerated, ${data.skippedChunks} already up-to-date; PDF & extracted text preserved).`
        );
        await onRefresh();
      }
    } catch {
      setUploadError("Network error while re-indexing embeddings.");
    } finally {
      setReindexingId(null);
    }
  }

  async function handleContentSearch(e: React.FormEvent) {
    e.preventDefault();
    setSearching(true);
    try {
      const qs = new URLSearchParams();
      if (searchQuery.trim()) qs.set("q", searchQuery.trim());
      if (filterBankId !== "all") qs.set("bankId", filterBankId);
      if (searchDocId !== "all") qs.set("documentId", searchDocId);
      if (searchSection.trim()) qs.set("section", searchSection.trim());
      if (searchPageNumber.trim()) qs.set("pageNumber", searchPageNumber.trim());

      const res = await fetch(`/api/search?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setSearchResults(data.results || []);
      }
    } finally {
      setSearching(false);
    }
  }

  async function handleDeleteConfirmed() {
    if (!confirmDeleteDoc) return;
    setDeleting(true);
    try {
      await fetch(`/api/documents/${confirmDeleteDoc.id}`, { method: "DELETE" });
      await onRefresh();
    } finally {
      setDeleting(false);
      setConfirmDeleteDoc(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{t.title}</h1>
        <p className="text-sm text-[var(--text-secondary)] mt-1">{t.subtitle}</p>
      </div>

      {/* Upload & Processing Card */}
      <form
        onSubmit={handleUploadAndProcess}
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-6 space-y-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <FileUp className="h-4 w-4 text-teal-500" />
            {t.uploadTitle}
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={enableAutoVision}
              onChange={(e) => setEnableAutoVision(e.target.checked)}
              className="rounded accent-teal-600"
            />
            <Sparkles className="h-3.5 w-3.5 text-teal-500" />
            <span>Auto Vision OCR (scanned pages, garbled CAD fonts & material boards)</span>
          </label>
        </div>

        {banks.length === 0 ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-600 dark:text-amber-300 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Create a bank profile under My Banks before uploading PDF manuals.</span>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.selectBank} *
                </label>
                <select
                  value={activeBankId}
                  onChange={(e) => {
                    setSelectedBankId(e.target.value);
                    setReplaceDocId("");
                  }}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm outline-none focus:border-teal-500"
                >
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.documentTitle} *
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="UBL Branch Design Manual 2025"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.editionLabel}
                </label>
                <input
                  type="text"
                  value={edition}
                  onChange={(e) => setEdition(e.target.value)}
                  placeholder={t.editionPlaceholder}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.editionYear}
                </label>
                <input
                  type="number"
                  min={1990}
                  max={2100}
                  value={editionYear}
                  onChange={(e) => setEditionYear(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm font-mono outline-none focus:border-teal-500"
                />
              </div>
            </div>

            {bankDocumentsForReplace.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Revision Mode (Keep as Separate Edition OR Replace Existing)
                </label>
                <select
                  value={replaceDocId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setReplaceDocId(nextId);
                    const found = bankDocumentsForReplace.find((d) => d.id === nextId);
                    if (found) setTitle(found.title);
                  }}
                  className="w-full sm:w-96 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs outline-none focus:border-teal-500"
                >
                  <option value="">Keep as a separate edition (recommended for comparing editions)</option>
                  {bankDocumentsForReplace.map((d) => (
                    <option key={d.id} value={d.id}>
                      Replace in-place: {d.title} ({d.edition})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* File Dropzone */}
            <label className="block rounded-2xl border-2 border-dashed border-[var(--border-subtle)] hover:border-teal-500/60 bg-[var(--bg-elevated)]/60 p-5 text-center transition cursor-pointer">
              <input
                type="file"
                accept="application/pdf,.pdf"
                disabled={progress.active}
                onChange={(e) => handleFilePicked(e.target.files?.[0] || null)}
                className="hidden"
              />
              <FileUp className="h-7 w-7 mx-auto text-teal-500 mb-2" />
              {selectedFile ? (
                <div>
                  <div className="font-semibold text-sm text-teal-600 dark:text-teal-300">
                    {selectedFile.name}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {formatBytes(selectedFile.size)} · Ready to upload & index
                  </div>
                </div>
              ) : (
                <div>
                  <div className="font-semibold text-sm">{t.choosePdf}</div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {t.dragDropHint}
                  </div>
                </div>
              )}
            </label>

            {/* Live Progress Bar */}
            {progress.active && (
              <div className="rounded-xl border border-teal-500/30 bg-teal-500/10 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                  <span className="flex items-center gap-2 text-teal-700 dark:text-teal-300">
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                    {progress.stage}
                  </span>
                  <span className="font-mono">{progress.percent}%</span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-black/15 dark:bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-teal-500 to-emerald-400 transition-all duration-300"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
                {progress.totalPages > 0 && (
                  <div className="flex flex-wrap gap-4 text-[11px] text-[var(--text-secondary)] font-mono">
                    <span>
                      Pages: {progress.pagesDone}/{progress.totalPages}
                    </span>
                    <span>Vision/OCR Pages: {progress.ocrPages}</span>
                    <span>Indexed Chunks: {progress.chunksCreated}</span>
                  </div>
                )}
              </div>
            )}

            {uploadError && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500 dark:text-red-300">
                {uploadError}
              </div>
            )}

            {uploadSuccess && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{uploadSuccess}</span>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={progress.active || !selectedFile || !activeBankId}
                className="rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white font-semibold text-sm px-5 py-2.5 flex items-center gap-2 shadow-md cursor-pointer transition"
              >
                {progress.active ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FileUp className="h-4 w-4" />
                )}
                {t.uploadAndIndex}
              </button>
            </div>
          </>
        )}
      </form>

      {/* Search Inside Documents (Keywords, Materials, Sections, Page Numbers) */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-4">
        <div className="flex items-center gap-2 font-semibold text-sm">
          <FileSearch className="h-4 w-4 text-teal-500" />
          {t.searchInside}
        </div>

        <form onSubmit={handleContentSearch} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <div className="sm:col-span-5 relative">
            <Search className="h-4 w-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-9 pr-3 py-2 text-sm outline-none focus:border-teal-500"
            />
          </div>
          <select
            value={searchDocId}
            onChange={(e) => setSearchDocId(e.target.value)}
            className="sm:col-span-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs outline-none focus:border-teal-500"
          >
            <option value="all">All Filtered Documents</option>
            {filteredDocuments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.bankName} — {d.title} ({d.edition})
              </option>
            ))}
          </select>
          <input
            type="text"
            value={searchSection}
            onChange={(e) => setSearchSection(e.target.value)}
            placeholder="Section (e.g. Section B)"
            className="sm:col-span-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs outline-none focus:border-teal-500"
          />
          <div className="sm:col-span-2 flex gap-2">
            <input
              type="number"
              min={1}
              value={searchPageNumber}
              onChange={(e) => setSearchPageNumber(e.target.value)}
              placeholder="Page #"
              className="w-20 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-xs font-mono outline-none focus:border-teal-500"
            />
            <button
              type="submit"
              disabled={searching}
              className="flex-1 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold px-3 py-2 flex items-center justify-center gap-1 cursor-pointer"
            >
              {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              Go
            </button>
          </div>
        </form>

        {searchResults !== null && (
          <div className="space-y-2 pt-1">
            <div className="text-xs text-[var(--text-secondary)]">
              {searchResults.length} matching page(s) found
            </div>
            <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
              {searchResults.map((hit) => (
                <button
                  key={`${hit.documentId}:${hit.pageNumber}`}
                  type="button"
                  onClick={() =>
                    onOpenViewer({
                      id: hit.documentId,
                      title: hit.documentTitle,
                      bankName: hit.bankName,
                      page: hit.pageNumber,
                    })
                  }
                  className="w-full text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 p-3 transition cursor-pointer"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-semibold">
                      <span className="px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-600 dark:text-teal-300">
                        {hit.bankName}
                      </span>
                      <span>{hit.documentTitle}</span>
                      <span className="text-[var(--text-secondary)] font-normal">
                        ({hit.edition})
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-amber-600 dark:text-amber-300">
                      PDF Page {hit.pageNumber}
                      {hit.pageLabel ? ` · ${hit.pageLabel}` : ""}
                    </span>
                  </div>
                  {hit.sectionTitle && (
                    <div className="text-[11px] font-medium text-teal-600 dark:text-teal-400 mt-1">
                      {hit.sectionTitle}
                    </div>
                  )}
                  <p className="text-xs text-[var(--text-secondary)] mt-1 line-clamp-2">
                    {hit.snippet}
                  </p>
                </button>
              ))}
              {searchResults.length === 0 && (
                <p className="text-xs text-[var(--text-secondary)] py-3 text-center">
                  No pages matched your query.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Document Library Header & Bank Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setFilterBankId("all")}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
              filterBankId === "all"
                ? "bg-teal-600 text-white border-teal-600"
                : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            {t.allBanks} ({documents.length})
          </button>
          {banks.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setFilterBankId(b.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                filterBankId === b.id
                  ? "bg-teal-600 text-white border-teal-600"
                  : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              {b.name} ({documents.filter((d) => d.bankId === b.id).length})
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => onRefresh()}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* Document Cards List */}
      <div className="grid grid-cols-1 gap-3.5">
        {filteredDocuments.map((doc) => {
          const pct =
            doc.pageCount > 0
              ? Math.min(100, Math.round((doc.processedPages / doc.pageCount) * 100))
              : 0;
          return (
            <div
              key={doc.id}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:border-teal-500/40 transition"
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="h-11 w-11 rounded-xl bg-teal-500/15 text-teal-600 dark:text-teal-300 flex items-center justify-center shrink-0">
                  <FileText className="h-5 w-5" />
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-sm sm:text-base break-words">{doc.title}</h3>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-600 dark:text-teal-300 border border-teal-500/25">
                      {doc.bankName}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                      {doc.edition}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        doc.status === "ready"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                          : doc.status === "failed"
                          ? "bg-red-500/15 text-red-500"
                          : "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                      }`}
                    >
                      {doc.status === "ready"
                        ? t.statusReady
                        : doc.status === "failed"
                        ? t.statusFailed
                        : `${t.statusProcessing} (${pct}%)`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                    <span className="font-mono">
                      {doc.processedPages}/{doc.pageCount} {t.pagesCount}
                    </span>
                    <span className="font-mono">{formatBytes(doc.fileSizeBytes)}</span>
                    <span className="inline-flex items-center gap-1">
                      <Layers className="h-3 w-3" />
                      {doc.chunkCount} {t.chunksCount}
                    </span>
                    <span className="inline-flex items-center gap-1 text-teal-600 dark:text-teal-400">
                      <Sparkles className="h-3 w-3" />
                      {doc.ocrPagesCount} {t.visionOcrCount}
                    </span>
                    <span>{new Date(doc.createdAt).toLocaleDateString()}</span>
                  </div>

                  {doc.errorMessage && (
                    <p className="text-xs text-red-500 mt-1">{doc.errorMessage}</p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                <button
                  type="button"
                  onClick={() =>
                    onOpenViewer({
                      id: doc.id,
                      title: doc.title,
                      bankName: doc.bankName,
                      page: 1,
                    })
                  }
                  className="rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold px-3.5 py-2 flex items-center gap-1.5 cursor-pointer transition"
                >
                  <Eye className="h-3.5 w-3.5" />
                  {t.openViewer}
                </button>
                <button
                  type="button"
                  disabled={reindexingId === doc.id}
                  onClick={() => handleSafeReindex(doc)}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 text-xs font-semibold px-3 py-2 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer transition"
                >
                  {reindexingId === doc.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-500" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 text-teal-500" />
                  )}
                  {t.reprocessDoc}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedBankId(doc.bankId);
                    setReplaceDocId(doc.id);
                    setTitle(doc.title);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 text-xs font-semibold px-3 py-2 cursor-pointer transition"
                >
                  {t.replaceFile}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteDoc(doc)}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-red-500/50 hover:text-red-500 p-2 cursor-pointer transition"
                  title={t.deleteDoc}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          );
        })}

        {filteredDocuments.length === 0 && (
          <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-10 text-center text-sm text-[var(--text-secondary)]">
            {UI_COPY[language].dashboard.noDocsYet}
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {confirmDeleteDoc && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-lg text-red-500">{confirmDeleteDoc.title}</h3>
            <p className="text-sm text-[var(--text-secondary)]">{t.deleteConfirm}</p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteDoc(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] text-sm font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDeleteConfirmed}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t.deleteDoc}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
