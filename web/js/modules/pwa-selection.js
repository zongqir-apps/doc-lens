import { computePosition, flip, offset, shift } from './floating-ui.js';
import { isMobilePwaDevice, showPwaToast } from './pwa.js';
import { copyContextForAgent } from './reader.js';
import { openQuickSearchModal, switchSearchMode } from './search.js';
import { el, isExcerptsEnabledLite, state } from './state.js';
import { cleanDocTitle, copyTextToClipboard } from './utils.js';

// 正文划词动作栏（桌面端：Floating UI 跟随选区气泡；移动端：固定吸底停靠栏，避开系统原生选字条重叠）
export function initSelectionActionPopover() {
  const pop = document.getElementById('selectionActionPopover');
  const excerptBtn = document.getElementById('selExcerptBtn');
  const copyPlainBtn = document.getElementById('selCopyPlainBtn');
  const copyBtn = document.getElementById('selCopyQuoteBtn');
  const searchBtn = document.getElementById('selSearchBtn');
  const aiBtn = document.getElementById('selCopyPromptBtn');
  const dismissBtn = document.getElementById('selDismissBtn');
  if (!pop) return;

  let currentSelectedText = '';
  let currentSelectedRange = null;
  let pinnedSelectedText = '';
  let pinnedSelectedRange = null;
  let selTimer = null;
  let positionSeq = 0;
  let interactingWithPopoverUntil = 0;

  const hidePopover = () => {
    positionSeq += 1;
    pop.style.display = 'none';
    pop.classList.remove('is-mobile-dock', 'has-audio-bar');
    currentSelectedText = '';
    currentSelectedRange = null;
    pinnedSelectedText = '';
    pinnedSelectedRange = null;
  };

  const updatePopover = () => {
    if (Date.now() < interactingWithPopoverUntil && currentSelectedText) {
      return;
    }
    if (document.documentElement.classList.contains('reading-select-lock') || document.documentElement.classList.contains('excerpt-pen-active')) {
      hidePopover();
      return;
    }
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
    const useMobileDock = isMobilePwaDevice();
    const rect = range.getBoundingClientRect();
    if (!useMobileDock && (!rect || (rect.width === 0 && rect.height === 0))) {
      hidePopover();
      return;
    }

    const seq = ++positionSeq;
    currentSelectedText = text;
    try { currentSelectedRange = range.cloneRange(); } catch (_) { currentSelectedRange = range; }
    if (excerptBtn) {
      excerptBtn.style.display = isExcerptsEnabledLite() ? 'inline-flex' : 'none';
    }
    if (searchBtn) {
      searchBtn.style.display = !state.isShareMode ? 'inline-flex' : 'none';
    }
    if (aiBtn) {
      aiBtn.style.display = !state.isShareMode ? 'inline-flex' : 'none';
    }

    pop.classList.toggle('is-mobile-dock', useMobileDock);
    if (dismissBtn) {
      dismissBtn.style.display = useMobileDock ? 'inline-flex' : 'none';
    }
    pop.style.display = 'flex';

    if (useMobileDock) {
      pop.style.left = '';
      pop.style.top = '';
      const audioBar = document.getElementById('docAudioBar');
      const hasAudioBar = Boolean(audioBar && getComputedStyle(audioBar).display !== 'none');
      pop.classList.toggle('has-audio-bar', hasAudioBar);
      return;
    }

    // 桌面端：使用 Floating UI 虚拟参考元素，自动完成视口防溢出、上下翻转与边缘偏移修正
    pop.classList.remove('has-audio-bar');
    const virtualRef = { getBoundingClientRect: () => rect };
    computePosition(virtualRef, pop, {
      strategy: 'fixed',
      placement: 'top',
      middleware: [
        offset(10),
        flip({ padding: { top: 64, bottom: 76, left: 12, right: 12 } }),
        shift({ padding: 12 })
      ]
    }).then(({ x, y }) => {
      if (seq !== positionSeq || pop.style.display === 'none') return;
      pop.style.left = `${Math.round(x)}px`;
      pop.style.top = `${Math.round(y)}px`;
    }).catch(() => {});
  };

  document.addEventListener('selectionchange', () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(updatePopover, 180);
  });
  document.addEventListener('touchend', () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(updatePopover, 120);
  }, { passive: true });

  if (el.contentArea) {
    el.contentArea.addEventListener('scroll', () => {
      if (!pop.classList.contains('is-mobile-dock')) {
        hidePopover();
      }
    }, { passive: true });
  }
  window.addEventListener('scroll', () => {
    if (!pop.classList.contains('is-mobile-dock')) {
      hidePopover();
    }
  }, { passive: true });
  window.addEventListener('resize', () => {
    if (pop.style.display !== 'none') updatePopover();
  }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pop.style.display !== 'none') hidePopover();
  });

  // 防止桌面鼠标按下或手机触屏点按工具条按钮时，浏览器提前清空选区导致点击失效
  const pinSelectionForTap = () => {
    interactingWithPopoverUntil = Date.now() + 900;
    if (currentSelectedText) pinnedSelectedText = currentSelectedText;
    if (currentSelectedRange) {
      try { pinnedSelectedRange = currentSelectedRange.cloneRange(); } catch (_) { pinnedSelectedRange = currentSelectedRange; }
    }
  };
  pop.addEventListener('mousedown', (e) => {
    pinSelectionForTap();
    e.preventDefault();
  });
  pop.addEventListener('touchstart', pinSelectionForTap, { passive: true });
  pop.addEventListener('pointerdown', pinSelectionForTap, { passive: true });

  if (excerptBtn) {
    excerptBtn.addEventListener('click', async () => {
      const targetRange = pinnedSelectedRange || currentSelectedRange;
      const fallbackText = pinnedSelectedText || currentSelectedText;
      if (!targetRange && !fallbackText) return;
      try {
        const m = await import('./excerpts-ui.js');
        m.initExcerptsFeature();
        await m.captureSelectionAsExcerpt(targetRange, fallbackText);
      } catch (_) {}
      interactingWithPopoverUntil = 0;
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
    });
  }

  if (copyPlainBtn) {
    copyPlainBtn.addEventListener('click', async () => {
      const text = pinnedSelectedText || currentSelectedText;
      if (!text) return;
      const t = window.t || ((k) => k);
      const copied = await copyTextToClipboard(text);
      interactingWithPopoverUntil = 0;
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
      showPwaToast(copied ? t('pwa.ctxCopiedToast') : t('pwa.copyFailToast'));
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const text = pinnedSelectedText || currentSelectedText;
      if (!text) return;
      const t = window.t || ((k) => k);
      const docTitle = state.currentDoc ? cleanDocTitle((state.currentDoc.rel_path || state.currentDoc.path || '').split('/').pop()) : document.title;
      const quoted = `> ${text.replace(/\n/g, '\n> ')}\n\n${t('pwa.selQuoteSource', { title: docTitle, url: window.location.href })}`;
      const copied = await copyTextToClipboard(quoted);
      interactingWithPopoverUntil = 0;
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
      showPwaToast(copied ? t('pwa.selQuoteCopiedToast') : (t('common.copyFailed') || '复制失败'));
    });
  }

  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      const text = pinnedSelectedText || currentSelectedText;
      const kw = text.slice(0, 60);
      interactingWithPopoverUntil = 0;
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
      openQuickSearchModal(kw);
      if (typeof switchSearchMode === 'function') switchSearchMode('content');
    });
  }

  if (aiBtn) {
    aiBtn.addEventListener('click', async () => {
      const text = pinnedSelectedText || currentSelectedText;
      const snippet = text.slice(0, 1200);
      interactingWithPopoverUntil = 0;
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
      await copyContextForAgent(state.currentDoc, snippet);
    });
  }

  if (dismissBtn) {
    dismissBtn.addEventListener('click', () => {
      hidePopover();
      if (window.getSelection) window.getSelection().removeAllRanges();
    });
  }
}
