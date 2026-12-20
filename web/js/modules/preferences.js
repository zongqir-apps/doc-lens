import { syncStaticBookLocale } from './api.js';
import { clearPrivateSessionState } from './auth.js';
import { renderWelcomeDashboard } from './dashboard.js';
import { renderGlobalDesk } from './desk.js';
import { attachModalFocusTrap, focusInitialModalControl, isConfirmDialogOpen, positionAnchoredPopover, resolveConfirmDialog, showConfirmDialog } from './dialog.js';
import { loadRecentCreated, renderFavorites, renderRecentReads } from './favorites.js';
import { SVG_ICONS } from './icons.js';
import { closeListenQueue, renderListenQueue, syncPodcastSheetUI, updateSleepTimerUI } from './listen-queue.js';
import { rerenderMermaidForTheme } from './mermaid.js';
import { hideFocusPill, updateMindmapTheme } from './mindmap.js';
import { renderOfflineShelfData } from './pwa-offline.js';
import { clearPwaPrivateCache, replaceAppHistory, showPwaToast } from './pwa.js';
import { renderDocument, routeTo } from './reader.js';
import { openQuickSearchModal } from './search.js';
import { refreshShareChannelI18n } from './share-admin.js';
import { renderSharedDocument, renderSharedFolder } from './share-reader.js';
import { el, pwaState, state } from './state.js';
import { toggleDesktopSidebar, toggleDesktopToc } from './toc.js';
import { closeRepoDropdown, selectRepo } from './tree.js';
import { resolveEffectiveTheme } from './utils.js';
import { syncWorkspaceSwitcherUI } from './workspace-switcher.js';

export { initFabDragAndPosition } from './fab.js';

export function bindGlobalKeybindings() {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const ctxMenu = document.getElementById('docContextMenu');
      if (ctxMenu && ctxMenu.style.display !== 'none') {
        ctxMenu.style.display = 'none';
        return;
      }
      if (isConfirmDialogOpen()) {
        resolveConfirmDialog(false);
        return;
      }
      const selPop = document.getElementById('selectionActionPopover');
      if (selPop && selPop.style.display !== 'none') {
        selPop.style.display = 'none';
        return;
      }
      const moreMenu = document.getElementById('articleMoreMenu');
      if (moreMenu && moreMenu.style.display !== 'none') {
        moreMenu.style.display = 'none';
        document.getElementById('docMoreMenuBtn')?.setAttribute('aria-expanded', 'false');
        return;
      }
      if (el.listenQueueDrawer && el.listenQueueDrawer.style.display !== 'none') {
        closeListenQueue();
        return;
      }
      if (el.activeSharePassDrawer && el.activeSharePassDrawer.style.display !== 'none') {
        el.activeSharePassDrawer.style.display = 'none';
        return;
      }
      const fontPop = document.getElementById('fontPopover');
      const appPop = document.getElementById('appMenuPopover');
      if ((fontPop && fontPop.style.display !== 'none') || (appPop && appPop.style.display !== 'none')) {
        closeHeaderPopovers();
        return;
      }
      if (el.repoDropdownMenu && el.repoDropdownMenu.style.display !== 'none') {
        closeRepoDropdown();
        return;
      }
      if (el.sidebar && el.sidebar.classList.contains('open')) {
        closeMobileSidebar();
        return;
      }
      const pill = document.getElementById('mindmapFocusPill');
      if (pill && pill.style.display !== 'none') {
        hideFocusPill();
        return;
      }
      const openModals = Array.from(document.querySelectorAll('.modal-overlay.open'));
      if (openModals.length > 0) {
        const topModal = openModals[openModals.length - 1];
        if (topModal.dataset.dismissible !== 'false') {
          closeModal(topModal);
        }
      }
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      if (state.isShareMode || !state.authenticated || isConfirmDialogOpen()) return;
      e.preventDefault();
      openQuickSearchModal();
    }
    if (e.altKey && (e.key === 't' || e.key === 'T' || e.key === 'o' || e.key === 'O')) {
      const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
      if (activeTag === 'input' || activeTag === 'textarea') return;
      e.preventDefault();
      toggleDesktopToc();
    }
    if (e.altKey && (e.key === 'b' || e.key === 'B' || e.key === 's' || e.key === 'S')) {
      const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
      if (activeTag === 'input' || activeTag === 'textarea') return;
      e.preventDefault();
      if (window.innerWidth <= 900) {
        toggleMobileSidebar();
      } else {
        toggleDesktopSidebar();
      }
    }
    if (e.altKey && (e.key === 'z' || e.key === 'Z')) {
      const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
      if (activeTag === 'input' || activeTag === 'textarea') return;
      e.preventDefault();
      const leftCollapsed = el.sidebar && el.sidebar.classList.contains('is-collapsed');
      const rightCollapsed = el.tocSidebar && el.tocSidebar.classList.contains('is-collapsed');
      if (!leftCollapsed || !rightCollapsed) {
        toggleDesktopSidebar(true);
        toggleDesktopToc(true);
      } else {
        toggleDesktopSidebar(false);
        toggleDesktopToc(false);
      }
    }
  });
}

let systemThemeMediaBound = false;

export function applyTheme(themeOrMode) {
  const mode = (themeOrMode === 'system' || themeOrMode === 'light' || themeOrMode === 'dark')
    ? themeOrMode
    : 'system';
  const resolved = resolveEffectiveTheme(mode);
  state.themeMode = mode;
  state.theme = resolved;

  document.documentElement.setAttribute('data-theme', resolved);
  document.documentElement.setAttribute('data-theme-mode', mode);
  const metaTheme = document.getElementById('metaThemeColor');
  if (metaTheme) {
    metaTheme.setAttribute('content', resolved === 'dark' ? '#141519' : '#ffffff');
  }
  try {
    localStorage.setItem('doc_lens_theme_mode', mode);
    if (mode === 'system') {
      localStorage.removeItem('doc_lens_theme');
    } else {
      localStorage.setItem('doc_lens_theme', resolved);
    }
  } catch (e) {}

  const themeIcon = document.getElementById('themeIcon');
  if (themeIcon) {
    themeIcon.innerHTML = mode === 'system'
      ? SVG_ICONS.monitor
      : (resolved === 'dark' ? SVG_ICONS.moon : SVG_ICONS.sun);
  }

  document.querySelectorAll('.theme-opt-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-theme') === mode);
  });

  if (!systemThemeMediaBound && typeof window !== 'undefined' && window.matchMedia) {
    systemThemeMediaBound = true;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      if (state.themeMode === 'system') {
        applyTheme('system');
      }
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onSystemChange);
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(onSystemChange);
    }
  }

  rerenderMermaidForTheme();

  updateMindmapTheme();
}

export function applyReadingWidth(width) {
  const normalized = width === 'wide' ? 'wide' : 'standard';
  state.readingWidth = normalized;
  document.documentElement.setAttribute('data-reading-width', normalized);
  try {
    localStorage.setItem('doc_lens_reading_width', normalized);
  } catch (_) {}
  document.querySelectorAll('.width-opt-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-width') === normalized);
  });
}

export function applyTtsCapability(enabled) {
  const isEnabled = enabled !== false;
  state.ttsEnabled = isEnabled;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('tts-disabled', !isEnabled);
    if (document.body) {
      document.body.classList.toggle('tts-disabled', !isEnabled);
    }
  }
  if (!isEnabled) {
    closeListenQueue();
    if (el.docAudioBar) el.docAudioBar.style.display = 'none';
  }
}

export function initSessionSecurityActions() {
  const logoutBtn = document.getElementById('logoutBtn');
  const revokeAllBtn = document.getElementById('revokeAllSessionsBtn');

  const finishLogoutUI = (msg) => {
    clearPrivateSessionState();
    clearPwaPrivateCache();
    const pop = document.getElementById('fontPopover');
    if (pop) pop.style.display = 'none';
    const appPop = document.getElementById('appMenuPopover');
    if (appPop) appPop.style.display = 'none';
    closeAllModals();
    closeMobileSidebar();
    if (msg) showPwaToast(msg);
    if (el.loginModal) {
      openModal(el.loginModal);
      if (el.loginPass) {
        el.loginPass.value = '';
        el.loginPass.focus();
      }
    }
  };

  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      logoutBtn.disabled = true;
      try {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
        finishLogoutUI(t('auth.loggedOutToast'));
      } catch (_) {
        showPwaToast(t('auth.logoutFailToast'));
      } finally {
        logoutBtn.disabled = false;
      }
    });
  }

  if (revokeAllBtn) {
    revokeAllBtn.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      const ok = await showConfirmDialog({
        title: t('header.revokeAllBtn'),
        message: t('auth.revokeAllConfirm'),
        confirmText: t('header.revokeAllBtn'),
        danger: true
      });
      if (!ok) return;
      revokeAllBtn.disabled = true;
      try {
        const res = await fetch('/api/auth/revoke-all', { method: 'POST', credentials: 'same-origin' });
        if (!res.ok) throw new Error('revoke failed');
        finishLogoutUI(t('auth.revokedAllToast'));
      } catch (_) {
        showPwaToast(t('auth.revokeAllFailToast'));
      } finally {
        revokeAllBtn.disabled = false;
      }
    });
  }
}

// 字体与排版喜好管理
const FONT_PREF_KEY = 'doc_lens_font_style';

const FONT_SIZE_KEY = 'doc_lens_font_size';

export function closeHeaderPopovers() {
  const fontPop = document.getElementById('fontPopover');
  const fontBtn = document.getElementById('fontSettingBtn');
  const appPop = document.getElementById('appMenuPopover');
  const appBtn = document.getElementById('appMenuBtn');
  if (fontPop) fontPop.style.display = 'none';
  if (fontBtn) fontBtn.setAttribute('aria-expanded', 'false');
  if (appPop) appPop.style.display = 'none';
  if (appBtn) appBtn.setAttribute('aria-expanded', 'false');
}

export function initFontPreferences() {
  let savedFont = 'system';
  let savedSize = window.innerWidth <= 768 ? 15 : 15.5;
  try {
    savedFont = localStorage.getItem(FONT_PREF_KEY) || 'system';
    const storedSize = parseFloat(localStorage.getItem(FONT_SIZE_KEY));
    if (storedSize && !isNaN(storedSize)) {
      savedSize = storedSize;
    }
  } catch (e) {}

  applyFontStyle(savedFont);
  applyFontSize(savedSize);
  applyReadingWidth(state.readingWidth || 'standard');

  const fontBtn = document.getElementById('fontSettingBtn');
  const popover = document.getElementById('fontPopover');
  const appMenuBtn = document.getElementById('appMenuBtn');
  const appMenuPopover = document.getElementById('appMenuPopover');
  if (!fontBtn || !popover) return;

  popover.querySelectorAll('.theme-opt-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-theme') === state.themeMode);
  });

  const curLang = (window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh-CN';
  document.querySelectorAll('.lang-opt-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-lang') === curLang);
  });

  const togglePopover = (btn, pop, otherBtn, otherPop) => {
    if (!btn || !pop) return;
    const willOpen = pop.style.display === 'none';
    if (otherPop) otherPop.style.display = 'none';
    if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
    pop.style.display = willOpen ? 'flex' : 'none';
    btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) {
      positionAnchoredPopover(btn, pop, { placement: 'bottom-end', offsetPx: 8, padding: 10 });
    }
  };

  fontBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover(fontBtn, popover, appMenuBtn, appMenuPopover);
  });

  appMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover(appMenuBtn, appMenuPopover, fontBtn, popover);
  });

  const repositionOpenPopovers = () => {
    if (popover.style.display !== 'none') positionAnchoredPopover(fontBtn, popover, { placement: 'bottom-end', offsetPx: 8, padding: 10 });
    if (appMenuPopover && appMenuPopover.style.display !== 'none') positionAnchoredPopover(appMenuBtn, appMenuPopover, { placement: 'bottom-end', offsetPx: 8, padding: 10 });
  };
  window.addEventListener('resize', repositionOpenPopovers, { passive: true });
  window.addEventListener('orientationchange', repositionOpenPopovers, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', repositionOpenPopovers, { passive: true });
  }

  document.addEventListener('click', (e) => {
    if (popover.style.display !== 'none' && !popover.contains(e.target) && e.target !== fontBtn && !fontBtn.contains(e.target)) {
      popover.style.display = 'none';
      fontBtn.setAttribute('aria-expanded', 'false');
    }
    if (appMenuPopover && appMenuPopover.style.display !== 'none' && !appMenuPopover.contains(e.target) && e.target !== appMenuBtn && !(appMenuBtn && appMenuBtn.contains(e.target))) {
      appMenuPopover.style.display = 'none';
      appMenuBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  popover.querySelectorAll('.theme-opt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetMode = btn.getAttribute('data-theme');
      if (targetMode && targetMode !== state.themeMode) {
        applyTheme(targetMode);
      }
    });
  });

  popover.querySelectorAll('.width-opt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetWidth = btn.getAttribute('data-width');
      if (targetWidth) {
        applyReadingWidth(targetWidth);
      }
    });
  });

  document.querySelectorAll('.lang-opt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetLang = btn.getAttribute('data-lang');
      if (targetLang && window.i18n && window.i18n.setLang) {
        window.i18n.setLang(targetLang);
        document.querySelectorAll('.lang-opt-btn').forEach(b => {
          b.classList.toggle('active', b.getAttribute('data-lang') === targetLang);
        });
      }
    });
  });

  popover.querySelectorAll('.font-opt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const font = btn.getAttribute('data-font');
      applyFontStyle(font);
    });
  });

  document.getElementById('fontSmallerBtn')?.addEventListener('click', () => {
    stepFontSize(-0.5);
  });

  document.getElementById('fontBiggerBtn')?.addEventListener('click', () => {
    stepFontSize(0.5);
  });

  document.getElementById('fontSizeLabel')?.addEventListener('click', () => {
    resetFontSize();
  });
}

export function initI18nListener() {
  window.addEventListener('i18n-changed', async (e) => {
    const newLang = e.detail?.lang || (window.i18n ? window.i18n.getLang() : 'zh-CN');
    document.querySelectorAll('.lang-opt-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-lang') === newLang);
    });

    const switchedLocale = await syncStaticBookLocale(newLang, {
      selectRepo,
      routeTo,
      renderWelcomeDashboard,
      replaceAppHistory
    });

    const repoTitleEl = document.getElementById('currentRepoName');
    if (repoTitleEl && state.currentRepo && state.currentRepo.Name) {
      repoTitleEl.textContent = state.currentRepo.Name;
    }
    syncWorkspaceSwitcherUI();
    refreshShareChannelI18n();

    // 刷新当前文档渲染或专栏渲染
    if (!switchedLocale) {
      if (state.isShareMode && state.currentShareDoc) {
        if (state.currentShareDoc.is_folder) {
          renderSharedFolder(state.currentShareDoc);
        } else {
          renderSharedDocument(state.currentShareDoc);
        }
      } else if (state.currentDoc) {
        renderDocument(state.currentDoc);
      } else if (!state.isShareMode && state.repos && state.repos.length > 0) {
        if (state.isGlobalDesk) renderGlobalDesk();
        else renderWelcomeDashboard();
      }
    }

    // 刷新收藏、最近阅读与动态 PWA / 播客 / 离线书架文案
    renderFavorites();
    renderRecentReads();
    if (state.currentRepo) {
      loadRecentCreated(state.currentRepo.ID);
    }
    const versionHint = document.getElementById('pwaVersionHint');
    if (versionHint) {
      const ver = pwaState.version ? pwaState.version.slice(0, 8) : 'dev';
      versionHint.textContent = window.t ? window.t('pwa.versionLabel', { ver }) : `当前版本: ${ver}`;
    }
    if (typeof updateSleepTimerUI === 'function') updateSleepTimerUI();
    if (typeof syncPodcastSheetUI === 'function') syncPodcastSheetUI();
    if (typeof renderListenQueue === 'function') renderListenQueue();
    const shelfModal = document.getElementById('offlineShelfModal');
    if (shelfModal && shelfModal.classList.contains('open') && typeof renderOfflineShelfData === 'function') {
      renderOfflineShelfData();
    }
  });
}

function applyFontStyle(font) {
  const ensureFontSheet = (id, href) => {
    if (document.getElementById(id)) return;
    const link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  };
  if (font === 'wenkai') {
    ensureFontSheet('lxgwFontLink', '/fonts/lxgw-wenkai/result.css');
    document.documentElement.setAttribute('data-font-style', 'wenkai');
  } else if (font === 'puhuiti') {
    ensureFontSheet('puhuitiFontLink', '/fonts/alibaba-puhuiti/result.css?v=split1');
    document.documentElement.setAttribute('data-font-style', 'puhuiti');
  } else if (font === 'serif') {
    ensureFontSheet('serifFontLink', '/fonts/source-han-serif/result.css');
    document.documentElement.setAttribute('data-font-style', 'serif');
  } else {
    document.documentElement.setAttribute('data-font-style', 'system');
    font = 'system';
  }
  try { localStorage.setItem(FONT_PREF_KEY, font); } catch (e) {}
  document.querySelectorAll('.font-opt-btn').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-font') === font);
  });
}

export function getCurrentFontSize() {
  const defSize = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 15 : 15.5;
  if (typeof document === 'undefined') return defSize;
  return parseFloat(document.documentElement.style.getPropertyValue('--article-font-size')) || defSize;
}

export function stepFontSize(delta) {
  const cur = getCurrentFontSize();
  const next = Math.round((cur + delta) * 10) / 10;
  const clamped = Math.max(13.5, Math.min(20, next));
  if (clamped !== cur) applyFontSize(clamped);
  return clamped;
}

export function resetFontSize() {
  const defSize = (typeof window !== 'undefined' && window.innerWidth <= 768) ? 15 : 15.5;
  applyFontSize(defSize);
  return defSize;
}

function applyFontSize(size) {
  document.documentElement.style.setProperty('--article-font-size', `${size}px`);
  const label = document.getElementById('fontSizeLabel');
  if (label) label.textContent = `${size}px`;
  const smallerBtn = document.getElementById('fontSmallerBtn');
  const biggerBtn = document.getElementById('fontBiggerBtn');
  if (smallerBtn) smallerBtn.disabled = size <= 13.5;
  if (biggerBtn) biggerBtn.disabled = size >= 20;
  try {
    localStorage.setItem(FONT_SIZE_KEY, size.toString());
  } catch (e) {}
}

export function toggleMobileSidebar() {
  el.sidebar.classList.toggle('open');
  el.sidebarOverlay.classList.toggle('open');
  document.body.classList.toggle('modal-open', el.sidebar.classList.contains('open'));
}

export function openMobileSidebar() {
  el.sidebar.classList.add('open');
  el.sidebarOverlay.classList.add('open');
  document.body.classList.add('modal-open');
}

export function closeMobileSidebar() {
  el.sidebar.classList.remove('open');
  el.sidebarOverlay.classList.remove('open');
  if (!document.querySelector('.modal-overlay.open')) {
    document.body.classList.remove('modal-open');
  }
}

export function initSidebarTabs() {
  const navContainer = document.getElementById('sidebarNavTabs');
  if (!navContainer) return;

  const btns = navContainer.querySelectorAll('.nav-tab-item');
  btns.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tab = btn.dataset.tab;
      if (tab) switchSidebarTab(tab);
    });
  });

  let savedTab = 'tree';
  try { savedTab = localStorage.getItem('doc_lens_sidebar_tab') || 'tree'; } catch (_) {}
  switchSidebarTab(savedTab, false);
}

export function switchSidebarTab(tabName, persist = true) {
  if (!['tree', 'favorites', 'recent'].includes(tabName)) {
    tabName = 'tree';
  }
  state.activeSidebarTab = tabName;
  if (persist) {
    try {
      localStorage.setItem('doc_lens_sidebar_tab', tabName);
    } catch (e) {}
  }

  const navContainer = document.getElementById('sidebarNavTabs');
  if (navContainer) {
    const btns = navContainer.querySelectorAll('.nav-tab-item');
    btns.forEach(btn => {
      const isMatch = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    });
  }

  const scrollContainer = document.querySelector('.sidebar-scrollable-content');
  if (scrollContainer) {
    scrollContainer.dataset.activeTab = tabName;
  }

  if (tabName === 'favorites') {
    renderFavorites();
  } else if (tabName === 'recent') {
    renderRecentReads();
    if (state.currentRepo) {
      loadRecentCreated(state.currentRepo.ID);
    }
  }
}

let lastFocusedBeforeModal = null;

function restoreModalFocus(closedModal = null) {
  const curActive = typeof document !== 'undefined' ? document.activeElement : null;
  const shouldRestore = !curActive || curActive === document.body || curActive === document.documentElement || (closedModal && closedModal.contains(curActive));
  if (shouldRestore && lastFocusedBeforeModal && lastFocusedBeforeModal.isConnected && typeof lastFocusedBeforeModal.focus === 'function') {
    const target = lastFocusedBeforeModal;
    lastFocusedBeforeModal = null;
    requestAnimationFrame(() => {
      try { target.focus(); } catch (_) {}
    });
  } else {
    lastFocusedBeforeModal = null;
  }
}

export function openModal(modalEl) {
  if (!modalEl) return;
  if (!document.querySelector('.modal-overlay.open')) {
    lastFocusedBeforeModal = document.activeElement;
  }
  attachModalFocusTrap(modalEl);
  modalEl.style.display = '';
  modalEl.classList.add('open');
  document.body.classList.add('modal-open');
  focusInitialModalControl(modalEl);
}

export function closeModal(modalEl) {
  if (!modalEl) return;
  modalEl.classList.remove('open');
  if (modalEl.id === 'workspaceSwitcherModal') {
    document.getElementById('workspaceSwitcherBtn')?.setAttribute('aria-expanded', 'false');
  }
  if (typeof hideFocusPill === 'function') {
    hideFocusPill();
  }
  if (!document.querySelector('.modal-overlay.open')) {
    document.body.classList.remove('modal-open');
    restoreModalFocus(modalEl);
  }
}

export function closeAllModals() {
  if (isConfirmDialogOpen()) resolveConfirmDialog(false);
  document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('open'));
  document.getElementById('workspaceSwitcherBtn')?.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('modal-open');
  restoreModalFocus();
}
