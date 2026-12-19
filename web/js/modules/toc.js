import { renderWelcomeDashboard } from './dashboard.js';
import { scrollToAnchor } from './markdown.js';
import { closeModal } from './preferences.js';
import { openSharesHub } from './share-hub.js';
import { el, state } from './state.js';
import { selectRepo } from './tree.js';
import { escapeHtml } from './utils.js';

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

let currentDesktopTocLevel = safeReadTocLevel('doc_lens_toc_level_desktop', '2');

let currentMobileTocLevel = safeReadTocLevel('doc_lens_toc_level_mobile', '1');

export function initTocLevelControl() {
  if (el.tocLevelCtrl) {
    el.tocLevelCtrl.addEventListener('click', (e) => {
      const btn = e.target.closest('.toc-level-btn');
      if (!btn) return;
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
    defaultWidth: 280,
    resizingBodyClass: 'is-resizing-toc',
    direction: -1,
    onToggleCollapse: toggleDesktopToc
  });
}

export function toggleDesktopToc(forceCollapse) {
  togglePanelCollapse(el.tocSidebar, 'toc-collapsed', 'doc_lens_toc_collapsed', forceCollapse);
}

export function initDesktopSidebar() {
  initResizablePanel({
    panel: el.sidebar,
    resizer: el.sidebarResizer,
    cssVar: '--sidebar-width',
    widthKey: 'doc_lens_sidebar_width',
    collapsedKey: 'doc_lens_sidebar_collapsed',
    defaultWidth: 290,
    resizingBodyClass: 'is-resizing-sidebar',
    direction: 1,
    onToggleCollapse: toggleDesktopSidebar
  });
}

export function toggleDesktopSidebar(forceCollapse) {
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
  if (activeLink) activeLink.classList.add('active');
}

function highlightTocLink(activeId) {
  if (!activeId) return;
  highlightTocInContainer(el.tocList, '.toc-item', '.toc-link', activeId);
  highlightTocInContainer(el.mobileTocList, '.mobile-toc-item', '.mobile-toc-link', activeId);
}

export function generateTOC() {
  let headings = Array.from(el.articleBody.querySelectorAll('h2, h3, h4'));
  if (headings.length === 0) {
    headings = Array.from(el.articleBody.querySelectorAll('h1'));
  }

  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';

  if (headings.length === 0) {
    if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
    if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
    el.tocList.innerHTML = '<li class="toc-item" style="color:var(--text-muted);font-size:12px;padding:8px 4px;">本文无层级章节标题</li>';
    el.mobileTocList.innerHTML = '<li class="toc-item" style="color:var(--text-muted);font-size:14px;padding:12px;">本文无章节标题</li>';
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

  headings.forEach((h, idx) => {
    const id = 'heading-' + idx;
    h.id = id;
    const tag = h.tagName.toLowerCase();
    const text = h.textContent.trim();

    // 计算相对层级 (1 = 最高大章节, 2 = 二级章节, 3 = 更深层级)
    const tagIdx = uniqueTags.indexOf(tag);
    const level = tagIdx === 0 ? '1' : (tagIdx === 1 ? '2' : '3');

    const li = document.createElement('li');
    li.className = `toc-item ${tag}`;
    li.setAttribute('data-level', level);

    const a = document.createElement('a');
    a.className = 'toc-link';
    a.href = '#' + id;
    a.textContent = text;
    a.title = text;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      h.scrollIntoView({ behavior: 'smooth' });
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
      h.scrollIntoView({ behavior: 'smooth' });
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
// 主页模式专属“本页导航”体系 (第一部分：最近阅读，第二部分：章节导航，第三部分：快速切换知识库空间树)
// ==========================================================================
export function buildHomeToc(lastRead, recentDocs, chapters, currentRepo, repos) {
  if (!el.tocList || !el.mobileTocList) return;

  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';

  // 主页具有多级大纲（1级主模块，2级子章节与空间树分支），开启快速层级收缩控制器
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'inline-flex';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'inline-flex';

  const desktopFrag = document.createDocumentFragment();
  const mobileFrag = document.createDocumentFragment();

  function createHomeTocNode(text, href, level, iconSvg, onClick) {
    const tag = level === '1' ? 'h2' : 'h3';

    // 1. 桌面端导航节点
    const li = document.createElement('li');
    li.className = `toc-item ${tag}`;
    li.setAttribute('data-level', level);

    const a = document.createElement('a');
    a.className = 'toc-link';
    a.href = href;
    a.title = text;
    a.innerHTML = `${iconSvg ? `<span class="toc-icon" style="margin-right:6px;display:inline-flex;align-items:center;vertical-align:-1px;">${iconSvg}</span>` : ''}<span>${escapeHtml(text)}</span>`;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (onClick) {
        onClick();
      } else {
        scrollToAnchor(href);
      }
    });
    li.appendChild(a);
    desktopFrag.appendChild(li);

    // 2. 移动端抽屉导航节点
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
      if (onClick) {
        onClick();
      } else {
        scrollToAnchor(href);
      }
    });
    mLi.appendChild(mA);
    mobileFrag.appendChild(mLi);
  }

  // ====== 第一部分：最近阅读与动态 ======
  createHomeTocNode(
    '最近阅读与动态',
    '#homeSectionRecent',
    '1',
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>'
  );
  if (lastRead) {
    createHomeTocNode(
      `上次读到: ${lastRead.name}`,
      '#welcomeLastReadCard',
      '2',
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>',
      () => {
        const card = document.getElementById('welcomeLastReadCard');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    );
  }
  createHomeTocNode(
    `最新更新 (${recentDocs ? recentDocs.length : 0} 篇)`,
    '#homeSectionRecent',
    '2',
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>',
    () => {
      const sec = document.getElementById('homeSectionRecent');
      if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  );

  // ====== 第二部分：对外公开分享管理中心 ======
  createHomeTocNode(
    '公开分享管理',
    '#homeSectionShares',
    '1',
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>',
    () => {
      openSharesHub();
    }
  );

  // ====== 第三部分：知识库章节导航 ======
  createHomeTocNode(
    '知识库章节导航',
    '#homeSectionChapters',
    '1',
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path></svg>'
  );
  if (chapters && chapters.length > 0) {
    chapters.forEach((ch, idx) => {
      createHomeTocNode(
        `${ch.name} (${ch.docs.length}篇)`,
        `#chapter-card-${idx}`,
        '2',
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>',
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

  // ====== 第三部分：快速切换知识库 (空间树体系) ======
  createHomeTocNode(
    '快速切换知识库 (空间树)',
    '#homeSectionRepos',
    '1',
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>'
  );
  if (repos && repos.length > 0) {
    repos.forEach(r => {
      const isCurrent = currentRepo && r.ID === currentRepo.ID;
      const label = isCurrent ? `${r.Name} (当前空间)` : r.Name;
      createHomeTocNode(
        label,
        '#homeSectionRepos',
        '2',
        isCurrent
          ? '<span style="color:#10b981;font-size:11px;">●</span>'
          : '<span style="color:var(--text-muted);font-size:11px;">○</span>',
        async () => {
          if (isCurrent) {
            const sec = document.getElementById('homeSectionRepos');
            if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else {
            await selectRepo(r.ID, false);
            state.currentDoc = null;
            state.currentPath = r.RoutePrefix || '/';
            try { window.history.pushState(null, '', r.RoutePrefix || '/'); } catch (_) {}
            renderWelcomeDashboard();
            if (el.contentArea) el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
          }
        }
      );
    });
  }

  el.tocList.appendChild(desktopFrag);
  el.mobileTocList.appendChild(mobileFrag);

  // 应用层级：电脑端默认 2 级，手机端默认 1 级
  applyDesktopTocLevel(currentDesktopTocLevel);
  applyMobileTocLevel(currentMobileTocLevel);

  // 默认高亮首项
  highlightTocLink('homeSectionRecent');

  // 关联 ScrollSpy 导轨跟踪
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
  const secRepos = document.getElementById('homeSectionRepos');
  if (secRepos) spyTargets.push(secRepos);

  if (spyTargets.length > 0) {
    setupScrollSpy(spyTargets);
  }
}

function setupScrollSpy(headings) {
  if (scrollSpyObserver) {
    scrollSpyObserver.disconnect();
  }

  scrollSpyObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const id = entry.target.id;
        highlightTocLink(id);
      }
    });
  }, { rootMargin: '0px 0px -70% 0px' });

  headings.forEach(h => scrollSpyObserver.observe(h));
}
