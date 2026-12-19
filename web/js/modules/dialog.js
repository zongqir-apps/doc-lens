import { computePosition, flip, offset, shift } from './floating-ui.js';
import { icon } from './icons.js';

// ==========================================================================
// 通用轻量确认弹层 (替代原生 confirm/alert) 与 Floating UI 浮层定位工具
// ==========================================================================
let pendingConfirmResolve = null;
let confirmModalBound = false;
let lastFocusBeforeConfirm = null;

function ensureConfirmBindings() {
  if (confirmModalBound || typeof document === 'undefined') return;
  const modal = document.getElementById('appConfirmModal');
  if (!modal) return;
  confirmModalBound = true;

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

export function resolveConfirmDialog(result) {
  const modal = typeof document !== 'undefined' ? document.getElementById('appConfirmModal') : null;
  if (modal) {
    modal.classList.remove('open');
  }
  if (typeof document !== 'undefined' && !document.querySelector('.modal-overlay.open')) {
    document.body.classList.remove('modal-open');
  }
  if (pendingConfirmResolve) {
    const fn = pendingConfirmResolve;
    pendingConfirmResolve = null;
    fn(Boolean(result));
  }
  if (lastFocusBeforeConfirm && lastFocusBeforeConfirm.isConnected && typeof lastFocusBeforeConfirm.focus === 'function') {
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
    padding = 10
  } = opts;
  return computePosition(triggerEl, popoverEl, {
    strategy: 'fixed',
    placement,
    middleware: [
      offset(offsetPx),
      flip({ padding }),
      shift({ padding })
    ]
  }).then(({ x, y }) => {
    popoverEl.style.position = 'fixed';
    popoverEl.style.left = `${Math.round(x)}px`;
    popoverEl.style.top = `${Math.round(y)}px`;
    popoverEl.style.right = 'auto';
    popoverEl.style.bottom = 'auto';
  }).catch(() => {});
}
