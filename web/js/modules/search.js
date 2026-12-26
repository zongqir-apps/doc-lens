import { isMultiLocaleStaticBook, searchDocuments } from './api.js';
import { icon, SVG_ICONS } from './icons.js';
import { isLocalFolderActive } from './local-dir-provider.js';
import { closeAllModals, closeMobileSidebar, closeModal, openModal } from './preferences.js';
import { routeTo } from './reader.js';
import { getRepoAccent, isSkillDocPath, isUtilityRepo, matchesRepoQuery, parseRepoDisplay, resolveDocDisplayTitle } from './repo-meta.js';
import { el, state } from './state.js';
import { extractRecentDocsFromTree } from './tree.js';
import { escapeHtml, formatTimeAgo, joinRoute } from './utils.js';

let modalSearchDebounceTimer = null;
let modalSearchSeq = 0;
let modalSearchAbortController = null;

function cancelPendingModalSearch() {
  modalSearchSeq += 1;
  if (modalSearchAbortController) {
    try { modalSearchAbortController.abort(); } catch (_) {}
    modalSearchAbortController = null;
  }
}

// =========================================================================
// 全局极速搜索模块 (Command Palette & Full-Text Search)
// =========================================================================
export function openQuickSearchModal(initialQuery = '') {
  if (state.isShareMode || !state.authenticated) return;
  if (!el.searchModal) el.searchModal = document.getElementById('searchModal');
  if (!el.modalSearchInput) el.modalSearchInput = document.getElementById('modalSearchInput');
  if (!el.searchModal) return;
  openModal(el.searchModal);

  if (!state.searchModalMode) state.searchModalMode = 'title';
  updateSearchModeUI();

  if (el.modalSearchScope) {
    const hideScope = !state.repos || state.repos.length <= 1 || isMultiLocaleStaticBook() || isLocalFolderActive() || !!state.staticManifest?.single_book;
    el.modalSearchScope.style.display = hideScope ? 'none' : '';
    if (!hideScope) {
      const t = window.t || ((k) => k);
      const hasUtilityRepo = Array.isArray(state.repos) && state.repos.some((r) => isUtilityRepo(r));
      if (el.modalSearchScope.options && typeof document !== 'undefined') {
        let utilOpt = Array.from(el.modalSearchScope.options).find((o) => o.value === 'all_with_utility');
        if (hasUtilityRepo && !utilOpt && typeof document.createElement === 'function') {
          utilOpt = document.createElement('option');
          utilOpt.value = 'all_with_utility';
          utilOpt.setAttribute('data-i18n', 'search.scopeAllWithCode');
          el.modalSearchScope.appendChild(utilOpt);
        }
        if (utilOpt) {
          if (hasUtilityRepo) {
            utilOpt.textContent = t('search.scopeAllWithCode');
          } else {
            utilOpt.remove();
          }
        }
      }
      const savedScope = state.searchModalScope === ''
        ? ''
        : (state.searchModalScope === 'all_with_utility' && hasUtilityRepo ? 'all_with_utility' : 'all');
      el.modalSearchScope.value = savedScope;
      if (state.currentRepo && el.modalSearchScope.options) {
        const curOpt = Array.from(el.modalSearchScope.options).find((o) => o.value === '');
        if (curOpt) {
          curOpt.textContent = t('search.scopeCurrentPrefix', { name: parseRepoDisplay(state.currentRepo).shortName });
        }
      }
    }
  }

  if (initialQuery && el.modalSearchInput) {
    el.modalSearchInput.value = initialQuery;
  }

  setTimeout(() => {
    if (el.modalSearchInput) {
      el.modalSearchInput.focus();
      el.modalSearchInput.select();
    }
  }, 60);

  const q = el.modalSearchInput ? el.modalSearchInput.value.trim() : '';
  if (q) {
    triggerModalSearch(true);
  } else if (!state.searchModalResults || state.searchModalResults.length === 0) {
    renderSearchEmptyState();
  }
}

function closeQuickSearchModal() {
  cancelPendingModalSearch();
  if (el.searchModal) closeModal(el.searchModal);
}

export function switchSearchMode(mode) {
  if (state.searchModalMode === mode) return;
  state.searchModalMode = mode;
  updateSearchModeUI();
  triggerModalSearch(true);
}

function updateSearchModeUI() {
  const isTitle = state.searchModalMode === 'title';
  if (el.searchTabTitle) {
    el.searchTabTitle.classList.toggle('active', isTitle);
    el.searchTabTitle.setAttribute('aria-selected', String(isTitle));
  }
  if (el.searchTabContent) {
    el.searchTabContent.classList.toggle('active', !isTitle);
    el.searchTabContent.setAttribute('aria-selected', String(!isTitle));
  }

  if (el.modalSearchInput) {
    const t = window.t || ((k) => k);
    el.modalSearchInput.placeholder = isTitle
      ? t('search.inputPlaceholderTitle')
      : t('search.inputPlaceholderContent');
  }
}

export function onModalSearchInput(e) {
  const q = e.target.value.trim();
  if (el.modalSearchClearBtn) {
    el.modalSearchClearBtn.style.display = q ? 'flex' : 'none';
  }
  clearTimeout(modalSearchDebounceTimer);
  modalSearchDebounceTimer = setTimeout(() => {
    triggerModalSearch();
  }, 180);
}

export function clearModalSearch() {
  clearTimeout(modalSearchDebounceTimer);
  cancelPendingModalSearch();
  if (el.modalSearchInput) {
    el.modalSearchInput.value = '';
    el.modalSearchInput.focus();
  }
  if (el.modalSearchClearBtn) {
    el.modalSearchClearBtn.style.display = 'none';
  }
  state.searchModalResults = [];
  state.searchModalSelectedIndex = -1;
  renderSearchEmptyState();
}

export async function triggerModalSearch(immediate = false) {
  const q = el.modalSearchInput ? el.modalSearchInput.value.trim() : '';
  cancelPendingModalSearch();
  if (!q) {
    state.searchModalResults = [];
    state.searchModalSelectedIndex = -1;
    renderSearchEmptyState();
    return;
  }

  const seq = modalSearchSeq;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  modalSearchAbortController = controller;
  renderSearchLoadingState();

  const scopeVal = el.modalSearchScope ? el.modalSearchScope.value : '';
  const isAllScope = scopeVal === 'all' || scopeVal === 'all_with_utility';
  const repoParam = scopeVal === 'all_with_utility'
    ? 'all_with_utility'
    : (scopeVal === 'all' ? 'all' : (state.currentRepo ? state.currentRepo.ID : ''));
  const mode = state.searchModalMode || 'title';

  try {
    const data = await searchDocuments({
      q,
      repo: repoParam,
      mode,
      limit: 35,
      signal: controller ? controller.signal : null
    });
    if (seq !== modalSearchSeq) return;
    let combined = Array.isArray(data) ? data : [];
    if (mode === 'title' && isAllScope && Array.isArray(state.repos) && state.repos.length > 1) {
      const t = window.t || ((k) => k);
      const repoJumps = state.repos
        .filter((r) => matchesRepoQuery(r, q))
        .slice(0, 3)
        .map((r) => {
          const disp = parseRepoDisplay(r);
          return {
            is_repo_jump: true,
            repo_id: r.ID,
            repo_name: disp.shortName,
            repo_accent: getRepoAccent(r),
            path: r.RoutePrefix || '/',
            full_route: joinRoute(r.RoutePrefix || '', '') || '/',
            title: disp.shortName,
            snippet: r.Description || disp.subtitle || '',
            ext: '',
            jump_label: t('desk.enterPublicationShort')
          };
        });
      if (repoJumps.length > 0) {
        combined = [...repoJumps, ...combined];
      }
    }
    state.searchModalResults = combined;
    state.searchModalSelectedIndex = state.searchModalResults.length > 0 ? 0 : -1;
    renderSearchResults(state.searchModalResults, q);
  } catch (err) {
    if ((err && err.name === 'AbortError') || seq !== modalSearchSeq) {
      return;
    }
    if (el.modalSearchResults) {
      const t = window.t || ((k) => k);
      el.modalSearchResults.innerHTML = `
        <div class="search-empty-state">
          <div class="search-empty-text" style="color:var(--danger-color);">${escapeHtml(t('search.errorTitle'))}</div>
          <div class="search-empty-sub">${escapeHtml(err.message || t('search.errorFallback'))}</div>
        </div>
      `;
    }
  } finally {
    if (modalSearchAbortController === controller) {
      modalSearchAbortController = null;
    }
  }
}

function renderSearchEmptyState() {
  if (!el.modalSearchResults) return;
  if (el.modalSearchCount) el.modalSearchCount.style.display = 'none';

  const scopeVal = el.modalSearchScope ? el.modalSearchScope.value : '';
  const useGlobalRecent = (scopeVal === 'all' || scopeVal === 'all_with_utility') && Array.isArray(state.globalRecentCache) && state.globalRecentCache.length > 0;
  const cleanPrefix = joinRoute(state.currentRepo ? state.currentRepo.RoutePrefix || '' : '', '');
  const recentDocs = useGlobalRecent ? state.globalRecentCache.slice(0, 7) : extractRecentDocsFromTree(state.treeData, cleanPrefix, 7);

  if (recentDocs.length > 0) {
    const recentItems = useGlobalRecent
      ? recentDocs.map((d) => ({
          repo_id: d.repo_id || '',
          repo_name: parseRepoDisplay({ Name: d.repo_name, ID: d.repo_id }).shortName,
          path: d.path,
          full_route: d.full_route,
          title: (d.name || '').replace(/\.(md|markdown|mdown)$/i, ''),
          ext: '.md',
          mod_time: d.mod_time,
          snippet: formatTimeAgo((d.mod_time || 0) * 1000)
        }))
      : recentDocs.map(d => ({
          repo_id: state.currentRepo?.ID || '',
          repo_name: parseRepoDisplay(state.currentRepo).shortName,
          path: d.path,
          full_route: d.fullRoute,
          title: d.name,
          ext: '.md',
          mod_time: d.modTime,
          snippet: formatTimeAgo(d.modTime * 1000)
        }));

    state.searchModalResults = recentItems;
    state.searchModalSelectedIndex = 0;

    const html = recentItems.map((item, idx) => {
      const isSelected = idx === 0;
      return `
        <div class="search-result-item ${isSelected ? 'selected' : ''}" data-index="${idx}">
          <div class="search-item-header">
            <div class="search-item-title-wrap">
              <span class="search-item-icon">${SVG_ICONS.markdown}</span>
              <span>${escapeHtml(item.title)}</span>
            </div>
            <span class="search-item-repo-badge"><span class="inline-meta-svg">${SVG_ICONS.clock}</span>${escapeHtml(item.snippet)}</span>
          </div>
          <div class="search-item-path">${escapeHtml(item.path)}</div>
        </div>
      `;
    }).join('');

    const t = window.t || ((k) => k);
    el.modalSearchResults.innerHTML = `
      <div class="search-modal-recent-header">
        <span style="display:inline-flex;align-items:center;gap:5px;">${SVG_ICONS.clock}${t('sidebar.sectionRecentCreated')}</span>
        <span class="search-modal-recent-hint">${t('search.hintSelect')} ↑ ↓, Enter ${t('search.hintOpen')}</span>
      </div>
      ${html}
    `;

    el.modalSearchResults.querySelectorAll('.search-result-item').forEach(itemEl => {
      const idx = parseInt(itemEl.dataset.index, 10);
      itemEl.addEventListener('click', () => {
        selectSearchResult(state.searchModalResults[idx]);
      });
      itemEl.addEventListener('mouseenter', () => {
        state.searchModalSelectedIndex = idx;
        updateSearchItemSelection();
      });
    });
    return;
  }

  const t = window.t || ((k) => k);
  el.modalSearchResults.innerHTML = `
    <div class="search-empty-state">
      <div class="search-empty-icon">
        ${icon('search', { size: 32, strokeWidth: 1.6 })}
      </div>
      <div class="search-empty-text">${t('search.emptyText')}</div>
      <div class="search-empty-sub">${t('search.emptySub')}</div>
    </div>
  `;
}

function renderSearchLoadingState() {
  if (!el.modalSearchResults) return;
  if (el.modalSearchCount) el.modalSearchCount.style.display = 'none';
  const t = window.t || ((k) => k);
  el.modalSearchResults.innerHTML = `
    <div class="search-loading-state">
      <div class="mindmap-spinner" style="margin-bottom:12px;"></div>
      <div class="search-empty-text" style="font-weight:normal;color:var(--text-secondary);">${t('search.searching')}</div>
    </div>
  `;
}

function renderSearchResults(items, query) {
  if (!el.modalSearchResults) return;

  const t = window.t || ((k) => k);
  if (!items || items.length === 0) {
    if (el.modalSearchCount) el.modalSearchCount.style.display = 'none';
    el.modalSearchResults.innerHTML = `
      <div class="search-empty-state">
        <div class="search-empty-text">${t('search.noResults')}</div>
        <div class="search-empty-sub">${t('search.emptySub')}</div>
      </div>
    `;
    return;
  }

  if (el.modalSearchCount) {
    el.modalSearchCount.textContent = t('search.countFound', { count: items.length });
    el.modalSearchCount.style.display = 'block';
  }

  const terms = splitSearchTerms(query);
  const pattern = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const qRegex = pattern ? new RegExp(`(${pattern})`, 'gi') : null;
  const markText = (raw) => {
    const str = String(raw == null ? '' : raw);
    if (!qRegex) return escapeHtml(str);
    qRegex.lastIndex = 0;
    let out = '';
    let lastIdx = 0;
    let m;
    while ((m = qRegex.exec(str)) !== null) {
      if (m.index > lastIdx) out += escapeHtml(str.slice(lastIdx, m.index));
      out += `<mark class="search-highlight">${escapeHtml(m[0])}</mark>`;
      lastIdx = m.index + m[0].length;
      if (m[0].length === 0) break;
    }
    if (lastIdx < str.length) out += escapeHtml(str.slice(lastIdx));
    return out;
  };

  const html = items.map((item, idx) => {
    const isSelected = idx === state.searchModalSelectedIndex;
    const isJump = !!item.is_repo_jump;
    const isSkill = !isJump && Boolean(item.is_skill || isSkillDocPath(item.path));
    const displayTitle = isJump ? item.title : (isSkill ? resolveDocDisplayTitle(item.title, item.path) : item.title);
    const highlightedTitle = markText(displayTitle);
    const highlightedPath = markText(item.path);

    let snippetHtml = '';
    if (item.snippet) {
      const highlightedSnippet = markText(item.snippet);
      const lineBadge = item.line_number ? `<span style="opacity:0.7;margin-right:6px;font-size:11px;">L${item.line_number}:</span>` : '';
      snippetHtml = `<div class="search-item-snippet">${lineBadge}${highlightedSnippet}</div>`;
    }

    const ext = (item.ext || '').toLowerCase();
    let iconSvg = SVG_ICONS.text;
    if (isSkill) {
      iconSvg = icon('sparkles', { size: 14, strokeWidth: 2, color: '#0d9488' });
    } else if (ext === '.md' || ext === '.markdown') {
      iconSvg = SVG_ICONS.markdown;
    } else if (ext === '.pdf') {
      iconSvg = SVG_ICONS.pdf;
    } else if (['.go', '.py', '.js', '.ts', '.sh', '.json', '.sql'].includes(ext)) {
      iconSvg = SVG_ICONS.code;
    }

    const repoObj = item.repo_id ? (state.repos || []).find((r) => r.ID === item.repo_id) : null;
    const repoShort = repoObj ? parseRepoDisplay(repoObj).shortName : (item.repo_name ? parseRepoDisplay({ Name: item.repo_name, ID: item.repo_id }).shortName : '');
    const repoAccent = item.repo_accent || (repoObj ? getRepoAccent(repoObj) : '');
    const iconSvgToUse = isJump ? icon('book-open', { size: 14, strokeWidth: 2, color: repoAccent || undefined }) : iconSvg;
    const skillTagHtml = isSkill ? '<span class="search-item-skill-tag">SKILL</span>' : '';
    const badgeHtml = isJump
      ? `<span class="search-item-repo-badge is-jump">${escapeHtml(item.jump_label || 'Enter')}</span>`
      : (repoShort ? `<span class="search-item-repo-badge">${repoAccent ? `<span class="desk-micro-dot" style="background-color:${escapeHtml(repoAccent)};"></span>` : ''}${escapeHtml(repoShort)}</span>` : '');

    return `
      <div class="search-result-item ${isJump ? 'is-repo-jump' : ''} ${isSelected ? 'selected' : ''}" data-index="${idx}">
        <div class="search-item-header">
          <div class="search-item-title-wrap">
            <span class="search-item-icon">${iconSvgToUse}</span>
            <span>${highlightedTitle}</span>
            ${skillTagHtml}
          </div>
          ${badgeHtml}
        </div>
        <div class="search-item-path">${highlightedPath}</div>
        ${snippetHtml}
      </div>
    `;
  }).join('');

  el.modalSearchResults.innerHTML = html;

  // 绑定点击与 hover
  el.modalSearchResults.querySelectorAll('.search-result-item').forEach(itemEl => {
    const idx = parseInt(itemEl.dataset.index, 10);
    itemEl.addEventListener('click', () => {
      selectSearchResult(state.searchModalResults[idx]);
    });
    itemEl.addEventListener('mouseenter', () => {
      state.searchModalSelectedIndex = idx;
      updateSearchItemSelection();
    });
  });
}

function updateSearchItemSelection() {
  if (!el.modalSearchResults) return;
  const items = el.modalSearchResults.querySelectorAll('.search-result-item');
  items.forEach((itemEl, idx) => {
    const isSel = idx === state.searchModalSelectedIndex;
    itemEl.classList.toggle('selected', isSel);
    if (isSel) {
      itemEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
}

function selectSearchResult(item) {
  if (!item || !item.full_route) return;
  const activeQuery = el.modalSearchInput ? el.modalSearchInput.value.trim() : '';
  const shouldHighlight = state.searchModalMode === 'content' && activeQuery.length > 0;
  clearTimeout(modalSearchDebounceTimer);
  cancelPendingModalSearch();
  closeAllModals();
  closeMobileSidebar();
  if (shouldHighlight) {
    routeTo(item.full_route, true, { searchQuery: activeQuery, searchSnippet: item.snippet || '' });
  } else {
    routeTo(item.full_route, true);
  }
}

export function splitSearchTerms(query) {
  if (!query || typeof query !== 'string') return [];
  const seen = new Set();
  const terms = [];
  for (const part of query.trim().split(/\s+/)) {
    const clean = part.trim();
    const low = clean.toLowerCase();
    if (!low || seen.has(low)) continue;
    seen.add(low);
    terms.push(clean);
  }
  return terms.sort((a, b) => b.length - a.length);
}

let activeSearchMarks = [];
let activeSearchMarkIdx = -1;
let searchHitKeyHandler = null;

function activateSearchHitAt(index) {
  if (!activeSearchMarks.length) return;
  const len = activeSearchMarks.length;
  const nextIdx = ((index % len) + len) % len;
  activeSearchMarks.forEach((m) => m.classList.remove('is-primary-hit'));
  activeSearchMarkIdx = nextIdx;
  const targetMark = activeSearchMarks[nextIdx];
  if (!targetMark) return;

  const collapsedCode = targetMark.closest('.code-block-wrapper.is-collapsed');
  if (collapsedCode) {
    collapsedCode.classList.remove('is-collapsed');
    const toggleBtn = collapsedCode.querySelector('.code-toggle-btn');
    const toggleText = collapsedCode.querySelector('.code-toggle-text');
    const t = window.t || ((k) => k);
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
    if (toggleText) toggleText.textContent = t('article.collapse');
  }

  targetMark.classList.add('is-primary-hit');
  const countEl = el.articleBody?.querySelector('.search-hit-count');
  if (countEl) countEl.textContent = `${nextIdx + 1} / ${len}`;
  requestAnimationFrame(() => {
    targetMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

export function clearSearchHighlights() {
  activeSearchMarks = [];
  activeSearchMarkIdx = -1;
  if (searchHitKeyHandler && typeof window !== 'undefined') {
    window.removeEventListener('keydown', searchHitKeyHandler);
    searchHitKeyHandler = null;
  }
  if (!el.articleBody) return;
  const banner = el.articleBody.querySelector('.search-hit-banner');
  if (banner) banner.remove();
  const marks = el.articleBody.querySelectorAll('mark.doc-search-hit');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    parent.normalize();
  });
}

export function highlightAndScrollToSearchMatch(query, snippet = '') {
  clearSearchHighlights();
  if (!el.articleBody || typeof document === 'undefined' || typeof document.createTreeWalker !== 'function') return 0;
  const terms = splitSearchTerms(query);
  if (terms.length === 0) return 0;

  const root = el.articleBody.querySelector('.markdown-body') || el.articleBody;
  const escaped = terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const matcher = new RegExp(`(${escaped})`, 'gi');
  const maxMarks = 180;

  const textNodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('script, style, mark, .doc-properties-card, .mermaid-wrapper, .heading-anchor-btn, .code-header-bar, .search-hit-banner')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  let curNode;
  while ((curNode = walker.nextNode())) {
    textNodes.push(curNode);
  }

  const createdMarks = [];
  for (const textNode of textNodes) {
    if (createdMarks.length >= maxMarks) break;
    const raw = textNode.nodeValue;
    matcher.lastIndex = 0;
    if (!matcher.test(raw)) continue;
    matcher.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let m;
    while ((m = matcher.exec(raw)) !== null && createdMarks.length < maxMarks) {
      if (m.index > lastIdx) {
        frag.appendChild(document.createTextNode(raw.slice(lastIdx, m.index)));
      }
      const mark = document.createElement('mark');
      mark.className = 'doc-search-hit';
      mark.textContent = m[0];
      frag.appendChild(mark);
      createdMarks.push(mark);
      lastIdx = m.index + m[0].length;
      if (m[0].length === 0) break;
    }
    if (lastIdx < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(lastIdx)));
    }
    if (textNode.parentNode) {
      textNode.parentNode.replaceChild(frag, textNode);
    }
  }

  if (createdMarks.length === 0) return 0;

  let primaryMark = createdMarks[0];
  const cleanSnippet = (snippet || '').replace(/^\.\.\.|\.\.\.$/g, '').trim().toLowerCase();
  if (cleanSnippet.length >= 6) {
    const snippetAnchor = cleanSnippet.slice(0, 32);
    const matchedBySnippet = createdMarks.find((mark) => {
      const blk = mark.closest('p, li, td, th, blockquote, pre, h1, h2, h3, h4, h5, h6');
      return blk && (blk.textContent || '').toLowerCase().includes(snippetAnchor);
    });
    if (matchedBySnippet) primaryMark = matchedBySnippet;
  }

  const initialIdx = Math.max(0, createdMarks.indexOf(primaryMark));
  activeSearchMarks = createdMarks;
  activeSearchMarkIdx = initialIdx;

  const t = window.t || ((k) => k);
  const banner = document.createElement('div');
  banner.className = 'search-hit-banner';
  const multiHits = createdMarks.length > 1;
  banner.innerHTML = `
    <span class="search-hit-banner-info">
      ${SVG_ICONS.search}
      <span>${escapeHtml(t('article.searchHitBanner', { query }))}</span>
      <span class="search-hit-count">${initialIdx + 1} / ${createdMarks.length}</span>
    </span>
    <div class="search-hit-actions">
      <button type="button" class="search-hit-nav-btn" id="searchHitPrevBtn" title="${escapeHtml(t('search.prevHitTitle'))}" aria-label="${escapeHtml(t('search.prevHitTitle'))}" ${multiHits ? '' : 'disabled'}>${SVG_ICONS.chevronUp}</button>
      <button type="button" class="search-hit-nav-btn" id="searchHitNextBtn" title="${escapeHtml(t('search.nextHitTitle'))}" aria-label="${escapeHtml(t('search.nextHitTitle'))}" ${multiHits ? '' : 'disabled'}>${SVG_ICONS.chevronDown}</button>
      <button type="button" class="search-hit-clear-btn">${escapeHtml(t('article.clearHighlight'))}</button>
    </div>
  `;
  banner.querySelector('#searchHitPrevBtn')?.addEventListener('click', () => activateSearchHitAt(activeSearchMarkIdx - 1));
  banner.querySelector('#searchHitNextBtn')?.addEventListener('click', () => activateSearchHitAt(activeSearchMarkIdx + 1));
  banner.querySelector('.search-hit-clear-btn')?.addEventListener('click', clearSearchHighlights);
  el.articleBody.insertBefore(banner, el.articleBody.firstChild);

  if (multiHits && typeof window !== 'undefined') {
    searchHitKeyHandler = (e) => {
      if (e.key === 'F3' && activeSearchMarks.length > 1) {
        e.preventDefault();
        activateSearchHitAt(activeSearchMarkIdx + (e.shiftKey ? -1 : 1));
      }
    };
    window.addEventListener('keydown', searchHitKeyHandler);
  }

  activateSearchHitAt(initialIdx);
  return createdMarks.length;
}

export function onModalSearchKeydown(e) {
  const results = state.searchModalResults || [];

  if (e.key === 'Tab') {
    e.preventDefault();
    switchSearchMode(state.searchModalMode === 'title' ? 'content' : 'title');
    return;
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (results.length > 0) {
      state.searchModalSelectedIndex = (state.searchModalSelectedIndex + 1) % results.length;
      updateSearchItemSelection();
    }
    return;
  }

  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (results.length > 0) {
      state.searchModalSelectedIndex = (state.searchModalSelectedIndex - 1 + results.length) % results.length;
      updateSearchItemSelection();
    }
    return;
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    if (results.length > 0 && state.searchModalSelectedIndex >= 0) {
      selectSearchResult(results[state.searchModalSelectedIndex]);
    }
    return;
  }
}
