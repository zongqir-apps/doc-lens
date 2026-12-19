import { resolveOfflineContentUrl } from './api.js';
import { buildAudioUrl, cancelPendingAudioFetch, playDocAudio, startAudioPlayback } from './audio.js';
import { showConfirmDialog } from './dialog.js';
import { icon, SVG_ICONS } from './icons.js';
import { closeAllModals, closeHeaderPopovers, openModal } from './preferences.js';
import { postMessageToSW, showPwaToast } from './pwa.js';
import { routeTo } from './reader.js';
import { audioState, el, offlineCachedAudioUrls, offlineShelfState, state } from './state.js';
import { cleanDocTitle, escapeHtml, formatStorageBytes } from './utils.js';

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
    showPwaToast(t('pwa.dirCachedToast', { name: dirNode.name, cached: resp.cached, total: routes.length }), 3200);
  } else {
    showPwaToast(t('pwa.dirCacheFail'));
  }
}

export async function cacheCurrentDocOffline() {
  const t = window.t || ((k) => k);
  if (state.isLocalFolderMode) return;
  if (!state.currentDoc || !state.currentPath) {
    showPwaToast(t('pwa.docNeedOpen'));
    return;
  }
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    showPwaToast(t('pwa.swNeedHttps'));
    return;
  }
  const cacheUrl = await resolveOfflineContentUrl(state.currentPath);
  if (!cacheUrl) {
    showPwaToast(t('pwa.docCacheFail'));
    return;
  }
  const urls = [cacheUrl];
  showPwaToast(t('pwa.docCachingToast'), 4000);
  const resp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls }, 30000);
  if (resp && resp.cached > 0) {
    showPwaToast(t('pwa.docCachedToast'));
    renderOfflineShelfData();
  } else {
    showPwaToast(t('pwa.docCacheFail'));
  }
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

  if (docCountEl) docCountEl.textContent = String(offlineShelfState.docs.length);
  if (audioCountEl) audioCountEl.textContent = String(offlineShelfState.audios.length);

  let totalKnownBytes = 0;
  offlineShelfState.docs.forEach((d) => { totalKnownBytes += (d.size || 0); });
  offlineShelfState.audios.forEach((a) => { totalKnownBytes += (a.size || 0); });

  if (summaryEl) {
    summaryEl.textContent = t('pwa.shelfSummary', { docs: offlineShelfState.docs.length, audios: offlineShelfState.audios.length });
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

export function initOfflineShelfEvents() {
  const openBtn = document.getElementById('openOfflineShelfBtn');
  if (openBtn) {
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
