import { closeModal, openModal } from './preferences.js';
import { el, state } from './state.js';
import { cleanDocTitle, escapeHtml } from './utils.js';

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
    script.src = '/js/markmap.min.js';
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

function extractNodeTitle(node) {
  if (!node) return '分支';
  const tmp = document.createElement('div');
  tmp.innerHTML = node.content || '';
  const text = (tmp.textContent || tmp.innerText || '').trim();
  return text || '分支节点';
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

  currentHoveredNodeDatum = datum;
  clearTimeout(pillHideTimeout);

  const hasChildren = datum.children && datum.children.length > 0;
  const focusBtn = document.getElementById('mindmapPillFocusBtn');
  if (focusBtn) {
    focusBtn.style.display = hasChildren ? 'inline-flex' : 'none';
  }

  // 获取文字标签的精确边界（foreignObject）
  const fo = nodeGroup.querySelector('foreignObject');
  const targetRect = fo ? fo.getBoundingClientRect() : nodeGroup.getBoundingClientRect();
  const bodyRect = body.getBoundingClientRect();

  // 先设为 flex 方便测量准确宽高
  pill.style.display = 'flex';
  const pillWidth = pill.offsetWidth || 116;
  const pillHeight = pill.offsetHeight || 28;

  // 水平居中对齐于节点文字
  let x = (targetRect.left + targetRect.right) / 2 - bodyRect.left - (pillWidth / 2);
  // 垂直悬浮于节点正上方（间隔 6px）
  let y = targetRect.top - bodyRect.top - pillHeight - 6;

  // 顶部安全防护：若节点过于靠顶，则自动翻转至节点下方展示
  if (y < 6) {
    y = targetRect.bottom - bodyRect.top + 6;
  }
  // 左右边缘安全防护
  if (x < 10) x = 10;
  if (x + pillWidth > bodyRect.width - 10) {
    x = bodyRect.width - pillWidth - 10;
  }

  pill.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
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
    const label = isRoot ? '🏠 全文' : escapeHtml(item.title);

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

  openModal(modal);

  try {
    await ensureMarkmapLoaded();

    const transformer = new window.markmap.Transformer();
    const { root } = transformer.transform(doc.content);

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

    // 安全保护：确保脑图内部所有的外链在新标签页打开，防止页面跳转丢失工作区
    svgEl.querySelectorAll('a').forEach(a => {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    });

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
      const nodeGroup = e.target.closest('g.markmap-node');
      if (!nodeGroup) {
        hideFocusPill();
        return;
      }
      const datum = nodeGroup.__data__;
      if (!datum) return;

      if (!e.target.closest('circle')) {
        if (!(datum.state && datum.state.depth === 1)) {
          showFocusPillForNode(nodeGroup, datum);
        }
        mm.centerNode(datum);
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
      if (currentMarkmapInstance) {
        currentMarkmapInstance.fit();
      }
    }, 120);

  } catch (err) {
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

export function initMindmapEvents() {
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
