"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  FileUp,
  GitCompare,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  Zap,
  ZoomIn,
} from "lucide-react";
import { PageImageLightbox } from "@/components/PageImageLightbox";
import { UI_COPY } from "@/lib/i18n";
import { getPdfJs, renderPdfPageToDataUrl } from "@/lib/pdf-client";
import { uploadAndIndexPdf, type PdfUploadProgress } from "@/lib/upload-pdf-client";
import type {
  BankRecord,
  Citation,
  ConversationRecord,
  DocumentRecord,
  Language,
  MessageRecord,
} from "@/types/botbuddy";

type ChatMode = "single_bank" | "single_document" | "compare_documents" | "compare_banks";

interface AssistantViewProps {
  userId: string;
  banks: BankRecord[];
  documents: DocumentRecord[];
  language: Language;
  onLanguageChange: (lang: Language) => void;
  activeBankId: string;
  onActiveBankChange: (bankId: string) => void;
  activeConversation: ConversationRecord | null;
  messages: MessageRecord[];
  onMessagesChange: (msgs: MessageRecord[]) => void;
  onConversationChange: (conv: ConversationRecord | null) => void;
  onConversationActivity?: (conv: ConversationRecord) => void;
  onRefreshWorkspace: () => Promise<void>;
  onOpenViewer: (doc: {
    id: string;
    title: string;
    bankName?: string;
    page?: number;
  }) => void;
}

export function AssistantView({
  userId,
  banks,
  documents,
  language,
  onLanguageChange,
  activeBankId,
  onActiveBankChange,
  activeConversation,
  messages,
  onMessagesChange,
  onConversationChange,
  onConversationActivity,
  onRefreshWorkspace,
  onOpenViewer,
}: AssistantViewProps) {
  const t = UI_COPY[language].assistant;
  const endRef = useRef<HTMLDivElement | null>(null);
  const directFileInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<ChatMode>(activeConversation?.mode || "single_bank");
  const [selectedDocId, setSelectedDocId] = useState<string>(
    activeConversation?.documentId || ""
  );
  const [compareDocId, setCompareDocId] = useState<string>(
    activeConversation?.compareDocumentId || ""
  );
  const [compareBankId, setCompareBankId] = useState<string>(
    activeConversation?.compareBankId || ""
  );

  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [inspectingCitationKey, setInspectingCitationKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lightboxCitation, setLightboxCitation] = useState<Citation | null>(null);
  const [expandedGalleryMsgIds, setExpandedGalleryMsgIds] = useState<Record<string, boolean>>({});

  // Direct inline PDF upload inside chatbot
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<PdfUploadProgress | null>(null);
  const [uploadSuccessMsg, setUploadSuccessMsg] = useState<string | null>(null);

  const currentBankId = activeBankId || banks[0]?.id || "";
  const currentBank = banks.find((b) => b.id === currentBankId) || null;

  const bankDocs = useMemo(
    () => documents.filter((d) => d.bankId === currentBankId && d.status !== "failed"),
    [documents, currentBankId]
  );

  const otherBanks = useMemo(
    () => banks.filter((b) => b.id !== currentBankId),
    [banks, currentBankId]
  );

  // Derive valid effective selections without cascading setState effects
  const effectiveDocId = useMemo(() => {
    if (selectedDocId && bankDocs.some((d) => d.id === selectedDocId)) {
      return selectedDocId;
    }
    return bankDocs[0]?.id || "";
  }, [selectedDocId, bankDocs]);

  const effectiveCompareDocId = useMemo(() => {
    if (
      compareDocId &&
      compareDocId !== effectiveDocId &&
      bankDocs.some((d) => d.id === compareDocId)
    ) {
      return compareDocId;
    }
    return bankDocs.find((d) => d.id !== effectiveDocId)?.id || "";
  }, [compareDocId, effectiveDocId, bankDocs]);

  const effectiveCompareBankId = useMemo(() => {
    if (compareBankId && otherBanks.some((b) => b.id === compareBankId)) {
      return compareBankId;
    }
    return otherBanks[0]?.id || "";
  }, [compareBankId, otherBanks]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  async function sendQuestion(
    questionText: string,
    options?: {
      regenerate?: boolean;
      liveVisionImages?: Array<{
        bankName: string;
        documentTitle: string;
        pageNumber: number;
        sectionTitle?: string | null;
        imageDataUrl: string;
      }>;
    }
  ) {
    const trimmed = questionText.trim();
    if (!trimmed || !currentBankId || sending) return;

    if (mode === "compare_banks" && !effectiveCompareBankId) {
      setError("Please select a second bank to compare.");
      return;
    }
    if (mode === "compare_documents" && (!effectiveDocId || !effectiveCompareDocId)) {
      setError("Upload at least two documents/editions under this bank to compare.");
      return;
    }

    setError(null);
    setSending(true);

    const tempId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `temp-${crypto.randomUUID()}`
        : `temp-${messages.length + 1}`;
    const streamingAssistantId = `stream-${tempId}`;

    const baseMessages = options?.regenerate
      ? messages.filter((_, idx) => idx < messages.length - 1 || messages[idx].role !== "assistant")
      : [
          ...messages,
          {
            id: tempId,
            conversationId: activeConversation?.id || "pending",
            role: "user" as const,
            content: trimmed,
            language,
            citations: [],
            metadata: {},
            createdAt: new Date().toISOString(),
          },
        ];

    onMessagesChange(baseMessages);
    if (!options?.regenerate) setInput("");

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          conversationId: activeConversation?.id || null,
          bankId: currentBankId,
          compareBankId: mode === "compare_banks" ? effectiveCompareBankId : null,
          documentId:
            mode === "single_document" || mode === "compare_documents"
              ? effectiveDocId || null
              : null,
          compareDocumentId:
            mode === "compare_documents" ? effectiveCompareDocId || null : null,
          mode,
          language,
          question: trimmed,
          regenerate: Boolean(options?.regenerate),
          stream: true,
          liveVisionImages: options?.liveVisionImages,
        }),
      });

      const contentType = res.headers.get("content-type") || "";
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setError(errJson.error || "Failed to generate answer.");
        onMessagesChange(messages);
        return;
      }

      if (contentType.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let streamedText = "";
        let streamedCitations: Citation[] = [];
        let resolvedConvId = activeConversation?.id || "";
        let finalMessage: MessageRecord | null = null;
        let isCached = false;

        const syncStreamMessage = () => {
          const draft: MessageRecord = {
            id: finalMessage?.id || streamingAssistantId,
            conversationId: resolvedConvId || "pending",
            role: "assistant",
            content: streamedText,
            language,
            citations: streamedCitations,
            metadata: { cached: isCached, streaming: !finalMessage },
            createdAt: finalMessage?.createdAt || new Date().toISOString(),
          };
          onMessagesChange([...baseMessages, draft]);
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() || "";

          for (const frame of frames) {
            const dataLine = frame
              .split("\n")
              .find((l) => l.startsWith("data: "))
              ?.slice(6);
            if (!dataLine) continue;

            const evt = JSON.parse(dataLine) as {
              type: "meta" | "delta" | "done" | "error";
              conversationId?: string;
              citations?: Citation[];
              delta?: string;
              cached?: boolean;
              message?: MessageRecord;
              error?: string;
            };

            if (evt.type === "error") {
              throw new Error(evt.error || "Failed to generate answer.");
            }
            if (evt.type === "meta") {
              if (evt.conversationId) resolvedConvId = evt.conversationId;
              if (Array.isArray(evt.citations)) streamedCitations = evt.citations;
              isCached = Boolean(evt.cached);
              syncStreamMessage();
            } else if (evt.type === "delta" && evt.delta) {
              streamedText += evt.delta;
              syncStreamMessage();
            } else if (evt.type === "done" && evt.message) {
              finalMessage = evt.message;
              streamedText = evt.message.content;
              streamedCitations = evt.message.citations || streamedCitations;
              isCached = Boolean(evt.cached);
              onMessagesChange([...baseMessages, evt.message]);
            }
          }
        }

        if (resolvedConvId) {
          const updatedConv: ConversationRecord = activeConversation
            ? {
                ...activeConversation,
                updatedAt: new Date().toISOString(),
                messageCount: baseMessages.length + 1,
              }
            : {
                id: resolvedConvId,
                userId,
                bankId: currentBankId,
                bankName: currentBank?.name || null,
                compareBankId:
                  mode === "compare_banks" ? effectiveCompareBankId : null,
                documentId: effectiveDocId || null,
                compareDocumentId: effectiveCompareDocId || null,
                mode,
                title: trimmed.slice(0, 72),
                language,
                messageCount: baseMessages.length + 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              };
          if (!activeConversation) onConversationChange(updatedConv);
          onConversationActivity?.(updatedConv);
        }
      } else {
        const data = await res.json();
        if (!activeConversation && data.conversationId) {
          const createdConv: ConversationRecord = {
            id: data.conversationId,
            userId,
            bankId: currentBankId,
            bankName: currentBank?.name || null,
            compareBankId: mode === "compare_banks" ? effectiveCompareBankId : null,
            documentId: effectiveDocId || null,
            compareDocumentId: effectiveCompareDocId || null,
            mode,
            title: trimmed.slice(0, 72),
            language,
            messageCount: baseMessages.length + 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          onConversationChange(createdConv);
          onConversationActivity?.(createdConv);
        }
        onMessagesChange([...baseMessages, data.message]);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while contacting AI Assistant."
      );
      onMessagesChange(messages);
    } finally {
      setSending(false);
    }
  }

  async function handleDirectPdfSelected(file: File | null) {
    if (!file || !currentBankId || uploadingPdf) return;
    setError(null);
    setUploadSuccessMsg(null);
    setUploadingPdf(true);
    try {
      const result = await uploadAndIndexPdf({
        file,
        userId,
        bankId: currentBankId,
        enableAutoVision: true,
        onProgress: (p) => setUploadProgress(p),
      });
      setSelectedDocId(result.documentId);
      setUploadSuccessMsg(
        language === "ur"
          ? `"${result.title}" (${result.totalPages} pages) upload aur index ho gaya hai! Ab aap seedha sawal pooch sakte hain.`
          : `"${result.title}" (${result.totalPages} pages, ${result.ocrPages} Vision/OCR) is ready! Ask any question below.`
      );
      await onRefreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : "PDF upload failed.");
    } finally {
      setUploadingPdf(false);
      if (directFileInputRef.current) {
        directFileInputRef.current.value = "";
      }
    }
  }

  function handleNewChat() {
    onConversationChange(null);
    onMessagesChange([]);
    setError(null);
  }

  async function handleClearChat() {
    if (activeConversation) {
      await fetch(`/api/conversations/${activeConversation.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearMessages: true }),
      }).catch(() => {});
    }
    onMessagesChange([]);
    await onRefreshWorkspace();
  }

  async function handleCopy(msg: MessageRecord) {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  }

  async function handleRegenerate(assistantIndex: number) {
    // Find the nearest preceding user prompt
    for (let i = assistantIndex - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        await sendQuestion(messages[i].content, { regenerate: true });
        return;
      }
    }
  }

  async function handleInspectCitationVisually(citation: Citation, relatedQuestion: string) {
    const key = `${citation.documentId}:${citation.pageNumber}`;
    setInspectingCitationKey(key);
    setError(null);
    try {
      const pdfjs = await getPdfJs();
      const pdfDoc = await pdfjs.getDocument({
        url: `/api/documents/${citation.documentId}/file`,
        withCredentials: true,
        disableAutoFetch: true,
      }).promise;
      const imageDataUrl = await renderPdfPageToDataUrl(
        pdfDoc,
        citation.pageNumber,
        1650,
        0.85
      );
      pdfDoc.destroy?.();

      // Persist Vision OCR on that page too
      await fetch(`/api/documents/${citation.documentId}/pages/${citation.pageNumber}/vision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageDataUrl, question: relatedQuestion }),
      }).catch(() => {});

      const visualPrompt =
        language === "ur"
          ? `PDF Page ${citation.pageNumber} (${citation.documentTitle}) ki visual drawing/image ko dhyan se dekh kar is sawal ka mukammal jawab dein: ${relatedQuestion}`
          : `Inspecting the official PDF Page ${citation.pageNumber} (${citation.documentTitle}) visually, provide complete accurate details for: ${relatedQuestion}`;

      await sendQuestion(visualPrompt, {
        liveVisionImages: [
          {
            bankName: citation.bankName,
            documentTitle: citation.documentTitle,
            pageNumber: citation.pageNumber,
            sectionTitle: citation.sectionTitle,
            imageDataUrl,
          },
        ],
      });
    } catch {
      setError("Could not render this PDF page for live visual inspection.");
    } finally {
      setInspectingCitationKey(null);
    }
  }

  return (
    <div className="flex flex-col h-[calc(100vh-8.5rem)] lg:h-[calc(100vh-3.5rem)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden shadow-sm">
      {/* Top Control Bar */}
      <div className="p-3 sm:p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 space-y-2.5 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                mode === "compare_banks"
                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-500/30"
                  : "bg-teal-500/15 text-teal-600 dark:text-teal-300 border-teal-500/30"
              }`}
            >
              {mode === "compare_banks" ? (
                <GitCompare className="h-3.5 w-3.5" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              {mode === "compare_banks" ? t.crossBankBadge : t.isolatedBadge}
            </span>

            {/* Mode Pills */}
            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px] overflow-x-auto max-w-full">
              {(
                [
                  ["single_bank", t.modeSingleBank],
                  ["single_document", t.modeSingleDoc],
                  ["compare_documents", t.modeCompareDocs],
                  ["compare_banks", t.modeCompareBanks],
                ] as Array<[ChatMode, string]>
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    setError(null);
                  }}
                  className={`px-2.5 py-1 rounded-lg font-medium whitespace-nowrap transition cursor-pointer ${
                    mode === m
                      ? "bg-teal-600 text-white shadow-sm"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Inline Language Switcher */}
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => onLanguageChange("en")}
                className={`px-2 py-1 rounded-md font-semibold cursor-pointer ${
                  language === "en" ? "bg-teal-600 text-white" : "text-[var(--text-secondary)]"
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => onLanguageChange("ur")}
                className={`px-2 py-1 rounded-md font-semibold cursor-pointer ${
                  language === "ur" ? "bg-teal-600 text-white" : "text-[var(--text-secondary)]"
                }`}
              >
                Roman Urdu
              </button>
            </div>

            {currentBankId && (
              <>
                <input
                  ref={directFileInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  disabled={uploadingPdf}
                  onChange={(e) => handleDirectPdfSelected(e.target.files?.[0] || null)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingPdf}
                  onClick={() => directFileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                >
                  {uploadingPdf ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileUp className="h-3.5 w-3.5" />
                  )}
                  <span>{t.uploadQuickBtn}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleNewChat}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.newChat}</span>
            </button>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={handleClearChat}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:text-red-500 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                title={t.clearChat}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Selectors Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          <div>
            <label className="sr-only">{t.selectBank}</label>
            <select
              value={currentBankId}
              onChange={(e) => {
                onActiveBankChange(e.target.value);
                onConversationChange(null);
                onMessagesChange([]);
              }}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
            >
              {banks.length === 0 && <option value="">No bank created yet</option>}
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  Bank: {b.name} ({b.documentCount || 0} docs)
                </option>
              ))}
            </select>
          </div>

          {(mode === "single_document" || mode === "compare_documents") && (
            <div>
              <select
                value={effectiveDocId}
                onChange={(e) => setSelectedDocId(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs outline-none focus:border-teal-500"
              >
                {bankDocs.length === 0 && <option value="">No documents in bank</option>}
                {bankDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    Doc A: {d.title} ({d.edition})
                  </option>
                ))}
              </select>
            </div>
          )}

          {mode === "compare_documents" && (
            <div>
              <select
                value={effectiveCompareDocId}
                onChange={(e) => setCompareDocId(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs outline-none focus:border-teal-500"
              >
                {bankDocs.length < 2 && (
                  <option value="">Need 2+ documents to compare</option>
                )}
                {bankDocs
                  .filter((d) => d.id !== effectiveDocId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      Doc B: {d.title} ({d.edition})
                    </option>
                  ))}
              </select>
            </div>
          )}

          {mode === "compare_banks" && (
            <div>
              <select
                value={effectiveCompareBankId}
                onChange={(e) => setCompareBankId(e.target.value)}
                className="w-full rounded-xl border border-amber-500/40 bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold outline-none focus:border-amber-500"
              >
                {otherBanks.length === 0 && (
                  <option value="">Add a 2nd bank to compare</option>
                )}
                {otherBanks.map((b) => (
                  <option key={b.id} value={b.id}>
                    Compare With: {b.name} ({b.documentCount || 0} docs)
                  </option>
                ))}
              </select>
            </div>
          )}

          {mode === "single_bank" && (
            <div className="hidden sm:flex items-center px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] truncate">
              <FileText className="h-3.5 w-3.5 mr-1.5 text-teal-500 shrink-0" />
              <span className="truncate">
                {t.allBankDocuments} ({bankDocs.length})
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Chat Messages Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-5 space-y-5">
        {!currentBank && (
          <div className="max-w-lg mx-auto my-12 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 text-center space-y-2">
            <AlertTriangle className="h-7 w-7 text-amber-500 mx-auto" />
            <p className="text-sm font-semibold">Add a bank workspace first</p>
            <p className="text-xs text-[var(--text-secondary)]">
              Create a bank under My Banks and upload its PDF manual to begin asking questions.
            </p>
          </div>
        )}

        {currentBank && messages.length === 0 && (
          <div className="max-w-2xl mx-auto my-6 sm:my-12 text-center space-y-6">
            <div className="inline-flex h-14 w-14 rounded-2xl bg-gradient-to-br from-teal-600 to-emerald-700 items-center justify-center shadow-xl shadow-teal-900/30">
              <Bot className="h-7 w-7 text-white" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold tracking-tight">
                {t.emptyStateTitle}
              </h2>
              <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1.5 max-w-lg mx-auto">
                {t.emptyStateSubtitle}
              </p>
            </div>

            {bankDocs.length === 0 ? (
              <div className="rounded-2xl border-2 border-dashed border-teal-500/40 bg-teal-500/5 p-6 text-xs text-[var(--text-secondary)] space-y-3">
                <FileUp className="h-8 w-8 mx-auto text-teal-500" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  {language === "ur"
                    ? `${currentBank.name} ka PDF direct yahan upload karein aur sawal poochein`
                    : `Upload a ${currentBank.name} PDF directly here to start asking questions`}
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  {language === "ur"
                    ? "Bina kisi login ke — seedha PDF select karein, BotBuddy usay read karke exact page references ke saath jawab dega."
                    : "Supports multi-hundred-page bank manuals, architectural drawings, tables, and scanned sheets with Vision OCR."}
                </p>
                <button
                  type="button"
                  disabled={uploadingPdf}
                  onClick={() => directFileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 text-white text-sm font-semibold shadow-md cursor-pointer"
                >
                  {uploadingPdf ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileUp className="h-4 w-4" />
                  )}
                  {language === "ur"
                    ? `${currentBank.name} PDF Upload Karein`
                    : `Upload ${currentBank.name} PDF`}
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 text-left">
                <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)] text-center">
                  {t.suggestedTitle}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {t.suggestedQuestions.map((sq) => (
                    <button
                      key={sq}
                      type="button"
                      onClick={() => sendQuestion(sq)}
                      className="text-left rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 hover:border-teal-500/60 hover:bg-teal-500/10 p-3 text-xs font-medium leading-relaxed transition cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-teal-500 mb-1" />
                      {sq}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {messages.map((msg, idx) => {
          const isUser = msg.role === "user";
          const relatedQuestion =
            !isUser && idx > 0 && messages[idx - 1]?.role === "user"
              ? messages[idx - 1].content
              : "";

          return (
            <div
              key={msg.id}
              className={`flex gap-3 ${isUser ? "justify-end" : "justify-start"}`}
            >
              {!isUser && (
                <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-700 flex items-center justify-center text-white shrink-0 mt-1 shadow">
                  <Bot className="h-4 w-4" />
                </div>
              )}

              <div
                className={`max-w-[92%] sm:max-w-[82%] space-y-2.5 ${
                  isUser ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`rounded-2xl px-4 py-3 text-sm shadow-sm ${
                    isUser
                      ? "bg-gradient-to-br from-teal-600 to-emerald-700 text-white rounded-tr-sm"
                      : "bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)] rounded-tl-sm"
                  }`}
                >
                  {isUser ? (
                    <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                  ) : (
                    <div className="botbuddy-markdown text-sm">
                      {msg.content ? (
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {msg.content}
                        </ReactMarkdown>
                      ) : (
                        <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-500" />
                          <span>{t.thinking}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Assistant Action Bar + Timestamp */}
                <div
                  className={`flex items-center gap-3 px-1 text-[11px] text-[var(--text-secondary)] ${
                    isUser ? "justify-end" : "justify-between"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    {!isUser && msg.language === "ur" ? " · Roman Urdu" : ""}
                    {!isUser && Boolean(msg.metadata?.cached) && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-semibold text-[10px]">
                        <Zap className="h-2.5 w-2.5" />
                        Cached
                      </span>
                    )}
                  </span>

                  {!isUser && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopy(msg)}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {copiedId === msg.id ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                            {t.copied}
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            {t.copyAnswer}
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => handleRegenerate(idx)}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t.regenerate}
                      </button>
                    </div>
                  )}
                </div>

                {/* Clickable Verified Source Citations + Real PDF Page Preview Images */}
                {!isUser && msg.citations && msg.citations.length > 0 && (() => {
                  const visualCitations = msg.citations.filter((c) => Boolean(c.thumbnailUrl));
                  const isExpanded = Boolean(expandedGalleryMsgIds[msg.id]);
                  const displayedVisuals = isExpanded
                    ? visualCitations
                    : visualCitations.slice(0, 4);

                  return (
                    <div className="space-y-2.5 w-full">
                      {/* Source Citations Bar */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 text-teal-500" />
                          {t.sources} ({msg.citations.length})
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {msg.citations.slice(0, 6).map((c) => {
                            const citKey = `${c.documentId}:${c.pageNumber}`;
                            const isInspecting = inspectingCitationKey === citKey;

                            return (
                              <div
                                key={citKey}
                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-2.5 flex flex-col justify-between gap-2 hover:border-teal-500/50 transition"
                              >
                                <div>
                                  <div className="flex items-center justify-between gap-1.5 text-[11px]">
                                    <span className="font-bold text-teal-600 dark:text-teal-300 truncate">
                                      {c.bankName}
                                    </span>
                                    <span className="font-mono font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                                      PDF p.{c.pageNumber}
                                      {c.pageLabel ? ` (${c.pageLabel})` : ""}
                                    </span>
                                  </div>
                                  <div className="text-xs font-semibold truncate mt-1">
                                    {c.documentTitle}
                                  </div>
                                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                                    {c.edition}
                                    {c.sectionTitle ? ` · ${c.sectionTitle}` : ""}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 flex-wrap pt-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenViewer({
                                        id: c.documentId,
                                        title: c.documentTitle,
                                        bankName: c.bankName,
                                        page: c.pageNumber,
                                      })
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <FileText className="h-3 w-3" />
                                    {t.openPage} {c.pageNumber}
                                  </button>

                                  {c.thumbnailUrl && (
                                    <button
                                      type="button"
                                      onClick={() => setLightboxCitation(c)}
                                      className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <ZoomIn className="h-3 w-3 text-teal-500" />
                                      Zoom / Crop
                                    </button>
                                  )}

                                  {c.hasVisualContent && relatedQuestion && (
                                    <button
                                      type="button"
                                      disabled={isInspecting || sending}
                                      onClick={() =>
                                        handleInspectCitationVisually(c, relatedQuestion)
                                      }
                                      className="px-2 py-1 rounded-lg border border-teal-500/40 bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-300 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                                    >
                                      {isInspecting ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Eye className="h-3 w-3" />
                                      )}
                                      {t.inspectVisual}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Actual PDF Page Preview Images Gallery */}
                      {visualCitations.length > 0 && (
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
                              <ImageIcon className="h-3.5 w-3.5 text-teal-500" />
                              {language === "ur"
                                ? `Original PDF Page Previews (${visualCitations.length})`
                                : `Referenced PDF Page Images (${visualCitations.length})`}
                            </div>
                            {visualCitations.length > 4 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedGalleryMsgIds((prev) => ({
                                    ...prev,
                                    [msg.id]: !prev[msg.id],
                                  }))
                                }
                                className="text-[11px] font-semibold text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                              >
                                {isExpanded
                                  ? "Show fewer"
                                  : `Show all ${visualCitations.length} pages`}
                              </button>
                            )}
                          </div>

                          <div
                            className={`grid gap-3 ${
                              displayedVisuals.length === 1
                                ? "grid-cols-1 max-w-md"
                                : "grid-cols-1 sm:grid-cols-2"
                            }`}
                          >
                            {displayedVisuals.map((c) => {
                              const imgKey = `img:${c.documentId}:${c.pageNumber}`;
                              const fullImgUrl =
                                c.previewUrl ||
                                `/api/documents/${c.documentId}/pages/${c.pageNumber}/image?variant=full`;

                              return (
                                <div
                                  key={imgKey}
                                  className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 overflow-hidden flex flex-col hover:border-teal-500/60 transition shadow-sm"
                                >
                                  <button
                                    type="button"
                                    onClick={() => setLightboxCitation(c)}
                                    className="relative w-full bg-white overflow-hidden aspect-[4/3] flex items-center justify-center cursor-zoom-in"
                                    title={`Zoom PDF Page ${c.pageNumber}`}
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={c.thumbnailUrl!}
                                      alt={`${c.bankName} — ${c.documentTitle} PDF Page ${c.pageNumber}`}
                                      loading="lazy"
                                      decoding="async"
                                      className="w-full h-full object-contain group-hover:scale-[1.02] transition-transform duration-200"
                                    />
                                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-mono font-semibold backdrop-blur-xs">
                                      PDF Page {c.pageNumber}
                                      {c.pageLabel ? ` · ${c.pageLabel}` : ""}
                                    </span>
                                    <span className="absolute bottom-2 right-2 px-2 py-1 rounded-lg bg-slate-900/80 text-white text-[10px] font-semibold inline-flex items-center gap-1 opacity-90 group-hover:opacity-100 transition">
                                      <ZoomIn className="h-3 w-3 text-teal-400" />
                                      Zoom & Crop
                                    </span>
                                  </button>

                                  <div className="p-2.5 flex flex-col gap-1.5">
                                    <div className="text-[11px] font-semibold truncate">
                                      {c.bankName} · {c.documentTitle}
                                    </div>
                                    {c.sectionTitle && (
                                      <div className="text-[10px] text-[var(--text-secondary)] truncate">
                                        {c.sectionTitle}
                                      </div>
                                    )}
                                    <div className="flex items-center gap-1.5 flex-wrap pt-1">
                                      <button
                                        type="button"
                                        onClick={() => setLightboxCitation(c)}
                                        className="px-2 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <ZoomIn className="h-3 w-3" />
                                        Zoom HD
                                      </button>
                                      <a
                                        href={fullImgUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-[10px] font-semibold inline-flex items-center gap-1"
                                      >
                                        <ExternalLink className="h-3 w-3" />
                                        Full Page
                                      </a>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenViewer({
                                            id: c.documentId,
                                            title: c.documentTitle,
                                            bankName: c.bankName,
                                            page: c.pageNumber,
                                          })
                                        }
                                        className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <FileText className="h-3 w-3 text-teal-500" />
                                        Original PDF
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {isUser && (
                <div className="h-8 w-8 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0 mt-1">
                  <User className="h-4 w-4 text-[var(--text-secondary)]" />
                </div>
              )}
            </div>
          );
        })}

        {sending &&
          !messages.some((m) => m.role === "assistant" && m.metadata?.streaming) && (
            <div className="flex items-start gap-3">
              <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-700 flex items-center justify-center text-white shrink-0">
                <Bot className="h-4 w-4" />
              </div>
              <div className="rounded-2xl rounded-tl-sm bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-secondary)] flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin text-teal-500" />
                <span>{t.thinking}</span>
              </div>
            </div>
          )}

        <div ref={endRef} />
      </div>

      {/* Composer + Live Inline PDF Upload Progress */}
      <div className="p-3 sm:p-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
        {uploadingPdf && uploadProgress && (
          <div className="mb-3 rounded-xl border border-teal-500/30 bg-teal-500/10 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold">
              <span className="flex items-center gap-2 text-teal-700 dark:text-teal-300 truncate">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span className="truncate">{uploadProgress.stage}</span>
              </span>
              <span className="font-mono shrink-0">{uploadProgress.percent}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-black/15 dark:bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-teal-500 to-emerald-400 transition-all duration-300"
                style={{ width: `${uploadProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {uploadSuccessMsg && !uploadingPdf && (
          <div className="mb-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{uploadSuccessMsg}</span>
          </div>
        )}

        {error && (
          <div className="mb-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500 dark:text-red-300">
            {error}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendQuestion(input);
          }}
          className="flex items-end gap-2"
        >
          <button
            type="button"
            disabled={!currentBankId || uploadingPdf}
            onClick={() => directFileInputRef.current?.click()}
            title={t.uploadQuickBtn}
            className="h-10 sm:h-11 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 hover:text-teal-500 disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer transition"
          >
            {uploadingPdf ? (
              <Loader2 className="h-4 w-4 animate-spin text-teal-500" />
            ) : (
              <Paperclip className="h-4 w-4" />
            )}
          </button>
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendQuestion(input);
              }
            }}
            disabled={!currentBankId || sending}
            placeholder={t.inputPlaceholder}
            className="flex-1 resize-none max-h-36 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
          />
          <button
            type="submit"
            disabled={!input.trim() || !currentBankId || sending}
            className="h-10 sm:h-11 px-4 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white font-semibold text-sm flex items-center gap-1.5 shadow-md cursor-pointer transition shrink-0"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">{t.send}</span>
          </button>
        </form>
      </div>

      {/* High-Resolution PDF Page Lightbox with Zoom & Region Crops */}
      {lightboxCitation && (
        <PageImageLightbox
          citation={lightboxCitation}
          onClose={() => setLightboxCitation(null)}
          onOpenOriginalPdf={() =>
            onOpenViewer({
              id: lightboxCitation.documentId,
              title: lightboxCitation.documentTitle,
              bankName: lightboxCitation.bankName,
              page: lightboxCitation.pageNumber,
            })
          }
        />
      )}
    </div>
  );
}
