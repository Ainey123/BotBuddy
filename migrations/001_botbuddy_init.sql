-- =============================================================================
-- BotBuddy — Safe Additive Migration 001
-- Preserves all existing tables/data. Uses strictly namespaced botbuddy_* tables.
-- Target: Neon PostgreSQL with pgvector, pgcrypto, pg_trgm
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Users
CREATE TABLE IF NOT EXISTS botbuddy_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  preferred_language TEXT NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'ur')),
  preferred_theme TEXT NOT NULL DEFAULT 'dark' CHECK (preferred_theme IN ('light', 'dark', 'system')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_users_email_lower
  ON botbuddy_users (LOWER(email));

-- 2. Banks (strict per-user, per-bank isolated workspaces)
CREATE TABLE IF NOT EXISTS botbuddy_banks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  short_code TEXT,
  logo_url TEXT,
  description TEXT,
  accent_color TEXT NOT NULL DEFAULT '#0f766e',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_botbuddy_banks_user_name UNIQUE (user_id, name)
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_banks_user_id
  ON botbuddy_banks (user_id);

-- 3. Documents
CREATE TABLE IF NOT EXISTS botbuddy_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  edition TEXT NOT NULL DEFAULT 'Standard Edition',
  edition_year INTEGER,
  file_hash TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  storage_key TEXT,
  storage_provider TEXT NOT NULL DEFAULT 'vercel_blob',
  page_count INTEGER NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  processed_pages INTEGER NOT NULL DEFAULT 0 CHECK (processed_pages >= 0),
  ocr_pages_count INTEGER NOT NULL DEFAULT 0 CHECK (ocr_pages_count >= 0),
  visual_pages_count INTEGER NOT NULL DEFAULT 0 CHECK (visual_pages_count >= 0),
  chunk_count INTEGER NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('uploading', 'queued', 'processing', 'ready', 'failed')),
  error_message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_documents_user_bank
  ON botbuddy_documents (user_id, bank_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_botbuddy_documents_hash
  ON botbuddy_documents (user_id, bank_id, file_hash);

CREATE INDEX IF NOT EXISTS idx_botbuddy_documents_status
  ON botbuddy_documents (user_id, status);

-- 4. Document Pages (preserves page numbers, sheet codes, section headings, OCR & Vision output)
CREATE TABLE IF NOT EXISTS botbuddy_document_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  page_label TEXT,
  section_title TEXT,
  extracted_text TEXT NOT NULL DEFAULT '',
  ocr_text TEXT NOT NULL DEFAULT '',
  vision_summary TEXT NOT NULL DEFAULT '',
  extraction_method TEXT NOT NULL DEFAULT 'text' CHECK (extraction_method IN ('text', 'ocr', 'vision', 'hybrid')),
  has_visual_content BOOLEAN NOT NULL DEFAULT FALSE,
  is_scanned BOOLEAN NOT NULL DEFAULT FALSE,
  has_garbled_text BOOLEAN NOT NULL DEFAULT FALSE,
  char_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_botbuddy_document_pages_doc_page UNIQUE (document_id, page_number)
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_pages_user_bank_doc
  ON botbuddy_document_pages (user_id, bank_id, document_id, page_number);

CREATE INDEX IF NOT EXISTS idx_botbuddy_pages_section
  ON botbuddy_document_pages (document_id, section_title);

-- 5. Document Chunks (hybrid full-text tsvector + section/page metadata)
CREATE TABLE IF NOT EXISTS botbuddy_document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  section_title TEXT,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', COALESCE(section_title, '') || ' ' || COALESCE(content, ''))
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_chunks_user_bank_doc
  ON botbuddy_document_chunks (user_id, bank_id, document_id, page_number);

CREATE INDEX IF NOT EXISTS idx_botbuddy_chunks_hash
  ON botbuddy_document_chunks (user_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_botbuddy_chunks_search_gin
  ON botbuddy_document_chunks USING GIN (search_vector);

-- 6. Document Embeddings (pgvector 1536 dims with HNSW cosine index)
CREATE TABLE IF NOT EXISTS botbuddy_document_embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  chunk_id UUID NOT NULL UNIQUE REFERENCES botbuddy_document_chunks(id) ON DELETE CASCADE,
  model TEXT NOT NULL DEFAULT 'text-embedding-3-small',
  embedding VECTOR(1536) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_embeddings_user_bank
  ON botbuddy_document_embeddings (user_id, bank_id, document_id);

CREATE INDEX IF NOT EXISTS idx_botbuddy_embeddings_hnsw_cosine
  ON botbuddy_document_embeddings USING hnsw (embedding vector_cosine_ops);

-- 7. Conversations
CREATE TABLE IF NOT EXISTS botbuddy_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  compare_bank_id UUID REFERENCES botbuddy_banks(id) ON DELETE SET NULL,
  document_id UUID REFERENCES botbuddy_documents(id) ON DELETE SET NULL,
  compare_document_id UUID REFERENCES botbuddy_documents(id) ON DELETE SET NULL,
  mode TEXT NOT NULL DEFAULT 'single_bank' CHECK (mode IN ('single_bank', 'single_document', 'compare_documents', 'compare_banks')),
  title TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ur')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_conversations_user_updated
  ON botbuddy_conversations (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_botbuddy_conversations_bank
  ON botbuddy_conversations (user_id, bank_id);

-- 8. Messages
CREATE TABLE IF NOT EXISTS botbuddy_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES botbuddy_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ur')),
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_messages_conv_created
  ON botbuddy_messages (conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_botbuddy_messages_user
  ON botbuddy_messages (user_id);

-- 9. Document Processing Jobs
CREATE TABLE IF NOT EXISTS botbuddy_document_processing_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES botbuddy_users(id) ON DELETE CASCADE,
  bank_id UUID NOT NULL REFERENCES botbuddy_banks(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES botbuddy_documents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  total_pages INTEGER NOT NULL DEFAULT 0,
  processed_pages INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_botbuddy_jobs_document
  ON botbuddy_document_processing_jobs (document_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_botbuddy_jobs_user
  ON botbuddy_document_processing_jobs (user_id, status);

-- Row Level Security policies for multi-tenant defense-in-depth
ALTER TABLE botbuddy_banks ENABLE ROW LEVEL SECURITY;
ALTER TABLE botbuddy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE botbuddy_document_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE botbuddy_document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE botbuddy_document_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE botbuddy_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE botbuddy_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE botbuddy_document_processing_jobs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'botbuddy_banks',
    'botbuddy_documents',
    'botbuddy_document_pages',
    'botbuddy_document_chunks',
    'botbuddy_document_embeddings',
    'botbuddy_conversations',
    'botbuddy_messages',
    'botbuddy_document_processing_jobs'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = tbl || '_tenant_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON %I FOR ALL USING (user_id::text = NULLIF(current_setting(''app.current_user_id'', true), '''')) WITH CHECK (user_id::text = NULLIF(current_setting(''app.current_user_id'', true), ''''))',
        tbl || '_tenant_isolation',
        tbl
      );
    END IF;
  END LOOP;
END $$;
