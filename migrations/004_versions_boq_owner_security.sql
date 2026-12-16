-- =============================================================================
-- BotBuddy — Safe Additive Migration 004
-- Adds:
--   1) Multi-version manual metadata (document_family, version_number,
--      publication_date, lifecycle_status: latest | archived | draft)
--   2) BOQ & bank document categories / types + approval status
--   3) Structured BOQ table storage (botbuddy_boq_items) for accurate
--      quantities, units, rates, totals, and BOQ-vs-Manual comparisons
--
-- Preserves 100% of existing banks, documents, PDFs, pages, previews,
-- extracted/OCR text, chunks, embeddings, and chat history.
-- =============================================================================

-- 1. Extend botbuddy_documents with version & category metadata
ALTER TABLE botbuddy_documents
  ADD COLUMN IF NOT EXISTS document_family TEXT,
  ADD COLUMN IF NOT EXISTS version_number INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS publication_date DATE,
  ADD COLUMN IF NOT EXISTS lifecycle_status TEXT NOT NULL DEFAULT 'latest',
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'architectural_manual',
  ADD COLUMN IF NOT EXISTS document_type TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS is_approved BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_documents_lifecycle_status'
  ) THEN
    ALTER TABLE botbuddy_documents
      ADD CONSTRAINT chk_botbuddy_documents_lifecycle_status
      CHECK (lifecycle_status IN ('latest', 'archived', 'draft'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_botbuddy_documents_category'
  ) THEN
    ALTER TABLE botbuddy_documents
      ADD CONSTRAINT chk_botbuddy_documents_category
      CHECK (category IN (
        'architectural_manual',
        'boq',
        'technical_spec',
        'material_spec',
        'electrical_manual',
        'furniture_spec',
        'construction_drawing',
        'other'
      ));
  END IF;
END $$;

-- Backfill sensible family/version/publication metadata on existing documents without overwriting user edits
UPDATE botbuddy_documents
SET
  document_family = COALESCE(
    document_family,
    CASE
      WHEN title ILIKE '%UBL%BRANCH%DESIGN%MANUAL%' THEN 'UBL Branch Design Manual'
      ELSE title
    END
  ),
  version_number = CASE
    WHEN edition ILIKE '%third%' OR edition ILIKE '%3rd%' THEN 3
    WHEN edition ILIKE '%second%' OR edition ILIKE '%2nd%' THEN 2
    ELSE version_number
  END,
  publication_date = COALESCE(
    publication_date,
    CASE
      WHEN edition_year IS NOT NULL THEN make_date(edition_year, 1, 1)
      ELSE NULL
    END
  )
WHERE document_family IS NULL;

-- Set exact March 2025 publication date on the existing UBL Second Edition 2025 manual
UPDATE botbuddy_documents
SET publication_date = DATE '2025-03-01',
    version_number = 2,
    lifecycle_status = 'latest',
    category = 'architectural_manual',
    document_type = 'manual',
    is_approved = TRUE
WHERE title ILIKE '%UBL%BRANCH%DESIGN%MANUAL%SECOND%EDITION%2025%'
  AND publication_date IS DISTINCT FROM DATE '2025-03-01';

CREATE INDEX IF NOT EXISTS idx_botbuddy_documents_bank_family_ver
  ON botbuddy_documents (user_id, bank_id, document_family, version_number DESC);

CREATE INDEX IF NOT EXISTS idx_botbuddy_documents_bank_category_lifecycle
  ON botbuddy_documents (user_id, bank_id, category, lifecycle_status, is_approved);

-- 2. Structured BOQ Table Items (preserves item_no, description, unit, quantity, rate, total)
CREATE TABLE IF NOT EXISTS botbuddy_boq_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  row_index INTEGER NOT NULL DEFAULT 0,
  section_heading TEXT,
  item_no TEXT,
  description TEXT NOT NULL,
  unit TEXT,
  quantity NUMERIC(18, 4),
  rate NUMERIC(18, 4),
  total NUMERIC(18, 4),
  raw_row TEXT NOT NULL DEFAULT '',
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector(
      'english',
      COALESCE(section_heading, '') || ' ' ||
      COALESCE(item_no, '') || ' ' ||
      COALESCE(description, '') || ' ' ||
      COALESCE(unit, '')
    )
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_boq_items_user_bank_doc
  ON botbuddy_boq_items (user_id, bank_id, document_id, page_number);

CREATE INDEX IF NOT EXISTS idx_botbuddy_boq_items_search_gin
  ON botbuddy_boq_items USING GIN (search_vector);

ALTER TABLE botbuddy_boq_items ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'botbuddy_boq_items'
      AND policyname = 'botbuddy_boq_items_tenant_isolation'
  ) THEN
    CREATE POLICY botbuddy_boq_items_tenant_isolation ON botbuddy_boq_items
      FOR ALL
      USING (user_id::text = NULLIF(current_setting('app.current_user_id', true), ''))
      WITH CHECK (user_id::text = NULLIF(current_setting('app.current_user_id', true), ''));
  END IF;
END $$;

-- 3. Extend botbuddy_conversations mode check to support latest-version & BOQ-vs-Manual modes
ALTER TABLE botbuddy_conversations
  DROP CONSTRAINT IF EXISTS botbuddy_conversations_mode_check;

ALTER TABLE botbuddy_conversations
  ADD CONSTRAINT botbuddy_conversations_mode_check
  CHECK (mode IN (
    'single_bank',
    'latest_version',
    'single_document',
    'compare_documents',
    'compare_boq_manual',
    'compare_banks'
  ));
