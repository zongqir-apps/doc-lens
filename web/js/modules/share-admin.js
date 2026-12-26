import { showConfirmDialog } from './dialog.js';
import { icon, SVG_ICONS } from './icons.js';
import { openModal } from './preferences.js';
import { canUseNativeShare, shareViaSystem, showPwaToast } from './pwa.js';
import { el, state } from './state.js';

function refreshAllSharesLazy() {
  import('./share-hub.js')
    .then((m) => m.loadAllShares())
    .catch(() => {});
}
import { cleanDocTitle, copyTextToClipboard, encodeRoutePath, escapeHtml, joinRoute } from './utils.js';

// =========================================================================
// 单篇文档对外免密只读分享模块 (Document Sharing Modal & Multi-Channel URL)
// =========================================================================

let currentShareTargetDoc = null;

let currentDocActiveShare = null;
let loadShareSeq = 0;
let mainCopyTimer = null;
let safeCopyTimer = null;
let passCopyTimer = null;

export function getCurrentShareTargetUrl() {
  const doc = currentShareTargetDoc;
  if (!doc) return '';
  const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const repo = (state.repos || []).find(r => r.ID === repoId) || state.currentRepo;
  const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
  if (!repo || !relPath) return window.location.href;
  return `${window.location.origin}${encodeRoutePath(joinRoute(repo.RoutePrefix, relPath))}`;
}

export function generateRandomPasscode() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

export async function openShareModal(doc) {
  if (!doc) return;
  if (state.rawShareChannels && !shareChannelsSynced) {
    configureShareChannels(state.rawShareChannels);
  }
  currentShareTargetDoc = doc;
  currentDocActiveShare = null;

  const isFolder = !!(doc.is_dir || doc.type === 'folder');
  const title = doc.name ? cleanDocTitle(doc.name) : (doc.title || (doc.path ? cleanDocTitle(doc.path.split('/').pop()) : '未命名文档'));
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
  const seq = ++loadShareSeq;
  try {
    const cleanRel = (relPath || '').replace(/^\/+/, '');
    const res = await fetch(`/api/shares?repo=${encodeURIComponent(repoId)}&path=${encodeURIComponent(cleanRel)}`);
    if (seq !== loadShareSeq) return;
    if (!res.ok) {
      currentDocActiveShare = null;
      renderActiveSharePanel(null);
      return;
    }
    const data = await res.json();
    if (seq !== loadShareSeq) return;
    currentDocActiveShare = data.share || null;
    renderActiveSharePanel(currentDocActiveShare);
  } catch (e) {
    if (seq !== loadShareSeq) return;
    currentDocActiveShare = null;
    renderActiveSharePanel(null);
  }
}

// =========================================================================
// 多通道分享核心：由后端 config.yaml 的 share_channels 动态下发，默认使用当前网络
// =========================================================================
const channelChangeListeners = new Set();

function stripLeadingSymbol(raw) {
  return String(raw || '')
    .replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F\s]+/u, '')
    .trim();
}

function deriveChannelShortLabel(label, fallback) {
  const clean = stripLeadingSymbol(label) || String(fallback || '');
  const idx = clean.indexOf('(');
  const zhIdx = clean.indexOf('（');
  const cut = (idx > 0 && zhIdx > 0) ? Math.min(idx, zhIdx) : Math.max(idx, zhIdx);
  return (cut > 0 ? clean.slice(0, cut) : clean).trim() || clean;
}

function resolveChannelIconName(key, origin) {
  const k = String(key || '').toLowerCase();
  const o = typeof origin === 'string' ? origin.toLowerCase() : '';
  if (k === 'current') return 'compass';
  if (k === 'fn' || k.includes('direct') || k.includes('ipv6') || o.includes('fn.') || o.startsWith('http://')) {
    return 'zap';
  }
  return 'globe';
}

function renderChannelPillInner(cfg) {
  const iconName = cfg && cfg.iconName ? cfg.iconName : 'globe';
  const label = cfg && cfg.label ? cfg.label : '';
  return `${icon(iconName, { size: 12.5 })}<span>${escapeHtml(label)}</span>`;
}

let SHARE_CHANNEL_ORDER = ['current'];

let SHARE_CHANNEL_CONFIGS = {
  current: {
    key: 'current',
    label: '当前网络',
    shortLabel: '当前网络',
    iconName: 'compass',
    origin: () => window.location.origin,
    tip: '当前网络 (以当前浏览器地址栏所在的网址为准)',
    title: '使用当前网页所在的域名地址'
  }
};

export function onShareChannelChange(listener) {
  if (typeof listener !== 'function') return () => {};
  channelChangeListeners.add(listener);
  return () => channelChangeListeners.delete(listener);
}

function notifyShareChannelListeners(activeChannel) {
  channelChangeListeners.forEach((fn) => {
    try { fn(activeChannel); } catch (_) {}
  });
}

export function getShareChannelList() {
  return SHARE_CHANNEL_ORDER
    .map((key) => SHARE_CHANNEL_CONFIGS[key])
    .filter(Boolean);
}

export function getActiveShareChannelConfig() {
  const ch = getActiveShareChannel();
  return SHARE_CHANNEL_CONFIGS[ch] || SHARE_CHANNEL_CONFIGS.current;
}

export function formatShareChannelPillContent(cfg) {
  return renderChannelPillInner(cfg);
}

let shareChannelsSynced = false;
export function configureShareChannels(channels) {
  shareChannelsSynced = true;
  const t = window.t || ((k) => k);
  const currentLabel = t('share.channelCurrent') || '当前网络';
  const currentCfg = {
    key: 'current',
    label: currentLabel,
    shortLabel: t('share.channelCurrentShort') || currentLabel,
    iconName: 'compass',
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
      const cleanLabel = stripLeadingSymbol(ch.label) || ch.key;
      nextConfigs[ch.key] = {
        key: ch.key,
        label: cleanLabel,
        shortLabel: deriveChannelShortLabel(cleanLabel, ch.key),
        iconName: resolveChannelIconName(ch.key, cleanOrigin),
        origin: cleanOrigin,
        tip: stripLeadingSymbol(ch.tip) || cleanOrigin,
        title: stripLeadingSymbol(ch.title) || stripLeadingSymbol(ch.tip) || cleanOrigin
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
      return `<button type="button" class="share-channel-pill" data-channel="${escapeHtml(key)}" title="${escapeHtml(cfg.title || '')}">${renderChannelPillInner(cfg)}</button>`;
    }).join('');
  }
  const active = getActiveShareChannel();
  updateShareChannelUI(active);
  notifyShareChannelListeners(active);
}

function getDefaultShareChannel() {
  return SHARE_CHANNEL_ORDER.length > 0 ? SHARE_CHANNEL_ORDER[0] : 'current';
}

export function getActiveShareChannel() {
  try {
    const saved = localStorage.getItem('doc_lens_share_channel');
    if (saved && SHARE_CHANNEL_CONFIGS[saved]) return saved;
  } catch (e) {}
  return getDefaultShareChannel();
}

function getSelectedShareOrigin(channelKeyOverride = '') {
  const ch = (channelKeyOverride && SHARE_CHANNEL_CONFIGS[channelKeyOverride])
    ? channelKeyOverride
    : getActiveShareChannel();
  const cfg = SHARE_CHANNEL_CONFIGS[ch] || SHARE_CHANNEL_CONFIGS.current;
  return typeof cfg.origin === 'function' ? cfg.origin() : cfg.origin;
}

export function getShareUrl(shareId, withPasscode = false, passcode = '', channelKeyOverride = '') {
  const base = getSelectedShareOrigin(channelKeyOverride);
  let url = `${base}/s/${shareId}`;
  if (withPasscode && passcode) {
    url += `?pwd=${encodeURIComponent(passcode)}`;
  }
  return url;
}

export function refreshShareChannelI18n() {
  if (!SHARE_CHANNEL_CONFIGS.current) return;
  const t = window.t || ((k) => k);
  const currentLabel = t('share.channelCurrent') || '当前网络';
  SHARE_CHANNEL_CONFIGS.current = {
    ...SHARE_CHANNEL_CONFIGS.current,
    label: currentLabel,
    shortLabel: t('share.channelCurrentShort') || currentLabel,
    tip: t('share.channelCurrentTip') || '当前网络 (以当前浏览器地址栏所在的网址为准)',
    title: t('share.channelCurrentTitle') || '使用当前网页所在的域名地址'
  };
  if (el.shareChannelPills) {
    el.shareChannelPills.innerHTML = SHARE_CHANNEL_ORDER.map(key => {
      const cfg = SHARE_CHANNEL_CONFIGS[key];
      return `<button type="button" class="share-channel-pill" data-channel="${escapeHtml(key)}" title="${escapeHtml(cfg.title || '')}">${renderChannelPillInner(cfg)}</button>`;
    }).join('');
  }
  const active = getActiveShareChannel();
  updateShareChannelUI(active);
  notifyShareChannelListeners(active);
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
  notifyShareChannelListeners(channelKey);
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
  if (el.shareNativeBtn) {
    el.shareNativeBtn.style.display = canUseNativeShare() ? 'inline-flex' : 'none';
  }
}

// 取消分享：注销当前文档的公开分享短链接并恢复未分享面板
export async function handleCancelShare() {
  if (!currentDocActiveShare) return;
  const t = window.t || ((k) => k);
  const confirmed = await showConfirmDialog({
    title: t('share.cancelShareBtn'),
    message: t('share.cancelConfirm'),
    confirmText: t('share.cancelShareBtn'),
    danger: true
  });
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/shares/${encodeURIComponent(currentDocActiveShare.id)}`, {
      method: 'DELETE'
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showPwaToast(data.error || t('share.cancelFailed'), 3200);
      return;
    }

    currentDocActiveShare = null;
    renderActiveSharePanel(null);
    refreshAllSharesLazy(); // 同步刷新管理端
  } catch (e) {
    showPwaToast(t('common.networkError'), 3200);
  }
}

// 直接更改现有分享的有效期，即改即生效
export async function handleActiveExpireChange() {
  if (!currentDocActiveShare) return;
  const t = window.t || ((k) => k);
  const prevExpireVal = (() => {
    if (currentDocActiveShare.expires_at === 0) return '0';
    const now = Math.floor(Date.now() / 1000);
    const daysRemaining = Math.max(1, Math.round((currentDocActiveShare.expires_at - now) / 86400));
    if (daysRemaining <= 1) return '1';
    if (daysRemaining <= 10) return '7';
    return '30';
  })();
  const expireDays = parseInt(el.activeShareExpireSelect.value, 10) || 0;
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
      refreshAllSharesLazy();
    } else {
      el.activeShareExpireSelect.value = prevExpireVal;
      showPwaToast(t('common.operationFailed'), 3200);
    }
  } catch (e) {
    el.activeShareExpireSelect.value = prevExpireVal;
    showPwaToast(t('common.networkError'), 3200);
  }
}

// 保存新密码（不提交 expire_days，防止修改提取码时意外重置过期时间）
export async function handleActiveSavePasscode() {
  if (!currentDocActiveShare) return;
  const t = window.t || ((k) => k);
  const newPass = (el.activeSharePassInput.value || '').trim();
  try {
    const res = await fetch('/api/shares', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        share_id: currentDocActiveShare.id,
        passcode: newPass
      })
    });
    if (res.ok) {
      const data = await res.json();
      currentDocActiveShare = data.share;
      if (el.activeSharePassDrawer) el.activeSharePassDrawer.style.display = 'none';
      renderActiveSharePanel(currentDocActiveShare);
      refreshAllSharesLazy();
    } else {
      showPwaToast(t('common.operationFailed'), 3200);
    }
  } catch (e) {
    showPwaToast(t('common.networkError'), 3200);
  }
}

// 移除密码（不提交 expire_days，防止移除提取码时意外重置过期时间）
export async function handleActiveRemovePasscode() {
  if (!currentDocActiveShare) return;
  const t = window.t || ((k) => k);
  try {
    const res = await fetch('/api/shares', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        share_id: currentDocActiveShare.id,
        passcode: ''
      })
    });
    if (res.ok) {
      const data = await res.json();
      currentDocActiveShare = data.share;
      if (el.activeSharePassDrawer) el.activeSharePassDrawer.style.display = 'none';
      renderActiveSharePanel(currentDocActiveShare);
      refreshAllSharesLazy();
    } else {
      showPwaToast(t('common.operationFailed'), 3200);
    }
  } catch (e) {
    showPwaToast(t('common.networkError'), 3200);
  }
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

  const t = window.t || ((k) => k);
  if (el.startShareBtn) {
    el.startShareBtn.disabled = true;
    el.startShareBtn.textContent = t('share.startingShare');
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
      showPwaToast(data.error || t('share.startFailed'), 3200);
      return;
    }

    currentDocActiveShare = data.share;
    renderActiveSharePanel(currentDocActiveShare);
    refreshAllSharesLazy(); // 同步刷新管理端

    // 自动复制链接到剪贴板（使用所选通道的直达免输链接）
    const fullUrl = getShareUrl(data.share_id, !!pass, pass);
    const copied = await copyTextToClipboard(fullUrl);
    if (el.mainCopyShareBtn && copied) {
      flashMainCopyFeedback(t('common.copiedExclamation'), true, 2500);
    }
  } catch (err) {
    showPwaToast(t('common.networkError'), 3200);
  } finally {
    if (el.startShareBtn) {
      const t = window.t || ((k) => k);
      el.startShareBtn.disabled = false;
      el.startShareBtn.textContent = t('share.startShareBtn');
    }
  }
}

function flashMainCopyFeedback(tipText, isOk, durationMs = 2000) {
  if (!el.mainCopyShareBtn || !el.copyBtnText) return;
  if (mainCopyTimer) clearTimeout(mainCopyTimer);
  const t = window.t || ((k) => k);
  const restoreLabel = currentDocActiveShare && currentDocActiveShare.passcode
    ? t('share.mainCopyBtn')
    : t('article.copyLink');
  el.copyBtnText.textContent = tipText;
  el.mainCopyShareBtn.classList.toggle('copy-success', isOk);
  mainCopyTimer = setTimeout(() => {
    mainCopyTimer = null;
    if (el.mainCopyShareBtn) el.mainCopyShareBtn.classList.remove('copy-success');
    if (el.copyBtnText) {
      el.copyBtnText.textContent = currentDocActiveShare && currentDocActiveShare.passcode
        ? t('share.mainCopyBtn')
        : restoreLabel;
    }
  }, durationMs);
}

export async function shareActiveLinkNatively() {
  if (!currentDocActiveShare) return false;
  const t = window.t || ((k) => k);
  const url = getShareUrl(currentDocActiveShare.id, true, currentDocActiveShare.passcode);
  const title = (el.shareModalDocTitle && el.shareModalDocTitle.textContent) || currentDocActiveShare.doc_title || document.title;
  const res = await shareViaSystem({ title, url });
  if (res && res.unsupported) {
    await copyMainShareUrl();
    return false;
  }
  if (res && res.ok) {
    showPwaToast(t('pwa.nativeShareDoneToast'));
    return true;
  }
  return false;
}

export async function copyMainShareUrl() {
  if (!currentDocActiveShare) return;
  const urlToCopy = getShareUrl(currentDocActiveShare.id, true, currentDocActiveShare.passcode);
  const ok = await copyTextToClipboard(urlToCopy);
  const tipText = ok
    ? (currentDocActiveShare.passcode ? '已复制直达链接!' : '已复制链接!')
    : '复制失败';
  flashMainCopyFeedback(tipText, ok, 2000);
}

export async function copySafeShareUrl() {
  if (!currentDocActiveShare) return;
  const cleanUrl = getShareUrl(currentDocActiveShare.id, false);
  const ok = await copyTextToClipboard(cleanUrl);
  const safeBtn = el.safeCopyShareBtn;
  if (safeBtn) {
    if (safeCopyTimer) clearTimeout(safeCopyTimer);
    if (!safeBtn.dataset.origHtml) safeBtn.dataset.origHtml = safeBtn.innerHTML;
    safeBtn.innerHTML = ok
      ? `${icon('check', { size: 13, strokeWidth: 2.5, color: '#10b981' })}<span style="color:#10b981;font-weight:600;">已复制纯短链!</span>`
      : `<span>复制失败</span>`;
    safeCopyTimer = setTimeout(() => {
      safeCopyTimer = null;
      if (safeBtn && safeBtn.dataset.origHtml) safeBtn.innerHTML = safeBtn.dataset.origHtml;
    }, 2000);
  }
}

export async function copyActiveSharePasscode() {
  if (!currentDocActiveShare || !currentDocActiveShare.passcode) return;
  const ok = await copyTextToClipboard(currentDocActiveShare.passcode);
  const passBtn = el.activeShareCopyPassBtn;
  if (passBtn) {
    if (passCopyTimer) clearTimeout(passCopyTimer);
    if (!passBtn.dataset.origText) passBtn.dataset.origText = passBtn.textContent;
    if (ok) passBtn.textContent = '已复制!';
    passCopyTimer = setTimeout(() => {
      passCopyTimer = null;
      if (passBtn && passBtn.dataset.origText) passBtn.textContent = passBtn.dataset.origText;
    }, 1500);
  }
}
