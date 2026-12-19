import { renderWelcomeDashboard } from './dashboard.js';
import { copyContextForAgent, renderCodeDoc, renderErrorDocument, renderHtmlDoc, renderPdfDoc } from './doc-viewers.js';
import { isFavorite, loadRecentCreated, recordRecentRead, renderFavorites, renderRecentReads, toggleFavorite } from './favorites.js';
import { icon, SVG_ICONS } from './icons.js';
import { renderListenCurrentDocCard } from './listen-queue.js';
import { renderMarkdownDoc, scrollToAnchor } from './markdown.js';
import { openDocMindmap } from './mindmap.js';
import { renderDocPagination } from './pagination.js';
import { cancelBackgroundPrefetch, scheduleSiblingDirectoryPrefetch } from './prefetch.js';
import { openMobileSidebar } from './preferences.js';
import { cacheCurrentDocOffline } from './pwa-offline.js';
import { pushAppHistory, replaceAppHistory, showPwaToast, updatePwaBackBtnVisibility } from './pwa.js';
import { highlightAndScrollToSearchMatch } from './search.js';
import { openShareModal } from './share-admin.js';
import { el, state } from './state.js';
import { expandPathToNode, findRepoForRoute, getExpandedDirs, loadTree, renderRepoDropdownMenu, restoreSidebarScroll } from './tree.js';
import { getSavedScrollPos, saveDocScrollPos } from './user-state.js';
import { copyTextToClipboard, escapeHtml, estimateReadingStats, formatStorageBytes, formatTimeAgo, safeDecodeURIComponent } from './utils.js';

const DOC_STORAGE_PREFIX = 'doc_lens_doc_v2_';
const DOC_REVALIDATE_MS = 20 * 1000;
const MAX_MEMORY_DOC_CACHE = 120;
const MAX_MEMORY_DOC_BYTES = 12 * 1024 * 1024;
const docCacheMeta = new Map();
let memoryDocCacheBytes = 0;

function estimateDocBytes(doc) {
  if (!doc || typeof doc !== 'object') return 0;
  const contentLen = typeof doc.content === 'string' ? doc.content.length * 2 : 0;
  const sizeHint = Number(doc.size || 0);
  return Math.max(contentLen, sizeHint, 256);
}

function getStoredDoc(path) {
  try {
    const raw = sessionStorage.getItem(DOC_STORAGE_PREFIX + path);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data && parsed.ts) {
      return parsed;
    }
  } catch (e) {}
  return null;
}

function saveStoredDoc(path, doc, etag = '') {
  const payload = JSON.stringify({
    ts: Date.now(),
    etag: etag || docCacheMeta.get(path)?.etag || '',
    data: doc
  });
  try {
    sessionStorage.setItem(DOC_STORAGE_PREFIX + path, payload);
  } catch (e) {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(DOC_STORAGE_PREFIX) && k !== (DOC_STORAGE_PREFIX + path)) {
          sessionStorage.removeItem(k);
          break;
        }
      }
      sessionStorage.setItem(DOC_STORAGE_PREFIX + path, payload);
    } catch (err) {}
  }
}

function invalidateDocCache(path) {
  if (state.docCache && state.docCache.has(path)) {
    const prevMeta = docCacheMeta.get(path);
    memoryDocCacheBytes = Math.max(0, memoryDocCacheBytes - (prevMeta?.bytes || 0));
    state.docCache.delete(path);
  }
  docCacheMeta.delete(path);
  if (state.inFlightDocs) state.inFlightDocs.delete(path);
  try {
    sessionStorage.removeItem(DOC_STORAGE_PREFIX + path);
  } catch (e) {}
}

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

  const p = fetch(`/api/content?path=${encodeURIComponent(fullRoute)}`, fetchOpts)
    .then(async res => {
      const respEtag = res.headers?.get('ETag') || etag || '';
      if (res.status === 304) {
        return { notModified: true, doc: null, etag: respEtag };
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || '文件不存在或读取失败');
      }
      const doc = await res.json();
      return { notModified: false, doc, etag: respEtag };
    })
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

function putDocCache(route, doc, etag = '', checkedAt = Date.now()) {
  if (!state.docCache) state.docCache = new Map();
  if (state.docCache.size === 0) {
    memoryDocCacheBytes = 0;
  }
  const prevMeta = docCacheMeta.get(route);
  if (state.docCache.has(route)) {
    memoryDocCacheBytes = Math.max(0, memoryDocCacheBytes - (prevMeta?.bytes || 0));
    state.docCache.delete(route);
  }
  const docBytes = estimateDocBytes(doc);
  state.docCache.set(route, doc);
  memoryDocCacheBytes += docBytes;
  docCacheMeta.set(route, {
    ts: checkedAt,
    etag: etag || prevMeta?.etag || '',
    bytes: docBytes
  });
  while (
    state.docCache.size > MAX_MEMORY_DOC_CACHE ||
    (memoryDocCacheBytes > MAX_MEMORY_DOC_BYTES && state.docCache.size > 1)
  ) {
    const oldestKey = state.docCache.keys().next().value;
    const oldMeta = docCacheMeta.get(oldestKey);
    memoryDocCacheBytes = Math.max(0, memoryDocCacheBytes - (oldMeta?.bytes || 0));
    state.docCache.delete(oldestKey);
    docCacheMeta.delete(oldestKey);
  }
}

export function getMemoryDocEntry(route) {
  if (!route || !state.docCache || !state.docCache.has(route)) return null;
  return {
    doc: state.docCache.get(route),
    meta: docCacheMeta.get(route) || null
  };
}

export function putMemoryDocCache(route, doc, etag = '', checkedAt = Date.now()) {
  putDocCache(route, doc, etag, checkedAt);
}

export function touchMemoryDocCheckedAt(route, etag = '', checkedAt = Date.now()) {
  if (!route || !state.docCache || !state.docCache.has(route)) return;
  const prevMeta = docCacheMeta.get(route) || { bytes: estimateDocBytes(state.docCache.get(route)) };
  docCacheMeta.set(route, {
    ts: checkedAt,
    etag: etag || prevMeta.etag || '',
    bytes: prevMeta.bytes || 0
  });
}

export function isPrimaryDocLoading() {
  return !!state.docAbortController;
}

export function prefetchDocument(fullRoute) {
  if (!fullRoute) return;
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

// =========================================================================
// 阅读区滚动复位器：切换文档时坚决瞬间归零至最开头的最初阅读点，杜绝停留在底部的异常
// =========================================================================
export function resetDocScroll() {
  if (document.activeElement && typeof document.activeElement.blur === 'function') {
    try { document.activeElement.blur(); } catch (e) {}
  }

  if (el.contentArea) {
    el.contentArea.scrollTop = 0;
    el.contentArea.scrollLeft = 0;
  }
  if (typeof window !== 'undefined') {
    try { window.scrollTo(0, 0); } catch (e) {}
  }
  if (document.documentElement) {
    document.documentElement.scrollTop = 0;
  }
  if (document.body) {
    document.body.scrollTop = 0;
  }

  const forceTop = () => {
    if (!window.location.hash) {
      if (el.contentArea && el.contentArea.scrollTop !== 0) {
        el.contentArea.scrollTop = 0;
      }
      if (typeof window !== 'undefined' && window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      if (document.documentElement && document.documentElement.scrollTop !== 0) {
        document.documentElement.scrollTop = 0;
      }
      if (document.body && document.body.scrollTop !== 0) {
        document.body.scrollTop = 0;
      }
    }
  };

  requestAnimationFrame(() => {
    forceTop();
    requestAnimationFrame(forceTop);
  });
  setTimeout(forceTop, 30);
  setTimeout(forceTop, 100);
  setTimeout(forceTop, 250);
}

let progressTrackerBound = false;
let scrollSaveTimer = null;

function updateReadingProgressUI() {
  const bar = document.getElementById('readingProgressBar');
  const fill = document.getElementById('readingProgressFill');
  if (!bar || !fill || !el.contentArea) return;
  const hasDoc = !!(state.currentDoc || state.currentShareDoc);
  const maxScroll = Math.max(0, el.contentArea.scrollHeight - el.contentArea.clientHeight);
  if (!hasDoc || maxScroll < 160) {
    bar.classList.remove('is-visible');
    fill.style.width = '0%';
    return;
  }
  const ratio = Math.min(1, Math.max(0, el.contentArea.scrollTop / maxScroll));
  bar.classList.add('is-visible');
  fill.style.width = (ratio * 100).toFixed(1) + '%';
}

function captureCurrentDocScroll(syncNow = false) {
  if (state.isShareMode || !state.currentDoc || !state.currentPath || !el.contentArea) return;
  const maxScroll = Math.max(0, el.contentArea.scrollHeight - el.contentArea.clientHeight);
  const top = el.contentArea.scrollTop;
  const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, top / maxScroll)) : 0;
  saveDocScrollPos(state.currentPath, top, ratio, syncNow);
}

export function initReadingProgressTracker() {
  if (progressTrackerBound || !el.contentArea) return;
  progressTrackerBound = true;
  el.contentArea.addEventListener('scroll', () => {
    updateReadingProgressUI();
    if (state.isShareMode || !state.currentDoc || !state.currentPath) return;
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => captureCurrentDocScroll(false), 320);
  }, { passive: true });
}

function restoreSavedScrollOrTop(route, options = {}) {
  const { searchQuery = '', searchSnippet = '', resetScroll = false } = options;
  if (searchQuery) {
    requestAnimationFrame(() => {
      highlightAndScrollToSearchMatch(searchQuery, searchSnippet);
      updateReadingProgressUI();
    });
    return;
  }
  if (!resetScroll && typeof window !== 'undefined' && window.location.hash) {
    requestAnimationFrame(() => {
      scrollToAnchor(window.location.hash);
      updateReadingProgressUI();
    });
    return;
  }
  if (!resetScroll && !state.isShareMode) {
    const saved = getSavedScrollPos(route);
    if (saved && saved.top > 120 && saved.ratio > 0.04 && saved.ratio < 0.97 && el.contentArea) {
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
  // P0 绝对优先：切换文档瞬间立刻中止一切后台低优目录预缓，绝不抢占当前文章带宽
  cancelBackgroundPrefetch();
  captureCurrentDocScroll(true);
  const routeOpts = (options && typeof options === 'object') ? options : {};
  const decodedPath = safeDecodeURIComponent(urlPath).replace(/\/+$/, '') || '/';
  const currentUrlPath = safeDecodeURIComponent(window.location.pathname).replace(/\/+$/, '') || '/';
  if (routeOpts.replaceState) {
    replaceAppHistory(decodedPath);
  } else if (pushState) {
    if (decodedPath !== currentUrlPath) {
      pushAppHistory(decodedPath);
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

  const targetRepo = findRepoForRoute(decodedPath);
  if (targetRepo && (!state.currentRepo || state.currentRepo.ID !== targetRepo.ID)) {
    state.currentRepo = targetRepo;
    state.expandedDirs = getExpandedDirs(targetRepo.ID);
    const titleEl = document.getElementById('currentRepoName');
    if (titleEl) titleEl.textContent = targetRepo.Name;
    renderRepoDropdownMenu();
    // 关键优化：目录树并行异步加载，绝不阻塞正文读取
    loadTree(targetRepo.ID);
    loadRecentCreated(targetRepo.ID);
  }

  const cleanPrefix = targetRepo ? '/' + (targetRepo.RoutePrefix || '').replace(/^\/+|\/+$/g, '') : '/';
  if (decodedPath === '/' || decodedPath === cleanPrefix) {
    document.querySelectorAll('.tree-item-row.active').forEach(r => r.classList.remove('active'));
    renderRecentReads();
    renderFavorites();
    renderWelcomeDashboard();
    resetDocScroll();
    return;
  }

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

  const applyDocData = (doc, { etag = '', checkedAt = Date.now(), preserveScroll = false } = {}) => {
    const prevScrollTop = preserveScroll && el.contentArea ? el.contentArea.scrollTop : 0;
    state.currentDoc = doc;
    putDocCache(decodedPath, doc, etag, checkedAt);
    renderDocument(doc);
    recordRecentRead(doc);
    if (preserveScroll) {
      if (el.contentArea) el.contentArea.scrollTop = prevScrollTop;
      updateReadingProgressUI();
    } else {
      restoreSavedScrollOrTop(decodedPath, routeOpts);
    }
    if (!state.isShareMode) {
      scheduleSiblingDirectoryPrefetch(doc, targetRepo);
    }
  };

  // 1. 内存层 / SessionStorage 命中：0ms 秒开；超过 20 秒未校验则后台条件刷新（If-None-Match 304 零重绘）
  let hasLocalDoc = false;
  let prevDoc = null;
  let localEtag = '';
  if (state.docCache.has(decodedPath)) {
    const memDoc = state.docCache.get(decodedPath);
    const meta = docCacheMeta.get(decodedPath);
    prevDoc = memDoc;
    localEtag = meta?.etag || '';
    hasLocalDoc = true;
    applyDocData(memDoc, { etag: localEtag, checkedAt: meta?.ts || 0 });
    if (meta && (Date.now() - meta.ts) < DOC_REVALIDATE_MS) {
      return;
    }
  } else {
    const local = getStoredDoc(decodedPath);
    if (local && local.data) {
      prevDoc = local.data;
      localEtag = local.etag || '';
      hasLocalDoc = true;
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
      revalidate: hasLocalDoc,
      etag: localEtag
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
    }
  } finally {
    if (state.docAbortController === controller) {
      state.docAbortController = null;
    }
  }
}

let closeMoreMenuListener = null;

function closeArticleMoreMenu() {
  const menu = document.getElementById('articleMoreMenu');
  const btn = document.getElementById('docMoreMenuBtn');
  if (menu) menu.style.display = 'none';
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function renderDocument(doc) {
  if (el.articleContainer) el.articleContainer.classList.remove('is-dashboard');
  if (el.articleHeader) el.articleHeader.style.display = 'block';

  updateBreadcrumbs(doc);

  const curLang = (window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh-CN';
  const fullDateStr = new Date((doc.mod_time || 0) * 1000).toLocaleString(curLang, { hour12: false });
  const relTimeStr = formatTimeAgo((doc.mod_time || 0) * 1000);
  const t = window.t || ((k) => k);
  const isMarkdown = doc.type === 'markdown';
  const isPdf = doc.type === 'pdf';

  const metaParts = [
    `<span class="article-meta-item" title="${escapeHtml(fullDateStr)}">${SVG_ICONS.clock}<span>${escapeHtml(t('article.updatedAgo', { time: relTimeStr }))}</span></span>`
  ];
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
  const canOffline = !state.isShareMode && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !isPdf;
  el.articleActions.innerHTML = `
    <button class="btn-ghost btn-ghost-icon ${fav ? 'btn-favorite-active' : ''}" id="favoriteBtn" title="${escapeHtml(fav ? t('article.unstarDocTitle') : t('article.starDocTitle'))}" aria-label="${escapeHtml(fav ? t('article.unstarDocTitle') : t('article.starDocTitle'))}">
      ${fav ? SVG_ICONS.starFilled : SVG_ICONS.star}
    </button>
    ${isMarkdown ? `
    <button class="btn-ghost btn-mindmap" id="docMindmapBtn" title="${escapeHtml(t('article.mindmapTitle'))}">
      ${SVG_ICONS.mindmap}
      <span class="btn-text-full">${escapeHtml(t('article.mindmap'))}</span>
      <span class="btn-text-short">${escapeHtml(t('article.mindmapShort'))}</span>
    </button>` : ''}
    <button class="btn-ghost btn-share" id="shareDocBtn" title="${escapeHtml(t('article.shareTitle'))}">
      ${SVG_ICONS.share}
      <span class="btn-text-full">${escapeHtml(t('article.share'))}</span>
      <span class="btn-text-short">${escapeHtml(t('article.shareShort'))}</span>
    </button>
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
    document.getElementById('docMindmapBtn')?.addEventListener('click', () => openDocMindmap(doc));
  }
  renderListenCurrentDocCard();

  if (el.mobileMindmapBtn) {
    el.mobileMindmapBtn.style.display = isMarkdown ? 'inline-flex' : 'none';
  }

  document.getElementById('favoriteBtn')?.addEventListener('click', () => toggleFavorite(doc));
  document.getElementById('shareDocBtn')?.addEventListener('click', () => openShareModal(doc));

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

  let isRawMode = false;
  document.getElementById('moreToggleRawBtn')?.addEventListener('click', () => {
    closeArticleMoreMenu();
    isRawMode = !isRawMode;
    const label = document.getElementById('moreToggleRawLabel');
    if (label) label.textContent = isRawMode ? t('article.viewRendered') : t('article.viewRawSource');
    if (isRawMode) {
      el.articleBody.innerHTML = `<pre class="raw-source-pre"><code class="language-markdown">${escapeHtml(doc.content || '')}</code></pre>`;
      if (window.Prism) {
        const codeEl = el.articleBody.querySelector('code');
        if (codeEl) {
          try { Prism.highlightElement(codeEl); } catch (_) {}
        }
      }
    } else {
      renderMarkdownDoc(doc.content, doc.frontmatter, doc.raw_frontmatter);
    }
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
    cacheCurrentDocOffline();
  });

  document.getElementById('morePrintBtn')?.addEventListener('click', () => {
    closeArticleMoreMenu();
    window.print();
  });

  if (doc.type === 'markdown') {
    renderMarkdownDoc(doc.content, doc.frontmatter, doc.raw_frontmatter);
  } else if (doc.type === 'pdf') {
    renderPdfDoc('/raw' + doc.path, doc.rel_path || doc.path);
  } else if (doc.type === 'html') {
    renderHtmlDoc(doc.path, doc.content);
  } else {
    renderCodeDoc(doc.content, doc.path);
  }

  renderDocPagination();
}

function updateBreadcrumbs(doc) {
  if (!el.headerBreadcrumbs) return;
  const t = window.t || ((k) => k);
  const parts = (doc.rel_path || '').split('/').filter(Boolean);
  const repoName = doc.repo_name || (state.currentRepo ? state.currentRepo.Name : t('header.repoBreadcrumb'));
  const cleanPrefix = '/' + (state.currentRepo?.RoutePrefix || doc.repo_prefix || '').replace(/^\/+|\/+$/g, '');

  let html = `
    <span class="breadcrumb-item breadcrumb-home" id="breadcrumbHomeBtn" title="${escapeHtml(t('article.breadcrumbHomeTitle', { repo: repoName }))}" role="button" tabindex="0">
      ${icon('home', { size: 13 })}
      <span>${escapeHtml(repoName)}</span>
    </span>
  `;

  parts.forEach((p, idx) => {
    html += `<span class="breadcrumb-separator">/</span>`;
    if (idx === parts.length - 1) {
      html += `<span class="breadcrumb-current" id="breadcrumbCurrentBtn" title="${escapeHtml(t('article.breadcrumbTopTitle', { name: p }))}" role="button" tabindex="0">${escapeHtml(p)}</span>`;
    } else {
      const dirRelPath = parts.slice(0, idx + 1).join('/');
      html += `<span class="breadcrumb-item breadcrumb-folder" data-dir="${escapeHtml(dirRelPath)}" title="${escapeHtml(t('article.breadcrumbFolderTitle', { name: p }))}" role="button" tabindex="0">${escapeHtml(p)}</span>`;
    }
  });

  el.headerBreadcrumbs.innerHTML = html;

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
      const targetPath = cleanPrefix ? `${cleanPrefix}/${dirRelPath}` : `/${dirRelPath}`;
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

export { copyContextForAgent, renderCodeDoc, renderHtmlDoc, renderPdfDoc };
