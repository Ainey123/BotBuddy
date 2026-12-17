"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  Building2,
  CheckCircle2,
  Edit3,
  Eye,
  FileText,
  FolderKanban,
  KeyRound,
  Loader2,
  MapPin,
  MessageSquare,
  Package,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Table2,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type {
  AuditLogRecord,
  BankRecord,
  BranchRecord,
  BranchUserRecord,
  ConversationRecord,
  Language,
} from "@/types/botbuddy";

interface AdminDashboardViewProps {
  banks: BankRecord[];
  language: Language;
  onRefreshWorkspace: () => Promise<void>;
  onOpenBranchPackages: (branchId: string) => void;
  onOpenBranchDocuments: (branchId: string) => void;
  onInspectConversation: (conv: ConversationRecord) => Promise<void> | void;
}

type AdminTab = "branches" | "users" | "audit" | "conversations";

interface AdminOverviewStats {
  totalBranches: number;
  activeBranches: number;
  inactiveBranches: number;
  totalBranchUsers: number;
  totalDocuments: number;
  totalBoqs: number;
  totalLops: number;
  totalPackages: number;
  activePackages: number;
  totalConversations: number;
}

function generateNumericPin(len = 6): string {
  const arr = new Uint32Array(len);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < len; i++) arr[i] = Math.floor(Math.random() * 1_000_000_000);
  }
  return Array.from(arr, (n, idx) =>
    idx === 0 ? String((n % 9) + 1) : String(n % 10)
  ).join("");
}

export function AdminDashboardView({
  banks,
  language,
  onRefreshWorkspace,
  onOpenBranchPackages,
  onOpenBranchDocuments,
  onInspectConversation,
}: AdminDashboardViewProps) {
  const [tab, setTab] = useState<AdminTab>("branches");
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<AdminOverviewStats | null>(null);
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [users, setUsers] = useState<BranchUserRecord[]>([]);
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);

  const [branchSearch, setBranchSearch] = useState("");
  const [branchBankFilter, setBranchBankFilter] = useState("all");
  const [branchStatusFilter, setBranchStatusFilter] = useState("all");
  const [auditActionFilter, setAuditActionFilter] = useState("all");

  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(
    null
  );
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create / Edit Branch Modal
  const [branchModal, setBranchModal] = useState<{
    mode: "create" | "edit";
    branch?: BranchRecord;
  } | null>(null);
  const [bBankId, setBBankId] = useState("");
  const [bName, setBName] = useState("");
  const [bCode, setBCode] = useState("");
  const [bLocation, setBLocation] = useState("");
  const [bCluster, setBCluster] = useState("");
  const [bStatus, setBStatus] = useState<"active" | "inactive">("active");
  const [bUsername, setBUsername] = useState("");
  const [bPassword, setBPassword] = useState("");
  const [savingBranch, setSavingBranch] = useState(false);

  // Create Branch Login Modal
  const [createUserModal, setCreateUserModal] = useState<BranchRecord | null>(null);
  const [uUsername, setUUsername] = useState("");
  const [uFullName, setUFullName] = useState("");
  const [uPassword, setUPassword] = useState("");
  const [savingUser, setSavingUser] = useState(false);

  // Reset Password Modal
  const [resetPwUser, setResetPwUser] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [newPasswordDraft, setNewPasswordDraft] = useState("");
  const [savingPw, setSavingPw] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ovRes, brRes, uRes, logRes, convRes] = await Promise.all([
        fetch("/api/admin/overview"),
        fetch("/api/admin/branches"),
        fetch("/api/admin/users"),
        fetch("/api/admin/audit-logs?limit=120"),
        fetch("/api/admin/conversations"),
      ]);
      if (ovRes.ok) {
        const d = await ovRes.json();
        setStats(d.stats || null);
      }
      if (brRes.ok) {
        const d = await brRes.json();
        setBranches(d.branches || []);
      }
      if (uRes.ok) {
        const d = await uRes.json();
        setUsers(d.users || []);
      }
      if (logRes.ok) {
        const d = await logRes.json();
        setLogs(d.logs || []);
      }
      if (convRes.ok) {
        const d = await convRes.json();
        setConversations(d.conversations || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/admin/overview").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/admin/branches").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/admin/users").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/admin/audit-logs?limit=120").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/admin/conversations").then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([ov, br, us, lg, cv]) => {
        if (!active) return;
        if (ov?.stats) setStats(ov.stats);
        if (br?.branches) setBranches(br.branches);
        if (us?.users) setUsers(us.users);
        if (lg?.logs) setLogs(lg.logs);
        if (cv?.conversations) setConversations(cv.conversations);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredBranches = useMemo(() => {
    const q = branchSearch.trim().toLowerCase();
    return branches.filter((b) => {
      if (branchBankFilter !== "all" && b.bankId !== branchBankFilter) return false;
      if (branchStatusFilter !== "all" && b.status !== branchStatusFilter) return false;
      if (q) {
        const hay = [
          b.name,
          b.branchCode,
          b.bankName,
          b.location,
          b.cluster,
          b.primaryUsername || "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [branches, branchSearch, branchBankFilter, branchStatusFilter]);

  const filteredLogs = useMemo(() => {
    if (auditActionFilter === "all") return logs;
    return logs.filter((l) => l.action === auditActionFilter);
  }, [logs, auditActionFilter]);

  const uniqueActions = useMemo(
    () => Array.from(new Set(logs.map((l) => l.action))).sort(),
    [logs]
  );

  function openCreateBranch() {
    setBBankId(banks[0]?.id || "");
    setBName("");
    setBCode("");
    setBLocation("");
    setBCluster("");
    setBStatus("active");
    setBUsername("");
    setBPassword(generateNumericPin(6));
    setBranchModal({ mode: "create" });
  }

  function openEditBranch(br: BranchRecord) {
    setBBankId(br.bankId);
    setBName(br.name);
    setBCode(br.branchCode);
    setBLocation(br.location);
    setBCluster(br.cluster);
    setBStatus(br.status);
    setBUsername("");
    setBPassword("");
    setBranchModal({ mode: "edit", branch: br });
  }

  async function handleSaveBranch(e: React.FormEvent) {
    e.preventDefault();
    if (!branchModal || savingBranch) return;
    setSavingBranch(true);
    setBanner(null);
    try {
      const isCreate = branchModal.mode === "create";
      const url = isCreate
        ? "/api/admin/branches"
        : `/api/admin/branches/${branchModal.branch!.id}`;
      const payload = isCreate
        ? {
            bankId: bBankId,
            name: bName.trim(),
            branchCode: bCode.trim().toUpperCase(),
            location: bLocation.trim(),
            cluster: bCluster.trim(),
            status: bStatus,
            username: bUsername.trim() || "",
            initialPassword: bUsername.trim() ? bPassword : "",
          }
        : {
            bankId: bBankId,
            name: bName.trim(),
            branchCode: bCode.trim().toUpperCase(),
            location: bLocation.trim(),
            cluster: bCluster.trim(),
            status: bStatus,
          };

      const res = await fetch(url, {
        method: isCreate ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ kind: "error", text: data.error || "Failed to save branch." });
        return;
      }
      setBranchModal(null);
      setBanner({
        kind: "success",
        text: isCreate
          ? `Created branch "${bName.trim()}" (${bCode.trim().toUpperCase()})${
              bUsername.trim() ? ` with login "${bUsername.trim().toLowerCase()}"` : ""
            }.`
          : `Updated branch "${bName.trim()}" (${bCode.trim().toUpperCase()}).`,
      });
      await Promise.all([loadAll(), onRefreshWorkspace()]);
    } finally {
      setSavingBranch(false);
    }
  }

  async function handleToggleBranchStatus(br: BranchRecord) {
    setBusyId(br.id);
    setBanner(null);
    const next = br.status === "active" ? "inactive" : "active";
    try {
      const res = await fetch(`/api/admin/branches/${br.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ kind: "error", text: data.error || "Status update failed." });
        return;
      }
      setBanner({
        kind: "success",
        text:
          next === "inactive"
            ? `Deactivated "${br.name}" (${br.branchCode}) and immediately revoked active branch sessions.`
            : `Activated "${br.name}" (${br.branchCode}).`,
      });
      await Promise.all([loadAll(), onRefreshWorkspace()]);
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateBranchUser(e: React.FormEvent) {
    e.preventDefault();
    if (!createUserModal || savingUser) return;
    setSavingUser(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branchId: createUserModal.id,
          username: uUsername.trim().toLowerCase(),
          fullName: uFullName.trim() || `${createUserModal.name} (${createUserModal.branchCode})`,
          password: uPassword,
          isActive: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ kind: "error", text: data.error || "Failed to create login." });
        return;
      }
      setBanner({
        kind: "success",
        text: `Created branch login "${uUsername.trim().toLowerCase()}" for ${createUserModal.name}. Share the password securely — it is bcrypt-hashed and cannot be viewed again.`,
      });
      setCreateUserModal(null);
      await Promise.all([loadAll(), onRefreshWorkspace()]);
    } finally {
      setSavingUser(false);
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetPwUser || savingPw) return;
    setSavingPw(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/users/${resetPwUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: newPasswordDraft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ kind: "error", text: data.error || "Password reset failed." });
        return;
      }
      setBanner({
        kind: "success",
        text: `Password reset for "${resetPwUser.label}". All existing sessions for this user were immediately revoked.`,
      });
      setResetPwUser(null);
      setNewPasswordDraft("");
      await loadAll();
    } finally {
      setSavingPw(false);
    }
  }

  async function handleToggleUserActive(u: BranchUserRecord) {
    setBusyId(u.id);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      if (res.ok) {
        setBanner({
          kind: "success",
          text: u.isActive
            ? `Deactivated login "${u.username}" and revoked active sessions.`
            : `Re-activated login "${u.username}".`,
        });
        await loadAll();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteUser(u: BranchUserRecord) {
    if (!window.confirm(`Delete branch login "${u.username || u.email}"?`)) return;
    setBusyId(u.id);
    try {
      const res = await fetch(`/api/admin/users/${u.id}`, { method: "DELETE" });
      if (res.ok) {
        setBanner({ kind: "success", text: `Deleted branch login "${u.username}".` });
        await Promise.all([loadAll(), onRefreshWorkspace()]);
      }
    } finally {
      setBusyId(null);
    }
  }

  const kpis = [
    {
      label: language === "ur" ? "Kul Branches" : "Total Branches",
      value: stats?.totalBranches ?? branches.length,
      icon: Building2,
      accent: "text-teal-500",
    },
    {
      label: "Active Branches",
      value: stats?.activeBranches ?? branches.filter((b) => b.status === "active").length,
      icon: CheckCircle2,
      accent: "text-emerald-500",
    },
    {
      label: "Inactive Branches",
      value:
        stats?.inactiveBranches ?? branches.filter((b) => b.status === "inactive").length,
      icon: Power,
      accent: "text-amber-500",
    },
    {
      label: "Branch Users",
      value: stats?.totalBranchUsers ?? users.length,
      icon: Users,
      accent: "text-indigo-500",
    },
    {
      label: "Total Documents",
      value: stats?.totalDocuments ?? 0,
      icon: FileText,
      accent: "text-sky-500",
    },
    {
      label: "Total BOQs",
      value: stats?.totalBoqs ?? 0,
      icon: Table2,
      accent: "text-amber-500",
    },
    {
      label: "Document Packages",
      value: stats?.totalPackages ?? 0,
      icon: Package,
      accent: "text-emerald-500",
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[11px] font-bold mb-1.5">
            <ShieldCheck className="h-3.5 w-3.5" />
            SUPER ADMIN CONTROL CENTER
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            {language === "ur"
              ? "Multi-Branch Admin Dashboard"
              : "Multi-Branch Admin Dashboard"}
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
            {language === "ur"
              ? "Branches banayein, alag branch logins aur passwords manage karein, audit logs aur branch chats monitor karein."
              : "Manage bank branches, isolated branch logins & password resets, document packages, audit trails, and branch conversations."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            disabled={banks.length === 0}
            onClick={openCreateBranch}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-md cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            {language === "ur" ? "Nayi Branch Banayein" : "Create Branch"}
          </button>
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
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-0.5 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 7 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 sm:gap-3">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div
              key={kpi.label}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 shadow-sm"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)] leading-tight">
                  {kpi.label}
                </span>
                <Icon className={`h-4 w-4 shrink-0 ${kpi.accent}`} />
              </div>
              <div className="text-2xl font-extrabold mt-2 tracking-tight font-mono">
                {kpi.value}
              </div>
            </div>
          );
        })}
      </div>

      {/* Sub-Tabs */}
      <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-xs overflow-x-auto max-w-full">
        {(
          [
            ["branches", `Branches (${branches.length})`, Building2],
            ["users", `Branch Users (${users.length})`, Users],
            ["audit", `Audit Logs (${logs.length})`, Activity],
            ["conversations", `All Conversations (${conversations.length})`, MessageSquare],
          ] as Array<[AdminTab, string, React.ComponentType<{ className?: string }>]>
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3.5 py-2 rounded-lg font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition ${
              tab === id
                ? "bg-teal-600 text-white shadow-sm"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: BRANCHES */}
      {tab === "branches" && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="h-4 w-4 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={branchSearch}
                onChange={(e) => setBranchSearch(e.target.value)}
                placeholder="Search branch name, code, cluster, location, or username..."
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-9 pr-3 py-2 text-xs sm:text-sm outline-none focus:border-teal-500"
              />
            </div>
            <select
              value={branchBankFilter}
              onChange={(e) => setBranchBankFilter(e.target.value)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
            >
              <option value="all">All Banks</option>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <select
              value={branchStatusFilter}
              onChange={(e) => setBranchStatusFilter(e.target.value)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-[var(--bg-elevated)] text-[var(--text-secondary)] text-[11px] uppercase tracking-wide">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Branch Name</th>
                  <th className="px-3 py-2.5 font-semibold">Code</th>
                  <th className="px-3 py-2.5 font-semibold">Bank</th>
                  <th className="px-3 py-2.5 font-semibold">Location / Cluster</th>
                  <th className="px-3 py-2.5 font-semibold">Login Username</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold text-center">Docs / Pkgs</th>
                  <th className="px-3 py-2.5 font-semibold">Last Login</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredBranches.map((br) => {
                  const primaryUser = users.find(
                    (u) => u.branchId === br.id && u.username === br.primaryUsername
                  );
                  return (
                    <tr key={br.id} className="hover:bg-[var(--bg-elevated)]/40">
                      <td className="px-3 py-3 font-semibold whitespace-nowrap">{br.name}</td>
                      <td className="px-3 py-3 font-mono font-bold text-teal-600 dark:text-teal-300">
                        {br.branchCode}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">{br.bankName}</td>
                      <td className="px-3 py-3 text-[var(--text-secondary)]">
                        <div className="inline-flex items-center gap-1">
                          <MapPin className="h-3 w-3 shrink-0" />
                          <span>
                            {br.location || "—"}
                            {br.cluster ? ` · ${br.cluster}` : ""}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3 font-mono text-[11px]">
                        {br.primaryUsername ? (
                          <span>
                            {br.primaryUsername}
                            {br.userCount > 1 ? ` (+${br.userCount - 1})` : ""}
                          </span>
                        ) : (
                          <span className="text-[var(--text-secondary)] italic">No login yet</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            br.status === "active"
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                              : "bg-red-500/15 text-red-500"
                          }`}
                        >
                          {br.status}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-center font-mono">
                        {br.documentCount} / {br.packageCount}
                      </td>
                      <td className="px-3 py-3 text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
                        {br.lastLoginAt ? new Date(br.lastLoginAt).toLocaleString() : "Never"}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenBranchPackages(br.id)}
                            title="View Branch Packages"
                            className="px-2 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <FolderKanban className="h-3 w-3" />
                            Packages
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenBranchDocuments(br.id)}
                            title="View Branch Documents"
                            className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 cursor-pointer"
                          >
                            <FileText className="h-3.5 w-3.5 text-teal-500" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditBranch(br)}
                            title="Edit Branch"
                            className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCreateUserModal(br);
                              setUUsername(
                                `${br.bankName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${br.branchCode.toLowerCase()}`
                              );
                              setUFullName(`${br.name} (${br.branchCode})`);
                              setUPassword(generateNumericPin(6));
                            }}
                            title="Create Branch Login"
                            className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-indigo-500/50 cursor-pointer"
                          >
                            <UserPlus className="h-3.5 w-3.5 text-indigo-500" />
                          </button>
                          {primaryUser && (
                            <button
                              type="button"
                              onClick={() => {
                                setResetPwUser({
                                  id: primaryUser.id,
                                  label: primaryUser.username || primaryUser.email,
                                });
                                setNewPasswordDraft(generateNumericPin(6));
                              }}
                              title="Reset Password"
                              className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-amber-500/50 cursor-pointer"
                            >
                              <KeyRound className="h-3.5 w-3.5 text-amber-500" />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyId === br.id}
                            onClick={() => void handleToggleBranchStatus(br)}
                            title={br.status === "active" ? "Deactivate Branch" : "Activate Branch"}
                            className={`p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] cursor-pointer disabled:opacity-40 ${
                              br.status === "active"
                                ? "hover:border-red-500/50 text-amber-500"
                                : "hover:border-emerald-500/50 text-emerald-500"
                            }`}
                          >
                            {busyId === br.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Power className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredBranches.length === 0 && (
                  <tr>
                    <td
                      colSpan={9}
                      className="px-4 py-10 text-center text-sm text-[var(--text-secondary)]"
                    >
                      {loading ? "Loading branches..." : "No branches found."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: BRANCH USERS */}
      {tab === "users" && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="rounded-xl border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-[var(--bg-elevated)] text-[var(--text-secondary)] text-[11px] uppercase tracking-wide">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Username</th>
                  <th className="px-3 py-2.5 font-semibold">Full Name</th>
                  <th className="px-3 py-2.5 font-semibold">Assigned Branch</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold">Last Login</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-[var(--bg-elevated)]/40">
                    <td className="px-3 py-2.5 font-mono font-semibold">{u.username || u.email}</td>
                    <td className="px-3 py-2.5">{u.fullName}</td>
                    <td className="px-3 py-2.5">
                      {u.branchName ? (
                        <span>
                          {u.bankName} · {u.branchName} ({u.branchCode})
                        </span>
                      ) : (
                        <span className="text-[var(--text-secondary)] italic">Unassigned</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          u.isActive
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                            : "bg-red-500/15 text-red-500"
                        }`}
                      >
                        {u.isActive ? "Active" : "Disabled"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-[var(--text-secondary)]">
                      {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : "Never"}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setResetPwUser({ id: u.id, label: u.username || u.email });
                            setNewPasswordDraft(generateNumericPin(6));
                          }}
                          className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-amber-500/50 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <KeyRound className="h-3 w-3 text-amber-500" />
                          Reset Password
                        </button>
                        <button
                          type="button"
                          disabled={busyId === u.id}
                          onClick={() => void handleToggleUserActive(u)}
                          className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] cursor-pointer"
                          title={u.isActive ? "Disable user" : "Enable user"}
                        >
                          <Power
                            className={`h-3.5 w-3.5 ${
                              u.isActive ? "text-amber-500" : "text-emerald-500"
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          disabled={busyId === u.id}
                          onClick={() => void handleDeleteUser(u)}
                          className="p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:text-red-500 cursor-pointer"
                          title="Delete user"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[var(--text-secondary)]">
                      No branch users created yet. Use Create Branch or the Add Login action on a branch.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: AUDIT LOGS */}
      {tab === "audit" && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xs text-[var(--text-secondary)]">
              Security trail — passwords, API keys, and session tokens are strictly redacted.
            </div>
            <select
              value={auditActionFilter}
              onChange={(e) => setAuditActionFilter(e.target.value)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold outline-none focus:border-teal-500"
            >
              <option value="all">All Actions ({logs.length})</option>
              {uniqueActions.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-[var(--bg-elevated)] text-[var(--text-secondary)] text-[11px] uppercase tracking-wide sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-semibold">Time</th>
                  <th className="px-3 py-2 font-semibold">Actor</th>
                  <th className="px-3 py-2 font-semibold">Branch</th>
                  <th className="px-3 py-2 font-semibold">Action</th>
                  <th className="px-3 py-2 font-semibold">Summary</th>
                  <th className="px-3 py-2 font-semibold">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredLogs.map((l) => (
                  <tr key={l.id} className="hover:bg-[var(--bg-elevated)]/40">
                    <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-[var(--text-secondary)]">
                      {new Date(l.createdAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className="font-mono font-semibold">{l.actorUsername || "—"}</span>
                      {l.actorRole && (
                        <span className="ml-1.5 text-[10px] text-[var(--text-secondary)]">
                          ({l.actorRole})
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{l.branchName || "—"}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[10px]">
                        {l.action}
                      </span>
                    </td>
                    <td className="px-3 py-2 min-w-[240px]">{l.summary}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                      {l.ipAddress || "—"}
                    </td>
                  </tr>
                ))}
                {filteredLogs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[var(--text-secondary)]">
                      No audit events logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: ALL CONVERSATIONS */}
      {tab === "conversations" && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="rounded-xl border border-[var(--border-subtle)] overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-[var(--bg-elevated)] text-[var(--text-secondary)] text-[11px] uppercase tracking-wide sticky top-0">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">User</th>
                  <th className="px-3 py-2.5 font-semibold">Branch / Package</th>
                  <th className="px-3 py-2.5 font-semibold">Conversation Title</th>
                  <th className="px-3 py-2.5 font-semibold text-center">Msgs</th>
                  <th className="px-3 py-2.5 font-semibold">Updated</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {conversations.map((c) => (
                  <tr key={c.id} className="hover:bg-[var(--bg-elevated)]/40">
                    <td className="px-3 py-2.5 font-mono text-[11px]">
                      {c.username || c.userFullName || "user"}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium">
                        {c.branchName ? `${c.branchName} (${c.branchCode})` : c.bankName || "—"}
                      </div>
                      {c.packageTitle && (
                        <div className="text-[10px] text-teal-600 dark:text-teal-300 truncate max-w-[200px]">
                          {c.packageTitle}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 max-w-[280px] truncate font-medium">{c.title}</td>
                    <td className="px-3 py-2.5 text-center font-mono">{c.messageCount || 0}</td>
                    <td className="px-3 py-2.5 text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
                      {new Date(c.updatedAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void onInspectConversation(c)}
                        className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="h-3 w-3" />
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
                {conversations.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[var(--text-secondary)]">
                      No conversations recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CREATE / EDIT BRANCH MODAL */}
      {branchModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveBranch}
            className="w-full max-w-lg rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">
                {branchModal.mode === "create" ? "Create New Branch" : "Edit Branch"}
              </h3>
              <button
                type="button"
                onClick={() => setBranchModal(null)}
                className="p-1 rounded-lg cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Bank *
                </label>
                <select
                  required
                  value={bBankId}
                  onChange={(e) => setBBankId(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                >
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Status
                </label>
                <select
                  value={bStatus}
                  onChange={(e) => setBStatus(e.target.value as "active" | "inactive")}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Branch Name *
                </label>
                <input
                  required
                  minLength={2}
                  value={bName}
                  onChange={(e) => setBName(e.target.value)}
                  placeholder="e.g., Midh Ranjha Branch"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Branch Code *
                </label>
                <input
                  required
                  value={bCode}
                  onChange={(e) => setBCode(e.target.value.toUpperCase())}
                  placeholder="e.g., ABEP"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-mono outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  City / Location
                </label>
                <input
                  value={bLocation}
                  onChange={(e) => setBLocation(e.target.value)}
                  placeholder="e.g., Midh Ranjha, Sargodha"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Cluster / Region
                </label>
                <input
                  value={bCluster}
                  onChange={(e) => setBCluster(e.target.value)}
                  placeholder="e.g., Sargodha"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                />
              </div>
            </div>

            {branchModal.mode === "create" && (
              <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3 text-xs">
                <div className="font-semibold text-[var(--text-primary)]">
                  Initial Branch Login Credentials (Optional)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[var(--text-secondary)] mb-1">Username</label>
                    <input
                      value={bUsername}
                      onChange={(e) => setBUsername(e.target.value)}
                      placeholder="e.g., ubl_lahore_001"
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-mono outline-none focus:border-teal-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--text-secondary)] mb-1">
                      Initial PIN / Password (min 4)
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        value={bPassword}
                        onChange={(e) => setBPassword(e.target.value)}
                        placeholder="e.g. 12345"
                        className="flex-1 min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 font-mono outline-none focus:border-teal-500"
                      />
                      <button
                        type="button"
                        onClick={() => setBPassword(generateNumericPin(6))}
                        className="px-2.5 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[10px] font-semibold cursor-pointer"
                      >
                        Gen
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBranchModal(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBranch}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingBranch && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {branchModal.mode === "create" ? "Create Branch" : "Save Changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CREATE LOGIN MODAL */}
      {createUserModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateBranchUser}
            className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">
                Create Login — {createUserModal.name}
              </h3>
              <button type="button" onClick={() => setCreateUserModal(null)} className="cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Username *
                </label>
                <input
                  required
                  minLength={3}
                  value={uUsername}
                  onChange={(e) => setUUsername(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-mono outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  Display Name *
                </label>
                <input
                  required
                  value={uFullName}
                  onChange={(e) => setUFullName(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--text-secondary)] mb-1">
                  PIN / Password (min 4 digits) *
                </label>
                <div className="flex gap-1.5">
                  <input
                    required
                    minLength={4}
                    value={uPassword}
                    onChange={(e) => setUPassword(e.target.value)}
                    placeholder="e.g. 12345"
                    className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-mono outline-none focus:border-teal-500"
                  />
                  <button
                    type="button"
                    onClick={() => setUPassword(generateNumericPin(6))}
                    className="px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-semibold cursor-pointer"
                  >
                    Generate
                  </button>
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateUserModal(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingUser}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingUser && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Create Login
              </button>
            </div>
          </form>
        </div>
      )}

      {/* RESET PASSWORD MODAL */}
      {resetPwUser && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleResetPassword}
            className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">
                Reset Password — {resetPwUser.label}
              </h3>
              <button type="button" onClick={() => setResetPwUser(null)} className="cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[var(--text-secondary)]">
              Resetting this password will immediately sign out all active sessions for this user.
            </p>
            <div className="flex gap-1.5">
              <input
                required
                minLength={4}
                value={newPasswordDraft}
                onChange={(e) => setNewPasswordDraft(e.target.value)}
                placeholder="e.g. 12345 (min 4 digits)"
                className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-mono outline-none focus:border-teal-500"
              />
              <button
                type="button"
                onClick={() => setNewPasswordDraft(generateNumericPin(6))}
                className="px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-semibold cursor-pointer"
              >
                Generate
              </button>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setResetPwUser(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPw || newPasswordDraft.length < 4}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingPw && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Reset Password
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
