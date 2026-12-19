import { SVG_ICONS } from './icons.js';
import { renderListenCurrentDocCard } from './listen-queue.js';
import { openMobileSidebar } from './preferences.js';
import { routeTo } from './reader.js';
import { openQuickSearchModal } from './search.js';
import { initHomeSharesSection } from './share-hub.js';
import { el, state } from './state.js';
import { buildHomeToc } from './toc.js';
import { expandPathToNode, extractRecentDocsFromTree, findRepoForRoute, selectRepo } from './tree.js';
import { escapeHtml, formatTimeAgo, safeDecodeURIComponent } from './utils.js';

function extractChaptersFromTree(treeData, cleanPrefix) {
  if (!treeData || !treeData.children) return [];
  const chapters = [];

  function collectDocs(node) {
    let docs = [];
    if (!node || !node.children) return docs;
    node.children.forEach(c => {
      if (!c.is_dir) {
        if (/\.(md|markdown|mdown|html|txt)$/i.test(c.name)) {
          const fullRoute = cleanPrefix + '/' + c.path.replace(/^\/+/, '');
          docs.push({
            name: c.name.replace(/\.(md|markdown|mdown|html)$/i, ''),
            rawName: c.name,
            path: c.path,
            fullRoute: fullRoute,
            modTime: c.mod_time,
            size: c.size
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
          const docs = collectDocs(sub);
          chapters.push({
            name: sub.name,
            path: sub.path,
            docs: docs
          });
        });
      } else {
        const docs = collectDocs(node);
        chapters.push({
          name: node.name,
          path: node.path,
          docs: docs
        });
      }
    }
  });

  const rootDocs = (treeData.children || []).filter(c => !c.is_dir && /\.(md|markdown|mdown|html)$/i.test(c.name));
  if (rootDocs.length > 0) {
    chapters.unshift({
      name: '概览与核心导读',
      path: '',
      docs: rootDocs.map(c => ({
        name: c.name.replace(/\.(md|markdown|mdown|html)$/i, ''),
        rawName: c.name,
        path: c.path,
        fullRoute: cleanPrefix + '/' + c.path.replace(/^\/+/, ''),
        modTime: c.mod_time,
        size: c.size
      }))
    });
  }

  return chapters;
}

async function fetchRecentDocsForDashboard(repoID, cleanPrefix) {
  try {
    const res = await fetch(`/api/recent?repo=${encodeURIComponent(repoID)}&limit=12`);
    if (!res.ok) return;
    const files = await res.json();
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
      html += `
        <a href="${escapeHtml(f.full_route)}" class="welcome-recent-card" data-name="${escapeHtml(cleanName.toLowerCase())}" data-path="${escapeHtml(f.full_route)}">
          <div class="recent-card-top">
            <span class="recent-card-icon">${SVG_ICONS.markdown}</span>
            <span class="recent-card-time ${isVeryRecent ? 'is-new' : ''}">
              ${isVeryRecent ? '⚡ ' : ''}${timeAgo}
            </span>
          </div>
          <div class="recent-card-title" title="${escapeHtml(cleanName)}">${escapeHtml(cleanName)}</div>
          <div class="recent-card-path" title="${escapeHtml(dirPath)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-1px;margin-right:4px;opacity:0.75;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>${escapeHtml(dirPath)}</div>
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
  state.currentDoc = null;
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  if (el.docPagination) el.docPagination.style.display = 'none';
  renderListenCurrentDocCard();
  if (!state.repos || state.repos.length === 0) return;

  const currentRepo = state.currentRepo || state.repos[0];
  const repoName = currentRepo ? currentRepo.Name : '知识库';
  const cleanPrefix = '/' + (currentRepo.RoutePrefix || '').replace(/^\/+|\/+$/g, '');

  if (el.headerBreadcrumbs) {
    el.headerBreadcrumbs.innerHTML = `
      <span class="breadcrumb-item breadcrumb-home" id="breadcrumbHomeBtn" title="知识库首页" role="button" tabindex="0">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
        <span>${escapeHtml(repoName)}</span>
      </span>
      <span class="breadcrumb-separator">/</span>
      <span class="breadcrumb-current">章节全览与导读</span>
    `;
    const homeBtn = document.getElementById('breadcrumbHomeBtn');
    if (homeBtn) {
      homeBtn.addEventListener('click', () => {
        if (el.contentArea) el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
  }

  // 1. 获取当前仓库的“上次阅读”信息
  let allRecent = [];
  try {
    allRecent = JSON.parse(localStorage.getItem('doc_lens_recent_reads') || '[]');
  } catch (e) {}

  let repoRecent = allRecent.filter(r => {
    if (r.repoId) return r.repoId === currentRepo.ID;
    const matched = findRepoForRoute(r.path);
    return matched && matched.ID === currentRepo.ID;
  });

  let lastRead = repoRecent[0] || null;
  if (!lastRead) {
    const lastActivePath = localStorage.getItem('doc_lens_last_active_' + currentRepo.ID);
    if (lastActivePath && lastActivePath !== '/' && lastActivePath !== cleanPrefix) {
      const rawName = safeDecodeURIComponent(lastActivePath.split('/').pop() || '上次阅读文档').replace(/\.(md|markdown|html)$/i, '');
      lastRead = {
        name: rawName,
        path: lastActivePath,
        timestamp: Date.now(),
        repoId: currentRepo.ID
      };
    }
  }

  // 2. 提取当前知识库的最近生成/更新文档
  const recentDocs = extractRecentDocsFromTree(state.treeData, cleanPrefix, 12);
  let recentDocsHtml = '';
  if (recentDocs.length > 0) {
    const nowSec = Math.floor(Date.now() / 1000);
    recentDocs.forEach(d => {
      const timeAgo = formatTimeAgo(d.modTime * 1000);
      const isVeryRecent = (nowSec - d.modTime) < 86400 * 2; // 48小时内更新标记
      recentDocsHtml += `
        <a href="${escapeHtml(d.fullRoute)}" class="welcome-recent-card" data-name="${escapeHtml(d.name.toLowerCase())}" data-path="${escapeHtml(d.fullRoute)}">
          <div class="recent-card-top">
            <span class="recent-card-icon">${SVG_ICONS.markdown}</span>
            <span class="recent-card-time ${isVeryRecent ? 'is-new' : ''}">
              ${isVeryRecent ? '⚡ ' : ''}${timeAgo}
            </span>
          </div>
          <div class="recent-card-title" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</div>
          <div class="recent-card-path" title="${escapeHtml(d.dirPath)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-1px;margin-right:4px;opacity:0.75;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>${escapeHtml(d.dirPath)}</div>
        </a>
      `;
    });
  } else {
    recentDocsHtml = `<div style="grid-column:1/-1;padding:24px;text-align:center;color:var(--text-muted);font-size:13px;">当前知识库暂未检索到文章</div>`;
  }

  // 3. 提取当前知识库的所有章节
  const chapters = extractChaptersFromTree(state.treeData, cleanPrefix);

  // 4. 构建“上次阅读 / 继续阅读”高亮卡片
  let lastReadCardHtml = '';
  if (lastRead) {
    const timeAgo = formatTimeAgo(lastRead.timestamp);
    const dirPath = safeDecodeURIComponent(lastRead.path).split('/').slice(0, -1).join('/') || '/';
    lastReadCardHtml = `
      <div class="welcome-last-read-card" id="welcomeLastReadCard">
        <div class="last-read-header">
          <span class="last-read-tag">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
            <span>上次阅读 · ${timeAgo}</span>
          </span>
          <span class="last-read-repo-tag">${escapeHtml(currentRepo.Name)}</span>
        </div>
        <div class="last-read-body">
          <div class="last-read-title-row">
            <span class="last-read-doc-icon">${SVG_ICONS.markdown}</span>
            <a href="${escapeHtml(lastRead.path)}" class="last-read-title" id="lastReadLink">${escapeHtml(lastRead.name)}</a>
          </div>
          <div class="last-read-path"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-1px;margin-right:4px;opacity:0.75;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>${escapeHtml(dirPath)}</div>
        </div>
        <div class="last-read-actions">
          <button class="btn btn-primary" id="continueReadBtn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            <span>继续阅读本篇</span>
          </button>
          <button class="btn" id="locateInTreeBtn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
            <span>在左侧目录树中定位</span>
          </button>
        </div>
      </div>
    `;
  }

  // 5. 构建“知识库完整章节分布”卡片网格
  let chaptersHtml = '';
  if (chapters.length > 0) {
    chapters.forEach((ch, idx) => {
      const decodedLastPath = lastRead ? safeDecodeURIComponent(lastRead.path) : '';
      const isCurrentChapter = lastRead && ch.path && (decodedLastPath.includes(ch.path) || (Array.isArray(ch.docs) && ch.docs.some(d => safeDecodeURIComponent(d.fullRoute) === decodedLastPath)));
      let docListHtml = '';
      ch.docs.slice(0, 6).forEach(doc => {
        const isDocActive = lastRead && (safeDecodeURIComponent(doc.fullRoute) === decodedLastPath);
        docListHtml += `
          <a href="${escapeHtml(doc.fullRoute)}" class="chapter-doc-item ${isDocActive ? 'active-doc' : ''}" data-path="${escapeHtml(doc.fullRoute)}">
            <span class="chapter-doc-bullet">${isDocActive ? '📍' : '📄'}</span>
            <span class="chapter-doc-name" title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</span>
            ${isDocActive ? '<span class="chapter-doc-badge">上次读到</span>' : ''}
          </a>
        `;
      });
      const hasMore = ch.docs.length > 6;
      if (hasMore) {
        docListHtml += `
          <div class="chapter-more-hint" data-chapter-path="${escapeHtml(ch.path)}">
            + 查看全部 ${ch.docs.length} 篇文档 (展开左侧树)...
          </div>
        `;
      }

      chaptersHtml += `
        <div class="welcome-chapter-card ${isCurrentChapter ? 'is-active-chapter' : ''}" id="chapter-card-${idx}" data-chapter-path="${escapeHtml(ch.path)}">
          <div class="chapter-card-header">
            <div class="chapter-card-title-group">
              <span class="chapter-icon">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
              </span>
              <span class="chapter-title" title="${escapeHtml(ch.name)}">${escapeHtml(ch.name)}</span>
            </div>
            <div class="chapter-card-meta">
              ${isCurrentChapter ? '<span class="chapter-reading-badge">📍 上次停留</span>' : ''}
              <span class="chapter-count-badge">${ch.docs.length} 篇</span>
            </div>
          </div>
          <div class="chapter-card-docs">
            ${docListHtml || '<div class="chapter-empty-hint" style="font-size:12px;color:var(--text-muted);padding:6px 8px;">包含子层级文档</div>'}
          </div>
          <div class="chapter-card-footer">
            <button class="btn btn-xs chapter-locate-btn" data-chapter-path="${escapeHtml(ch.path)}">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
              <span>在左侧目录定位</span>
            </button>
          </div>
        </div>
      `;
    });
  } else {
    chaptersHtml = `<div style="grid-column:1/-1;padding:30px;text-align:center;color:var(--text-muted);font-size:13px;">当前知识库正在整理中，暂未发现文档章节</div>`;
  }

  // 检查章节分布、最近文章以及公开分享折叠偏好
  const isChaptersCollapsed = localStorage.getItem('doc_lens_chapters_collapsed_' + currentRepo.ID) === '1';
  const isRecentCollapsed = localStorage.getItem('doc_lens_recent_collapsed_' + currentRepo.ID) === '1';
  const isSharesCollapsed = localStorage.getItem('doc_lens_shares_collapsed') === '1';

  // 6. 构建“快速切换知识库体系”（知识库集群空间树结构）
  let repoTreeBranchesHtml = '';
  state.repos.forEach(r => {
    const isCurrent = (r.ID === currentRepo.ID);
    repoTreeBranchesHtml += `
      <div class="repo-tree-node ${isCurrent ? 'is-current' : ''}" data-repoid="${escapeHtml(r.ID)}" title="${isCurrent ? '当前所在知识库空间' : '点击秒级切换至该知识库'}">
        <div class="repo-tree-node-left">
          <div class="repo-tree-node-icon">${isCurrent ? '🟢' : '📚'}</div>
          <div class="repo-tree-node-text">
            <div class="repo-tree-node-title-row">
              <span class="repo-tree-node-title">${escapeHtml(r.Name)}</span>
              ${isCurrent ? '<span class="repo-tree-badge-active">当前浏览中</span>' : '<span class="repo-tree-badge-switch">一键切换 ➔</span>'}
            </div>
            <div class="repo-tree-node-desc">${escapeHtml(r.Description || '架构研报、深度技术解剖与代码透视知识库')}</div>
            <div class="repo-tree-node-meta">
              <span class="repo-tree-meta-item">访问前缀: <code>${escapeHtml(r.RoutePrefix || '/')}</code></span>
              ${r.Path ? `<span class="repo-tree-meta-item">本地挂载: <code>${escapeHtml(r.Path)}</code></span>` : ''}
            </div>
          </div>
        </div>
        <div class="repo-tree-node-action">
          ${isCurrent ? '<button type="button" class="btn btn-sm" disabled style="opacity:0.75;cursor:default;">当前空间</button>' : '<button type="button" class="btn btn-sm btn-primary repo-switch-action-btn">穿梭至该库 🚀</button>'}
        </div>
      </div>
    `;
  });

  // 7. 渲染页面（划分为四大部分：1. 最近阅读与动态，2. 对外公开分享管理中心，3. 章节导航，4. 快速切换知识库体系）
  el.articleBody.innerHTML = `
    <div class="welcome-dashboard-container">
      <!-- 头部导读 -->
      <div class="welcome-hero-header">
        <div class="welcome-badge">DocLens Central · 当前知识库</div>
        <h1 class="welcome-title">${escapeHtml(currentRepo.Name)}</h1>
        <p class="welcome-desc">${escapeHtml(currentRepo.Description || '架构研报、深度技术解剖与代码透视知识库')}</p>
      </div>

      <!-- 第一部分：最近阅读与生成动态 (包含上次阅读卡片 + 最近生成与更新文章) -->
      <div class="welcome-section welcome-recent-section" id="homeSectionRecent">
        ${lastReadCardHtml}

        <div class="welcome-section-header">
          <div class="welcome-section-title-wrap">
            <div class="welcome-section-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
              <span>最近生成与更新</span>
            </div>
            <span class="welcome-section-subtitle">最新技术研报与文章动态 · 保持前沿敏锐度</span>
          </div>
          <div class="welcome-section-actions">
            <div class="recent-search-wrap" style="${isRecentCollapsed ? 'display:none;' : ''}" id="recentSearchWrap">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              <input type="text" class="recent-filter-input" id="recentFilterInput" placeholder="过滤最近文章..." autocomplete="off">
              <button type="button" class="recent-clear-filter-btn" id="recentClearFilterBtn" style="display:none;" title="清空">✕</button>
            </div>
            <span class="recent-live-badge"><span class="live-dot"></span>实时同步</span>
            <button type="button" class="btn-collapse-chapters" id="toggleRecentBtn" title="点击收起或展开最近生成与更新">
              <span id="toggleRecentText">${isRecentCollapsed ? '展开' : '收起'}</span>
              <svg id="toggleRecentIcon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="transform:${isRecentCollapsed ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.2s ease;"><polyline points="18 15 12 9 6 15"></polyline></svg>
            </button>
          </div>
        </div>
        <div class="welcome-chapters-collapsed-bar" id="recentCollapsedBar" style="${isRecentCollapsed ? '' : 'display:none;'}">
          <span>已收起最近生成与更新文章（共 ${recentDocs.length} 篇，点击展开）</span>
        </div>
        <div class="welcome-recent-grid ${isRecentCollapsed ? 'is-collapsed' : ''}" id="welcomeRecentGrid">
          ${recentDocsHtml}
        </div>
      </div>

      <!-- 第二部分：对外公开分享管理中心 (统一管理已生效、已停用或已过期的公开链接) -->
      <div class="welcome-section welcome-shares-section" id="homeSectionShares">
        <div class="welcome-section-header">
          <div class="welcome-section-title-wrap">
            <div class="welcome-section-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>
              <span>对外公开分享管理中心</span>
            </div>
            <span class="welcome-section-subtitle">统一掌控所有对外只读公开链接 · 即使关掉也能随时查阅、一键重启或安全销毁</span>
          </div>
          <div class="welcome-section-actions">
            <button type="button" class="btn-collapse-chapters" id="toggleHomeSharesBtn" title="点击收起或展开分享管理">
              <span id="toggleHomeSharesText">${isSharesCollapsed ? '展开' : '收起'}</span>
              <svg id="toggleHomeSharesIcon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="transform:${isSharesCollapsed ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.2s ease;"><polyline points="18 15 12 9 6 15"></polyline></svg>
            </button>
          </div>
        </div>

        <div class="welcome-chapters-collapsed-bar" id="homeSharesCollapsedBar" style="${isSharesCollapsed ? '' : 'display:none;'}">
          <span id="homeSharesCollapsedText">已收起对外公开分享管理中心（点击展开）</span>
        </div>

        <div class="welcome-shares-body ${isSharesCollapsed ? 'is-collapsed' : ''}" id="homeSharesBody">
          <!-- 统计指标 -->
          <div class="shares-metrics-bar" id="homeSharesMetricsBar">
            <div class="share-metric-card" data-filter="all">
              <span class="metric-num" id="homeMetricTotalShares">0</span>
              <span class="metric-label">全部记录</span>
            </div>
            <div class="share-metric-card active" data-filter="active">
              <span class="metric-num text-success" id="homeMetricActiveShares">0</span>
              <span class="metric-label">🟢 分享中</span>
            </div>
            <div class="share-metric-card" data-filter="disabled">
              <span class="metric-num text-muted" id="homeMetricDisabledShares">0</span>
              <span class="metric-label">⏸️ 已关闭</span>
            </div>
            <div class="share-metric-card" data-filter="expired">
              <span class="metric-num text-warning" id="homeMetricExpiredShares">0</span>
              <span class="metric-label">⏰ 已过期</span>
            </div>
            <div class="share-metric-card metric-views">
              <span class="metric-num text-primary" id="homeMetricTotalViews">0</span>
              <span class="metric-label">累计访客阅读</span>
            </div>
          </div>

          <!-- 工具栏：搜索 + 过滤 -->
          <div class="shares-toolbar" style="margin-top:14px;">
            <div class="shares-search-input-wrap">
              <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              <input type="text" class="text-input shares-search-input" id="homeSharesSearchInput" placeholder="按文档标题、短链 ID 或路径过滤..." autocomplete="off">
              <button type="button" class="clear-search-btn" id="homeSharesClearSearchBtn" style="display:none;">✕</button>
            </div>
            <div class="shares-filter-group">
              <select class="custom-select shares-repo-filter" id="homeSharesRepoFilter">
                <option value="">所有知识库空间</option>
              </select>
              <select class="custom-select shares-status-filter" id="homeSharesStatusFilter">
                <option value="all">全部状态</option>
                <option value="active" selected>仅看生效中</option>
                <option value="disabled">仅看已关闭</option>
                <option value="expired">仅看已过期</option>
              </select>
            </div>
            <button type="button" class="btn btn-sm btn-refresh-shares" id="homeRefreshSharesBtn" title="刷新分享列表">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
              <span>刷新</span>
            </button>
          </div>

          <!-- 列表容器 -->
          <div class="shares-list-container" id="homeSharesListContainer">
            <div class="shares-loading-hint">正在读取所有公开分享数据...</div>
          </div>
        </div>
      </div>

      <!-- 第三部分：知识库完整章节分布与导航 -->
      <div class="welcome-section welcome-chapters-section" id="homeSectionChapters">
        <div class="welcome-section-header">
          <div class="welcome-section-title-wrap">
            <div class="welcome-section-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path></svg>
              <span>知识库章节全览导航</span>
            </div>
            <span class="welcome-section-subtitle">共 ${chapters.length} 个核心章节 · 点击文章直达阅读</span>
          </div>
          <div class="welcome-section-actions">
            <button type="button" class="btn-collapse-chapters" id="toggleChaptersBtn" title="点击收起或展开章节分布">
              <span id="toggleChaptersText">${isChaptersCollapsed ? '展开章节' : '收起章节'}</span>
              <svg id="toggleChaptersIcon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="transform:${isChaptersCollapsed ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.2s ease;"><polyline points="18 15 12 9 6 15"></polyline></svg>
            </button>
          </div>
        </div>
        <div class="welcome-chapters-collapsed-bar" id="chaptersCollapsedBar" style="${isChaptersCollapsed ? '' : 'display:none;'}">
          <span>已收起完整章节分布（共 ${chapters.length} 节，点击展开）</span>
        </div>
        <div class="welcome-chapters-grid ${isChaptersCollapsed ? 'is-collapsed' : ''}" id="welcomeChaptersGrid">
          ${chaptersHtml}
        </div>
      </div>

      <!-- 第四部分：快速切换知识库 (树状空间架构体系) -->
      <div class="welcome-section welcome-switch-section" id="homeSectionRepos">
        <div class="welcome-section-header">
          <div class="welcome-section-title-wrap">
            <div class="welcome-section-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>
              <span>快速切换知识库体系</span>
            </div>
            <span class="welcome-section-subtitle">知识库集群空间树 · 支持跨仓库一键秒级穿梭</span>
          </div>
          <div class="welcome-section-actions">
            <span class="welcome-repo-count-badge">共挂载 ${state.repos.length} 个独立知识库空间</span>
          </div>
        </div>
        <div class="welcome-repo-tree-card">
          <div class="repo-tree-root">
            <span class="repo-tree-root-icon">🏛️</span>
            <div class="repo-tree-root-info">
              <span class="repo-tree-root-title">DocLens 本地知识库集群网络 (Cluster)</span>
              <span class="repo-tree-root-desc">全局多库独立索引与统一穿梭管理</span>
            </div>
          </div>
          <div class="repo-tree-branches">
            ${repoTreeBranchesHtml}
          </div>
        </div>
      </div>
    </div>
  `;

  // 绑定事件：继续阅读
  if (lastRead) {
    const continueBtn = document.getElementById('continueReadBtn');
    if (continueBtn) {
      continueBtn.addEventListener('click', () => routeTo(lastRead.path));
    }
    const lastReadLink = document.getElementById('lastReadLink');
    if (lastReadLink) {
      lastReadLink.addEventListener('click', (e) => {
        e.preventDefault();
        routeTo(lastRead.path);
      });
    }
    const locateBtn = document.getElementById('locateInTreeBtn');
    if (locateBtn) {
      locateBtn.addEventListener('click', () => {
        expandPathToNode(lastRead.path);
        if (window.innerWidth <= 900) openMobileSidebar();
      });
    }
  }

  // 绑定事件：最近生成与更新卡片直达
  document.querySelectorAll('.welcome-recent-card').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const p = item.getAttribute('data-path');
      if (p) routeTo(p);
    });
  });

  // 异步通过 /api/recent 再次校准最新落盘文章，确保毫秒级与磁盘保持 100% 同步
  fetchRecentDocsForDashboard(currentRepo.ID, cleanPrefix);

  // 绑定事件：即时过滤最近生成与更新文章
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
          noMatchEl.style.cssText = 'grid-column:1/-1;padding:26px 16px;text-align:center;font-size:13px;color:var(--text-muted);background:var(--bg-subtle);border-radius:var(--radius-md);border:1px dashed var(--border-default);';
          recentGrid.appendChild(noMatchEl);
        }
        noMatchEl.innerHTML = `
          未在近期文章中找到 "${escapeHtml(q)}"
          <button type="button" class="btn btn-sm btn-primary" id="openGlobalSearchWithQuery" style="margin-left:10px;padding:4px 10px;font-size:12px;">在全库中深入检索 (⌘K)</button>
        `;
        const openBtn = document.getElementById('openGlobalSearchWithQuery');
        if (openBtn) {
          openBtn.addEventListener('click', () => openQuickSearchModal(q));
        }
      } else if (noMatchEl) {
        noMatchEl.remove();
      }
    });

    if (recentClearFilterBtn) {
      recentClearFilterBtn.addEventListener('click', () => {
        recentFilterInput.value = '';
        recentFilterInput.dispatchEvent(new Event('input'));
        recentFilterInput.focus();
      });
    }
  }

  // 绑定事件：收起与展开最近生成与更新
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
    if (toggleRecentText) toggleRecentText.textContent = willCollapse ? '展开' : '收起';
    if (toggleRecentIcon) toggleRecentIcon.style.transform = willCollapse ? 'rotate(180deg)' : 'rotate(0deg)';
    try {
      localStorage.setItem('doc_lens_recent_collapsed_' + currentRepo.ID, willCollapse ? '1' : '0');
    } catch (e) {}
  };

  if (toggleRecentBtn) toggleRecentBtn.addEventListener('click', handleToggleRecent);
  if (recentCollapsedBar) recentCollapsedBar.addEventListener('click', handleToggleRecent);

  // 绑定事件：收起与展开章节分布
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
    if (toggleText) toggleText.textContent = willCollapse ? '展开章节' : '收起章节';
    if (toggleIcon) toggleIcon.style.transform = willCollapse ? 'rotate(180deg)' : 'rotate(0deg)';
    try {
      localStorage.setItem('doc_lens_chapters_collapsed_' + currentRepo.ID, willCollapse ? '1' : '0');
    } catch (e) {}
  };

  if (toggleChaptersBtn) toggleChaptersBtn.addEventListener('click', handleToggleChapters);
  if (chaptersCollapsedBar) chaptersCollapsedBar.addEventListener('click', handleToggleChapters);

  // 绑定事件：章节文章直达
  document.querySelectorAll('.chapter-doc-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const p = item.getAttribute('data-path');
      if (p) routeTo(p);
    });
  });

  // 绑定事件：定位章节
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

  // 绑定事件：切换知识库（在主页直接切换知识库空间，并平滑滚动到顶部，确保极致跟手）
  document.querySelectorAll('.welcome-switch-section .repo-tree-node').forEach(card => {
    card.addEventListener('click', async () => {
      const repoId = card.getAttribute('data-repoid');
      if (!repoId) return;

      // 若是当前仓库空间，平滑滚回顶部即可
      if (state.currentRepo && repoId === state.currentRepo.ID) {
        if (el.contentArea) el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const targetRepo = state.repos.find(r => r.ID === repoId);
      if (!targetRepo) return;

      // 微触感点击动画
      card.style.transform = 'scale(0.98)';
      setTimeout(() => { card.style.transform = ''; }, 120);

      // 切换仓库（不跳转到单篇历史文档，保持在主页视角）
      await selectRepo(repoId, false);
      state.currentDoc = null;
      state.currentPath = targetRepo.RoutePrefix || '/';
      try {
        window.history.pushState(null, '', targetRepo.RoutePrefix || '/');
      } catch (_) {}

      renderWelcomeDashboard();

      // 立即平滑滚动回顶部，上半部分全景、上次阅读、章节分布即时呈现！
      if (el.contentArea) {
        el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });

  // 绑定事件：对外公开分享管理中心交互
  initHomeSharesSection();

  // 8. 构建并渲染主页专属本页导航（第一部分：最近阅读与动态，第二部分：章节导航，第三部分：快速切换知识库空间树）
  buildHomeToc(lastRead, recentDocs, chapters, currentRepo, state.repos);
}
