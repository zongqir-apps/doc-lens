import { playDocAudio } from './audio.js';
import { copyContextForAgent } from './doc-viewers.js';
import { registerFabLongPressHandler, registerFabOpenTocHandler } from './fab.js';
import { isFavorite, toggleFavorite } from './favorites.js';
import { computePosition, flip, offset, shift } from './floating-ui.js';
import { icon } from './icons.js';
import { isLocalFolderActive } from './local-dir-provider.js';
import { openDocMindmap } from './mindmap.js';
import {
  applyTheme,
  closeHeaderPopovers,
  closeModal,
  getCurrentFontSize,
  openModal,
  resetFontSize,
  stepFontSize
} from './preferences.js';
import {
  executeContextAction,
  getRuntimeContextCapabilities
} from './pwa-context-actions.js';
import {
  buildContextMenuItems,
  isEditableTarget,
  resolveContextTarget
} from './pwa-context-menu.js';
import { cacheCurrentDocOffline } from './pwa-offline.js';
import { applyReadingSelectLock, canUseNativeShare, getSelectLockMode, isMobilePwaDevice, shareViaSystem, showPwaToast } from './pwa.js';
import { openShareModal } from './share-admin.js';
import { el, state } from './state.js';
import { cleanDocTitle, escapeHtml } from './utils.js';

const MOBILE_LONG_PRESS_SELECTOR = [
  '.tree-file-row',
  '.tree-dir-row:not([data-is-repo="true"])',
  '.desk-feed-row',
  '.desk-also-chip',
  '.desk-resume-title',
  '.welcome-recent-card',
  '.recent-item-card[data-ctx-type]',
  '.markdown-body img',
  '.code-block-wrapper',
  '.markdown-body h1[id]',
  '.markdown-body h2[id]',
  '.markdown-body h3[id]',
  '.markdown-body h4[id]',
  '.markdown-body a[href]'
].join(', ');

let activeDesktopTarget = null;
let activeDesktopItems = [];
let activeDesktopIndex = -1;
let activeMobileTarget = null;
let activeMobileItems = [];
let suppressClickUntil = 0;
let contextUiInitialized = false;

export function closeDesktopContextMenu() {
  const menu = typeof document !== 'undefined' ? document.getElementById('docContextMenu') : null;
  if (menu) {
    menu.style.display = 'none';
    menu.innerHTML = '';
  }
  activeDesktopTarget = null;
  activeDesktopItems = [];
  activeDesktopIndex = -1;
}

function focusDesktopMenuItem(idx) {
  const menu = document.getElementById('docContextMenu');
  if (!menu) return;
  const btns = Array.from(menu.querySelectorAll('.ctx-menu-item'));
  if (!btns.length) return;
  const wrapped = ((idx % btns.length) + btns.length) % btns.length;
  activeDesktopIndex = wrapped;
  btns.forEach((b, i) => b.classList.toggle('is-focused', i === wrapped));
  btns[wrapped].focus({ preventScroll: true });
}

function openDesktopContextMenu(clientX, clientY, target, items) {
  const menu = document.getElementById('docContextMenu');
  if (!menu || !items.length) return;
  const t = window.t || ((k) => k);
  activeDesktopTarget = target;
  activeDesktopItems = items;
  activeDesktopIndex = -1;

  const selPop = document.getElementById('selectionActionPopover');
  if (selPop) selPop.style.display = 'none';
  closeHeaderPopovers();

  const rowsHtml = items.map((item, idx) => {
    const divider = item.dividerBefore && idx > 0 ? '<div class="ctx-menu-divider" role="separator"></div>' : '';
    const iconHtml = icon(item.icon || 'ellipsis', { size: 14, strokeWidth: 2 });
    const kbdHtml = item.shortcut ? `<kbd class="ctx-menu-kbd">${escapeHtml(item.shortcut)}</kbd>` : '';
    const activeCls = item.active ? ' is-active' : '';
    const dangerCls = item.danger ? ' is-danger' : '';
    return `${divider}<button type="button" class="ctx-menu-item${activeCls}${dangerCls}" role="menuitem" data-action-id="${escapeHtml(item.id)}" data-idx="${idx}"><span class="ctx-menu-item-icon">${iconHtml}</span><span class="ctx-menu-item-label">${escapeHtml(item.label)}</span>${kbdHtml}</button>`;
  }).join('');

  const hintHtml = `<div class="ctx-menu-hint">${escapeHtml(t('pwa.ctxShiftNativeHint'))}</div>`;
  menu.innerHTML = `${rowsHtml}${hintHtml}`;
  menu.style.display = 'flex';

  const virtualRef = {
    getBoundingClientRect() {
      return {
        x: clientX,
        y: clientY,
        top: clientY,
        left: clientX,
        right: clientX,
        bottom: clientY,
        width: 0,
        height: 0
      };
    }
  };

  computePosition(virtualRef, menu, {
    strategy: 'fixed',
    placement: 'bottom-start',
    middleware: [
      offset(4),
      flip({ padding: 10 }),
      shift({ padding: 10 })
    ]
  }).then(({ x, y }) => {
    if (menu.style.display === 'none') return;
    menu.style.left = `${Math.round(x)}px`;
    menu.style.top = `${Math.round(y)}px`;
  }).catch(() => {});
}

function openMobileActionSheet(target, items) {
  const overlay = document.getElementById('mobileActionSheet');
  const titleEl = document.getElementById('mobileActionSheetTitle');
  const subEl = document.getElementById('mobileActionSheetSub');
  const listEl = document.getElementById('mobileActionSheetList');
  if (!overlay || !listEl || !items.length) return;

  const t = window.t || ((k) => k);
  activeMobileTarget = target;
  activeMobileItems = items;

  const displayTitle = target.title || target.name || t('pwa.ctxSheetFallbackTitle');
  const displaySub = target.subtitle || '';
  if (titleEl) titleEl.textContent = displayTitle;
  if (subEl) {
    subEl.textContent = displaySub;
    subEl.style.display = displaySub ? 'block' : 'none';
  }

  listEl.innerHTML = items.map((item, idx) => {
    const divider = item.dividerBefore && idx > 0 ? '<div class="action-sheet-divider" role="separator"></div>' : '';
    const iconHtml = icon(item.icon || 'ellipsis', { size: 17, strokeWidth: 2 });
    const activeCls = item.active ? ' is-active' : '';
    const dangerCls = item.danger ? ' is-danger' : '';
    return `${divider}<button type="button" class="action-sheet-item${activeCls}${dangerCls}" data-action-id="${escapeHtml(item.id)}"><span class="action-sheet-item-icon">${iconHtml}</span><span class="action-sheet-item-label">${escapeHtml(item.label)}</span></button>`;
  }).join('');

  openModal(overlay);
}

function getCurrentDocQuickInfo() {
  const curDoc = state.isShareMode ? state.currentShareDoc : state.currentDoc;
  const hasDoc = Boolean(curDoc && !el.articleContainer?.classList?.contains('is-dashboard'));
  const docType = curDoc ? (curDoc.doc_type || curDoc.type || '') : '';
  const isMarkdown = docType === 'markdown';
  const isPdf = docType === 'pdf';
  const isFav = Boolean(!state.isShareMode && state.currentDoc && isFavorite(state.currentDoc.path));
  const canShare = !state.isShareMode && !isLocalFolderActive() && !state.isStaticMode && state.capabilities?.share !== false;
  const canTts = !state.isStaticMode && !isLocalFolderActive() && state.capabilities?.tts !== false && state.ttsEnabled !== false;
  const canOffline = !state.isShareMode && !isLocalFolderActive() && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !isPdf;
  const canNativeShare = canUseNativeShare();
  const selectLocked = getSelectLockMode() === 'locked';
  const docTitle = state.currentDoc
    ? cleanDocTitle((state.currentDoc.rel_path || state.currentDoc.path || '').split('/').pop())
    : (document.title || 'DocLens');
  return {
    curDoc,
    hasDoc,
    isMarkdown,
    isPdf,
    isFav,
    canShare,
    canTts,
    canOffline,
    canNativeShare,
    selectLocked,
    docTitle
  };
}

export function renderMobileTocQuickBar() {
  const bar = document.getElementById('mobileTocQuickBar');
  if (!bar) return;
  const info = getCurrentDocQuickInfo();
  if (!info.hasDoc) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  const t = window.t || ((k) => k);
  const btns = [];
  if (!state.isShareMode) {
    btns.push({
      id: 'quick-fav',
      label: info.isFav ? t('pwa.quickStarred') : t('pwa.quickStar'),
      icon: 'star',
      active: info.isFav
    });
  }
  if (info.canTts && info.isMarkdown) {
    btns.push({ id: 'quick-listen', label: t('pwa.quickListen'), icon: 'headphones' });
  }
  if (info.canOffline) {
    btns.push({ id: 'quick-offline', label: t('pwa.quickOffline'), icon: 'download' });
  }
  btns.push({
    id: 'quick-select-lock',
    label: info.selectLocked ? t('pwa.quickUnlockSelect') : t('pwa.quickLockSelect'),
    icon: info.selectLocked ? 'text-select' : 'shield-check',
    active: !info.selectLocked
  });
  btns.push({ id: 'quick-more', label: t('pwa.quickMoreTools'), icon: 'ellipsis' });

  bar.style.display = 'flex';
  bar.innerHTML = btns.map((b) => `
    <button type="button" class="toc-quickbar-btn${b.active ? ' is-active' : ''}" data-quick-id="${escapeHtml(b.id)}">
      ${icon(b.icon || 'ellipsis', { size: 15, strokeWidth: 2 })}
      <span>${escapeHtml(b.label)}</span>
    </button>
  `).join('');
}

function renderMobileQuickToolsContent() {
  const titleEl = document.getElementById('mobileQuickToolsTitle');
  const gridEl = document.getElementById('mobileQuickToolsGrid');
  const controlsEl = document.getElementById('mobileQuickToolsControls');
  if (!gridEl || !controlsEl) return;

  const t = window.t || ((k) => k);
  const info = getCurrentDocQuickInfo();
  if (titleEl) {
    titleEl.textContent = info.hasDoc ? info.docTitle : t('pwa.quickToolsTitle');
  }

  const actions = [];
  if (info.hasDoc && !state.isShareMode) {
    actions.push({ id: 'qt-fav', label: info.isFav ? t('pwa.quickStarred') : t('pwa.quickStar'), icon: 'star', active: info.isFav });
  }
  if (info.hasDoc && info.canTts && info.isMarkdown) {
    actions.push({ id: 'qt-listen', label: t('pwa.quickListen'), icon: 'headphones' });
  }
  if (info.hasDoc && info.isMarkdown) {
    actions.push({ id: 'qt-mindmap', label: t('article.mindmapShort'), icon: 'network' });
  }
  if (info.hasDoc && info.canOffline) {
    actions.push({ id: 'qt-offline', label: t('pwa.quickOffline'), icon: 'download' });
  }
  if (info.hasDoc && info.canShare) {
    actions.push({ id: 'qt-share', label: t('article.shareShort'), icon: 'share-2' });
  }
  if (info.hasDoc && info.canNativeShare) {
    actions.push({ id: 'qt-native-share', label: t('pwa.ctxNativeShare'), icon: 'send' });
  }
  if (info.hasDoc && !state.isShareMode) {
    actions.push({ id: 'qt-ai', label: t('pwa.selCopyForAi'), icon: 'sparkles' });
  }
  actions.push({ id: 'qt-top', label: t('pwa.quickScrollTop'), icon: 'arrow-up' });

  gridEl.innerHTML = actions.map((a) => `
    <button type="button" class="quick-tools-tile${a.active ? ' is-active' : ''}" data-qt-id="${escapeHtml(a.id)}">
      <span class="quick-tools-tile-icon">${icon(a.icon || 'ellipsis', { size: 18, strokeWidth: 2 })}</span>
      <span class="quick-tools-tile-label">${escapeHtml(a.label)}</span>
    </button>
  `).join('');

  const curSize = getCurrentFontSize();
  const curTheme = state.themeMode || 'system';
  controlsEl.innerHTML = `
    <div class="quick-tools-control-row">
      <span class="quick-tools-control-label">${escapeHtml(t('header.selectionModeLabel'))}</span>
      <div class="quick-tools-seg-group">
        <button type="button" class="quick-tools-seg-btn${info.selectLocked ? ' is-active' : ''}" data-qt-select="locked">
          ${icon('shield-check', { size: 13 })}
          <span>${escapeHtml(t('header.selectLocked'))}</span>
        </button>
        <button type="button" class="quick-tools-seg-btn${!info.selectLocked ? ' is-active' : ''}" data-qt-select="selectable">
          ${icon('text-select', { size: 13 })}
          <span>${escapeHtml(t('header.selectAllowed'))}</span>
        </button>
      </div>
    </div>
    <div class="quick-tools-control-row">
      <span class="quick-tools-control-label">${escapeHtml(t('header.themeLabel'))}</span>
      <div class="quick-tools-seg-group quick-tools-seg-3">
        <button type="button" class="quick-tools-seg-btn${curTheme === 'light' ? ' is-active' : ''}" data-qt-theme="light">${icon('sun', { size: 13 })}<span>${escapeHtml(t('header.themeLight'))}</span></button>
        <button type="button" class="quick-tools-seg-btn${curTheme === 'dark' ? ' is-active' : ''}" data-qt-theme="dark">${icon('moon', { size: 13 })}<span>${escapeHtml(t('header.themeDark'))}</span></button>
        <button type="button" class="quick-tools-seg-btn${curTheme === 'system' ? ' is-active' : ''}" data-qt-theme="system">${icon('monitor', { size: 13 })}<span>${escapeHtml(t('header.themeSystem'))}</span></button>
      </div>
    </div>
    <div class="quick-tools-control-row">
      <span class="quick-tools-control-label">${escapeHtml(t('header.fontSizeLabel'))}</span>
      <div class="quick-tools-stepper">
        <button type="button" class="quick-tools-step-btn" data-qt-font="-0.5" ${curSize <= 13.5 ? 'disabled' : ''}>A-</button>
        <button type="button" class="quick-tools-step-val" data-qt-font="reset">${curSize}px</button>
        <button type="button" class="quick-tools-step-btn" data-qt-font="0.5" ${curSize >= 20 ? 'disabled' : ''}>A+</button>
      </div>
    </div>
  `;
}

export function openMobileQuickToolsSheet() {
  const overlay = document.getElementById('mobileQuickToolsSheet');
  if (!overlay) return;
  renderMobileQuickToolsContent();
  openModal(overlay);
}

async function handleQuickToolAction(id) {
  const t = window.t || ((k) => k);
  const qtOverlay = document.getElementById('mobileQuickToolsSheet');
  const tocOverlay = document.getElementById('mobileTocModal');
  const closeSheets = () => {
    if (qtOverlay && qtOverlay.classList.contains('open')) closeModal(qtOverlay);
    if (tocOverlay && tocOverlay.classList.contains('open')) closeModal(tocOverlay);
  };

  if (id === 'quick-more') {
    if (tocOverlay && tocOverlay.classList.contains('open')) closeModal(tocOverlay);
    openMobileQuickToolsSheet();
    return;
  }
  if (id === 'quick-select-lock') {
    const next = getSelectLockMode() === 'locked' ? 'selectable' : 'locked';
    applyReadingSelectLock(next, true);
    renderMobileTocQuickBar();
    return;
  }
  if (id === 'qt-fav' || id === 'quick-fav') {
    if (state.currentDoc) {
      toggleFavorite(state.currentDoc);
      showPwaToast(isFavorite(state.currentDoc.path) ? t('pwa.ctxStarredToast') : t('pwa.ctxUnstarredToast'));
      renderMobileTocQuickBar();
      if (qtOverlay && qtOverlay.classList.contains('open')) renderMobileQuickToolsContent();
    }
    return;
  }
  if (id === 'qt-listen' || id === 'quick-listen') {
    closeSheets();
    if (state.currentDoc) playDocAudio(state.currentDoc, false);
    return;
  }
  if (id === 'qt-mindmap') {
    closeSheets();
    const doc = state.isShareMode ? state.currentShareDoc : state.currentDoc;
    if (doc) openDocMindmap(doc);
    return;
  }
  if (id === 'qt-offline' || id === 'quick-offline') {
    closeSheets();
    await cacheCurrentDocOffline();
    return;
  }
  if (id === 'qt-share') {
    closeSheets();
    if (state.currentDoc) openShareModal(state.currentDoc);
    return;
  }
  if (id === 'qt-native-share') {
    closeSheets();
    const res = await shareViaSystem({ title: document.title, url: window.location.href });
    if (res && res.ok) showPwaToast(t('pwa.nativeShareDoneToast'));
    return;
  }
  if (id === 'qt-ai') {
    closeSheets();
    if (state.currentDoc) await copyContextForAgent(state.currentDoc, '');
    return;
  }
  if (id === 'qt-top') {
    closeSheets();
    if (el.contentArea) el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

export function initPwaContextMenus() {
  if (contextUiInitialized || typeof document === 'undefined') return;
  contextUiInitialized = true;

  registerFabLongPressHandler(() => openMobileQuickToolsSheet());
  registerFabOpenTocHandler(() => renderMobileTocQuickBar());

  // 1. 桌面端自定义分场景右键菜单 + Shift 逃生舱；移动端拦截原生浏览器菜单交由受控长按处理
  document.addEventListener('contextmenu', (e) => {
    if (isEditableTarget(e.target)) return;
    // Escape hatch: Shift + 右键放行浏览器原生菜单
    if (e.shiftKey) {
      closeDesktopContextMenu();
      return;
    }

    const isTouch = isMobilePwaDevice();
    if (isTouch) {
      // 手机允许划词时，放行正文普通段落的 contextmenu，避免 Android Chrome 长按选字被拦截导致选区极不稳定
      const isSelectLocked = document.documentElement.classList.contains('reading-select-lock') || document.documentElement.classList.contains('excerpt-pen-active');
      const targetEl = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement;
      const inArticleText = Boolean(targetEl && targetEl.closest('.markdown-body'));
      const isCustomLongPressObj = Boolean(targetEl && targetEl.closest(MOBILE_LONG_PRESS_SELECTOR));
      if (!isSelectLocked && inArticleText && !isCustomLongPressObj) {
        return;
      }
      e.preventDefault();
      return;
    }

    e.preventDefault();

    const selText = window.getSelection ? window.getSelection().toString().trim() : '';
    const target = resolveContextTarget(e.target, selText, { isMobile: false });
    if (!target) {
      closeDesktopContextMenu();
      return;
    }
    const caps = getRuntimeContextCapabilities(target, { isMobile: false });
    const t = window.t || ((k) => k);
    const items = buildContextMenuItems(target, caps, t);
    if (!items.length) {
      closeDesktopContextMenu();
      return;
    }
    openDesktopContextMenu(e.clientX, e.clientY, target, items);
  });

  // 2. 桌面菜单点击与键盘方向键导航
  const desktopMenu = document.getElementById('docContextMenu');
  if (desktopMenu) {
    desktopMenu.addEventListener('mousedown', (e) => e.preventDefault());
    desktopMenu.addEventListener('click', (e) => {
      const btn = e.target.closest('.ctx-menu-item');
      if (!btn) return;
      const actionId = btn.getAttribute('data-action-id');
      const target = activeDesktopTarget;
      closeDesktopContextMenu();
      if (actionId && target) {
        executeContextAction(actionId, target);
      }
    });
    desktopMenu.addEventListener('keydown', (e) => {
      if (desktopMenu.style.display === 'none') return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        focusDesktopMenuItem(activeDesktopIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        focusDesktopMenuItem(activeDesktopIndex <= 0 ? activeDesktopItems.length - 1 : activeDesktopIndex - 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        focusDesktopMenuItem(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        focusDesktopMenuItem(activeDesktopItems.length - 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeDesktopContextMenu();
      }
    });
  }

  document.addEventListener('pointerdown', (e) => {
    const menu = document.getElementById('docContextMenu');
    if (menu && menu.style.display !== 'none' && !menu.contains(e.target)) {
      closeDesktopContextMenu();
    }
  });
  window.addEventListener('resize', closeDesktopContextMenu, { passive: true });
  window.addEventListener('blur', closeDesktopContextMenu, { passive: true });
  if (el.contentArea) {
    el.contentArea.addEventListener('scroll', closeDesktopContextMenu, { passive: true });
  }

  // 3. 手机端精准对象长按（列表/卡片/文件夹/图片/Mermaid/代码块/标题/内链，严禁误触正文纯文本）
  let lpTimer = null;
  let lpStartX = 0;
  let lpStartY = 0;
  let lpTargetEl = null;

  const cancelLongPress = () => {
    if (lpTimer) {
      clearTimeout(lpTimer);
      lpTimer = null;
    }
    lpTargetEl = null;
  };

  document.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) {
      cancelLongPress();
      return;
    }
    if (document.querySelector('.modal-overlay.open:not(#sidebarOverlay)')) {
      cancelLongPress();
      return;
    }
    if (isEditableTarget(e.target)) return;
    if (e.target.closest('.tree-dir-action-btn, .unfav-btn, .code-copy-btn, .code-toggle-btn, .mermaid-toolbar, .mermaid-tool-btn, .fab-container')) return;
    const selText = window.getSelection ? window.getSelection().toString().trim() : '';
    if (selText.length > 0) return;

    const matchedEl = e.target.closest(MOBILE_LONG_PRESS_SELECTOR);
    if (!matchedEl) return;

    lpStartX = e.touches[0].clientX;
    lpStartY = e.touches[0].clientY;
    lpTargetEl = matchedEl;

    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => {
      lpTimer = null;
      const targetNode = lpTargetEl;
      lpTargetEl = null;
      if (!targetNode || !targetNode.isConnected) return;
      const resolved = resolveContextTarget(targetNode, '', { isMobile: true });
      if (!resolved) return;
      const caps = getRuntimeContextCapabilities(resolved, { isMobile: true });
      const t = window.t || ((k) => k);
      const items = buildContextMenuItems(resolved, caps, t);
      if (!items.length) return;
      suppressClickUntil = Date.now() + 500;
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(12);
        }
      } catch (_) {}
      openMobileActionSheet(resolved, items);
    }, 460);
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!lpTimer || !e.touches || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - lpStartX;
    const dy = e.touches[0].clientY - lpStartY;
    if (Math.hypot(dx, dy) > 8) {
      cancelLongPress();
    }
  }, { passive: true });

  document.addEventListener('touchend', cancelLongPress, { passive: true });
  document.addEventListener('touchcancel', cancelLongPress, { passive: true });

  // 长按触发后屏蔽松手瞬间的点击穿透
  document.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);

  // 4. 手机端对象 Action Sheet 点击委托
  const actionSheetList = document.getElementById('mobileActionSheetList');
  if (actionSheetList) {
    actionSheetList.addEventListener('click', (e) => {
      const btn = e.target.closest('.action-sheet-item');
      if (!btn) return;
      const actionId = btn.getAttribute('data-action-id');
      const target = activeMobileTarget;
      const overlay = document.getElementById('mobileActionSheet');
      if (overlay) closeModal(overlay);
      activeMobileTarget = null;
      activeMobileItems = [];
      if (actionId && target) {
        executeContextAction(actionId, target);
      }
    });
  }

  // 5. 手机端大纲抽屉底部快捷条点击委托
  const tocQuickBar = document.getElementById('mobileTocQuickBar');
  if (tocQuickBar) {
    tocQuickBar.addEventListener('click', (e) => {
      const btn = e.target.closest('.toc-quickbar-btn');
      if (!btn) return;
      const qid = btn.getAttribute('data-quick-id');
      if (qid) handleQuickToolAction(qid);
    });
  }

  // 6. 手机端阅读工具箱 Sheet 点击委托
  const qtGrid = document.getElementById('mobileQuickToolsGrid');
  if (qtGrid) {
    qtGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('.quick-tools-tile');
      if (!btn) return;
      const qid = btn.getAttribute('data-qt-id');
      if (qid) handleQuickToolAction(qid);
    });
  }

  const qtControls = document.getElementById('mobileQuickToolsControls');
  if (qtControls) {
    qtControls.addEventListener('click', (e) => {
      const selBtn = e.target.closest('[data-qt-select]');
      if (selBtn) {
        const mode = selBtn.getAttribute('data-qt-select');
        if (mode) {
          applyReadingSelectLock(mode, true);
          renderMobileQuickToolsContent();
          renderMobileTocQuickBar();
        }
        return;
      }
      const themeBtn = e.target.closest('[data-qt-theme]');
      if (themeBtn) {
        const mode = themeBtn.getAttribute('data-qt-theme');
        if (mode) {
          applyTheme(mode);
          renderMobileQuickToolsContent();
        }
        return;
      }
      const fontBtn = e.target.closest('[data-qt-font]');
      if (fontBtn) {
        const val = fontBtn.getAttribute('data-qt-font');
        if (val === 'reset') resetFontSize();
        else stepFontSize(parseFloat(val) || 0);
        renderMobileQuickToolsContent();
      }
    });
  }
}
