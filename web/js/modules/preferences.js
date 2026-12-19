import { syncStaticBookLocale } from './api.js';
import { renderWelcomeDashboard } from './dashboard.js';
import { isConfirmDialogOpen, positionAnchoredPopover, resolveConfirmDialog, showConfirmDialog } from './dialog.js';
import { loadRecentCreated, renderFavorites, renderRecentReads } from './favorites.js';
import { SVG_ICONS } from './icons.js';
import { closeListenQueue, renderListenQueue, syncPodcastSheetUI, updateSleepTimerUI } from './listen-queue.js';
import { initMermaid, renderSingleMermaidChart } from './mermaid.js';
import { hideFocusPill, updateMindmapTheme } from './mindmap.js';
import { renderOfflineShelfData } from './pwa-offline.js';
import { clearPwaPrivateCache, replaceAppHistory, showPwaToast } from './pwa.js';
import { renderDocument, routeTo } from './reader.js';
import { openQuickSearchModal } from './search.js';
import { renderSharedDocument, renderSharedFolder } from './share-reader.js';
import { el, pwaState, state } from './state.js';
import { toggleDesktopSidebar, toggleDesktopToc } from './toc.js';
import { closeRepoDropdown, selectRepo } from './tree.js';
import { resolveEffectiveTheme } from './utils.js';

function getFabBounds(container) {
  const btnW = container.offsetWidth || 44;
  const btnH = container.offsetHeight || 44;
  const hasMobileTabBar = window.innerWidth <= 768 && !state.isShareMode;
  const bottomClearance = hasMobileTabBar ? 74 : 20;
  const minX = 8;
  const maxX = Math.max(minX, window.innerWidth - btnW - 8);
  const minY = 56;
  const maxY = Math.max(minY, window.innerHeight - btnH - bottomClearance);
  return { btnW, btnH, minX, maxX, minY, maxY };
}
let isFabDragging = false;

let fabJustDragged = false;

export function initFabDragAndPosition() {
  if (el.fabTocBtn) {
    el.fabTocBtn.addEventListener('click', () => {
      if (fabJustDragged) return;
      openModal(el.mobileTocModal);
    });
  }
  // 手机端悬浮球微交互 (向下翻阅时半透明微缩小避让正文，静止或向上回滚时恢复)
  let lastScrollY = 0;
  el.contentArea.addEventListener('scroll', () => {
    const curY = el.contentArea.scrollTop;
    const isScrolledDown = curY > lastScrollY && curY > 120;
    if (el.fabContainer && !isFabDragging) {
      el.fabContainer.style.opacity = isScrolledDown ? '0.38' : '1';
      el.fabContainer.style.transform = isScrolledDown ? 'scale(0.88)' : 'scale(1)';
    }
    lastScrollY = curY;
  }, { passive: true });

  const container = el.fabContainer;
  if (!container) return;

  // 1. 恢复之前保存的位置或默认位置
  restoreFabPosition();

  // 2. 屏幕旋转或视口大小改变时自适应保持贴边与垂直比例
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(restoreFabPosition, 100);
  });

  // 3. 拖拽逻辑 (支持触控 Touch 与鼠标 Pointer)
  let startX = 0;
  let startY = 0;
  let initialLeft = 0;
  let initialTop = 0;

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    isFabDragging = false;
    startX = e.clientX;
    startY = e.clientY;

    const rect = container.getBoundingClientRect();
    initialLeft = rect.left;
    initialTop = rect.top;

    container.classList.remove('is-snapping');

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  const onPointerMove = (e) => {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const dist = Math.hypot(dx, dy);

    if (!isFabDragging) {
      if (dist > 6) {
        isFabDragging = true;
        container.classList.add('is-dragging');
        container.classList.remove('is-snapping');
        container.style.opacity = '1';
        container.style.transform = 'scale(1.04)';
        try {
          if (e.pointerId !== undefined && container.setPointerCapture) {
            container.setPointerCapture(e.pointerId);
          }
        } catch (_) {}
      } else {
        return;
      }
    }

    if (e.cancelable) e.preventDefault();

    const { minX, maxX, minY, maxY } = getFabBounds(container);

    let newLeft = initialLeft + dx;
    let newTop = initialTop + dy;

    newLeft = Math.max(minX, Math.min(maxX, newLeft));
    newTop = Math.max(minY, Math.min(maxY, newTop));

    container.style.left = `${newLeft}px`;
    container.style.top = `${newTop}px`;
    container.style.right = 'auto';
    container.style.bottom = 'auto';
  };

  const onPointerUp = (e) => {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);

    try {
      if (e && e.pointerId !== undefined && container.releasePointerCapture) {
        container.releasePointerCapture(e.pointerId);
      }
    } catch (_) {}

    if (isFabDragging) {
      isFabDragging = false;
      container.classList.remove('is-dragging');
      container.classList.add('is-snapping');
      container.style.transform = 'scale(1)';

      snapToNearestEdgeAndSave();

      fabJustDragged = true;
      setTimeout(() => {
        fabJustDragged = false;
      }, 280);

      setTimeout(() => {
        container.classList.remove('is-snapping');
      }, 360);
    } else {
      container.classList.remove('is-dragging');
      container.style.transform = 'scale(1)';
    }
  };

  container.addEventListener('pointerdown', onPointerDown);

  // 捕获阶段拦截点击，严防拖拽松手时意外触发弹窗
  container.addEventListener('click', (e) => {
    if (fabJustDragged) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);
}

function snapToNearestEdgeAndSave() {
  const container = el.fabContainer;
  if (!container) return;

  const rect = container.getBoundingClientRect();
  const { btnW, minY, maxY } = getFabBounds(container);
  const centerX = rect.left + btnW / 2;
  const isLeft = centerX < (window.innerWidth / 2);
  const side = isLeft ? 'left' : 'right';
  const marginX = 14;
  const clampedTop = Math.max(minY, Math.min(maxY, rect.top));

  if (side === 'left') {
    container.style.left = `${marginX}px`;
    container.style.right = 'auto';
  } else {
    container.style.left = `${Math.max(marginX, window.innerWidth - btnW - marginX)}px`;
    container.style.right = 'auto';
  }
  container.style.top = `${clampedTop}px`;
  container.style.bottom = 'auto';

  const verticalRatio = (clampedTop - minY) / Math.max(1, (maxY - minY));
  try {
    localStorage.setItem('doclens_fab_pos', JSON.stringify({
      side: side,
      ratio: Math.max(0, Math.min(1, verticalRatio))
    }));
  } catch (_) {}
}

function restoreFabPosition() {
  const container = el.fabContainer;
  if (!container) return;

  let side = 'right';
  let ratio = 0.85;

  try {
    const saved = localStorage.getItem('doclens_fab_pos');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.side === 'left' || parsed.side === 'right') side = parsed.side;
      if (typeof parsed.ratio === 'number' && !isNaN(parsed.ratio)) {
        ratio = Math.max(0, Math.min(1, parsed.ratio));
      }
    }
  } catch (_) {}

  const { btnW, minY, maxY } = getFabBounds(container);
  const marginX = 14;
  const targetTop = minY + ratio * (maxY - minY);

  if (side === 'left') {
    container.style.left = `${marginX}px`;
    container.style.right = 'auto';
  } else {
    container.style.left = `${Math.max(marginX, window.innerWidth - btnW - marginX)}px`;
    container.style.right = 'auto';
  }
  container.style.top = `${Math.max(minY, Math.min(maxY, targetTop))}px`;
  container.style.bottom = 'auto';
}

export function bindGlobalKeybindings() {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (isConfirmDialogOpen()) {
        resolveConfirmDialog(false);
        return;
      }
      closeHeaderPopovers();
      closeAllModals();
      closeMobileSidebar();
      closeRepoDropdown();
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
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

  if (window.mermaid) {
    initMermaid();
    document.querySelectorAll('.mermaid-wrapper').forEach(wrapper => {
      wrapper.removeAttribute('data-rendered');
      renderSingleMermaidChart(wrapper);
    });
  }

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
    state.authenticated = false;
    state.repos = [];
    state.currentRepo = null;
    state.currentDoc = null;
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
    let cur = parseFloat(document.documentElement.style.getPropertyValue('--article-font-size')) || (window.innerWidth <= 768 ? 15 : 15.5);
    if (cur > 13.5) {
      cur = Math.round((cur - 0.5) * 10) / 10;
      applyFontSize(cur);
    }
  });

  document.getElementById('fontBiggerBtn')?.addEventListener('click', () => {
    let cur = parseFloat(document.documentElement.style.getPropertyValue('--article-font-size')) || (window.innerWidth <= 768 ? 15 : 15.5);
    if (cur < 20) {
      cur = Math.round((cur + 0.5) * 10) / 10;
      applyFontSize(cur);
    }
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
        renderWelcomeDashboard();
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

function applyFontSize(size) {
  document.documentElement.style.setProperty('--article-font-size', `${size}px`);
  const label = document.getElementById('fontSizeLabel');
  if (label) label.textContent = `${size}px`;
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
  document.body.classList.remove('modal-open');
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

  const savedTab = localStorage.getItem('doc_lens_sidebar_tab') || 'tree';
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

function restoreModalFocus() {
  if (lastFocusedBeforeModal && lastFocusedBeforeModal.isConnected && typeof lastFocusedBeforeModal.focus === 'function') {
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
  modalEl.style.display = '';
  modalEl.classList.add('open');
  document.body.classList.add('modal-open');
}

export function closeModal(modalEl) {
  if (!modalEl) return;
  modalEl.classList.remove('open');
  if (typeof hideFocusPill === 'function') {
    hideFocusPill();
  }
  if (!document.querySelector('.modal-overlay.open')) {
    document.body.classList.remove('modal-open');
    restoreModalFocus();
  }
}

export function closeAllModals() {
  if (isConfirmDialogOpen()) resolveConfirmDialog(false);
  document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('open'));
  document.body.classList.remove('modal-open');
  restoreModalFocus();
}
