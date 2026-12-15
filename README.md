# BotBuddy — Multi-Bank AI Document Assistant

Production-ready Multi-Bank AI Document Assistant built with **Next.js (TypeScript)**, **Neon PostgreSQL (`pgvector` + hybrid full-text search)**, **Private Vercel Blob Storage**, **Google Gemini Free Tier (`gemini-3.5-flash-lite` + `gemini-embedding-001`)**, **PDF.js**, and **PWA** support.

## Key Capabilities

- **Zero API Spending (Google AI Studio Free Tier):** Powered exclusively by free-tier Gemini models (`gemini-3.5-flash-lite` for grounded RAG chat & Vision/OCR, and `gemini-embedding-001` at 1536 Matryoshka dims for `pgvector` embeddings) with strict allowlist enforcement and graceful `429` rate-limit backoff.
- **Direct Open Workspace & Inline PDF Upload:** Open BotBuddy directly without a login barrier, select or add a bank, upload PDF manuals right inside the chatbot screen or My Documents, and ask questions immediately.
- **Strict Bank-Level Isolation:** Every bank workspace (`UBL`, `Bank Alfalah`, `HBL`, `Meezan Bank`, `MCB`, or any custom bank) maintains its own isolated knowledge base and vector scope. Cross-bank comparison only runs when explicitly selected by the user and labels every citation by bank.
- **English & Natural Roman Urdu:** Persisted language switcher supporting professional English and natural Roman Urdu (Latin script only — never Arabic Urdu script or Hindi) while preserving technical terminology (`AutoCAD`, `HVAC`, `MEP`, dimensions, material specs).
- **Large PDF Pipeline + Gemini Vision OCR + Safe Re-Indexing:** Direct multipart uploads (up to 260 MB) to private Vercel Blob storage, SHA-256 duplicate detection, layout-preserving text extraction, automatic detection of scanned sheets, visual boards, and garbled CAD font CMaps (e.g., Material Boards), Gemini Vision OCR, on-demand visual page inspection, and safe embedding re-indexing (`POST /api/documents/[id]/reindex` & `npm run db:reindex`) without touching uploaded PDFs or extracted text.
- **Hybrid RAG & Clickable Page Citations:** Combines Neon `pgvector` cosine similarity, PostgreSQL `tsvector` GIN full-text search, and direct page/section/sheet-code targeting via Reciprocal Rank Fusion. Every citation opens the built-in responsive PDF viewer directly at the cited page.

## Setup & Local Development

1. Copy `.env.example` to `.env.local` and configure `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `GEMINI_API_KEY`, `AUTH_SECRET`, and `BLOB_READ_WRITE_TOKEN`.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run safe additive Neon database migrations:
   ```bash
   npm run db:migrate
   ```
4. If migrating existing documents to a new embedding model, safely re-index embeddings without losing PDFs or extracted text:
   ```bash
   npm run db:reindex
   ```
5. Run linting, production build, and end-to-end verification:
   ```bash
   npm run lint
   npm run build
   npm run test:rag
   ```
