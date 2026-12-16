# BotBuddy — Multi-Version Bank Knowledge Assistant

Production-ready Multi-Bank, Multi-Version AI Document Assistant built with **Next.js (TypeScript)**, **Neon PostgreSQL (`pgvector` + hybrid full-text search)**, **Private Vercel Blob Storage**, **Google Gemini Free Tier (`gemini-3.5-flash-lite` + `gemini-embedding-001`)**, **PDF.js**, and **PWA** support.

## Key Capabilities

- **Zero API Spending (Google AI Studio Free Tier):** Powered exclusively by free-tier Gemini models (`gemini-3.5-flash-lite` for grounded RAG chat, Vision/OCR, and Urdu/English audio transcription; `gemini-embedding-001` at 1536 Matryoshka dims for `pgvector` embeddings) plus free native browser `speechSynthesis` for optional spoken answers.
- **Unlimited Bank Manual Versions (Auto-Archiving):** Store unlimited editions per bank (`1st Edition`, `2nd Edition 2025`, `3rd Edition`, etc.) with `document_family`, `version_number`, `publication_date`, and `lifecycle_status` (`latest` | `archived` | `draft`). Uploading a new Latest version automatically archives previous editions without ever overwriting or deleting them. Query Latest Version, a Specific Edition, or Compare Editions with strict version isolation.
- **BOQ & Multi-Category Bank Document Support:** Supports BOQ (Bill of Quantities), Architectural Manuals, Electrical/MEP Manuals, Technical Specs, Material Specs, Furniture Specs, Construction Drawings, and Other Bank Documents. Extracts structured BOQ tables (item number, description, unit, quantity, rate, total) from digital and scanned PDFs, preserves missing values as `null` without inventing numbers, and supports **BOQ vs Manual** comparisons.
- **Urdu & English Voice Input + Optional Spoken Answers:** Built-in microphone recording (`MediaRecorder`) and audio file upload (`.mp3`, `.wav`, `.m4a`, `.webm`, `.ogg`, `.aac`, `.flac` up to 10 MB) transcribed via Gemini Free Tier into editable English or Roman Urdu text for review before sending. Includes a free **Listen** button on chatbot answers via native browser Web Speech API.
- **Real PDF Page Images + Streaming Fast RAG:** Displays compressed WebP thumbnails and HD zoom/region-crop previews of cited PDF pages directly beneath answers, with SSE token streaming, L1+L2 Neon query/RAG caching, and parallel vector + full-text + exact page/section retrieval.
- **Public Read-Only Chatbot + Owner-Only Ingestion:** Employees and visitors open BotBuddy directly with zero login barrier to browse approved manuals/BOQs and ask questions. Permanent document uploads, edition archiving, bank creation, and deletions require `OWNER_INGEST_KEY` (via CLI `npm run ingest`, `x-owner-key` header, or discreet owner unlock cookie in Documents/Settings).

## Setup & Local Development

1. Copy `.env.example` to `.env.local` and configure `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `GEMINI_API_KEY`, `AUTH_SECRET`, `OWNER_INGEST_KEY`, and `BLOB_READ_WRITE_TOKEN`.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run safe additive Neon database migrations:
   ```bash
   npm run db:migrate
   ```
4. Secure Owner-Only CLI Document Ingestion (Manuals, New Editions, or BOQs):
   ```bash
   npm run ingest -- --file "path/to/manual.pdf" --bank "UBL" --family "UBL Branch Design Manual" --edition "3rd Edition 2026" --version 3 --pubDate "2026-01-15" --category "architectural_manual"
   npm run ingest -- --file "path/to/civil-boq.pdf" --bank "UBL" --title "UBL Model Branch Civil BOQ 2026" --edition "BOQ Rev 1" --category "boq"
   ```
5. Run typecheck, lint, production build, and tests:
   ```bash
   npx tsc --noEmit
   npm run lint
   npm run build
   npx tsx scripts/test-v2-features.ts
   ```
