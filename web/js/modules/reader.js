import { fetchDocumentContent } from './api.js';
import { renderGlobalDesk } from './desk.js';
import {
  clearMemoryDocCache,
  DOC_REVALIDATE_MS,
  getMemoryDocEntry,
  getStoredDoc,
  putDocCache,
  putMemoryDocCache,
  saveStoredDoc,
  touchMemoryDocCheckedAt
} from './doc-cache.js';
import { bumpDocScrollResetGen, captureCurrentDocScroll, copyContextForAgent, initReadingProgressTracker, renderCodeDoc, renderErrorDocument, renderHtmlDoc, renderPdfDoc, resetDocScroll, updateReadingProgressUI } from './doc-viewers.js';
import { isFavorite, loadRecentCreated, recordRecentRead, renderFavorites, renderRecentReads, toggleFavorite } from './favorites.js';
import { icon, SVG_ICONS } from './icons.js';
import { renderMarkdownDoc, scrollToAnchor } from './markdown.js';
import { openMobileSidebar } from './preferences.js';
import { pushAppHistory, replaceAppHistory, showPwaToast, updatePwaBackBtnVisibility } from './pwa.js';
import { getSpecialDocKind, parseRepoDisplay, resolveDocDisplayTitle } from './repo-meta.js';
import { el, isLocalFolderActive, state } from './state.js';
import { expandPathToNode, findRepoForRoute, getExpandedDirs, loadTree, renderRepoDropdownMenu, restoreSidebarScroll } from './tree.js';
import { getSavedScrollPos } from './user-state.js';
import { cleanDocTitle, copyTextToClipboard, escapeHtml, estimateReadingStats, formatStorageBytes, formatTimeAgo, joinRoute, safeDecodeURIComponent } from './utils.js';
import { ensureMarkdownDepsLoaded, ensurePrismLoaded, isMarkdownDepsReady } from './vendor-loader.js';
import { isGlobalDeskEnabled, syncWorkspaceSwitcherUI } from './workspace-switcher.js';

let prefetchModLoaded = null;
function cancelBackgroundPrefetchLazy() {
  if (prefetchModLoaded) prefetchModLoaded.cancelBackgroundPrefetch();
}
function scheduleSiblingPrefetchLazy(doc, targetRepo) {
  if (prefetchModLoaded) {
    prefetchModLoaded.scheduleSiblingDirectoryPrefetch(doc, targetRepo);
    return;
  }
  import('./prefetch.js').then((m) => {
    prefetchModLoaded = m;
    if (state.currentDoc === doc) m.scheduleSiblingDirectoryPrefetch(doc, targetRepo);
  }).catch(() => {});
}

function notifyExcerptsLazy() {
  if (state.isShareMode) return;
  import('./excerpts-ui.js').then((m) => {
    m.initExcerptsFeature();
    m.notifyExcerptsDocChanged();
  }).catch(() => {});
}

function renderListenCardLazy() {
  if (el.listenQueueDrawer && el.listenQueueDrawer.style.display !== 'none') {
    import('./listen-queue.js').then((m) => m.renderListenCurrentDocCard()).catch(() => {});
  }
}

export { clearMemoryDocCache, getMemoryDocEntry, putMemoryDocCache, touchMemoryDocCheckedAt };

function fetchDocument(fullRoute, options = {}) {
  const opts = options && typeof options === 'object' && !('aborted' in options)
    ? options
    : { signal: options || null };
  const { signal = null, revalidate = false, etag = '' } = opts;

  if (!state.inFlightDocs) state.inFlightDocs = new Map();
  if (!signal && !revalidate && state.inFlightDocs.has(fullRoute)) {
    return state.inFlightDocs.get(fullRoute);
  }

  const fetchOpts = {};
  if (signal) fetchOpts.signal = signal;
  if (revalidate) {
    fetchOpts.cache = 'no-cache';
    if (etag) {
      fetchOpts.headers = { 'If-None-Match': etag };
    }
  }

  const p = fetchDocumentContent(fullRoute, fetchOpts, etag)
    .finally(() => {
      if (state.inFlightDocs.get(fullRoute) === p) {
        state.inFlightDocs.delete(fullRoute);
      }
    });
  if (!signal && !revalidate) {
    state.inFlightDocs.set(fullRoute, p);
  }
  return p;
}

export function isPrimaryDocLoading() {
  return !!state.docAbortController;
}

export function prefetchDocument(fullRoute) {
  if (!fullRoute) return;
  if (!isMarkdownDepsReady() && !/\.(pdf|html?|png|jpe?g|gif|webp|svg)$/i.test(fullRoute)) {
    ensureMarkdownDepsLoaded().catch(() => {});
  }
  if (state.docCache && state.docCache.has(fullRoute)) return;
  const stored = getStoredDoc(fullRoute);
  if (stored) return;
  if (state.inFlightDocs && state.inFlightDocs.has(fullRoute)) return;

  fetchDocument(fullRoute)
    .then(res => {
      if (res && res.doc) {
        putDocCache(fullRoute, res.doc, res.etag);
        saveStoredDoc(fullRoute, res.doc, res.etag);
      }
    })
    .catch(() => {});
}

export function renderDocumentSkeleton(path, targetRepo) {
  const t = window.t || ((k) => k);
  if (el.articleContainer) el.articleContainer.classList.remove('is-dashboard');
  if (el.articleHeader) el.articleHeader.style.display = 'block';
  if (el.articleMeta) {
    el.articleMeta.innerHTML = `<span class="article-meta-item">${SVG_ICONS.clock}<span>${escapeHtml(t('common.loading'))}</span></span>`;
  }
  if (el.articleActions) el.articleActions.innerHTML = '';
  if (el.tocList) el.tocList.innerHTML = '<div class="section-empty-hint">...</div>';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '<div class="section-empty-hint">...</div>';
  if (el.docPagination) el.docPagination.style.display = 'none';

  updateBreadcrumbs({
    rel_path: path.replace(targetRepo?.RoutePrefix || '', '').replace(/^\/+/, ''),
    repo_name: targetRepo?.Name || '知识库',
    repo_prefix: targetRepo?.RoutePrefix || ''
  });

  if (el.articleBody) {
    el.articleBody.innerHTML = `
      <div class="article-skeleton">
        <div class="article-skeleton-title"></div>
        <div class="article-skeleton-line short"></div>
        <div class="article-skeleton-line"></div>
        <div class="article-skeleton-line medium"></div>
        <div class="article-skeleton-line"></div>
        <div class="article-skeleton-card"></div>
      </div>
    `;
  }
}

function restoreSavedScrollOrTop(route, options = {}) {
  const { searchQuery = '', searchSnippet = '', excerptTarget = null, resetScroll = false, hash = '' } = options;
  if (excerptTarget) {
    bumpDocScrollResetGen();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        import('./excerpts-ui.js').then((m) => m.runExcerptLocateInCurrentDoc(excerptTarget)).catch(() => {});
        updateReadingProgressUI();
      });
    });
    return;
  }
  if (searchQuery) {
    bumpDocScrollResetGen();
    requestAnimationFrame(() => {
      import('./search.js').then((m) => m.highlightAndScrollToSearchMatch(searchQuery, searchSnippet)).catch(() => {});
      updateReadingProgressUI();
    });
    return;
  }
  const targetHash = hash || ((typeof window !== 'undefined' && window.location.hash) ? window.location.hash : '');
  if (!resetScroll && targetHash) {
    bumpDocScrollResetGen();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToAnchor(targetHash);
        updateReadingProgressUI();
      });
    });
    return;
  }
  if (!resetScroll && !state.isShareMode) {
    const saved = getSavedScrollPos(route);
    if (saved && saved.top > 120 && saved.ratio > 0.04 && saved.ratio < 0.97 && el.contentArea) {
      bumpDocScrollResetGen();
      const applyPos = () => {
        if (state.currentPath !== route || !el.contentArea) return;
        const maxScroll = Math.max(0, el.contentArea.scrollHeight - el.contentArea.clientHeight);
        const targetTop = maxScroll > 0 ? Math.min(saved.top, maxScroll) : saved.top;
        el.contentArea.scrollTop = targetTop;
        updateReadingProgressUI();
      };
      requestAnimationFrame(() => {
        applyPos();
        requestAnimationFrame(applyPos);
      });
      setTimeout(applyPos, 160);
      return;
    }
  }
  resetDocScroll();
  requestAnimationFrame(updateReadingProgressUI);
}

export async function routeTo(urlPath, pushState = true, options = {}) {
  // P0 绝对优先：切换文档瞬间立刻中止一切后台低优目录预缓与旧文档高亮监听
  cancelBackgroundPrefetchLazy();
  if (el.articleBody && el.articleBody.querySelector('mark.doc-search-hit, .search-hit-banner')) {
    import('./search.js').then((m) => m.clearSearchHighlights()).catch(() => {});
  }
  captureCurrentDocScroll(true);
  const routeOpts = (options && typeof options === 'object') ? options : {};
  const hashStr = routeOpts.hash ? ('#' + String(routeOpts.hash).replace(/^#/, '')) : '';
  const decodedPath = safeDecodeURIComponent(urlPath).replace(/\/+$/, '') || '/';
  const nextHistoryUrl = decodedPath + hashStr;
  const currentUrlPath = safeDecodeURIComponent(window.location.pathname).replace(/\/+$/, '') || '/';
  if (routeOpts.replaceState) {
    replaceAppHistory(nextHistoryUrl);
  } else if (pushState) {
    if (decodedPath !== currentUrlPath || hashStr) {
      pushAppHistory(nextHistoryUrl);
    } else if (window.location.hash) {
      replaceAppHistory(decodedPath);
    }
  }
  state.currentPath = decodedPath;
  updatePwaBackBtnVisibility();
  state.routeLoadSeq = (state.routeLoadSeq || 0) + 1;
  const loadSeq = state.routeLoadSeq;
  if (state.docAbortController) {
    try { state.docAbortController.abort(); } catch (_) {}
    state.docAbortController = null;
  }

  if (decodedPath === '/' && isGlobalDeskEnabled()) {
    document.querySelectorAll('.tree-item-row.active').forEach(r => r.classList.remove('active'));
    state.isGlobalDesk = true;
    state.currentDoc = null;
    renderRepoDropdownMenu();
    renderRecentReads();
    renderFavorites();
    renderGlobalDesk();
    resetDocScroll();
    return;
  }

  const targetRepo = findRepoForRoute(decodedPath);
  const cleanPrefix = targetRepo ? '/' + (targetRepo.RoutePrefix || '').replace(/^\/+|\/+$/g, '') : '/';
  const isMonographHome = decodedPath === '/' || decodedPath === cleanPrefix;
  const repoChanged = Boolean(targetRepo && (!state.currentRepo || state.currentRepo.ID !== targetRepo.ID));
  const needsTreeLoad = Boolean(targetRepo && (repoChanged || !state.treeData));
  if (repoChanged) {
    state.currentRepo = targetRepo;
    state.treeData = null;
    state.expandedDirs = getExpandedDirs(targetRepo.ID);
    const titleEl = document.getElementById('currentRepoName');
    if (titleEl) titleEl.textContent = parseRepoDisplay(targetRepo).shortName;
  }

  if (isMonographHome) {
    if (needsTreeLoad && targetRepo) {
      loadTree(targetRepo.ID);
      if (state.activeSidebarTab === 'recent') loadRecentCreated(targetRepo.ID);
    }
    state.isGlobalDesk = false;
    document.querySelectorAll('.tree-item-row.active').forEach(r => r.classList.remove('active'));
    renderRepoDropdownMenu();
    renderRecentReads();
    renderFavorites();
    import('./dashboard.js').then((m) => m.renderWelcomeDashboard()).catch(() => {});
    resetDocScroll();
    return;
  }

  let deferredTreeScheduled = false;
  const scheduleDeferredRepoTree = () => {
    if (deferredTreeScheduled || !needsTreeLoad || !targetRepo) return;
    deferredTreeScheduled = true;
    const repoId = targetRepo.ID;
    const run = () => {
      if (!state.currentRepo || state.currentRepo.ID !== repoId) return;
      loadTree(repoId);
      if (state.activeSidebarTab === 'recent') loadRecentCreated(repoId);
    };
    const sidebarHidden = typeof window !== 'undefined' && window.innerWidth <= 900 && (!el.sidebar || !el.sidebar.classList.contains('open'));
    if (sidebarHidden && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 1200 });
    } else {
      setTimeout(run, sidebarHidden ? 240 : 0);
    }
  };

  state.isGlobalDesk = false;
  if (typeof document !== 'undefined' && document.body?.classList) {
    document.body.classList.remove('is-home-view', 'is-global-desk-view', 'desk-sidebar-peek');
  }
  if (el.articleContainer) el.articleContainer.classList.remove('is-global-desk');
  renderRepoDropdownMenu();
  syncWorkspaceSwitcherUI();

  if (targetRepo) {
    try {
      localStorage.setItem('doc_lens_last_active_' + targetRepo.ID, decodedPath);
    } catch (e) {}
  }

  expandPathToNode(decodedPath);
  renderRecentReads();
  renderFavorites();
  restoreSidebarScroll(targetRepo?.ID);

  if (!state.docCache) state.docCache = new Map();
  // 与文档拉取并行预热 markdown-it + DOMPurify，确保正文同步零闪烁渲染
  const mdDepsPromise = ensureMarkdownDepsLoaded();

  const applyDocData = (doc, { etag = '', checkedAt = Date.now(), preserveScroll = false } = {}) => {
    const prevScrollTop = preserveScroll && el.contentArea ? el.contentArea.scrollTop : 0;
    state.currentDoc = doc;
    putDocCache(decodedPath, doc, etag, checkedAt);
    renderDocument(doc);
    notifyExcerptsLazy();
    recordRecentRead(doc);
    if (preserveScroll) {
      if (el.contentArea) el.contentArea.scrollTop = prevScrollTop;
      updateReadingProgressUI();
    } else {
      restoreSavedScrollOrTop(decodedPath, routeOpts);
    }
    if (!state.isShareMode) {
      scheduleDeferredRepoTree();
      scheduleSiblingPrefetchLazy(doc, targetRepo);
    }
  };

  // 1. 内存层 / SessionStorage 命中：0ms 秒开；超过 20 秒未校验则后台条件刷新（If-None-Match 304 零重绘）
  const forceRefresh = Boolean(routeOpts && routeOpts.forceRefresh);
  let hasLocalDoc = false;
  let prevDoc = null;
  let localEtag = '';
  if (!forceRefresh && state.docCache.has(decodedPath)) {
    const memEntry = getMemoryDocEntry(decodedPath);
    const memDoc = memEntry?.doc;
    const meta = memEntry?.meta;
    prevDoc = memDoc;
    localEtag = meta?.etag || '';
    hasLocalDoc = true;
    if (memDoc?.type === 'markdown' && !isMarkdownDepsReady()) await mdDepsPromise;
    if (loadSeq !== state.routeLoadSeq || state.currentPath !== decodedPath) return;
    applyDocData(memDoc, { etag: localEtag, checkedAt: meta?.ts || 0 });
    if (meta && (Date.now() - meta.ts) < DOC_REVALIDATE_MS) {
      return;
    }
  } else if (!forceRefresh) {
    const local = getStoredDoc(decodedPath);
    if (local && local.data) {
      prevDoc = local.data;
      localEtag = local.etag || '';
      hasLocalDoc = true;
      if (local.data?.type === 'markdown' && !isMarkdownDepsReady()) await mdDepsPromise;
      if (loadSeq !== state.routeLoadSeq || state.currentPath !== decodedPath) return;
      applyDocData(local.data, { etag: localEtag, checkedAt: local.ts });
      if (Date.now() - local.ts < DOC_REVALIDATE_MS) {
        return;
      }
    }
  }

  // 2. 若无本地缓存，立刻渲染轻量骨架屏，杜绝界面冻结停滞卡顿感
  if (!hasLocalDoc) {
    renderDocumentSkeleton(decodedPath, targetRepo);
    resetDocScroll();
  }

  // 3. 网络拉取或后台 SWR 校验（携带 AbortController + 序号防并发切换竞态旧覆新）
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  state.docAbortController = controller;
  try {
    const res = await fetchDocument(decodedPath, {
      signal: controller ? controller.signal : null,
      revalidate: hasLocalDoc || forceRefresh,
      etag: forceRefresh ? '' : localEtag
    });
    if (loadSeq !== state.routeLoadSeq || state.currentPath !== decodedPath) {
      return;
    }
    if (res && res.notModified && hasLocalDoc && prevDoc) {
      const nextEtag = res.etag || localEtag;
      putDocCache(decodedPath, prevDoc, nextEtag, Date.now());
      saveStoredDoc(decodedPath, prevDoc, nextEtag);
    } else if (res && res.doc) {
      const nextEtag = res.etag || '';
      saveStoredDoc(decodedPath, res.doc, nextEtag);
      const isUnchanged = hasLocalDoc && prevDoc &&
        prevDoc.mod_time === res.doc.mod_time &&
        prevDoc.size === res.doc.size &&
        prevDoc.content === res.doc.content;
      if (isUnchanged) {
        putDocCache(decodedPath, res.doc, nextEtag, Date.now());
      } else {
        if (res.doc.type === 'markdown' && !isMarkdownDepsReady()) await mdDepsPromise;
        if (loadSeq !== state.routeLoadSeq || state.currentPath !== decodedPath) return;
        applyDocData(res.doc, { etag: nextEtag, checkedAt: Date.now(), preserveScroll: hasLocalDoc });
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return;
    }
    if (loadSeq !== state.routeLoadSeq || state.currentPath !== decodedPath) {
      return;
    }
    if (!hasLocalDoc) {
      if (targetRepo) {
        try { localStorage.removeItem('doc_lens_last_active_' + targetRepo.ID); } catch (e) {}
      }
      renderErrorDocument(decodedPath, err.message);
      resetDocScroll();
      if (routeOpts && routeOpts.excerptTarget) {
        import('./excerpts-ui.js').then((m) => m.handleExcerptDocumentNotFound(routeOpts.excerptTarget)).catch(() => {});
      }
    }
  } finally {
    if (state.docAbortController === controller) {
      state.docAbortController = null;
    }
    scheduleDeferredRepoTree();
  }
}

let closeMoreMenuListener = null;

function closeArticleMoreMenu() {
  const menu = document.getElementById('articleMoreMenu');
  const btn = document.getElementById('docMoreMenuBtn');
  if (menu) menu.style.display = 'none';
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

let currentDocRawMode = false;

export function toggleCurrentDocRawMode() {
  const doc = state.currentDoc;
  if (!doc || doc.type !== 'markdown' || !el.articleBody) return false;
  const t = window.t || ((k) => k);
  currentDocRawMode = !currentDocRawMode;
  const label = document.getElementById('moreToggleRawLabel');
  if (label) label.textContent = currentDocRawMode ? t('article.viewRendered') : t('article.viewRawSource');
  if (currentDocRawMode) {
    el.articleBody.innerHTML = `<pre class="raw-source-pre"><code class="language-markdown">${escapeHtml(doc.content || '')}</code></pre>`;
    const runRawHighlight = () => {
      const codeEl = el.articleBody?.querySelector('code');
      if (window.Prism && codeEl) {
        try { window.Prism.highlightElement(codeEl); } catch (_) {}
      }
    };
    if (window.Prism) runRawHighlight();
    else ensurePrismLoaded().then(runRawHighlight).catch(() => {});
  } else {
    renderMarkdownDoc(doc.content, doc.frontmatter, doc.raw_frontmatter);
  }
  return currentDocRawMode;
}

export function isCurrentDocRawMode() {
  return currentDocRawMode;
}

export function renderDocument(doc) {
  currentDocRawMode = false;
  if (el.articleContainer) el.articleContainer.classList.remove('is-dashboard', 'is-global-desk');
  if (typeof document !== 'undefined' && document.body?.classList) {
    document.body.classList.remove('is-home-view', 'is-global-desk-view', 'desk-sidebar-peek');
  }
  if (el.articleHeader) el.articleHeader.style.display = 'block';

  const brandName = (typeof document !== 'undefined' && document.querySelector('.brand-name')?.textContent?.trim()) || 'DocLens';
  const rawName = (doc.rel_path || doc.path || '').split('/').pop() || '';
  const docDisplayTitle = resolveDocDisplayTitle(rawName, doc.rel_path || doc.path, doc.frontmatter);
  if (typeof document !== 'undefined' && docDisplayTitle) {
    document.title = `${docDisplayTitle} - ${brandName}`;
  }

  updateBreadcrumbs(doc);

  const curLang = (window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh-CN';
  const fullDateStr = new Date((doc.mod_time || 0) * 1000).toLocaleString(curLang, { hour12: false });
  const relTimeStr = formatTimeAgo((doc.mod_time || 0) * 1000);
  const t = window.t || ((k) => k);
  const isMarkdown = doc.type === 'markdown';
  const isPdf = doc.type === 'pdf';
  const specialKind = getSpecialDocKind(rawName);
  const specialNameUpper = String(rawName || '').replace(/\.[^.]+$/, '').toUpperCase();

  const metaParts = [];
  if (specialKind === 'readme') {
    metaParts.push(`<span class="article-special-badge is-readme">${icon('book-open', { size: 12, strokeWidth: 2.1 })}<span>${escapeHtml(t('metaDocs.readmeDocRole'))}</span></span>`);
  } else if (specialKind === 'agents') {
    metaParts.push(`<span class="article-special-badge is-agents">${icon('bot', { size: 12, strokeWidth: 2.1 })}<span>${escapeHtml(t('metaDocs.agentsDocRole', { name: specialNameUpper }))}</span></span>`);
  } else if (specialKind === 'skill') {
    metaParts.push(`<span class="article-special-badge is-skill">${icon('sparkles', { size: 12, strokeWidth: 2.1 })}<span>${escapeHtml(t('metaDocs.skillDocRole', { name: docDisplayTitle }))}</span></span>`);
  }
  metaParts.push(`<span class="article-meta-item" title="${escapeHtml(fullDateStr)}">${SVG_ICONS.clock}<span>${escapeHtml(t('article.updatedAgo', { time: relTimeStr }))}</span></span>`);
  if (isMarkdown) {
    const stats = estimateReadingStats(doc.content || '');
    metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.bookOpen}<span>${escapeHtml(t('article.readingTime', { min: stats.minutes }))}</span></span>`);
    metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${escapeHtml(t('article.wordsCount', { count: stats.chars.toLocaleString() }))}</span>`);
  } else if (isPdf) {
    metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.pdf}<span>PDF · ${escapeHtml(formatStorageBytes(doc.size || 0))}</span></span>`);
  } else {
    metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${doc.lines || 0} ${escapeHtml(t('article.lines'))}</span>`);
    if (doc.size) {
      metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${escapeHtml(formatStorageBytes(doc.size))}</span>`);
    }
  }
  el.articleMeta.innerHTML = metaParts.join('');

  const fav = isFavorite(doc.path);
  const canShare = !state.isShareMode && state.capabilities?.share !== false;
  const canOffline = !state.isShareMode && !isLocalFolderActive() && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !isPdf;
  el.articleActions.innerHTML = `
    ${(specialKind === 'agents' || specialKind === 'skill') && isMarkdown ? `
    <button class="btn-ghost ${specialKind === 'skill' ? 'btn-skill-copy' : 'btn-agents-copy'}" id="copyAgentsRawBtn" title="${escapeHtml(t(specialKind === 'skill' ? 'metaDocs.copyFullSkillTitle' : 'metaDocs.copyFullAgentsTitle'))}">
      ${SVG_ICONS.copy}
      <span>${escapeHtml(t(specialKind === 'skill' ? 'metaDocs.copyFullSkill' : 'metaDocs.copyFullAgents'))}</span>
    </button>` : ''}
    <button class="btn-ghost btn-ghost-icon ${fav ? 'btn-favorite-active' : ''}" id="favoriteBtn" title="${escapeHtml(fav ? t('article.unstarDocTitle') : t('article.starDocTitle'))}" aria-label="${escapeHtml(fav ? t('article.unstarDocTitle') : t('article.starDocTitle'))}">
      ${fav ? SVG_ICONS.starFilled : SVG_ICONS.star}
    </button>
    ${isMarkdown ? `
    <button class="btn-ghost btn-mindmap" id="docMindmapBtn" title="${escapeHtml(t('article.mindmapTitle'))}">
      ${SVG_ICONS.mindmap}
      <span class="btn-text-full">${escapeHtml(t('article.mindmap'))}</span>
      <span class="btn-text-short">${escapeHtml(t('article.mindmapShort'))}</span>
    </button>` : ''}
    ${canShare ? `
    <button class="btn-ghost btn-share" id="shareDocBtn" title="${escapeHtml(t('article.shareTitle'))}">
      ${SVG_ICONS.share}
      <span class="btn-text-full">${escapeHtml(t('article.share'))}</span>
      <span class="btn-text-short">${escapeHtml(t('article.shareShort'))}</span>
    </button>` : ''}
    <div class="article-more-wrap">
      <button class="btn-ghost btn-ghost-icon" id="docMoreMenuBtn" aria-haspopup="true" aria-expanded="false" title="${escapeHtml(t('article.moreActions'))}" aria-label="${escapeHtml(t('article.moreActions'))}">
        ${SVG_ICONS.moreHorizontal}
      </button>
      <div class="article-more-menu" id="articleMoreMenu" style="display:none;" role="menu">
        ${isMarkdown ? `
        <button type="button" class="article-more-item" id="moreToggleRawBtn" role="menuitem">
          ${SVG_ICONS.code}
          <span id="moreToggleRawLabel">${escapeHtml(t('article.viewRawSource'))}</span>
        </button>
        <button type="button" class="article-more-item" id="moreCopyMdBtn" role="menuitem">
          ${SVG_ICONS.copy}
          <span>${escapeHtml(t('article.copyMarkdown'))}</span>
        </button>
        <div class="article-more-divider"></div>` : ''}
        <button type="button" class="article-more-item" id="moreCopyLinkBtn" role="menuitem">
          ${SVG_ICONS.link}
          <span>${escapeHtml(t('article.copyLink'))}</span>
        </button>
        ${!state.isShareMode ? `
        <button type="button" class="article-more-item" id="moreCopyAiBtn" role="menuitem">
          ${SVG_ICONS.sparkles}
          <span>${escapeHtml(t('article.copyForAi'))}</span>
        </button>` : ''}
        ${canOffline ? `
        <button type="button" class="article-more-item" id="moreCacheOfflineBtn" role="menuitem">
          ${SVG_ICONS.download}
          <span>${escapeHtml(t('article.cacheOffline'))}</span>
        </button>` : ''}
        ${!isPdf ? `
        <div class="article-more-divider"></div>
        <button type="button" class="article-more-item" id="morePrintBtn" role="menuitem">
          ${SVG_ICONS.printer}
          <span>${escapeHtml(t('article.printPdf'))}</span>
        </button>` : ''}
      </div>
    </div>
  `;

  if (isMarkdown) {
    document.getElementById('docMindmapBtn')?.addEventListener('click', () => {
      import('./mindmap.js').then((m) => { m.initMindmapEvents(); m.openDocMindmap(doc); }).catch(() => {});
    });
  }
  renderListenCardLazy();

  if (el.mobileMindmapBtn) {
    el.mobileMindmapBtn.style.display = isMarkdown ? 'inline-flex' : 'none';
  }

  document.getElementById('copyAgentsRawBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('copyAgentsRawBtn');
    const ok = await copyTextToClipboard(doc.content || '');
    showPwaToast(ok ? t('article.markdownCopiedToast') : t('pwa.copyFailToast'));
    if (ok && btn) {
      const origHtml = btn.innerHTML;
      btn.innerHTML = `${SVG_ICONS.check}<span>${escapeHtml(t('common.copied'))}</span>`;
      setTimeout(() => {
        if (btn.isConnected) btn.innerHTML = origHtml;
      }, 1800);
    }
  });

  document.getElementById('favoriteBtn')?.addEventListener('click', () => toggleFavorite(doc));
  document.getElementById('shareDocBtn')?.addEventListener('click', () => {
    import('./share-admin.js').then((m) => m.openShareModal(doc)).catch(() => {});
  });

  const moreBtn = document.getElementById('docMoreMenuBtn');
  const moreMenu = document.getElementById('articleMoreMenu');
  if (moreBtn && moreMenu) {
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = moreMenu.style.display === 'none';
      moreMenu.style.display = willOpen ? 'flex' : 'none';
      moreBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
    if (closeMoreMenuListener) {
      document.removeEventListener('click', closeMoreMenuListener);
    }
    closeMoreMenuListener = (e) => {
      const m = document.getElementById('articleMoreMenu');
      const b = document.getElementById('docMoreMenuBtn');
      if (!m || m.style.display === 'none') return;
      if (!m.contains(e.target) && e.target !== b && !(b && b.contains(e.target))) {
        closeArticleMoreMenu();
      }
    };
    document.addEventListener('click', closeMoreMenuListener);
  }

  document.getElementById('moreToggleRawBtn')?.addEventListener('click', () => {
    closeArticleMoreMenu();
    toggleCurrentDocRawMode();
  });

  document.getElementById('moreCopyMdBtn')?.addEventListener('click', async () => {
    closeArticleMoreMenu();
    const ok = await copyTextToClipboard(doc.content || '');
    showPwaToast(ok ? t('article.markdownCopiedToast') : t('pwa.copyFailToast'));
  });

  document.getElementById('moreCopyLinkBtn')?.addEventListener('click', async () => {
    closeArticleMoreMenu();
    const ok = await copyTextToClipboard(window.location.href);
    showPwaToast(ok ? t('article.copyLinkSuccess') : t('pwa.copyFailToast'));
  });

  document.getElementById('moreCopyAiBtn')?.addEventListener('click', () => {
    closeArticleMoreMenu();
    copyContextForAgent(doc, '', null);
  });

  document.getElementById('moreCacheOfflineBtn')?.addEventListener('click', () => {
    closeArticleMoreMenu();
    import('./pwa-offline.js').then((m) => m.cacheCurrentDocOffline()).catch(() => {});
  });

  document.getElementById('morePrintBtn')?.addEventListener('click', () => {
    closeArticleMoreMenu();
    window.print();
  });

  if (doc.type === 'markdown') {
    renderMarkdownDoc(doc.content, doc.frontmatter, doc.raw_frontmatter);
  } else if (doc.type === 'pdf') {
    renderPdfDoc(doc.raw_url || ('/raw' + doc.path), doc.rel_path || doc.path);
  } else if (doc.type === 'html') {
    renderHtmlDoc(doc.path, doc.content, doc.raw_url || '');
  } else {
    renderCodeDoc(doc.content, doc.path);
  }

  if (state.treeData) {
    import('./pagination.js').then((m) => m.renderDocPagination()).catch(() => {});
  }
}

function updateBreadcrumbs(doc) {
  if (!el.headerBreadcrumbs) return;
  const t = window.t || ((k) => k);
  const parts = (doc.rel_path || '').split('/').filter(Boolean);
  const repoObj = state.currentRepo || (doc.repo_id ? state.repos.find((r) => r.ID === doc.repo_id) : null);
  const rawRepoName = doc.repo_name || (repoObj ? repoObj.Name : t('header.repoBreadcrumb'));
  const repoName = parseRepoDisplay({ Name: rawRepoName, ID: doc.repo_id || repoObj?.ID, RoutePrefix: doc.repo_prefix || repoObj?.RoutePrefix }).shortName;
  const cleanPrefix = '/' + (state.currentRepo?.RoutePrefix || doc.repo_prefix || '').replace(/^\/+|\/+$/g, '');
  const multiRepo = isGlobalDeskEnabled();

  let html = `
    ${multiRepo ? `
      <span class="breadcrumb-item breadcrumb-desk" id="breadcrumbDeskBtn" title="${escapeHtml(t('desk.backToDesk'))}" role="button" tabindex="0">
        ${icon('layout-grid', { size: 13 })}
        <span>${escapeHtml(t('desk.shortTitle'))}</span>
      </span>
      <span class="breadcrumb-separator">/</span>
    ` : ''}
    <span class="breadcrumb-item breadcrumb-home" id="breadcrumbHomeBtn" title="${escapeHtml(t('article.breadcrumbHomeTitle', { repo: repoName }))}" role="button" tabindex="0">
      ${icon('home', { size: 13 })}
      <span>${escapeHtml(repoName)}</span>
    </span>
  `;

  parts.forEach((p, idx) => {
    html += `<span class="breadcrumb-separator">/</span>`;
    if (idx === parts.length - 1) {
      html += `<span class="breadcrumb-current" id="breadcrumbCurrentBtn" data-full-title="${escapeHtml(p)}" data-tooltip-placement="bottom" role="button" tabindex="0">${escapeHtml(p)}</span>`;
    } else {
      const dirRelPath = parts.slice(0, idx + 1).join('/');
      html += `<span class="breadcrumb-item breadcrumb-folder" data-dir="${escapeHtml(dirRelPath)}" title="${escapeHtml(t('article.breadcrumbFolderTitle', { name: p }))}" role="button" tabindex="0">${escapeHtml(p)}</span>`;
    }
  });

  el.headerBreadcrumbs.innerHTML = html;

  const deskBtn = document.getElementById('breadcrumbDeskBtn');
  if (deskBtn) {
    const goDesk = (e) => {
      e.preventDefault();
      routeTo('/', true);
    };
    deskBtn.addEventListener('click', goDesk);
    deskBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') goDesk(e);
    });
  }

  const homeBtn = document.getElementById('breadcrumbHomeBtn');
  if (homeBtn) {
    const goHome = (e) => {
      e.preventDefault();
      routeTo(cleanPrefix || '/', true);
    };
    homeBtn.addEventListener('click', goHome);
    homeBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') goHome(e);
    });
  }

  el.headerBreadcrumbs.querySelectorAll('.breadcrumb-folder').forEach(folderEl => {
    const clickFolder = (e) => {
      e.preventDefault();
      const dirRelPath = folderEl.getAttribute('data-dir');
      if (!dirRelPath) return;
      const targetPath = joinRoute(cleanPrefix, dirRelPath);
      expandPathToNode(targetPath);
      if (window.innerWidth <= 900 && typeof openMobileSidebar === 'function') {
        openMobileSidebar();
      }
    };
    folderEl.addEventListener('click', clickFolder);
    folderEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') clickFolder(e);
    });
  });

  const currentBtn = document.getElementById('breadcrumbCurrentBtn');
  if (currentBtn) {
    const scrollToTop = (e) => {
      e.preventDefault();
      if (el.contentArea) {
        el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    currentBtn.addEventListener('click', scrollToTop);
    currentBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') scrollToTop(e);
    });
  }
}

export { copyContextForAgent, initReadingProgressTracker, renderCodeDoc, renderHtmlDoc, renderPdfDoc, resetDocScroll };
