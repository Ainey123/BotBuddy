import { execFileSync } from "child_process";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import os from "os";
import path from "path";
import { Client } from "pg";

dotenv.config({ path: ".env.local" });

const BASE_URL = process.env.TEST_BASE_URL || "http://127.0.0.1:3099";
const OWNER_KEY = (process.env.OWNER_INGEST_KEY || "").trim();
const UBL_BANK_ID = "2b22fd71-f5ef-4e9a-b1e2-5a55b1f5f79e";
const UBL_DOC_ID = "22aec95d-7f02-4124-959e-14bb83c3a90d";
const BAFL_BANK_ID = "4155b619-292e-43e0-91a6-47672ac066dc";

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
  console.log(`  ✓ ${msg}`);
}

function generateScannedBoqImageDataUrl(tmpDir: string): string {
  const py = `
import base64, io, sys
from PIL import Image, ImageDraw, ImageFont

img = Image.new("RGB", (1100, 620), "white")
draw = ImageDraw.Draw(img)
try:
    font_title = ImageFont.truetype("arial.ttf", 28)
    font_body = ImageFont.truetype("arial.ttf", 20)
except Exception:
    font_title = ImageFont.load_default()
    font_body = ImageFont.load_default()

draw.text((40, 35), "SCANNED BILL OF QUANTITIES (BOQ) - PAGE 2", fill="black", font=font_title)
draw.line([(40, 82), (1050, 82)], fill="black", width=2)
draw.text((45, 98), "Item No   |   Description                                   | Unit   | Qty   | Rate   | Total", fill="black", font=font_body)
draw.line([(40, 132), (1050, 132)], fill="black", width=2)
draw.text((45, 155), "2.01      |   Frameless 12mm Tempered Glass Partition       | Sq.Ft  | 250   | 1800   | 450000", fill="black", font=font_body)
draw.text((45, 205), "2.02      |   Teller Counter Corian Top White 12mm          | R.Ft   | 40    | 6500   | 260000", fill="black", font=font_body)
draw.line([(40, 255), (1050, 255)], fill="black", width=1)
draw.text((45, 280), "Section: Glass & Joinery Works (Scanned Drawing Schedule)", fill="black", font=font_body)

out_path = sys.argv[1]
img.save(out_path, format="JPEG", quality=90)
`;
  const script = path.join(tmpDir, "make_boq_img.py");
  const outImg = path.join(tmpDir, "scanned-boq.jpg");
  fs.writeFileSync(script, py, "utf8");
  execFileSync("python", [script, outImg]);
  const b64 = fs.readFileSync(outImg).toString("base64");
  return `data:image/jpeg;base64,${b64}`;
}

function generateSpokenWav(tmpDir: string): Buffer {
  const wavPath = path.join(tmpDir, "question.wav");
  const psScript = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}')
$synth.Speak('What materials are specified on the UBL branch design manual material board?')
$synth.Dispose()
`;
  execFileSync("powershell", ["-NoProfile", "-Command", psScript]);
  return fs.readFileSync(wavPath);
}

async function runTests() {
  if (!OWNER_KEY) throw new Error("OWNER_INGEST_KEY missing from .env.local");
  const ownerHeaders = {
    "Content-Type": "application/json",
    "x-owner-key": OWNER_KEY,
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botbuddy-v2-test-"));
  let tempBankId: string | null = null;
  const createdConvIds: string[] = [];

  try {
    console.log("\n=== TEST SUITE 1: Owner-Only Security & Public Read-Only Protection ===");
    const wsPub = await fetch(`${BASE_URL}/api/workspace`);
    const wsPubJson = await wsPub.json();
    assert(wsPub.status === 200, "Public GET /api/workspace returns 200");
    assert(wsPubJson.isOwner === false, "Public workspace reports isOwner=false");

    const pubCreateBank = await fetch(`${BASE_URL}/api/banks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Unauthorized Public Bank" }),
    });
    assert(pubCreateBank.status === 403, `Public POST /api/banks blocked (${pubCreateBank.status})`);

    const pubCreateDoc = await fetch(`${BASE_URL}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: UBL_BANK_ID,
        title: "Unauthorized Upload",
        originalFilename: "x.pdf",
        fileHash: "a".repeat(64),
        fileSizeBytes: 1000,
        pageCount: 1,
      }),
    });
    assert(pubCreateDoc.status === 403, `Public POST /api/documents blocked (${pubCreateDoc.status})`);

    const pubDeleteUbl = await fetch(`${BASE_URL}/api/documents/${UBL_DOC_ID}`, {
      method: "DELETE",
    });
    assert(pubDeleteUbl.status === 403, `Public DELETE existing UBL manual blocked (${pubDeleteUbl.status})`);

    const pubPatchUbl = await fetch(`${BASE_URL}/api/documents/${UBL_DOC_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Hacked Title" }),
    });
    assert(pubPatchUbl.status === 403, `Public PATCH existing UBL manual blocked (${pubPatchUbl.status})`);

    const pubReindex = await fetch(`${BASE_URL}/api/documents/${UBL_DOC_ID}/reindex`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
    });
    assert(pubReindex.status === 403, `Public POST reindex blocked (${pubReindex.status})`);

    const badOwnerKey = await fetch(`${BASE_URL}/api/owner/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerKey: "wrong-key-value-1234567890" }),
    });
    assert(badOwnerKey.status === 403, `Invalid owner key rejected (${badOwnerKey.status})`);

    const goodOwnerLogin = await fetch(`${BASE_URL}/api/owner/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerKey: OWNER_KEY }),
    });
    const setCookie = goodOwnerLogin.headers.get("set-cookie") || "";
    assert(goodOwnerLogin.status === 200 && setCookie.includes("botbuddy_owner="), "Valid owner key sets HttpOnly session cookie");
    const cookiePair = setCookie.split(";")[0];
    const checkOwner = await fetch(`${BASE_URL}/api/owner/session`, {
      headers: { Cookie: cookiePair },
    });
    const checkOwnerJson = await checkOwner.json();
    assert(checkOwnerJson.isOwner === true, "Signed owner cookie authenticates isOwner=true");

    const imgRes = await fetch(
      `${BASE_URL}/api/documents/${UBL_DOC_ID}/pages/7/image?variant=thumb`
    );
    assert(
      imgRes.status === 200 && (imgRes.headers.get("content-type") || "").includes("image/"),
      `Public read-only UBL Page 7 Material Board image serves 200 (${imgRes.headers.get("content-type")})`
    );

    console.log("\n=== TEST SUITE 2: Multi-Version Manuals (Auto-Archive, Isolation, Comparison) ===");
    const bankRes = await fetch(`${BASE_URL}/api/banks`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        name: `__V2_TEST_BANK_${Date.now()}`,
        shortCode: "V2TB",
        description: "Temporary automated test bank — cleaned up automatically",
      }),
    });
    const bankData = await bankRes.json();
    assert(bankRes.status === 201 && bankData.bank?.id, "Owner created temporary test bank");
    tempBankId = bankData.bank.id;

    // Upload Edition 1 (v1, 2022)
    const v1Hash = crypto.createHash("sha256").update(`v1-${Date.now()}`).digest("hex");
    const v1Init = await fetch(`${BASE_URL}/api/documents`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        bankId: tempBankId,
        title: "TestBank Branch Design Manual — 1st Edition",
        originalFilename: "testbank-manual-ed1.pdf",
        documentFamily: "TestBank Branch Design Manual",
        edition: "1st Edition 2022",
        versionNumber: 1,
        editionYear: 2022,
        publicationDate: "2022-04-15",
        lifecycleStatus: "latest",
        category: "architectural_manual",
        fileHash: v1Hash,
        fileSizeBytes: 24000,
        pageCount: 1,
      }),
    });
    const v1Data = await v1Init.json();
    assert(v1Init.status === 201, "Edition 1 (v1) document initialized");
    const v1Id = v1Data.document.id as string;

    const v1Batch = await fetch(`${BASE_URL}/api/documents/${v1Id}/process-batch`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        totalPages: 1,
        isFinalBatch: true,
        pages: [
          {
            pageNumber: 1,
            sectionTitle: "Section B — Interior Standards",
            rawText:
              "TESTBANK BRANCH DESIGN MANUAL — FIRST EDITION (2022).\nBanking Hall Clear Ceiling Height: 10 feet 6 inches (3200 mm).\nFlooring Tile Specification: 600x600mm Matte Beige Porcelain Tile.\nATM Vestibule Wall Cladding: White Acrylic Emulsion Paint.",
            hasEmbeddedImages: false,
            forceVision: false,
          },
        ],
      }),
    });
    assert(v1Batch.status === 200, "Edition 1 (v1) indexed with Gemini embeddings");

    // Upload Edition 2 (v2, 2025) in SAME document_family with lifecycleStatus='latest'
    const v2Hash = crypto.createHash("sha256").update(`v2-${Date.now()}`).digest("hex");
    const v2Init = await fetch(`${BASE_URL}/api/documents`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        bankId: tempBankId,
        title: "TestBank Branch Design Manual — 2nd Edition 2025",
        originalFilename: "testbank-manual-ed2.pdf",
        documentFamily: "TestBank Branch Design Manual",
        edition: "2nd Edition 2025",
        versionNumber: 2,
        editionYear: 2025,
        publicationDate: "2025-02-01",
        lifecycleStatus: "latest",
        category: "architectural_manual",
        fileHash: v2Hash,
        fileSizeBytes: 28000,
        pageCount: 1,
      }),
    });
    const v2Data = await v2Init.json();
    assert(v2Init.status === 201, "Edition 2 (v2) document initialized");
    const v2Id = v2Data.document.id as string;

    const v2Batch = await fetch(`${BASE_URL}/api/documents/${v2Id}/process-batch`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        totalPages: 1,
        isFinalBatch: true,
        pages: [
          {
            pageNumber: 1,
            sectionTitle: "Section B — Updated 2025 Interior Standards",
            rawText:
              "TESTBANK BRANCH DESIGN MANUAL — SECOND EDITION (2025).\nBanking Hall Clear Ceiling Height: 11 feet 6 inches (3505 mm).\nFlooring Tile Specification: 800x800mm Honed Travertine Porcelain Tile.\nATM Vestibule Wall Cladding: Brushed Aluminum Composite Panel (ACP).",
            hasEmbeddedImages: false,
            forceVision: false,
          },
        ],
      }),
    });
    assert(v2Batch.status === 200, "Edition 2 (v2) indexed with Gemini embeddings");

    // Verify v1 was auto-archived and preserved (never overwritten/deleted!)
    const docsListRes = await fetch(`${BASE_URL}/api/documents?bankId=${tempBankId}`);
    const docsList = (await docsListRes.json()).documents as Array<{
      id: string;
      lifecycleStatus: string;
      versionNumber: number;
    }>;
    const v1Row = docsList.find((d) => d.id === v1Id);
    const v2Row = docsList.find((d) => d.id === v2Id);
    assert(v1Row?.lifecycleStatus === "archived", "1st Edition was automatically ARCHIVED (preserved, not overwritten)");
    assert(v2Row?.lifecycleStatus === "latest", "2nd Edition is marked LATEST");

    // Ask in latest_version mode -> must ONLY use v2!
    const latestChat = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: tempBankId,
        mode: "latest_version",
        language: "en",
        question: "What is the banking hall ceiling height and flooring tile specification?",
      }),
    });
    const latestChatJson = await latestChat.json();
    if (latestChatJson.conversationId) createdConvIds.push(latestChatJson.conversationId);
    const latestAns = String(latestChatJson.message?.content || "");
    const latestCits = (latestChatJson.message?.citations || []) as Array<{ documentId: string }>;
    if (!(latestAns.includes("11 feet 6") || latestAns.includes("3505") || latestAns.includes("800x800"))) {
      console.log("DEBUG latestChat:", latestChat.status, JSON.stringify(latestChatJson).slice(0, 600));
    }
    assert(
      latestAns.includes("11 feet 6") || latestAns.includes("3505") || latestAns.includes("800x800"),
      "latest_version mode answers using 2nd Edition 2025 specs"
    );
    assert(
      latestCits.length > 0 && latestCits.every((c) => c.documentId === v2Id),
      "latest_version mode NEVER mixes archived 1st Edition citations"
    );

    // Ask in single_document mode targeting archived v1 -> must ONLY use v1!
    const v1Chat = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: tempBankId,
        documentId: v1Id,
        mode: "single_document",
        language: "en",
        question: "What is the banking hall ceiling height and flooring tile specification?",
      }),
    });
    const v1ChatJson = await v1Chat.json();
    if (v1ChatJson.conversationId) createdConvIds.push(v1ChatJson.conversationId);
    const v1Ans = String(v1ChatJson.message?.content || "");
    const v1Cits = (v1ChatJson.message?.citations || []) as Array<{ documentId: string }>;
    assert(
      v1Ans.includes("10 feet 6") || v1Ans.includes("3200") || v1Ans.includes("600x600"),
      "single_document mode on archived v1 answers using 1st Edition 2022 specs"
    );
    assert(
      v1Cits.length > 0 && v1Cits.every((c) => c.documentId === v1Id),
      "single_document mode on v1 NEVER mixes v2 citations"
    );

    // Compare v1 vs v2
    const cmpEdChat = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: tempBankId,
        documentId: v1Id,
        compareDocumentId: v2Id,
        mode: "compare_documents",
        language: "en",
        question: "Compare the ceiling height, floor tile, and ATM wall cladding between 1st Edition and 2nd Edition.",
      }),
    });
    const cmpEdJson = await cmpEdChat.json();
    if (cmpEdJson.conversationId) createdConvIds.push(cmpEdJson.conversationId);
    const cmpEdAns = String(cmpEdJson.message?.content || "");
    const cmpEdDocIds = new Set(
      ((cmpEdJson.message?.citations || []) as Array<{ documentId: string }>).map(
        (c) => c.documentId
      )
    );
    assert(
      cmpEdDocIds.has(v1Id) && cmpEdDocIds.has(v2Id),
      "compare_documents cites BOTH 1st Edition and 2nd Edition"
    );
    assert(
      (cmpEdAns.includes("10") && cmpEdAns.includes("11")) ||
        (cmpEdAns.includes("600x600") && cmpEdAns.includes("800x800")),
      "compare_documents accurately highlights version differences"
    );

    console.log("\n=== TEST SUITE 3: BOQ Table Extraction (Text + Scanned Vision), Math & BOQ-vs-Manual ===");
    const scannedBoqDataUrl = generateScannedBoqImageDataUrl(tmpDir);
    const boqHash = crypto.createHash("sha256").update(`boq-${Date.now()}`).digest("hex");
    const boqInit = await fetch(`${BASE_URL}/api/documents`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        bankId: tempBankId,
        title: "TestBank Civil & Finishes BOQ 2025",
        originalFilename: "testbank-civil-boq-2025.pdf",
        documentFamily: "TestBank Civil BOQ",
        edition: "BOQ Rev 1 (2025)",
        versionNumber: 1,
        editionYear: 2025,
        publicationDate: "2025-03-10",
        lifecycleStatus: "latest",
        category: "boq",
        documentType: "boq",
        fileHash: boqHash,
        fileSizeBytes: 31000,
        pageCount: 2,
      }),
    });
    const boqInitJson = await boqInit.json();
    assert(boqInit.status === 201, "BOQ document initialized with category='boq'");
    const boqDocId = boqInitJson.document.id as string;

    const boqBatch = await fetch(`${BASE_URL}/api/documents/${boqDocId}/process-batch`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        totalPages: 2,
        isFinalBatch: true,
        pages: [
          {
            pageNumber: 1,
            sectionTitle: "Section 1 — Civil & Interior Finishes BOQ",
            rawText: [
              "BILL OF QUANTITIES (BOQ) — TESTBANK MODEL BRANCH 2025",
              "Item No | Description | Unit | Qty | Rate | Total",
              "1.01 | Honed Travertine Porcelain Floor Tile 800x800mm | Sq.Ft | 1200 | 850 | 1020000",
              "1.02 | Gypsum False Ceiling 11'-6\" Clear Height | Sq.Ft | 1150 | 420 | 483000",
              "1.03 | Brushed Aluminum Composite Panel (ACP) ATM Cladding | Sq.Ft | 340 | - | -",
            ].join("\n"),
            hasEmbeddedImages: false,
            forceVision: false,
          },
          {
            pageNumber: 2,
            sectionTitle: "Section 2 — Scanned Glass & Joinery BOQ",
            rawText: "",
            hasEmbeddedImages: true,
            forceVision: true,
            imageDataUrl: scannedBoqDataUrl,
          },
        ],
      }),
    });
    const boqBatchJson = await boqBatch.json();
    assert(
      boqBatch.status === 200 && (boqBatchJson.boqItemCount || 0) >= 4,
      `BOQ pages indexed (text + Gemini Vision OCR) — extracted ${boqBatchJson.boqItemCount} structured BOQ rows`
    );

    // Check database rows directly to ensure Item 1.03 rate is NULL (never invented) and Page 2 Vision items extracted
    const db = new Client({
      connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
    });
    await db.connect();
    try {
      const boqRows = await db.query<{
        page_number: number;
        item_no: string | null;
        description: string;
        quantity: string | null;
        rate: string | null;
        total: string | null;
      }>(
        `SELECT page_number, item_no, description, quantity, rate, total
         FROM botbuddy_boq_items WHERE document_id = $1 ORDER BY page_number, row_index`,
        [boqDocId]
      );
      const item103 = boqRows.rows.find((r) => r.item_no === "1.03");
      const page2Rows = boqRows.rows.filter((r) => r.page_number === 2);
      assert(Boolean(item103) && item103?.rate === null && item103?.total === null, "BOQ parser preserves missing rate/total as NULL on Item 1.03");
      assert(page2Rows.length >= 1, `Scanned BOQ Page 2 extracted via Gemini Vision OCR (${page2Rows.length} items)`);
    } finally {
      await db.end();
    }

    // Ask BOQ quantity/sum + missing rate question
    const boqChat = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: tempBankId,
        documentId: boqDocId,
        mode: "single_document",
        language: "en",
        question:
          "What is the combined total cost of Item 1.01 and Item 1.02, what is the quantity of Item 2.01 on Page 2, and what is the rate for Item 1.03?",
      }),
    });
    const boqChatJson = await boqChat.json();
    if (boqChatJson.conversationId) createdConvIds.push(boqChatJson.conversationId);
    const boqAns = String(boqChatJson.message?.content || "");
    if (!(boqAns.includes("1,503,000") || boqAns.includes("1503000"))) {
      console.log("DEBUG boqChat:", boqChat.status, JSON.stringify(boqChatJson).slice(0, 800));
    }
    assert(
      boqAns.includes("1,503,000") || boqAns.includes("1503000"),
      "BOQ calculation accurately sums Item 1.01 (1,020,000) + Item 1.02 (483,000) = 1,503,000"
    );
    if (!(boqAns.includes("250") && /not\s+(?:provided|specified|listed|available)|missing|blank/i.test(boqAns))) {
      console.log("DEBUG boqAns:", boqAns.slice(0, 800));
    }
    assert(
      boqAns.includes("250") && /not\s+(?:provided|specified|listed|available)|missing|blank/i.test(boqAns),
      "BOQ reads scanned Page 2 quantity (250) and clearly states Item 1.03 rate is missing without inventing it"
    );

    // Compare BOQ vs 2nd Edition Manual
    const boqVsManual = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: tempBankId,
        documentId: boqDocId,
        compareDocumentId: v2Id,
        mode: "compare_boq_manual",
        language: "en",
        question:
          "Compare the BOQ floor tile, false ceiling height, and ATM wall cladding specifications against the 2nd Edition 2025 Design Manual.",
      }),
    });
    const bvmJson = await boqVsManual.json();
    if (bvmJson.conversationId) createdConvIds.push(bvmJson.conversationId);
    const bvmDocIds = new Set(
      ((bvmJson.message?.citations || []) as Array<{ documentId: string }>).map(
        (c) => c.documentId
      )
    );
    assert(
      bvmDocIds.has(boqDocId) && bvmDocIds.has(v2Id),
      "compare_boq_manual retrieves and cites BOTH the BOQ and the Bank Design Manual"
    );

    console.log("\n=== TEST SUITE 4: Voice / Audio Transcription (Gemini Free Tier) ===");
    const wavBuf = generateSpokenWav(tmpDir);
    const fd = new FormData();
    fd.append("audio", new Blob([new Uint8Array(wavBuf)], { type: "audio/wav" }), "question.wav");
    fd.append("language", "ur");
    const transcribeRes = await fetch(`${BASE_URL}/api/audio/transcribe`, {
      method: "POST",
      body: fd,
    });
    const transcribeJson = await transcribeRes.json();
    assert(
      transcribeRes.status === 200 &&
        typeof transcribeJson.transcript === "string" &&
        /material/i.test(transcribeJson.transcript),
      `Audio transcription succeeded via Gemini Free Tier: "${transcribeJson.transcript}"`
    );

    // Unsupported file format rejection
    const badFd = new FormData();
    badFd.append("audio", new Blob(["not audio"], { type: "text/plain" }), "bad.txt");
    badFd.append("language", "ur");
    const badAudioRes = await fetch(`${BASE_URL}/api/audio/transcribe`, {
      method: "POST",
      body: badFd,
    });
    assert(badAudioRes.status === 415, `Unsupported audio MIME returns clear HTTP 415 (${badAudioRes.status})`);

    console.log("\n=== TEST SUITE 5: Real UBL 264-Page Preservation, Citations, Images & Bank Alfalah Isolation ===");
    const ublChat = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: UBL_BANK_ID,
        mode: "latest_version",
        language: "ur",
        question: "UBL manual mein material board par kya kya materials diye gaye hain?",
      }),
    });
    const ublChatJson = await ublChat.json();
    if (ublChatJson.conversationId) createdConvIds.push(ublChatJson.conversationId);
    const ublCits = (ublChatJson.message?.citations || []) as Array<{
      documentId: string;
      pageNumber: number;
      thumbnailUrl?: string;
      edition: string;
    }>;
    const page7Cit = ublCits.find((c) => c.documentId === UBL_DOC_ID && c.pageNumber === 7);
    assert(Boolean(page7Cit), "Real UBL Roman Urdu query retrieves Page 7 Material Board citation");
    assert(
      Boolean(page7Cit?.thumbnailUrl),
      `Real UBL Page 7 citation includes PDF page image preview (${page7Cit?.thumbnailUrl})`
    );
    assert(
      Boolean(page7Cit?.edition),
      `Real UBL citation includes edition label (${page7Cit?.edition})`
    );

    const baflChat = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: BAFL_BANK_ID,
        mode: "latest_version",
        language: "en",
        question: "What materials are on the Material Board?",
      }),
    });
    const baflChatJson = await baflChat.json();
    if (baflChatJson.conversationId) createdConvIds.push(baflChatJson.conversationId);
    const baflCits = (baflChatJson.message?.citations || []) as Array<{ bankId: string }>;
    assert(
      baflCits.every((c) => c.bankId === BAFL_BANK_ID) && baflCits.length === 0,
      "Bank Alfalah isolation verified (zero UBL citations leak into Bank Alfalah)"
    );

    console.log("\n✅ ALL V2 END-TO-END FEATURE TESTS PASSED!");
  } finally {
    // Always clean up temporary test bank & temporary test conversations!
    if (tempBankId) {
      await fetch(`${BASE_URL}/api/banks/${tempBankId}`, {
        method: "DELETE",
        headers: { "x-owner-key": OWNER_KEY },
      }).catch(() => {});
      console.log(`  🧹 Cleaned up temporary test bank (${tempBankId})`);
    }
    for (const cid of createdConvIds) {
      await fetch(`${BASE_URL}/api/conversations/${cid}`, {
        method: "DELETE",
      }).catch(() => {});
    }
    if (createdConvIds.length > 0) {
      console.log(`  🧹 Cleaned up ${createdConvIds.length} temporary test conversations`);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("\n❌ TEST SUITE FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
