import crypto from "crypto";
import dotenv from "dotenv";
import { Client } from "pg";
import * as XLSX from "xlsx";

dotenv.config({ path: ".env.local" });

const BASE_URL = process.env.TEST_BASE_URL || "http://127.0.0.1:3097";
const EXISTING_UBL_MANUAL_ID = "22aec95d-7f02-4124-959e-14bb83c3a90d";

interface TestResult {
  name: string;
  pass: boolean;
  detail: string;
}

const results: TestResult[] = [];

function record(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "[PASS]" : "[FAIL]"} ${name} — ${detail}`);
}

function assert(cond: boolean, name: string, detail: string) {
  record(name, cond, detail);
}

function extractSessionCookie(res: Response): string {
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie") || ""];
  for (const sc of setCookies) {
    const m = sc.match(/botbuddy_session=([^;]+)/);
    if (m && m[1]) return `botbuddy_session=${m[1]}`;
  }
  return "";
}

async function api(
  pathUrl: string,
  options: {
    method?: string;
    cookie?: string;
    json?: unknown;
    formData?: FormData;
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.cookie) headers["cookie"] = options.cookie;
  let body: BodyInit | undefined;
  if (options.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.formData) {
    body = options.formData;
  }
  const res = await fetch(`${BASE_URL}${pathUrl}`, {
    method: options.method || "GET",
    headers,
    body,
    redirect: "manual",
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json")
    ? await res.json().catch(() => null)
    : null;
  return { res, data };
}

function buildTinyXlsxBuffer(
  sheetName: string,
  rows: (string | number)[][]
): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function askChat(cookie: string, payload: Record<string, unknown>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await api("/api/chat", {
      method: "POST",
      cookie,
      json: { stream: false, regenerate: false, ...payload },
    });
    if (r.res.status === 429 && attempt < 2) {
      await sleep(16_000);
      continue;
    }
    return r;
  }
  throw new Error("Chat retries exhausted");
}

async function main() {
  const adminUser = process.env.SUPER_ADMIN_USERNAME || "superadmin";
  const adminPass = process.env.SUPER_ADMIN_PASSWORD || "";
  const midhUser = process.env.MIDH_RANJHA_BRANCH_USERNAME || "ubl_midhranjha_abep";
  const midhPass = process.env.MIDH_RANJHA_BRANCH_PASSWORD || "";
  if (!adminPass) throw new Error("SUPER_ADMIN_PASSWORD missing in .env.local");
  if (!midhPass) throw new Error("MIDH_RANJHA_BRANCH_PASSWORD missing in .env.local");

  const db = new Client({
    connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  });
  await db.connect();

  const cleanupBranchIds: string[] = [];
  const cleanupDocIds: string[] = [];
  const cleanupUsernames: string[] = [];
  const cleanupConvIds: string[] = [];
  const uniqueTag = crypto.randomBytes(3).toString("hex");
  const br1PassInitial = `Br1!Init_${uniqueTag}99`;
  const br1PassReset = `Br1!Reset_${uniqueTag}88`;
  const br2Pass = `Br2!Sec_${uniqueTag}77`;
  const br1Username = `test_br1_${uniqueTag}`;
  const br2Username = `test_br2_${uniqueTag}`;
  cleanupUsernames.push(br1Username, br2Username);

  let adminCookie = "";
  let br1Cookie = "";
  let br2Cookie = "";
  let midhCookie = "";

  try {
    console.log(`\n=== BotBuddy V4 Multi-Branch, RBAC & Midh Ranjha E2E Suite (${BASE_URL}) ===\n`);

    // -------------------------------------------------------------------------
    // 1. Unauthenticated 401 checks + Public signup 403
    // -------------------------------------------------------------------------
    const protectedGets = [
      "/api/workspace",
      "/api/documents",
      "/api/packages",
      "/api/banks",
      "/api/search?q=design",
      "/api/dashboard",
      "/api/conversations",
      `/api/documents/${EXISTING_UBL_MANUAL_ID}/file`,
      `/api/documents/${EXISTING_UBL_MANUAL_ID}/pages/7/image?variant=thumb`,
      "/api/admin/overview",
      "/api/admin/branches",
    ];
    for (const ep of protectedGets) {
      const { res } = await api(ep);
      assert(res.status === 401, `Unauth GET ${ep}`, `HTTP ${res.status}`);
    }
    const unauthChat = await api("/api/chat", {
      method: "POST",
      json: { question: "hello", mode: "latest_version", language: "en" },
    });
    assert(unauthChat.res.status === 401, "Unauth POST /api/chat", `HTTP ${unauthChat.res.status}`);

    const unauthAudio = await api("/api/audio/transcribe", { method: "POST" });
    assert(
      unauthAudio.res.status === 401,
      "Unauth POST /api/audio/transcribe",
      `HTTP ${unauthAudio.res.status}`
    );

    const regRes = await api("/api/auth/register", {
      method: "POST",
      json: { email: "hacker@example.com", password: "Password123!", fullName: "Hacker" },
    });
    assert(regRes.res.status === 403, "Public signup blocked", `HTTP ${regRes.res.status}`);

    // -------------------------------------------------------------------------
    // 2. Super Admin Login (HttpOnly cookie)
    // -------------------------------------------------------------------------
    const adminLogin = await api("/api/auth/login", {
      method: "POST",
      json: { identifier: adminUser, password: adminPass },
    });
    adminCookie = extractSessionCookie(adminLogin.res);
    const setCookieHeader = (adminLogin.res.headers.get("set-cookie") || "").toLowerCase();
    assert(
      adminLogin.res.status === 200 &&
        adminLogin.data?.user?.role === "super_admin" &&
        Boolean(adminCookie) &&
        setCookieHeader.includes("httponly"),
      "Super Admin login + HttpOnly cookie",
      `HTTP ${adminLogin.res.status}, role=${adminLogin.data?.user?.role}, cookie=${Boolean(adminCookie)}`
    );

    // Fetch UBL bank ID & Bank Alfalah ID
    const banksRes = await api("/api/banks", { cookie: adminCookie });
    const banks = (banksRes.data?.banks || []) as Array<{ id: string; name: string }>;
    const ublBank = banks.find((b) => b.name.toLowerCase() === "ubl");
    const baflBank = banks.find((b) => b.name.toLowerCase().includes("alfalah"));
    assert(Boolean(ublBank), "UBL bank exists for Super Admin", `id=${ublBank?.id}`);
    if (!ublBank) throw new Error("UBL bank missing");

    // -------------------------------------------------------------------------
    // 3. Super Admin creates 2 isolated temporary test branches + unique logins
    // -------------------------------------------------------------------------
    const br1Create = await api("/api/admin/branches", {
      method: "POST",
      cookie: adminCookie,
      json: {
        bankId: ublBank.id,
        name: `__TEST_BR1_${uniqueTag}__`,
        branchCode: `T1${uniqueTag.slice(0, 4).toUpperCase()}`,
        location: "Lahore",
        cluster: "Test Cluster",
        status: "active",
        username: br1Username,
        initialPassword: br1PassInitial,
      },
    });
    const br1Id = br1Create.data?.branch?.id as string;
    const br1UserId = br1Create.data?.createdUser?.id as string;
    if (br1Id) cleanupBranchIds.push(br1Id);
    assert(br1Create.res.status === 201 && Boolean(br1Id), "Create Branch 1 + login", `HTTP ${br1Create.res.status}`);

    const br2Create = await api("/api/admin/branches", {
      method: "POST",
      cookie: adminCookie,
      json: {
        bankId: ublBank.id,
        name: `__TEST_BR2_${uniqueTag}__`,
        branchCode: `T2${uniqueTag.slice(0, 4).toUpperCase()}`,
        location: "Karachi",
        cluster: "Test Cluster",
        status: "active",
        username: br2Username,
        initialPassword: br2Pass,
      },
    });
    const br2Id = br2Create.data?.branch?.id as string;
    if (br2Id) cleanupBranchIds.push(br2Id);
    assert(br2Create.res.status === 201 && Boolean(br2Id), "Create Branch 2 + login", `HTTP ${br2Create.res.status}`);

    // Verify Super Admin sees all branches (including both test branches + Midh Ranjha)
    const allBrRes = await api("/api/admin/branches", { cookie: adminCookie });
    const allBr = (allBrRes.data?.branches || []) as Array<{ id: string; branchCode: string }>;
    assert(
      allBr.some((b) => b.id === br1Id) &&
        allBr.some((b) => b.id === br2Id) &&
        allBr.some((b) => b.branchCode === "ABEP"),
      "Super Admin sees all branches (incl. ABEP)",
      `count=${allBr.length}`
    );

    // -------------------------------------------------------------------------
    // 4. Create Package 1 (BOQ + LOP + UBL 2nd Ed Manual) & Package 2 (Secret BOQ)
    // -------------------------------------------------------------------------
    const pkg1Res = await api("/api/packages", {
      method: "POST",
      cookie: adminCookie,
      json: {
        bankId: ublBank.id,
        branchId: br1Id,
        title: `Test Package 1 ${uniqueTag}`,
        projectRef: `TP1-${uniqueTag}`,
        manualDocumentId: EXISTING_UBL_MANUAL_ID,
        status: "active",
      },
    });
    const pkg1Id = pkg1Res.data?.package?.id as string;
    assert(pkg1Res.res.status === 201 && Boolean(pkg1Id), "Create Package 1 w/ UBL Manual", `HTTP ${pkg1Res.res.status}`);

    // Upload a tiny real .xlsx BOQ into Package 1
    const br1Xlsx = buildTinyXlsxBuffer("Summary BOQ", [
      ["Sr No", "Description", "Unit", "Qty", "Rate", "Amount"],
      ["1", "Corian teller counter cladding alpha-token-BR1-991", "Sft", 120, 2500, 300000],
      ["", "Grand Total", "", "", "", 300000],
    ]);
    const fd1 = new FormData();
    fd1.append("file", new Blob([new Uint8Array(br1Xlsx)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `br1-boq-${uniqueTag}.xlsx`);
    fd1.append("bankId", ublBank.id);
    fd1.append("branchId", br1Id);
    fd1.append("packageId", pkg1Id);
    fd1.append("docRole", "boq");
    fd1.append("title", `BR1 Secret BOQ ${uniqueTag}`);
    const upBr1Boq = await api("/api/documents/excel-upload", { method: "POST", cookie: adminCookie, formData: fd1 });
    const br1BoqId = upBr1Boq.data?.documentId as string;
    if (br1BoqId) cleanupDocIds.push(br1BoqId);
    assert(upBr1Boq.res.status === 201 && Boolean(br1BoqId), "Upload Branch 1 Excel BOQ into Pkg 1", `HTTP ${upBr1Boq.res.status}`);

    // Create a 1-page mock LOP PDF doc for Branch 1 & index via process-batch
    const fakeLopHash = crypto.createHash("sha256").update(`br1-lop-${uniqueTag}`).digest("hex");
    const initLop = await api("/api/documents", {
      method: "POST",
      cookie: adminCookie,
      json: {
        bankId: ublBank.id,
        branchId: br1Id,
        packageId: pkg1Id,
        docRole: "lop",
        title: `BR1 LOP Drawing ${uniqueTag}`,
        originalFilename: `br1-lop-${uniqueTag}.pdf`,
        category: "construction_drawing",
        edition: "Rev 1",
        fileHash: fakeLopHash,
        fileSizeBytes: 1200,
        pageCount: 1,
      },
    });
    const br1LopId = initLop.data?.document?.id as string;
    if (br1LopId) cleanupDocIds.push(br1LopId);
    const batchLop = await api(`/api/documents/${br1LopId}/process-batch`, {
      method: "POST",
      cookie: adminCookie,
      json: {
        totalPages: 1,
        isFinalBatch: true,
        pages: [
          {
            pageNumber: 1,
            pageLabel: "ID-101",
            sectionTitle: "Ground Floor Teller Layout",
            rawText:
              "UBL Branch 1 LOP Ground Floor Plan: Corian teller counter length is 18'-0\" wide facing main banking hall entrance. Marker alpha-lop-BR1-772.",
            hasEmbeddedImages: false,
          },
        ],
      },
    });
    assert(
      initLop.res.status === 201 && batchLop.res.status === 200,
      "Create & index Branch 1 LOP into Pkg 1",
      `init=${initLop.res.status}, batch=${batchLop.res.status}`
    );

    // Create Package 2 for Branch 2 (NO manual linked!) + unique secret BOQ
    const pkg2Res = await api("/api/packages", {
      method: "POST",
      cookie: adminCookie,
      json: {
        bankId: ublBank.id,
        branchId: br2Id,
        title: `Test Package 2 ${uniqueTag}`,
        projectRef: `TP2-${uniqueTag}`,
        manualDocumentId: null,
        status: "active",
      },
    });
    const pkg2Id = pkg2Res.data?.package?.id as string;
    const br2Xlsx = buildTinyXlsxBuffer("Civil Works", [
      ["Sr No", "Description", "Unit", "Qty", "Rate", "Amount"],
      ["1", "Classified vault door zebra-secret-BR2-445", "Nos", 2, 950000, 1900000],
      ["", "Total", "", "", "", 1900000],
    ]);
    const fd2 = new FormData();
    fd2.append("file", new Blob([new Uint8Array(br2Xlsx)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `br2-boq-${uniqueTag}.xlsx`);
    fd2.append("bankId", ublBank.id);
    fd2.append("branchId", br2Id);
    fd2.append("packageId", pkg2Id);
    fd2.append("docRole", "boq");
    fd2.append("title", `BR2 Secret BOQ ${uniqueTag}`);
    const upBr2Boq = await api("/api/documents/excel-upload", { method: "POST", cookie: adminCookie, formData: fd2 });
    const br2BoqId = upBr2Boq.data?.documentId as string;
    if (br2BoqId) cleanupDocIds.push(br2BoqId);
    assert(upBr2Boq.res.status === 201 && Boolean(br2BoqId), "Upload Branch 2 secret Excel BOQ into Pkg 2", `HTTP ${upBr2Boq.res.status}`);

    // -------------------------------------------------------------------------
    // 5. Branch 1 Login & Linked 3-Doc Package Intelligence + Isolation/RBAC
    // -------------------------------------------------------------------------
    const br1Login = await api("/api/auth/login", {
      method: "POST",
      json: { identifier: br1Username, password: br1PassInitial },
    });
    br1Cookie = extractSessionCookie(br1Login.res);
    assert(
      br1Login.res.status === 200 &&
        br1Login.data?.user?.role === "branch_user" &&
        br1Login.data?.user?.branchId === br1Id,
      "Branch 1 login",
      `HTTP ${br1Login.res.status}, branchId=${br1Login.data?.user?.branchId}`
    );

    const br1Ws = await api("/api/workspace", { cookie: br1Cookie });
    const br1Docs = (br1Ws.data?.documents || []) as Array<{ id: string }>;
    const br1Pkgs = (br1Ws.data?.packages || []) as Array<{ id: string }>;
    assert(
      br1Pkgs.length === 1 &&
        br1Pkgs[0].id === pkg1Id &&
        br1Docs.some((d) => d.id === br1BoqId) &&
        br1Docs.some((d) => d.id === br1LopId) &&
        br1Docs.some((d) => d.id === EXISTING_UBL_MANUAL_ID) &&
        !br1Docs.some((d) => d.id === br2BoqId),
      "Branch 1 sees ONLY Pkg 1 (BOQ+LOP+Manual), NOT Branch 2",
      `pkgs=${br1Pkgs.length}, docs=${br1Docs.length}`
    );

    // IDOR & parameter-tampering attacks by Branch 1
    const idorPkg = await api(`/api/packages/${pkg2Id}`, { cookie: br1Cookie });
    assert(idorPkg.res.status === 404, "IDOR: BR1 cannot GET BR2 package", `HTTP ${idorPkg.res.status}`);

    const idorPkgQuery = await api(`/api/packages?branchId=${br2Id}`, { cookie: br1Cookie });
    const leakedPkgs = ((idorPkgQuery.data?.packages || []) as Array<{ id: string }>).filter(
      (p) => p.id === pkg2Id
    );
    assert(leakedPkgs.length === 0, "Tamper: BR1 ?branchId=br2 ignored on /api/packages", `leaked=${leakedPkgs.length}`);

    const idorDoc = await api(`/api/documents/${br2BoqId}`, { cookie: br1Cookie });
    assert(idorDoc.res.status === 404, "IDOR: BR1 cannot GET BR2 doc", `HTTP ${idorDoc.res.status}`);

    const idorFile = await api(`/api/documents/${br2BoqId}/file`, { cookie: br1Cookie });
    assert(idorFile.res.status === 404, "IDOR: BR1 cannot download BR2 file", `HTTP ${idorFile.res.status}`);

    const idorChat = await api("/api/chat", {
      method: "POST",
      cookie: br1Cookie,
      json: {
        mode: "single_document",
        bankId: ublBank.id,
        documentId: br2BoqId,
        question: "What is the vault door price?",
        language: "en",
      },
    });
    assert(idorChat.res.status === 403, "IDOR: BR1 cannot chat against BR2 docId", `HTTP ${idorChat.res.status}`);

    if (baflBank) {
      const idorCrossBank = await api("/api/chat", {
        method: "POST",
        cookie: br1Cookie,
        json: {
          mode: "compare_banks",
          bankId: ublBank.id,
          compareBankId: baflBank.id,
          question: "Compare banks",
          language: "en",
        },
      });
      assert(
        idorCrossBank.res.status === 403,
        "RBAC: BR1 cannot use compare_banks",
        `HTTP ${idorCrossBank.res.status}`
      );
    }

    const idorSearch = await api(`/api/search?q=zebra-secret-BR2-445`, { cookie: br1Cookie });
    assert(
      (idorSearch.data?.results || []).length === 0,
      "Isolation: BR1 search cannot find BR2 secret token",
      `hits=${(idorSearch.data?.results || []).length}`
    );

    // RBAC write/admin blocks for Branch 1
    const r1 = await api("/api/documents", { method: "POST", cookie: br1Cookie, json: {} });
    const r2 = await api("/api/documents/excel-upload", { method: "POST", cookie: br1Cookie, formData: new FormData() });
    const r3 = await api(`/api/documents/${br1BoqId}`, { method: "DELETE", cookie: br1Cookie });
    const r4 = await api(`/api/documents/${br1BoqId}`, { method: "PATCH", cookie: br1Cookie, json: { lifecycleStatus: "archived" } });
    const r5 = await api("/api/admin/overview", { cookie: br1Cookie });
    const r6 = await api("/api/admin/branches", { method: "POST", cookie: br1Cookie, json: {} });
    assert(
      r1.res.status === 403 &&
        r2.res.status === 403 &&
        r3.res.status === 403 &&
        r4.res.status === 403 &&
        r5.res.status === 403 &&
        r6.res.status === 403,
      "RBAC: Branch 1 blocked (403) on upload/excel/delete/archive/admin",
      `${r1.res.status},${r2.res.status},${r3.res.status},${r4.res.status},${r5.res.status},${r6.res.status}`
    );

    // Linked 3-doc package retrieval (BOQ + Manual + LOP together!)
    const linkedChat = await askChat(br1Cookie, {
      mode: "package_linked",
      packageId: pkg1Id,
      language: "en",
      question:
        "According to this package's BOQ, LOP drawing, and UBL manual, summarize the Corian teller counter quantity, LOP length, and material board Corian finish.",
    });
    if (linkedChat.data?.conversationId) cleanupConvIds.push(linkedChat.data.conversationId);
    const linkedCitations = (linkedChat.data?.message?.citations || []) as Array<{
      docRole?: string;
      sourceType?: string;
    }>;
    const roles = new Set(linkedCitations.map((c) => c.docRole).filter(Boolean));
    assert(
      linkedChat.res.status === 200 &&
        roles.has("boq") &&
        roles.has("manual") &&
        roles.has("lop"),
      "Linked Package retrieves BOQ + Manual + LOP together",
      `HTTP ${linkedChat.res.status}, roles=[${Array.from(roles).join(",")}]`
    );

    // -------------------------------------------------------------------------
    // 6. Branch 2 Login & Isolation (NO unassigned UBL manual, NO BR1 conv!)
    // -------------------------------------------------------------------------
    const br2Login = await api("/api/auth/login", {
      method: "POST",
      json: { identifier: br2Username, password: br2Pass },
    });
    br2Cookie = extractSessionCookie(br2Login.res);
    assert(br2Login.res.status === 200 && Boolean(br2Cookie), "Branch 2 login", `HTTP ${br2Login.res.status}`);

    const br2Ws = await api("/api/workspace", { cookie: br2Cookie });
    const br2Docs = (br2Ws.data?.documents || []) as Array<{ id: string }>;
    assert(
      br2Docs.some((d) => d.id === br2BoqId) &&
        !br2Docs.some((d) => d.id === br1BoqId) &&
        !br2Docs.some((d) => d.id === EXISTING_UBL_MANUAL_ID),
      "Branch 2 sees ONLY BR2 BOQ (no BR1 docs, no unlinked UBL manual)",
      `docs=${br2Docs.length}`
    );

    const br2ManualImg = await api(
      `/api/documents/${EXISTING_UBL_MANUAL_ID}/pages/7/image?variant=thumb`,
      { cookie: br2Cookie }
    );
    assert(
      br2ManualImg.res.status === 404,
      "Isolation: BR2 cannot view unlinked UBL manual page image",
      `HTTP ${br2ManualImg.res.status}`
    );

    if (linkedChat.data?.conversationId) {
      const br2ConvIdor = await api(`/api/conversations/${linkedChat.data.conversationId}`, {
        cookie: br2Cookie,
      });
      assert(
        br2ConvIdor.res.status === 404,
        "Isolation: BR2 cannot read BR1 conversation",
        `HTTP ${br2ConvIdor.res.status}`
      );
      const adminConvInspect = await api(`/api/conversations/${linkedChat.data.conversationId}`, {
        cookie: adminCookie,
      });
      assert(
        adminConvInspect.res.status === 200,
        "Super Admin can inspect BR1 conversation",
        `HTTP ${adminConvInspect.res.status}`
      );
    }

    // -------------------------------------------------------------------------
    // 7. Deactivate Branch 2 -> immediate session revocation + login 403
    // -------------------------------------------------------------------------
    const deact = await api(`/api/admin/branches/${br2Id}`, {
      method: "PATCH",
      cookie: adminCookie,
      json: { status: "inactive" },
    });
    const br2AfterDeact = await api("/api/workspace", { cookie: br2Cookie });
    const br2Relogin = await api("/api/auth/login", {
      method: "POST",
      json: { identifier: br2Username, password: br2Pass },
    });
    assert(
      deact.res.status === 200 && br2AfterDeact.res.status === 401 && br2Relogin.res.status === 403,
      "Deactivate Branch 2 revokes session immediately & blocks re-login",
      `patch=${deact.res.status}, oldCookie=${br2AfterDeact.res.status}, relogin=${br2Relogin.res.status}`
    );

    // -------------------------------------------------------------------------
    // 8. Password Reset & Logout Session Revocation
    // -------------------------------------------------------------------------
    const resetRes = await api(`/api/admin/users/${br1UserId}`, {
      method: "PATCH",
      cookie: adminCookie,
      json: { newPassword: br1PassReset },
    });
    const br1OldCookieCheck = await api("/api/workspace", { cookie: br1Cookie });
    const br1OldPwLogin = await api("/api/auth/login", {
      method: "POST",
      json: { identifier: br1Username, password: br1PassInitial },
    });
    const br1NewPwLogin = await api("/api/auth/login", {
      method: "POST",
      json: { identifier: br1Username, password: br1PassReset },
    });
    const br1NewCookie = extractSessionCookie(br1NewPwLogin.res);
    assert(
      resetRes.res.status === 200 &&
        br1OldCookieCheck.res.status === 401 &&
        br1OldPwLogin.res.status === 401 &&
        br1NewPwLogin.res.status === 200,
      "Password reset revokes old session & rejects old password",
      `reset=${resetRes.res.status}, oldCookie=${br1OldCookieCheck.res.status}, oldPw=${br1OldPwLogin.res.status}, newPw=${br1NewPwLogin.res.status}`
    );

    await api("/api/auth/logout", { method: "POST", cookie: br1NewCookie });
    const br1AfterLogout = await api("/api/workspace", { cookie: br1NewCookie });
    assert(
      br1AfterLogout.res.status === 401,
      "Logout revokes DB session immediately",
      `afterLogout=${br1AfterLogout.res.status}`
    );

    // -------------------------------------------------------------------------
    // 9. Audit logs recorded with zero leaked passwords
    // -------------------------------------------------------------------------
    const auditRes = await api("/api/admin/audit-logs?limit=40", { cookie: adminCookie });
    const auditText = JSON.stringify(auditRes.data || {});
    const actions = new Set(
      ((auditRes.data?.logs || []) as Array<{ action: string }>).map((l) => l.action)
    );
    assert(
      actions.has("admin_login") &&
        actions.has("branch_create") &&
        actions.has("branch_deactivate") &&
        actions.has("password_reset") &&
        !auditText.includes(adminPass) &&
        !auditText.includes(br1PassInitial) &&
        !auditText.includes(br1PassReset) &&
        !auditText.includes(br2Pass),
      "Audit logs recorded with zero leaked secrets",
      `actions=${Array.from(actions).slice(0, 8).join(",")}`
    );

    // -------------------------------------------------------------------------
    // 10. Real UBL Midh Ranjha (ABEP-2026) — 6 Mandatory Chatbot Questions!
    // -------------------------------------------------------------------------
    console.log("\n--- Testing Real UBL Midh Ranjha Branch (ABEP-2026) ---");
    const midhLogin = await api("/api/auth/login", {
      method: "POST",
      json: { identifier: midhUser, password: midhPass },
    });
    midhCookie = extractSessionCookie(midhLogin.res);
    assert(midhLogin.res.status === 200 && Boolean(midhCookie), "Midh Ranjha branch login", `HTTP ${midhLogin.res.status}`);

    const midhWs = await api("/api/workspace", { cookie: midhCookie });
    const midhPkgs = (midhWs.data?.packages || []) as Array<{
      id: string;
      projectRef: string;
      manualDocumentId: string | null;
      boqCount: number;
      lopCount: number;
    }>;
    const midhPkg = midhPkgs.find((p) => p.projectRef === "ABEP-2026");
    assert(
      Boolean(midhPkg) &&
        midhPkg!.boqCount >= 1 &&
        midhPkg!.lopCount >= 1 &&
        midhPkg!.manualDocumentId === null,
      "Midh Ranjha ABEP-2026 package visible (BOQ+LOP, manual=NULL)",
      JSON.stringify(midhPkg)
    );

    if (midhPkg) {
      const midhQuestions: Array<{
        label: string;
        q: string;
        check: (ans: string, cits: Array<{ sourceType?: string; worksheetName?: string; thumbnailUrl?: string; pageNumber?: number }>) => boolean;
      }> = [
        {
          label: "MR-Q1 Ground-floor covered area",
          q: "What is the covered ground-floor area shown in the Midh Ranjha drawings?",
          check: (ans, cits) =>
            /2[,.]?772/i.test(ans) && cits.some((c) => c.sourceType === "pdf_page" && Boolean(c.thumbnailUrl)),
        },
        {
          label: "MR-Q2 Mumty covered area",
          q: "What is the mumty covered area?",
          check: (ans, cits) =>
            /260\s*(?:sft|sq\.?\s*ft)/i.test(ans) && cits.some((c) => c.sourceType === "pdf_page" && Boolean(c.thumbnailUrl)),
        },
        {
          label: "MR-Q3 Electrical BOQ items & quantities",
          q: "What items and quantities are included in the electrical BOQ?",
          check: (ans, cits) =>
            /electrical/i.test(ans) &&
            cits.some((c) => c.sourceType === "excel_sheet" && /electric/i.test(c.worksheetName || "")),
        },
        {
          label: "MR-Q4 Quantity of 2.0 ton AC units",
          q: "What is the quantity of 2.0 ton AC units?",
          check: (ans, cits) =>
            /\b5\b/.test(ans) &&
            /wall[- ]?mounted|inverter|aircond/i.test(ans) &&
            cits.some((c) => c.sourceType === "excel_sheet"),
        },
        {
          label: "MR-Q5 Compare BOQ with UBL manual (honest: not linked)",
          q: "Compare the BOQ items with the relevant UBL manual specifications.",
          check: (ans) =>
            /not\s+(?:currently\s+)?linked|no\s+(?:bank\s+)?(?:ubl\s+)?(?:design\s+)?manual/i.test(ans),
        },
        {
          label: "MR-Q6 IT/UPS room location on LOP",
          q: "Based on the LOP, where is the IT/UPS room located?",
          check: (ans, cits) =>
            (/5['’-]\s*9|stair|locker/i.test(ans)) &&
            cits.some((c) => c.sourceType === "pdf_page" && Boolean(c.thumbnailUrl)),
        },
      ];

      for (const mq of midhQuestions) {
        const resp = await askChat(midhCookie, {
          mode: "package_linked",
          packageId: midhPkg.id,
          language: "en",
          question: mq.q,
        });
        if (resp.data?.conversationId) cleanupConvIds.push(resp.data.conversationId);
        const ans = String(resp.data?.message?.content || "");
        const cits = (resp.data?.message?.citations || []) as Array<{
          sourceType?: string;
          worksheetName?: string;
          thumbnailUrl?: string;
          pageNumber?: number;
        }>;
        const ok = resp.res.status === 200 && mq.check(ans, cits);
        record(
          mq.label,
          ok,
          `HTTP ${resp.res.status} | cits=${cits.length} | snippet="${ans.replace(/\s+/g, " ").slice(0, 140)}..."`
        );
        await sleep(1800);
      }

      // Check real PDF page 1 image loads for Midh Ranjha user
      const midhDocs = (midhWs.data?.documents || []) as Array<{
        id: string;
        sourceFormat?: string;
        category?: string;
      }>;
      const lopDoc = midhDocs.find((d) => d.category === "construction_drawing");
      if (lopDoc) {
        const imgRes = await api(`/api/documents/${lopDoc.id}/pages/1/image?variant=thumb`, {
          cookie: midhCookie,
        });
        assert(imgRes.res.status === 200, "Midh Ranjha LOP Page 1 preview image", `HTTP ${imgRes.res.status}`);
      }
    }

    // -------------------------------------------------------------------------
    // 11. Existing Production Data Intact
    // -------------------------------------------------------------------------
    const intact = await db.query<{
      pages: string;
      previews: string;
      embeds: string;
      scope: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1) AS pages,
        (SELECT count(*)::text FROM botbuddy_document_pages WHERE document_id = $1 AND thumbnail_storage_key IS NOT NULL) AS previews,
        (SELECT count(*)::text FROM botbuddy_document_embeddings WHERE document_id = $1) AS embeds,
        (SELECT visibility_scope FROM botbuddy_documents WHERE id = $1) AS scope`,
      [EXISTING_UBL_MANUAL_ID]
    );
    const r = intact.rows[0];
    assert(
      r.pages === "264" && r.previews === "264" && Number(r.embeds) >= 295 && r.scope === "library",
      "Existing UBL 264-page manual intact & in library scope",
      JSON.stringify(r)
    );
  } finally {
    console.log("\n--- Cleaning up temporary test artifacts ---");
    for (const cid of cleanupConvIds) {
      await db.query("DELETE FROM botbuddy_conversations WHERE id = $1", [cid]).catch(() => {});
    }
    for (const did of cleanupDocIds) {
      if (adminCookie) {
        await api(`/api/documents/${did}`, { method: "DELETE", cookie: adminCookie }).catch(() => {});
      }
    }
    for (const bid of cleanupBranchIds) {
      await db.query("DELETE FROM botbuddy_branches WHERE id = $1", [bid]).catch(() => {});
    }
    for (const uname of cleanupUsernames) {
      await db.query("DELETE FROM botbuddy_users WHERE LOWER(username) = $1", [uname]).catch(() => {});
    }
    if (adminCookie) {
      await api("/api/auth/logout", { method: "POST", cookie: adminCookie }).catch(() => {});
    }
    if (midhCookie) {
      await api("/api/auth/logout", { method: "POST", cookie: midhCookie }).catch(() => {});
    }
    await db.end();
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== SUMMARY: ${passed}/${results.length} PASSED, ${failed.length} FAILED ===`);
  if (failed.length > 0) {
    console.log("Failed checks:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("E2E test runner crashed:", err);
  process.exit(1);
});
