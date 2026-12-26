import { fetchReposList, fetchRepoTree } from './api.js';
import { checkAuth, handleLoginSubmit } from './auth.js';
import { renderWelcomeDashboard } from './dashboard.js';
import { isDirectoryFavorite, loadRecentCreated, renderFavorites, renderRecentReads, toggleDirFavorite } from './favorites.js';
import { icon, SVG_ICONS } from './icons.js';
import { isLocalFolderActive } from './local-dir-provider.js';
import { renderDocPagination } from './pagination.js';
import { scheduleDirectoryPrefetch } from './prefetch.js';
import { closeMobileSidebar, switchSidebarTab } from './preferences.js';
import { cacheDirectoryOffline } from './pwa-offline.js';
import { prefetchDocument, routeTo } from './reader.js';
import { getSpecialDocKind, parseRepoDisplay, sortTreeChildrenWithMetaFirst } from './repo-meta.js';
import { openShareModal } from './share-admin.js';
import { filterSharedTree } from './share-reader.js';
import { el, state } from './state.js';
import { escapeHtml, joinRoute, safeDecodeURIComponent } from './utils.js';
import { renderSidebarRepoDropdownList } from './workspace-switcher.js';

export { checkAuth, handleLoginSubmit };

let searchDebounceTimer = null;

const REPOS_CACHE_KEY = 'doc_lens_repos_cache_v1';

export async function loadRepos(prefetchedRepos = null) {
  try {
    try { sessionStorage.removeItem('doc_lens_repos_cache'); } catch (_) {}
    if (Array.isArray(prefetchedRepos)) {
      state.repos = prefetchedRepos;
      try { localStorage.setItem(REPOS_CACHE_KEY, JSON.stringify(state.repos)); } catch (_) {}
      populateRepoSelect();
      return;
    }
    if (!state.repos || state.repos.length === 0) {
      try {
        const parsed = JSON.parse(localStorage.getItem(REPOS_CACHE_KEY) || 'null');
        if (Array.isArray(parsed)) { state.repos = parsed; populateRepoSelect(); }
      } catch (_) {}
    }
    const reposData = await fetchReposList();
    if (!reposData) return;
    state.repos = reposData;
    try { localStorage.setItem(REPOS_CACHE_KEY, JSON.stringify(state.repos)); } catch (_) {}
    populateRepoSelect();
  } catch (e) {
    console.error('Failed to load repositories', e);
  }
}

function populateRepoSelect() {
  if (!state.repos) return;
  renderRepoDropdownMenu();
}

export function renderRepoDropdownMenu() {
  const menuList = document.getElementById('repoMenuList');
  if (!menuList) return;
  renderSidebarRepoDropdownList(menuList, {
    onSelectDesk: () => {
      closeRepoDropdown();
      routeTo('/', true);
    },
    onSelectRepo: (r) => {
      closeRepoDropdown();
      selectRepo(r.ID, false, { silentDashboard: true });
      routeTo(joinRoute(r.RoutePrefix, ''), true);
    }
  });
}

export function toggleRepoDropdown() {
  if (typeof document !== 'undefined' && document.body?.classList.contains('is-single-book')) {
    return;
  }
  const switcherBtn = document.getElementById('repoSwitcherBtn');
  const dropdownMenu = document.getElementById('repoDropdownMenu');
  if (!switcherBtn || !dropdownMenu) return;
  const isVisible = dropdownMenu.style.display !== 'none';
  dropdownMenu.style.display = isVisible ? 'none' : 'flex';
  switcherBtn.classList.toggle('active', !isVisible);
  switcherBtn.setAttribute('aria-expanded', !isVisible);
}

export function closeRepoDropdown() {
  const switcherBtn = document.getElementById('repoSwitcherBtn');
  const dropdownMenu = document.getElementById('repoDropdownMenu');
  if (switcherBtn) {
    switcherBtn.classList.remove('active');
    switcherBtn.setAttribute('aria-expanded', 'false');
  }
  if (dropdownMenu) dropdownMenu.style.display = 'none';
}

export function findRepoForRoute(urlPath) {
  if (!state.repos || state.repos.length === 0) return null;
  const cleanPath = '/' + String(urlPath || '').replace(/^\/+|\/+$/g, '');

  const sorted = [...state.repos].sort((a, b) => (b.RoutePrefix || '').length - (a.RoutePrefix || '').length);
  for (const r of sorted) {
    const prefix = '/' + (r.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
    if (prefix === '/') {
      if (cleanPath.startsWith('/')) return r;
      continue;
    }
    if (cleanPath === prefix || cleanPath.startsWith(prefix + '/')) {
      return r;
    }
  }
  return state.repos[0];
}

// =========================================================================
// 目录展开状态管理：默认纯净收拢缩进，阅读某篇文章时仅局部展开其祖先路径
// =========================================================================
export function getExpandedDirs(repoID) {
  // 目录树默认全部收拢折叠，杜绝旧历史缓存导致全盘铺开
  return new Set();
}

export function setDirExpanded(repoID, dirPath, expanded) {
  if (!repoID || !dirPath) return;
  if (!state.expandedDirs) state.expandedDirs = new Set();
  if (expanded) {
    state.expandedDirs.add(dirPath);
  } else {
    state.expandedDirs.delete(dirPath);
  }
}

function clearAllExpandedDirs(repoID) {
  state.expandedDirs = new Set();
}

export function restoreSidebarScroll(repoID) {
  if (!repoID) return;
  try {
    const saved = localStorage.getItem('doc_lens_sidebar_scroll_' + repoID);
    if (saved) {
      const scrollContainer = document.querySelector('.sidebar-scrollable-content');
      if (scrollContainer) {
        requestAnimationFrame(() => {
          scrollContainer.scrollTop = parseInt(saved, 10);
        });
      }
    }
  } catch (e) {}
}

export async function selectRepo(repoID, restoreLastActive = true, options = {}) {
  const repo = state.repos.find(r => r.ID === repoID);
  if (!repo) return;
  const switchedRepo = !state.currentRepo || state.currentRepo.ID !== repo.ID;
  state.currentRepo = repo;
  if (switchedRepo) {
    state.treeData = null;
  }
  // 切换知识库时，目录树重置为纯净收拢缩进状态
  state.expandedDirs = new Set();
  const titleEl = document.getElementById('currentRepoName');
  if (titleEl) titleEl.textContent = parseRepoDisplay(repo).shortName;
  renderRepoDropdownMenu();

  try {
    localStorage.setItem('doc_lens_last_repo', repoID);
  } catch (e) {}

  renderRecentReads();

  // 异步加载并渲染目录树
  loadTree(repoID);
  loadRecentCreated(repoID);

  if (restoreLastActive) {
    const lastDoc = localStorage.getItem('doc_lens_last_active_' + repoID);
    const cleanPrefix = '/' + (repo.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
    if (lastDoc && lastDoc !== '/' && lastDoc !== cleanPrefix) {
      const replaceHistory = Boolean(options && options.replaceHistory);
      await routeTo(lastDoc, !replaceHistory, { replaceState: replaceHistory });
      restoreSidebarScroll(repoID);
      return;
    }
  }

  if (!options?.silentDashboard && !state.isGlobalDesk && (!state.currentDoc || window.location.pathname === '/' || window.location.pathname === (repo.RoutePrefix || ''))) {
    renderWelcomeDashboard();
  }

  restoreSidebarScroll(repoID);
}

const TREE_STORAGE_PREFIX = 'doc_lens_tree_v3_';

export function getStoredTree(repoID) {
  if (isLocalFolderActive()) return null;
  try {
    const raw = sessionStorage.getItem(TREE_STORAGE_PREFIX + repoID);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data && parsed.ts) {
      return parsed;
    }
  } catch (e) {}
  return null;
}

const MAX_STORED_TREE_CHARS = 512 * 1024;

function saveStoredTree(repoID, data) {
  if (isLocalFolderActive()) return;
  try {
    const serialized = JSON.stringify({
      ts: Date.now(),
      data: data
    });
    // 跳过超大仓库树（如 3MB all-code）写入 sessionStorage，避免阻塞主线程并挤爆 5MB 配额
    if (serialized.length > MAX_STORED_TREE_CHARS) {
      sessionStorage.removeItem(TREE_STORAGE_PREFIX + repoID);
      return;
    }
    sessionStorage.setItem(TREE_STORAGE_PREFIX + repoID, serialized);
  } catch (e) {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(TREE_STORAGE_PREFIX) && k !== (TREE_STORAGE_PREFIX + repoID)) {
          sessionStorage.removeItem(k);
        }
      }
      const serialized = JSON.stringify({ ts: Date.now(), data: data });
      if (serialized.length <= MAX_STORED_TREE_CHARS) {
        sessionStorage.setItem(TREE_STORAGE_PREFIX + repoID, serialized);
      }
    } catch (err) {}
  }
}

export async function loadTree(repoID, forceRefresh = false) {
  state.expandedDirs = getExpandedDirs(repoID);
  if (!state.repoTreeCache) state.repoTreeCache = new Map();
  state.treeLoadSeq = (state.treeLoadSeq || 0) + 1;
  const loadSeq = state.treeLoadSeq;
  const isStale = () => loadSeq !== state.treeLoadSeq || (state.currentRepo && state.currentRepo.ID !== repoID);

  // 切换仓库或强制刷新时中止旧仓库在途请求，防止慢响应反向覆写新仓库目录树
  if (state.treeAbortController && (state.treeAbortRepoID !== repoID || forceRefresh)) {
    try { state.treeAbortController.abort(); } catch (_) {}
    state.treeAbortController = null;
    state.treeAbortRepoID = null;
  }

  const applyTreeData = (treeData) => {
    if (isStale()) return;
    state.treeData = treeData;
    state.repoTreeCache.set(repoID, treeData);
    if (el.searchInput && el.searchInput.value.trim()) {
      filterFileTree(el.searchInput.value);
    } else {
      renderFileTree(state.treeData, el.fileTree);
    }
    renderDocPagination();
    if (!state.currentDoc && !state.isGlobalDesk) {
      const curRepo = state.repos.find((r) => r.ID === repoID) || state.currentRepo;
      const prefix = '/' + (curRepo?.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
      const locPath = (typeof window !== 'undefined' && window.location?.pathname)
        ? safeDecodeURIComponent(window.location.pathname).replace(/\/+$/, '') || '/'
        : '/';
      if (locPath === '/' || locPath === prefix) {
        renderWelcomeDashboard();
      }
    }
  };

  // 1. 本地/内存层命中：0ms 瞬间秒出（优先即刻渲染缓存，绝不阻塞用户）
  let hasLocalRendered = false;
  if (!forceRefresh) {
    if (state.repoTreeCache.has(repoID)) {
      applyTreeData(state.repoTreeCache.get(repoID));
      hasLocalRendered = true;
    } else {
      const local = getStoredTree(repoID);
      if (local && local.data) {
        applyTreeData(local.data);
        hasLocalRendered = true;
      }
    }
  }

  // 若本地未命中且无缓存，展示轻量加载提示
  if (!hasLocalRendered) {
    el.fileTree.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:12px;">加载目录索引...</div>';
  }

  // 3. 网络请求（若已有本地渲染，则为后台静默 stale-while-revalidate，复用正在进行的同仓 in-flight Promise）
  if (!state.inFlightTrees) state.inFlightTrees = new Map();
  if (!forceRefresh && state.inFlightTrees.has(repoID)) {
    try {
      const freshTree = await state.inFlightTrees.get(repoID);
      if (freshTree && !isStale()) applyTreeData(freshTree);
    } catch (e) {}
    return;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  state.treeAbortController = controller;
  state.treeAbortRepoID = repoID;

  const treePromise = (async () => {
    const fetchOpts = controller ? { signal: controller.signal } : {};
    const res = await fetchRepoTree(repoID, forceRefresh, fetchOpts);
    if (res.status === 304 && hasLocalRendered) {
      const existing = state.repoTreeCache.get(repoID) || state.treeData;
      if (existing) saveStoredTree(repoID, existing);
      return existing;
    }
    if (!res.ok) throw new Error('Failed to load tree');
    const freshTree = res.data;
    saveStoredTree(repoID, freshTree);
    return freshTree;
  })().finally(() => {
    if (state.inFlightTrees.get(repoID) === treePromise) {
      state.inFlightTrees.delete(repoID);
    }
    if (state.treeAbortController === controller) {
      state.treeAbortController = null;
      state.treeAbortRepoID = null;
    }
  });

  state.inFlightTrees.set(repoID, treePromise);

  try {
    const freshTree = await treePromise;
    if (freshTree && !isStale()) applyTreeData(freshTree);
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    if (isStale()) return;
    if (!hasLocalRendered) {
      el.fileTree.innerHTML = `<div style="padding:16px;color:#ef4444;font-size:12px;">加载失败: ${escapeHtml(e.message)}</div>`;
    }
  }
}

function renderHighlightedText(text, query) {
  const raw = String(text == null ? '' : text);
  if (!query) return escapeHtml(raw);
  const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = regex.exec(raw)) !== null) {
    if (m.index > lastIdx) out += escapeHtml(raw.slice(lastIdx, m.index));
    out += `<mark>${escapeHtml(m[0])}</mark>`;
    lastIdx = m.index + m[0].length;
    if (m[0].length === 0) break;
  }
  if (lastIdx < raw.length) out += escapeHtml(raw.slice(lastIdx));
  return out;
}

function appendSortedTreeChildren(children, targetEl, routePrefix, forceExpand, highlightQuery) {
  const { ordered, specialCount, hasNormalAfter } = sortTreeChildrenWithMetaFirst(children);
  const frag = document.createDocumentFragment();
  ordered.forEach((child, idx) => {
    const elNode = createLazyTreeNodeElement(child, routePrefix, forceExpand, highlightQuery);
    if (hasNormalAfter && idx === specialCount - 1) {
      elNode.classList.add('tree-special-boundary');
    }
    frag.appendChild(elNode);
  });
  targetEl.appendChild(frag);
}

// 核心优化：按需惰性渲染（Lazy Mounting on Demand）
// 首屏仅创建直属第一级节点，展开目录时才动态挂载子级，使 DOM 节点从 14 万个暴降到 50 个！
export function renderFileTree(rootNode, container, forceExpand = false, highlightQuery = '') {
  container.innerHTML = '';
  if (!rootNode || !rootNode.children || rootNode.children.length === 0) {
    container.innerHTML = '<div class="section-empty-hint">暂无匹配文档</div>';
    return;
  }
  if (state.currentRepo && !state.expandedDirs) {
    state.expandedDirs = getExpandedDirs(state.currentRepo.ID);
  }
  appendSortedTreeChildren(rootNode.children, container, state.currentRepo.RoutePrefix, forceExpand, highlightQuery);

  if (state.currentPath && !highlightQuery) {
    expandPathToNode(state.currentPath);
  }
}

function createLazyTreeNodeElement(node, routePrefix, forceExpand = false, highlightQuery = '') {
  const wrapper = document.createElement('div');
  wrapper.className = 'tree-item-group';

  let iconSvg = SVG_ICONS.text;
  if (node.is_dir) {
    iconSvg = node.is_repo ? SVG_ICONS.repo : SVG_ICONS.folder;
  } else {
    if (['.md', '.markdown'].includes(node.ext)) iconSvg = SVG_ICONS.markdown;
    else if (node.ext === '.pdf') iconSvg = SVG_ICONS.pdf;
    else if (['.html', '.htm'].includes(node.ext)) iconSvg = SVG_ICONS.html;
    else if (['.py', '.sh', '.go', '.js', '.ts', '.yaml', '.yml', '.json'].includes(node.ext)) iconSvg = SVG_ICONS.code;
  }

  const fullRoute = joinRoute(routePrefix, node.path);

  let item;
  if (node.is_dir) {
    // 目录必须为 div，杜绝任何页面跳转与链接误触
    item = document.createElement('div');
    item.className = 'tree-item-row tree-dir-row';
    item.dataset.path = node.path;
    item.dataset.name = node.name || '';
    item.dataset.fullRoute = fullRoute;
    item.dataset.repoId = state.currentRepo ? state.currentRepo.ID : '';
    item.dataset.isRepo = node.is_repo ? 'true' : 'false';
    item.setAttribute('role', 'treeitem');
    item.setAttribute('tabindex', '0');

    const isDirFav = !node.is_repo && isDirectoryFavorite(node.path, fullRoute, state.currentRepo?.ID);
    const isExpanded = forceExpand || (!highlightQuery && state.expandedDirs && state.expandedDirs.has(node.path));
    item.setAttribute('aria-expanded', String(!!isExpanded));
    const canShareDir = !state.isShareMode && state.capabilities?.share !== false;
    const canOfflineDir = !state.isShareMode && !isLocalFolderActive() && typeof navigator !== 'undefined' && 'serviceWorker' in navigator;

    item.innerHTML = `
      <span class="tree-chevron ${isExpanded ? 'open' : ''}">${SVG_ICONS.chevronRight}</span>
      <span class="tree-item-icon">${isExpanded ? SVG_ICONS.folderOpen : iconSvg}</span>
      <span class="tree-item-label" data-full-title="${escapeHtml(node.name)}" data-tooltip-placement="right">${renderHighlightedText(node.name, highlightQuery)}</span>
      ${!node.is_repo ? `
      <div class="tree-dir-actions">
        ${canOfflineDir ? `
        <button type="button" class="tree-dir-action-btn tree-dir-offline-btn" title="${escapeHtml(window.t ? window.t('sidebar.cacheDirOfflineTitle') : '离线缓存此目录下全部文档')}" data-path="${escapeHtml(node.path)}" aria-label="${escapeHtml(window.t ? window.t('sidebar.cacheDirOfflineAria') : '离线缓存目录')}">
          ${icon('download', { size: 13, strokeWidth: 2.1 })}
        </button>` : ''}
        ${canShareDir ? `
        <button type="button" class="tree-dir-action-btn tree-dir-share-btn" title="${escapeHtml(window.t ? window.t('sidebar.shareDirTitle') : '分享此专栏/目录')}" data-path="${escapeHtml(node.path)}" aria-label="${escapeHtml(window.t ? window.t('sidebar.shareDirAria') : '分享目录')}">
          ${SVG_ICONS.share}
        </button>` : ''}
        <button type="button" class="tree-dir-action-btn tree-dir-star-btn ${isDirFav ? 'active' : ''}" title="${escapeHtml(isDirFav ? (window.t ? window.t('sidebar.unstarDirTitle') : '取消目录书签') : (window.t ? window.t('sidebar.starDirTitle') : '设为目录书签'))}" data-path="${escapeHtml(node.path)}" aria-label="${escapeHtml(window.t ? window.t('sidebar.starDirAria') : '收藏目录')}">
          ${isDirFav ? SVG_ICONS.starFilled : SVG_ICONS.star}
        </button>
      </div>
      ` : ''}
    `;

    wrapper.appendChild(item);

    if (!node.is_repo) {
      const offlineBtn = item.querySelector('.tree-dir-offline-btn');
      if (offlineBtn) {
        offlineBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          cacheDirectoryOffline(node, routePrefix);
        });
      }
      const starBtn = item.querySelector('.tree-dir-star-btn');
      if (starBtn) {
        starBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleDirFavorite(node, routePrefix);
        });
      }
      const shareBtn = item.querySelector('.tree-dir-share-btn');
      if (shareBtn) {
        shareBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openShareModal({
            is_dir: true,
            type: 'folder',
            path: node.path,
            rel_path: node.path,
            name: node.name,
            title: node.name,
            repo_id: state.currentRepo?.ID
          });
        });
      }
    }

    const childrenContainer = document.createElement('div');
    childrenContainer.className = 'tree-children-container';
    childrenContainer.style.display = isExpanded ? 'block' : 'none';
    childrenContainer.dataset.rendered = isExpanded ? 'true' : 'false';
    wrapper.appendChild(childrenContainer);

    const hasChildren = node.children && node.children.length > 0;

    if (isExpanded && hasChildren) {
      appendSortedTreeChildren(node.children, childrenContainer, routePrefix, forceExpand, highlightQuery);
    }

    const toggleDir = () => {
      if (!hasChildren) {
        childrenContainer.innerHTML = '<div style="padding:4px 10px;font-size:11px;color:var(--text-muted);">(空目录)</div>';
        const nextOpen = childrenContainer.style.display === 'none';
        childrenContainer.style.display = nextOpen ? 'block' : 'none';
        item.setAttribute('aria-expanded', String(nextOpen));
        const chevron = item.querySelector('.tree-chevron');
        if (chevron) chevron.classList.toggle('open', nextOpen);
        return;
      }

      const isCurrentlyOpen = childrenContainer.style.display !== 'none';
      if (!isCurrentlyOpen && childrenContainer.dataset.rendered !== 'true') {
        appendSortedTreeChildren(node.children, childrenContainer, routePrefix, false, '');
        childrenContainer.dataset.rendered = 'true';
      }

      const willOpen = !isCurrentlyOpen;
      childrenContainer.style.display = willOpen ? 'block' : 'none';
      item.setAttribute('aria-expanded', String(willOpen));
      const chevron = item.querySelector('.tree-chevron');
      if (chevron) chevron.classList.toggle('open', willOpen);
      const iconSpan = item.querySelector('.tree-item-icon');
      if (iconSpan) {
        iconSpan.innerHTML = willOpen ? SVG_ICONS.folderOpen : (node.is_repo ? SVG_ICONS.repo : SVG_ICONS.folder);
      }

      if (state.currentRepo && node.path) {
        setDirExpanded(state.currentRepo.ID, node.path, willOpen);
      }

      if (willOpen && !node.is_repo && !state.isShareMode) {
        scheduleDirectoryPrefetch(node, routePrefix, { delayMs: 350 });
      }
    };

    item.addEventListener('click', (e) => {
      if (e.target.closest('.tree-dir-star-btn') || e.target.closest('.tree-dir-share-btn') || e.target.closest('.tree-dir-offline-btn')) return;
      e.preventDefault();
      e.stopPropagation();
      toggleDir();
    });
    item.addEventListener('keydown', (e) => {
      if (e.target !== item) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleDir();
      }
    });
  } else {
    // 文件节点：普通 Markdown 省去图标拓宽标题；README / AGENTS(CLAUDE) 独享置顶图标与微标
    item = document.createElement('a');
    const isMdFile = ['.md', '.markdown'].includes(node.ext);
    const specialKind = getSpecialDocKind(node.name);
    const specialCls = specialKind ? ` is-special-doc is-special-${specialKind}` : '';
    item.className = `tree-item-row tree-file-row${isMdFile ? ' is-md-file' : ''}${specialCls}`;
    item.dataset.path = node.path;
    item.dataset.name = node.name || '';
    item.dataset.fullRoute = fullRoute;
    item.dataset.repoId = state.currentRepo ? state.currentRepo.ID : '';
    item.href = fullRoute;
    item.setAttribute('role', 'treeitem');

    const t = window.t || ((k) => k);
    let leadingIconHtml = isMdFile ? '' : `<span class="tree-item-icon">${iconSvg}</span>`;
    let specialBadgeHtml = '';
    if (specialKind === 'readme') {
      leadingIconHtml = `<span class="tree-item-icon tree-special-icon">${icon('book-open', { size: 13.5, strokeWidth: 2 })}</span>`;
      specialBadgeHtml = `<span class="tree-special-badge is-readme">${escapeHtml(t('metaDocs.readmeBadge'))}</span>`;
    } else if (specialKind === 'agents') {
      leadingIconHtml = `<span class="tree-item-icon tree-special-icon">${icon('bot', { size: 13.5, strokeWidth: 2 })}</span>`;
      specialBadgeHtml = `<span class="tree-special-badge is-agents">${escapeHtml(t('metaDocs.agentsBadge'))}</span>`;
    }

    item.innerHTML = `
      ${leadingIconHtml}
      <span class="tree-item-label" data-full-title="${escapeHtml(node.name)}" data-tooltip-placement="right">${renderHighlightedText(node.name, highlightQuery)}</span>
      ${specialBadgeHtml}
    `;

    wrapper.appendChild(item);

    item.addEventListener('pointerenter', () => {
      prefetchDocument(fullRoute);
    }, { once: true });

    item.addEventListener('click', (e) => {
      e.preventDefault();
      routeTo(fullRoute, true);
      closeMobileSidebar();
    });
  }

  return wrapper;
}

// 递归展开到指定路径的目标节点并高亮
export function expandPathToNode(urlPath) {
  if (!state.currentRepo) return;
  document.querySelectorAll('.tree-item-row.active').forEach(r => r.classList.remove('active'));

  const decoded = safeDecodeURIComponent(urlPath).replace(/\/+$/, '');
  const cleanPrefix = '/' + (state.currentRepo.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
  let relPath = decoded.replace(/^\/+/, '');
  if (cleanPrefix !== '/' && (decoded === cleanPrefix || decoded.startsWith(cleanPrefix + '/'))) {
    relPath = decoded.substring(cleanPrefix.length).replace(/^\/+/, '');
  }

  const segments = relPath.split('/').filter(Boolean);

  for (let i = 0; i < segments.length; i++) {
    const segPath = segments.slice(0, i + 1).join('/');
    let row = el.fileTree.querySelector(`.tree-item-row[data-path="${CSS.escape(segPath)}"]`);
    if (!row && i === segments.length - 1 && !/\.[a-z0-9]+$/i.test(segPath)) {
      row = el.fileTree.querySelector(`.tree-item-row[data-path="${CSS.escape(segPath + '.md')}"]`);
    }
    if (row) {
      const group = row.closest('.tree-item-group');
      const chCont = group ? group.querySelector('.tree-children-container') : null;

      if (i === segments.length - 1) {
        row.classList.add('active');
        try {
          const scrollContainer = row.closest('.sidebar-scrollable-content');
          if (scrollContainer) {
            const rowTop = row.offsetTop;
            const containerHeight = scrollContainer.clientHeight;
            scrollContainer.scrollTo({ top: Math.max(0, rowTop - containerHeight / 2), behavior: 'smooth' });
          }
        } catch (e) {}

        // 如果目标本身就是目录，确保展开显示内部文件并记住展开态
        if (chCont) {
          if (chCont.style.display === 'none') {
            if (chCont.dataset.rendered !== 'true') {
              row.click(); // 触发点击挂载并展开
            } else {
              chCont.style.display = 'block';
              const ch = row.querySelector('.tree-chevron');
              if (ch) ch.classList.add('open');
              const ic = row.querySelector('.tree-item-icon');
              if (ic) ic.innerHTML = SVG_ICONS.folderOpen;
            }
          }
          if (state.currentRepo) setDirExpanded(state.currentRepo.ID, segPath, true);
        }
      } else {
        // 如果是中间目录，触发展开并记录展开态
        if (group && chCont) {
          if (chCont.dataset.rendered !== 'true') {
            row.click(); // 触发点击挂载
          } else {
            chCont.style.display = 'block';
            const ch = row.querySelector('.tree-chevron');
            if (ch) ch.classList.add('open');
            const ic = row.querySelector('.tree-item-icon');
            if (ic) ic.innerHTML = SVG_ICONS.folderOpen;
          }
          if (state.currentRepo) setDirExpanded(state.currentRepo.ID, segPath, true);
        }
      }
    }
  }
}

export function collapseAllTreeNodes() {
  document.querySelectorAll('.tree-children-container').forEach(c => {
    c.style.display = 'none';
  });
  document.querySelectorAll('.tree-chevron').forEach(ch => {
    ch.classList.remove('open');
  });
  document.querySelectorAll('.tree-dir-row').forEach(row => {
    const iconSpan = row.querySelector('.tree-item-icon');
    if (iconSpan) {
      const isRepo = row.dataset.isRepo === 'true';
      iconSpan.innerHTML = isRepo ? SVG_ICONS.repo : SVG_ICONS.folder;
    }
  });
  if (state.currentRepo) {
    clearAllExpandedDirs(state.currentRepo.ID);
  }
}

export function onSearchInput(e) {
  const q = e.target.value.trim();
  if (el.clearSearchBtn) el.clearSearchBtn.style.display = q ? 'flex' : 'none';
  if (state.isShareMode) {
    filterSharedTree(q);
    return;
  }
  if (q && state.activeSidebarTab !== 'tree') {
    switchSidebarTab('tree');
  }

  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    filterFileTree(q);
  }, 120);
}

export function clearSearch() {
  clearTimeout(searchDebounceTimer);
  el.searchInput.value = '';
  if (el.clearSearchBtn) el.clearSearchBtn.style.display = 'none';
  if (state.isShareMode) {
    filterSharedTree('');
    return;
  }
  filterFileTree('');
}

// 内存树高性能过滤：跨越全部节点秒级检索
export function filterFileTree(query = (el.searchInput ? el.searchInput.value : '')) {
  if (!state.treeData) return;
  const q = (query || '').toLowerCase().trim();
  if (!q) {
    renderFileTree(state.treeData, el.fileTree, false, '');
    return;
  }

  function searchSubtree(node) {
    if (!node) return null;

    const nameMatches = (node.name || '').toLowerCase().includes(q);
    const pathMatches = (node.path || '').toLowerCase().includes(q);

    if (!node.is_dir) {
      return (nameMatches || pathMatches) ? { ...node } : null;
    }

    const matchedChildren = [];
    if (node.children) {
      for (const child of node.children) {
        const matchedChild = searchSubtree(child);
        if (matchedChild) matchedChildren.push(matchedChild);
      }
    }

    if (nameMatches || pathMatches) {
      return {
        ...node,
        children: matchedChildren.length > 0 ? matchedChildren : (node.children || [])
      };
    }
    if (matchedChildren.length > 0) {
      return {
        ...node,
        children: matchedChildren
      };
    }
    return null;
  }

  const filtered = searchSubtree(state.treeData);
  if (!filtered || !filtered.children || filtered.children.length === 0) {
    el.fileTree.innerHTML = `<div class="section-empty-hint">${window.t ? window.t('sidebar.treeNoMatch') : `未找到匹配文档 "${escapeHtml(q)}"`}</div>`;
  } else {
    renderFileTree(filtered, el.fileTree, true, q);
  }
}

// 提取当前知识库中按修改/生成时间倒序排列的最新文档
export function extractRecentDocsFromTree(treeData, cleanPrefix, limit = 8) {
  if (!treeData) return [];
  const allDocs = [];

  function walk(node) {
    if (!node) return;
    if (!node.is_dir) {
      const ext = (node.name.split('.').pop() || '').toLowerCase();
      if (['md', 'markdown', 'mdown'].includes(ext)) {
        const rawName = node.name;
        const cleanName = rawName.replace(/\.(md|markdown|mdown)$/i, '');
        const dirPath = node.path ? node.path.split('/').slice(0, -1).join('/') || '/' : '/';
        allDocs.push({
          name: cleanName,
          rawName: rawName,
          path: node.path,
          fullRoute: joinRoute(cleanPrefix, node.path),
          modTime: node.mod_time || 0,
          dirPath: dirPath
        });
      }
      return;
    }
    if (node.children) {
      for (const child of node.children) {
        walk(child);
      }
    }
  }

  walk(treeData);
  allDocs.sort((a, b) => (b.modTime || 0) - (a.modTime || 0));
  return allDocs.slice(0, limit);
}
