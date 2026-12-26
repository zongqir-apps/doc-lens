import { el, isLocalFolderActive, state } from './state.js';

let localProviderPromise = null;
function loadLocalProvider() {
  if (!localProviderPromise) localProviderPromise = import('./local-dir-provider.js');
  return localProviderPromise;
}

let staticProviderPromise = null;
function loadStaticProvider() {
  if (!staticProviderPromise) staticProviderPromise = import('./static-provider.js');
  return staticProviderPromise;
}

function isStaticBuildDocument(doc = null) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || typeof targetDoc.querySelector !== 'function') return false;
  const meta = targetDoc.querySelector('meta[name="doclens-mode"]');
  return !!(meta && meta.getAttribute('content') === 'static');
}

function normalizeStaticRoute(rawPath) {
  const s = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!s || s === '/') return '/';
  return '/' + s.replace(/^\/+|\/+$/g, '');
}

function isLocalFolderSupported() {
  if (typeof window === 'undefined') return false;
  if (typeof window.showDirectoryPicker === 'function') return true;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    try {
      const inp = document.createElement('input');
      if ('webkitdirectory' in inp) return true;
    } catch (_) {}
  }
  return typeof File !== 'undefined' && typeof FileList !== 'undefined';
}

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
      const sp = await loadStaticProvider();
      const resolvedUrl = await sp.resolveStaticDocUrl(mappedRoute);
      if (resolvedUrl) targetDocRoute = mappedRoute;
    } catch (_) {}
  }
  if (!targetDocRoute && state.staticManifest?.default_doc) {
    const mappedDefault = translateRouteToLocale(state.staticManifest.default_doc, newLang);
    if (mappedDefault) {
      try {
        const sp = await loadStaticProvider();
        const resolvedDefault = await sp.resolveStaticDocUrl(mappedDefault);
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
    const sp = await loadStaticProvider();
    manifest = await sp.loadStaticManifest();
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

export async function fetchAuthMe(options = {}) {
  if (state.isStaticMode || isLocalFolderActive()) {
    return {
      authenticated: true,
      tts_enabled: false,
      share_channels: [],
      static_mode: true
    };
  }
  const params = new URLSearchParams();
  if (options && options.bootstrap) {
    params.set('bootstrap', '1');
    if (options.recent) {
      params.set('recent', '1');
    }
  }
  const qs = params.toString();
  const url = qs ? `/api/auth/me?${qs}` : '/api/auth/me';
  let res = null;
  if (typeof window !== 'undefined' && window.__DOCLENS_AUTH_BOOT__ && window.__DOCLENS_AUTH_BOOT__.url === url) {
    const bootReq = window.__DOCLENS_AUTH_BOOT__;
    window.__DOCLENS_AUTH_BOOT__ = null;
    try {
      res = await bootReq.promise;
    } catch (_) {
      res = null;
    }
  }
  if (!res) {
    res = await fetch(url, { redirect: 'manual' });
  }
  if (res.type === 'opaqueredirect') {
    if (typeof navigator !== 'undefined' && navigator.onLine !== false && typeof window !== 'undefined') {
      try {
        const last = Number(sessionStorage.getItem('doc_lens_cf_reauth_ts') || '0');
        const now = Date.now();
        if (now - last > 15000) {
          sessionStorage.setItem('doc_lens_cf_reauth_ts', String(now));
          const u = new URL(window.location.href);
          u.searchParams.set('__reauth', '1');
          window.location.replace(u.pathname + u.search + u.hash);
        }
      } catch (_) {}
    }
    return { authenticated: false, reauthRedirect: true };
  }
  if (!res.ok) {
    throw new Error(`Auth check failed: HTTP ${res.status}`);
  }
  const ct = (res.headers?.get('Content-Type') || '').toLowerCase();
  if (ct && !ct.includes('json')) {
    throw new Error('Unexpected non-JSON auth response');
  }
  return res.json();
}

export async function fetchReposList() {
  if (isLocalFolderActive()) {
    const lp = await loadLocalProvider();
    return lp.getLocalRepos();
  }
  if (state.isStaticMode) {
    const sp = await loadStaticProvider();
    return sp.getStaticRepos();
  }
  const res = await fetch('/api/repos');
  if (!res.ok) return null;
  return res.json();
}

export async function fetchRepoTree(repoID, forceRefresh = false, fetchOpts = {}) {
  if (isLocalFolderActive()) {
    const lp = await loadLocalProvider();
    const tree = lp.getLocalTree();
    return { ok: true, status: 200, data: tree };
  }
  if (state.isStaticMode) {
    const sp = await loadStaticProvider();
    const data = await sp.getStaticTree(repoID, null, fetchOpts.signal || null);
    return { ok: true, status: 200, data };
  }
  const { dir = '', maxDepth = 0, ...netOpts } = (fetchOpts && typeof fetchOpts === 'object') ? fetchOpts : {};
  const params = new URLSearchParams();
  params.set('repo', repoID);
  params.set('refresh', forceRefresh ? 'true' : 'false');
  if (dir) params.set('dir', dir);
  if (maxDepth > 0) params.set('max_depth', String(maxDepth));
  const res = await fetch(`/api/tree?${params.toString()}`, netOpts);
  if (res.status === 304) {
    return { ok: true, status: 304, data: null };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, data: null };
  }
  const data = await res.json();
  return { ok: true, status: res.status, data };
}

export async function fetchRecentDocs(repoID, limit = 30) {
  if (isLocalFolderActive()) {
    const lp = await loadLocalProvider();
    return lp.getLocalRecent(limit);
  }
  if (state.isStaticMode) {
    const sp = await loadStaticProvider();
    return sp.getStaticRecent(repoID, limit);
  }
  const res = await fetch(`/api/recent?repo=${encodeURIComponent(repoID)}&limit=${encodeURIComponent(limit)}`);
  if (!res.ok) throw new Error('Failed to load recent files');
  return res.json();
}

export async function fetchDocumentContent(fullRoute, fetchOpts = {}, fallbackEtag = '') {
  if (isLocalFolderActive()) {
    const lp = await loadLocalProvider();
    return lp.getLocalDocument(fullRoute);
  }
  if (state.isStaticMode) {
    const sp = await loadStaticProvider();
    return sp.getStaticDocument(fullRoute, { signal: fetchOpts.signal || null });
  }
  let res = null;
  const hasCondHeader = Boolean(fetchOpts && fetchOpts.headers && fetchOpts.headers['If-None-Match']);
  if (!hasCondHeader && typeof window !== 'undefined' && window.__DOCLENS_CONTENT_BOOT__ && window.__DOCLENS_CONTENT_BOOT__.path === fullRoute) {
    const bootContent = window.__DOCLENS_CONTENT_BOOT__;
    window.__DOCLENS_CONTENT_BOOT__ = null;
    try {
      res = await bootContent.promise;
    } catch (_) {
      res = null;
    }
  }
  if (!res) {
    res = await fetch(`/api/content?path=${encodeURIComponent(fullRoute)}`, fetchOpts);
  }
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
  if (isLocalFolderActive()) {
    const lp = await loadLocalProvider();
    return lp.searchLocalDocs(q, mode, limit);
  }
  if (state.isStaticMode) {
    const sp = await loadStaticProvider();
    let targetRepo = repo;
    // 多语种展示柜下始终限定在当前展示语种内检索，防止中英文结果混排
    if (isMultiLocaleStaticBook()) {
      const activeLocale = getActiveLocaleInfo();
      targetRepo = (state.currentRepo && state.currentRepo.ID) || (activeLocale && activeLocale.repo_id) || repo;
    }
    return sp.searchStaticDocs(q, targetRepo, mode, limit, null, signal);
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
  if (isLocalFolderActive()) return '';
  if (state.isStaticMode) {
    const sp = await loadStaticProvider();
    return sp.getStaticVersion();
  }
  const res = await fetch('/api/version?t=' + now, { cache: 'no-store' });
  if (!res.ok) return '';
  const data = await res.json();
  return (data && data.version) ? String(data.version).trim() : '';
}

export async function resolveOfflineContentUrl(fullRoute) {
  if (isLocalFolderActive()) return '';
  if (state.isStaticMode) {
    const sp = await loadStaticProvider();
    const cached = sp.resolveCachedStaticDocUrl(fullRoute, state.repos);
    if (cached) return cached;
    try {
      return await sp.resolveStaticDocUrl(fullRoute, state.repos);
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
