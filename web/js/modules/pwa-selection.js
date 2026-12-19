import { showPwaToast } from './pwa.js';
import { copyContextForAgent } from './reader.js';
import { openQuickSearchModal, switchSearchMode } from './search.js';
import { el, state } from './state.js';
import { cleanDocTitle, copyTextToClipboard } from './utils.js';

// 正文划词轻量动作浮层（复制带源引用 / 站内搜 / 复制给 Paseo AI）
export function initSelectionActionPopover() {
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
