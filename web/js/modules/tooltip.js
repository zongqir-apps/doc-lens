import { computePosition, flip, offset, shift } from './floating-ui.js';

let tooltipEl = null;
let tooltipTimer = null;
let activeTrigger = null;
let tooltipSeq = 0;

function getTooltipEl() {
  if (tooltipEl && tooltipEl.isConnected) return tooltipEl;
  if (typeof document === 'undefined' || !document.body) return null;
  const tip = document.createElement('div');
  tip.className = 'doclens-floating-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tip);
  tooltipEl = tip;
  return tip;
}

export function hideFloatingTooltip() {
  if (tooltipTimer) {
    clearTimeout(tooltipTimer);
    tooltipTimer = null;
  }
  tooltipSeq++;
  activeTrigger = null;
  if (tooltipEl) {
    tooltipEl.classList.remove('visible');
    tooltipEl.setAttribute('aria-hidden', 'true');
  }
}

function getFallbackPlacements(placement) {
  switch (placement) {
    case 'left':
      return ['top-end', 'bottom-end'];
    case 'right':
      return ['top-start', 'bottom-start'];
    case 'bottom':
      return ['top'];
    default:
      return ['bottom'];
  }
}

function isElementTruncated(trigger) {
  if (!trigger) return false;
  if (trigger.dataset?.tooltipAlways === '1') return true;
  const selector = trigger.dataset?.tooltipTarget || '';
  const target = selector ? (trigger.querySelector(selector) || trigger) : trigger;
  return (target.scrollWidth > target.clientWidth + 1) || (target.scrollHeight > target.clientHeight + 1);
}

async function showTooltipForTrigger(trigger) {
  const fullTitle = trigger?.dataset?.fullTitle || '';
  if (!fullTitle || !trigger.isConnected || !isElementTruncated(trigger)) {
    hideFloatingTooltip();
    return;
  }
  const tip = getTooltipEl();
  if (!tip) return;

  const seq = ++tooltipSeq;
  activeTrigger = trigger;
  tip.textContent = fullTitle;

  const placement = trigger.dataset.tooltipPlacement || 'top';
  const fallbackPlacements = getFallbackPlacements(placement);
  const { x, y } = await computePosition(trigger, tip, {
    strategy: 'fixed',
    placement,
    middleware: [offset(8), flip({ fallbackPlacements }), shift({ padding: 12 })]
  });

  if (seq !== tooltipSeq || !trigger.isConnected) return;
  tip.style.left = `${Math.round(x)}px`;
  tip.style.top = `${Math.round(y)}px`;
  tip.classList.add('visible');
  tip.setAttribute('aria-hidden', 'false');
}

export function initGlobalTooltips() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (document.documentElement.dataset.doclensTooltipsBound === '1') return;
  document.documentElement.dataset.doclensTooltipsBound = '1';

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const trigger = e.target?.closest?.('[data-full-title]');
    if (!trigger) return;
    if (trigger === activeTrigger) return;
    if (tooltipTimer) clearTimeout(tooltipTimer);
    const delay = tooltipEl?.classList.contains('visible') ? 0 : 240;
    tooltipTimer = setTimeout(() => {
      tooltipTimer = null;
      showTooltipForTrigger(trigger);
    }, delay);
  });

  document.addEventListener('pointerout', (e) => {
    const trigger = e.target?.closest?.('[data-full-title]');
    if (!trigger) return;
    if (e.relatedTarget && trigger.contains(e.relatedTarget)) return;
    hideFloatingTooltip();
  });

  document.addEventListener('focusin', (e) => {
    const trigger = e.target?.closest?.('[data-full-title]');
    if (trigger && trigger.matches?.(':focus-visible')) {
      showTooltipForTrigger(trigger);
    }
  });

  document.addEventListener('focusout', hideFloatingTooltip);
  document.addEventListener('pointerdown', hideFloatingTooltip);
  document.addEventListener('click', hideFloatingTooltip);
  document.addEventListener('scroll', hideFloatingTooltip, { capture: true, passive: true });
  window.addEventListener('blur', hideFloatingTooltip);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeTrigger) hideFloatingTooltip();
  });
}
