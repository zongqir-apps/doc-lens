import { fetchRecentDocs } from './api.js';
import { icon } from './icons.js';
import { routeTo } from './reader.js';
import {
  getRepoAccent,
  getRepoIconName,
  groupLibraryRepos,
  isDocVeryFresh,
  isRepoFresh,
  parseRepoDisplay,
  resolveDocDisplayTitle
} from './repo-meta.js';
import { el, state } from './state.js';
import { buildDeskToc } from './toc.js';
import { findRepoForRoute } from './tree.js';
import { getSavedScrollPos } from './user-state.js';
import { cleanDocTitle, escapeHtml, formatTimeAgo, joinRoute, safeDecodeURIComponent } from './utils.js';
import { syncWorkspaceSwitcherUI } from './workspace-switcher.js';

let globalRecentSeq = 0;
let activeFeedFilter = 'all';
let feedExpanded = false;
const INITIAL_FEED_LIMIT = 6;
const GLOBAL_RECENT_CACHE_KEY = 'doc_lens_global_recent_v1';

function readStoredGlobalRecent() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(GLOBAL_RECENT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function saveStoredGlobalRecent(items) {
  if (!Array.isArray(items)) return;
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(GLOBAL_RECENT_CACHE_KEY, JSON.stringify(items.slice(0, 24)));
  } catch (_) {}
}

export function hydrateGlobalRecentFromBootstrap(items) {
  if (!Array.isArray(items)) return;
  state.globalRecentCache = items;
  state.globalRecentFetchedAt = Date.now();
  saveStoredGlobalRecent(items);
}

function resolveItemRepo(item) {
  if (!item || !Array.isArray(state.repos) || state.repos.length === 0) return null;
  const id = item.repo_id || item.repoId || '';
  if (id) {
    const byId = state.repos.find((r) => r.ID === id);
    if (byId) return byId;
  }
  const route = item.full_route || item.path || '';
  return route ? findRepoForRoute(route) : null;
}

function readAllRecentReads() {
  try {
    const parsed = JSON.parse(localStorage.getItem('doc_lens_recent_reads') || '[]');
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const out = [];
    for (const item of parsed) {
      if (!item || !item.path || seen.has(item.path)) continue;
      seen.add(item.path);
      out.push(item);
    }
    out.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return out;
  } catch (_) {
    return [];
  }
}

function buildResumeSectionHtml(recentReads, t) {
  if (!recentReads || recentReads.length === 0) return '';
  const primary = recentReads[0];
  const primaryRepo = resolveItemRepo(primary);
  const disp = primaryRepo ? parseRepoDisplay(primaryRepo) : { shortName: primary.repoName || t('header.repoBreadcrumb') };
  const accent = primaryRepo ? getRepoAccent(primaryRepo) : '#356ae6';
  const rawParts = safeDecodeURIComponent(primary.path).split('/').filter(Boolean).slice(0, -1);
  const folderHint = rawParts.length > 1 ? rawParts.slice(1).join(' / ') : (rawParts[0] || '');
  const excerptText = typeof primary.excerpt === 'string' && primary.excerpt.trim()
    ? primary.excerpt.trim()
    : (folderHint ? `${disp.shortName} · ${folderHint}` : '');
  const timeAgo = formatTimeAgo(primary.timestamp);
  const savedScroll = getSavedScrollPos(primary.path);
  const ratio = savedScroll && typeof savedScroll.ratio === 'number' ? Math.max(0, Math.min(1, savedScroll.ratio)) : 0;
  const pct = Math.round(ratio * 100);
  const showProgress = pct >= 3 && pct <= 99;
  const repoHomeRoute = primaryRepo ? (joinRoute(primaryRepo.RoutePrefix || '', '') || '/') : '';

  const secondaryReads = recentReads.slice(1, 4);
  const secondaryHtml = secondaryReads.length > 0 ? `
    <div class="desk-also-read">
      <span class="desk-also-label">${escapeHtml(t('desk.alsoReading'))}</span>
      <div class="desk-also-chips">
        ${secondaryReads.map((item) => {
          const r = resolveItemRepo(item);
          const rAccent = r ? getRepoAccent(r) : '#64748b';
          const title = resolveDocDisplayTitle(item.name, item.path);
          return `
            <a href="${escapeHtml(item.path)}" class="desk-also-chip" data-desk-route="${escapeHtml(item.path)}" data-full-title="${escapeHtml(title)}" data-tooltip-target=".desk-also-chip-text">
              <span class="desk-micro-dot" style="background-color:${escapeHtml(rAccent)};"></span>
              <span class="desk-also-chip-text">${escapeHtml(title)}</span>
            </a>
          `;
        }).join('')}
      </div>
    </div>
  ` : '';

  return `
    <section class="desk-resume-open" id="deskResumeCard" style="--card-accent:${escapeHtml(accent)};">
      <div class="desk-resume-grid">
        <div class="desk-resume-main">
          <div class="desk-resume-eyebrow-row">
            <span class="desk-resume-badge">${escapeHtml(t('desk.resumeLabel'))}</span>
            <span class="desk-resume-sep" aria-hidden="true">·</span>
            <span class="desk-resume-repo">
              <span class="desk-micro-dot" style="background-color:${escapeHtml(accent)};"></span>
              <span>${escapeHtml(disp.shortName)}</span>
            </span>
            <span class="desk-resume-sep" aria-hidden="true">·</span>
            <span class="desk-resume-time">${escapeHtml(timeAgo)}</span>
          </div>
          <a href="${escapeHtml(primary.path)}" class="desk-resume-title" data-desk-route="${escapeHtml(primary.path)}">
            ${escapeHtml(resolveDocDisplayTitle(primary.name, primary.path))}
          </a>
          ${excerptText ? `<p class="desk-resume-excerpt">${escapeHtml(excerptText)}</p>` : ''}
          ${showProgress ? `
            <div class="desk-resume-progress-row" aria-label="${escapeHtml(t('desk.progressLabel', { pct }))}">
              <span class="desk-progress-track"><span class="desk-progress-fill" style="width:${pct}%;"></span></span>
              <span class="desk-progress-pct">${escapeHtml(t('desk.progressLabel', { pct }))}</span>
            </div>
          ` : ''}
        </div>
        <div class="desk-resume-side">
          <button type="button" class="desk-resume-cta" data-desk-route="${escapeHtml(primary.path)}">
            <span>${escapeHtml(t('dashboard.continueRead'))}</span>
            ${icon('arrow-right', { size: 14, strokeWidth: 2.2 })}
          </button>
          ${repoHomeRoute ? `
            <button type="button" class="desk-resume-enter-link" data-desk-route="${escapeHtml(repoHomeRoute)}">
              <span>${escapeHtml(t('desk.enterPublication', { name: disp.shortName }))}</span>
            </button>
          ` : ''}
        </div>
      </div>
      ${secondaryHtml}
    </section>
  `;
}

function buildFeedRowsHtml(items, t) {
  if (!items || items.length === 0) {
    return `<div class="desk-feed-empty">${escapeHtml(t('desk.freshEmpty'))}</div>`;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const filtered = activeFeedFilter === 'all'
    ? items
    : items.filter((it) => (it.repo_id || '') === activeFeedFilter);

  if (filtered.length === 0) {
    return `<div class="desk-feed-empty">${escapeHtml(t('desk.freshFilterEmpty'))}</div>`;
  }

  const visible = feedExpanded ? filtered : filtered.slice(0, INITIAL_FEED_LIMIT);
  const rowsHtml = visible.map((it) => {
    const repo = resolveItemRepo(it);
    const disp = repo ? parseRepoDisplay(repo) : { shortName: it.repo_name || '' };
    const accent = repo ? getRepoAccent(repo) : '#475569';
    const cleanName = cleanDocTitle(it.name || '');
    const dirParts = String(it.path || '').split('/').slice(0, -1).filter(Boolean);
    const dirLabel = dirParts.length > 0 ? dirParts[dirParts.length - 1] : '';
    const fresh = isDocVeryFresh(it.mod_time, nowSec);
    const timeAgo = formatTimeAgo((it.mod_time || 0) * 1000);
    return `
      <a href="${escapeHtml(it.full_route)}" class="desk-feed-row" data-desk-route="${escapeHtml(it.full_route)}">
        <span class="desk-feed-spine" style="background-color:${escapeHtml(accent)};"></span>
        <span class="desk-feed-main">
          <span class="desk-feed-title">${escapeHtml(cleanName)}</span>
          <span class="desk-feed-meta">
            <span class="desk-feed-repo">${escapeHtml(disp.shortName)}</span>
            ${dirLabel ? `<span class="desk-feed-sep" aria-hidden="true">·</span><span class="desk-feed-dir" data-full-title="${escapeHtml(dirParts.join('/'))}"${dirParts.length > 1 ? ' data-tooltip-always="1"' : ''}>${escapeHtml(dirLabel)}</span>` : ''}
          </span>
        </span>
        <span class="desk-feed-time ${fresh ? 'is-fresh' : ''}">
          ${fresh ? '<span class="desk-fresh-dot" aria-hidden="true"></span>' : ''}<span>${escapeHtml(timeAgo)}</span>
        </span>
      </a>
    `;
  }).join('');

  const remaining = filtered.length - visible.length;
  const moreHtml = filtered.length > INITIAL_FEED_LIMIT ? `
    <button type="button" class="desk-feed-more-btn" id="deskFeedToggleBtn">
      <span>${escapeHtml(feedExpanded ? t('common.collapse') : t('desk.showMoreFresh', { count: remaining }))}</span>
      ${icon(feedExpanded ? 'chevron-up' : 'chevron-down', { size: 13, strokeWidth: 2.1 })}
    </button>
  ` : '';

  return rowsHtml + moreHtml;
}

function buildFilterRailHtml(libraryRepos, items, t) {
  const presentIds = new Set((items || []).map((it) => it.repo_id).filter(Boolean));
  const chips = [
    `<button type="button" class="desk-filter-chip ${activeFeedFilter === 'all' ? 'is-active' : ''}" data-feed-filter="all">${escapeHtml(t('desk.allPublications'))}</button>`
  ];
  libraryRepos.forEach((repo) => {
    if (presentIds.size > 0 && !presentIds.has(repo.ID) && activeFeedFilter !== repo.ID) return;
    const disp = parseRepoDisplay(repo);
    const accent = getRepoAccent(repo);
    const isAct = activeFeedFilter === repo.ID;
    chips.push(`
      <button type="button" class="desk-filter-chip ${isAct ? 'is-active' : ''}" data-feed-filter="${escapeHtml(repo.ID)}">
        ${isAct ? '' : `<span class="desk-micro-dot" style="background-color:${escapeHtml(accent)};"></span>`}
        <span>${escapeHtml(disp.shortName)}</span>
      </button>
    `);
  });
  return chips.join('');
}

function bindDeskRoutes(root) {
  if (!root) return;
  root.querySelectorAll('[data-desk-route]').forEach((node) => {
    node.addEventListener('click', (e) => {
      e.preventDefault();
      const target = node.getAttribute('data-desk-route');
      if (target) routeTo(target, true);
    });
  });
}

function updateFreshSectionDOM(libraryRepos, items, t) {
  const railEl = document.getElementById('deskFilterRail');
  const surfaceEl = document.getElementById('deskFeedSurface');
  if (railEl) {
    railEl.innerHTML = buildFilterRailHtml(libraryRepos, items, t);
    railEl.querySelectorAll('[data-feed-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-feed-filter') || 'all';
        if (next === activeFeedFilter) return;
        activeFeedFilter = next;
        feedExpanded = false;
        updateFreshSectionDOM(libraryRepos, state.globalRecentCache || [], t);
      });
    });
  }
  if (surfaceEl) {
    surfaceEl.innerHTML = buildFeedRowsHtml(items, t);
    bindDeskRoutes(surfaceEl);
    const toggleBtn = document.getElementById('deskFeedToggleBtn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        feedExpanded = !feedExpanded;
        updateFreshSectionDOM(libraryRepos, state.globalRecentCache || [], t);
      });
    }
  }
}

async function refreshGlobalRecentFeed(libraryRepos, t) {
  const seq = ++globalRecentSeq;
  try {
    const items = await fetchRecentDocs('all', 24);
    if (seq !== globalRecentSeq || !state.isGlobalDesk) return;
    if (!Array.isArray(items)) return;
    state.globalRecentCache = items;
    state.globalRecentFetchedAt = Date.now();
    saveStoredGlobalRecent(items);
    updateFreshSectionDOM(libraryRepos, items, t);
  } catch (_) {
    if (seq !== globalRecentSeq || !state.isGlobalDesk) return;
    if (!state.globalRecentCache) {
      const surfaceEl = document.getElementById('deskFeedSurface');
      if (surfaceEl) {
        surfaceEl.innerHTML = `<div class="desk-feed-empty">${escapeHtml(t('desk.freshEmpty'))}</div>`;
      }
    }
  }
}

export function renderGlobalDesk(options = {}) {
  state.isGlobalDesk = true;
  state.currentDoc = null;
  state.prevDoc = null;
  state.nextDoc = null;

  if (el.articleContainer) {
    el.articleContainer.classList.add('is-dashboard', 'is-global-desk');
  }
  if (typeof document !== 'undefined' && document.body?.classList) {
    document.body.classList.add('is-home-view', 'is-global-desk-view');
    document.body.classList.remove('desk-sidebar-peek');
  }
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  if (el.docPagination) el.docPagination.style.display = 'none';
  const progressBar = document.getElementById('readingProgressBar');
  if (progressBar) progressBar.classList.remove('is-visible');

  if (el.listenQueueDrawer && el.listenQueueDrawer.style.display !== 'none') {
    import('./listen-queue.js').then((m) => m.renderListenCurrentDocCard()).catch(() => {});
  }
  syncWorkspaceSwitcherUI();

  const t = window.t || ((k) => k);
  const brandName = (typeof document !== 'undefined' && document.querySelector('.brand-name')?.textContent?.trim()) || 'DocLens';
  if (typeof document !== 'undefined') {
    document.title = `${t('desk.title')} - ${brandName}`;
  }

  if (el.headerBreadcrumbs) {
    el.headerBreadcrumbs.innerHTML = `
      <span class="breadcrumb-current">${escapeHtml(t('desk.title'))}</span>
    `;
  }

  const { groups, utilityRepos, hasGroups } = groupLibraryRepos(state.repos, t('desk.otherGroup'));
  const libraryRepos = groups.flatMap((g) => g.repos);
  const totalDocs = libraryRepos.reduce((acc, r) => acc + (Number(r.doc_count) || 0), 0);
  const nowSec = Math.floor(Date.now() / 1000);

  if (activeFeedFilter !== 'all' && !libraryRepos.some((r) => r.ID === activeFeedFilter)) {
    activeFeedFilter = 'all';
  }

  const recentReads = readAllRecentReads();
  const resumeHtml = buildResumeSectionHtml(recentReads, t);
  if (!Array.isArray(state.globalRecentCache)) {
    const storedRecent = readStoredGlobalRecent();
    if (storedRecent) {
      state.globalRecentCache = storedRecent;
    }
  }
  const cachedFeed = Array.isArray(state.globalRecentCache) ? state.globalRecentCache : null;

  const shelfHtml = groups.map((group, gIdx) => {
    const labelHtml = hasGroups && group.name
      ? `<div class="desk-shelf-group-label" id="desk-group-${gIdx}">${escapeHtml(group.name)}</div>`
      : '';
    const cardsHtml = group.repos.map((repo) => {
      const disp = parseRepoDisplay(repo);
      const accent = getRepoAccent(repo);
      const iconName = getRepoIconName(repo);
      const route = joinRoute(repo.RoutePrefix || '', '') || '/';
      const count = Number(repo.doc_count) || 0;
      const skillCount = Number(repo.skill_count) || 0;
      const latestTs = Number(repo.latest_mod_time) || 0;
      const fresh = isRepoFresh(latestTs, nowSec);
      const timeLabel = latestTs > 0 ? formatTimeAgo(latestTs * 1000) : '';
      const skillPillHtml = skillCount > 0
        ? `<span class="desk-book-skill-pill">${icon('sparkles', { size: 10.5, strokeWidth: 2.1 })}<span>${escapeHtml(t('desk.skillsBadge', { count: skillCount }))}</span></span>`
        : '';
      return `
        <a href="${escapeHtml(route)}" class="desk-book-card" data-desk-route="${escapeHtml(route)}" style="--repo-accent:${escapeHtml(accent)};">
          <span class="desk-book-icon" aria-hidden="true">${icon(iconName, { size: 17, strokeWidth: 1.85 })}</span>
          <span class="desk-book-body">
            <span class="desk-book-top">
              <span class="desk-book-name">${escapeHtml(disp.shortName)}</span>
              <span class="desk-book-meta">
                ${skillPillHtml}
                <span class="desk-book-count">${count > 0 ? escapeHtml(t('dashboard.docsCount', { count })) : escapeHtml(t('desk.unindexedCount'))}</span>
                ${timeLabel ? `<span class="desk-book-sep" aria-hidden="true">·</span><span class="desk-book-time ${fresh ? 'is-fresh' : ''}">${fresh ? `<span class="desk-fresh-dot" title="${escapeHtml(t('desk.recentlyActive'))}" aria-hidden="true"></span>` : ''}<span>${escapeHtml(timeLabel)}</span></span>` : ''}
              </span>
            </span>
            <span class="desk-book-desc">${escapeHtml(repo.Description || t('dashboard.defaultDesc'))}</span>
          </span>
        </a>
      `;
    }).join('');
    return `<div class="desk-shelf-group">${labelHtml}<div class="desk-shelf-grid">${cardsHtml}</div></div>`;
  }).join('');

  const utilityHtml = utilityRepos.length > 0 ? `
    <section class="desk-utility-section" id="deskUtilitySection">
      ${utilityRepos.map((repo) => {
        const disp = parseRepoDisplay(repo);
        const route = joinRoute(repo.RoutePrefix || '', '') || '/';
        return `
          <a href="${escapeHtml(route)}" class="desk-utility-bar" data-desk-route="${escapeHtml(route)}">
            <span class="desk-utility-left">
              ${icon('folder', { size: 15, strokeWidth: 1.9 })}
              <span class="desk-utility-title">${escapeHtml(disp.shortName)}</span>
              <span class="desk-utility-prefix">${escapeHtml(repo.RoutePrefix || '/files')}</span>
            </span>
            <span class="desk-utility-right">
              <span>${escapeHtml(t('desk.utilityHint'))}</span>
              ${icon('arrow-right', { size: 13, strokeWidth: 2 })}
            </span>
          </a>
        `;
      }).join('')}
    </section>
  ` : '';

  const shelfCountMeta = totalDocs > 0
    ? t('desk.shelfMetaWithCount', { repos: libraryRepos.length, docs: totalDocs.toLocaleString() })
    : t('desk.shelfMeta', { repos: libraryRepos.length });

  el.articleBody.innerHTML = `
    <div class="desk-container">
      ${resumeHtml}

      <div class="desk-columns">
        <section class="desk-section desk-col-shelf" id="deskShelfSection">
          <div class="desk-section-head">
            <div class="desk-section-title-wrap">
              <h2 class="desk-section-title">${escapeHtml(t('desk.shelfTitle'))}</h2>
              <span class="desk-section-sub">${escapeHtml(shelfCountMeta)}</span>
            </div>
          </div>
          ${shelfHtml}
          ${utilityHtml}
        </section>

        <section class="desk-section desk-col-feed" id="deskFreshSection">
          <div class="desk-section-head">
            <div class="desk-section-title-wrap">
              <h2 class="desk-section-title">
                <span>${escapeHtml(t('desk.freshTitle'))}</span>
              </h2>
              <span class="desk-section-sub">${escapeHtml(t('desk.freshSub'))}</span>
            </div>
          </div>
          <div class="desk-filter-rail" id="deskFilterRail" role="tablist" aria-label="${escapeHtml(t('desk.filterAria'))}">
            ${buildFilterRailHtml(libraryRepos, cachedFeed || [], t)}
          </div>
          <div class="desk-feed-surface" id="deskFeedSurface">
            ${cachedFeed ? buildFeedRowsHtml(cachedFeed, t) : `<div class="desk-feed-empty">${escapeHtml(t('common.loading'))}</div>`}
          </div>
        </section>
      </div>
    </div>
  `;

  bindDeskRoutes(el.articleBody);
  if (cachedFeed) {
    updateFreshSectionDOM(libraryRepos, cachedFeed, t);
  }
  const isFreshBootstrap =
    Array.isArray(state.globalRecentCache) &&
    state.globalRecentFetchedAt > 0 &&
    Date.now() - state.globalRecentFetchedAt < 10000;
  if (!options?.skipNetworkFeed && !isFreshBootstrap) {
    refreshGlobalRecentFeed(libraryRepos, t);
  }
  buildDeskToc(!!resumeHtml, hasGroups ? groups : []);
  if (state.excerptsUiReady) {
    import('./excerpts-ui.js').then((m) => m.notifyExcerptsDocChanged()).catch(() => {});
  }
}
