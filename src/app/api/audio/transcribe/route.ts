import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { GeminiRateLimitError, transcribeAudioWithGemini } from "@/lib/gemini";
import { checkRateLimit } from "@/lib/rate-limit";
import type { Language } from "@/types/botbuddy";

export const maxDuration = 30;

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB (~5-8 min voice clip)

const ALLOWED_AUDIO_MIMES = new Map<string, string>([
  ["audio/webm", "audio/webm"],
  ["audio/wav", "audio/wav"],
  ["audio/x-wav", "audio/wav"],
  ["audio/wave", "audio/wav"],
  ["audio/mp3", "audio/mp3"],
  ["audio/mpeg", "audio/mp3"],
  ["audio/ogg", "audio/ogg"],
  ["audio/mp4", "audio/mp4"],
  ["audio/m4a", "audio/mp4"],
  ["audio/x-m4a", "audio/mp4"],
  ["audio/aac", "audio/aac"],
  ["audio/flac", "audio/flac"],
  ["video/webm", "audio/webm"],
]);

function normalizeAudioMime(rawType: string, filename: string): string | null {
  const base = rawType.split(";")[0].trim().toLowerCase();
  if (ALLOWED_AUDIO_MIMES.has(base)) {
    return ALLOWED_AUDIO_MIMES.get(base)!;
  }
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  const extMap: Record<string, string> = {
    webm: "audio/webm",
    wav: "audio/wav",
    mp3: "audio/mp3",
    ogg: "audio/ogg",
    m4a: "audio/mp4",
    mp4: "audio/mp4",
    aac: "audio/aac",
    flac: "audio/flac",
  };
  return extMap[ext] || null;
}

/**
 * Free-tier Gemini audio transcription route for spoken Pakistani Urdu,
 * Roman Urdu, and English technical questions (mic recordings & audio file uploads).
 */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rl = checkRateLimit(`audio-transcribe:${auth.user.id}:${ip}`, 25, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error:
          "Voice transcription rate limit reached to protect Gemini Free Tier quota. Please wait a few minutes and try again.",
      },
      { status: 429 }
    );
  }

  try {
    const form = await req.formData();
    const audioFile = form.get("audio");
    const langRaw = String(form.get("language") || "ur").toLowerCase();
    const preferredLanguage: Language = langRaw === "en" ? "en" : "ur";

    if (!audioFile || !(audioFile instanceof File)) {
      return NextResponse.json(
        { error: "Please attach or record an audio clip." },
        { status: 400 }
      );
    }

    if (audioFile.size === 0) {
      return NextResponse.json(
        { error: "Recorded audio clip is empty. Please speak clearly and try again." },
        { status: 400 }
      );
    }

    if (audioFile.size > MAX_AUDIO_BYTES) {
      return NextResponse.json(
        {
          error:
            "Audio file exceeds the 10 MB free-tier upload limit. Please upload a shorter clip (under 5 minutes).",
        },
        { status: 413 }
      );
    }

    const mimeType = normalizeAudioMime(audioFile.type || "", audioFile.name || "");
    if (!mimeType) {
      return NextResponse.json(
        {
          error:
            "Unsupported audio format. Supported formats: MP3, WAV, M4A, WEBM, OGG, AAC, or FLAC.",
        },
        { status: 415 }
      );
    }

    const buf = Buffer.from(await audioFile.arrayBuffer());
    const result = await transcribeAudioWithGemini({
      audioBase64: buf.toString("base64"),
      mimeType,
      preferredLanguage,
    });

    if (!result.transcript) {
      return NextResponse.json(
        {
          error:
            preferredLanguage === "ur"
              ? "Audio mein koi saaf awaz detect nahi hui. Baraye meherbani dobara bol kar try karein."
              : "No clear speech was detected in the audio clip. Please record or upload a clearer clip.",
        },
        { status: 422 }
      );
    }

    return NextResponse.json({
      ok: true,
      transcript: result.transcript,
      detectedLanguage: result.detectedLanguage,
      model: result.model,
    });
  } catch (err) {
    if (err instanceof GeminiRateLimitError) {
      return NextResponse.json(
        { error: err.message, retryAfterSeconds: err.retryAfterSeconds },
        {
          status: 429,
          headers: { "Retry-After": String(err.retryAfterSeconds) },
        }
      );
    }
    console.error(
      "Audio transcription error:",
      err instanceof Error ? err.message : "unknown"
    );
    return NextResponse.json(
      {
        error:
          "Unable to transcribe this audio clip on the free Gemini tier right now. Please try WAV/MP3/WEBM or type your question.",
      },
      { status: 500 }
    );
  }
}
