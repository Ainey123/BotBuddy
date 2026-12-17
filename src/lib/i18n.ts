import type { Language } from "@/types/botbuddy";

export interface UiCopy {
  appName: string;
  tagline: string;
  nav: {
    admin: string;
    packages: string;
    dashboard: string;
    banks: string;
    documents: string;
    assistant: string;
    history: string;
    settings: string;
  };
  auth: {
    signIn: string;
    signUp: string;
    signOut: string;
    email: string;
    password: string;
    fullName: string;
    welcomeBack: string;
    createAccount: string;
    subtitle: string;
    switchToSignUp: string;
    switchToSignIn: string;
    signingIn: string;
    creatingAccount: string;
  };
  dashboard: {
    title: string;
    subtitle: string;
    totalBanks: string;
    totalDocuments: string;
    indexedPages: string;
    conversations: string;
    quickActions: string;
    addBank: string;
    uploadPdf: string;
    startChat: string;
    compareManuals: string;
    recentDocuments: string;
    noBanksYet: string;
    noDocsYet: string;
  };
  banks: {
    title: string;
    subtitle: string;
    addNew: string;
    quickPresets: string;
    bankName: string;
    shortCode: string;
    description: string;
    accentColor: string;
    saveBank: string;
    deleteBank: string;
    deleteConfirm: string;
    documentsLabel: string;
    pagesLabel: string;
    isolatedNote: string;
    openAssistant: string;
    uploadForBank: string;
    viewDocuments: string;
    readOnlyNote: string;
  };
  documents: {
    title: string;
    subtitle: string;
    uploadTitle: string;
    selectBank: string;
    documentTitle: string;
    documentFamily: string;
    documentFamilyPlaceholder: string;
    categoryLabel: string;
    editionLabel: string;
    editionPlaceholder: string;
    versionNumber: string;
    publicationDate: string;
    editionYear: string;
    lifecycleLabel: string;
    statusLatest: string;
    statusArchived: string;
    statusDraft: string;
    markAsLatest: string;
    archiveEdition: string;
    newVersionHint: string;
    choosePdf: string;
    dragDropHint: string;
    uploadAndIndex: string;
    replaceFile: string;
    deleteDoc: string;
    deleteConfirm: string;
    searchPlaceholder: string;
    allBanks: string;
    allCategories: string;
    allVersions: string;
    statusReady: string;
    statusProcessing: string;
    statusFailed: string;
    statusQueued: string;
    pagesCount: string;
    chunksCount: string;
    visionOcrCount: string;
    boqItemsCount: string;
    openViewer: string;
    searchInside: string;
    reprocessDoc: string;
    visionBoost: string;
    duplicateDetected: string;
    readOnlyLibraryTitle: string;
    readOnlyLibraryDesc: string;
    ownerAccessToggle: string;
    ownerKeyPlaceholder: string;
    unlockOwnerBtn: string;
    lockOwnerBtn: string;
    ownerActiveBadge: string;
    tabMultiPdf: string;
    tabMultiBoq: string;
    dropMultipleHint: string;
    dropMultipleBoqHint: string;
    chooseMultiplePdfs: string;
    chooseMultipleBoqs: string;
    pendingQueueTitle: string;
    startBatchUpload: string;
    retryFailed: string;
    clearFinished: string;
    removeFromQueue: string;
    filterTablePlaceholder: string;
    viewDetails: string;
    deletePdf: string;
    deleteWarningActive: string;
    colDocumentName: string;
    colBank: string;
    colDocType: string;
    colEditionVersion: string;
    colUploadDate: string;
    colStatus: string;
    colFileSize: string;
    colActions: string;
  };
  assistant: {
    title: string;
    selectBank: string;
    selectDocument: string;
    allBankDocuments: string;
    modePackageLinked: string;
    modeLatestVersion: string;
    modeSingleBank: string;
    modeSingleDoc: string;
    modeCompareDocs: string;
    modeCompareBoqManual: string;
    modeCompareBanks: string;
    selectPackage: string;
    branchLockedBadge: string;
    openSheet: string;
    compareBankLabel: string;
    compareDocLabel: string;
    boqDocLabel: string;
    manualDocLabel: string;
    categoryAll: string;
    categoryManuals: string;
    categoryBoqs: string;
    categorySpecs: string;
    newChat: string;
    clearChat: string;
    inputPlaceholder: string;
    send: string;
    thinking: string;
    sources: string;
    openPage: string;
    inspectVisual: string;
    copyAnswer: string;
    copied: string;
    regenerate: string;
    listenAnswer: string;
    stopListening: string;
    recordVoice: string;
    stopRecording: string;
    uploadAudio: string;
    transcribingVoice: string;
    reviewTranscriptBanner: string;
    suggestedTitle: string;
    emptyStateTitle: string;
    emptyStateSubtitle: string;
    isolatedBadge: string;
    crossBankBadge: string;
    uploadQuickBtn: string;
    suggestedQuestions: string[];
  };
  history: {
    title: string;
    subtitle: string;
    noHistory: string;
    openChat: string;
    deleteChat: string;
    messagesLabel: string;
  };
  settings: {
    title: string;
    subtitle: string;
    languageLabel: string;
    languageHelp: string;
    themeLabel: string;
    themeLight: string;
    themeDark: string;
    themeSystem: string;
    accountLabel: string;
    pwaLabel: string;
    pwaInstallBtn: string;
    pwaInstalled: string;
    savePreferences: string;
    saved: string;
  };
  viewer: {
    title: string;
    pageOf: string;
    prev: string;
    next: string;
    zoomIn: string;
    zoomOut: string;
    jumpToPage: string;
    inspectWithVision: string;
    inspectingVision: string;
    visionSummary: string;
    extractedText: string;
    close: string;
    downloadPdf: string;
  };
}

export const UI_COPY: Record<Language, UiCopy> = {
  en: {
    appName: "BOTBUDDY",
    tagline: "Multi-Bank AI Document Assistant",
    nav: {
      admin: "Admin Dashboard",
      packages: "Packages",
      dashboard: "Dashboard",
      banks: "My Banks",
      documents: "My Documents",
      assistant: "AI Assistant",
      history: "Chat History",
      settings: "Settings",
    },
    auth: {
      signIn: "Sign In",
      signUp: "Create Account",
      signOut: "Sign Out",
      email: "Work Email",
      password: "Password",
      fullName: "Full Name",
      welcomeBack: "Sign in to BotBuddy",
      createAccount: "Create your BotBuddy workspace",
      subtitle: "Isolated multi-bank PDF knowledge bases with verified citations and Vision OCR.",
      switchToSignUp: "New to BotBuddy? Create an account",
      switchToSignIn: "Already have an account? Sign in",
      signingIn: "Signing in...",
      creatingAccount: "Creating workspace...",
    },
    dashboard: {
      title: "Enterprise Knowledge Overview",
      subtitle: "Manage isolated bank manuals, architectural drawings, and verified AI Q&A.",
      totalBanks: "Bank Workspaces",
      totalDocuments: "Uploaded Manuals",
      indexedPages: "Indexed Pages",
      conversations: "AI Sessions",
      quickActions: "Quick Actions",
      addBank: "Add Bank Profile",
      uploadPdf: "Upload PDF Manual",
      startChat: "Ask AI Assistant",
      compareManuals: "Compare Manuals",
      recentDocuments: "Recent Documents",
      noBanksYet: "No banks added yet. Add UBL, Bank Alfalah, HBL, or any custom bank to get started.",
      noDocsYet: "No PDF documents uploaded yet. Upload a bank manual to build its isolated AI index.",
    },
    banks: {
      title: "My Banks",
      subtitle: "Each bank maintains a strictly isolated document knowledge base and vector index.",
      addNew: "Add New Bank",
      quickPresets: "Quick Add Popular Banks",
      bankName: "Bank Name",
      shortCode: "Short Code (e.g., UBL, BAFL)",
      description: "Description / Scope",
      accentColor: "Brand Accent",
      saveBank: "Save Bank Profile",
      deleteBank: "Delete Bank",
      deleteConfirm: "Delete this bank and all its uploaded documents and chats? This cannot be undone.",
      documentsLabel: "Documents",
      pagesLabel: "Pages",
      isolatedNote: "Strictly isolated knowledge base",
      openAssistant: "Ask AI",
      uploadForBank: "Upload PDF",
      viewDocuments: "View Library",
      readOnlyNote: "Official bank workspaces are read-only for public visitors. New banks are added by the workspace owner.",
    },
    documents: {
      title: "Bank Document Library",
      subtitle: "Multi-version bank manuals, BOQs, technical specifications, and architectural drawings with exact page references.",
      uploadTitle: "Owner Ingestion — Add Manual Edition or BOQ",
      selectBank: "Assign to Bank",
      documentTitle: "Document Title",
      documentFamily: "Document Family (Version Group)",
      documentFamilyPlaceholder: "e.g., UBL Branch Design Manual",
      categoryLabel: "Document Category",
      editionLabel: "Edition / Revision Label",
      editionPlaceholder: "e.g., 3rd Edition 2026 or BOQ Rev 1",
      versionNumber: "Version #",
      publicationDate: "Publication Date",
      editionYear: "Edition Year",
      lifecycleLabel: "Version Status",
      statusLatest: "Latest",
      statusArchived: "Archived",
      statusDraft: "Draft",
      markAsLatest: "Set Latest",
      archiveEdition: "Archive",
      newVersionHint: "Uploading a new Latest version automatically archives previous editions in the same document family — older editions are never overwritten or deleted.",
      choosePdf: "Select PDF File",
      dragDropHint: "Supports multi-hundred-page manuals, BOQ tables, drawings & scanned pages (up to 250 MB)",
      uploadAndIndex: "Upload & Process PDF",
      replaceFile: "Add Newer Edition",
      deleteDoc: "Delete",
      deleteConfirm: "Permanently delete this document, its stored PDF, BOQ items, and all indexed chunks?",
      searchPlaceholder: "Search document text, BOQ items, materials, sections, dimensions, or page numbers...",
      allBanks: "All Banks",
      allCategories: "All Categories",
      allVersions: "All Versions",
      statusReady: "Indexed & Ready",
      statusProcessing: "Processing",
      statusFailed: "Failed",
      statusQueued: "Queued",
      pagesCount: "Pages",
      chunksCount: "Chunks",
      visionOcrCount: "Vision/OCR Pages",
      boqItemsCount: "BOQ Items",
      openViewer: "View PDF",
      searchInside: "Search Inside Documents",
      reprocessDoc: "Re-index",
      visionBoost: "Deep Vision OCR",
      duplicateDetected: "Duplicate PDF detected for this bank (matching SHA-256 hash).",
      readOnlyLibraryTitle: "Assigned Branch Documents (Read-Only)",
      readOnlyLibraryDesc: "View and search the manuals, BOQs, and LOP drawings approved for your branch. Only Super Admin can upload, edit, archive, or delete documents.",
      ownerAccessToggle: "Owner Ingestion Key",
      ownerKeyPlaceholder: "Enter OWNER_INGEST_KEY to upload or archive documents",
      unlockOwnerBtn: "Unlock Owner Ingestion",
      lockOwnerBtn: "Lock Owner Mode",
      ownerActiveBadge: "Owner Ingestion Unlocked",
      tabMultiPdf: "Multiple PDF Upload",
      tabMultiBoq: "Multiple BOQ Upload",
      dropMultipleHint: "Drag & drop multiple PDFs here or click to browse (manuals, specs, drawings, BOQs — up to 250 MB each)",
      dropMultipleBoqHint: "Drag & drop multiple BOQ files here (.pdf, .xls, or .xlsx — native Excel worksheets + scanned PDF Vision OCR supported)",
      chooseMultiplePdfs: "Select Multiple PDF / Excel Files",
      chooseMultipleBoqs: "Select Multiple BOQ Files (.pdf / .xls / .xlsx)",
      pendingQueueTitle: "Pending Upload Queue",
      startBatchUpload: "Upload All Pending Files",
      retryFailed: "Retry Failed",
      clearFinished: "Clear Completed",
      removeFromQueue: "Remove",
      filterTablePlaceholder: "Filter documents by name, filename, family, or edition...",
      viewDetails: "Details",
      deletePdf: "Delete PDF",
      deleteWarningActive: "Cannot delete while this document is actively uploading or processing.",
      colDocumentName: "Document Name",
      colBank: "Bank",
      colDocType: "Document Type",
      colEditionVersion: "Edition / Version",
      colUploadDate: "Upload Date",
      colStatus: "Status",
      colFileSize: "File Size",
      colActions: "Actions",
    },
    assistant: {
      title: "AI Document Assistant",
      selectBank: "Selected Bank",
      selectDocument: "Document / Edition",
      allBankDocuments: "All Approved Bank Docs",
      modePackageLinked: "Linked Package",
      modeLatestVersion: "Latest Version",
      modeSingleBank: "All Bank Docs",
      modeSingleDoc: "Specific Edition",
      modeCompareDocs: "Compare Versions",
      modeCompareBoqManual: "BOQ vs Manual",
      modeCompareBanks: "Cross-Bank",
      selectPackage: "Select Branch Package",
      branchLockedBadge: "Branch Isolated",
      openSheet: "Open Sheet",
      compareBankLabel: "Compare With Bank",
      compareDocLabel: "Compare With Edition",
      boqDocLabel: "Select BOQ Document",
      manualDocLabel: "Select Bank Manual / Spec",
      categoryAll: "All Approved",
      categoryManuals: "Manuals",
      categoryBoqs: "BOQs",
      categorySpecs: "Specs & Drawings",
      newChat: "New Chat",
      clearChat: "Clear",
      inputPlaceholder: "Type or speak in English or Roman Urdu about manuals, BOQ quantities, materials, or drawings...",
      send: "Send",
      thinking: "Searching approved bank documents & verifying page citations...",
      sources: "Verified Sources & PDF Pages",
      openPage: "Open Page",
      inspectVisual: "Inspect Page Visually",
      copyAnswer: "Copy",
      copied: "Copied",
      regenerate: "Regenerate",
      listenAnswer: "Listen",
      stopListening: "Stop Audio",
      recordVoice: "Record Urdu / English Voice",
      stopRecording: "Stop Recording",
      uploadAudio: "Upload Audio File",
      transcribingVoice: "Transcribing audio with Gemini Free Tier...",
      reviewTranscriptBanner: "Voice transcribed — review or edit your question before sending:",
      suggestedTitle: "Suggested Questions",
      emptyStateTitle: "Ask strictly from approved bank manuals & BOQs",
      emptyStateSubtitle: "Every answer cites the exact source document, edition, and PDF page number — with real page images.",
      isolatedBadge: "Isolated Bank Mode",
      crossBankBadge: "Explicit Cross-Bank Comparison",
      uploadQuickBtn: "Upload PDF",
      suggestedQuestions: [
        "What are the elements of design?",
        "What materials are specified on the Material Board?",
        "What are the design requirements for a banking hall?",
        "Summarize the HVAC, MEP, and electrical layout guidelines.",
      ],
    },
    history: {
      title: "Chat History",
      subtitle: "Resume previous bank-specific Q&A sessions and comparisons.",
      noHistory: "No chat conversations yet. Start a conversation in AI Assistant.",
      openChat: "Resume Chat",
      deleteChat: "Delete",
      messagesLabel: "messages",
    },
    settings: {
      title: "Settings & Preferences",
      subtitle: "Configure language, appearance, account security, and mobile PWA installation.",
      languageLabel: "Interface & AI Response Language",
      languageHelp: "Saved automatically across sessions. Roman Urdu uses English alphabets only and keeps technical terms accurate.",
      themeLabel: "Appearance Theme",
      themeLight: "Light",
      themeDark: "Dark",
      themeSystem: "System",
      accountLabel: "Signed-In Account",
      pwaLabel: "Mobile & Desktop App (PWA)",
      pwaInstallBtn: "Install BotBuddy App",
      pwaInstalled: "Installable via your browser menu (Add to Home Screen / Install App).",
      savePreferences: "Save Preferences",
      saved: "Preferences saved",
    },
    viewer: {
      title: "PDF Document Viewer",
      pageOf: "of",
      prev: "Previous",
      next: "Next",
      zoomIn: "Zoom In",
      zoomOut: "Zoom Out",
      jumpToPage: "Go to page",
      inspectWithVision: "Run Vision AI on This Page",
      inspectingVision: "Analyzing drawing & labels with Vision AI...",
      visionSummary: "Vision / OCR Analysis",
      extractedText: "Extracted Page Text",
      close: "Close",
      downloadPdf: "Download PDF",
    },
  },
  ur: {
    appName: "BOTBUDDY",
    tagline: "Multi-Bank AI Document Assistant",
    nav: {
      admin: "Admin Dashboard",
      packages: "Packages",
      dashboard: "Dashboard",
      banks: "Mere Banks",
      documents: "Mere Documents",
      assistant: "AI Assistant",
      history: "Chat History",
      settings: "Settings",
    },
    auth: {
      signIn: "Sign In Karein",
      signUp: "Account Banayein",
      signOut: "Sign Out",
      email: "Work Email",
      password: "Password",
      fullName: "Poora Naam",
      welcomeBack: "BotBuddy mein Sign In karein",
      createAccount: "Apna BotBuddy workspace banayein",
      subtitle: "Har bank ka alag PDF knowledge base — exact page references aur Vision OCR ke saath.",
      switchToSignUp: "Naya account banana hai? Yahan click karein",
      switchToSignIn: "Pehle se account hai? Sign In karein",
      signingIn: "Sign in ho raha hai...",
      creatingAccount: "Workspace ban raha hai...",
    },
    dashboard: {
      title: "Enterprise Knowledge Overview",
      subtitle: "Alag alag banks ke manuals, architectural drawings aur verified AI jawabaat manage karein.",
      totalBanks: "Bank Workspaces",
      totalDocuments: "Uploaded Manuals",
      indexedPages: "Indexed Pages",
      conversations: "AI Sessions",
      quickActions: "Fauri Actions",
      addBank: "Naya Bank Add Karein",
      uploadPdf: "PDF Manual Upload Karein",
      startChat: "AI se Sawal Poochein",
      compareManuals: "Manuals Compare Karein",
      recentDocuments: "Haaliya Documents",
      noBanksYet: "Abhi koi bank add nahi hua. Shuru karne ke liye UBL, Bank Alfalah, HBL ya koi bhi bank add karein.",
      noDocsYet: "Abhi koi PDF document upload nahi hua. AI index banane ke liye bank manual upload karein.",
    },
    banks: {
      title: "Mere Banks",
      subtitle: "Har bank ka apna alag aur isolated document index hota hai — data kabhi mix nahi hota.",
      addNew: "Naya Bank Add Karein",
      quickPresets: "Mashhoor Banks Fauri Add Karein",
      bankName: "Bank ka Naam",
      shortCode: "Short Code (maslan UBL, BAFL)",
      description: "Tafseel / Scope",
      accentColor: "Brand Color",
      saveBank: "Bank Save Karein",
      deleteBank: "Bank Delete Karein",
      deleteConfirm: "Kya aap waqai is bank aur iske tamam documents aur chats ko delete karna chahte hain?",
      documentsLabel: "Documents",
      pagesLabel: "Pages",
      isolatedNote: "Alag aur mahfooz knowledge base",
      openAssistant: "AI se Poochein",
      uploadForBank: "PDF Upload",
      viewDocuments: "Library Dekhein",
      readOnlyNote: "Official bank workspaces public visitors ke liye read-only hain. Naye banks sirf owner add kar sakta hai.",
    },
    documents: {
      title: "Bank Document Library",
      subtitle: "Bank manuals ke tamam editions, BOQs, technical specifications aur architectural drawings exact page references ke saath.",
      uploadTitle: "Owner Ingestion — Naya Manual Edition ya BOQ Add Karein",
      selectBank: "Bank Select Karein",
      documentTitle: "Document ka Naam",
      documentFamily: "Document Family (Version Group)",
      documentFamilyPlaceholder: "maslan UBL Branch Design Manual",
      categoryLabel: "Document Category",
      editionLabel: "Edition / Revision Label",
      editionPlaceholder: "maslan 3rd Edition 2026 ya BOQ Rev 1",
      versionNumber: "Version #",
      publicationDate: "Publication Date",
      editionYear: "Edition ka Saal",
      lifecycleLabel: "Version Status",
      statusLatest: "Latest",
      statusArchived: "Archived",
      statusDraft: "Draft",
      markAsLatest: "Latest Banayein",
      archiveEdition: "Archive Karein",
      newVersionHint: "Naya Latest version upload karne par purane editions automatically Archive ho jate hain — koi purana edition overwrite ya delete nahi hota.",
      choosePdf: "PDF File Select Karein",
      dragDropHint: "Bare PDFs (250 MB tak), BOQ tables, drawings aur scanned pages support karta hai",
      uploadAndIndex: "Upload aur Process Karein",
      replaceFile: "Naya Edition Add Karein",
      deleteDoc: "Delete",
      deleteConfirm: "Kya aap is document, iski PDF file, BOQ items aur tamam indexed chunks ko permanently delete karna chahte hain?",
      searchPlaceholder: "Document text, BOQ items, materials, sections, dimensions ya page number search karein...",
      allBanks: "Tamam Banks",
      allCategories: "Tamam Categories",
      allVersions: "Tamam Versions",
      statusReady: "Indexed & Tayyar",
      statusProcessing: "Process Ho Raha Hai",
      statusFailed: "Nakami Hui",
      statusQueued: "Queue Mein",
      pagesCount: "Pages",
      chunksCount: "Chunks",
      visionOcrCount: "Vision/OCR Pages",
      boqItemsCount: "BOQ Items",
      openViewer: "PDF Dekhein",
      searchInside: "Documents ke Andar Search Karein",
      reprocessDoc: "Dobara Index Karein",
      visionBoost: "Deep Vision OCR",
      duplicateDetected: "Yeh PDF is bank mein pehle se mojood hai (SHA-256 hash match).",
      readOnlyLibraryTitle: "Aap ki Branch ke Documents (Read-Only)",
      readOnlyLibraryDesc: "Sirf aap ki branch ke approved manuals, BOQs aur LOP drawings dekhein aur search karein. Upload ya delete karne ka ikhtiyar sirf Super Admin ke paas hai.",
      ownerAccessToggle: "Owner Ingestion Key",
      ownerKeyPlaceholder: "Upload ya archive karne ke liye OWNER_INGEST_KEY darj karein",
      unlockOwnerBtn: "Owner Ingestion Unlock Karein",
      lockOwnerBtn: "Owner Mode Band Karein",
      ownerActiveBadge: "Owner Ingestion Active Hai",
      tabMultiPdf: "Multiple PDF Upload",
      tabMultiBoq: "Multiple BOQ Upload",
      dropMultipleHint: "Ek saath kayi PDFs drag & drop karein ya click karke select karein (manuals, specs, drawings, BOQs — har file 250 MB tak)",
      dropMultipleBoqHint: "Ek saath kayi BOQ files (.pdf, .xls, ya .xlsx) drag & drop karein — native Excel worksheets aur scanned PDF Vision OCR dono supported hain",
      chooseMultiplePdfs: "Ek Saath Kayi PDF / Excel Files Select Karein",
      chooseMultipleBoqs: "Ek Saath Kayi BOQ Files Select Karein (.pdf / .xls / .xlsx)",
      pendingQueueTitle: "Upload Queue (Pending Files)",
      startBatchUpload: "Tamam Pending Files Upload Karein",
      retryFailed: "Failed Dobara Try Karein",
      clearFinished: "Completed Hatayein",
      removeFromQueue: "Hatayein",
      filterTablePlaceholder: "Document naam, filename, family ya edition se filter karein...",
      viewDetails: "Details",
      deletePdf: "Delete PDF",
      deleteWarningActive: "Jab tak document upload ya process ho raha hai, delete nahi ho sakta.",
      colDocumentName: "Document Name",
      colBank: "Bank",
      colDocType: "Document Type",
      colEditionVersion: "Edition / Version",
      colUploadDate: "Upload Date",
      colStatus: "Status",
      colFileSize: "File Size",
      colActions: "Actions",
    },
    assistant: {
      title: "AI Document Assistant",
      selectBank: "Selected Bank",
      selectDocument: "Document / Edition",
      allBankDocuments: "Bank ke Tamam Approved Docs",
      modePackageLinked: "Linked Package",
      modeLatestVersion: "Latest Version",
      modeSingleBank: "Tamam Bank Docs",
      modeSingleDoc: "Khas Edition",
      modeCompareDocs: "Versions Compare",
      modeCompareBoqManual: "BOQ vs Manual",
      modeCompareBanks: "Cross-Bank",
      selectPackage: "Branch Package Select Karein",
      branchLockedBadge: "Branch Isolated",
      openSheet: "Sheet Kholein",
      compareBankLabel: "Doosra Bank Select Karein",
      compareDocLabel: "Doosra Edition Select Karein",
      boqDocLabel: "BOQ Document Select Karein",
      manualDocLabel: "Bank Manual / Spec Select Karein",
      categoryAll: "Tamam Approved",
      categoryManuals: "Manuals",
      categoryBoqs: "BOQs",
      categorySpecs: "Specs & Drawings",
      newChat: "Nayi Chat",
      clearChat: "Clear",
      inputPlaceholder: "Roman Urdu ya English mein sawal likhein ya mic se bolein (manuals, BOQ quantities, materials)...",
      send: "Bhejein",
      thinking: "Approved bank documents search aur page citations verify ho rahi hain...",
      sources: "Verified Sources aur PDF Pages",
      openPage: "Page Kholein",
      inspectVisual: "Page Visually Check Karein",
      copyAnswer: "Copy",
      copied: "Copy Ho Gaya",
      regenerate: "Dobara Jawab Dein",
      listenAnswer: "Sunein",
      stopListening: "Awaz Band Karein",
      recordVoice: "Urdu / English Awaz Record Karein",
      stopRecording: "Recording Rokein",
      uploadAudio: "Audio File Upload Karein",
      transcribingVoice: "Gemini Free Tier audio ko text mein convert kar raha hai...",
      reviewTranscriptBanner: "Awaz text mein convert ho gayi — bhejne se pehle check ya edit kar lein:",
      suggestedTitle: "Tajweez Karda Sawalaat",
      emptyStateTitle: "Sirf approved bank manuals aur BOQs ke mutabiq verified jawabaat",
      emptyStateSubtitle: "Har jawab mein exact source document, edition aur PDF page number ke saath real page images shamil hoti hain.",
      isolatedBadge: "Isolated Bank Mode",
      crossBankBadge: "Cross-Bank Comparison Mode",
      uploadQuickBtn: "PDF Upload",
      suggestedQuestions: [
        "Design ke elements kya kya hain?",
        "UBL manual mein material board par kya kya materials diye gaye hain?",
        "Banking hall ke design ke liye kya requirements hain?",
        "HVAC, MEP aur electrical layout guidelines ka khulasa batayein.",
      ],
    },
    history: {
      title: "Chat History",
      subtitle: "Pichle bank Q&A sessions aur comparisons dobara kholein.",
      noHistory: "Abhi koi chat history nahi hai. AI Assistant mein naya sawal poochein.",
      openChat: "Chat Kholein",
      deleteChat: "Delete",
      messagesLabel: "messages",
    },
    settings: {
      title: "Settings aur Preferences",
      subtitle: "Language, theme, account security aur mobile PWA installation manage karein.",
      languageLabel: "Interface aur AI Jawab ki Zaban",
      languageHelp: "Har session mein yaad rakha jata hai. Roman Urdu sirf English alphabets mein jawab deta hai aur technical terms durust rakhta hai.",
      themeLabel: "Appearance Theme",
      themeLight: "Light",
      themeDark: "Dark",
      themeSystem: "System",
      accountLabel: "Signed-In Account",
      pwaLabel: "Mobile aur Desktop App (PWA)",
      pwaInstallBtn: "BotBuddy App Install Karein",
      pwaInstalled: "Browser menu se install karein (Add to Home Screen / Install App).",
      savePreferences: "Preferences Save Karein",
      saved: "Preferences save ho gayin",
    },
    viewer: {
      title: "PDF Document Viewer",
      pageOf: "az",
      prev: "Pichla",
      next: "Agla",
      zoomIn: "Zoom In",
      zoomOut: "Zoom Out",
      jumpToPage: "Page par jayein",
      inspectWithVision: "Is Page par Vision AI Chalayein",
      inspectingVision: "Vision AI drawing aur labels parh raha hai...",
      visionSummary: "Vision / OCR Analysis",
      extractedText: "Extracted Page Text",
      close: "Band Karein",
      downloadPdf: "PDF Download Karein",
    },
  },
};
