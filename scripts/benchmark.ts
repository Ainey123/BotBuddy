import dotenv from "dotenv";
import { Client } from "pg";

dotenv.config({ path: ".env.local" });

const BASE_URL = process.env.BENCH_BASE_URL || "https://botbuddy-rouge.vercel.app";

async function benchmark() {
  console.log(`=== BotBuddy Performance Benchmark (${BASE_URL}) ===`);

  const tWs = Date.now();
  const wsRes = await fetch(`${BASE_URL}/api/workspace`);
  const wsData = (await wsRes.json()) as {
    banks: Array<{ id: string; name: string; documentCount: number }>;
  };
  console.log(`GET /api/workspace (single bootstrap): ${Date.now() - tWs} ms`);

  const ubl = wsData.banks.find((b) => b.name === "UBL");
  if (!ubl) throw new Error("UBL bank not found");
  console.log(`UBL Bank: ${ubl.id} (docs=${ubl.documentCount})`);

  const questions = [
    "What materials are on the Material Board on page 7?",
    "What are the elements of design?",
    "Describe the architectural layout drawing on page 11.",
    "What materials are on the Material Board on page 7?", // Repeated!
  ];

  let verifiedPage7ThumbUrl: string | null = null;
  let verifiedPage7FullUrl: string | null = null;

  for (let i = 0; i < questions.length; i++) {
    const start = Date.now();
    const res = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        bankId: ubl.id,
        mode: "single_bank",
        language: "en",
        question: questions[i],
        stream: true,
      }),
    });

    const contentType = res.headers.get("content-type") || "";
    let firstByteMs = 0;
    let totalMs = 0;
    let convId: string | null = null;
    let citationPages: number[] = [];
    let previewCount = 0;
    let cachedHit = false;
    let answerLen = 0;

    if (contentType.includes("text/event-stream") && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let firstTokenSeen = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const events = buf.split("\n\n");
        buf = events.pop() || "";
        for (const ev of events) {
          const dataLine = ev
            .split("\n")
            .find((l) => l.startsWith("data: "))
            ?.slice(6);
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine) as {
              type?: string;
              conversationId?: string;
              citations?: Array<{ pageNumber: number; thumbnailUrl?: string | null }>;
              delta?: string;
              cached?: boolean;
              message?: {
                content?: string;
                citations?: Array<{ pageNumber: number; thumbnailUrl?: string | null }>;
              };
            };
            if (parsed.type === "meta") {
              convId = parsed.conversationId || convId;
              if (parsed.citations) {
                citationPages = parsed.citations.map((c) => c.pageNumber);
                previewCount = parsed.citations.filter((c) => c.thumbnailUrl).length;
                const p7 = parsed.citations.find((c) => c.pageNumber === 7) as
                  | { thumbnailUrl?: string | null; previewUrl?: string | null }
                  | undefined;
                if (p7?.thumbnailUrl) verifiedPage7ThumbUrl = p7.thumbnailUrl;
                if (p7?.previewUrl) verifiedPage7FullUrl = p7.previewUrl;
              }
            } else if (parsed.type === "delta" && !firstTokenSeen) {
              firstByteMs = Date.now() - start;
              firstTokenSeen = true;
            } else if (parsed.type === "done") {
              cachedHit = Boolean(parsed.cached);
              answerLen = parsed.message?.content?.length || 0;
              if (parsed.message?.citations) {
                citationPages = parsed.message.citations.map((c) => c.pageNumber);
                previewCount = parsed.message.citations.filter((c) => c.thumbnailUrl).length;
              }
            }
          } catch {
            // ignore
          }
        }
      }
      totalMs = Date.now() - start;
    } else {
      const data = (await res.json()) as {
        conversationId?: string;
        cached?: boolean;
        message?: {
          content?: string;
          citations?: Array<{ pageNumber: number; thumbnailUrl?: string | null }>;
        };
      };
      totalMs = Date.now() - start;
      firstByteMs = totalMs;
      convId = data.conversationId || null;
      cachedHit = Boolean(data.cached);
      answerLen = data.message?.content?.length || 0;
      citationPages = (data.message?.citations || []).map((c) => c.pageNumber);
      previewCount = (data.message?.citations || []).filter((c) => c.thumbnailUrl).length;
    }

    const label = i === 3 ? "REPEATED" : `Q${i + 1}`;
    console.log(
      `[${label}] TTFT=${firstByteMs} ms | Total=${totalMs} ms | status=${res.status} | cached=${cachedHit} | pages=${JSON.stringify(
        citationPages.slice(0, 5)
      )} | previewImgs=${previewCount} | chars=${answerLen}`
    );

    if (convId) {
      await fetch(`${BASE_URL}/api/conversations/${convId}`, {
        method: "DELETE",
      }).catch(() => {});
    }
  }

  if (verifiedPage7ThumbUrl && verifiedPage7FullUrl) {
    const tThumb = Date.now();
    const thumbRes = await fetch(`${BASE_URL}${verifiedPage7ThumbUrl}`);
    const thumbBytes = (await thumbRes.arrayBuffer()).byteLength;
    console.log(
      `Page 7 Material Board Thumbnail: HTTP ${thumbRes.status} | ${thumbBytes} bytes | ${Date.now() - tThumb} ms | ct=${thumbRes.headers.get("content-type")}`
    );

    const tFull = Date.now();
    const fullRes = await fetch(`${BASE_URL}${verifiedPage7FullUrl}`);
    const fullBytes = (await fullRes.arrayBuffer()).byteLength;
    console.log(
      `Page 7 Material Board HD Preview: HTTP ${fullRes.status} | ${fullBytes} bytes | ${Date.now() - tFull} ms | ct=${fullRes.headers.get("content-type")}`
    );
  }

  // Direct stage-by-stage breakdown against Neon + Gemini
  console.log("\n=== DIRECT STAGE BREAKDOWN ===");
  const { embedTexts } = await import("../src/lib/gemini");
  const { retrieveEvidenceForChat } = await import("../src/lib/rag");

  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const uRes = await c.query<{ id: string }>(
    "SELECT id FROM botbuddy_users WHERE email = 'workspace@botbuddy.local'"
  );
  const userId = uRes.rows[0].id;

  const dbPingStart = Date.now();
  await c.query("SELECT 1");
  console.log(`Neon single query RTT: ${Date.now() - dbPingStart} ms`);

  const counts = await c.query(
    `SELECT
       (SELECT count(*) FROM botbuddy_documents) AS docs,
       (SELECT count(*) FROM botbuddy_document_pages) AS pages,
       (SELECT count(*) FROM botbuddy_document_chunks) AS chunks,
       (SELECT count(*) FROM botbuddy_document_embeddings) AS embeddings`
  );
  console.log("DB counts:", counts.rows[0]);
  await c.end();

  const te0 = Date.now();
  await embedTexts(
    ["What materials are on the Material Board on page 7?"],
    "RETRIEVAL_QUERY"
  );
  console.log(`Gemini embedTexts(query): ${Date.now() - te0} ms`);

  const tr0 = Date.now();
  const { passages, boqItems } = await retrieveEvidenceForChat({
    userId,
    mode: "single_bank",
    bankId: ubl.id,
    question: "What materials are on the Material Board on page 7?",
  });
  console.log(
    `retrieveEvidenceForChat (total): ${Date.now() - tr0} ms | passages=${passages.length} | boqItems=${boqItems.length}`
  );
}

benchmark().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
