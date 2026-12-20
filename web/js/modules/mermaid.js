import { icon, SVG_ICONS } from './icons.js';
import {
  autoHealMermaidSyntax,
  autoWrapLongMermaidLabels,
  detectBestFlowchartDirection,
  ensureVerticalStackForIsolatedNodes,
  getMermaidFlowchartInfo,
  isFlowchartVisuallyVertical,
  switchMermaidFlowchartDirection
} from './mermaid-engine.js';
import { openMermaidLightbox } from './mermaid-lightbox.js';
import { callPaseoRpc, isPaseoEmbed } from './paseo-bridge.js';
import { el, mermaidStore, state } from './state.js';
import { copyTextToClipboard, escapeHtml, versionedAssetUrl } from './utils.js';

let mermaidObserver = null;

export function initMermaid() {
  if (window.mermaid && typeof window.mermaid.initialize === 'function') {
    const isDark = state.theme === 'dark';
    window.mermaid.initialize({
      startOnLoad: false,
      theme: 'base',
      securityLevel: 'strict',
      fontFamily: 'var(--font-sans)',
      suppressErrorRendering: true,
      flowchart: {
        curve: 'linear',
        htmlLabels: true,
        padding: 16,
        nodeSpacing: 45,
        rankSpacing: 45
      },
      themeVariables: isDark ? {
        darkMode: true,
        fontFamily: 'var(--font-sans)',
        fontSize: '13px',
        background: 'transparent',
        primaryColor: '#1c1e24',
        primaryBorderColor: '#3b82f6',
        primaryTextColor: '#ededf0',
        lineColor: '#9ca3af',
        textColor: '#ededf0',
        mainBkg: '#18191e',
        nodeBorder: '#374151',
        nodeTextColor: '#ededf0',
        clusterBkg: '#121316',
        clusterBorder: '#27272a',
        defaultLinkColor: '#9ca3af',
        titleColor: '#ededf0',
        edgeLabelBackground: '#1a1c22',
        actorBorder: '#374151',
        actorBkg: '#18191e',
        actorTextColor: '#ededf0',
        actorLineColor: '#64748b',
        signalColor: '#cbd5e1',
        signalTextColor: '#ededf0',
        labelBoxBkgColor: '#18191e',
        labelBoxBorderColor: '#27272a',
        labelTextColor: '#ededf0',
        loopTextColor: '#ededf0',
        noteBorderColor: '#854d0e',
        noteBkgColor: '#2d2516',
        noteTextColor: '#fef08a'
      } : {
        darkMode: false,
        fontFamily: 'var(--font-sans)',
        fontSize: '13px',
        background: 'transparent',
        primaryColor: '#f8fafc',
        primaryBorderColor: '#3b82f6',
        primaryTextColor: '#0f172a',
        lineColor: '#64748b',
        textColor: '#0f172a',
        mainBkg: '#f8fafc',
        nodeBorder: '#cbd5e1',
        nodeTextColor: '#0f172a',
        clusterBkg: '#f8fafc',
        clusterBorder: '#e2e8f0',
        defaultLinkColor: '#64748b',
        titleColor: '#0f172a',
        edgeLabelBackground: '#ffffff',
        actorBorder: '#cbd5e1',
        actorBkg: '#f8fafc',
        actorTextColor: '#0f172a',
        actorLineColor: '#94a3b8',
        signalColor: '#475569',
        signalTextColor: '#0f172a',
        labelBoxBkgColor: '#ffffff',
        labelBoxBorderColor: '#cbd5e1',
        labelTextColor: '#0f172a',
        loopTextColor: '#0f172a',
        noteBorderColor: '#fde68a',
        noteBkgColor: '#fefce8',
        noteTextColor: '#854d0e'
      }
    });
  }
}

let mermaidLoadingPromise = null;

function ensureMermaidLoaded() {
  if (window.mermaid && typeof window.mermaid.render === 'function') return Promise.resolve(window.mermaid);
  if (mermaidLoadingPromise) return mermaidLoadingPromise;
  mermaidLoadingPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = versionedAssetUrl('/js/mermaid.min.js');
    script.async = true;
    script.onload = () => {
      if (!window.mermaid || typeof window.mermaid.render !== 'function') {
        mermaidLoadingPromise = null;
        reject(new Error('mermaid runtime missing render()'));
        return;
      }
      initMermaid();
      resolve(window.mermaid);
    };
    script.onerror = (err) => {
      mermaidLoadingPromise = null;
      reject(err);
    };
    document.head.appendChild(script);
  });
  return mermaidLoadingPromise;
}

export function rerenderMermaidForTheme() {
  if (!isPaseoEmbed() && (!window.mermaid || typeof window.mermaid.render !== 'function')) return;
  if (!isPaseoEmbed()) initMermaid();
  document.querySelectorAll('.mermaid-wrapper').forEach(wrapper => {
    if (wrapper._isToggling) {
      wrapper._needsThemeRerender = true;
      return;
    }
    if (wrapper.getAttribute('data-rendered') === 'true') {
      wrapper.removeAttribute('data-rendered');
      renderSingleMermaidChart(wrapper, wrapper.getAttribute('data-direction'));
    }
  });
}

export function setupLazyMermaidObserver() {
  if (mermaidObserver) {
    mermaidObserver.disconnect();
  }

  const wrappers = el.articleBody.querySelectorAll('.mermaid-wrapper[data-chart-key]');
  if (wrappers.length === 0) return;

  // 后台非阻塞异步预加载 mermaid.js，确保滚动到图表时渲染引擎已就绪（Paseo 嵌入态走服务端渲染，跳过 3.2MB 脚本）
  if (!isPaseoEmbed()) {
    ensureMermaidLoaded().catch(() => {});
  }

  mermaidObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const wrapper = entry.target;
        mermaidObserver.unobserve(wrapper);
        renderSingleMermaidChart(wrapper);
      }
    });
  }, { rootMargin: '300px 0px 300px 0px' });

  wrappers.forEach(w => mermaidObserver.observe(w));
}

// ==========================================================================
// 多端原子级操作按钮绑定引擎 (Universal Safe Touch & Click Binder)
// 彻底根治移动端微抖动导致 touchcancel 吞掉点击、滚动拦截、双击复位等顽疾
// ==========================================================================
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
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (Math.hypot(dx, dy) > 10) {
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
    if (Date.now() - lastTouchTime < 650) {
      return; // 过滤移动端 touchend 后合成的 click 幽灵事件
    }
    onAction(e);
  });
}

export async function renderSingleMermaidChart(wrapper, forcedDirection = null) {
  if (!forcedDirection && wrapper.getAttribute('data-rendered') === 'true') return;
  if (wrapper._isToggling) return;
  wrapper._isToggling = true;

  try {
    const chartKey = wrapper.getAttribute('data-chart-key');
    const rawCode = mermaidStore.get(chartKey);
    if (!rawCode) return;

    // 解析当前流程图方向与智能拓扑选向
    const flowInfo = getMermaidFlowchartInfo(rawCode);
    let targetDir = forcedDirection || wrapper.getAttribute('data-direction');

    if (!targetDir && flowInfo) {
      const isMobileScreen = window.innerWidth <= 768;
      targetDir = detectBestFlowchartDirection(rawCode, isMobileScreen) || flowInfo.direction;
    }

    // 生成目标代码（如果需要方向转换）
    let codeToRender = rawCode;
    if (flowInfo && targetDir && targetDir !== flowInfo.direction) {
      codeToRender = switchMermaidFlowchartDirection(rawCode, targetDir);
    }
    // 如果当前采用的是 TD，并且是无连线多卡片，追加隐形连线强制垂直瀑布流
    if (targetDir === 'TD' || targetDir === 'TB') {
      codeToRender = ensureVerticalStackForIsolatedNodes(codeToRender);
    }
    // 关键优化：自动对长节点文本执行智能断行，从根源将巨型长条框缩至合身宽度
    codeToRender = autoWrapLongMermaidLabels(codeToRender);

    const uniqueSvgId = `svg-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    let finalSvg = null;
    let isHealed = false;
    let renderError = null;

    if (isPaseoEmbed()) {
      try {
        const res = await callPaseoRpc('renderMermaid', {
          code: codeToRender,
          isDark: state.theme === 'dark'
        });
        if (!wrapper.isConnected) return;
        if (res && res.ok && res.svg) {
          finalSvg = res.svg;
        } else if (res && res.ok && res.dataUrl) {
          finalSvg = `<img src="${escapeHtml(res.dataUrl)}" alt="Mermaid Diagram" style="max-width:100%;height:auto;" />`;
        } else {
          renderError = new Error((res && res.error) || '服务端 Mermaid 渲染失败');
        }
      } catch (embedErr) {
        renderError = embedErr;
      }
    } else {
      try {
        await ensureMermaidLoaded();
        if (!wrapper.isConnected) return;
        await new Promise(r => setTimeout(r, 16));
        if (!wrapper.isConnected) return;
        // 阶段一：首选原样标准渲染（Fast Path，零额外开销）
        const res = await window.mermaid.render(uniqueSvgId, codeToRender);
        if (!wrapper.isConnected) return;
        finalSvg = res.svg;
      } catch (primaryErr) {
        renderError = primaryErr;
        // 清除 Mermaid 可能在 DOM 中残留的未捕获错误节点
        try {
          const strays = document.querySelectorAll(`[id*="${uniqueSvgId}"]`);
          strays.forEach(n => { if (n !== wrapper && !wrapper.contains(n)) n.remove(); });
        } catch (_) {}

        // 阶段二：宽容渲染自愈尝试（Self-Healing Recovery Path）
        const healedCode = autoHealMermaidSyntax(codeToRender);
        if (healedCode && healedCode !== codeToRender) {
          const retrySvgId = `svg-heal-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
          try {
            const retryRes = await window.mermaid.render(retrySvgId, healedCode);
            finalSvg = retryRes.svg;
            isHealed = true;
            console.info('Mermaid tolerant render recovered successfully from syntax errors.');
          } catch (retryErr) {
            renderError = retryErr;
            try {
              const strays = document.querySelectorAll(`[id*="${retrySvgId}"]`);
              strays.forEach(n => { if (n !== wrapper && !wrapper.contains(n)) n.remove(); });
            } catch (_) {}
            console.warn('Mermaid self-healing retry also failed:', retryErr);
          }
        } else {
          console.warn('Mermaid render error (cannot heal):', primaryErr);
        }
      }
    }

    if (!wrapper.isConnected) return;
    if (finalSvg) {
      const canToggleDirection = flowInfo !== null;
      const isVisuallyVert = isFlowchartVisuallyVertical(rawCode, targetDir);
      const chartTitle = wrapper.getAttribute('data-chart-title');
      const titleHtml = chartTitle ? `<div class="diagram-custom-title">${icon('layout-panel-left', { size: 15, style: 'color:var(--text-accent, #3b82f6);flex-shrink:0;' })}<span>${escapeHtml(chartTitle)}</span></div>` : '';

      wrapper.innerHTML = `
        ${titleHtml}
        <div class="mermaid-toolbar">
          ${isHealed ? `<span class="mermaid-heal-badge" title="图表节点或连线包含非标字符，系统已自动宽容自愈渲染">${icon('sparkles', { size: 11, strokeWidth: 2.5 })}容错自愈</span>` : ''}
          ${canToggleDirection ? `
            <button type="button" class="mermaid-tool-btn mermaid-dir-toggle-btn" 
              title="排版方向：${isVisuallyVert ? '当前为纵向排布，点击切换为横排' : '当前为横排，点击切换为纵向排布'}" 
              aria-label="切换流程图排版方向">
              ${icon(isVisuallyVert ? 'arrow-left-right' : 'arrow-up-down', { size: 14, strokeWidth: 2.2 })}
            </button>
          ` : ''}
          <button type="button" class="mermaid-tool-btn mermaid-copy-svg-btn" title="复制矢量 SVG (可直接无损粘贴进 Word/PPT 转换为形状)" aria-label="复制矢量 SVG">
            ${icon('copy', { size: 14 })}
          </button>
          <button type="button" class="mermaid-tool-btn mermaid-fullscreen-btn" title="全屏高清查看 (点击图表亦可放大)" aria-label="全屏高清查看">
            ${icon('maximize-2', { size: 14, strokeWidth: 2.2 })}
          </button>
        </div>
        <div class="mermaid-viewport">
          ${finalSvg}
        </div>
      `;
      wrapper.setAttribute('data-rendered', 'true');
      if (targetDir) {
        wrapper.setAttribute('data-direction', targetDir);
      }

      const viewportEl = wrapper.querySelector('.mermaid-viewport');
      const chartSvgEl = viewportEl ? viewportEl.querySelector('svg') : null;

      // 移动端字号防缩水保底：对于较宽的图（如时序图、复杂横向图），保底 min-width，避免强压成蚂蚁字
      if (chartSvgEl) {
        let vbW = 0;
        const vbAttr = chartSvgEl.getAttribute('viewBox');
        if (vbAttr) {
          const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
          if (parts.length === 4) vbW = parts[2];
        }
        if (window.innerWidth <= 768 && vbW > 450) {
          chartSvgEl.style.minWidth = Math.min(vbW, 600) + 'px';
        }
      }

      // 绑定方向切换按钮（微触控防滑防抖与原子级安全锁）
      const dirBtn = wrapper.querySelector('.mermaid-dir-toggle-btn');
      if (dirBtn) {
        bindMermaidActionBtn(dirBtn, () => {
          if (wrapper._isToggling) return;
          dirBtn.classList.add('toggling');
          dirBtn.style.pointerEvents = 'none';
          const currentDir = wrapper.getAttribute('data-direction') || targetDir;
          const nextDir = (currentDir === 'TD' || currentDir === 'TB') ? 'LR' : 'TD';
          renderSingleMermaidChart(wrapper, nextDir);
        });
      }

      // 绑定矢量 SVG 复制按钮
      const copySvgBtn = wrapper.querySelector('.mermaid-copy-svg-btn');
      if (copySvgBtn) {
        copySvgBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const curSvg = viewportEl ? viewportEl.querySelector('svg') : null;
          if (!curSvg) return;
          const ok = await copyTextToClipboard(curSvg.outerHTML);
          if (ok) {
            copySvgBtn.innerHTML = `${SVG_ICONS.check}`;
            copySvgBtn.title = '已复制矢量 SVG，可直接粘贴进 Word / PPT！';
            setTimeout(() => {
              copySvgBtn.innerHTML = icon('copy', { size: 14 });
              copySvgBtn.title = '复制矢量 SVG (可直接无损粘贴进 Word/PPT 转换为形状)';
            }, 2000);
          }
        });
      }

      // 绑定全屏按钮（微触控精准防抖）
      const fullscreenBtn = wrapper.querySelector('.mermaid-fullscreen-btn');
      if (fullscreenBtn) {
        bindMermaidActionBtn(fullscreenBtn, () => {
          const curSvg = viewportEl ? viewportEl.querySelector('svg') : null;
          if (curSvg) openMermaidLightbox(curSvg.outerHTML);
        });
      }

      // 绑定图表视口主体点击全屏查看（只绑定在 .mermaid-viewport 上，与工具栏物理隔离）
      if (viewportEl) {
        viewportEl.addEventListener('click', (e) => {
          if (e.target.closest('a')) return;
          const selection = window.getSelection();
          if (selection && selection.toString().trim().length > 0) return;
          const curSvg = viewportEl.querySelector('svg');
          if (curSvg) openMermaidLightbox(curSvg.outerHTML);
        });
      }
    } else {
      // 降级兜底显示
      const errMsg = renderError ? (renderError.message || String(renderError)) : '未知解析错误';
      wrapper.innerHTML = `
        <div style="width:100%;font-size:12px;color:var(--text-secondary);background:var(--bg-surface-hover);padding:14px;border-radius:var(--radius-md);border:1px solid var(--border-default);">
          <div style="font-weight:600;margin-bottom:6px;color:#f59e0b;display:flex;align-items:center;gap:6px;">
            ${icon('alert-triangle', { size: 14 })}
            <span>架构图存在严重语法错误，已降级源码显示：</span>
          </div>
          <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;font-family:var(--font-mono);">${escapeHtml(errMsg.split('\n')[0])}</div>
          <pre style="margin:0;background:transparent;border:none;padding:0;font-size:11.5px;color:var(--text-muted);overflow-x:auto;">${escapeHtml(rawCode)}</pre>
        </div>
      `;
      wrapper.setAttribute('data-rendered', 'true');
    }
  } finally {
    wrapper._isToggling = false;
    if (wrapper._needsThemeRerender && wrapper.isConnected) {
      wrapper._needsThemeRerender = false;
      wrapper.removeAttribute('data-rendered');
      renderSingleMermaidChart(wrapper, wrapper.getAttribute('data-direction'));
    }
  }
}
