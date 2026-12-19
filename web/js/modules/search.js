import { SVG_ICONS } from './icons.js';
import { closeAllModals, closeMobileSidebar, closeModal, openModal } from './preferences.js';
import { routeTo } from './reader.js';
import { el, state } from './state.js';
import { extractRecentDocsFromTree } from './tree.js';
import { escapeHtml, formatTimeAgo } from './utils.js';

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
  if (!el.searchModal) el.searchModal = document.getElementById('searchModal');
  if (!el.modalSearchInput) el.modalSearchInput = document.getElementById('modalSearchInput');
  if (!el.searchModal) return;
  openModal(el.searchModal);

  if (!state.searchModalMode) state.searchModalMode = 'title';
  updateSearchModeUI();

  if (el.modalSearchScope && state.currentRepo) {
    if (!el.modalSearchScope.value) {
      el.modalSearchScope.options[0].textContent = `当前: ${state.currentRepo.Name}`;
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
  if (el.searchTabTitle) el.searchTabTitle.classList.toggle('active', isTitle);
  if (el.searchTabContent) el.searchTabContent.classList.toggle('active', !isTitle);

  if (el.modalSearchInput) {
    el.modalSearchInput.placeholder = isTitle
      ? '搜索文档标题、文件名或相对路径 (按 Tab 键切换正文)...'
      : '输入关键词在全文正文中检索细节 (按 Tab 键切换标题)...';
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
  const repoParam = scopeVal === 'all' ? 'all' : (state.currentRepo ? state.currentRepo.ID : '');
  const mode = state.searchModalMode || 'title';

  try {
    const fetchOpts = controller ? { signal: controller.signal } : {};
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&repo=${encodeURIComponent(repoParam)}&mode=${encodeURIComponent(mode)}&limit=35`, fetchOpts);
    if (seq !== modalSearchSeq) return;
    if (!res.ok) throw new Error('搜索失败');
    const data = await res.json();
    if (seq !== modalSearchSeq) return;
    state.searchModalResults = Array.isArray(data) ? data : [];
    state.searchModalSelectedIndex = state.searchModalResults.length > 0 ? 0 : -1;
    renderSearchResults(state.searchModalResults, q);
  } catch (err) {
    if ((err && err.name === 'AbortError') || seq !== modalSearchSeq) {
      return;
    }
    if (el.modalSearchResults) {
      el.modalSearchResults.innerHTML = `
        <div class="search-empty-state">
          <div class="search-empty-text" style="color:var(--danger-color);">检索请求异常</div>
          <div class="search-empty-sub">${escapeHtml(err.message || '网络连接超时')}</div>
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

  const cleanPrefix = '/' + (state.currentRepo ? state.currentRepo.RoutePrefix || '' : '').replace(/^\/+|\/+$/g, '');
  const recentDocs = extractRecentDocsFromTree(state.treeData, cleanPrefix, 7);

  if (recentDocs.length > 0) {
    const recentItems = recentDocs.map(d => ({
      repo_id: state.currentRepo?.ID || '',
      repo_name: state.currentRepo?.Name || '',
      path: d.path,
      full_route: d.fullRoute,
      title: d.name,
      ext: '.md',
      mod_time: d.modTime,
      snippet: `⏱️ ${formatTimeAgo(d.modTime * 1000)}`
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
            <span class="search-item-repo-badge">${escapeHtml(item.snippet)}</span>
          </div>
          <div class="search-item-path">${escapeHtml(item.path)}</div>
        </div>
      `;
    }).join('');

    const t = window.t || ((k) => k);
    el.modalSearchResults.innerHTML = `
      <div class="search-modal-recent-header">
        <span>⏱️ ${t('sidebar.sectionRecentCreated')}</span>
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
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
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

  const safeQ = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const qRegex = new RegExp(`(${safeQ})`, 'gi');

  const html = items.map((item, idx) => {
    const isSelected = idx === state.searchModalSelectedIndex;
    const highlightedTitle = escapeHtml(item.title).replace(qRegex, '<mark class="search-highlight">$1</mark>');
    const highlightedPath = escapeHtml(item.path).replace(qRegex, '<mark class="search-highlight">$1</mark>');
    
    let snippetHtml = '';
    if (item.snippet) {
      const highlightedSnippet = escapeHtml(item.snippet).replace(qRegex, '<mark class="search-highlight">$1</mark>');
      const lineBadge = item.line_number ? `<span style="opacity:0.7;margin-right:6px;font-size:11px;">L${item.line_number}:</span>` : '';
      snippetHtml = `<div class="search-item-snippet">${lineBadge}${highlightedSnippet}</div>`;
    }

    const ext = (item.ext || '').toLowerCase();
    let iconSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';
    if (ext === '.md' || ext === '.markdown') {
      iconSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>';
    } else if (['.go', '.py', '.js', '.ts', '.sh', '.json', '.sql'].includes(ext)) {
      iconSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>';
    }

    return `
      <div class="search-result-item ${isSelected ? 'selected' : ''}" data-index="${idx}">
        <div class="search-item-header">
          <div class="search-item-title-wrap">
            <span class="search-item-icon">${iconSvg}</span>
            <span>${highlightedTitle}</span>
          </div>
          ${item.repo_name ? `<span class="search-item-repo-badge">${escapeHtml(item.repo_name)}</span>` : ''}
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
  clearTimeout(modalSearchDebounceTimer);
  cancelPendingModalSearch();
  closeAllModals();
  closeMobileSidebar();
  routeTo(item.full_route);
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
