-- =============================================================================
-- BotBuddy — Safe Additive Migration 002
-- Updates default embedding model metadata to Google Gemini free-tier
-- `gemini-embedding-001` (1536 dims via Matryoshka outputDimensionality).
-- Preserves all existing documents, pages, chunks, and PDFs.
-- =============================================================================

ALTER TABLE botbuddy_document_embeddings
  ALTER COLUMN model SET DEFAULT 'gemini-embedding-001';

CREATE INDEX IF NOT EXISTS idx_botbuddy_embeddings_model
  ON botbuddy_document_embeddings (model);
