import { renderWelcomeDashboard } from './dashboard.js';
import { isFavorite, loadRecentCreated, recordRecentRead, renderFavorites, renderRecentReads, toggleFavorite } from './favorites.js';
import { SVG_ICONS } from './icons.js';
import { renderListenCurrentDocCard } from './listen-queue.js';
import { enhanceCodeBlocksAsync, getLanguageInfo, renderMarkdownDoc } from './markdown.js';
import { openDocMindmap } from './mindmap.js';
import { renderDocPagination } from './pagination.js';
import { cancelBackgroundPrefetch, scheduleSiblingDirectoryPrefetch } from './prefetch.js';
import { openMobileSidebar } from './preferences.js';
import { showPwaToast, updatePwaBackBtnVisibility } from './pwa.js';
import { openShareModal } from './share-admin.js';
import { el, state } from './state.js';
import { expandPathToNode, findRepoForRoute, getExpandedDirs, loadTree, renderRepoDropdownMenu, restoreSidebarScroll } from './tree.js';
import { copyTextToClipboard, escapeHtml, safeDecodeURIComponent } from './utils.js';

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
  if (el.articleHeader) el.articleHeader.style.display = 'block';
  if (el.articlePath) el.articlePath.textContent = path;
  if (el.articleTypePill) el.articleTypePill.style.display = 'none';
  if (el.articleMeta) {
    el.articleMeta.innerHTML = `<span class="article-meta-item">⏳ 读取中...</span>`;
  }
  if (el.articleActions) el.articleActions.innerHTML = '';
  if (el.tocList) el.tocList.innerHTML = '<div class="section-empty-hint">目录解析中...</div>';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '<div class="section-empty-hint">目录解析中...</div>';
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

export async function routeTo(urlPath, pushState = true) {
  // P0 绝对优先：切换文档瞬间立刻中止一切后台低优目录预缓，绝不抢占当前文章带宽
  cancelBackgroundPrefetch();
  const decodedPath = safeDecodeURIComponent(urlPath).replace(/\/+$/, '') || '/';
  if (pushState) {
    history.pushState(null, '', decodedPath);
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
    if (el.repoSelect) el.repoSelect.value = targetRepo.ID;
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
    } else {
      resetDocScroll();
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

export function renderDocument(doc) {
  if (el.articleHeader) el.articleHeader.style.display = 'block';

  updateBreadcrumbs(doc);

  if (el.articlePath) el.articlePath.textContent = doc.path;
  if (el.articleTypePill) el.articleTypePill.style.display = 'none';

  const curLang = (window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh-CN';
  const dateStr = new Date(doc.mod_time * 1000).toLocaleString(curLang, { hour12: false });
  const linesText = window.t ? window.t('article.lines') : '行';
  el.articleMeta.innerHTML = `
    <span class="article-meta-item">📅 ${dateStr}</span>
    <span class="article-meta-item">📏 ${doc.lines} ${linesText}</span>
    <span class="article-meta-item">🏷️ ${escapeHtml(doc.repo_name)}</span>
  `;

  const fav = isFavorite(doc.path);
  const isMarkdown = doc.type === 'markdown';
  const t = window.t || ((k) => k);
  el.articleActions.innerHTML = `
    ${isMarkdown ? `
    <button class="btn btn-mindmap" id="docMindmapBtn" title="${t('article.mindmapTitle')}">
      ${SVG_ICONS.mindmap}
      <span class="btn-text-full">${t('article.mindmap')}</span>
      <span class="btn-text-short">${t('article.mindmapShort')}</span>
    </button>` : ''}
    <button class="btn ${fav ? 'btn-favorite-active' : ''}" id="favoriteBtn" title="${fav ? t('article.unstarDocTitle') : t('article.starDocTitle')}">
      ${fav ? SVG_ICONS.starFilled : SVG_ICONS.star}
      <span class="btn-text-full">${fav ? t('article.favorited') : t('article.favorite')}</span>
      <span class="btn-text-short">${fav ? t('article.favorited') : t('article.favorite')}</span>
    </button>
    <button class="btn" id="copyLinkBtn" title="${t('article.copyLinkTitle')}">
      ${SVG_ICONS.link}
      <span class="btn-text-full">${t('article.copyLink')}</span>
      <span class="btn-text-short">${t('article.copyLinkShort')}</span>
    </button>
    <button class="btn btn-share" id="shareDocBtn" title="${t('article.shareTitle')}">
      ${SVG_ICONS.share}
      <span class="btn-text-full">${t('article.share')}</span>
      <span class="btn-text-short">${t('article.shareShort')}</span>
    </button>
    ${!state.isShareMode ? `
    <button class="btn" id="copyForAiBtn" title="${t('article.copyForAiTitle')}">
      ${SVG_ICONS.sparkles}
      <span class="btn-text-full">${t('article.copyForAi')}</span>
      <span class="btn-text-short">${t('article.copyForAiShort')}</span>
    </button>` : ''}
  `;

  if (isMarkdown) {
    const mindmapBtn = document.getElementById('docMindmapBtn');
    if (mindmapBtn) {
      mindmapBtn.addEventListener('click', () => {
        openDocMindmap(doc);
      });
    }
  }
  renderListenCurrentDocCard();

  if (el.mobileMindmapBtn) {
    el.mobileMindmapBtn.style.display = isMarkdown ? 'inline-flex' : 'none';
  }

  document.getElementById('favoriteBtn').addEventListener('click', () => {
    toggleFavorite(doc);
  });

  document.getElementById('copyLinkBtn').addEventListener('click', async () => {
    await copyTextToClipboard(window.location.href);
    const b = document.getElementById('copyLinkBtn');
    b.classList.add('copy-success');
    const copiedText = t('article.codeCopied');
    b.innerHTML = `${SVG_ICONS.check} <span class="btn-text-full" style="color:#10b981;">${copiedText}</span><span class="btn-text-short" style="color:#10b981;">${copiedText}</span>`;
    setTimeout(() => {
      b.classList.remove('copy-success');
      b.innerHTML = `${SVG_ICONS.link} <span class="btn-text-full">${t('article.copyLink')}</span><span class="btn-text-short">${t('article.copyLinkShort')}</span>`;
    }, 2000);
  });

  const shareBtn = document.getElementById('shareDocBtn');
  if (shareBtn) {
    shareBtn.addEventListener('click', () => {
      openShareModal(doc);
    });
  }

  const copyForAiBtn = document.getElementById('copyForAiBtn');
  if (copyForAiBtn) {
    copyForAiBtn.addEventListener('click', () => {
      copyContextForAgent(doc, '', copyForAiBtn);
    });
  }

  if (doc.type === 'markdown') {
    renderMarkdownDoc(doc.content, doc.frontmatter, doc.raw_frontmatter);
  } else if (doc.type === 'html') {
    renderHtmlDoc(doc.path, doc.content);
  } else {
    renderCodeDoc(doc.content, doc.path);
  }

  renderDocPagination();
  resetDocScroll();
}

function updateBreadcrumbs(doc) {
  if (!el.headerBreadcrumbs) return;
  const parts = (doc.rel_path || '').split('/').filter(Boolean);
  const repoName = doc.repo_name || (state.currentRepo ? state.currentRepo.Name : '知识库');
  const cleanPrefix = '/' + (state.currentRepo?.RoutePrefix || doc.repo_prefix || '').replace(/^\/+|\/+$/g, '');

  let html = `
    <span class="breadcrumb-item breadcrumb-home" id="breadcrumbHomeBtn" title="返回 ${escapeHtml(repoName)} 概览页" role="button" tabindex="0">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
      <span>${escapeHtml(repoName)}</span>
    </span>
  `;

  parts.forEach((p, idx) => {
    html += `<span class="breadcrumb-separator">/</span>`;
    if (idx === parts.length - 1) {
      html += `<span class="breadcrumb-current" id="breadcrumbCurrentBtn" title="点击回至文档顶部：${escapeHtml(p)}" role="button" tabindex="0">${escapeHtml(p)}</span>`;
    } else {
      const dirRelPath = parts.slice(0, idx + 1).join('/');
      html += `<span class="breadcrumb-item breadcrumb-folder" data-dir="${escapeHtml(dirRelPath)}" title="展开并聚焦目录：${escapeHtml(p)}" role="button" tabindex="0">${escapeHtml(p)}</span>`;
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

function renderErrorDocument(path, errorMsg) {
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  el.articleBody.innerHTML = `
    <div style="padding:48px 16px;text-align:center;background:var(--bg-surface);border:1px solid var(--border-default);border-radius:var(--radius-lg);margin-top:16px;">
      <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="1.8" style="margin-bottom:12px;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
      <h3 style="font-size:17px;font-weight:600;color:var(--text-primary);margin-bottom:8px;">文档未找到或读取异常</h3>
      <p style="font-size:13px;color:var(--text-secondary);max-width:440px;margin:0 auto 14px;line-height:1.5;">${escapeHtml(errorMsg)}</p>
      <div style="font-family:var(--font-mono);font-size:11.5px;color:var(--text-muted);background:var(--bg-subtle);display:inline-block;padding:5px 12px;border-radius:var(--radius-sm);word-break:break-all;">${escapeHtml(path)}</div>
    </div>
  `;
  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';
}

export function renderHtmlDoc(path, content) {
  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
  const rawUrl = '/raw' + path;
  const safeRawUrl = escapeHtml(rawUrl);
  el.articleBody.innerHTML = `
    <div style="margin-bottom:14px;display:flex;gap:10px;">
      <button class="btn btn-primary" id="viewRenderBtn">🌐 安全沙箱预览</button>
      <button class="btn" id="viewSourceBtn">💻 查看网页源码</button>
    </div>
    <div id="htmlContainer">
      <iframe src="${safeRawUrl}" sandbox="allow-scripts allow-forms" style="width:100%;height:75vh;border:1px solid var(--border-default);border-radius:var(--radius-md);background:#ffffff;"></iframe>
    </div>
  `;

  document.getElementById('viewRenderBtn').addEventListener('click', () => {
    document.getElementById('htmlContainer').innerHTML = `<iframe src="${safeRawUrl}" sandbox="allow-scripts allow-forms" style="width:100%;height:75vh;border:1px solid var(--border-default);border-radius:var(--radius-md);background:#ffffff;"></iframe>`;
    document.getElementById('viewRenderBtn').className = 'btn btn-primary';
    document.getElementById('viewSourceBtn').className = 'btn';
  });

  document.getElementById('viewSourceBtn').addEventListener('click', () => {
    document.getElementById('htmlContainer').innerHTML = `<pre style="max-height:75vh;"><code class="language-html">${escapeHtml(content)}</code></pre>`;
    if (window.Prism) Prism.highlightAll();
    document.getElementById('viewSourceBtn').className = 'btn btn-primary';
    document.getElementById('viewRenderBtn').className = 'btn';
  });
}

export function renderCodeDoc(content, path) {
  el.tocList.innerHTML = '';
  el.mobileTocList.innerHTML = '';
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
  const info = getLanguageInfo(path);
  el.articleBody.innerHTML = `
    <pre style="max-height:80vh;"><code class="language-${info.lang}">${escapeHtml(content)}</code></pre>
  `;
  enhanceCodeBlocksAsync(false);
}

export async function copyContextForAgent(doc, selectedQuote = '', triggerBtn = null) {
  const t = window.t || ((k) => k);
  const repoName = (doc && doc.repo_name) || (state.currentRepo && state.currentRepo.Name) || '';
  const relPath = (doc && (doc.rel_path || doc.path)) || state.currentPath || '';
  const docUrl = window.location.href;
  const lines = [];

  if (selectedQuote && selectedQuote.trim()) {
    lines.push(t('pwa.aiPromptQuoteHeader'));
    if (repoName) lines.push(t('pwa.aiPromptRepo', { val: repoName }));
    if (relPath) lines.push(t('pwa.aiPromptPath', { val: relPath }));
    lines.push(t('pwa.aiPromptUrl', { val: docUrl }));
    lines.push('');
    lines.push(`> ${selectedQuote.trim().replace(/\n/g, '\n> ')}`);
  } else {
    lines.push(t('pwa.aiPromptDocHeader'));
    if (repoName) lines.push(t('pwa.aiPromptRepo', { val: repoName }));
    if (relPath) lines.push(t('pwa.aiPromptPath', { val: relPath }));
    lines.push(t('pwa.aiPromptUrl', { val: docUrl }));
  }

  const ok = await copyTextToClipboard(lines.join('\n'));
  if (ok) {
    if (triggerBtn) {
      const copiedText = t('article.codeCopied');
      triggerBtn.classList.add('copy-success');
      triggerBtn.innerHTML = `${SVG_ICONS.check} <span class="btn-text-full" style="color:#10b981;">${copiedText}</span><span class="btn-text-short" style="color:#10b981;">${copiedText}</span>`;
      setTimeout(() => {
        triggerBtn.classList.remove('copy-success');
        triggerBtn.innerHTML = `${SVG_ICONS.sparkles} <span class="btn-text-full">${t('article.copyForAi')}</span><span class="btn-text-short">${t('article.copyForAiShort')}</span>`;
      }, 2000);
    }
    if (typeof showPwaToast === 'function') {
      showPwaToast(selectedQuote ? t('pwa.aiCopiedQuoteToast') : t('pwa.aiCopiedDocToast'), 2800);
    }
  } else if (typeof showPwaToast === 'function') {
    showPwaToast(t('pwa.copyFailToast'));
  }
  return ok;
}
