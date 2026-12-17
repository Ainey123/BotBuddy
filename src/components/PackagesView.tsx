"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  BookOpen,
  CheckCircle2,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  FileUp,
  FolderKanban,
  Info,
  Link2,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Ruler,
  Table2,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { uploadAndIndexPdf } from "@/lib/upload-pdf-client";
import type {
  BankRecord,
  BranchRecord,
  DocumentPackageRecord,
  DocumentRecord,
  Language,
  PackageDocRole,
  PackageStatus,
  UserProfile,
} from "@/types/botbuddy";

interface PackagesViewProps {
  user: UserProfile;
  isSuperAdmin: boolean;
  banks: BankRecord[];
  branches: BranchRecord[];
  documents: DocumentRecord[];
  packages: DocumentPackageRecord[];
  language: Language;
  initialBranchId?: string | null;
  onRefreshWorkspace: () => Promise<void>;
  onAskAboutPackage: (pkg: DocumentPackageRecord) => void;
  onOpenViewer: (doc: { id: string; title: string; bankName?: string; page?: number }) => void;
  onOpenDetails: (docId: string, sheet?: number) => void;
}

const ROLE_META: Record<
  PackageDocRole,
  {
    label: string;
    short: string;
    icon: React.ComponentType<{ className?: string }>;
    pillClass: string;
    accept: string;
    defaultCategory: "boq" | "architectural_manual" | "construction_drawing" | "other";
  }
> = {
  boq: {
    label: "BOQ Documents (PDF or Excel .xls / .xlsx)",
    short: "BOQ",
    icon: Table2,
    pillClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
    accept: ".pdf,.xls,.xlsx,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    defaultCategory: "boq",
  },
  lop: {
    label: "LOP / Working Drawings (PDF)",
    short: "LOP",
    icon: Ruler,
    pillClass: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
    accept: ".pdf,application/pdf",
    defaultCategory: "construction_drawing",
  },
  manual: {
    label: "Linked Bank Design Manual Edition",
    short: "MANUAL",
    icon: BookOpen,
    pillClass: "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30",
    accept: ".pdf,application/pdf",
    defaultCategory: "architectural_manual",
  },
  supporting: {
    label: "Supporting Documents",
    short: "SUPPORTING",
    icon: FileText,
    pillClass: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    accept: ".pdf,.xls,.xlsx,application/pdf",
    defaultCategory: "other",
  },
};

export function PackagesView({
  user,
  isSuperAdmin,
  banks,
  branches,
  documents,
  packages,
  language,
  initialBranchId,
  onRefreshWorkspace,
  onAskAboutPackage,
  onOpenViewer,
  onOpenDetails,
}: PackagesViewProps) {
  const [branchFilter, setBranchFilter] = useState(initialBranchId || "all");
  const [selectedPkgId, setSelectedPkgId] = useState<string>(
    packages[0]?.id || ""
  );
  const [detailPkg, setDetailPkg] = useState<DocumentPackageRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(
    null
  );

  // Create / Edit Package modal
  const [pkgModal, setPkgModal] = useState<{
    mode: "create" | "edit";
    pkg?: DocumentPackageRecord;
  } | null>(null);
  const [pBranchId, setPBranchId] = useState("");
  const [pTitle, setPTitle] = useState("");
  const [pRef, setPRef] = useState("");
  const [pDesc, setPDesc] = useState("");
  const [pManualId, setPManualId] = useState("");
  const [pStatus, setPStatus] = useState<PackageStatus>("active");
  const [savingPkg, setSavingPkg] = useState(false);

  // Inline upload or attach/replace
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTarget, setUploadTarget] = useState<{
    role: PackageDocRole;
    replaceDocId?: string | null;
  } | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [attachRole, setAttachRole] = useState<PackageDocRole | null>(null);
  const [attachDocId, setAttachDocId] = useState("");

  const filteredPackages = useMemo(() => {
    if (!isSuperAdmin) return packages;
    if (branchFilter === "all") return packages;
    return packages.filter((p) => p.branchId === branchFilter);
  }, [packages, branchFilter, isSuperAdmin]);

  const effectiveSelectedId = useMemo(() => {
    if (selectedPkgId && filteredPackages.some((p) => p.id === selectedPkgId)) {
      return selectedPkgId;
    }
    return filteredPackages[0]?.id || "";
  }, [selectedPkgId, filteredPackages]);

  const loadDetail = useCallback(async (pkgId: string) => {
    if (!pkgId) {
      setDetailPkg(null);
      return;
    }
    setLoadingDetail(true);
    try {
      const res = await fetch(`/api/packages/${pkgId}`);
      if (res.ok) {
        const d = await res.json();
        setDetailPkg(d.package || null);
      }
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (!effectiveSelectedId) return;
    fetch(`/api/packages/${effectiveSelectedId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && d?.package) setDetailPkg(d.package);
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [effectiveSelectedId]);

  const manualCandidatesForBranch = useCallback(
    (bankId: string) =>
      documents
        .filter(
          (d) =>
            d.bankId === bankId &&
            (d.category === "architectural_manual" || d.category === "electrical_manual") &&
            d.status !== "failed"
        )
        .sort((a, b) => (b.versionNumber || 1) - (a.versionNumber || 1)),
    [documents]
  );

  function openCreatePkg() {
    const defaultBr =
      (branchFilter !== "all" ? branches.find((b) => b.id === branchFilter) : null) ||
      branches[0];
    setPBranchId(defaultBr?.id || "");
    setPTitle("");
    setPRef("");
    setPDesc("");
    // IMPORTANT: Never auto-select an unrelated manual edition! Always default to empty.
    setPManualId("");
    setPStatus("active");
    setPkgModal({ mode: "create" });
  }

  function openEditPkg(pkg: DocumentPackageRecord) {
    setPBranchId(pkg.branchId);
    setPTitle(pkg.title);
    setPRef(pkg.projectRef);
    setPDesc(pkg.description);
    setPManualId(pkg.manualDocumentId || "");
    setPStatus(pkg.status);
    setPkgModal({ mode: "edit", pkg });
  }

  async function handleSavePkg(e: React.FormEvent) {
    e.preventDefault();
    if (!pkgModal || savingPkg) return;
    setSavingPkg(true);
    setBanner(null);
    try {
      const isCreate = pkgModal.mode === "create";
      const br = branches.find((b) => b.id === pBranchId);
      const url = isCreate ? "/api/packages" : `/api/packages/${pkgModal.pkg!.id}`;
      const body = isCreate
        ? {
            bankId: br?.bankId || banks[0]?.id,
            branchId: pBranchId,
            title: pTitle.trim(),
            projectRef: pRef.trim(),
            description: pDesc.trim(),
            manualDocumentId: pManualId || null,
            status: pStatus,
          }
        : {
            title: pTitle.trim(),
            projectRef: pRef.trim(),
            description: pDesc.trim(),
            manualDocumentId: pManualId || null,
            status: pStatus,
          };

      const res = await fetch(url, {
        method: isCreate ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ kind: "error", text: data.error || "Failed to save package." });
        return;
      }
      setPkgModal(null);
      setBanner({
        kind: "success",
        text: isCreate
          ? `Created package "${pTitle.trim()}".`
          : `Updated package "${pTitle.trim()}".`,
      });
      await onRefreshWorkspace();
      const targetId = isCreate ? data.package?.id : pkgModal.pkg!.id;
      if (targetId) {
        setSelectedPkgId(targetId);
        await loadDetail(targetId);
      }
    } finally {
      setSavingPkg(false);
    }
  }

  async function handleUpdateManualEdition(manualDocumentId: string) {
    if (!detailPkg || !isSuperAdmin) return;
    setBanner(null);
    const res = await fetch(`/api/packages/${detailPkg.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manualDocumentId: manualDocumentId || null }),
    });
    if (res.ok) {
      setBanner({
        kind: "success",
        text: manualDocumentId
          ? "Updated linked Bank Design Manual edition for this package."
          : "Cleared Bank Design Manual link for this package.",
      });
      await Promise.all([loadDetail(detailPkg.id), onRefreshWorkspace()]);
    } else {
      const d = await res.json().catch(() => ({}));
      setBanner({ kind: "error", text: d.error || "Failed to update manual edition." });
    }
  }

  async function handleArchiveOrDeletePkg(pkg: DocumentPackageRecord, action: "archive" | "delete") {
    setBanner(null);
    if (action === "delete") {
      if (
        !window.confirm(
          `Delete package "${pkg.title}"? Underlying PDFs/Excel workbooks will NOT be deleted.`
        )
      ) {
        return;
      }
      const res = await fetch(`/api/packages/${pkg.id}`, { method: "DELETE" });
      if (res.ok) {
        setBanner({ kind: "success", text: `Deleted package "${pkg.title}".` });
        setDetailPkg(null);
        await onRefreshWorkspace();
      }
      return;
    }
    const nextStatus = pkg.status === "archived" ? "active" : "archived";
    const res = await fetch(`/api/packages/${pkg.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    if (res.ok) {
      setBanner({
        kind: "success",
        text: `Package "${pkg.title}" marked ${nextStatus}.`,
      });
      await Promise.all([loadDetail(pkg.id), onRefreshWorkspace()]);
    }
  }

  async function handleUnlinkDoc(documentId: string, docRole: PackageDocRole) {
    if (!detailPkg || !isSuperAdmin) return;
    const res = await fetch(
      `/api/packages/${detailPkg.id}/documents?documentId=${encodeURIComponent(
        documentId
      )}&docRole=${encodeURIComponent(docRole)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      setBanner({ kind: "success", text: "Document unlinked from package (file preserved)." });
      await Promise.all([loadDetail(detailPkg.id), onRefreshWorkspace()]);
    }
  }

  async function handleAttachExisting() {
    if (!detailPkg || !attachRole || !attachDocId) return;
    const res = await fetch(`/api/packages/${detailPkg.id}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentId: attachDocId, docRole: attachRole }),
    });
    if (res.ok) {
      setAttachRole(null);
      setAttachDocId("");
      setBanner({ kind: "success", text: "Document linked to package." });
      await Promise.all([loadDetail(detailPkg.id), onRefreshWorkspace()]);
    } else {
      const d = await res.json().catch(() => ({}));
      setBanner({ kind: "error", text: d.error || "Failed to link document." });
    }
  }

  async function handleFileUpload(file: File | null) {
    if (!file || !detailPkg || !uploadTarget || !isSuperAdmin) return;
    setBanner(null);
    const lower = file.name.toLowerCase();
    const isExcel = lower.endsWith(".xls") || lower.endsWith(".xlsx");
    try {
      let newDocId = "";
      if (isExcel) {
        setUploadStatus(`Parsing & indexing Excel BOQ "${file.name}"...`);
        const fd = new FormData();
        fd.append("file", file);
        fd.append("bankId", detailPkg.bankId);
        fd.append("branchId", detailPkg.branchId);
        fd.append("packageId", detailPkg.id);
        fd.append("docRole", uploadTarget.role);
        fd.append("title", file.name.replace(/\.xlsx?$/i, "").trim());
        const res = await fetch("/api/documents/excel-upload", {
          method: "POST",
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Excel BOQ upload failed.");
        newDocId = data.documentId;
      } else {
        const result = await uploadAndIndexPdf({
          file,
          userId: user.id,
          bankId: detailPkg.bankId,
          branchId: uploadTarget.role === "manual" ? null : detailPkg.branchId,
          packageId: uploadTarget.replaceDocId ? null : detailPkg.id,
          docRole: uploadTarget.role,
          category: ROLE_META[uploadTarget.role].defaultCategory,
          enableAutoVision: true,
          onProgress: (p) => setUploadStatus(`${file.name}: ${p.stage} (${p.percent}%)`),
        });
        newDocId = result.documentId;
      }

      if (uploadTarget.replaceDocId && newDocId) {
        await fetch(`/api/packages/${detailPkg.id}/documents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            documentId: newDocId,
            docRole: uploadTarget.role,
            replaceDocumentId: uploadTarget.replaceDocId,
          }),
        });
      }

      setBanner({
        kind: "success",
        text: uploadTarget.replaceDocId
          ? `Replaced ${ROLE_META[uploadTarget.role].short} file with "${file.name}" (previous file archived).`
          : `Uploaded and linked "${file.name}" to package "${detailPkg.title}".`,
      });
      await Promise.all([loadDetail(detailPkg.id), onRefreshWorkspace()]);
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Upload failed.",
      });
    } finally {
      setUploadStatus(null);
      setUploadTarget(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const activePkg =
    detailPkg && detailPkg.id === effectiveSelectedId
      ? detailPkg
      : filteredPackages.find((p) => p.id === effectiveSelectedId) || null;

  const modalSelectedBranch = branches.find((b) => b.id === pBranchId);
  const modalManualOptions = modalSelectedBranch
    ? manualCandidatesForBranch(modalSelectedBranch.bankId)
    : [];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            {isSuperAdmin
              ? "Branch Document Packages"
              : language === "ur"
              ? "Aap ki Branch ke Document Packages"
              : "Assigned Document Packages"}
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
            {isSuperAdmin
              ? "Link BOQ workbooks/PDFs, LOP working drawings, and the explicit Bank Design Manual edition for each branch project."
              : "View the linked BOQ, LOP working drawings, and Bank Design Manual edition assigned to your branch. Ask AI to cross-check them together."}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {isSuperAdmin && (
            <>
              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
              >
                <option value="all">All Branches ({packages.length})</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bankName} · {b.name} ({b.branchCode})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={branches.length === 0}
                onClick={openCreatePkg}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-md cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                Create Package
              </button>
            </>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-2xl border px-4 py-3 text-xs sm:text-sm flex items-start justify-between gap-3 ${
            banner.kind === "success"
              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300"
          }`}
        >
          <div className="flex items-start gap-2">
            {banner.kind === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span>{banner.text}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {uploadStatus && (
        <div className="rounded-2xl border border-teal-500/35 bg-teal-500/10 px-4 py-3 text-xs font-semibold text-teal-700 dark:text-teal-300 flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>{uploadStatus}</span>
        </div>
      )}

      {/* Hidden File Input for inline PDF/Excel uploads */}
      <input
        ref={fileInputRef}
        type="file"
        accept={uploadTarget ? ROLE_META[uploadTarget.role].accept : ".pdf,.xls,.xlsx"}
        onChange={(e) => void handleFileUpload(e.target.files?.[0] || null)}
        className="hidden"
      />

      {filteredPackages.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-10 text-center space-y-2">
          <FolderKanban className="h-8 w-8 mx-auto text-teal-500/70" />
          <p className="text-sm font-semibold">No document packages available</p>
          <p className="text-xs text-[var(--text-secondary)]">
            {isSuperAdmin
              ? "Create a branch package to link its BOQ, LOP working drawings, and Bank Design Manual edition."
              : "Your Super Admin has not assigned an active document package to your branch yet."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Package List */}
          <div className="lg:col-span-4 space-y-2.5">
            {filteredPackages.map((pkg) => {
              const selected = pkg.id === effectiveSelectedId;
              return (
                <button
                  key={pkg.id}
                  type="button"
                  onClick={() => {
                    setLoadingDetail(true);
                    setSelectedPkgId(pkg.id);
                  }}
                  className={`w-full text-left rounded-2xl border p-4 space-y-2 transition cursor-pointer ${
                    selected
                      ? "border-teal-500 bg-teal-500/10 shadow-sm"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/40"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-sm leading-snug">{pkg.title}</div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase shrink-0 ${
                        pkg.status === "active"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                          : "bg-slate-500/15 text-[var(--text-secondary)]"
                      }`}
                    >
                      {pkg.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {pkg.bankName} · {pkg.branchName} ({pkg.branchCode})
                    {pkg.projectRef ? ` · Ref: ${pkg.projectRef}` : ""}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10px] font-semibold">
                    <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300">
                      {pkg.boqCount} BOQ
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300">
                      {pkg.lopCount} LOP
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md ${
                        pkg.manualDocumentId
                          ? "bg-teal-500/15 text-teal-700 dark:text-teal-300"
                          : "bg-slate-500/15 text-[var(--text-secondary)]"
                      }`}
                    >
                      {pkg.manualDocumentId ? "Manual Linked" : "No Manual Linked"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Selected Package Detail */}
          <div className="lg:col-span-8">
            {activePkg && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-6 space-y-5 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[var(--border-subtle)]">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-lg font-bold">{activePkg.title}</h2>
                      {activePkg.projectRef && (
                        <span className="px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[11px] font-semibold">
                          {activePkg.projectRef}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)]">
                      {activePkg.bankName} · {activePkg.branchName} ({activePkg.branchCode})
                    </div>
                    {activePkg.description && (
                      <p className="text-xs text-[var(--text-secondary)] pt-1">
                        {activePkg.description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onAskAboutPackage(activePkg)}
                      className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Ask AI About Package
                    </button>
                    {isSuperAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditPkg(activePkg)}
                          className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 cursor-pointer"
                          title="Edit Package"
                        >
                          <Edit3 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleArchiveOrDeletePkg(activePkg, "archive")}
                          className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-amber-500/50 cursor-pointer"
                          title={activePkg.status === "archived" ? "Restore Package" : "Archive Package"}
                        >
                          <Archive className="h-4 w-4 text-amber-500" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleArchiveOrDeletePkg(activePkg, "delete")}
                          className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:text-red-500 cursor-pointer"
                          title="Delete Package"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Explicit Manual Edition Reference Selector */}
                <div className="rounded-xl border border-teal-500/30 bg-teal-500/5 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-xs font-bold flex items-center gap-1.5 text-teal-700 dark:text-teal-300">
                      <BookOpen className="h-4 w-4" />
                      Bank Design Manual Edition (Explicit Reference)
                    </div>
                    {activePkg.manualDocumentId && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenViewer({
                            id: activePkg.manualDocumentId!,
                            title: activePkg.manualDocumentTitle || "Design Manual",
                            bankName: activePkg.bankName,
                            page: 1,
                          })
                        }
                        className="text-[11px] font-semibold text-teal-600 dark:text-teal-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="h-3 w-3" />
                        Open Manual PDF
                      </button>
                    )}
                  </div>

                  {isSuperAdmin ? (
                    <select
                      value={activePkg.manualDocumentId || ""}
                      onChange={(e) => void handleUpdateManualEdition(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium outline-none focus:border-teal-500"
                    >
                      <option value="">
                        — None linked (select applicable edition manually) —
                      </option>
                      {manualCandidatesForBranch(activePkg.bankId).map((m) => (
                        <option key={m.id} value={m.id}>
                          [{m.lifecycleStatus.toUpperCase()}] {m.title} — {m.edition} (v
                          {m.versionNumber})
                        </option>
                      ))}
                    </select>
                  ) : activePkg.manualDocumentId ? (
                    <div className="text-xs font-semibold">
                      {activePkg.manualDocumentTitle} · {activePkg.manualDocumentEdition} (v
                      {activePkg.manualDocumentVersion || 1})
                    </div>
                  ) : (
                    <div className="text-xs text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      No Bank Design Manual edition is currently linked to this package. Ask Super Admin to assign one.
                    </div>
                  )}
                </div>

                {loadingDetail && (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
                    <Loader2 className="h-4 w-4 animate-spin text-teal-500" />
                    Loading linked package files...
                  </div>
                )}

                {/* Document Role Sections: BOQ, LOP, Supporting */}
                {(["boq", "lop", "supporting"] as PackageDocRole[]).map((role) => {
                  const meta = ROLE_META[role];
                  const Icon = meta.icon;
                  const roleLinks = (activePkg.documents || []).filter(
                    (l) => l.docRole === role
                  );
                  return (
                    <div
                      key={role}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 text-xs font-bold">
                          <Icon className="h-4 w-4 text-teal-500" />
                          <span>
                            {meta.label} ({roleLinks.length})
                          </span>
                        </div>
                        {isSuperAdmin && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(uploadStatus)}
                              onClick={() => {
                                setUploadTarget({ role, replaceDocId: null });
                                setTimeout(() => fileInputRef.current?.click(), 20);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                            >
                              <FileUp className="h-3 w-3" />
                              Upload
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAttachRole(attachRole === role ? null : role);
                                setAttachDocId("");
                              }}
                              className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Link2 className="h-3 w-3" />
                              Link Existing
                            </button>
                          </div>
                        )}
                      </div>

                      {isSuperAdmin && attachRole === role && (
                        <div className="flex gap-2 pt-1">
                          <select
                            value={attachDocId}
                            onChange={(e) => setAttachDocId(e.target.value)}
                            className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs outline-none"
                          >
                            <option value="">Select existing {activePkg.bankName} document...</option>
                            {documents
                              .filter(
                                (d) =>
                                  d.bankId === activePkg.bankId &&
                                  d.status !== "failed" &&
                                  !roleLinks.some((rl) => rl.documentId === d.id)
                              )
                              .map((d) => (
                                <option key={d.id} value={d.id}>
                                  [{(d.sourceFormat || "pdf").toUpperCase()}] {d.title} ({d.edition})
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            disabled={!attachDocId}
                            onClick={() => void handleAttachExisting()}
                            className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
                          >
                            Attach
                          </button>
                        </div>
                      )}

                      {roleLinks.length === 0 ? (
                        <div className="text-[11px] text-[var(--text-secondary)] italic">
                          No {meta.short} documents linked yet.
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {roleLinks.map((link) => {
                            const d = link.document;
                            const isExcel =
                              d.sourceFormat === "xls" || d.sourceFormat === "xlsx";
                            return (
                              <div
                                key={link.linkId}
                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                              >
                                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                  {isExcel ? (
                                    <FileSpreadsheet className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                                  ) : (
                                    <FileText className="h-4 w-4 text-teal-500 shrink-0 mt-0.5" />
                                  )}
                                  <div className="min-w-0">
                                    <div className="font-semibold truncate">{d.title}</div>
                                    <div className="text-[11px] text-[var(--text-secondary)] flex flex-wrap items-center gap-2 mt-0.5">
                                      <span className="px-1.5 py-0.2 rounded bg-[var(--bg-elevated)] font-mono text-[10px] font-bold uppercase">
                                        {(d.sourceFormat || "pdf").toUpperCase()}
                                      </span>
                                      <span>
                                        {isExcel
                                          ? `${d.worksheetCount || d.pageCount} worksheets`
                                          : `${d.pageCount} PDF pages`}
                                      </span>
                                      {(d.boqItemCount || 0) > 0 && (
                                        <span>· {d.boqItemCount} BOQ rows</span>
                                      )}
                                      <span>· {d.edition}</span>
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {isExcel ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenDetails(d.id, 1)}
                                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Table2 className="h-3 w-3" />
                                      View Sheets
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenViewer({
                                          id: d.id,
                                          title: d.title,
                                          bankName: d.bankName,
                                          page: 1,
                                        })
                                      }
                                      className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Eye className="h-3 w-3" />
                                      View PDF
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => onOpenDetails(d.id)}
                                    className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] cursor-pointer"
                                    title="Details"
                                  >
                                    <Info className="h-3.5 w-3.5 text-teal-500" />
                                  </button>
                                  {isSuperAdmin && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setUploadTarget({ role, replaceDocId: d.id });
                                          setTimeout(() => fileInputRef.current?.click(), 20);
                                        }}
                                        className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-amber-500/50 cursor-pointer"
                                        title="Replace File (archives old)"
                                      >
                                        <RefreshCw className="h-3.5 w-3.5 text-amber-500" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleUnlinkDoc(d.id, role)}
                                        className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:text-red-500 cursor-pointer"
                                        title="Unlink from Package"
                                      >
                                        <Unlink className="h-3.5 w-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CREATE / EDIT PACKAGE MODAL */}
      {pkgModal && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSavePkg}
            className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">
                {pkgModal.mode === "create" ? "Create Document Package" : "Edit Document Package"}
              </h3>
              <button type="button" onClick={() => setPkgModal(null)} className="cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              {pkgModal.mode === "create" && (
                <div>
                  <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                    Branch *
                  </label>
                  <select
                    required
                    value={pBranchId}
                    onChange={(e) => {
                      setPBranchId(e.target.value);
                      setPManualId("");
                    }}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.bankName} · {b.name} ({b.branchCode})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Package Title *
                </label>
                <input
                  required
                  minLength={2}
                  value={pTitle}
                  onChange={(e) => setPTitle(e.target.value)}
                  placeholder="e.g., UBL Midh Ranjha Branch — ABEP-2026"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                    Project Ref #
                  </label>
                  <input
                    value={pRef}
                    onChange={(e) => setPRef(e.target.value)}
                    placeholder="e.g., ABEP-2026"
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-mono outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                    Status
                  </label>
                  <select
                    value={pStatus}
                    onChange={(e) => setPStatus(e.target.value as PackageStatus)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                  >
                    <option value="active">Active</option>
                    <option value="draft">Draft</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Applicable Bank Design Manual Edition (Optional — Never Auto-Selected)
                </label>
                <select
                  value={pManualId}
                  onChange={(e) => setPManualId(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                >
                  <option value="">— None linked (select edition) —</option>
                  {modalManualOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      [{m.lifecycleStatus.toUpperCase()}] {m.title} — {m.edition} (v
                      {m.versionNumber})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Description / Notes
                </label>
                <textarea
                  rows={2}
                  value={pDesc}
                  onChange={(e) => setPDesc(e.target.value)}
                  placeholder="Renovation / construction project notes..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPkgModal(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPkg}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingPkg && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {pkgModal.mode === "create" ? "Create Package" : "Save Package"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
