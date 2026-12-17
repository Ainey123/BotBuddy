export type Language = "en" | "ur";

export type UserRole = "super_admin" | "branch_user";

export type BranchStatus = "active" | "inactive";

export type PackageStatus = "active" | "archived" | "draft";

export type PackageDocRole = "boq" | "manual" | "lop" | "supporting";

export type DocumentSourceFormat = "pdf" | "xls" | "xlsx";

export type DocumentSourceType = "pdf_page" | "excel_sheet";

export type DocumentVisibilityScope = "library" | "branch";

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
  | "package_linked"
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
    value: "construction_drawing",
    labelEn: "LOP / Working Drawings",
    labelUr: "LOP / Working Drawings",
    defaultType: "drawing",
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
    value: "other",
    labelEn: "Other Bank Document",
    labelUr: "Deegar Bank Document",
    defaultType: "other",
  },
];

export interface UserProfile {
  id: string;
  email: string;
  username: string | null;
  fullName: string;
  role: UserRole;
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  bankId: string | null;
  bankName: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  preferredLanguage: Language;
  preferredTheme: "light" | "dark" | "system";
  createdAt: string;
}

export interface BranchRecord {
  id: string;
  bankId: string;
  bankName: string;
  name: string;
  branchCode: string;
  location: string;
  cluster: string;
  status: BranchStatus;
  primaryUsername?: string | null;
  userCount: number;
  documentCount: number;
  packageCount: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BranchUserRecord {
  id: string;
  email: string;
  username: string | null;
  fullName: string;
  role: UserRole;
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  bankName: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface PackageDocumentLink {
  linkId: string;
  packageId: string;
  documentId: string;
  docRole: PackageDocRole;
  sortOrder: number;
  notes: string | null;
  document: DocumentRecord;
}

export interface DocumentPackageRecord {
  id: string;
  bankId: string;
  bankName: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  title: string;
  description: string;
  projectRef: string;
  manualDocumentId: string | null;
  manualDocumentTitle?: string | null;
  manualDocumentEdition?: string | null;
  manualDocumentVersion?: number | null;
  status: PackageStatus;
  boqCount: number;
  lopCount: number;
  supportingCount: number;
  documents?: PackageDocumentLink[];
  createdAt: string;
  updatedAt: string;
}

export interface WorksheetRecord {
  id: string;
  documentId: string;
  sheetIndex: number;
  sheetName: string;
  sheetType: "summary" | "boq" | "osi" | "approval" | "other";
  rowCount: number;
  colCount: number;
  hasEmbeddedImages: boolean;
  ocrNotes: string | null;
  summaryJson: Record<string, unknown>;
  rawMarkdown?: string;
}

export interface AuditLogRecord {
  id: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorRole: string | null;
  branchId: string | null;
  branchName?: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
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
  branchId?: string | null;
  branchName?: string | null;
  branchCode?: string | null;
  visibilityScope?: DocumentVisibilityScope;
  sourceFormat?: DocumentSourceFormat;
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
  worksheetCount?: number;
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
  worksheetName?: string | null;
  sheetIndex?: number | null;
  rowType?: "item" | "section_total" | "grand_total" | "note" | "osi";
  sourceRowNumber?: number | null;
  sectionHeading: string | null;
  itemNo: string | null;
  description: string;
  unit: string | null;
  quantity: number | null;
  rate: number | null;
  total: number | null;
  rawRow: string;
  metadata?: Record<string, unknown>;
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
  sourceFormat?: DocumentSourceFormat;
  sourceType?: DocumentSourceType;
  worksheetName?: string | null;
  docRole?: PackageDocRole | null;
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
  username?: string | null;
  userFullName?: string | null;
  branchId?: string | null;
  branchName?: string | null;
  branchCode?: string | null;
  packageId?: string | null;
  packageTitle?: string | null;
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
  sourceFormat?: DocumentSourceFormat;
  sourceType?: DocumentSourceType;
  worksheetName?: string | null;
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
