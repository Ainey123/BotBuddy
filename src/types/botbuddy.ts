export type Language = "en" | "ur";

export type DocumentCategory =
  | "architectural_manual"
  | "boq"
  | "technical_spec"
  | "material_spec"
  | "electrical_manual"
  | "furniture_spec"
  | "construction_drawing"
  | "other";

export type DocumentLifecycleStatus = "latest" | "archived" | "draft";

export type ConversationMode =
  | "single_bank"
  | "latest_version"
  | "single_document"
  | "compare_documents"
  | "compare_boq_manual"
  | "compare_banks";

export const DOCUMENT_CATEGORIES: Array<{
  value: DocumentCategory;
  labelEn: string;
  labelUr: string;
  defaultType: string;
}> = [
  {
    value: "architectural_manual",
    labelEn: "Architectural / Branch Design Manual",
    labelUr: "Architectural / Branch Design Manual",
    defaultType: "manual",
  },
  {
    value: "boq",
    labelEn: "BOQ (Bill of Quantities)",
    labelUr: "BOQ (Bill of Quantities)",
    defaultType: "boq",
  },
  {
    value: "technical_spec",
    labelEn: "Technical Specifications",
    labelUr: "Technical Specifications",
    defaultType: "specification",
  },
  {
    value: "material_spec",
    labelEn: "Material Specifications",
    labelUr: "Material Specifications",
    defaultType: "specification",
  },
  {
    value: "electrical_manual",
    labelEn: "Electrical / MEP Manual",
    labelUr: "Electrical / MEP Manual",
    defaultType: "manual",
  },
  {
    value: "furniture_spec",
    labelEn: "Furniture Specifications",
    labelUr: "Furniture Specifications",
    defaultType: "specification",
  },
  {
    value: "construction_drawing",
    labelEn: "Construction Drawings",
    labelUr: "Construction Drawings",
    defaultType: "drawing",
  },
  {
    value: "other",
    labelEn: "Other Bank Document",
    labelUr: "Deegar Bank Document",
    defaultType: "other",
  },
];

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
  documentFamily: string;
  edition: string;
  versionNumber: number;
  editionYear: number | null;
  publicationDate: string | null;
  lifecycleStatus: DocumentLifecycleStatus;
  category: DocumentCategory;
  documentType: string;
  isApproved: boolean;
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
  boqItemCount?: number;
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

export interface BoqItemRecord {
  id?: string;
  documentId?: string;
  documentTitle?: string;
  edition?: string;
  pageNumber: number;
  rowIndex: number;
  sectionHeading: string | null;
  itemNo: string | null;
  description: string;
  unit: string | null;
  quantity: number | null;
  rate: number | null;
  total: number | null;
  rawRow: string;
}

export interface Citation {
  documentId: string;
  documentTitle: string;
  documentFamily?: string | null;
  edition: string;
  versionNumber?: number;
  publicationDate?: string | null;
  lifecycleStatus?: DocumentLifecycleStatus;
  category?: DocumentCategory;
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
  mode: ConversationMode;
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
  versionNumber?: number;
  lifecycleStatus?: DocumentLifecycleStatus;
  category?: DocumentCategory;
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
