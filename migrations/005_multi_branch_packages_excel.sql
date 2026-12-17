-- =============================================================================
-- BotBuddy — Safe Additive Migration 005
-- Multi-Branch RBAC Authentication, Super Admin, Server-Side Revocable Sessions,
-- Linked Document Packages (BOQ + Manual Edition + LOP Diagram),
-- Native Excel (.xls/.xlsx) Worksheet & BOQ Preservation, and Audit Logs.
--
-- 100% additive & backward-compatible. Preserves ALL existing banks, documents,
-- PDFs, pages, previews, extracted/OCR text, chunks, embeddings, BOQ items,
-- and conversations. Existing documents remain in 'library' scope (branch_id NULL)
-- and are NOT exposed to any branch until explicitly linked by Super Admin.
-- =============================================================================

-- 1. Branches
CREATE TABLE IF NOT EXISTS botbuddy_branches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  branch_code TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  cluster TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_botbuddy_branches_user_bank_code UNIQUE (user_id, bank_id, branch_code)
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_branches_user_bank
  ON botbuddy_branches (user_id, bank_id, status);

CREATE INDEX IF NOT EXISTS idx_botbuddy_branches_code_lower
  ON botbuddy_branches (LOWER(branch_code));

-- 2. Extend Users with RBAC roles, username, branch assignment, status & last login
ALTER TABLE botbuddy_users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'branch_user',
  ADD COLUMN IF NOT EXISTS username TEXT,
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES botbuddy_branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_users_role'
  ) THEN
    ALTER TABLE botbuddy_users
      ADD CONSTRAINT chk_botbuddy_users_role
      CHECK (role IN ('super_admin', 'branch_user'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_botbuddy_users_username_lower
  ON botbuddy_users (LOWER(username))
  WHERE username IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_botbuddy_users_branch
  ON botbuddy_users (branch_id, role, is_active);

-- Safely promote existing primary workspace owner row to super_admin (preserves UUID & all FKs)
UPDATE botbuddy_users
SET role = 'super_admin',
    username = COALESCE(username, 'superadmin'),
    full_name = CASE WHEN full_name = 'BotBuddy Workspace' THEN 'Super Admin' ELSE full_name END,
    is_active = TRUE
WHERE email = 'workspace@botbuddy.local';

-- 3. Server-Side Revocable Sessions
CREATE TABLE IF NOT EXISTS botbuddy_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'branch_user')),
  branch_id UUID REFERENCES botbuddy_branches(id) ON DELETE SET NULL,
  ip_address TEXT,
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_sessions_user_active
  ON botbuddy_sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_botbuddy_sessions_branch_active
  ON botbuddy_sessions (branch_id)
  WHERE revoked_at IS NULL;

-- 4. Extend Documents for Branch Ownership, Visibility Scope, Excel Formats & Replacement Chain
ALTER TABLE botbuddy_documents
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES botbuddy_branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS visibility_scope TEXT NOT NULL DEFAULT 'library',
  ADD COLUMN IF NOT EXISTS source_format TEXT NOT NULL DEFAULT 'pdf',
  ADD COLUMN IF NOT EXISTS replaced_by_document_id UUID REFERENCES botbuddy_documents(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_documents_visibility_scope'
  ) THEN
    ALTER TABLE botbuddy_documents
      ADD CONSTRAINT chk_botbuddy_documents_visibility_scope
      CHECK (visibility_scope IN ('library', 'branch'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_documents_source_format'
  ) THEN
    ALTER TABLE botbuddy_documents
      ADD CONSTRAINT chk_botbuddy_documents_source_format
      CHECK (source_format IN ('pdf', 'xls', 'xlsx'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_botbuddy_documents_branch
  ON botbuddy_documents (branch_id, visibility_scope, category, lifecycle_status);

-- Ensure existing documents remain safely in 'library' scope (not exposed to branches until assigned)
UPDATE botbuddy_documents
SET visibility_scope = 'library'
WHERE branch_id IS NULL AND visibility_scope IS DISTINCT FROM 'library';

-- 5. Explicit Branch-Specific Document Assignments
CREATE TABLE IF NOT EXISTS botbuddy_branch_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES botbuddy_branches(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  assigned_by UUID REFERENCES botbuddy_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_botbuddy_branch_documents UNIQUE (branch_id, document_id)
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_branch_documents_branch
  ON botbuddy_branch_documents (branch_id, document_id);

CREATE INDEX IF NOT EXISTS idx_botbuddy_branch_documents_doc
  ON botbuddy_branch_documents (document_id);

-- 6. Linked Document Packages (BOQ + Manual Edition + LOP Diagram)
CREATE TABLE IF NOT EXISTS botbuddy_document_packages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES botbuddy_branches(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  project_ref TEXT NOT NULL DEFAULT '',
  manual_document_id UUID REFERENCES botbuddy_documents(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'draft')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_packages_branch_status
  ON botbuddy_document_packages (branch_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_botbuddy_packages_user_bank
  ON botbuddy_document_packages (user_id, bank_id, status);

-- 7. Package-Document Links (supports multiple BOQs, multiple LOPs, manuals & supporting docs)
CREATE TABLE IF NOT EXISTS botbuddy_package_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id UUID NOT NULL REFERENCES botbuddy_document_packages(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  doc_role TEXT NOT NULL CHECK (doc_role IN ('boq', 'manual', 'lop', 'supporting')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_botbuddy_package_documents UNIQUE (package_id, document_id, doc_role)
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_package_docs_pkg
  ON botbuddy_package_documents (package_id, doc_role, sort_order);

CREATE INDEX IF NOT EXISTS idx_botbuddy_package_docs_doc
  ON botbuddy_package_documents (document_id);

-- 8. Native Excel Workbook Worksheets
CREATE TABLE IF NOT EXISTS botbuddy_document_worksheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  sheet_index INTEGER NOT NULL CHECK (sheet_index >= 1),
  sheet_name TEXT NOT NULL,
  sheet_type TEXT NOT NULL DEFAULT 'boq' CHECK (sheet_type IN ('summary', 'boq', 'osi', 'approval', 'other')),
  row_count INTEGER NOT NULL DEFAULT 0,
  col_count INTEGER NOT NULL DEFAULT 0,
  has_embedded_images BOOLEAN NOT NULL DEFAULT FALSE,
  ocr_notes TEXT,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  raw_markdown TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_botbuddy_document_worksheets UNIQUE (document_id, sheet_index)
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_worksheets_doc
  ON botbuddy_document_worksheets (document_id, sheet_index);

-- 9. Extend Pages, Chunks & BOQ Items to distinguish PDF pages vs Excel worksheets
ALTER TABLE botbuddy_document_pages
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'pdf_page',
  ADD COLUMN IF NOT EXISTS worksheet_name TEXT;

ALTER TABLE botbuddy_document_chunks
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'pdf_page',
  ADD COLUMN IF NOT EXISTS worksheet_name TEXT;

ALTER TABLE botbuddy_boq_items
  ADD COLUMN IF NOT EXISTS worksheet_name TEXT,
  ADD COLUMN IF NOT EXISTS sheet_index INTEGER,
  ADD COLUMN IF NOT EXISTS row_type TEXT NOT NULL DEFAULT 'item',
  ADD COLUMN IF NOT EXISTS source_row_number INTEGER,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_pages_source_type'
  ) THEN
    ALTER TABLE botbuddy_document_pages
      ADD CONSTRAINT chk_botbuddy_pages_source_type
      CHECK (source_type IN ('pdf_page', 'excel_sheet'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_chunks_source_type'
  ) THEN
    ALTER TABLE botbuddy_document_chunks
      ADD CONSTRAINT chk_botbuddy_chunks_source_type
      CHECK (source_type IN ('pdf_page', 'excel_sheet'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_boq_row_type'
  ) THEN
    ALTER TABLE botbuddy_boq_items
      ADD CONSTRAINT chk_botbuddy_boq_row_type
      CHECK (row_type IN ('item', 'section_total', 'grand_total', 'note', 'osi'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_botbuddy_boq_items_doc_sheet
  ON botbuddy_boq_items (document_id, sheet_index, row_index);

-- 10. Extend Conversations with Branch & Package isolation + 'package_linked' mode
ALTER TABLE botbuddy_conversations
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES botbuddy_branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS package_id UUID REFERENCES botbuddy_document_packages(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_botbuddy_conversations_branch
  ON botbuddy_conversations (branch_id, updated_at DESC);

ALTER TABLE botbuddy_conversations
  DROP CONSTRAINT IF EXISTS botbuddy_conversations_mode_check;

ALTER TABLE botbuddy_conversations
  ADD CONSTRAINT botbuddy_conversations_mode_check
  CHECK (mode IN (
    'package_linked',
    'single_bank',
    'latest_version',
    'single_document',
    'compare_documents',
    'compare_boq_manual',
    'compare_banks'
  ));

-- 11. Admin Activity & Usage Audit Logs (never stores passwords, keys, or secrets)
CREATE TABLE IF NOT EXISTS botbuddy_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES botbuddy_users(id) ON DELETE SET NULL,
  actor_username TEXT,
  actor_role TEXT,
  branch_id UUID REFERENCES botbuddy_branches(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_audit_logs_created
  ON botbuddy_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_botbuddy_audit_logs_branch_action
  ON botbuddy_audit_logs (branch_id, action, created_at DESC);
