import { EXCERPT_STYLES, createExcerpt, getPreferredExcerptStyle, isExcerptsEnabled, normalizeExcerptStyle, setPreferredExcerptStyle } from './excerpts-store.js';
import { icon } from './icons.js';
import { showPwaToast } from './pwa.js';
import { el, state } from './state.js';
import { cleanDocTitle, escapeHtml } from './utils.js';

// =========================================================================
// 手机端「荧光笔划线模式」（按句/段轻触直接高亮，零系统选字菜单、零谷歌底条）
// 开启后锁定原生 user-select: none，点击正文句子用 caretRangeFromPoint 解析所在句并即时落盘
// =========================================================================

const PEN_BLOCK_SELECTOR = 'p, li, blockquote, td, th';
const PEN_IGNORE_SELECTOR = '.doc-properties-card, .mermaid-wrapper, .code-block-wrapper, .search-hit-banner, .excerpt-fallback-banner, .heading-anchor-btn, button, input, textarea';

let penModeActive = false;
let penBarEl = null;
let penFabBtn = null;
let penBound = false;
let touchStartX = 0;
let touchStartY = 0;
let touchStartAt = 0;
let ignoreNextClickUntil = 0;

function t(key, vars) {
  return (typeof window !== 'undefined' && typeof window.t === 'function')
    ? window.t(key, vars)
    : key;
}

// 纯函数：按中英文句界切分文本，并返回包含 charOffset 的完整句子及其上下文指纹
export function extractSentenceAtOffset(blockText, charOffset = 0) {
  const text = String(blockText || '');
  const trimmedAll = text.trim();
  if (!trimmedAll) return null;

  const spans = [];
  let start = 0;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const ch = text[i];
    const isCnEnd = ch === '。' || ch === '！' || ch === '？' || ch === '；';
    const isNewline = ch === '\n';
    const isEnEnd = (ch === '.' || ch === '!' || ch === '?')
      && (i + 1 >= len || /[\s”’"')\]】》」』]/.test(text[i + 1]))
      && !(ch === '.' && i > 0 && /\d/.test(text[i - 1]) && i + 1 < len && /\d/.test(text[i + 1]));

    if (isCnEnd || isEnEnd || isNewline) {
      let end = i + 1;
      if (!isNewline) {
        while (end < len && /[”’"')\]】》」』]/.test(text[end])) {
          end++;
        }
      }
      if (end > start) {
        spans.push({ start, end });
      }
      start = end;
      i = end - 1;
    }
  }
  if (start < len) {
    spans.push({ start, end: len });
  }

  const nonEmpty = spans
    .map((sp) => {
      let s = sp.start;
      let e = sp.end;
      while (s < e && /\s/.test(text[s])) s++;
      while (e > s && /\s/.test(text[e - 1])) e--;
      return { start: s, end: e, quote: text.slice(s, e) };
    })
    .filter((sp) => sp.quote.length > 0);

  if (nonEmpty.length === 0) return null;

  const clamped = Math.max(0, Math.min(len - 1, Number.isFinite(charOffset) ? Math.floor(charOffset) : 0));
  let hitIdx = nonEmpty.findIndex((sp) => clamped >= sp.start && clamped <= sp.end);
  if (hitIdx < 0) {
    // 若点在空白处，选距离最近的句子
    let bestDist = Infinity;
    hitIdx = 0;
    for (let i = 0; i < nonEmpty.length; i++) {
      const dist = clamped < nonEmpty[i].start ? (nonEmpty[i].start - clamped) : (clamped - nonEmpty[i].end);
      if (dist < bestDist) {
        bestDist = dist;
        hitIdx = i;
      }
    }
  }

  let chosen = nonEmpty[hitIdx];
  // 极短碎片（如“注：”或单字编号）自动合并相邻句，避免摘出无意义碎片
  if (chosen.quote.length < 6 && nonEmpty.length > 1) {
    if (hitIdx + 1 < nonEmpty.length) {
      const next = nonEmpty[hitIdx + 1];
      chosen = { start: chosen.start, end: next.end, quote: text.slice(chosen.start, next.end).trim() };
    } else {
      const prev = nonEmpty[hitIdx - 1];
      chosen = { start: prev.start, end: chosen.end, quote: text.slice(prev.start, chosen.end).trim() };
    }
  }

  return {
    quote: chosen.quote.slice(0, 1500),
    start: chosen.start,
    end: chosen.end,
    prefix: text.slice(Math.max(0, chosen.start - 36), chosen.start).trim(),
    suffix: text.slice(chosen.end, Math.min(len, chosen.end + 36)).trim()
  };
}

function getCaretPointInBlock(clientX, clientY, blockEl) {
  if (typeof document === 'undefined' || !blockEl) return -1;
  let node = null;
  let offset = 0;
  try {
    if (typeof document.caretPositionFromPoint === 'function') {
      const pos = document.caretPositionFromPoint(clientX, clientY);
      if (pos) {
        node = pos.offsetNode;
        offset = pos.offset || 0;
      }
    } else if (typeof document.caretRangeFromPoint === 'function') {
      const range = document.caretRangeFromPoint(clientX, clientY);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset || 0;
      }
    }
  } catch (_) {}

  if (!node || !blockEl.contains(node)) return -1;
  try {
    const pre = document.createRange();
    pre.selectNodeContents(blockEl);
    pre.setEnd(node, offset);
    return pre.toString().length;
  } catch (_) {
    return -1;
  }
}

function resolveNearestHeading(blockEl, rootEl) {
  if (!blockEl || !rootEl) return { id: '', text: '' };
  const headings = Array.from(rootEl.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  let nearest = null;
  for (const h of headings) {
    const pos = h.compareDocumentPosition(blockEl);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) nearest = h;
    else break;
  }
  if (!nearest) return { id: '', text: '' };
  const clone = nearest.cloneNode(true);
  clone.querySelectorAll('.heading-anchor-btn').forEach((n) => n.remove());
  return { id: nearest.id || '', text: (clone.textContent || '').trim().slice(0, 120) };
}

function ensurePenBar() {
  if (penBarEl && penBarEl.isConnected) return penBarEl;
  if (typeof document === 'undefined' || !document.body) return null;
  const bar = document.createElement('div');
  bar.id = 'excerptPenBar';
  bar.className = 'excerpt-pen-bar';
  bar.setAttribute('role', 'toolbar');
  bar.style.display = 'none';
  document.body.appendChild(bar);

  bar.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-pen-style]');
    if (sw) {
      const next = setPreferredExcerptStyle(sw.getAttribute('data-pen-style'));
      bar.querySelectorAll('[data-pen-style]').forEach((b) => {
        const act = b.getAttribute('data-pen-style') === next;
        b.classList.toggle('active', act);
        b.setAttribute('aria-pressed', String(act));
      });
      return;
    }
    if (e.target.closest('[data-pen-exit]')) {
      setExcerptPenMode(false);
    }
  });

  penBarEl = bar;
  return bar;
}

function renderPenBarContent() {
  const bar = ensurePenBar();
  if (!bar) return;
  const curStyle = getPreferredExcerptStyle();
  const labels = {
    amber: t('excerpts.styleAmber'),
    blue: t('excerpts.styleBlue'),
    green: t('excerpts.styleGreen'),
    underline: t('excerpts.styleUnderline')
  };
  const swatches = EXCERPT_STYLES.map((st) => `
    <button type="button" class="excerpt-style-swatch is-style-${st}${curStyle === st ? ' active' : ''}" data-pen-style="${st}" title="${escapeHtml(labels[st] || st)}" aria-label="${escapeHtml(labels[st] || st)}" aria-pressed="${curStyle === st ? 'true' : 'false'}"></button>
  `).join('');

  bar.innerHTML = `
    <span class="excerpt-pen-label">${icon('highlighter', 13.5)}<span>${escapeHtml(t('excerpts.penBarHint'))}</span></span>
    <div class="excerpt-swatch-group">${swatches}</div>
    <button type="button" class="excerpt-pen-done-btn" data-pen-exit="1">${escapeHtml(t('excerpts.penDoneBtn'))}</button>
  `;
}

function ensurePenFabButton() {
  if (penFabBtn && penFabBtn.isConnected) return penFabBtn;
  if (!el.fabContainer || typeof document === 'undefined') return null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'fabExcerptPenBtn';
  btn.className = 'fab-btn fab-pen-btn';
  btn.setAttribute('aria-label', t('excerpts.penToggleAria'));
  btn.title = t('excerpts.penToggleAria');
  btn.innerHTML = icon('highlighter', 19);
  btn.addEventListener('click', () => {
    setExcerptPenMode(!penModeActive);
  });
  el.fabContainer.insertBefore(btn, el.fabContainer.firstChild);
  penFabBtn = btn;
  return btn;
}

export function isExcerptPenModeActive() {
  return penModeActive;
}

export function setExcerptPenMode(active) {
  const next = Boolean(active) && isExcerptsEnabled() && Boolean(state.currentDoc && !state.isGlobalDesk);
  penModeActive = next;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('excerpt-pen-active', next);
    if (next) {
      try { window.getSelection?.()?.removeAllRanges(); } catch (_) {}
      const selPop = document.getElementById('selectionActionPopover');
      if (selPop) selPop.style.display = 'none';
    }
  }
  if (penFabBtn) {
    penFabBtn.classList.toggle('is-active', next);
    penFabBtn.setAttribute('aria-pressed', String(next));
  }
  const bar = ensurePenBar();
  if (bar) {
    if (next) {
      renderPenBarContent();
      const audioBar = document.getElementById('docAudioBar');
      const hasAudioBar = Boolean(audioBar && getComputedStyle(audioBar).display !== 'none');
      bar.classList.toggle('has-audio-bar', hasAudioBar);
      bar.style.display = 'flex';
    } else {
      bar.style.display = 'none';
      bar.classList.remove('has-audio-bar');
    }
  }
}

export function syncExcerptPenModeUI() {
  const canUse = isExcerptsEnabled() && Boolean(state.currentDoc && !state.isGlobalDesk);
  const btn = ensurePenFabButton();
  if (btn) {
    btn.style.display = canUse ? 'inline-flex' : 'none';
    btn.setAttribute('aria-label', t('excerpts.penToggleAria'));
    btn.title = t('excerpts.penToggleAria');
  }
  if (!canUse && penModeActive) {
    setExcerptPenMode(false);
  } else if (penModeActive) {
    renderPenBarContent();
  }
}

async function handlePenTapAt(target, clientX, clientY) {
  if (!penModeActive || !target || !el.articleBody) return false;
  if (target.closest && target.closest('mark.excerpt-saved-mark')) return false;
  const root = el.articleBody.querySelector('.markdown-body');
  if (!root || !root.contains(target)) return false;
  if (target.closest && target.closest(PEN_IGNORE_SELECTOR)) return false;

  const blockEl = target.closest ? target.closest(PEN_BLOCK_SELECTOR) : null;
  if (!blockEl || !root.contains(blockEl)) return false;

  const blockText = String(blockEl.textContent || '');
  if (blockText.trim().length < 2) return false;

  const charOffset = getCaretPointInBlock(clientX, clientY, blockEl);
  const sentence = charOffset >= 0
    ? extractSentenceAtOffset(blockText, charOffset)
    : { quote: blockText.trim().slice(0, 1500), prefix: '', suffix: '' };
  if (!sentence || sentence.quote.length < 2) return false;

  const doc = state.currentDoc;
  const route = state.currentPath || doc?.path || '';
  if (!route) return false;

  const heading = resolveNearestHeading(blockEl, root);
  let scrollRatio = 0;
  try {
    if (el.contentArea && el.contentArea.scrollHeight > 0) {
      const rect = blockEl.getBoundingClientRect();
      const areaRect = el.contentArea.getBoundingClientRect();
      scrollRatio = Math.max(0, Math.min(1, Number(((el.contentArea.scrollTop + (rect.top - areaRect.top)) / el.contentArea.scrollHeight).toFixed(4))));
    }
  } catch (_) {}

  const res = await createExcerpt({
    repo_id: state.currentRepo?.ID || doc?.repo_id || '',
    repo_name: state.currentRepo?.Name || doc?.repo_name || '',
    route,
    rel_path: doc?.rel_path || '',
    doc_title: doc ? cleanDocTitle((doc.rel_path || doc.path || '').split('/').pop() || '') : cleanDocTitle(route.split('/').pop() || ''),
    quote: sentence.quote,
    prefix: sentence.prefix,
    suffix: sentence.suffix,
    heading_id: heading.id,
    heading_text: heading.text,
    block_head: blockText.replace(/\s+/g, ' ').trim().slice(0, 60),
    scroll_ratio: scrollRatio,
    style: getPreferredExcerptStyle()
  });

  if (!res) return false;
  if (res.mode === 'server') {
    showPwaToast(res.synced ? t('excerpts.savedCloudToast') : t('excerpts.savedOfflineQueuedToast'), res.synced ? 1600 : 3200);
  } else if (res.showFirstLocalNotice) {
    showPwaToast(t(res.mode === 'local' ? 'excerpts.firstLocalFolderNotice' : 'excerpts.firstStaticNotice'), 5000);
  } else {
    showPwaToast(t('excerpts.savedLocalToast'), 1600);
  }
  return true;
}

export function initExcerptPenMode() {
  if (penBound) {
    syncExcerptPenModeUI();
    return;
  }
  penBound = true;
  ensurePenFabButton();

  if (el.articleBody) {
    el.articleBody.addEventListener('touchstart', (e) => {
      if (!penModeActive || !e.touches || e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchStartAt = Date.now();
    }, { passive: true });

    el.articleBody.addEventListener('touchend', (e) => {
      if (!penModeActive || !e.changedTouches || !e.changedTouches.length) return;
      const touch = e.changedTouches[0];
      const dx = Math.abs(touch.clientX - touchStartX);
      const dy = Math.abs(touch.clientY - touchStartY);
      const dt = Date.now() - touchStartAt;
      if (dx > 10 || dy > 10 || dt > 420) return;
      if (e.target && e.target.closest && e.target.closest('mark.excerpt-saved-mark')) return;
      ignoreNextClickUntil = Date.now() + 500;
      handlePenTapAt(e.target, touch.clientX, touch.clientY);
    }, { passive: true });

    el.articleBody.addEventListener('click', (e) => {
      if (!penModeActive) return;
      if (e.target && e.target.closest && e.target.closest('mark.excerpt-saved-mark')) return;
      if (e.target && e.target.closest && e.target.closest('a[href]')) {
        e.preventDefault();
      }
      if (Date.now() < ignoreNextClickUntil) return;
      handlePenTapAt(e.target, e.clientX, e.clientY);
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && penModeActive) setExcerptPenMode(false);
  });
  window.addEventListener('doclens:langchange', () => syncExcerptPenModeUI());
  syncExcerptPenModeUI();
}
