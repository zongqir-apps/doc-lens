import { openModal } from './preferences.js';
import { el } from './state.js';

function getFabBounds(container) {
  const btnW = container.offsetWidth || 44;
  const btnH = container.offsetHeight || 44;
  const bar = typeof document !== 'undefined' ? document.getElementById('docAudioBar') : null;
  let bottomClearance = 20;
  if (bar && typeof getComputedStyle === 'function' && getComputedStyle(bar).display !== 'none') {
    const barH = bar.getBoundingClientRect().height || 0;
    if (barH > 0) bottomClearance = Math.round(barH + 22);
  }
  const hdr = typeof document !== 'undefined' ? document.querySelector('.header') : null;
  const hdrH = hdr ? (hdr.getBoundingClientRect().height || 56) : 56;
  const minX = 8;
  const maxX = Math.max(minX, window.innerWidth - btnW - 8);
  const minY = Math.max(56, Math.round(hdrH));
  const maxY = Math.max(minY, window.innerHeight - btnH - bottomClearance);
  return { btnW, btnH, minX, maxX, minY, maxY };
}

export function syncFabPosition() {
  if (!isFabDragging && el.fabContainer) {
    restoreFabPosition();
  }
}

let isFabDragging = false;
let fabJustDragged = false;
let fabJustLongPressed = false;
let fabLongPressHandler = null;
let fabOpenTocHandler = null;

export function registerFabLongPressHandler(fn) {
  fabLongPressHandler = typeof fn === 'function' ? fn : null;
}

export function registerFabOpenTocHandler(fn) {
  fabOpenTocHandler = typeof fn === 'function' ? fn : null;
}

export function initFabDragAndPosition() {
  if (el.fabTocBtn) {
    el.fabTocBtn.addEventListener('click', () => {
      if (fabJustDragged || fabJustLongPressed) return;
      if (typeof fabOpenTocHandler === 'function') {
        try { fabOpenTocHandler(); } catch (_) {}
      }
      openModal(el.mobileTocModal);
      requestAnimationFrame(() => {
        const activeLink = el.mobileTocList?.querySelector('.mobile-toc-link.active');
        if (activeLink && typeof activeLink.scrollIntoView === 'function') {
          activeLink.scrollIntoView({ block: 'center', behavior: 'instant' });
        }
      });
    });
  }
  // 手机端悬浮球微交互 (向下翻阅时半透明微缩小避让正文，静止或向上回滚时恢复)
  let lastScrollY = 0;
  el.contentArea.addEventListener('scroll', () => {
    const curY = el.contentArea.scrollTop;
    const isScrolledDown = curY > lastScrollY && curY > 120;
    if (el.fabContainer && !isFabDragging) {
      el.fabContainer.style.opacity = isScrolledDown ? '0.38' : '1';
      el.fabContainer.style.transform = isScrolledDown ? 'scale(0.88)' : 'scale(1)';
    }
    lastScrollY = curY;
  }, { passive: true });

  const container = el.fabContainer;
  if (!container) return;

  // 1. 恢复之前保存的位置或默认位置
  restoreFabPosition();

  // 2. 屏幕旋转或视口大小改变时自适应保持贴边与垂直比例
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(restoreFabPosition, 100);
  });

  // 3. 拖拽逻辑 (支持触控 Touch 与鼠标 Pointer)
  let startX = 0;
  let startY = 0;
  let initialLeft = 0;
  let initialTop = 0;
  let longPressTimer = null;

  const clearLongPress = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    isFabDragging = false;
    fabJustLongPressed = false;
    startX = e.clientX;
    startY = e.clientY;

    const rect = container.getBoundingClientRect();
    initialLeft = rect.left;
    initialTop = rect.top;

    container.classList.remove('is-snapping');
    clearLongPress();
    if (typeof fabLongPressHandler === 'function') {
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (isFabDragging) return;
        fabJustLongPressed = true;
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(12);
          }
        } catch (_) {}
        try {
          fabLongPressHandler();
        } catch (_) {}
        setTimeout(() => {
          fabJustLongPressed = false;
        }, 400);
      }, 420);
    }

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  const onPointerMove = (e) => {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const dist = Math.hypot(dx, dy);

    if (!isFabDragging) {
      if (dist > 6) {
        clearLongPress();
        if (fabJustLongPressed) return;
        isFabDragging = true;
        container.classList.add('is-dragging');
        container.classList.remove('is-snapping');
        container.style.opacity = '1';
        container.style.transform = 'scale(1.04)';
        try {
          if (e.pointerId !== undefined && container.setPointerCapture) {
            container.setPointerCapture(e.pointerId);
          }
        } catch (_) {}
      } else {
        return;
      }
    }

    if (e.cancelable) e.preventDefault();

    const { minX, maxX, minY, maxY } = getFabBounds(container);

    let newLeft = initialLeft + dx;
    let newTop = initialTop + dy;

    newLeft = Math.max(minX, Math.min(maxX, newLeft));
    newTop = Math.max(minY, Math.min(maxY, newTop));

    container.style.left = `${newLeft}px`;
    container.style.top = `${newTop}px`;
    container.style.right = 'auto';
    container.style.bottom = 'auto';
  };

  const onPointerUp = (e) => {
    clearLongPress();
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);

    try {
      if (e && e.pointerId !== undefined && container.releasePointerCapture) {
        container.releasePointerCapture(e.pointerId);
      }
    } catch (_) {}

    if (isFabDragging) {
      isFabDragging = false;
      container.classList.remove('is-dragging');
      container.classList.add('is-snapping');
      container.style.transform = 'scale(1)';

      snapToNearestEdgeAndSave();

      fabJustDragged = true;
      setTimeout(() => {
        fabJustDragged = false;
      }, 280);

      setTimeout(() => {
        container.classList.remove('is-snapping');
      }, 360);
    } else {
      container.classList.remove('is-dragging');
      container.style.transform = 'scale(1)';
    }
  };

  container.addEventListener('pointerdown', onPointerDown);

  // 捕获阶段拦截点击，严防拖拽松手或长按松手时意外触发弹窗
  container.addEventListener('click', (e) => {
    if (fabJustDragged || fabJustLongPressed) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);
}

function snapToNearestEdgeAndSave() {
  const container = el.fabContainer;
  if (!container) return;

  const rect = container.getBoundingClientRect();
  const { btnW, minY, maxY } = getFabBounds(container);
  const centerX = rect.left + btnW / 2;
  const isLeft = centerX < (window.innerWidth / 2);
  const side = isLeft ? 'left' : 'right';
  const marginX = 14;
  const clampedTop = Math.max(minY, Math.min(maxY, rect.top));

  if (side === 'left') {
    container.style.left = `${marginX}px`;
    container.style.right = 'auto';
  } else {
    container.style.left = `${Math.max(marginX, window.innerWidth - btnW - marginX)}px`;
    container.style.right = 'auto';
  }
  container.style.top = `${clampedTop}px`;
  container.style.bottom = 'auto';

  const verticalRatio = (clampedTop - minY) / Math.max(1, (maxY - minY));
  try {
    localStorage.setItem('doclens_fab_pos', JSON.stringify({
      side: side,
      ratio: Math.max(0, Math.min(1, verticalRatio))
    }));
  } catch (_) {}
}

function restoreFabPosition() {
  const container = el.fabContainer;
  if (!container) return;

  let side = 'right';
  let ratio = 0.85;

  try {
    const saved = localStorage.getItem('doclens_fab_pos');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.side === 'left' || parsed.side === 'right') side = parsed.side;
      if (typeof parsed.ratio === 'number' && !isNaN(parsed.ratio)) {
        ratio = Math.max(0, Math.min(1, parsed.ratio));
      }
    }
  } catch (_) {}

  const { btnW, minY, maxY } = getFabBounds(container);
  const marginX = 14;
  const targetTop = minY + ratio * (maxY - minY);

  if (side === 'left') {
    container.style.left = `${marginX}px`;
    container.style.right = 'auto';
  } else {
    container.style.left = `${Math.max(marginX, window.innerWidth - btnW - marginX)}px`;
    container.style.right = 'auto';
  }
  container.style.top = `${Math.max(minY, Math.min(maxY, targetTop))}px`;
  container.style.bottom = 'auto';
}
