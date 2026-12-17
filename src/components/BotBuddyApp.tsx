"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Bot,
  Building2,
  CheckCircle2,
  Download,
  FileText,
  FolderKanban,
  Globe,
  History,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { AdminDashboardView } from "@/components/AdminDashboardView";
import { AssistantView } from "@/components/AssistantView";
import { BanksView } from "@/components/BanksView";
import { DocumentDetailsModal } from "@/components/DocumentDetailsModal";
import { DocumentsView } from "@/components/DocumentsView";
import { LoginView } from "@/components/LoginView";
import { PackagesView } from "@/components/PackagesView";
import { PdfViewerModal } from "@/components/PdfViewerModal";
import { UI_COPY } from "@/lib/i18n";
import type {
  BankRecord,
  BranchRecord,
  ConversationRecord,
  DocumentPackageRecord,
  DocumentRecord,
  Language,
  MessageRecord,
  UserProfile,
} from "@/types/botbuddy";

type NavSection =
  | "admin"
  | "packages"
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
  const [language, setLanguage] = useState<Language>("en");
  const [theme, setTheme] = useState<"light" | "dark" | "system">("dark");

  const [activeNav, setActiveNav] = useState<NavSection>("assistant");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [banks, setBanks] = useState<BankRecord[]>([]);
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [packages, setPackages] = useState<DocumentPackageRecord[]>([]);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);

  const [activeBankId, setActiveBankId] = useState<string>("");
  const [uploadTargetBankId, setUploadTargetBankId] = useState<string | null>(null);
  const [targetBranchId, setTargetBranchId] = useState<string | null>(null);
  const [targetPackageId, setTargetPackageId] = useState<string | null>(null);

  const [activeConversation, setActiveConversation] =
    useState<ConversationRecord | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);

  const [viewerDoc, setViewerDoc] = useState<{
    id: string;
    title: string;
    bankName?: string;
    page?: number;
  } | null>(null);

  const [detailsDoc, setDetailsDoc] = useState<{
    id: string;
    sheet?: number;
  } | null>(null);

  // Settings state
  const [settingsName, setSettingsName] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);

  // Super Admin password change state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null
  );

  // PWA install prompt
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(
    null
  );

  const isSuperAdmin = user?.role === "super_admin";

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

  const applyWorkspacePayload = useCallback(
    (
      data: {
        user?: UserProfile | null;
        banks?: BankRecord[];
        branches?: BranchRecord[];
        packages?: DocumentPackageRecord[];
        documents?: DocumentRecord[];
        conversations?: ConversationRecord[];
      },
      resetNavOnLogin: boolean
    ) => {
      if (!data.user) {
        setUser(null);
        return;
      }
      const u = data.user;
      setUser(u);
      setSettingsName(u.fullName);
      setLanguage(u.preferredLanguage === "ur" ? "ur" : "en");
      setTheme(u.preferredTheme || "dark");

      const bankList = data.banks || [];
      setBanks(bankList);
      setActiveBankId((prev) =>
        u.role === "branch_user" && u.bankId
          ? u.bankId
          : prev && bankList.some((x) => x.id === prev)
          ? prev
          : bankList[0]?.id || ""
      );
      setBranches(data.branches || []);
      setPackages(data.packages || []);
      setDocuments(data.documents || []);
      setConversations(data.conversations || []);

      if (resetNavOnLogin) {
        setActiveNav(u.role === "super_admin" ? "admin" : "assistant");
        setActiveConversation(null);
        setMessages([]);
        setTargetBranchId(null);
        setTargetPackageId(null);
      }
    },
    []
  );

  const refreshWorkspace = useCallback(async () => {
    const res = await fetch("/api/workspace");
    if (res.status === 401) {
      setUser(null);
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    applyWorkspacePayload(data, false);
  }, [applyWorkspacePayload]);

  const handleAuthenticated = useCallback(async () => {
    setBooting(true);
    try {
      const res = await fetch("/api/workspace");
      if (res.ok) {
        const data = await res.json();
        applyWorkspacePayload(data, true);
      }
    } finally {
      setBooting(false);
    }
  }, [applyWorkspacePayload]);

  // Bootstrap workspace on load; 401 cleanly renders LoginView
  useEffect(() => {
    let active = true;
    fetch("/api/workspace")
      .then(async (r) => {
        if (!r.ok) return null;
        return r.json();
      })
      .then((data) => {
        if (!active) return;
        if (data?.user) {
          applyWorkspacePayload(data, true);
        } else {
          setUser(null);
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
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, [applyWorkspacePayload]);

  const handleSignOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    setBanks([]);
    setBranches([]);
    setPackages([]);
    setDocuments([]);
    setConversations([]);
    setActiveConversation(null);
    setMessages([]);
    setMobileMenuOpen(false);
  };

  const handleConversationActivity = useCallback((conv: ConversationRecord) => {
    setConversations((prev) => {
      const rest = prev.filter((c) => c.id !== conv.id);
      return [conv, ...rest];
    });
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
      if (data.conversation?.packageId) {
        setTargetPackageId(data.conversation.packageId);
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
          ...(isSuperAdmin ? { fullName: settingsName.trim() } : {}),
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

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!currentPassword || newPassword.length < 4 || pwBusy) return;
    setPwBusy(true);
    setPwFeedback(null);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPwFeedback({ kind: "err", text: data.error || "Password update failed." });
      } else {
        setCurrentPassword("");
        setNewPassword("");
        setPwFeedback({ kind: "ok", text: "Super Admin password updated successfully." });
      }
    } finally {
      setPwBusy(false);
    }
  }

  if (booting) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[var(--bg-primary)] text-[var(--text-primary)]">
        <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center shadow-xl">
          <Bot className="h-6 w-6 text-white" />
        </div>
        <Loader2 className="h-5 w-5 animate-spin text-teal-500" />
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        language={language}
        theme={theme}
        onLanguageChange={handleLanguageChange}
        onThemeChange={handleThemeChange}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const t = UI_COPY[language];
  const branchLabel =
    user.role === "branch_user"
      ? [user.bankName, user.branchName, user.branchCode ? `(${user.branchCode})` : ""]
          .filter(Boolean)
          .join(" · ")
      : null;

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = isSuperAdmin
    ? [
        { id: "admin", label: t.nav.admin, icon: LayoutDashboard },
        { id: "packages", label: t.nav.packages, icon: FolderKanban },
        { id: "assistant", label: t.nav.assistant, icon: MessageSquare },
        { id: "documents", label: t.nav.documents, icon: FileText },
        { id: "banks", label: t.nav.banks, icon: Building2 },
        { id: "history", label: t.nav.history, icon: History },
        { id: "settings", label: t.nav.settings, icon: Settings },
      ]
    : [
        { id: "assistant", label: t.nav.assistant, icon: MessageSquare },
        { id: "packages", label: t.nav.packages, icon: FolderKanban },
        { id: "documents", label: t.nav.documents, icon: FileText },
        { id: "history", label: t.nav.history, icon: History },
        { id: "settings", label: t.nav.settings, icon: Settings },
      ];

  const mobileBottomNav: Array<
    [NavSection, React.ComponentType<{ className?: string }>, string]
  > = isSuperAdmin
    ? [
        ["admin", LayoutDashboard, "Admin"],
        ["packages", FolderKanban, t.nav.packages],
        ["assistant", MessageSquare, t.nav.assistant],
        ["documents", FileText, "Docs"],
        ["history", History, t.nav.history],
      ]
    : [
        ["assistant", MessageSquare, t.nav.assistant],
        ["packages", FolderKanban, t.nav.packages],
        ["documents", FileText, "Docs"],
        ["history", History, t.nav.history],
        ["settings", Settings, t.nav.settings],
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
              {isSuperAdmin ? "Super Admin Portal" : user.branchCode || "Branch Portal"}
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
                onClick={() => {
                  if (item.id === "documents") setTargetBranchId(null);
                  if (item.id === "packages") setTargetBranchId(null);
                  setActiveNav(item.id);
                }}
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

        {/* Sidebar Footer */}
        <div className="p-3.5 border-t border-[var(--border-subtle)] space-y-2.5">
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
              onClick={() => handleThemeChange(theme === "light" ? "dark" : "light")}
              className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/50 cursor-pointer"
              aria-label="Toggle theme"
            >
              {theme === "light" ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
            </button>
          </div>

          <div className="rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs space-y-0.5">
            <div className="flex items-center gap-1.5 font-semibold truncate">
              {isSuperAdmin ? (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
              ) : (
                <Lock className="h-3.5 w-3.5 text-teal-500 shrink-0" />
              )}
              <span className="truncate">{user.username || user.fullName}</span>
            </div>
            <div className="text-[10px] text-[var(--text-secondary)] truncate">
              {isSuperAdmin ? "Super Admin (Full Access)" : branchLabel || "Branch Read-Only"}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-[var(--border-subtle)] hover:border-red-500/50 hover:text-red-500 text-xs font-semibold text-[var(--text-secondary)] transition cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            {t.auth.signOut}
          </button>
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
              <div className="min-w-0">
                <span className="font-extrabold text-sm tracking-tight truncate block leading-none">
                  {t.appName}
                </span>
                <span className="text-[10px] text-[var(--text-secondary)] truncate block">
                  {isSuperAdmin ? "Super Admin" : user.branchCode || "Branch"}
                </span>
              </div>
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
              onClick={() => handleThemeChange(theme === "light" ? "dark" : "light")}
              className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
              aria-label="Toggle theme"
            >
              {theme === "light" ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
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
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center shrink-0">
                    <Bot className="h-5 w-5 text-white" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm truncate">{user.fullName}</div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      {isSuperAdmin ? "Super Admin" : branchLabel || "Branch User"}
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
              <div className="p-3 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300 text-xs font-semibold"
                >
                  <LogOut className="h-4 w-4" />
                  {t.auth.signOut}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Active Page Content */}
        <main className="flex-1 w-full max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 pb-24 lg:pb-8">
          {activeNav === "admin" && isSuperAdmin && (
            <AdminDashboardView
              banks={banks}
              language={language}
              onRefreshWorkspace={refreshWorkspace}
              onOpenBranchPackages={(branchId) => {
                setTargetBranchId(branchId);
                setActiveNav("packages");
              }}
              onOpenBranchDocuments={(branchId) => {
                setTargetBranchId(branchId);
                setActiveNav("documents");
              }}
              onInspectConversation={handleOpenConversation}
            />
          )}

          {activeNav === "packages" && (
            <PackagesView
              key={`pkgs-${targetBranchId || "all"}`}
              user={user}
              isSuperAdmin={isSuperAdmin}
              banks={banks}
              branches={branches}
              documents={documents}
              packages={packages}
              language={language}
              initialBranchId={targetBranchId}
              onRefreshWorkspace={refreshWorkspace}
              onAskAboutPackage={(pkg) => {
                setActiveBankId(pkg.bankId);
                setTargetPackageId(pkg.id);
                setActiveConversation(null);
                setMessages([]);
                setActiveNav("assistant");
              }}
              onOpenViewer={(doc) => setViewerDoc(doc)}
              onOpenDetails={(id, sheet) => setDetailsDoc({ id, sheet })}
            />
          )}

          {activeNav === "banks" && isSuperAdmin && (
            <BanksView
              banks={banks}
              language={language}
              isOwner={isSuperAdmin}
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
              key={`docs-${targetBranchId || "all"}-${uploadTargetBankId || "all"}`}
              user={user}
              banks={banks}
              branches={branches}
              documents={documents}
              language={language}
              isOwner={isSuperAdmin}
              initialBankId={uploadTargetBankId}
              initialBranchId={targetBranchId}
              onRefresh={refreshWorkspace}
              onOpenViewer={(doc) => setViewerDoc(doc)}
            />
          )}

          {activeNav === "assistant" && (
            <AssistantView
              key={`${activeConversation?.id || "new-chat"}-${targetPackageId || "nopkg"}`}
              userId={user.id}
              userRole={user.role}
              branchLabel={branchLabel}
              banks={banks}
              packages={packages}
              initialPackageId={targetPackageId}
              documents={documents}
              language={language}
              isOwner={isSuperAdmin}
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
              onOpenDetails={(id, sheet) => setDetailsDoc({ id, sheet })}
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
                          {conv.packageTitle && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                              {conv.packageTitle}
                            </span>
                          )}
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

                <div className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
                  <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                    {t.settings.accountLabel}
                  </div>
                  <div className="rounded-xl bg-[var(--bg-elevated)] p-3.5 text-xs space-y-1">
                    <div>
                      Username: <strong className="font-mono">{user.username || user.email}</strong>
                    </div>
                    <div>
                      Role:{" "}
                      <strong>
                        {isSuperAdmin ? "Super Admin (Full Control)" : "Branch User (Read-Only)"}
                      </strong>
                    </div>
                    {branchLabel && (
                      <div>
                        Assigned Branch: <strong>{branchLabel}</strong>
                      </div>
                    )}
                  </div>
                  {isSuperAdmin && (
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
                  )}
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

              {/* Super Admin Password Change */}
              {isSuperAdmin && (
                <form
                  onSubmit={handleChangePassword}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3"
                >
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    <KeyRound className="h-4 w-4 text-teal-500" />
                    Change Super Admin Password
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <input
                      type="password"
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Current password"
                      autoComplete="current-password"
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 outline-none focus:border-teal-500"
                    />
                    <input
                      type="password"
                      required
                      minLength={4}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="New PIN / password (min 4, e.g. 12345)"
                      autoComplete="new-password"
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 outline-none focus:border-teal-500"
                    />
                  </div>
                  {pwFeedback && (
                    <p
                      className={`text-xs ${
                        pwFeedback.kind === "ok" ? "text-emerald-500" : "text-red-500"
                      }`}
                    >
                      {pwFeedback.text}
                    </p>
                  )}
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={pwBusy || !currentPassword || newPassword.length < 4}
                      className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                    >
                      {pwBusy ? "Updating..." : "Update Password"}
                    </button>
                  </div>
                </form>
              )}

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

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="px-4 py-2.5 rounded-xl border border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                  {t.auth.signOut}
                </button>
              </div>
            </div>
          )}
        </main>

        {/* Mobile Bottom Navigation */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur px-1 py-1.5 grid grid-cols-5 gap-1">
          {mobileBottomNav.map(([id, Icon, label]) => {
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

      {/* Excel Worksheet & Document Details Modal */}
      {detailsDoc && (
        <DocumentDetailsModal
          documentId={detailsDoc.id}
          initialSheet={detailsDoc.sheet ?? null}
          language={language}
          onClose={() => setDetailsDoc(null)}
          onOpenViewer={(doc) => setViewerDoc(doc)}
        />
      )}
    </div>
  );
}
