import { showConfirmDialog } from './dialog.js';
import { icon, SVG_ICONS } from './icons.js';
import { closeModal, openModal } from './preferences.js';
import { showPwaToast } from './pwa.js';
import { routeTo } from './reader.js';
import {
  formatShareChannelPillContent,
  getActiveShareChannelConfig,
  getShareChannelList,
  getShareUrl,
  onShareChannelChange,
  openShareModal,
  setShareChannel
} from './share-admin.js';
import { el, state } from './state.js';
import { expandPathToNode, selectRepo } from './tree.js';
import { copyTextToClipboard, escapeHtml, joinRoute } from './utils.js';

// =========================================================================
// 全局公开链接统一管理核心引擎 (Public Shares Management Hub · 单真源弹窗)
// =========================================================================

let hubModalEventsBound = false;
let channelSyncSubscribed = false;

export function syncHubChannelBar() {
  const channels = getShareChannelList();
  const active = getActiveShareChannelConfig();
  if (el.hubShareChannelBar) {
    el.hubShareChannelBar.style.display = channels.length > 1 ? '' : 'none';
  }
  if (el.hubShareChannelPills) {
    el.hubShareChannelPills.innerHTML = channels.map((ch) => {
      const isActive = ch.key === active.key;
      return `<button type="button" class="hub-channel-pill${isActive ? ' active' : ''}" data-channel="${escapeHtml(ch.key)}" title="${escapeHtml(ch.title || ch.tip || '')}" aria-pressed="${isActive ? 'true' : 'false'}">${formatShareChannelPillContent(ch)}</button>`;
    }).join('');
  }
  if (el.hubShareChannelTip) {
    el.hubShareChannelTip.textContent = active.tip || '';
  }
}

function ensureChannelSyncSubscription() {
  if (channelSyncSubscribed) return;
  channelSyncSubscribed = true;
  onShareChannelChange(() => {
    syncHubChannelBar();
    renderModalSharesList();
  });
}

function getShareStatus(item, nowSec) {
  const t = window.t || ((k) => k);
  const isExpired = item.expires_at > 0 && nowSec > item.expires_at;
  if (item.disabled) return { type: 'disabled', label: t('share.metricDisabled'), cls: 'status-disabled' };
  if (isExpired) return { type: 'expired', label: t('share.metricExpired'), cls: 'status-expired' };
  return { type: 'active', label: t('share.metricActive'), cls: 'status-active' };
}

function formatShareExpireText(expiresAt, nowSec) {
  const t = window.t || ((k) => k);
  if (!expiresAt || expiresAt === 0) {
    return `<span class="expire-permanent">${escapeHtml(t('share.expirePermanent'))}</span>`;
  }
  const diff = expiresAt - nowSec;
  const dateStr = new Date(expiresAt * 1000).toLocaleDateString();
  if (diff <= 0) {
    return `<span class="expire-expired">${escapeHtml(t('share.expireExpired', { date: dateStr }))}</span>`;
  }
  const days = Math.ceil(diff / 86400);
  if (days <= 1) {
    const hours = Math.max(1, Math.ceil(diff / 3600));
    return `<span class="expire-soon">${escapeHtml(t('share.expireHours', { hours }))}</span>`;
  }
  return `<span class="expire-valid">${escapeHtml(t('share.expireDays', { days, date: dateStr }))}</span>`;
}

export async function loadAllShares() {
  try {
    const res = await fetch('/api/shares');
    if (!res.ok) return;
    const data = await res.json();
    state.allShares = Array.isArray(data) ? data : [];
    updateSharesMetricsAndBadges();
    renderModalSharesList();
  } catch (e) {
    console.warn('[Shares] Load all shares failed:', e);
  }
}

function updateSharesMetricsAndBadges() {
  const now = Math.floor(Date.now() / 1000);
  const shares = state.allShares || [];

  let total = shares.length;
  let active = 0;
  let disabled = 0;
  let expired = 0;
  let totalViews = 0;

  shares.forEach(s => {
    totalViews += (s.view_count || 0);
    const isExp = s.expires_at > 0 && now > s.expires_at;
    if (s.disabled) disabled++;
    else if (isExp) expired++;
    else active++;
  });

  if (el.sharesCountBadge) {
    if (active > 0) {
      el.sharesCountBadge.textContent = active;
      el.sharesCountBadge.style.display = 'inline-flex';
    } else {
      el.sharesCountBadge.style.display = 'none';
    }
  }

  const setNum = (id, val) => {
    const node = document.getElementById(id);
    if (node) node.textContent = val;
  };
  setNum('metricTotalShares', total);
  setNum('metricActiveShares', active);
  setNum('metricDisabledShares', disabled);
  setNum('metricExpiredShares', expired);
  setNum('metricTotalViews', totalViews);
}

function renderShareItemHtml(item, nowSec) {
  const t = window.t || ((k) => k);
  const status = getShareStatus(item, nowSec);
  const expireHtml = formatShareExpireText(item.expires_at, nowSec);
  const repo = (state.repos || []).find(r => r.ID === item.repo_id);
  const repoName = repo ? repo.Name : (item.repo_id || t('header.repoBreadcrumb'));
  const fullDocRoute = joinRoute(repo ? repo.RoutePrefix : '', item.rel_path || '');
  const activeCh = getActiveShareChannelConfig();
  const hasPass = !!item.passcode;
  const cleanShareUrl = getShareUrl(item.id, false);
  const directShareUrl = getShareUrl(item.id, hasPass, item.passcode);

  const cleanRelPath = (item.rel_path || '').replace(/^\/+|\/+$/g, '');
  const cleanTitle = (item.doc_title || item.rel_path || item.id || '').trim();
  const showPathRow = !!cleanRelPath && cleanRelPath !== cleanTitle && cleanRelPath.replace(/\.md$/i, '') !== cleanTitle;

  const passHtml = hasPass
    ? `<span class="share-pass-pill locked" title="${escapeHtml(t('share.copyPassBtn'))}" data-pass="${escapeHtml(item.passcode)}">${SVG_ICONS.lock}<span>${escapeHtml(t('share.passcodeLabel'))}: <code>${escapeHtml(item.passcode)}</code></span></span>`
    : `<span class="share-pass-pill free">${SVG_ICONS.unlock}<span>${escapeHtml(t('share.publicNoPass'))}</span></span>`;

  let toggleBtnHtml = '';
  if (status.type === 'active') {
    toggleBtnHtml = `<button type="button" class="btn btn-xs btn-share-toggle is-disable" data-id="${escapeHtml(item.id)}" data-action="disable">${SVG_ICONS.pause}<span>${escapeHtml(t('share.disableBtn'))}</span></button>`;
  } else if (status.type === 'disabled') {
    toggleBtnHtml = `<button type="button" class="btn btn-xs btn-share-toggle is-enable" data-id="${escapeHtml(item.id)}" data-action="enable">${SVG_ICONS.play}<span>${escapeHtml(t('share.enableBtn'))}</span></button>`;
  } else {
    toggleBtnHtml = `<button type="button" class="btn btn-xs btn-share-toggle is-renew" data-id="${escapeHtml(item.id)}" data-action="renew">${SVG_ICONS.clock}<span>${escapeHtml(t('share.renewBtn'))}</span></button>`;
  }

  const isFolder = item.type === 'folder';
  const copyPrimaryLabel = hasPass ? t('share.copyDirectBtn') : t('common.copy');
  const copyPrimaryTitle = hasPass ? t('share.copyDirectTitle') : t('share.copyShareLinkTitle');
  const safeCopyBtnHtml = hasPass
    ? `<button type="button" class="btn btn-xs btn-copy-share-safe-card" data-url="${escapeHtml(cleanShareUrl)}" title="${escapeHtml(t('share.copySafeShortTitle'))}">${SVG_ICONS.lock}<span>${escapeHtml(t('share.copySafeShortBtn'))}</span></button>`
    : '';
  const pathRowHtml = showPathRow
    ? `<div class="share-card-path-row">${SVG_ICONS.folder}<span class="path-text" title="${escapeHtml(item.rel_path)}">${escapeHtml(item.rel_path)}</span></div>`
    : '';

  return `
    <div class="share-card-item ${status.cls}" data-id="${escapeHtml(item.id)}" data-repo="${escapeHtml(item.repo_id)}" data-relpath="${escapeHtml(item.rel_path)}" data-title="${escapeHtml(cleanTitle.toLowerCase())}">
      <div class="share-card-top-row">
        <div class="share-card-title-group">
          <span class="share-card-type-tag ${isFolder ? 'is-folder' : 'is-doc'}">
            ${escapeHtml(isFolder ? t('share.typeFolder') : t('share.typeDoc'))}
          </span>
          <span class="share-status-tag ${status.cls}">
            <span class="dot"></span>
            <span>${escapeHtml(status.label)}</span>
          </span>
          <a href="${escapeHtml(fullDocRoute)}" class="share-card-doc-link" data-path="${escapeHtml(fullDocRoute)}" data-is-folder="${isFolder ? 'true' : 'false'}" data-repo="${escapeHtml(item.repo_id)}" data-rel-path="${escapeHtml(item.rel_path)}">
            <span class="doc-icon">${isFolder ? SVG_ICONS.folder : SVG_ICONS.markdown}</span>
            <span class="doc-title-text">${escapeHtml(cleanTitle)}</span>
          </a>
        </div>
        <div class="share-card-meta-tags">
          <span class="share-card-repo-tag" title="${escapeHtml(repoName)}">${escapeHtml(repoName)}</span>
          <span class="share-card-views-tag">${SVG_ICONS.eye}<span>${escapeHtml(t('share.viewCounter', { count: item.view_count || 0 }))}</span></span>
        </div>
      </div>

      ${pathRowHtml}

      <div class="share-card-url-bar">
        <div class="share-card-url-left" data-url="${escapeHtml(directShareUrl)}" title="${escapeHtml(copyPrimaryTitle)}">
          <span class="share-url-channel-badge is-ch-${escapeHtml(activeCh.key)}" title="${escapeHtml(activeCh.tip || activeCh.label)}">
            ${icon(activeCh.iconName || 'globe', { size: 11.5 })}
            <span>${escapeHtml(activeCh.shortLabel)}</span>
          </span>
          <input type="text" class="url-input-compact" value="${escapeHtml(cleanShareUrl)}" readonly spellcheck="false" aria-label="${escapeHtml(t('share.shortLinkLabel'))}">
        </div>
        <div class="share-card-url-right">
          <button type="button" class="btn btn-xs btn-primary btn-copy-share-card" data-url="${escapeHtml(directShareUrl)}" title="${escapeHtml(copyPrimaryTitle)}">
            ${SVG_ICONS.copy}
            <span>${escapeHtml(copyPrimaryLabel)}</span>
          </button>
          ${safeCopyBtnHtml}
          <a href="${escapeHtml(directShareUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-xs btn-open-share-card" title="${escapeHtml(t('share.previewTitle'))}">
            ${SVG_ICONS.externalLink}
            <span>${escapeHtml(t('share.previewBtn'))}</span>
          </a>
        </div>
      </div>

      <div class="share-card-footer">
        <div class="share-card-params">
          ${passHtml}
          <span class="share-card-expire">${SVG_ICONS.clock}${expireHtml}</span>
        </div>
        <div class="share-card-actions">
          ${toggleBtnHtml}
          <button type="button" class="btn btn-xs btn-share-edit" data-id="${escapeHtml(item.id)}">${icon('sliders-horizontal', { size: 12 })}<span>${escapeHtml(t('share.settingsBtn'))}</span></button>
          <button type="button" class="btn btn-xs btn-share-del" data-id="${escapeHtml(item.id)}">${icon('trash-2', { size: 12 })}<span>${escapeHtml(t('share.deleteBtn'))}</span></button>
        </div>
      </div>
    </div>
  `;
}

function generateSharesListHtml(shares, filterRepo, filterStatus, searchQuery) {
  const t = window.t || ((k) => k);
  if (!shares || shares.length === 0) {
    return `
      <div class="shares-empty-state">
        <div class="empty-icon-svg">${SVG_ICONS.link}</div>
        <div class="empty-title">${escapeHtml(t('share.hubEmptyTitle'))}</div>
        <div class="empty-desc">${escapeHtml(t('share.hubEmptyDesc'))}</div>
      </div>
    `;
  }

  const now = Math.floor(Date.now() / 1000);
  const q = (searchQuery || '').trim().toLowerCase();

  const filtered = shares.filter(s => {
    if (filterRepo && s.repo_id !== filterRepo) return false;
    const st = getShareStatus(s, now).type;
    if (filterStatus && filterStatus !== 'all' && st !== filterStatus) return false;
    if (q) {
      const titleMatch = (s.doc_title || '').toLowerCase().includes(q);
      const pathMatch = (s.rel_path || '').toLowerCase().includes(q);
      const idMatch = (s.id || '').toLowerCase().includes(q);
      if (!titleMatch && !pathMatch && !idMatch) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    return `
      <div class="shares-empty-state">
        <div class="empty-icon-svg">${SVG_ICONS.search}</div>
        <div class="empty-title">${escapeHtml(t('share.hubNoMatchTitle'))}</div>
        <div class="empty-desc">${escapeHtml(t('share.hubNoMatchDesc'))}</div>
      </div>
    `;
  }

  return filtered.map(item => renderShareItemHtml(item, now)).join('');
}

function bindSharesListEvents(container) {
  if (!container) return;
  const t = window.t || ((k) => k);

  container.querySelectorAll('.btn-copy-share-card, .btn-copy-share-safe-card').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const url = btn.getAttribute('data-url');
      if (!url) return;
      const ok = await copyTextToClipboard(url);
      const origHtml = btn.innerHTML;
      if (ok) {
        btn.innerHTML = `${SVG_ICONS.check}<span>${escapeHtml(t('common.copied'))}</span>`;
        setTimeout(() => { btn.innerHTML = origHtml; }, 1800);
      }
    });
  });

  container.querySelectorAll('.share-card-url-left').forEach(box => {
    box.addEventListener('click', async (e) => {
      e.stopPropagation();
      const input = box.querySelector('.url-input-compact');
      if (input) {
        input.focus();
        input.select();
        input.setSelectionRange(0, 99999);
      }
      const url = box.getAttribute('data-url');
      if (!url) return;
      const ok = await copyTextToClipboard(url);
      if (ok) {
        const btn = box.parentElement.querySelector('.btn-copy-share-card');
        if (btn) {
          const orig = btn.innerHTML;
          btn.innerHTML = `${SVG_ICONS.check}<span>${escapeHtml(t('common.copied'))}</span>`;
          setTimeout(() => { btn.innerHTML = orig; }, 1800);
        }
      }
    });
  });

  container.querySelectorAll('.share-pass-pill.locked').forEach(pill => {
    pill.addEventListener('click', async (e) => {
      e.stopPropagation();
      const pass = pill.getAttribute('data-pass');
      if (!pass) return;
      await copyTextToClipboard(pass);
      const orig = pill.innerHTML;
      pill.innerHTML = `${SVG_ICONS.check}<span>${escapeHtml(t('article.passCopiedToast', { pass }))}</span>`;
      setTimeout(() => { pill.innerHTML = orig; }, 1500);
    });
  });

  container.querySelectorAll('.share-card-doc-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const isFolder = link.getAttribute('data-is-folder') === 'true';
      const repoId = link.getAttribute('data-repo');
      const relPath = link.getAttribute('data-rel-path');
      const path = link.getAttribute('data-path');
      closeModal(el.sharesHubModal);
      if (isFolder) {
        if (repoId && state.currentRepo?.ID !== repoId) {
          selectRepo(repoId).then(() => {
            if (relPath) expandPathToNode(relPath);
          });
        } else if (relPath) {
          expandPathToNode(relPath);
        }
      } else if (path) {
        routeTo(path);
      }
    });
  });

  container.querySelectorAll('.btn-share-toggle').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const shareId = btn.getAttribute('data-id');
      const action = btn.getAttribute('data-action');
      if (!shareId) return;

      btn.disabled = true;
      try {
        const body = action === 'disable'
          ? { share_id: shareId, disabled: true }
          : (action === 'enable'
            ? { share_id: shareId, disabled: false }
            : { share_id: shareId, expire_days: 7, disabled: false });
        const res = await fetch('/api/shares', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (!res.ok) {
          showPwaToast(t('common.operationFailed'), 3200);
          return;
        }
        await loadAllShares();
      } catch (err) {
        showPwaToast(t('common.operationFailed'), 3200);
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('.btn-share-edit').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const shareId = btn.getAttribute('data-id');
      const share = (state.allShares || []).find(s => s.id === shareId);
      if (!share) return;
      closeModal(el.sharesHubModal);
      openShareModal({
        name: share.doc_title,
        rel_path: share.rel_path,
        path: share.rel_path,
        repo_id: share.repo_id,
        type: share.type || 'doc',
        is_dir: share.type === 'folder'
      });
    });
  });

  container.querySelectorAll('.btn-share-del').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const shareId = btn.getAttribute('data-id');
      if (!shareId) return;
      const confirmed = await showConfirmDialog({
        title: t('share.deleteBtn'),
        message: t('share.deleteConfirm', { id: shareId }),
        confirmText: t('share.deleteBtn'),
        danger: true
      });
      if (!confirmed) return;
      btn.disabled = true;
      try {
        const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' });
        if (res.ok) await loadAllShares();
        else showPwaToast(t('common.deleteFailed'), 3200);
      } catch (err) {
        showPwaToast(t('common.networkError'), 3200);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function renderModalSharesList() {
  const container = el.sharesListContainer;
  if (!container) return;

  const repoFilter = el.sharesRepoFilter ? el.sharesRepoFilter.value : '';
  const statusFilter = el.sharesStatusFilter ? el.sharesStatusFilter.value : 'active';
  const searchQuery = el.sharesSearchInput ? el.sharesSearchInput.value : '';

  container.innerHTML = generateSharesListHtml(state.allShares, repoFilter, statusFilter, searchQuery);
  bindSharesListEvents(container);
}

function initSharesHubModal() {
  ensureChannelSyncSubscription();
  syncHubChannelBar();
  const t = window.t || ((k) => k);
  if (el.sharesRepoFilter && state.repos) {
    const curVal = el.sharesRepoFilter.value;
    el.sharesRepoFilter.innerHTML = `<option value="">${escapeHtml(t('share.hubRepoAll'))}</option>` + state.repos.map(r => `
      <option value="${escapeHtml(r.ID)}">${escapeHtml(r.Name)}</option>
    `).join('');
    if (curVal) el.sharesRepoFilter.value = curVal;
  }

  if (hubModalEventsBound) return;
  hubModalEventsBound = true;

  el.hubShareChannelPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.hub-channel-pill');
    if (!btn) return;
    const ch = btn.getAttribute('data-channel');
    if (ch) setShareChannel(ch);
  });

  window.addEventListener('i18n-changed', () => {
    syncHubChannelBar();
    renderModalSharesList();
  });

  el.sharesRepoFilter?.addEventListener('change', () => renderModalSharesList());

  el.sharesStatusFilter?.addEventListener('change', () => {
    const val = el.sharesStatusFilter.value;
    document.querySelectorAll('#sharesHubModal .share-metric-card').forEach(card => {
      card.classList.toggle('active', card.getAttribute('data-filter') === val);
    });
    renderModalSharesList();
  });

  el.sharesSearchInput?.addEventListener('input', (e) => {
    const q = e.target.value.trim();
    if (el.sharesClearSearchBtn) el.sharesClearSearchBtn.style.display = q ? 'flex' : 'none';
    renderModalSharesList();
  });

  el.sharesClearSearchBtn?.addEventListener('click', () => {
    if (el.sharesSearchInput) {
      el.sharesSearchInput.value = '';
      el.sharesSearchInput.dispatchEvent(new Event('input'));
      el.sharesSearchInput.focus();
    }
  });

  const activateMetricCard = (card) => {
    const f = card.getAttribute('data-filter');
    if (!f) return;
    document.querySelectorAll('#sharesHubModal .share-metric-card').forEach(c => c.classList.remove('active'));
    card.classList.add('active');
    if (el.sharesStatusFilter) el.sharesStatusFilter.value = f;
    renderModalSharesList();
  };

  document.querySelectorAll('#sharesHubModal .share-metric-card[data-filter]').forEach(card => {
    card.addEventListener('click', () => activateMetricCard(card));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activateMetricCard(card);
      }
    });
  });

  el.refreshSharesBtn?.addEventListener('click', async () => {
    const svg = el.refreshSharesBtn.querySelector('svg');
    if (svg) svg.style.transform = 'rotate(360deg)';
    await loadAllShares();
    setTimeout(() => { if (svg) svg.style.transform = ''; }, 500);
  });
}

export function openSharesHub(targetFilter = null) {
  initSharesHubModal();
  if (targetFilter && el.sharesStatusFilter) {
    el.sharesStatusFilter.value = targetFilter;
    document.querySelectorAll('#sharesHubModal .share-metric-card').forEach(card => {
      card.classList.toggle('active', card.getAttribute('data-filter') === targetFilter);
    });
  }
  syncHubChannelBar();
  renderModalSharesList();
  openModal(el.sharesHubModal);
  if (!state.isStaticMode && !state.isLocalFolderMode) {
    loadAllShares();
  }
}
