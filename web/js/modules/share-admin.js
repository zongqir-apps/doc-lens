import { SVG_ICONS } from './icons.js';
import { openModal } from './preferences.js';
import { loadAllShares } from './share-hub.js';
import { el, state } from './state.js';
import { cleanDocTitle, copyTextToClipboard, escapeHtml } from './utils.js';

// =========================================================================
// 单篇文档对外免密只读分享模块 (Document Sharing Modal & Multi-Channel URL)
// =========================================================================

let currentShareTargetDoc = null;

let currentDocActiveShare = null;

export function generateRandomPasscode() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

export async function openShareModal(doc) {
  if (!doc) return;
  currentShareTargetDoc = doc;
  currentDocActiveShare = null;

  const isFolder = !!(doc.is_dir || doc.type === 'folder');
  const title = doc.name ? cleanDocTitle(doc.name) : (doc.title || (doc.path ? doc.path.split('/').pop() : '未命名文档'));
  if (el.shareModalDocTitle) el.shareModalDocTitle.textContent = title;
  if (el.shareModalDocPath) el.shareModalDocPath.textContent = (doc.rel_path || doc.path || '');
  const t = window.t || ((k) => k);
  if (el.shareModalHeading) el.shareModalHeading.textContent = isFolder ? t('share.shareFolderHeading') : t('share.modalHeading');
  if (el.shareModalDocIcon) el.shareModalDocIcon.innerHTML = isFolder ? SVG_ICONS.folder : SVG_ICONS.markdown;
  if (el.shareCreateIntro) {
    el.shareCreateIntro.textContent = isFolder
      ? t('share.createIntroFolder')
      : t('share.createIntro');
  }

  // 重置未分享面板初始值
  if (el.newShareExpireSelect) el.newShareExpireSelect.value = '7';
  if (el.newShareEnablePass) el.newShareEnablePass.checked = false;
  if (el.newSharePassWrap) el.newSharePassWrap.style.display = 'none';
  if (el.newSharePassInput) el.newSharePassInput.value = '';
  if (el.activeSharePassDrawer) el.activeSharePassDrawer.style.display = 'none';

  // 默认隐藏活跃卡片，等待异步拉取状态
  if (el.shareActivePanel) el.shareActivePanel.style.display = 'none';
  if (el.shareCreatePanel) el.shareCreatePanel.style.display = 'none';

  openModal(el.shareDocModal);

  // 查询当前文档生效分享
  const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
  await loadCurrentDocShare(repoId, relPath);
}

async function loadCurrentDocShare(repoId, relPath) {
  try {
    const cleanRel = (relPath || '').replace(/^\/+/, '');
    const res = await fetch(`/api/shares?repo=${encodeURIComponent(repoId)}&path=${encodeURIComponent(cleanRel)}`);
    if (!res.ok) {
      currentDocActiveShare = null;
      renderActiveSharePanel(null);
      return;
    }
    const data = await res.json();
    currentDocActiveShare = data.share || null;
    renderActiveSharePanel(currentDocActiveShare);
  } catch (e) {
    currentDocActiveShare = null;
    renderActiveSharePanel(null);
  }
}

// =========================================================================
// 多通道分享核心：由后端 config.yaml 的 share_channels 动态下发，默认使用当前网络
// =========================================================================
let SHARE_CHANNEL_ORDER = ['current'];

let SHARE_CHANNEL_CONFIGS = {
  current: {
    key: 'current',
    label: '当前网络',
    origin: () => window.location.origin,
    tip: '当前网络 (以当前浏览器地址栏所在的网址为准)',
    title: '使用当前网页所在的域名地址'
  }
};

export function configureShareChannels(channels) {
  const t = window.t || ((k) => k);
  const currentCfg = {
    key: 'current',
    label: t('share.channelCurrent') || '当前网络',
    origin: () => window.location.origin,
    tip: t('share.channelCurrentTip') || '当前网络 (以当前浏览器地址栏所在的网址为准)',
    title: t('share.channelCurrentTitle') || '使用当前网页所在的域名地址'
  };
  const nextConfigs = {};
  const nextOrder = [];
  if (Array.isArray(channels)) {
    for (const ch of channels) {
      if (!ch || !ch.key || !ch.origin) continue;
      const cleanOrigin = String(ch.origin).replace(/\/+$/, '');
      nextConfigs[ch.key] = {
        key: ch.key,
        label: ch.label || ch.key,
        origin: cleanOrigin,
        tip: ch.tip || cleanOrigin,
        title: ch.title || ch.tip || cleanOrigin
      };
      nextOrder.push(ch.key);
    }
  }
  nextConfigs.current = currentCfg;
  nextOrder.push('current');

  SHARE_CHANNEL_CONFIGS = nextConfigs;
  SHARE_CHANNEL_ORDER = nextOrder;

  if (el.shareChannelBar) {
    el.shareChannelBar.style.display = nextOrder.length > 1 ? '' : 'none';
  }
  if (el.shareChannelPills) {
    el.shareChannelPills.innerHTML = nextOrder.map(key => {
      const cfg = nextConfigs[key];
      return `<button type="button" class="share-channel-pill" data-channel="${escapeHtml(key)}" title="${escapeHtml(cfg.title || '')}">${escapeHtml(cfg.label)}</button>`;
    }).join('');
  }
  updateShareChannelUI(getActiveShareChannel());
}

function getDefaultShareChannel() {
  return SHARE_CHANNEL_ORDER.length > 0 ? SHARE_CHANNEL_ORDER[0] : 'current';
}

function getActiveShareChannel() {
  const saved = localStorage.getItem('doc_lens_share_channel');
  if (saved && SHARE_CHANNEL_CONFIGS[saved]) return saved;
  return getDefaultShareChannel();
}

function getSelectedShareOrigin() {
  const ch = getActiveShareChannel();
  const cfg = SHARE_CHANNEL_CONFIGS[ch] || SHARE_CHANNEL_CONFIGS.current;
  return typeof cfg.origin === 'function' ? cfg.origin() : cfg.origin;
}

export function getShareUrl(shareId, withPasscode = false, passcode = '') {
  const base = getSelectedShareOrigin();
  let url = `${base}/s/${shareId}`;
  if (withPasscode && passcode) {
    url += `?pwd=${encodeURIComponent(passcode)}`;
  }
  return url;
}

export function setShareChannel(channelKey) {
  if (!SHARE_CHANNEL_CONFIGS[channelKey]) channelKey = getDefaultShareChannel();
  try {
    localStorage.setItem('doc_lens_share_channel', channelKey);
  } catch (e) {}

  updateShareChannelUI(channelKey);

  if (currentDocActiveShare && el.shareActiveUrlInput) {
    el.shareActiveUrlInput.value = getShareUrl(currentDocActiveShare.id);
  }
}

function updateShareChannelUI(activeChannel) {
  if (!activeChannel || !SHARE_CHANNEL_CONFIGS[activeChannel]) {
    activeChannel = getActiveShareChannel();
  }
  if (el.shareChannelPills) {
    el.shareChannelPills.querySelectorAll('.share-channel-pill').forEach(btn => {
      const ch = btn.getAttribute('data-channel');
      btn.classList.toggle('active', ch === activeChannel);
    });
  }
  if (el.shareChannelTip) {
    const cfg = SHARE_CHANNEL_CONFIGS[activeChannel] || SHARE_CHANNEL_CONFIGS.current;
    const prefix = (window.t && window.t('share.channelTipPrefix')) || '已选：';
    el.shareChannelTip.textContent = `${prefix}${cfg.tip}`;
  }
}

function renderActiveSharePanel(share) {
  if (!share) {
    if (el.shareActivePanel) el.shareActivePanel.style.display = 'none';
    if (el.shareCreatePanel) el.shareCreatePanel.style.display = 'flex';
    return;
  }

  if (el.shareCreatePanel) el.shareCreatePanel.style.display = 'none';
  if (el.shareActivePanel) el.shareActivePanel.style.display = 'flex';

  updateShareChannelUI(getActiveShareChannel());
  const cleanUrl = getShareUrl(share.id);
  if (el.shareActiveUrlInput) el.shareActiveUrlInput.value = cleanUrl;
  if (el.shareViewCounter) el.shareViewCounter.textContent = `${share.view_count || 0} 次浏览`;

  // 格式化有效期选择框与描述
  const now = Math.floor(Date.now() / 1000);
  const isExpired = share.expires_at > 0 && now > share.expires_at;
  const isDisabled = !!share.disabled;

  const isFolder = share.type === 'folder';

  if (el.shareLiveDot) {
    if (isDisabled) el.shareLiveDot.className = 'disabled-dot';
    else if (isExpired) el.shareLiveDot.className = 'expired-dot';
    else el.shareLiveDot.className = 'live-dot';
  }
  if (el.shareLiveText) {
    if (isDisabled) el.shareLiveText.textContent = '已暂停';
    else if (isExpired) el.shareLiveText.textContent = '已过期';
    else el.shareLiveText.textContent = isFolder ? '专栏目录分享中' : '分享中';
  }

  if (share.expires_at === 0) {
    if (el.activeShareExpireSelect) el.activeShareExpireSelect.value = '0';
    if (el.activeShareExpireDesc) {
      el.activeShareExpireDesc.textContent = '';
    }
  } else {
    const daysRemaining = Math.max(1, Math.round((share.expires_at - now) / 86400));
    if (el.activeShareExpireSelect) {
      if (daysRemaining <= 1) el.activeShareExpireSelect.value = '1';
      else if (daysRemaining <= 10) el.activeShareExpireSelect.value = '7';
      else el.activeShareExpireSelect.value = '30';
    }
    if (el.activeShareExpireDesc) {
      if (isExpired) {
        el.activeShareExpireDesc.textContent = '(已过期)';
        el.activeShareExpireDesc.style.color = '#ef4444';
      } else {
        const expDate = new Date(share.expires_at * 1000);
        const m = expDate.getMonth() + 1;
        const d = expDate.getDate();
        el.activeShareExpireDesc.textContent = `(至 ${m}月${d}日)`;
        el.activeShareExpireDesc.style.color = 'var(--text-muted)';
      }
    }
  }

  // 格式化密码展示与双按钮状态（一键复制 vs 安全复制）
  const t = window.t || ((k) => k);
  if (share.passcode) {
    if (el.copyBtnText) el.copyBtnText.textContent = t('share.mainCopyBtn');
    if (el.mainCopyShareBtn) el.mainCopyShareBtn.title = t('share.mainCopyTitle');
    if (el.safeCopyShareBtn) el.safeCopyShareBtn.style.display = 'inline-flex';
    if (el.activeSharePassDesc) el.activeSharePassDesc.textContent = `${t('share.passcodeLabel')} ${share.passcode}`;
    if (el.activeShareCopyPassBtn) el.activeShareCopyPassBtn.style.display = 'inline-block';
    if (el.activeShareEditPassToggle) el.activeShareEditPassToggle.textContent = t('share.editPassBtn');
    if (el.activeShareRemovePassBtn) el.activeShareRemovePassBtn.style.display = 'inline-block';
    if (el.activeSharePassInput) el.activeSharePassInput.value = share.passcode;
  } else {
    if (el.copyBtnText) el.copyBtnText.textContent = t('article.copyLink');
    if (el.mainCopyShareBtn) el.mainCopyShareBtn.title = t('share.copyShareLinkTitle');
    if (el.safeCopyShareBtn) el.safeCopyShareBtn.style.display = 'none';
    if (el.activeSharePassDesc) el.activeSharePassDesc.textContent = t('share.publicNoPass');
    if (el.activeShareCopyPassBtn) el.activeShareCopyPassBtn.style.display = 'none';
    if (el.activeShareEditPassToggle) el.activeShareEditPassToggle.textContent = t('share.setPassBtn');
    if (el.activeShareRemovePassBtn) el.activeShareRemovePassBtn.style.display = 'none';
    if (el.activeSharePassInput) el.activeSharePassInput.value = '';
  }
}

// 取消分享：注销当前文档的公开分享短链接并恢复未分享面板
export async function handleCancelShare() {
  if (!currentDocActiveShare) return;
  if (!confirm('确定要取消此文档的公开分享吗？取消后该分享链接将立即失效。')) {
    return;
  }

  try {
    const res = await fetch(`/api/shares/${encodeURIComponent(currentDocActiveShare.id)}`, {
      method: 'DELETE'
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(data.error || '取消分享失败');
      return;
    }

    currentDocActiveShare = null;
    renderActiveSharePanel(null);
    loadAllShares(); // 同步刷新管理端
  } catch (e) {
    alert('网络通信异常，请重试');
  }
}

// 直接更改现有分享的有效期，即改即生效
export async function handleActiveExpireChange() {
  if (!currentDocActiveShare) return;
  const expireDays = parseInt(el.activeShareExpireSelect.value) || 0;
  try {
    const res = await fetch('/api/shares', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        share_id: currentDocActiveShare.id,
        expire_days: expireDays,
        passcode: currentDocActiveShare.passcode || ''
      })
    });
    if (res.ok) {
      const data = await res.json();
      currentDocActiveShare = data.share;
      renderActiveSharePanel(currentDocActiveShare);
      loadAllShares();
    }
  } catch (e) {}
}

// 保存新密码
export async function handleActiveSavePasscode() {
  if (!currentDocActiveShare) return;
  const newPass = (el.activeSharePassInput.value || '').trim();
  const now = Math.floor(Date.now() / 1000);
  const expireDays = currentDocActiveShare.expires_at > 0 ? Math.max(1, Math.round((currentDocActiveShare.expires_at - now) / 86400)) : 0;
  try {
    const res = await fetch('/api/shares', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        share_id: currentDocActiveShare.id,
        expire_days: expireDays,
        passcode: newPass
      })
    });
    if (res.ok) {
      const data = await res.json();
      currentDocActiveShare = data.share;
      if (el.activeSharePassDrawer) el.activeSharePassDrawer.style.display = 'none';
      renderActiveSharePanel(currentDocActiveShare);
      loadAllShares();
    }
  } catch (e) {}
}

// 移除密码
export async function handleActiveRemovePasscode() {
  if (!currentDocActiveShare) return;
  const now = Math.floor(Date.now() / 1000);
  const expireDays = currentDocActiveShare.expires_at > 0 ? Math.max(1, Math.round((currentDocActiveShare.expires_at - now) / 86400)) : 0;
  try {
    const res = await fetch('/api/shares', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        share_id: currentDocActiveShare.id,
        expire_days: expireDays,
        passcode: ''
      })
    });
    if (res.ok) {
      const data = await res.json();
      currentDocActiveShare = data.share;
      if (el.activeSharePassDrawer) el.activeSharePassDrawer.style.display = 'none';
      renderActiveSharePanel(currentDocActiveShare);
      loadAllShares();
    }
  } catch (e) {}
}

// 初次开启分享
export async function handleStartShare() {
  if (!currentShareTargetDoc) return;
  const expireDays = parseInt(el.newShareExpireSelect ? el.newShareExpireSelect.value : '7') || 0;
  const enablePass = el.newShareEnablePass ? el.newShareEnablePass.checked : false;
  const pass = enablePass && el.newSharePassInput ? el.newSharePassInput.value.trim() : '';

  const repoId = currentShareTargetDoc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const relPath = (currentShareTargetDoc.rel_path || currentShareTargetDoc.path || '').replace(/^\/+/, '');
  const title = currentShareTargetDoc.name ? cleanDocTitle(currentShareTargetDoc.name) : (currentShareTargetDoc.title || relPath.split('/').pop());

  const isFolder = !!(currentShareTargetDoc && (currentShareTargetDoc.is_dir || currentShareTargetDoc.type === 'folder'));

  if (el.startShareBtn) {
    el.startShareBtn.disabled = true;
    el.startShareBtn.textContent = '正在开启分享...';
  }

  try {
    const res = await fetch('/api/shares', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo_id: repoId,
        rel_path: relPath,
        doc_title: title,
        expire_days: expireDays,
        passcode: pass,
        type: isFolder ? 'folder' : 'doc'
      })
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || '开启分享失败');
      return;
    }

    currentDocActiveShare = data.share;
    renderActiveSharePanel(currentDocActiveShare);
    loadAllShares(); // 同步刷新管理端

    // 自动复制链接到剪贴板（使用所选通道的直达免输链接）
    const fullUrl = getShareUrl(data.share_id, !!pass, pass);
    const copied = await copyTextToClipboard(fullUrl);
    if (el.mainCopyShareBtn && copied) {
      const origHtml = el.mainCopyShareBtn.innerHTML;
      el.mainCopyShareBtn.innerHTML = `
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
        <span style="color:#10b981;font-weight:600;">已生成并自动复制!</span>
      `;
      setTimeout(() => {
        if (el.mainCopyShareBtn) el.mainCopyShareBtn.innerHTML = origHtml;
      }, 2500);
    }
  } catch (err) {
    alert('网络通信异常，请重试');
  } finally {
    if (el.startShareBtn) {
      const t = window.t || ((k) => k);
      el.startShareBtn.disabled = false;
      el.startShareBtn.textContent = t('share.startShareBtn');
    }
  }
}

export async function copyMainShareUrl() {
  if (!currentDocActiveShare) return;
  const urlToCopy = getShareUrl(currentDocActiveShare.id, true, currentDocActiveShare.passcode);

  const ok = await copyTextToClipboard(urlToCopy);
  const copyBtn = el.mainCopyShareBtn;
  if (copyBtn) {
    const origHtml = copyBtn.innerHTML;
    if (ok) {
      const tipText = currentDocActiveShare.passcode ? '已复制直达链接!' : '已复制链接!';
      copyBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
        <span style="color:#10b981;font-weight:600;">${tipText}</span>
      `;
    } else {
      copyBtn.innerHTML = `<span>复制失败</span>`;
    }
    setTimeout(() => {
      if (copyBtn) copyBtn.innerHTML = origHtml;
    }, 2000);
  }
}

export async function copySafeShareUrl() {
  if (!currentDocActiveShare) return;
  const cleanUrl = getShareUrl(currentDocActiveShare.id, false);
  const ok = await copyTextToClipboard(cleanUrl);
  const safeBtn = el.safeCopyShareBtn;
  if (safeBtn) {
    const origHtml = safeBtn.innerHTML;
    if (ok) {
      safeBtn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
        <span style="color:#10b981;font-weight:600;">已复制纯短链!</span>
      `;
    } else {
      safeBtn.innerHTML = `<span>复制失败</span>`;
    }
    setTimeout(() => {
      if (safeBtn) safeBtn.innerHTML = origHtml;
    }, 2000);
  }
}

export async function copyActiveSharePasscode() {
  if (!currentDocActiveShare || !currentDocActiveShare.passcode) return;
  const ok = await copyTextToClipboard(currentDocActiveShare.passcode);
  const passBtn = el.activeShareCopyPassBtn;
  if (passBtn) {
    const origText = passBtn.textContent;
    if (ok) passBtn.textContent = '已复制!';
    setTimeout(() => {
      if (passBtn) passBtn.textContent = origText;
    }, 1500);
  }
}
