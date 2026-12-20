import { isMultiLocaleStaticBook } from './api.js';
import { icon } from './icons.js';
import { isLocalFolderActive } from './local-dir-provider.js';
import { closeHeaderPopovers, closeModal, openModal } from './preferences.js';
import { routeTo } from './reader.js';
import {
  getRepoAccent,
  getRepoIconName,
  groupLibraryRepos,
  isRepoFresh,
  matchesRepoQuery,
  parseRepoDisplay,
  shouldUseGlobalDesk
} from './repo-meta.js';
import { el, state } from './state.js';
import { escapeHtml, joinRoute } from './utils.js';

let activeSwitcherItems = [];
let activeSwitcherIdx = -1;
let switcherBound = false;

export function getGlobalDeskContext() {
  return {
    isShareMode: !!state.isShareMode,
    isLocalFolder: isLocalFolderActive(),
    isMultiLocaleStatic: isMultiLocaleStaticBook(),
    singleBook: !!state.staticManifest?.single_book
  };
}

export function isGlobalDeskEnabled() {
  return shouldUseGlobalDesk(state.repos, getGlobalDeskContext());
}

export function syncWorkspaceSwitcherUI() {
  const btn = el.workspaceSwitcherBtn || (typeof document !== 'undefined' ? document.getElementById('workspaceSwitcherBtn') : null);
  const sep = el.workspaceCtxSep || (typeof document !== 'undefined' ? document.getElementById('workspaceCtxSep') : null);
  const dot = el.workspaceCtxDot || (typeof document !== 'undefined' ? document.getElementById('workspaceCtxDot') : null);
  const label = el.workspaceCtxLabel || (typeof document !== 'undefined' ? document.getElementById('workspaceCtxLabel') : null);

  const multi = isGlobalDeskEnabled() && !state.isShareMode;
  if (typeof document !== 'undefined' && document.body?.classList) {
    document.body.classList.toggle('is-multi-repo', multi);
  }
  if (!btn) return;
  btn.style.display = multi ? 'inline-flex' : 'none';
  if (sep) sep.style.display = multi ? 'inline-block' : 'none';
  if (!multi) return;

  const t = window.t || ((k) => k);
  if (state.isGlobalDesk || !state.currentRepo) {
    if (dot) {
      dot.style.backgroundColor = 'var(--accent-color)';
      dot.classList.add('is-desk');
    }
    if (label) label.textContent = t('desk.shortTitle');
  } else {
    const disp = parseRepoDisplay(state.currentRepo);
    const accent = getRepoAccent(state.currentRepo);
    if (dot) {
      dot.style.backgroundColor = accent;
      dot.classList.remove('is-desk');
    }
    if (label) label.textContent = disp.shortName;
  }
}

function renderSwitcherList(query = '') {
  const listEl = el.workspaceSwitcherList || document.getElementById('workspaceSwitcherList');
  const footerEl = el.workspaceSwitcherFooter || document.getElementById('workspaceSwitcherFooter');
  if (!listEl) return;

  const t = window.t || ((k) => k);
  const q = String(query || '').trim();
  const { groups, utilityRepos, hasGroups } = groupLibraryRepos(state.repos, t('desk.otherGroup'));

  activeSwitcherItems = [];
  let html = '';

  if (!q) {
    const deskActive = !!state.isGlobalDesk;
    activeSwitcherItems.push({ kind: 'desk', route: '/' });
    html += `
      <button type="button" class="ws-item ws-item-desk ${deskActive ? 'is-active' : ''}" data-ws-idx="0" role="option" aria-selected="${deskActive ? 'true' : 'false'}">
        <span class="ws-desk-icon">${icon('layout-grid', { size: 14, strokeWidth: 1.9 })}</span>
        <span class="ws-item-body">
          <span class="ws-item-name">${escapeHtml(t('desk.title'))}</span>
          <span class="ws-item-desc">${escapeHtml(t('switcher.deskDesc'))}</span>
        </span>
        ${deskActive ? `<span class="ws-item-check">${icon('check', { size: 13, strokeWidth: 2.4 })}</span>` : ''}
      </button>
    `;
    if (groups.length > 0) {
      html += '<div class="ws-divider" aria-hidden="true"></div>';
    }
  }

  let hasMatchedRepo = false;
  groups.forEach((group) => {
    const matched = group.repos.filter((r) => matchesRepoQuery(r, q));
    if (matched.length === 0) return;
    hasMatchedRepo = true;
    if (hasGroups && group.name) {
      html += `<div class="ws-group-label">${escapeHtml(group.name)}</div>`;
    }
    matched.forEach((repo) => {
      const idx = activeSwitcherItems.length;
      const route = joinRoute(repo.RoutePrefix || '', '') || '/';
      activeSwitcherItems.push({ kind: 'repo', repo, route });
      const disp = parseRepoDisplay(repo);
      const accent = getRepoAccent(repo);
      const iconName = getRepoIconName(repo);
      const isCur = !state.isGlobalDesk && state.currentRepo && state.currentRepo.ID === repo.ID;
      const fresh = isRepoFresh(repo.latest_mod_time);
      const count = Number(repo.doc_count) || 0;
      html += `
        <button type="button" class="ws-item ${isCur ? 'is-active' : ''}" data-ws-idx="${idx}" role="option" aria-selected="${isCur ? 'true' : 'false'}">
          <span class="ws-repo-icon" style="--repo-accent:${escapeHtml(accent)};">${icon(iconName, { size: 14, strokeWidth: 1.9 })}</span>
          <span class="ws-item-body">
            <span class="ws-item-name">
              <span class="ws-item-title">${escapeHtml(disp.shortName)}</span>
              ${fresh ? '<span class="ws-fresh-dot" aria-hidden="true"></span>' : ''}
            </span>
            <span class="ws-item-desc">${escapeHtml(repo.Description || disp.subtitle || repo.RoutePrefix || '')}</span>
          </span>
          ${count > 0 ? `<span class="ws-item-count">${count}</span>` : ''}
          ${isCur ? `<span class="ws-item-check">${icon('check', { size: 13, strokeWidth: 2.4 })}</span>` : ''}
        </button>
      `;
    });
  });

  if (!hasMatchedRepo && q) {
    html = `<div class="ws-empty">${escapeHtml(t('switcher.noMatch'))}</div>`;
  }

  listEl.innerHTML = html;

  if (footerEl) {
    const matchedUtil = utilityRepos.filter((r) => matchesRepoQuery(r, q));
    if (matchedUtil.length > 0) {
      footerEl.style.display = 'flex';
      footerEl.innerHTML = matchedUtil.map((repo) => {
        const disp = parseRepoDisplay(repo);
        const route = joinRoute(repo.RoutePrefix || '', '') || '/';
        const isCur = !state.isGlobalDesk && state.currentRepo && state.currentRepo.ID === repo.ID;
        return `
          <button type="button" class="ws-utility-btn ${isCur ? 'is-active' : ''}" data-ws-route="${escapeHtml(route)}">
            <span class="ws-utility-icon">${icon('folder', { size: 14, strokeWidth: 1.9 })}</span>
            <span class="ws-utility-body">
              <span class="ws-utility-name">${escapeHtml(disp.shortName)}</span>
              <span class="ws-utility-sub">${escapeHtml((repo.RoutePrefix || '/files') + ' · ' + t('desk.utilityHint'))}</span>
            </span>
            ${icon('arrow-right', { size: 13, strokeWidth: 2 })}
          </button>
        `;
      }).join('');
    } else {
      footerEl.style.display = 'none';
      footerEl.innerHTML = '';
    }
  }

  activeSwitcherIdx = q && activeSwitcherItems.length > 0 ? 0 : -1;
  syncSwitcherHighlight();
}

function syncSwitcherHighlight() {
  const listEl = el.workspaceSwitcherList || document.getElementById('workspaceSwitcherList');
  if (!listEl) return;
  listEl.querySelectorAll('.ws-item').forEach((node) => {
    const idx = parseInt(node.getAttribute('data-ws-idx'), 10);
    const isSel = idx === activeSwitcherIdx && idx >= 0;
    node.classList.toggle('is-focused', isSel);
    if (isSel && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  });
}

function activateSwitcherTarget(route) {
  closeWorkspaceSwitcher();
  if (route) {
    routeTo(route, true);
  }
}

export function computeWorkspaceSwitcherRect({
  triggerRect,
  viewportWidth = 1280,
  viewportHeight = 800,
  cardWidth = 356,
  isMobile = viewportWidth <= 768
} = {}) {
  const vw = Math.max(240, Number(viewportWidth) || 1280);
  const vh = Math.max(240, Number(viewportHeight) || 800);
  const tr = triggerRect || { left: 16, bottom: 46, width: 120, height: 30 };

  if (isMobile) {
    const padX = 10;
    const width = Math.min(400, Math.max(240, vw - padX * 2));
    const preferredLeft = Math.max(padX, Math.min(Math.round(tr.left || padX), vw - width - padX));
    const left = vw - padX * 2 <= 400 ? padX : preferredLeft;
    const top = Math.max(44, Math.round((tr.bottom || 46) + 6));
    const maxHeight = Math.min(560, Math.max(180, Math.floor(vh - top - 14)));
    return { left, top, width, maxHeight, origin: 'top left' };
  }

  const padX = 12;
  const width = Math.min(cardWidth, Math.max(260, vw - padX * 2));
  const rawLeft = Math.round(tr.left ?? padX);
  const left = Math.max(padX, Math.min(rawLeft, vw - width - padX));
  const top = Math.max(36, Math.round((tr.bottom || 46) + 6));
  const maxHeight = Math.min(650, Math.max(240, Math.floor(vh - top - 16)));
  return { left, top, width, maxHeight, origin: 'top left' };
}

export function positionWorkspaceSwitcher() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const modal = el.workspaceSwitcherModal || document.getElementById('workspaceSwitcherModal');
  const btn = el.workspaceSwitcherBtn || document.getElementById('workspaceSwitcherBtn');
  const card = modal?.querySelector('.workspace-switcher-card');
  if (!card) return;

  const vv = window.visualViewport;
  const vw = (vv && vv.width) || window.innerWidth || 1280;
  const vh = (vv && vv.height) || window.innerHeight || 800;
  const triggerRect = btn && typeof btn.getBoundingClientRect === 'function'
    ? btn.getBoundingClientRect()
    : null;
  const rect = computeWorkspaceSwitcherRect({
    triggerRect: triggerRect && triggerRect.width > 0 ? triggerRect : null,
    viewportWidth: vw,
    viewportHeight: vh,
    isMobile: vw <= 768
  });

  card.style.left = `${rect.left}px`;
  card.style.top = `${rect.top}px`;
  card.style.right = 'auto';
  card.style.bottom = 'auto';
  card.style.width = `${rect.width}px`;
  card.style.maxHeight = `${rect.maxHeight}px`;
  card.style.transformOrigin = rect.origin;
}

export function openWorkspaceSwitcher() {
  if (!isGlobalDeskEnabled() || state.isShareMode) return;
  const modal = el.workspaceSwitcherModal || document.getElementById('workspaceSwitcherModal');
  const input = el.workspaceSwitcherInput || document.getElementById('workspaceSwitcherInput');
  const clearBtn = el.workspaceSwitcherClearBtn || document.getElementById('workspaceSwitcherClearBtn');
  const btn = el.workspaceSwitcherBtn || document.getElementById('workspaceSwitcherBtn');
  if (!modal) return;

  closeHeaderPopovers();
  if (input) input.value = '';
  if (clearBtn) clearBtn.style.display = 'none';
  renderSwitcherList('');
  positionWorkspaceSwitcher();
  openModal(modal);
  if (btn) btn.setAttribute('aria-expanded', 'true');

  // 桌面端自动聚焦过滤框；移动端不强制弹软键盘，保留完整顶部下拉视野
  if (typeof window !== 'undefined' && window.innerWidth > 768 && input) {
    requestAnimationFrame(() => {
      try { input.focus(); } catch (_) {}
    });
  } else if (input) {
    try { input.blur(); } catch (_) {}
  }
}

export function closeWorkspaceSwitcher() {
  const modal = el.workspaceSwitcherModal || document.getElementById('workspaceSwitcherModal');
  const btn = el.workspaceSwitcherBtn || document.getElementById('workspaceSwitcherBtn');
  if (modal) closeModal(modal);
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function initWorkspaceSwitcher() {
  if (switcherBound) return;
  switcherBound = true;

  const btn = el.workspaceSwitcherBtn || document.getElementById('workspaceSwitcherBtn');
  const modal = el.workspaceSwitcherModal || document.getElementById('workspaceSwitcherModal');
  const input = el.workspaceSwitcherInput || document.getElementById('workspaceSwitcherInput');
  const clearBtn = el.workspaceSwitcherClearBtn || document.getElementById('workspaceSwitcherClearBtn');
  const listEl = el.workspaceSwitcherList || document.getElementById('workspaceSwitcherList');
  const footerEl = el.workspaceSwitcherFooter || document.getElementById('workspaceSwitcherFooter');

  if (btn) {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (modal && modal.classList.contains('open')) {
        closeWorkspaceSwitcher();
      } else {
        openWorkspaceSwitcher();
      }
    });
  }

  if (input) {
    input.addEventListener('input', () => {
      const val = input.value || '';
      if (clearBtn) clearBtn.style.display = val.trim() ? 'inline-flex' : 'none';
      renderSwitcherList(val);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (activeSwitcherItems.length > 0) {
          activeSwitcherIdx = activeSwitcherIdx < 0 ? 0 : (activeSwitcherIdx + 1) % activeSwitcherItems.length;
          syncSwitcherHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (activeSwitcherItems.length > 0) {
          activeSwitcherIdx = activeSwitcherIdx < 0
            ? activeSwitcherItems.length - 1
            : (activeSwitcherIdx - 1 + activeSwitcherItems.length) % activeSwitcherItems.length;
          syncSwitcherHighlight();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const picked = activeSwitcherIdx >= 0
          ? activeSwitcherItems[activeSwitcherIdx]
          : (input.value.trim() ? activeSwitcherItems[0] : null);
        if (picked && picked.route) activateSwitcherTarget(picked.route);
      }
    });
  }

  if (clearBtn && input) {
    clearBtn.addEventListener('click', () => {
      input.value = '';
      clearBtn.style.display = 'none';
      renderSwitcherList('');
      input.focus();
    });
  }

  if (listEl) {
    listEl.addEventListener('mousemove', () => {
      if (activeSwitcherIdx !== -1) {
        activeSwitcherIdx = -1;
        syncSwitcherHighlight();
      }
    }, { passive: true });
    listEl.addEventListener('click', (e) => {
      const itemEl = e.target.closest('.ws-item');
      if (!itemEl) return;
      const idx = parseInt(itemEl.getAttribute('data-ws-idx'), 10);
      const picked = activeSwitcherItems[idx];
      if (picked && picked.route) activateSwitcherTarget(picked.route);
    });
  }

  if (footerEl) {
    footerEl.addEventListener('click', (e) => {
      const utilBtn = e.target.closest('.ws-utility-btn');
      if (!utilBtn) return;
      const route = utilBtn.getAttribute('data-ws-route');
      if (route) activateSwitcherTarget(route);
    });
  }

  if (modal) {
    modal.querySelectorAll('.close-modal-btn').forEach((closeBtn) => {
      closeBtn.addEventListener('click', () => {
        btn?.setAttribute('aria-expanded', 'false');
      });
    });
  }

  const repositionIfOpen = () => {
    if (modal && modal.classList.contains('open')) {
      positionWorkspaceSwitcher();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', repositionIfOpen, { passive: true });
    window.visualViewport?.addEventListener('resize', repositionIfOpen, { passive: true });
  }

  syncWorkspaceSwitcherUI();
}

export function renderSidebarRepoDropdownList(menuList, { onSelectDesk, onSelectRepo }) {
  if (!menuList) return;
  menuList.innerHTML = '';
  const t = window.t || ((k) => k);
  if (isGlobalDeskEnabled()) {
    const deskBtn = document.createElement('button');
    deskBtn.type = 'button';
    deskBtn.className = `repo-menu-item repo-menu-desk-item ${state.isGlobalDesk ? 'active' : ''}`;
    deskBtn.innerHTML = `<div class="repo-item-main"><span class="repo-item-icon">${icon('layout-grid', { size: 14 })}</span><span class="repo-item-name">${escapeHtml(t('desk.title'))}</span></div>${state.isGlobalDesk ? `<span class="repo-item-check">${icon('check', { size: 13, strokeWidth: 2.5 })}</span>` : ''}`;
    deskBtn.addEventListener('click', (e) => { e.stopPropagation(); onSelectDesk?.(); });
    menuList.appendChild(deskBtn);
  }
  const { groups, utilityRepos, hasGroups } = groupLibraryRepos(state.repos, t('desk.otherGroup'));
  const appendItem = (r) => {
    const disp = parseRepoDisplay(r);
    const accent = getRepoAccent(r);
    const isCur = !state.isGlobalDesk && state.currentRepo && state.currentRepo.ID === r.ID;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `repo-menu-item ${isCur ? 'active' : ''}`;
    btn.innerHTML = `<div class="repo-item-main"><span class="repo-item-spine" style="background-color:${escapeHtml(accent)};"></span><span class="repo-item-name">${escapeHtml(disp.shortName)}</span><span class="repo-item-prefix">${escapeHtml(r.RoutePrefix || '')}</span></div>${isCur ? `<span class="repo-item-check">${icon('check', { size: 13, strokeWidth: 2.5 })}</span>` : ''}`;
    btn.addEventListener('click', (e) => { e.stopPropagation(); onSelectRepo?.(r); });
    menuList.appendChild(btn);
  };
  groups.forEach((group) => {
    if (hasGroups && group.name) {
      const grpEl = document.createElement('div');
      grpEl.className = 'repo-menu-group-label';
      grpEl.textContent = group.name;
      menuList.appendChild(grpEl);
    }
    group.repos.forEach(appendItem);
  });
  if (utilityRepos.length > 0) {
    const sepEl = document.createElement('div');
    sepEl.className = 'repo-menu-group-label';
    sepEl.textContent = t('desk.utilityGroup');
    menuList.appendChild(sepEl);
    utilityRepos.forEach(appendItem);
  }
}
