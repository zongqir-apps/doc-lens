import { fetchRecentDocs } from './api.js';
import { icon, SVG_ICONS } from './icons.js';
import { isLocalFolderActive } from './local-dir-provider.js';
import { closeMobileSidebar } from './preferences.js';
import { routeTo } from './reader.js';
import { getRepoAccent, parseRepoDisplay, resolveDocDisplayTitle, shouldUseGlobalDesk } from './repo-meta.js';
import { el, state } from './state.js';
import { expandPathToNode, findRepoForRoute, selectRepo, setDirExpanded } from './tree.js';
import { pushUserStatePatch } from './user-state.js';
import { cleanDocTitle, escapeHtml, extractDocExcerpt, formatTimeAgo } from './utils.js';

// =========================================================================
// 收藏与书签系统 (Favorites & Directory Bookmarks)
// =========================================================================
export function getFavorites() {
  try {
    const parsed = JSON.parse(localStorage.getItem('doc_lens_favorites') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

export function isFavorite(path) {
  if (!path) return false;
  const favs = getFavorites();
  return favs.some(f => (f.type !== 'dir') && f.path === path);
}

export function isDirectoryFavorite(path, fullRoute, repoId) {
  if (!path) return false;
  const favs = getFavorites();
  return favs.some(f => f.type === 'dir' && (f.path === path || (fullRoute && f.fullRoute === fullRoute)) && (!repoId || !f.repoId || f.repoId === repoId));
}

export function toggleFavorite(doc) {
  if (!doc || !doc.path) return;
  try {
    let favs = getFavorites();
    const existingIdx = favs.findIndex(f => (f.type !== 'dir') && f.path === doc.path);
    if (existingIdx >= 0) {
      favs.splice(existingIdx, 1);
    } else {
      const rawFileName = doc.path.split('/').pop() || doc.path;
      const displayName = resolveDocDisplayTitle(rawFileName, doc.rel_path || doc.path, doc.frontmatter);
      favs.unshift({
        type: 'file',
        path: doc.path,
        name: displayName,
        repoId: state.currentRepo ? state.currentRepo.ID : (doc.repo_id || ''),
        repoName: doc.repo_name || (state.currentRepo ? state.currentRepo.Name : '知识库'),
        timestamp: Date.now()
      });
    }
    localStorage.setItem('doc_lens_favorites', JSON.stringify(favs));
    pushUserStatePatch({ favorites: favs });
    renderFavorites();
    updateFavoriteButton(doc.path);
  } catch (e) {
    console.error('Failed to toggle favorite', e);
  }
}

export function toggleDirFavorite(node, routePrefix) {
  if (!node || !node.is_dir) return;
  try {
    let favs = getFavorites();
    const repoId = state.currentRepo ? state.currentRepo.ID : '';
    const repoName = state.currentRepo ? state.currentRepo.Name : '知识库';
    const cleanPrefix = (routePrefix || (state.currentRepo?.RoutePrefix || '')).replace(/\/+$/, '');
    const cleanPath = (node.path || '').replace(/^\/+/, '');
    const fullRoute = `${cleanPrefix}/${cleanPath}`;

    const existingIdx = favs.findIndex(f => f.type === 'dir' && (f.path === node.path || f.fullRoute === fullRoute) && (!repoId || !f.repoId || f.repoId === repoId));
    if (existingIdx >= 0) {
      favs.splice(existingIdx, 1);
    } else {
      favs.unshift({
        type: 'dir',
        path: node.path,
        fullRoute: fullRoute,
        name: node.name,
        repoId: repoId,
        repoName: repoName,
        timestamp: Date.now()
      });
    }
    localStorage.setItem('doc_lens_favorites', JSON.stringify(favs));
    pushUserStatePatch({ favorites: favs });
    renderFavorites();

    // 同步更新树节点上的五角星图标状态
    if (el.fileTree) {
      const row = el.fileTree.querySelector(`.tree-dir-row[data-path="${CSS.escape(node.path)}"]`);
      if (row) {
        const starBtn = row.querySelector('.tree-dir-star-btn');
        if (starBtn) {
          const isNowFav = existingIdx < 0;
          starBtn.classList.toggle('active', isNowFav);
          const t = window.t || ((k) => k);
          starBtn.title = isNowFav ? t('sidebar.unstarDirTitle') : t('sidebar.starDirTitle');
          starBtn.innerHTML = isNowFav ? SVG_ICONS.starFilled : SVG_ICONS.star;
        }
      }
    }
  } catch (e) {
    console.error('Failed to toggle dir favorite', e);
  }
}

function removeFavorite(path) {
  if (!path) return;
  try {
    let favs = getFavorites();
    favs = favs.filter(f => !((f.type !== 'dir') && f.path === path));
    localStorage.setItem('doc_lens_favorites', JSON.stringify(favs));
    pushUserStatePatch({ favorites: favs });
    renderFavorites();
    if (state.currentDoc && state.currentDoc.path === path) {
      updateFavoriteButton(path);
    }
  } catch (e) {
    console.error('Failed to remove favorite', e);
  }
}

function removeDirFavorite(item) {
  try {
    let favs = getFavorites();
    favs = favs.filter(f => !(f.type === 'dir' && (f.path === item.path || f.fullRoute === item.fullRoute) && (!item.repoId || !f.repoId || f.repoId === item.repoId)));
    localStorage.setItem('doc_lens_favorites', JSON.stringify(favs));
    pushUserStatePatch({ favorites: favs });
    renderFavorites();

    // 同步更新树节点图标
    if (el.fileTree && item.path) {
      const row = el.fileTree.querySelector(`.tree-dir-row[data-path="${CSS.escape(item.path)}"]`);
      if (row) {
        const starBtn = row.querySelector('.tree-dir-star-btn');
        if (starBtn) {
          const t = window.t || ((k) => k);
          starBtn.classList.remove('active');
          starBtn.title = t('sidebar.starDirTitle');
          starBtn.innerHTML = SVG_ICONS.star;
        }
      }
    }
  } catch (e) {
    console.error('Failed to remove dir favorite', e);
  }
}

let openBookmarkSeq = 0;
let recentCreatedSeq = 0;

async function openBookmarkedDir(item) {
  const seq = ++openBookmarkSeq;
  if (item.repoId && (!state.currentRepo || state.currentRepo.ID !== item.repoId)) {
    await selectRepo(item.repoId, false);
  }
  if (seq !== openBookmarkSeq) return;
  const targetPath = item.fullRoute || item.path;
  expandPathToNode(targetPath);
  if (state.currentRepo && item.path) {
    setDirExpanded(state.currentRepo.ID, item.path, true);
  }
}

function updateFavoriteButton(path) {
  const btn = document.getElementById('favoriteBtn');
  if (!btn) return;
  const fav = isFavorite(path);
  const t = window.t || ((k) => k);
  btn.classList.toggle('btn-favorite-active', fav);
  btn.title = fav ? t('article.unstarDocTitle') : t('article.starDocTitle');
  btn.setAttribute('aria-label', btn.title);
  btn.innerHTML = fav ? SVG_ICONS.starFilled : SVG_ICONS.star;
}

export function renderFavorites() {
  const listEl = document.getElementById('favoritesList');
  const badgeEl = document.getElementById('favoritesCountBadge');
  const tabFavBadge = document.getElementById('tabFavBadge');
  const secEl = document.getElementById('sectionFavorites');
  const favs = getFavorites();

  if (badgeEl) {
    badgeEl.textContent = window.t ? window.t('common.itemsCount', { count: favs.length }) : `${favs.length} 项`;
  }
  if (tabFavBadge) {
    tabFavBadge.textContent = favs.length;
    tabFavBadge.style.display = favs.length > 0 ? 'inline-flex' : 'none';
  }

  if (!listEl) return;

  if (favs.length === 0) {
    if (secEl && !secEl.dataset.userToggled) {
      secEl.classList.add('collapsed');
    }
    listEl.innerHTML = `<div class="section-empty-hint">${window.t ? window.t('sidebar.emptyFavorites') : '暂无收藏与书签，可收藏单篇文档或给目录打书签'}</div>`;
    return;
  }

  if (secEl && !secEl.dataset.userToggled) {
    secEl.classList.remove('collapsed');
  }

  listEl.innerHTML = '';
  favs.forEach(item => {
    const isDir = item.type === 'dir';
    const card = document.createElement('a');
    card.className = 'recent-item-card' + (isDir ? ' favorite-dir-card' : '');
    if (!isDir && state.currentPath === item.path) card.classList.add('active');
    card.href = item.fullRoute || item.path;
    card.dataset.ctxType = isDir ? 'dir' : 'file';
    card.dataset.ctxPath = item.path || '';
    card.dataset.ctxFullRoute = item.fullRoute || item.path || '';
    card.dataset.ctxRepoId = item.repoId || '';
    card.dataset.ctxName = item.name || '';

    const timeAgo = formatTimeAgo(item.timestamp);
    const matchedRepo = item.repoId ? (state.repos || []).find(r => r.ID === item.repoId) : findRepoForRoute(item.fullRoute || item.path);
    const repoLabel = matchedRepo ? parseRepoDisplay(matchedRepo).shortName : (item.repoName ? parseRepoDisplay({ Name: item.repoName }).shortName : '');
    const pathPart = isDir ? (item.path || '') : (item.path.split('/').slice(0, -1).join('/') || '/');
    const displaySubtitle = escapeHtml(repoLabel ? `${repoLabel} · ${pathPart}` : pathPart);

    const iconHtml = isDir 
      ? `<div class="recent-item-icon" style="color:#f59e0b;">${SVG_ICONS.folderOpen}</div>`
      : `<div class="recent-item-icon" style="color:#f59e0b;">${SVG_ICONS.starFilled}</div>`;

    const t = window.t || ((k) => k);
    const typeBadge = isDir ? `<span class="bookmark-type-pill">${escapeHtml(t('sidebar.dirBookmarkPill'))}</span>` : '';
    const unfavTitle = isDir ? t('sidebar.unstarBookmarkTitle') : t('article.unstarDocTitle');
    const displayTitle = isDir ? item.name : resolveDocDisplayTitle(item.name, item.path);

    card.innerHTML = `
      ${iconHtml}
      <div class="recent-item-content">
        <div class="recent-item-top">
          <span class="recent-item-title" data-full-title="${escapeHtml(displayTitle)}" data-tooltip-placement="right">
            ${escapeHtml(displayTitle)}
            ${typeBadge}
          </span>
          <span class="recent-item-time has-unfav">${timeAgo}</span>
          <button type="button" class="unfav-btn" aria-label="${escapeHtml(unfavTitle)}" title="${escapeHtml(unfavTitle)}" data-path="${escapeHtml(item.path)}">${icon('x', { size: 12, strokeWidth: 2.2 })}</button>
        </div>
        <div class="recent-item-path" data-full-title="${displaySubtitle}" data-tooltip-placement="right">${displaySubtitle}</div>
      </div>
    `;

    card.addEventListener('click', async (e) => {
      if (e.target.closest('.unfav-btn')) {
        e.preventDefault();
        e.stopPropagation();
        if (isDir) {
          removeDirFavorite(item);
        } else {
          removeFavorite(item.path);
        }
        return;
      }
      e.preventDefault();
      if (isDir) {
        await openBookmarkedDir(item);
      } else {
        routeTo(item.path, true);
      }
      closeMobileSidebar();
    });

    listEl.appendChild(card);
  });
}

// =========================================================================
// 最近浏览 (Recent Reads) 与最新生成 (Recently Created) 专区逻辑
// =========================================================================
export function recordRecentRead(doc) {
  if (!doc || !doc.path) return;
  try {
    let recent = JSON.parse(localStorage.getItem('doc_lens_recent_reads') || '[]');
    const prev = Array.isArray(recent) ? recent.find(r => r && r.path === doc.path) : null;
    recent = Array.isArray(recent) ? recent.filter(r => r && r.path !== doc.path) : [];
    const rawFileName = doc.path.split('/').pop() || doc.path;
    const displayName = resolveDocDisplayTitle(rawFileName, doc.rel_path || doc.path, doc.frontmatter);
    const repoId = state.currentRepo ? state.currentRepo.ID : (doc.repo_id || '');
    const repoName = doc.repo_name || (state.currentRepo ? state.currentRepo.Name : '知识库');
    const freshExcerpt = doc.type === 'markdown' && doc.content
      ? extractDocExcerpt(doc.content, 110)
      : '';
    const excerpt = freshExcerpt || (prev && typeof prev.excerpt === 'string' ? prev.excerpt : '');
    const entry = {
      path: doc.path,
      name: displayName,
      repoId: repoId,
      repoName: repoName,
      timestamp: Date.now()
    };
    if (excerpt) entry.excerpt = excerpt;
    recent.unshift(entry);
    if (recent.length > 50) recent = recent.slice(0, 50);
    localStorage.setItem('doc_lens_recent_reads', JSON.stringify(recent));
    pushUserStatePatch({ recent_reads: recent });
    renderRecentReads();
  } catch (e) {}
}

export function renderRecentReads() {
  const listEl = document.getElementById('recentReadsList');
  const secEl = document.getElementById('sectionRecentReads');
  if (!listEl) return;
  let allRecent = [];
  try {
    allRecent = JSON.parse(localStorage.getItem('doc_lens_recent_reads') || '[]');
  } catch (e) {}

  const currentRepo = state.currentRepo;
  const showGlobalRecent = shouldUseGlobalDesk(state.repos, {
    isShareMode: !!state.isShareMode,
    isLocalFolder: isLocalFolderActive(),
    singleBook: !!state.staticManifest?.single_book
  });
  let recent = allRecent;
  if (!showGlobalRecent && currentRepo) {
    recent = allRecent.filter(r => {
      if (r.repoId) return r.repoId === currentRepo.ID;
      // 兼容历史老数据：按路由前缀反查归属仓库
      const matchedRepo = findRepoForRoute(r.path);
      return matchedRepo && matchedRepo.ID === currentRepo.ID;
    });
  }

  if (recent.length === 0) {
    if (secEl && !secEl.dataset.userToggled) {
      secEl.classList.add('collapsed');
    }
    const emptyRecentTxt = window.t ? window.t('sidebar.emptyRecentReads') : '暂无最近阅读记录';
    listEl.innerHTML = `<div class="section-empty-hint">${(!showGlobalRecent && currentRepo) ? `「${escapeHtml(parseRepoDisplay(currentRepo).shortName)}」` : ''}${emptyRecentTxt}</div>`;
    return;
  }

  if (secEl && !secEl.dataset.userToggled) {
    secEl.classList.remove('collapsed');
  }

  listEl.innerHTML = '';
  recent.slice(0, 40).forEach(item => {
    const card = document.createElement('a');
    card.className = 'recent-item-card';
    if (state.currentPath === item.path) card.classList.add('active');
    card.href = item.path;
    card.dataset.ctxType = 'file';
    card.dataset.ctxFullRoute = item.path || '';
    card.dataset.ctxRepoId = item.repoId || '';
    card.dataset.ctxName = item.name || '';

    const timeAgo = formatTimeAgo(item.timestamp);
    const dirPath = item.path.split('/').slice(0, -1).join('/') || '/';
    const matchedRepo = item.repoId ? (state.repos || []).find(r => r.ID === item.repoId) : findRepoForRoute(item.path);
    const repoAccent = matchedRepo ? getRepoAccent(matchedRepo) : '';
    const repoShort = matchedRepo ? parseRepoDisplay(matchedRepo).shortName : (item.repoName ? parseRepoDisplay({ Name: item.repoName }).shortName : '');
    const subtitleText = showGlobalRecent && repoShort ? `${repoShort} · ${dirPath}` : dirPath;

    const displayTitle = resolveDocDisplayTitle(item.name, item.path);
    card.innerHTML = `
      <div class="recent-item-icon">${repoAccent && showGlobalRecent ? `<span class="desk-micro-dot" style="background-color:${escapeHtml(repoAccent)};width:8px;height:8px;"></span>` : SVG_ICONS.markdown}</div>
      <div class="recent-item-content">
        <div class="recent-item-top">
          <span class="recent-item-title" data-full-title="${escapeHtml(displayTitle)}" data-tooltip-placement="right">${escapeHtml(displayTitle)}</span>
          <span class="recent-item-time">${timeAgo}</span>
        </div>
        <div class="recent-item-path" data-full-title="${escapeHtml(subtitleText)}" data-tooltip-placement="right">${escapeHtml(subtitleText)}</div>
      </div>
    `;

    card.addEventListener('click', (e) => {
      e.preventDefault();
      routeTo(item.path, true);
      closeMobileSidebar();
    });

    listEl.appendChild(card);
  });
}

export function clearRecentReads() {
  try {
    const showGlobalRecent = shouldUseGlobalDesk(state.repos, {
      isShareMode: !!state.isShareMode,
      isLocalFolder: isLocalFolderActive(),
      singleBook: !!state.staticManifest?.single_book
    });
    if (!state.currentRepo || showGlobalRecent) {
      localStorage.removeItem('doc_lens_recent_reads');
      pushUserStatePatch({ recent_reads: [] });
    } else {
      const currentRepoId = state.currentRepo.ID;
      let allRecent = JSON.parse(localStorage.getItem('doc_lens_recent_reads') || '[]');
      allRecent = allRecent.filter(r => {
        if (r.repoId) return r.repoId !== currentRepoId;
        const matchedRepo = findRepoForRoute(r.path);
        return matchedRepo && matchedRepo.ID !== currentRepoId;
      });
      localStorage.setItem('doc_lens_recent_reads', JSON.stringify(allRecent));
      pushUserStatePatch({ recent_reads: allRecent });
    }
  } catch (e) {}
  renderRecentReads();
}

export async function loadRecentCreated(repoID) {
  const seq = ++recentCreatedSeq;
  const listEl = document.getElementById('recentCreatedList');
  if (!listEl) return;
  const t = window.t || ((k) => k);
  listEl.innerHTML = `<div class="section-empty-hint">${escapeHtml(t('sidebar.readingRecentDocs'))}</div>`;

  try {
    const files = await fetchRecentDocs(repoID, 30);
    if (seq !== recentCreatedSeq || (state.currentRepo && state.currentRepo.ID !== repoID)) return;
    if (!files || files.length === 0) {
      listEl.innerHTML = `<div class="section-empty-hint">${escapeHtml(t('sidebar.emptyRecentCreated'))}</div>`;
      return;
    }

    listEl.innerHTML = '';
    files.forEach(f => {
      const card = document.createElement('a');
      card.className = 'recent-item-card';
      if (state.currentPath === f.full_route) card.classList.add('active');
      card.href = f.full_route;
      card.dataset.ctxType = 'file';
      card.dataset.ctxPath = f.path || '';
      card.dataset.ctxFullRoute = f.full_route || '';
      card.dataset.ctxRepoId = repoID || '';
      card.dataset.ctxName = f.name || '';

      const timeAgo = formatTimeAgo(f.mod_time * 1000);
      const dirPath = f.path.split('/').slice(0, -1).join('/') || '/';
      const displayTitle = resolveDocDisplayTitle(f.name, f.path);

      card.innerHTML = `
        <div class="recent-item-icon">${SVG_ICONS.markdown}</div>
        <div class="recent-item-content">
          <div class="recent-item-top">
            <span class="recent-item-title" data-full-title="${escapeHtml(displayTitle)}" data-tooltip-placement="right">${escapeHtml(displayTitle)}</span>
            <span class="recent-item-time">${timeAgo}</span>
          </div>
          <div class="recent-item-path" data-full-title="${escapeHtml(dirPath)}" data-tooltip-placement="right">${escapeHtml(dirPath)}</div>
        </div>
      `;

      card.addEventListener('click', (e) => {
        e.preventDefault();
        routeTo(f.full_route, true);
        closeMobileSidebar();
      });

      listEl.appendChild(card);
    });
  } catch (e) {
    if (seq !== recentCreatedSeq) return;
    const failMsg = window.t ? window.t('common.readFailed', { msg: e.message }) : `读取失败: ${e.message}`;
    listEl.innerHTML = `<div class="section-empty-hint" style="color:#ef4444;">${escapeHtml(failMsg)}</div>`;
  }
}
