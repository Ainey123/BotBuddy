"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  AudioLines,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FileAudio,
  FileSpreadsheet,
  FileText,
  FileUp,
  FolderKanban,
  GitCompare,
  Image as ImageIcon,
  Loader2,
  Lock,
  Mic,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  User,
  Volume2,
  VolumeX,
  X,
  Zap,
  ZoomIn,
} from "lucide-react";
import { PageImageLightbox } from "@/components/PageImageLightbox";
import { UI_COPY } from "@/lib/i18n";
import { getPdfJs, renderPdfPageToDataUrl } from "@/lib/pdf-client";
import {
  isSpeechSynthesisSupported,
  speakAnswer,
  stopSpeaking,
} from "@/lib/speech";
import { uploadAndIndexPdf, type PdfUploadProgress } from "@/lib/upload-pdf-client";
import type {
  BankRecord,
  Citation,
  ConversationMode,
  ConversationRecord,
  DocumentPackageRecord,
  DocumentRecord,
  Language,
  MessageRecord,
  UserRole,
} from "@/types/botbuddy";

interface AssistantViewProps {
  userId: string;
  userRole: UserRole;
  branchLabel?: string | null;
  banks: BankRecord[];
  packages?: DocumentPackageRecord[];
  initialPackageId?: string | null;
  documents: DocumentRecord[];
  language: Language;
  isOwner: boolean;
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
  onOpenDetails?: (docId: string, sheet?: number) => void;
}

function formatDocOptionLabel(d: DocumentRecord): string {
  const statusTag = d.lifecycleStatus === "latest" ? "[LATEST]" : `[${d.lifecycleStatus.toUpperCase()}]`;
  const catTag = d.category === "boq" ? "BOQ" : "";
  return `${statusTag}${catTag ? ` [${catTag}]` : ""} ${d.title} (v${d.versionNumber} · ${d.edition})`;
}

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function AssistantView({
  userId,
  userRole,
  branchLabel,
  banks,
  packages = [],
  initialPackageId,
  documents,
  language,
  isOwner,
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
  onOpenDetails,
}: AssistantViewProps) {
  const isBranchUser = userRole === "branch_user";
  const t = UI_COPY[language].assistant;
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const directFileInputRef = useRef<HTMLInputElement | null>(null);
  const audioUploadInputRef = useRef<HTMLInputElement | null>(null);

  // Voice recording refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelRecordingFlagRef = useRef<boolean>(false);

  const defaultMode: ConversationMode =
    activeConversation?.mode ||
    (initialPackageId || (isBranchUser && packages.length > 0)
      ? "package_linked"
      : "latest_version");
  const [mode, setMode] = useState<ConversationMode>(defaultMode);
  const [selectedPackageId, setSelectedPackageId] = useState<string>(
    activeConversation?.packageId || initialPackageId || packages[0]?.id || ""
  );
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [selectedDocId, setSelectedDocId] = useState<string>(
    activeConversation?.documentId || ""
  );
  const [selectedBoqIds, setSelectedBoqIds] = useState<string[]>(
    activeConversation?.mode === "compare_boq_manual" && activeConversation.documentId
      ? [activeConversation.documentId]
      : []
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

  // Voice Input (Recording + Audio Upload -> Editable Transcript Review)
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [transcribingAudio, setTranscribingAudio] = useState(false);
  const [transcriptReviewNote, setTranscriptReviewNote] = useState<string | null>(null);

  // Voice Output (Free browser Web Speech API TTS)
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);

  // Owner-only direct inline PDF upload
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<PdfUploadProgress | null>(null);
  const [uploadSuccessMsg, setUploadSuccessMsg] = useState<string | null>(null);

  const effectivePackageId = useMemo(() => {
    if (selectedPackageId && packages.some((p) => p.id === selectedPackageId)) {
      return selectedPackageId;
    }
    return packages[0]?.id || "";
  }, [selectedPackageId, packages]);
  const effectivePackage =
    packages.find((p) => p.id === effectivePackageId) || null;

  const currentBankId =
    (mode === "package_linked" && effectivePackage?.bankId) ||
    activeBankId ||
    banks[0]?.id ||
    "";
  const currentBank = banks.find((b) => b.id === currentBankId) || null;

  const bankDocs = useMemo(
    () =>
      documents
        .filter((d) => d.bankId === currentBankId && d.status !== "failed" && d.isApproved)
        .sort((a, b) => {
          if (a.lifecycleStatus === "latest" && b.lifecycleStatus !== "latest") return -1;
          if (b.lifecycleStatus === "latest" && a.lifecycleStatus !== "latest") return 1;
          return (b.versionNumber || 1) - (a.versionNumber || 1);
        }),
    [documents, currentBankId]
  );

  const latestBankDocs = useMemo(
    () => bankDocs.filter((d) => d.lifecycleStatus === "latest"),
    [bankDocs]
  );

  const bankBoqDocs = useMemo(
    () => bankDocs.filter((d) => d.category === "boq"),
    [bankDocs]
  );

  const bankManualDocs = useMemo(
    () => bankDocs.filter((d) => d.category !== "boq"),
    [bankDocs]
  );

  const otherBanks = useMemo(
    () => banks.filter((b) => b.id !== currentBankId),
    [banks, currentBankId]
  );

  // Derive valid effective selections cleanly without cascading setState effects
  const effectiveDocId = useMemo(() => {
    if (mode === "compare_boq_manual") {
      const pool = bankBoqDocs.length > 0 ? bankBoqDocs : bankDocs;
      if (selectedDocId && pool.some((d) => d.id === selectedDocId)) {
        return selectedDocId;
      }
      return pool[0]?.id || "";
    }
    if (selectedDocId && bankDocs.some((d) => d.id === selectedDocId)) {
      return selectedDocId;
    }
    return bankDocs[0]?.id || "";
  }, [mode, selectedDocId, bankDocs, bankBoqDocs]);

  const effectiveSelectedBoqIds = useMemo(() => {
    const pool = bankBoqDocs.length > 0 ? bankBoqDocs : bankDocs;
    const valid = selectedBoqIds.filter((id) => pool.some((d) => d.id === id));
    if (valid.length > 0) return valid;
    if (bankBoqDocs.length > 0) return bankBoqDocs.slice(0, 1).map((d) => d.id);
    return pool.slice(0, 1).map((d) => d.id);
  }, [selectedBoqIds, bankBoqDocs, bankDocs]);

  const effectiveCompareDocId = useMemo(() => {
    if (mode === "compare_boq_manual") {
      const selectedSet = new Set(effectiveSelectedBoqIds);
      const pool = (bankManualDocs.length > 0 ? bankManualDocs : bankDocs).filter(
        (d) => !selectedSet.has(d.id)
      );
      if (compareDocId && pool.some((d) => d.id === compareDocId)) {
        return compareDocId;
      }
      return pool[0]?.id || "";
    }
    if (
      compareDocId &&
      compareDocId !== effectiveDocId &&
      bankDocs.some((d) => d.id === compareDocId)
    ) {
      return compareDocId;
    }
    return bankDocs.find((d) => d.id !== effectiveDocId)?.id || "";
  }, [mode, compareDocId, effectiveDocId, effectiveSelectedBoqIds, bankDocs, bankManualDocs]);

  const effectiveCompareBankId = useMemo(() => {
    if (compareBankId && otherBanks.some((b) => b.id === compareBankId)) {
      return compareBankId;
    }
    return otherBanks[0]?.id || "";
  }, [compareBankId, otherBanks]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  // Clean up speech synthesis & microphone stream on unmount
  useEffect(() => {
    return () => {
      stopSpeaking();
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((tr) => tr.stop());
      }
    };
  }, []);

  async function transcribeAudioBlob(blob: Blob, filename: string) {
    setError(null);
    setTranscribingAudio(true);
    setTranscriptReviewNote(null);
    try {
      if (blob.size === 0) {
        throw new Error("Recorded audio was empty. Please speak clearly and try again.");
      }
      if (blob.size > 10 * 1024 * 1024) {
        throw new Error("Audio exceeds the 10 MB Gemini Free-Tier limit.");
      }
      const fd = new FormData();
      fd.append("audio", blob, filename);
      fd.append("language", language);

      const res = await fetch("/api/audio/transcribe", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Audio transcription failed.");
      }

      const transcript = String(data.transcript || "").trim();
      if (!transcript) {
        setError(
          language === "ur"
            ? "Audio mein koi wazeh speech nahi mili. Dobara koshish karein."
            : "No clear speech detected in the audio. Please try again."
        );
        return;
      }

      // Let user review & edit before sending (never auto-send!)
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
      setTranscriptReviewNote(
        data.notes
          ? `${t.reviewTranscriptBanner} (${data.notes})`
          : t.reviewTranscriptBanner
      );
      setTimeout(() => inputRef.current?.focus(), 60);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to transcribe voice recording."
      );
    } finally {
      setTranscribingAudio(false);
    }
  }

  async function handleStartRecording() {
    setError(null);
    setTranscriptReviewNote(null);
    if (
      typeof window === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError(
        language === "ur"
          ? "Aap ke browser mein microphone recording support nahi hai. Audio file upload button istemal karein."
          : "Microphone recording is not supported in this browser. Use the audio upload button instead."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const candidateMimes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
        "audio/ogg",
      ];
      const chosenMime =
        candidateMimes.find((m) => MediaRecorder.isTypeSupported(m)) || "";

      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];
      cancelRecordingFlagRef.current = false;

      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) {
          audioChunksRef.current.push(evt.data);
        }
      };

      recorder.onstop = () => {
        if (recordTimerRef.current) {
          clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        stream.getTracks().forEach((tr) => tr.stop());
        mediaStreamRef.current = null;
        setIsRecording(false);
        setRecordingSeconds(0);

        if (cancelRecordingFlagRef.current) {
          audioChunksRef.current = [];
          return;
        }

        const mime = recorder.mimeType || chosenMime || "audio/webm";
        const ext = mime.includes("mp4")
          ? "m4a"
          : mime.includes("ogg")
          ? "ogg"
          : "webm";
        const blob = new Blob(audioChunksRef.current, { type: mime });
        audioChunksRef.current = [];
        void transcribeAudioBlob(blob, `voice-question.${ext}`);
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);
      recordTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => {
          if (prev >= 119) {
            recorder.stop();
            return 120;
          }
          return prev + 1;
        });
      }, 1000);
    } catch {
      setError(
        language === "ur"
          ? "Microphone permission deny ho gayi. Browser settings mein mic allow karein ya audio file upload karein."
          : "Microphone access was denied. Allow microphone access or upload an audio file instead."
      );
    }
  }

  function handleStopRecording(cancel = false) {
    cancelRecordingFlagRef.current = cancel;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    } else {
      if (recordTimerRef.current) {
        clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((tr) => tr.stop());
        mediaStreamRef.current = null;
      }
      setIsRecording(false);
      setRecordingSeconds(0);
    }
  }

  async function handleAudioFilePicked(file: File | null) {
    if (!file) return;
    await transcribeAudioBlob(file, file.name);
    if (audioUploadInputRef.current) {
      audioUploadInputRef.current.value = "";
    }
  }

  function handleToggleSpeak(msg: MessageRecord) {
    if (speakingMsgId === msg.id) {
      stopSpeaking();
      setSpeakingMsgId(null);
      return;
    }
    setError(null);
    const started = speakAnswer({
      text: msg.content,
      language: msg.language || language,
      onStart: () => setSpeakingMsgId(msg.id),
      onEnd: () => setSpeakingMsgId((prev) => (prev === msg.id ? null : prev)),
      onError: (errMsg) => {
        setSpeakingMsgId(null);
        setError(errMsg);
      },
    });
    if (!started) {
      setSpeakingMsgId(null);
    }
  }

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
    if (!trimmed || (!currentBankId && !effectivePackageId) || sending) return;

    if (mode === "package_linked" && !effectivePackageId) {
      setError("Please select an assigned branch document package first.");
      return;
    }

    if (mode === "compare_banks" && !effectiveCompareBankId) {
      setError("Please select a second bank to compare.");
      return;
    }
    if (
      mode === "compare_boq_manual" &&
      (effectiveSelectedBoqIds.length === 0 || !effectiveCompareDocId)
    ) {
      setError(
        "Select at least one BOQ document and one Bank Manual/Spec under this bank to compare."
      );
      return;
    }
    if (mode === "compare_documents" && (!effectiveDocId || !effectiveCompareDocId)) {
      setError("This bank needs at least two uploaded editions/documents to compare.");
      return;
    }

    stopSpeaking();
    setSpeakingMsgId(null);
    setTranscriptReviewNote(null);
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
          bankId: currentBankId || null,
          packageId: mode === "package_linked" ? effectivePackageId || null : null,
          compareBankId: !isBranchUser && mode === "compare_banks" ? effectiveCompareBankId : null,
          documentId:
            mode === "compare_boq_manual"
              ? effectiveSelectedBoqIds[0] || null
              : mode === "single_document" || mode === "compare_documents"
              ? effectiveDocId || null
              : null,
          documentIds:
            mode === "compare_boq_manual" && effectiveSelectedBoqIds.length > 0
              ? effectiveSelectedBoqIds
              : null,
          compareDocumentId:
            mode === "compare_documents" || mode === "compare_boq_manual"
              ? effectiveCompareDocId || null
              : null,
          categoryFilter:
            mode === "latest_version" || mode === "single_bank"
              ? categoryFilter
              : "all",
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
    if (!isOwner || !file || !currentBankId || uploadingPdf) return;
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
          ? `"${result.title}" (${result.totalPages} pages) upload aur index ho gaya hai!`
          : `"${result.title}" (${result.totalPages} pages, ${result.ocrPages} Vision/OCR) is ready!`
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
    stopSpeaking();
    setSpeakingMsgId(null);
    onConversationChange(null);
    onMessagesChange([]);
    setError(null);
  }

  async function handleClearChat() {
    stopSpeaking();
    setSpeakingMsgId(null);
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
      // Ignore clipboard failures
    }
  }

  async function handleRegenerate(assistantIndex: number) {
    for (let i = assistantIndex - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        await sendQuestion(messages[i].content, { regenerate: true });
        return;
      }
    }
  }

  async function handleInspectCitationVisually(citation: Citation, relatedQuestion: string) {
    const key = `${citation.documentId}:${citation.sourceType || "pdf"}:${citation.pageNumber}`;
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

      // Run Vision analysis (persists if owner, read-only live inspection if public visitor)
      await fetch(`/api/documents/${citation.documentId}/pages/${citation.pageNumber}/vision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageDataUrl, question: relatedQuestion }),
      }).catch(() => {});

      const visualPrompt =
        language === "ur"
          ? `PDF Page ${citation.pageNumber} (${citation.documentTitle}, ${citation.edition}) ki visual drawing/image ko dhyan se dekh kar is sawal ka mukammal jawab dein: ${relatedQuestion}`
          : `Inspecting the official PDF Page ${citation.pageNumber} (${citation.documentTitle}, ${citation.edition}) visually, provide complete accurate details for: ${relatedQuestion}`;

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

  const speechAvailable = typeof window !== "undefined" && isSpeechSynthesisSupported();

  return (
    <div className="flex flex-col h-[calc(100vh-8.5rem)] lg:h-[calc(100vh-3.5rem)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden shadow-sm">
      {/* Top Control Bar (Mobile-First, Zero Overflow) */}
      <div className="p-2.5 sm:p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 space-y-2 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                mode === "compare_banks"
                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-500/30"
                  : isBranchUser
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                  : "bg-teal-500/15 text-teal-600 dark:text-teal-300 border-teal-500/30"
              }`}
            >
              {mode === "compare_banks" ? (
                <GitCompare className="h-3.5 w-3.5" />
              ) : isBranchUser ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              {mode === "compare_banks"
                ? t.crossBankBadge
                : isBranchUser && branchLabel
                ? branchLabel
                : t.isolatedBadge}
            </span>

            {/* Horizontal scrollable mode pills for mobile + desktop */}
            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px] overflow-x-auto max-w-full">
              {(isBranchUser
                ? ([
                    ["package_linked", t.modePackageLinked],
                    ["single_bank", "All Branch Docs"],
                    ["single_document", t.modeSingleDoc],
                    ["compare_documents", t.modeCompareDocs],
                    ["compare_boq_manual", t.modeCompareBoqManual],
                  ] as Array<[ConversationMode, string]>)
                : ([
                    ["package_linked", t.modePackageLinked],
                    ["latest_version", t.modeLatestVersion],
                    ["single_bank", t.modeSingleBank],
                    ["single_document", t.modeSingleDoc],
                    ["compare_documents", t.modeCompareDocs],
                    ["compare_boq_manual", t.modeCompareBoqManual],
                    ["compare_banks", t.modeCompareBanks],
                  ] as Array<[ConversationMode, string]>)
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    setError(null);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg font-medium whitespace-nowrap transition cursor-pointer ${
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

            {/* Owner-only inline quick PDF upload */}
            {isOwner && currentBankId && (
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
                  className="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shadow-sm"
                >
                  {uploadingPdf ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileUp className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">{t.uploadQuickBtn}</span>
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
                className="px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:text-red-500 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                title={t.clearChat}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Selectors Row: Locked Branch / Bank + Package / Version / BOQ */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {isBranchUser ? (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-2 truncate">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{branchLabel || currentBank?.name || "Assigned Branch"}</span>
            </div>
          ) : (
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
          )}

          {mode === "package_linked" && (
            <div className="sm:col-span-1 lg:col-span-2 flex items-center gap-2">
              <FolderKanban className="h-4 w-4 text-teal-500 shrink-0 hidden sm:block" />
              <select
                value={effectivePackageId}
                onChange={(e) => {
                  setSelectedPackageId(e.target.value);
                  setError(null);
                }}
                aria-label={t.selectPackage}
                className="flex-1 rounded-xl border border-teal-500/40 bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold outline-none focus:border-teal-500"
              >
                {packages.length === 0 && (
                  <option value="">No active branch package assigned</option>
                )}
                {packages.map((p) => (
                  <option key={p.id} value={p.id}>
                    Package: {p.title} ({p.branchCode} · {p.boqCount} BOQ · {p.lopCount} LOP ·{" "}
                    {p.manualDocumentId ? "Manual Linked" : "No Manual"})
                  </option>
                ))}
              </select>
            </div>
          )}

          {(mode === "latest_version" || mode === "single_bank") && (
            <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-[11px] sm:col-span-1 lg:col-span-2">
              {(
                [
                  ["all", t.categoryAll],
                  ["manuals", t.categoryManuals],
                  ["boq", t.categoryBoqs],
                  ["specs_drawings", t.categorySpecs],
                ] as const
              ).map(([catVal, label]) => (
                <button
                  key={catVal}
                  type="button"
                  onClick={() => setCategoryFilter(catVal)}
                  className={`px-2.5 py-1 rounded-lg font-medium whitespace-nowrap transition cursor-pointer ${
                    categoryFilter === catVal
                      ? "bg-teal-500/20 text-teal-700 dark:text-teal-300 font-semibold"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
              <span className="ml-auto hidden md:inline-flex items-center gap-1 pr-2 text-[10px] text-[var(--text-secondary)] shrink-0">
                <FileText className="h-3 w-3 text-teal-500" />
                {mode === "latest_version"
                  ? `${latestBankDocs.length} latest`
                  : `${bankDocs.length} approved`}
              </span>
            </div>
          )}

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
                    {mode === "compare_documents" ? "Version A: " : ""}
                    {formatDocOptionLabel(d)}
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
                  <option value="">Need 2+ editions/documents to compare</option>
                )}
                {bankDocs
                  .filter((d) => d.id !== effectiveDocId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      Version B: {formatDocOptionLabel(d)}
                    </option>
                  ))}
              </select>
            </div>
          )}

          {mode === "compare_boq_manual" && (() => {
            const boqPool = bankBoqDocs.length > 0 ? bankBoqDocs : bankDocs;
            const selectedSet = new Set(effectiveSelectedBoqIds);
            const manualPool = (bankManualDocs.length > 0 ? bankManualDocs : bankDocs).filter(
              (d) => !selectedSet.has(d.id)
            );
            return (
              <>
                <div className="sm:col-span-2 lg:col-span-2 rounded-xl border border-amber-500/40 bg-[var(--bg-surface)] px-2.5 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-amber-700 dark:text-amber-300">
                      BOQ Documents ({effectiveSelectedBoqIds.length} selected — multi-select enabled)
                    </span>
                    {boqPool.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (effectiveSelectedBoqIds.length === boqPool.length) {
                            setSelectedBoqIds([boqPool[0].id]);
                          } else {
                            setSelectedBoqIds(boqPool.map((d) => d.id));
                          }
                        }}
                        className="text-[10px] font-semibold text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        {effectiveSelectedBoqIds.length === boqPool.length
                          ? "Select first only"
                          : `Select all ${boqPool.length}`}
                      </button>
                    )}
                  </div>
                  {boqPool.length === 0 ? (
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      No BOQ PDFs uploaded under this bank yet.
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {boqPool.map((d) => {
                        const checked = selectedSet.has(d.id);
                        return (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => {
                              setSelectedBoqIds((prev) => {
                                const base =
                                  prev.length > 0 ? prev : effectiveSelectedBoqIds;
                                if (base.includes(d.id)) {
                                  const next = base.filter((x) => x !== d.id);
                                  return next.length > 0 ? next : [d.id];
                                }
                                return [...base, d.id];
                              });
                            }}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                              checked
                                ? "border-amber-500 bg-amber-500/20 text-amber-800 dark:text-amber-200 font-semibold"
                                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {checked && <Check className="h-3 w-3 shrink-0" />}
                            <span className="truncate max-w-[200px]">
                              {d.title} (v{d.versionNumber})
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="sm:col-span-2 lg:col-span-3">
                  <select
                    value={effectiveCompareDocId}
                    onChange={(e) => setCompareDocId(e.target.value)}
                    className="w-full rounded-xl border border-teal-500/40 bg-[var(--bg-surface)] px-3 py-2 text-xs outline-none focus:border-teal-500"
                  >
                    {manualPool.length === 0 && (
                      <option value="">Need a Bank Manual / Spec to compare</option>
                    )}
                    {manualPool.map((d) => (
                      <option key={d.id} value={d.id}>
                        Compare Against Manual: {formatDocOptionLabel(d)}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            );
          })()}

          {mode === "compare_banks" && (
            <div>
              <select
                value={effectiveCompareBankId}
                onChange={(e) => setCompareBankId(e.target.value)}
                className="w-full rounded-xl border border-amber-500/40 bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold outline-none focus:border-amber-500"
              >
                {otherBanks.length === 0 && (
                  <option value="">No second bank available</option>
                )}
                {otherBanks.map((b) => (
                  <option key={b.id} value={b.id}>
                    Compare With: {b.name} ({b.documentCount || 0} docs)
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Chat Messages Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-5 space-y-5">
        {!currentBank && (
          <div className="max-w-lg mx-auto my-12 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 text-center space-y-2">
            <AlertTriangle className="h-7 w-7 text-amber-500 mx-auto" />
            <p className="text-sm font-semibold">No bank workspace available</p>
            <p className="text-xs text-[var(--text-secondary)]">
              Select a bank workspace with approved manuals to begin asking questions.
            </p>
          </div>
        )}

        {currentBank && messages.length === 0 && (
          <div className="max-w-2xl mx-auto my-6 sm:my-10 text-center space-y-6">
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
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-6 text-xs text-[var(--text-secondary)] space-y-3">
                <FileText className="h-8 w-8 mx-auto text-teal-500/70" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  {language === "ur"
                    ? `${currentBank.name} ke liye abhi koi approved manual ya BOQ upload nahi hua.`
                    : `No approved manuals or BOQs are published under ${currentBank.name} yet.`}
                </p>
                {isOwner ? (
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
                ) : (
                  <p className="text-xs text-[var(--text-secondary)]">
                    {language === "ur"
                      ? "Switch bank karke UBL ya kisi aur bank ke approved manuals par sawal poochein."
                      : "Switch to another bank (e.g., UBL) to query its approved manuals, or ask the workspace owner to ingest documents for this bank."}
                  </p>
                )}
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
          const isThisSpeaking = speakingMsgId === msg.id;

          return (
            <div
              key={msg.id}
              className={`flex gap-2.5 sm:gap-3 ${isUser ? "justify-end" : "justify-start"}`}
            >
              {!isUser && (
                <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-700 flex items-center justify-center text-white shrink-0 mt-1 shadow">
                  <Bot className="h-4 w-4" />
                </div>
              )}

              <div
                className={`max-w-[92%] sm:max-w-[82%] space-y-2.5 min-w-0 ${
                  isUser ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`rounded-2xl px-4 py-3 text-sm shadow-sm overflow-x-auto ${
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

                {/* Assistant Action Bar + Timestamp + Voice Listen Button */}
                <div
                  className={`flex flex-wrap items-center gap-2 sm:gap-3 px-1 text-[11px] text-[var(--text-secondary)] ${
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

                  {!isUser && msg.content && (
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {speechAvailable && (
                        <button
                          type="button"
                          onClick={() => handleToggleSpeak(msg)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-medium transition cursor-pointer ${
                            isThisSpeaking
                              ? "bg-teal-600 text-white"
                              : "hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {isThisSpeaking ? (
                            <>
                              <VolumeX className="h-3.5 w-3.5" />
                              {t.stopListening}
                            </>
                          ) : (
                            <>
                              <Volume2 className="h-3.5 w-3.5 text-teal-500" />
                              {t.listenAnswer}
                            </>
                          )}
                        </button>
                      )}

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
                          {msg.citations.slice(0, 8).map((c) => {
                            const isExcel = c.sourceType === "excel_sheet";
                            const citKey = `${c.documentId}:${c.sourceType || "pdf"}:${c.pageNumber}`;
                            const isInspecting = inspectingCitationKey === citKey;

                            return (
                              <div
                                key={citKey}
                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-2.5 flex flex-col justify-between gap-2 hover:border-teal-500/50 transition"
                              >
                                <div>
                                  <div className="flex items-center justify-between gap-1.5 text-[11px]">
                                    <div className="flex items-center gap-1 min-w-0 flex-wrap">
                                      <span className="font-bold text-teal-600 dark:text-teal-300 truncate">
                                        {c.bankName}
                                      </span>
                                      {c.docRole && (
                                        <span
                                          className={`px-1.5 py-0.2 rounded text-[9px] font-bold uppercase shrink-0 ${
                                            c.docRole === "boq"
                                              ? "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                                              : c.docRole === "lop"
                                              ? "bg-sky-500/20 text-sky-700 dark:text-sky-300"
                                              : c.docRole === "manual"
                                              ? "bg-teal-500/20 text-teal-700 dark:text-teal-300"
                                              : "bg-indigo-500/20 text-indigo-700 dark:text-indigo-300"
                                          }`}
                                        >
                                          {c.docRole}
                                        </span>
                                      )}
                                      {c.lifecycleStatus && !c.docRole && (
                                        <span
                                          className={`px-1.5 py-0.2 rounded text-[9px] font-bold uppercase shrink-0 ${
                                            c.lifecycleStatus === "latest"
                                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                                              : "bg-slate-500/15 text-slate-500 dark:text-slate-300"
                                          }`}
                                        >
                                          {c.lifecycleStatus}
                                        </span>
                                      )}
                                      {!c.docRole && c.category === "boq" && (
                                        <span className="px-1.5 py-0.2 rounded text-[9px] font-bold uppercase bg-amber-500/15 text-amber-600 dark:text-amber-300 shrink-0">
                                          BOQ
                                        </span>
                                      )}
                                    </div>
                                    <span
                                      className={`font-mono font-semibold px-1.5 py-0.5 rounded shrink-0 max-w-[170px] truncate ${
                                        isExcel
                                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                          : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                      }`}
                                      title={
                                        isExcel
                                          ? `Excel Worksheet: ${c.worksheetName || `Sheet ${c.pageNumber}`}`
                                          : `PDF Page ${c.pageNumber}`
                                      }
                                    >
                                      {isExcel
                                        ? `Sheet: ${c.worksheetName || `#${c.pageNumber}`}`
                                        : `PDF p.${c.pageNumber}${c.pageLabel ? ` (${c.pageLabel})` : ""}`}
                                    </span>
                                  </div>
                                  <div className="text-xs font-semibold truncate mt-1">
                                    {c.documentTitle}
                                  </div>
                                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                                    {isExcel
                                      ? `Excel ${(c.sourceFormat || "xls").toUpperCase()} · Sheet #${c.pageNumber}`
                                      : `${c.edition}${c.versionNumber ? ` · v${c.versionNumber}` : ""}${c.sectionTitle ? ` · ${c.sectionTitle}` : ""}`}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 flex-wrap pt-1">
                                  {isExcel ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenDetails?.(c.documentId, c.pageNumber)}
                                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <FileSpreadsheet className="h-3 w-3" />
                                      {t.openSheet}
                                    </button>
                                  ) : (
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
                                  )}

                                  {!isExcel && c.thumbnailUrl && (
                                    <button
                                      type="button"
                                      onClick={() => setLightboxCitation(c)}
                                      className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-teal-500/50 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <ZoomIn className="h-3 w-3 text-teal-500" />
                                      Zoom / Crop
                                    </button>
                                  )}

                                  {!isExcel && c.hasVisualContent && relatedQuestion && (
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
                                    <div className="text-[10px] text-[var(--text-secondary)] truncate">
                                      {c.edition}
                                      {c.versionNumber ? ` (v${c.versionNumber})` : ""}
                                      {c.sectionTitle ? ` · ${c.sectionTitle}` : ""}
                                    </div>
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

      {/* Composer + Voice Input (Mic & Audio Upload) + Owner-Only PDF Attach */}
      <div className="p-2.5 sm:p-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
        {isOwner && uploadingPdf && uploadProgress && (
          <div className="mb-2.5 rounded-xl border border-teal-500/30 bg-teal-500/10 p-3 space-y-2">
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
          <div className="mb-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{uploadSuccessMsg}</span>
          </div>
        )}

        {/* Active Recording Banner */}
        {isRecording && (
          <div className="mb-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-red-600 dark:text-red-300 font-semibold">
              <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" />
              <AudioLines className="h-4 w-4" />
              <span>
                {language === "ur" ? "Urdu / English Awaz Record Ho Rahi Hai" : "Recording Urdu / English Voice"} ·{" "}
                <span className="font-mono">{formatSeconds(recordingSeconds)}</span>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleStopRecording(true)}
                className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleStopRecording(false)}
                className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Square className="h-3 w-3 fill-current" />
                {t.stopRecording}
              </button>
            </div>
          </div>
        )}

        {/* Transcribing Banner */}
        {transcribingAudio && (
          <div className="mb-2 rounded-xl border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-xs text-teal-700 dark:text-teal-300 flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            <span>{t.transcribingVoice}</span>
          </div>
        )}

        {/* Review/Edit Transcription Prompt Banner */}
        {transcriptReviewNote && !transcribingAudio && !isRecording && (
          <div className="mb-2 rounded-xl border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-xs text-teal-700 dark:text-teal-300 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <Mic className="h-3.5 w-3.5 shrink-0" />
              {transcriptReviewNote}
            </span>
            <button
              type="button"
              onClick={() => setTranscriptReviewNote(null)}
              className="p-0.5 hover:opacity-70 cursor-pointer shrink-0"
              aria-label="Dismiss review note"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {error && (
          <div className="mb-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500 dark:text-red-300">
            {error}
          </div>
        )}

        {/* Hidden Audio File Upload Input */}
        <input
          ref={audioUploadInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.aac,.flac"
          disabled={transcribingAudio || isRecording || sending}
          onChange={(e) => handleAudioFilePicked(e.target.files?.[0] || null)}
          className="hidden"
        />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendQuestion(input);
          }}
          className="flex items-end gap-1.5 sm:gap-2"
        >
          {/* Owner-only inline PDF attach button */}
          {isOwner && (
            <button
              type="button"
              disabled={!currentBankId || uploadingPdf}
              onClick={() => directFileInputRef.current?.click()}
              title={t.uploadQuickBtn}
              className="h-10 sm:h-11 px-2.5 sm:px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 hover:text-teal-500 disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer transition"
            >
              {uploadingPdf ? (
                <Loader2 className="h-4 w-4 animate-spin text-teal-500" />
              ) : (
                <Paperclip className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Voice Microphone Recording Button (Mobile & Desktop) */}
          <button
            type="button"
            disabled={!currentBankId || sending || transcribingAudio}
            onClick={() => (isRecording ? handleStopRecording(false) : handleStartRecording())}
            title={isRecording ? t.stopRecording : t.recordVoice}
            aria-label={isRecording ? t.stopRecording : t.recordVoice}
            className={`h-10 sm:h-11 px-2.5 sm:px-3 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer transition disabled:opacity-40 ${
              isRecording
                ? "border-red-500 bg-red-600 text-white animate-pulse"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 hover:text-teal-500"
            }`}
          >
            {isRecording ? (
              <Square className="h-4 w-4 fill-current" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </button>

          {/* Audio File Upload Button */}
          <button
            type="button"
            disabled={!currentBankId || sending || isRecording || transcribingAudio}
            onClick={() => audioUploadInputRef.current?.click()}
            title={t.uploadAudio}
            aria-label={t.uploadAudio}
            className="h-10 sm:h-11 px-2.5 sm:px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-teal-500/60 hover:text-teal-500 disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer transition"
          >
            {transcribingAudio ? (
              <Loader2 className="h-4 w-4 animate-spin text-teal-500" />
            ) : (
              <FileAudio className="h-4 w-4" />
            )}
          </button>

          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendQuestion(input);
              }
            }}
            disabled={(!currentBankId && !effectivePackageId) || sending}
            placeholder={t.inputPlaceholder}
            className="flex-1 min-w-0 resize-none max-h-36 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 sm:px-3.5 py-2.5 text-sm outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
          />

          <button
            type="submit"
            disabled={!input.trim() || (!currentBankId && !effectivePackageId) || sending}
            className="h-10 sm:h-11 px-3.5 sm:px-4 rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 text-white font-semibold text-sm flex items-center gap-1.5 shadow-md cursor-pointer transition shrink-0"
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
