"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Bot,
  Building2,
  CheckCircle2,
  Download,
  FileText,
  FileUp,
  GitCompare,
  Globe,
  History,
  LayoutDashboard,
  Loader2,
  Menu,
  MessageSquare,
  Moon,
  Plus,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { AssistantView } from "@/components/AssistantView";
import { BanksView } from "@/components/BanksView";
import { DocumentsView } from "@/components/DocumentsView";
import { PdfViewerModal } from "@/components/PdfViewerModal";
import { UI_COPY } from "@/lib/i18n";
import type {
  BankRecord,
  ConversationRecord,
  DocumentRecord,
  Language,
  MessageRecord,
  UserProfile,
} from "@/types/botbuddy";

type NavSection =
  | "dashboard"
  | "banks"
  | "documents"
  | "assistant"
  | "history"
  | "settings";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function BotBuddyApp() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [language, setLanguage] = useState<Language>("en");
  const [theme, setTheme] = useState<"light" | "dark" | "system">("dark");

  const [activeNav, setActiveNav] = useState<NavSection>("assistant");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [banks, setBanks] = useState<BankRecord[]>([]);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [dashboardStats, setDashboardStats] = useState({
    totalBanks: 0,
    totalDocuments: 0,
    indexedPages: 0,
    totalConversations: 0,
  });

  const [activeBankId, setActiveBankId] = useState<string>("");
  const [uploadTargetBankId, setUploadTargetBankId] = useState<string | null>(null);
  const [activeConversation, setActiveConversation] =
    useState<ConversationRecord | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);

  const [viewerDoc, setViewerDoc] = useState<{
    id: string;
    title: string;
    bankName?: string;
    page?: number;
  } | null>(null);

  // Settings state
  const [settingsName, setSettingsName] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [ownerKeyDraft, setOwnerKeyDraft] = useState("");
  const [ownerKeyBusy, setOwnerKeyBusy] = useState(false);
  const [ownerKeyFeedback, setOwnerKeyFeedback] = useState<string | null>(null);

  // PWA install prompt
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(
    null
  );

  // Apply theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    const isDark =
      theme === "dark" ||
      (theme === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    root.classList.toggle("dark", isDark);
    try {
      localStorage.setItem("botbuddy_theme", theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  // Register Service Worker & capture PWA install prompt
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const res = await fetch("/api/workspace");
    if (!res.ok) return;
    const data = await res.json();
    setIsOwner(Boolean(data.isOwner));
    if (data.user) {
      const u = data.user as UserProfile;
      setUser(u);
      setSettingsName(u.fullName);
    }
    if (data.stats) setDashboardStats(data.stats);
    const bankList = (data.banks || []) as BankRecord[];
    setBanks(bankList);
    setActiveBankId((prev) =>
      prev && bankList.some((x) => x.id === prev) ? prev : bankList[0]?.id || ""
    );
    setDocuments(data.documents || []);
    setConversations(data.conversations || []);
  }, []);

  // Single-request parallel workspace bootstrap (replaces 5 separate startup requests!)
  useEffect(() => {
    let active = true;
    fetch("/api/workspace")
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        setIsOwner(Boolean(data.isOwner));
        if (data.user) {
          const u = data.user as UserProfile;
          setUser(u);
          setLanguage(u.preferredLanguage);
          setTheme(u.preferredTheme || "dark");
          setSettingsName(u.fullName);
        } else {
          try {
            const savedLang = localStorage.getItem("botbuddy_lang");
            if (savedLang === "en" || savedLang === "ur") setLanguage(savedLang);
            const savedTheme = localStorage.getItem("botbuddy_theme");
            if (
              savedTheme === "light" ||
              savedTheme === "dark" ||
              savedTheme === "system"
            ) {
              setTheme(savedTheme);
            }
          } catch {
            // Ignore storage errors
          }
        }
        if (data.stats) setDashboardStats(data.stats);
        const bankList = (data.banks || []) as BankRecord[];
        setBanks(bankList);
        setActiveBankId((prev) =>
          prev && bankList.some((x) => x.id === prev) ? prev : bankList[0]?.id || ""
        );
        setDocuments(data.documents || []);
        setConversations(data.conversations || []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleConversationActivity = useCallback((conv: ConversationRecord) => {
    setConversations((prev) => {
      const rest = prev.filter((c) => c.id !== conv.id);
      return [conv, ...rest];
    });
    setDashboardStats((prev) => ({
      ...prev,
      totalConversations: Math.max(prev.totalConversations, 1),
    }));
  }, []);

  const handleLanguageChange = async (nextLang: Language) => {
    setLanguage(nextLang);
    try {
      localStorage.setItem("botbuddy_lang", nextLang);
    } catch {
      // Ignore
    }
    if (user) {
      await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferredLanguage: nextLang }),
      }).catch(() => {});
    }
  };

  const handleThemeChange = async (nextTheme: "light" | "dark" | "system") => {
    setTheme(nextTheme);
    if (user) {
      await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferredTheme: nextTheme }),
      }).catch(() => {});
    }
  };

  async function handleOpenConversation(conv: ConversationRecord) {
    const res = await fetch(`/api/conversations/${conv.id}`);
    if (res.ok) {
      const data = await res.json();
      setActiveConversation(data.conversation);
      setMessages(data.messages || []);
      if (data.conversation?.bankId) {
        setActiveBankId(data.conversation.bankId);
      }
      setActiveNav("assistant");
    }
  }

  async function handleDeleteConversation(convId: string) {
    await fetch(`/api/conversations/${convId}`, { method: "DELETE" });
    if (activeConversation?.id === convId) {
      setActiveConversation(null);
      setMessages([]);
    }
    await refreshWorkspace();
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsSaved(false);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: settingsName.trim(),
          preferredLanguage: language,
          preferredTheme: theme,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setUser(data.user);
        setSettingsSaved(true);
        setTimeout(() => setSettingsSaved(false), 2500);
      }
    } finally {
      setSavingSettings(false);
    }
  }

  if (booting || !user) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[var(--bg-primary)] text-[var(--text-primary)]">
        <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center shadow-xl">
          <Bot className="h-6 w-6 text-white" />
        </div>
        <Loader2 className="h-5 w-5 animate-spin text-teal-500" />
      </div>
    );
  }

  const t = UI_COPY[language];

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "assistant", label: t.nav.assistant, icon: MessageSquare },
    { id: "documents", label: t.nav.documents, icon: FileText },
    { id: "banks", label: t.nav.banks, icon: Building2 },
    { id: "dashboard", label: t.nav.dashboard, icon: LayoutDashboard },
    { id: "history", label: t.nav.history, icon: History },
    { id: "settings", label: t.nav.settings, icon: Settings },
  ];

  return (
    <div className="min-h-screen flex bg-[var(--bg-primary)] text-[var(--text-primary)] overflow-x-hidden">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky top-0 h-screen">
        <div className="p-5 border-b border-[var(--border-subtle)] flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center shadow-lg shadow-teal-900/30 shrink-0">
            <Bot className="h-5 w-5 text-white" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold tracking-tight text-base leading-none">
              {t.appName}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
              {t.tagline}
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition cursor-pointer ${
                  active
                    ? "bg-teal-600 text-white shadow-md shadow-teal-900/20"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Sidebar Footer: Language, Theme, Account */}
        <div className="p-3.5 border-t border-[var(--border-subtle)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => handleLanguageChange("en")}
                className={`flex-1 py-1 rounded-md font-semibold cursor-pointer ${
                  language === "en" ? "bg-teal-600 text-white" : "text-[var(--text-secondary)]"
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => handleLanguageChange("ur")}
                className={`flex-1 py-1 rounded-md font-semibold cursor-pointer ${
                  language === "ur" ? "bg-teal-600 text-white" : "text-[var(--text-secondary)]"
                }`}
              >
                Roman Urdu
              </button>
            </div>
            <button
              type="button"
              onClick={() =>
                handleThemeChange(theme === "light" ? "dark" : "light")
              }
              className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 cursor-pointer"
              aria-label="Toggle theme"
            >
              {theme === "light" ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          <div className="flex items-center gap-2 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)]">
            <ShieldCheck className={`h-4 w-4 shrink-0 ${isOwner ? "text-emerald-500" : "text-teal-500"}`} />
            <span className="truncate font-medium">
              {isOwner ? "Owner Ingestion Mode" : "Public Read-Only Library"}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobile Top Bar */}
        <header className="lg:hidden sticky top-0 z-30 px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center shrink-0">
                <Bot className="h-4 w-4 text-white" />
              </div>
              <span className="font-extrabold text-sm tracking-tight truncate">
                {t.appName}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleLanguageChange(language === "en" ? "ur" : "en")}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-semibold inline-flex items-center gap-1"
            >
              <Globe className="h-3.5 w-3.5 text-teal-500" />
              {language === "en" ? "EN" : "UR"}
            </button>
            <button
              type="button"
              onClick={() =>
                handleThemeChange(theme === "light" ? "dark" : "light")
              }
              className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
              aria-label="Toggle theme"
            >
              {theme === "light" ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </header>

        {/* Mobile Slide-Over Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden fixed inset-0 z-50 flex">
            <div
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
              onClick={() => setMobileMenuOpen(false)}
            />
            <div className="relative z-10 w-72 max-w-[85vw] bg-[var(--bg-surface)] h-full flex flex-col border-r border-[var(--border-subtle)] shadow-2xl">
              <div className="p-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center">
                    <Bot className="h-5 w-5 text-white" />
                  </div>
                  <div>
                    <div className="font-bold text-sm">{t.appName}</div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {user.fullName}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-[var(--bg-elevated)]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <nav className="flex-1 p-3 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeNav === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveNav(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm font-medium ${
                        active
                          ? "bg-teal-600 text-white"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
            </div>
          </div>
        )}

        {/* Active Page Content */}
        <main className="flex-1 w-full max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 pb-24 lg:pb-8">
          {activeNav === "dashboard" && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                    {t.dashboard.title}
                  </h1>
                  <p className="text-sm text-[var(--text-secondary)] mt-1">
                    {t.dashboard.subtitle}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-teal-500/15 border border-teal-500/25 text-teal-600 dark:text-teal-300 text-xs font-semibold">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Neon pgvector · Private Storage
                </span>
              </div>

              {/* KPI Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                {[
                  {
                    label: t.dashboard.totalBanks,
                    value: dashboardStats.totalBanks,
                    icon: Building2,
                  },
                  {
                    label: t.dashboard.totalDocuments,
                    value: dashboardStats.totalDocuments,
                    icon: FileText,
                  },
                  {
                    label: t.dashboard.indexedPages,
                    value: dashboardStats.indexedPages,
                    icon: CheckCircle2,
                  },
                  {
                    label: t.dashboard.conversations,
                    value: dashboardStats.totalConversations,
                    icon: MessageSquare,
                  },
                ].map((kpi) => {
                  const Icon = kpi.icon;
                  return (
                    <div
                      key={kpi.label}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 shadow-sm"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-[var(--text-secondary)]">
                          {kpi.label}
                        </span>
                        <Icon className="h-4 w-4 text-teal-500" />
                      </div>
                      <div className="text-2xl sm:text-3xl font-extrabold mt-2 tracking-tight">
                        {kpi.value}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Quick Actions */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                  {t.dashboard.quickActions}
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setActiveNav("banks")}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 p-3.5 text-left transition cursor-pointer"
                  >
                    {isOwner ? (
                      <Plus className="h-5 w-5 text-teal-500 mb-2" />
                    ) : (
                      <Building2 className="h-5 w-5 text-teal-500 mb-2" />
                    )}
                    <div className="text-xs sm:text-sm font-semibold">
                      {isOwner ? t.dashboard.addBank : t.nav.banks}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveNav("documents")}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 p-3.5 text-left transition cursor-pointer"
                  >
                    {isOwner ? (
                      <FileUp className="h-5 w-5 text-teal-500 mb-2" />
                    ) : (
                      <FileText className="h-5 w-5 text-teal-500 mb-2" />
                    )}
                    <div className="text-xs sm:text-sm font-semibold">
                      {isOwner ? t.dashboard.uploadPdf : t.documents.title}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveNav("assistant")}
                    className="rounded-xl bg-gradient-to-br from-teal-600 to-emerald-700 text-white p-3.5 text-left shadow-md cursor-pointer transition hover:opacity-95"
                  >
                    <MessageSquare className="h-5 w-5 mb-2" />
                    <div className="text-xs sm:text-sm font-semibold">
                      {t.dashboard.startChat}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveNav("assistant")}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 p-3.5 text-left transition cursor-pointer"
                  >
                    <GitCompare className="h-5 w-5 text-amber-500 mb-2" />
                    <div className="text-xs sm:text-sm font-semibold">
                      {t.dashboard.compareManuals}
                    </div>
                  </button>
                </div>
              </div>

              {/* Recent Documents */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-bold text-sm sm:text-base">
                    {t.dashboard.recentDocuments}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveNav("documents")}
                    className="text-xs font-semibold text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                  >
                    View all
                  </button>
                </div>

                {documents.length === 0 ? (
                  <p className="text-xs text-[var(--text-secondary)] py-4">
                    {t.dashboard.noDocsYet}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {documents.slice(0, 6).map((doc) => (
                      <div
                        key={doc.id}
                        className="py-3 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-sm truncate">
                              {doc.title}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-600 dark:text-teal-300">
                              {doc.bankName}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                doc.lifecycleStatus === "latest"
                                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                                  : "bg-slate-500/15 text-slate-500 dark:text-slate-300"
                              }`}
                            >
                              {doc.lifecycleStatus}
                            </span>
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              v{doc.versionNumber} · {doc.edition}
                            </span>
                          </div>
                          <div className="text-xs text-[var(--text-secondary)] mt-0.5 font-mono">
                            {doc.processedPages}/{doc.pageCount} pages · {doc.ocrPagesCount}{" "}
                            Vision/OCR
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setViewerDoc({
                                id: doc.id,
                                title: doc.title,
                                bankName: doc.bankName,
                                page: 1,
                              })
                            }
                            className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-xs font-semibold hover:border-teal-500/50 cursor-pointer"
                          >
                            PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveBankId(doc.bankId);
                              setActiveConversation(null);
                              setMessages([]);
                              setActiveNav("assistant");
                            }}
                            className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-semibold cursor-pointer"
                          >
                            Ask AI
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeNav === "banks" && (
            <BanksView
              banks={banks}
              language={language}
              isOwner={isOwner}
              onRefresh={refreshWorkspace}
              onOpenAssistantForBank={(bankId) => {
                setActiveBankId(bankId);
                setActiveConversation(null);
                setMessages([]);
                setActiveNav("assistant");
              }}
              onOpenUploadForBank={(bankId) => {
                setUploadTargetBankId(bankId);
                setActiveNav("documents");
              }}
            />
          )}

          {activeNav === "documents" && (
            <DocumentsView
              user={user}
              banks={banks}
              documents={documents}
              language={language}
              isOwner={isOwner}
              initialBankId={uploadTargetBankId}
              onRefresh={refreshWorkspace}
              onOwnerChanged={async (unlocked) => {
                setIsOwner(unlocked);
                await refreshWorkspace();
              }}
              onOpenViewer={(doc) => setViewerDoc(doc)}
            />
          )}

          {activeNav === "assistant" && (
            <AssistantView
              key={activeConversation?.id || "new-chat"}
              userId={user.id}
              banks={banks}
              documents={documents}
              language={language}
              isOwner={isOwner}
              onLanguageChange={handleLanguageChange}
              activeBankId={activeBankId}
              onActiveBankChange={setActiveBankId}
              activeConversation={activeConversation}
              messages={messages}
              onMessagesChange={setMessages}
              onConversationChange={setActiveConversation}
              onConversationActivity={handleConversationActivity}
              onRefreshWorkspace={refreshWorkspace}
              onOpenViewer={(doc) => setViewerDoc(doc)}
            />
          )}

          {activeNav === "history" && (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                  {t.history.title}
                </h1>
                <p className="text-sm text-[var(--text-secondary)] mt-1">
                  {t.history.subtitle}
                </p>
              </div>

              {conversations.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-10 text-center text-sm text-[var(--text-secondary)]">
                  {t.history.noHistory}
                </div>
              ) : (
                <div className="space-y-3">
                  {conversations.map((conv) => (
                    <div
                      key={conv.id}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-teal-500/40 transition"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm truncate">
                            {conv.title}
                          </span>
                          {conv.bankName && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-600 dark:text-teal-300">
                              {conv.bankName}
                              {conv.compareBankName ? ` vs ${conv.compareBankName}` : ""}
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                            {conv.language === "ur" ? "Roman Urdu" : "English"}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--text-secondary)]">
                          {conv.messageCount || 0} {t.history.messagesLabel} ·{" "}
                          {new Date(conv.updatedAt).toLocaleString()}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleOpenConversation(conv)}
                          className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          {t.history.openChat}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteConversation(conv.id)}
                          className="p-2 rounded-xl border border-[var(--border-subtle)] hover:text-red-500 cursor-pointer"
                          title={t.history.deleteChat}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeNav === "settings" && (
            <div className="max-w-2xl space-y-6">
              <div>
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                  {t.settings.title}
                </h1>
                <p className="text-sm text-[var(--text-secondary)] mt-1">
                  {t.settings.subtitle}
                </p>
              </div>

              <form
                onSubmit={handleSaveSettings}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5"
              >
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] mb-2">
                    {t.settings.languageLabel}
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleLanguageChange("en")}
                      className={`py-3 px-4 rounded-xl border text-sm font-semibold transition cursor-pointer ${
                        language === "en"
                          ? "border-teal-500 bg-teal-500/15 text-teal-600 dark:text-teal-300"
                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                      }`}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      onClick={() => handleLanguageChange("ur")}
                      className={`py-3 px-4 rounded-xl border text-sm font-semibold transition cursor-pointer ${
                        language === "ur"
                          ? "border-teal-500 bg-teal-500/15 text-teal-600 dark:text-teal-300"
                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                      }`}
                    >
                      Urdu (Roman Urdu)
                    </button>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-1.5">
                    {t.settings.languageHelp}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] mb-2">
                    {t.settings.themeLabel}
                  </label>
                  <div className="grid grid-cols-3 gap-2.5">
                    {(
                      [
                        ["light", t.settings.themeLight],
                        ["dark", t.settings.themeDark],
                        ["system", t.settings.themeSystem],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => handleThemeChange(val)}
                        className={`py-2.5 px-3 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                          theme === val
                            ? "border-teal-500 bg-teal-500/15 text-teal-600 dark:text-teal-300"
                            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
                  <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                    {t.settings.accountLabel}
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">
                      {t.auth.fullName}
                    </label>
                    <input
                      type="text"
                      value={settingsName}
                      onChange={(e) => setSettingsName(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm outline-none focus:border-teal-500"
                    />
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    Email: <span className="font-mono">{user.email}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2">
                  {settingsSaved ? (
                    <span className="text-xs font-semibold text-emerald-500 flex items-center gap-1">
                      <CheckCircle2 className="h-4 w-4" />
                      {t.settings.saved}
                    </span>
                  ) : (
                    <span />
                  )}
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold cursor-pointer"
                  >
                    {savingSettings ? "Saving..." : t.settings.savePreferences}
                  </button>
                </div>
              </form>

              {/* PWA Install Box */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <Smartphone className="h-6 w-6 text-teal-500 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-sm">{t.settings.pwaLabel}</div>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      {t.settings.pwaInstalled}
                    </p>
                  </div>
                </div>
                {installPrompt && (
                  <button
                    type="button"
                    onClick={async () => {
                      await installPrompt.prompt();
                      setInstallPrompt(null);
                    }}
                    className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="h-4 w-4" />
                    {t.settings.pwaInstallBtn}
                  </button>
                )}
              </div>

              {/* Owner-Only Document Ingestion Access */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-sm">{t.documents.ownerAccessToggle}</div>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      {isOwner
                        ? "Owner ingestion is unlocked in this browser (HttpOnly signed session). You can upload new manual editions, BOQs, and archive versions."
                        : "Public visitors have read-only access to approved bank manuals and BOQs. Enter OWNER_INGEST_KEY to unlock document ingestion."}
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                      isOwner
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                        : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {isOwner ? t.documents.ownerActiveBadge : "Read-Only Mode"}
                  </span>
                </div>

                {isOwner ? (
                  <button
                    type="button"
                    disabled={ownerKeyBusy}
                    onClick={async () => {
                      setOwnerKeyBusy(true);
                      setOwnerKeyFeedback(null);
                      try {
                        await fetch("/api/owner/session", { method: "DELETE" });
                        setIsOwner(false);
                        await refreshWorkspace();
                        setOwnerKeyFeedback("Owner mode locked. Workspace returned to read-only.");
                      } finally {
                        setOwnerKeyBusy(false);
                      }
                    }}
                    className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-amber-500/50 text-xs font-semibold cursor-pointer"
                  >
                    {t.documents.lockOwnerBtn}
                  </button>
                ) : (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!ownerKeyDraft.trim()) return;
                      setOwnerKeyBusy(true);
                      setOwnerKeyFeedback(null);
                      try {
                        const res = await fetch("/api/owner/session", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ ownerKey: ownerKeyDraft.trim() }),
                        });
                        const data = await res.json();
                        if (!res.ok) {
                          setOwnerKeyFeedback(data.error || "Invalid owner key.");
                        } else {
                          setOwnerKeyDraft("");
                          setIsOwner(true);
                          await refreshWorkspace();
                          setOwnerKeyFeedback("Owner ingestion unlocked!");
                        }
                      } finally {
                        setOwnerKeyBusy(false);
                      }
                    }}
                    className="flex flex-col sm:flex-row gap-2"
                  >
                    <input
                      type="password"
                      value={ownerKeyDraft}
                      onChange={(e) => setOwnerKeyDraft(e.target.value)}
                      placeholder={t.documents.ownerKeyPlaceholder}
                      autoComplete="off"
                      className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-mono outline-none focus:border-teal-500"
                    />
                    <button
                      type="submit"
                      disabled={ownerKeyBusy || !ownerKeyDraft.trim()}
                      className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                    >
                      {ownerKeyBusy ? "Verifying..." : t.documents.unlockOwnerBtn}
                    </button>
                  </form>
                )}

                {ownerKeyFeedback && (
                  <p className="text-xs text-[var(--text-secondary)]">{ownerKeyFeedback}</p>
                )}
              </div>
            </div>
          )}
        </main>

        {/* Mobile Bottom Navigation */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur px-1 py-1.5 grid grid-cols-5 gap-1">
          {(
            [
              ["assistant", MessageSquare, t.nav.assistant],
              ["documents", FileText, t.nav.documents],
              ["banks", Building2, t.nav.banks],
              ["dashboard", LayoutDashboard, t.nav.dashboard],
              ["history", History, t.nav.history],
            ] as Array<[NavSection, React.ComponentType<{ className?: string }>, string]>
          ).map(([id, Icon, label]) => {
            const active = activeNav === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveNav(id)}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[10px] font-semibold transition ${
                  active ? "text-teal-500 bg-teal-500/10" : "text-[var(--text-secondary)]"
                }`}
              >
                <Icon className="h-4 w-4 mb-0.5" />
                <span className="truncate max-w-full px-1">{label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Built-in Responsive PDF Viewer Modal */}
      {viewerDoc && (
        <PdfViewerModal
          documentId={viewerDoc.id}
          documentTitle={viewerDoc.title}
          bankName={viewerDoc.bankName}
          initialPage={viewerDoc.page || 1}
          language={language}
          onClose={() => setViewerDoc(null)}
          onVisionUpdated={refreshWorkspace}
        />
      )}
    </div>
  );
}
