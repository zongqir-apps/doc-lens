import {
  buildExcerptsPromptForAi, filterExcerpts, formatExcerptsAsMarkdown, getAllExcerpts,
  getExcerptRuntimeMode, importExcerptsFromJsonText, isExcerptsEnabled, loadExcerpts,
  markLocalExported, resolveHubDefaultScope, serializeExcerptsBackupJson, summarizeHubScopes
} from './excerpts-store.js';
import { bindExcerptCardEvents, getStorageStatusMeta, renderExcerptCardHtml, t } from './excerpts-ui.js';
import { openModal } from './preferences.js';
import { showPwaToast } from './pwa.js';
import { parseRepoDisplay } from './repo-meta.js';
import { state } from './state.js';
import { cleanDocTitle, copyTextToClipboard, escapeHtml } from './utils.js';

let hubFilterQuery = '';
let hubFilterRepo = '';
let hubFilterDocRoute = '';
let hubFilterScope = 'all'; // 'doc' | 'repo' | 'all'
let hubFilterOnlyNoted = false;
let hubScopeUserSelected = false;
let hubInitialized = false;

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

function getCurrentHubContext() {
  const isGlobalDesk = !!state.isGlobalDesk;
  const currentRoute = (!isGlobalDesk && state.currentDoc && state.currentPath) ? state.currentPath : '';
  const currentRepoId = (!isGlobalDesk && state.currentRepo?.ID) ? state.currentRepo.ID : '';
  const currentRepoPrefix = (!isGlobalDesk && state.currentRepo?.RoutePrefix) ? state.currentRepo.RoutePrefix : '';
  return { isGlobalDesk, currentRoute, currentRepoId, currentRepoPrefix };
}

function closeHubMoreMenu() {
  const menu = document.getElementById('excerptsHubMoreMenu');
  const btn = document.getElementById('excerptsHubMoreBtn');
  if (menu) menu.style.display = 'none';
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function getFilteredHubItems() {
  const ctx = getCurrentHubContext();
  return filterExcerpts(getAllExcerpts(), {
    query: hubFilterQuery,
    repoId: hubFilterScope === 'all' ? hubFilterRepo : '',
    docRoute: hubFilterScope === 'doc' ? '' : hubFilterDocRoute,
    scope: hubFilterScope,
    currentRoute: ctx.currentRoute,
    currentRepoId: ctx.currentRepoId,
    currentRepoPrefix: ctx.currentRepoPrefix,
    onlyNoted: hubFilterOnlyNoted
  });
}

function resolveRepoShortName(repoId, repoName) {
  if (!repoName && !repoId) return '';
  return parseRepoDisplay({ ID: repoId || '', Name: repoName || repoId || '' }).shortName || repoName || repoId || '';
}

function ensureValidHubScope(ctx) {
  if (hubFilterScope === 'doc' && !ctx.currentRoute) {
    hubFilterScope = ctx.currentRepoId ? 'repo' : 'all';
  }
  if (hubFilterScope === 'repo' && !ctx.currentRepoId && !ctx.currentRepoPrefix) {
    hubFilterScope = 'all';
  }
}

export function renderExcerptsHubContent() {
  const modal = document.getElementById('excerptsHubModal');
  if (!modal || !modal.classList.contains('open')) return;

  const headCountEl = document.getElementById('excerptsHubHeadCount');
  const syncDotEl = document.getElementById('excerptsHubSyncDot');
  const moreAlertDot = document.getElementById('excerptsMoreAlertDot');
  const statusBar = document.getElementById('excerptsHubStatusBar');
  const scopesEl = document.getElementById('excerptsHubScopes');
  const notedBtn = document.getElementById('excerptsHubNotedBtn');
  const repoSelect = document.getElementById('excerptsHubRepoFilter');
  const activeChipsEl = document.getElementById('excerptsHubActiveChips');
  const listEl = document.getElementById('excerptsHubList');
  const footerNote = document.getElementById('excerptsHubFooterHint');
  const exportBtn = document.getElementById('excerptsExportMdBtn');
  const batchAiBtn = document.getElementById('excerptsHubBatchAiBtn');
  const batchAiLabel = document.getElementById('excerptsHubBatchAiLabel');
  const exportMdLabel = document.getElementById('excerptsExportMdLabel');
  const searchClearBtn = document.getElementById('excerptsHubSearchClearBtn');

  const all = getAllExcerpts();
  const ctx = getCurrentHubContext();
  ensureValidHubScope(ctx);
  const counts = summarizeHubScopes(all, ctx);
  const filtered = getFilteredHubItems();
  const status = getStorageStatusMeta();
  const mode = getExcerptRuntimeMode();
  const isNormalSynced = mode === 'server' && status.tone === 'good';

  if (headCountEl) {
    headCountEl.textContent = filtered.length > 0 ? String(filtered.length) : '';
    headCountEl.style.display = filtered.length > 0 ? 'inline-flex' : 'none';
  }
  if (syncDotEl) {
    syncDotEl.className = `excerpts-head-sync-dot is-${status.tone}`;
    syncDotEl.title = status.badge;
  }
  if (moreAlertDot) {
    moreAlertDot.style.display = status.unbacked >= 10 ? 'inline-block' : 'none';
  }
  if (statusBar) {
    if (isNormalSynced) {
      statusBar.style.display = 'none';
      statusBar.innerHTML = '';
    } else {
      const unbackedPill = status.unbacked >= 10
        ? `<span class="excerpts-unbacked-pill">${escapeHtml(t('excerpts.unbackedBadge', { count: status.unbacked }))}</span>`
        : '';
      statusBar.className = `excerpts-hub-status is-${status.tone}`;
      statusBar.style.display = 'flex';
      statusBar.innerHTML = `<span class="excerpts-status-dot"></span><span class="excerpts-hub-status-text">${escapeHtml(status.badge)}</span>${unbackedPill}`;
    }
  }
  if (searchClearBtn) searchClearBtn.style.display = hubFilterQuery ? 'inline-flex' : 'none';

  const repoMap = new Map();
  for (const it of all) {
    if (it.repo_id && !repoMap.has(it.repo_id)) {
      repoMap.set(it.repo_id, resolveRepoShortName(it.repo_id, it.repo_name));
    }
  }
  const hasMultipleRepos = repoMap.size > 1;
  if (scopesEl) {
    const scopeDefs = [];
    if (ctx.currentRoute) scopeDefs.push({ key: 'doc', label: t('excerpts.scopeCurrent'), count: counts.currentDoc });
    if (ctx.currentRepoId || ctx.currentRepoPrefix) {
      scopeDefs.push({ key: 'repo', label: t('excerpts.scopeRepo'), count: counts.currentRepo });
    }
    scopeDefs.push({ key: 'all', label: t('excerpts.scopeAll'), count: counts.total });
    scopesEl.innerHTML = scopeDefs.map((s) => (
      `<button type="button" class="excerpts-scope-btn${hubFilterScope === s.key ? ' active' : ''}" role="tab" aria-selected="${hubFilterScope === s.key}" data-hub-scope="${s.key}">${escapeHtml(s.label)} <span>${s.count}</span></button>`
    )).join('');
  }
  if (notedBtn) {
    notedBtn.classList.toggle('active', hubFilterOnlyNoted);
    notedBtn.setAttribute('aria-pressed', String(hubFilterOnlyNoted));
    notedBtn.innerHTML = `${escapeHtml(t('excerpts.scopeNoted'))} <span>${counts.noted}</span>`;
    notedBtn.style.display = (counts.noted > 0 || hubFilterOnlyNoted) ? 'inline-flex' : 'none';
  }
  if (repoSelect) {
    const showRepoSelect = hubFilterScope === 'all' && hasMultipleRepos;
    if (showRepoSelect) {
      const opts = [`<option value="">${escapeHtml(t('excerpts.allReposOption'))}</option>`];
      for (const [rid, shortName] of repoMap.entries()) {
        opts.push(`<option value="${escapeHtml(rid)}"${rid === hubFilterRepo ? ' selected' : ''}>${escapeHtml(shortName)}</option>`);
      }
      repoSelect.innerHTML = opts.join('');
    }
    repoSelect.style.display = showRepoSelect ? '' : 'none';
  }
  if (activeChipsEl) {
    const chips = [];
    if (hubFilterScope === 'all' && hubFilterRepo) {
      const rName = repoMap.get(hubFilterRepo) || hubFilterRepo;
      chips.push(`<button type="button" class="excerpts-filter-pill is-removable" data-clear-filter="repo" title="${escapeHtml(t('common.clear'))}">${escapeHtml(rName)} ×</button>`);
    }
    if (hubFilterScope !== 'doc' && hubFilterDocRoute) {
      const dItem = all.find((x) => x.route === hubFilterDocRoute);
      const dTitle = cleanDocTitle(dItem?.doc_title || hubFilterDocRoute.split('/').pop() || hubFilterDocRoute);
      chips.push(`<button type="button" class="excerpts-filter-pill is-removable" data-clear-filter="doc" title="${escapeHtml(t('common.clear'))}">${escapeHtml(dTitle)} ×</button>`);
    }
    activeChipsEl.innerHTML = chips.join('');
    activeChipsEl.style.display = chips.length > 0 ? 'flex' : 'none';
  }

  if (batchAiLabel) batchAiLabel.textContent = filtered.length > 0 ? `${t('excerpts.batchAiBtn')} (${filtered.length})` : t('excerpts.batchAiBtn');
  if (exportMdLabel) exportMdLabel.textContent = filtered.length > 0 ? `${t('excerpts.exportMdBtn')} (${filtered.length})` : t('excerpts.exportMdBtn');
  if (batchAiBtn) batchAiBtn.disabled = filtered.length === 0;
  if (exportBtn) exportBtn.disabled = filtered.length === 0;
  if (footerNote) {
    footerNote.textContent = status.footerHint || '';
    footerNote.style.display = status.footerHint ? 'block' : 'none';
  }

  if (listEl) {
    bindExcerptCardEvents(listEl, {
      onFilterRepo: (rid) => {
        hubFilterScope = 'all';
        hubScopeUserSelected = true;
        hubFilterRepo = hubFilterRepo === rid ? '' : rid;
        renderExcerptsHubContent();
      },
      onFilterDoc: (dr) => {
        hubFilterDocRoute = hubFilterDocRoute === dr ? '' : dr;
        renderExcerptsHubContent();
      }
    });
    if (all.length === 0) {
      listEl.innerHTML = `<div class="excerpts-empty-state is-hub"><div class="excerpts-empty-title">${escapeHtml(t('excerpts.hubEmptyTitle'))}</div><div class="excerpts-empty-desc">${escapeHtml(t('excerpts.hubEmptyDesc'))}</div></div>`;
    } else if (filtered.length === 0) {
      listEl.innerHTML = `<div class="excerpts-empty-state is-hub"><div class="excerpts-empty-title">${escapeHtml(t('excerpts.hubNoMatchTitle'))}</div><div class="excerpts-empty-desc">${escapeHtml(t('excerpts.hubNoMatchDesc'))}</div></div>`;
    } else {
      const cardOpts = hubFilterScope === 'doc'
        ? { showDocMeta: false }
        : (hubFilterScope === 'repo'
          ? { showDocMeta: true, showRepoPill: false, clickableMeta: true, activeDocRoute: hubFilterDocRoute }
          : { showDocMeta: true, showRepoPill: true, clickableMeta: true, activeRepoId: hubFilterRepo, activeDocRoute: hubFilterDocRoute });
      listEl.innerHTML = filtered.map((it) => renderExcerptCardHtml(it, cardOpts)).join('');
    }
  }
}

export async function openExcerptsHub() {
  if (!isExcerptsEnabled()) return;
  const modal = document.getElementById('excerptsHubModal');
  if (!modal) return;
  hubFilterQuery = '';
  hubFilterRepo = '';
  hubFilterDocRoute = '';
  hubFilterOnlyNoted = false;
  hubScopeUserSelected = false;
  const inp = document.getElementById('excerptsHubSearchInput');
  if (inp) inp.value = '';
  closeHubMoreMenu();
  hubFilterScope = resolveHubDefaultScope(getAllExcerpts(), getCurrentHubContext());
  openModal(modal);
  renderExcerptsHubContent();
  await loadExcerpts(false);
  if (!hubScopeUserSelected) {
    hubFilterScope = resolveHubDefaultScope(getAllExcerpts(), getCurrentHubContext());
  }
  renderExcerptsHubContent();
}

export function initExcerptsHub() {
  if (hubInitialized) return;
  hubInitialized = true;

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
  document.getElementById('excerptsHubScopes')?.addEventListener('click', (e) => {
    const scopeBtn = e.target.closest('[data-hub-scope]');
    if (!scopeBtn) return;
    hubFilterScope = scopeBtn.getAttribute('data-hub-scope') || 'all';
    hubScopeUserSelected = true;
    if (hubFilterScope === 'doc') {
      hubFilterRepo = '';
      hubFilterDocRoute = '';
    } else if (hubFilterScope === 'repo') {
      hubFilterRepo = '';
    }
    renderExcerptsHubContent();
  });
  document.getElementById('excerptsHubNotedBtn')?.addEventListener('click', () => {
    hubFilterOnlyNoted = !hubFilterOnlyNoted;
    renderExcerptsHubContent();
  });
  document.getElementById('excerptsHubActiveChips')?.addEventListener('click', (e) => {
    const clrBtn = e.target.closest('[data-clear-filter]');
    if (!clrBtn) return;
    const kind = clrBtn.getAttribute('data-clear-filter');
    if (kind === 'repo') hubFilterRepo = '';
    if (kind === 'doc') hubFilterDocRoute = '';
    renderExcerptsHubContent();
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

  const moreBtn = document.getElementById('excerptsHubMoreBtn');
  const moreMenu = document.getElementById('excerptsHubMoreMenu');
  if (moreBtn && moreMenu) {
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = moreMenu.style.display === 'none' || !moreMenu.style.display;
      moreMenu.style.display = willOpen ? 'flex' : 'none';
      moreBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (e) => {
      if (moreMenu.style.display === 'none') return;
      if (!moreMenu.contains(e.target) && !moreBtn.contains(e.target)) closeHubMoreMenu();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && moreMenu.style.display !== 'none') closeHubMoreMenu();
    });
  }

  document.getElementById('excerptsExportJsonBtn')?.addEventListener('click', () => {
    closeHubMoreMenu();
    const items = getAllExcerpts();
    if (!items.length) return showPwaToast(t('excerpts.hubEmptyTitle'));
    downloadTextFile(`doclens-excerpts-backup-${buildDateStamp()}.json`, serializeExcerptsBackupJson(items), 'application/json;charset=utf-8');
    markLocalExported();
    showPwaToast(t('excerpts.exportedJsonToast', { count: items.length }));
  });
  const importBtn = document.getElementById('excerptsImportJsonBtn');
  const importInput = document.getElementById('excerptsImportFileInput');
  if (importBtn && importInput) {
    importBtn.addEventListener('click', () => {
      closeHubMoreMenu();
      importInput.click();
    });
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
}
