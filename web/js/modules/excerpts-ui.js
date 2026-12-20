import { searchDocuments } from './api.js';
import { clearDocExcerptMarks, clearTransientExcerptFlash, extractSelectionAnchors, locateAndFlashExcerpt, renderDocExcerptMarks } from './excerpt-locator.js';
import { initExcerptPenMode, syncExcerptPenModeUI } from './excerpt-pen-mode.js';
import { hideExcerptMarkPopover, openExcerptMarkPopover } from './excerpt-popover.js';
import {
  buildExcerptsPromptForAi, createExcerpt, deleteExcerpt, filterExcerpts, flushPendingServerOps,
  formatExcerptsAsMarkdown, getAllExcerpts, getDocExcerpts, getExcerptRuntimeMode, getPendingServerOpsCount,
  getPreferredExcerptStyle, getUnbackedLocalCount, importExcerptsFromJsonText, isExcerptsEnabled, loadExcerpts,
  markLocalExported, relinkExcerptsRoute, resolveSidePanelExcerptContext, serializeExcerptsBackupJson,
  setPreferredExcerptStyle, subscribeExcerpts, summarizeExcerptCounts, updateExcerpt
} from './excerpts-store.js';
import { icon } from './icons.js';
import { closeAllModals, closeModal, openModal } from './preferences.js';
import { showPwaToast } from './pwa.js';
import { routeTo } from './reader.js';
import { el, state } from './state.js';
import { cleanDocTitle, copyTextToClipboard, escapeHtml, formatTimeAgo, joinRoute } from './utils.js';

let activeTocTab = 'toc'; // 'toc' | 'excerpts'
let activeMobileTocTab = 'toc';
let hubFilterQuery = '';
let hubFilterRepo = '';
let hubFilterDocRoute = '';
let hubFilterScope = 'all'; // 'all' | 'current' | 'noted'
let editingExcerptId = '';
let lastMarksSignature = '';
let deferredMarksTimer = null;
let initialized = false;

function t(key, vars) {
  return (typeof window !== 'undefined' && typeof window.t === 'function')
    ? window.t(key, vars)
    : key;
}

function downloadTextFile(filename, text, mimeType = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 200);
}

function buildDateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

export function clearExcerptFallbackBanner() {
  if (!el.articleBody) return;
  el.articleBody.querySelectorAll('.excerpt-fallback-banner').forEach((n) => n.remove());
}

function renderExcerptFallbackBanner({ tone = 'info', message = '', actionLabel = '', onAction = null }) {
  clearExcerptFallbackBanner();
  if (!el.articleBody || !message) return;
  const banner = document.createElement('div');
  banner.className = `excerpt-fallback-banner is-${tone}`;
  banner.setAttribute('role', 'status');
  banner.innerHTML = `
    <span class="excerpt-fallback-msg">${icon('info', 14)}<span>${escapeHtml(message)}</span></span>
    <div class="excerpt-fallback-actions">
      ${actionLabel ? `<button type="button" class="btn btn-xs btn-primary excerpt-fallback-action-btn">${escapeHtml(actionLabel)}</button>` : ''}
      <button type="button" class="btn btn-xs excerpt-fallback-close-btn">${escapeHtml(t('common.close'))}</button>
    </div>
  `;
  const actBtn = banner.querySelector('.excerpt-fallback-action-btn');
  if (actBtn && typeof onAction === 'function') {
    actBtn.addEventListener('click', () => onAction(banner));
  }
  const closeBtn = banner.querySelector('.excerpt-fallback-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      banner.remove();
      clearTransientExcerptFlash();
    });
  }
  el.articleBody.insertBefore(banner, el.articleBody.firstChild);
}

// 执行正文内定位（供同页直跳与跨页 routeTo 后回调使用）
export function runExcerptLocateInCurrentDoc(excerpt) {
  if (!excerpt || !el.articleBody) return;
  clearExcerptFallbackBanner();
  const root = el.articleBody.querySelector('.markdown-body') || el.articleBody;
  const res = locateAndFlashExcerpt(excerpt, root, el.contentArea);
  if (!res || !res.ok) {
    renderExcerptFallbackBanner({ tone: 'warn', message: t('excerpts.locateUnmatched') });
    return;
  }
  if (res.level === 'L1') return;
  if (res.level === 'L2') {
    const canSyncText = !!(res.matchedText && res.matchedText !== excerpt.quote);
    renderExcerptFallbackBanner({
      tone: 'info',
      message: t('excerpts.locateL2Msg'),
      actionLabel: canSyncText ? t('excerpts.syncParagraphBtn') : '',
      onAction: canSyncText ? async (banner) => {
        const nextQuote = res.matchedText.slice(0, 1500);
        await updateExcerpt(excerpt.id, { quote: nextQuote, block_head: nextQuote.slice(0, 60) });
        banner.remove();
        showPwaToast(t('excerpts.syncedParagraphToast'));
      } : null
    });
    return;
  }
  if (res.level === 'L3') {
    renderExcerptFallbackBanner({ tone: 'warn', message: t('excerpts.locateL3Msg') });
    return;
  }
  if (res.level === 'L4') {
    const msg = res.headingText ? t('excerpts.locateL4HeadingMsg', { heading: res.headingText }) : t('excerpts.locateL4RatioMsg');
    renderExcerptFallbackBanner({ tone: 'warn', message: msg });
  }
}

// L5：文档 404 时，拿摘录前 24 字走三轨 searchDocuments 自动寻回被改名或移动的文档
export async function handleExcerptDocumentNotFound(excerpt) {
  if (!excerpt || !excerpt.quote) return;
  const probe = String(excerpt.quote).replace(/\s+/g, ' ').trim().slice(0, 24);
  if (probe.length < 4) {
    renderExcerptFallbackBanner({ tone: 'warn', message: t('excerpts.locateL5Deleted') });
    return;
  }
  try {
    const results = await searchDocuments({
      q: probe,
      repo: excerpt.repo_id || '',
      mode: 'content',
      limit: 5
    });
    const best = Array.isArray(results) && results.length > 0 ? results[0] : null;
    const candidateRoute = best?.full_route || best?.route || (best?.repo_prefix && best?.path ? joinRoute(best.repo_prefix, best.path) : '');
    if (best && candidateRoute && candidateRoute !== excerpt.route) {
      const displayName = cleanDocTitle(best.name || candidateRoute.split('/').pop() || candidateRoute);
      renderExcerptFallbackBanner({
        tone: 'info',
        message: t('excerpts.locateL5Moved', { name: displayName }),
        actionLabel: t('excerpts.relinkAndJumpBtn'),
        onAction: async (banner) => {
          const movedCount = await relinkExcerptsRoute(excerpt.route, {
            new_route: candidateRoute,
            new_rel_path: best.path || '',
            new_repo_id: best.repo_id || excerpt.repo_id || '',
            new_repo_name: best.repo_name || excerpt.repo_name || '',
            new_doc_title: displayName
          });
          banner.remove();
          showPwaToast(t('excerpts.relinkedToast', { count: movedCount }));
          const updatedTarget = { ...excerpt, route: candidateRoute, doc_title: displayName };
          routeTo(candidateRoute, true, { excerptTarget: updatedTarget });
        }
      });
      return;
    }
  } catch (_) {}
  renderExcerptFallbackBanner({ tone: 'warn', message: t('excerpts.locateL5Deleted') });
}

export async function jumpToExcerpt(excerpt) {
  if (!excerpt || !excerpt.route) return;
  closeAllModals();
  if (state.currentPath === excerpt.route && state.currentDoc) {
    runExcerptLocateInCurrentDoc(excerpt);
    return;
  }
  await routeTo(excerpt.route, true, { excerptTarget: excerpt });
}

// 从当前浏览器选区一键摘录（零弹窗打断，优先用 Range 抓 5 线索，兜底纯文本防塌陷）
export async function captureSelectionAsExcerpt(range, fallbackText = '') {
  if (!isExcerptsEnabled()) return false;
  const root = el.articleBody?.querySelector('.markdown-body') || el.articleBody;
  if (!root) return false;

  let anchors = range ? extractSelectionAnchors(range, root, el.contentArea) : null;
  const cleanFallback = String(fallbackText || '').trim();
  if ((!anchors || anchors.quote.length < 2) && cleanFallback.length >= 2) {
    anchors = {
      quote: cleanFallback,
      prefix: '',
      suffix: '',
      heading_id: '',
      heading_text: '',
      block_head: cleanFallback.slice(0, 60),
      scroll_ratio: el.contentArea && el.contentArea.scrollHeight > 0
        ? Math.max(0, Math.min(1, Number((el.contentArea.scrollTop / el.contentArea.scrollHeight).toFixed(4))))
        : 0
    };
  }
  if (!anchors || anchors.quote.length < 2) return false;

  const doc = state.currentDoc;
  const route = state.currentPath || doc?.path || '';
  if (!route) return false;

  const docTitle = doc
    ? cleanDocTitle((doc.rel_path || doc.path || '').split('/').pop() || '')
    : cleanDocTitle(route.split('/').pop() || document.title);

  const res = await createExcerpt({
    repo_id: state.currentRepo?.ID || doc?.repo_id || '',
    repo_name: state.currentRepo?.Name || doc?.repo_name || '',
    route,
    rel_path: doc?.rel_path || '',
    doc_title: docTitle,
    style: getPreferredExcerptStyle(),
    ...anchors
  });
  if (!res) return false;

  if (res.mode === 'server') {
    showPwaToast(res.synced ? t('excerpts.savedCloudToast') : t('excerpts.savedOfflineQueuedToast'), res.synced ? 2200 : 3800);
  } else if (res.showFirstLocalNotice) {
    const noticeKey = res.mode === 'local' ? 'excerpts.firstLocalFolderNotice' : 'excerpts.firstStaticNotice';
    showPwaToast(t(noticeKey), 5200);
  } else {
    showPwaToast(t('excerpts.savedLocalToast'), 2200);
  }
  return true;
}

function getStorageStatusMeta() {
  const mode = getExcerptRuntimeMode();
  const unbacked = getUnbackedLocalCount();
  const pending = getPendingServerOpsCount();
  if (mode === 'server') {
    return pending > 0
      ? { tone: 'warn', badge: t('excerpts.statusPendingSync', { count: pending }), footerHint: '' }
      : { tone: 'good', badge: t('excerpts.statusCloudSynced'), footerHint: '' };
  }
  if (mode === 'local') {
    return { tone: 'warn', badge: t('excerpts.statusLocalFolder'), footerHint: t('excerpts.selfHostLocalHint'), unbacked };
  }
  return { tone: 'warn', badge: t('excerpts.statusStaticLocal'), footerHint: t('excerpts.selfHostStaticHint'), unbacked };
}

function renderExcerptCardHtml(item, { showDocMeta = false, showRepoPill = true, clickableMeta = false } = {}) {
  const isEditing = editingExcerptId === item.id;
  const docTitle = cleanDocTitle(item.doc_title || item.route.split('/').pop() || '');
  const timeStr = formatTimeAgo(item.created_at);
  const headingChip = item.heading_text
    ? `<span class="excerpt-heading-chip" title="${escapeHtml(item.heading_text)}"># ${escapeHtml(item.heading_text)}</span>`
    : '';
  const repoEl = (showRepoPill && item.repo_name)
    ? (clickableMeta
      ? `<button type="button" class="excerpt-repo-pill is-clickable${hubFilterRepo === item.repo_id ? ' is-active' : ''}" data-excerpt-action="filter-repo" data-repo-id="${escapeHtml(item.repo_id || '')}" title="${escapeHtml(t('excerpts.filterByRepoTitle'))}">${escapeHtml(item.repo_name)}</button>`
      : `<span class="excerpt-repo-pill">${escapeHtml(item.repo_name)}</span>`)
    : '';
  const docEl = clickableMeta
    ? `<button type="button" class="excerpt-doc-name is-clickable${hubFilterDocRoute === item.route ? ' is-active' : ''}" data-excerpt-action="filter-doc" data-route="${escapeHtml(item.route)}" title="${escapeHtml(t('excerpts.filterByDocTitle', { path: item.route }))}">${escapeHtml(docTitle)}</button>`
    : `<span class="excerpt-doc-name" title="${escapeHtml(item.route)}">${escapeHtml(docTitle)}</span>`;
  const metaHeader = showDocMeta
    ? `<div class="excerpt-card-doc">${repoEl}${docEl}<span class="excerpt-time">${escapeHtml(timeStr)}</span></div>`
    : `<div class="excerpt-card-doc is-compact">
        ${headingChip || `<span class="excerpt-time">${escapeHtml(timeStr)}</span>`}
        ${headingChip ? `<span class="excerpt-time">${escapeHtml(timeStr)}</span>` : ''}
      </div>`;

  const noteBlock = isEditing
    ? `<div class="excerpt-note-editor">
        <textarea class="excerpt-note-textarea" data-note-input="${escapeHtml(item.id)}" rows="2" placeholder="${escapeHtml(t('excerpts.notePlaceholder'))}">${escapeHtml(item.note || '')}</textarea>
        <div class="excerpt-note-editor-actions">
          <button type="button" class="btn btn-xs btn-primary" data-excerpt-action="save-note" data-id="${escapeHtml(item.id)}">${escapeHtml(t('common.save'))}</button>
          <button type="button" class="btn btn-xs" data-excerpt-action="cancel-note" data-id="${escapeHtml(item.id)}">${escapeHtml(t('common.cancel'))}</button>
        </div>
      </div>`
    : (item.note ? `<div class="excerpt-note-box">${escapeHtml(item.note)}</div>` : '');

  return `
    <div class="excerpt-card" data-excerpt-id="${escapeHtml(item.id)}" data-excerpt-style="${escapeHtml(item.style || 'amber')}">
      ${metaHeader}
      ${showDocMeta && headingChip ? `<div class="excerpt-sub-heading">${headingChip}</div>` : ''}
      <blockquote class="excerpt-quote-text">${escapeHtml(item.quote)}</blockquote>
      ${noteBlock}
      <div class="excerpt-card-actions">
        <button type="button" class="excerpt-act-btn is-primary" data-excerpt-action="jump" data-id="${escapeHtml(item.id)}" title="${escapeHtml(t('excerpts.jumpTitle'))}">
          ${icon('crosshair', 12.5)}
          <span>${escapeHtml(t('excerpts.jumpBtn'))}</span>
        </button>
        <button type="button" class="excerpt-act-btn" data-excerpt-action="edit-note" data-id="${escapeHtml(item.id)}" title="${escapeHtml(t('excerpts.noteBtn'))}">
          ${icon('pen-line', 12.5)}
          <span>${escapeHtml(item.note ? t('excerpts.editNoteBtn') : t('excerpts.noteBtn'))}</span>
        </button>
        <button type="button" class="excerpt-act-btn" data-excerpt-action="ai" data-id="${escapeHtml(item.id)}" title="${escapeHtml(t('excerpts.copyAiBtn'))}">
          ${icon('sparkles', 12.5)}
          <span>${escapeHtml(t('excerpts.copyAiShort'))}</span>
        </button>
        <button type="button" class="excerpt-act-btn is-danger" data-excerpt-action="delete" data-id="${escapeHtml(item.id)}" title="${escapeHtml(t('common.delete'))}" aria-label="${escapeHtml(t('common.delete'))}">
          ${icon('trash-2', 12.5)}
        </button>
      </div>
    </div>
  `;
}

function bindExcerptCardEvents(container) {
  if (!container || container.dataset.excerptsBound === '1') return;
  container.dataset.excerptsBound = '1';
  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-excerpt-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-excerpt-action');
    const id = btn.getAttribute('data-id');
    const all = getAllExcerpts();
    const item = all.find((x) => x.id === id);

    if (action === 'filter-repo') {
      const rid = btn.getAttribute('data-repo-id') || '';
      hubFilterRepo = hubFilterRepo === rid ? '' : rid;
      renderExcerptsHubContent();
      return;
    }
    if (action === 'filter-doc') {
      const dr = btn.getAttribute('data-route') || '';
      hubFilterDocRoute = hubFilterDocRoute === dr ? '' : dr;
      if (hubFilterDocRoute && hubFilterScope === 'current') hubFilterScope = 'all';
      renderExcerptsHubContent();
      return;
    }
    if (action === 'jump' && item) {
      await jumpToExcerpt(item);
    } else if (action === 'edit-note' && item) {
      editingExcerptId = item.id;
      renderAllExcerptViews();
      setTimeout(() => {
        const ta = container.querySelector(`textarea[data-note-input="${CSS.escape(item.id)}"]`);
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      }, 20);
    } else if (action === 'cancel-note') {
      editingExcerptId = '';
      renderAllExcerptViews();
    } else if (action === 'save-note' && item) {
      const ta = container.querySelector(`textarea[data-note-input="${CSS.escape(item.id)}"]`);
      const nextNote = ta ? ta.value.trim() : '';
      editingExcerptId = '';
      await updateExcerpt(item.id, { note: nextNote });
      showPwaToast(t('excerpts.noteSavedToast'));
    } else if (action === 'ai' && item) {
      const prompt = buildExcerptsPromptForAi([item], item.doc_title || '');
      const ok = await copyTextToClipboard(prompt);
      showPwaToast(ok ? t('excerpts.copiedAiToast') : t('pwa.copyFailToast'));
    } else if (action === 'delete' && item) {
      if (editingExcerptId === item.id) editingExcerptId = '';
      hideExcerptMarkPopover();
      await deleteExcerpt(item.id);
      showPwaToast(t('excerpts.deletedToast'));
    }
  });
}

function renderDocPanelInto(listEl, footerEl, panelCtx) {
  if (!listEl) return;
  bindExcerptCardEvents(listEl);
  const items = panelCtx?.items || [];
  const scope = panelCtx?.scope || 'doc';
  if (items.length === 0) {
    const emptyTitleKey = scope === 'repo' ? 'excerpts.repoEmptyTitle' : (scope === 'global' ? 'excerpts.hubEmptyTitle' : 'excerpts.docEmptyTitle');
    const emptyDescKey = scope === 'repo' ? 'excerpts.repoEmptyDesc' : (scope === 'global' ? 'excerpts.hubEmptyDesc' : 'excerpts.docEmptyDesc');
    listEl.innerHTML = `<div class="excerpts-empty-state"><div class="excerpts-empty-title">${escapeHtml(t(emptyTitleKey))}</div><div class="excerpts-empty-desc">${escapeHtml(t(emptyDescKey))}</div></div>`;
  } else {
    const cardOpts = scope === 'global'
      ? { showDocMeta: true, showRepoPill: true, clickableMeta: false }
      : (scope === 'repo' ? { showDocMeta: true, showRepoPill: false, clickableMeta: false } : { showDocMeta: false });
    listEl.innerHTML = items.map((it) => renderExcerptCardHtml(it, cardOpts)).join('');
  }

  if (footerEl) {
    const status = getStorageStatusMeta();
    const unbackedTag = status.unbacked >= 10
      ? `<span class="excerpts-unbacked-pill">${escapeHtml(t('excerpts.unbackedBadge', { count: status.unbacked }))}</span>`
      : '';
    const batchBtnKey = scope === 'repo' ? 'excerpts.batchAiRepoBtn' : (scope === 'global' ? 'excerpts.batchAiBtn' : 'excerpts.batchAiDocBtn');
    footerEl.innerHTML = `
      <div class="excerpts-panel-status is-${status.tone}">
        <span class="excerpts-status-dot"></span>
        <span>${escapeHtml(status.badge)}</span>
        ${unbackedTag}
      </div>
      <div class="excerpts-panel-footer-actions">
        ${items.length > 0 ? `<button type="button" class="btn btn-xs btn-primary" data-panel-act="scope-ai">${icon('sparkles', 12.5)}<span>${escapeHtml(t(batchBtnKey))} (${items.length})</span></button>` : ''}
        <button type="button" class="btn btn-xs" data-panel-act="open-hub">${icon('bookmark', 12.5)}<span>${escapeHtml(t('excerpts.openAllBtn'))}</span></button>
      </div>
    `;
    if (footerEl.dataset.bound !== '1') {
      footerEl.dataset.bound = '1';
      footerEl.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-panel-act]');
        if (!b) return;
        const act = b.getAttribute('data-panel-act');
        if (act === 'open-hub') {
          openExcerptsHub();
        } else if (act === 'scope-ai') {
          const curCtx = resolveSidePanelExcerptContext(getAllExcerpts());
          if (!curCtx.items.length) return;
          const title = curCtx.scope === 'doc' ? cleanDocTitle((curCtx.label || '').split('/').pop() || '') : curCtx.label;
          const ok = await copyTextToClipboard(buildExcerptsPromptForAi(curCtx.items, title));
          showPwaToast(ok ? t('excerpts.copiedBatchAiToast', { count: curCtx.items.length }) : t('pwa.copyFailToast'));
        }
      });
    }
  }
}

export function switchDesktopTocTab(tab) {
  activeTocTab = tab === 'excerpts' ? 'excerpts' : 'toc';
  const tocContainer = document.querySelector('#tocSidebar .toc-container');
  const excerptsPanel = document.getElementById('tocExcerptsPanel');
  const levelCtrl = document.getElementById('tocLevelCtrl');
  document.querySelectorAll('#tocModeTabs .toc-mode-tab').forEach((btn) => {
    const active = btn.getAttribute('data-toc-tab') === activeTocTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  if (tocContainer) tocContainer.style.display = activeTocTab === 'toc' ? '' : 'none';
  if (excerptsPanel) excerptsPanel.style.display = activeTocTab === 'excerpts' ? 'flex' : 'none';
  if (levelCtrl && activeTocTab === 'excerpts') {
    levelCtrl.dataset.prevDisplay = levelCtrl.style.display || '';
    levelCtrl.style.display = 'none';
  } else if (levelCtrl && activeTocTab === 'toc' && levelCtrl.dataset.prevDisplay !== undefined) {
    levelCtrl.style.display = levelCtrl.dataset.prevDisplay;
  }
  renderAllExcerptViews();
}

export function switchMobileTocTab(tab) {
  activeMobileTocTab = tab === 'excerpts' ? 'excerpts' : 'toc';
  const tocList = document.getElementById('mobileTocList');
  const excerptsPanel = document.getElementById('mobileTocExcerptsPanel');
  document.querySelectorAll('#mobileTocModeTabs .toc-mode-tab').forEach((btn) => {
    const active = btn.getAttribute('data-mobile-toc-tab') === activeMobileTocTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  if (tocList) tocList.style.display = activeMobileTocTab === 'toc' ? '' : 'none';
  if (excerptsPanel) excerptsPanel.style.display = activeMobileTocTab === 'excerpts' ? 'flex' : 'none';
  renderAllExcerptViews();
}

function getFilteredHubItems() {
  const curRoute = (!state.isGlobalDesk && state.currentDoc && state.currentPath) ? state.currentPath : '';
  return filterExcerpts(getAllExcerpts(), {
    query: hubFilterQuery,
    repoId: hubFilterRepo,
    docRoute: hubFilterDocRoute,
    scope: hubFilterScope,
    currentRoute: curRoute
  });
}

function renderExcerptsHubContent() {
  const modal = document.getElementById('excerptsHubModal');
  if (!modal || !modal.classList.contains('open')) return;

  const statusBar = document.getElementById('excerptsHubStatusBar');
  const repoSelect = document.getElementById('excerptsHubRepoFilter');
  const pillsEl = document.getElementById('excerptsHubPills');
  const listEl = document.getElementById('excerptsHubList');
  const footerNote = document.getElementById('excerptsHubFooterHint');
  const exportBtn = document.getElementById('excerptsExportMdBtn');
  const batchAiBtn = document.getElementById('excerptsHubBatchAiBtn');
  const batchAiLabel = document.getElementById('excerptsHubBatchAiLabel');
  const exportMdLabel = document.getElementById('excerptsExportMdLabel');
  const searchClearBtn = document.getElementById('excerptsHubSearchClearBtn');

  const all = getAllExcerpts();
  const curRoute = (!state.isGlobalDesk && state.currentDoc && state.currentPath) ? state.currentPath : '';
  if (hubFilterScope === 'current' && !curRoute) hubFilterScope = 'all';
  const counts = summarizeExcerptCounts(all, curRoute);
  const filtered = getFilteredHubItems();
  const status = getStorageStatusMeta();

  if (searchClearBtn) searchClearBtn.style.display = hubFilterQuery ? 'inline-flex' : 'none';
  if (statusBar) {
    const unbackedPill = status.unbacked >= 10
      ? `<span class="excerpts-unbacked-pill">${escapeHtml(t('excerpts.unbackedBadge', { count: status.unbacked }))}</span>`
      : '';
    const countText = filtered.length === all.length
      ? t('excerpts.totalCount', { count: all.length })
      : t('excerpts.filteredCount', { shown: filtered.length, total: all.length });
    statusBar.className = `excerpts-hub-status is-${status.tone}`;
    statusBar.innerHTML = `<span class="excerpts-status-dot"></span><span class="excerpts-hub-status-text">${escapeHtml(status.badge)}</span><span class="excerpts-hub-total">${escapeHtml(countText)}</span>${unbackedPill}`;
  }
  if (batchAiLabel) batchAiLabel.textContent = filtered.length > 0 ? `${t('excerpts.batchAiBtn')} (${filtered.length})` : t('excerpts.batchAiBtn');
  if (exportMdLabel) exportMdLabel.textContent = filtered.length > 0 ? `${t('excerpts.exportMdBtn')} (${filtered.length})` : t('excerpts.exportMdBtn');
  if (batchAiBtn) batchAiBtn.disabled = filtered.length === 0;
  if (exportBtn) {
    exportBtn.disabled = filtered.length === 0;
    exportBtn.classList.toggle('has-unbacked-alert', status.unbacked >= 10);
  }
  if (footerNote) {
    footerNote.textContent = status.footerHint || '';
    footerNote.style.display = status.footerHint ? 'block' : 'none';
  }
  if (repoSelect) {
    const repoMap = new Map();
    for (const it of all) {
      if (it.repo_id && !repoMap.has(it.repo_id)) repoMap.set(it.repo_id, it.repo_name || it.repo_id);
    }
    const opts = [`<option value="">${escapeHtml(t('excerpts.allReposOption'))}</option>`];
    for (const [rid, rname] of repoMap.entries()) {
      opts.push(`<option value="${escapeHtml(rid)}"${rid === hubFilterRepo ? ' selected' : ''}>${escapeHtml(rname)}</option>`);
    }
    repoSelect.innerHTML = opts.join('');
    repoSelect.style.display = repoMap.size > 1 ? '' : 'none';
  }
  if (pillsEl) {
    const pills = [
      `<button type="button" class="excerpts-filter-pill${hubFilterScope === 'all' ? ' active' : ''}" data-hub-scope="all">${escapeHtml(t('excerpts.scopeAll'))} <span>${counts.total}</span></button>`
    ];
    if (curRoute) {
      pills.push(`<button type="button" class="excerpts-filter-pill${hubFilterScope === 'current' ? ' active' : ''}" data-hub-scope="current">${escapeHtml(t('excerpts.scopeCurrent'))} <span>${counts.currentDoc}</span></button>`);
    }
    pills.push(`<button type="button" class="excerpts-filter-pill${hubFilterScope === 'noted' ? ' active' : ''}" data-hub-scope="noted">${escapeHtml(t('excerpts.scopeNoted'))} <span>${counts.noted}</span></button>`);
    if (hubFilterRepo) {
      const rName = all.find((x) => x.repo_id === hubFilterRepo)?.repo_name || hubFilterRepo;
      pills.push(`<button type="button" class="excerpts-filter-pill is-removable" data-clear-filter="repo" title="${escapeHtml(t('common.clear'))}">${escapeHtml(rName)} ×</button>`);
    }
    if (hubFilterDocRoute) {
      const dItem = all.find((x) => x.route === hubFilterDocRoute);
      const dTitle = cleanDocTitle(dItem?.doc_title || hubFilterDocRoute.split('/').pop() || hubFilterDocRoute);
      pills.push(`<button type="button" class="excerpts-filter-pill is-removable" data-clear-filter="doc" title="${escapeHtml(t('common.clear'))}">${escapeHtml(dTitle)} ×</button>`);
    }
    pillsEl.innerHTML = pills.join('');
  }
  if (listEl) {
    bindExcerptCardEvents(listEl);
    if (all.length === 0) {
      listEl.innerHTML = `<div class="excerpts-empty-state is-hub"><div class="excerpts-empty-title">${escapeHtml(t('excerpts.hubEmptyTitle'))}</div><div class="excerpts-empty-desc">${escapeHtml(t('excerpts.hubEmptyDesc'))}</div></div>`;
    } else if (filtered.length === 0) {
      listEl.innerHTML = `<div class="excerpts-empty-state is-hub"><div class="excerpts-empty-title">${escapeHtml(t('excerpts.hubNoMatchTitle'))}</div><div class="excerpts-empty-desc">${escapeHtml(t('excerpts.hubNoMatchDesc'))}</div></div>`;
    } else {
      listEl.innerHTML = filtered.map((it) => renderExcerptCardHtml(it, { showDocMeta: true, showRepoPill: true, clickableMeta: true })).join('');
    }
  }
}

function syncCurrentDocExcerptMarks(force = false) {
  const root = el.articleBody?.querySelector('.markdown-body');
  if (!root) return;
  if (!isExcerptsEnabled() || !state.currentPath) {
    if (lastMarksSignature !== '') {
      clearDocExcerptMarks(root);
      lastMarksSignature = '';
    }
    return;
  }
  const docItems = getDocExcerpts(state.currentPath);
  const sig = `${state.currentPath}|${docItems.map((x) => `${x.id}:${x.style || 'amber'}:${x.updated_at || x.created_at}`).join(',')}`;
  const hasAnyMarkInDom = !!root.querySelector('mark.excerpt-saved-mark');
  if (!force && sig === lastMarksSignature && (docItems.length === 0 || hasAnyMarkInDom)) {
    return;
  }
  lastMarksSignature = sig;
  renderDocExcerptMarks(docItems, root, t('excerpts.markClickHint'));
}

function focusExcerptInSidePanel(excerptId) {
  if (!excerptId) return;
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 900;
  if (isMobile) {
    const mobileModal = document.getElementById('mobileTocModal');
    if (mobileModal) openModal(mobileModal);
    switchMobileTocTab('excerpts');
  } else {
    if (document.body.classList.contains('toc-collapsed')) {
      document.body.classList.remove('toc-collapsed');
      if (el.tocSidebar) el.tocSidebar.classList.remove('is-collapsed');
    }
    switchDesktopTocTab('excerpts');
  }
  requestAnimationFrame(() => {
    const listId = isMobile ? 'mobileTocExcerptsList' : 'tocExcerptsList';
    const list = document.getElementById(listId);
    const card = list?.querySelector(`.excerpt-card[data-excerpt-id="${CSS.escape(excerptId)}"]`);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('is-highlight-focus');
      setTimeout(() => card.classList.remove('is-highlight-focus'), 1800);
    }
  });
}

function setDisplay(id, val) {
  const n = document.getElementById(id);
  if (n) n.style.display = val;
}

function setCountBadge(id, count) {
  const n = document.getElementById(id);
  if (!n) return;
  n.textContent = String(count);
  n.style.display = count > 0 ? 'inline-flex' : 'none';
}

export function renderAllExcerptViews() {
  const enabled = isExcerptsEnabled();
  const show = enabled ? 'inline-flex' : 'none';
  const hide = enabled ? 'none' : 'inline-flex';
  setDisplay('excerptsHubBtn', show);
  setDisplay('tocModeTabs', show);
  setDisplay('tocFallbackTitle', hide);
  setDisplay('mobileTocModeTabs', show);
  setDisplay('mobileTocFallbackTitle', hide);
  if (!enabled) {
    syncCurrentDocExcerptMarks(true);
    return;
  }

  const all = getAllExcerpts();
  const panelCtx = resolveSidePanelExcerptContext(all);
  setCountBadge('excerptsCountBadge', all.length);
  setCountBadge('tocExcerptsCount', panelCtx.items.length);
  setCountBadge('mobileTocExcerptsCount', panelCtx.items.length);

  renderDocPanelInto(document.getElementById('tocExcerptsList'), document.getElementById('tocExcerptsFooter'), panelCtx);
  renderDocPanelInto(document.getElementById('mobileTocExcerptsList'), document.getElementById('mobileTocExcerptsFooter'), panelCtx);
  renderExcerptsHubContent();
  syncCurrentDocExcerptMarks(false);
  syncExcerptPenModeUI();
}

export async function openExcerptsHub() {
  if (!isExcerptsEnabled()) return;
  const modal = document.getElementById('excerptsHubModal');
  if (!modal) return;
  openModal(modal);
  renderExcerptsHubContent();
  await loadExcerpts(false);
  renderExcerptsHubContent();
}

export function notifyExcerptsDocChanged() {
  hideExcerptMarkPopover();
  clearTransientExcerptFlash();
  clearExcerptFallbackBanner();
  lastMarksSignature = '';
  renderAllExcerptViews();
  // 异步公式/图表渲染完成后补一次轻量核验，确保高亮不遗漏
  clearTimeout(deferredMarksTimer);
  deferredMarksTimer = setTimeout(() => syncCurrentDocExcerptMarks(false), 180);
}

export function initExcerptsFeature() {
  if (initialized) {
    renderAllExcerptViews();
    return;
  }
  initialized = true;

  subscribeExcerpts(() => renderAllExcerptViews());

  document.getElementById('excerptsHubBtn')?.addEventListener('click', () => openExcerptsHub());
  document.querySelectorAll('#tocModeTabs .toc-mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchDesktopTocTab(btn.getAttribute('data-toc-tab')));
  });
  document.querySelectorAll('#mobileTocModeTabs .toc-mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchMobileTocTab(btn.getAttribute('data-mobile-toc-tab')));
  });
  document.getElementById('excerptsHubSearchInput')?.addEventListener('input', (e) => {
    hubFilterQuery = e.target.value || '';
    renderExcerptsHubContent();
  });
  document.getElementById('excerptsHubSearchClearBtn')?.addEventListener('click', () => {
    hubFilterQuery = '';
    const inp = document.getElementById('excerptsHubSearchInput');
    if (inp) {
      inp.value = '';
      inp.focus();
    }
    renderExcerptsHubContent();
  });
  document.getElementById('excerptsHubPills')?.addEventListener('click', (e) => {
    const scopeBtn = e.target.closest('[data-hub-scope]');
    if (scopeBtn) {
      hubFilterScope = scopeBtn.getAttribute('data-hub-scope') || 'all';
      if (hubFilterScope === 'current') hubFilterDocRoute = '';
      renderExcerptsHubContent();
      return;
    }
    const clrBtn = e.target.closest('[data-clear-filter]');
    if (clrBtn) {
      const kind = clrBtn.getAttribute('data-clear-filter');
      if (kind === 'repo') hubFilterRepo = '';
      if (kind === 'doc') hubFilterDocRoute = '';
      renderExcerptsHubContent();
    }
  });
  document.getElementById('excerptsHubRepoFilter')?.addEventListener('change', (e) => {
    hubFilterRepo = e.target.value || '';
    renderExcerptsHubContent();
  });
  document.getElementById('excerptsHubBatchAiBtn')?.addEventListener('click', async () => {
    const items = getFilteredHubItems();
    if (!items.length) return showPwaToast(t('excerpts.hubEmptyTitle'));
    const ok = await copyTextToClipboard(buildExcerptsPromptForAi(items));
    showPwaToast(ok ? t('excerpts.copiedBatchAiToast', { count: items.length }) : t('pwa.copyFailToast'));
  });
  document.getElementById('excerptsExportMdBtn')?.addEventListener('click', async () => {
    const items = getFilteredHubItems();
    if (!items.length) return showPwaToast(t('excerpts.hubEmptyTitle'));
    const ok = await copyTextToClipboard(formatExcerptsAsMarkdown(items, t('excerpts.hubHeading')));
    if (ok) {
      markLocalExported();
      showPwaToast(t('excerpts.copiedMdToast', { count: items.length }));
    } else {
      showPwaToast(t('pwa.copyFailToast'));
    }
  });

  // 点击正文已划线的高亮摘录，在原位弹出一排轻量操作浮层（换样式 / 批注 / 给 AI / 直接删除）
  if (el.articleBody && el.articleBody.dataset.excerptMarkClickBound !== '1') {
    el.articleBody.dataset.excerptMarkClickBound = '1';
    el.articleBody.addEventListener('click', (e) => {
      const sel = window.getSelection ? window.getSelection().toString().trim() : '';
      if (sel.length > 0) return;
      const mark = e.target.closest('mark.excerpt-saved-mark[data-excerpt-id]');
      if (!mark) return;
      const id = mark.getAttribute('data-excerpt-id');
      const item = getAllExcerpts().find((x) => x.id === id);
      if (!item) return;
      openExcerptMarkPopover(mark, item, {
        onStyle: async (target, nextStyle) => {
          setPreferredExcerptStyle(nextStyle);
          const root = el.articleBody?.querySelector('.markdown-body');
          root?.querySelectorAll(`mark.excerpt-saved-mark[data-excerpt-id="${CSS.escape(target.id)}"]`).forEach((m) => {
            m.dataset.excerptStyle = nextStyle;
          });
          await updateExcerpt(target.id, { style: nextStyle });
        },
        onNote: (target) => {
          editingExcerptId = target.id;
          focusExcerptInSidePanel(target.id);
          renderAllExcerptViews();
          setTimeout(() => {
            const ta = document.querySelector(`textarea[data-note-input="${CSS.escape(target.id)}"]`);
            if (ta) {
              ta.focus();
              ta.setSelectionRange(ta.value.length, ta.value.length);
            }
          }, 50);
        },
        onAi: async (target) => {
          const ok = await copyTextToClipboard(buildExcerptsPromptForAi([target], target.doc_title || ''));
          showPwaToast(ok ? t('excerpts.copiedAiToast') : t('pwa.copyFailToast'));
        },
        onDelete: async (target) => {
          if (editingExcerptId === target.id) editingExcerptId = '';
          await deleteExcerpt(target.id);
          showPwaToast(t('excerpts.deletedToast'));
        },
        onResize: async (target, patch) => {
          await updateExcerpt(target.id, patch);
        }
      });
    });
  }

  const exportJsonBtn = document.getElementById('excerptsExportJsonBtn');
  exportJsonBtn?.addEventListener('click', () => {
    const items = getAllExcerpts();
    if (!items.length) return showPwaToast(t('excerpts.hubEmptyTitle'));
    downloadTextFile(`doclens-excerpts-backup-${buildDateStamp()}.json`, serializeExcerptsBackupJson(items), 'application/json;charset=utf-8');
    markLocalExported();
    showPwaToast(t('excerpts.exportedJsonToast', { count: items.length }));
  });

  const importBtn = document.getElementById('excerptsImportJsonBtn');
  const importInput = document.getElementById('excerptsImportFileInput');
  if (importBtn && importInput) {
    importBtn.addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      importInput.value = '';
      if (!file) return;
      try {
        const res = await importExcerptsFromJsonText(await file.text());
        showPwaToast(res.ok ? t('excerpts.importedToast', { added: res.added, updated: res.updated }) : t('excerpts.importFailedToast'));
      } catch (_) {
        showPwaToast(t('excerpts.importFailedToast'));
      }
    });
  }

  window.addEventListener('online', () => {
    if (getExcerptRuntimeMode() === 'server') {
      flushPendingServerOps().then((ok) => { if (ok) loadExcerpts(true); });
    }
  });
  window.addEventListener('doclens:langchange', () => renderAllExcerptViews());
  initExcerptPenMode();
  renderAllExcerptViews();
}
