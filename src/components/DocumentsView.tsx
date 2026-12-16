"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Eye,
  FileSearch,
  FileText,
  FileUp,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  Unlock,
} from "lucide-react";
import { UI_COPY } from "@/lib/i18n";
import {
  formatBytes,
  inferPdfMetadata,
  uploadAndIndexPdf,
} from "@/lib/upload-pdf-client";
import {
  DOCUMENT_CATEGORIES,
  type BankRecord,
  type DocumentCategory,
  type DocumentLifecycleStatus,
  type DocumentRecord,
  type Language,
  type PageSearchResult,
  type UserProfile,
} from "@/types/botbuddy";

interface DocumentsViewProps {
  user: UserProfile;
  banks: BankRecord[];
  documents: DocumentRecord[];
  language: Language;
  isOwner: boolean;
  initialBankId?: string | null;
  onRefresh: () => Promise<void>;
  onOwnerChanged: (unlocked: boolean) => Promise<void>;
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

function getCategoryLabel(cat: DocumentCategory, lang: Language): string {
  const found = DOCUMENT_CATEGORIES.find((c) => c.value === cat);
  if (!found) return cat;
  return lang === "ur" ? found.labelUr : found.labelEn;
}

export function DocumentsView({
  user,
  banks,
  documents,
  language,
  isOwner,
  initialBankId,
  onRefresh,
  onOwnerChanged,
  onOpenViewer,
}: DocumentsViewProps) {
  const t = UI_COPY[language].documents;

  // Owner Ingestion Key unlock state (discreet collapsible control for owner only)
  const [showOwnerBox, setShowOwnerBox] = useState(false);
  const [ownerKeyInput, setOwnerKeyInput] = useState("");
  const [ownerAuthLoading, setOwnerAuthLoading] = useState(false);
  const [ownerAuthError, setOwnerAuthError] = useState<string | null>(null);

  // Upload form state (Owner-only)
  const [selectedBankId, setSelectedBankId] = useState(
    initialBankId || banks[0]?.id || ""
  );
  const [category, setCategory] = useState<DocumentCategory>("architectural_manual");
  const [documentFamily, setDocumentFamily] = useState("");
  const [title, setTitle] = useState("");
  const [edition, setEdition] = useState("Second Edition 2025");
  const [versionNumber, setVersionNumber] = useState("1");
  const [publicationDate, setPublicationDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [lifecycleStatus, setLifecycleStatus] =
    useState<DocumentLifecycleStatus>("latest");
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

  // Library Filters
  const [filterBankId, setFilterBankId] = useState(initialBankId || "all");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [filterLifecycle, setFilterLifecycle] = useState<string>("all");

  // Document-level & content search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPageNumber, setSearchPageNumber] = useState("");
  const [searchSection, setSearchSection] = useState("");
  const [searchDocId, setSearchDocId] = useState("all");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<PageSearchResult[] | null>(null);

  // Owner management actions
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<DocumentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reindexingId, setReindexingId] = useState<string | null>(null);
  const [updatingLifecycleId, setUpdatingLifecycleId] = useState<string | null>(null);

  const activeBankId = selectedBankId || banks[0]?.id || "";

  const existingFamiliesForBank = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of documents) {
      if (d.bankId !== activeBankId) continue;
      const fam = (d.documentFamily || d.title).trim();
      const prev = map.get(fam) || 0;
      map.set(fam, Math.max(prev, d.versionNumber || 1));
    }
    return Array.from(map.entries()).map(([family, maxVersion]) => ({
      family,
      maxVersion,
    }));
  }, [documents, activeBankId]);

  const filteredDocuments = useMemo(() => {
    return documents.filter((d) => {
      if (filterBankId !== "all" && d.bankId !== filterBankId) return false;
      if (filterCategory !== "all" && d.category !== filterCategory) return false;
      if (filterLifecycle !== "all" && d.lifecycleStatus !== filterLifecycle) return false;
      return true;
    });
  }, [documents, filterBankId, filterCategory, filterLifecycle]);

  async function handleUnlockOwner(e: React.FormEvent) {
    e.preventDefault();
    if (!ownerKeyInput.trim()) return;
    setOwnerAuthLoading(true);
    setOwnerAuthError(null);
    try {
      const res = await fetch("/api/owner/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerKey: ownerKeyInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setOwnerAuthError(data.error || "Invalid owner ingestion key.");
        return;
      }
      setOwnerKeyInput("");
      setShowOwnerBox(false);
      await onOwnerChanged(true);
    } catch {
      setOwnerAuthError("Network error verifying owner key.");
    } finally {
      setOwnerAuthLoading(false);
    }
  }

  async function handleLockOwner() {
    setOwnerAuthLoading(true);
    try {
      await fetch("/api/owner/session", { method: "DELETE" });
      await onOwnerChanged(false);
    } finally {
      setOwnerAuthLoading(false);
    }
  }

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
    if (!title.trim()) setTitle(inferred.title);
    if (!documentFamily.trim()) {
      const cleanFam = inferred.title
        .replace(
          /\b(?:first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|\d+th)\s+edition\b/gi,
          ""
        )
        .replace(/\b20\d{2}\b/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();
      setDocumentFamily(cleanFam || inferred.title);
    }
    setEdition(inferred.edition);
    if (/\bboq\b|bill\s+of\s+quantit/i.test(file.name)) {
      setCategory("boq");
    } else if (/electrical|mep|hvac/i.test(file.name)) {
      setCategory("electrical_manual");
    } else if (/furniture/i.test(file.name)) {
      setCategory("furniture_spec");
    } else if (/material/i.test(file.name)) {
      setCategory("material_spec");
    } else if (/drawing|layout|plan/i.test(file.name)) {
      setCategory("construction_drawing");
    }
  }

  async function handleUploadAndProcess(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile || !activeBankId) {
      setUploadError("Please select both a bank and a PDF file.");
      return;
    }

    const catMeta = DOCUMENT_CATEGORIES.find((c) => c.value === category);
    const parsedVersion = Number.parseInt(versionNumber, 10);
    const parsedYear = publicationDate
      ? Number.parseInt(publicationDate.slice(0, 4), 10)
      : new Date().getFullYear();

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
        documentFamily: documentFamily.trim() || undefined,
        edition: edition.trim() || "Standard Edition",
        versionNumber: Number.isFinite(parsedVersion) && parsedVersion > 0 ? parsedVersion : undefined,
        editionYear: Number.isFinite(parsedYear) ? parsedYear : null,
        publicationDate: publicationDate || null,
        lifecycleStatus,
        category,
        documentType: catMeta?.defaultType || "manual",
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
        `"${result.title}" (${result.totalPages} pages, ${result.ocrPages} Vision/OCR pages, ${result.chunksCreated} semantic chunks) is indexed and ready! Older editions in this family were preserved as archived.`
      );
      setSelectedFile(null);
      setTitle("");
      await onRefresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed.";
      setUploadError(message);
      setProgress((p) => ({ ...p, active: false }));
      await onRefresh();
    }
  }

  async function handleToggleLifecycle(
    doc: DocumentRecord,
    nextStatus: DocumentLifecycleStatus
  ) {
    setUpdatingLifecycleId(doc.id);
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lifecycleStatus: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        setUploadError(data.error || "Could not update version status.");
      } else {
        setUploadSuccess(
          nextStatus === "latest"
            ? `"${doc.title}" (${doc.edition}) is now marked as Latest; older editions in its family were automatically archived.`
            : `"${doc.title}" (${doc.edition}) has been archived and preserved for historical comparisons.`
        );
        await onRefresh();
      }
    } finally {
      setUpdatingLifecycleId(null);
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
      if (filterCategory !== "all") qs.set("category", filterCategory);
      if (filterLifecycle !== "all") qs.set("lifecycleStatus", filterLifecycle);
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
      const res = await fetch(`/api/documents/${confirmDeleteDoc.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setUploadError(data.error || "Delete failed.");
      } else {
        await onRefresh();
      }
    } finally {
      setDeleting(false);
      setConfirmDeleteDoc(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{t.title}</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-1">{t.subtitle}</p>
        </div>

        {isOwner ? (
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30">
              <Unlock className="h-3.5 w-3.5" />
              {t.ownerActiveBadge}
            </span>
            <button
              type="button"
              disabled={ownerAuthLoading}
              onClick={handleLockOwner}
              className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-amber-500/50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" />
              {t.lockOwnerBtn}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setShowOwnerBox((prev) => !prev);
              setOwnerAuthError(null);
            }}
            className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="h-3.5 w-3.5 text-teal-500" />
            {t.ownerAccessToggle}
          </button>
        )}
      </div>

      {/* Public Read-Only Notice + Optional Discreet Owner Unlock Box */}
      {!isOwner && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-teal-500 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold text-sm">{t.readOnlyLibraryTitle}</div>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                {t.readOnlyLibraryDesc}
              </p>
            </div>
          </div>

          {showOwnerBox && (
            <form
              onSubmit={handleUnlockOwner}
              className="pt-2 border-t border-[var(--border-subtle)] flex flex-col sm:flex-row gap-2"
            >
              <input
                type="password"
                value={ownerKeyInput}
                onChange={(e) => setOwnerKeyInput(e.target.value)}
                placeholder={t.ownerKeyPlaceholder}
                autoComplete="off"
                className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-mono outline-none focus:border-teal-500"
              />
              <button
                type="submit"
                disabled={ownerAuthLoading || !ownerKeyInput.trim()}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                {ownerAuthLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Unlock className="h-3.5 w-3.5" />
                )}
                {t.unlockOwnerBtn}
              </button>
            </form>
          )}
          {ownerAuthError && (
            <p className="text-xs text-red-500">{ownerAuthError}</p>
          )}
        </div>
      )}

      {/* Owner-Only Multi-Version & BOQ Upload Form */}
      {isOwner && (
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
              <span>Auto Vision OCR (scanned BOQs, drawings & material boards)</span>
            </label>
          </div>

          <div className="rounded-xl border border-teal-500/25 bg-teal-500/10 px-3.5 py-2 text-xs text-teal-700 dark:text-teal-300">
            {t.newVersionHint}
          </div>

          {banks.length === 0 ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-600 dark:text-amber-300 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>Create a bank profile under My Banks before uploading PDFs.</span>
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
                    onChange={(e) => setSelectedBankId(e.target.value)}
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
                    {t.categoryLabel} *
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as DocumentCategory)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm outline-none focus:border-teal-500"
                  >
                    {DOCUMENT_CATEGORIES.map((cat) => (
                      <option key={cat.value} value={cat.value}>
                        {language === "ur" ? cat.labelUr : cat.labelEn}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    {t.documentTitle} *
                  </label>
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g., UBL Branch Design Manual — 3rd Edition 2026 or Civil BOQ"
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
                <div className="lg:col-span-2">
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    {t.documentFamily}
                  </label>
                  <input
                    type="text"
                    list="botbuddy-doc-families"
                    value={documentFamily}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDocumentFamily(val);
                      const existing = existingFamiliesForBank.find(
                        (f) => f.family.toLowerCase() === val.trim().toLowerCase()
                      );
                      if (existing) {
                        setVersionNumber(String(existing.maxVersion + 1));
                      }
                    }}
                    placeholder={t.documentFamilyPlaceholder}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-sm outline-none focus:border-teal-500"
                  />
                  <datalist id="botbuddy-doc-families">
                    {existingFamiliesForBank.map((f) => (
                      <option key={f.family} value={f.family} />
                    ))}
                  </datalist>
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

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      {t.versionNumber}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={999}
                      value={versionNumber}
                      onChange={(e) => setVersionNumber(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2.5 text-sm font-mono outline-none focus:border-teal-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      {t.lifecycleLabel}
                    </label>
                    <select
                      value={lifecycleStatus}
                      onChange={(e) =>
                        setLifecycleStatus(e.target.value as DocumentLifecycleStatus)
                      }
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-2.5 text-xs font-semibold outline-none focus:border-teal-500"
                    >
                      <option value="latest">{t.statusLatest}</option>
                      <option value="archived">{t.statusArchived}</option>
                      <option value="draft">{t.statusDraft}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    {t.publicationDate}
                  </label>
                  <input
                    type="date"
                    value={publicationDate}
                    onChange={(e) => setPublicationDate(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 text-xs font-mono outline-none focus:border-teal-500"
                  />
                </div>
              </div>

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
      )}

      {/* Search Inside Documents (Keywords, BOQ Items, Materials, Sections, Page Numbers) */}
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
                {d.bankName} — {d.title} (v{d.versionNumber} · {d.edition})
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
                    <div className="flex items-center gap-2 flex-wrap font-semibold">
                      <span className="px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-600 dark:text-teal-300">
                        {hit.bankName}
                      </span>
                      <span>{hit.documentTitle}</span>
                      <span className="text-[var(--text-secondary)] font-normal">
                        ({hit.edition}
                        {hit.versionNumber ? ` · v${hit.versionNumber}` : ""})
                      </span>
                      {hit.lifecycleStatus && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                            hit.lifecycleStatus === "latest"
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                              : "bg-slate-500/15 text-slate-500 dark:text-slate-300"
                          }`}
                        >
                          {hit.lifecycleStatus}
                        </span>
                      )}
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

      {/* Document Library Header & Multi-Dimensional Filters (Bank, Category, Version Status) */}
      <div className="space-y-2.5">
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

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium outline-none focus:border-teal-500"
          >
            <option value="all">{t.allCategories}</option>
            {DOCUMENT_CATEGORIES.map((cat) => (
              <option key={cat.value} value={cat.value}>
                {language === "ur" ? cat.labelUr : cat.labelEn}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
            {(
              [
                ["all", t.allVersions],
                ["latest", t.statusLatest],
                ["archived", t.statusArchived],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setFilterLifecycle(val)}
                className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer ${
                  filterLifecycle === val
                    ? "bg-teal-600 text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Document Cards List */}
      <div className="grid grid-cols-1 gap-3.5">
        {filteredDocuments.map((doc) => {
          const pct =
            doc.pageCount > 0
              ? Math.min(100, Math.round((doc.processedPages / doc.pageCount) * 100))
              : 0;
          const isBoq = doc.category === "boq";
          return (
            <div
              key={doc.id}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:border-teal-500/40 transition"
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div
                  className={`h-11 w-11 rounded-xl flex items-center justify-center shrink-0 ${
                    isBoq
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                      : "bg-teal-500/15 text-teal-600 dark:text-teal-300"
                  }`}
                >
                  {isBoq ? <Table2 className="h-5 w-5" /> : <FileText className="h-5 w-5" />}
                </div>
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="font-bold text-sm sm:text-base break-words">{doc.title}</h3>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-600 dark:text-teal-300 border border-teal-500/25">
                      {doc.bankName}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${
                        doc.lifecycleStatus === "latest"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25"
                          : doc.lifecycleStatus === "archived"
                          ? "bg-slate-500/15 text-slate-600 dark:text-slate-300 border border-slate-500/25"
                          : "bg-purple-500/15 text-purple-600 dark:text-purple-300 border border-purple-500/25"
                      }`}
                    >
                      {doc.lifecycleStatus === "latest"
                        ? t.statusLatest
                        : doc.lifecycleStatus === "archived"
                        ? t.statusArchived
                        : t.statusDraft}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)]">
                      v{doc.versionNumber} · {doc.edition}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20">
                      {getCategoryLabel(doc.category, language)}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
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
                    {(doc.boqItemCount || 0) > 0 && (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-300 font-semibold">
                        <Table2 className="h-3 w-3" />
                        {doc.boqItemCount} {t.boqItemsCount}
                      </span>
                    )}
                    {doc.publicationDate && (
                      <span>Published: {doc.publicationDate}</span>
                    )}
                    <span>Uploaded: {new Date(doc.createdAt).toLocaleDateString()}</span>
                  </div>

                  {doc.documentFamily && (
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      Family: <span className="font-medium text-[var(--text-primary)]">{doc.documentFamily}</span>
                    </div>
                  )}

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

                {isOwner && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBankId(doc.bankId);
                        setDocumentFamily(doc.documentFamily || doc.title);
                        setCategory(doc.category);
                        setVersionNumber(String((doc.versionNumber || 1) + 1));
                        setEdition(`Edition v${(doc.versionNumber || 1) + 1}`);
                        setLifecycleStatus("latest");
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 text-xs font-semibold px-3 py-2 cursor-pointer transition"
                    >
                      {t.replaceFile}
                    </button>

                    <button
                      type="button"
                      disabled={updatingLifecycleId === doc.id}
                      onClick={() =>
                        handleToggleLifecycle(
                          doc,
                          doc.lifecycleStatus === "latest" ? "archived" : "latest"
                        )
                      }
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-amber-500/50 text-xs font-semibold px-3 py-2 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer transition"
                    >
                      {updatingLifecycleId === doc.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Archive className="h-3.5 w-3.5 text-amber-500" />
                      )}
                      {doc.lifecycleStatus === "latest"
                        ? t.archiveEdition
                        : t.markAsLatest}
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
                      onClick={() => setConfirmDeleteDoc(doc)}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-red-500/50 hover:text-red-500 p-2 cursor-pointer transition"
                      title={t.deleteDoc}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </>
                )}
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

      {/* Owner-Only Delete Confirmation Modal */}
      {isOwner && confirmDeleteDoc && (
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
