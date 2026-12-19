import {
  getLocalDocument,
  getLocalRecent,
  getLocalRepos,
  getLocalTree,
  isLocalFolderActive,
  isLocalFolderSupported,
  searchLocalDocs
} from './local-dir-provider.js';
import { el, state } from './state.js';
import {
  getStaticDocument,
  getStaticRecent,
  getStaticRepos,
  getStaticTree,
  getStaticVersion,
  isStaticBuildDocument,
  loadStaticManifest,
  resolveCachedStaticDocUrl,
  searchStaticDocs
} from './static-provider.js';

function applyStaticBranding(manifest) {
  if (typeof document === 'undefined' || !manifest) return;
  const isSingleBook = !!manifest.single_book;
  document.body?.classList.toggle('is-static-mode', true);
  document.body?.classList.toggle('is-single-book', isSingleBook);

  const siteTitle = String(manifest.site_title || '').trim();
  if (siteTitle) {
    const brandNameEl = document.querySelector('.brand-name');
    if (brandNameEl) brandNameEl.textContent = siteTitle;
    if (!state.currentDoc) {
      document.title = manifest.site_subtitle
        ? `${siteTitle} - ${manifest.site_subtitle}`
        : siteTitle;
    }
  }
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
  applyStaticBranding(manifest);
  return true;
}

export async function fetchAuthMe() {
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

export async function fetchRecentDocs(repoID, limit = 30) {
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
    throw new Error(err.error || '文件不存在或读取失败');
  }
  const doc = await res.json();
  return { notModified: false, doc, etag: respEtag };
}

export async function searchDocuments({ q, repo = '', mode = 'title', limit = 35, signal = null }) {
  if (isLocalFolderActive()) {
    return searchLocalDocs(q, mode, limit);
  }
  if (state.isStaticMode) {
    return searchStaticDocs(q, repo, mode, limit, null, signal);
  }
  const fetchOpts = signal ? { signal } : {};
  const res = await fetch(
    `/api/search?q=${encodeURIComponent(q)}&repo=${encodeURIComponent(repo)}&mode=${encodeURIComponent(mode)}&limit=${encodeURIComponent(limit)}`,
    fetchOpts
  );
  if (!res.ok) throw new Error('搜索失败');
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

export async function fetchServerVersion(now = Date.now()) {
  if (isLocalFolderActive()) return '';
  if (state.isStaticMode) {
    return getStaticVersion();
  }
  const res = await fetch('/api/version?t=' + now, { cache: 'no-store' });
  if (!res.ok) return '';
  const data = await res.json();
  return (data && data.version) ? String(data.version).trim() : '';
}

export function resolveOfflineContentUrl(fullRoute) {
  if (isLocalFolderActive()) return '';
  if (state.isStaticMode) {
    return resolveCachedStaticDocUrl(fullRoute, state.repos);
  }
  return `/api/content?path=${encodeURIComponent(fullRoute)}`;
}

export function updateStaticLocalFolderControls() {
  if (typeof document === 'undefined') return;
  const openBtn = el.openLocalFolderBtn || document.getElementById('openLocalFolderBtn');
  const exitBtn = el.exitLocalFolderBtn || document.getElementById('exitLocalFolderBtn');
  const showOpen = !!(state.isStaticMode && state.capabilities?.localFolder);
  if (openBtn) openBtn.style.display = showOpen ? 'inline-flex' : 'none';
  if (exitBtn) exitBtn.style.display = (showOpen && isLocalFolderActive()) ? 'inline-flex' : 'none';
}
