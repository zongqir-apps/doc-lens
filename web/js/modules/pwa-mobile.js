import { openAudioPlayerSheet, toggleListenQueue } from './listen-queue.js';
import { closeAllModals, closeMobileSidebar, openMobileSidebar } from './preferences.js';
import { routeTo } from './reader.js';
import { openQuickSearchModal } from './search.js';
import { audioState, el, state } from './state.js';
import { cleanDocTitle } from './utils.js';

// --- 1. 移动端底部原生 Tab Bar 与虚拟键盘适配 ---
function setActiveMobileTab(tabKey) {
  document.querySelectorAll('#mobileTabBar .mobile-tab-item').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-mob-tab') === tabKey);
  });
}

function syncMobileTabFromOverlays() {
  if (el.sidebar && el.sidebar.classList.contains('open')) {
    setActiveMobileTab('dirs');
    return;
  }
  const searchModal = document.getElementById('searchModal');
  if (searchModal && searchModal.classList.contains('open')) {
    setActiveMobileTab('search');
    return;
  }
  const podcastSheet = document.getElementById('audioPlayerSheet');
  const queueOpen = !!(el.listenQueueDrawer && el.listenQueueDrawer.style.display !== 'none');
  if ((podcastSheet && podcastSheet.classList.contains('open')) || queueOpen) {
    setActiveMobileTab('listen');
    return;
  }
  setActiveMobileTab('read');
}

export function initMobileNativeTabBarAndKeyboard() {
  const tabBar = document.getElementById('mobileTabBar');
  if (tabBar) {
    tabBar.addEventListener('click', (e) => {
      const btn = e.target.closest('.mobile-tab-item');
      if (!btn) return;
      const tab = btn.getAttribute('data-mob-tab');
      if (tab === 'dirs') {
        if (el.sidebar && el.sidebar.classList.contains('open')) {
          closeMobileSidebar();
        } else {
          openMobileSidebar();
        }
      } else if (tab === 'read') {
        closeMobileSidebar();
        closeAllModals();
        if (el.listenQueueDrawer) el.listenQueueDrawer.style.display = 'none';
        setActiveMobileTab('read');
      } else if (tab === 'search') {
        closeMobileSidebar();
        openQuickSearchModal();
      } else if (tab === 'listen') {
        closeMobileSidebar();
        if (audioState.audio && audioState.audio.src && (audioState.currentDoc || audioState.queueItem)) {
          openAudioPlayerSheet();
        } else {
          toggleListenQueue();
        }
      }
      syncMobileTabFromOverlays();
    });
    window.addEventListener('doclens-overlay-changed', syncMobileTabFromOverlays);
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
