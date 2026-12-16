import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  clearOwnerSessionCookie,
  isOwnerRequest,
  setOwnerSessionCookie,
  verifyOwnerKeyString,
} from "@/lib/owner-guard";
import { checkRateLimit } from "@/lib/rate-limit";

const unlockSchema = z
  .object({
    ownerKey: z.string().trim().min(8).max(256).optional(),
    key: z.string().trim().min(8).max(256).optional(),
  })
  .refine((d) => Boolean(d.ownerKey || d.key), { message: "ownerKey is required" });

export async function GET(req: NextRequest) {
  const isOwner = await isOwnerRequest(req);
  return NextResponse.json({ isOwner });
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rl = checkRateLimit(`owner-unlock:${ip}`, 8, 15 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many authorization attempts. Please wait 15 minutes." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const parsed = unlockSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid owner key." }, { status: 400 });
    }

    const candidateKey = parsed.data.ownerKey || parsed.data.key || "";
    if (!verifyOwnerKeyString(candidateKey)) {
      return NextResponse.json(
        { error: "Owner ingestion key did not match." },
        { status: 403 }
      );
    }

    await setOwnerSessionCookie();
    return NextResponse.json({ ok: true, isOwner: true });
  } catch {
    return NextResponse.json(
      { error: "Unable to verify owner authorization." },
      { status: 500 }
    );
  }
}

export async function DELETE() {
  await clearOwnerSessionCookie();
  return NextResponse.json({ ok: true, isOwner: false });
}
