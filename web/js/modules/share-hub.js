import { SVG_ICONS } from './icons.js';
import { closeModal, openModal } from './preferences.js';
import { routeTo } from './reader.js';
import { getShareUrl, openShareModal } from './share-admin.js';
import { el, state } from './state.js';
import { expandPathToNode, selectRepo } from './tree.js';
import { copyTextToClipboard, escapeHtml } from './utils.js';

// =========================================================================
// 全局公开链接统一管理核心引擎 (Public Shares Management Hub)
// =========================================================================

// 格式化分享状态
function getShareStatus(item, nowSec) {
  const isExpired = item.expires_at > 0 && nowSec > item.expires_at;
  if (item.disabled) return { type: 'disabled', label: '已关闭', cls: 'status-disabled' };
  if (isExpired) return { type: 'expired', label: '已过期', cls: 'status-expired' };
  return { type: 'active', label: '分享中', cls: 'status-active' };
}

// 格式化有效期文本
function formatShareExpireText(expiresAt, nowSec) {
  if (!expiresAt || expiresAt === 0) {
    return '<span class="expire-permanent">永久有效</span>';
  }
  const diff = expiresAt - nowSec;
  const dateStr = new Date(expiresAt * 1000).toLocaleDateString();
  if (diff <= 0) {
    return `<span class="expire-expired">已于 ${dateStr} 过期</span>`;
  }
  const days = Math.ceil(diff / 86400);
  if (days <= 1) {
    const hours = Math.max(1, Math.ceil(diff / 3600));
    return `<span class="expire-soon">剩 ${hours} 小时 (截止今日)</span>`;
  }
  return `<span class="expire-valid">剩 ${days} 天 (截止 ${dateStr})</span>`;
}

// 统一异步拉取并分发分享数据
export async function loadAllShares() {
  try {
    const res = await fetch('/api/shares');
    if (!res.ok) return;
    const data = await res.json();
    state.allShares = Array.isArray(data) ? data : [];
    updateSharesMetricsAndBadges();
    renderHomeSharesList();
    renderModalSharesList();
  } catch (e) {
    console.warn('[Shares] Load all shares failed:', e);
  }
}

// 更新指标卡片与 Header 上的计数徽章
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
    if (s.disabled) {
      disabled++;
    } else if (isExp) {
      expired++;
    } else {
      active++;
    }
  });

  // 1. 更新顶部 Header 角标
  if (el.sharesCountBadge) {
    if (active > 0) {
      el.sharesCountBadge.textContent = active;
      el.sharesCountBadge.style.display = 'inline-flex';
    } else {
      el.sharesCountBadge.style.display = 'none';
    }
  }

  // 2. 更新首页指标卡片
  const setNum = (id, val) => {
    const node = document.getElementById(id);
    if (node) node.textContent = val;
  };
  setNum('homeMetricTotalShares', total);
  setNum('homeMetricActiveShares', active);
  setNum('homeMetricDisabledShares', disabled);
  setNum('homeMetricExpiredShares', expired);
  setNum('homeMetricTotalViews', totalViews);

  // 3. 更新弹窗指标卡片
  setNum('metricTotalShares', total);
  setNum('metricActiveShares', active);
  setNum('metricDisabledShares', disabled);
  setNum('metricExpiredShares', expired);
  setNum('metricTotalViews', totalViews);
}

// 构建单条记录的 HTML 结构
function renderShareItemHtml(item, nowSec) {
  const status = getShareStatus(item, nowSec);
  const expireHtml = formatShareExpireText(item.expires_at, nowSec);
  const repo = (state.repos || []).find(r => r.ID === item.repo_id);
  const repoName = repo ? repo.Name : (item.repo_id || '知识库');
  const fullDocRoute = '/' + (repo ? (repo.RoutePrefix || '').replace(/^\/+|\/+$/g, '') : '') + '/' + item.rel_path.replace(/^\/+/, '');
  const shareUrl = getShareUrl(item.id, !!item.passcode, item.passcode);

  let passHtml = '<span class="share-pass-pill free">🔓 免密公开</span>';
  if (item.passcode) {
    passHtml = `<span class="share-pass-pill locked" title="点击复制提取码" data-pass="${escapeHtml(item.passcode)}">🔑 提取码: <code>${escapeHtml(item.passcode)}</code></span>`;
  }

  // 状态切换按钮
  let toggleBtnHtml = '';
  if (status.type === 'active') {
    toggleBtnHtml = `<button type="button" class="btn btn-xs btn-share-toggle is-disable" data-id="${item.id}" data-action="disable" title="暂时关闭此链接，访客将无法访问">⏸️ 关闭</button>`;
  } else if (status.type === 'disabled') {
    toggleBtnHtml = `<button type="button" class="btn btn-xs btn-share-toggle is-enable" data-id="${item.id}" data-action="enable" title="重新开启外部访问">▶️ 重新开启</button>`;
  } else {
    toggleBtnHtml = `<button type="button" class="btn btn-xs btn-share-toggle is-renew" data-id="${item.id}" data-action="renew" title="延长 7 天有效期并开启">⏰ 续期7天</button>`;
  }

  const isFolder = item.type === 'folder';

  return `
    <div class="share-card-item ${status.cls}" data-id="${escapeHtml(item.id)}" data-repo="${escapeHtml(item.repo_id)}" data-relpath="${escapeHtml(item.rel_path)}" data-title="${escapeHtml(item.doc_title.toLowerCase())}">
      <div class="share-card-top-row">
        <div class="share-card-title-group">
          <span class="share-card-type-tag ${isFolder ? 'is-folder' : 'is-doc'}">
            ${isFolder ? '📚 专栏' : '📄 文档'}
          </span>
          <span class="share-status-tag ${status.cls}">
            <span class="dot"></span>
            <span>${status.label}</span>
          </span>
          <a href="${escapeHtml(fullDocRoute)}" class="share-card-doc-link" title="${isFolder ? '点击在系统内定位此目录' : '点击在系统内直达阅读此文档'}" data-path="${escapeHtml(fullDocRoute)}" data-is-folder="${isFolder ? 'true' : 'false'}" data-repo="${escapeHtml(item.repo_id)}" data-rel-path="${escapeHtml(item.rel_path)}">
            <span class="doc-icon">${isFolder ? SVG_ICONS.folder : SVG_ICONS.markdown}</span>
            <span class="doc-title-text">${escapeHtml(item.doc_title)}</span>
          </a>
        </div>
        <div class="share-card-meta-tags">
          <span class="share-card-repo-tag" title="所属知识库空间">${escapeHtml(repoName)}</span>
          <span class="share-card-views-tag" title="累计访客阅读次数">👁️ ${item.view_count || 0} 次阅读</span>
        </div>
      </div>

      <div class="share-card-path-row">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
        <span class="path-text" title="${escapeHtml(item.rel_path)}">${escapeHtml(item.rel_path)}</span>
      </div>

      <div class="share-card-url-bar">
        <div class="share-card-url-left" title="点击快速复制短链接" data-url="${escapeHtml(shareUrl)}">
          <span class="url-label">短链:</span>
          <input type="text" class="url-input-compact" value="${escapeHtml(shareUrl)}" readonly spellcheck="false">
        </div>
        <div class="share-card-url-right">
          <button type="button" class="btn btn-xs btn-primary btn-copy-share-card" data-url="${escapeHtml(shareUrl)}" title="复制完整分享链接">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
            <span>复制</span>
          </button>
          <a href="/s/${escapeHtml(item.id)}" target="_blank" rel="noopener" class="btn btn-xs btn-open-share-card" title="在新标签页作为访客预览">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
            <span>预览</span>
          </a>
        </div>
      </div>

      <div class="share-card-footer">
        <div class="share-card-params">
          ${passHtml}
          <span class="share-card-expire">${expireHtml}</span>
        </div>
        <div class="share-card-actions">
          ${toggleBtnHtml}
          <button type="button" class="btn btn-xs btn-share-edit" data-id="${item.id}" title="修改有效期或提取码">设置</button>
          <button type="button" class="btn btn-xs btn-share-del" data-id="${item.id}" title="彻底从系统删除此记录">删除</button>
        </div>
      </div>
    </div>
  `;
}

// 过滤并生成列表 HTML
function generateSharesListHtml(shares, filterRepo, filterStatus, searchQuery) {
  if (!shares || shares.length === 0) {
    return `
      <div class="shares-empty-state">
        <div class="empty-icon">🔗</div>
        <div class="empty-title">当前暂无任何对外公开分享链接</div>
        <div class="empty-desc">在任意文档阅读页面点击右上角【分享】按钮，即可快速生成专属只读短链接。</div>
      </div>
    `;
  }

  const now = Math.floor(Date.now() / 1000);
  const q = (searchQuery || '').trim().toLowerCase();

  const filtered = shares.filter(s => {
    // 仓库过滤
    if (filterRepo && s.repo_id !== filterRepo) return false;

    // 状态过滤
    const st = getShareStatus(s, now).type;
    if (filterStatus && filterStatus !== 'all' && st !== filterStatus) return false;

    // 文本搜索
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
        <div class="empty-icon">🔍</div>
        <div class="empty-title">未发现符合筛选条件的公开分享</div>
        <div class="empty-desc">可尝试清空搜索关键字或切换状态筛选选项。</div>
      </div>
    `;
  }

  return filtered.map(item => renderShareItemHtml(item, now)).join('');
}

// 绑定分享列表内的所有交互动作
function bindSharesListEvents(container) {
  if (!container) return;

  // 1. 复制短链接按钮
  container.querySelectorAll('.btn-copy-share-card').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const url = btn.getAttribute('data-url');
      if (!url) return;
      const ok = await copyTextToClipboard(url);
      const origText = btn.innerHTML;
      if (ok) {
        btn.innerHTML = `<span style="color:#10b981;font-weight:600;">已复制!</span>`;
        setTimeout(() => { btn.innerHTML = origText; }, 1800);
      }
    });
  });

  // 点击输入框或左侧栏直接全选并复制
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
          btn.innerHTML = `<span style="color:#10b981;font-weight:600;">已复制!</span>`;
          setTimeout(() => { btn.innerHTML = orig; }, 1800);
        }
      }
    });
  });

  // 2. 点击密码直接复制提取码
  container.querySelectorAll('.share-pass-pill.locked').forEach(pill => {
    pill.addEventListener('click', async (e) => {
      e.stopPropagation();
      const pass = pill.getAttribute('data-pass');
      if (!pass) return;
      await copyTextToClipboard(pass);
      const orig = pill.innerHTML;
      pill.innerHTML = `🔑 已复制密码 ${pass}!`;
      setTimeout(() => { pill.innerHTML = orig; }, 1500);
    });
  });

  // 3. 点击文档或专栏标题直达系统内查看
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

  // 4. 切换状态（关闭 / 重新开启 / 续期）
  container.querySelectorAll('.btn-share-toggle').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const shareId = btn.getAttribute('data-id');
      const action = btn.getAttribute('data-action');
      if (!shareId) return;

      btn.disabled = true;
      try {
        if (action === 'disable') {
          await fetch('/api/shares', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ share_id: shareId, disabled: true })
          });
        } else if (action === 'enable') {
          await fetch('/api/shares', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ share_id: shareId, disabled: false })
          });
        } else if (action === 'renew') {
          await fetch('/api/shares', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ share_id: shareId, expire_days: 7, disabled: false })
          });
        }
        await loadAllShares();
      } catch (err) {
        alert('操作失败，请重试');
      } finally {
        btn.disabled = false;
      }
    });
  });

  // 5. 设置编辑（打开对应文档/专栏分享弹窗）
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

  // 6. 彻底删除
  container.querySelectorAll('.btn-share-del').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const shareId = btn.getAttribute('data-id');
      if (!shareId) return;
      if (!confirm(`确定彻底删除此分享记录 (/s/${shareId}) 吗？删除后链接将永久注销无法恢复。`)) {
        return;
      }
      btn.disabled = true;
      try {
        const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' });
        if (res.ok) {
          await loadAllShares();
        } else {
          alert('删除失败');
        }
      } catch (err) {
        alert('网络异常');
      } finally {
        btn.disabled = false;
      }
    });
  });
}

// 渲染首页分享板块
function renderHomeSharesList() {
  const container = document.getElementById('homeSharesListContainer');
  if (!container) return;

  const repoFilter = document.getElementById('homeSharesRepoFilter') ? document.getElementById('homeSharesRepoFilter').value : '';
  const statusFilter = document.getElementById('homeSharesStatusFilter') ? document.getElementById('homeSharesStatusFilter').value : 'active';
  const searchQuery = document.getElementById('homeSharesSearchInput') ? document.getElementById('homeSharesSearchInput').value : '';

  container.innerHTML = generateSharesListHtml(state.allShares, repoFilter, statusFilter, searchQuery);
  bindSharesListEvents(container);
}

// 渲染弹窗分享板块
function renderModalSharesList() {
  const container = el.sharesListContainer;
  if (!container) return;

  const repoFilter = el.sharesRepoFilter ? el.sharesRepoFilter.value : '';
  const statusFilter = el.sharesStatusFilter ? el.sharesStatusFilter.value : 'active';
  const searchQuery = el.sharesSearchInput ? el.sharesSearchInput.value : '';

  container.innerHTML = generateSharesListHtml(state.allShares, repoFilter, statusFilter, searchQuery);
  bindSharesListEvents(container);
}

// 初始化首页公开分享板块交互
export function initHomeSharesSection() {
  const toggleBtn = document.getElementById('toggleHomeSharesBtn');
  const collapsedBar = document.getElementById('homeSharesCollapsedBar');
  const body = document.getElementById('homeSharesBody');
  const toggleText = document.getElementById('toggleHomeSharesText');
  const toggleIcon = document.getElementById('toggleHomeSharesIcon');

  // 折叠展开
  const handleToggle = () => {
    if (!body) return;
    const willCollapse = !body.classList.contains('is-collapsed');
    body.classList.toggle('is-collapsed', willCollapse);
    if (collapsedBar) collapsedBar.style.display = willCollapse ? 'flex' : 'none';
    if (toggleText) toggleText.textContent = willCollapse ? '展开' : '收起';
    if (toggleIcon) toggleIcon.style.transform = willCollapse ? 'rotate(180deg)' : 'rotate(0deg)';
    try {
      localStorage.setItem('doc_lens_shares_collapsed', willCollapse ? '1' : '0');
    } catch (e) {}
  };

  if (toggleBtn) toggleBtn.addEventListener('click', handleToggle);
  if (collapsedBar) collapsedBar.addEventListener('click', handleToggle);

  // 填充知识库仓库下拉选项
  const repoSelect = document.getElementById('homeSharesRepoFilter');
  if (repoSelect && state.repos) {
    const curVal = repoSelect.value;
    repoSelect.innerHTML = `<option value="">全部知识库空间</option>` + state.repos.map(r => `
      <option value="${escapeHtml(r.ID)}">${escapeHtml(r.Name)}</option>
    `).join('');
    if (curVal) repoSelect.value = curVal;
    repoSelect.addEventListener('change', () => renderHomeSharesList());
  }

  // 状态过滤下拉
  const statusSelect = document.getElementById('homeSharesStatusFilter');
  if (statusSelect) {
    statusSelect.addEventListener('change', () => {
      const val = statusSelect.value;
      // 同步更新指标卡片的 active 高亮
      document.querySelectorAll('#homeSharesMetricsBar .share-metric-card').forEach(card => {
        card.classList.toggle('active', card.getAttribute('data-filter') === val);
      });
      renderHomeSharesList();
    });
  }

  // 搜索过滤
  const searchInput = document.getElementById('homeSharesSearchInput');
  const clearBtn = document.getElementById('homeSharesClearSearchBtn');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const q = e.target.value.trim();
      if (clearBtn) clearBtn.style.display = q ? 'flex' : 'none';
      renderHomeSharesList();
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (searchInput) {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
        searchInput.focus();
      }
    });
  }

  // 统计指标卡片点击筛选
  document.querySelectorAll('#homeSharesMetricsBar .share-metric-card').forEach(card => {
    card.addEventListener('click', () => {
      const f = card.getAttribute('data-filter');
      if (!f) return;
      document.querySelectorAll('#homeSharesMetricsBar .share-metric-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      if (statusSelect) statusSelect.value = f;
      renderHomeSharesList();
    });
  });

  // 刷新按钮
  const refreshBtn = document.getElementById('homeRefreshSharesBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      const svg = refreshBtn.querySelector('svg');
      if (svg) svg.style.transform = 'rotate(360deg)';
      await loadAllShares();
      setTimeout(() => { if (svg) svg.style.transform = ''; }, 500);
    });
  }

  // 初始渲染一次
  renderHomeSharesList();
  updateSharesMetricsAndBadges();
}

// 初始化全局公开链接管理弹窗
function initSharesHubModal() {
  if (el.sharesRepoFilter && state.repos) {
    const curVal = el.sharesRepoFilter.value;
    el.sharesRepoFilter.innerHTML = `<option value="">全部知识库空间</option>` + state.repos.map(r => `
      <option value="${escapeHtml(r.ID)}">${escapeHtml(r.Name)}</option>
    `).join('');
    if (curVal) el.sharesRepoFilter.value = curVal;
    el.sharesRepoFilter.addEventListener('change', () => renderModalSharesList());
  }

  if (el.sharesStatusFilter) {
    el.sharesStatusFilter.addEventListener('change', () => {
      const val = el.sharesStatusFilter.value;
      document.querySelectorAll('#sharesHubModal .share-metric-card').forEach(card => {
        card.classList.toggle('active', card.getAttribute('data-filter') === val);
      });
      renderModalSharesList();
    });
  }

  if (el.sharesSearchInput) {
    el.sharesSearchInput.addEventListener('input', (e) => {
      const q = e.target.value.trim();
      if (el.sharesClearSearchBtn) el.sharesClearSearchBtn.style.display = q ? 'flex' : 'none';
      renderModalSharesList();
    });
  }

  if (el.sharesClearSearchBtn) {
    el.sharesClearSearchBtn.addEventListener('click', () => {
      if (el.sharesSearchInput) {
        el.sharesSearchInput.value = '';
        el.sharesSearchInput.dispatchEvent(new Event('input'));
        el.sharesSearchInput.focus();
      }
    });
  }

  document.querySelectorAll('#sharesHubModal .share-metric-card').forEach(card => {
    card.addEventListener('click', () => {
      const f = card.getAttribute('data-filter');
      if (!f) return;
      document.querySelectorAll('#sharesHubModal .share-metric-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      if (el.sharesStatusFilter) el.sharesStatusFilter.value = f;
      renderModalSharesList();
    });
  });

  if (el.refreshSharesBtn) {
    el.refreshSharesBtn.addEventListener('click', async () => {
      const svg = el.refreshSharesBtn.querySelector('svg');
      if (svg) svg.style.transform = 'rotate(360deg)';
      await loadAllShares();
      setTimeout(() => { if (svg) svg.style.transform = ''; }, 500);
    });
  }
}

// 打开公开分享管理中心 (支持首页智能直达与模态框两种场景)
export function openSharesHub(targetFilter = null) {
  if (!state.currentDoc) {
    // 当前在首页：平滑滚动到首页公开分享板块
    const homeSection = document.getElementById('homeSectionShares');
    if (homeSection) {
      const body = document.getElementById('homeSharesBody');
      const collapsedBar = document.getElementById('homeSharesCollapsedBar');
      const toggleText = document.getElementById('toggleHomeSharesText');
      const toggleIcon = document.getElementById('toggleHomeSharesIcon');
      if (body && body.classList.contains('is-collapsed')) {
        body.classList.remove('is-collapsed');
        if (collapsedBar) collapsedBar.style.display = 'none';
        if (toggleText) toggleText.textContent = '收起';
        if (toggleIcon) toggleIcon.style.transform = 'rotate(0deg)';
      }
      if (targetFilter) {
        const statusSelect = document.getElementById('homeSharesStatusFilter');
        if (statusSelect) statusSelect.value = targetFilter;
        document.querySelectorAll('#homeSharesMetricsBar .share-metric-card').forEach(c => {
          c.classList.toggle('active', c.getAttribute('data-filter') === targetFilter);
        });
        renderHomeSharesList();
      }
      homeSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      homeSection.classList.add('section-highlight-pulse');
      setTimeout(() => homeSection.classList.remove('section-highlight-pulse'), 1500);
      return;
    }
  }

  // 在文档阅读页：弹出统一管理弹窗
  initSharesHubModal();
  if (targetFilter && el.sharesStatusFilter) {
    el.sharesStatusFilter.value = targetFilter;
    document.querySelectorAll('#sharesHubModal .share-metric-card').forEach(c => {
      c.classList.toggle('active', c.getAttribute('data-filter') === targetFilter);
    });
  }
  renderModalSharesList();
  openModal(el.sharesHubModal);
}
