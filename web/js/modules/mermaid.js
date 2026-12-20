import { icon, SVG_ICONS } from './icons.js';
import { openMermaidLightbox } from './mermaid-lightbox.js';
import { el, mermaidStore, state } from './state.js';
import { copyTextToClipboard, escapeHtml, versionedAssetUrl } from './utils.js';

let mermaidEnginePromise = null;
function loadMermaidEngine() {
  if (!mermaidEnginePromise) {
    mermaidEnginePromise = import('./mermaid-engine.js');
  }
  return mermaidEnginePromise;
}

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
        useMaxWidth: true,
        curve: 'linear',
        htmlLabels: true,
        padding: 16,
        nodeSpacing: 45,
        rankSpacing: 45
      },
      sequence: { useMaxWidth: true },
      gantt: { useMaxWidth: true },
      class: { useMaxWidth: true },
      state: { useMaxWidth: true },
      er: { useMaxWidth: true },
      themeVariables: isDark ? {
        darkMode: true,
        fontFamily: 'var(--font-sans)',
        fontSize: '13px',
        background: 'transparent',
        primaryColor: '#212328',
        primaryBorderColor: '#6393f8',
        primaryTextColor: '#ecedf0',
        lineColor: '#8d93a0',
        textColor: '#ecedf0',
        mainBkg: '#212328',
        nodeBorder: '#3a3f4a',
        nodeTextColor: '#ecedf0',
        clusterBkg: '#141519',
        clusterBorder: '#2c3039',
        defaultLinkColor: '#8d93a0',
        titleColor: '#ecedf0',
        edgeLabelBackground: '#1a1b1f',
        actorBorder: '#3a3f4a',
        actorBkg: '#212328',
        actorTextColor: '#ecedf0',
        actorLineColor: '#6c727f',
        signalColor: '#c9cdd6',
        signalTextColor: '#ecedf0',
        labelBoxBkgColor: '#212328',
        labelBoxBorderColor: '#2c3039',
        labelTextColor: '#ecedf0',
        loopTextColor: '#ecedf0',
        noteBorderColor: '#8f6930',
        noteBkgColor: '#27231a',
        noteTextColor: '#f3d9a4'
      } : {
        darkMode: false,
        fontFamily: 'var(--font-sans)',
        fontSize: '13px',
        background: 'transparent',
        primaryColor: '#f4f5f7',
        primaryBorderColor: '#356ae6',
        primaryTextColor: '#18181b',
        lineColor: '#71717a',
        textColor: '#18181b',
        mainBkg: '#f4f5f7',
        nodeBorder: '#d4d4d8',
        nodeTextColor: '#18181b',
        clusterBkg: '#f9f9fb',
        clusterBorder: '#e4e4e7',
        defaultLinkColor: '#71717a',
        titleColor: '#18181b',
        edgeLabelBackground: '#ffffff',
        actorBorder: '#d4d4d8',
        actorBkg: '#f4f5f7',
        actorTextColor: '#18181b',
        actorLineColor: '#a1a1aa',
        signalColor: '#52525b',
        signalTextColor: '#18181b',
        labelBoxBkgColor: '#ffffff',
        labelBoxBorderColor: '#d4d4d8',
        labelTextColor: '#18181b',
        loopTextColor: '#18181b',
        noteBorderColor: '#ebd0a2',
        noteBkgColor: '#fcf8ef',
        noteTextColor: '#78501c'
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
  if (!window.mermaid || typeof window.mermaid.render !== 'function') return;
  initMermaid();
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

  // 后台非阻塞异步预加载 mermaid.js，确保滚动到图表时渲染引擎已就绪
  ensureMermaidLoaded().catch(() => {});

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

    const engine = await loadMermaidEngine();
    if (!wrapper.isConnected) return;

    // 解析当前流程图方向与智能拓扑选向
    const flowInfo = engine.getMermaidFlowchartInfo(rawCode);
    let targetDir = forcedDirection || wrapper.getAttribute('data-direction');

    if (!targetDir && flowInfo) {
      const isMobileScreen = window.innerWidth <= 768;
      targetDir = engine.detectBestFlowchartDirection(rawCode, isMobileScreen) || flowInfo.direction;
    }

    // 生成目标代码（如果需要方向转换）
    let codeToRender = rawCode;
    if (flowInfo && targetDir && targetDir !== flowInfo.direction) {
      codeToRender = engine.switchMermaidFlowchartDirection(rawCode, targetDir);
    }
    // 如果当前采用的是 TD，并且是无连线多卡片，追加隐形连线强制垂直瀑布流
    if (targetDir === 'TD' || targetDir === 'TB') {
      codeToRender = engine.ensureVerticalStackForIsolatedNodes(codeToRender);
    }
    // 关键优化：自动对长节点文本执行智能断行，从根源将巨型长条框缩至合身宽度
    codeToRender = engine.autoWrapLongMermaidLabels(codeToRender);

    const uniqueSvgId = `svg-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    let finalSvg = null;
    let isHealed = false;
    let renderError = null;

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
      const healedCode = engine.autoHealMermaidSyntax(codeToRender);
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

    if (!wrapper.isConnected) return;
    if (finalSvg) {
      const canToggleDirection = flowInfo !== null;
      const isVisuallyVert = engine.isFlowchartVisuallyVertical(rawCode, targetDir);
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

      // 全端统一自适应（桌面与手机均零横向拖拽）：窄图保持 1:1 自然尺寸，宽图按 viewBox 完整等比缩进容器；细节由点击全屏高清缩放查看
      if (chartSvgEl) {
        let vbW = 0;
        let vbH = 0;
        const vbAttr = chartSvgEl.getAttribute('viewBox');
        if (vbAttr) {
          const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
          if (parts.length === 4 && Number.isFinite(parts[2]) && parts[2] > 0) {
            vbW = parts[2];
            vbH = Number.isFinite(parts[3]) && parts[3] > 0 ? parts[3] : 0;
          }
        }
        if (vbW <= 0) {
          const attrW = parseFloat(chartSvgEl.getAttribute('width') || '');
          const attrH = parseFloat(chartSvgEl.getAttribute('height') || '');
          if (Number.isFinite(attrW) && attrW > 0 && Number.isFinite(attrH) && attrH > 0) {
            vbW = attrW;
            vbH = attrH;
            chartSvgEl.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
          }
        }
        chartSvgEl.removeAttribute('height');
        chartSvgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        chartSvgEl.style.minWidth = '0';
        if (vbW > 0) {
          chartSvgEl.setAttribute('width', String(Math.ceil(vbW)));
          chartSvgEl.style.width = `min(${Math.ceil(vbW)}px, 100%)`;
          chartSvgEl.style.maxWidth = '100%';
          chartSvgEl.style.height = 'auto';
          if (vbH > 0) {
            chartSvgEl.style.aspectRatio = `${vbW} / ${vbH}`;
          }
        } else {
          chartSvgEl.setAttribute('width', '100%');
          chartSvgEl.style.width = '100%';
          chartSvgEl.style.maxWidth = '100%';
          chartSvgEl.style.height = 'auto';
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

      // 绑定矢量 SVG 复制按钮（复用微触控防抖，确保移动端轻点即刻生效）
      const copySvgBtn = wrapper.querySelector('.mermaid-copy-svg-btn');
      if (copySvgBtn) {
        bindMermaidActionBtn(copySvgBtn, async () => {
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
