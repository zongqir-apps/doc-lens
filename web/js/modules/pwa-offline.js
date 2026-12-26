import { resolveOfflineContentUrl } from './api.js';
import { buildAudioUrl, cancelPendingAudioFetch, playDocAudio, startAudioPlayback } from './audio.js';
import { showConfirmDialog } from './dialog.js';
import { icon, SVG_ICONS } from './icons.js';
import { closeAllModals, closeHeaderPopovers, openModal } from './preferences.js';
import { postMessageToSW, showPwaToast } from './pwa.js';
import { routeTo } from './reader.js';
import { audioState, el, offlineCachedAudioUrls, offlineShelfState, state } from './state.js';
import { cleanDocTitle, encodeRoutePath, escapeHtml, formatStorageBytes, joinRoute, mergeOverlappingPaths, normalizePath } from './utils.js';

const OFFLINE_CACHE_NAME = 'doclens-private-offline-v1';
const OFFLINE_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;

function stripMarkdownFencedCode(md) {
  if (!md || typeof md !== 'string') return '';
  const lines = md.split('\n');
  const out = [];
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      const m = trimmed.match(/^(`{3,}|~{3,})/);
      if (m) {
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        continue;
      }
      out.push(line);
    } else {
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(trimmed)) {
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  return out.join('\n');
}

function resolveRawImageAssetUrl(rawSrc, docRoute, repoPrefix = '') {
  if (!rawSrc || typeof rawSrc !== 'string') return '';
  let trimmed = rawSrc.trim().replace(/^<|>$/g, '').trim();
  if (!trimmed) return '';
  if (/^(https?:|data:|blob:|javascript:|mailto:|#)/i.test(trimmed)) return '';
  const withoutHash = trimmed.split('#')[0];
  const [pathOnly] = withoutHash.split('?');
  if (!pathOnly || !OFFLINE_IMAGE_EXT_RE.test(pathOnly)) return '';
  if (pathOnly.startsWith('/raw/')) {
    return pathOnly;
  }

  const cleanRepoPrefix = String(repoPrefix || '').replace(/^\/+|\/+$/g, '');
  const fullPrefix = cleanRepoPrefix ? '/' + cleanRepoPrefix : '';
  let fullRoute;

  if (pathOnly.startsWith('/')) {
    if (fullPrefix && (pathOnly === fullPrefix || pathOnly.startsWith(fullPrefix + '/'))) {
      fullRoute = normalizePath(pathOnly);
    } else {
      fullRoute = normalizePath(joinRoute(cleanRepoPrefix, pathOnly));
    }
  } else {
    const curPath = String(docRoute || '');
    let currentDir;
    if (/\.[a-zA-Z0-9]+$/.test(curPath)) {
      currentDir = curPath.substring(0, curPath.lastIndexOf('/'));
    } else {
      currentDir = curPath.replace(/\/+$/, '');
    }
    if (!currentDir) currentDir = fullPrefix || '';
    const stripped = pathOnly.replace(/^\.\//, '');
    fullRoute = normalizePath(mergeOverlappingPaths(currentDir, stripped));
  }

  return '/raw' + encodeRoutePath(fullRoute);
}

export function extractMarkdownRawImageUrls(markdownContent, docRoute, repoPrefix = '', maxCount = 24) {
  if (!markdownContent || typeof markdownContent !== 'string') return [];
  const cleaned = stripMarkdownFencedCode(markdownContent);
  const found = [];
  const seen = new Set();

  const pushCandidate = (raw) => {
    if (found.length >= maxCount) return;
    const resolved = resolveRawImageAssetUrl(raw, docRoute, repoPrefix);
    if (!resolved || seen.has(resolved)) return;
    seen.add(resolved);
    found.push(resolved);
  };

  // Markdown 图片语法：![alt](url "optional title") 或 ![alt](<url with spaces>)
  const mdImgRe = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  let m;
  while ((m = mdImgRe.exec(cleaned)) !== null) {
    pushCandidate(m[1] || m[2] || '');
  }

  // HTML <img src="..."> 语法
  const htmlImgRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  while ((m = htmlImgRe.exec(cleaned)) !== null) {
    pushCandidate(m[1] || m[2] || m[3] || '');
  }

  return found;
}

async function collectRawImagesFromCachedDocUrls(docUrls, repoPrefix = '', maxTotal = 60) {
  if (typeof caches === 'undefined' || !Array.isArray(docUrls) || docUrls.length === 0) return [];
  const imageSet = new Set();
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    for (const rawUrl of docUrls) {
      if (imageSet.size >= maxTotal) break;
      try {
        const abs = new URL(rawUrl, window.location.origin).href;
        const res = await cache.match(abs, { ignoreVary: true });
        if (!res) continue;
        const obj = await res.clone().json();
        if (!obj || obj.type !== 'markdown' || typeof obj.content !== 'string') continue;
        const docRoute = obj.path || new URL(abs).searchParams.get('path') || '';
        const imgs = extractMarkdownRawImageUrls(obj.content, docRoute, repoPrefix || obj.repo_prefix || '', maxTotal - imageSet.size);
        for (const imgUrl of imgs) {
          imageSet.add(imgUrl);
          if (imageSet.size >= maxTotal) break;
        }
      } catch (_) {}
    }
  } catch (_) {}
  return Array.from(imageSet);
}

let offlineQueryInFlight = false;

export async function refreshListenQueueOfflineStatus() {
  const items = Array.isArray(audioState.queue?.items) ? audioState.queue.items : [];
  if (offlineQueryInFlight || state.isShareMode || state.isLocalFolderMode || !items.length) return;
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
  offlineQueryInFlight = true;
  try {
    const urls = items
      .filter(item => !item.share_id && item.repo_id && item.path)
      .map(item => buildAudioUrl(item.repo_id, item.path, audioState.voice));
    if (!urls.length) return;
    const resp = await postMessageToSW({ type: 'QUERY_OFFLINE_URLS', urls }, 5000);
    if (resp && Array.isArray(resp.cachedUrls)) {
      let changed = false;
      const nextSet = new Set(resp.cachedUrls);
      for (const u of urls) {
        if (nextSet.has(u) !== offlineCachedAudioUrls.has(u)) changed = true;
      }
      offlineCachedAudioUrls.clear();
      nextSet.forEach(u => offlineCachedAudioUrls.add(u));
      if (changed && el.listenQueueList) {
        // 局部刷新徽标，避免重复递归
        const currentItems = Array.isArray(audioState.queue?.items) ? audioState.queue.items : [];
        el.listenQueueList.querySelectorAll('.listen-queue-item').forEach(row => {
          const item = currentItems.find(v => v.id === row.dataset.id);
          if (!item || item.share_id) return;
          const audioUrl = buildAudioUrl(item.repo_id, item.path, audioState.voice);
          const strong = row.querySelector('.listen-item-info strong');
          if (!strong) return;
          const existing = strong.querySelector('.listen-offline-tag');
          if (offlineCachedAudioUrls.has(audioUrl)) {
            if (!existing) {
              const tag = document.createElement('span');
              tag.className = 'listen-offline-tag';
              tag.textContent = window.t ? window.t('audio.offlineTag') : '已离线';
              strong.appendChild(tag);
            }
          } else if (existing) {
            existing.remove();
          }
        });
      }
    }
  } finally {
    offlineQueryInFlight = false;
  }
}

export async function cacheListenQueueOffline() {
  const items = Array.isArray(audioState.queue?.items) ? audioState.queue.items : [];
  if (!el.listenQueueCacheBtn || state.isShareMode || state.isLocalFolderMode || !items.length) return;
  const t = window.t || ((k) => k);
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    showPwaToast(t('pwa.swNeedHttps'), 3400);
    return;
  }
  const btn = el.listenQueueCacheBtn;
  const origText = t('audio.queueOfflineBtn');
  btn.disabled = true;
  btn.textContent = t('audio.caching');

  try {
    const urls = [];
    for (const item of items) {
      if (item.share_id || !item.repo_id || !item.path) continue;
      urls.push(buildAudioUrl(item.repo_id, item.path, audioState.voice));
      if (item.route) {
        urls.push(`/api/content?path=${encodeURIComponent(item.route)}`);
      }
    }
    const resp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls }, 120000);
    if (resp && Array.isArray(resp.cachedUrls)) {
      resp.cachedUrls.forEach(u => {
        if (u.startsWith('/api/audio.mp3')) offlineCachedAudioUrls.add(u);
      });
      const audioCount = resp.cachedUrls.filter(u => u.startsWith('/api/audio.mp3')).length;
      btn.textContent = t('audio.cachedCount', { count: audioCount });
      refreshListenQueueOfflineStatus();
      setTimeout(() => { btn.textContent = origText; }, 2500);
    } else {
      btn.textContent = t('audio.cacheFailed');
      setTimeout(() => { btn.textContent = origText; }, 2000);
    }
  } finally {
    btn.disabled = false;
  }
}

function collectMarkdownRoutesFromNode(node, routePrefix, out = []) {
  if (!node || out.length >= 60) return out;
  const cleanPrefix = '/' + (routePrefix || '').replace(/^\/+|\/+$/g, '');
  if (!node.is_dir) {
    const ext = (node.ext || '').toLowerCase();
    if (ext === '.md' || ext === '.markdown' || ext === '.mdown') {
      const cleanRel = (node.path || '').replace(/^\/+/, '');
      const fullRoute = cleanPrefix === '/' ? '/' + cleanRel : cleanPrefix + '/' + cleanRel;
      out.push(fullRoute);
    }
    return out;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (out.length >= 60) break;
      collectMarkdownRoutesFromNode(child, routePrefix, out);
    }
  }
  return out;
}

export async function cacheDirectoryOffline(dirNode, routePrefix) {
  if (state.isShareMode || state.isLocalFolderMode) return;
  const t = window.t || ((k) => k);
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    showPwaToast(t('pwa.swNeedHttps'));
    return;
  }
  const routes = collectMarkdownRoutesFromNode(dirNode, routePrefix, []);
  if (!routes.length) {
    showPwaToast(t('pwa.dirNoMarkdown'));
    return;
  }
  showPwaToast(t('pwa.dirCachingToast', { name: dirNode.name, count: routes.length }), 8000);
  const resolved = await Promise.all(routes.map((r) => resolveOfflineContentUrl(r)));
  const urls = resolved.filter(Boolean);
  if (!urls.length) {
    showPwaToast(t('pwa.dirCacheFail'));
    return;
  }
  const resp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls }, 120000);
  if (resp && typeof resp.cached === 'number') {
    const cachedDocCount = resp.cached;
    const rawImages = await collectRawImagesFromCachedDocUrls(urls, routePrefix, 60);
    let cachedImgCount = 0;
    if (rawImages.length > 0) {
      const imgResp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls: rawImages }, 120000);
      if (imgResp && typeof imgResp.cached === 'number') cachedImgCount = imgResp.cached;
    }
    if (cachedImgCount > 0) {
      showPwaToast(t('pwa.dirCachedWithImagesToast', { name: dirNode.name, cached: cachedDocCount, total: routes.length, images: cachedImgCount }), 3400);
    } else {
      showPwaToast(t('pwa.dirCachedToast', { name: dirNode.name, cached: cachedDocCount, total: routes.length }), 3200);
    }
  } else {
    showPwaToast(t('pwa.dirCacheFail'));
  }
}

export async function cacheDocRouteOffline(fullRoute, options = {}) {
  const t = window.t || ((k) => k);
  if (state.isShareMode || state.isLocalFolderMode) return { cached: 0, images: 0 };
  if (!fullRoute) {
    showPwaToast(t('pwa.docNeedOpen'));
    return { cached: 0, images: 0 };
  }
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    showPwaToast(t('pwa.swNeedHttps'));
    return { cached: 0, images: 0 };
  }
  const cacheUrl = await resolveOfflineContentUrl(fullRoute);
  if (!cacheUrl) {
    showPwaToast(t('pwa.docCacheFail'));
    return { cached: 0, images: 0 };
  }

  const silent = Boolean(options && options.silent);
  if (!silent) showPwaToast(t('pwa.docCachingToast'), 4000);

  const docResp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls: [cacheUrl] }, 30000);
  if (!docResp || !(docResp.cached > 0)) {
    if (!silent) showPwaToast(t('pwa.docCacheFail'));
    return { cached: 0, images: 0 };
  }

  const repoPrefix = (options && options.repoPrefix) || (state.currentRepo && state.currentRepo.RoutePrefix) || '';
  const imageSet = new Set();
  if (options && typeof options.content === 'string' && options.content) {
    extractMarkdownRawImageUrls(options.content, fullRoute, repoPrefix, 24).forEach((u) => imageSet.add(u));
  } else {
    const cachedImgs = await collectRawImagesFromCachedDocUrls([cacheUrl], repoPrefix, 24);
    cachedImgs.forEach((u) => imageSet.add(u));
  }
  if (options && options.includeDomImages && typeof document !== 'undefined') {
    document.querySelectorAll('.markdown-body img[src^="/raw/"]').forEach((img) => {
      const src = img.getAttribute('src');
      if (src && OFFLINE_IMAGE_EXT_RE.test(src.split('?')[0].split('#')[0])) {
        imageSet.add(src.split('#')[0]);
      }
    });
  }

  let cachedImgCount = 0;
  if (imageSet.size > 0) {
    const imgResp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls: Array.from(imageSet) }, 60000);
    if (imgResp && typeof imgResp.cached === 'number') {
      cachedImgCount = imgResp.cached;
    }
  }

  if (!silent) {
    showPwaToast(
      cachedImgCount > 0
        ? t('pwa.docCachedWithImagesToast', { images: cachedImgCount })
        : t('pwa.docCachedToast')
    );
  }
  const shelfModal = typeof document !== 'undefined' ? document.getElementById('offlineShelfModal') : null;
  if (shelfModal && shelfModal.classList.contains('open')) {
    renderOfflineShelfData();
  }
  return { cached: docResp.cached, images: cachedImgCount };
}

export async function cacheCurrentDocOffline() {
  const t = window.t || ((k) => k);
  if (state.isLocalFolderMode) return;
  if (!state.currentDoc || !state.currentPath) {
    showPwaToast(t('pwa.docNeedOpen'));
    return;
  }
  await cacheDocRouteOffline(state.currentPath, {
    content: state.currentDoc.type === 'markdown' ? (state.currentDoc.content || '') : '',
    repoPrefix: state.currentDoc.repo_prefix || state.currentRepo?.RoutePrefix || '',
    includeDomImages: true
  });
}

export async function renderOfflineShelfData() {
  const listEl = document.getElementById('offlineShelfList');
  const summaryEl = document.getElementById('offlineStorageText');
  const quotaEl = document.getElementById('offlineStorageQuota');
  const fillEl = document.getElementById('offlineStorageBarFill');
  const docCountEl = document.getElementById('offlineDocCount');
  const audioCountEl = document.getElementById('offlineAudioCount');

  const t = window.t || ((k) => k);
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    if (summaryEl) summaryEl.textContent = t('pwa.shelfSwInactive');
    if (listEl) listEl.innerHTML = `<div class="section-empty-hint">${escapeHtml(t('pwa.shelfHttpsOnly'))}</div>`;
    return;
  }

  const resp = await postMessageToSW({ type: 'LIST_OFFLINE_CACHE' }, 8000);
  offlineShelfState.docs = (resp && Array.isArray(resp.docs)) ? resp.docs : [];
  offlineShelfState.audios = (resp && Array.isArray(resp.audios)) ? resp.audios : [];
  const assetCount = (resp && typeof resp.assetCount === 'number') ? resp.assetCount : 0;
  const assetBytes = (resp && typeof resp.assetBytes === 'number') ? resp.assetBytes : 0;

  if (docCountEl) docCountEl.textContent = String(offlineShelfState.docs.length);
  if (audioCountEl) audioCountEl.textContent = String(offlineShelfState.audios.length);

  let totalKnownBytes = assetBytes;
  offlineShelfState.docs.forEach((d) => { totalKnownBytes += (d.size || 0); });
  offlineShelfState.audios.forEach((a) => { totalKnownBytes += (a.size || 0); });

  if (summaryEl) {
    summaryEl.textContent = assetCount > 0
      ? t('pwa.shelfSummaryWithAssets', { docs: offlineShelfState.docs.length, audios: offlineShelfState.audios.length, assets: assetCount })
      : t('pwa.shelfSummary', { docs: offlineShelfState.docs.length, audios: offlineShelfState.audios.length });
  }

  if (navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      const used = est.usage || totalKnownBytes;
      const quota = est.quota || 0;
      if (quotaEl) {
        quotaEl.textContent = quota ? `${formatStorageBytes(used)} / ${formatStorageBytes(quota)}` : formatStorageBytes(used);
      }
      if (fillEl && quota > 0) {
        const pct = Math.min(100, Math.max(2, (used / quota) * 100));
        fillEl.style.width = pct.toFixed(1) + '%';
      }
    } catch (_) {}
  } else if (quotaEl) {
    quotaEl.textContent = formatStorageBytes(totalKnownBytes);
  }

  renderOfflineShelfList();
}

function renderOfflineShelfList() {
  const listEl = document.getElementById('offlineShelfList');
  if (!listEl) return;
  const t = window.t || ((k) => k);
  const isDocs = offlineShelfState.activeTab === 'docs';
  const items = isDocs ? offlineShelfState.docs : offlineShelfState.audios;
  if (!items.length) {
    listEl.innerHTML = `<div class="section-empty-hint">${escapeHtml(isDocs ? t('pwa.shelfEmptyDocs') : t('pwa.shelfEmptyAudios'))}</div>`;
    return;
  }

  listEl.innerHTML = items.map((item) => {
    const subtitle = isDocs
      ? `${item.repoName ? item.repoName + ' · ' : ''}${item.path}${item.size ? ' · ' + formatStorageBytes(item.size) : ''}`
      : `${item.path}${item.size ? ' · ' + formatStorageBytes(item.size) : ''}`;
    return `
      <div class="offline-shelf-item" data-url="${escapeHtml(item.url)}" data-path="${escapeHtml(item.path || '')}" data-repo="${escapeHtml(item.repo || '')}">
        <div class="offline-shelf-item-main" role="button" tabindex="0">
          <div class="offline-shelf-item-title"><span class="inline-meta-svg">${isDocs ? SVG_ICONS.markdown : SVG_ICONS.headphones}</span>${escapeHtml(cleanDocTitle(item.title || item.path))}</div>
          <div class="offline-shelf-item-sub">${escapeHtml(subtitle)}</div>
        </div>
        <button type="button" class="offline-shelf-del-btn" title="${escapeHtml(t('pwa.shelfRemoveTitle'))}" aria-label="${escapeHtml(t('pwa.shelfRemoveAria'))}">${icon('x', { size: 13, strokeWidth: 2.2 })}</button>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.offline-shelf-item').forEach((row) => {
    const url = row.getAttribute('data-url');
    const path = row.getAttribute('data-path');
    const repo = row.getAttribute('data-repo');
    const mainEl = row.querySelector('.offline-shelf-item-main');
    const openItem = () => {
      closeAllModals();
      if (isDocs && path) {
        routeTo(path);
      } else if (!isDocs && url) {
        const title = cleanDocTitle(row.querySelector('.offline-shelf-item-title')?.textContent || path || '');
        cancelPendingAudioFetch();
        audioState.currentDoc = (repo && path) ? { repo_id: repo, rel_path: path, path } : null;
        audioState.queueItem = null;
        if (el.docAudioBar) el.docAudioBar.style.display = 'block';
        if (el.audioTrackTitle) {
          el.audioTrackTitle.textContent = title;
          el.audioTrackTitle.title = title;
        }
        startAudioPlayback(url, title);
      } else if (!isDocs && repo && path) {
        playDocAudio({ repo_id: repo, rel_path: path, path }, false);
      }
    };
    mainEl.addEventListener('click', openItem);
    mainEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openItem();
      }
    });
    row.querySelector('.offline-shelf-del-btn').addEventListener('click', async (e) => {
      e.stopPropagation();
      await postMessageToSW({ type: 'DELETE_OFFLINE_URL', url }, 5000);
      if (!isDocs) offlineCachedAudioUrls.delete(url);
      renderOfflineShelfData();
    });
  });
}

export function openOfflineShelfModal() {
  const modal = document.getElementById('offlineShelfModal');
  if (!modal) return;
  openModal(modal);
  renderOfflineShelfData();
}

let offlineShelfBound = false;

export function initOfflineShelfEvents() {
  if (offlineShelfBound) return;
  offlineShelfBound = true;
  const openBtn = document.getElementById('openOfflineShelfBtn');
  if (openBtn) {
    openBtn.dataset.offlineReady = '1';
    openBtn.addEventListener('click', () => {
      closeHeaderPopovers();
      openOfflineShelfModal();
    });
  }

  const cacheCurrBtn = document.getElementById('offlineCacheCurrentBtn');
  if (cacheCurrBtn) cacheCurrBtn.addEventListener('click', cacheCurrentDocOffline);

  const refreshBtn = document.getElementById('offlineRefreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', renderOfflineShelfData);

  const clearAllBtn = document.getElementById('offlineClearAllBtn');
  if (clearAllBtn) {
    clearAllBtn.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      const confirmed = await showConfirmDialog({
        title: t('pwa.shelfClearAll'),
        message: t('pwa.shelfClearConfirm'),
        confirmText: t('pwa.shelfClearAll'),
        danger: true
      });
      if (!confirmed) return;
      await postMessageToSW({ type: 'CLEAR_OFFLINE_CACHE' }, 5000);
      offlineCachedAudioUrls.clear();
      showPwaToast(t('pwa.shelfClearedToast'));
      renderOfflineShelfData();
    });
  }

  document.querySelectorAll('.offline-shelf-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      offlineShelfState.activeTab = tab.getAttribute('data-shelf-tab') || 'docs';
      document.querySelectorAll('.offline-shelf-tab').forEach((b) => {
        b.classList.toggle('active', b === tab);
      });
      renderOfflineShelfList();
    });
  });
}
