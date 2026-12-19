import { buildAudioUrl, initPodcastSheetAndSleepTimer, openAudioPlayerSheet, playDocAudio, toggleListenQueue } from './audio.js';
import { closeAllModals, closeMobileSidebar, openMobileSidebar, openModal } from './preferences.js';
import { copyContextForAgent, routeTo } from './reader.js';
import { openQuickSearchModal, switchSearchMode } from './search.js';
import { audioState, el, offlineCachedAudioUrls, offlineShelfState, pwaState, state } from './state.js';
import { cleanDocTitle, copyTextToClipboard, escapeHtml, formatStorageBytes } from './utils.js';

export function postMessageToSW(msg, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const target = (navigator.serviceWorker && navigator.serviceWorker.controller) ||
      (pwaState.registration && (pwaState.registration.active || pwaState.registration.waiting));
    if (!target) {
      resolve(null);
      return;
    }
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), timeoutMs);
    channel.port1.onmessage = (ev) => {
      clearTimeout(timer);
      resolve(ev.data || null);
    };
    try {
      target.postMessage(msg, [channel.port2]);
    } catch (_) {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

export function clearPwaPrivateCache() {
  offlineCachedAudioUrls.clear();
  if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
    postMessageToSW({ type: 'CLEAR_PRIVATE_CACHE' }, 3000).catch(() => {});
  }
}

function detectStandaloneMode() {
  const standalone =
    (window.matchMedia && (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: window-controls-overlay)').matches
    )) ||
    window.navigator.standalone === true;
  pwaState.isStandalone = standalone;
  document.documentElement.classList.toggle('is-pwa-standalone', standalone);
  updatePwaBackBtnVisibility();
}

function initWindowControlsOverlay() {
  const root = document.documentElement;
  const wco = navigator.windowControlsOverlay;
  const wcoMq = window.matchMedia ? window.matchMedia('(display-mode: window-controls-overlay)') : null;
  let rafId = 0;

  const syncWcoGeometry = () => {
    rafId = 0;
    const visible = !!(wco && wco.visible) || !!(wcoMq && wcoMq.matches);
    root.classList.toggle('is-wco', visible);
    if (document.body) document.body.classList.toggle('is-wco', visible);

    if (!visible) {
      root.classList.remove('is-wco-right', 'is-wco-left');
      root.style.removeProperty('--wco-inset-left');
      root.style.removeProperty('--wco-inset-right');
      root.style.removeProperty('--wco-height');
      return;
    }

    if (wco && typeof wco.getTitlebarAreaRect === 'function') {
      try {
        const rect = wco.getTitlebarAreaRect();
        if (rect && rect.width > 0) {
          const leftInset = Math.max(0, Math.round(rect.x));
          const rightInset = Math.max(0, Math.round(window.innerWidth - (rect.x + rect.width)));
          const rawH = Math.round(rect.height || 0);
          const h = rawH > 0 ? Math.max(36, rawH) : 38;
          root.classList.toggle('is-wco-right', rightInset > 0);
          root.classList.toggle('is-wco-left', leftInset > 0);
          root.style.setProperty('--wco-inset-left', `${leftInset}px`);
          root.style.setProperty('--wco-inset-right', `${rightInset}px`);
          root.style.setProperty('--wco-height', `${h}px`);
        }
      } catch (_) {}
    }
  };

  const scheduleSync = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(syncWcoGeometry);
  };

  syncWcoGeometry();

  if (wco && typeof wco.addEventListener === 'function') {
    wco.addEventListener('geometrychange', scheduleSync);
  }
  if (wcoMq && typeof wcoMq.addEventListener === 'function') {
    wcoMq.addEventListener('change', () => {
      detectStandaloneMode();
      scheduleSync();
    });
  }
  window.addEventListener('resize', scheduleSync, { passive: true });
}

export function updatePwaBackBtnVisibility() {
  const backBtn = document.getElementById('pwaBackBtn');
  if (!backBtn) return;
  const isRoot = !state.currentPath || state.currentPath === '/';
  const show = pwaState.isStandalone && !isRoot && window.history.length > 1;
  backBtn.style.display = show ? 'inline-flex' : 'none';
}

function updateOnlineBadge() {
  const badge = document.getElementById('pwaOfflineBadge');
  if (!badge) return;
  badge.style.display = navigator.onLine ? 'none' : 'inline-flex';
}

function showPwaUpdateBanner(message) {
  if (pwaState.updateDismissed) return;
  const toast = document.getElementById('pwaUpdateToast');
  const textEl = document.getElementById('pwaUpdateText');
  if (!toast) return;
  if (textEl && message) textEl.textContent = message;
  toast.style.display = 'flex';
}

function hidePwaUpdateBanner() {
  const toast = document.getElementById('pwaUpdateToast');
  if (toast) toast.style.display = 'none';
}

function applyPwaUpdateNow() {
  if (pwaState.reloading) return;
  if (pwaState.waitingWorker) {
    try {
      pwaState.waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    } catch (_) {
      pwaState.reloading = true;
      window.location.reload();
    }
    // 兜底：若 1.5s 内未触发 controllerchange，直接强刷
    setTimeout(() => {
      if (!pwaState.reloading) {
        pwaState.reloading = true;
        window.location.reload();
      }
    }, 1500);
    return;
  }
  pwaState.reloading = true;
  window.location.reload();
}

async function checkServerVersion(force = false) {
  if (!navigator.onLine) return { updated: false, offline: true };
  const now = Date.now();
  if (!force && now - pwaState.lastCheckAt < 20000) {
    return { updated: false, throttled: true };
  }
  pwaState.lastCheckAt = now;

  if (pwaState.registration) {
    pwaState.registration.update().catch(() => {});
  }

  try {
    const res = await fetch('/api/version?t=' + now, { cache: 'no-store' });
    if (!res.ok) return { updated: false };
    const data = await res.json();
    const serverVer = (data && data.version) ? String(data.version).trim() : '';
    if (serverVer && pwaState.version && serverVer !== pwaState.version) {
      pwaState.updateDismissed = false;
      if (pwaState.registration) {
        try { await pwaState.registration.update(); } catch (_) {}
      }
      showPwaUpdateBanner(window.t ? window.t('pwa.updateFoundVer', { ver: serverVer.slice(0, 6) }) : `服务端已更新 (${serverVer.slice(0, 6)})`);
      return { updated: true, serverVersion: serverVer };
    }
    return { updated: false, serverVersion: serverVer };
  } catch (_) {
    return { updated: false };
  }
}

function attachInstallingWorker(worker) {
  if (!worker) return;
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
      pwaState.waitingWorker = worker;
      pwaState.updateDismissed = false;
      showPwaUpdateBanner(window.t ? window.t('pwa.updateFoundRefresh') : '发现新版本，点击立即刷新');
    }
  });
}

function initNativeBrowserMenuGuard() {
  // 屏蔽 App 界面壳上的原生浏览器长按/右键菜单（导航、侧边栏、按钮、弹窗、播放条、图表、图片），
  // 同时保留正文 (.markdown-body)、代码块和输入框中的文字选择与复制能力。
  const isEditableOrSelectableText = (target) => {
    if (!target || target.nodeType !== 1) return false;
    if (target.closest('input, textarea, [contenteditable="true"]')) return true;
    const inArticle = target.closest('.markdown-body, .code-block-wrapper pre');
    if (!inArticle) return false;
    // 正文中的按钮、工具栏、图片、矢量图、链接在长按时不弹浏览器原生菜单
    if (target.closest('button, .btn, a, img, svg, .mermaid-wrapper, .code-header, .properties-card')) {
      const sel = window.getSelection ? window.getSelection().toString().trim() : '';
      return sel.length > 0;
    }
    return true;
  };

  document.addEventListener('contextmenu', (e) => {
    if (!isEditableOrSelectableText(e.target)) {
      e.preventDefault();
    }
  });

  // 阻止导航链接、按钮、图标和侧边栏项被拖拽弹出浏览器幽灵预览
  document.addEventListener('dragstart', (e) => {
    const t = e.target;
    if (t && t.nodeType === 1 && t.closest('header, aside, nav, button, .fab-container, .doc-audio-bar, .listen-queue-drawer, .modal-header, a, img')) {
      e.preventDefault();
    }
  });
}

let offlineQueryInFlight = false;

export async function refreshListenQueueOfflineStatus() {
  if (offlineQueryInFlight || state.isShareMode || !audioState.queue.items.length) return;
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
  offlineQueryInFlight = true;
  try {
    const urls = audioState.queue.items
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
        el.listenQueueList.querySelectorAll('.listen-queue-item').forEach(row => {
          const item = audioState.queue.items.find(v => v.id === row.dataset.id);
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
  if (!el.listenQueueCacheBtn || state.isShareMode || !audioState.queue.items.length) return;
  const t = window.t || ((k) => k);
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    alert(t('pwa.swNeedHttps'));
    return;
  }
  const btn = el.listenQueueCacheBtn;
  const origText = t('audio.queueOfflineBtn');
  btn.disabled = true;
  btn.textContent = t('audio.caching');

  try {
    const urls = [];
    for (const item of audioState.queue.items) {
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

export function handlePwaShortcutAction() {
  try {
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    if (!action) return;
    const sharedTitle = params.get('title') || '';
    const sharedText = params.get('text') || '';
    const sharedUrl = params.get('url') || '';
    ['action', 'title', 'text', 'url'].forEach((k) => params.delete(k));
    const cleanSearch = params.toString();
    const nextUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + window.location.hash;
    window.history.replaceState(null, '', nextUrl);
    if (action === 'search') {
      setTimeout(() => openQuickSearchModal(), 120);
    } else if (action === 'listen') {
      setTimeout(() => toggleListenQueue(), 120);
    } else if (action === 'offline') {
      setTimeout(() => openOfflineShelfModal(), 120);
    } else if (action === 'share-target') {
      const t = window.t || ((k) => k);
      const parts = [];
      if (sharedTitle) parts.push(t('pwa.shareTargetTitle', { val: sharedTitle }));
      if (sharedUrl) parts.push(t('pwa.shareTargetUrl', { val: sharedUrl }));
      if (sharedText) parts.push(t('pwa.shareTargetText', { val: sharedText }));
      const combined = parts.join('\n');
      if (combined) {
        setTimeout(async () => {
          const copied = await copyTextToClipboard(combined);
          if (copied) {
            showPwaToast(t('pwa.shareTargetCopiedToast'), 3200);
          } else {
            openQuickSearchModal(sharedTitle || sharedText.slice(0, 40));
          }
        }, 150);
      }
    }
  } catch (_) {}
}

// =========================================================================
// PWA v2：底部原生 Tab Bar + 左右滑切章 + 键盘防顶乱 + 离线书架 + 全屏播客 + 睡前定时 + 划词浮层
// =========================================================================
let pwaToastTimer = null;

export function showPwaToast(message, durationMs = 2600) {
  const elToast = document.getElementById('pwaToastNotice');
  if (!elToast || !message) return;
  elToast.textContent = message;
  elToast.style.display = 'flex';
  clearTimeout(pwaToastTimer);
  pwaToastTimer = setTimeout(() => {
    elToast.style.display = 'none';
  }, durationMs);
}

export function syncAppBadge() {
  if (typeof navigator === 'undefined') return;
  const count = audioState.queue && audioState.queue.items
    ? audioState.queue.items.filter(i => i.status !== 'completed').length
    : 0;
  try {
    if (count > 0 && typeof navigator.setAppBadge === 'function') {
      navigator.setAppBadge(count).catch(() => {});
    } else if (count === 0 && typeof navigator.clearAppBadge === 'function') {
      navigator.clearAppBadge().catch(() => {});
    }
  } catch (_) {}
}

// --- 1. 移动端底部原生 Tab Bar 与虚拟键盘适配 ---
function setActiveMobileTab(tabKey) {
  document.querySelectorAll('#mobileTabBar .mobile-tab-item').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-mob-tab') === tabKey);
  });
}

function initMobileNativeTabBarAndKeyboard() {
  const tabBar = document.getElementById('mobileTabBar');
  if (tabBar) {
    tabBar.addEventListener('click', (e) => {
      const btn = e.target.closest('.mobile-tab-item');
      if (!btn) return;
      const tab = btn.getAttribute('data-mob-tab');
      if (tab === 'dirs') {
        if (el.sidebar && el.sidebar.classList.contains('open')) {
          closeMobileSidebar();
          setActiveMobileTab('read');
        } else {
          openMobileSidebar();
          setActiveMobileTab('dirs');
        }
      } else if (tab === 'read') {
        closeMobileSidebar();
        closeAllModals();
        if (el.listenQueueDrawer) el.listenQueueDrawer.style.display = 'none';
        setActiveMobileTab('read');
      } else if (tab === 'search') {
        closeMobileSidebar();
        setActiveMobileTab('search');
        openQuickSearchModal();
      } else if (tab === 'listen') {
        closeMobileSidebar();
        setActiveMobileTab('listen');
        if (audioState.audio && audioState.audio.src && (audioState.currentDoc || audioState.queueItem)) {
          openAudioPlayerSheet();
        } else {
          toggleListenQueue();
        }
      } else if (tab === 'offline') {
        closeMobileSidebar();
        setActiveMobileTab('offline');
        openOfflineShelfModal();
      }
    });
  }

  // iOS / Android Standalone 虚拟键盘弹起检测，自动隐藏底部固定栏避免顶乱输入框
  if (window.visualViewport) {
    const baselineHeight = window.innerHeight;
    const onViewportResize = () => {
      const vv = window.visualViewport;
      const isKeyboard = vv && vv.height < Math.max(baselineHeight, window.innerHeight) * 0.78;
      document.body.classList.toggle('is-keyboard-open', !!isKeyboard);
    };
    window.visualViewport.addEventListener('resize', onViewportResize);
  }
}

// --- 2. 左右滑切上下篇手势（规避 24px 系统边缘手势与代码/表格/图表横滚） ---
function initSwipeChapterGesture() {
  if (!el.contentArea) return;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let tracking = false;
  const hint = document.getElementById('swipeNavHint');

  const hideHint = () => {
    if (hint) {
      hint.style.display = 'none';
      hint.classList.remove('is-left', 'is-right', 'is-ready');
    }
  };

  el.contentArea.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    if (state.isShareMode || document.body.classList.contains('modal-open')) return;
    const t = e.touches[0];
    // 留出 24px 边缘给系统侧滑返回手势
    if (t.clientX < 24 || t.clientX > window.innerWidth - 24) return;
    // 忽略可横向滚动元素或输入框
    if (e.target && e.target.closest('pre, code, table, .mermaid-wrapper, input, textarea, .code-block-wrapper')) return;
    const sel = window.getSelection ? window.getSelection().toString().trim() : '';
    if (sel.length > 0) return;

    startX = t.clientX;
    startY = t.clientY;
    startTime = Date.now();
    tracking = true;
  }, { passive: true });

  el.contentArea.addEventListener('touchmove', (e) => {
    if (!tracking || !e.touches || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (Math.abs(dy) > Math.abs(dx) * 0.7) {
      tracking = false;
      hideHint();
      return;
    }
    if (Math.abs(dx) < 35) return;

    const targetDoc = dx > 0 ? state.prevDoc : state.nextDoc;
    if (!targetDoc) {
      hideHint();
      return;
    }
    if (hint) {
      const t = window.t || ((k) => k);
      const title = cleanDocTitle(targetDoc.name);
      const label = dx > 0 ? t('pwa.swipePrev', { title }) : t('pwa.swipeNext', { title });
      hint.textContent = label;
      hint.style.display = 'inline-flex';
      hint.classList.toggle('is-left', dx > 0);
      hint.classList.toggle('is-right', dx < 0);
      hint.classList.toggle('is-ready', Math.abs(dx) >= 88);
    }
  }, { passive: true });

  el.contentArea.addEventListener('touchend', (e) => {
    if (!tracking) return;
    tracking = false;
    hideHint();
    if (!e.changedTouches || !e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;
    const elapsed = Date.now() - startTime;
    if (elapsed > 600 || Math.abs(dx) < 88 || Math.abs(dx) < Math.abs(dy) * 2.1) return;

    if (dx > 0 && state.prevDoc && state.prevDoc.fullRoute) {
      routeTo(state.prevDoc.fullRoute);
    } else if (dx < 0 && state.nextDoc && state.nextDoc.fullRoute) {
      routeTo(state.nextDoc.fullRoute);
    }
  }, { passive: true });

  el.contentArea.addEventListener('touchcancel', () => {
    tracking = false;
    hideHint();
  }, { passive: true });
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
  if (state.isShareMode) return;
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
  const urls = routes.map((r) => `/api/content?path=${encodeURIComponent(r)}`);
  const resp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls }, 120000);
  if (resp && typeof resp.cached === 'number') {
    showPwaToast(t('pwa.dirCachedToast', { name: dirNode.name, cached: resp.cached, total: routes.length }), 3200);
  } else {
    showPwaToast(t('pwa.dirCacheFail'));
  }
}

async function cacheCurrentDocOffline() {
  const t = window.t || ((k) => k);
  if (!state.currentDoc || !state.currentPath) {
    showPwaToast(t('pwa.docNeedOpen'));
    return;
  }
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    showPwaToast(t('pwa.swNeedHttps'));
    return;
  }
  const urls = [`/api/content?path=${encodeURIComponent(state.currentPath)}`];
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
        <div class="offline-shelf-item-main">
          <div class="offline-shelf-item-title">${isDocs ? '📄' : '🎧'} ${escapeHtml(cleanDocTitle(item.title || item.path))}</div>
          <div class="offline-shelf-item-sub">${escapeHtml(subtitle)}</div>
        </div>
        <button type="button" class="offline-shelf-del-btn" title="${escapeHtml(t('pwa.shelfRemoveTitle'))}" aria-label="${escapeHtml(t('pwa.shelfRemoveAria'))}">✕</button>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.offline-shelf-item').forEach((row) => {
    const url = row.getAttribute('data-url');
    const path = row.getAttribute('data-path');
    const repo = row.getAttribute('data-repo');
    row.querySelector('.offline-shelf-item-main').addEventListener('click', () => {
      closeAllModals();
      if (isDocs && path) {
        routeTo(path);
      } else if (!isDocs && repo && path) {
        playDocAudio({ repo_id: repo, rel_path: path, path }, false);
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

function openOfflineShelfModal() {
  const modal = document.getElementById('offlineShelfModal');
  if (!modal) return;
  openModal(modal);
  renderOfflineShelfData();
}

// --- 5. 正文划词轻量动作浮层（复制带源引用 / 站内搜 / 复制给 Paseo AI） ---
function initSelectionActionPopover() {
  const pop = document.getElementById('selectionActionPopover');
  const copyBtn = document.getElementById('selCopyQuoteBtn');
  const searchBtn = document.getElementById('selSearchBtn');
  const aiBtn = document.getElementById('selCopyPromptBtn');
  if (!pop) return;

  let currentSelectedText = '';
  let selTimer = null;

  const hidePopover = () => {
    pop.style.display = 'none';
    currentSelectedText = '';
  };

  const updatePopover = () => {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hidePopover();
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2 || text.length > 1500) {
      hidePopover();
      return;
    }
    const range = sel.getRangeAt(0);
    const ancestor = range.commonAncestorContainer;
    const anchorEl = ancestor.nodeType === 1 ? ancestor : ancestor.parentElement;
    if (!anchorEl || !anchorEl.closest('.markdown-body')) {
      hidePopover();
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hidePopover();
      return;
    }

    currentSelectedText = text;
    if (aiBtn) {
      aiBtn.style.display = !state.isShareMode ? 'inline-flex' : 'none';
    }
    pop.style.display = 'flex';
    const popW = pop.offsetWidth || 200;
    const popH = pop.offsetHeight || 36;
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left + rect.width / 2 - popW / 2));
    let top = rect.top - popH - 10;
    if (top < 64) {
      top = Math.min(window.innerHeight - popH - 76, rect.bottom + 10);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  };

  document.addEventListener('selectionchange', () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(updatePopover, 220);
  });

  if (el.contentArea) {
    el.contentArea.addEventListener('scroll', hidePopover, { passive: true });
  }

  // 防止点击浮层按钮时提前清空选区
  pop.addEventListener('mousedown', (e) => e.preventDefault());

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      if (!currentSelectedText) return;
      const t = window.t || ((k) => k);
      const docTitle = state.currentDoc ? cleanDocTitle((state.currentDoc.rel_path || state.currentDoc.path || '').split('/').pop()) : document.title;
      const quoted = `> ${currentSelectedText.replace(/\n/g, '\n> ')}\n\n${t('pwa.selQuoteSource', { title: docTitle, url: window.location.href })}`;
      await copyTextToClipboard(quoted);
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
      showPwaToast(t('pwa.selQuoteCopiedToast'));
    });
  }

  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      const kw = currentSelectedText.slice(0, 60);
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
      openQuickSearchModal(kw);
      if (typeof switchSearchMode === 'function') switchSearchMode('content');
    });
  }

  if (aiBtn) {
    aiBtn.addEventListener('click', async () => {
      const snippet = currentSelectedText.slice(0, 1200);
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
      await copyContextForAgent(state.currentDoc, snippet);
    });
  }
}

function initOfflineShelfEvents() {
  const openBtn = document.getElementById('openOfflineShelfBtn');
  if (openBtn) {
    openBtn.addEventListener('click', () => {
      const pop = document.getElementById('fontPopover');
      if (pop) pop.style.display = 'none';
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
      if (!confirm(t('pwa.shelfClearConfirm'))) return;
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

function initPwaV2Features() {
  initMobileNativeTabBarAndKeyboard();
  initSwipeChapterGesture();
  initOfflineShelfEvents();
  initPodcastSheetAndSleepTimer();
  initSelectionActionPopover();
}

export function initPwaExperience() {
  const versionMeta = document.querySelector('meta[name="doclens-version"]');
  pwaState.version = (versionMeta && versionMeta.content && versionMeta.content !== '__DOCLENS_VERSION__')
    ? versionMeta.content.trim()
    : '';

  const versionHint = document.getElementById('pwaVersionHint');
  if (versionHint) {
    const ver = pwaState.version ? pwaState.version.slice(0, 8) : 'dev';
    versionHint.textContent = window.t ? window.t('pwa.versionLabel', { ver }) : `当前版本: ${ver}`;
  }

  detectStandaloneMode();
  initWindowControlsOverlay();
  updateOnlineBadge();
  initNativeBrowserMenuGuard();
  initPwaV2Features();

  if (window.matchMedia) {
    const mq = window.matchMedia('(display-mode: standalone)');
    if (mq.addEventListener) mq.addEventListener('change', detectStandaloneMode);
  }

  const backBtn = document.getElementById('pwaBackBtn');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      if (window.history.length > 1) {
        window.history.back();
      }
    });
  }

  const updateNowBtn = document.getElementById('pwaUpdateNowBtn');
  if (updateNowBtn) updateNowBtn.addEventListener('click', applyPwaUpdateNow);

  const dismissBtn = document.getElementById('pwaUpdateDismissBtn');
  if (dismissBtn) {
    dismissBtn.addEventListener('click', () => {
      pwaState.updateDismissed = true;
      hidePwaUpdateBanner();
    });
  }

  const checkBtn = document.getElementById('pwaCheckUpdateBtn');
  if (checkBtn) {
    checkBtn.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      checkBtn.disabled = true;
      checkBtn.textContent = t('pwa.checking');
      const res = await checkServerVersion(true);
      if (res && res.updated) {
        checkBtn.textContent = t('pwa.updateBadgeNew');
      } else if (res && res.offline) {
        checkBtn.textContent = t('pwa.updateBadgeOffline');
      } else {
        checkBtn.textContent = t('pwa.updateBadgeLatest');
      }
      setTimeout(() => {
        checkBtn.disabled = false;
        checkBtn.textContent = t('header.pwaCheckUpdateBtn');
      }, 2000);
    });
  }

  // 捕获标准 PWA 安装事件（仅主知识库展示，访客分享页不打扰）
  const installBtn = document.getElementById('pwaInstallBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    if (state.isShareMode) return;
    e.preventDefault();
    pwaState.deferredInstallPrompt = e;
    if (installBtn) installBtn.style.display = 'inline-flex';
  });

  window.addEventListener('appinstalled', () => {
    pwaState.deferredInstallPrompt = null;
    if (installBtn) installBtn.style.display = 'none';
    detectStandaloneMode();
  });

  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      if (pwaState.deferredInstallPrompt) {
        pwaState.deferredInstallPrompt.prompt();
        try { await pwaState.deferredInstallPrompt.userChoice; } catch (_) {}
        pwaState.deferredInstallPrompt = null;
        installBtn.style.display = 'none';
      } else {
        const t = window.t || ((k) => k);
        alert(t('pwa.iosInstallAlert'));
      }
    });

    // iOS Safari 非独立模式展示轻量安装入口
    const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);
    if (isIOS && !pwaState.isStandalone && !state.isShareMode) {
      installBtn.style.display = 'inline-flex';
      installBtn.setAttribute('data-i18n', 'header.pwaInstallIosBtn');
      installBtn.textContent = window.t ? window.t('header.pwaInstallIosBtn') : '📲 添加到主屏幕 (iOS)';
    }
  }

  // 注册 Service Worker（安全上下文 / localhost 生效，纯 HTTP 通道静默降级仍保有 /api/version 感知）
  if ('serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then((reg) => {
        pwaState.registration = reg;
        if (reg.waiting) {
          pwaState.waitingWorker = reg.waiting;
          showPwaUpdateBanner(window.t ? window.t('pwa.updateFoundRefresh') : '发现新版本，点击立即刷新');
        }
        if (reg.installing) {
          attachInstallingWorker(reg.installing);
        }
        reg.addEventListener('updatefound', () => {
          attachInstallingWorker(reg.installing);
        });
      })
      .catch(() => {});

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (pwaState.reloading) return;
      pwaState.reloading = true;
      window.location.reload();
    });
  }

  // 多路触发服务端更新检测：前台切回、窗口聚焦、网络恢复、周期性轮询
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkServerVersion(false);
    }
  });
  window.addEventListener('focus', () => checkServerVersion(false));
  window.addEventListener('online', () => {
    updateOnlineBadge();
    checkServerVersion(true);
  });
  window.addEventListener('offline', updateOnlineBadge);
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      checkServerVersion(false);
    }
  }, 5 * 60 * 1000);
}
