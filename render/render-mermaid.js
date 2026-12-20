// ==========================================================================
// 通用纯渲染壳 Mermaid 调度器（复用 DocLens 拓扑分析与自愈引擎，支持宿主 RPC 与降级）
// ==========================================================================

import { icon, SVG_ICONS } from '../web/js/modules/icons.js';
import {
  autoHealMermaidSyntax,
  autoWrapLongMermaidLabels,
  detectBestFlowchartDirection,
  ensureVerticalStackForIsolatedNodes,
  getMermaidFlowchartInfo,
  isFlowchartVisuallyVertical,
  switchMermaidFlowchartDirection
} from '../web/js/modules/mermaid-engine.js';
import { copyTextToClipboard, escapeHtml } from '../web/js/modules/utils.js';
import { openMermaidLightbox } from './render-lightbox.js';
import { callHostRpc, hasHostParent } from './render-protocol.js';

const mermaidStore = new Map();
const renderedSvgCache = new Map();
const MAX_SVG_CACHE_ENTRIES = 60;
let currentIsDark = false;
let mermaidObserver = null;
let renderQueue = [];
let activeRenders = 0;

function setSvgCache(key, svg) {
  if (renderedSvgCache.has(key)) renderedSvgCache.delete(key);
  renderedSvgCache.set(key, svg);
  if (renderedSvgCache.size >= MAX_SVG_CACHE_ENTRIES) {
    const oldestKey = renderedSvgCache.keys().next().value;
    if (oldestKey !== undefined) renderedSvgCache.delete(oldestKey);
  }
}

export function clearMermaidStore() {
  if (mermaidObserver) {
    mermaidObserver.disconnect();
    mermaidObserver = null;
  }
  renderQueue = [];
  mermaidStore.clear();
}

export function setMermaidCode(key, code) {
  mermaidStore.set(key, code);
}

function bindMermaidActionBtn(btn, onAction) {
  if (!btn) return;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let hasMoved = false;
  let lastTouchTime = 0;

  btn.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTime = Date.now();
      hasMoved = false;
    }
  }, { passive: true });

  btn.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1) {
      if (Math.hypot(e.touches[0].clientX - startX, e.touches[0].clientY - startY) > 10) {
        hasMoved = true;
      }
    }
  }, { passive: true });

  btn.addEventListener('touchend', (e) => {
    if (!hasMoved && (Date.now() - startTime) < 500) {
      e.preventDefault();
      e.stopPropagation();
      lastTouchTime = Date.now();
      onAction(e);
    }
  }, { passive: false });

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (Date.now() - lastTouchTime < 650) return;
    onAction(e);
  });
}

async function renderViaBackendOrLocal(code, isDark) {
  if (hasHostParent()) {
    const res = await callHostRpc('renderMermaid', { code, isDark });
    if (res && res.ok && res.svg) return { svg: res.svg };
    if (res && res.ok && res.dataUrl) {
      return { svg: `<img src="${escapeHtml(res.dataUrl)}" alt="Mermaid Diagram" style="max-width:100%;height:auto;" />` };
    }
    throw new Error((res && res.error) || 'Mermaid render failed');
  }
  if (typeof window !== 'undefined' && window.mermaid && typeof window.mermaid.render === 'function') {
    const uniqueSvgId = `svg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const res = await window.mermaid.render(uniqueSvgId, code);
    return { svg: res.svg };
  }
  throw new Error('No Mermaid renderer available');
}

export async function renderSingleMermaidChart(wrapper, forcedDirection = null, onLayoutChange = null) {
  if (!wrapper || !wrapper.isConnected) return;
  if (!forcedDirection && wrapper.getAttribute('data-rendered') === 'true') return;
  if (wrapper._isToggling) return;
  wrapper._isToggling = true;

  try {
    const chartKey = wrapper.getAttribute('data-chart-key');
    const rawCode = mermaidStore.get(chartKey);
    if (!rawCode) return;

    const flowInfo = getMermaidFlowchartInfo(rawCode);
    let targetDir = forcedDirection || wrapper.getAttribute('data-direction');
    if (!targetDir && flowInfo) {
      const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
      targetDir = detectBestFlowchartDirection(rawCode, isMobile) || flowInfo.direction;
    }

    let codeToRender = rawCode;
    if (flowInfo && targetDir && targetDir !== flowInfo.direction) {
      codeToRender = switchMermaidFlowchartDirection(rawCode, targetDir);
    }
    if (targetDir === 'TD' || targetDir === 'TB') {
      codeToRender = ensureVerticalStackForIsolatedNodes(codeToRender);
    }
    codeToRender = autoWrapLongMermaidLabels(codeToRender);

    let finalSvg = null;
    let isHealed = false;
    let renderError = null;
    const cacheKey = `${currentIsDark ? 'd' : 'l'}:${codeToRender}`;
    const cachedSvg = renderedSvgCache.get(cacheKey);

    if (cachedSvg) {
      finalSvg = cachedSvg;
    } else {
      try {
        const out = await renderViaBackendOrLocal(codeToRender, currentIsDark);
        finalSvg = out.svg;
        if (finalSvg) setSvgCache(cacheKey, finalSvg);
      } catch (primaryErr) {
        renderError = primaryErr;
        const healedCode = autoHealMermaidSyntax(codeToRender);
        if (healedCode && healedCode !== codeToRender) {
          try {
            const retryOut = await renderViaBackendOrLocal(healedCode, currentIsDark);
            finalSvg = retryOut.svg;
            isHealed = true;
            if (finalSvg) setSvgCache(cacheKey, finalSvg);
          } catch (retryErr) {
            renderError = retryErr;
          }
        }
      }
    }

    if (!wrapper.isConnected) return;
    if (finalSvg) {
      const canToggleDirection = flowInfo !== null;
      const isVert = isFlowchartVisuallyVertical(rawCode, targetDir);
      wrapper.innerHTML = `
        <div class="mermaid-toolbar">
          ${isHealed ? `<span class="mermaid-heal-badge" title="图表节点或连线包含非标字符，已自动宽容自愈渲染">${icon('sparkles', { size: 11, strokeWidth: 2.5 })}容错自愈</span>` : ''}
          ${canToggleDirection ? `
            <button type="button" class="mermaid-tool-btn mermaid-dir-toggle-btn"
              title="排版方向：${isVert ? '当前为纵向排布，点击切换为横排' : '当前为横排，点击切换为纵向排布'}"
              aria-label="切换流程图排版方向">
              ${icon(isVert ? 'arrow-left-right' : 'arrow-up-down', { size: 14, strokeWidth: 2.2 })}
            </button>
          ` : ''}
          <button type="button" class="mermaid-tool-btn mermaid-copy-svg-btn" title="复制矢量 SVG" aria-label="复制矢量 SVG">
            ${icon('copy', { size: 14 })}
          </button>
          <button type="button" class="mermaid-tool-btn mermaid-fullscreen-btn" title="全屏高清查看" aria-label="全屏高清查看">
            ${icon('maximize-2', { size: 14, strokeWidth: 2.2 })}
          </button>
        </div>
        <div class="mermaid-viewport">${finalSvg}</div>
      `;
      wrapper.setAttribute('data-rendered', 'true');
      if (targetDir) wrapper.setAttribute('data-direction', targetDir);

      const viewportEl = wrapper.querySelector('.mermaid-viewport');
      const chartSvgEl = viewportEl ? viewportEl.querySelector('svg') : null;
      if (chartSvgEl && typeof window !== 'undefined' && window.innerWidth <= 768) {
        const vbAttr = chartSvgEl.getAttribute('viewBox');
        if (vbAttr) {
          const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
          if (parts.length === 4 && parts[2] > 450) {
            chartSvgEl.style.minWidth = `${Math.min(parts[2], 600)}px`;
          }
        }
      }

      const dirBtn = wrapper.querySelector('.mermaid-dir-toggle-btn');
      if (dirBtn) {
        bindMermaidActionBtn(dirBtn, () => {
          if (wrapper._isToggling) return;
          dirBtn.classList.add('toggling');
          dirBtn.style.pointerEvents = 'none';
          const curDir = wrapper.getAttribute('data-direction') || targetDir;
          const nextDir = (curDir === 'TD' || curDir === 'TB') ? 'LR' : 'TD';
          renderSingleMermaidChart(wrapper, nextDir, onLayoutChange);
        });
      }

      const copySvgBtn = wrapper.querySelector('.mermaid-copy-svg-btn');
      if (copySvgBtn) {
        copySvgBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const curSvg = viewportEl ? viewportEl.querySelector('svg') : null;
          if (!curSvg) return;
          const ok = await copyTextToClipboard(curSvg.outerHTML);
          if (ok) {
            copySvgBtn.innerHTML = `${SVG_ICONS.check}`;
            setTimeout(() => {
              copySvgBtn.innerHTML = icon('copy', { size: 14 });
            }, 1800);
          }
        });
      }

      const fullscreenBtn = wrapper.querySelector('.mermaid-fullscreen-btn');
      if (fullscreenBtn) {
        bindMermaidActionBtn(fullscreenBtn, () => {
          const curSvg = viewportEl ? viewportEl.querySelector('svg') : null;
          if (curSvg) openMermaidLightbox(curSvg.outerHTML);
        });
      }

      viewportEl?.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        const sel = window.getSelection ? window.getSelection().toString().trim() : '';
        if (sel.length > 0) return;
        const curSvg = viewportEl.querySelector('svg');
        if (curSvg) openMermaidLightbox(curSvg.outerHTML);
      });
    } else {
      const errMsg = renderError ? (renderError.message || String(renderError)) : '未知解析错误';
      wrapper.innerHTML = `
        <div style="width:100%;font-size:12px;color:var(--text-secondary);background:var(--bg-surface-hover);padding:14px;border-radius:var(--radius-md);border:1px solid var(--border-default);">
          <div style="font-weight:600;margin-bottom:6px;color:#f59e0b;display:flex;align-items:center;gap:6px;">
            ${icon('alert-triangle', { size: 14 })}
            <span>架构图语法异常，已降级源码显示：</span>
          </div>
          <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;font-family:var(--font-mono);">${escapeHtml(errMsg.split('\n')[0])}</div>
          <pre style="margin:0;background:transparent;border:none;padding:0;font-size:11.5px;color:var(--text-muted);overflow-x:auto;">${escapeHtml(rawCode)}</pre>
        </div>
      `;
      wrapper.setAttribute('data-rendered', 'true');
    }
    if (typeof onLayoutChange === 'function') onLayoutChange();
  } finally {
    wrapper._isToggling = false;
    if (wrapper._needsThemeRerender && wrapper.isConnected) {
      wrapper._needsThemeRerender = false;
      wrapper.removeAttribute('data-rendered');
      renderSingleMermaidChart(wrapper, wrapper.getAttribute('data-direction'), onLayoutChange);
    }
  }
}

function pumpQueue(onLayoutChange) {
  while (activeRenders < 2 && renderQueue.length > 0) {
    const wrapper = renderQueue.shift();
    if (!wrapper || !wrapper.isConnected || wrapper.getAttribute('data-rendered') === 'true') {
      continue;
    }
    activeRenders += 1;
    renderSingleMermaidChart(wrapper, null, onLayoutChange).finally(() => {
      activeRenders -= 1;
      pumpQueue(onLayoutChange);
    });
  }
}

export function setupMermaidRendering(container, opts = {}) {
  const { scrollRoot = null, autoHeight = false, isDark = false, onLayoutChange = null } = opts;
  currentIsDark = Boolean(isDark);
  if (mermaidObserver) {
    mermaidObserver.disconnect();
    mermaidObserver = null;
  }
  renderQueue = [];
  if (!container) return;

  const wrappers = Array.from(container.querySelectorAll('.mermaid-wrapper[data-chart-key]'));
  if (wrappers.length === 0) return;

  if (autoHeight || typeof IntersectionObserver !== 'function') {
    renderQueue.push(...wrappers);
    pumpQueue(onLayoutChange);
    return;
  }

  mermaidObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const target = entry.target;
      mermaidObserver?.unobserve(target);
      renderQueue.push(target);
      pumpQueue(onLayoutChange);
    });
  }, { root: scrollRoot || null, rootMargin: '350px 0px' });

  wrappers.forEach((w) => mermaidObserver.observe(w));
}

export function rerenderMermaidForTheme(container, isDark, onLayoutChange = null) {
  const nextDark = Boolean(isDark);
  if (nextDark === currentIsDark) return;
  currentIsDark = nextDark;
  if (!container) return;

  container.querySelectorAll('.mermaid-wrapper[data-rendered="true"]').forEach((wrapper) => {
    if (wrapper._isToggling) {
      wrapper._needsThemeRerender = true;
    } else {
      wrapper.removeAttribute('data-rendered');
      renderQueue.push(wrapper);
    }
  });
  pumpQueue(onLayoutChange);
}
