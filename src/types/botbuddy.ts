export type Language = "en" | "ur";

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  preferredLanguage: Language;
  preferredTheme: "light" | "dark" | "system";
  createdAt: string;
}

export interface BankRecord {
  id: string;
  userId: string;
  name: string;
  shortCode: string | null;
  logoUrl: string | null;
  description: string | null;
  accentColor: string;
  documentCount?: number;
  readyDocumentCount?: number;
  totalPages?: number;
  createdAt: string;
  updatedAt: string;
}

export type DocumentStatus =
  | "uploading"
  | "queued"
  | "processing"
  | "ready"
  | "failed";

export interface DocumentRecord {
  id: string;
  userId: string;
  bankId: string;
  bankName?: string;
  title: string;
  originalFilename: string;
  edition: string;
  editionYear: number | null;
  fileHash: string;
  fileSizeBytes: number;
  mimeType: string;
  storageKey: string | null;
  storageProvider: string;
  pageCount: number;
  processedPages: number;
  ocrPagesCount: number;
  visualPagesCount: number;
  chunkCount: number;
  status: DocumentStatus;
  errorMessage: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface VisualRegion {
  label: string;
  /** Percentage coordinates (0-100) relative to full page image */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Citation {
  documentId: string;
  documentTitle: string;
  edition: string;
  bankId: string;
  bankName: string;
  pageNumber: number;
  sectionTitle: string | null;
  pageLabel: string | null;
  extractionMethod: "text" | "ocr" | "vision" | "hybrid";
  hasVisualContent: boolean;
  excerpt: string;
  score: number;
  thumbnailUrl?: string | null;
  previewUrl?: string | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
  visualRegions?: VisualRegion[];
}

export interface ConversationRecord {
  id: string;
  userId: string;
  bankId: string | null;
  bankName?: string | null;
  compareBankId: string | null;
  compareBankName?: string | null;
  documentId: string | null;
  documentTitle?: string | null;
  compareDocumentId: string | null;
  compareDocumentTitle?: string | null;
  mode: "single_bank" | "single_document" | "compare_documents" | "compare_banks";
  title: string;
  language: Language;
  messageCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  content: string;
  language: Language;
  citations: Citation[];
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface PageSearchResult {
  documentId: string;
  documentTitle: string;
  edition: string;
  bankId: string;
  bankName: string;
  pageNumber: number;
  sectionTitle: string | null;
  pageLabel: string | null;
  hasVisualContent: boolean;
  extractionMethod: string;
  snippet: string;
  score: number;
}
