import { execFileSync } from "child_process";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";

dotenv.config({ path: ".env.local" });

const BASE_URL = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
const UBL_PDF_PATH =
  process.env.UBL_PDF_PATH ||
  path.join(
    process.env.USERPROFILE || "",
    "Downloads",
    "UBL BRANCH DESIGN MANUAL SECOND EDITION 2025.pdf"
  );

class ApiClient {
  cookie = "";

  async req(
    urlPath: string,
    init: RequestInit = {}
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const headers = new Headers(init.headers);
    if (this.cookie) headers.set("Cookie", this.cookie);
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(`${BASE_URL}${urlPath}`, { ...init, headers });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      this.cookie = setCookie.split(";")[0];
    }
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function extractSampleUblPagesViaPdfium(): Array<{
  pageNumber: number;
  rawText: string;
  hasEmbeddedImages: boolean;
  imageDataUrl: string | null;
  forceVision: boolean;
  sectionTitle: string | null;
}> {
  // Extracts pages 1-14 of the real 264-page UBL Branch Design Manual 2025
  // and renders visual pages (6 = Elements of Design, 7 = Material Board with garbled CAD font, 11 = Floor Plan Drawing)
  // to JPEG data URLs so we exercise REAL Vision OCR + text extraction end to end.
  const pyCode = `
import json, base64, io, pypdfium2 as pdfium
doc = pdfium.PdfDocument(r"""${UBL_PDF_PATH}""")
total = len(doc)
pages = []
render_pages = {6, 7, 11}
for pg in range(1, min(15, total + 1)):
    page = doc[pg - 1]
    tp = page.get_textpage()
    txt = tp.get_text_range().strip()
    tp.close()
    img_url = None
    if pg in render_pages:
        bmp = page.render(scale=1.6)
        pil = bmp.to_pil()
        buf = io.BytesIO()
        pil.save(buf, format="JPEG", quality=84)
        img_url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
        bmp.close()
    pages.append({
        "pageNumber": pg,
        "rawText": txt,
        "hasEmbeddedImages": pg in {6, 7, 11, 12, 13, 14},
        "imageDataUrl": img_url,
        "forceVision": pg in render_pages
    })
doc.close()
print(json.dumps({"totalPages": total, "pages": pages}))
`;
  const out = execFileSync("python", ["-c", pyCode], {
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  const parsed = JSON.parse(out) as {
    totalPages: number;
    pages: Array<{
      pageNumber: number;
      rawText: string;
      hasEmbeddedImages: boolean;
      imageDataUrl: string | null;
      forceVision: boolean;
      sectionTitle: string | null;
    }>;
  };
  return parsed.pages.map((p) => ({
    ...p,
    sectionTitle:
      p.pageNumber >= 5 && p.pageNumber <= 7
        ? "Section B — Design Intent and Color Palette"
        : p.pageNumber >= 8
        ? "Section C — Topographical Survey and As-Built"
        : p.pageNumber >= 3 && p.pageNumber <= 4
        ? "Section A — Preamble"
        : null,
  }));
}

async function runE2E() {
  console.log("=== BotBuddy End-to-End Verification Suite ===");
  console.log("Target:", BASE_URL);

  // Health check
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  const health = (await healthRes.json()) as Record<string, unknown>;
  console.log("Health:", health);
  assert(
    health.status === "ok" &&
      health.pgvector === true &&
      health.aiProvider === "google-gemini-free-tier" &&
      health.geminiConfigured === true,
    `Health/Gemini free-tier check failed: ${JSON.stringify(health)}`
  );

  const runId = crypto.randomBytes(4).toString("hex");
  const userA = new ApiClient();
  const userB = new ApiClient();

  // Register User A & User B
  const regA = await userA.req("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: `qa-a-${runId}@botbuddy.test`,
      password: "TestPassword123!",
      fullName: "QA User A",
      preferredLanguage: "en",
    }),
  });
  assert(regA.status === 201, `Register User A failed: ${JSON.stringify(regA.json)}`);

  const regB = await userB.req("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: `qa-b-${runId}@botbuddy.test`,
      password: "TestPassword123!",
      fullName: "QA User B",
      preferredLanguage: "en",
    }),
  });
  assert(regB.status === 201, `Register User B failed: ${JSON.stringify(regB.json)}`);

  try {
    // TEST 1: Create UBL & ingest real UBL Branch Design Manual 2025 pages + Vision OCR
    console.log("\n[TEST 1] Creating UBL workspace & indexing real UBL Branch Design Manual 2025...");
    const ublBankRes = await userA.req("/api/banks", {
      method: "POST",
      body: JSON.stringify({
        name: "UBL",
        shortCode: "UBL",
        description: "United Bank Limited Branch Design Manual",
        accentColor: "#0284c7",
      }),
    });
    assert(ublBankRes.status === 201, "Create UBL bank failed");
    const ublBankId = (ublBankRes.json.bank as { id: string }).id;

    assert(fs.existsSync(UBL_PDF_PATH), `UBL test PDF missing at ${UBL_PDF_PATH}`);
    const ublStat = fs.statSync(UBL_PDF_PATH);
    const ublPages = extractSampleUblPagesViaPdfium();
    const ublDocRes = await userA.req("/api/documents", {
      method: "POST",
      body: JSON.stringify({
        bankId: ublBankId,
        title: "UBL Branch Design Manual 2025",
        originalFilename: "UBL BRANCH DESIGN MANUAL SECOND EDITION 2025.pdf",
        edition: "Second Edition 2025",
        editionYear: 2025,
        fileHash: crypto.createHash("sha256").update(`ubl-qa-${runId}`).digest("hex"),
        fileSizeBytes: ublStat.size,
        pageCount: 264,
      }),
    });
    assert(ublDocRes.status === 201, `Create UBL doc failed: ${JSON.stringify(ublDocRes.json)}`);
    const ublDocId = (ublDocRes.json.document as { id: string }).id;

    // Process batch 1 (pages 1-7 incl. Vision OCR on page 6 & page 7 Material Board)
    const b1 = await userA.req(`/api/documents/${ublDocId}/process-batch`, {
      method: "POST",
      body: JSON.stringify({
        pages: ublPages.slice(0, 7),
        totalPages: 264,
        isFinalBatch: false,
      }),
    });
    assert(b1.status === 200, `UBL batch 1 failed: ${JSON.stringify(b1.json)}`);
    console.log("  Batch 1 indexed:", {
      processedPages: b1.json.processedPages,
      ocrPagesCount: b1.json.ocrPagesCount,
      chunkCount: b1.json.chunkCount,
    });

    // Process batch 2 (pages 8-14 incl. Vision OCR on drawing page 11)
    const b2 = await userA.req(`/api/documents/${ublDocId}/process-batch`, {
      method: "POST",
      body: JSON.stringify({
        pages: ublPages.slice(7, 14),
        totalPages: 264,
        isFinalBatch: true,
      }),
    });
    assert(b2.status === 200, `UBL batch 2 failed: ${JSON.stringify(b2.json)}`);
    console.log("  Batch 2 indexed:", {
      processedPages: b2.json.processedPages,
      ocrPagesCount: b2.json.ocrPagesCount,
      chunkCount: b2.json.chunkCount,
    });

    // Safe embedding re-index test (ensures reindex works without losing extracted text)
    const reindexRes = await userA.req(`/api/documents/${ublDocId}/reindex`, {
      method: "POST",
      body: JSON.stringify({ force: false }),
    });
    assert(reindexRes.status === 200, `Safe re-index failed: ${JSON.stringify(reindexRes.json)}`);
    console.log("  Safe re-index check:", {
      model: reindexRes.json.model,
      totalChunks: reindexRes.json.totalChunks,
      skippedChunks: reindexRes.json.skippedChunks,
    });
    console.log("  PASS TEST 1");

    // TEST 2: "What are the elements of design?" -> Section B & correct PDF page (6)
    console.log("\n[TEST 2] Asking 'What are the elements of design?' in English...");
    const t2 = await userA.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: ublBankId,
        mode: "single_bank",
        language: "en",
        question: "What are the elements of design?",
      }),
    });
    assert(t2.status === 200, `TEST 2 failed: ${JSON.stringify(t2.json)}`);
    const t2Msg = t2.json.message as { content: string; citations: Array<{ pageNumber: number }> };
    console.log("  Cited pages:", t2Msg.citations.map((c) => c.pageNumber));
    console.log("  Answer preview:", t2Msg.content.slice(0, 300).replace(/\n/g, " "));
    assert(
      t2Msg.citations.some((c) => c.pageNumber === 6 || c.pageNumber === 5),
      "Expected PDF Page 6 (Section B) in citations"
    );
    console.log("  PASS TEST 2");

    // TEST 3: Roman Urdu Material Board question -> natural Roman Urdu, NO Arabic Urdu / Hindi, cites Page 7
    console.log("\n[TEST 3] Asking in Roman Urdu about UBL Material Board...");
    const t3 = await userA.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: ublBankId,
        mode: "single_bank",
        language: "ur",
        question: "UBL manual mein material board par kya kya materials diye gaye hain?",
      }),
    });
    assert(t3.status === 200, `TEST 3 failed: ${JSON.stringify(t3.json)}`);
    const t3Msg = t3.json.message as { content: string; citations: Array<{ pageNumber: number }> };
    console.log("  Cited pages:", t3Msg.citations.map((c) => c.pageNumber));
    console.log("  Roman Urdu preview:", t3Msg.content.slice(0, 350).replace(/\n/g, " "));
    assert(!/[\u0600-\u06FF]/.test(t3Msg.content), "Arabic Urdu script leaked into Roman Urdu output!");
    assert(!/[\u0900-\u097F]/.test(t3Msg.content), "Hindi Devanagari script leaked into Roman Urdu output!");
    assert(t3Msg.citations.some((c) => c.pageNumber === 7), "Expected PDF Page 7 Material Board citation");
    console.log("  PASS TEST 3");

    // TEST 4: Switch to English -> answer in English
    console.log("\n[TEST 4] Switching back to English...");
    const t4 = await userA.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: ublBankId,
        mode: "single_bank",
        language: "en",
        question: "What materials are listed on the Material Board on page 7?",
      }),
    });
    assert(t4.status === 200, "TEST 4 failed");
    const t4Msg = t4.json.message as { content: string; citations: Array<{ pageNumber: number }> };
    console.log("  English preview:", t4Msg.content.slice(0, 280).replace(/\n/g, " "));
    assert(t4Msg.citations.some((c) => c.pageNumber === 7), "Expected Page 7 citation");
    console.log("  PASS TEST 4");

    // TEST 5 & TEST 6: Create Bank Alfalah isolated workspace + verify ZERO cross-bank mixing
    console.log("\n[TEST 5 & 6] Creating isolated Bank Alfalah knowledge base & testing isolation...");
    const baflBankRes = await userA.req("/api/banks", {
      method: "POST",
      body: JSON.stringify({
        name: "Bank Alfalah",
        shortCode: "BAFL",
        description: "Bank Alfalah Branch Standards",
        accentColor: "#dc2626",
      }),
    });
    assert(baflBankRes.status === 201, "Create Bank Alfalah failed");
    const baflBankId = (baflBankRes.json.bank as { id: string }).id;

    const baflDocRes = await userA.req("/api/documents", {
      method: "POST",
      body: JSON.stringify({
        bankId: baflBankId,
        title: "Bank Alfalah Branch Identity Manual 2025",
        originalFilename: "Bank_Alfalah_Branch_Identity_2025.pdf",
        edition: "First Edition 2025",
        editionYear: 2025,
        fileHash: crypto.createHash("sha256").update(`bafl-qa-${runId}`).digest("hex"),
        fileSizeBytes: 512000,
        pageCount: 2,
      }),
    });
    assert(baflDocRes.status === 201, "Create Bank Alfalah doc failed");
    const baflDocId = (baflDocRes.json.document as { id: string }).id;

    const baflBatch = await userA.req(`/api/documents/${baflDocId}/process-batch`, {
      method: "POST",
      body: JSON.stringify({
        pages: [
          {
            pageNumber: 1,
            sectionTitle: "Section 1 — Crimson Facade & Signage",
            pageLabel: "BA-01",
            rawText:
              "Bank Alfalah Branch Identity Manual 2025. Exterior Fascia Requirement: Signature Alfalah Crimson Red ACP cladding (RAL 3020) with backlit white acrylic Alfalah emblem. Minimum fascia height: 4 feet 6 inches (1370 mm).",
            hasEmbeddedImages: false,
          },
          {
            pageNumber: 2,
            sectionTitle: "Section 2 — Premier Lounge Finishes",
            pageLabel: "BA-02",
            rawText:
              "Bank Alfalah Premier Banking Lounge Flooring: Matte Beige Porcelain 600x600mm tiles with brushed bronze divider strips. Teller counters must use Walnut veneer with tempered 12mm clear security glass.",
            hasEmbeddedImages: false,
          },
        ],
        totalPages: 2,
        isFinalBatch: true,
      }),
    });
    assert(baflBatch.status === 200, "Bank Alfalah indexing failed");

    const t6 = await userA.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: baflBankId,
        mode: "single_bank",
        language: "en",
        question: "What is the exterior fascia color and minimum height requirement?",
      }),
    });
    assert(t6.status === 200, "TEST 6 failed");
    const t6Msg = t6.json.message as {
      content: string;
      citations: Array<{ bankName: string; pageNumber: number }>;
    };
    console.log("  BAFL citations:", t6Msg.citations.map((c) => `${c.bankName}:p${c.pageNumber}`));
    console.log("  BAFL preview:", t6Msg.content.slice(0, 260).replace(/\n/g, " "));
    assert(
      t6Msg.citations.every((c) => c.bankName === "Bank Alfalah"),
      "Cross-bank leak detected! Non-Bank-Alfalah citation returned!"
    );
    assert(/RAL 3020|Crimson|1370/i.test(t6Msg.content), "Expected Bank Alfalah fascia details");
    console.log("  PASS TEST 5 & 6");

    // TEST 7: Missing information honesty check
    console.log("\n[TEST 7] Asking a question missing from uploaded Bank Alfalah manual...");
    const t7 = await userA.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: baflBankId,
        mode: "single_bank",
        language: "en",
        question: "What is the helicopter landing pad weight limit on the branch rooftop?",
      }),
    });
    assert(t7.status === 200, "TEST 7 failed");
    const t7Msg = t7.json.message as { content: string };
    console.log("  Missing-info preview:", t7Msg.content.slice(0, 260).replace(/\n/g, " "));
    assert(
      /not available|not found|not mentioned|does not contain|no information|not specified/i.test(
        t7Msg.content
      ),
      "AI did not clearly disclose missing information!"
    );
    console.log("  PASS TEST 7");

    // TEST 8: Architectural drawing / visual page query (Page 11 floor plan drawing)
    console.log("\n[TEST 8] Asking about architectural drawing / layout on UBL Page 11...");
    const t8 = await userA.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: ublBankId,
        mode: "single_bank",
        language: "en",
        question: "Describe the architectural layout drawing shown on PDF page 11.",
      }),
    });
    assert(t8.status === 200, "TEST 8 failed");
    const t8Msg = t8.json.message as {
      content: string;
      citations: Array<{ pageNumber: number; hasVisualContent: boolean }>;
    };
    console.log("  Visual drawing citations:", t8Msg.citations.map((c) => `p${c.pageNumber}(vis=${c.hasVisualContent})`));
    console.log("  Drawing answer preview:", t8Msg.content.slice(0, 280).replace(/\n/g, " "));
    assert(t8Msg.citations.some((c) => c.pageNumber === 11), "Expected Page 11 drawing citation");
    console.log("  PASS TEST 8");

    // Cross-bank explicit comparison bonus check
    console.log("\n[BONUS] Testing explicit Cross-Bank Comparison (UBL vs Bank Alfalah)...");
    const cmp = await userA.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: ublBankId,
        compareBankId: baflBankId,
        mode: "compare_banks",
        language: "en",
        question: "Compare flooring and finishes between UBL and Bank Alfalah.",
      }),
    });
    assert(cmp.status === 200, "Cross-bank comparison failed");
    const cmpMsg = cmp.json.message as { citations: Array<{ bankName: string }> };
    const banksCited = new Set(cmpMsg.citations.map((c) => c.bankName));
    console.log("  Banks cited in explicit comparison:", Array.from(banksCited));
    assert(banksCited.has("UBL") && banksCited.has("Bank Alfalah"), "Both banks should be cited in cross-bank comparison");
    console.log("  PASS CROSS-BANK COMPARISON");

    // TEST 10: Multi-user isolation — User B MUST NOT access User A's private bank, document, search, or file
    console.log("\n[TEST 10] Verifying strict multi-user isolation (User B vs User A)...");
    const bDocAccess = await userB.req(`/api/documents/${ublDocId}`);
    assert(bDocAccess.status === 404, `Expected 404 for User B doc access, got ${bDocAccess.status}`);

    const bFileAccess = await userB.req(`/api/documents/${ublDocId}/file`);
    assert(bFileAccess.status === 404, `Expected 404 for User B file access, got ${bFileAccess.status}`);

    const bBankAccess = await userB.req(`/api/banks/${ublBankId}`);
    assert(bBankAccess.status === 404, `Expected 404 for User B bank access, got ${bBankAccess.status}`);

    const bSearch = await userB.req(`/api/search?q=Material`);
    assert(
      bSearch.status === 200 && Array.isArray(bSearch.json.results) && bSearch.json.results.length === 0,
      "User B search leaked User A pages!"
    );

    const bChat = await userB.req("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        bankId: ublBankId,
        mode: "single_bank",
        language: "en",
        question: "What materials are on the UBL material board?",
      }),
    });
    assert(bChat.status === 404, `Expected 404 when User B queries User A bank, got ${bChat.status}`);
    console.log("  PASS TEST 10 (Zero cross-user access)");

    console.log("\n=== ALL AUTOMATED E2E TESTS PASSED ===");
  } finally {
    // Cleanup temporary QA users & test data so production Neon DB stays spotless
    const { Client } = await import("pg");
    const c = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL });
    await c.connect();
    await c.query("DELETE FROM botbuddy_users WHERE email IN ($1, $2)", [
      `qa-a-${runId}@botbuddy.test`,
      `qa-b-${runId}@botbuddy.test`,
    ]);
    await c.end();
    console.log("Cleaned up temporary QA accounts.");
  }
}

runE2E().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
