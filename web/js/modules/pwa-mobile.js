import { closeMobileSidebar, closeModal } from './preferences.js';
import { routeTo } from './reader.js';
import { el, state } from './state.js';
import { cleanDocTitle } from './utils.js';

// --- 1. 移动端虚拟键盘弹起检测（隐藏悬浮球，避免遮挡输入框） ---
export function initMobileKeyboardGuard() {
  if (window.visualViewport) {
    let baselineHeight = window.innerHeight;
    const isEditableFocused = () => {
      const ae = document.activeElement;
      return !!(ae && typeof ae.matches === 'function' && ae.matches('input, textarea, [contenteditable="true"]'));
    };
    const onViewportResize = () => {
      const vv = window.visualViewport;
      if (!vv) return;
      if (!isEditableFocused() && vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }
      const isKeyboard = isEditableFocused() && vv.height < Math.max(baselineHeight, window.innerHeight) * 0.78;
      document.body.classList.toggle('is-keyboard-open', !!isKeyboard);
    };
    window.addEventListener('orientationchange', () => {
      setTimeout(() => {
        baselineHeight = window.innerHeight;
        onViewportResize();
      }, 250);
    }, { passive: true });
    window.visualViewport.addEventListener('resize', onViewportResize);
  }
}

// --- 2. 左右滑切上下篇手势（规避 24px 系统边缘手势与代码/表格/图表横滚） ---
export function initSwipeChapterGesture() {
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
    if (e.target && e.target.closest('pre, code, table, .table-scroll-wrap, .katex-display, .doclens-math-block, .mermaid-wrapper, iframe, input, textarea, [contenteditable="true"], .code-block-wrapper')) return;
    const sel = window.getSelection ? window.getSelection().toString().trim() : '';
    if (sel.length > 0) return;

    startX = t.clientX;
    startY = t.clientY;
    startTime = Date.now();
    tracking = true;
  }, { passive: true });

  el.contentArea.addEventListener('touchmove', (e) => {
    if (!tracking) return;
    if (!e.touches || e.touches.length !== 1) {
      tracking = false;
      hideHint();
      return;
    }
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
      routeTo(state.prevDoc.fullRoute, true, { resetScroll: true });
    } else if (dx < 0 && state.nextDoc && state.nextDoc.fullRoute) {
      routeTo(state.nextDoc.fullRoute, true, { resetScroll: true });
    }
  }, { passive: true });

  el.contentArea.addEventListener('touchcancel', () => {
    tracking = false;
    hideHint();
  }, { passive: true });
}

// --- 3. 底部抽屉下滑关闭 + 侧边栏左滑关闭 ---
export function initMobileSheetAndDrawerGestures() {
  const sheets = [
    { overlayId: 'mobileTocModal', scrollSelector: '#mobileTocList' },
    { overlayId: 'audioPlayerSheet', scrollSelector: '.podcast-sheet-body' },
    { overlayId: 'workspaceSwitcherModal', scrollSelector: '#workspaceSwitcherList' },
    { overlayId: 'mobileActionSheet', scrollSelector: '.action-sheet-body' },
    { overlayId: 'mobileQuickToolsSheet', scrollSelector: '.quick-tools-body' }
  ];

  sheets.forEach(({ overlayId, scrollSelector }) => {
    const overlay = document.getElementById(overlayId);
    const card = overlay?.querySelector('.bottom-sheet-card');
    if (!overlay || !card) return;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let active = false;
    let lastDy = 0;

    card.addEventListener('touchstart', (e) => {
      if (!overlay.classList.contains('open') || !e.touches || e.touches.length !== 1) return;
      const inHandle = !!e.target.closest('.drag-handle, .modal-header, .podcast-sheet-header');
      const scroller = card.querySelector(scrollSelector);
      const atTop = !scroller || scroller.scrollTop <= 0;
      if (!inHandle && !atTop) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTime = Date.now();
      lastDy = 0;
      active = true;
    }, { passive: true });

    card.addEventListener('touchmove', (e) => {
      if (!active || !e.touches || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0 || Math.abs(dy) < Math.abs(dx) * 1.2) {
        if (lastDy > 0) {
          card.style.transition = '';
          card.style.transform = '';
          overlay.style.opacity = '';
          lastDy = 0;
        }
        return;
      }
      lastDy = dy;
      card.style.transition = 'none';
      card.style.transform = `translateY(${dy}px)`;
      const fade = Math.max(0.35, 1 - dy / 360);
      overlay.style.opacity = String(fade);
    }, { passive: true });

    const finish = () => {
      if (!active) return;
      active = false;
      const elapsed = Math.max(1, Date.now() - startTime);
      const velocity = lastDy / elapsed;
      const shouldClose = lastDy >= 72 || (lastDy > 32 && velocity > 0.55);
      card.style.transition = '';
      card.style.transform = '';
      overlay.style.opacity = '';
      lastDy = 0;
      if (shouldClose) closeModal(overlay);
    };
    card.addEventListener('touchend', finish, { passive: true });
    card.addEventListener('touchcancel', finish, { passive: true });
  });

  if (el.sidebar) {
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let active = false;
    let lastDx = 0;

    el.sidebar.addEventListener('touchstart', (e) => {
      if (window.innerWidth > 900 || !el.sidebar.classList.contains('open')) return;
      if (!e.touches || e.touches.length !== 1) return;
      if (e.target.closest('input, textarea, select')) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTime = Date.now();
      lastDx = 0;
      active = true;
    }, { passive: true });

    el.sidebar.addEventListener('touchmove', (e) => {
      if (!active || !e.touches || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (dx < -14 && Math.abs(dx) > Math.abs(dy) * 1.35) {
        lastDx = dx;
        el.sidebar.style.transition = 'none';
        el.sidebar.style.transform = `translateX(${Math.min(0, dx)}px)`;
      }
    }, { passive: true });

    const finishDrawer = () => {
      if (!active) return;
      active = false;
      const elapsed = Math.max(1, Date.now() - startTime);
      const velocity = Math.abs(lastDx) / elapsed;
      const shouldClose = lastDx <= -72 || (lastDx < -32 && velocity > 0.55);
      el.sidebar.style.transition = '';
      el.sidebar.style.transform = '';
      lastDx = 0;
      if (shouldClose) closeMobileSidebar();
    };
    el.sidebar.addEventListener('touchend', finishDrawer, { passive: true });
    el.sidebar.addEventListener('touchcancel', finishDrawer, { passive: true });
  }
}

// --- 4. 移动端沉浸式自动收起顶栏 + 点击空白顶栏回顶部 ---
export function initMobileImmersiveHeader() {
  if (!el.contentArea) return;
  let lastY = el.contentArea.scrollTop || 0;
  let downAcc = 0;
  let upAcc = 0;
  let toggleCooldownUntil = 0;

  const isHeaderPopoverOpen = () => {
    const ids = ['fontPopover', 'appMenuPopover', 'listenQueueDrawer'];
    return ids.some((id) => {
      const node = document.getElementById(id);
      return node && node.style.display !== 'none';
    });
  };

  const setHeaderHidden = (hidden) => {
    const wasHidden = document.body.classList.contains('mobile-header-hidden');
    if (wasHidden === hidden) return;
    document.body.classList.toggle('mobile-header-hidden', hidden);
    toggleCooldownUntil = Date.now() + 280;
  };

  el.contentArea.addEventListener('scroll', () => {
    const curY = el.contentArea.scrollTop || 0;
    if (Date.now() < toggleCooldownUntil) {
      lastY = curY;
      return;
    }

    const isReadingDoc = !!(state.currentDoc || state.currentShareDoc) && !el.articleContainer?.classList.contains('is-dashboard');
    if (window.innerWidth > 900 || document.body.classList.contains('modal-open') || !isReadingDoc) {
      setHeaderHidden(false);
      lastY = curY;
      downAcc = 0;
      upAcc = 0;
      return;
    }

    const delta = curY - lastY;
    lastY = curY;

    const nearBottom = curY + el.contentArea.clientHeight >= el.contentArea.scrollHeight - 32;
    if (curY <= 40 || nearBottom) {
      setHeaderHidden(false);
      downAcc = 0;
      upAcc = 0;
      return;
    }

    const scrollableSlack = el.contentArea.scrollHeight - el.contentArea.clientHeight;
    if (delta > 0) {
      downAcc += delta;
      upAcc = 0;
      if (curY > 110 && downAcc >= 28 && scrollableSlack >= 220 && !isHeaderPopoverOpen()) {
        setHeaderHidden(true);
      }
    } else if (delta < 0) {
      upAcc += Math.abs(delta);
      downAcc = 0;
      if (upAcc >= 18) {
        setHeaderHidden(false);
      }
    }
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 900) {
      document.body.classList.remove('mobile-header-hidden');
    }
  }, { passive: true });

  const header = document.querySelector('.header');
  if (header) {
    header.addEventListener('click', (e) => {
      if (window.innerWidth > 900) return;
      if (e.target.closest('button, a, input, select, .quick-search-trigger')) return;
      el.contentArea?.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
}
