import { computePosition, flip, offset, shift } from './floating-ui.js';
import { icon } from './icons.js';
import { scrollToAnchor } from './markdown.js';
import { closeModal } from './preferences.js';
import { replaceAppHistory, showPwaToast } from './pwa.js';
import { el, state } from './state.js';
import { copyTextToClipboard, escapeHtml } from './utils.js';

let scrollSpyObserver = null;

// ==========================================================================
// 本页大纲 (TOC) 多层级快速收缩与精准导轨控制器
// 需求规范：手机版默认选 1 级，电脑版默认选 2 级
// ==========================================================================
function safeReadTocLevel(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch (_) {
    return fallback;
  }
}

const DESKTOP_TOC_LEVEL_CYCLE = ['1', '2', 'all'];

let currentDesktopTocLevel = safeReadTocLevel('doc_lens_toc_level_desktop', '2');

let currentMobileTocLevel = safeReadTocLevel('doc_lens_toc_level_mobile', '1');

export function initTocLevelControl() {
  if (el.tocLevelCtrl) {
    el.tocLevelCtrl.addEventListener('click', (e) => {
      const btn = e.target.closest('.toc-level-btn');
      if (!btn) return;
      if (el.tocLevelCtrl.classList.contains('toc-level-cycle')) {
        const curIdx = DESKTOP_TOC_LEVEL_CYCLE.indexOf(currentDesktopTocLevel);
        const nextLevel = DESKTOP_TOC_LEVEL_CYCLE[(curIdx + 1) % DESKTOP_TOC_LEVEL_CYCLE.length];
        applyDesktopTocLevel(nextLevel);
        return;
      }
      const targetLevel = btn.getAttribute('data-level');
      applyDesktopTocLevel(targetLevel);
    });
  }
  if (el.mobileTocLevelCtrl) {
    el.mobileTocLevelCtrl.addEventListener('click', (e) => {
      const btn = e.target.closest('.toc-level-btn');
      if (!btn) return;
      const targetLevel = btn.getAttribute('data-level');
      applyMobileTocLevel(targetLevel);
    });
  }

  // 初始化应用各自默认/记忆层级
  applyDesktopTocLevel(currentDesktopTocLevel);
  applyMobileTocLevel(currentMobileTocLevel);
}

function applyTocLevelForTarget({ level, defaultLevel, storageKey, ctrl, list, linkSelector }) {
  const normalized = level || defaultLevel;
  try { localStorage.setItem(storageKey, normalized); } catch (_) {}

  if (ctrl) {
    ctrl.querySelectorAll('.toc-level-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-level') === normalized);
    });
  }

  if (list) {
    list.classList.remove('toc-filter-1', 'toc-filter-2');
    if (normalized === '1') {
      list.classList.add('toc-filter-1');
    } else if (normalized === '2') {
      list.classList.add('toc-filter-2');
    }
    const activeLink = list.querySelector(`${linkSelector}.active`);
    const id = activeLink?.getAttribute('href')?.replace('#', '');
    if (id) highlightTocLink(id);
  }
  return normalized;
}

function applyDesktopTocLevel(level) {
  currentDesktopTocLevel = applyTocLevelForTarget({
    level,
    defaultLevel: '2',
    storageKey: 'doc_lens_toc_level_desktop',
    ctrl: el.tocLevelCtrl,
    list: el.tocList,
    linkSelector: '.toc-link'
  });
}

function applyMobileTocLevel(level) {
  currentMobileTocLevel = applyTocLevelForTarget({
    level,
    defaultLevel: '1',
    storageKey: 'doc_lens_toc_level_mobile',
    ctrl: el.mobileTocLevelCtrl,
    list: el.mobileTocList,
    linkSelector: '.mobile-toc-link'
  });
}

// ==========================================================================
// 电脑端左右侧栏（左侧目录树 Sidebar / 右侧大纲 TOC）统一伸缩折叠与动态调宽控制器
// 基于 Pointer Events + setPointerCapture，统一支持鼠标/触控笔/平板拖拽、双击复原与偏好持久化
// ==========================================================================
function togglePanelCollapse(panel, bodyCollapsedClass, collapsedStorageKey, forceCollapse) {
  if (!panel) return;
  const isCurrentlyCollapsed = panel.classList.contains('is-collapsed');
  const shouldCollapse = typeof forceCollapse === 'boolean' ? forceCollapse : !isCurrentlyCollapsed;

  panel.classList.toggle('is-collapsed', shouldCollapse);
  document.body.classList.toggle(bodyCollapsedClass, shouldCollapse);
  try { localStorage.setItem(collapsedStorageKey, shouldCollapse ? '1' : '0'); } catch (_) {}
}

function initResizablePanel({
  panel,
  resizer,
  cssVar,
  widthKey,
  collapsedKey,
  defaultWidth,
  minWidth = 180,
  maxWidth = 540,
  collapseThreshold = 140,
  resizingBodyClass,
  direction,
  onToggleCollapse
}) {
  try {
    const savedWidth = localStorage.getItem(widthKey);
    if (savedWidth) {
      const w = parseInt(savedWidth, 10);
      if (w >= minWidth && w <= maxWidth) {
        document.documentElement.style.setProperty(cssVar, `${w}px`);
      }
    }
  } catch (_) {}

  try {
    if (localStorage.getItem(collapsedKey) === '1') {
      onToggleCollapse(true);
    }
  } catch (_) {}

  if (!resizer || !panel) return;
  resizer.style.touchAction = 'none';

  let activePointerId = null;
  let startX = 0;
  let startWidth = 0;

  const onPointerMove = (e) => {
    if (e.pointerId !== activePointerId) return;
    const delta = direction * (e.clientX - startX);
    let newWidth = Math.round(startWidth + delta);
    // 拖动过小时暂不更新样式，松手时自动折叠
    if (newWidth < collapseThreshold) return;
    newWidth = Math.max(minWidth, Math.min(maxWidth, newWidth));
    document.documentElement.style.setProperty(cssVar, `${newWidth}px`);
  };

  const cleanupDrag = () => {
    if (activePointerId === null) return;
    const pid = activePointerId;
    activePointerId = null;
    document.body.classList.remove(resizingBodyClass);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    try {
      if (resizer.hasPointerCapture?.(pid)) resizer.releasePointerCapture(pid);
    } catch (_) {}
  };

  const onPointerUp = (e) => {
    if (e.pointerId !== activePointerId) return;
    const delta = direction * (e.clientX - startX);
    const finalWidth = startWidth + delta;
    cleanupDrag();

    if (finalWidth < collapseThreshold) {
      onToggleCollapse(true);
      const resetW = startWidth >= minWidth ? startWidth : defaultWidth;
      document.documentElement.style.setProperty(cssVar, `${resetW}px`);
    } else {
      const currentW = Math.max(minWidth, Math.min(maxWidth, Math.round(finalWidth)));
      try { localStorage.setItem(widthKey, String(currentW)); } catch (_) {}
    }
  };

  const onPointerCancel = (e) => {
    if (e.pointerId !== activePointerId) return;
    cleanupDrag();
    const resetW = Math.max(minWidth, Math.min(maxWidth, Math.round(startWidth || defaultWidth)));
    document.documentElement.style.setProperty(cssVar, `${resetW}px`);
  };

  resizer.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (panel.classList.contains('is-collapsed')) return;
    activePointerId = e.pointerId;
    startX = e.clientX;
    startWidth = panel.getBoundingClientRect().width;
    document.body.classList.add(resizingBodyClass);
    try { resizer.setPointerCapture?.(e.pointerId); } catch (_) {}
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    e.preventDefault();
  });

  // 双击恢复默认宽度
  resizer.addEventListener('dblclick', () => {
    document.documentElement.style.setProperty(cssVar, `${defaultWidth}px`);
    try { localStorage.removeItem(widthKey); } catch (_) {}
  });
}

let tocTooltipEl = null;
let tocTooltipTimer = null;
let tocTooltipActiveLink = null;
let tocTooltipSeq = 0;

function getTocTooltipEl() {
  if (tocTooltipEl && tocTooltipEl.isConnected) return tocTooltipEl;
  if (typeof document === 'undefined') return null;
  const tip = document.createElement('div');
  tip.className = 'toc-hover-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tip);
  tocTooltipEl = tip;
  return tip;
}

function hideTocTooltip() {
  if (tocTooltipTimer) {
    clearTimeout(tocTooltipTimer);
    tocTooltipTimer = null;
  }
  tocTooltipSeq++;
  tocTooltipActiveLink = null;
  if (tocTooltipEl) {
    tocTooltipEl.classList.remove('visible');
    tocTooltipEl.setAttribute('aria-hidden', 'true');
  }
}

function isTocLinkTruncated(link) {
  const textEl = link?.querySelector('.toc-link-text') || link;
  if (!textEl) return false;
  return textEl.scrollWidth > textEl.clientWidth + 1;
}

async function showTocTooltipForLink(link) {
  const fullTitle = link?.dataset?.fullTitle || '';
  if (!fullTitle || !link.isConnected || !isTocLinkTruncated(link)) {
    hideTocTooltip();
    return;
  }
  const tip = getTocTooltipEl();
  if (!tip) return;
  const seq = ++tocTooltipSeq;
  tocTooltipActiveLink = link;
  tip.textContent = fullTitle;
  const { x, y } = await computePosition(link, tip, {
    strategy: 'fixed',
    placement: 'left',
    middleware: [offset(10), flip({ fallbackPlacements: ['top-end', 'bottom-end'] }), shift({ padding: 12 })]
  });
  if (seq !== tocTooltipSeq || !link.isConnected) return;
  tip.style.left = `${Math.round(x)}px`;
  tip.style.top = `${Math.round(y)}px`;
  tip.classList.add('visible');
  tip.setAttribute('aria-hidden', 'false');
}

function initDesktopTocTooltip() {
  if (!el.tocList || el.tocList.dataset.tooltipBound === '1') return;
  el.tocList.dataset.tooltipBound = '1';

  el.tocList.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const link = e.target.closest('.toc-link');
    if (!link || !el.tocList.contains(link)) return;
    if (link === tocTooltipActiveLink) return;
    if (tocTooltipTimer) clearTimeout(tocTooltipTimer);
    const delay = tocTooltipEl?.classList.contains('visible') ? 0 : 240;
    tocTooltipTimer = setTimeout(() => {
      tocTooltipTimer = null;
      showTocTooltipForLink(link);
    }, delay);
  });

  el.tocList.addEventListener('pointerout', (e) => {
    const link = e.target.closest('.toc-link');
    if (!link) return;
    if (e.relatedTarget && link.contains(e.relatedTarget)) return;
    hideTocTooltip();
  });

  el.tocList.addEventListener('focusin', (e) => {
    const link = e.target.closest('.toc-link');
    if (link && link.matches(':focus-visible')) showTocTooltipForLink(link);
  });

  el.tocList.addEventListener('focusout', hideTocTooltip);
  el.tocList.addEventListener('pointerdown', hideTocTooltip);
  el.tocList.addEventListener('click', hideTocTooltip);
  if (el.tocSidebar) {
    el.tocSidebar.addEventListener('scroll', hideTocTooltip, { passive: true });
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tocTooltipActiveLink) hideTocTooltip();
  });
}

export function initDesktopToc() {
  if (el.tocCollapseBtn) {
    el.tocCollapseBtn.addEventListener('click', () => toggleDesktopToc(true));
  }
  if (el.desktopTocFloatBtn) {
    el.desktopTocFloatBtn.addEventListener('click', () => toggleDesktopToc(false));
  }
  initResizablePanel({
    panel: el.tocSidebar,
    resizer: el.tocResizer,
    cssVar: '--toc-width',
    widthKey: 'doc_lens_toc_width',
    collapsedKey: 'doc_lens_toc_collapsed',
    defaultWidth: 268,
    resizingBodyClass: 'is-resizing-toc',
    direction: -1,
    onToggleCollapse: toggleDesktopToc
  });
  initDesktopTocTooltip();
}

export function toggleDesktopToc(forceCollapse) {
  hideTocTooltip();
  togglePanelCollapse(el.tocSidebar, 'toc-collapsed', 'doc_lens_toc_collapsed', forceCollapse);
}

export function initDesktopSidebar() {
  initResizablePanel({
    panel: el.sidebar,
    resizer: el.sidebarResizer,
    cssVar: '--sidebar-width',
    widthKey: 'doc_lens_sidebar_width',
    collapsedKey: 'doc_lens_sidebar_collapsed',
    defaultWidth: 300,
    resizingBodyClass: 'is-resizing-sidebar',
    direction: 1,
    onToggleCollapse: toggleDesktopSidebar
  });
}

export function toggleDesktopSidebar(forceCollapse) {
  if (typeof document !== 'undefined' && document.body?.classList?.contains('is-global-desk-view')) {
    const isPeeking = document.body.classList.contains('desk-sidebar-peek');
    const shouldPeek = typeof forceCollapse === 'boolean' ? !forceCollapse : !isPeeking;
    document.body.classList.toggle('desk-sidebar-peek', shouldPeek);
    return;
  }
  togglePanelCollapse(el.sidebar, 'sidebar-collapsed', 'doc_lens_sidebar_collapsed', forceCollapse);
}

function highlightTocInContainer(container, itemSel, linkSel, activeId) {
  if (!container) return;
  const allItems = Array.from(container.querySelectorAll(itemSel));
  container.querySelectorAll(linkSel).forEach(l => l.classList.remove('active'));

  const safeId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(activeId) : activeId;
  const targetItem = container.querySelector(`${itemSel} a[href="#${safeId}"]`)?.closest(itemSel);
  if (!targetItem) return;

  let itemToHighlight = targetItem;
  // 若当前项在当前收缩层级下不可见，向上回溯最近的一个可见父级章节
  if (itemToHighlight.offsetParent === null) {
    const idx = allItems.indexOf(targetItem);
    for (let i = idx - 1; i >= 0; i--) {
      if (allItems[i].offsetParent !== null) {
        itemToHighlight = allItems[i];
        break;
      }
    }
  }
  const activeLink = itemToHighlight?.querySelector(linkSel);
  if (activeLink) {
    activeLink.classList.add('active');
    if (container === el.tocList && el.tocSidebar && el.tocSidebar.scrollHeight > el.tocSidebar.clientHeight) {
      const sideRect = el.tocSidebar.getBoundingClientRect();
      const linkRect = activeLink.getBoundingClientRect();
      const pad = 48;
      if (linkRect.top < sideRect.top + pad || linkRect.bottom > sideRect.bottom - pad) {
        const nextTop = el.tocSidebar.scrollTop + (linkRect.top - sideRect.top) - (sideRect.height * 0.42);
        el.tocSidebar.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
      }
    }
  }
}

function highlightTocLink(activeId) {
  if (!activeId) return;
  highlightTocInContainer(el.tocList, '.toc-item', '.toc-link', activeId);
  highlightTocInContainer(el.mobileTocList, '.mobile-toc-item', '.mobile-toc-link', activeId);
}

export function slugifyHeading(text, usedCounts = new Map()) {
  const base = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
  const count = usedCounts.get(base) || 0;
  usedCounts.set(base, count + 1);
  return count === 0 ? base : `${base}-${count + 1}`;
}

export function generateTOC() {
  hideTocTooltip();
  let headings = Array.from(el.articleBody.querySelectorAll('h2, h3, h4'));
  if (headings.length === 0) {
    headings = Array.from(el.articleBody.querySelectorAll('h1'));
  }

  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';

  if (headings.length === 0) {
    if (scrollSpyObserver) {
      scrollSpyObserver.disconnect();
      scrollSpyObserver = null;
    }
    const t = window.t || ((k) => k);
    if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
    if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
    el.tocList.innerHTML = `<li class="toc-item" style="color:var(--text-muted);font-size:12px;padding:8px 4px;">${escapeHtml(t('toc.noHeadings'))}</li>`;
    el.mobileTocList.innerHTML = `<li class="toc-item" style="color:var(--text-muted);font-size:14px;padding:12px;">${escapeHtml(t('toc.noHeadingsMobile'))}</li>`;
    return;
  }

  // 统计文中实际出现的标题级别（如 ['h2', 'h3', 'h4']）
  const uniqueTags = Array.from(new Set(headings.map(h => h.tagName.toLowerCase()))).sort();
  const hasMultiLevels = uniqueTags.length > 1;

  // 仅当文章存在多级章节时，才显示快速收缩控制器，避免无意义的按钮干扰
  if (el.tocLevelCtrl) {
    el.tocLevelCtrl.style.display = hasMultiLevels ? 'inline-flex' : 'none';
  }
  if (el.mobileTocLevelCtrl) {
    el.mobileTocLevelCtrl.style.display = hasMultiLevels ? 'inline-flex' : 'none';
  }

  const fragment = document.createDocumentFragment();
  const mobileFragment = document.createDocumentFragment();
  const usedSlugs = new Map();
  const t = window.t || ((k) => k);

  headings.forEach((h) => {
    const existingAnchor = h.querySelector('.heading-anchor-btn');
    if (existingAnchor) existingAnchor.remove();

    const text = h.textContent.trim();
    const id = 'doc-h-' + slugifyHeading(text, usedSlugs);
    h.id = id;
    h.dataset.headingText = text;
    const tag = h.tagName.toLowerCase();
    const isFolderShare = Boolean(state.isShareMode && state.currentShareDoc && state.currentShareDoc.is_folder);

    const anchorBtn = document.createElement('a');
    anchorBtn.className = 'heading-anchor-btn';
    anchorBtn.href = '#' + encodeURIComponent(id);
    anchorBtn.textContent = '#';
    anchorBtn.title = t('article.copyHeadingAnchor');
    anchorBtn.setAttribute('aria-label', t('article.copyHeadingAnchor'));
    anchorBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      h.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (isFolderShare) return;
      const targetUrl = window.location.origin + window.location.pathname + window.location.search + '#' + encodeURIComponent(id);
      replaceAppHistory(window.location.pathname + window.location.search + '#' + encodeURIComponent(id));
      const ok = await copyTextToClipboard(targetUrl);
      if (ok) showPwaToast(t('article.headingLinkCopied'), 2000);
    });
    h.appendChild(anchorBtn);

    // 计算相对层级 (1 = 最高大章节, 2 = 二级章节, 3 = 更深层级)
    const tagIdx = uniqueTags.indexOf(tag);
    const level = tagIdx === 0 ? '1' : (tagIdx === 1 ? '2' : '3');

    const li = document.createElement('li');
    li.className = `toc-item ${tag}`;
    li.setAttribute('data-level', level);

    const a = document.createElement('a');
    a.className = 'toc-link';
    a.href = '#' + id;
    a.dataset.fullTitle = text;
    const labelSpan = document.createElement('span');
    labelSpan.className = 'toc-link-text';
    labelSpan.textContent = text;
    a.appendChild(labelSpan);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (!isFolderShare) {
        replaceAppHistory(window.location.pathname + window.location.search + '#' + encodeURIComponent(id));
      }
      highlightTocLink(id);
      h.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    li.appendChild(a);
    fragment.appendChild(li);

    const mLi = document.createElement('li');
    mLi.className = `mobile-toc-item ${tag}`;
    mLi.setAttribute('data-level', level);

    const mA = document.createElement('a');
    mA.className = 'mobile-toc-link';
    mA.href = '#' + id;
    mA.textContent = text;
    mA.addEventListener('click', (e) => {
      e.preventDefault();
      closeModal(el.mobileTocModal);
      if (!isFolderShare) {
        replaceAppHistory(window.location.pathname + window.location.search + '#' + encodeURIComponent(id));
      }
      h.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    mLi.appendChild(mA);
    mobileFragment.appendChild(mLi);
  });

  el.tocList.appendChild(fragment);
  el.mobileTocList.appendChild(mobileFragment);

  // 默认或保持当前收缩/展开层级设置：电脑端默认 2 级，手机端默认 1 级
  applyDesktopTocLevel(currentDesktopTocLevel);
  applyMobileTocLevel(currentMobileTocLevel);

  setupScrollSpy(headings);
}

// ==========================================================================
// 主页模式专属“本页导航”体系 (精简为：最近阅读与动态 + 章节目录导航)
// ==========================================================================
export function buildHomeToc(lastRead, recentDocs, chapters) {
  hideTocTooltip();
  if (!el.tocList || !el.mobileTocList) return;
  const t = window.t || ((k) => k);

  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';

  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'inline-flex';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'inline-flex';

  const desktopFrag = document.createDocumentFragment();
  const mobileFrag = document.createDocumentFragment();

  function createHomeTocNode(text, href, level, iconSvg, onClick) {
    const tag = level === '1' ? 'h2' : 'h3';

    const li = document.createElement('li');
    li.className = `toc-item ${tag}`;
    li.setAttribute('data-level', level);

    const a = document.createElement('a');
    a.className = 'toc-link';
    a.href = href;
    a.dataset.fullTitle = text;
    a.innerHTML = `<span class="toc-link-text">${iconSvg ? `<span class="toc-icon" style="margin-right:6px;display:inline-flex;align-items:center;vertical-align:-1px;">${iconSvg}</span>` : ''}<span>${escapeHtml(text)}</span></span>`;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (onClick) onClick();
      else scrollToAnchor(href);
    });
    li.appendChild(a);
    desktopFrag.appendChild(li);

    const mLi = document.createElement('li');
    mLi.className = `mobile-toc-item ${tag}`;
    mLi.setAttribute('data-level', level);

    const mA = document.createElement('a');
    mA.className = 'mobile-toc-link';
    mA.href = href;
    mA.title = text;
    mA.innerHTML = `${iconSvg ? `<span class="toc-icon" style="margin-right:8px;display:inline-flex;align-items:center;vertical-align:-1px;">${iconSvg}</span>` : ''}<span>${escapeHtml(text)}</span>`;
    mA.addEventListener('click', (e) => {
      e.preventDefault();
      closeModal(el.mobileTocModal);
      if (onClick) onClick();
      else scrollToAnchor(href);
    });
    mLi.appendChild(mA);
    mobileFrag.appendChild(mLi);
  }

  // 第一部分：最近阅读与动态（仅存在续读或近期更新时显示）
  const hasRecentDocs = Array.isArray(recentDocs) && recentDocs.length > 0;
  if (lastRead || hasRecentDocs) {
    createHomeTocNode(
      t('dashboard.tocRecentGroup'),
      lastRead ? '#welcomeLastReadCard' : '#homeSectionRecent',
      '1',
      icon('clock', { size: 13 })
    );
    if (lastRead) {
      createHomeTocNode(
        t('dashboard.tocLastRead', { name: lastRead.name }),
        '#welcomeLastReadCard',
        '2',
        icon('book', { size: 12 }),
        () => {
          const card = document.getElementById('welcomeLastReadCard');
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      );
    }
    if (hasRecentDocs) {
      createHomeTocNode(
        t('dashboard.tocLatestUpdates', { count: recentDocs.length }),
        '#homeSectionRecent',
        '2',
        icon('zap', { size: 12 }),
        () => {
          const sec = document.getElementById('homeSectionRecent');
          if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      );
    }
  }

  // 第二部分：章节目录导航
  createHomeTocNode(
    t('dashboard.tocChaptersGroup'),
    '#homeSectionChapters',
    '1',
    icon('book-open', { size: 13 })
  );
  if (chapters && chapters.length > 0) {
    chapters.forEach((ch, idx) => {
      createHomeTocNode(
        `${ch.name} (${t('dashboard.docsCount', { count: ch.docs.length })})`,
        `#chapter-card-${idx}`,
        '2',
        icon('folder', { size: 12 }),
        () => {
          const card = document.getElementById(`chapter-card-${idx}`);
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.style.transition = 'box-shadow 0.3s, border-color 0.3s';
            card.style.borderColor = 'var(--accent-color)';
            card.style.boxShadow = '0 0 0 2px var(--accent-color)';
            setTimeout(() => {
              card.style.borderColor = '';
              card.style.boxShadow = '';
            }, 1200);
          }
        }
      );
    });
  }

  el.tocList.appendChild(desktopFrag);
  el.mobileTocList.appendChild(mobileFrag);

  applyDesktopTocLevel(currentDesktopTocLevel);
  applyMobileTocLevel(currentMobileTocLevel);
  highlightTocLink('homeSectionRecent');

  const spyTargets = [];
  const secRecent = document.getElementById('homeSectionRecent');
  if (secRecent) spyTargets.push(secRecent);
  const lastCard = document.getElementById('welcomeLastReadCard');
  if (lastCard) spyTargets.push(lastCard);
  const secChapters = document.getElementById('homeSectionChapters');
  if (secChapters) spyTargets.push(secChapters);
  if (chapters && chapters.length > 0) {
    chapters.forEach((_, idx) => {
      const cCard = document.getElementById(`chapter-card-${idx}`);
      if (cCard) spyTargets.push(cCard);
    });
  }

  if (spyTargets.length > 0) {
    setupScrollSpy(spyTargets);
  } else if (scrollSpyObserver) {
    scrollSpyObserver.disconnect();
    scrollSpyObserver = null;
  }
}

export function buildDeskToc(hasResume, groups = []) {
  hideTocTooltip();
  if (!el.tocList || !el.mobileTocList) return;
  const t = window.t || ((k) => k);
  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';

  const desktopFrag = document.createDocumentFragment();
  const mobileFrag = document.createDocumentFragment();
  const spyTargets = [];

  const addEntry = (text, targetId, level = '1', iconName = '') => {
    const tag = level === '1' ? 'h2' : 'h3';
    const iconHtml = iconName ? `<span class="toc-icon" style="margin-right:6px;display:inline-flex;align-items:center;vertical-align:-1px;">${icon(iconName, { size: 12 })}</span>` : '';
    const scrollTarget = () => {
      const node = document.getElementById(targetId);
      if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const li = document.createElement('li');
    li.className = `toc-item ${tag}`;
    li.setAttribute('data-level', level);
    const a = document.createElement('a');
    a.className = 'toc-link';
    a.href = `#${targetId}`;
    a.dataset.fullTitle = text;
    a.innerHTML = `<span class="toc-link-text">${iconHtml}<span>${escapeHtml(text)}</span></span>`;
    a.addEventListener('click', (e) => { e.preventDefault(); scrollTarget(); });
    li.appendChild(a);
    desktopFrag.appendChild(li);

    const mLi = document.createElement('li');
    mLi.className = `mobile-toc-item ${tag}`;
    mLi.setAttribute('data-level', level);
    const mA = document.createElement('a');
    mA.className = 'mobile-toc-link';
    mA.href = `#${targetId}`;
    mA.innerHTML = `${iconHtml}<span>${escapeHtml(text)}</span>`;
    mA.addEventListener('click', (e) => { e.preventDefault(); closeModal(el.mobileTocModal); scrollTarget(); });
    mLi.appendChild(mA);
    mobileFrag.appendChild(mLi);

    const elTarget = document.getElementById(targetId);
    if (elTarget) spyTargets.push(elTarget);
  };

  if (hasResume) addEntry(t('dashboard.continueRead'), 'deskResumeCard', '1', 'play');
  addEntry(t('desk.freshTitle'), 'deskFreshSection', '1', 'clock');
  addEntry(t('desk.shelfTitle'), 'deskShelfSection', '1', 'book-open');
  groups.forEach((g, idx) => {
    if (g?.name) addEntry(g.name, `desk-group-${idx}`, '2', 'folder');
  });

  el.tocList.appendChild(desktopFrag);
  el.mobileTocList.appendChild(mobileFrag);
  if (spyTargets.length > 0) {
    setupScrollSpy(spyTargets);
  } else if (scrollSpyObserver) {
    scrollSpyObserver.disconnect();
    scrollSpyObserver = null;
  }
}

function setupScrollSpy(headings) {
  if (scrollSpyObserver) {
    scrollSpyObserver.disconnect();
  }

  const rootEl = el.contentArea || null;
  if (headings.length > 0 && (!rootEl || rootEl.scrollTop < 24) && headings[0].id) {
    highlightTocLink(headings[0].id);
  }

  scrollSpyObserver = new IntersectionObserver((entries) => {
    if (rootEl && rootEl.scrollTop < 24 && headings.length > 0 && headings[0].id) {
      highlightTocLink(headings[0].id);
      return;
    }
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const id = entry.target.id;
        highlightTocLink(id);
      }
    });
  }, { root: rootEl, rootMargin: '-8px 0px -72% 0px' });

  headings.forEach(h => scrollSpyObserver.observe(h));
}
