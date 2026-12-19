import { renderWelcomeDashboard } from './dashboard.js';
import { getFavorites, isDirectoryFavorite, loadRecentCreated, renderRecentReads, toggleDirFavorite } from './favorites.js';
import { SVG_ICONS } from './icons.js';
import { loadListenQueue } from './listen-queue.js';
import { renderDocPagination } from './pagination.js';
import { scheduleDirectoryPrefetch } from './prefetch.js';
import { closeMobileSidebar, closeModal, openModal, switchSidebarTab } from './preferences.js';
import { cacheDirectoryOffline } from './pwa-offline.js';
import { clearPwaPrivateCache } from './pwa.js';
import { prefetchDocument, routeTo } from './reader.js';
import { configureShareChannels, openShareModal } from './share-admin.js';
import { filterSharedTree } from './share-reader.js';
import { el, state } from './state.js';
import { escapeHtml, safeDecodeURIComponent } from './utils.js';

let searchDebounceTimer = null;

export async function checkAuth() {
  try {
    const res = await fetch('/api/auth/me');
    const data = await res.json();
    state.authenticated = !!data.authenticated;
    if (typeof data.tts_enabled === 'boolean') {
      state.ttsEnabled = data.tts_enabled;
    }
    configureShareChannels(data.share_channels);
    if (!state.authenticated) {
      clearPwaPrivateCache();
      openModal(el.loginModal);
      el.loginPass.focus();
    } else {
      closeModal(el.loginModal);
    }
  } catch (e) {
    openModal(el.loginModal);
  }
}

export async function handleLoginSubmit(e) {
  e.preventDefault();
  if (el.loginError) el.loginError.textContent = '';
  const pass = el.loginPass ? el.loginPass.value.trim() : '';
  if (!pass) return;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pass })
    });
    const data = await res.json();
    if (!res.ok) {
      if (el.loginError) el.loginError.textContent = data.error || '密码授权失败';
      return;
    }
    state.authenticated = true;
    if (typeof data.tts_enabled === 'boolean') {
      state.ttsEnabled = data.tts_enabled;
    }
    configureShareChannels(data.share_channels);
    closeModal(el.loginModal);
    if (el.loginPass) el.loginPass.value = '';
    await loadListenQueue();
    await loadRepos();

    const curPath = window.location.pathname;
    if (curPath && curPath !== '/') {
      await routeTo(curPath, false);
    } else if (state.repos.length > 0) {
      await selectRepo(state.repos[0].ID);
      renderWelcomeDashboard();
    }
  } catch (err) {
    if (el.loginError) el.loginError.textContent = '网络通信失败，请检查服务状态';
  }
}

export async function loadRepos() {
  try {
    if (!state.repos || state.repos.length === 0) {
      try {
        const cached = sessionStorage.getItem('doc_lens_repos_cache');
        if (cached) {
          state.repos = JSON.parse(cached);
          populateRepoSelect();
        }
      } catch (e) {}
    }

    const res = await fetch('/api/repos');
    if (!res.ok) return;
    state.repos = await res.json();
    try {
      sessionStorage.setItem('doc_lens_repos_cache', JSON.stringify(state.repos));
    } catch (e) {}
    populateRepoSelect();
  } catch (e) {
    console.error('Failed to load repositories', e);
  }
}

function populateRepoSelect() {
  if (!state.repos) return;
  if (el.repoSelect) el.repoSelect.innerHTML = '';

  state.repos.forEach(r => {
    if (el.repoSelect) {
      const opt = document.createElement('option');
      opt.value = r.ID;
      opt.textContent = `${r.Name} (${r.RoutePrefix})`;
      el.repoSelect.appendChild(opt);
    }
  });

  renderRepoDropdownMenu();
}

export function renderRepoDropdownMenu() {
  const menuList = document.getElementById('repoMenuList');
  if (!menuList) return;
  menuList.innerHTML = '';
  state.repos.forEach(r => {
    const isCur = state.currentRepo && state.currentRepo.ID === r.ID;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `repo-menu-item ${isCur ? 'active' : ''}`;
    btn.innerHTML = `
      <div class="repo-item-main">
        <span class="repo-item-icon">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>
        </span>
        <span class="repo-item-name">${escapeHtml(r.Name)}</span>
        <span class="repo-item-prefix">${escapeHtml(r.RoutePrefix || '')}</span>
      </div>
      ${isCur ? '<span class="repo-item-check">✓</span>' : ''}
    `;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeRepoDropdown();
      if (!state.currentRepo || state.currentRepo.ID !== r.ID) {
        selectRepo(r.ID, false);
        routeTo('/' + (r.RoutePrefix || '').replace(/^\/+|\/+$/g, ''), true);
      }
    });
    menuList.appendChild(btn);
  });
}

export function toggleRepoDropdown() {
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
  if (switcherBtn) switcherBtn.classList.remove('active');
  if (dropdownMenu) dropdownMenu.style.display = 'none';
}

export function findRepoForRoute(urlPath) {
  if (!state.repos || state.repos.length === 0) return null;
  const cleanPath = '/' + urlPath.replace(/^\/+|\/+$/g, '');

  const sorted = [...state.repos].sort((a, b) => (b.RoutePrefix || '').length - (a.RoutePrefix || '').length);
  for (const r of sorted) {
    const prefix = '/' + (r.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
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

function saveExpandedDirs(repoID, set) {
  // 不再向持久存储膨胀式累计所有历史目录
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

export async function selectRepo(repoID, restoreLastActive = true) {
  const repo = state.repos.find(r => r.ID === repoID);
  if (!repo) return;
  state.currentRepo = repo;
  // 切换知识库时，目录树重置为纯净收拢缩进状态
  state.expandedDirs = new Set();
  if (el.repoSelect) el.repoSelect.value = repoID;
  const titleEl = document.getElementById('currentRepoName');
  if (titleEl) titleEl.textContent = repo.Name;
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
      await routeTo(lastDoc, true);
      restoreSidebarScroll(repoID);
      return;
    }
  }

  if (!state.currentDoc || window.location.pathname === '/' || window.location.pathname === (repo.RoutePrefix || '')) {
    renderWelcomeDashboard();
  }

  restoreSidebarScroll(repoID);
}

const TREE_STORAGE_PREFIX = 'doc_lens_tree_v3_';

export function getStoredTree(repoID) {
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
    if (state.filterFavoritesOnly || (el.searchInput && el.searchInput.value.trim())) {
      filterFileTree(el.searchInput ? el.searchInput.value : '');
    } else {
      renderFileTree(state.treeData, el.fileTree);
      updateTreeFileStats(state.treeData);
    }
    renderDocPagination();
    if (!state.currentDoc) {
      renderWelcomeDashboard();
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
    const res = await fetch(`/api/tree?repo=${encodeURIComponent(repoID)}&refresh=${forceRefresh}`, fetchOpts);
    if (res.status === 304 && hasLocalRendered) {
      const existing = state.repoTreeCache.get(repoID) || state.treeData;
      if (existing) saveStoredTree(repoID, existing);
      return existing;
    }
    if (!res.ok) throw new Error('Failed to load tree');
    const freshTree = await res.json();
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

function updateTreeFileStats(rootNode) {
  // 性能优化：按用户反馈移除无意义的递归文件计数，消除数千节点 CPU 遍历开销
}

function renderHighlightedText(text, query) {
  if (!query) return escapeHtml(text);
  const escapedText = escapeHtml(text);
  const escapedQuery = escapeHtml(query);
  const regex = new RegExp(`(${escapedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return escapedText.replace(regex, '<mark>$1</mark>');
}

// 核心优化：按需惰性渲染（Lazy Mounting on Demand）
// 首屏仅创建直属第一级节点，展开目录时才动态挂载子级，使 DOM 节点从 14 万个暴降到 50 个！
function renderFileTree(rootNode, container, forceExpand = false, highlightQuery = '') {
  container.innerHTML = '';
  if (!rootNode || !rootNode.children || rootNode.children.length === 0) {
    container.innerHTML = '<div class="section-empty-hint">暂无匹配文档</div>';
    return;
  }
  if (state.currentRepo && !state.expandedDirs) {
    state.expandedDirs = getExpandedDirs(state.currentRepo.ID);
  }
  const fragment = document.createDocumentFragment();
  rootNode.children.forEach(child => {
    fragment.appendChild(createLazyTreeNodeElement(child, state.currentRepo.RoutePrefix, forceExpand, highlightQuery));
  });
  container.appendChild(fragment);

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
    else if (['.html', '.htm'].includes(node.ext)) iconSvg = SVG_ICONS.html;
    else if (['.py', '.sh', '.go', '.js', '.ts', '.yaml', '.yml', '.json'].includes(node.ext)) iconSvg = SVG_ICONS.code;
  }

  const cleanPrefix = (routePrefix || '').replace(/\/+$/, '');
  const cleanPath = (node.path || '').replace(/^\/+/, '');
  const fullRoute = `${cleanPrefix}/${cleanPath}`;

  let item;
  if (node.is_dir) {
    // 目录必须为 div，杜绝任何页面跳转与链接误触
    item = document.createElement('div');
    item.className = 'tree-item-row tree-dir-row';
    item.dataset.path = node.path;
    item.dataset.isRepo = node.is_repo ? 'true' : 'false';
    item.setAttribute('role', 'treeitem');
    item.setAttribute('tabindex', '0');

    const isDirFav = !node.is_repo && isDirectoryFavorite(node.path, fullRoute, state.currentRepo?.ID);
    const isExpanded = forceExpand || (!highlightQuery && state.expandedDirs && state.expandedDirs.has(node.path));

    item.innerHTML = `
      <span class="tree-chevron ${isExpanded ? 'open' : ''}">${SVG_ICONS.chevronRight}</span>
      <span class="tree-item-icon">${isExpanded ? SVG_ICONS.folderOpen : iconSvg}</span>
      <span class="tree-item-label" title="${escapeHtml(node.name)}">${renderHighlightedText(node.name, highlightQuery)}</span>
      ${!node.is_repo ? `
      <div class="tree-dir-actions">
        <button type="button" class="tree-dir-action-btn tree-dir-offline-btn" title="${window.t ? window.t('sidebar.cacheDirOfflineTitle') : '离线缓存此目录下全部文档'}" data-path="${escapeHtml(node.path)}" aria-label="${window.t ? window.t('sidebar.cacheDirOfflineAria') : '离线缓存目录'}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
        </button>
        <button type="button" class="tree-dir-action-btn tree-dir-share-btn" title="${window.t ? window.t('sidebar.shareDirTitle') : '分享此专栏/目录'}" data-path="${escapeHtml(node.path)}" aria-label="${window.t ? window.t('sidebar.shareDirAria') : '分享目录'}">
          ${SVG_ICONS.share}
        </button>
        <button type="button" class="tree-dir-action-btn tree-dir-star-btn ${isDirFav ? 'active' : ''}" title="${isDirFav ? (window.t ? window.t('sidebar.unstarDirTitle') : '取消目录书签') : (window.t ? window.t('sidebar.starDirTitle') : '设为目录书签')}" data-path="${escapeHtml(node.path)}" aria-label="${window.t ? window.t('sidebar.starDirAria') : '收藏目录'}">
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
      const frag = document.createDocumentFragment();
      node.children.forEach(c => {
        frag.appendChild(createLazyTreeNodeElement(c, routePrefix, forceExpand, highlightQuery));
      });
      childrenContainer.appendChild(frag);
    }

    item.addEventListener('click', (e) => {
      if (e.target.closest('.tree-dir-star-btn') || e.target.closest('.tree-dir-share-btn') || e.target.closest('.tree-dir-offline-btn')) return;
      e.preventDefault();
      e.stopPropagation();

      if (state.currentRepo && node.path) {
        try {
          localStorage.setItem('doc_lens_last_dir_' + state.currentRepo.ID, node.path);
        } catch (err) {}
      }

      if (!hasChildren) {
        childrenContainer.innerHTML = '<div style="padding:4px 10px;font-size:11px;color:var(--text-muted);">(空目录)</div>';
        childrenContainer.style.display = childrenContainer.style.display === 'none' ? 'block' : 'none';
        const chevron = item.querySelector('.tree-chevron');
        if (chevron) chevron.classList.toggle('open', childrenContainer.style.display !== 'none');
        return;
      }

      const isCurrentlyOpen = childrenContainer.style.display !== 'none';
      if (!isCurrentlyOpen && childrenContainer.dataset.rendered !== 'true') {
        // 首次展开时动态挂载子级 DOM，耗时低于 1ms
        const frag = document.createDocumentFragment();
        node.children.forEach(c => {
          frag.appendChild(createLazyTreeNodeElement(c, routePrefix, false, ''));
        });
        childrenContainer.appendChild(frag);
        childrenContainer.dataset.rendered = 'true';
      }

      const willOpen = !isCurrentlyOpen;
      childrenContainer.style.display = willOpen ? 'block' : 'none';
      const chevron = item.querySelector('.tree-chevron');
      if (chevron) chevron.classList.toggle('open', willOpen);
      const iconSpan = item.querySelector('.tree-item-icon');
      if (iconSpan) {
        iconSpan.innerHTML = willOpen ? SVG_ICONS.folderOpen : (node.is_repo ? SVG_ICONS.repo : SVG_ICONS.folder);
      }

      // 核心：记录并持久化该目录的展开/折叠状态
      if (state.currentRepo && node.path) {
        setDirExpanded(state.currentRepo.ID, node.path, willOpen);
      }

      // 展开普通目录时防抖 350ms 后低优增量批拉直属文档（主文档加载中自动让路）
      if (willOpen && !node.is_repo && !state.isShareMode) {
        scheduleDirectoryPrefetch(node, routePrefix, { delayMs: 350 });
      }
    });
  } else {
    // 文件节点：真正可点击与直达的链接
    item = document.createElement('a');
    item.className = 'tree-item-row tree-file-row';
    item.dataset.path = node.path;
    item.href = fullRoute;
    item.setAttribute('role', 'treeitem');

    item.innerHTML = `
      <span class="tree-chevron-spacer"></span>
      <span class="tree-item-icon">${iconSvg}</span>
      <span class="tree-item-label" title="${escapeHtml(node.name)}">${renderHighlightedText(node.name, highlightQuery)}</span>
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
  if (decoded.startsWith(cleanPrefix)) {
    relPath = decoded.substring(cleanPrefix.length).replace(/^\/+/, '');
  }

  const segments = relPath.split('/').filter(Boolean);

  for (let i = 0; i < segments.length; i++) {
    const segPath = segments.slice(0, i + 1).join('/');
    const row = el.fileTree.querySelector(`.tree-item-row[data-path="${CSS.escape(segPath)}"]`);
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
    try {
      localStorage.removeItem('doc_lens_last_dir_' + state.currentRepo.ID);
    } catch (e) {}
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
  el.searchInput.value = '';
  if (el.clearSearchBtn) el.clearSearchBtn.style.display = 'none';
  if (state.isShareMode) {
    filterSharedTree('');
    return;
  }
  filterFileTree('');
}

export function toggleFavoritesFilter() {
  state.filterFavoritesOnly = !state.filterFavoritesOnly;
  if (el.filterFavBtn) {
    el.filterFavBtn.classList.toggle('active-fav-filter', !!state.filterFavoritesOnly);
    el.filterFavBtn.title = state.filterFavoritesOnly ? '已过滤：仅显示收藏文档（点击恢复全库）' : '过滤：仅看已收藏文档';
  }
  filterFileTree(el.searchInput ? el.searchInput.value : '');
}

// 内存树高性能过滤：跨越全部节点秒级检索，支持结合「仅看收藏与书签」筛选
export function filterFileTree(query = (el.searchInput ? el.searchInput.value : '')) {
  if (!state.treeData) return;
  const q = (query || '').toLowerCase().trim();
  if (!q && !state.filterFavoritesOnly) {
    renderFileTree(state.treeData, el.fileTree, false, '');
    updateTreeFileStats(state.treeData);
    return;
  }

  const favs = getFavorites();
  const favSet = new Set(favs.map(f => f.path));
  const favFullRouteSet = new Set(favs.map(f => f.fullRoute).filter(Boolean));
  const cleanPrefix = '/' + (state.currentRepo?.RoutePrefix || '').replace(/^\/+|\/+$/g, '');

  function searchSubtree(node) {
    if (!node) return null;

    const cleanPath = (node.path || '').replace(/^\/+/, '');
    const fullRoute = `${cleanPrefix}/${cleanPath}`;
    const isFav = favSet.has(fullRoute) || favSet.has(node.path) || favFullRouteSet.has(fullRoute);

    if (state.filterFavoritesOnly && !node.is_dir && !isFav) {
      return null;
    }

    const nameMatches = !q || (node.name || '').toLowerCase().includes(q);
    const pathMatches = !q || (node.path || '').toLowerCase().includes(q);

    if (!node.is_dir) {
      return (nameMatches || pathMatches) ? { ...node } : null;
    }

    // 目录书签判定：该目录是否被加入书签
    const isDirFav = node.is_dir && (favSet.has(node.path) || favFullRouteSet.has(fullRoute));

    let matchedChildren = [];
    if (node.children) {
      for (const child of node.children) {
        const matchedChild = searchSubtree(child);
        if (matchedChild) matchedChildren.push(matchedChild);
      }
    }

    if (state.filterFavoritesOnly) {
      // 如果目录本身被收藏为书签，且没有关键词搜索，直接保留其全部子项
      if (isDirFav && !q) {
        return {
          ...node,
          children: node.children || []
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

    if (nameMatches || pathMatches || matchedChildren.length > 0) {
      return {
        ...node,
        children: matchedChildren
      };
    }
    return null;
  }

  const filtered = searchSubtree(state.treeData);
  if (!filtered || !filtered.children || filtered.children.length === 0) {
    const hint = state.filterFavoritesOnly 
      ? '当前知识库暂无匹配的收藏文档或目录书签' 
      : `未找到匹配文档 "${escapeHtml(q)}"`;
    el.fileTree.innerHTML = `<div class="section-empty-hint">${hint}</div>`;
  } else {
    renderFileTree(filtered, el.fileTree, true, q);
    updateTreeFileStats(filtered);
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
          fullRoute: cleanPrefix + '/' + node.path.replace(/^\/+/, ''),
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
