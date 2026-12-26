import { computePosition, flip, offset, shift } from './floating-ui.js';
import { closeModal, openModal } from './preferences.js';
import { sanitizeRenderedHtml } from './sanitize.js';
import { el, state } from './state.js';
import { cleanDocTitle, escapeHtml, versionedAssetUrl } from './utils.js';

// ==========================================================================
// 思维导图 (Markmap) 离线引擎与全景弹窗控制器
// ==========================================================================
let currentMarkmapInstance = null;

let markmapLoadingPromise = null;

function ensureMarkmapLoaded() {
  if (window.markmap && window.markmap.Markmap && window.markmap.Transformer) {
    return Promise.resolve(window.markmap);
  }
  if (markmapLoadingPromise) return markmapLoadingPromise;
  markmapLoadingPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = versionedAssetUrl('/js/markmap.min.js');
    script.async = true;
    script.onload = () => {
      resolve(window.markmap);
    };
    script.onerror = (err) => {
      markmapLoadingPromise = null;
      reject(err);
    };
    document.head.appendChild(script);
  });
  return markmapLoadingPromise;
}

function getMarkmapPalette() {
  return state.theme === 'dark'
    ? ['#60a5fa', '#34d399', '#f472b6', '#fbbf24', '#a78bfa', '#38bdf8', '#4ade80']
    : ['#2563eb', '#059669', '#db2777', '#d97706', '#7c3aed', '#0284c7', '#16a34a'];
}

let currentMindmapRawTree = null;

let currentMindmapExpandDepth = 2;

let mindmapDrillStack = [];

let currentHoveredNodeDatum = null;

let pillHideTimeout = null;
let focusPillSeq = 0;
let mindmapOpenSeq = 0;

function applyExternalLinkAttrs(svgEl) {
  if (!svgEl) return;
  svgEl.querySelectorAll('a').forEach(a => {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
}

// 安全清洗思维导图树：拦截 markmap Transformer 默认 html:true 导致的原生标签/事件/危险链接注入
export function sanitizeMindmapTree(node, customPurify = null) {
  if (!node || typeof node !== 'object') return node;
  if (typeof node.content === 'string' && node.content.length > 0) {
    node.content = sanitizeRenderedHtml(node.content, customPurify);
  }
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      sanitizeMindmapTree(node.children[i], customPurify);
    }
  }
  return node;
}

export function extractNodeTitle(node) {
  if (!node) return '分支';
  const raw = String(node.content || '');
  if (!raw) return '分支节点';
  // 使用 DOMParser 惰性文档提取纯文本，杜绝离屏 div.innerHTML 触发图片探测或 DOM 副作用
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(raw, 'text/html');
      const text = (doc.body && doc.body.textContent ? doc.body.textContent : '').trim();
      return text || '分支节点';
    } catch (_) {}
  }
  const stripped = raw.replace(/<[^>]*>/g, '').trim();
  return stripped || '分支节点';
}

function cloneMindmapTree(n) {
  if (!n) return null;
  return {
    content: n.content,
    payload: { ...(n.payload || {}) },
    children: (n.children || []).map(cloneMindmapTree)
  };
}

function setTreeFoldDepth(node, currentDepth, maxDepth) {
  if (!node) return;
  if (node.children && node.children.length > 0) {
    node.payload = node.payload || {};
    if (currentDepth >= maxDepth) {
      node.payload.fold = 1;
    } else {
      node.payload.fold = 0;
    }
    node.children.forEach(c => setTreeFoldDepth(c, currentDepth + 1, maxDepth));
  }
}

export function hideFocusPill() {
  focusPillSeq += 1;
  const pill = document.getElementById('mindmapFocusPill');
  if (pill) pill.style.display = 'none';
  currentHoveredNodeDatum = null;
}

function showFocusPillForNode(nodeGroup, datum) {
  const pill = document.getElementById('mindmapFocusPill');
  const body = document.getElementById('mindmapModalBody');
  if (!pill || !body || !nodeGroup || !datum) return;

  // 当前视野的第 1 级核心小圆点不显示操作气泡
  if (datum.state && datum.state.depth === 1) {
    hideFocusPill();
    return;
  }

  const seq = ++focusPillSeq;
  currentHoveredNodeDatum = datum;
  clearTimeout(pillHideTimeout);

  const hasChildren = datum.children && datum.children.length > 0;
  const focusBtn = document.getElementById('mindmapPillFocusBtn');
  if (focusBtn) {
    focusBtn.style.display = hasChildren ? 'inline-flex' : 'none';
  }

  // 优先锚定文字标签 foreignObject，使用 Floating UI 计算容器内相对坐标、自动翻转与防裁切
  const targetEl = nodeGroup.querySelector('foreignObject') || nodeGroup;
  pill.style.display = 'flex';
  computePosition(targetEl, pill, {
    strategy: 'absolute',
    placement: 'top',
    middleware: [
      offset(6),
      flip({ boundary: body, padding: 6 }),
      shift({ boundary: body, padding: 10 })
    ]
  }).then(({ x, y }) => {
    if (seq !== focusPillSeq || currentHoveredNodeDatum !== datum || pill.style.display === 'none') return;
    pill.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }).catch(() => {});
}

// 从思维导图节点穿透跳转并高亮文章正文对应章节
function jumpToHeadingInDoc(titleOrText) {
  if (!titleOrText || !el.articleBody) return false;
  const rawClean = titleOrText.trim().replace(/^[\s#*_\-`>]+|[\s#*_\-`>]+$/g, '');
  const cleanSearch = rawClean.toLowerCase();
  if (!cleanSearch) return false;

  // 1. 优先精准/模糊匹配正文标题 h1-h6
  const headings = Array.from(el.articleBody.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  let target = headings.find(h => {
    const text = h.textContent.trim().toLowerCase();
    const strippedNumber = text.replace(/^[0-9一二三四五六七八九十\.\s、]+/, '').trim();
    return text === cleanSearch || strippedNumber === cleanSearch || text.includes(cleanSearch) || cleanSearch.includes(text);
  });

  // 2. 若未匹配到标题，尝试在列表项或段落中查找
  if (!target) {
    const items = Array.from(el.articleBody.querySelectorAll('li, p, dt, b, strong'));
    target = items.find(item => {
      const text = item.textContent.trim().toLowerCase();
      return text.includes(cleanSearch) || (cleanSearch.length > 4 && cleanSearch.includes(text));
    });
  }

  if (target) {
    const mindmapModal = document.getElementById('mindmapModal');
    if (mindmapModal) closeModal(mindmapModal);

    setTimeout(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('mindmap-jump-highlight');
      setTimeout(() => {
        target.classList.remove('mindmap-jump-highlight');
      }, 2100);
    }, 150);
    return true;
  }
  return false;
}

function updateMindmapBreadcrumbs() {
  const track = document.getElementById('mindmapBreadcrumbsTrack');
  const backBtn = document.getElementById('mindmapBackBtn');
  if (!track) return;

  if (backBtn) {
    backBtn.style.display = mindmapDrillStack.length > 1 ? 'inline-flex' : 'none';
  }

  let html = '';
  mindmapDrillStack.forEach((item, index) => {
    const isLast = index === mindmapDrillStack.length - 1;
    const isRoot = index === 0;
    const label = isRoot ? '全文' : escapeHtml(item.title);

    if (index > 0) {
      html += `<span class="crumb-separator">/</span>`;
    }

    if (isLast) {
      html += `<span class="crumb-item active" title="${isRoot ? '文档全文大纲' : '当前聚焦分支'}">${label}${index > 0 ? ' <span class="crumb-tag">聚焦中</span>' : ''}</span>`;
    } else {
      html += `<button type="button" class="crumb-item crumb-link" data-crumb-index="${index}" title="返回至【${label}】">${label}</button>`;
    }
  });

  track.innerHTML = html;

  track.querySelectorAll('.crumb-link').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const idx = parseInt(btn.getAttribute('data-crumb-index'));
      if (!isNaN(idx) && idx >= 0 && idx < mindmapDrillStack.length - 1) {
        mindmapDrillStack = mindmapDrillStack.slice(0, idx + 1);
        renderCurrentMindmapView();
      }
    });
  });
}

async function renderCurrentMindmapView() {
  if (!currentMarkmapInstance || mindmapDrillStack.length === 0) return;
  hideFocusPill();

  const currentLevel = mindmapDrillStack[mindmapDrillStack.length - 1];
  const treeToRender = cloneMindmapTree(currentLevel.rawNode);

  // 第一级主干根节点：清空文字只保留一个核心支点小圆点（无论是全文视图还是下钻聚焦后，当前视野第一级均仅作为支点小圆点，避免重复文字霸占宽度）
  if (treeToRender.children && treeToRender.children.length > 0) {
    treeToRender.content = '';
  }

  if (treeToRender.payload) {
    treeToRender.payload.fold = 0;
  }
  setTreeFoldDepth(treeToRender, 0, currentMindmapExpandDepth);

  await currentMarkmapInstance.setData(treeToRender);
  applyExternalLinkAttrs(document.getElementById('mindmapSvg'));
  updateMindmapBreadcrumbs();

  setTimeout(() => {
    if (currentMarkmapInstance) {
      currentMarkmapInstance.fit();
    }
  }, 80);
}

function drillIntoNode(nodeDatum) {
  if (!nodeDatum || !nodeDatum.children || nodeDatum.children.length === 0) return;
  const title = extractNodeTitle(nodeDatum);
  const cleanTree = cloneMindmapTree(nodeDatum);

  mindmapDrillStack.push({
    title: title,
    rawNode: cleanTree
  });

  renderCurrentMindmapView();
}

async function applyMindmapDepth(depth) {
  if (!currentMarkmapInstance || mindmapDrillStack.length === 0) return;
  currentMindmapExpandDepth = depth;

  document.querySelectorAll('.depth-btn').forEach(btn => {
    const bDepth = parseInt(btn.getAttribute('data-depth'));
    btn.classList.toggle('active', bDepth === depth);
  });

  renderCurrentMindmapView();
}

export function updateMindmapTheme() {
  const mindmapModal = document.getElementById('mindmapModal');
  if (!mindmapModal) return;
  const isDark = state.theme === 'dark';
  mindmapModal.classList.toggle('markmap-dark', isDark);

  if (currentMarkmapInstance && mindmapModal.classList.contains('open')) {
    const colors = getMarkmapPalette();
    currentMarkmapInstance.setOptions({
      color: (node) => colors[(node.state?.depth || 0) % colors.length]
    });
    currentMarkmapInstance.renderData();
  }
}

export async function openDocMindmap(doc) {
  initMindmapEvents();
  if (!doc || !doc.content) return;
  const modal = document.getElementById('mindmapModal');
  if (!modal) return;

  const loadingEl = document.getElementById('mindmapLoading');
  const svgEl = document.getElementById('mindmapSvg');
  const emptyEl = document.getElementById('mindmapEmptyState');
  const depthControls = document.querySelector('.mindmap-depth-controls');
  const fitBtn = document.getElementById('mindmapFitBtn');
  const breadcrumbsTrack = document.getElementById('mindmapBreadcrumbsTrack');

  if (emptyEl) emptyEl.style.display = 'none';
  if (loadingEl) {
    loadingEl.innerHTML = `
      <div class="mindmap-spinner"></div>
      <span>正在解析生成思维导图...</span>
    `;
    loadingEl.style.display = 'flex';
  }
  if (svgEl) svgEl.style.opacity = '0';

  const seq = ++mindmapOpenSeq;
  openModal(modal);

  try {
    await ensureMarkmapLoaded();
    if (seq !== mindmapOpenSeq || !modal.classList.contains('open')) return;

    const transformer = new window.markmap.Transformer();
    const { root } = transformer.transform(doc.content);
    sanitizeMindmapTree(root);

    // 纯段落无大纲或内容空文档防呆空态检测
    const hasContent = root && (
      (root.content && root.content.trim().length > 0) ||
      (root.children && root.children.length > 0)
    );

    if (!hasContent || (!root.content.trim() && (!root.children || root.children.length === 0))) {
      if (loadingEl) loadingEl.style.display = 'none';
      if (svgEl) svgEl.style.display = 'none';
      if (depthControls) depthControls.style.display = 'none';
      if (fitBtn) fitBtn.style.display = 'none';
      if (breadcrumbsTrack) breadcrumbsTrack.innerHTML = '<span class="crumb-item active">暂无大纲</span>';
      if (emptyEl) emptyEl.style.display = 'flex';
      return;
    }

    if (emptyEl) emptyEl.style.display = 'none';
    if (depthControls) depthControls.style.display = 'flex';
    if (fitBtn) fitBtn.style.display = 'inline-flex';
    if (loadingEl) loadingEl.style.display = 'none';
    if (svgEl) {
      svgEl.style.display = 'block';
      svgEl.style.opacity = '1';
    }

    if (currentMarkmapInstance) {
      try {
        currentMarkmapInstance.destroy();
      } catch (_) {}
      currentMarkmapInstance = null;
    }

    svgEl.innerHTML = '';

    const isDark = state.theme === 'dark';
    modal.classList.toggle('markmap-dark', isDark);

    // 初始化下钻导航栈（第 0 层为整篇文档全文）
    const docHeadingTitle = doc.title || cleanDocTitle(doc.name) || '全文';
    mindmapDrillStack = [{
      title: docHeadingTitle,
      rawNode: cloneMindmapTree(root)
    }];
    currentMindmapRawTree = root;
    currentMindmapExpandDepth = 2; // 默认展开到第 2 层（核心章节），避免全部展开看不清

    document.querySelectorAll('.depth-btn').forEach(btn => {
      btn.classList.toggle('active', parseInt(btn.getAttribute('data-depth')) === 2);
    });

    const initialTree = cloneMindmapTree(root);
    // 第一层主干根节点清空文字，只保留一个圆圈支点
    if (initialTree.children && initialTree.children.length > 0) {
      initialTree.content = '';
    }
    setTreeFoldDepth(initialTree, 0, 2);

    const colors = getMarkmapPalette();
    const mm = window.markmap.Markmap.create(svgEl, {
      duration: 300,
      color: (node) => colors[(node.state?.depth || 0) % colors.length],
      paddingX: 22,
      spacingVertical: 14,
      spacingHorizontal: 80,
      fitRatio: 0.92,
      maxInitialScale: 1.5,
      initialExpandLevel: 2
    }, initialTree);

    currentMarkmapInstance = mm;
    updateMindmapBreadcrumbs();

    // 安全保护：确保脑图内部所有的外链（含后续展开/下钻动态挂载）在新标签页打开，防止丢失工作区
    applyExternalLinkAttrs(svgEl);

    // 鼠标悬停在分支节点上时，弹出操作气泡按钮（聚焦下钻 / 定位正文）
    svgEl.onmouseover = (e) => {
      const nodeGroup = e.target.closest('g.markmap-node');
      if (nodeGroup && nodeGroup.__data__) {
        const datum = nodeGroup.__data__;
        if (datum && datum.state && datum.state.depth === 1) {
          hideFocusPill();
          return;
        }
        showFocusPillForNode(nodeGroup, datum);
      }
    };

    svgEl.onmouseout = (e) => {
      const toElement = e.relatedTarget;
      if (!toElement || (!toElement.closest('g.markmap-node') && !toElement.closest('#mindmapFocusPill'))) {
        pillHideTimeout = setTimeout(hideFocusPill, 250);
      }
    };

    // 单击：平滑居中聚焦节点并显示操作气泡（点击圆点则折叠/展开）
    svgEl.onclick = (e) => {
      const linkEl = e.target.closest('a');
      if (linkEl && linkEl.getAttribute('href')) {
        linkEl.setAttribute('target', '_blank');
        linkEl.setAttribute('rel', 'noopener noreferrer');
      }
      const nodeGroup = e.target.closest('g.markmap-node');
      if (!nodeGroup) {
        hideFocusPill();
        return;
      }
      const datum = nodeGroup.__data__;
      if (!datum) return;

      if (!e.target.closest('circle')) {
        hideFocusPill();
        const maybePromise = mm.centerNode(datum);
        const showAfterCenter = () => {
          if (seq !== mindmapOpenSeq || !modal.classList.contains('open') || !nodeGroup.isConnected) return;
          if (!(datum.state && datum.state.depth === 1)) {
            showFocusPillForNode(nodeGroup, datum);
          }
        };
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(showAfterCenter).catch(showAfterCenter);
        } else {
          setTimeout(showAfterCenter, 280);
        }
      } else {
        setTimeout(() => applyExternalLinkAttrs(svgEl), 80);
      }
    };

    // 双击：下钻深入此分支聚焦（根节点自身不触发下钻）
    svgEl.ondblclick = (e) => {
      const nodeGroup = e.target.closest('g.markmap-node');
      if (nodeGroup && nodeGroup.__data__) {
        const datum = nodeGroup.__data__;
        if (datum && datum.state && datum.state.depth === 1) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (datum && datum.children && datum.children.length > 0) {
          drillIntoNode(datum);
        }
      }
    };

    // 视口平移/缩放时隐藏气泡，防止浮动错位
    svgEl.onwheel = () => hideFocusPill();
    svgEl.onmousedown = (e) => {
      if (!e.target.closest('#mindmapFocusPill')) {
        hideFocusPill();
      }
    };

    // 挂载辅助工具栏（放大、缩小、居中适配），彻底移除任何商标或外链
    const mount = document.getElementById('mindmapToolbarMount');
    if (mount && window.markmap.Toolbar) {
      mount.innerHTML = '';
      const toolbar = new window.markmap.Toolbar();
      toolbar.setBrand(false); // 彻底隐藏商标
      toolbar.setItems(['zoomIn', 'zoomOut', 'fit']);
      toolbar.attach(mm);
      const toolbarNode = toolbar.render();
      toolbarNode.querySelectorAll('.mm-toolbar-brand').forEach(b => b.remove());
      mount.appendChild(toolbarNode);
    }

    // 首次布局完成后自适应视口
    setTimeout(() => {
      if (seq === mindmapOpenSeq && currentMarkmapInstance === mm && modal.classList.contains('open')) {
        currentMarkmapInstance.fit();
      }
    }, 120);

  } catch (err) {
    if (seq !== mindmapOpenSeq) return;
    console.error('Failed to render mindmap:', err);
    if (loadingEl) {
      loadingEl.style.display = 'flex';
      loadingEl.innerHTML = `
        <div style="color:#ef4444;font-size:13px;display:flex;align-items:center;gap:6px;">
          <span>思维导图解析失败，请检查文档内容格式</span>
        </div>
      `;
    }
  }
}

let mindmapEventsBound = false;

export function initMindmapEvents() {
  if (mindmapEventsBound) return;
  mindmapEventsBound = true;
  const mindmapFitBtn = document.getElementById('mindmapFitBtn');
  if (mindmapFitBtn) {
    mindmapFitBtn.addEventListener('click', () => {
      if (currentMarkmapInstance) currentMarkmapInstance.fit();
    });
  }

  const mindmapBackBtn = document.getElementById('mindmapBackBtn');
  if (mindmapBackBtn) {
    mindmapBackBtn.addEventListener('click', () => {
      if (mindmapDrillStack && mindmapDrillStack.length > 1) {
        mindmapDrillStack.pop();
        hideFocusPill();
        renderCurrentMindmapView();
      }
    });
  }

  const mindmapPill = document.getElementById('mindmapFocusPill');
  if (mindmapPill) {
    mindmapPill.addEventListener('mouseenter', () => {
      clearTimeout(pillHideTimeout);
    });
    mindmapPill.addEventListener('mouseleave', () => {
      pillHideTimeout = setTimeout(hideFocusPill, 200);
    });
  }

  const mindmapPillFocusBtn = document.getElementById('mindmapPillFocusBtn');
  if (mindmapPillFocusBtn) {
    mindmapPillFocusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentHoveredNodeDatum) {
        drillIntoNode(currentHoveredNodeDatum);
      }
    });
  }

  const mindmapPillLocateBtn = document.getElementById('mindmapPillLocateBtn');
  if (mindmapPillLocateBtn) {
    mindmapPillLocateBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentHoveredNodeDatum) {
        const title = extractNodeTitle(currentHoveredNodeDatum);
        jumpToHeadingInDoc(title);
      }
    });
  }

  document.querySelectorAll('.depth-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const d = parseInt(btn.getAttribute('data-depth'));
      if (!isNaN(d)) {
        applyMindmapDepth(d);
      }
    });
  });

  window.addEventListener('resize', () => {
    if (currentMarkmapInstance && document.getElementById('mindmapModal')?.classList.contains('open')) {
      currentMarkmapInstance.fit();
    }
  });

  const mindmapEmptyCloseBtn = document.getElementById('mindmapEmptyCloseBtn');
  if (mindmapEmptyCloseBtn) {
    mindmapEmptyCloseBtn.addEventListener('click', () => {
      closeModal(document.getElementById('mindmapModal'));
    });
  }
}
