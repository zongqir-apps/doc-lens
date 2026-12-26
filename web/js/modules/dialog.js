import { icon } from './icons.js';

let floatingUiPromise = null;
function loadFloatingUi() {
  if (!floatingUiPromise) floatingUiPromise = import('./floating-ui.js');
  return floatingUiPromise;
}

// ==========================================================================
// 通用轻量确认弹层 (替代原生 confirm/alert) 与 Floating UI 浮层定位工具
// ==========================================================================
let pendingConfirmResolve = null;
let confirmModalBound = false;
let lastFocusBeforeConfirm = null;

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((node) => {
    if (node.hasAttribute('disabled')) return false;
    if (typeof node.getClientRects === 'function' && node.getClientRects().length === 0) return false;
    return true;
  });
}

export function attachModalFocusTrap(modalEl) {
  if (!modalEl || modalEl._focusTrapBound) return;
  modalEl._focusTrapBound = true;
  modalEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !modalEl.classList.contains('open')) return;
    const focusables = getFocusableElements(modalEl);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !modalEl.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !modalEl.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  });
}

export function focusInitialModalControl(modalEl) {
  if (!modalEl) return;
  requestAnimationFrame(() => {
    if (!modalEl.classList.contains('open')) return;
    const active = document.activeElement;
    if (active && modalEl.contains(active)) return;
    const focusables = getFocusableElements(modalEl);
    const preferred = focusables.find((n) => n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT') || focusables[0];
    if (preferred && typeof preferred.focus === 'function') {
      try { preferred.focus(); } catch (_) {}
    }
  });
}

function ensureConfirmBindings() {
  if (confirmModalBound || typeof document === 'undefined') return;
  const modal = document.getElementById('appConfirmModal');
  if (!modal) return;
  confirmModalBound = true;
  attachModalFocusTrap(modal);

  const okBtn = document.getElementById('appConfirmOkBtn');
  const cancelBtn = document.getElementById('appConfirmCancelBtn');
  const closeBtn = document.getElementById('appConfirmCloseBtn');

  okBtn?.addEventListener('click', () => resolveConfirmDialog(true));
  cancelBtn?.addEventListener('click', () => resolveConfirmDialog(false));
  closeBtn?.addEventListener('click', () => resolveConfirmDialog(false));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      e.stopPropagation();
      resolveConfirmDialog(false);
    }
  });
}

export function syncMetaThemeColor(resolvedTheme = '') {
  if (typeof document === 'undefined') return;
  const metaTheme = document.getElementById('metaThemeColor');
  if (!metaTheme) return;
  const theme = resolvedTheme || document.documentElement?.getAttribute('data-theme') || 'light';
  const hasDimmedModal = typeof document.querySelector !== 'function'
    ? true
    : Boolean(document.querySelector('.modal-overlay.open:not(.workspace-switcher-overlay)'));
  const isModalOpen = !!document.body?.classList?.contains('modal-open') && hasDimmedModal;
  const color = theme === 'dark'
    ? (isModalOpen ? '#0b0c0f' : '#121316')
    : (isModalOpen ? '#a0a2a4' : '#f2f3f5');
  metaTheme.setAttribute('content', color);
}

export function resolveConfirmDialog(result) {
  const modal = typeof document !== 'undefined' ? document.getElementById('appConfirmModal') : null;
  if (modal) {
    modal.classList.remove('open');
  }
  if (typeof document !== 'undefined' && !document.querySelector('.modal-overlay.open')) {
    document.body.classList.remove('modal-open');
    syncMetaThemeColor();
  }
  if (pendingConfirmResolve) {
    const fn = pendingConfirmResolve;
    pendingConfirmResolve = null;
    fn(Boolean(result));
  }
  const curActive = typeof document !== 'undefined' ? document.activeElement : null;
  const shouldRestore = !curActive || curActive === document.body || curActive === document.documentElement || (modal && modal.contains(curActive));
  if (shouldRestore && lastFocusBeforeConfirm && lastFocusBeforeConfirm.isConnected && typeof lastFocusBeforeConfirm.focus === 'function') {
    const target = lastFocusBeforeConfirm;
    lastFocusBeforeConfirm = null;
    requestAnimationFrame(() => {
      try { target.focus(); } catch (_) {}
    });
  } else {
    lastFocusBeforeConfirm = null;
  }
}

export function isConfirmDialogOpen() {
  if (typeof document === 'undefined') return false;
  const modal = document.getElementById('appConfirmModal');
  return !!(modal && modal.classList.contains('open'));
}

export function showConfirmDialog(options = {}) {
  const {
    title = '',
    message = '',
    confirmText = '',
    cancelText = '',
    danger = false,
    infoOnly = false
  } = typeof options === 'string' ? { message: options } : (options || {});

  if (typeof document === 'undefined') return Promise.resolve(false);
  const modal = document.getElementById('appConfirmModal');
  if (!modal) return Promise.resolve(false);

  ensureConfirmBindings();
  if (pendingConfirmResolve) {
    resolveConfirmDialog(false);
  }

  const t = (typeof window !== 'undefined' && window.t) ? window.t : ((k) => k);
  const titleEl = document.getElementById('appConfirmTitle');
  const msgEl = document.getElementById('appConfirmMessage');
  const iconWrap = document.getElementById('appConfirmIcon');
  const okBtn = document.getElementById('appConfirmOkBtn');
  const cancelBtn = document.getElementById('appConfirmCancelBtn');

  lastFocusBeforeConfirm = document.activeElement;

  if (titleEl) {
    titleEl.textContent = title || (danger ? t('common.confirmActionTitle') : t('common.noticeTitle'));
  }
  if (msgEl) {
    msgEl.textContent = message || '';
  }
  if (iconWrap) {
    iconWrap.classList.toggle('is-danger', !!danger);
    iconWrap.innerHTML = danger
      ? icon('alert-triangle', { size: 17, strokeWidth: 2 })
      : icon('info', { size: 17, strokeWidth: 2 });
  }
  if (okBtn) {
    okBtn.textContent = confirmText || t('common.confirm');
    okBtn.classList.toggle('btn-danger', !!danger);
    okBtn.classList.toggle('btn-primary', !danger);
  }
  if (cancelBtn) {
    cancelBtn.style.display = infoOnly ? 'none' : 'inline-flex';
    cancelBtn.textContent = cancelText || t('common.cancel');
  }

  modal.classList.add('open');
  document.body.classList.add('modal-open');
  syncMetaThemeColor();

  requestAnimationFrame(() => {
    if (danger && cancelBtn && !infoOnly) {
      cancelBtn.focus();
    } else if (okBtn) {
      okBtn.focus();
    }
  });

  return new Promise((resolve) => {
    pendingConfirmResolve = resolve;
  });
}

export function positionAnchoredPopover(triggerEl, popoverEl, opts = {}) {
  if (!triggerEl || !popoverEl) return Promise.resolve();
  const {
    placement = 'bottom-end',
    offsetPx = 8,
    padding = 10,
    allowFlip = false
  } = opts;

  // 脱离带 backdrop-filter 的 <header> 包含块，防止 position: fixed 坐标系被劫持导致弹窗飞出视口
  if (typeof document !== 'undefined' && document.body && popoverEl.parentElement !== document.body) {
    document.body.appendChild(popoverEl);
  }

  // 计算前先固定为 viewport fixed 坐标系并隐藏首帧防闪烁，避免 Floating UI 按旧 absolute offsetParent 算出偏移坐标
  popoverEl.style.visibility = 'hidden';
  popoverEl.style.position = 'fixed';
  popoverEl.style.left = '0px';
  popoverEl.style.top = '0px';
  popoverEl.style.right = 'auto';
  popoverEl.style.bottom = 'auto';

  const applyClampedCoords = (rawX, rawY) => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const vw = (vv && vv.width) || (typeof window !== 'undefined' ? window.innerWidth : 375) || 375;
    const vh = (vv && vv.height) || (typeof window !== 'undefined' ? window.innerHeight : 667) || 667;
    const rect = popoverEl.getBoundingClientRect();
    const popW = rect.width || popoverEl.offsetWidth || 280;

    const maxLeft = Math.max(padding, Math.round(vw - popW - padding));
    const clampedLeft = Math.max(padding, Math.min(Math.round(rawX), maxLeft));
    const maxTop = Math.max(padding, Math.round(vh - 180 - padding));
    const clampedTop = Math.max(padding, Math.min(Math.round(rawY), maxTop));
    const maxH = Math.max(180, Math.floor(vh - clampedTop - padding));

    popoverEl.style.position = 'fixed';
    popoverEl.style.left = `${clampedLeft}px`;
    popoverEl.style.top = `${clampedTop}px`;
    popoverEl.style.right = 'auto';
    popoverEl.style.bottom = 'auto';
    popoverEl.style.maxHeight = `${maxH}px`;
    popoverEl.style.visibility = 'visible';
  };

  return loadFloatingUi().then(({ computePosition, flip, offset, shift }) => {
    const middleware = [offset(offsetPx)];
    if (allowFlip) {
      middleware.push(flip({ padding }));
    }
    middleware.push(shift({ padding }));

    return computePosition(triggerEl, popoverEl, {
      strategy: 'fixed',
      placement,
      middleware
    });
  }).then(({ x, y }) => {
    applyClampedCoords(x, y);
  }).catch(() => {
    const tr = typeof triggerEl.getBoundingClientRect === 'function'
      ? triggerEl.getBoundingClientRect()
      : { right: 360, bottom: 52 };
    const popW = popoverEl.offsetWidth || 280;
    applyClampedCoords(tr.right - popW, tr.bottom + offsetPx);
  });
}
