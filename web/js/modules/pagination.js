import { icon } from './icons.js';
import { prefetchDocument, routeTo } from './reader.js';
import { resolveDocDisplayTitle } from './repo-meta.js';
import { el, state } from './state.js';
import { getStoredTree, loadTree } from './tree.js';
import { cleanDocTitle, escapeHtml, joinRoute, safeDecodeURIComponent } from './utils.js';

const flattenedDocListCache = new WeakMap();
let paginationSeq = 0;

export function getFlattenedDocList(rootNode, routePrefix) {
  if (!rootNode) return [];
  const cleanPrefix = '/' + (routePrefix || '').replace(/^\/+|\/+$/g, '');
  let byPrefix = flattenedDocListCache.get(rootNode);
  if (byPrefix && byPrefix.has(cleanPrefix)) {
    return byPrefix.get(cleanPrefix);
  }

  const docs = [];
  function walk(node) {
    if (!node) return;
    if (!node.is_dir) {
      const fullRoute = joinRoute(cleanPrefix, node.path);
      docs.push({
        name: node.name,
        path: node.path,
        fullRoute: fullRoute,
        ext: node.ext || ''
      });
      return;
    }
    if (node.children && Array.isArray(node.children)) {
      node.children.forEach(walk);
    }
  }

  if (rootNode.children && Array.isArray(rootNode.children)) {
    rootNode.children.forEach(walk);
  } else if (!rootNode.is_dir) {
    walk(rootNode);
  }
  if (!byPrefix) {
    byPrefix = new Map();
    flattenedDocListCache.set(rootNode, byPrefix);
  }
  byPrefix.set(cleanPrefix, docs);
  return docs;
}

function updateHeaderPaginationButtons(prevDoc, nextDoc) {
  const oldGroup = document.getElementById('headerDocNavGroup');
  if (oldGroup) oldGroup.remove();

  if (!prevDoc && !nextDoc) return;
  if (!el.articleActions) return;

  const navGroup = document.createElement('div');
  navGroup.className = 'header-doc-nav-group';
  navGroup.id = 'headerDocNavGroup';

  const t = window.t || ((k) => k);
  let prevBtnHtml = '';
  if (prevDoc) {
    const prevLabel = t('article.prevDoc');
    const prevTitle = resolveDocDisplayTitle(prevDoc.name, prevDoc.path || prevDoc.fullRoute);
    prevBtnHtml = `
      <button class="btn-ghost btn-ghost-icon header-nav-btn" id="headerPrevDocBtn" aria-label="${escapeHtml(prevLabel)}: ${escapeHtml(prevTitle)}" title="${escapeHtml(prevLabel)}: ${escapeHtml(prevTitle)}">
        ${icon('chevron-left', { size: 14, strokeWidth: 2.2 })}
      </button>
    `;
  }

  let nextBtnHtml = '';
  if (nextDoc) {
    const nextLabel = t('article.nextDoc');
    const nextTitle = resolveDocDisplayTitle(nextDoc.name, nextDoc.path || nextDoc.fullRoute);
    nextBtnHtml = `
      <button class="btn-ghost btn-ghost-icon header-nav-btn" id="headerNextDocBtn" aria-label="${escapeHtml(nextLabel)}: ${escapeHtml(nextTitle)}" title="${escapeHtml(nextLabel)}: ${escapeHtml(nextTitle)}">
        ${icon('chevron-right', { size: 14, strokeWidth: 2.2 })}
      </button>
    `;
  }

  navGroup.innerHTML = prevBtnHtml + nextBtnHtml;
  el.articleActions.insertBefore(navGroup, el.articleActions.firstChild);

  if (prevDoc) {
    const btn = document.getElementById('headerPrevDocBtn');
    if (btn) {
      btn.addEventListener('pointerenter', () => prefetchDocument(prevDoc.fullRoute), { once: true });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (document.activeElement) document.activeElement.blur();
        routeTo(prevDoc.fullRoute, true, { resetScroll: true });
      });
    }
  }

  if (nextDoc) {
    const btn = document.getElementById('headerNextDocBtn');
    if (btn) {
      btn.addEventListener('pointerenter', () => prefetchDocument(nextDoc.fullRoute), { once: true });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (document.activeElement) document.activeElement.blur();
        routeTo(nextDoc.fullRoute, true, { resetScroll: true });
      });
    }
  }
}

export async function renderDocPagination() {
  if (!el.docPagination) return;
  if (!state.currentDoc || !state.currentRepo || state.currentPath === '/' || state.currentPath === '/' + (state.currentRepo.RoutePrefix || '').replace(/^\/+|\/+$/g, '')) {
    el.docPagination.style.display = 'none';
    el.docPagination.innerHTML = '';
    updateHeaderPaginationButtons(null, null);
    return;
  }

  const seq = ++paginationSeq;
  const repoId = state.currentRepo.ID;
  let tree = state.treeData;
  if (!tree && state.repoTreeCache && state.repoTreeCache.has(repoId)) {
    tree = state.repoTreeCache.get(repoId);
  }
  // 1. 若当前内存中尚未加载树，从 SessionStorage 或异步加载中获取，绝不草率退出
  if (!tree) {
    const local = getStoredTree(repoId);
    if (local && local.data) {
      tree = local.data;
      state.treeData = tree;
    }
  }
  if (!tree && typeof loadTree === 'function') {
    try {
      await loadTree(repoId);
      if (seq !== paginationSeq || !state.currentRepo || state.currentRepo.ID !== repoId || !state.currentDoc) return;
      tree = state.treeData;
    } catch (e) {}
  }
  if (seq !== paginationSeq) return;
  if (!tree) {
    el.docPagination.style.display = 'none';
    return;
  }

  const docs = getFlattenedDocList(tree, state.currentRepo.RoutePrefix);
  if (!docs || docs.length <= 1) {
    el.docPagination.style.display = 'none';
    el.docPagination.innerHTML = '';
    updateHeaderPaginationButtons(null, null);
    return;
  }

  // 2. 全向归一化路径比对器，支持各种 URL、相对路径、省略 .md、目录 README 匹配
  const normalizeForMatch = (p) => {
    if (!p) return '';
    return safeDecodeURIComponent(p)
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/README\.md$/i, '')
      .replace(/\/index\.md$/i, '')
      .replace(/\.(md|markdown|html)$/i, '')
      .toLowerCase();
  };

  const target1 = normalizeForMatch(state.currentPath);
  const target2 = normalizeForMatch(state.currentDoc?.path);
  const target3 = normalizeForMatch(state.currentDoc?.rel_path);

  let currIdx = docs.findIndex(d => {
    const dFull = safeDecodeURIComponent(d.fullRoute || '').replace(/\/+$/, '');
    const dPath = safeDecodeURIComponent(d.path || '').replace(/^\/+|\/+$/g, '');

    // 严格全等命中
    if (state.currentPath && dFull === state.currentPath) return true;
    if (state.currentDoc) {
      if (state.currentDoc.rel_path && (dPath === state.currentDoc.rel_path || dPath === safeDecodeURIComponent(state.currentDoc.rel_path))) return true;
      if (state.currentDoc.path && (dFull === state.currentDoc.path || dPath === state.currentDoc.path)) return true;
    }

    // 归一化模糊命中（忽略 .md, README.md, 大小写, 编码差异）
    const normFull = normalizeForMatch(dFull);
    const normPath = normalizeForMatch(dPath);

    if (target1 && (normFull === target1 || normPath === target1)) return true;
    if (target2 && (normFull === target2 || normPath === target2)) return true;
    if (target3 && (normFull === target3 || normPath === target3)) return true;

    return false;
  });

  if (currIdx === -1) {
    state.prevDoc = null;
    state.nextDoc = null;
    el.docPagination.style.display = 'none';
    el.docPagination.innerHTML = '';
    updateHeaderPaginationButtons(null, null);
    return;
  }

  const prevDoc = currIdx > 0 ? docs[currIdx - 1] : null;
  const nextDoc = currIdx < docs.length - 1 ? docs[currIdx + 1] : null;
  state.prevDoc = prevDoc;
  state.nextDoc = nextDoc;

  // 3. 同时更新顶部工具栏快捷翻页按钮（双导轨设计）
  updateHeaderPaginationButtons(prevDoc, nextDoc);

  if (!prevDoc && !nextDoc) {
    el.docPagination.style.display = 'none';
    el.docPagination.innerHTML = '';
    return;
  }

  // 4. 渲染文章底部大卡片
  const t = window.t || ((k) => k);
  const prevLabel = t('article.prevDoc');
  const nextLabel = t('article.nextDoc');
  let html = '';
  if (prevDoc) {
    const prevTitle = resolveDocDisplayTitle(prevDoc.name, prevDoc.path || prevDoc.fullRoute);
    html += `
      <div class="doc-pagination-card-wrapper doc-pagination-prev-wrapper">
        <a href="${escapeHtml(prevDoc.fullRoute)}" class="doc-pagination-card doc-pagination-prev" title="${escapeHtml(prevLabel)}: ${escapeHtml(prevTitle)}">
          <div class="doc-pagination-header">
            ${icon('arrow-left', { size: 14, strokeWidth: 2.5, className: 'doc-pagination-arrow' })}
            <span class="doc-pagination-label">${escapeHtml(prevLabel)}</span>
          </div>
          <div class="doc-pagination-title">${escapeHtml(prevTitle)}</div>
        </a>
      </div>
    `;
  } else {
    html += `<div class="doc-pagination-spacer"></div>`;
  }

  if (nextDoc) {
    const nextTitle = resolveDocDisplayTitle(nextDoc.name, nextDoc.path || nextDoc.fullRoute);
    html += `
      <div class="doc-pagination-card-wrapper doc-pagination-next-wrapper">
        <a href="${escapeHtml(nextDoc.fullRoute)}" class="doc-pagination-card doc-pagination-next" title="${escapeHtml(nextLabel)}: ${escapeHtml(nextTitle)}">
          <div class="doc-pagination-header">
            <span class="doc-pagination-label">${escapeHtml(nextLabel)}</span>
            ${icon('arrow-right', { size: 14, strokeWidth: 2.5, className: 'doc-pagination-arrow' })}
          </div>
          <div class="doc-pagination-title">${escapeHtml(nextTitle)}</div>
        </a>
      </div>
    `;
  }

  el.docPagination.innerHTML = html;
  el.docPagination.style.display = 'grid';

  el.docPagination.querySelectorAll('.doc-pagination-card').forEach(card => {
    const targetRoute = card.getAttribute('href');
    card.addEventListener('pointerenter', () => {
      prefetchDocument(targetRoute);
    }, { once: true });
    card.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (document.activeElement) document.activeElement.blur();
      routeTo(targetRoute, true, { resetScroll: true });
    });
  });
}
