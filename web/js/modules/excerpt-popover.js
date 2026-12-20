import { computePosition, flip, offset, shift } from './floating-ui.js';
import { EXCERPT_STYLES, normalizeExcerptStyle } from './excerpts-store.js';
import { icon } from './icons.js';
import { isMobilePwaDevice } from './pwa.js';
import { el } from './state.js';
import { escapeHtml } from './utils.js';

// =========================================================================
// 正文已划线摘录点击浮层（一排紧凑操作条：4 种划线样式切换 + 批注 + 给 AI + 一键删除）
// 桌面端：Floating UI 锚定高亮句上下自适应；手机端：吸底停靠避开系统菜单
// =========================================================================

let popoverEl = null;
let activeItem = null;
let activeAnchorEl = null;
let activeHandlers = null;
let posSeq = 0;
let globalBound = false;

function t(key, vars) {
  return (typeof window !== 'undefined' && typeof window.t === 'function')
    ? window.t(key, vars)
    : key;
}

function ensurePopoverEl() {
  if (popoverEl && popoverEl.isConnected) return popoverEl;
  if (typeof document === 'undefined' || !document.body) return null;

  const node = document.createElement('div');
  node.id = 'excerptMarkPopover';
  node.className = 'selection-action-popover excerpt-mark-popover';
  node.setAttribute('role', 'toolbar');
  node.style.display = 'none';
  document.body.appendChild(node);

  node.addEventListener('mousedown', (e) => e.preventDefault());
  node.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-mark-act]');
    if (!btn || !activeItem || !activeHandlers) return;
    const act = btn.getAttribute('data-mark-act');
    const item = activeItem;
    if (act === 'style') {
      const nextStyle = normalizeExcerptStyle(btn.getAttribute('data-style'));
      activeItem = { ...item, style: nextStyle };
      updateSwatchActiveUI(node, nextStyle);
      await activeHandlers.onStyle?.(item, nextStyle);
      return;
    }
    if (act === 'note') {
      hideExcerptMarkPopover();
      activeHandlers.onNote?.(item);
      return;
    }
    if (act === 'ai') {
      hideExcerptMarkPopover();
      await activeHandlers.onAi?.(item);
      return;
    }
    if (act === 'delete') {
      hideExcerptMarkPopover();
      await activeHandlers.onDelete?.(item);
      return;
    }
    if (act === 'close') {
      hideExcerptMarkPopover();
    }
  });

  if (!globalBound) {
    globalBound = true;
    const onOutsidePointer = (e) => {
      if (!popoverEl || popoverEl.style.display === 'none') return;
      if (popoverEl.contains(e.target)) return;
      if (e.target && e.target.closest && e.target.closest('mark.excerpt-saved-mark')) return;
      hideExcerptMarkPopover();
    };
    document.addEventListener('mousedown', onOutsidePointer);
    document.addEventListener('touchstart', onOutsidePointer, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popoverEl && popoverEl.style.display !== 'none') {
        hideExcerptMarkPopover();
      }
    });
    const onScrollHide = () => {
      if (popoverEl && popoverEl.style.display !== 'none' && !popoverEl.classList.contains('is-mobile-dock')) {
        hideExcerptMarkPopover();
      }
    };
    el.contentArea?.addEventListener('scroll', onScrollHide, { passive: true });
    window.addEventListener('scroll', onScrollHide, { passive: true });
    window.addEventListener('resize', () => {
      if (popoverEl && popoverEl.style.display !== 'none' && activeAnchorEl) {
        repositionPopover();
      }
    }, { passive: true });
  }

  popoverEl = node;
  return node;
}

function updateSwatchActiveUI(node, style) {
  node.querySelectorAll('.excerpt-style-swatch').forEach((sw) => {
    const isAct = sw.getAttribute('data-style') === style;
    sw.classList.toggle('active', isAct);
    sw.setAttribute('aria-pressed', String(isAct));
  });
}

function repositionPopover() {
  if (!popoverEl || !activeAnchorEl) return;
  const useMobileDock = isMobilePwaDevice();
  popoverEl.classList.toggle('is-mobile-dock', useMobileDock);

  if (useMobileDock) {
    popoverEl.style.left = '';
    popoverEl.style.top = '';
    const audioBar = document.getElementById('docAudioBar');
    const hasAudioBar = Boolean(audioBar && getComputedStyle(audioBar).display !== 'none');
    popoverEl.classList.toggle('has-audio-bar', hasAudioBar);
    return;
  }

  popoverEl.classList.remove('has-audio-bar');
  const seq = ++posSeq;
  const anchor = activeAnchorEl;
  computePosition(anchor, popoverEl, {
    strategy: 'fixed',
    placement: 'top',
    middleware: [
      offset(8),
      flip({ padding: { top: 56, bottom: 72, left: 12, right: 12 } }),
      shift({ padding: 12 })
    ]
  }).then(({ x, y }) => {
    if (seq !== posSeq || !popoverEl || popoverEl.style.display === 'none') return;
    popoverEl.style.left = `${Math.round(x)}px`;
    popoverEl.style.top = `${Math.round(y)}px`;
  }).catch(() => {});
}

export function hideExcerptMarkPopover() {
  posSeq += 1;
  activeItem = null;
  activeAnchorEl = null;
  if (popoverEl) {
    popoverEl.style.display = 'none';
    popoverEl.classList.remove('is-mobile-dock', 'has-audio-bar');
  }
}

export function openExcerptMarkPopover(anchorEl, item, handlers = {}) {
  const node = ensurePopoverEl();
  if (!node || !anchorEl || !item) return;

  const curStyle = normalizeExcerptStyle(item.style);
  activeItem = item;
  activeAnchorEl = anchorEl;
  activeHandlers = handlers;

  const styleLabels = {
    amber: t('excerpts.styleAmber'),
    blue: t('excerpts.styleBlue'),
    green: t('excerpts.styleGreen'),
    underline: t('excerpts.styleUnderline')
  };
  const swatchesHtml = EXCERPT_STYLES.map((st) => `
    <button type="button" class="excerpt-style-swatch is-style-${st}${curStyle === st ? ' active' : ''}" data-mark-act="style" data-style="${st}" title="${escapeHtml(styleLabels[st] || st)}" aria-label="${escapeHtml(styleLabels[st] || st)}" aria-pressed="${curStyle === st ? 'true' : 'false'}"></button>
  `).join('');

  const useMobileDock = isMobilePwaDevice();
  node.setAttribute('aria-label', t('excerpts.markPopoverAria'));
  node.innerHTML = `
    <div class="excerpt-swatch-group" role="group" aria-label="${escapeHtml(t('excerpts.styleGroupAria'))}">
      ${swatchesHtml}
    </div>
    <span class="excerpt-pop-sep" aria-hidden="true"></span>
    <button type="button" class="sel-act-btn" data-mark-act="note" title="${escapeHtml(t('excerpts.noteBtn'))}">
      ${icon('pen-line', 13.5)}
      <span>${escapeHtml(item.note ? t('excerpts.editNoteBtn') : t('excerpts.noteBtn'))}</span>
    </button>
    <button type="button" class="sel-act-btn sel-act-ai" data-mark-act="ai" title="${escapeHtml(t('excerpts.copyAiBtn'))}">
      ${icon('sparkles', 13.5)}
      <span>${escapeHtml(t('excerpts.copyAiShort'))}</span>
    </button>
    <button type="button" class="sel-act-btn sel-act-danger" data-mark-act="delete" title="${escapeHtml(t('common.delete'))}">
      ${icon('trash-2', 13.5)}
      <span>${escapeHtml(t('common.delete'))}</span>
    </button>
    ${useMobileDock ? `<button type="button" class="sel-act-btn sel-act-dismiss" data-mark-act="close" aria-label="${escapeHtml(t('common.close'))}">${icon('x', 13.5)}</button>` : ''}
  `;

  node.style.display = 'flex';
  repositionPopover();
}
