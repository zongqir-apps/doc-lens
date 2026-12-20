import { fetchServerVersion } from './api.js';
import { showConfirmDialog } from './dialog.js';
import { initPodcastSheetAndSleepTimer, toggleListenQueue } from './listen-queue.js';
import { initMobileImmersiveHeader, initMobileKeyboardGuard, initMobileSheetAndDrawerGestures, initSwipeChapterGesture } from './pwa-mobile.js';
import { initOfflineShelfEvents, openOfflineShelfModal } from './pwa-offline.js';
import { initSelectionActionPopover } from './pwa-selection.js';
import { routeTo } from './reader.js';
import { openQuickSearchModal } from './search.js';
import { audioState, offlineCachedAudioUrls, pwaState, state } from './state.js';
import { copyTextToClipboard } from './utils.js';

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

export const PWA_NAV_INDEX_KEY = 'docLensNavIdx';

function buildNavHistoryState(index) {
  const prev = (typeof window !== 'undefined' && window.history && window.history.state && typeof window.history.state === 'object')
    ? window.history.state
    : {};
  return { ...prev, [PWA_NAV_INDEX_KEY]: index };
}

export function isMobilePwaDevice(env = {}) {
  const ua = typeof env.userAgent === 'string'
    ? env.userAgent
    : (typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '');
  const matchMediaFn = env.matchMedia || (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null);
  const width = typeof env.innerWidth === 'number'
    ? env.innerWidth
    : (typeof window !== 'undefined' ? window.innerWidth : 1280);

  if (width > 0 && width <= 768) return true;
  if (matchMediaFn && matchMediaFn('(hover: none) and (pointer: coarse)').matches) return true;
  if (/Android|iPhone|iPod|Windows Phone|Mobile/i.test(ua)) return true;
  return false;
}

export function shouldShowPwaBackBtn({
  isStandalone = pwaState.isStandalone,
  navIndex = pwaState.navIndex,
  historyLength = (typeof window !== 'undefined' && window.history ? window.history.length : 1),
  isMobile = isMobilePwaDevice()
} = {}) {
  return Boolean(isStandalone && !isMobile && navIndex > 0 && historyLength > 1);
}

export function initPwaHistoryTracker() {
  if (typeof window === 'undefined' || !window.history) return 0;
  const existing = window.history.state;
  const existingIdx = (existing && typeof existing === 'object' && Number.isInteger(existing[PWA_NAV_INDEX_KEY]) && existing[PWA_NAV_INDEX_KEY] >= 0)
    ? existing[PWA_NAV_INDEX_KEY]
    : 0;
  pwaState.navIndex = existingIdx;
  try {
    if (!existing || typeof existing !== 'object' || existing[PWA_NAV_INDEX_KEY] !== existingIdx) {
      window.history.replaceState(buildNavHistoryState(existingIdx), '', window.location.href);
    }
  } catch (_) {}
  updatePwaBackBtnVisibility();
  return pwaState.navIndex;
}

export function pushAppHistory(url) {
  const nextIdx = (Number.isInteger(pwaState.navIndex) && pwaState.navIndex >= 0 ? pwaState.navIndex : 0) + 1;
  pwaState.navIndex = nextIdx;
  if (typeof window !== 'undefined' && window.history) {
    try {
      window.history.pushState(buildNavHistoryState(nextIdx), '', url);
    } catch (_) {}
  }
  updatePwaBackBtnVisibility();
  return nextIdx;
}

export function replaceAppHistory(url) {
  const curIdx = (Number.isInteger(pwaState.navIndex) && pwaState.navIndex >= 0) ? pwaState.navIndex : 0;
  if (typeof window !== 'undefined' && window.history) {
    try {
      window.history.replaceState(buildNavHistoryState(curIdx), '', url);
    } catch (_) {}
  }
  updatePwaBackBtnVisibility();
  return curIdx;
}

export function syncPwaNavIndexFromHistory(histState) {
  const st = (histState !== undefined && histState !== null)
    ? histState
    : (typeof window !== 'undefined' && window.history ? window.history.state : null);
  if (st && typeof st === 'object' && Number.isInteger(st[PWA_NAV_INDEX_KEY]) && st[PWA_NAV_INDEX_KEY] >= 0) {
    pwaState.navIndex = st[PWA_NAV_INDEX_KEY];
  } else {
    pwaState.navIndex = 0;
  }
  updatePwaBackBtnVisibility();
  return pwaState.navIndex;
}

export function updatePwaBackBtnVisibility() {
  const backBtn = typeof document !== 'undefined' ? document.getElementById('pwaBackBtn') : null;
  if (!backBtn) return;
  const show = shouldShowPwaBackBtn();
  backBtn.style.display = show ? 'inline-flex' : 'none';
}

function updateOnlineBadge() {
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('is-offline', !navigator.onLine);
  }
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
  const installing = pwaState.registration && pwaState.registration.installing;
  if (installing) {
    showPwaToast(window.t ? window.t('pwa.checking') : '正在完成新版本安装...', 4000);
    const onState = () => {
      if (installing.state === 'installed') {
        installing.removeEventListener('statechange', onState);
        pwaState.waitingWorker = installing;
        try {
          installing.postMessage({ type: 'SKIP_WAITING' });
        } catch (_) {
          pwaState.reloading = true;
          window.location.reload();
        }
      } else if (installing.state === 'redundant') {
        installing.removeEventListener('statechange', onState);
        pwaState.reloading = true;
        window.location.reload();
      }
    };
    installing.addEventListener('statechange', onState);
    setTimeout(() => {
      if (!pwaState.reloading) {
        pwaState.reloading = true;
        window.location.reload();
      }
    }, 10000);
    return;
  }
  pwaState.reloading = true;
  window.location.reload();
}

async function checkServerVersion(force = false) {
  if (state.isShareMode) return { updated: false };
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
    const serverVer = await fetchServerVersion(now);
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

const SELECT_LOCK_KEY = 'doc_lens_select_lock_v3';

function resolveDefaultSelectMode() {
  try {
    const saved = localStorage.getItem(SELECT_LOCK_KEY);
    if (saved === 'locked' || saved === 'selectable') return saved;
  } catch (_) {}
  // 手机触屏默认开启防弹窗锁（彻底告别误触谷歌搜索底条与系统选字弹窗）；划线走右下角「荧光笔模式」
  if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
    return 'locked';
  }
  return 'selectable';
}

export function getSelectLockMode() {
  if (typeof document !== 'undefined') {
    return document.documentElement.classList.contains('reading-select-lock') ? 'locked' : 'selectable';
  }
  return resolveDefaultSelectMode();
}

export function canUseNativeShare() {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export async function shareViaSystem({ title = '', text = '', url = '', files = null } = {}) {
  if (!canUseNativeShare()) {
    return { ok: false, unsupported: true };
  }
  const payload = {};
  if (title) payload.title = String(title);
  if (text) payload.text = String(text);
  if (url) payload.url = String(url);
  if (Array.isArray(files) && files.length > 0 && typeof navigator.canShare === 'function') {
    try {
      if (navigator.canShare({ files })) {
        payload.files = files;
      }
    } catch (_) {}
  }
  try {
    await navigator.share(payload);
    return { ok: true };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { ok: false, cancelled: true };
    }
    return { ok: false, error: err };
  }
}

export function resolveLastReadRoute(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  if (!storage || typeof storage.getItem !== 'function') return '';
  try {
    const raw = storage.getItem('doc_lens_recent_reads');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sorted = [...parsed]
          .filter((item) => item && typeof item.path === 'string' && item.path && item.path !== '/')
          .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        if (sorted.length > 0) return sorted[0].path;
      }
    }
  } catch (_) {}
  try {
    const lastRepo = storage.getItem('doc_lens_last_repo');
    if (lastRepo) {
      const lastActive = storage.getItem('doc_lens_last_active_' + lastRepo);
      if (lastActive && lastActive !== '/') return lastActive;
    }
  } catch (_) {}
  return '';
}

export function applyReadingSelectLock(mode, notify = false) {
  const normalized = mode === 'locked' ? 'locked' : 'selectable';
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('reading-select-lock', normalized === 'locked');
    document.querySelectorAll('.select-mode-opt-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-select-mode') === normalized);
    });
    if (normalized === 'locked') {
      try {
        if (window.getSelection) window.getSelection().removeAllRanges();
      } catch (_) {}
      const selPop = document.getElementById('selectionActionPopover');
      if (selPop) selPop.style.display = 'none';
    }
  }
  try {
    localStorage.setItem(SELECT_LOCK_KEY, normalized);
  } catch (_) {}
  if (notify) {
    const t = window.t || ((k) => k);
    showPwaToast(normalized === 'locked' ? t('pwa.selectLockedToast') : t('pwa.selectAllowedToast'), 2600);
  }
}

function initReadingSelectLock() {
  applyReadingSelectLock(resolveDefaultSelectMode(), false);
  document.querySelectorAll('.select-mode-opt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-select-mode');
      if (mode) applyReadingSelectLock(mode, true);
    });
  });
}

function setDiagText(id, text, stateCls) {
  const node = document.getElementById(id);
  if (!node) return;
  node.textContent = text;
  node.classList.remove('is-ok', 'is-warn', 'is-err');
  if (stateCls) node.classList.add(stateCls);
}

export async function refreshPwaDiagnostics(probeManifest = false) {
  if (typeof document === 'undefined') return;
  const t = window.t || ((k) => k);
  const isWco = document.documentElement.classList.contains('is-wco');
  if (isWco) {
    setDiagText('pwaDiagMode', t('pwa.diagModeWco'), 'is-ok');
  } else if (pwaState.isStandalone) {
    setDiagText('pwaDiagMode', t('pwa.diagModeStandalone'), 'is-ok');
  } else {
    setDiagText('pwaDiagMode', t('pwa.diagModeBrowser'), 'is-warn');
  }

  const isSecure = typeof window !== 'undefined' && (window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  if (!('serviceWorker' in navigator) || !isSecure) {
    setDiagText('pwaDiagSw', t('pwa.diagSwNoHttps'), 'is-err');
  } else if (pwaState.swError) {
    setDiagText('pwaDiagSw', t('pwa.diagSwBlocked'), 'is-err');
  } else if (navigator.serviceWorker.controller || (pwaState.registration && pwaState.registration.active)) {
    setDiagText('pwaDiagSw', t('pwa.diagSwActive'), 'is-ok');
  } else {
    setDiagText('pwaDiagSw', t('pwa.diagSwPending'), 'is-warn');
  }

  if (!probeManifest) return;
  try {
    const res = await fetch('/manifest.webmanifest', { credentials: 'same-origin', cache: 'no-store' });
    const ct = (res.headers.get('Content-Type') || '').toLowerCase();
    if (res.ok && !res.redirected && ct.includes('json')) {
      setDiagText('pwaDiagManifest', t('pwa.diagManifestOk'), 'is-ok');
    } else if (res.redirected || ct.includes('text/html')) {
      setDiagText('pwaDiagManifest', t('pwa.diagManifestRedirect'), 'is-err');
    } else {
      setDiagText('pwaDiagManifest', `HTTP ${res.status}`, 'is-err');
    }
  } catch (_) {
    setDiagText('pwaDiagManifest', t('pwa.diagManifestError'), 'is-err');
  }
}

function initNativeBrowserMenuGuard() {
  // 桌面端分场景右键菜单与移动端受控长按菜单延后至首屏闲时懒加载，降低冷启动解析压力
  const bootContextMenus = () => {
    import('./pwa-context-ui.js')
      .then((m) => m.initPwaContextMenus())
      .catch(() => {});
  };
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(bootContextMenus, { timeout: 400 });
  } else {
    setTimeout(bootContextMenus, 120);
  }

  // 阻止导航链接、按钮、图标、正文图片与侧边栏项被拖拽弹出浏览器幽灵预览
  document.addEventListener('dragstart', (e) => {
    const t = e.target;
    if (t && t.nodeType === 1 && t.closest('header, aside, nav, button, .fab-container, .doc-audio-bar, .listen-queue-drawer, .modal-header, a, img')) {
      e.preventDefault();
    }
  });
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
    replaceAppHistory(nextUrl);
    if (action === 'resume') {
      const t = window.t || ((k) => k);
      const targetRoute = resolveLastReadRoute();
      if (targetRoute) {
        setTimeout(() => routeTo(targetRoute, true, { restoreScroll: true }), 80);
      } else {
        setTimeout(() => showPwaToast(t('pwa.resumeNoneToast'), 2800), 120);
      }
    } else if (action === 'search') {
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
          const copiedInitial = await copyTextToClipboard(combined);
          const wantSearch = await showConfirmDialog({
            title: t('pwa.shareTargetDialogTitle'),
            message: combined.slice(0, 360) + (copiedInitial ? `\n\n(${t('pwa.shareTargetCopiedShort')})` : ''),
            confirmText: t('pwa.shareTargetSearchBtn'),
            cancelText: copiedInitial ? t('common.close') : t('pwa.shareTargetCopyBtn')
          });
          if (wantSearch) {
            openQuickSearchModal((sharedTitle || sharedText || sharedUrl).slice(0, 48));
          } else if (!copiedInitial) {
            const copied = await copyTextToClipboard(combined);
            if (copied) showPwaToast(t('pwa.shareTargetCopiedToast'), 3000);
          }
        }, 150);
      }
    }
  } catch (_) {}
}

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

function initPwaV2Features() {
  initMobileKeyboardGuard();
  initSwipeChapterGesture();
  initMobileSheetAndDrawerGestures();
  initMobileImmersiveHeader();
  initOfflineShelfEvents();
  initPodcastSheetAndSleepTimer();
  initSelectionActionPopover();
}

export function initPwaExperience() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('__reauth')) {
      params.delete('__reauth');
      const cleanSearch = params.toString();
      replaceAppHistory(window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + window.location.hash);
    }
  } catch (_) {}

  const versionMeta = document.querySelector('meta[name="doclens-version"]');
  pwaState.version = (versionMeta && versionMeta.content && versionMeta.content !== '__DOCLENS_VERSION__')
    ? versionMeta.content.trim()
    : '';

  const versionHint = document.getElementById('pwaVersionHint');
  if (versionHint) {
    const ver = pwaState.version ? pwaState.version.slice(0, 8) : 'dev';
    versionHint.textContent = window.t ? window.t('pwa.versionLabel', { ver }) : `当前版本: ${ver}`;
  }

  initPwaHistoryTracker();
  detectStandaloneMode();
  initWindowControlsOverlay();
  updateOnlineBadge();
  initReadingSelectLock();
  initNativeBrowserMenuGuard();
  initPwaV2Features();
  refreshPwaDiagnostics(false);

  const appMenuBtn = document.getElementById('appMenuBtn');
  if (appMenuBtn) {
    appMenuBtn.addEventListener('click', () => {
      setTimeout(() => {
        const pop = document.getElementById('appMenuPopover');
        if (pop && getComputedStyle(pop).display !== 'none') {
          refreshPwaDiagnostics(true);
        }
      }, 0);
    });
  }
  window.addEventListener('i18n-changed', () => refreshPwaDiagnostics(false));

  if (window.matchMedia) {
    const mq = window.matchMedia('(display-mode: standalone)');
    if (mq.addEventListener) mq.addEventListener('change', detectStandaloneMode);
    const coarseMq = window.matchMedia('(hover: none) and (pointer: coarse)');
    if (coarseMq.addEventListener) coarseMq.addEventListener('change', updatePwaBackBtnVisibility);
  }
  window.addEventListener('resize', updatePwaBackBtnVisibility, { passive: true });

  const backBtn = document.getElementById('pwaBackBtn');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      if (pwaState.navIndex > 0 && window.history.length > 1) {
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
      const labelEl = checkBtn.querySelector('span') || checkBtn;
      checkBtn.disabled = true;
      labelEl.textContent = t('pwa.checking');
      const res = await checkServerVersion(true);
      if (res && res.updated) {
        labelEl.textContent = t('pwa.updateBadgeNew');
      } else if (res && res.offline) {
        labelEl.textContent = t('pwa.updateBadgeOffline');
      } else {
        labelEl.textContent = t('pwa.updateBadgeLatest');
      }
      setTimeout(() => {
        checkBtn.disabled = false;
        labelEl.textContent = t('header.pwaCheckUpdateBtn');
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
        showConfirmDialog({
          title: t('header.pwaInstallIosBtn'),
          message: t('pwa.iosInstallAlert'),
          confirmText: t('common.confirm'),
          infoOnly: true
        });
      }
    });

    // iOS Safari 非独立模式展示轻量安装入口
    const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);
    if (isIOS && !pwaState.isStandalone && !state.isShareMode) {
      installBtn.style.display = 'inline-flex';
      const labelEl = installBtn.querySelector('span') || installBtn;
      labelEl.setAttribute('data-i18n', 'header.pwaInstallIosBtn');
      labelEl.textContent = window.t ? window.t('header.pwaInstallIosBtn') : '添加到主屏幕 (iOS)';
    }
  }

  // 注册 Service Worker（仅主站登录场景注册；访客分享页跳过，避免请求受 CF Access 保护的 / 与 /sw.js）
  if (!state.isShareMode && 'serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then((reg) => {
        pwaState.swError = '';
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
        refreshPwaDiagnostics(false);
      })
      .catch((err) => {
        pwaState.swError = (err && err.message) ? err.message : 'register_failed';
        refreshPwaDiagnostics(false);
      });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || pwaState.reloading) return;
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
  // Cache-First 壳模式下首屏不等待 / 网络请求，后台错峰静默探测服务端新版本
  if (!state.isShareMode && typeof navigator !== 'undefined' && navigator.onLine !== false) {
    setTimeout(() => checkServerVersion(false), 1800);
  }
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      checkServerVersion(false);
    }
  }, 5 * 60 * 1000);
}
