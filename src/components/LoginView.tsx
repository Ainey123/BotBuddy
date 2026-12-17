"use client";

import React, { useState } from "react";
import {
  AlertCircle,
  Bot,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  Moon,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { UI_COPY } from "@/lib/i18n";
import type { Language, UserProfile } from "@/types/botbuddy";

interface LoginViewProps {
  language: Language;
  theme: "light" | "dark" | "system";
  onLanguageChange: (lang: Language) => void;
  onThemeChange: (theme: "light" | "dark" | "system") => void;
  onAuthenticated: (user: UserProfile) => Promise<void> | void;
}

export function LoginView({
  language,
  theme,
  onLanguageChange,
  onThemeChange,
  onAuthenticated,
}: LoginViewProps) {
  const t = UI_COPY[language];
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!identifier.trim() || !password || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: identifier.trim(),
          password,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Invalid username or password.");
        return;
      }
      setPassword("");
      await onAuthenticated(data.user as UserProfile);
    } catch {
      setError(
        language === "ur"
          ? "Server se rabta nahi ho saka. Dobara koshish karein."
          : "Network error while signing in. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)] relative overflow-hidden">
      {/* Subtle architectural background glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 h-96 w-[44rem] rounded-full bg-teal-600/15 blur-3xl"
      />

      {/* Top Controls */}
      <header className="relative z-10 w-full max-w-5xl mx-auto px-4 py-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center shadow-lg shadow-teal-900/30">
            <Bot className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="font-extrabold tracking-tight text-sm leading-none">
              {t.appName}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              {language === "ur"
                ? "Multi-Branch Document Intelligence"
                : "Multi-Branch Document Intelligence"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onLanguageChange(language === "en" ? "ur" : "en")}
            className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Globe className="h-3.5 w-3.5 text-teal-500" />
            {language === "en" ? "Roman Urdu" : "English"}
          </button>
          <button
            type="button"
            onClick={() => onThemeChange(theme === "light" ? "dark" : "light")}
            className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 cursor-pointer"
            aria-label="Toggle theme"
          >
            {theme === "light" ? (
              <Moon className="h-4 w-4" />
            ) : (
              <Sun className="h-4 w-4" />
            )}
          </button>
        </div>
      </header>

      {/* Centered Login Card */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-8">
        <div className="w-full max-w-md rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md p-6 sm:p-8 shadow-2xl space-y-6">
          <div className="text-center space-y-2.5">
            <div className="mx-auto h-14 w-14 rounded-2xl bg-gradient-to-br from-teal-600 to-emerald-800 flex items-center justify-center shadow-xl shadow-teal-900/30">
              <Lock className="h-6 w-6 text-white" />
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
              {t.auth.welcomeBack}
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed">
              {language === "ur"
                ? "Apne branch username ya Super Admin credentials se sign in karein. Har branch ka data aur document packages mukammal tor par alag aur mahfooz hain."
                : "Sign in with your branch login username or Super Admin credentials. Every branch workspace, BOQ, LOP drawing, and manual package is strictly isolated."}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs sm:text-sm text-red-600 dark:text-red-300 flex items-start gap-2"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="botbuddy-login-id"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                {language === "ur" ? "Username ya Email" : "Username or Email"}
              </label>
              <input
                id="botbuddy-login-id"
                type="text"
                autoComplete="username"
                autoFocus
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={
                  language === "ur"
                    ? "maslan superadmin ya ubl_midhranjha_abep"
                    : "e.g., superadmin or ubl_midhranjha_abep"
                }
                disabled={submitting}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-3 text-sm outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="botbuddy-login-pw"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                {t.auth.password}
              </label>
              <div className="relative">
                <input
                  id="botbuddy-login-pw"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  disabled={submitting}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-4 pr-11 py-3 text-sm outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || !identifier.trim() || !password}
              className="w-full rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white font-bold text-sm py-3 px-4 flex items-center justify-center gap-2 shadow-lg shadow-teal-900/25 transition cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t.auth.signingIn}
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" />
                  {t.auth.signIn}
                </>
              )}
            </button>
          </form>

          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-3.5 text-[11px] text-[var(--text-secondary)] flex items-start gap-2.5 leading-relaxed">
            <ShieldCheck className="h-4 w-4 text-teal-500 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-[var(--text-primary)]">
                {language === "ur"
                  ? "Private Company Multi-Branch System:"
                  : "Private Company Multi-Branch System:"}
              </span>{" "}
              {language === "ur"
                ? "Public signup band hai. Naye branch login ya password reset ke liye Super Admin se rabta karein."
                : "Public self-registration is disabled. Contact Super Admin for branch credentials or password resets."}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
