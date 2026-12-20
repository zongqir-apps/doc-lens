import {
  getLocalDocument,
  getLocalRecent,
  getLocalRepos,
  getLocalTree,
  isLocalFolderActive,
  isLocalFolderSupported,
  searchLocalDocs
} from './local-dir-provider.js';
import { callPaseoRpc, isPaseoEmbed } from './paseo-bridge.js';
import { el, state } from './state.js';
import {
  getStaticDocument,
  getStaticRecent,
  getStaticRepos,
  getStaticTree,
  getStaticVersion,
  isStaticBuildDocument,
  loadStaticManifest,
  normalizeStaticRoute,
  resolveCachedStaticDocUrl,
  resolveStaticDocUrl,
  searchStaticDocs
} from './static-provider.js';

function getCurrentUiLang() {
  if (typeof window !== 'undefined' && window.i18n && typeof window.i18n.getLang === 'function') {
    return window.i18n.getLang();
  }
  return 'zh-CN';
}

export function isMultiLocaleStaticBook(manifest = null) {
  const m = manifest || state.staticManifest;
  return !!(m && m.single_book && m.locales && typeof m.locales === 'object' && Object.keys(m.locales).length > 1);
}

export function getActiveLocaleInfo(lang = '', manifest = null) {
  const m = manifest || state.staticManifest;
  if (!m || !m.locales || typeof m.locales !== 'object') return null;
  const target = lang || getCurrentUiLang();
  if (m.locales[target]) return { locale: target, ...m.locales[target] };
  if (m.default_locale && m.locales[m.default_locale]) {
    return { locale: m.default_locale, ...m.locales[m.default_locale] };
  }
  const firstKey = Object.keys(m.locales)[0];
  return firstKey ? { locale: firstKey, ...m.locales[firstKey] } : null;
}

export function resolveLocaleForRoute(urlPath, manifest = null) {
  const m = manifest || state.staticManifest;
  if (!m || !m.locales || typeof m.locales !== 'object') return '';
  const clean = normalizeStaticRoute(urlPath);
  for (const [locale, info] of Object.entries(m.locales)) {
    const prefix = normalizeStaticRoute(info?.route_prefix || '');
    if (prefix !== '/' && (clean === prefix || clean.startsWith(prefix + '/'))) {
      return locale;
    }
  }
  return '';
}

export function translateRouteToLocale(currentRoute, targetLang, manifest = null) {
  const m = manifest || state.staticManifest;
  if (!m || !m.locales || !currentRoute) return '';
  const targetInfo = getActiveLocaleInfo(targetLang, m);
  if (!targetInfo || !targetInfo.route_prefix) return '';
  const clean = normalizeStaticRoute(currentRoute);
  const targetPrefix = normalizeStaticRoute(targetInfo.route_prefix);
  for (const info of Object.values(m.locales)) {
    const srcPrefix = normalizeStaticRoute(info?.route_prefix || '');
    if (srcPrefix !== '/' && clean.startsWith(srcPrefix + '/')) {
      const rel = clean.slice(srcPrefix.length);
      return targetPrefix + rel;
    }
  }
  return '';
}

export function applyStaticBranding(manifest = null, lang = '') {
  if (typeof document === 'undefined') return;
  const m = manifest || state.staticManifest;
  if (!m) return;
  const isSingleBook = !!m.single_book;
  const isMultiLocale = isMultiLocaleStaticBook(m);
  document.body?.classList.toggle('is-static-mode', true);
  document.body?.classList.toggle('is-single-book', isSingleBook);
  document.body?.classList.toggle('is-multi-locale-book', isMultiLocale);

  const localeInfo = isMultiLocale ? getActiveLocaleInfo(lang, m) : null;
  const siteTitle = String((localeInfo && localeInfo.title) || m.site_title || '').trim();
  const siteSubtitle = String((localeInfo && localeInfo.subtitle) || m.site_subtitle || '').trim();

  if (siteTitle) {
    const brandNameEl = document.querySelector('.brand-name');
    if (brandNameEl) brandNameEl.textContent = siteTitle;
    if (!state.currentDoc) {
      document.title = siteSubtitle ? `${siteTitle} - ${siteSubtitle}` : siteTitle;
    }
  }

  const getById = (id) => (typeof document.getElementById === 'function' ? document.getElementById(id) : null);
  const langBtn = el.langQuickToggleBtn || getById('langQuickToggleBtn');
  const langLabel = getById('langQuickToggleLabel');
  if (langBtn) {
    langBtn.style.display = (isMultiLocale && !isLocalFolderActive()) ? 'inline-flex' : 'none';
  }
  if (langLabel) {
    const activeLang = lang || getCurrentUiLang();
    langLabel.textContent = activeLang === 'zh-CN' ? 'EN' : '中文';
  }
}

export async function syncStaticBookLocale(newLang, handlers = {}) {
  if (!state.isStaticMode || isLocalFolderActive() || !isMultiLocaleStaticBook()) {
    return false;
  }
  applyStaticBranding(state.staticManifest, newLang);
  const target = getActiveLocaleInfo(newLang);
  if (!target || !target.repo_id) return false;
  if (state.currentRepo && state.currentRepo.ID === target.repo_id) {
    return false;
  }

  const prevPath = state.currentPath || '';
  const mappedRoute = prevPath ? translateRouteToLocale(prevPath, newLang) : '';
  let targetDocRoute = '';
  if (mappedRoute) {
    try {
      const resolvedUrl = await resolveStaticDocUrl(mappedRoute);
      if (resolvedUrl) targetDocRoute = mappedRoute;
    } catch (_) {}
  }
  if (!targetDocRoute && state.staticManifest?.default_doc) {
    const mappedDefault = translateRouteToLocale(state.staticManifest.default_doc, newLang);
    if (mappedDefault) {
      try {
        const resolvedDefault = await resolveStaticDocUrl(mappedDefault);
        if (resolvedDefault) targetDocRoute = mappedDefault;
      } catch (_) {}
    }
  }

  if (typeof handlers.selectRepo === 'function') {
    await handlers.selectRepo(target.repo_id, false);
  }
  if (targetDocRoute && typeof handlers.routeTo === 'function') {
    await handlers.routeTo(targetDocRoute, true);
  } else {
    if (typeof handlers.replaceAppHistory === 'function') {
      handlers.replaceAppHistory(target.route_prefix || '/');
    }
    if (typeof handlers.renderWelcomeDashboard === 'function') {
      handlers.renderWelcomeDashboard();
    }
  }
  return true;
}

export async function initRuntimeMode() {
  if (isPaseoEmbed()) {
    state.isPaseoEmbed = true;
    state.isStaticMode = false;
    state.staticManifest = null;
    state.capabilities = {
      auth: false,
      share: false,
      tts: false,
      serverUserState: true,
      localFolder: false
    };
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.add('is-paseo-embed');
    }
    return false;
  }
  const staticBuild = isStaticBuildDocument();
  if (!staticBuild) {
    state.isStaticMode = false;
    state.staticManifest = null;
    state.capabilities = {
      auth: true,
      share: true,
      tts: true,
      serverUserState: true,
      localFolder: false
    };
    return false;
  }

  state.isStaticMode = true;
  let manifest = {};
  try {
    manifest = await loadStaticManifest();
  } catch (e) {
    console.warn('Failed to load static manifest, falling back to defaults', e);
  }
  state.staticManifest = manifest;
  const caps = manifest.capabilities || {};
  state.capabilities = {
    auth: false,
    share: false,
    tts: false,
    serverUserState: false,
    localFolder: caps.local_folder !== false && isLocalFolderSupported()
  };
  applyStaticBranding(manifest, getCurrentUiLang());
  return true;
}

export async function fetchAuthMe() {
  if (isPaseoEmbed()) {
    return {
      authenticated: true,
      tts_enabled: false,
      share_channels: [],
      paseo_embed: true
    };
  }
  if (state.isStaticMode || isLocalFolderActive()) {
    return {
      authenticated: true,
      tts_enabled: false,
      share_channels: [],
      static_mode: true
    };
  }
  const res = await fetch('/api/auth/me');
  return res.json();
}

export async function fetchReposList() {
  if (isPaseoEmbed()) {
    return callPaseoRpc('repos', {});
  }
  if (isLocalFolderActive()) {
    return getLocalRepos();
  }
  if (state.isStaticMode) {
    return getStaticRepos();
  }
  const res = await fetch('/api/repos');
  if (!res.ok) return null;
  return res.json();
}

export async function fetchRepoTree(repoID, forceRefresh = false, fetchOpts = {}) {
  if (isPaseoEmbed()) {
    try {
      const data = await callPaseoRpc('tree', { repo: repoID, refresh: Boolean(forceRefresh), maxDepth: 2 }, fetchOpts.signal || null);
      return { ok: true, status: 200, data };
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      return { ok: false, status: e?.status || 500, data: null };
    }
  }
  if (isLocalFolderActive()) {
    const tree = getLocalTree();
    return { ok: true, status: 200, data: tree };
  }
  if (state.isStaticMode) {
    const data = await getStaticTree(repoID, null, fetchOpts.signal || null);
    return { ok: true, status: 200, data };
  }
  const res = await fetch(`/api/tree?repo=${encodeURIComponent(repoID)}&refresh=${forceRefresh}`, fetchOpts);
  if (res.status === 304) {
    return { ok: true, status: 304, data: null };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, data: null };
  }
  const data = await res.json();
  return { ok: true, status: res.status, data };
}

export async function fetchRepoSubtree(repoID, dirPath, maxDepth = 2, signal = null) {
  if (isPaseoEmbed()) {
    return callPaseoRpc('tree', { repo: repoID, dir: dirPath, maxDepth }, signal);
  }
  const res = await fetch(`/api/tree?repo=${encodeURIComponent(repoID)}&dir=${encodeURIComponent(dirPath)}&max_depth=${encodeURIComponent(maxDepth)}`, signal ? { signal } : {});
  if (!res.ok) throw new Error('Failed to load subtree');
  return res.json();
}

export async function fetchRecentDocs(repoID, limit = 30) {
  if (isPaseoEmbed()) {
    const data = await callPaseoRpc('recent', { repo: repoID, limit });
    return Array.isArray(data) ? data : [];
  }
  if (isLocalFolderActive()) {
    return getLocalRecent(limit);
  }
  if (state.isStaticMode) {
    return getStaticRecent(repoID, limit);
  }
  const res = await fetch(`/api/recent?repo=${encodeURIComponent(repoID)}&limit=${encodeURIComponent(limit)}`);
  if (!res.ok) throw new Error('Failed to load recent files');
  return res.json();
}

export async function fetchDocumentContent(fullRoute, fetchOpts = {}, fallbackEtag = '') {
  if (isPaseoEmbed()) {
    const res = await callPaseoRpc('content', { path: fullRoute, etag: fallbackEtag || '' }, fetchOpts.signal || null);
    if (res && res.notModified) {
      return { notModified: true, doc: null, etag: res.etag || fallbackEtag || '' };
    }
    return { notModified: false, doc: (res && res.doc) ? res.doc : res, etag: (res && res.etag) || fallbackEtag || '' };
  }
  if (isLocalFolderActive()) {
    return getLocalDocument(fullRoute);
  }
  if (state.isStaticMode) {
    return getStaticDocument(fullRoute, { signal: fetchOpts.signal || null });
  }
  const res = await fetch(`/api/content?path=${encodeURIComponent(fullRoute)}`, fetchOpts);
  const respEtag = res.headers?.get('ETag') || fallbackEtag || '';
  if (res.status === 304) {
    return { notModified: true, doc: null, etag: respEtag };
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const fallbackMsg = (typeof window !== 'undefined' && window.t)
      ? window.t('article.docNotFoundTitle')
      : 'Document not found or unreadable';
    throw new Error(err.error || fallbackMsg);
  }
  const doc = await res.json();
  return { notModified: false, doc, etag: respEtag };
}

export async function searchDocuments({ q, repo = '', mode = 'title', limit = 35, signal = null }) {
  if (isPaseoEmbed()) {
    const data = await callPaseoRpc('search', { q, repo, mode, limit }, signal);
    return Array.isArray(data) ? data : [];
  }
  if (isLocalFolderActive()) {
    return searchLocalDocs(q, mode, limit);
  }
  if (state.isStaticMode) {
    let targetRepo = repo;
    // 多语种展示柜下始终限定在当前展示语种内检索，防止中英文结果混排
    if (isMultiLocaleStaticBook()) {
      const activeLocale = getActiveLocaleInfo();
      targetRepo = (state.currentRepo && state.currentRepo.ID) || (activeLocale && activeLocale.repo_id) || repo;
    }
    return searchStaticDocs(q, targetRepo, mode, limit, null, signal);
  }
  const fetchOpts = signal ? { signal } : {};
  const res = await fetch(
    `/api/search?q=${encodeURIComponent(q)}&repo=${encodeURIComponent(repo)}&mode=${encodeURIComponent(mode)}&limit=${encodeURIComponent(limit)}`,
    fetchOpts
  );
  if (!res.ok) {
    const errMsg = (typeof window !== 'undefined' && window.t) ? window.t('search.errorTitle') : 'Search failed';
    throw new Error(errMsg);
  }
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

export async function fetchServerVersion(now = Date.now()) {
  if (isPaseoEmbed()) return '';
  if (isLocalFolderActive()) return '';
  if (state.isStaticMode) {
    return getStaticVersion();
  }
  const res = await fetch('/api/version?t=' + now, { cache: 'no-store' });
  if (!res.ok) return '';
  const data = await res.json();
  return (data && data.version) ? String(data.version).trim() : '';
}

export async function resolveOfflineContentUrl(fullRoute) {
  if (isLocalFolderActive()) return '';
  if (state.isStaticMode) {
    const cached = resolveCachedStaticDocUrl(fullRoute, state.repos);
    if (cached) return cached;
    try {
      return await resolveStaticDocUrl(fullRoute, state.repos);
    } catch (_) {
      return '';
    }
  }
  return `/api/content?path=${encodeURIComponent(fullRoute)}`;
}

export function updateStaticLocalFolderControls() {
  if (typeof document === 'undefined') return;
  const getById = (id) => (typeof document.getElementById === 'function' ? document.getElementById(id) : null);
  const openBtn = el.openLocalFolderBtn || getById('openLocalFolderBtn');
  const exitBtn = el.exitLocalFolderBtn || getById('exitLocalFolderBtn');
  const langBtn = el.langQuickToggleBtn || getById('langQuickToggleBtn');
  const showOpen = !!(state.isStaticMode && state.capabilities?.localFolder);
  if (openBtn) openBtn.style.display = showOpen ? 'inline-flex' : 'none';
  if (exitBtn) exitBtn.style.display = (showOpen && isLocalFolderActive()) ? 'inline-flex' : 'none';
  if (langBtn) langBtn.style.display = (state.isStaticMode && isMultiLocaleStaticBook() && !isLocalFolderActive()) ? 'inline-flex' : 'none';
}
