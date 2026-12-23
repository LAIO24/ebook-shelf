/**
 * ============================================================================
 * 五合一電子書櫃管理 PWA - 前端應用主程式 (Zero-Dependency Vanilla JS)
 * 支援平台：博客來、Kobo、Pubu、Readmoo 讀墨、Hami 書城
 * 串接架構：localStorage 秒開快取 + GAS Web App + Gemini API
 * ============================================================================
 */

'use strict';

// ==================== 常數與設定 ====================

const STORAGE_KEYS = {
  CONFIG: 'ebook_shelf_config_v1',
  CACHE: 'ebook_shelf_cache_v1',
  THEME: 'ebook_shelf_theme_v1'
};

const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const PRESET_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'];
const DEPRECATED_GEMINI_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-pro']);

const PLATFORMS = ['博客來', 'Kobo', 'Pubu', 'Readmoo', 'Hami書城'];

const PLATFORM_ALIAS_MAP = {
  '博客來': '博客來',
  'books': '博客來',
  'books.com.tw': '博客來',
  'kobo': 'Kobo',
  'rakuten kobo': 'Kobo',
  '樂天kobo': 'Kobo',
  'pubu': 'Pubu',
  'readmoo': 'Readmoo',
  '讀墨': 'Readmoo',
  'readmoo讀墨': 'Readmoo',
  'readmoo 讀墨': 'Readmoo',
  'hami': 'Hami書城',
  'hamibook': 'Hami書城',
  'hami書城': 'Hami書城',
  'hami 書城': 'Hami書城'
};

const PLATFORM_CSS_CLASS = {
  '博客來': 'plat-books',
  'Kobo': 'plat-kobo',
  'Pubu': 'plat-pubu',
  'Readmoo': 'plat-readmoo',
  'Hami書城': 'plat-hami'
};

const READ_STATUS_CYCLE = ['未讀', '閱讀中', '已讀完'];

const MAX_SCREENSHOTS = 10;
const SCREENSHOT_BATCH_SIZE = 4;
const AI_CLASSIFY_BATCH_SIZE = 25;
const AI_CLASSIFY_COOLDOWN_SEC = 4;
const AI_CLASSIFY_RETRY_429_SEC = 15;
const AI_CLASSIFY_MAX_429_RETRIES = 2;

// 固定 10 大主分類白名單（嚴禁 AI 自創新大類）
const MAIN_CATEGORY_WHITELIST = [
  { name: '商業理財', desc: '管理、行銷、職場、創業、投資、經濟' },
  { name: '心理勵志', desc: '自我成長、情緒、溝通、習慣、人際關係' },
  { name: '文學小說', desc: '輕小說、推理、科幻、散文、漫畫' },
  { name: '歷史人文', desc: '哲學、社會科學、文化、政治、傳記' },
  { name: '科學科技', desc: 'AI、程式設計、自然科學、數學' },
  { name: '生活風格', desc: '健康醫療、飲食、旅遊、居家、運動、嗜好' },
  { name: '語言學習', desc: '外語、考試用書、寫作技巧' },
  { name: '藝術設計', desc: '設計、攝影、音樂、建築、影視' },
  { name: '親子教育', desc: '教養、兒童讀物、學習方法' },
  { name: '其他', desc: '無法歸入上述九大類之書籍' }
];

const MAIN_CATEGORY_NAMES = MAIN_CATEGORY_WHITELIST.map((c) => c.name);

// 常見漂移或舊分類名稱映射回固定 10 大主分類
const MAIN_CATEGORY_ALIAS_MAP = {
  '投資理財': '商業理財',
  '財經投資': '商業理財',
  '商業管理': '商業理財',
  '職場管理': '商業理財',
  '自我成長': '心理勵志',
  '個人成長': '心理勵志',
  '心理學': '心理勵志',
  '科技與AI': '科學科技',
  '科技AI': '科學科技',
  '電腦資訊': '科學科技',
  '科普科學': '科學科技',
  '人文社科': '歷史人文',
  '歷史傳記': '歷史人文',
  '社會科學': '歷史人文',
  '哲學思辨': '歷史人文',
  '漫畫圖文': '文學小說',
  '漫畫輕小說': '文學小說',
  '小說文學': '文學小說',
  '健康生活': '生活風格',
  '健康醫療': '生活風格',
  '飲食旅遊': '生活風格',
  '設計藝術': '藝術設計',
  '教育親子': '親子教育',
  '教養育兒': '親子教育',
  '學習方法': '親子教育',
  '其他綜合': '其他',
  '綜合': '其他'
};

const IGNORED_SUBCATEGORIES = new Set(['一般', '綜合', '綜合書目', '未分類', '其他']);

function normalizeMainCategory(raw) {
  const s = cleanStr(raw);
  if (!s) return '其他';
  if (MAIN_CATEGORY_NAMES.includes(s)) return s;
  if (MAIN_CATEGORY_ALIAS_MAP[s]) return MAIN_CATEGORY_ALIAS_MAP[s];
  return '其他';
}

function sanitizeSubCategory(rawSub, mainCat) {
  const s = cleanStr(rawSub);
  if (!s) return '';
  // 禁止將任何固定主分類名稱拿來當成（自己或別的）主分類底下的子分類
  if (MAIN_CATEGORY_NAMES.includes(s)) return '';
  if (mainCat && s === mainCat) return '';
  return s;
}

function collectExistingSubCategories(books, extraProposals = []) {
  const byMain = {};
  MAIN_CATEGORY_NAMES.forEach((name) => { byMain[name] = []; });
  const seenByMain = {};
  MAIN_CATEGORY_NAMES.forEach((name) => { seenByMain[name] = new Set(); });
  const allUniqueSet = new Set();

  const register = (rawMain, rawSub) => {
    const main = cleanStr(rawMain);
    if (!main) return;
    const normalizedMain = MAIN_CATEGORY_NAMES.includes(main)
      ? main
      : (MAIN_CATEGORY_ALIAS_MAP[main] || '');
    if (!normalizedMain) return;

    const sub = sanitizeSubCategory(rawSub, normalizedMain);
    if (!sub || IGNORED_SUBCATEGORIES.has(sub)) return;

    if (!seenByMain[normalizedMain].has(sub)) {
      seenByMain[normalizedMain].add(sub);
      byMain[normalizedMain].push(sub);
    }
    allUniqueSet.add(sub);
  };

  (Array.isArray(books) ? books : []).forEach((b) => {
    if (b) register(b.mainCategory, b.subCategory);
  });
  (Array.isArray(extraProposals) ? extraProposals : []).forEach((p) => {
    if (p) register(p.mainCategory, p.subCategory);
  });

  return {
    byMain,
    allUnique: Array.from(allUniqueSet)
  };
}

// ==================== 應用狀態 ====================

const state = {
  config: {
    gasUrl: '',
    geminiKey: '',
    geminiModel: DEFAULT_GEMINI_MODEL
  },
  theme: 'light',
  activeTab: 'library',
  activeImportTab: 'screenshot',
  demoMode: false,
  isSyncing: false,
  isBusy: false,

  books: [],
  logs: [],
  syncedAt: '',

  filters: {
    search: '',
    platform: '全部',
    status: '全部',
    sort: 'updatedDesc'
  },

  // 分類書架展開狀態與子分類篩選
  expandedCategories: {},
  selectedSubCats: {},

  // 匯入暫存狀態
  screenshotFiles: [], // [{ id, name, base64, mimeType, previewUrl, sizeKB }]
  importPreview: [],   // [{ tempId, selected, title, author, platform, mainCategory, subCategory, tags, summary, dedupeStatus, existingBook, mergedPlatformsPreview }]
  lastImportMethod: '貼文字萃取',
  lastPlatformHint: '',

  // AI 批次分類暫存
  aiProposals: [],     // [{ selected, bookId, title, originalAuthor, author, mainCategory, subCategory, tags, summary }]
  aiMergeProposals: [], // [{ selected, key, origMain, origSub, targetMain, targetSub, affectedBookIds, affectedCount }]
  aiClassifyRunning: false,
  aiClassifyStopRequested: false,
  aiClassifySleepCancel: null,

  // 編輯視窗暫存評分
  modalRating: 0,
  modalStatus: '未讀'
};

const el = {};

// ==================== 初始化流程 ====================

document.addEventListener('DOMContentLoaded', () => {
  cacheDomElements();
  loadConfigAndTheme();
  handleUrlGasParam();
  registerServiceWorker();
  bindEvents();
  initBookmarkletUI();
  hydrateCacheAndRender();

  if (state.config.gasUrl) {
    syncFromGas({ silent: false });
  } else {
    updateOnboardingVisibility();
  }
});

function cacheDomElements() {
  const ids = [
    'meta-theme-color', 'sync-status', 'btn-sync', 'btn-theme', 'btn-add-book',
    'onboarding-card', 'onboarding-gas-input', 'btn-onboarding-connect', 'btn-onboarding-settings', 'btn-load-demo',
    'demo-banner', 'btn-demo-setup-gas', 'btn-exit-demo',
    'view-library', 'view-categories', 'view-import', 'view-settings',
    'stat-total', 'stat-multi', 'stat-finished', 'stat-unclassified',
    'search-input', 'btn-clear-search', 'library-result-count', 'sort-select',
    'platform-filter-bar', 'status-filter-bar', 'book-list', 'library-empty',
    'library-empty-title', 'library-empty-desc', 'btn-empty-go-import',
    'ai-classify-banner', 'active-model-badge', 'ai-unclassified-desc', 'ai-pending-count',
    'btn-run-ai-classify', 'btn-run-ai-merge-cats', 'btn-stop-ai-classify', 'ai-classify-progress', 'ai-progress-text', 'ai-progress-pct', 'ai-progress-fill', 'ai-progress-error',
    'btn-expand-all-cats', 'btn-collapse-all-cats', 'category-accordion', 'categories-empty',
    'import-panel-screenshot', 'import-panel-text', 'import-panel-bookmarklet',
    'screenshot-platform-select', 'screenshot-dropzone', 'screenshot-input', 'screenshot-thumbs',
    'btn-parse-screenshots', 'btn-clear-screenshots', 'screenshot-status',
    'text-platform-select', 'import-text-input', 'btn-paste-clipboard',
    'btn-parse-text-ai', 'btn-parse-text-quick', 'btn-clear-text-import', 'text-import-status',
    'bookmarklet-link', 'btn-copy-bookmarklet', 'btn-toggle-bm-code', 'bookmarklet-code-preview',
    'import-preview-panel', 'import-preview-summary', 'import-preview-list', 'import-checked-count',
    'btn-preview-select-all', 'btn-preview-select-effective', 'btn-preview-select-none', 'btn-preview-clear',
    'btn-confirm-import',
    'input-gas-url', 'btn-save-gas', 'btn-test-gas', 'btn-copy-share-url', 'gas-test-status',
    'input-gemini-key', 'btn-toggle-key-vis', 'select-gemini-model', 'custom-model-row',
    'input-gemini-model', 'btn-save-gemini', 'btn-test-gemini', 'gemini-test-status',
    'btn-export-config', 'btn-import-config', 'import-config-file', 'btn-export-books', 'btn-clear-cache',
    'import-logs-list',
    'book-modal', 'book-modal-title', 'btn-close-book-modal', 'book-form', 'edit-book-id',
    'edit-title', 'edit-author', 'edit-platforms-group', 'edit-main-cat', 'edit-sub-cat',
    'edit-tags', 'edit-summary', 'edit-status-group', 'edit-rating-group', 'btn-clear-rating',
    'edit-notes', 'edit-meta-footer', 'meta-book-id', 'meta-book-dates',
    'btn-delete-book', 'btn-cancel-book-modal', 'btn-save-book',
    'ai-preview-modal', 'ai-preview-subtitle', 'btn-close-ai-modal',
    'btn-ai-select-all', 'btn-ai-select-none', 'ai-preview-list', 'ai-preview-count',
    'btn-cancel-ai-modal', 'btn-confirm-ai-update',
    'ai-merge-modal', 'ai-merge-subtitle', 'btn-close-ai-merge-modal',
    'btn-ai-merge-select-all', 'btn-ai-merge-select-none', 'ai-merge-list', 'ai-merge-count',
    'btn-cancel-ai-merge-modal', 'btn-confirm-ai-merge',
    'toast-container'
  ];

  ids.forEach((id) => {
    el[id] = document.getElementById(id);
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // 忽略瀏覽器隱私模式或本地開發不支援時的錯誤
    });
  }
}

// ==================== 設定與主題管理 ====================

function normalizeGeminiModel(model) {
  const cleaned = cleanStr(model);
  if (!cleaned || DEPRECATED_GEMINI_MODELS.has(cleaned)) {
    return DEFAULT_GEMINI_MODEL;
  }
  return cleaned;
}

function loadConfigAndTheme() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CONFIG);
    if (raw) {
      const parsed = JSON.parse(raw);
      state.config.gasUrl = cleanStr(parsed.gasUrl);
      state.config.geminiKey = cleanStr(parsed.geminiKey);
      const rawModel = cleanStr(parsed.geminiModel);
      state.config.geminiModel = normalizeGeminiModel(rawModel);
      if (rawModel && DEPRECATED_GEMINI_MODELS.has(rawModel)) {
        localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
      }
    }
  } catch (_) {
    // 忽略毀損設定
  }

  const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME);
  applyTheme(savedTheme === 'dark' ? 'dark' : 'light');
  syncSettingsInputs();
}

function saveConfig() {
  localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
  syncSettingsInputs();
  updateOnboardingVisibility();
}

function syncSettingsInputs() {
  el['input-gas-url'].value = state.config.gasUrl;
  el['input-gemini-key'].value = state.config.geminiKey;

  const model = state.config.geminiModel || DEFAULT_GEMINI_MODEL;
  if (PRESET_MODELS.includes(model)) {
    el['select-gemini-model'].value = model;
    el['custom-model-row'].classList.add('hidden');
    el['input-gemini-model'].value = '';
  } else {
    el['select-gemini-model'].value = 'custom';
    el['custom-model-row'].classList.remove('hidden');
    el['input-gemini-model'].value = model;
  }

  el['active-model-badge'].textContent = model;
}

function applyTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', state.theme);
  localStorage.setItem(STORAGE_KEYS.THEME, state.theme);
  if (el['meta-theme-color']) {
    el['meta-theme-color'].setAttribute('content', state.theme === 'dark' ? '#161310' : '#f7f3eb');
  }
}

function handleUrlGasParam() {
  try {
    const params = new URLSearchParams(window.location.search);
    const gasParam = cleanStr(params.get('gas'));
    if (!gasParam) return;

    if (isValidHttpUrl(gasParam)) {
      state.config.gasUrl = gasParam;
      saveConfig();
      showToast('已自動套用網址中的 GAS 連線設定！', 'success');
    }

    params.delete('gas');
    const nextSearch = params.toString();
    const cleanUrl = window.location.pathname + (nextSearch ? '?' + nextSearch : '') + window.location.hash;
    window.history.replaceState({}, document.title, cleanUrl);
  } catch (_) {
    // 忽略異常 URL 參數
  }
}

// ==================== 本地秒開快取 (Stale-While-Revalidate) ====================

function hydrateCacheAndRender() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CACHE);
    if (raw) {
      const cached = JSON.parse(raw);
      if (Array.isArray(cached.books)) {
        state.books = cached.books.map(normalizeBookRecord);
      }
      if (Array.isArray(cached.logs)) {
        state.logs = cached.logs;
      }
      state.syncedAt = cleanStr(cached.syncedAt);
    }
  } catch (_) {
    state.books = [];
    state.logs = [];
  }

  renderAll();
}

function persistCache() {
  if (state.demoMode) return;
  try {
    localStorage.setItem(STORAGE_KEYS.CACHE, JSON.stringify({
      books: state.books,
      logs: state.logs,
      syncedAt: state.syncedAt
    }));
  } catch (_) {
    // localStorage 滿時不中斷主流程
  }
}

function updateOnboardingVisibility() {
  const shouldShowOnboarding = !state.config.gasUrl && !state.demoMode;
  el['onboarding-card'].classList.toggle('hidden', !shouldShowOnboarding);
  el['demo-banner'].classList.toggle('hidden', !state.demoMode);
}

// ==================== 事件綁定 ====================

function bindEvents() {
  // 頂部操作列
  el['btn-theme'].addEventListener('click', () => {
    applyTheme(state.theme === 'light' ? 'dark' : 'light');
  });

  el['btn-sync'].addEventListener('click', () => {
    if (state.demoMode) {
      showToast('目前為展示假資料模式，設定 GAS 後即可同步雲端', 'info');
      return;
    }
    syncFromGas({ silent: false });
  });

  el['btn-add-book'].addEventListener('click', () => openBookModal(null));

  // 引導卡片與展示模式
  el['btn-onboarding-connect'].addEventListener('click', async () => {
    const url = cleanStr(el['onboarding-gas-input'].value);
    if (!isValidHttpUrl(url)) {
      showToast('請輸入有效的 Google Apps Script /exec 網址', 'error');
      return;
    }
    state.config.gasUrl = url;
    saveConfig();
    await syncFromGas({ silent: false });
  });

  el['btn-onboarding-settings'].addEventListener('click', () => switchTab('settings'));
  el['btn-load-demo'].addEventListener('click', enterDemoMode);
  el['btn-demo-setup-gas'].addEventListener('click', () => switchTab('settings'));
  el['btn-exit-demo'].addEventListener('click', exitDemoMode);

  // 底部 4 大分頁切換
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // 分頁一：搜尋、篩選與排序
  el['search-input'].addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    el['btn-clear-search'].classList.toggle('hidden', !e.target.value);
    renderLibrary();
  });

  el['btn-clear-search'].addEventListener('click', () => {
    state.filters.search = '';
    el['search-input'].value = '';
    el['btn-clear-search'].classList.add('hidden');
    renderLibrary();
  });

  el['sort-select'].addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    renderLibrary();
  });

  el['platform-filter-bar'].addEventListener('click', (e) => {
    const btn = e.target.closest('[data-platform]');
    if (!btn) return;
    state.filters.platform = btn.dataset.platform;
    renderLibrary();
  });

  el['status-filter-bar'].addEventListener('click', (e) => {
    const btn = e.target.closest('[data-status]');
    if (!btn) return;
    state.filters.status = btn.dataset.status;
    renderLibrary();
  });

  el['btn-empty-go-import'].addEventListener('click', () => switchTab('import'));

  // 書籍清單事件委派（點擊狀態切換鈕或卡片開詳情）
  el['book-list'].addEventListener('click', handleBookCardInteraction);
  el['category-accordion'].addEventListener('click', handleCategoryAccordionClick);

  // 分頁二：分類書架操作
  el['btn-run-ai-classify'].addEventListener('click', handleRunAiBatchClassify);
  el['btn-run-ai-merge-cats'].addEventListener('click', handleRunAiMergeCategories);
  el['btn-stop-ai-classify'].addEventListener('click', handleStopAiBatchClassify);
  el['btn-expand-all-cats'].addEventListener('click', () => toggleAllCategories(true));
  el['btn-collapse-all-cats'].addEventListener('click', () => toggleAllCategories(false));

  // 分頁三：匯入頁籤與操作
  document.querySelectorAll('[data-import-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchImportTab(btn.dataset.importTab));
  });

  // 截圖上傳與拖曳
  el['screenshot-input'].addEventListener('change', (e) => {
    handleScreenshotSelection(e.target.files);
    e.target.value = '';
  });

  const dropzone = el['screenshot-dropzone'];
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer && e.dataTransfer.files) {
      handleScreenshotSelection(e.dataTransfer.files);
    }
  });

  el['screenshot-thumbs'].addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-remove-img]');
    if (!removeBtn) return;
    const id = removeBtn.dataset.removeImg;
    state.screenshotFiles = state.screenshotFiles.filter((img) => img.id !== id);
    renderScreenshotThumbs();
  });

  el['btn-clear-screenshots'].addEventListener('click', () => {
    state.screenshotFiles = [];
    renderScreenshotThumbs();
    setStatusLine(el['screenshot-status'], '', '');
  });

  el['btn-parse-screenshots'].addEventListener('click', handleParseScreenshots);

  // 貼文字匯入
  el['btn-paste-clipboard'].addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        showToast('剪貼簿目前是空的', 'info');
        return;
      }
      el['import-text-input'].value = text;
      showToast('已從剪貼簿貼上內容', 'success');
    } catch (_) {
      showToast('瀏覽器阻擋自動讀取剪貼簿，請長按文字框手動貼上', 'error');
    }
  });

  el['btn-parse-text-ai'].addEventListener('click', handleParseTextWithAi);
  el['btn-parse-text-quick'].addEventListener('click', handleParseTextQuick);
  el['btn-clear-text-import'].addEventListener('click', () => {
    el['import-text-input'].value = '';
    setStatusLine(el['text-import-status'], '', '');
  });

  // 書籤抓取碼
  el['btn-copy-bookmarklet'].addEventListener('click', async () => {
    const href = el['bookmarklet-link'].getAttribute('href') || '';
    const ok = await copyTextToClipboard(href);
    showToast(ok ? '已複製書籤抓取碼！請依下方步驟貼到手機書籤網址' : '複製失敗，請展開原始碼手動複製', ok ? 'success' : 'error');
  });

  el['btn-toggle-bm-code'].addEventListener('click', () => {
    const hidden = el['bookmarklet-code-preview'].classList.toggle('hidden');
    el['btn-toggle-bm-code'].textContent = hidden ? '檢視原始碼' : '隱藏原始碼';
  });

  el['bookmarklet-link'].addEventListener('click', (e) => {
    e.preventDefault();
    showToast('請將此按鈕「拖曳」到瀏覽器上方書籤列，或在手機複製程式碼使用', 'info');
  });

  // 匯入預覽與去重列表事件
  el['btn-preview-select-all'].addEventListener('click', () => setPreviewSelection('all'));
  el['btn-preview-select-effective'].addEventListener('click', () => setPreviewSelection('effective'));
  el['btn-preview-select-none'].addEventListener('click', () => setPreviewSelection('none'));
  el['btn-preview-clear'].addEventListener('click', clearImportPreview);
  el['btn-confirm-import'].addEventListener('click', handleConfirmBatchImport);

  el['import-preview-list'].addEventListener('input', handlePreviewItemChange);
  el['import-preview-list'].addEventListener('change', handlePreviewItemChange);

  // 分頁四：設定頁面
  el['btn-save-gas'].addEventListener('click', () => {
    const url = cleanStr(el['input-gas-url'].value);
    if (url && !isValidHttpUrl(url)) {
      showToast('GAS 網址必須以 http:// 或 https:// 開頭', 'error');
      return;
    }
    state.config.gasUrl = url;
    if (url && state.demoMode) {
      state.demoMode = false;
    }
    saveConfig();
    showToast(url ? '已儲存 GAS 網址' : '已清除 GAS 網址', 'success');
  });

  el['btn-test-gas'].addEventListener('click', async () => {
    const url = cleanStr(el['input-gas-url'].value);
    if (!isValidHttpUrl(url)) {
      setStatusLine(el['gas-test-status'], '請先輸入正確的 GAS /exec 網址', 'error');
      return;
    }
    state.config.gasUrl = url;
    state.demoMode = false;
    saveConfig();
    setStatusLine(el['gas-test-status'], '正在連線 GAS 並同步資料…', 'info');
    const ok = await syncFromGas({ silent: true });
    if (ok) {
      setStatusLine(el['gas-test-status'], `連線成功！目前已載入 ${state.books.length} 本書籍。`, 'success');
    } else {
      setStatusLine(el['gas-test-status'], '連線失敗，請確認 GAS 已部署為「所有人可存取」且網址為 /exec 結尾。', 'error');
    }
  });

  el['btn-copy-share-url'].addEventListener('click', async () => {
    const url = cleanStr(el['input-gas-url'].value) || state.config.gasUrl;
    if (!isValidHttpUrl(url)) {
      showToast('請先填入有效的 GAS 網址', 'error');
      return;
    }
    const base = window.location.origin + window.location.pathname;
    const shareUrl = `${base}?gas=${encodeURIComponent(url)}`;
    const ok = await copyTextToClipboard(shareUrl);
    showToast(ok ? '已複製換機快速連結！在另一支手機打開即可免手動設定' : '複製失敗', ok ? 'success' : 'error');
  });

  el['btn-toggle-key-vis'].addEventListener('click', () => {
    const input = el['input-gemini-key'];
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    el['btn-toggle-key-vis'].textContent = isPass ? '隱藏' : '顯示';
  });

  el['select-gemini-model'].addEventListener('change', (e) => {
    const isCustom = e.target.value === 'custom';
    el['custom-model-row'].classList.toggle('hidden', !isCustom);
  });

  el['btn-save-gemini'].addEventListener('click', () => {
    saveGeminiConfigFromInputs();
    showToast('已儲存 Gemini AI 設定', 'success');
  });

  el['btn-test-gemini'].addEventListener('click', handleTestGemini);

  // 備份與快取管理
  el['btn-export-config'].addEventListener('click', () => {
    const payload = {
      exportedAt: formatNow(),
      type: 'ebook-shelf-config',
      config: state.config,
      theme: state.theme
    };
    downloadJsonFile(`ebook-shelf-config-${formatDateSlug()}.json`, payload);
    showToast('已匯出設定檔 JSON', 'success');
  });

  el['btn-import-config'].addEventListener('click', () => el['import-config-file'].click());
  el['import-config-file'].addEventListener('change', handleImportConfigFile);

  el['btn-export-books'].addEventListener('click', () => {
    const payload = {
      exportedAt: formatNow(),
      type: 'ebook-shelf-library',
      totalBooks: state.books.length,
      books: state.books,
      logs: state.logs
    };
    downloadJsonFile(`ebook-shelf-books-${formatDateSlug()}.json`, payload);
    showToast(`已匯出 ${state.books.length} 本藏書 JSON 備份`, 'success');
  });

  el['btn-clear-cache'].addEventListener('click', async () => {
    localStorage.removeItem(STORAGE_KEYS.CACHE);
    state.books = [];
    state.logs = [];
    state.syncedAt = '';
    renderAll();
    if (state.config.gasUrl && !state.demoMode) {
      await syncFromGas({ silent: false });
    } else {
      showToast('已清除本地快取', 'success');
    }
  });

  // 書籍詳情編輯視窗
  el['btn-close-book-modal'].addEventListener('click', closeBookModal);
  el['btn-cancel-book-modal'].addEventListener('click', closeBookModal);
  el['book-modal'].addEventListener('click', (e) => {
    if (e.target === el['book-modal']) closeBookModal();
  });

  el['edit-status-group'].addEventListener('click', (e) => {
    const btn = e.target.closest('[data-val]');
    if (!btn) return;
    setModalReadStatus(btn.dataset.val);
  });

  el['edit-rating-group'].addEventListener('click', (e) => {
    const starBtn = e.target.closest('[data-star]');
    if (!starBtn) return;
    setModalRating(Number(starBtn.dataset.star));
  });

  el['btn-clear-rating'].addEventListener('click', () => setModalRating(0));
  el['book-form'].addEventListener('submit', handleSaveBookForm);
  el['btn-delete-book'].addEventListener('click', handleDeleteCurrentBook);

  // AI 批次分類預覽視窗
  el['btn-close-ai-modal'].addEventListener('click', closeAiPreviewModal);
  el['btn-cancel-ai-modal'].addEventListener('click', closeAiPreviewModal);
  el['ai-preview-modal'].addEventListener('click', (e) => {
    if (e.target === el['ai-preview-modal']) closeAiPreviewModal();
  });
  el['btn-ai-select-all'].addEventListener('click', () => setAiProposalsSelected(true));
  el['btn-ai-select-none'].addEventListener('click', () => setAiProposalsSelected(false));
  el['ai-preview-list'].addEventListener('input', handleAiProposalFieldChange);
  el['ai-preview-list'].addEventListener('change', handleAiProposalFieldChange);
  el['btn-confirm-ai-update'].addEventListener('click', handleConfirmAiBatchUpdate);

  // AI 整理並合併重複分類預覽視窗
  el['btn-close-ai-merge-modal'].addEventListener('click', closeAiMergeModal);
  el['btn-cancel-ai-merge-modal'].addEventListener('click', closeAiMergeModal);
  el['ai-merge-modal'].addEventListener('click', (e) => {
    if (e.target === el['ai-merge-modal']) closeAiMergeModal();
  });
  el['btn-ai-merge-select-all'].addEventListener('click', () => setAiMergeSelected(true));
  el['btn-ai-merge-select-none'].addEventListener('click', () => setAiMergeSelected(false));
  el['ai-merge-list'].addEventListener('input', handleAiMergeFieldChange);
  el['ai-merge-list'].addEventListener('change', handleAiMergeFieldChange);
  el['btn-confirm-ai-merge'].addEventListener('click', handleConfirmAiMergeCategories);

  // Esc 關閉視窗
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!el['book-modal'].classList.contains('hidden')) closeBookModal();
    if (!el['ai-preview-modal'].classList.contains('hidden')) closeAiPreviewModal();
    if (!el['ai-merge-modal'].classList.contains('hidden')) closeAiMergeModal();
  });
}

function saveGeminiConfigFromInputs() {
  state.config.geminiKey = cleanStr(el['input-gemini-key'].value);
  const selected = el['select-gemini-model'].value;
  if (selected === 'custom') {
    state.config.geminiModel = cleanStr(el['input-gemini-model'].value) || DEFAULT_GEMINI_MODEL;
  } else {
    state.config.geminiModel = selected || DEFAULT_GEMINI_MODEL;
  }
  saveConfig();
}

// ==================== 分頁導覽 ====================

function switchTab(tabName) {
  const validTabs = ['library', 'categories', 'import', 'settings'];
  if (!validTabs.includes(tabName)) return;
  state.activeTab = tabName;

  validTabs.forEach((name) => {
    const view = el[`view-${name}`];
    if (view) view.classList.toggle('hidden', name !== tabName);
  });

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  if (tabName === 'categories') renderCategories();
  if (tabName === 'settings') renderLogs();
}

function switchImportTab(subTab) {
  const valid = ['screenshot', 'text', 'bookmarklet'];
  if (!valid.includes(subTab)) return;
  state.activeImportTab = subTab;

  valid.forEach((name) => {
    const panel = el[`import-panel-${name}`];
    if (panel) panel.classList.toggle('hidden', name !== subTab);
  });

  document.querySelectorAll('[data-import-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.importTab === subTab);
  });
}

// ==================== GAS API 通訊層 ====================

async function syncFromGas({ silent = false } = {}) {
  if (!state.config.gasUrl) return false;
  if (state.isSyncing) return false;

  state.isSyncing = true;
  el['btn-sync'].classList.add('is-spinning');
  el['sync-status'].textContent = '雲端同步中…';

  try {
    const res = await gasGet('getAllBooks');
    state.books = Array.isArray(res.books) ? res.books.map(normalizeBookRecord) : [];
    state.logs = Array.isArray(res.logs) ? res.logs : [];
    state.syncedAt = cleanStr(res.syncedAt) || formatNow();
    state.demoMode = false;

    persistCache();
    updateOnboardingVisibility();
    renderAll();

    if (!silent) {
      showToast(`雲端同步完成（共 ${state.books.length} 本）`, 'success');
    }
    return true;
  } catch (err) {
    renderSyncStatus();
    if (!silent) {
      showToast(`同步失敗：${err.message}`, 'error');
    }
    return false;
  } finally {
    state.isSyncing = false;
    el['btn-sync'].classList.remove('is-spinning');
  }
}

async function gasGet(action) {
  const base = state.config.gasUrl;
  if (!base) throw new Error('尚未設定 GAS Web App 網址');

  const separator = base.includes('?') ? '&' : '?';
  const url = `${base}${separator}action=${encodeURIComponent(action)}&_t=${Date.now()}`;

  const resp = await fetch(url, { method: 'GET', redirect: 'follow' });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const data = await resp.json();
  if (!data || data.ok === false) {
    throw new Error((data && data.error) || 'GAS 回傳錯誤');
  }
  return data;
}

/**
 * 呼叫 GAS doPost：
 * 嚴格使用 Content-Type: text/plain;charset=utf-8 避免瀏覽器發出 CORS OPTIONS 預檢請求
 */
async function gasPost(payload) {
  if (state.demoMode) {
    return simulateDemoGasPost(payload);
  }

  const base = state.config.gasUrl;
  if (!base) throw new Error('尚未設定 GAS Web App 網址，或可先啟用展示假資料模式');

  const resp = await fetch(base, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8'
    },
    body: JSON.stringify(payload),
    redirect: 'follow'
  });

  if (!resp.ok) {
    const err = new Error(`GAS 寫入失敗：HTTP ${resp.status}`);
    err.status = resp.status;
    err.code = 'GAS_HTTP_ERROR';
    throw err;
  }
  let data;
  try {
    data = await resp.json();
  } catch (_) {
    const err = new Error('GAS 回傳非有效 JSON（請檢查 GAS 部署權限）');
    err.code = 'GAS_JSON_ERROR';
    throw err;
  }
  if (!data || data.ok === false) {
    throw new Error((data && data.error) || 'GAS 寫入失敗');
  }
  return data;
}

// ==================== 全域渲染 ====================

function renderAll() {
  renderSyncStatus();
  renderLibrary();
  renderCategories();
  renderLogs();
  updateOnboardingVisibility();
}

function renderSyncStatus() {
  if (state.demoMode) {
    el['sync-status'].textContent = '預覽展示模式（本地假資料）';
    return;
  }
  if (!state.config.gasUrl) {
    el['sync-status'].textContent = state.books.length > 0 ? '僅顯示本地快取' : '尚未連線雲端';
    return;
  }
  if (state.syncedAt) {
    el['sync-status'].textContent = `最後同步：${state.syncedAt.slice(5, 16)}`;
  } else {
    el['sync-status'].textContent = '已連線 GAS（等待同步）';
  }
}

// ==================== 分頁一：我的書櫃 ====================

function renderLibrary() {
  const books = state.books;

  // 統計數據
  const totalCount = books.length;
  const multiCount = books.filter((b) => splitPlatforms(b.platforms).length > 1).length;
  const finishedCount = books.filter((b) => b.readStatus === '已讀完').length;
  const unclassifiedCount = books.filter((b) => !b.mainCategory || !b.summary).length;

  el['stat-total'].textContent = String(totalCount);
  el['stat-multi'].textContent = String(multiCount);
  el['stat-finished'].textContent = String(finishedCount);
  el['stat-unclassified'].textContent = String(unclassifiedCount);

  // 更新平台篩選膠囊數量
  const platCounts = { '全部': totalCount };
  PLATFORMS.forEach((p) => { platCounts[p] = 0; });
  books.forEach((b) => {
    splitPlatforms(b.platforms).forEach((p) => {
      if (platCounts[p] !== undefined) platCounts[p]++;
    });
  });

  el['platform-filter-bar'].querySelectorAll('[data-platform]').forEach((btn) => {
    const p = btn.dataset.platform;
    btn.classList.toggle('active', state.filters.platform === p);
    const countSpan = btn.querySelector('[data-count-plat]');
    if (countSpan) countSpan.textContent = String(platCounts[p] || 0);
  });

  el['status-filter-bar'].querySelectorAll('[data-status]').forEach((btn) => {
    btn.classList.toggle('active', state.filters.status === btn.dataset.status);
  });

  // 篩選與搜尋
  const filtered = getFilteredAndSortedBooks();
  el['library-result-count'].textContent = `顯示 ${filtered.length} / ${totalCount} 本書`;

  if (filtered.length === 0) {
    el['book-list'].innerHTML = '';
    el['library-empty'].classList.remove('hidden');
    if (totalCount > 0) {
      el['library-empty-title'].textContent = '找不到符合條件的書籍';
      el['library-empty-desc'].textContent = '試試清除搜尋關鍵字，或切換其他平台與閱讀狀態篩選條件。';
      el['btn-empty-go-import'].classList.add('hidden');
    } else {
      el['library-empty-title'].textContent = '書櫃裡還沒有書籍';
      el['library-empty-desc'].textContent = '你可以前往「匯入書籍」透過截圖、訂單文字或書籤抓取碼批次匯入藏書。';
      el['btn-empty-go-import'].classList.remove('hidden');
    }
    return;
  }

  el['library-empty'].classList.add('hidden');
  el['book-list'].innerHTML = filtered.map(renderBookCardHtml).join('');
}

function getFilteredAndSortedBooks() {
  const kw = state.filters.search.trim().toLowerCase();
  const platFilter = state.filters.platform;
  const statusFilter = state.filters.status;

  const list = state.books.filter((book) => {
    if (platFilter !== '全部') {
      const bookPlats = splitPlatforms(book.platforms);
      if (!bookPlats.includes(platFilter)) return false;
    }

    if (statusFilter === '未分類') {
      if (book.mainCategory && book.summary) return false;
    } else if (statusFilter !== '全部') {
      if (book.readStatus !== statusFilter) return false;
    }

    if (kw) {
      const haystack = [
        book.title,
        book.author,
        book.mainCategory,
        book.subCategory,
        book.tags,
        book.summary,
        book.notes,
        book.platforms
      ].join(' ').toLowerCase();
      if (!haystack.includes(kw)) return false;
    }

    return true;
  });

  const sortMode = state.filters.sort;
  list.sort((a, b) => {
    if (sortMode === 'titleAsc') {
      return a.title.localeCompare(b.title, 'zh-Hant');
    }
    if (sortMode === 'ratingDesc') {
      const diff = (Number(b.rating) || 0) - (Number(a.rating) || 0);
      if (diff !== 0) return diff;
    }
    if (sortMode === 'createdDesc') {
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    }
    return (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');
  });

  return list;
}

function renderBookCardHtml(book) {
  const plats = splitPlatforms(book.platforms);
  const platBadgesHtml = plats.length > 0
    ? plats.map((p) => `<span class="plat-badge ${getPlatformCssClass(p)}">${escapeHtml(p)}</span>`).join('')
    : '<span class="plat-badge plat-other">未指定平台</span>';

  const multiBadgeHtml = plats.length > 1
    ? '<span class="multi-plat-badge">多平台擁有</span>'
    : '';

  const statusClass = book.readStatus === '已讀完'
    ? 'status-finished'
    : (book.readStatus === '閱讀中' ? 'status-reading' : 'status-unread');

  const catHtml = book.mainCategory
    ? `<div class="book-cat-line">📂 ${escapeHtml(book.mainCategory)}${book.subCategory ? ' › ' + escapeHtml(book.subCategory) : ''}</div>`
    : '<div class="book-cat-line book-cat-empty">待分類（可於分類書架使用 AI 補齊）</div>';

  const ratingNum = Number(book.rating) || 0;
  const ratingHtml = ratingNum > 0
    ? `<span class="book-rating" aria-label="${ratingNum} 顆星">${'★'.repeat(ratingNum)}${'☆'.repeat(5 - ratingNum)}</span>`
    : '';

  const tagList = splitTags(book.tags).slice(0, 5);
  const tagsHtml = tagList.length > 0
    ? `<div class="book-tags">${tagList.map((t) => `<span class="tag-chip">#${escapeHtml(t)}</span>`).join('')}</div>`
    : '';

  const summaryHtml = book.summary
    ? `<p class="book-summary">${escapeHtml(book.summary)}</p>`
    : '';

  return `
    <article class="book-card" data-book-id="${escapeHtml(book.bookId)}" tabindex="0">
      <div class="book-card-top">
        <div class="book-platforms">
          ${platBadgesHtml}
          ${multiBadgeHtml}
        </div>
        <button type="button" class="status-toggle-btn ${statusClass}" data-action="cycle-status" data-book-id="${escapeHtml(book.bookId)}" title="點擊切換閱讀狀態">
          ${escapeHtml(book.readStatus || '未讀')}
        </button>
      </div>
      <h3 class="book-title">${escapeHtml(book.title)}</h3>
      <div class="book-author-row">
        <span>${book.author ? '作者：' + escapeHtml(book.author) : '作者待補'}</span>
        ${ratingHtml}
      </div>
      ${catHtml}
      ${summaryHtml}
      ${tagsHtml}
    </article>
  `;
}

async function handleBookCardInteraction(e) {
  const statusBtn = e.target.closest('[data-action="cycle-status"]');
  if (statusBtn) {
    e.stopPropagation();
    const bookId = statusBtn.dataset.bookId;
    await cycleBookReadStatus(bookId);
    return;
  }

  const card = e.target.closest('.book-card[data-book-id]');
  if (card) {
    const book = state.books.find((b) => b.bookId === card.dataset.bookId);
    if (book) openBookModal(book);
  }
}

async function cycleBookReadStatus(bookId) {
  const book = state.books.find((b) => b.bookId === bookId);
  if (!book) return;

  const prevStatus = book.readStatus || '未讀';
  const nextIdx = (READ_STATUS_CYCLE.indexOf(prevStatus) + 1) % READ_STATUS_CYCLE.length;
  const nextStatus = READ_STATUS_CYCLE[nextIdx];

  // 樂觀更新 UI
  book.readStatus = nextStatus;
  book.updatedAt = formatNow();
  renderLibrary();
  renderCategories();

  try {
    const res = await gasPost({ action: 'saveBook', book });
    if (res.book) {
      replaceLocalBook(normalizeBookRecord(res.book));
    }
    persistCache();
    renderAll();
    showToast(`《${book.title}》已切換為「${nextStatus}」`, 'success');
  } catch (err) {
    book.readStatus = prevStatus;
    renderAll();
    showToast(`狀態更新失敗：${err.message}`, 'error');
  }
}

// ==================== 書籍詳情與編輯 Modal ====================

function openBookModal(book) {
  const isNew = !book;
  el['book-modal-title'].textContent = isNew ? '新增電子書' : '編輯書籍與閱讀筆記';
  el['edit-book-id'].value = isNew ? '' : book.bookId;
  el['edit-title'].value = isNew ? '' : book.title;
  el['edit-author'].value = isNew ? '' : book.author;
  el['edit-main-cat'].value = isNew ? '' : book.mainCategory;
  el['edit-sub-cat'].value = isNew ? '' : book.subCategory;
  el['edit-tags'].value = isNew ? '' : book.tags;
  el['edit-summary'].value = isNew ? '' : book.summary;
  el['edit-notes'].value = isNew ? '' : book.notes;

  const platSet = new Set(isNew ? [] : splitPlatforms(book.platforms));
  el['edit-platforms-group'].querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.checked = platSet.has(cb.value);
  });

  setModalReadStatus(isNew ? '未讀' : (book.readStatus || '未讀'));
  setModalRating(isNew ? 0 : (Number(book.rating) || 0));

  if (isNew) {
    el['edit-meta-footer'].classList.add('hidden');
    el['btn-delete-book'].classList.add('hidden');
  } else {
    el['edit-meta-footer'].classList.remove('hidden');
    el['btn-delete-book'].classList.remove('hidden');
    el['meta-book-id'].textContent = `ID: ${book.bookId}`;
    el['meta-book-dates'].textContent = `更新：${book.updatedAt || book.createdAt || '-'}`;
  }

  el['book-modal'].classList.remove('hidden');
  el['edit-title'].focus();
}

function closeBookModal() {
  el['book-modal'].classList.add('hidden');
}

function setModalReadStatus(status) {
  state.modalStatus = READ_STATUS_CYCLE.includes(status) ? status : '未讀';
  el['edit-status-group'].querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.val === state.modalStatus);
  });
}

function setModalRating(rating) {
  state.modalRating = rating;
  el['edit-rating-group'].querySelectorAll('.star-btn').forEach((btn) => {
    const val = Number(btn.dataset.star);
    btn.classList.toggle('active', val <= rating);
  });
}

async function handleSaveBookForm(e) {
  e.preventDefault();
  const title = cleanStr(el['edit-title'].value);
  if (!title) {
    showToast('請輸入書名', 'error');
    return;
  }

  const selectedPlats = [];
  el['edit-platforms-group'].querySelectorAll('input[type="checkbox"]:checked').forEach((cb) => {
    selectedPlats.push(cb.value);
  });

  const payloadBook = {
    bookId: cleanStr(el['edit-book-id'].value),
    title,
    author: cleanStr(el['edit-author'].value),
    platforms: selectedPlats.join(','),
    mainCategory: cleanStr(el['edit-main-cat'].value),
    subCategory: cleanStr(el['edit-sub-cat'].value),
    tags: cleanStr(el['edit-tags'].value),
    summary: cleanStr(el['edit-summary'].value),
    readStatus: state.modalStatus,
    rating: state.modalRating > 0 ? state.modalRating : '',
    notes: cleanStr(el['edit-notes'].value)
  };

  setButtonBusy(el['btn-save-book'], true, '儲存中…');
  try {
    const res = await gasPost({ action: 'saveBook', book: payloadBook });
    const saved = normalizeBookRecord(res.book || payloadBook);
    replaceLocalBook(saved);
    state.syncedAt = res.syncedAt || formatNow();
    persistCache();
    renderAll();
    closeBookModal();
    showToast(res.mode === 'created' ? `已新增《${saved.title}》` : `已更新《${saved.title}》`, 'success');
  } catch (err) {
    showToast(`儲存失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-save-book'], false, '儲存變更');
  }
}

async function handleDeleteCurrentBook() {
  const bookId = cleanStr(el['edit-book-id'].value);
  const title = cleanStr(el['edit-title'].value);
  if (!bookId) return;

  if (!window.confirm(`確定要從書櫃刪除《${title}》嗎？此動作無法復原。`)) {
    return;
  }

  setButtonBusy(el['btn-delete-book'], true, '刪除中…');
  try {
    await gasPost({ action: 'deleteBook', bookId });
    state.books = state.books.filter((b) => b.bookId !== bookId);
    state.syncedAt = formatNow();
    persistCache();
    renderAll();
    closeBookModal();
    showToast(`已刪除《${title}》`, 'success');
  } catch (err) {
    showToast(`刪除失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-delete-book'], false, '刪除書籍');
  }
}

// ==================== 分頁二：分類書架與 AI 批次分類器 ====================

function renderCategories() {
  const pendingBooks = state.books.filter((b) => !b.mainCategory || !b.summary);
  el['ai-pending-count'].textContent = String(pendingBooks.length);
  el['active-model-badge'].textContent = state.config.geminiModel || DEFAULT_GEMINI_MODEL;

  if (state.books.length === 0) {
    el['category-accordion'].innerHTML = '';
    el['categories-empty'].classList.remove('hidden');
    return;
  }

  el['categories-empty'].classList.add('hidden');

  // 依主分類分組
  const groupsMap = new Map();
  state.books.forEach((book) => {
    const main = cleanStr(book.mainCategory) || '未分類';
    if (!groupsMap.has(main)) groupsMap.set(main, []);
    groupsMap.get(main).push(book);
  });

  // 排序：已分類依本數多到少，「未分類」排最後
  const entries = Array.from(groupsMap.entries()).sort((a, b) => {
    if (a[0] === '未分類') return 1;
    if (b[0] === '未分類') return -1;
    return b[1].length - a[1].length;
  });

  // 若尚未記錄任何展開狀態，預設展開第一個分類
  if (Object.keys(state.expandedCategories).length === 0 && entries.length > 0) {
    state.expandedCategories[entries[0][0]] = true;
  }

  el['category-accordion'].innerHTML = entries.map(([mainCat, catBooks]) => {
    const isOpen = Boolean(state.expandedCategories[mainCat]);

    // 計算子分類清單
    const subCountMap = new Map();
    catBooks.forEach((b) => {
      const sub = cleanStr(b.subCategory) || '一般';
      subCountMap.set(sub, (subCountMap.get(sub) || 0) + 1);
    });

    const activeSub = state.selectedSubCats[mainCat] || '全部';
    const subEntries = Array.from(subCountMap.entries()).sort((a, b) => b[1] - a[1]);

    const subPillsHtml = subEntries.length > 1
      ? `<div class="subcat-pills">
          <button type="button" class="pill pill-soft ${activeSub === '全部' ? 'active' : ''}" data-cat-sub="${escapeHtml(mainCat)}" data-sub-val="全部">全部 (${catBooks.length})</button>
          ${subEntries.map(([subName, cnt]) =>
            `<button type="button" class="pill pill-soft ${activeSub === subName ? 'active' : ''}" data-cat-sub="${escapeHtml(mainCat)}" data-sub-val="${escapeHtml(subName)}">${escapeHtml(subName)} (${cnt})</button>`
          ).join('')}
        </div>`
      : '';

    const visibleBooks = activeSub === '全部'
      ? catBooks
      : catBooks.filter((b) => (cleanStr(b.subCategory) || '一般') === activeSub);

    return `
      <div class="cat-accordion-item ${isOpen ? 'open' : ''}">
        <button type="button" class="cat-accordion-trigger" data-toggle-cat="${escapeHtml(mainCat)}" aria-expanded="${isOpen}">
          <span class="cat-trigger-left">
            <span>${mainCat === '未分類' ? '📦' : '📚'} ${escapeHtml(mainCat)}</span>
            <span class="cat-count-badge">${catBooks.length} 本</span>
          </span>
          <span class="cat-chevron">▼</span>
        </button>
        <div class="cat-accordion-body ${isOpen ? '' : 'hidden'}">
          ${subPillsHtml}
          <div class="cat-books-grid">
            ${visibleBooks.map(renderBookCardHtml).join('')}
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function handleCategoryAccordionClick(e) {
  const toggleBtn = e.target.closest('[data-toggle-cat]');
  if (toggleBtn) {
    const cat = toggleBtn.dataset.toggleCat;
    state.expandedCategories[cat] = !state.expandedCategories[cat];
    renderCategories();
    return;
  }

  const subBtn = e.target.closest('[data-cat-sub]');
  if (subBtn) {
    const mainCat = subBtn.dataset.catSub;
    state.selectedSubCats[mainCat] = subBtn.dataset.subVal;
    renderCategories();
    return;
  }

  handleBookCardInteraction(e);
}

function toggleAllCategories(expand) {
  const cats = new Set(state.books.map((b) => cleanStr(b.mainCategory) || '未分類'));
  cats.forEach((c) => {
    state.expandedCategories[c] = expand;
  });
  renderCategories();
}

function sleepWithCountdown(totalSeconds, onTick) {
  return new Promise((resolve) => {
    let remaining = Math.max(0, Math.ceil(totalSeconds));
    if (remaining === 0) {
      resolve();
      return;
    }
    if (onTick) onTick(remaining);

    let timerId = null;
    const finish = () => {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
      if (state.aiClassifySleepCancel === finish) {
        state.aiClassifySleepCancel = null;
      }
      resolve();
    };

    state.aiClassifySleepCancel = finish;
    timerId = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0 || state.aiClassifyStopRequested) {
        finish();
        return;
      }
      if (onTick) onTick(remaining);
    }, 1000);
  });
}

function handleStopAiBatchClassify() {
  if (!state.aiClassifyRunning) return;
  state.aiClassifyStopRequested = true;
  setButtonBusy(el['btn-stop-ai-classify'], true, '正在停止…');
  if (typeof state.aiClassifySleepCancel === 'function') {
    state.aiClassifySleepCancel();
  }
}

function applyBatchCategoryUpdatesToLocal(updates, nowStr) {
  updates.forEach((u) => {
    const target = state.books.find((b) => b.bookId === u.bookId);
    if (!target) return;
    if (!target.author && u.author) target.author = u.author;
    target.mainCategory = u.mainCategory;
    target.subCategory = u.subCategory;
    target.tags = u.tags;
    target.summary = u.summary;
    target.updatedAt = nowStr;
  });

  state.syncedAt = nowStr;
  persistCache();
  renderAll();
}

async function handleRunAiBatchClassify() {
  if (state.aiClassifyRunning) return;

  const targets = state.books.filter((b) => !b.mainCategory || !b.summary);
  if (targets.length === 0) {
    showToast('太棒了！目前所有書籍都已完成分類與簡介補齊', 'success');
    return;
  }

  if (!ensureGeminiKeyReady()) return;

  if (!state.demoMode && !state.config.gasUrl) {
    showToast('請先到「設定」頁面填入 GAS Web App 網址，才能即時存檔至 Google 試算表', 'error');
    switchTab('settings');
    return;
  }

  const progressBox = el['ai-classify-progress'];
  const progressText = el['ai-progress-text'];
  const progressPct = el['ai-progress-pct'];
  const progressFill = el['ai-progress-fill'];
  const progressError = el['ai-progress-error'];
  const stopBtn = el['btn-stop-ai-classify'];

  state.aiClassifyRunning = true;
  state.aiClassifyStopRequested = false;

  progressBox.classList.remove('hidden');
  setStatusLine(progressError, '', 'info');
  progressPct.textContent = '0%';
  progressFill.style.width = '0%';

  setButtonBusy(el['btn-run-ai-classify'], true, 'AI 分類接力中…');
  stopBtn.classList.remove('hidden');
  setButtonBusy(stopBtn, false, '⏸ 暫停／停止');

  const totalBooks = targets.length;
  const totalBatches = Math.ceil(totalBooks / AI_CLASSIFY_BATCH_SIZE);
  let completedBooks = 0;
  let currentBatchIdx = 0;

  try {
    for (let i = 0; i < totalBooks; i += AI_CLASSIFY_BATCH_SIZE) {
      if (state.aiClassifyStopRequested) break;

      const batchIdx = Math.floor(i / AI_CLASSIFY_BATCH_SIZE) + 1;
      currentBatchIdx = batchIdx;
      const chunk = targets.slice(i, i + AI_CLASSIFY_BATCH_SIZE);

      progressText.textContent = `正在分類第 ${batchIdx} / ${totalBatches} 批（已完成 ${completedBooks} / ${totalBooks} 本），呼叫 Gemini 分析中…`;

      let aiItems = null;
      for (let attempt = 0; attempt <= AI_CLASSIFY_MAX_429_RETRIES; attempt++) {
        if (state.aiClassifyStopRequested) break;
        try {
          aiItems = await classifyBookBatchWithGemini(chunk);
          if (!Array.isArray(aiItems) || aiItems.length === 0) {
            const emptyErr = new Error('JSON 解析失敗（AI 回傳空陣列）');
            emptyErr.code = 'JSON_PARSE_ERROR';
            throw emptyErr;
          }
          break;
        } catch (err) {
          if (err && err.status === 429 && attempt < AI_CLASSIFY_MAX_429_RETRIES) {
            setStatusLine(
              progressError,
              `第 ${batchIdx} / ${totalBatches} 批遭遇 429 請求過快（${err.message}），等待 ${AI_CLASSIFY_RETRY_429_SEC} 秒後自動重試（第 ${attempt + 1} / ${AI_CLASSIFY_MAX_429_RETRIES} 次）…`,
              'error'
            );
            await sleepWithCountdown(AI_CLASSIFY_RETRY_429_SEC, (sec) => {
              progressText.textContent = `第 ${batchIdx} / ${totalBatches} 批（已完成 ${completedBooks} / ${totalBooks} 本），429 限流等待 ${sec} 秒後重試（${attempt + 1}/${AI_CLASSIFY_MAX_429_RETRIES}）...`;
            });
            if (state.aiClassifyStopRequested) break;
            progressText.textContent = `正在分類第 ${batchIdx} / ${totalBatches} 批（已完成 ${completedBooks} / ${totalBooks} 本），重新呼叫 Gemini 中…`;
            continue;
          }
          throw err;
        }
      }

      if (state.aiClassifyStopRequested && !aiItems) break;

      const mapById = new Map(aiItems.map((item) => [cleanStr(item.bookId), item]));
      const updates = chunk.map((book, idx) => {
        const byId = mapById.get(book.bookId);
        const ai = byId || (aiItems.length === chunk.length ? aiItems[idx] : null) || {};
        const resolvedAuthor = cleanStr(ai.author);
        const mainCategory = normalizeMainCategory(ai.mainCategory || book.mainCategory);
        const subCategory =
          sanitizeSubCategory(ai.subCategory, mainCategory) ||
          sanitizeSubCategory(book.subCategory, mainCategory) ||
          '綜合';
        return {
          bookId: book.bookId,
          author: book.author || resolvedAuthor,
          overwriteAuthor: Boolean(!cleanStr(book.author) && resolvedAuthor),
          mainCategory,
          subCategory,
          tags: normalizeTags(ai.tags || book.tags),
          summary: cleanStr(ai.summary) || book.summary
        };
      });

      progressText.textContent = `正在分類第 ${batchIdx} / ${totalBatches} 批（已完成 ${completedBooks} / ${totalBooks} 本），即時寫入試算表中…`;

      const res = await gasPost({ action: 'batchUpdateCategories', updates });
      const nowStr = res.syncedAt || formatNow();
      applyBatchCategoryUpdatesToLocal(updates, nowStr);

      completedBooks += chunk.length;
      const pct = Math.round((completedBooks / totalBooks) * 100);
      progressPct.textContent = `${pct}%`;
      progressFill.style.width = `${pct}%`;
      setStatusLine(progressError, '', 'info');

      if (state.aiClassifyStopRequested) break;

      if (batchIdx < totalBatches) {
        await sleepWithCountdown(AI_CLASSIFY_COOLDOWN_SEC, (sec) => {
          progressText.textContent = `正在分類第 ${batchIdx + 1} / ${totalBatches} 批（已完成 ${completedBooks} / ${totalBooks} 本），冷卻 ${sec} 秒中...`;
        });
      }
    }

    if (state.aiClassifyStopRequested) {
      progressText.textContent = `已暫停／停止（已完成 ${completedBooks} / ${totalBooks} 本並即時存檔，下次可從未分類書籍繼續）`;
      showToast(`已停止自動分類，已安全儲存 ${completedBooks} 本進度`, 'info');
    } else {
      progressPct.textContent = '100%';
      progressFill.style.width = '100%';
      progressText.textContent = `全部分類完成！共完成 ${completedBooks} / ${totalBooks} 本並已寫入試算表。`;
      showToast(`已完成全部 ${completedBooks} 本書籍的 AI 分類與存檔！`, 'success');
    }
  } catch (err) {
    const errMsg = (err && err.message) ? err.message : '未知錯誤';
    progressText.textContent = `第 ${currentBatchIdx} / ${totalBatches} 批發生錯誤（已完成並存檔 ${completedBooks} / ${totalBooks} 本）`;
    setStatusLine(
      progressError,
      `第 ${currentBatchIdx} / ${totalBatches} 批失敗：${errMsg}（先前已完成並存檔 ${completedBooks} / ${totalBooks} 本，可稍後點擊按鈕繼續剩餘書籍）`,
      'error'
    );
    showToast(`AI 分類中斷：${errMsg}`, 'error');
  } finally {
    state.aiClassifyRunning = false;
    state.aiClassifyStopRequested = false;
    state.aiClassifySleepCancel = null;
    setButtonBusy(el['btn-run-ai-classify'], false, '✨ AI 自動分類與補齊簡介');
    stopBtn.classList.add('hidden');
    setButtonBusy(stopBtn, false, '⏸ 暫停／停止');
  }
}

function openAiPreviewModal() {
  renderAiPreviewList();
  el['ai-preview-modal'].classList.remove('hidden');
}

function closeAiPreviewModal() {
  el['ai-preview-modal'].classList.add('hidden');
}

function renderAiPreviewList() {
  const list = state.aiProposals;
  const checkedCount = list.filter((p) => p.selected).length;
  el['ai-preview-count'].textContent = `已勾選 ${checkedCount} / ${list.length} 本待寫入`;

  el['ai-preview-list'].innerHTML = list.map((item, idx) => {
    const normalizedMain = normalizeMainCategory(item.mainCategory);
    const mainOptions = MAIN_CATEGORY_NAMES.map((cat) =>
      `<option value="${escapeHtml(cat)}" ${normalizedMain === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`
    ).join('');

    return `
    <div class="ai-preview-card" data-ai-idx="${idx}">
      <input type="checkbox" class="preview-check" data-ai-field="selected" ${item.selected ? 'checked' : ''} />
      <div class="ai-preview-body">
        <div class="ai-preview-title">${escapeHtml(item.title)}</div>
        <div class="ai-preview-grid">
          <input type="text" class="input" data-ai-field="author" value="${escapeHtml(item.author)}" placeholder="作者" />
          <input type="text" class="input" data-ai-field="tags" value="${escapeHtml(item.tags)}" placeholder="標籤（逗號分隔）" />
          <select class="select" data-ai-field="mainCategory" aria-label="主分類">${mainOptions}</select>
          <input type="text" class="input" data-ai-field="subCategory" value="${escapeHtml(item.subCategory)}" placeholder="子分類（2～4字）" />
        </div>
        <textarea class="textarea" rows="2" data-ai-field="summary" placeholder="50 字簡介">${escapeHtml(item.summary)}</textarea>
      </div>
    </div>
  `;
  }).join('');
}

function setAiProposalsSelected(checked) {
  state.aiProposals.forEach((p) => { p.selected = checked; });
  renderAiPreviewList();
}

function handleAiProposalFieldChange(e) {
  const card = e.target.closest('[data-ai-idx]');
  if (!card) return;
  const idx = Number(card.dataset.aiIdx);
  const field = e.target.dataset.aiField;
  if (!field || !state.aiProposals[idx]) return;

  if (field === 'selected') {
    state.aiProposals[idx].selected = e.target.checked;
    const checkedCount = state.aiProposals.filter((p) => p.selected).length;
    el['ai-preview-count'].textContent = `已勾選 ${checkedCount} / ${state.aiProposals.length} 本待寫入`;
  } else {
    state.aiProposals[idx][field] = e.target.value;
  }
}

async function handleConfirmAiBatchUpdate() {
  const selected = state.aiProposals.filter((p) => p.selected);
  if (selected.length === 0) {
    showToast('請至少勾選一本要更新的書籍', 'error');
    return;
  }

  const updates = selected.map((item) => ({
    bookId: item.bookId,
    author: cleanStr(item.author),
    overwriteAuthor: Boolean(cleanStr(item.author) && !cleanStr(item.originalAuthor)),
    mainCategory: cleanStr(item.mainCategory),
    subCategory: cleanStr(item.subCategory),
    tags: normalizeTags(item.tags),
    summary: cleanStr(item.summary)
  }));

  setButtonBusy(el['btn-confirm-ai-update'], true, '寫入試算表中…');
  try {
    const res = await gasPost({ action: 'batchUpdateCategories', updates });
    const nowStr = res.syncedAt || formatNow();

    updates.forEach((u) => {
      const target = state.books.find((b) => b.bookId === u.bookId);
      if (!target) return;
      if (!target.author && u.author) target.author = u.author;
      target.mainCategory = u.mainCategory;
      target.subCategory = u.subCategory;
      target.tags = u.tags;
      target.summary = u.summary;
      target.updatedAt = nowStr;
    });

    state.syncedAt = nowStr;
    persistCache();
    renderAll();
    closeAiPreviewModal();
    showToast(`已完成批次更新 ${res.updatedCount || updates.length} 本書籍分類！`, 'success');
  } catch (err) {
    showToast(`寫入試算表失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-confirm-ai-update'], false, '確認寫入試算表');
  }
}

// ==================== AI 整理並合併重複分類（單次請求省額度） ====================

function normalizeCategoryComboKey(rawKey) {
  return cleanStr(rawKey)
    .replace(/\s*[>›＞]\s*/g, ' > ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectCategoryCombos(books) {
  const map = new Map();
  (Array.isArray(books) ? books : []).forEach((book) => {
    if (!book || !book.bookId) return;
    const origMain = cleanStr(book.mainCategory);
    if (!origMain) return;
    const origSub = cleanStr(book.subCategory);
    const key = `${origMain} > ${origSub || '（無子分類）'}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        origMain,
        origSub,
        affectedBookIds: []
      });
    }
    map.get(key).affectedBookIds.push(book.bookId);
  });
  return Array.from(map.values());
}

function buildMergeCategoriesPrompt(comboKeys) {
  const whitelistLines = MAIN_CATEGORY_WHITELIST.map((c) =>
    `- ${c.name}${c.desc ? `（含${c.desc}）` : ''}`
  );

  return [
    '你是一位資深台灣繁體中文圖書分類總編輯。',
    '以下是某個人電子書櫃目前所有不重複的「主分類 > 子分類」組合清單（不含任何書名明細）。',
    '請協助檢查並將同義、錯位、或重複的大類與子分類合併統一，回傳一份純 JSON 映射物件。',
    '',
    '【嚴格主分類白名單（禁止自創新大類）】',
    '映射後的「新主分類」**只能**從以下 10 個固定主分類中擇一，必須一字不差：',
    ...whitelistLines,
    '',
    '【合併規則】',
    '1. 輸出格式為純 JSON 物件，鍵為輸入的原字串「原主分類 > 原子分類」，值為「新主分類 > 新子分類」。',
    '2. 範例：{"商業理財 > 自我成長":"心理勵志 > 習慣養成","自我成長 > 時間管理":"心理勵志 > 時間管理"}',
    '3. 新主分類只能使用上述 10 個固定名稱之一；若原組合完全合規且不需合併，可以省略不輸出（或保留原值）。',
    '4. 同義子分類請統一成最自然精煉的名稱（2～4 個字），並嚴禁將這 10 個主分類名稱（或其中任何一個）拿來當成別的主分類底下的子分類。',
    '5. 不要輸出任何解釋文字或 Markdown 標記，只回傳 JSON 物件。',
    '',
    '【待整理的不重複分類組合清單】',
    JSON.stringify(comboKeys)
  ].join('\n');
}

function parseMergeCategoryMapping(rawResp, comboRecords) {
  const mappingObj = (rawResp && typeof rawResp === 'object' && !Array.isArray(rawResp))
    ? ((rawResp.mapping && typeof rawResp.mapping === 'object' && !Array.isArray(rawResp.mapping)) ? rawResp.mapping : rawResp)
    : {};

  // 建立正規化 key 對照表，容忍 AI 回傳 > 或 › 與空白差異
  const normalizedMap = new Map();
  Object.entries(mappingObj).forEach(([k, v]) => {
    if (typeof v !== 'string') return;
    normalizedMap.set(normalizeCategoryComboKey(k), cleanStr(v));
  });

  const proposals = [];
  comboRecords.forEach((rec) => {
    const rawTarget = normalizedMap.get(normalizeCategoryComboKey(rec.key));
    if (!rawTarget) return;

    const parts = rawTarget.split(/\s*[>›＞]\s*/);
    const parsedMain = cleanStr(parts[0]);
    const parsedSub = cleanStr(parts.slice(1).join(' '));
    if (!parsedMain) return;

    const targetMain = normalizeMainCategory(parsedMain);
    const cleanedSub = parsedSub === '（無子分類）' ? '' : parsedSub;
    const targetSub = sanitizeSubCategory(cleanedSub, targetMain) ||
      sanitizeSubCategory(rec.origSub, targetMain) ||
      '綜合';

    // 僅列出真正有變動的項目
    if (targetMain === rec.origMain && targetSub === rec.origSub) return;

    proposals.push({
      selected: true,
      key: rec.key,
      origMain: rec.origMain,
      origSub: rec.origSub,
      targetMain,
      targetSub,
      affectedBookIds: rec.affectedBookIds.slice(),
      affectedCount: rec.affectedBookIds.length
    });
  });

  proposals.sort((a, b) => b.affectedCount - a.affectedCount);
  return proposals;
}

async function handleRunAiMergeCategories() {
  if (state.aiClassifyRunning) {
    showToast('AI 自動分類接力進行中，請先暫停或等待完成', 'info');
    return;
  }

  const comboRecords = collectCategoryCombos(state.books);
  if (comboRecords.length === 0) {
    showToast('目前書櫃尚無已分類資料可供整理', 'info');
    return;
  }

  if (!ensureGeminiKeyReady()) return;

  const progressBox = el['ai-classify-progress'];
  const progressText = el['ai-progress-text'];
  const progressPct = el['ai-progress-pct'];
  const progressFill = el['ai-progress-fill'];
  const progressError = el['ai-progress-error'];

  progressBox.classList.remove('hidden');
  setStatusLine(progressError, '', 'info');
  progressText.textContent = `正在傳送 ${comboRecords.length} 組不重複分類給 Gemini 分析（僅 1 次請求）…`;
  progressPct.textContent = '50%';
  progressFill.style.width = '50%';
  setButtonBusy(el['btn-run-ai-merge-cats'], true, 'AI 整理分析中…');

  try {
    const comboKeys = comboRecords.map((r) => r.key);
    const prompt = buildMergeCategoriesPrompt(comboKeys);
    const rawResp = await callGeminiApi([{ text: prompt }], { temperature: 0.1 });

    progressText.textContent = '分析完成，正在比對變動項目…';
    progressPct.textContent = '100%';
    progressFill.style.width = '100%';

    const proposals = parseMergeCategoryMapping(rawResp, comboRecords);
    if (proposals.length === 0) {
      showToast('目前所有分類皆已符合規範，無需合併！', 'success');
      return;
    }

    state.aiMergeProposals = proposals;
    openAiMergeModal();
  } catch (err) {
    showToast(`AI 分類整理失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-run-ai-merge-cats'], false, '🧹 AI 整理並合併重複分類');
    setTimeout(() => progressBox.classList.add('hidden'), 1200);
  }
}

function openAiMergeModal() {
  renderAiMergeList();
  el['ai-merge-modal'].classList.remove('hidden');
}

function closeAiMergeModal() {
  el['ai-merge-modal'].classList.add('hidden');
}

function updateAiMergeSummaryCounts() {
  const list = state.aiMergeProposals;
  const selected = list.filter((p) => p.selected);
  const affectedBookIdSet = new Set();
  selected.forEach((p) => {
    p.affectedBookIds.forEach((id) => affectedBookIdSet.add(id));
  });
  el['ai-merge-subtitle'].textContent = `共偵測到 ${list.length} 項可合併或修正的分類組合，確認後一次批次寫入試算表。`;
  el['ai-merge-count'].textContent = `已勾選 ${selected.length} / ${list.length} 項規則・影響 ${affectedBookIdSet.size} 本書`;
}

function renderAiMergeList() {
  const list = state.aiMergeProposals;
  el['ai-merge-list'].innerHTML = list.map((item, idx) => {
    const targetMain = normalizeMainCategory(item.targetMain);
    const mainOptions = MAIN_CATEGORY_NAMES.map((cat) =>
      `<option value="${escapeHtml(cat)}" ${targetMain === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`
    ).join('');
    const origSubLabel = item.origSub || '（無子分類）';

    return `
      <div class="merge-preview-card" data-merge-idx="${idx}">
        <input type="checkbox" class="preview-check" data-merge-field="selected" ${item.selected ? 'checked' : ''} />
        <div class="merge-preview-body">
          <div class="merge-row-from">
            <span class="merge-origin-label">${escapeHtml(item.origMain)} › ${escapeHtml(origSubLabel)}</span>
            <span class="merge-impact-badge">影響 ${item.affectedCount} 本</span>
          </div>
          <div class="merge-row-to">
            <span class="merge-arrow" aria-hidden="true">→</span>
            <select class="select" data-merge-field="targetMain" aria-label="目標主分類">${mainOptions}</select>
            <input type="text" class="input" data-merge-field="targetSub" value="${escapeHtml(item.targetSub)}" placeholder="目標子分類（2～4字）" />
          </div>
        </div>
      </div>
    `;
  }).join('');

  updateAiMergeSummaryCounts();
}

function setAiMergeSelected(checked) {
  state.aiMergeProposals.forEach((p) => { p.selected = checked; });
  renderAiMergeList();
}

function handleAiMergeFieldChange(e) {
  const card = e.target.closest('[data-merge-idx]');
  if (!card) return;
  const idx = Number(card.dataset.mergeIdx);
  const field = e.target.dataset.mergeField;
  if (!field || !state.aiMergeProposals[idx]) return;

  if (field === 'selected') {
    state.aiMergeProposals[idx].selected = e.target.checked;
    updateAiMergeSummaryCounts();
  } else {
    state.aiMergeProposals[idx][field] = e.target.value;
  }
}

async function handleConfirmAiMergeCategories() {
  const selected = state.aiMergeProposals.filter((p) => p.selected);
  if (selected.length === 0) {
    showToast('請至少勾選一項要套用的合併規則', 'error');
    return;
  }

  const updatesById = new Map();
  selected.forEach((rule) => {
    const mainCategory = normalizeMainCategory(rule.targetMain);
    const subCategory = sanitizeSubCategory(rule.targetSub, mainCategory) || '綜合';
    rule.affectedBookIds.forEach((bookId) => {
      const book = state.books.find((b) => b.bookId === bookId);
      if (!book) return;
      if (book.mainCategory === mainCategory && book.subCategory === subCategory) return;
      // 僅傳送 mainCategory 與 subCategory，保留後端原有 author、tags、summary
      updatesById.set(bookId, {
        bookId,
        mainCategory,
        subCategory
      });
    });
  });

  const updates = Array.from(updatesById.values());
  if (updates.length === 0) {
    showToast('勾選的規則與目前分類相同，無需寫入', 'info');
    closeAiMergeModal();
    return;
  }

  setButtonBusy(el['btn-confirm-ai-merge'], true, '寫入試算表中…');
  try {
    const res = await gasPost({ action: 'batchUpdateCategories', updates });
    const nowStr = res.syncedAt || formatNow();

    updates.forEach((u) => {
      const target = state.books.find((b) => b.bookId === u.bookId);
      if (!target) return;
      target.mainCategory = u.mainCategory;
      target.subCategory = u.subCategory;
      target.updatedAt = nowStr;
    });

    state.selectedSubCats = {};
    state.syncedAt = nowStr;
    persistCache();
    renderAll();
    closeAiMergeModal();
    showToast(`已完成分類合併，共更新 ${res.updatedCount || updates.length} 本書籍！`, 'success');
  } catch (err) {
    showToast(`套用合併失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-confirm-ai-merge'], false, '確認套用');
  }
}

// ==================== 分頁三：四合一匯入中心 ====================

async function handleScreenshotSelection(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
  if (files.length === 0) return;

  const remainingSlots = MAX_SCREENSHOTS - state.screenshotFiles.length;
  if (remainingSlots <= 0) {
    showToast(`單次最多選取 ${MAX_SCREENSHOTS} 張截圖`, 'error');
    return;
  }

  const picked = files.slice(0, remainingSlots);
  if (files.length > remainingSlots) {
    showToast(`已達上限 ${MAX_SCREENSHOTS} 張，僅載入前 ${remainingSlots} 張`, 'info');
  }

  setStatusLine(el['screenshot-status'], '正在壓縮圖片以節省傳輸流量…', 'info');

  try {
    for (const file of picked) {
      const compressed = await compressImageFile(file, 1600, 0.85);
      state.screenshotFiles.push({
        id: 'IMG_' + Math.random().toString(36).slice(2, 9),
        name: file.name,
        ...compressed
      });
    }
    renderScreenshotThumbs();
    setStatusLine(el['screenshot-status'], `已就緒 ${state.screenshotFiles.length} 張截圖，點擊上方按鈕開始 AI 辨識。`, 'success');
  } catch (err) {
    setStatusLine(el['screenshot-status'], `圖片讀取失敗：${err.message}`, 'error');
  }
}

function renderScreenshotThumbs() {
  const list = state.screenshotFiles;
  el['btn-parse-screenshots'].disabled = list.length === 0;
  el['btn-clear-screenshots'].classList.toggle('hidden', list.length === 0);
  el['screenshot-thumbs'].classList.toggle('hidden', list.length === 0);

  el['screenshot-thumbs'].innerHTML = list.map((img) => `
    <div class="thumb-item">
      <img src="${img.previewUrl}" alt="${escapeHtml(img.name)}" />
      <span class="thumb-size">${img.sizeKB}KB</span>
      <button type="button" class="thumb-remove" data-remove-img="${img.id}" aria-label="移除圖片">✕</button>
    </div>
  `).join('');
}

async function handleParseScreenshots() {
  if (state.screenshotFiles.length === 0) return;
  if (!ensureGeminiKeyReady()) return;

  const defaultPlatform = el['screenshot-platform-select'].value;
  setButtonBusy(el['btn-parse-screenshots'], true, 'AI 辨識中…');

  const extracted = [];
  const totalBatches = Math.ceil(state.screenshotFiles.length / SCREENSHOT_BATCH_SIZE);

  try {
    for (let i = 0; i < state.screenshotFiles.length; i += SCREENSHOT_BATCH_SIZE) {
      const batchNo = Math.floor(i / SCREENSHOT_BATCH_SIZE) + 1;
      const chunk = state.screenshotFiles.slice(i, i + SCREENSHOT_BATCH_SIZE);
      setStatusLine(
        el['screenshot-status'],
        `正在辨識第 ${batchNo} / ${totalBatches} 批截圖（共 ${state.screenshotFiles.length} 張）…`,
        'info'
      );

      const items = await parseScreenshotsWithGemini(chunk, defaultPlatform);
      extracted.push(...items);
    }

    if (extracted.length === 0) {
      setStatusLine(el['screenshot-status'], '未能從截圖中辨識出書籍資訊，請確認截圖畫面是否包含書名。', 'error');
      return;
    }

    setStatusLine(el['screenshot-status'], `成功辨識 ${extracted.length} 筆書籍，請於下方預覽清單確認匯入！`, 'success');
    loadIntoImportPreview(extracted, '截圖辨識', defaultPlatform || inferDominantPlatform(extracted));
  } catch (err) {
    setStatusLine(el['screenshot-status'], `辨識失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-parse-screenshots'], false, '✨ AI 辨識截圖書單');
  }
}

async function handleParseTextWithAi() {
  const rawText = cleanStr(el['import-text-input'].value);
  if (!rawText) {
    showToast('請先貼上書櫃或訂單信文字', 'error');
    return;
  }
  if (!ensureGeminiKeyReady()) return;

  const platformHint = el['text-platform-select'].value;
  setButtonBusy(el['btn-parse-text-ai'], true, 'AI 萃取中…');
  setStatusLine(el['text-import-status'], '正在呼叫 Gemini 過濾訂單雜訊並萃取書單…', 'info');

  try {
    const items = await parseRawTextWithGemini(rawText, platformHint);
    if (items.length === 0) {
      setStatusLine(el['text-import-status'], 'AI 未能在文字中找到書名資料，請確認內容是否包含書籍清單。', 'error');
      return;
    }

    setStatusLine(el['text-import-status'], `已萃取出 ${items.length} 本書籍，請於下方預覽清單確認！`, 'success');
    loadIntoImportPreview(items, '貼文字萃取', platformHint || inferDominantPlatform(items));
  } catch (err) {
    setStatusLine(el['text-import-status'], `萃取失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-parse-text-ai'], false, '✨ AI 智慧萃取書單');
  }
}

function handleParseTextQuick() {
  const rawText = cleanStr(el['import-text-input'].value);
  if (!rawText) {
    showToast('請先貼上書籤抓取碼產生的書單或條列書名', 'error');
    return;
  }

  const manualPlatform = el['text-platform-select'].value;
  const parsed = quickParseStructuredText(rawText, manualPlatform);

  if (parsed.books.length === 0) {
    setStatusLine(el['text-import-status'], '無法以快速格式解析，若內容為雜亂訂單信或網頁全文，建議改點「✨ AI 智慧萃取書單」。', 'error');
    return;
  }

  const method = parsed.fromBookmarklet ? '書籤小工具' : '快速文字解析';
  setStatusLine(el['text-import-status'], `快速解析完成，共 ${parsed.books.length} 本書（平台：${parsed.platformHint || '未指定'}）。`, 'success');
  loadIntoImportPreview(parsed.books, method, parsed.platformHint || inferDominantPlatform(parsed.books));
}

function quickParseStructuredText(rawText, fallbackPlatform) {
  let detectedPlatform = normalizeSinglePlatform(fallbackPlatform);
  let fromBookmarklet = false;

  // 若為 JSON 陣列格式直接解析
  if (rawText.startsWith('[') || rawText.startsWith('{')) {
    try {
      const json = JSON.parse(rawText);
      const arr = Array.isArray(json) ? json : (Array.isArray(json.books) ? json.books : []);
      if (arr.length > 0) {
        const books = arr
          .filter((x) => x && cleanStr(x.title))
          .map((x) => ({
            title: cleanStr(x.title),
            author: cleanStr(x.author),
            platform: normalizeSinglePlatform(x.platform) || detectedPlatform
          }));
        return { books, platformHint: detectedPlatform, fromBookmarklet: false };
      }
    } catch (_) {
      // 續行純文字解析
    }
  }

  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const books = [];

  for (const line of lines) {
    if (line.startsWith('#EBOOK_SHELF_IMPORT')) {
      fromBookmarklet = true;
      continue;
    }
    if (line.toLowerCase().startsWith('@platform:')) {
      const p = normalizeSinglePlatform(line.slice(10));
      if (p) detectedPlatform = p;
      continue;
    }

    // 支援「書名 | 作者」或「書名 - 作者」或純「書名」
    let title = line.replace(/^\d+[.)、]\s*/, '').replace(/^[-•*]\s*/, '');
    let author = '';
    if (title.includes('|')) {
      const parts = title.split('|');
      title = cleanStr(parts[0]);
      author = cleanStr(parts.slice(1).join(' '));
    } else if (title.includes('\t')) {
      const parts = title.split('\t');
      title = cleanStr(parts[0]);
      author = cleanStr(parts[1]);
    } else if (/\s+[-–—]\s+/.test(title)) {
      const parts = title.split(/\s+[-–—]\s+/);
      if (parts.length === 2 && parts[1].length <= 32) {
        title = cleanStr(parts[0]);
        author = cleanStr(parts[1]);
      }
    }

    if (title) {
      books.push({
        title,
        author,
        platform: detectedPlatform
      });
    }
  }

  return {
    books,
    platformHint: detectedPlatform,
    fromBookmarklet
  };
}

// ==================== 跨平台去重與預覽清單 ====================

function loadIntoImportPreview(rawItems, importMethod, platformHint) {
  state.lastImportMethod = importMethod;
  state.lastPlatformHint = platformHint || '';

  // 先建立同批次去重，避免 AI 或畫面抓到兩筆完全相同的書名
  const seenBatch = new Set();
  const dedupedRaw = [];
  for (const item of rawItems) {
    const title = cleanStr(item.title);
    if (!title) continue;
    const plat = normalizeSinglePlatform(item.platform || platformHint);
    const key = `${normalizeFullTitle(title)}::${plat}`;
    if (seenBatch.has(key)) continue;
    seenBatch.add(key);
    dedupedRaw.push({
      tempId: 'IMP_' + Math.random().toString(36).slice(2, 9),
      title,
      author: cleanStr(item.author),
      platform: plat || '博客來',
      mainCategory: cleanStr(item.mainCategory),
      subCategory: cleanStr(item.subCategory),
      tags: cleanStr(item.tags),
      summary: cleanStr(item.summary),
      selected: true
    });
  }

  state.importPreview = dedupedRaw;
  recomputePreviewDedupeStatus();
  renderImportPreview();

  el['import-preview-panel'].classList.remove('hidden');
  el['import-preview-panel'].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function recomputePreviewDedupeStatus() {
  state.importPreview.forEach((item) => {
    const existing = findExistingBookByTitle(item.title);
    if (!existing) {
      item.dedupeStatus = 'new';
      item.existingBook = null;
      item.mergedPlatformsPreview = item.platform;
      return;
    }

    const existingPlats = splitPlatforms(existing.platforms);
    if (item.platform && !existingPlats.includes(item.platform)) {
      item.dedupeStatus = 'merge';
      item.existingBook = existing;
      item.mergedPlatformsPreview = [...existingPlats, item.platform].join(',');
    } else {
      item.dedupeStatus = 'same';
      item.existingBook = existing;
      item.mergedPlatformsPreview = existing.platforms;
      item.selected = false;
    }
  });
}

function renderImportPreview() {
  const list = state.importPreview;
  if (list.length === 0) {
    el['import-preview-panel'].classList.add('hidden');
    return;
  }

  const newCnt = list.filter((i) => i.dedupeStatus === 'new').length;
  const mergeCnt = list.filter((i) => i.dedupeStatus === 'merge').length;
  const sameCnt = list.filter((i) => i.dedupeStatus === 'same').length;
  const checkedCnt = list.filter((i) => i.selected).length;

  el['import-preview-summary'].textContent =
    `共解析 ${list.length} 本：🆕 新書 ${newCnt} 本、🔀 跨平台合併 ${mergeCnt} 本、⚪ 同平台已存在 ${sameCnt} 本`;
  el['import-checked-count'].textContent = `已勾選 ${checkedCnt} 本`;

  el['import-preview-list'].innerHTML = list.map((item, idx) => {
    let badgeHtml = '<span class="dedupe-badge dedupe-new">🆕 新書建檔</span>';
    if (item.dedupeStatus === 'merge') {
      badgeHtml = `<span class="dedupe-badge dedupe-merge">🔀 跨平台合併（原 ${escapeHtml(item.existingBook.platforms)} → ${escapeHtml(item.mergedPlatformsPreview)}）</span>`;
    } else if (item.dedupeStatus === 'same') {
      badgeHtml = `<span class="dedupe-badge dedupe-same">⚪ 書櫃已有此書（${escapeHtml(item.existingBook.platforms)}）</span>`;
    }

    const platOptions = PLATFORMS.map((p) =>
      `<option value="${p}" ${item.platform === p ? 'selected' : ''}>${p}</option>`
    ).join('');

    return `
      <div class="preview-item ${item.dedupeStatus === 'same' ? 'is-dup' : ''}" data-preview-idx="${idx}">
        <input type="checkbox" class="preview-check" data-preview-field="selected" ${item.selected ? 'checked' : ''} />
        <div class="preview-fields">
          <div class="preview-badge-row">${badgeHtml}</div>
          <div class="preview-inputs-grid">
            <input type="text" class="input" data-preview-field="title" value="${escapeHtml(item.title)}" placeholder="書名" />
            <input type="text" class="input" data-preview-field="author" value="${escapeHtml(item.author)}" placeholder="作者（選填）" />
            <select class="select" data-preview-field="platform">${platOptions}</select>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function handlePreviewItemChange(e) {
  const row = e.target.closest('[data-preview-idx]');
  if (!row) return;
  const idx = Number(row.dataset.previewIdx);
  const field = e.target.dataset.previewField;
  const item = state.importPreview[idx];
  if (!item || !field) return;

  if (field === 'selected') {
    item.selected = e.target.checked;
    el['import-checked-count'].textContent = `已勾選 ${state.importPreview.filter((i) => i.selected).length} 本`;
    return;
  }

  item[field] = e.target.value;
  if (field === 'title' || field === 'platform') {
    recomputePreviewDedupeStatus();
    if (field === 'platform') renderImportPreview();
  }
}

function setPreviewSelection(mode) {
  state.importPreview.forEach((item) => {
    if (mode === 'all') item.selected = true;
    else if (mode === 'none') item.selected = false;
    else item.selected = item.dedupeStatus !== 'same';
  });
  renderImportPreview();
}

function clearImportPreview() {
  state.importPreview = [];
  el['import-preview-panel'].classList.add('hidden');
}

async function handleConfirmBatchImport() {
  const chosen = state.importPreview.filter((i) => i.selected && cleanStr(i.title));
  if (chosen.length === 0) {
    showToast('請至少勾選一本要匯入的書籍', 'error');
    return;
  }

  const booksPayload = chosen.map((item) => ({
    title: cleanStr(item.title),
    author: cleanStr(item.author),
    platform: item.platform,
    mainCategory: cleanStr(item.mainCategory),
    subCategory: cleanStr(item.subCategory),
    tags: cleanStr(item.tags),
    summary: cleanStr(item.summary)
  }));

  setButtonBusy(el['btn-confirm-import'], true, '寫入試算表中…');
  try {
    const res = await gasPost({
      action: 'batchImportBooks',
      importMethod: state.lastImportMethod,
      platformHint: state.lastPlatformHint || inferDominantPlatform(booksPayload),
      books: booksPayload
    });

    if (state.demoMode) {
      persistCache();
      renderAll();
    } else {
      await syncFromGas({ silent: true });
    }

    clearImportPreview();
    showToast(
      `匯入成功！新增 ${res.addedCount || 0} 本、跨平台合併 ${res.mergedCount || 0} 本`,
      'success'
    );
    switchTab('library');
  } catch (err) {
    showToast(`批次匯入失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-confirm-import'], false, '確認匯入已勾選書籍');
  }
}

// ==================== 跨平台書名去重引擎 (對齊 Code.gs) ====================

function findExistingBookByTitle(incomingTitle) {
  const fullKey = normalizeFullTitle(incomingTitle);
  for (const book of state.books) {
    if (normalizeFullTitle(book.title) === fullKey && fullKey) {
      return book;
    }
  }

  const mainKey = extractMainTitle(incomingTitle);
  if (!mainKey || mainKey.length < 2) return null;

  const incomingVol = extractVolumeToken(incomingTitle);
  for (const book of state.books) {
    if (extractMainTitle(book.title) !== mainKey) continue;
    const candidateVol = extractVolumeToken(book.title);
    if ((incomingVol || candidateVol) && incomingVol !== candidateVol) {
      continue;
    }
    return book;
  }
  return null;
}

function normalizeFullTitle(title) {
  let s = toHalfWidthAscii(cleanStr(title));
  s = stripStoreNoiseTags(s);
  return s.replace(/[\s\u3000]+/g, '').toLowerCase();
}

function extractMainTitle(title) {
  let s = toHalfWidthAscii(cleanStr(title));
  s = stripStoreNoiseTags(s);
  const parts = s.split(/(?:[:：—–─|｜／/]|\s+-\s+|\s+－\s+|－)/);
  let mainPart = (parts[0] || '').trim();
  mainPart = mainPart.replace(
    /[\(（\[【][^\)）\]】]*(?:電子書|暢銷|紀念版|增訂版|修訂版|最新版|新版|典藏版|珍藏版|繁體中文版|中文版|全譯本|精裝|平裝|特裝|限定版|改版)[^\)）\]】]*[\)）\]】]/gi,
    ''
  );
  return mainPart.replace(/[\s\u3000]+/g, '').toLowerCase();
}

function stripStoreNoiseTags(str) {
  return String(str || '').replace(
    /[\(（\[【]\s*(?:電子書|e-?book|epub|pdf|版式|流式|試閱版?)\s*[\)）\]】]/gi,
    ''
  );
}

function extractVolumeToken(title) {
  const s = toHalfWidthAscii(cleanStr(title));
  const explicitMatch = s.match(/(?:第\s*(\d+|[一二三四五六七八九十]+)\s*[集冊卷部話回篇]|(?:vol\.?|part|no\.?)\s*(\d+))/i);
  if (explicitMatch) {
    return (explicitMatch[1] || explicitMatch[2] || '').toLowerCase();
  }
  const bracketMatch = s.match(/[\(（\[【]\s*(?:0*(\d+)|([上中下前後]))\s*[集冊卷部]?\s*[\)）\]】]/);
  if (bracketMatch) {
    return (bracketMatch[1] || bracketMatch[2] || '').toLowerCase();
  }
  const trailingMatch = s.match(/[\s\u3000]+(?:([上中下])|0*(\d{1,3}))$/);
  if (trailingMatch) {
    return (trailingMatch[1] || trailingMatch[2] || '').toLowerCase();
  }
  return '';
}

function toHalfWidthAscii(str) {
  return String(str || '').replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
  );
}

// ==================== Gemini API 整合層 ====================

function ensureGeminiKeyReady() {
  if (!state.config.geminiKey) {
    showToast('請先到「設定」頁面填入 Google Gemini API Key', 'error');
    switchTab('settings');
    return false;
  }
  return true;
}

async function callGeminiApi(parts, { temperature = 0.2, maxOutputTokens } = {}) {
  const apiKey = state.config.geminiKey;
  const model = state.config.geminiModel || DEFAULT_GEMINI_MODEL;
  if (!apiKey) throw new Error('尚未設定 Gemini API Key');

  const generationConfig = {
    temperature,
    responseMimeType: 'application/json'
  };
  if (maxOutputTokens) {
    generationConfig.maxOutputTokens = maxOutputTokens;
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig
    })
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const apiMsg = (data && data.error && data.error.message) ? data.error.message : (resp.statusText || '未知錯誤');
    if (resp.status === 429) {
      const err = new Error(`HTTP 429 請求過快或配額受限（${apiMsg}）`);
      err.status = 429;
      err.code = 'RATE_LIMIT';
      throw err;
    }
    if (resp.status === 400 || resp.status === 403) {
      const err = new Error(`HTTP ${resp.status} API Key 或模型設定無效（${apiMsg}）`);
      err.status = resp.status;
      err.code = 'AUTH_OR_MODEL';
      throw err;
    }
    const err = new Error(`HTTP ${resp.status}（${apiMsg}）`);
    err.status = resp.status;
    err.code = 'HTTP_ERROR';
    throw err;
  }

  return extractJsonFromGeminiResponse(data);
}

function extractJsonFromGeminiResponse(data) {
  const candidates = data && data.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    const err = new Error('Gemini 未回傳任何候選結果');
    err.code = 'EMPTY_RESPONSE';
    throw err;
  }

  const parts = (candidates[0].content && candidates[0].content.parts) || [];
  const rawText = parts.map((p) => p.text || '').join('\n').trim();
  if (!rawText) {
    const err = new Error('Gemini 回傳內容為空');
    err.code = 'EMPTY_RESPONSE';
    throw err;
  }

  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (firstErr) {
    // 嘗試從文字中擷取最外層 JSON 陣列或物件
    const match = cleaned.match(/(\[[\s\S]*\]|\{[\s\S]*\})/);
    if (match) {
      try {
        return JSON.parse(match[1]);
      } catch (secondErr) {
        const reasonNote = candidates[0].finishReason === 'MAX_TOKENS' ? '（輸出達上限被截斷）' : '';
        const err = new Error(`JSON 解析失敗${reasonNote}（${secondErr.message}）`);
        err.code = 'JSON_PARSE_ERROR';
        throw err;
      }
    }
    const reasonNote = candidates[0].finishReason === 'MAX_TOKENS' ? '（輸出達上限被截斷）' : '';
    const err = new Error(`JSON 解析失敗${reasonNote}（${firstErr.message}）`);
    err.code = 'JSON_PARSE_ERROR';
    throw err;
  }
}

async function parseScreenshotsWithGemini(images, defaultPlatform) {
  const prompt = [
    '你是一位專門辨識電子書書櫃與購買訂單截圖的資料萃取助手。',
    '請仔細辨識附帶圖片中出現的每一本書籍，輸出純 JSON 陣列（不要其他說明文字）。',
    '每個元素格式：{"title":"書名","author":"作者(若圖片沒顯示請給空字串)","platform":"平台名稱"}。',
    'platform 請標準化為以下五個之一："博客來"、"Kobo"、"Pubu"、"Readmoo"、"Hami書城"。',
    defaultPlatform
      ? `若圖片中無法辨識是哪個平台，platform 請填入 "${defaultPlatform}"。`
      : '若圖片中無法確定平台，platform 請給空字串 ""。',
    '請濾除介面按鈕、價錢、百分比進度、日期、頁碼、閱讀狀態等非書名文字；書名請盡量完整保留（包含副標題）。'
  ].join('\n');

  const parts = [{ text: prompt }];
  images.forEach((img) => {
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64
      }
    });
  });

  const parsed = await callGeminiApi(parts, { temperature: 0.1 });
  const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.books) ? parsed.books : []);
  return arr
    .filter((item) => item && cleanStr(item.title))
    .map((item) => ({
      title: cleanStr(item.title),
      author: cleanStr(item.author),
      platform: normalizeSinglePlatform(item.platform) || normalizeSinglePlatform(defaultPlatform)
    }));
}

async function parseRawTextWithGemini(rawText, platformHint) {
  const prompt = [
    '你是一位電子書訂單與網頁複製文字整理專家。',
    '使用者貼上了一段從電子書平台（博客來、Kobo、Pubu、Readmoo 讀墨、Hami 書城）或購買確認信複製的雜亂文字。',
    '請過濾掉訂單編號、金額、折扣碼、發票資訊、頁尾版權、按鈕字樣與閱讀進度，僅萃取出真正的書籍列表，輸出純 JSON 陣列。',
    '每個元素格式：{"title":"乾淨書名","author":"作者(無則空字串)","platform":"平台名稱"}。',
    'platform 請標準化為："博客來"、"Kobo"、"Pubu"、"Readmoo"、"Hami書城"（無法判斷時給空字串）。',
    platformHint ? `使用者指定來源平台為："${platformHint}"，若個別項目未標明平台請套用此值。` : '',
    '',
    '--- 以下為原始貼上文字 ---',
    rawText.slice(0, 28000)
  ].join('\n');

  const parsed = await callGeminiApi([{ text: prompt }], { temperature: 0.1 });
  const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.books) ? parsed.books : []);
  return arr
    .filter((item) => item && cleanStr(item.title))
    .map((item) => ({
      title: cleanStr(item.title),
      author: cleanStr(item.author),
      platform: normalizeSinglePlatform(item.platform) || normalizeSinglePlatform(platformHint)
    }));
}

function buildClassifyPrompt(booksChunk, extraProposals = []) {
  const inputPayload = booksChunk.map((b, idx) => {
    const row = { i: idx, t: b.title };
    if (b.author) row.a = b.author;
    return row;
  });

  const whitelistLines = MAIN_CATEGORY_WHITELIST.map((c) =>
    `- ${c.name}${c.desc ? `（含${c.desc}）` : ''}`
  );

  const existingSubs = collectExistingSubCategories(state.books, extraProposals);
  const groupedSubLines = MAIN_CATEGORY_NAMES
    .filter((name) => existingSubs.byMain[name].length > 0)
    .map((name) => `- ${name}：${existingSubs.byMain[name].join('、')}`);

  const subMemorySection = existingSubs.allUnique.length > 0
    ? [
        '【目前書櫃已存在的子分類清單（請優先沿用，避免同義詞分裂）】',
        ...groupedSubLines,
        `（全書櫃既有子分類總覽：${existingSubs.allUnique.join('、')}）`
      ].join('\n')
    : '【目前書櫃已存在的子分類清單】\n目前書櫃尚無既有子分類，請建立簡短 2～4 字的子分類。';

  return [
    '你是一位資深台灣繁體中文書店編輯與知識圖書分類師。',
    '請為以下書籍清單進行繁體中文分類與核心簡介補齊，僅回傳精簡純 JSON 陣列（長度與輸入一致，不要多餘文字）。',
    '',
    '【嚴格主分類白名單（禁止自創新大類）】',
    'c（主分類）**只能**從以下 10 個固定主分類中擇一，必須一字不差（不得增刪字詞、不得自創任何其他大類）：',
    ...whitelistLines,
    '',
    subMemorySection,
    '',
    '請使用以下精簡欄位鍵名以節省輸出長度：',
    '- i: 對應輸入的整數編號（必須與輸入完全一致）',
    '- a: 作者（僅當輸入缺少作者且能確定時補台灣常見譯名，否則給 ""）',
    `- c: 主分類，只能填入以下其中一個值：${MAIN_CATEGORY_NAMES.join(' / ')}`,
    '- sc: 子分類，請優先沿用上方「目前書櫃已存在的子分類清單」中合適的名稱；只有真的沒有合適的才建立簡短的新子分類（2～4 個字）。嚴禁把任何固定主分類名稱拿來當成（自己或別的）主分類底下的子分類（例如不可出現「商業理財 > 自我成長」或「商業理財 > 心理勵志」）。',
    '- tg: 3～4 個繁體中文標籤，以半形逗號分隔（如："台股,波段交易,風險控管"）',
    '- s: 約 40～55 字的繁體中文核心簡介（精煉客觀，不超過 60 字）',
    '',
    '待分類清單：',
    JSON.stringify(inputPayload)
  ].join('\n');
}

async function classifyBookBatchWithGemini(booksChunk) {
  const prompt = buildClassifyPrompt(booksChunk);
  const parsed = await callGeminiApi([{ text: prompt }], { temperature: 0.2, maxOutputTokens: 8192 });
  const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.books) ? parsed.books : []);

  return arr.map((item, idx) => {
    if (!item || typeof item !== 'object') return null;
    const rawIdx = item.i !== undefined ? Number(item.i) : NaN;
    const matchedBook = Number.isInteger(rawIdx) && booksChunk[rawIdx]
      ? booksChunk[rawIdx]
      : (arr.length === booksChunk.length ? booksChunk[idx] : null);
    const resolvedBookId = cleanStr(item.bookId || item.id) || (matchedBook ? matchedBook.bookId : '');
    return {
      bookId: resolvedBookId,
      author: cleanStr(item.a !== undefined ? item.a : item.author),
      mainCategory: cleanStr(item.c !== undefined ? item.c : item.mainCategory),
      subCategory: cleanStr(item.sc !== undefined ? item.sc : item.subCategory),
      tags: item.tg !== undefined ? item.tg : (item.tags || ''),
      summary: cleanStr(item.s !== undefined ? item.s : item.summary)
    };
  }).filter(Boolean);
}

async function handleTestGemini() {
  saveGeminiConfigFromInputs();
  if (!state.config.geminiKey) {
    setStatusLine(el['gemini-test-status'], '請先輸入 Gemini API Key', 'error');
    return;
  }

  setButtonBusy(el['btn-test-gemini'], true, '測試中…');
  setStatusLine(el['gemini-test-status'], `正在測試模型 ${state.config.geminiModel}…`, 'info');

  try {
    const res = await callGeminiApi(
      [{ text: '請回傳 JSON：{"ok":true,"message":"Gemini連線正常"}' }],
      { temperature: 0 }
    );
    if (res && (res.ok || res.message)) {
      setStatusLine(el['gemini-test-status'], `連線成功！模型 ${state.config.geminiModel} 回應正常。`, 'success');
    } else {
      setStatusLine(el['gemini-test-status'], '連線成功，已收到有效 JSON 回應。', 'success');
    }
  } catch (err) {
    setStatusLine(el['gemini-test-status'], `測試失敗：${err.message}`, 'error');
  } finally {
    setButtonBusy(el['btn-test-gemini'], false, '測試 Gemini API');
  }
}

// ==================== 圖片壓縮工具 (最長邊 1600px, JPEG 0.85) ====================

async function compressImageFile(file, maxEdge = 1600, quality = 0.85) {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);

  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;

  if (width > maxEdge || height > maxEdge) {
    if (width >= height) {
      height = Math.round((height * maxEdge) / width);
      width = maxEdge;
    } else {
      width = Math.round((width * maxEdge) / height);
      height = maxEdge;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  const jpegDataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = jpegDataUrl.split(',')[1] || '';
  const sizeKB = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));

  return {
    base64,
    mimeType: 'image/jpeg',
    previewUrl: jpegDataUrl,
    sizeKB
  };
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('無法讀取檔案'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('圖片格式不支援'));
    img.src = src;
  });
}

// ==================== 書籤抓取碼 (Bookmarklet) 生成器 ====================

function buildBookmarkletCode() {
  // 使用獨立函式序列化為 IIFE，確保語法完全正確且易於維護
  const runner = function () {
    try {
      var scrollTop = window.pageYOffset || document.documentElement.scrollTop || (document.body ? document.body.scrollTop : 0) || 0;
      var viewH = window.innerHeight || document.documentElement.clientHeight || 0;
      var docH = Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
      var notAtBottom = docH > viewH + 100 && (scrollTop + viewH) < (docH - 120);
      if (notAtBottom) {
        if (!confirm('偵測到網頁捲軸尚未滑到底部。\n若數量少於總數，請先將網頁捲動至最底部讓所有書籍載入後再點一次。\n\n按「確定」繼續抓取，按「取消」先回去捲動頁面。')) {
          return;
        }
      }

      var h = location.hostname.toLowerCase();
      var platform = '';
      if (h.indexOf('books.com.tw') !== -1) platform = '博客來';
      else if (h.indexOf('kobo.com') !== -1) platform = 'Kobo';
      else if (h.indexOf('pubu.com.tw') !== -1) platform = 'Pubu';
      else if (h.indexOf('readmoo.com') !== -1) platform = 'Readmoo';
      else if (h.indexOf('hamibook.com.tw') !== -1) platform = 'Hami書城';

      var clean = function (s) {
        return String(s || '').replace(/\s+/g, ' ').trim();
      };

      var isValidTitle = function (s) {
        var title = clean(s);
        if (!title || title.length < 2 || title.length > 140) return false;
        if (/^(全部|下載|閱讀|試閱|購物車|搜尋|登入|登出|我的書櫃|下一頁|上一頁|確定|取消|電子書|立即閱讀|開始閱讀|線上閱讀|加入書單|收藏|更多|詳情|查看詳情|載入中|loading)$/i.test(title)) return false;
        if (/^[(（\[]?\s*(此?商品)?已?(下架|絕版|停售|停止販售|停止銷售|無法購買|暫無商品)\s*[)）\]]?$/i.test(title)) return false;
        if (/^((NT\$|NTD|\$|￥|¥)\s*\d+([.,]\d+)?|\d+([.,]\d+)?\s*(元|折|%|頁|本))$/i.test(title)) return false;
        return true;
      };

      var isMeaninglessAlt = function (s) {
        var val = clean(s);
        if (!val) return true;
        return /^(封面|書封|圖片|商品圖|商品圖片|無封面|無圖片|無封面圖片|預設封面|預設圖片|封面圖|封面圖片|book\s*cover|no\s*image|placeholder|logo|icon|banner|廣告|博客來|books\.com\.tw)$/i.test(val);
      };

      var items = [];
      var seen = {};
      var detectedCount = 0;
      var filteredCount = 0;

      var pushItem = function (t, a) {
        var title = clean(t);
        var author = clean(a).replace(/^作者[：:]\s*/, '');
        if (!isValidTitle(title)) {
          filteredCount++;
          return;
        }
        var key = title.toLowerCase();
        if (seen[key]) {
          filteredCount++;
          return;
        }
        seen[key] = true;
        items.push({ title: title, author: author });
      };

      var dedupeCards = function (raw) {
        var noWrappers = [];
        for (var i = 0; i < raw.length; i++) {
          var childCount = 0;
          for (var j = 0; j < raw.length; j++) {
            if (i !== j && raw[i].contains(raw[j])) childCount++;
          }
          if (childCount < 2) noWrappers.push(raw[i]);
        }
        var out = [];
        for (var k = 0; k < noWrappers.length; k++) {
          var isDescendant = false;
          for (var m = 0; m < noWrappers.length; m++) {
            if (k !== m && noWrappers[m].contains(noWrappers[k])) {
              isDescendant = true;
              break;
            }
          }
          if (!isDescendant) out.push(noWrappers[k]);
        }
        return out;
      };

      var isSubPartClass = function (cls) {
        return /(^|[\s_-])(list|wrap|wrapper|container|shelf|grid|header|footer|nav|menu|cover|img|image|thumb|thumbnail|title|name|author|price|btn|button|status|badge|tag|icon|info|desc|meta|detail|txt|text|action|actions|ctrl|control|tool|tools|link|links|opt|option|pager|pagination)($|[\s_-])/i.test(cls);
      };

      var collectBooksComCards = function () {
        var raw = [];
        var coreNodes = document.querySelectorAll('.book_item, .book-item, .book_card, .book-card, .ebook_item, .ebook-item, .table-td, li.item, .item');
        for (var i = 0; i < coreNodes.length; i++) {
          raw.push(coreNodes[i]);
        }
        var bookNodes = document.querySelectorAll('[class*="book"]');
        for (var j = 0; j < bookNodes.length; j++) {
          var bn = bookNodes[j];
          if (/^(IMG|A|SPAN|P|H[1-6]|SCRIPT|STYLE|SVG|PATH|BUTTON|INPUT)$/.test(bn.tagName)) continue;
          if (isSubPartClass(String(bn.className || ''))) continue;
          raw.push(bn);
        }
        var prodLinks = document.querySelectorAll('a[href*="books.com.tw/products/"], a[href*="/products/"]');
        for (var k = 0; k < prodLinks.length; k++) {
          var pl = prodLinks[k];
          var card = (pl.closest && pl.closest('.book_item, .book-item, .book_card, .book-card, .ebook_item, .ebook-item, .table-td, li.item, .item, li, tr, article')) || pl.parentElement;
          if (card && card !== document.body && card !== document.documentElement) {
            raw.push(card);
          }
        }
        var uniq = [];
        for (var u = 0; u < raw.length; u++) {
          if (uniq.indexOf(raw[u]) === -1) uniq.push(raw[u]);
        }
        return dedupeCards(uniq);
      };

      var pickTextFromNodes = function (nodes, authorEl, allowTitleAttr) {
        for (var i = 0; i < nodes.length; i++) {
          var node = nodes[i];
          if (authorEl && (node === authorEl || authorEl.contains(node))) continue;
          var textVal = clean(node.textContent);
          if (isValidTitle(textVal)) return textVal;
          if (allowTitleAttr) {
            var titleAttr = clean(node.getAttribute('title'));
            if (isValidTitle(titleAttr)) return titleAttr;
          }
        }
        return '';
      };

      var extractBooksPrimaryTitle = function (card, authorEl) {
        var found = pickTextFromNodes(
          card.querySelectorAll('h4 a, h3 a, .title a, .book_title a, .book-title a, [class*="title"] a'),
          authorEl,
          true
        );
        if (found) return found;

        found = pickTextFromNodes(
          card.querySelectorAll('a[href*="books.com.tw/products/"], a[href*="/products/"]'),
          authorEl,
          false
        );
        if (found) return found;

        found = pickTextFromNodes(
          card.querySelectorAll('h4, h3, .title, .book_title, .book-title, [class*="title"]'),
          authorEl,
          true
        );
        if (found) return found;

        return '';
      };

      var extractBooksFallbackTitle = function (card, authorEl) {
        var imgs = card.querySelectorAll('img[alt]');
        for (var i = 0; i < imgs.length; i++) {
          var altVal = clean(imgs[i].getAttribute('alt'));
          if (!isMeaninglessAlt(altVal) && isValidTitle(altVal)) return altVal;
        }

        var authorTxt = authorEl ? clean(authorEl.textContent).replace(/^作者[：:]\s*/, '') : '';
        var rawLines = String(card.innerText || card.textContent || '').split(/\r?\n/);
        var bestLine = '';
        for (var j = 0; j < rawLines.length; j++) {
          var line = clean(rawLines[j]);
          if (!line) continue;
          if (authorTxt && line === authorTxt) continue;
          if (/^(作者|出版社|出版日期|購買日期|到期日|狀態|分類|定價|優惠價|價格)[：:]/i.test(line)) continue;
          if (isMeaninglessAlt(line) || !isValidTitle(line)) continue;
          if (line.length > bestLine.length) bestLine = line;
        }
        return bestLine;
      };

      var tryCardSelectors = function (cardSel, titleSel, authorSel) {
        var cards = document.querySelectorAll(cardSel);
        for (var i = 0; i < cards.length; i++) {
          var card = cards[i];
          detectedCount++;
          var tEl = card.querySelector(titleSel);
          var aEl = authorSel ? card.querySelector(authorSel) : null;
          pushItem(tEl ? (tEl.textContent || tEl.getAttribute('title')) : '', aEl ? aEl.textContent : '');
        }
      };

      if (platform === '博客來') {
        var booksCards = collectBooksComCards();
        for (var bc = 0; bc < booksCards.length; bc++) {
          var bCard = booksCards[bc];
          detectedCount++;
          var bAuthorEl = bCard.querySelector('.author, [class*="author"]');
          var titleText = extractBooksPrimaryTitle(bCard, bAuthorEl);
          if (!titleText) {
            titleText = extractBooksFallbackTitle(bCard, bAuthorEl);
          }
          pushItem(titleText, bAuthorEl ? bAuthorEl.textContent : '');
        }

        var origCards = document.querySelectorAll('.book_item, .item, .table-td, li.item, [class*="book"]');
        for (var oc = 0; oc < origCards.length; oc++) {
          var oCard = origCards[oc];
          var oAuthorEl = oCard.querySelector('.author, [class*="author"]');
          var oTitle = extractBooksPrimaryTitle(oCard, oAuthorEl);
          if (oTitle && !seen[oTitle.toLowerCase()]) {
            detectedCount++;
            pushItem(oTitle, oAuthorEl ? oAuthorEl.textContent : '');
          }
        }

        var allProdLinks = document.querySelectorAll('a[href*="books.com.tw/products/"], a[href*="/products/"]');
        for (var ap = 0; ap < allProdLinks.length; ap++) {
          var pLink = allProdLinks[ap];
          var pTitle = clean(pLink.textContent);
          if (isValidTitle(pTitle) && !seen[pTitle.toLowerCase()]) {
            detectedCount++;
            var pCard = (pLink.closest && pLink.closest('.book_item, .book-item, .item, li, tr, article')) || pLink.parentElement;
            var pAuthorEl = pCard ? pCard.querySelector('.author, [class*="author"]') : null;
            pushItem(pTitle, pAuthorEl ? pAuthorEl.textContent : '');
          }
        }
      } else if (platform === 'Kobo') {
        tryCardSelectors('.library-book, .book-item, [data-testid*="book"], .item-wrapper', '.title, h2, h3, [data-testid*="title"]', '.author, .contributor-name, [data-testid*="author"]');
      } else if (platform === 'Pubu') {
        tryCardSelectors('.book-box, .book-item, .product-item, .library-item', '.book-title, .title, h3, h4, a[title]', '.author, .book-author');
      } else if (platform === 'Readmoo') {
        tryCardSelectors('.library-item, .book-item, .moo-book, [class*="BookItem"], .item', '.title, .book-title, [class*="title"], h3, h4', '.author, [class*="author"]');
      } else if (platform === 'Hami書城') {
        tryCardSelectors('.book_list li, .book-item, .mybook_list li, .item', '.book_name, .title, h3, h4, a[title]', '.author, .book_author');
      }

      if (items.length === 0) {
        var nodes = document.querySelectorAll('[class*="book"] [class*="title"], [class*="Book"] [class*="Title"], h3 a, h4 a, .book-title, .book_title');
        if (nodes.length > 0) {
          detectedCount = 0;
          filteredCount = 0;
          for (var j = 0; j < nodes.length; j++) {
            detectedCount++;
            pushItem(nodes[j].textContent || nodes[j].getAttribute('title'), '');
          }
        }
      }

      var statsText = '共偵測到 ' + detectedCount + ' 個項目（已過濾 ' + filteredCount + ' 個無效項目）';

      if (items.length === 0) {
        alert('在此頁面未偵測到有效書籍清單，' + statsText + '。\n建議確認已登入「我的書櫃」頁面並往下捲動載入書籍，或改用「截圖／貼文字匯入」。');
        return;
      }

      var lines = ['#EBOOK_SHELF_IMPORT', '@platform: ' + (platform || '未指定')];
      for (var k = 0; k < items.length; k++) {
        lines.push(items[k].author ? (items[k].title + ' | ' + items[k].author) : items[k].title);
      }
      var output = lines.join('\n');

      var showFallbackBox = function (txt) {
        var old = document.getElementById('__ebook_bm_box');
        if (old) old.remove();
        var box = document.createElement('div');
        box.id = '__ebook_bm_box';
        box.style.cssText = 'position:fixed;inset:12px 12px auto 12px;z-index:2147483647;background:#fffdf9;color:#2b2118;border:2px solid #8c4f2b;border-radius:14px;padding:14px;box-shadow:0 12px 32px rgba(0,0,0,0.3);font-family:sans-serif;';
        var p = document.createElement('div');
        p.style.cssText = 'font-weight:700;margin-bottom:8px;font-size:14px;';
        p.textContent = '已抓到 ' + items.length + ' 本書（' + (platform || '自動偵測') + '），' + statsText + '。請全選複製並貼回電子書櫃 App：';
        var ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.cssText = 'width:100%;height:140px;font-size:12px;padding:8px;box-sizing:border-box;border:1px solid #ccc;border-radius:8px;';
        var btn = document.createElement('button');
        btn.textContent = '關閉';
        btn.style.cssText = 'margin-top:8px;padding:6px 14px;background:#8c4f2b;color:#fff;border:none;border-radius:8px;font-weight:700;';
        btn.onclick = function () { box.remove(); };
        box.appendChild(p);
        box.appendChild(ta);
        box.appendChild(btn);
        document.body.appendChild(box);
        ta.select();
      };

      var tryLegacyCopy = function (txt) {
        var ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var copied = false;
        try { copied = document.execCommand('copy'); } catch (e) {}
        document.body.removeChild(ta);
        return copied;
      };

      var successAlert = '已抓到 ' + items.length + ' 本書（' + (platform || '自動偵測') + '），' + statsText + '。\n已複製到剪貼簿，請切回書櫃 App 貼上！';

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(output).then(function () {
          alert(successAlert);
        }).catch(function () {
          if (tryLegacyCopy(output)) {
            alert(successAlert);
          } else {
            showFallbackBox(output);
          }
        });
      } else if (tryLegacyCopy(output)) {
        alert(successAlert);
      } else {
        showFallbackBox(output);
      }
    } catch (err) {
      alert('書籤抓取發生錯誤：' + (err && err.message ? err.message : err));
    }
  };

  return 'javascript:(' + runner.toString().replace(/\s+/g, ' ').trim() + ')();';
}

function initBookmarkletUI() {
  const code = buildBookmarkletCode();
  el['bookmarklet-link'].setAttribute('href', code);
  el['bookmarklet-code-preview'].textContent = code;
}

// ==================== 歷史匯入紀錄與設定匯入 ====================

function renderLogs() {
  const logs = state.logs;
  if (!Array.isArray(logs) || logs.length === 0) {
    el['import-logs-list'].innerHTML = '<p class="muted-text">尚無匯入紀錄</p>';
    return;
  }

  el['import-logs-list'].innerHTML = logs.slice(0, 20).map((log) => `
    <div class="log-item">
      <div class="log-main">
        <span class="log-title">${escapeHtml(log.importMethod || '匯入')} ${log.platformHint ? '· ' + escapeHtml(log.platformHint) : ''}</span>
        <span class="log-meta">${escapeHtml(log.createdAt || '')} · ${escapeHtml(log.logId || '')}</span>
      </div>
      <div class="log-stats">
        <span class="dedupe-badge dedupe-new">新增 ${Number(log.addedCount) || 0}</span>
        <span class="dedupe-badge dedupe-merge">合併 ${Number(log.mergedCount) || 0}</span>
        <span class="dedupe-badge dedupe-same">原始 ${Number(log.rawCount) || 0}</span>
      </div>
    </div>
  `).join('');
}

async function handleImportConfigFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const cfg = parsed.config || parsed;
    if (!cfg || typeof cfg !== 'object') {
      throw new Error('設定檔格式不正確');
    }

    if (typeof cfg.gasUrl === 'string') state.config.gasUrl = cleanStr(cfg.gasUrl);
    if (typeof cfg.geminiKey === 'string') state.config.geminiKey = cleanStr(cfg.geminiKey);
    if (typeof cfg.geminiModel === 'string') state.config.geminiModel = normalizeGeminiModel(cfg.geminiModel);
    if (parsed.theme === 'dark' || parsed.theme === 'light') {
      applyTheme(parsed.theme);
    }

    state.demoMode = false;
    saveConfig();
    showToast('已匯入設定檔！', 'success');

    if (state.config.gasUrl) {
      await syncFromGas({ silent: false });
    }
  } catch (err) {
    showToast(`匯入設定失敗：${err.message}`, 'error');
  }
}

// ==================== 展示假資料模式 (Demo Mode) ====================

function enterDemoMode() {
  state.demoMode = true;
  state.syncedAt = formatNow();
  state.books = [
    {
      bookId: 'DEMO_BK_001',
      title: '原子習慣：細微改變帶來巨大成就的實證法則',
      author: '詹姆斯・克利爾',
      platforms: 'Readmoo,博客來',
      mainCategory: '心理勵志',
      subCategory: '習慣養成',
      tags: '行為設計,自我成長,效率',
      summary: '揭示每天進步百分之一的複利效應，透過提示、渴望、回應與獎賞四步驟建立好習慣。',
      readStatus: '已讀完',
      rating: 5,
      notes: '兩分鐘法則與環境設計非常實用，已實際套用到每日閱讀習慣。',
      createdAt: '2026-11-10 10:15:00',
      updatedAt: '2026-12-01 21:30:00'
    },
    {
      bookId: 'DEMO_BK_002',
      title: '投資最重要的事：一本股神巴菲特讀了兩遍的書',
      author: '霍華德・馬克斯',
      platforms: 'Kobo',
      mainCategory: '商業理財',
      subCategory: '價值投資',
      tags: '風險控管,市場週期,逆向思考',
      summary: '橡樹資本創辦人深度剖析第二層思考、市場週期與風險控制的核心投資哲學。',
      readStatus: '閱讀中',
      rating: 5,
      notes: '第二層思考：不只看公司好不好，還要看市場定價已經反映了多少預期。',
      createdAt: '2026-11-15 14:20:00',
      updatedAt: '2026-12-05 18:10:00'
    },
    {
      bookId: 'DEMO_BK_003',
      title: '致富心態：關於財富、貪婪與幸福的20堂理財課',
      author: '摩根・豪瑟',
      platforms: 'Pubu,Kobo',
      mainCategory: '商業理財',
      subCategory: '投資心法',
      tags: '理財心理,複利,長期主義',
      summary: '用故事說明理財成功與智商無關，而是取決於面對風險、貪婪與耐心的行為心理。',
      readStatus: '已讀完',
      rating: 5,
      notes: '',
      createdAt: '2026-11-18 09:00:00',
      updatedAt: '2026-11-28 20:00:00'
    },
    {
      bookId: 'DEMO_BK_004',
      title: '晶片戰爭：矽時代的新賽局，解析地緣政治下全球最關鍵科技的創新、商業模式與台灣的未來',
      author: '克里斯・米勒',
      platforms: 'Hami書城',
      mainCategory: '科學科技',
      subCategory: '半導體產業',
      tags: '台積電,地緣政治,供應鏈',
      summary: '回顧半導體七十年發展史，解析晶圓製造如何成為決定全球經濟與國防安全的核心。',
      readStatus: '未讀',
      rating: '',
      notes: '',
      createdAt: '2026-12-02 16:40:00',
      updatedAt: '2026-12-02 16:40:00'
    },
    {
      bookId: 'DEMO_BK_005',
      title: '納瓦爾寶典：從白手起家到財務自由，矽谷傳奇創投家的投資哲學與人生智慧',
      author: '',
      platforms: 'Readmoo',
      mainCategory: '',
      subCategory: '',
      tags: '',
      summary: '',
      readStatus: '未讀',
      rating: '',
      notes: '',
      createdAt: '2026-12-06 11:00:00',
      updatedAt: '2026-12-06 11:00:00'
    },
    {
      bookId: 'DEMO_BK_006',
      title: '台北人',
      author: '白先勇',
      platforms: '博客來',
      mainCategory: '文學小說',
      subCategory: '華文經典',
      tags: '短篇小說,現代文學,時代記憶',
      summary: '十四篇短篇小說刻畫戰後遷台各階層人物的滄桑與懷舊，展現細膩的時代悲歡。',
      readStatus: '未讀',
      rating: '',
      notes: '',
      createdAt: '2026-12-07 09:30:00',
      updatedAt: '2026-12-07 09:30:00'
    }
  ];
  state.logs = [
    {
      logId: 'DEMO_LOG_01',
      importMethod: '書籤小工具',
      platformHint: 'Readmoo',
      rawCount: 4,
      addedCount: 3,
      mergedCount: 1,
      createdAt: '2026-12-06 11:00:00'
    }
  ];

  renderAll();
  showToast('已載入 6 本跨平台展示書籍！可自由測試篩選、編輯、匯入與 AI 分類', 'success');
}

function exitDemoMode() {
  state.demoMode = false;
  hydrateCacheAndRender();
  showToast('已退出展示模式', 'info');
}

function simulateDemoGasPost(payload) {
  const nowStr = formatNow();
  const action = payload.action;

  if (action === 'saveBook') {
    const b = normalizeBookRecord(payload.book || {});
    if (!b.bookId) {
      b.bookId = 'DEMO_BK_' + Date.now().toString().slice(-5);
      b.createdAt = nowStr;
    }
    b.updatedAt = nowStr;
    return { ok: true, mode: payload.book && payload.book.bookId ? 'updated' : 'created', book: b, syncedAt: nowStr };
  }

  if (action === 'deleteBook') {
    return { ok: true, deletedBookId: payload.bookId, syncedAt: nowStr };
  }

  if (action === 'batchUpdateCategories') {
    const updates = Array.isArray(payload.updates) ? payload.updates : [];
    return { ok: true, updatedCount: updates.length, notFoundIds: [], syncedAt: nowStr };
  }

  if (action === 'batchImportBooks') {
    const incoming = Array.isArray(payload.books) ? payload.books : [];
    let addedCount = 0;
    let mergedCount = 0;

    for (const item of incoming) {
      const existing = findExistingBookByTitle(item.title);
      if (existing) {
        const plats = splitPlatforms(existing.platforms);
        const newPlat = normalizeSinglePlatform(item.platform);
        if (newPlat && !plats.includes(newPlat)) plats.push(newPlat);
        existing.platforms = plats.join(',');
        if (!existing.author && item.author) existing.author = item.author;
        existing.updatedAt = nowStr;
        mergedCount++;
      } else {
        state.books.unshift(normalizeBookRecord({
          bookId: 'DEMO_BK_' + Math.random().toString(36).slice(2, 7).toUpperCase(),
          title: item.title,
          author: item.author || '',
          platforms: normalizeSinglePlatform(item.platform),
          mainCategory: item.mainCategory || '',
          subCategory: item.subCategory || '',
          tags: item.tags || '',
          summary: item.summary || '',
          readStatus: '未讀',
          rating: '',
          notes: '',
          createdAt: nowStr,
          updatedAt: nowStr
        }));
        addedCount++;
      }
    }

    state.logs.unshift({
      logId: 'DEMO_LOG_' + Date.now().toString().slice(-4),
      importMethod: payload.importMethod || '展示匯入',
      platformHint: payload.platformHint || '',
      rawCount: incoming.length,
      addedCount,
      mergedCount,
      createdAt: nowStr
    });

    return { ok: true, addedCount, mergedCount, syncedAt: nowStr };
  }

  throw new Error('展示模式不支援此動作');
}

// ==================== 共用資料處理與 UI 小工具 ====================

function normalizeBookRecord(raw) {
  return {
    bookId: cleanStr(raw.bookId),
    title: cleanStr(raw.title),
    author: cleanStr(raw.author),
    platforms: splitPlatforms(raw.platforms || raw.platform).join(','),
    mainCategory: cleanStr(raw.mainCategory),
    subCategory: cleanStr(raw.subCategory),
    tags: normalizeTags(raw.tags),
    summary: cleanStr(raw.summary),
    readStatus: READ_STATUS_CYCLE.includes(cleanStr(raw.readStatus)) ? cleanStr(raw.readStatus) : '未讀',
    rating: raw.rating === '' || raw.rating === null || raw.rating === undefined ? '' : Number(raw.rating) || '',
    notes: cleanStr(raw.notes),
    createdAt: cleanStr(raw.createdAt),
    updatedAt: cleanStr(raw.updatedAt)
  };
}

function replaceLocalBook(savedBook) {
  const idx = state.books.findIndex((b) => b.bookId === savedBook.bookId);
  if (idx >= 0) {
    state.books[idx] = savedBook;
  } else {
    state.books.unshift(savedBook);
  }
}

function splitPlatforms(val) {
  if (!val) return [];
  const arr = Array.isArray(val) ? val : String(val).split(/[,，、;|]/);
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const p = normalizeSinglePlatform(item);
    if (p && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

function normalizeSinglePlatform(raw) {
  const s = cleanStr(raw);
  if (!s) return '';
  const key = toHalfWidthAscii(s).toLowerCase();
  return PLATFORM_ALIAS_MAP[key] || s;
}

function getPlatformCssClass(platformName) {
  return PLATFORM_CSS_CLASS[platformName] || 'plat-other';
}

function splitTags(val) {
  if (!val) return [];
  const arr = Array.isArray(val) ? val : String(val).split(/[,，、;|]/);
  return arr.map(cleanStr).filter(Boolean);
}

function normalizeTags(val) {
  const seen = new Set();
  const out = [];
  for (const t of splitTags(val)) {
    const k = t.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out.join(',');
}

function inferDominantPlatform(items) {
  const counts = {};
  for (const item of items) {
    const p = normalizeSinglePlatform(item.platform);
    if (!p) continue;
    counts[p] = (counts[p] || 0) + 1;
  }
  let topPlat = '';
  let maxCnt = 0;
  for (const [p, c] of Object.entries(counts)) {
    if (c > maxCnt) {
      topPlat = p;
      maxCnt = c;
    }
  }
  return topPlat;
}

function setButtonBusy(btn, busy, label) {
  if (!btn) return;
  btn.disabled = busy;
  if (label) btn.textContent = label;
}

function setStatusLine(targetEl, message, type) {
  if (!targetEl) return;
  targetEl.classList.remove('is-error', 'is-success', 'hidden');
  if (!message) {
    targetEl.classList.add('hidden');
    targetEl.textContent = '';
    return;
  }
  if (type === 'error') targetEl.classList.add('is-error');
  if (type === 'success') targetEl.classList.add('is-success');
  targetEl.textContent = message;
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type === 'success' ? 'toast-success' : (type === 'error' ? 'toast-error' : '')}`;
  toast.textContent = message;
  el['toast-container'].appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3400);
}

async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

function downloadJsonFile(filename, dataObj) {
  const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function isValidHttpUrl(str) {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function formatNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDateSlug() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

function cleanStr(val) {
  if (val === undefined || val === null) return '';
  return String(val).trim();
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
