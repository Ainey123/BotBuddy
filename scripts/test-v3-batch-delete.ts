import { del, head, list, put } from "@vercel/blob";
import { execFileSync } from "child_process";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import os from "os";
import path from "path";
import { Client } from "pg";

dotenv.config({ path: ".env.local" });

const BASE_URL = process.env.TEST_BASE_URL || "http://127.0.0.1:3098";
const OWNER_KEY = (process.env.OWNER_INGEST_KEY || "").trim();
const BLOB_TOKEN = (process.env.BLOB_READ_WRITE_TOKEN || "").trim();
const UBL_BANK_ID = "2b22fd71-f5ef-4e9a-b1e2-5a55b1f5f79e";
const UBL_DOC_ID = "22aec95d-7f02-4124-959e-14bb83c3a90d";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

function sha256(str: string): string {
  return crypto.createHash("sha256").update(str).digest("hex");
}

function makeScannedBoqDataUrl(tmpDir: string): string {
  const py = `
import sys
from PIL import Image, ImageDraw, ImageFont

img = Image.new("RGB", (1100, 520), "white")
draw = ImageDraw.Draw(img)
try:
    ft = ImageFont.truetype("arial.ttf", 26)
    fb = ImageFont.truetype("arial.ttf", 19)
except Exception:
    ft = ImageFont.load_default()
    fb = ImageFont.load_default()

draw.text((40, 30), "HVAC BILL OF QUANTITIES (SCANNED BOQ)", fill="black", font=ft)
draw.line([(40, 75), (1050, 75)], fill="black", width=2)
draw.text((45, 92), "Item No | Description | Unit | Qty | Rate | Total", fill="black", font=fb)
draw.line([(40, 125), (1050, 125)], fill="black", width=2)
draw.text((45, 150), "H.01 | VRF Ceiling Cassette AC 4.0 Ton Inverter | Nos | 4 | 450000 | 1800000", fill="black", font=fb)
draw.text((45, 200), "H.02 | Insulated Copper Refrigerant Piping | R.Ft | 320 | 1200 | 384000", fill="black", font=fb)
img.save(sys.argv[1], format="JPEG", quality=90)
`;
  const script = path.join(tmpDir, "hvac_boq.py");
  const outImg = path.join(tmpDir, "hvac_boq.jpg");
  fs.writeFileSync(script, py, "utf8");
  execFileSync("python", [script, outImg]);
  return `data:image/jpeg;base64,${fs.readFileSync(outImg).toString("base64")}`;
}

async function createAndIndexDoc(params: {
  bankId: string;
  title: string;
  filename: string;
  category: string;
  documentFamily?: string;
  edition?: string;
  versionNumber?: number;
  lifecycleStatus?: "latest" | "archived" | "draft";
  fileHash: string;
  storageKey?: string;
  pages: Array<{
    pageNumber: number;
    sectionTitle: string;
    rawText: string;
    hasEmbeddedImages?: boolean;
    forceVision?: boolean;
    imageDataUrl?: string;
  }>;
}) {
  const headers = { "Content-Type": "application/json", "x-owner-key": OWNER_KEY };
  const initRes = await fetch(`${BASE_URL}/api/documents`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      bankId: params.bankId,
      title: params.title,
      originalFilename: params.filename,
      documentFamily: params.documentFamily,
      edition: params.edition || "1st Edition 2025",
      versionNumber: params.versionNumber,
      lifecycleStatus: params.lifecycleStatus || "latest",
      category: params.category,
      fileHash: params.fileHash,
      fileSizeBytes: 18500,
      pageCount: params.pages.length,
      storageKey: params.storageKey,
    }),
  });
  const initData = await initRes.json();
  if (!initRes.ok) {
    return { ok: false as const, status: initRes.status, data: initData };
  }
  const docId = initData.document.id as string;

  const batchRes = await fetch(`${BASE_URL}/api/documents/${docId}/process-batch`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      totalPages: params.pages.length,
      isFinalBatch: true,
      pages: params.pages.map((p) => ({
        pageNumber: p.pageNumber,
        sectionTitle: p.sectionTitle,
        rawText: p.rawText,
        hasEmbeddedImages: Boolean(p.hasEmbeddedImages),
        forceVision: Boolean(p.forceVision),
        imageDataUrl: p.imageDataUrl || null,
      })),
    }),
  });
  const batchData = await batchRes.json();
  return {
    ok: batchRes.ok,
    status: batchRes.status,
    document: initData.document,
    batch: batchData,
  };
}

async function run() {
  if (!OWNER_KEY) throw new Error("OWNER_INGEST_KEY missing");
  const ownerHeaders = { "Content-Type": "application/json", "x-owner-key": OWNER_KEY };
  const runTag = Date.now().toString();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botbuddy-v3-test-"));
  let tempBankId: string | null = null;
  const createdConvIds: string[] = [];

  try {
    console.log("\n=== 1. Security & Owner Auth (Tests 8 & 9) ===");
    const pubDup = await fetch(`${BASE_URL}/api/documents/check-duplicates`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [{ clientId: "c1", bankId: UBL_BANK_ID, fileHash: "a".repeat(64) }],
      }),
    });
    assert(pubDup.status === 403, `Public POST /api/documents/check-duplicates blocked (${pubDup.status})`);

    const pubUpload = await fetch(`${BASE_URL}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: UBL_BANK_ID,
        title: "Blocked",
        originalFilename: "x.pdf",
        fileHash: "a".repeat(64),
        fileSizeBytes: 100,
        pageCount: 1,
      }),
    });
    assert(pubUpload.status === 403, `Public POST /api/documents blocked (${pubUpload.status})`);

    const pubArchive = await fetch(`${BASE_URL}/api/documents/${UBL_DOC_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lifecycleStatus: "archived" }),
    });
    assert(pubArchive.status === 403, `Public PATCH archive blocked (${pubArchive.status})`);

    const pubDel = await fetch(`${BASE_URL}/api/documents/${UBL_DOC_ID}`, {
      method: "DELETE",
    });
    assert(pubDel.status === 403, `Public DELETE blocked (${pubDel.status})`);

    const ownerAuthRes = await fetch(`${BASE_URL}/api/owner/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerKey: OWNER_KEY }),
    });
    const setCookie = ownerAuthRes.headers.get("set-cookie") || "";
    assert(ownerAuthRes.status === 200 && setCookie.includes("botbuddy_owner="), "Owner session cookie issued cleanly");

    // Verify private Blob storageKey URL is NOT leaked in public GET /api/workspace or /api/documents
    const wsRes = await fetch(`${BASE_URL}/api/workspace`);
    const wsJson = await wsRes.json();
    const ublDocWs = (wsJson.documents || []).find((d: { id: string }) => d.id === UBL_DOC_ID);
    assert(ublDocWs && ublDocWs.storageKey === null, "Private Blob storageKey URL is redacted in /api/workspace");

    // Create temporary test bank
    const bankRes = await fetch(`${BASE_URL}/api/banks`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        name: `__V3_BATCH_BANK_${runTag}`,
        shortCode: "V3BB",
      }),
    });
    const bankJson = await bankRes.json();
    assert(bankRes.status === 201 && bankJson.bank?.id, "Created temporary isolated test bank");
    tempBankId = bankJson.bank.id as string;

    console.log("\n=== 2. Upload 3 Different Manuals Together (Test 1) ===");
    const manualBatch = [
      {
        title: "Branch Architectural Manual 2025",
        filename: "arch-manual-2025.pdf",
        category: "architectural_manual",
        family: "Branch Architectural Manual",
        text: "ARCHITECTURAL MANUAL: Banking hall main flooring shall use 800x800mm Porcelain Matte Grey Tiles. Minimum ceiling height is 11 feet 6 inches. VRF cassette AC 4.0 Ton units must be recessed in gypsum ceiling.",
      },
      {
        title: "Branch Electrical & MEP Manual 2025",
        filename: "electrical-mep-manual-2025.pdf",
        category: "electrical_manual",
        family: "Branch Electrical MEP Manual",
        text: "ELECTRICAL MANUAL: Main DB panel requires 125A 3-phase MCCB with copper busbars. Emergency UPS circuit uses 2.5 sqmm flame-retardant copper cable.",
      },
      {
        title: "Branch Furniture & Joinery Manual 2025",
        filename: "furniture-manual-2025.pdf",
        category: "furniture_spec",
        family: "Branch Furniture Manual",
        text: "FURNITURE MANUAL: Teller counter worktop must be 12mm Glacier White Corian solid surface with recessed privacy glass 10mm tempered.",
      },
    ];

    const manualIds: string[] = [];
    for (let i = 0; i < manualBatch.length; i++) {
      const m = manualBatch[i];
      const r = await createAndIndexDoc({
        bankId: tempBankId,
        title: m.title,
        filename: m.filename,
        category: m.category,
        documentFamily: m.family,
        fileHash: sha256(`manual-${i}-${runTag}`),
        pages: [{ pageNumber: 1, sectionTitle: "Section A — Standards", rawText: m.text }],
      });
      assert(r.ok && r.document?.id, `Uploaded manual ${i + 1}/3: ${m.title}`);
      manualIds.push(r.document.id);
    }

    console.log("\n=== 3. Upload 3 BOQ PDFs Together + 1 Scanned BOQ + 1 Revision (Test 2) ===");
    const scannedHvacDataUrl = makeScannedBoqDataUrl(tmpDir);

    // Upload a real temporary private Blob file for Civil BOQ Rev 1 so we can verify real Blob deletion too!
    let tempBlobUrl: string | undefined;
    if (BLOB_TOKEN) {
      const blobPut = await put(
        `botbuddy/test-cleanup/${runTag}-civil-boq-rev1.pdf`,
        Buffer.from("%PDF-1.4\n%Temp BotBuddy Test BOQ PDF\n%%EOF\n"),
        { access: "private", contentType: "application/pdf", token: BLOB_TOKEN, addRandomSuffix: false }
      );
      tempBlobUrl = blobPut.url;
      console.log("  ✓ Uploaded temporary private Blob PDF for deletion verification");
    }

    const civilRev1Hash = sha256(`boq-civil-r1-${runTag}`);
    const civilRev1 = await createAndIndexDoc({
      bankId: tempBankId,
      title: "Civil Finishes BOQ Rev 1",
      filename: "civil-finishes-boq-rev1.pdf",
      category: "boq",
      documentFamily: "Civil Finishes BOQ",
      edition: "BOQ Rev 1",
      versionNumber: 1,
      fileHash: civilRev1Hash,
      storageKey: tempBlobUrl,
      pages: [
        {
          pageNumber: 1,
          sectionTitle: "Civil Works BOQ",
          rawText:
            "BILL OF QUANTITIES - CIVIL REV 1\nItem No | Description | Unit | Qty | Rate | Total\nC.01 | Porcelain Matte Grey Tiles 800x800mm | Sq.Ft | 1000 | 750 | 750000\nC.02 | Gypsum False Ceiling | Sq.Ft | 950 | 400 | 380000",
        },
      ],
    });
    assert(civilRev1.ok && civilRev1.batch.boqItemCount === 2, `Uploaded BOQ 1/3 (Civil Rev 1, ${civilRev1.batch.boqItemCount} BOQ rows)`);

    const elecBoq = await createAndIndexDoc({
      bankId: tempBankId,
      title: "Electrical Works BOQ 2025",
      filename: "electrical-boq-2025.pdf",
      category: "boq",
      documentFamily: "Electrical Works BOQ",
      edition: "BOQ Rev 1",
      versionNumber: 1,
      fileHash: sha256(`boq-elec-${runTag}`),
      pages: [
        {
          pageNumber: 1,
          sectionTitle: "Electrical BOQ",
          rawText:
            "BILL OF QUANTITIES - ELECTRICAL\nItem No | Description | Unit | Qty | Rate | Total\nE.01 | Main DB Panel 125A 3-Phase MCCB | Nos | 2 | 185000 | 370000\nE.02 | 2.5 sqmm Flame Retardant Copper Cable | Coil | 18 | 14000 | 252000",
        },
      ],
    });
    assert(elecBoq.ok && elecBoq.batch.boqItemCount === 2, `Uploaded BOQ 2/3 (Electrical, ${elecBoq.batch.boqItemCount} BOQ rows)`);

    const hvacBoq = await createAndIndexDoc({
      bankId: tempBankId,
      title: "HVAC Scanned BOQ 2025",
      filename: "hvac-scanned-boq-2025.pdf",
      category: "boq",
      documentFamily: "HVAC Scanned BOQ",
      edition: "BOQ Rev 1",
      versionNumber: 1,
      fileHash: sha256(`boq-hvac-${runTag}`),
      pages: [
        {
          pageNumber: 1,
          sectionTitle: "HVAC BOQ (Scanned)",
          rawText: "",
          hasEmbeddedImages: true,
          forceVision: true,
          imageDataUrl: scannedHvacDataUrl,
        },
      ],
    });
    assert(hvacBoq.ok && hvacBoq.batch.boqItemCount >= 2, `Uploaded BOQ 3/3 (Scanned HVAC via Vision OCR, ${hvacBoq.batch.boqItemCount} BOQ rows)`);

    // Now upload Civil BOQ Rev 2 under SAME documentFamily -> must archive Rev 1, NEVER overwrite!
    const civilRev2 = await createAndIndexDoc({
      bankId: tempBankId,
      title: "Civil Finishes BOQ Rev 2",
      filename: "civil-finishes-boq-rev2.pdf",
      category: "boq",
      documentFamily: "Civil Finishes BOQ",
      edition: "BOQ Rev 2",
      versionNumber: 2,
      fileHash: sha256(`boq-civil-r2-${runTag}`),
      pages: [
        {
          pageNumber: 1,
          sectionTitle: "Civil Works BOQ Revised",
          rawText:
            "BILL OF QUANTITIES - CIVIL REV 2\nItem No | Description | Unit | Qty | Rate | Total\nC.01 | Porcelain Matte Grey Tiles 800x800mm | Sq.Ft | 1250 | 820 | 1025000\nC.02 | Gypsum False Ceiling | Sq.Ft | 1150 | 430 | 494500",
        },
      ],
    });
    assert(civilRev2.ok && civilRev2.document.lifecycleStatus === "latest", "Uploaded Civil BOQ Rev 2 (v2 latest)");

    console.log("\n=== 4. Mixed Batch + Duplicate Check + Partial Failure Resilience (Test 3) ===");
    const dupCheckRes = await fetch(`${BASE_URL}/api/documents/check-duplicates`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        items: [
          { clientId: "dup1", bankId: tempBankId, fileHash: civilRev1Hash },
          { clientId: "new1", bankId: tempBankId, fileHash: sha256(`fresh-${runTag}`) },
        ],
      }),
    });
    const dupCheckJson = await dupCheckRes.json();
    assert(
      dupCheckRes.status === 200 && Boolean(dupCheckJson.duplicates?.dup1) && !dupCheckJson.duplicates?.new1,
      "Pre-flight SHA-256 duplicate check detects existing BOQ and allows fresh file"
    );

    // Mixed batch: 1 valid tech spec, 1 intentionally invalid (.txt) file, 1 valid material spec, 1 duplicate BOQ, 1 valid other doc
    const mixedDefs = [
      { kind: "ok", title: "CCTV & Security Technical Spec", filename: "cctv-tech-spec.pdf", category: "technical_spec", hash: sha256(`tech-${runTag}`), text: "TECHNICAL SPEC: IP dome cameras shall be 4MP PoE with 90-day NVR retention." },
      { kind: "bad", title: "Bad File", filename: "not-a-pdf.txt", category: "other", hash: sha256(`bad-${runTag}`), text: "invalid" },
      { kind: "dup", title: "Duplicate Civil BOQ", filename: "civil-dup.pdf", category: "boq", hash: civilRev1Hash, text: "dup" },
      { kind: "ok", title: "Paint & Material Spec Sheet", filename: "material-spec.pdf", category: "material_spec", hash: sha256(`mat-${runTag}`), text: "MATERIAL SPEC: Interior matte emulsion paint code Dulux 90YR 83/020 Warm Chalk." },
      { kind: "ok", title: "Branch Lease Checklist", filename: "lease-checklist.pdf", category: "other", hash: sha256(`other-${runTag}`), text: "OTHER DOC: Obtain fire NOC and CDA/LDA completion certificate prior to branch opening." },
    ];
    let mixedOk = 0;
    let mixedFail = 0;
    let mixedDup = 0;
    for (const item of mixedDefs) {
      const r = await createAndIndexDoc({
        bankId: tempBankId,
        title: item.title,
        filename: item.filename,
        category: item.category,
        fileHash: item.hash,
        pages: [{ pageNumber: 1, sectionTitle: "General", rawText: item.text }],
      });
      if (r.ok) mixedOk++;
      else if (r.status === 409 && r.data?.duplicate) mixedDup++;
      else mixedFail++;
    }
    assert(
      mixedOk === 3 && mixedFail === 1 && mixedDup === 1,
      `Mixed batch completed cleanly with partial failure isolation (${mixedOk} ok, ${mixedFail} rejected invalid, ${mixedDup} duplicate skipped)`
    );

    console.log("\n=== 5. Verify Visibility, Filters & View Details API (Test 4) ===");
    const allDocsRes = await fetch(`${BASE_URL}/api/documents?bankId=${tempBankId}`);
    const allDocs = (await allDocsRes.json()).documents as Array<{
      id: string;
      title: string;
      category: string;
      lifecycleStatus: string;
      storageKey: string | null;
      boqItemCount: number;
    }>;
    assert(allDocs.length === 10, `All 10 distinct documents separately visible (got ${allDocs.length})`);
    assert(allDocs.every((d) => d.storageKey === null), "Zero raw private Blob URLs exposed in /api/documents");
    const r1Row = allDocs.find((d) => d.id === civilRev1.document.id);
    const r2Row = allDocs.find((d) => d.id === civilRev2.document.id);
    const eRow = allDocs.find((d) => d.id === elecBoq.document.id);
    const hRow = allDocs.find((d) => d.id === hvacBoq.document.id);
    assert(r1Row?.lifecycleStatus === "archived" && r2Row?.lifecycleStatus === "latest", "Civil BOQ Rev 1 archived; Rev 2 latest");
    assert(eRow?.lifecycleStatus === "latest" && hRow?.lifecycleStatus === "latest", "Separate Electrical & HVAC BOQs remained latest (never overwritten)");

    // Check category filter queries
    for (const [cat, expectedMin] of [
      ["boq", 4],
      ["architectural_manual", 1],
      ["technical_spec", 1],
      ["material_spec", 1],
      ["electrical_manual", 1],
      ["other", 1],
    ] as const) {
      const fRes = await fetch(`${BASE_URL}/api/documents?bankId=${tempBankId}&category=${cat}`);
      const fJson = await fRes.json();
      assert(fJson.documents.length >= expectedMin, `Filter category=${cat} returned ${fJson.documents.length} doc(s)`);
    }

    // Check View Details endpoint returns BOQ rows
    const detRes = await fetch(`${BASE_URL}/api/documents/${elecBoq.document.id}`);
    const detJson = await detRes.json();
    assert(
      detRes.status === 200 && detJson.boqItems?.length === 2 && !detJson.document.storageKey,
      "GET /api/documents/[id] View Details returns structured BOQ rows without exposing private Blob URL"
    );

    console.log("\n=== 6. Chatbot Search & Multi-BOQ vs Manual Comparison (Test 5) ===");
    const multiBoqChat = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bankId: tempBankId,
        mode: "compare_boq_manual",
        documentId: civilRev2.document.id,
        documentIds: [civilRev2.document.id, elecBoq.document.id, hvacBoq.document.id],
        compareDocumentId: manualIds[0],
        language: "en",
        question:
          "Compare the porcelain tile quantity in Civil BOQ Rev 2, the VRF cassette AC 4.0 Ton in HVAC BOQ, and the 125A DB panel in Electrical BOQ against the Branch Architectural Manual 2025.",
      }),
    });
    const mbJson = await multiBoqChat.json();
    if (mbJson.conversationId) createdConvIds.push(mbJson.conversationId);
    const mbAns = String(mbJson.message?.content || "");
    const mbCitedIds = new Set(
      ((mbJson.message?.citations || []) as Array<{ documentId: string }>).map(
        (c) => c.documentId
      )
    );
    assert(
      multiBoqChat.status === 200 &&
        mbCitedIds.has(civilRev2.document.id) &&
        mbCitedIds.has(elecBoq.document.id) &&
        mbCitedIds.has(hvacBoq.document.id) &&
        mbCitedIds.has(manualIds[0]),
      `Multi-BOQ vs Manual cited ALL 3 BOQs + Architectural Manual (${mbCitedIds.size} distinct docs cited)`
    );
    assert(
      mbAns.includes("1,250") || mbAns.includes("1250"),
      "Multi-BOQ answer includes Civil BOQ Rev 2 quantity (1,250 Sq.Ft)"
    );

    console.log("\n=== 7. Safe Transactional Delete + Active-Job Guard + Blob Purge (Tests 6 & 7) ===");
    // 7a. Test active-operation guard: init a doc (status='processing', running job) -> DELETE must return 409!
    const activeInit = await fetch(`${BASE_URL}/api/documents`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        bankId: tempBankId,
        title: "Actively Processing PDF",
        originalFilename: "active-proc.pdf",
        category: "other",
        fileHash: sha256(`active-${runTag}`),
        fileSizeBytes: 5000,
        pageCount: 2,
      }),
    });
    const activeDocId = (await activeInit.json()).document.id as string;
    const delActiveRes = await fetch(`${BASE_URL}/api/documents/${activeDocId}`, {
      method: "DELETE",
      headers: { "x-owner-key": OWNER_KEY },
    });
    assert(delActiveRes.status === 409, `Deleting actively processing document blocked (${delActiveRes.status} Conflict)`);

    // Mark it failed -> now DELETE must succeed!
    await fetch(`${BASE_URL}/api/documents/${activeDocId}`, {
      method: "PATCH",
      headers: ownerHeaders,
      body: JSON.stringify({ status: "failed", errorMessage: "Simulated cancel" }),
    });
    const delFailedRes = await fetch(`${BASE_URL}/api/documents/${activeDocId}`, {
      method: "DELETE",
      headers: { "x-owner-key": OWNER_KEY },
    });
    assert(delFailedRes.status === 200, "Deleting failed/inactive document succeeds (200)");

    // 7b. Delete Civil BOQ Rev 1 (with real private Blob + BOQ items + chunks + embeddings + pages + jobs)
    const delRev1Res = await fetch(`${BASE_URL}/api/documents/${civilRev1.document.id}`, {
      method: "DELETE",
      headers: { "x-owner-key": OWNER_KEY },
    });
    const delRev1Json = await delRev1Res.json();
    assert(
      delRev1Res.status === 200 &&
        delRev1Json.deleted === true &&
        delRev1Json.removedCounts?.boqItems === 2 &&
        delRev1Json.removedCounts?.chunks >= 1 &&
        delRev1Json.removedCounts?.embeddings >= 1,
      `Deleted Civil BOQ Rev 1 cleanly (boqItems=${delRev1Json.removedCounts?.boqItems}, chunks=${delRev1Json.removedCounts?.chunks}, blobsDeleted=${delRev1Json.blobsDeleted})`
    );

    if (tempBlobUrl && BLOB_TOKEN) {
      let blobGone = false;
      try {
        await head(tempBlobUrl, { token: BLOB_TOKEN });
      } catch {
        blobGone = true;
      }
      assert(blobGone, "Private Vercel Blob PDF was physically removed from storage");
    }

    // Verify zero leftover child rows in Neon for Civil BOQ Rev 1 AND other docs + UBL intact!
    const db = new Client({
      connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
    });
    await db.connect();
    try {
      const counts = await db.query<{
        docs: string;
        pages: string;
        chunks: string;
        embeds: string;
        boq: string;
        jobs: string;
      }>(
        `SELECT
          (SELECT count(*)::text FROM botbuddy_documents WHERE id = $1) AS docs,
          (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1) AS pages,
          (SELECT count(*)::text FROM botbuddy_document_chunks WHERE document_id = $1) AS chunks,
          (SELECT count(*)::text FROM botbuddy_document_embeddings WHERE document_id = $1) AS embeds,
          (SELECT count(*)::text FROM botbuddy_boq_items WHERE document_id = $1) AS boq,
          (SELECT count(*)::text FROM botbuddy_document_processing_jobs WHERE document_id = $1) AS jobs`,
        [civilRev1.document.id]
      );
      const c = counts.rows[0];
      assert(
        c.docs === "0" && c.pages === "0" && c.chunks === "0" && c.embeds === "0" && c.boq === "0" && c.jobs === "0",
        "Zero orphaned rows left in Neon across all 6 tables for deleted document"
      );

      // Verify Civil BOQ Rev 2 and other 8 test docs remain 100% intact
      const intact = await db.query<{ remaining: string; rev2_boq: string; ubl_pages: string; ubl_emb: string }>(
        `SELECT
          (SELECT count(*)::text FROM botbuddy_documents WHERE bank_id = $1) AS remaining,
          (SELECT count(*)::text FROM botbuddy_boq_items WHERE document_id = $2) AS rev2_boq,
          (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $3) AS ubl_pages,
          (SELECT count(*)::text FROM botbuddy_document_embeddings WHERE document_id = $3) AS ubl_emb`,
        [tempBankId, civilRev2.document.id, UBL_DOC_ID]
      );
      const ir = intact.rows[0];
      assert(ir.remaining === "9" && ir.rev2_boq === "2", `Other 9 test documents & Civil BOQ Rev 2 rows remain intact (remaining=${ir.remaining}, rev2_boq=${ir.rev2_boq})`);
      assert(ir.ubl_pages === "264" && ir.ubl_emb === "295", `Production UBL 264-page manual & 295 embeddings 100% intact`);
    } finally {
      await db.end();
    }

    console.log("\n=== 8. Real UBL PDF Previews & Page Citations (Test 10) ===");
    const imgRes = await fetch(`${BASE_URL}/api/documents/${UBL_DOC_ID}/pages/7/image?variant=thumb`);
    assert(imgRes.status === 200 && (imgRes.headers.get("content-type") || "").includes("image/"), "UBL Page 7 Material Board thumbnail serves 200");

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
    const ublJson = await ublChat.json();
    if (ublJson.conversationId) createdConvIds.push(ublJson.conversationId);
    const p7 = (ublJson.message?.citations || []).find((c: { pageNumber: number }) => c.pageNumber === 7);
    assert(Boolean(p7?.thumbnailUrl), "UBL chat still cites Page 7 with real PDF preview image");

    console.log("\n✅ ALL V3 BATCH UPLOAD, MULTI-BOQ & SAFE DELETE TESTS PASSED!");
  } finally {
    if (tempBankId) {
      await fetch(`${BASE_URL}/api/banks/${tempBankId}`, {
        method: "DELETE",
        headers: { "x-owner-key": OWNER_KEY },
      }).catch(() => {});
      console.log(`  🧹 Cleaned up temporary test bank (${tempBankId})`);
    }
    for (const cid of createdConvIds) {
      await fetch(`${BASE_URL}/api/conversations/${cid}`, { method: "DELETE" }).catch(() => {});
    }
    if (createdConvIds.length > 0) {
      console.log(`  🧹 Cleaned up ${createdConvIds.length} temporary conversation(s)`);
    }
    if (BLOB_TOKEN) {
      const leftover = await list({ prefix: "botbuddy/test-cleanup/", token: BLOB_TOKEN }).catch(() => ({ blobs: [] }));
      if (leftover.blobs.length > 0) {
        await del(leftover.blobs.map((b) => b.url), { token: BLOB_TOKEN }).catch(() => {});
        console.log(`  🧹 Cleaned up ${leftover.blobs.length} leftover test blob(s)`);
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("\n❌ V3 TEST SUITE FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
