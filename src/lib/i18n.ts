import type { Language } from "@/types/botbuddy";

export interface UiCopy {
  appName: string;
  tagline: string;
  nav: {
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
  };
  documents: {
    title: string;
    subtitle: string;
    uploadTitle: string;
    selectBank: string;
    documentTitle: string;
    editionLabel: string;
    editionPlaceholder: string;
    editionYear: string;
    choosePdf: string;
    dragDropHint: string;
    uploadAndIndex: string;
    replaceFile: string;
    deleteDoc: string;
    deleteConfirm: string;
    searchPlaceholder: string;
    allBanks: string;
    statusReady: string;
    statusProcessing: string;
    statusFailed: string;
    statusQueued: string;
    pagesCount: string;
    chunksCount: string;
    visionOcrCount: string;
    openViewer: string;
    searchInside: string;
    reprocessDoc: string;
    visionBoost: string;
    duplicateDetected: string;
  };
  assistant: {
    title: string;
    selectBank: string;
    selectDocument: string;
    allBankDocuments: string;
    modeSingleBank: string;
    modeSingleDoc: string;
    modeCompareDocs: string;
    modeCompareBanks: string;
    compareBankLabel: string;
    compareDocLabel: string;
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
    },
    documents: {
      title: "My Documents",
      subtitle: "Upload large PDF manuals, design guidelines, fee schedules, and technical drawings with Vision OCR.",
      uploadTitle: "Upload Bank PDF Document",
      selectBank: "Assign to Bank",
      documentTitle: "Document Title",
      editionLabel: "Edition / Revision",
      editionPlaceholder: "e.g., Second Edition 2025",
      editionYear: "Edition Year",
      choosePdf: "Select PDF File",
      dragDropHint: "Supports multi-hundred-page PDFs (up to 250 MB) with drawings, tables & scanned pages",
      uploadAndIndex: "Upload & Process PDF",
      replaceFile: "Upload Revised Edition",
      deleteDoc: "Delete",
      deleteConfirm: "Permanently delete this document, its stored PDF, and all indexed chunks?",
      searchPlaceholder: "Search document text, sections, materials, dimensions, or page numbers...",
      allBanks: "All Banks",
      statusReady: "Indexed & Ready",
      statusProcessing: "Processing",
      statusFailed: "Failed",
      statusQueued: "Queued",
      pagesCount: "Pages",
      chunksCount: "Chunks",
      visionOcrCount: "Vision/OCR Pages",
      openViewer: "View PDF",
      searchInside: "Search Inside",
      reprocessDoc: "Re-index",
      visionBoost: "Deep Vision OCR",
      duplicateDetected: "Duplicate PDF detected for this bank (matching SHA-256 hash).",
    },
    assistant: {
      title: "AI Document Assistant",
      selectBank: "Selected Bank",
      selectDocument: "Document Scope",
      allBankDocuments: "All Documents in Selected Bank",
      modeSingleBank: "Bank Q&A",
      modeSingleDoc: "Single Document",
      modeCompareDocs: "Compare Editions / Docs",
      modeCompareBanks: "Cross-Bank Compare",
      compareBankLabel: "Compare With Bank",
      compareDocLabel: "Compare With Document",
      newChat: "New Chat",
      clearChat: "Clear",
      inputPlaceholder: "Ask anything about the selected bank's uploaded manuals, materials, dimensions, or pages...",
      send: "Send",
      thinking: "Searching bank documents & verifying page citations...",
      sources: "Verified Sources & PDF Pages",
      openPage: "Open Page",
      inspectVisual: "Inspect Page Visually",
      copyAnswer: "Copy",
      copied: "Copied",
      regenerate: "Regenerate",
      suggestedTitle: "Suggested Questions",
      emptyStateTitle: "Ask strictly from your bank's uploaded documents",
      emptyStateSubtitle: "Every answer cites exact PDF page numbers, section headings, and edition details. Zero guesswork.",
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
    },
    documents: {
      title: "Mere Documents",
      subtitle: "Bare PDF manuals, design guidelines, fee schedules aur technical drawings Vision OCR ke saath upload karein.",
      uploadTitle: "Bank PDF Document Upload Karein",
      selectBank: "Bank Select Karein",
      documentTitle: "Document ka Naam",
      editionLabel: "Edition / Revision",
      editionPlaceholder: "maslan Second Edition 2025",
      editionYear: "Edition ka Saal",
      choosePdf: "PDF File Select Karein",
      dragDropHint: "Bare PDFs (250 MB tak) drawings, tables aur scanned pages ke saath support karta hai",
      uploadAndIndex: "Upload aur Process Karein",
      replaceFile: "Naya Edition Upload Karein",
      deleteDoc: "Delete",
      deleteConfirm: "Kya aap is document, iski PDF file aur tamam indexed chunks ko permanently delete karna chahte hain?",
      searchPlaceholder: "Document text, section, material, dimension ya page number search karein...",
      allBanks: "Tamam Banks",
      statusReady: "Indexed & Tayyar",
      statusProcessing: "Process Ho Raha Hai",
      statusFailed: "Nakami Hui",
      statusQueued: "Queue Mein",
      pagesCount: "Pages",
      chunksCount: "Chunks",
      visionOcrCount: "Vision/OCR Pages",
      openViewer: "PDF Dekhein",
      searchInside: "Andar Search Karein",
      reprocessDoc: "Dobara Index Karein",
      visionBoost: "Deep Vision OCR",
      duplicateDetected: "Yeh PDF is bank mein pehle se mojood hai (SHA-256 hash match).",
    },
    assistant: {
      title: "AI Document Assistant",
      selectBank: "Selected Bank",
      selectDocument: "Document Scope",
      allBankDocuments: "Selected Bank ke Tamam Documents",
      modeSingleBank: "Bank Q&A",
      modeSingleDoc: "Single Document",
      modeCompareDocs: "Editions Compare Karein",
      modeCompareBanks: "Cross-Bank Compare",
      compareBankLabel: "Doosra Bank Select Karein",
      compareDocLabel: "Doosra Document Select Karein",
      newChat: "Nayi Chat",
      clearChat: "Clear",
      inputPlaceholder: "Selected bank ke uploaded manuals, materials, dimensions ya pages ke baray mein sawal likhein...",
      send: "Bhejein",
      thinking: "Bank documents search aur page citations verify ho rahi hain...",
      sources: "Verified Sources aur PDF Pages",
      openPage: "Page Kholein",
      inspectVisual: "Page Visually Check Karein",
      copyAnswer: "Copy",
      copied: "Copy Ho Gaya",
      regenerate: "Dobara Jawab Dein",
      suggestedTitle: "Tajweez Karda Sawalaat",
      emptyStateTitle: "Sirf uploaded bank documents ke mutabiq verified jawabaat",
      emptyStateSubtitle: "Har jawab mein exact PDF page number, section aur edition ka reference shamil hota hai.",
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
