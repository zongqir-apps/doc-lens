import { fetchRecentDocs } from './api.js';
import { icon, SVG_ICONS } from './icons.js';
import { renderListenCurrentDocCard } from './listen-queue.js';
import { openMobileSidebar } from './preferences.js';
import { routeTo } from './reader.js';
import { getRepoAccent, isMetaDocName, parseRepoDisplay } from './repo-meta.js';
import { openQuickSearchModal } from './search.js';
import { el, state } from './state.js';
import { buildHomeToc } from './toc.js';
import { expandPathToNode, extractRecentDocsFromTree, findRepoForRoute } from './tree.js';
import { getSavedScrollPos } from './user-state.js';
import { cleanDocTitle, escapeHtml, formatTimeAgo, joinRoute, safeDecodeURIComponent } from './utils.js';
import { isGlobalDeskEnabled, syncWorkspaceSwitcherUI } from './workspace-switcher.js';

let recentDashboardSeq = 0;

function extractChaptersFromTree(treeData, cleanPrefix) {
  if (!treeData || !treeData.children) return [];
  const chapters = [];
  const t = window.t || ((k) => k);

  function collectDocs(node) {
    let docs = [];
    if (!node || !node.children) return docs;
    node.children.forEach(c => {
      if (!c.is_dir) {
        if (/\.(md|markdown|mdown|html|txt|pdf)$/i.test(c.name)) {
          const fullRoute = joinRoute(cleanPrefix, c.path);
          docs.push({
            name: c.name.replace(/\.(md|markdown|mdown|html)$/i, ''),
            rawName: c.name,
            path: c.path,
            fullRoute: fullRoute,
            modTime: c.mod_time,
            size: c.size,
            ext: c.ext || ''
          });
        }
      } else {
        docs = docs.concat(collectDocs(c));
      }
    });
    return docs;
  }

  treeData.children.forEach(node => {
    if (node.is_dir) {
      const subDirs = (node.children || []).filter(c => c.is_dir);
      if (subDirs.length > 0 && (node.name === '专题' || node.name === 'chapters' || node.name === 'docs')) {
        subDirs.forEach(sub => {
          chapters.push({ name: sub.name, path: sub.path, docs: collectDocs(sub) });
        });
      } else {
        chapters.push({ name: node.name, path: node.path, docs: collectDocs(node) });
      }
    }
  });

  const rootDocs = (treeData.children || []).filter(c => !c.is_dir && /\.(md|markdown|mdown|html|pdf)$/i.test(c.name));
  if (rootDocs.length > 0) {
    chapters.unshift({
      name: t('dashboard.rootDocsChapter'),
      path: '',
      docs: rootDocs.map(c => ({
        name: c.name.replace(/\.(md|markdown|mdown|html)$/i, ''),
        rawName: c.name,
        path: c.path,
        fullRoute: joinRoute(cleanPrefix, c.path),
        modTime: c.mod_time,
        size: c.size,
        ext: c.ext || ''
      }))
    });
  }

  return chapters;
}

function filterNonMetaDocs(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const filtered = list.filter((item) => !isMetaDocName(item?.rawName || item?.name || item?.path));
  return filtered.length > 0 ? filtered : list;
}

async function fetchRecentDocsForDashboard(repoID) {
  const seq = ++recentDashboardSeq;
  try {
    const rawFiles = await fetchRecentDocs(repoID, 24);
    const files = filterNonMetaDocs(rawFiles).slice(0, 12);
    if (seq !== recentDashboardSeq || state.currentDoc || (state.currentRepo && state.currentRepo.ID !== repoID)) return;
    if (!files || files.length === 0) return;
    const grid = document.getElementById('welcomeRecentGrid');
    if (!grid) return;
    const filterInput = document.getElementById('recentFilterInput');
    if (filterInput && filterInput.value.trim()) return;

    const nowSec = Math.floor(Date.now() / 1000);
    let html = '';
    files.forEach(f => {
      const timeAgo = formatTimeAgo(f.mod_time * 1000);
      const isVeryRecent = (nowSec - f.mod_time) < 86400 * 2;
      const cleanName = f.name.replace(/\.(md|markdown|mdown|html)$/i, '');
      const dirPath = f.path.split('/').slice(0, -1).join('/') || '/';
      const docIcon = /\.pdf$/i.test(f.name) ? SVG_ICONS.pdf : SVG_ICONS.markdown;
      html += `
        <a href="${escapeHtml(f.full_route)}" class="welcome-recent-card" data-name="${escapeHtml(cleanName.toLowerCase())}" data-path="${escapeHtml(f.full_route)}">
          <div class="recent-card-top">
            <span class="recent-card-icon">${docIcon}</span>
            <span class="recent-card-time ${isVeryRecent ? 'is-new' : ''}">
              ${isVeryRecent ? '<span class="recent-new-dot"></span>' : ''}${escapeHtml(timeAgo)}
            </span>
          </div>
          <div class="recent-card-title" title="${escapeHtml(cleanName)}">${escapeHtml(cleanName)}</div>
          <div class="recent-card-path" title="${escapeHtml(dirPath)}"><span class="inline-meta-svg">${SVG_ICONS.folder}</span>${escapeHtml(dirPath)}</div>
        </a>
      `;
    });
    grid.innerHTML = html;

    grid.querySelectorAll('.welcome-recent-card').forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        const p = item.getAttribute('data-path');
        if (p) routeTo(p);
      });
    });
  } catch (e) {}
}

export function renderWelcomeDashboard() {
  state.isGlobalDesk = false;
  state.currentDoc = null;
  state.prevDoc = null;
  state.nextDoc = null;
  if (el.articleContainer) {
    el.articleContainer.classList.add('is-dashboard');
    el.articleContainer.classList.remove('is-global-desk');
  }
  if (typeof document !== 'undefined' && document.body?.classList) {
    document.body.classList.add('is-home-view');
  }
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  if (el.docPagination) el.docPagination.style.display = 'none';
  const progressBar = document.getElementById('readingProgressBar');
  if (progressBar) progressBar.classList.remove('is-visible');
  renderListenCurrentDocCard();
  syncWorkspaceSwitcherUI();
  if (!state.repos || state.repos.length === 0) return;

  const t = window.t || ((k) => k);
  const currentRepo = state.currentRepo || state.repos[0];
  const disp = parseRepoDisplay(currentRepo);
  const repoAccent = getRepoAccent(currentRepo);
  const repoName = disp.shortName || t('header.repoBreadcrumb');
  const brandName = (typeof document !== 'undefined' && document.querySelector('.brand-name')?.textContent?.trim()) || 'DocLens';
  if (typeof document !== 'undefined') {
    document.title = currentRepo?.Description ? `${repoName} - ${currentRepo.Description}` : `${repoName} - ${brandName}`;
  }
  const cleanPrefix = '/' + (currentRepo.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
  const multiRepo = isGlobalDeskEnabled();

  if (el.headerBreadcrumbs) {
    el.headerBreadcrumbs.innerHTML = `
      ${multiRepo ? `
        <span class="breadcrumb-item breadcrumb-desk" id="breadcrumbDeskBtn" role="button" tabindex="0">
          ${icon('layout-grid', { size: 13 })}
          <span>${escapeHtml(t('desk.shortTitle'))}</span>
        </span>
        <span class="breadcrumb-separator">/</span>
      ` : ''}
      <span class="breadcrumb-item breadcrumb-home" id="breadcrumbHomeBtn" title="${escapeHtml(repoName)}" role="button" tabindex="0">
        ${icon('home', { size: 13 })}
        <span>${escapeHtml(repoName)}</span>
      </span>
      <span class="breadcrumb-separator">/</span>
      <span class="breadcrumb-current">${escapeHtml(t('dashboard.breadcrumb'))}</span>
    `;
    document.getElementById('breadcrumbDeskBtn')?.addEventListener('click', () => routeTo('/', true));
    const homeBtn = document.getElementById('breadcrumbHomeBtn');
    if (homeBtn) {
      homeBtn.addEventListener('click', () => {
        if (el.contentArea) el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
  }

  // 1. 当前仓库的上次阅读记录
  let allRecent = [];
  try {
    allRecent = JSON.parse(localStorage.getItem('doc_lens_recent_reads') || '[]');
  } catch (e) {}

  const repoRecent = Array.isArray(allRecent) ? allRecent.filter(r => {
    if (r.repoId) return r.repoId === currentRepo.ID;
    const matched = findRepoForRoute(r.path);
    return matched && matched.ID === currentRepo.ID;
  }) : [];

  let lastRead = repoRecent[0] || null;
  if (!lastRead) {
    const lastActivePath = localStorage.getItem('doc_lens_last_active_' + currentRepo.ID);
    if (lastActivePath && lastActivePath !== '/' && lastActivePath !== cleanPrefix) {
      const rawName = safeDecodeURIComponent(lastActivePath.split('/').pop() || '').replace(/\.(md|markdown|html)$/i, '');
      if (rawName) {
        lastRead = {
          name: rawName,
          path: lastActivePath,
          timestamp: Date.now(),
          repoId: currentRepo.ID
        };
      }
    }
  }

  // 2. 提取最近更新文档（优先排除 README / AGENTS 等说明元文件）
  const recentDocs = filterNonMetaDocs(extractRecentDocsFromTree(state.treeData, cleanPrefix, 24)).slice(0, 12);
  let recentDocsHtml = '';
  if (recentDocs.length > 0) {
    const nowSec = Math.floor(Date.now() / 1000);
    recentDocs.forEach(d => {
      const timeAgo = formatTimeAgo(d.modTime * 1000);
      const isVeryRecent = (nowSec - d.modTime) < 86400 * 2;
      recentDocsHtml += `
        <a href="${escapeHtml(d.fullRoute)}" class="welcome-recent-card" data-name="${escapeHtml(d.name.toLowerCase())}" data-path="${escapeHtml(d.fullRoute)}">
          <div class="recent-card-top">
            <span class="recent-card-icon">${SVG_ICONS.markdown}</span>
            <span class="recent-card-time ${isVeryRecent ? 'is-new' : ''}">
              ${isVeryRecent ? '<span class="recent-new-dot"></span>' : ''}${escapeHtml(timeAgo)}
            </span>
          </div>
          <div class="recent-card-title" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</div>
          <div class="recent-card-path" title="${escapeHtml(d.dirPath)}"><span class="inline-meta-svg">${SVG_ICONS.folder}</span>${escapeHtml(d.dirPath)}</div>
        </a>
      `;
    });
  } else {
    recentDocsHtml = `<div class="dashboard-empty-grid-hint">${escapeHtml(t('dashboard.recentEmpty'))}</div>`;
  }

  // 3. 提取知识库章节
  const chapters = extractChaptersFromTree(state.treeData, cleanPrefix);

  // 4. 上次阅读高亮卡片（Linear 克制风格：极细色条 + 深墨标题 + 真实进度条）
  let lastReadCardHtml = '';
  if (lastRead) {
    const timeAgo = formatTimeAgo(lastRead.timestamp);
    const dirPath = safeDecodeURIComponent(lastRead.path).split('/').slice(0, -1).join('/') || '/';
    const savedScroll = getSavedScrollPos(lastRead.path);
    const pct = savedScroll && typeof savedScroll.ratio === 'number' ? Math.round(Math.max(0, Math.min(1, savedScroll.ratio)) * 100) : 0;
    const showProgress = pct >= 3 && pct <= 99;
    lastReadCardHtml = `
      <div class="welcome-last-read-card" id="welcomeLastReadCard" style="--card-accent:${escapeHtml(repoAccent)};">
        <div class="last-read-header">
          <span class="last-read-tag">
            ${SVG_ICONS.clock}
            <span>${escapeHtml(t('dashboard.lastReadTag', { time: timeAgo }))}</span>
          </span>
          <span class="last-read-repo-tag">
            <span class="desk-micro-dot" style="background-color:${escapeHtml(repoAccent)};"></span>
            <span>${escapeHtml(disp.shortName)}</span>
          </span>
        </div>
        <div class="last-read-body">
          <div class="last-read-title-row">
            <a href="${escapeHtml(lastRead.path)}" class="last-read-title" id="lastReadLink">${escapeHtml(cleanDocTitle(lastRead.name))}</a>
          </div>
          <div class="last-read-meta-row">
            <div class="last-read-path"><span class="inline-meta-svg">${SVG_ICONS.folder}</span>${escapeHtml(dirPath)}</div>
            ${showProgress ? `
              <span class="desk-progress-wrap">
                <span class="desk-progress-pct">${pct}%</span>
                <span class="desk-progress-track"><span class="desk-progress-fill" style="width:${pct}%;background-color:${escapeHtml(repoAccent)};"></span></span>
              </span>
            ` : ''}
          </div>
        </div>
        <div class="last-read-actions">
          <button class="btn btn-primary" id="continueReadBtn">
            ${SVG_ICONS.play}
            <span>${escapeHtml(t('dashboard.continueRead'))}</span>
          </button>
          <button class="btn" id="locateInTreeBtn">
            ${SVG_ICONS.pin}
            <span>${escapeHtml(t('dashboard.locateInTree'))}</span>
          </button>
        </div>
      </div>
    `;
  }

  // 6. 章节卡片网格
  let chaptersHtml = '';
  if (chapters.length > 0) {
    chapters.forEach((ch, idx) => {
      const decodedLastPath = lastRead ? safeDecodeURIComponent(lastRead.path) : '';
      const isCurrentChapter = lastRead && ch.path && (decodedLastPath.includes(ch.path) || (Array.isArray(ch.docs) && ch.docs.some(d => safeDecodeURIComponent(d.fullRoute) === decodedLastPath)));
      let docListHtml = '';
      ch.docs.slice(0, 6).forEach(doc => {
        const isDocActive = lastRead && (safeDecodeURIComponent(doc.fullRoute) === decodedLastPath);
        const bulletIcon = isDocActive ? SVG_ICONS.pin : (/\.pdf$/i.test(doc.rawName) ? SVG_ICONS.pdf : SVG_ICONS.markdown);
        docListHtml += `
          <a href="${escapeHtml(doc.fullRoute)}" class="chapter-doc-item ${isDocActive ? 'active-doc' : ''}" data-path="${escapeHtml(doc.fullRoute)}">
            <span class="chapter-doc-bullet">${bulletIcon}</span>
            <span class="chapter-doc-name" title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</span>
            ${isDocActive ? `<span class="chapter-doc-badge">${escapeHtml(t('dashboard.lastReadBadge'))}</span>` : ''}
          </a>
        `;
      });
      if (ch.docs.length > 6) {
        docListHtml += `
          <div class="chapter-more-hint" data-chapter-path="${escapeHtml(ch.path)}">
            ${escapeHtml(t('dashboard.viewAllDocs', { count: ch.docs.length }))}
          </div>
        `;
      }

      chaptersHtml += `
        <div class="welcome-chapter-card ${isCurrentChapter ? 'is-active-chapter' : ''}" id="chapter-card-${idx}" data-chapter-path="${escapeHtml(ch.path)}">
          <div class="chapter-card-header">
            <div class="chapter-card-title-group">
              <span class="chapter-icon">${SVG_ICONS.folder}</span>
              <span class="chapter-title" title="${escapeHtml(ch.name)}">${escapeHtml(ch.name)}</span>
            </div>
            <div class="chapter-card-meta">
              ${isCurrentChapter ? `<span class="chapter-reading-badge">${escapeHtml(t('dashboard.lastStayBadge'))}</span>` : ''}
              <span class="chapter-count-badge">${escapeHtml(t('dashboard.docsCount', { count: ch.docs.length }))}</span>
            </div>
          </div>
          <div class="chapter-card-docs">
            ${docListHtml || `<div class="chapter-empty-hint">${escapeHtml(t('dashboard.subLevelHint'))}</div>`}
          </div>
          <div class="chapter-card-footer">
            <button class="btn btn-xs chapter-locate-btn" data-chapter-path="${escapeHtml(ch.path)}">
              ${SVG_ICONS.chevronRight}
              <span>${escapeHtml(t('dashboard.locateInTree'))}</span>
            </button>
          </div>
        </div>
      `;
    });
  } else {
    chaptersHtml = `<div class="dashboard-empty-grid-hint">${escapeHtml(t('dashboard.chaptersEmpty'))}</div>`;
  }

  const isChaptersCollapsed = localStorage.getItem('doc_lens_chapters_collapsed_' + currentRepo.ID) === '1';
  const isRecentCollapsed = localStorage.getItem('doc_lens_recent_collapsed_' + currentRepo.ID) === '1';

  // 5. 单刊扉页：Linear 极简刊头 + 上次阅读 + 本刊最近更新 + 章节目录导航（无跨库胶囊墙）
  const repoDocCount = Number(currentRepo.doc_count) || chapters.reduce((acc, ch) => acc + ch.docs.length, 0);
  const backBtnHtml = multiRepo ? `
    <button type="button" class="monograph-back-btn" id="backToDeskBtn">
      ${icon('arrow-left', { size: 13, strokeWidth: 2.2 })}
      <span>${escapeHtml(t('desk.backToDesk'))}</span>
    </button>
  ` : '';

  el.articleBody.innerHTML = `
    <div class="welcome-dashboard-container monograph-container">
      ${backBtnHtml}
      <div class="monograph-hero" style="--repo-accent:${escapeHtml(repoAccent)};">
        <span class="monograph-hero-spine" aria-hidden="true"></span>
        <div class="monograph-hero-en">${escapeHtml(disp.subtitle)}</div>
        <h1 class="welcome-title">${escapeHtml(disp.shortName)}</h1>
        <p class="welcome-desc">${escapeHtml(currentRepo.Description || t('dashboard.defaultDesc'))}</p>
        <div class="monograph-stats">
          <span>${escapeHtml(t('dashboard.docsCount', { count: repoDocCount }))}</span>
          <span aria-hidden="true">·</span>
          <span>${escapeHtml(t('desk.sectionsCount', { count: chapters.length }))}</span>
        </div>
      </div>

      <div class="welcome-section welcome-recent-section" id="homeSectionRecent">
        ${lastReadCardHtml}

        <div class="welcome-section-header">
          <div class="welcome-section-title-wrap">
            <div class="welcome-section-title">
              ${SVG_ICONS.clock}
              <span>${escapeHtml(t('dashboard.recentTitle'))}</span>
            </div>
            <span class="welcome-section-subtitle">${escapeHtml(t('dashboard.recentSub'))}</span>
          </div>
          <div class="welcome-section-actions">
            <div class="recent-search-wrap" style="${isRecentCollapsed ? 'display:none;' : ''}" id="recentSearchWrap">
              ${SVG_ICONS.search}
              <input type="text" class="recent-filter-input" id="recentFilterInput" placeholder="${escapeHtml(t('dashboard.recentFilterPlaceholder'))}" autocomplete="off">
              <button type="button" class="recent-clear-filter-btn" id="recentClearFilterBtn" style="display:none;" aria-label="${escapeHtml(t('common.clear'))}" title="${escapeHtml(t('common.clear'))}">${icon('x', { size: 11, strokeWidth: 2.4 })}</button>
            </div>
            <span class="recent-live-badge"><span class="live-dot"></span>${escapeHtml(t('dashboard.recentLive'))}</span>
            <button type="button" class="btn-collapse-chapters" id="toggleRecentBtn">
              <span id="toggleRecentText">${escapeHtml(isRecentCollapsed ? t('common.expand') : t('common.collapse'))}</span>
              ${icon('chevron-up', { id: 'toggleRecentIcon', size: 13, strokeWidth: 2.2, style: `transform:${isRecentCollapsed ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.2s ease;` })}
            </button>
          </div>
        </div>
        <div class="welcome-chapters-collapsed-bar" id="recentCollapsedBar" style="${isRecentCollapsed ? '' : 'display:none;'}">
          <span>${escapeHtml(t('dashboard.recentCollapsed', { count: recentDocs.length }))}</span>
        </div>
        <div class="welcome-recent-grid ${isRecentCollapsed ? 'is-collapsed' : ''}" id="welcomeRecentGrid">
          ${recentDocsHtml}
        </div>
      </div>

      <div class="welcome-section welcome-chapters-section" id="homeSectionChapters">
        <div class="welcome-section-header">
          <div class="welcome-section-title-wrap">
            <div class="welcome-section-title">
              ${SVG_ICONS.bookOpen}
              <span>${escapeHtml(t('dashboard.chaptersTitle'))}</span>
            </div>
            <span class="welcome-section-subtitle">${escapeHtml(t('dashboard.chaptersSub', { count: chapters.length }))}</span>
          </div>
          <div class="welcome-section-actions">
            <button type="button" class="btn-collapse-chapters" id="toggleChaptersBtn">
              <span id="toggleChaptersText">${escapeHtml(isChaptersCollapsed ? t('common.expand') : t('common.collapse'))}</span>
              ${icon('chevron-up', { id: 'toggleChaptersIcon', size: 13, strokeWidth: 2.2, style: `transform:${isChaptersCollapsed ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.2s ease;` })}
            </button>
          </div>
        </div>
        <div class="welcome-chapters-collapsed-bar" id="chaptersCollapsedBar" style="${isChaptersCollapsed ? '' : 'display:none;'}">
          <span>${escapeHtml(t('dashboard.chaptersCollapsed', { count: chapters.length }))}</span>
        </div>
        <div class="welcome-chapters-grid ${isChaptersCollapsed ? 'is-collapsed' : ''}" id="welcomeChaptersGrid">
          ${chaptersHtml}
        </div>
      </div>
    </div>
  `;

  if (lastRead) {
    document.getElementById('continueReadBtn')?.addEventListener('click', () => routeTo(lastRead.path));
    document.getElementById('lastReadLink')?.addEventListener('click', (e) => {
      e.preventDefault();
      routeTo(lastRead.path);
    });
    document.getElementById('locateInTreeBtn')?.addEventListener('click', () => {
      expandPathToNode(lastRead.path);
      if (window.innerWidth <= 900) openMobileSidebar();
    });
  }

  document.getElementById('backToDeskBtn')?.addEventListener('click', () => {
    routeTo('/', true);
  });

  document.querySelectorAll('.welcome-recent-card').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const p = item.getAttribute('data-path');
      if (p) routeTo(p);
    });
  });

  fetchRecentDocsForDashboard(currentRepo.ID);

  const recentFilterInput = document.getElementById('recentFilterInput');
  const recentClearFilterBtn = document.getElementById('recentClearFilterBtn');
  const recentGrid = document.getElementById('welcomeRecentGrid');

  if (recentFilterInput && recentGrid) {
    recentFilterInput.addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      if (recentClearFilterBtn) recentClearFilterBtn.style.display = q ? 'flex' : 'none';
      const cards = recentGrid.querySelectorAll('.welcome-recent-card');
      let matchedCount = 0;
      cards.forEach(card => {
        const name = card.getAttribute('data-name') || '';
        const path = (card.getAttribute('data-path') || '').toLowerCase();
        const isMatch = !q || name.includes(q) || path.includes(q);
        card.style.display = isMatch ? 'flex' : 'none';
        if (isMatch) matchedCount++;
      });

      let noMatchEl = document.getElementById('recentNoMatchHint');
      if (matchedCount === 0 && q) {
        if (!noMatchEl) {
          noMatchEl = document.createElement('div');
          noMatchEl.id = 'recentNoMatchHint';
          noMatchEl.className = 'dashboard-nomatch-hint';
          recentGrid.appendChild(noMatchEl);
        }
        noMatchEl.innerHTML = `
          <span>${escapeHtml(t('dashboard.recentNoMatch', { query: q }))}</span>
          <button type="button" class="btn btn-sm btn-primary" id="openGlobalSearchWithQuery">${escapeHtml(t('dashboard.searchGlobalBtn'))}</button>
        `;
        document.getElementById('openGlobalSearchWithQuery')?.addEventListener('click', () => openQuickSearchModal(q));
      } else if (noMatchEl) {
        noMatchEl.remove();
      }
    });

    recentClearFilterBtn?.addEventListener('click', () => {
      recentFilterInput.value = '';
      recentFilterInput.dispatchEvent(new Event('input'));
      recentFilterInput.focus();
    });
  }

  const toggleRecentBtn = document.getElementById('toggleRecentBtn');
  const recentCollapsedBar = document.getElementById('recentCollapsedBar');
  const recentSearchWrap = document.getElementById('recentSearchWrap');
  const toggleRecentText = document.getElementById('toggleRecentText');
  const toggleRecentIcon = document.getElementById('toggleRecentIcon');

  const handleToggleRecent = () => {
    if (!recentGrid) return;
    const willCollapse = !recentGrid.classList.contains('is-collapsed');
    recentGrid.classList.toggle('is-collapsed', willCollapse);
    if (recentCollapsedBar) recentCollapsedBar.style.display = willCollapse ? 'flex' : 'none';
    if (recentSearchWrap) recentSearchWrap.style.display = willCollapse ? 'none' : 'flex';
    if (toggleRecentText) toggleRecentText.textContent = willCollapse ? t('common.expand') : t('common.collapse');
    if (toggleRecentIcon) toggleRecentIcon.style.transform = willCollapse ? 'rotate(180deg)' : 'rotate(0deg)';
    try { localStorage.setItem('doc_lens_recent_collapsed_' + currentRepo.ID, willCollapse ? '1' : '0'); } catch (_) {}
  };
  toggleRecentBtn?.addEventListener('click', handleToggleRecent);
  recentCollapsedBar?.addEventListener('click', handleToggleRecent);

  const toggleChaptersBtn = document.getElementById('toggleChaptersBtn');
  const chaptersCollapsedBar = document.getElementById('chaptersCollapsedBar');
  const chaptersGrid = document.getElementById('welcomeChaptersGrid');
  const toggleText = document.getElementById('toggleChaptersText');
  const toggleIcon = document.getElementById('toggleChaptersIcon');

  const handleToggleChapters = () => {
    if (!chaptersGrid) return;
    const willCollapse = !chaptersGrid.classList.contains('is-collapsed');
    chaptersGrid.classList.toggle('is-collapsed', willCollapse);
    if (chaptersCollapsedBar) chaptersCollapsedBar.style.display = willCollapse ? 'flex' : 'none';
    if (toggleText) toggleText.textContent = willCollapse ? t('common.expand') : t('common.collapse');
    if (toggleIcon) toggleIcon.style.transform = willCollapse ? 'rotate(180deg)' : 'rotate(0deg)';
    try { localStorage.setItem('doc_lens_chapters_collapsed_' + currentRepo.ID, willCollapse ? '1' : '0'); } catch (_) {}
  };
  toggleChaptersBtn?.addEventListener('click', handleToggleChapters);
  chaptersCollapsedBar?.addEventListener('click', handleToggleChapters);

  document.querySelectorAll('.chapter-doc-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const p = item.getAttribute('data-path');
      if (p) routeTo(p);
    });
  });

  document.querySelectorAll('.chapter-locate-btn, .chapter-more-hint').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const chPath = btn.getAttribute('data-chapter-path');
      if (chPath) {
        expandPathToNode(chPath);
        if (window.innerWidth <= 900) openMobileSidebar();
      }
    });
  });

  buildHomeToc(lastRead, recentDocs, chapters);
}
