// =========================================================================
// 轻摘录 5 级定位引擎（纯函数核心 + 零永久侵入 DOM 瞬时脉冲高亮）
// L1: 扁平文本精确匹配 + prefix/suffix 上下文消歧
// L2: 归一化抗标点/微调匹配 -> 段落碎片覆盖率打分
// L3: prefix / suffix 上下文夹逼（原句被删改时指回原位）
// L4: 章节标题 heading_id / heading_text 锚点兜底 -> scroll_ratio
// (L5 文件改名/挪目录寻回在 excerpts-ui.js 联动 api.js searchDocuments 处理)
// =========================================================================

const BLOCK_SELECTOR = 'p, li, blockquote, td, th, pre, h1, h2, h3, h4, h5, h6';
const IGNORE_WALK_SELECTOR = 'script, style, .doc-properties-card, .mermaid-wrapper, .heading-anchor-btn, .code-header-bar, .search-hit-banner, .excerpt-fallback-banner';

// 保留中英文字符、数字与核心符号，过滤空白与常见中英文标点，同时保留每个归一化字符对应原串的下标
export function normalizeWithIndexMap(raw) {
  const src = String(raw || '');
  let norm = '';
  const map = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (/[\s\u00a0\u200b-\u200d\ufeff,.;:!?()[\]{}"'`~@#$%^&*_+=|\\/<>\-，。；：！？（）【】《》“”‘’、—…·「」『』]/u.test(ch)) {
      continue;
    }
    norm += ch.toLowerCase();
    map.push(i);
  }
  return { norm, map };
}

export function collapseWhitespaceWithMap(raw) {
  const src = String(raw || '');
  let out = '';
  const map = [];
  let inSpace = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      if (out.length > 0 && !inSpace) {
        out += ' ';
        map.push(i);
        inSpace = true;
      }
      continue;
    }
    inSpace = false;
    out += ch;
    map.push(i);
  }
  while (out.endsWith(' ')) {
    out = out.slice(0, -1);
    map.pop();
  }
  return { text: out, map };
}

function commonSuffixScore(a, b) {
  if (!a || !b) return 0;
  let score = 0;
  let ia = a.length - 1;
  let ib = b.length - 1;
  while (ia >= 0 && ib >= 0 && a[ia] === b[ib]) {
    score++;
    ia--;
    ib--;
  }
  return score;
}

function commonPrefixScore(a, b) {
  if (!a || !b) return 0;
  let score = 0;
  const lim = Math.min(a.length, b.length);
  while (score < lim && a[score] === b[score]) {
    score++;
  }
  return score;
}

function scoreContextAt(fullText, start, end, prefix, suffix) {
  const normPre = normalizeWithIndexMap(prefix).norm;
  const normSuf = normalizeWithIndexMap(suffix).norm;
  const before = normalizeWithIndexMap(fullText.slice(Math.max(0, start - 64), start)).norm;
  const after = normalizeWithIndexMap(fullText.slice(end, Math.min(fullText.length, end + 64))).norm;
  return commonSuffixScore(before, normPre) + commonPrefixScore(after, normSuf);
}

// L1 & L2a：在扁平全文里查找最匹配区间（支持跨标签、去空白与归一化标点容错）
export function findBestFlatMatch(fullText, quote, prefix = '', suffix = '') {
  const hay = String(fullText || '');
  const needle = String(quote || '').trim();
  if (!hay || !needle) return null;

  // L1a: 原样或折叠空白后的精确匹配
  const hayCollapsed = collapseWhitespaceWithMap(hay);
  const needleCollapsed = collapseWhitespaceWithMap(needle).text;
  if (needleCollapsed) {
    const hits = [];
    let from = 0;
    while (from <= hayCollapsed.text.length - needleCollapsed.length) {
      const idx = hayCollapsed.text.indexOf(needleCollapsed, from);
      if (idx < 0) break;
      const rawStart = hayCollapsed.map[idx];
      const rawEnd = hayCollapsed.map[idx + needleCollapsed.length - 1] + 1;
      hits.push({ start: rawStart, end: rawEnd });
      from = idx + Math.max(1, Math.floor(needleCollapsed.length / 2));
    }
    if (hits.length > 0) {
      let best = hits[0];
      let bestScore = -1;
      for (const h of hits) {
        const s = hits.length > 1 ? scoreContextAt(hay, h.start, h.end, prefix, suffix) : 1;
        if (s > bestScore) {
          bestScore = s;
          best = h;
        }
      }
      return { level: 'L1', reason: 'exact', start: best.start, end: best.end, score: bestScore };
    }
  }

  // L2a: 归一化（忽略标点、大小写与换行）精确命中
  const hayNorm = normalizeWithIndexMap(hay);
  const needleNorm = normalizeWithIndexMap(needle).norm;
  if (needleNorm.length >= 4) {
    const hits = [];
    let from = 0;
    while (from <= hayNorm.norm.length - needleNorm.length) {
      const idx = hayNorm.norm.indexOf(needleNorm, from);
      if (idx < 0) break;
      const rawStart = hayNorm.map[idx];
      const rawEnd = hayNorm.map[idx + needleNorm.length - 1] + 1;
      hits.push({ start: rawStart, end: rawEnd });
      from = idx + Math.max(1, Math.floor(needleNorm.length / 2));
    }
    if (hits.length > 0) {
      let best = hits[0];
      let bestScore = -1;
      for (const h of hits) {
        const s = hits.length > 1 ? scoreContextAt(hay, h.start, h.end, prefix, suffix) : 1;
        if (s > bestScore) {
          bestScore = s;
          best = h;
        }
      }
      return { level: 'L2', reason: 'normalized', start: best.start, end: best.end, score: bestScore };
    }
  }

  return null;
}

function buildShingles(normText) {
  const len = normText.length;
  if (len === 0) return [];
  // 3 字 shingle（trigram）对中文局域改词容错远优于 6 字窗，同时保持极低误匹配率
  const size = len >= 8 ? 3 : Math.max(2, len);
  const step = len > 150 ? 2 : 1;
  const out = [];
  for (let i = 0; i <= len - size; i += step) {
    out.push(normText.slice(i, i + size));
  }
  return out;
}

// L2b：原文段落有局部改词/增删时，按短片段覆盖率找出最相近段落块
export function findBestBlockFuzzyMatch(blocks, { quote = '', blockHead = '', headingId = '', headingText = '' } = {}) {
  if (!Array.isArray(blocks) || blocks.length === 0) return null;
  const quoteNorm = normalizeWithIndexMap(quote).norm;
  if (quoteNorm.length < 6) return null;

  const shingles = buildShingles(quoteNorm);
  if (shingles.length === 0) return null;
  const headNorm = normalizeWithIndexMap(blockHead).norm;
  const targetHeadingNorm = normalizeWithIndexMap(headingText).norm;

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    const blkNorm = normalizeWithIndexMap(blk.text || '').norm;
    if (blkNorm.length < 4) continue;

    let hitCount = 0;
    for (const sh of shingles) {
      if (blkNorm.includes(sh)) hitCount++;
    }
    let ratio = hitCount / shingles.length;

    // 所在块开头指纹加权，帮助区分重复句型
    if (headNorm.length >= 8 && blkNorm.includes(headNorm.slice(0, Math.min(20, headNorm.length)))) {
      ratio += 0.12;
    }

    const sameHeading = (headingId && blk.headingId === headingId)
      || (targetHeadingNorm && normalizeWithIndexMap(blk.headingText || '').norm === targetHeadingNorm);
    const minThreshold = sameHeading ? 0.36 : 0.45;
    if (sameHeading && ratio >= minThreshold) {
      ratio += 0.08;
    }

    if (ratio >= minThreshold && ratio > bestScore) {
      bestScore = ratio;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) return null;
  return {
    level: 'L2',
    reason: 'fuzzy-block',
    blockIndex: bestIdx,
    score: Math.min(1, Number(bestScore.toFixed(3)))
  };
}

// L3：原句整句被删改时，用 prefix 尾部或 suffix 头部定位原上下文所在位置
export function findContextClampMatch(fullText, prefix = '', suffix = '') {
  const hay = String(fullText || '');
  if (!hay) return null;
  const hayNorm = normalizeWithIndexMap(hay);

  const preNorm = normalizeWithIndexMap(prefix).norm;
  if (preNorm.length >= 8) {
    const probe = preNorm.slice(-Math.min(18, preNorm.length));
    const idx = hayNorm.norm.indexOf(probe);
    if (idx >= 0) {
      return {
        level: 'L3',
        reason: 'prefix-clamp',
        start: hayNorm.map[idx],
        end: hayNorm.map[idx + probe.length - 1] + 1
      };
    }
  }

  const sufNorm = normalizeWithIndexMap(suffix).norm;
  if (sufNorm.length >= 8) {
    const probe = sufNorm.slice(0, Math.min(18, sufNorm.length));
    const idx = hayNorm.norm.indexOf(probe);
    if (idx >= 0) {
      return {
        level: 'L3',
        reason: 'suffix-clamp',
        start: hayNorm.map[idx],
        end: hayNorm.map[idx + probe.length - 1] + 1
      };
    }
  }

  return null;
}

// L4：章节标题兜底（先精确 id，再归一化标题文本，最后子串包含）
export function findHeadingFallback(headings, headingId = '', headingText = '') {
  if (!Array.isArray(headings) || headings.length === 0) return null;
  if (headingId) {
    const byId = headings.findIndex((h) => h.id === headingId);
    if (byId >= 0) {
      return { level: 'L4', reason: 'heading-id', headingIndex: byId, heading: headings[byId] };
    }
  }
  const targetNorm = normalizeWithIndexMap(headingText).norm;
  if (targetNorm.length >= 2) {
    const exactTextIdx = headings.findIndex((h) => normalizeWithIndexMap(h.text).norm === targetNorm);
    if (exactTextIdx >= 0) {
      return { level: 'L4', reason: 'heading-text', headingIndex: exactTextIdx, heading: headings[exactTextIdx] };
    }
    const partialIdx = headings.findIndex((h) => {
      const n = normalizeWithIndexMap(h.text).norm;
      return n.length >= 2 && (n.includes(targetNorm) || targetNorm.includes(n));
    });
    if (partialIdx >= 0) {
      return { level: 'L4', reason: 'heading-fuzzy', headingIndex: partialIdx, heading: headings[partialIdx] };
    }
  }
  return null;
}

// =========================================================================
// 浏览器 DOM 辅助：抓取选区 5 线索 & 瞬时定位高亮（播完即清理，不留 DOM 污染）
// =========================================================================

function collectVisibleTextSegments(rootEl) {
  const segments = [];
  let fullText = '';
  if (!rootEl || typeof document === 'undefined' || typeof document.createTreeWalker !== 'function') {
    return { segments, fullText };
  }
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const val = node.nodeValue || '';
      if (!val) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || parent.closest(IGNORE_WALK_SELECTOR)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  let cur;
  while ((cur = walker.nextNode())) {
    const text = cur.nodeValue || '';
    const start = fullText.length;
    fullText += text;
    segments.push({ node: cur, start, end: fullText.length });
  }
  return { segments, fullText };
}

function resolveHeadingForElement(targetEl, rootEl) {
  if (!targetEl || !rootEl) return { id: '', text: '' };
  const headings = Array.from(rootEl.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  let nearest = null;
  for (const h of headings) {
    if (h === targetEl) {
      nearest = h;
      break;
    }
    const pos = h.compareDocumentPosition(targetEl);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) {
      nearest = h;
    } else {
      break;
    }
  }
  if (!nearest) return { id: '', text: '' };
  const clone = nearest.cloneNode(true);
  clone.querySelectorAll('.heading-anchor-btn').forEach((n) => n.remove());
  return {
    id: nearest.id || '',
    text: (clone.textContent || '').trim().slice(0, 120)
  };
}

export function extractSelectionAnchors(range, rootEl, contentArea) {
  if (!range || !rootEl) return null;
  const quote = String(range.toString() || '').trim();
  if (!quote) return null;

  const { segments, fullText } = collectVisibleTextSegments(rootEl);

  // 通过 Range 起点推算扁平偏移，截取前后 36 字上下文指纹
  let startOffset = -1;
  let endOffset = -1;
  try {
    const preRange = document.createRange();
    preRange.selectNodeContents(rootEl);
    preRange.setEnd(range.startContainer, range.startOffset);
    const beforeText = preRange.toString();
    // 兜底：若选区前文含隐藏节点，回退用 segments 查找
    const matchInFull = findBestFlatMatch(fullText, quote, beforeText.slice(-48), '');
    if (matchInFull) {
      startOffset = matchInFull.start;
      endOffset = matchInFull.end;
    } else if (segments.length > 0) {
      startOffset = Math.min(fullText.length, beforeText.length);
      endOffset = Math.min(fullText.length, startOffset + quote.length);
    }
  } catch (_) {}

  const prefix = startOffset > 0 ? fullText.slice(Math.max(0, startOffset - 36), startOffset).trim() : '';
  const suffix = endOffset >= 0 ? fullText.slice(endOffset, Math.min(fullText.length, endOffset + 36)).trim() : '';

  const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const blockEl = startEl ? startEl.closest(BLOCK_SELECTOR) : null;
  const blockHead = blockEl ? (blockEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  const heading = resolveHeadingForElement(blockEl || startEl, rootEl);

  let scrollRatio = 0;
  try {
    if (contentArea && contentArea.scrollHeight > 0) {
      const rect = range.getBoundingClientRect();
      const areaRect = contentArea.getBoundingClientRect();
      const absTop = contentArea.scrollTop + (rect.top - areaRect.top);
      scrollRatio = Math.max(0, Math.min(1, Number((absTop / contentArea.scrollHeight).toFixed(4))));
    }
  } catch (_) {}

  return {
    quote,
    prefix,
    suffix,
    heading_id: heading.id,
    heading_text: heading.text,
    block_head: blockHead,
    scroll_ratio: scrollRatio
  };
}

let activeFlashCleanupTimer = null;
let activeFlashCleanupFn = null;

export function clearTransientExcerptFlash() {
  if (activeFlashCleanupTimer) {
    clearTimeout(activeFlashCleanupTimer);
    activeFlashCleanupTimer = null;
  }
  if (typeof activeFlashCleanupFn === 'function') {
    try { activeFlashCleanupFn(); } catch (_) {}
    activeFlashCleanupFn = null;
  }
}

function expandIfInsideCollapsedCode(elTarget) {
  if (!elTarget || typeof elTarget.closest !== 'function') return;
  const collapsed = elTarget.closest('.code-block-wrapper.is-collapsed');
  if (!collapsed) return;
  collapsed.classList.remove('is-collapsed');
  const toggleBtn = collapsed.querySelector('.code-toggle-btn');
  const toggleText = collapsed.querySelector('.code-toggle-text');
  const t = (typeof window !== 'undefined' && window.t) ? window.t : ((k) => k);
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
  if (toggleText) toggleText.textContent = t('article.collapse');
}

function flashTextRange(segments, start, end) {
  const createdMarks = [];
  for (const seg of segments) {
    if (seg.end <= start || seg.start >= end) continue;
    if (!seg.node || !seg.node.parentNode) continue;
    // 跳过公式内部，避免破坏 KaTeX 布局，降级为整块闪烁
    if (seg.node.parentElement && seg.node.parentElement.closest('.katex, .doclens-math-inline, .doclens-math-block')) {
      continue;
    }
    const localStart = Math.max(0, start - seg.start);
    const localEnd = Math.min(seg.node.nodeValue.length, end - seg.start);
    if (localEnd <= localStart) continue;

    const raw = seg.node.nodeValue;
    const frag = document.createDocumentFragment();
    if (localStart > 0) frag.appendChild(document.createTextNode(raw.slice(0, localStart)));
    const mark = document.createElement('mark');
    mark.className = 'excerpt-jump-flash';
    mark.textContent = raw.slice(localStart, localEnd);
    frag.appendChild(mark);
    if (localEnd < raw.length) frag.appendChild(document.createTextNode(raw.slice(localEnd)));
    seg.node.parentNode.replaceChild(frag, seg.node);
    createdMarks.push(mark);
  }

  if (createdMarks.length === 0) return null;
  const first = createdMarks[0];
  expandIfInsideCollapsedCode(first);
  requestAnimationFrame(() => {
    first.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  const cleanup = () => {
    for (const mark of createdMarks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      parent.normalize();
    }
  };
  activeFlashCleanupFn = cleanup;
  activeFlashCleanupTimer = setTimeout(() => {
    cleanup();
    activeFlashCleanupFn = null;
    activeFlashCleanupTimer = null;
  }, 3200);
  return first;
}

function flashBlockElement(blockEl) {
  if (!blockEl) return null;
  expandIfInsideCollapsedCode(blockEl);
  blockEl.classList.add('excerpt-block-flash');
  requestAnimationFrame(() => {
    blockEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  const cleanup = () => {
    blockEl.classList.remove('excerpt-block-flash');
  };
  activeFlashCleanupFn = cleanup;
  activeFlashCleanupTimer = setTimeout(() => {
    cleanup();
    activeFlashCleanupFn = null;
    activeFlashCleanupTimer = null;
  }, 3200);
  return blockEl;
}

export function clearDocExcerptMarks(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
  const marks = rootEl.querySelectorAll('mark.excerpt-saved-mark');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    parent.normalize();
  });
}

function wrapTextRangePersistent(segments, start, end, excerptId, style = 'amber', titleHint = '') {
  let wrappedCount = 0;
  for (const seg of segments) {
    if (seg.end <= start || seg.start >= end) continue;
    if (!seg.node || !seg.node.parentNode) continue;
    const parentEl = seg.node.parentElement;
    if (parentEl && parentEl.closest('.katex, .doclens-math-inline, .doclens-math-block, mark.excerpt-saved-mark, mark.doc-search-hit')) {
      continue;
    }
    const localStart = Math.max(0, start - seg.start);
    const localEnd = Math.min(seg.node.nodeValue.length, end - seg.start);
    if (localEnd <= localStart) continue;

    const raw = seg.node.nodeValue;
    const frag = document.createDocumentFragment();
    if (localStart > 0) frag.appendChild(document.createTextNode(raw.slice(0, localStart)));
    const mark = document.createElement('mark');
    mark.className = 'excerpt-saved-mark';
    mark.dataset.excerptId = excerptId;
    mark.dataset.excerptStyle = style || 'amber';
    if (titleHint) mark.title = titleHint;
    mark.textContent = raw.slice(localStart, localEnd);
    frag.appendChild(mark);
    if (localEnd < raw.length) frag.appendChild(document.createTextNode(raw.slice(localEnd)));
    seg.node.parentNode.replaceChild(frag, seg.node);
    wrappedCount++;
  }
  return wrappedCount;
}

// 为当前文档已保存的摘录渲染原文高亮划线（仅包裹安全纯文本节点，避开公式/图表与重叠嵌套）
export function renderDocExcerptMarks(docExcerpts, rootEl, titleHint = '') {
  if (!rootEl || typeof document === 'undefined') return 0;
  clearDocExcerptMarks(rootEl);
  if (!Array.isArray(docExcerpts) || docExcerpts.length === 0) return 0;

  let rendered = 0;
  // 按从早到晚顺序渲染，后续新摘录不与已有高亮嵌套冲突
  const ordered = [...docExcerpts].sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  for (const ex of ordered) {
    if (!ex || !ex.id || !ex.quote) continue;
    const { segments, fullText } = collectVisibleTextSegments(rootEl);
    const hit = findBestFlatMatch(fullText, ex.quote, ex.prefix, ex.suffix);
    if (!hit) continue;
    if (wrapTextRangePersistent(segments, hit.start, hit.end, ex.id, ex.style || 'amber', titleHint) > 0) {
      rendered++;
    }
  }
  return rendered;
}

// 纯函数：拖拽首尾微调手柄时安全夹紧起止下标（最少保留 2 个字符，防止左右手柄交叉反转）
export function clampAdjustedExcerptRange(start, end, side, nextOffset, maxLen) {
  const lim = Math.max(0, Number(maxLen) || 0);
  if (lim < 2) return null;
  let s = Math.max(0, Math.min(lim - 2, Number(start) || 0));
  let e = Math.max(s + 2, Math.min(lim, Number(end) || lim));
  const pos = Math.max(0, Math.min(lim, Number(nextOffset)));
  if (!Number.isFinite(pos)) return { start: s, end: e };
  if (side === 'start') {
    s = Math.min(pos, e - 2);
  } else {
    e = Math.max(pos, s + 2);
  }
  return { start: s, end: e };
}

export function getExcerptFlatRangeInDom(excerptId, rootEl) {
  if (!excerptId || !rootEl) return null;
  const { segments, fullText } = collectVisibleTextSegments(rootEl);
  let start = -1;
  let end = -1;
  for (const seg of segments) {
    const mark = seg.node?.parentElement?.closest?.('mark.excerpt-saved-mark[data-excerpt-id]');
    if (mark && mark.getAttribute('data-excerpt-id') === excerptId) {
      if (start < 0) start = seg.start;
      end = seg.end;
    }
  }
  if (start < 0 || end <= start) return null;
  return { start, end, totalLength: fullText.length };
}

export function resolveFlatOffsetAtPoint(clientX, clientY, rootEl) {
  if (typeof document === 'undefined' || !rootEl) return -1;
  let node = null;
  let offset = 0;
  try {
    if (typeof document.caretPositionFromPoint === 'function') {
      const pos = document.caretPositionFromPoint(clientX, clientY);
      if (pos) { node = pos.offsetNode; offset = pos.offset || 0; }
    } else if (typeof document.caretRangeFromPoint === 'function') {
      const r = document.caretRangeFromPoint(clientX, clientY);
      if (r) { node = r.startContainer; offset = r.startOffset || 0; }
    }
  } catch (_) {}
  if (!node || !rootEl.contains(node)) return -1;
  const parentEl = node.nodeType === 1 ? node : node.parentElement;
  if (parentEl && parentEl.closest(IGNORE_WALK_SELECTOR)) return -1;

  const { segments } = collectVisibleTextSegments(rootEl);
  for (const seg of segments) {
    if (seg.node === node) {
      return seg.start + Math.max(0, Math.min(seg.node.nodeValue.length, offset));
    }
  }
  return -1;
}

export function applyLiveExcerptRangeInDom(excerptId, start, end, style, rootEl, titleHint = '') {
  if (!excerptId || !rootEl || typeof CSS === 'undefined') return null;
  const existing = rootEl.querySelectorAll(`mark.excerpt-saved-mark[data-excerpt-id="${CSS.escape(excerptId)}"]`);
  existing.forEach((mark) => {
    const p = mark.parentNode;
    if (!p) return;
    p.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    p.normalize();
  });

  const { segments, fullText } = collectVisibleTextSegments(rootEl);
  let s = Math.max(0, Math.min(fullText.length, start));
  let e = Math.max(s, Math.min(fullText.length, end));
  while (s < e && /\s/.test(fullText[s])) s++;
  while (e > s && /\s/.test(fullText[e - 1])) e--;
  if (e - s < 2) return null;

  wrapTextRangePersistent(segments, s, e, excerptId, style || 'amber', titleHint);
  const marks = Array.from(rootEl.querySelectorAll(`mark.excerpt-saved-mark[data-excerpt-id="${CSS.escape(excerptId)}"]`));
  if (!marks.length) return null;
  const blockEl = marks[0].closest(BLOCK_SELECTOR);
  return {
    start: s,
    end: e,
    marks,
    quote: fullText.slice(s, e).trim().slice(0, 1500),
    prefix: fullText.slice(Math.max(0, s - 36), s).trim(),
    suffix: fullText.slice(e, Math.min(fullText.length, e + 36)).trim(),
    block_head: blockEl ? (blockEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) : fullText.slice(s, s + 60).trim()
  };
}

// 对已渲染文档执行 L1 -> L2 -> L3 -> L4 定位与瞬时高亮
export function locateAndFlashExcerpt(excerpt, rootEl, contentArea) {
  clearTransientExcerptFlash();
  if (!excerpt || !rootEl) {
    return { ok: false, level: 'NONE', reason: 'missing-root' };
  }

  // 若正文已有该摘录的持久高亮标记，直接滚动并脉冲闪烁，避免重复嵌套 <mark>
  if (excerpt.id && typeof rootEl.querySelectorAll === 'function' && typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    const existingMarks = Array.from(rootEl.querySelectorAll(`mark.excerpt-saved-mark[data-excerpt-id="${CSS.escape(excerpt.id)}"]`));
    if (existingMarks.length > 0) {
      const first = existingMarks[0];
      expandIfInsideCollapsedCode(first);
      existingMarks.forEach((m) => m.classList.add('is-flash-active'));
      requestAnimationFrame(() => {
        first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      const cleanup = () => existingMarks.forEach((m) => m.classList.remove('is-flash-active'));
      activeFlashCleanupFn = cleanup;
      activeFlashCleanupTimer = setTimeout(() => {
        cleanup();
        activeFlashCleanupFn = null;
        activeFlashCleanupTimer = null;
      }, 2800);
      return {
        ok: true,
        level: 'L1',
        reason: 'existing-mark',
        headingText: excerpt.heading_text || ''
      };
    }
  }

  const { segments, fullText } = collectVisibleTextSegments(rootEl);

  // L1 & L2a: 扁平全文精确 / 去标点归一化匹配
  const flatHit = findBestFlatMatch(fullText, excerpt.quote, excerpt.prefix, excerpt.suffix);
  if (flatHit) {
    const hitEl = flashTextRange(segments, flatHit.start, flatHit.end);
    const blockEl = hitEl ? hitEl.closest(BLOCK_SELECTOR) : null;
    if (hitEl) {
      return {
        ok: true,
        level: flatHit.level,
        reason: flatHit.reason,
        matchedText: blockEl ? (blockEl.textContent || '').trim() : fullText.slice(flatHit.start, flatHit.end).trim(),
        headingText: excerpt.heading_text || ''
      };
    }
  }

  // L2b: 块级碎片相似度匹配（抗改词与局部重写）
  const blockEls = Array.from(rootEl.querySelectorAll(BLOCK_SELECTOR)).filter(
    (b) => !b.closest(IGNORE_WALK_SELECTOR)
  );
  const blockModels = blockEls.map((b) => {
    const h = resolveHeadingForElement(b, rootEl);
    return {
      text: (b.textContent || '').trim(),
      headingId: h.id,
      headingText: h.text
    };
  });
  const blockHit = findBestBlockFuzzyMatch(blockModels, {
    quote: excerpt.quote,
    blockHead: excerpt.block_head,
    headingId: excerpt.heading_id,
    headingText: excerpt.heading_text
  });
  if (blockHit && blockEls[blockHit.blockIndex]) {
    const targetBlock = blockEls[blockHit.blockIndex];
    flashBlockElement(targetBlock);
    return {
      ok: true,
      level: 'L2',
      reason: 'fuzzy-block',
      score: blockHit.score,
      matchedText: (targetBlock.textContent || '').trim(),
      headingText: blockModels[blockHit.blockIndex].headingText || ''
    };
  }

  // L3: prefix / suffix 上下文夹逼
  const clampHit = findContextClampMatch(fullText, excerpt.prefix, excerpt.suffix);
  if (clampHit) {
    const hitEl = flashTextRange(segments, clampHit.start, clampHit.end);
    const blockEl = hitEl ? hitEl.closest(BLOCK_SELECTOR) : null;
    if (hitEl) {
      return {
        ok: true,
        level: 'L3',
        reason: clampHit.reason,
        matchedText: blockEl ? (blockEl.textContent || '').trim() : '',
        headingText: excerpt.heading_text || ''
      };
    }
  }

  // L4a: 章节标题锚点兜底
  const headingEls = Array.from(rootEl.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  const headingModels = headingEls.map((h) => {
    const clone = h.cloneNode(true);
    clone.querySelectorAll('.heading-anchor-btn').forEach((n) => n.remove());
    return { id: h.id || '', text: (clone.textContent || '').trim() };
  });
  const headingHit = findHeadingFallback(headingModels, excerpt.heading_id, excerpt.heading_text);
  if (headingHit && headingEls[headingHit.headingIndex]) {
    const hEl = headingEls[headingHit.headingIndex];
    flashBlockElement(hEl);
    return {
      ok: true,
      level: 'L4',
      reason: headingHit.reason,
      headingText: headingHit.heading.text
    };
  }

  // L4b: 最后物理比例兜底
  if (typeof excerpt.scroll_ratio === 'number' && excerpt.scroll_ratio > 0 && contentArea) {
    const targetTop = Math.max(0, Math.round(excerpt.scroll_ratio * contentArea.scrollHeight - contentArea.clientHeight * 0.35));
    contentArea.scrollTo({ top: targetTop, behavior: 'smooth' });
    return {
      ok: true,
      level: 'L4',
      reason: 'scroll-ratio',
      headingText: excerpt.heading_text || ''
    };
  }

  return { ok: false, level: 'NONE', reason: 'unmatched' };
}
