import { getStoredTheme, getStoredThemeMode } from './utils.js';

function safeStorageGet(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch (_) {
    return fallback;
  }
}

export const state = {
  authenticated: false,
  ttsEnabled: true,
  isStaticMode: false,
  isLocalFolderMode: false,
  staticManifest: null,
  capabilities: {
    auth: true,
    share: true,
    tts: true,
    serverUserState: true,
    localFolder: false
  },
  repos: [],
  currentRepo: null,
  currentPath: '',
  currentDoc: null,
  isGlobalDesk: false,
  globalRecentCache: null,
  globalRecentFetchedAt: 0,
  treeData: null,
  repoTreeCache: new Map(),
  inFlightDocs: new Map(),
  inFlightTrees: new Map(),
  theme: getStoredTheme(),
  themeMode: getStoredThemeMode(),
  readingWidth: safeStorageGet('doc_lens_reading_width', 'standard'),
  activeSidebarTab: 'tree',
  searchModalMode: 'title',
  searchModalScope: safeStorageGet('doc_lens_search_scope', 'all'),
  searchModalResults: [],
  searchModalSelectedIndex: -1,
  isShareMode: false,
  shareId: null,
  sharePasscode: '',
  sharedActiveSubpath: '',
  sharedFolderTree: null,
  isInternalHashChange: false,
  currentShareDoc: null,
  rawShareChannels: null,
  excerptsUiReady: false,
  allShares: [],
  sharesFilter: { status: 'all', repo: '', search: '' }
};

export function isLocalFolderActive() {
  return Boolean(state.isLocalFolderMode);
}

export function isExcerptsEnabledLite(overrideState = null) {
  const st = overrideState || state;
  if (st.isShareMode) return false;
  if (!st.isStaticMode && !st.isLocalFolderMode && !st.authenticated) return false;
  return true;
}

export function setRawShareChannels(channels) {
  state.rawShareChannels = Array.isArray(channels) ? channels : null;
}

let activeLocalAssetResolver = null;
export function setLocalAssetResolver(fn) {
  activeLocalAssetResolver = typeof fn === 'function' ? fn : null;
}

export function resolveActiveLocalAssetUrl(rawHref, currentDocRelPath = '') {
  return activeLocalAssetResolver ? activeLocalAssetResolver(rawHref, currentDocRelPath) : '';
}

export const mermaidStore = new Map();

export const mathStore = new Map();

export const el = {};

/* ==========================================================================
   文章语音朗读播客控制器 (Audio Overview / TTS)
   ========================================================================== */
export const audioState = {
  audio: null,
  currentDoc: null,
  voice: safeStorageGet('doc_lens_tts_voice', 'zh-CN-YunyangNeural'),
  speed: parseFloat(safeStorageGet('doc_lens_tts_speed', '1.0')) || 1.0,
  isGenerating: false,
  isPlaying: false,
  queue: { current_id: '', items: [] },
  queueItem: null,
  restorePosition: 0,
  lastProgressSave: 0,
  lastMediaPositionUpdate: 0,
  queueLoadVersion: 0
};

export const offlineCachedAudioUrls = new Set();

// =========================================================================
// PWA 核心引擎：服务端更新即时感知 + 离线音文缓存 + 独立 App 手感 + 原生菜单屏蔽
// =========================================================================
export const pwaState = {
  version: '',
  registration: null,
  waitingWorker: null,
  deferredInstallPrompt: null,
  lastCheckAt: 0,
  updateDismissed: false,
  reloading: false,
  isStandalone: false,
  navIndex: 0
};

// --- 3. 离线书架 + 整专栏/整目录一键离线缓存 ---
export const offlineShelfState = {
  activeTab: 'docs',
  docs: [],
  audios: []
};

// --- 4. 睡前定时关闭（Sleep Timer）与全屏播客播放卡片 ---
export const audioSleepState = {
  mode: 'off', // 'off' | 'after-track' | 'minutes'
  endAt: 0,
  timerId: null
};
