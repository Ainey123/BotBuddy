-- =============================================================================
-- BotBuddy — Safe Additive Migration 003
-- Adds private PDF page preview/thumbnail metadata, visual region crops,
-- persistent query embedding cache, version-invalidated RAG response cache,
-- and optimized covering/composite indexes for fast Neon pgvector retrieval.
-- Preserves 100% of existing documents, PDFs, pages, chunks, and embeddings.
-- =============================================================================

-- 1. Page preview & thumbnail storage metadata on botbuddy_document_pages
ALTER TABLE botbuddy_document_pages
  ADD COLUMN IF NOT EXISTS thumbnail_storage_key TEXT,
  ADD COLUMN IF NOT EXISTS preview_storage_key TEXT,
  ADD COLUMN IF NOT EXISTS image_width INTEGER,
  ADD COLUMN IF NOT EXISTS image_height INTEGER,
  ADD COLUMN IF NOT EXISTS visual_regions JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. Persistent Query Embedding Cache (prevents re-embedding repeated queries)
CREATE TABLE IF NOT EXISTS botbuddy_query_embeddings (
  query_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  query_text TEXT NOT NULL,
  embedding VECTOR(1536) NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (query_hash, model)
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_query_embeddings_last_used
  ON botbuddy_query_embeddings (last_used_at DESC);

-- 3. Version-Invalidated RAG Answer & Retrieval Cache
CREATE TABLE IF NOT EXISTS botbuddy_rag_cache (
  cache_key TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  scope_version TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('en', 'ur')),
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  model TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_rag_cache_user_bank
  ON botbuddy_rag_cache (user_id, bank_id, expires_at);

ALTER TABLE botbuddy_rag_cache ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'botbuddy_rag_cache'
      AND policyname = 'botbuddy_rag_cache_tenant_isolation'
  ) THEN
    CREATE POLICY botbuddy_rag_cache_tenant_isolation ON botbuddy_rag_cache
      FOR ALL
      USING (user_id::text = NULLIF(current_setting('app.current_user_id', true), ''))
      WITH CHECK (user_id::text = NULLIF(current_setting('app.current_user_id', true), ''));
  END IF;
END $$;

-- 4. Performance-optimized composite & covering indexes for Neon PostgreSQL
CREATE INDEX IF NOT EXISTS idx_botbuddy_embeddings_user_bank_model
  ON botbuddy_document_embeddings (user_id, bank_id, model, document_id);

CREATE INDEX IF NOT EXISTS idx_botbuddy_pages_doc_page_cover
  ON botbuddy_document_pages (document_id, page_number)
  INCLUDE (
    page_label,
    section_title,
    extraction_method,
    has_visual_content,
    thumbnail_storage_key,
    preview_storage_key,
    image_width,
    image_height
  );

CREATE INDEX IF NOT EXISTS idx_botbuddy_documents_scope_version
  ON botbuddy_documents (user_id, bank_id, status, updated_at DESC);
