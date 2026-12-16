"use client";

import type { Language } from "@/types/botbuddy";

/**
 * Zero-cost browser Web Speech API (speechSynthesis) helper for optional spoken answers.
 * Strips Markdown formatting, chunks long replies so Chrome doesn't drop utterances after ~15s,
 * and selects the closest available OS/browser voice for English or Pakistani Urdu / Roman Urdu.
 */

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function stripMarkdownForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ") // remove fenced code blocks
    .replace(/`([^`]+)`/g, "$1") // unwrap inline code
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1") // images
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") // links
    .replace(/^\s*\|?[-:| ]+\|?\s*$/gm, " ") // markdown table divider rows
    .replace(/\|/g, ", ") // table pipes to pauses
    .replace(/^#{1,6}\s+/gm, "") // headings
    .replace(/(\*\*|__|\*|_|~~)/g, "") // emphasis
    .replace(/^\s*[-*+]\s+/gm, "") // bullets
    .replace(/^\s*\d+\.\s+/gm, "") // numbered bullets
    .replace(/<[^>]+>/g, " ") // raw html tags
    .replace(/\s+/g, " ")
    .trim();
}

function splitIntoSpeechChunks(text: string, maxChars = 220): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const sentences = cleaned
    .split(/(?<=[.!?।؟\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = "";
  for (const s of sentences) {
    if (s.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      const words = s.split(/\s+/);
      let part = "";
      for (const w of words) {
        if ((part + " " + w).trim().length > maxChars && part) {
          chunks.push(part.trim());
          part = w;
        } else {
          part = (part + " " + w).trim();
        }
      }
      if (part) chunks.push(part);
      continue;
    }

    if ((current + " " + s).trim().length > maxChars && current) {
      chunks.push(current.trim());
      current = s;
    } else {
      current = (current + " " + s).trim();
    }
  }
  if (current) chunks.push(current.trim());
  return chunks;
}

function pickBestVoice(
  voices: SpeechSynthesisVoice[],
  language: Language
): { voice: SpeechSynthesisVoice | null; langCode: string } {
  if (!voices.length) {
    return {
      voice: null,
      langCode: language === "ur" ? "ur-PK" : "en-US",
    };
  }

  if (language === "ur") {
    // Note: Roman Urdu is written in Latin script; Urdu voices (ur-PK) handle Urdu words,
    // while en-PK / en-IN / en-GB read Latin-script Roman Urdu + English technical terms smoothly
    // on devices where ur-PK TTS is not installed.
    const priorities = [
      (v: SpeechSynthesisVoice) => /^ur[-_]?pk/i.test(v.lang),
      (v: SpeechSynthesisVoice) => /^ur\b/i.test(v.lang),
      (v: SpeechSynthesisVoice) => /^en[-_]?pk/i.test(v.lang),
      (v: SpeechSynthesisVoice) => /^en[-_]?in/i.test(v.lang),
      (v: SpeechSynthesisVoice) => /^en[-_]?gb/i.test(v.lang),
      (v: SpeechSynthesisVoice) => /^en\b/i.test(v.lang),
    ];
    for (const pred of priorities) {
      const match = voices.find(pred);
      if (match) return { voice: match, langCode: match.lang };
    }
    return { voice: voices[0], langCode: voices[0].lang || "en-GB" };
  }

  const enPriorities = [
    (v: SpeechSynthesisVoice) => /^en[-_]?us/i.test(v.lang) && /natural|google|aria|samantha/i.test(v.name),
    (v: SpeechSynthesisVoice) => /^en[-_]?gb/i.test(v.lang) && /natural|google/i.test(v.name),
    (v: SpeechSynthesisVoice) => /^en[-_]?us/i.test(v.lang),
    (v: SpeechSynthesisVoice) => /^en[-_]?gb/i.test(v.lang),
    (v: SpeechSynthesisVoice) => /^en\b/i.test(v.lang),
  ];
  for (const pred of enPriorities) {
    const match = voices.find(pred);
    if (match) return { voice: match, langCode: match.lang };
  }
  return { voice: voices[0], langCode: voices[0].lang || "en-US" };
}

let activeRunToken = 0;

export function stopSpeaking(): void {
  activeRunToken += 1;
  if (isSpeechSynthesisSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore browser speech cancellation errors
    }
  }
}

export function speakAnswer(params: {
  text: string;
  language: Language;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}): boolean {
  if (!isSpeechSynthesisSupported()) {
    params.onError?.(
      params.language === "ur"
        ? "Aap ke browser mein free text-to-speech support mojood nahi hai."
        : "Your browser does not support built-in text-to-speech playback."
    );
    return false;
  }

  const plain = stripMarkdownForSpeech(params.text);
  const chunks = splitIntoSpeechChunks(plain);
  if (chunks.length === 0) {
    params.onEnd?.();
    return false;
  }

  stopSpeaking();
  const runToken = activeRunToken;
  const synth = window.speechSynthesis;
  const voices = synth.getVoices();
  const { voice, langCode } = pickBestVoice(voices, params.language);

  let idx = 0;
  params.onStart?.();

  const speakNext = () => {
    if (runToken !== activeRunToken) return;
    if (idx >= chunks.length) {
      params.onEnd?.();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(chunks[idx]);
    utterance.lang = langCode;
    if (voice) utterance.voice = voice;
    utterance.rate = params.language === "ur" ? 0.96 : 1.0;
    utterance.pitch = 1.0;

    utterance.onend = () => {
      if (runToken !== activeRunToken) return;
      idx += 1;
      speakNext();
    };
    utterance.onerror = (evt) => {
      if (runToken !== activeRunToken) return;
      if (evt.error === "canceled" || evt.error === "interrupted") {
        params.onEnd?.();
        return;
      }
      params.onError?.(
        params.language === "ur"
          ? "Voice playback mein masla aaya. Browser audio settings check karein."
          : `Voice playback failed (${evt.error || "unsupported voice"}).`
      );
      params.onEnd?.();
    };

    try {
      synth.speak(utterance);
    } catch {
      params.onError?.("Could not start browser speech playback.");
      params.onEnd?.();
    }
  };

  speakNext();
  return true;
}
