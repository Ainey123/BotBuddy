"use client";

import React, { useState } from "react";
import {
  Building2,
  FileText,
  FileUp,
  Loader2,
  Lock,
  MessageSquare,
  Plus,
  Shield,
  Trash2,
} from "lucide-react";
import { UI_COPY } from "@/lib/i18n";
import type { BankRecord, Language } from "@/types/botbuddy";

interface BanksViewProps {
  banks: BankRecord[];
  language: Language;
  isOwner: boolean;
  onRefresh: () => Promise<void>;
  onOpenAssistantForBank: (bankId: string) => void;
  onOpenUploadForBank: (bankId: string) => void;
}

const BANK_PRESETS = [
  {
    name: "UBL",
    shortCode: "UBL",
    description: "United Bank Limited — Branch Design Manuals, Guidelines & Policies",
    accentColor: "#0284c7",
  },
  {
    name: "Bank Alfalah",
    shortCode: "BAFL",
    description: "Bank Alfalah Limited — Branch Design Standards, Manuals & Fee Schedules",
    accentColor: "#dc2626",
  },
  {
    name: "HBL",
    shortCode: "HBL",
    description: "Habib Bank Limited — Branch Standards, Policies & Technical Manuals",
    accentColor: "#0f766e",
  },
  {
    name: "Meezan Bank",
    shortCode: "MEBL",
    description: "Meezan Bank — Islamic Banking Branch Guidelines & Operations Manuals",
    accentColor: "#7c3aed",
  },
  {
    name: "MCB",
    shortCode: "MCB",
    description: "MCB Bank Limited — Design Manuals, Policies & Branch Specifications",
    accentColor: "#059669",
  },
];

const ACCENT_SWATCHES = [
  "#0f766e",
  "#0284c7",
  "#dc2626",
  "#7c3aed",
  "#059669",
  "#d97706",
  "#2563eb",
  "#db2777",
];

export function BanksView({
  banks,
  language,
  isOwner,
  onRefresh,
  onOpenAssistantForBank,
  onOpenUploadForBank,
}: BanksViewProps) {
  const t = UI_COPY[language].banks;
  const [name, setName] = useState("");
  const [shortCode, setShortCode] = useState("");
  const [description, setDescription] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [accentColor, setAccentColor] = useState("#0f766e");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteBank, setConfirmDeleteBank] = useState<BankRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  const existingNames = new Set(banks.map((b) => b.name.toLowerCase()));

  async function createBankPayload(payload: {
    name: string;
    shortCode?: string;
    description?: string;
    logoUrl?: string;
    accentColor: string;
  }) {
    setError(null);
    setSaving(true);
    try {
      const res = await fetch("/api/banks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to add bank.");
        return false;
      }
      await onRefresh();
      return true;
    } catch {
      setError("Network error while adding bank.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const ok = await createBankPayload({
      name: name.trim(),
      shortCode: shortCode.trim() || undefined,
      description: description.trim() || undefined,
      logoUrl: logoUrl.trim() || undefined,
      accentColor,
    });
    if (ok) {
      setName("");
      setShortCode("");
      setDescription("");
      setLogoUrl("");
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDeleteBank) return;
    setDeletingId(confirmDeleteBank.id);
    setError(null);
    try {
      const res = await fetch(`/api/banks/${confirmDeleteBank.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Failed to delete bank.");
      } else {
        await onRefresh();
      }
    } finally {
      setDeletingId(null);
      setConfirmDeleteBank(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{t.title}</h1>
        <p className="text-sm text-[var(--text-secondary)] mt-1">{t.subtitle}</p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500 dark:text-red-300">
          {error}
        </div>
      )}

      {!isOwner && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs text-[var(--text-secondary)] flex items-center gap-2.5">
          <Lock className="h-4 w-4 text-teal-500 shrink-0" />
          <span>{t.readOnlyNote}</span>
        </div>
      )}

      {/* Owner-Only Quick Presets & Custom Bank Form */}
      {isOwner && (
        <>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
            <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] mb-3">
              {t.quickPresets}
            </div>
            <div className="flex flex-wrap gap-2">
              {BANK_PRESETS.map((preset) => {
                const exists = existingNames.has(preset.name.toLowerCase());
                return (
                  <button
                    key={preset.name}
                    type="button"
                    disabled={exists || saving}
                    onClick={() => createBankPayload(preset)}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border transition ${
                      exists
                        ? "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] opacity-60 cursor-not-allowed"
                        : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 hover:bg-teal-500/10 cursor-pointer"
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: preset.accentColor }}
                    />
                    <span>{preset.name}</span>
                    {!exists && <Plus className="h-3.5 w-3.5 text-teal-500" />}
                  </button>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-center gap-2 font-semibold text-sm">
              <Plus className="h-4 w-4 text-teal-500" />
              {t.addNew}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.bankName} *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Standard Chartered, Allied Bank, Askari Bank..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.shortCode}
                </label>
                <input
                  type="text"
                  maxLength={20}
                  value={shortCode}
                  onChange={(e) => setShortCode(e.target.value.toUpperCase())}
                  placeholder="e.g., SCB"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm font-mono outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.accentColor}
                </label>
                <div className="flex items-center gap-1.5 py-1.5 flex-wrap">
                  {ACCENT_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setAccentColor(c)}
                      className={`h-6 w-6 rounded-full transition cursor-pointer ${
                        accentColor === c ? "ring-2 ring-offset-2 ring-teal-500 ring-offset-[var(--bg-surface)] scale-110" : ""
                      }`}
                      style={{ backgroundColor: c }}
                      aria-label={`Accent ${c}`}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.description}
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Branch design manuals, BOQs, SOPs, fee schedules..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Logo URL (Optional)
                </label>
                <input
                  type="url"
                  value={logoUrl}
                  onChange={(e) => setLogoUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm outline-none focus:border-teal-500"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving || !name.trim()}
                className="rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white font-semibold text-sm px-5 py-2.5 flex items-center gap-2 transition cursor-pointer"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                {t.saveBank}
              </button>
            </div>
          </form>
        </>
      )}

      {/* Bank Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {banks.map((bank) => (
          <div
            key={bank.id}
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between shadow-sm hover:border-teal-500/40 transition"
          >
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="h-11 w-11 rounded-xl flex items-center justify-center text-white font-bold text-sm shrink-0 shadow-md overflow-hidden"
                    style={{ backgroundColor: bank.accentColor || "#0f766e" }}
                  >
                    {bank.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={bank.logoUrl}
                        alt={bank.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      (bank.shortCode || bank.name.slice(0, 3)).toUpperCase()
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-base truncate">{bank.name}</h3>
                    <div className="inline-flex items-center gap-1 text-[11px] text-teal-600 dark:text-teal-400 font-medium">
                      <Shield className="h-3 w-3" />
                      {t.isolatedNote}
                    </div>
                  </div>
                </div>

                {isOwner && (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteBank(bank)}
                    disabled={deletingId === bank.id}
                    className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-red-500 hover:bg-red-500/10 transition cursor-pointer"
                    title={t.deleteBank}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>

              {bank.description && (
                <p className="text-xs text-[var(--text-secondary)] mt-3 line-clamp-2 leading-relaxed">
                  {bank.description}
                </p>
              )}

              <div className="grid grid-cols-2 gap-2 mt-4">
                <div className="rounded-xl bg-[var(--bg-elevated)] px-3 py-2">
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {t.documentsLabel}
                  </div>
                  <div className="text-base font-bold mt-0.5">{bank.documentCount || 0}</div>
                </div>
                <div className="rounded-xl bg-[var(--bg-elevated)] px-3 py-2">
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {t.pagesLabel}
                  </div>
                  <div className="text-base font-bold mt-0.5">{bank.totalPages || 0}</div>
                </div>
              </div>
            </div>

            <div className="mt-4 pt-3.5 border-t border-[var(--border-subtle)] flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenUploadForBank(bank.id)}
                className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 py-2 px-3 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                {isOwner ? (
                  <>
                    <FileUp className="h-3.5 w-3.5 text-teal-500" />
                    {t.uploadForBank}
                  </>
                ) : (
                  <>
                    <FileText className="h-3.5 w-3.5 text-teal-500" />
                    {t.viewDocuments}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => onOpenAssistantForBank(bank.id)}
                className="flex-1 rounded-xl bg-teal-600 hover:bg-teal-500 text-white py-2 px-3 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {t.openAssistant}
              </button>
            </div>
          </div>
        ))}

        {banks.length === 0 && (
          <div className="col-span-full rounded-2xl border border-dashed border-[var(--border-subtle)] p-10 text-center text-sm text-[var(--text-secondary)] flex flex-col items-center gap-2">
            <Building2 className="h-8 w-8 text-teal-500/70" />
            <p>{UI_COPY[language].dashboard.noBanksYet}</p>
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      {confirmDeleteBank && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 shadow-2xl space-y-4">
            <h3 className="font-bold text-lg text-red-500">
              {t.deleteBank}: {confirmDeleteBank.name}
            </h3>
            <p className="text-sm text-[var(--text-secondary)]">{t.deleteConfirm}</p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteBank(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] text-sm font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={Boolean(deletingId)}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {deletingId && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t.deleteBank}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
