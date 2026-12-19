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
