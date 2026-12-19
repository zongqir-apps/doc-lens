import { SVG_ICONS } from './icons.js';
import { openModal } from './preferences.js';
import { el, mermaidStore, state } from './state.js';
import { copyTextToClipboard, escapeHtml } from './utils.js';

let mermaidObserver = null;

export function initMermaid() {
  if (window.mermaid) {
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
  if (window.mermaid) return Promise.resolve(window.mermaid);
  if (mermaidLoadingPromise) return mermaidLoadingPromise;
  mermaidLoadingPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/js/mermaid.min.js';
    script.async = true;
    script.onload = () => {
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
// 全屏 Mermaid 架构图高清视窗 (自由缩放与平移拖拽控制器)
// ==========================================================================
const mermaidZoomState = {
  scale: 1,
  translateX: 0,
  translateY: 0,
  minScale: 0.15,
  maxScale: 6.0,
  svgWidth: 0,
  svgHeight: 0,
  isDragging: false,
  startX: 0,
  startY: 0,
  startTranslateX: 0,
  startTranslateY: 0
};

function applyMermaidTransform(smooth = false) {
  const canvas = document.getElementById('mermaidCanvas');
  const label = document.getElementById('mermaidZoomLabel');
  if (!canvas) return;

  if (smooth) {
    canvas.style.transition = 'transform 0.18s cubic-bezier(0.16, 1, 0.3, 1)';
  } else {
    canvas.style.transition = 'none';
  }

  canvas.style.transform = `translate3d(${mermaidZoomState.translateX}px, ${mermaidZoomState.translateY}px, 0) scale(${mermaidZoomState.scale})`;

  if (label) {
    label.textContent = `${Math.round(mermaidZoomState.scale * 100)}%`;
  }
}

function fitMermaidDiagram(isInitial = false) {
  const viewport = document.getElementById('mermaidViewport');
  if (!viewport || !mermaidZoomState.svgWidth || !mermaidZoomState.svgHeight) return;

  const vW = viewport.clientWidth;
  const vH = viewport.clientHeight;
  if (vW <= 0 || vH <= 0) return;

  const padding = 36;
  const availableW = Math.max(vW - padding * 2, 100);
  const availableH = Math.max(vH - padding * 2, 100);

  const scaleW = availableW / mermaidZoomState.svgWidth;
  const scaleH = availableH / mermaidZoomState.svgHeight;
  let targetScale = Math.min(scaleW, scaleH);

  if (isInitial) {
    // 彻底解决全屏后图表依然很小的问题：
    // 如果图表内容较为精炼，将其放大至舒适易读的黄金视觉尺寸 (1.2x ~ 2.0x)，绝不让全屏显得空旷冷清！
    if (targetScale < 1.0) {
      targetScale = Math.max(targetScale, 0.4);
    } else {
      targetScale = Math.min(targetScale * 1.25, 2.0);
    }
  }

  mermaidZoomState.scale = Math.max(mermaidZoomState.minScale, Math.min(mermaidZoomState.maxScale, targetScale));
  mermaidZoomState.translateX = (vW - mermaidZoomState.svgWidth * mermaidZoomState.scale) / 2;
  mermaidZoomState.translateY = (vH - mermaidZoomState.svgHeight * mermaidZoomState.scale) / 2;

  applyMermaidTransform(true);
}

function zoomMermaid(factor, clientX = null, clientY = null) {
  const viewport = document.getElementById('mermaidViewport');
  if (!viewport) return;

  const rect = viewport.getBoundingClientRect();
  const originX = clientX !== null ? clientX - rect.left : rect.width / 2;
  const originY = clientY !== null ? clientY - rect.top : rect.height / 2;

  const oldScale = mermaidZoomState.scale;
  const newScale = Math.max(mermaidZoomState.minScale, Math.min(mermaidZoomState.maxScale, oldScale * factor));
  if (newScale === oldScale) return;

  const ratio = newScale / oldScale;
  mermaidZoomState.translateX = originX - (originX - mermaidZoomState.translateX) * ratio;
  mermaidZoomState.translateY = originY - (originY - mermaidZoomState.translateY) * ratio;
  mermaidZoomState.scale = newScale;

  applyMermaidTransform(clientX === null);
}

function openMermaidLightbox(rawSvgString) {
  const modal = document.getElementById('mermaidModal');
  const canvas = document.getElementById('mermaidCanvas');
  const viewport = document.getElementById('mermaidViewport');
  if (!modal || !canvas || !viewport) return;

  canvas.innerHTML = rawSvgString;
  const svg = canvas.querySelector('svg');
  if (!svg) return;

  // 解析并提取真实无损尺寸
  let vbW = 600, vbH = 400;
  const vbAttr = svg.getAttribute('viewBox');
  if (vbAttr) {
    const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      vbW = parts[2];
      vbH = parts[3];
    }
  } else {
    const b = svg.getBoundingClientRect();
    vbW = b.width || 600;
    vbH = b.height || 400;
  }

  mermaidZoomState.svgWidth = vbW;
  mermaidZoomState.svgHeight = vbH;

  // 移除限制宽度的内联样式，使 SVG 能够按真实高分屏无损矢量放大
  svg.style.maxWidth = 'none';
  svg.style.maxHeight = 'none';
  svg.style.width = `${vbW}px`;
  svg.style.height = `${vbH}px`;
  svg.setAttribute('width', vbW);
  svg.setAttribute('height', vbH);

  openModal(modal);

  // 待浮层打开展开后，计算并应用最佳可视缩放与居中
  setTimeout(() => {
    fitMermaidDiagram(true);
  }, 60);
}

export function initMermaidLightboxEvents() {
  const viewport = document.getElementById('mermaidViewport');
  const zoomInBtn = document.getElementById('mermaidZoomInBtn');
  const zoomOutBtn = document.getElementById('mermaidZoomOutBtn');
  const fitBtn = document.getElementById('mermaidFitBtn');
  const zoomLabel = document.getElementById('mermaidZoomLabel');

  if (zoomInBtn) {
    zoomInBtn.addEventListener('click', () => zoomMermaid(1.25));
  }
  if (zoomOutBtn) {
    zoomOutBtn.addEventListener('click', () => zoomMermaid(0.8));
  }
  if (fitBtn) {
    fitBtn.addEventListener('click', () => fitMermaidDiagram(false));
  }
  if (zoomLabel) {
    zoomLabel.addEventListener('click', () => {
      zoomMermaid(1.0 / mermaidZoomState.scale);
    });
  }

  if (!viewport) return;

  // 鼠标滚轮缩放
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    zoomMermaid(factor, e.clientX, e.clientY);
  }, { passive: false });

  // 鼠标拖拽平移
  viewport.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    mermaidZoomState.isDragging = true;
    mermaidZoomState.startX = e.clientX;
    mermaidZoomState.startY = e.clientY;
    mermaidZoomState.startTranslateX = mermaidZoomState.translateX;
    mermaidZoomState.startTranslateY = mermaidZoomState.translateY;
    viewport.classList.add('grabbing');
  });

  window.addEventListener('mousemove', (e) => {
    if (!mermaidZoomState.isDragging) return;
    mermaidZoomState.translateX = mermaidZoomState.startTranslateX + (e.clientX - mermaidZoomState.startX);
    mermaidZoomState.translateY = mermaidZoomState.startTranslateY + (e.clientY - mermaidZoomState.startY);
    applyMermaidTransform(false);
  });

  window.addEventListener('mouseup', () => {
    if (mermaidZoomState.isDragging) {
      mermaidZoomState.isDragging = false;
      viewport.classList.remove('grabbing');
    }
  });

  // 双击居中适配
  viewport.addEventListener('dblclick', (e) => {
    if (e.target.closest('.btn')) return;
    fitMermaidDiagram(false);
  });

  // 触控单指平移与双指捏合缩放
  let touchStartDist = 0;
  viewport.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      mermaidZoomState.isDragging = true;
      mermaidZoomState.startX = e.touches[0].clientX;
      mermaidZoomState.startY = e.touches[0].clientY;
      mermaidZoomState.startTranslateX = mermaidZoomState.translateX;
      mermaidZoomState.startTranslateY = mermaidZoomState.translateY;
    } else if (e.touches.length === 2) {
      mermaidZoomState.isDragging = false;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      touchStartDist = Math.hypot(dx, dy);
    }
  }, { passive: true });

  viewport.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1 && mermaidZoomState.isDragging) {
      mermaidZoomState.translateX = mermaidZoomState.startTranslateX + (e.touches[0].clientX - mermaidZoomState.startX);
      mermaidZoomState.translateY = mermaidZoomState.startTranslateY + (e.touches[0].clientY - mermaidZoomState.startY);
      applyMermaidTransform(false);
    } else if (e.touches.length === 2 && touchStartDist > 0) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const currentDist = Math.hypot(dx, dy);
      const factor = currentDist / touchStartDist;
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      zoomMermaid(factor, midX, midY);
      touchStartDist = currentDist;
    }
  }, { passive: true });

  viewport.addEventListener('touchend', (e) => {
    if (e.touches.length === 0) {
      mermaidZoomState.isDragging = false;
      touchStartDist = 0;
    }
  });

  window.addEventListener('resize', () => {
    const modal = document.getElementById('mermaidModal');
    if (modal && modal.classList.contains('open')) {
      fitMermaidDiagram(false);
    }
  });
}

// ==========================================================================
// Mermaid 宽容渲染与语法自愈器 (Fault-Tolerant & Self-Healing Pipeline)
// 解决 LLM 或手写图表中节点/subgraph 未加引号包含冒号/括号/特殊字符导致语法崩溃等常见痛点
// ==========================================================================
function healSubgraphLine(line) {
  const match = line.match(/^(\s*subgraph)([\s:].*)$/i);
  if (!match) return line;

  const indent = line.match(/^\s*/)[0];
  let rest = match[2];

  // 清除 subgraph 后面误写的半角/全角冒号与前导空格，如 "subgraph: 架构" -> " 架构"
  rest = rest.replace(/^[\s:：]+/, ' ').trim();
  if (!rest) return line;

  // 1. 如果已经用双引号或单引号完整包裹，如 subgraph "..."
  if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) {
    return `${indent}subgraph ${rest}`;
  }

  // 2. 检查是否为带 ID 和方括号的形式: subgraph id [title] 或 subgraph id[title]
  const idBracketMatch = rest.match(/^([a-zA-Z0-9_-]+)\s*\[([\s\S]*)\]$/);
  if (idBracketMatch) {
    const id = idBracketMatch[1];
    let title = idBracketMatch[2].trim();
    if ((title.startsWith('"') && title.endsWith('"')) || (title.startsWith("'") && title.endsWith("'"))) {
      return `${indent}subgraph ${id} [${title}]`;
    }
    const safeTitle = title.replace(/"/g, '#quot;');
    return `${indent}subgraph ${id} ["${safeTitle}"]`;
  }

  // 3. 检查是否为单一纯英文数字下划线 ID，如 subgraph cluster1
  if (/^[a-zA-Z0-9_-]+$/.test(rest)) {
    return `${indent}subgraph ${rest}`;
  }

  // 4. 其他情况（包括直接写中文标题、含冒号、空格、括号、特殊字符等）：
  // 清除末尾冗余的冒号
  rest = rest.replace(/[:：\s]+$/, '');
  const safeTitle = rest.replace(/"/g, '#quot;');
  return `${indent}subgraph "${safeTitle}"`;
}

function healMermaidLineOnePass(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('%%')) return line;

  // 0. subgraph 语句特殊容错治理（避免包含冒号、括号、特殊字符时导致 Jison 词法报错）
  if (/^\s*subgraph\b/i.test(line)) {
    return healSubgraphLine(line);
  }

  // 复合与单括号形状定义（按开启符长度降序，先匹配复合再匹配单字符）
  const shapes = [
    { open: '([', close: '])' },
    { open: '[(', close: ')]' },
    { open: '[[', close: ']]' },
    { open: '((', close: '))' },
    { open: '{{', close: '}}' },
    { open: '[/', close: '/]' },
    { open: '[\\', close: '\\]' },
    { open: '[/', close: '\\]' },
    { open: '[\\', close: '/]' },
    { open: '[', close: ']' },
    { open: '{', close: '}' },
    { open: '(', close: ')' },
  ];

  let i = 0;
  let out = '';

  while (i < line.length) {
    // 1. 连线标签 |...| 容错包裹
    if (line[i] === '|') {
      const nextPipe = line.indexOf('|', i + 1);
      if (nextPipe > i + 1) {
        const label = line.substring(i + 1, nextPipe);
        const trimmedLabel = label.trim();
        if ((trimmedLabel.startsWith('"') && trimmedLabel.endsWith('"')) ||
            (trimmedLabel.startsWith("'") && trimmedLabel.endsWith("'"))) {
          out += line.substring(i, nextPipe + 1);
        } else if (/[()[\]{}<>,:*&~#]/.test(label)) {
          const safe = label.replace(/"/g, '#quot;');
          out += `|"${safe}"|`;
        } else {
          out += line.substring(i, nextPipe + 1);
        }
        i = nextPipe + 1;
        continue;
      }
    }

    // 2. 已存在的双引号字符串，原样保留跳过
    if (line[i] === '"') {
      let quoteEnd = i + 1;
      while (quoteEnd < line.length) {
        if (line[quoteEnd] === '\\') {
          quoteEnd += 2;
        } else if (line[quoteEnd] === '"') {
          quoteEnd++;
          break;
        } else {
          quoteEnd++;
        }
      }
      out += line.substring(i, quoteEnd);
      i = quoteEnd;
      continue;
    }

    // 3. 匹配节点形状
    let matchedShape = null;
    for (const shape of shapes) {
      if (line.startsWith(shape.open, i)) {
        if (shape.open === '(') {
          // 圆括号必须前面有非空白字符（如节点ID），避免与连线或普通数学式混淆
          if (i > 0 && /\s/.test(line[i - 1])) {
            continue;
          }
        }
        matchedShape = shape;
        break;
      }
    }

    if (matchedShape) {
      const openLen = matchedShape.open.length;
      const closeStr = matchedShape.close;
      const openStr = matchedShape.open;
      let j = i + openLen;
      let closeIndex = -1;
      let inQuote = false;
      let depth = 0;

      while (j < line.length) {
        if (line[j] === '"') {
          inQuote = !inQuote;
        } else if (!inQuote) {
          if (line.startsWith(openStr, j)) {
            depth++;
            j += openLen - 1;
          } else if (line.startsWith(closeStr, j)) {
            if (depth > 0) {
              depth--;
              j += closeStr.length - 1;
            } else {
              closeIndex = j;
              break;
            }
          }
        }
        j++;
      }

      if (closeIndex !== -1) {
        const rawContent = line.substring(i + openLen, closeIndex);
        const trimmedContent = rawContent.trim();
        let newContent = rawContent;

        // 若未包裹双引号，且含有破坏 Mermaid 词法解析的敏感符号（如括号、冒号、星号、斜杠、尖括号等）
        if (!trimmedContent.startsWith('"') || !trimmedContent.endsWith('"')) {
          if (/[()[\]{}<>:*&~#/]/.test(rawContent)) {
            const safe = rawContent.replace(/"/g, '#quot;');
            newContent = `"${safe}"`;
          }
        }

        out += matchedShape.open + newContent + matchedShape.close;
        i = closeIndex + closeStr.length;
        continue;
      }
    }

    out += line[i];
    i++;
  }

  return out;
}

export function autoHealMermaidSyntax(code) {
  if (!code || typeof code !== 'string') return code;
  let healed = code;

  // 1. 去除首尾代码块围栏
  healed = healed.replace(/^```(?:mermaid)?\r?\n?/i, '').replace(/\r?\n?```$/i, '').trim();

  // 2. 连线纠错（中文长破折号或全角减号连线转为半角连线）
  healed = healed.replace(/[\u2014\u2015\u2500\uFF0D]{2,}>/g, '-->');
  healed = healed.replace(/[\u2014\u2015\u2500\uFF0D]{2,}/g, '---');

  const lines = healed.split('\n');
  const healedLines = lines.map(healMermaidLineOnePass);
  healed = healedLines.join('\n');

  // 3. 补全缺失的图表类型声明（例如直接以 A --> B 起手）
  const firstNonEmpty = healedLines.map(l => l.trim()).find(l => l && !l.startsWith('%%'));
  if (firstNonEmpty) {
    const knownDiagramTypes = [
      'flowchart', 'graph', 'sequencediagram', 'classdiagram', 'statediagram',
      'statediagram-v2', 'erdiagram', 'journey', 'gantt', 'pie', 'gitgraph',
      'mindmap', 'quadrantchart', 'requirementdiagram', 'c4context', 'c4container',
      'c4component', 'c4dynamic', 'c4deployment', 'timeline', 'zenuml', 'sankey-beta', 'block-beta'
    ];
    const firstWord = firstNonEmpty.split(/[\s\n(]/)[0].toLowerCase();
    if (!knownDiagramTypes.includes(firstWord)) {
      if (healed.includes('-->') || healed.includes('---')) {
        healed = 'flowchart TD\n' + healed;
      }
    }
  }

  // 4. 补全缺失的 subgraph 闭合关键字 end
  const subgraphCount = (healed.match(/^\s*subgraph\b/gmi) || []).length;
  const endCount = (healed.match(/^\s*end\b/gmi) || []).length;
  if (subgraphCount > endCount) {
    const diff = subgraphCount - endCount;
    healed = healed + '\n' + Array(diff).fill('end').join('\n');
  }

  return healed;
}

// ==========================================================================
// Mermaid 智能布局方向检测与自适应重排引擎 (LR ⇄ TD)
// 核心解决：3个及以上并排节点横向太长导致字号严重缩水成蚂蚁字的问题
// ==========================================================================
function getMermaidFlowchartInfo(code) {
  if (!code || typeof code !== 'string') return null;
  const match = code.match(/^\s*(graph|flowchart)\s+([A-Za-z]+)\b/im);
  if (!match) return null;
  const dir = match[2].toUpperCase();
  return {
    type: match[1],
    direction: dir, // 'LR', 'RL', 'TD', 'TB', 'BT'
    isLR: dir === 'LR' || dir === 'RL',
    isTD: dir === 'TD' || dir === 'TB'
  };
}

function switchMermaidFlowchartDirection(code, targetDir) {
  if (!code || typeof code !== 'string') return code;
  let res = code.replace(/^(\s*(?:graph|flowchart)\s+)[A-Za-z]+\b/im, `$1${targetDir}`);
  res = res.replace(/^(\s*direction\s+)[A-Za-z]+\b/gim, `$1${targetDir}`);
  return res;
}

// ==========================================================================
// Mermaid 节点长文本智能软折行算法 (Auto Soft Wrap)
// 彻底解决节点包含长单句导致矩形框被撑成 800px 宽巨型带状、在手机上缩成蚂蚁字的问题
// ==========================================================================
function autoWrapLongMermaidLabels(code) {
  if (!code || typeof code !== 'string') return code;

  function wrapText(text, maxLen = 16) {
    if (!text || text.length <= maxLen || text.includes('<br') || text.includes('\n')) {
      return text;
    }
    
    // 1. 优先按冒号（标题: 描述）断开首行
    const colonMatch = text.match(/^([^:：]{2,10}[:：])\s*(.+)$/);
    if (colonMatch) {
      const title = colonMatch[1];
      const rest = colonMatch[2];
      return title + '<br/>' + wrapText(rest, maxLen);
    }

    // 2. 标点符号优先软断行（中文逗号、分号、顿号、空格等）
    const breakPuncts = new Set(['，', ',', '；', ';', '、', ' ', '。', '！', '!']);
    const lines = [];
    let cur = '';
    for (let i = 0; i < text.length; i++) {
      cur += text[i];
      if (cur.length >= maxLen && breakPuncts.has(text[i])) {
        lines.push(cur.trim());
        cur = '';
      } else if (cur.length >= maxLen + 6) {
        lines.push(cur.trim());
        cur = '';
      }
    }
    if (cur.trim()) lines.push(cur.trim());
    return lines.join('<br/>');
  }

  let result = code;

  // 1. 匹配带双引号的各类节点内容: ["..."], ("..."), {"..."}, (["..."]), [\"...\"]
  result = result.replace(/(\[\"|\(\"|\{\")([^\"\r\n]+)(\"\]|\"\)|\"\})/g, (match, open, content, close) => {
    return open + wrapText(content, 16) + close;
  });

  // 2. 匹配不带引号的长节点内容（且长度大于 18 个字符）
  result = result.replace(/(\[|\()([^\r\n\[\]\(\)\{\}\"]{20,})(\]|\))/g, (match, open, content, close) => {
    const trimmed = content.trim();
    if (trimmed.startsWith('subgraph') || trimmed.startsWith('class') || trimmed.startsWith('style') || trimmed.startsWith('click')) {
      return match;
    }
    return open + wrapText(content, 16) + close;
  });

  // 3. 匹配时序图 Note 文本: Note over X: ...
  result = result.replace(/(\bNote\s+(?:over|left\s+of|right\s+of)\s+[^:\n]+:\s*)([^\r\n]{22,})/gi, (match, prefix, content) => {
    return prefix + wrapText(content, 18);
  });

  return result;
}

// ==========================================================================
// 对无连线独立卡片组（如三大历史统治实验）追加隐形连线，确保在 TD 模式下垂直堆叠
// ==========================================================================
function ensureVerticalStackForIsolatedNodes(code) {
  const lines = code.split('\n');
  const edgeRegex = /-->|---|==>|-\.->|-\.-x|--o|--x/;
  
  let hasEdges = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('%%')) continue;
    if (edgeRegex.test(trimmed)) {
      hasEdges = true;
      break;
    }
  }

  if (!hasEdges) {
    const nodeDefRegex = /^\s*([a-zA-Z0-9_\u4e00-\u9fa5]+)\s*(?:\[[^\]]*\]|\([^\)]*\)|\{[^\}]*\})/g;
    const nodeIds = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('%%') || trimmed.startsWith('subgraph') || trimmed.startsWith('end') || trimmed.startsWith('class') || trimmed.startsWith('style')) continue;
      let m;
      while ((m = nodeDefRegex.exec(trimmed)) !== null) {
        if (!['subgraph', 'end', 'graph', 'flowchart'].includes(m[1].toLowerCase())) {
          nodeIds.push(m[1]);
        }
      }
    }

    if (nodeIds.length >= 2) {
      // 使用全版本 Mermaid 绝对兼容的标准透明隐形连线，强制分层纵向排布，零解析报错
      const invisibleChain = nodeIds.join(' --- ');
      const invisibleStyle = 'linkStyle default stroke:transparent,stroke-width:0px;';
      if (code.includes('end')) {
        const lastEndIdx = code.lastIndexOf('end');
        return code.slice(0, lastEndIdx) + `        ${invisibleChain}\n        ${invisibleStyle}\n    ` + code.slice(lastEndIdx);
      } else {
        return code + `\n${invisibleChain}\n${invisibleStyle}\n`;
      }
    }
  }

  return code;
}

// ==========================================================================
// Mermaid 深度拓扑解构器 (Full Topology Analyzer)
// 精确计算分支度（入度/出度）、最长链条深度、独立平行对比对、独立卡片群等结构特征
// ==========================================================================
export function analyzeMermaidTopology(code) {
  if (!code || typeof code !== 'string') return null;
  const lines = code.split('\n');
  const edges = [];
  const arrowRegex = /(-->|---|==>|-\.->|-\.-x|--o|--x|-[^-]+-)/;
  const nodeDefRegex = /^\s*([a-zA-Z0-9_\u4e00-\u9fa5]+)\s*(?:\[[^\]]*\]|\([^\)]*\)|\{[^\}]*\})/g;
  const declaredNodes = new Set();

  for (const rawLine of lines) {
    const l = rawLine.trim();
    if (!l || l.startsWith('%%') || l.startsWith('class') || l.startsWith('style')) continue;
    
    let nm;
    while ((nm = nodeDefRegex.exec(l)) !== null) {
      if (!['subgraph', 'end', 'graph', 'flowchart', 'direction'].includes(nm[1].toLowerCase())) {
        declaredNodes.add(nm[1]);
      }
    }

    if (l.startsWith('subgraph') || l.startsWith('end')) continue;

    const parts = l.split(arrowRegex);
    if (parts.length >= 3) {
      const leftPart = parts[0];
      const rightPart = parts.slice(2).join('');
      
      // 兼容 A & B & C & D & E --> F 等多节点语法
      const leftNodes = leftPart.split('&').map(s => {
        const m = s.trim().match(/^([a-zA-Z0-9_\u4e00-\u9fa5]+)/);
        return m ? m[1] : null;
      }).filter(Boolean);

      const cleanRight = rightPart.replace(/\|[^\|]*\|/g, '').trim();
      const rightNodes = cleanRight.split('&').map(s => {
        const m = s.trim().match(/^([a-zA-Z0-9_\u4e00-\u9fa5]+)/);
        return m ? m[1] : null;
      }).filter(Boolean);

      for (const u of leftNodes) {
        for (const v of rightNodes) {
          edges.push([u, v]);
          declaredNodes.add(u);
          declaredNodes.add(v);
        }
      }
    }
  }

  const outDegree = {};
  const inDegree = {};
  const graph = {};
  for (const [u, v] of edges) {
    outDegree[u] = (outDegree[u] || 0) + 1;
    inDegree[v] = (inDegree[v] || 0) + 1;
    if (!graph[u]) graph[u] = [];
    graph[u].push(v);
  }

  const maxOut = Math.max(...Object.values(outDegree), 0);
  const maxIn = Math.max(...Object.values(inDegree), 0);

  let maxChain = 1;
  function dfs(n, visited, depth) {
    if (depth > maxChain) maxChain = depth;
    if (maxChain >= 5) return;
    for (const nxt of (graph[n] || [])) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        dfs(nxt, visited, depth + 1);
        visited.delete(nxt);
      }
    }
  }
  for (const s of Object.keys(graph)) {
    dfs(s, new Set([s]), 1);
  }

  const isBranching = maxOut >= 2 || maxIn >= 2;
  const isParallelPairs = edges.length >= 2 && maxOut <= 1 && maxIn <= 1 && maxChain <= 2;
  const isIsolatedCards = edges.length === 0 && declaredNodes.size >= 2;

  return {
    edgesCount: edges.length,
    nodeCount: declaredNodes.size,
    maxOut,
    maxIn,
    maxChain,
    isBranching,
    isParallelPairs,
    isIsolatedCards
  };
}

// ==========================================================================
// Mermaid 移动端拓扑智能选向引擎 (Smart Auto Orientation)
// 核心逻辑：
// 1. 多分支结构 (1对多或多对1，例如商鞅篇图1五术归一、图3现代断裂四分支)：
//    - 在 TD 下分支节点会横排成多列 (1300px+ 极度挤压)；在 LR 下垂直堆叠排布，完美贴合手机竖屏！
// 2. 独立多组平行映射对比 (例如商鞅篇图4：S1->N1, S2->N2, S3->N3)：
//    - 在 TD 下平铺为多列横排挤扁；在 LR 下每组对立一行从上至下垂直堆叠，极度舒适！
// 3. 连续长链条结构 (A --> B --> C --> D)：
//    - 在 TD 下从上到下垂直瀑布流排列！
// ==========================================================================
function detectBestFlowchartDirection(code, isMobile = false) {
  const info = getMermaidFlowchartInfo(code);
  if (!info) return null;
  if (!info.isLR && !info.isTD) return info.direction;

  const topo = analyzeMermaidTopology(code);
  if (!topo) return info.direction;

  if (topo.isIsolatedCards) {
    return isMobile ? 'TD' : info.direction;
  }

  if (topo.isBranching) {
    return isMobile ? 'LR' : (topo.maxOut >= 4 || topo.maxIn >= 4 ? 'LR' : info.direction);
  }

  if (topo.isParallelPairs) {
    return isMobile ? 'LR' : info.direction;
  }

  if (topo.maxChain >= 3) {
    return isMobile ? 'TD' : info.direction;
  }

  return info.direction;
}

// ==========================================================================
// 人类真实视觉感知方向判断 (Human-Perceived Layout Orientation)
// 解决 Mermaid 底层 LR/TD 概念与人类直觉反转的认知矛盾：
// - 分支/平行对拓扑：LR 时分支纵向堆叠，人类视觉感知为「竖排」；TD 时展开多列，感知为「横排」
// - 链条/卡片拓扑：TD 时从上到下流水，感知为「竖排」；LR 时向右拉长，感知为「横排」
// ==========================================================================
function isFlowchartVisuallyVertical(code, currentDir) {
  const topo = analyzeMermaidTopology(code);
  const isTD = currentDir === 'TD' || currentDir === 'TB';
  if (!topo) return isTD;

  if (topo.isBranching || topo.isParallelPairs) {
    return !isTD;
  }

  return isTD;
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

    try {
      await ensureMermaidLoaded();
      await new Promise(r => setTimeout(r, 16));
      // 阶段一：首选原样标准渲染（Fast Path，零额外开销）
      const res = await window.mermaid.render(uniqueSvgId, codeToRender);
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

    if (finalSvg) {
      const canToggleDirection = flowInfo !== null;
      const isVisuallyVert = isFlowchartVisuallyVertical(rawCode, targetDir);
      const chartTitle = wrapper.getAttribute('data-chart-title');
      const titleHtml = chartTitle ? `<div class="diagram-custom-title"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:var(--text-accent, #3b82f6);flex-shrink:0;"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line></svg><span>${escapeHtml(chartTitle)}</span></div>` : '';

      wrapper.innerHTML = `
        ${titleHtml}
        <div class="mermaid-toolbar">
          ${isHealed ? `<span class="mermaid-heal-badge" title="图表节点或连线包含非标字符，系统已自动宽容自愈渲染"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>容错自愈</span>` : ''}
          ${canToggleDirection ? `
            <button type="button" class="mermaid-tool-btn mermaid-dir-toggle-btn" 
              title="排版方向：${isVisuallyVert ? '当前为纵向排布，点击切换为横排' : '当前为横排，点击切换为纵向排布'}" 
              aria-label="切换流程图排版方向">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                ${isVisuallyVert 
                  ? '<path d="M7 8l-4 4 4 4M3 12h14M21 5v14"/>' 
                  : '<path d="M8 7l4-4 4 4M12 3v14M5 21h14"/>'}
              </svg>
            </button>
          ` : ''}
          <button type="button" class="mermaid-tool-btn mermaid-copy-svg-btn" title="复制矢量 SVG (可直接无损粘贴进 Word/PPT 转换为形状)" aria-label="复制矢量 SVG">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
          </button>
          <button type="button" class="mermaid-tool-btn mermaid-fullscreen-btn" title="全屏高清查看 (点击图表亦可放大)" aria-label="全屏高清查看">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>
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
              copySvgBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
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
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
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
  }
}
