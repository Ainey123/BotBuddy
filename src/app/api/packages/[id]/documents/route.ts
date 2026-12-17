import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { UUID_REGEX } from "@/lib/access-control";
import { logAuditEvent } from "@/lib/audit";
import { getRequestIp, requireSuperAdmin } from "@/lib/auth";
import { clearRagMemoryCache } from "@/lib/cache";
import { query, withUserTransaction } from "@/lib/db";

const linkDocSchema = z.object({
  documentId: z.string().uuid(),
  docRole: z.enum(["boq", "manual", "lop", "supporting"]),
  replaceDocumentId: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id: packageId } = await context.params;
  if (!UUID_REGEX.test(packageId)) {
    return NextResponse.json({ error: "Invalid package ID." }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = linkDocSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid link payload." },
        { status: 400 }
      );
    }

    const pkgRes = await query<{
      id: string;
      title: string;
      branch_id: string;
      bank_id: string;
    }>(
      "SELECT id, title, branch_id, bank_id FROM botbuddy_document_packages WHERE id = $1 AND user_id = $2",
      [packageId, auth.orgOwnerId]
    );
    if (pkgRes.rows.length === 0) {
      return NextResponse.json({ error: "Package not found." }, { status: 404 });
    }
    const pkg = pkgRes.rows[0];

    const docRes = await query<{ id: string; title: string; edition: string }>(
      "SELECT id, title, edition FROM botbuddy_documents WHERE id = $1 AND user_id = $2",
      [parsed.data.documentId, auth.orgOwnerId]
    );
    if (docRes.rows.length === 0) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    const doc = docRes.rows[0];

    await withUserTransaction(auth.orgOwnerId, async (client) => {
      if (parsed.data.replaceDocumentId) {
        // Unlink previous file from this package & safely mark it archived (never delete!)
        await client.query(
          "DELETE FROM botbuddy_package_documents WHERE package_id = $1 AND document_id = $2 AND doc_role = $3",
          [packageId, parsed.data.replaceDocumentId, parsed.data.docRole]
        );
        await client.query(
          `UPDATE botbuddy_documents
           SET lifecycle_status = 'archived', replaced_by_document_id = $1, updated_at = NOW()
           WHERE id = $2 AND user_id = $3 AND visibility_scope = 'branch'`,
          [doc.id, parsed.data.replaceDocumentId, auth.orgOwnerId]
        );
      }

      if (parsed.data.docRole === "manual") {
        await client.query(
          "UPDATE botbuddy_document_packages SET manual_document_id = $1, updated_at = NOW() WHERE id = $2",
          [doc.id, packageId]
        );
      }

      await client.query(
        `INSERT INTO botbuddy_package_documents (package_id, document_id, doc_role, notes)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (package_id, document_id, doc_role) DO UPDATE SET notes = EXCLUDED.notes`,
        [packageId, doc.id, parsed.data.docRole, parsed.data.notes || null]
      );

      await client.query(
        "UPDATE botbuddy_document_packages SET updated_at = NOW() WHERE id = $1",
        [packageId]
      );
      await client.query("DELETE FROM botbuddy_rag_cache WHERE bank_id = $1", [pkg.bank_id]);
    });

    clearRagMemoryCache();
    await logAuditEvent({
      actor: auth.user,
      branchId: pkg.branch_id,
      action: parsed.data.replaceDocumentId ? "package_replace_doc" : "package_link_doc",
      targetType: "package",
      targetId: packageId,
      summary: parsed.data.replaceDocumentId
        ? `Replaced ${parsed.data.docRole.toUpperCase()} document in package "${pkg.title}" with "${doc.title}" (${doc.edition}).`
        : `Linked ${parsed.data.docRole.toUpperCase()} document "${doc.title}" (${doc.edition}) to package "${pkg.title}".`,
      metadata: {
        documentId: doc.id,
        docRole: parsed.data.docRole,
        replacedDocumentId: parsed.data.replaceDocumentId || null,
      },
      ipAddress: getRequestIp(req),
    });

    return NextResponse.json({ linked: true, packageId, documentId: doc.id });
  } catch (err) {
    console.error("Link package document error:", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Failed to link document to package." }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin(req);
  if (auth.error) return auth.error;
  const { id: packageId } = await context.params;
  if (!UUID_REGEX.test(packageId)) {
    return NextResponse.json({ error: "Invalid package ID." }, { status: 400 });
  }

  const { searchParams } = new URL(req.url);
  const documentId = searchParams.get("documentId") || "";
  const docRole = searchParams.get("docRole") || "";
  if (!UUID_REGEX.test(documentId)) {
    return NextResponse.json({ error: "Invalid document ID." }, { status: 400 });
  }

  const pkgRes = await query<{ id: string; title: string; branch_id: string; bank_id: string }>(
    "SELECT id, title, branch_id, bank_id FROM botbuddy_document_packages WHERE id = $1 AND user_id = $2",
    [packageId, auth.orgOwnerId]
  );
  if (pkgRes.rows.length === 0) {
    return NextResponse.json({ error: "Package not found." }, { status: 404 });
  }
  const pkg = pkgRes.rows[0];

  if (docRole) {
    await query(
      "DELETE FROM botbuddy_package_documents WHERE package_id = $1 AND document_id = $2 AND doc_role = $3",
      [packageId, documentId, docRole]
    );
  } else {
    await query(
      "DELETE FROM botbuddy_package_documents WHERE package_id = $1 AND document_id = $2",
      [packageId, documentId]
    );
  }

  if (docRole === "manual") {
    await query(
      "UPDATE botbuddy_document_packages SET manual_document_id = NULL, updated_at = NOW() WHERE id = $1 AND manual_document_id = $2",
      [packageId, documentId]
    );
  } else {
    await query("UPDATE botbuddy_document_packages SET updated_at = NOW() WHERE id = $1", [
      packageId,
    ]);
  }
  await query("DELETE FROM botbuddy_rag_cache WHERE bank_id = $1", [pkg.bank_id]);
  clearRagMemoryCache();

  await logAuditEvent({
    actor: auth.user,
    branchId: pkg.branch_id,
    action: "package_unlink_doc",
    targetType: "package",
    targetId: packageId,
    summary: `Unlinked document (${docRole || "all roles"}) from package "${pkg.title}".`,
    metadata: { documentId, docRole },
    ipAddress: getRequestIp(req),
  });

  return NextResponse.json({ unlinked: true, packageId, documentId });
}
