"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Eye,
  FileSearch,
  FileSpreadsheet,
  FileText,
  FileUp,
  Info,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { DocumentDetailsModal } from "@/components/DocumentDetailsModal";
import { UI_COPY } from "@/lib/i18n";
import { computeFileSha256 } from "@/lib/pdf-client";
import {
  DuplicateDocumentError,
  formatBytes,
  inferPdfMetadata,
  uploadAndIndexPdf,
} from "@/lib/upload-pdf-client";
import {
  DOCUMENT_CATEGORIES,
  type BankRecord,
  type BranchRecord,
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
  branches?: BranchRecord[];
  documents: DocumentRecord[];
  language: Language;
  isOwner: boolean;
  initialBankId?: string | null;
  initialBranchId?: string | null;
  onRefresh: () => Promise<void>;
  onOpenViewer: (doc: {
    id: string;
    title: string;
    bankName?: string;
    page?: number;
  }) => void;
}

type UploadTab = "multi_pdf" | "multi_boq";
type QueueItemStatus = "pending" | "checking" | "uploading" | "success" | "duplicate" | "failed";

interface QueuedUploadItem {
  id: string;
  file: File;
  fileSignature: string;
  fileHash: string | null;
  bankId: string;
  branchId: string;
  category: DocumentCategory;
  title: string;
  documentFamily: string;
  edition: string;
  versionNumber: string;
  publicationDate: string;
  lifecycleStatus: DocumentLifecycleStatus;
  enableAutoVision: boolean;
  status: QueueItemStatus;
  progressPercent: number;
  stage: string;
  resultSummary: string | null;
  errorMessage: string | null;
}

interface NextEditionPreset {
  bankId: string;
  documentFamily: string;
  category: DocumentCategory;
  versionNumber: string;
  edition: string;
}

interface ActionBanner {
  kind: "success" | "warning" | "error";
  text: string;
}

const MAX_FILE_SIZE_BYTES = 260 * 1024 * 1024;
const PREFLIGHT_HASH_MAX_BYTES = 160 * 1024 * 1024;

function getShortCategoryLabel(cat: DocumentCategory): string {
  switch (cat) {
    case "boq":
      return "BOQ";
    case "architectural_manual":
      return "Architectural Manual";
    case "technical_spec":
      return "Technical Specifications";
    case "material_spec":
      return "Material Specifications";
    case "electrical_manual":
      return "Electrical / MEP";
    case "furniture_spec":
      return "Furniture Specs";
    case "construction_drawing":
      return "Construction Drawings";
    default:
      return "Other Documents";
  }
}

function inferCategoryFromFilename(filename: string, defaultCategory: DocumentCategory): DocumentCategory {
  if (/\bboq\b|bill\s*[-_ ]*of\s*[-_ ]*quantit|schedule\s*[-_ ]*of\s*[-_ ]*rate/i.test(filename)) {
    return "boq";
  }
  if (/electrical|\bmep\b|\bhvac\b|plumbing|lighting/i.test(filename)) {
    return "electrical_manual";
  }
  if (/furniture|joinery|millwork|counter/i.test(filename)) {
    return "furniture_spec";
  }
  if (/material|finish(?:es)?|swatch/i.test(filename)) {
    return "material_spec";
  }
  if (/technical\s*[-_ ]*spec|\bspec(?:ification)?s?\b/i.test(filename)) {
    return "technical_spec";
  }
  if (/drawing|layout|floor\s*[-_ ]*plan|elevation|\bcad\b|\brcp\b/i.test(filename)) {
    return "construction_drawing";
  }
  if (/manual|guideline|standard|design/i.test(filename)) {
    return "architectural_manual";
  }
  return defaultCategory;
}

function cleanFamilyFromTitle(title: string): string {
  return (
    title
      .replace(
        /\b(?:first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|\d+th)\s+edition\b/gi,
        ""
      )
      .replace(/\b(?:v|ver|version|rev|revision|edition)\s*\.?\s*\d+(?:\.\d+)?\b/gi, "")
      .replace(/\b(19|20)\d{2}\b/g, "")
      .replace(/[-–—_()]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || title.trim()
  );
}

function isDocumentActivelyProcessing(doc: DocumentRecord): boolean {
  return doc.status === "uploading" || doc.status === "queued" || doc.status === "processing";
}

function makeClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `q-${Math.random().toString(36).slice(2)}-${String(performance.now()).replace(".", "")}`;
}

export function DocumentsView({
  user,
  banks,
  branches = [],
  documents,
  language,
  isOwner,
  initialBankId,
  initialBranchId,
  onRefresh,
  onOpenViewer,
}: DocumentsViewProps) {
  const t = UI_COPY[language].documents;
  const multiFileInputRef = useRef<HTMLInputElement | null>(null);

  // Batch upload workspace state (Super Admin only)
  const [uploadTab, setUploadTab] = useState<UploadTab>("multi_pdf");
  const [defaultBankId, setDefaultBankId] = useState(initialBankId || banks[0]?.id || "");
  const [defaultBranchId, setDefaultBranchId] = useState(initialBranchId || "library");
  const [defaultLifecycle, setDefaultLifecycle] =
    useState<DocumentLifecycleStatus>("latest");
  const [defaultAutoVision, setDefaultAutoVision] = useState(true);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [queue, setQueue] = useState<QueuedUploadItem[]>([]);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [nextEditionPreset, setNextEditionPreset] = useState<NextEditionPreset | null>(null);
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);

  // Document management table filters
  const [tableQuery, setTableQuery] = useState("");
  const [filterBankId, setFilterBankId] = useState(initialBankId || "all");
  const [filterBranchId, setFilterBranchId] = useState(initialBranchId || "all");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [filterLifecycle, setFilterLifecycle] = useState<string>("all");

  // Full-text "Search Inside Documents" state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPageNumber, setSearchPageNumber] = useState("");
  const [searchSection, setSearchSection] = useState("");
  const [searchDocId, setSearchDocId] = useState("all");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<PageSearchResult[] | null>(null);

  // Modals & row action states
  const [detailsModal, setDetailsModal] = useState<{ id: string; sheet?: number } | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<DocumentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reindexingId, setReindexingId] = useState<string | null>(null);
  const [updatingLifecycleId, setUpdatingLifecycleId] = useState<string | null>(null);

  const effectiveDefaultBankId = useMemo(() => {
    if (defaultBankId && banks.some((b) => b.id === defaultBankId)) return defaultBankId;
    return banks[0]?.id || "";
  }, [defaultBankId, banks]);

  const existingFamiliesByBank = useMemo(() => {
    const byBank = new Map<string, Array<{ family: string; maxVersion: number }>>();
    for (const d of documents) {
      if (d.status === "failed") continue;
      const list = byBank.get(d.bankId) || [];
      const fam = (d.documentFamily || d.title).trim();
      const existing = list.find((x) => x.family.toLowerCase() === fam.toLowerCase());
      if (existing) {
        existing.maxVersion = Math.max(existing.maxVersion, d.versionNumber || 1);
      } else {
        list.push({ family: fam, maxVersion: d.versionNumber || 1 });
      }
      byBank.set(d.bankId, list);
    }
    return byBank;
  }, [documents]);

  const allFamiliesList = useMemo(() => {
    const set = new Set<string>();
    for (const list of existingFamiliesByBank.values()) {
      for (const item of list) set.add(item.family);
    }
    return Array.from(set).sort();
  }, [existingFamiliesByBank]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const d of documents) {
      if (filterBankId !== "all" && d.bankId !== filterBankId) continue;
      if (filterLifecycle !== "all" && d.lifecycleStatus !== filterLifecycle) continue;
      counts.all = (counts.all || 0) + 1;
      counts[d.category] = (counts[d.category] || 0) + 1;
    }
    return counts;
  }, [documents, filterBankId, filterLifecycle]);

  const filteredDocuments = useMemo(() => {
    const q = tableQuery.trim().toLowerCase();
    return documents.filter((d) => {
      if (filterBankId !== "all" && d.bankId !== filterBankId) return false;
      if (isOwner && filterBranchId !== "all") {
        if (filterBranchId === "library" && d.branchId) return false;
        if (filterBranchId !== "library" && d.branchId !== filterBranchId) return false;
      }
      if (filterCategory !== "all" && d.category !== filterCategory) return false;
      if (filterLifecycle !== "all" && d.lifecycleStatus !== filterLifecycle) return false;
      if (q) {
        const haystack = [
          d.title,
          d.originalFilename,
          d.documentFamily,
          d.edition,
          d.bankName || "",
          d.branchName || "",
          d.branchCode || "",
          getShortCategoryLabel(d.category),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [documents, filterBankId, filterBranchId, filterCategory, filterLifecycle, tableQuery, isOwner]);

  const queueStats = useMemo(() => {
    let pending = 0;
    let uploading = 0;
    let success = 0;
    let duplicate = 0;
    let failed = 0;
    for (const item of queue) {
      if (item.status === "pending" || item.status === "checking") pending++;
      else if (item.status === "uploading") uploading++;
      else if (item.status === "success") success++;
      else if (item.status === "duplicate") duplicate++;
      else if (item.status === "failed") failed++;
    }
    return { total: queue.length, pending, uploading, success, duplicate, failed };
  }, [queue]);

  async function runPreflightDuplicateCheck(itemsToCheck: QueuedUploadItem[]) {
    if (itemsToCheck.length === 0) return;
    setCheckingDuplicates(true);
    try {
      const hashedPairs: Array<{
        clientId: string;
        bankId: string;
        branchId: string | null;
        fileHash: string;
      }> = [];
      for (const item of itemsToCheck) {
        if (item.file.size > PREFLIGHT_HASH_MAX_BYTES) continue;
        try {
          const hash = item.fileHash || (await computeFileSha256(item.file));
          hashedPairs.push({
            clientId: item.id,
            bankId: item.bankId,
            branchId: item.branchId && item.branchId !== "library" ? item.branchId : null,
            fileHash: hash,
          });
        } catch {
          // Will still compute hash and check server-side during upload
        }
      }
      if (hashedPairs.length === 0) return;

      const hashById = new Map(hashedPairs.map((h) => [h.clientId, h.fileHash]));
      const res = await fetch("/api/documents/check-duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: hashedPairs }),
      });
      const data = res.ok
        ? ((await res.json()) as {
            duplicates?: Record<
              string,
              { title: string; edition: string; versionNumber: number; bankName: string }
            >;
          })
        : { duplicates: {} };
      const dupMap = data.duplicates || {};

      setQueue((prev) => {
        // Also detect duplicate SHA-256 within the pending queue itself for the same bank
        const seenBankHash = new Map<string, string>();
        return prev.map((row) => {
          const resolvedHash = hashById.get(row.id) || row.fileHash;
          if (!resolvedHash) return row;

          const serverDup = dupMap[row.id];
          if (serverDup && (row.status === "pending" || row.status === "checking")) {
            return {
              ...row,
              fileHash: resolvedHash,
              status: "duplicate",
              stage: "Already uploaded — skipped",
              resultSummary: `Matches existing "${serverDup.title}" (${serverDup.edition}, v${serverDup.versionNumber}) in ${serverDup.bankName}.`,
              errorMessage: null,
            };
          }

          if (row.status === "pending" || row.status === "checking") {
            const key = `${row.bankId}:${resolvedHash}`;
            const firstTitle = seenBankHash.get(key);
            if (firstTitle) {
              return {
                ...row,
                fileHash: resolvedHash,
                status: "duplicate",
                stage: "Duplicate in queue — skipped",
                resultSummary: `Identical PDF content to "${firstTitle}" already in this upload queue.`,
                errorMessage: null,
              };
            }
            seenBankHash.set(key, row.title);
          }

          if (row.status === "checking") {
            return {
              ...row,
              fileHash: resolvedHash,
              status: "pending",
              stage: "Ready to upload",
            };
          }
          return resolvedHash !== row.fileHash ? { ...row, fileHash: resolvedHash } : row;
        });
      });
    } finally {
      setCheckingDuplicates(false);
    }
  }

  function addFilesToQueue(fileList: FileList | File[]) {
    if (!effectiveDefaultBankId) {
      setActionBanner({
        kind: "error",
        text: "Create a bank profile under My Banks before adding PDFs.",
      });
      return;
    }

    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const today = new Date().toISOString().slice(0, 10);
    const existingSignatures = new Set(queue.map((q) => q.fileSignature));
    const skippedMessages: string[] = [];
    const newItems: QueuedUploadItem[] = [];
    const isBoqMode = uploadTab === "multi_boq";
    const preset = nextEditionPreset;

    incoming.forEach((file, idx) => {
      const lower = file.name.toLowerCase();
      const isPdf = lower.endsWith(".pdf");
      const isExcel = lower.endsWith(".xls") || lower.endsWith(".xlsx");
      if (!isPdf && !isExcel) {
        skippedMessages.push(`"${file.name}" skipped (only .pdf, .xls, and .xlsx files are supported).`);
        return;
      }
      if (isExcel && file.size > 25 * 1024 * 1024) {
        skippedMessages.push(`"${file.name}" skipped (Excel BOQ files must be <= 25 MB).`);
        return;
      }
      if (file.size === 0) {
        skippedMessages.push(`"${file.name}" skipped (file is empty).`);
        return;
      }
      if (file.size > MAX_FILE_SIZE_BYTES) {
        skippedMessages.push(`"${file.name}" skipped (exceeds 260 MB limit).`);
        return;
      }
      const sig = `${file.name}::${file.size}::${file.lastModified}`;
      if (existingSignatures.has(sig)) {
        skippedMessages.push(`"${file.name}" is already in the pending upload list.`);
        return;
      }
      existingSignatures.add(sig);

      const inferred = inferPdfMetadata(file.name.replace(/\.xlsx?$/i, ".pdf"));
      const usePreset = Boolean(preset && idx === 0);
      const bankId = usePreset && preset ? preset.bankId : effectiveDefaultBankId;
      const category: DocumentCategory = usePreset && preset
        ? preset.category
        : isBoqMode || isExcel
        ? "boq"
        : inferCategoryFromFilename(file.name, "architectural_manual");

      // Keep every BOQ as its own distinct document family by default so multiple BOQs never archive/overwrite each other
      const family = usePreset && preset
        ? preset.documentFamily
        : cleanFamilyFromTitle(inferred.title);

      const existingFam = (existingFamiliesByBank.get(bankId) || []).find(
        (f) => f.family.toLowerCase() === family.toLowerCase()
      );
      const versionNum = usePreset && preset
        ? preset.versionNumber
        : String(existingFam ? existingFam.maxVersion + 1 : 1);

      const editionLabel = usePreset && preset
        ? preset.edition
        : isBoqMode
        ? inferred.edition === "Standard Edition"
          ? "BOQ Rev 1"
          : inferred.edition
        : inferred.edition;

      newItems.push({
        id: makeClientId(),
        file,
        fileSignature: sig,
        fileHash: null,
        bankId,
        branchId: defaultBranchId || "library",
        category,
        title: inferred.title,
        documentFamily: family,
        edition: editionLabel,
        versionNumber: versionNum,
        publicationDate: today,
        lifecycleStatus: defaultLifecycle,
        enableAutoVision: isBoqMode ? true : defaultAutoVision,
        status: file.size <= PREFLIGHT_HASH_MAX_BYTES ? "checking" : "pending",
        progressPercent: 0,
        stage:
          file.size <= PREFLIGHT_HASH_MAX_BYTES
            ? "Checking for duplicates..."
            : "Ready to upload",
        resultSummary: null,
        errorMessage: null,
      });
    });

    if (preset && newItems.length > 0) {
      setNextEditionPreset(null);
    }

    if (skippedMessages.length > 0) {
      setActionBanner({
        kind: "warning",
        text: skippedMessages.slice(0, 3).join(" "),
      });
    } else if (newItems.length > 0) {
      setActionBanner(null);
    }

    if (newItems.length > 0) {
      setQueue((prev) => [...prev, ...newItems]);
      void runPreflightDuplicateCheck(newItems);
    }
  }

  function updateQueueItem(id: string, patch: Partial<QueuedUploadItem>) {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const next = { ...item, ...patch };
        // If user switched bank for a duplicate-flagged item, re-open as pending and re-check
        if (patch.bankId && patch.bankId !== item.bankId && item.status === "duplicate") {
          next.status = "pending";
          next.stage = "Ready to upload";
          next.resultSummary = null;
        }
        return next;
      })
    );
  }

  function removeQueueItem(id: string) {
    setQueue((prev) => prev.filter((item) => item.id !== id));
  }

  function handleRetryFailed() {
    setQueue((prev) =>
      prev.map((item) =>
        item.status === "failed"
          ? {
              ...item,
              status: "pending",
              progressPercent: 0,
              stage: "Ready to retry",
              errorMessage: null,
            }
          : item
      )
    );
  }

  function handleClearFinished() {
    setQueue((prev) =>
      prev.filter((item) => item.status !== "success" && item.status !== "duplicate")
    );
  }

  async function handleStartBatchUpload() {
    if (isBatchRunning) return;
    const targets = queue.filter(
      (item) => item.status === "pending" || item.status === "checking"
    );
    if (targets.length === 0) return;

    setIsBatchRunning(true);
    setActionBanner(null);

    let succeeded = 0;
    let duplicates = 0;
    let failed = 0;

    for (const item of targets) {
      updateQueueItem(item.id, {
        status: "uploading",
        progressPercent: 2,
        stage: "Starting upload...",
        errorMessage: null,
      });

      const catMeta = DOCUMENT_CATEGORIES.find((c) => c.value === item.category);
      const parsedVer = Number.parseInt(item.versionNumber, 10);
      const parsedYear = item.publicationDate
        ? Number.parseInt(item.publicationDate.slice(0, 4), 10)
        : new Date().getFullYear();

      try {
        const isExcel =
          item.file.name.toLowerCase().endsWith(".xls") ||
          item.file.name.toLowerCase().endsWith(".xlsx");
        const resolvedBranchId =
          item.branchId && item.branchId !== "library" ? item.branchId : null;

        if (isExcel) {
          updateQueueItem(item.id, {
            progressPercent: 25,
            stage: "Parsing Excel worksheets & generating embeddings...",
          });
          const fd = new FormData();
          fd.append("file", item.file);
          fd.append("bankId", item.bankId);
          if (resolvedBranchId) fd.append("branchId", resolvedBranchId);
          fd.append("title", item.title.trim() || item.file.name.replace(/\.xlsx?$/i, ""));
          if (item.documentFamily.trim()) fd.append("documentFamily", item.documentFamily.trim());
          fd.append("edition", item.edition.trim() || "BOQ Rev 1");
          if (Number.isFinite(parsedVer) && parsedVer > 0) {
            fd.append("versionNumber", String(parsedVer));
          }
          if (item.publicationDate) fd.append("publicationDate", item.publicationDate);
          fd.append("lifecycleStatus", item.lifecycleStatus);

          const exRes = await fetch("/api/documents/excel-upload", {
            method: "POST",
            body: fd,
          });
          const exData = await exRes.json().catch(() => ({}));
          if (exRes.status === 409 && exData.duplicate) {
            throw new DuplicateDocumentError(
              exData.error || "Duplicate Excel workbook already uploaded.",
              exData.existingDocument
            );
          }
          if (!exRes.ok) {
            throw new Error(exData.error || "Excel BOQ upload failed.");
          }

          succeeded += 1;
          updateQueueItem(item.id, {
            status: "success",
            progressPercent: 100,
            stage: "Indexed & Ready",
            resultSummary: `${exData.sheetCount} worksheet(s), ${exData.boqItemCount} BOQ item(s), ${exData.chunksCreated} chunk(s)`,
            errorMessage: null,
          });
          await onRefresh();
          continue;
        }

        const result = await uploadAndIndexPdf({
          file: item.file,
          userId: user.id,
          bankId: item.bankId,
          branchId: resolvedBranchId,
          title: item.title.trim() || item.file.name.replace(/\.pdf$/i, ""),
          documentFamily: item.documentFamily.trim() || undefined,
          edition: item.edition.trim() || "Standard Edition",
          versionNumber:
            Number.isFinite(parsedVer) && parsedVer > 0 ? parsedVer : undefined,
          editionYear: Number.isFinite(parsedYear) ? parsedYear : null,
          publicationDate: item.publicationDate || null,
          lifecycleStatus: item.lifecycleStatus,
          category: item.category,
          documentType: catMeta?.defaultType || "manual",
          enableAutoVision: item.enableAutoVision,
          precomputedHash: item.fileHash || undefined,
          onProgress: (p) => {
            updateQueueItem(item.id, {
              progressPercent: p.percent,
              stage: p.stage,
            });
          },
        });

        succeeded += 1;
        updateQueueItem(item.id, {
          status: "success",
          progressPercent: 100,
          stage: "Indexed & Ready",
          resultSummary: `${result.totalPages} page(s), ${result.chunksCreated} chunk(s)${
            result.ocrPages > 0 ? `, ${result.ocrPages} Vision/OCR` : ""
          }${result.boqItemCount > 0 ? `, ${result.boqItemCount} BOQ item(s)` : ""}`,
          errorMessage: null,
        });
        // Refresh library immediately so successful uploads are visible & searchable even if a later file fails
        await onRefresh();
      } catch (err) {
        if (err instanceof DuplicateDocumentError) {
          duplicates += 1;
          updateQueueItem(item.id, {
            status: "duplicate",
            progressPercent: 100,
            stage: "Duplicate — skipped",
            resultSummary: err.message,
            errorMessage: null,
          });
        } else {
          failed += 1;
          updateQueueItem(item.id, {
            status: "failed",
            stage: "Upload failed",
            errorMessage: err instanceof Error ? err.message : "Upload failed.",
          });
        }
        // Continue uploading all remaining files cleanly!
      }
    }

    await onRefresh();
    setIsBatchRunning(false);

    if (failed === 0 && succeeded > 0) {
      setActionBanner({
        kind: "success",
        text: `Batch complete: ${succeeded} document(s) uploaded and indexed${
          duplicates > 0 ? `, ${duplicates} duplicate(s) skipped` : ""
        }. All uploaded documents are now searchable in BotBuddy.`,
      });
    } else if (succeeded > 0 && failed > 0) {
      setActionBanner({
        kind: "warning",
        text: `Batch finished with partial success: ${succeeded} succeeded, ${failed} failed${
          duplicates > 0 ? `, ${duplicates} duplicate(s) skipped` : ""
        }. Successful uploads were saved; use "Retry Failed" to retry failed files.`,
      });
    } else if (failed > 0) {
      setActionBanner({
        kind: "error",
        text: `Batch failed: ${failed} file(s) could not be uploaded. Review per-file errors below and retry.`,
      });
    } else if (duplicates > 0) {
      setActionBanner({
        kind: "warning",
        text: `All ${duplicates} file(s) were duplicates already uploaded and were safely skipped.`,
      });
    }
  }

  async function handleToggleLifecycle(
    doc: DocumentRecord,
    nextStatus: DocumentLifecycleStatus
  ) {
    setUpdatingLifecycleId(doc.id);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lifecycleStatus: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionBanner({
          kind: "error",
          text: data.error || "Could not update version status.",
        });
      } else {
        setActionBanner({
          kind: "success",
          text:
            nextStatus === "latest"
              ? `"${doc.title}" (${doc.edition}) is now marked Latest; other latest editions in its family were automatically archived.`
              : `"${doc.title}" (${doc.edition}) has been archived and preserved for historical comparisons.`,
        });
        await onRefresh();
      }
    } finally {
      setUpdatingLifecycleId(null);
    }
  }

  async function handleSafeReindex(doc: DocumentRecord) {
    setReindexingId(doc.id);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}/reindex`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionBanner({
          kind: "error",
          text: data.error || "Safe re-indexing failed.",
        });
      } else {
        setActionBanner({
          kind: "success",
          text: `Safely re-indexed "${doc.title}" with ${data.model} (${data.reindexedChunks} regenerated, ${data.skippedChunks} already up-to-date).`,
        });
        await onRefresh();
      }
    } catch {
      setActionBanner({
        kind: "error",
        text: "Network error while re-indexing embeddings.",
      });
    } finally {
      setReindexingId(null);
    }
  }

  async function handleDeleteConfirmed() {
    if (!confirmDeleteDoc) return;
    setDeleting(true);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/documents/${confirmDeleteDoc.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionBanner({
          kind: "error",
          text: data.error || `Could not delete "${confirmDeleteDoc.title}" (HTTP ${res.status}).`,
        });
      } else if (data.warning) {
        setActionBanner({
          kind: "warning",
          text: `${data.message} ${data.warning}`,
        });
        await onRefresh();
      } else {
        setActionBanner({
          kind: "success",
          text:
            data.message ||
            `Successfully deleted "${confirmDeleteDoc.title}" (${confirmDeleteDoc.edition}).`,
        });
        await onRefresh();
      }
    } catch {
      setActionBanner({
        kind: "error",
        text: "Network error while deleting document.",
      });
    } finally {
      setDeleting(false);
      setConfirmDeleteDoc(null);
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

  const categoryFilterPills: Array<{ value: string; label: string }> = [
    { value: "all", label: t.allCategories },
    { value: "boq", label: "BOQ" },
    { value: "architectural_manual", label: "Architectural Manual" },
    { value: "technical_spec", label: "Technical Specifications" },
    { value: "material_spec", label: "Material Specifications" },
    { value: "electrical_manual", label: "Electrical / MEP" },
    { value: "furniture_spec", label: "Furniture Specs" },
    { value: "construction_drawing", label: "Construction Drawings" },
    { value: "other", label: "Other Documents" },
  ];

  return (
    <div className="space-y-6">
      {/* Header + Role Badge */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{t.title}</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-1">{t.subtitle}</p>
        </div>

        {isOwner ? (
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30">
            <ShieldCheck className="h-3.5 w-3.5" />
            Super Admin — Upload & Manage Enabled
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
            <ShieldCheck className="h-3.5 w-3.5 text-teal-500" />
            Branch Read-Only View
          </span>
        )}
      </div>

      {/* Global Action Status Banner (Batch Upload / Archive / Delete Feedback) */}
      {actionBanner && (
        <div
          className={`rounded-2xl border px-4 py-3 text-xs sm:text-sm flex items-start justify-between gap-3 ${
            actionBanner.kind === "success"
              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : actionBanner.kind === "warning"
              ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              : "border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300"
          }`}
        >
          <div className="flex items-start gap-2">
            {actionBanner.kind === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : actionBanner.kind === "warning" ? (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span>{actionBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionBanner(null)}
            className="p-0.5 hover:opacity-70 cursor-pointer shrink-0"
            aria-label="Dismiss message"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Branch Read-Only Notice */}
      {!isOwner && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-teal-500 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold text-sm">{t.readOnlyLibraryTitle}</div>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                {t.readOnlyLibraryDesc}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Owner-Only Multi-PDF & Dedicated Multi-BOQ Batch Upload Workspace */}
      {isOwner && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-6 space-y-4 shadow-sm">
          {/* Upload Mode Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 text-xs">
              <button
                type="button"
                onClick={() => setUploadTab("multi_pdf")}
                className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                  uploadTab === "multi_pdf"
                    ? "bg-teal-600 text-white shadow-sm"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <FileUp className="h-3.5 w-3.5" />
                {t.tabMultiPdf}
              </button>
              <button
                type="button"
                onClick={() => {
                  setUploadTab("multi_boq");
                  setDefaultAutoVision(true);
                }}
                className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                  uploadTab === "multi_boq"
                    ? "bg-amber-600 text-white shadow-sm"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Table2 className="h-3.5 w-3.5" />
                {t.tabMultiBoq}
              </button>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={defaultAutoVision}
                onChange={(e) => setDefaultAutoVision(e.target.checked)}
                className="rounded accent-teal-600"
              />
              <Sparkles className="h-3.5 w-3.5 text-teal-500" />
              <span>
                {uploadTab === "multi_boq"
                  ? "Gemini Vision OCR for scanned BOQ tables (recommended)"
                  : "Auto Vision OCR (scanned pages, BOQs, drawings & material boards)"}
              </span>
            </label>
          </div>

          <div
            className={`rounded-xl border px-3.5 py-2 text-xs ${
              uploadTab === "multi_boq"
                ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                : "border-teal-500/25 bg-teal-500/10 text-teal-700 dark:text-teal-300"
            }`}
          >
            {uploadTab === "multi_boq"
              ? "Dedicated BOQ Batch Upload: Every BOQ PDF is kept as a separate document and never overwrites existing BOQs. Extracts Item Number, Description, Unit, Quantity, Rate, and Total (including scanned BOQ PDFs via Gemini Vision OCR)."
              : t.newVersionHint}
          </div>

          {nextEditionPreset && (
            <div className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-3.5 py-2 text-xs text-indigo-700 dark:text-indigo-300 flex items-center justify-between gap-2">
              <span>
                <strong>Next Edition Ready:</strong> The next PDF you select will be assigned to{" "}
                <strong>{nextEditionPreset.documentFamily}</strong> as{" "}
                <strong>
                  v{nextEditionPreset.versionNumber} ({nextEditionPreset.edition})
                </strong>
                .
              </span>
              <button
                type="button"
                onClick={() => setNextEditionPreset(null)}
                className="p-0.5 hover:opacity-70 cursor-pointer"
                aria-label="Clear edition preset"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {banks.length === 0 ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-600 dark:text-amber-300 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>Create a bank profile under My Banks before uploading PDFs.</span>
            </div>
          ) : (
            <>
              {/* Batch Defaults Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Default Bank for New Files *
                  </label>
                  <select
                    value={effectiveDefaultBankId}
                    onChange={(e) => setDefaultBankId(e.target.value)}
                    disabled={isBatchRunning}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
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
                    Assign Scope / Branch
                  </label>
                  <select
                    value={defaultBranchId}
                    onChange={(e) => setDefaultBranchId(e.target.value)}
                    disabled={isBatchRunning}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
                  >
                    <option value="library">Shared Library (link per package)</option>
                    {branches.map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.bankName} · {br.name} ({br.branchCode})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Default Version Status
                  </label>
                  <select
                    value={defaultLifecycle}
                    onChange={(e) =>
                      setDefaultLifecycle(e.target.value as DocumentLifecycleStatus)
                    }
                    disabled={isBatchRunning}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
                  >
                    <option value="latest">{t.statusLatest}</option>
                    <option value="archived">{t.statusArchived}</option>
                    <option value="draft">{t.statusDraft}</option>
                  </select>
                </div>

                <div className="flex items-end">
                  <button
                    type="button"
                    disabled={isBatchRunning}
                    onClick={() => multiFileInputRef.current?.click()}
                    className={`w-full rounded-xl border px-3 py-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition disabled:opacity-50 ${
                      uploadTab === "multi_boq"
                        ? "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
                        : "border-teal-500/50 bg-teal-500/10 text-teal-700 dark:text-teal-300 hover:bg-teal-500/20"
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {uploadTab === "multi_boq"
                      ? t.chooseMultipleBoqs
                      : t.chooseMultiplePdfs}
                  </button>
                </div>
              </div>

              {/* Multi-File Drag & Drop Zone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!isBatchRunning) setIsDraggingOver(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDraggingOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDraggingOver(false);
                  if (!isBatchRunning && e.dataTransfer.files?.length > 0) {
                    addFilesToQueue(e.dataTransfer.files);
                  }
                }}
                onClick={() => {
                  if (!isBatchRunning) multiFileInputRef.current?.click();
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && !isBatchRunning) {
                    e.preventDefault();
                    multiFileInputRef.current?.click();
                  }
                }}
                className={`rounded-2xl border-2 border-dashed p-6 text-center transition cursor-pointer ${
                  isDraggingOver
                    ? uploadTab === "multi_boq"
                      ? "border-amber-500 bg-amber-500/15 scale-[1.005]"
                      : "border-teal-500 bg-teal-500/15 scale-[1.005]"
                    : "border-[var(--border-subtle)] hover:border-teal-500/60 bg-[var(--bg-elevated)]/60"
                }`}
              >
                <input
                  ref={multiFileInputRef}
                  type="file"
                  accept="application/pdf,.pdf,.xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  multiple
                  disabled={isBatchRunning}
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      addFilesToQueue(e.target.files);
                      e.target.value = "";
                    }
                  }}
                  className="hidden"
                />
                {uploadTab === "multi_boq" ? (
                  <Table2 className="h-8 w-8 mx-auto text-amber-500 mb-2" />
                ) : (
                  <FileUp className="h-8 w-8 mx-auto text-teal-500 mb-2" />
                )}
                <div className="font-semibold text-sm">
                  {uploadTab === "multi_boq"
                    ? t.chooseMultipleBoqs
                    : t.chooseMultiplePdfs}
                </div>
                <div className="text-xs text-[var(--text-secondary)] mt-1 max-w-xl mx-auto">
                  {uploadTab === "multi_boq"
                    ? t.dropMultipleBoqHint
                    : t.dropMultipleHint}
                </div>
              </div>

              {/* Datalist of existing document families for easy version grouping */}
              <datalist id="botbuddy-all-families">
                {allFamiliesList.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>

              {/* Pending & Active Upload Queue List */}
              {queue.length > 0 && (
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                      <span>
                        {t.pendingQueueTitle} ({queueStats.total})
                      </span>
                      {checkingDuplicates && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-normal text-teal-600 dark:text-teal-300">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Checking duplicates...
                        </span>
                      )}
                      {queueStats.success > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10px]">
                          {queueStats.success} Ready
                        </span>
                      )}
                      {queueStats.duplicate > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10px]">
                          {queueStats.duplicate} Duplicate Skipped
                        </span>
                      )}
                      {queueStats.failed > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-red-500/15 text-red-500 text-[10px]">
                          {queueStats.failed} Failed
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {queueStats.failed > 0 && !isBatchRunning && (
                        <button
                          type="button"
                          onClick={handleRetryFailed}
                          className="px-3 py-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {t.retryFailed} ({queueStats.failed})
                        </button>
                      )}
                      {(queueStats.success > 0 || queueStats.duplicate > 0) &&
                        !isBatchRunning && (
                          <button
                            type="button"
                            onClick={handleClearFinished}
                            className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-xs font-medium cursor-pointer"
                          >
                            {t.clearFinished}
                          </button>
                        )}
                      <button
                        type="button"
                        disabled={isBatchRunning || queueStats.pending === 0}
                        onClick={handleStartBatchUpload}
                        className="px-4 py-2 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-md cursor-pointer"
                      >
                        {isBatchRunning ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileUp className="h-3.5 w-3.5" />
                        )}
                        {isBatchRunning
                          ? `Uploading (${queueStats.success + queueStats.failed + queueStats.duplicate}/${queueStats.total})...`
                          : `${t.startBatchUpload} (${queueStats.pending})`}
                      </button>
                    </div>
                  </div>

                  {/* Per-File Queue Rows */}
                  <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
                    {queue.map((item) => {
                      const editable =
                        !isBatchRunning &&
                        (item.status === "pending" ||
                          item.status === "checking" ||
                          item.status === "failed" ||
                          item.status === "duplicate");

                      return (
                        <div
                          key={item.id}
                          className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                            item.status === "success"
                              ? "border-emerald-500/35 bg-emerald-500/5"
                              : item.status === "failed"
                              ? "border-red-500/35 bg-red-500/5"
                              : item.status === "duplicate"
                              ? "border-amber-500/35 bg-amber-500/5"
                              : item.status === "uploading"
                              ? "border-teal-500/50 bg-teal-500/5"
                              : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]/50"
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                {item.category === "boq" ? (
                                  <Table2 className="h-4 w-4 text-amber-500 shrink-0" />
                                ) : (
                                  <FileText className="h-4 w-4 text-teal-500 shrink-0" />
                                )}
                                <span className="font-semibold text-xs sm:text-sm truncate">
                                  {item.file.name}
                                </span>
                                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                                  {formatBytes(item.file.size)}
                                </span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                                  {getShortCategoryLabel(item.category)}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                  item.status === "success"
                                    ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-300"
                                    : item.status === "failed"
                                    ? "bg-red-500/20 text-red-500"
                                    : item.status === "duplicate"
                                    ? "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                                    : item.status === "uploading"
                                    ? "bg-teal-500/20 text-teal-700 dark:text-teal-300"
                                    : "bg-slate-500/15 text-[var(--text-secondary)]"
                                }`}
                              >
                                {item.status}
                              </span>
                              {item.status !== "uploading" && (
                                <button
                                  type="button"
                                  onClick={() => removeQueueItem(item.id)}
                                  title={t.removeFromQueue}
                                  className="p-1 rounded-lg text-[var(--text-secondary)] hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                                >
                                  <X className="h-4 w-4" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Editable Per-File Metadata Grid */}
                          {editable && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 text-xs">
                              <input
                                type="text"
                                value={item.title}
                                onChange={(e) =>
                                  updateQueueItem(item.id, { title: e.target.value })
                                }
                                placeholder="Document Title"
                                aria-label="Document Title"
                                className="lg:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs outline-none focus:border-teal-500"
                              />
                              <select
                                value={item.bankId}
                                onChange={(e) => {
                                  const nextBank = e.target.value;
                                  updateQueueItem(item.id, { bankId: nextBank });
                                  void runPreflightDuplicateCheck([
                                    { ...item, bankId: nextBank, status: "pending" },
                                  ]);
                                }}
                                aria-label="Bank"
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs outline-none focus:border-teal-500"
                              >
                                {banks.map((b) => (
                                  <option key={b.id} value={b.id}>
                                    {b.name}
                                  </option>
                                ))}
                              </select>
                              <select
                                value={item.category}
                                onChange={(e) =>
                                  updateQueueItem(item.id, {
                                    category: e.target.value as DocumentCategory,
                                    enableAutoVision:
                                      e.target.value === "boq" ? true : item.enableAutoVision,
                                  })
                                }
                                aria-label="Document Type"
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs outline-none focus:border-teal-500"
                              >
                                {DOCUMENT_CATEGORIES.map((cat) => (
                                  <option key={cat.value} value={cat.value}>
                                    {getShortCategoryLabel(cat.value)}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                list="botbuddy-all-families"
                                value={item.documentFamily}
                                onChange={(e) => {
                                  const fam = e.target.value;
                                  const match = (
                                    existingFamiliesByBank.get(item.bankId) || []
                                  ).find((f) => f.family.toLowerCase() === fam.trim().toLowerCase());
                                  updateQueueItem(item.id, {
                                    documentFamily: fam,
                                    ...(match
                                      ? { versionNumber: String(match.maxVersion + 1) }
                                      : {}),
                                  });
                                }}
                                placeholder="Document Family"
                                aria-label="Document Family"
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs outline-none focus:border-teal-500"
                              />
                              <div className="flex gap-1.5">
                                <input
                                  type="text"
                                  value={item.edition}
                                  onChange={(e) =>
                                    updateQueueItem(item.id, { edition: e.target.value })
                                  }
                                  placeholder="Edition / Rev"
                                  aria-label="Edition"
                                  className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs outline-none focus:border-teal-500"
                                />
                                <input
                                  type="number"
                                  min={1}
                                  max={999}
                                  value={item.versionNumber}
                                  onChange={(e) =>
                                    updateQueueItem(item.id, {
                                      versionNumber: e.target.value,
                                    })
                                  }
                                  title="Version Number"
                                  aria-label="Version Number"
                                  className="w-12 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1.5 text-xs font-mono text-center outline-none focus:border-teal-500"
                                />
                              </div>
                            </div>
                          )}

                          {/* Individual File Progress Bar & Status Line */}
                          {item.status === "uploading" && (
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between text-[11px] text-teal-700 dark:text-teal-300 font-medium">
                                <span className="flex items-center gap-1.5 truncate">
                                  <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                                  <span className="truncate">{item.stage}</span>
                                </span>
                                <span className="font-mono shrink-0">
                                  {item.progressPercent}%
                                </span>
                              </div>
                              <div className="w-full h-2 rounded-full bg-black/15 dark:bg-white/10 overflow-hidden">
                                <div
                                  className="h-full bg-gradient-to-r from-teal-500 to-emerald-400 transition-all duration-300"
                                  style={{ width: `${item.progressPercent}%` }}
                                />
                              </div>
                            </div>
                          )}

                          {item.status === "success" && item.resultSummary && (
                            <div className="text-[11px] text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              <span>Uploaded & indexed: {item.resultSummary}</span>
                            </div>
                          )}

                          {item.status === "duplicate" && item.resultSummary && (
                            <div className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              <span>{item.resultSummary}</span>
                            </div>
                          )}

                          {item.status === "failed" && item.errorMessage && (
                            <div className="text-[11px] text-red-600 dark:text-red-300 flex items-center gap-1.5">
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              <span>{item.errorMessage}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Searchable Document Management Section (Filters + Table/Cards) */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="h-4 w-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={tableQuery}
              onChange={(e) => setTableQuery(e.target.value)}
              placeholder={t.filterTablePlaceholder}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-9 pr-3 py-2 text-xs sm:text-sm outline-none focus:border-teal-500"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={filterBankId}
              onChange={(e) => setFilterBankId(e.target.value)}
              aria-label="Filter by Bank"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
            >
              <option value="all">
                {t.allBanks} ({documents.length})
              </option>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({documents.filter((d) => d.bankId === b.id).length})
                </option>
              ))}
            </select>

            {isOwner && branches.length > 0 && (
              <select
                value={filterBranchId}
                onChange={(e) => setFilterBranchId(e.target.value)}
                aria-label="Filter by Branch"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
              >
                <option value="all">All Scopes / Branches</option>
                <option value="library">Shared Library</option>
                {branches.map((br) => (
                  <option key={br.id} value={br.id}>
                    {br.name} ({br.branchCode})
                  </option>
                ))}
              </select>
            )}

            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5 text-xs">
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
                  className={`px-2.5 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                    filterLifecycle === val
                      ? "bg-teal-600 text-white"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onRefresh()}
              className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="Refresh documents"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Category Filter Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {categoryFilterPills.map((pill) => {
            const count = categoryCounts[pill.value] || 0;
            const active = filterCategory === pill.value;
            return (
              <button
                key={pill.value}
                type="button"
                onClick={() => setFilterCategory(pill.value)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold border whitespace-nowrap transition cursor-pointer ${
                  active
                    ? pill.value === "boq"
                      ? "bg-amber-600 text-white border-amber-600"
                      : "bg-teal-600 text-white border-teal-600"
                    : "bg-[var(--bg-elevated)]/60 border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {pill.label} ({count})
              </button>
            );
          })}
        </div>

        {/* Desktop Table View */}
        <div className="hidden lg:block rounded-xl border border-[var(--border-subtle)] overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-[var(--bg-elevated)] text-[var(--text-secondary)] text-[11px] uppercase tracking-wide">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">{t.colDocumentName}</th>
                <th className="px-3 py-2.5 font-semibold">{t.colBank}</th>
                <th className="px-3 py-2.5 font-semibold">{t.colDocType}</th>
                <th className="px-3 py-2.5 font-semibold">{t.colEditionVersion}</th>
                <th className="px-3 py-2.5 font-semibold">{t.colUploadDate}</th>
                <th className="px-3 py-2.5 font-semibold">{t.colStatus}</th>
                <th className="px-3 py-2.5 font-semibold text-right">{t.colFileSize}</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">{t.colActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredDocuments.map((doc) => {
                const pct =
                  doc.pageCount > 0
                    ? Math.min(100, Math.round((doc.processedPages / doc.pageCount) * 100))
                    : 0;
                const activeOp = isDocumentActivelyProcessing(doc);
                const isExcel =
                  doc.sourceFormat === "xls" || doc.sourceFormat === "xlsx";
                return (
                  <tr key={doc.id} className="hover:bg-[var(--bg-elevated)]/40 transition">
                    <td className="px-3.5 py-3 max-w-[280px]">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div
                          className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                            isExcel
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                              : doc.category === "boq"
                              ? "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                              : "bg-teal-500/15 text-teal-600 dark:text-teal-300"
                          }`}
                        >
                          {isExcel ? (
                            <FileSpreadsheet className="h-4 w-4" />
                          ) : doc.category === "boq" ? (
                            <Table2 className="h-4 w-4" />
                          ) : (
                            <FileText className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text-primary)] truncate" title={doc.title}>
                            {doc.title}
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)] truncate flex items-center gap-1.5">
                            {isExcel && (
                              <span className="px-1 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[9px] font-bold uppercase">
                                {doc.sourceFormat}
                              </span>
                            )}
                            <span>
                              {isExcel
                                ? `${doc.worksheetCount || doc.pageCount} sheets`
                                : `${doc.pageCount}p`}{" "}
                              · {doc.chunkCount} chunks
                              {(doc.boqItemCount || 0) > 0
                                ? ` · ${doc.boqItemCount} BOQ rows`
                                : ""}
                            </span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <div className="flex flex-col gap-0.5">
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-600 dark:text-teal-300 border border-teal-500/25 w-fit">
                          {doc.bankName}
                        </span>
                        {doc.branchName && (
                          <span className="text-[10px] text-[var(--text-secondary)] font-medium">
                            {doc.branchName} ({doc.branchCode})
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          doc.category === "boq"
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                            : "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/20"
                        }`}
                      >
                        {getShortCategoryLabel(doc.category)}
                      </span>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                            doc.lifecycleStatus === "latest"
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                              : doc.lifecycleStatus === "archived"
                              ? "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                              : "bg-purple-500/15 text-purple-600 dark:text-purple-300"
                          }`}
                        >
                          {doc.lifecycleStatus}
                        </span>
                        <span className="font-mono text-[11px]">
                          v{doc.versionNumber} · {doc.edition}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-[11px] text-[var(--text-secondary)]">
                      {new Date(doc.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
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
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-right font-mono text-[11px] text-[var(--text-secondary)]">
                      {formatBytes(doc.fileSizeBytes)}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            isExcel
                              ? setDetailsModal({ id: doc.id, sheet: 1 })
                              : onOpenViewer({
                                  id: doc.id,
                                  title: doc.title,
                                  bankName: doc.bankName,
                                  page: 1,
                                })
                          }
                          title={isExcel ? "View Excel Worksheets" : t.openViewer}
                          className={`px-2.5 py-1.5 rounded-lg text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                            isExcel
                              ? "bg-emerald-600 hover:bg-emerald-500"
                              : "bg-teal-600 hover:bg-teal-500"
                          }`}
                        >
                          {isExcel ? <Table2 className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                          {isExcel ? "Sheets" : "PDF"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailsModal({ id: doc.id })}
                          title={t.viewDetails}
                          className="px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Info className="h-3 w-3 text-teal-500" />
                          {t.viewDetails}
                        </button>

                        {isOwner && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setUploadTab(
                                  doc.category === "boq" ? "multi_boq" : "multi_pdf"
                                );
                                setDefaultBankId(doc.bankId);
                                setNextEditionPreset({
                                  bankId: doc.bankId,
                                  documentFamily: doc.documentFamily || doc.title,
                                  category: doc.category,
                                  versionNumber: String((doc.versionNumber || 1) + 1),
                                  edition:
                                    doc.category === "boq"
                                      ? `BOQ Rev ${(doc.versionNumber || 1) + 1}`
                                      : `Edition v${(doc.versionNumber || 1) + 1}`,
                                });
                                window.scrollTo({ top: 0, behavior: "smooth" });
                              }}
                              title={t.replaceFile}
                              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 cursor-pointer"
                            >
                              <Plus className="h-3.5 w-3.5 text-teal-500" />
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
                              title={
                                doc.lifecycleStatus === "latest"
                                  ? t.archiveEdition
                                  : t.markAsLatest
                              }
                              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-amber-500/50 disabled:opacity-40 cursor-pointer"
                            >
                              {updatingLifecycleId === doc.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Archive className="h-3.5 w-3.5 text-amber-500" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={reindexingId === doc.id}
                              onClick={() => handleSafeReindex(doc)}
                              title={t.reprocessDoc}
                              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 disabled:opacity-40 cursor-pointer"
                            >
                              {reindexingId === doc.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-500" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5 text-teal-500" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={activeOp}
                              onClick={() => setConfirmDeleteDoc(doc)}
                              title={activeOp ? t.deleteWarningActive : t.deletePdf}
                              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-red-500/50 hover:text-red-500 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {filteredDocuments.length === 0 && (
                <tr>
                  <td
                    colSpan={8}
                    className="px-4 py-10 text-center text-sm text-[var(--text-secondary)]"
                  >
                    {documents.length === 0
                      ? UI_COPY[language].dashboard.noDocsYet
                      : "No documents match the selected search and filters."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Card View (< lg) */}
        <div className="lg:hidden space-y-3">
          {filteredDocuments.map((doc) => {
            const pct =
              doc.pageCount > 0
                ? Math.min(100, Math.round((doc.processedPages / doc.pageCount) * 100))
                : 0;
            const activeOp = isDocumentActivelyProcessing(doc);
            const isExcel = doc.sourceFormat === "xls" || doc.sourceFormat === "xlsx";
            return (
              <div
                key={doc.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-sm break-words">{doc.title}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-teal-500/15 text-teal-600 dark:text-teal-300">
                    {doc.bankName}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase ${
                      doc.lifecycleStatus === "latest"
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                        : "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {doc.lifecycleStatus}
                  </span>
                </div>

                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--text-secondary)]">
                  <span>{getShortCategoryLabel(doc.category)}</span>
                  <span className="font-mono">
                    v{doc.versionNumber} · {doc.edition}
                  </span>
                  <span className="font-mono">{formatBytes(doc.fileSizeBytes)}</span>
                  <span>
                    <Layers className="h-3 w-3 inline mr-0.5" />
                    {doc.pageCount}p
                  </span>
                  <span>{new Date(doc.createdAt).toLocaleDateString()}</span>
                  <span className="font-semibold">
                    {doc.status === "ready"
                      ? t.statusReady
                      : doc.status === "failed"
                      ? t.statusFailed
                      : `${t.statusProcessing} (${pct}%)`}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      isExcel
                        ? setDetailsModal({ id: doc.id, sheet: 1 })
                        : onOpenViewer({
                            id: doc.id,
                            title: doc.title,
                            bankName: doc.bankName,
                            page: 1,
                          })
                    }
                    className={`px-3 py-1.5 rounded-lg text-white text-xs font-semibold inline-flex items-center gap-1 ${
                      isExcel ? "bg-emerald-600" : "bg-teal-600"
                    }`}
                  >
                    {isExcel ? <Table2 className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {isExcel ? "View Sheets" : t.openViewer}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailsModal({ id: doc.id })}
                    className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Info className="h-3.5 w-3.5 text-teal-500" />
                    {t.viewDetails}
                  </button>
                  {isOwner && (
                    <>
                      <button
                        type="button"
                        disabled={updatingLifecycleId === doc.id}
                        onClick={() =>
                          handleToggleLifecycle(
                            doc,
                            doc.lifecycleStatus === "latest" ? "archived" : "latest"
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-medium inline-flex items-center gap-1"
                      >
                        <Archive className="h-3.5 w-3.5 text-amber-500" />
                        {doc.lifecycleStatus === "latest"
                          ? t.archiveEdition
                          : t.markAsLatest}
                      </button>
                      <button
                        type="button"
                        disabled={activeOp}
                        onClick={() => setConfirmDeleteDoc(doc)}
                        className="px-2.5 py-1.5 rounded-lg border border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300 text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t.deletePdf}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {filteredDocuments.length === 0 && (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-xs text-[var(--text-secondary)]">
              No documents match the selected search and filters.
            </div>
          )}
        </div>
      </div>

      {/* Full-Text Search Inside Documents (Keywords, BOQ Items, Sections, Pages) */}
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
                {d.bankName} — {d.title} (v{d.versionNumber})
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
              {searching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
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
              {searchResults.map((hit) => {
                const isExcelHit = hit.sourceType === "excel_sheet";
                return (
                <button
                  key={`${hit.documentId}:${hit.pageNumber}`}
                  type="button"
                  onClick={() =>
                    isExcelHit
                      ? setDetailsModal({ id: hit.documentId, sheet: hit.pageNumber })
                      : onOpenViewer({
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
                    </div>
                    <span
                      className={`font-mono font-semibold ${
                        isExcelHit
                          ? "text-emerald-600 dark:text-emerald-300"
                          : "text-amber-600 dark:text-amber-300"
                      }`}
                    >
                      {isExcelHit
                        ? `Sheet: ${hit.worksheetName || `#${hit.pageNumber}`}`
                        : `PDF Page ${hit.pageNumber}${hit.pageLabel ? ` · ${hit.pageLabel}` : ""}`}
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
                );
              })}
              {searchResults.length === 0 && (
                <p className="text-xs text-[var(--text-secondary)] py-3 text-center">
                  No pages matched your query.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Document Details & Excel Worksheet Modal */}
      {detailsModal && (
        <DocumentDetailsModal
          documentId={detailsModal.id}
          initialSheet={detailsModal.sheet ?? null}
          language={language}
          onClose={() => setDetailsModal(null)}
          onOpenViewer={onOpenViewer}
        />
      )}

      {/* Owner-Only Safe Delete PDF Confirmation Modal */}
      {isOwner && confirmDeleteDoc && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl bg-[var(--bg-surface)] border border-red-500/30 p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-xl bg-red-500/15 text-red-500 flex items-center justify-center shrink-0">
                <Trash2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-base text-red-500">
                  {t.deletePdf}?
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  This action cannot be undone.
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 space-y-1 text-xs">
              <div className="font-bold text-sm text-[var(--text-primary)] break-words">
                {confirmDeleteDoc.title}
              </div>
              <div className="text-[var(--text-secondary)]">
                Bank: <strong className="text-[var(--text-primary)]">{confirmDeleteDoc.bankName}</strong> ·{" "}
                {getShortCategoryLabel(confirmDeleteDoc.category)}
              </div>
              <div className="text-[var(--text-secondary)] font-mono">
                v{confirmDeleteDoc.versionNumber} · {confirmDeleteDoc.edition} ({confirmDeleteDoc.lifecycleStatus.toUpperCase()})
              </div>
              <div className="text-[var(--text-secondary)]">
                {formatBytes(confirmDeleteDoc.fileSizeBytes)} · {confirmDeleteDoc.pageCount} page(s) · {confirmDeleteDoc.chunkCount} chunk(s)
                {(confirmDeleteDoc.boqItemCount || 0) > 0
                  ? ` · ${confirmDeleteDoc.boqItemCount} BOQ item(s)`
                  : ""}
              </div>
            </div>

            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Only this selected document will be removed, including its private PDF file, page thumbnails/previews, text chunks, vector embeddings, and exclusive BOQ items.{" "}
              <strong className="text-[var(--text-primary)]">
                Other documents and archived/latest versions will remain completely intact.
              </strong>
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDeleteDoc(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] text-xs sm:text-sm font-medium cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDeleteConfirmed}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs sm:text-sm font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deleting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                {deleting ? "Deleting..." : t.deletePdf}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
