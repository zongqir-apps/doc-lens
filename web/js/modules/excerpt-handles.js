import {
  applyLiveExcerptRangeInDom,
  clampAdjustedExcerptRange,
  getExcerptFlatRangeInDom,
  resolveFlatOffsetAtPoint
} from './excerpt-locator.js';
import { el } from './state.js';

// =========================================================================
// 已高亮摘录首尾拖拽微调手柄（支持按字符划多 / 划少，零系统选区冲突）
// 仅在点击高亮句打开操作浮层时挂载，按住圆点左右滑动即可实时扩缩并保存
// =========================================================================

let startHandleEl = null;
let endHandleEl = null;
let activeId = '';
let activeStyle = 'amber';
let activeTitleHint = '';
let activeCallbacks = null;
let draggingSide = '';
let liveStart = -1;
let liveEnd = -1;
let totalLen = 0;
let lastPayload = null;
let rafId = 0;
let pendingPoint = null;
let bound = false;

function getMarkdownRoot() {
  return el.articleBody?.querySelector('.markdown-body') || null;
}

function getMarksForActive() {
  const root = getMarkdownRoot();
  if (!root || !activeId || typeof CSS === 'undefined') return [];
  return Array.from(root.querySelectorAll(`mark.excerpt-saved-mark[data-excerpt-id="${CSS.escape(activeId)}"]`));
}

function createHandle(side) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = side === 'start' ? 'excerptHandleStart' : 'excerptHandleEnd';
  btn.className = `excerpt-drag-handle is-${side}`;
  btn.setAttribute('aria-label', side === 'start' ? '拖动调整高亮起点' : '拖动调整高亮终点');
  btn.style.display = 'none';
  btn.innerHTML = '<span class="excerpt-handle-pin" aria-hidden="true"></span>';
  document.body.appendChild(btn);

  btn.addEventListener('pointerdown', (e) => {
    if (!activeId) return;
    e.preventDefault();
    e.stopPropagation();
    const root = getMarkdownRoot();
    if (!root) return;
    const rangeInfo = getExcerptFlatRangeInDom(activeId, root);
    if (!rangeInfo) return;
    draggingSide = side;
    liveStart = rangeInfo.start;
    liveEnd = rangeInfo.end;
    totalLen = rangeInfo.totalLength;
    lastPayload = null;
    btn.classList.add('is-dragging');
    try { btn.setPointerCapture(e.pointerId); } catch (_) {}
  });

  btn.addEventListener('pointermove', (e) => {
    if (draggingSide !== side) return;
    e.preventDefault();
    // 触控时采样点略向上偏 14px，避开手指遮挡目标文字
    const yBias = e.pointerType === 'touch' ? -14 : 0;
    pendingPoint = { x: e.clientX, y: e.clientY + yBias };
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (!pendingPoint || draggingSide !== side) return;
      const root = getMarkdownRoot();
      if (!root) return;
      const offset = resolveFlatOffsetAtPoint(pendingPoint.x, pendingPoint.y, root);
      if (offset < 0) return;
      const clamped = clampAdjustedExcerptRange(liveStart, liveEnd, side, offset, totalLen);
      if (!clamped || (clamped.start === liveStart && clamped.end === liveEnd)) return;
      const res = applyLiveExcerptRangeInDom(activeId, clamped.start, clamped.end, activeStyle, root, activeTitleHint);
      if (!res) return;
      liveStart = res.start;
      liveEnd = res.end;
      lastPayload = res;
      positionExcerptHandles();
      activeCallbacks?.onResizeStep?.(res.marks[0]);
    });
  });

  const finishDrag = async (e) => {
    if (draggingSide !== side) return;
    draggingSide = '';
    btn.classList.remove('is-dragging');
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    try {
      if (e && e.pointerId !== undefined) btn.releasePointerCapture(e.pointerId);
    } catch (_) {}
    positionExcerptHandles();
    if (lastPayload && lastPayload.quote) {
      const payload = lastPayload;
      lastPayload = null;
      await activeCallbacks?.onCommit?.({
        quote: payload.quote,
        prefix: payload.prefix,
        suffix: payload.suffix,
        block_head: payload.block_head
      }, payload.marks[0]);
    }
  };

  btn.addEventListener('pointerup', finishDrag);
  btn.addEventListener('pointercancel', finishDrag);
  return btn;
}

function ensureHandles() {
  if (typeof document === 'undefined' || !document.body) return false;
  if (!startHandleEl || !startHandleEl.isConnected) startHandleEl = createHandle('start');
  if (!endHandleEl || !endHandleEl.isConnected) endHandleEl = createHandle('end');
  if (!bound) {
    bound = true;
    const syncPos = () => {
      if (activeId) positionExcerptHandles();
    };
    el.contentArea?.addEventListener('scroll', syncPos, { passive: true });
    window.addEventListener('scroll', syncPos, { passive: true });
    window.addEventListener('resize', syncPos, { passive: true });
  }
  return true;
}

export function isDraggingExcerptHandle() {
  return draggingSide !== '';
}

export function positionExcerptHandles() {
  if (!activeId || !startHandleEl || !endHandleEl) return;
  const marks = getMarksForActive();
  if (!marks.length) {
    hideExcerptHandles();
    return;
  }
  const firstRects = marks[0].getClientRects();
  const lastRects = marks[marks.length - 1].getClientRects();
  const firstRect = firstRects.length ? firstRects[0] : marks[0].getBoundingClientRect();
  const lastRect = lastRects.length ? lastRects[lastRects.length - 1] : marks[marks.length - 1].getBoundingClientRect();

  if (!firstRect || !lastRect || (firstRect.width === 0 && lastRect.width === 0)) {
    startHandleEl.style.display = 'none';
    endHandleEl.style.display = 'none';
    return;
  }

  startHandleEl.style.display = 'flex';
  startHandleEl.style.left = `${Math.round(firstRect.left - 12)}px`;
  startHandleEl.style.top = `${Math.round(firstRect.bottom - 2)}px`;

  endHandleEl.style.display = 'flex';
  endHandleEl.style.left = `${Math.round(lastRect.right - 12)}px`;
  endHandleEl.style.top = `${Math.round(lastRect.bottom - 2)}px`;
}

export function showExcerptHandles(item, { titleHint = '', onResizeStep = null, onCommit = null } = {}) {
  if (!item || !item.id || !ensureHandles()) return;
  activeId = item.id;
  activeStyle = item.style || 'amber';
  activeTitleHint = titleHint;
  activeCallbacks = { onResizeStep, onCommit };
  positionExcerptHandles();
}

export function updateExcerptHandleStyle(style) {
  activeStyle = style || 'amber';
}

export function hideExcerptHandles() {
  activeId = '';
  draggingSide = '';
  lastPayload = null;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (startHandleEl) startHandleEl.style.display = 'none';
  if (endHandleEl) endHandleEl.style.display = 'none';
}
