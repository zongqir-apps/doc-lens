import { icon, SVG_ICONS } from './icons.js';
import { isLocalFolderActive, resolveLocalAssetUrl } from './local-dir-provider.js';
import { enhanceCodeBlocksAsync, getLanguageInfo } from './markdown-code.js';
import MarkdownItGitHubAlerts from './markdown-it-github-alerts.js';
import { setupLazyMermaidObserver } from './mermaid.js';
import { openImageLightbox } from './mermaid-lightbox.js';
import { getFlattenedDocList } from './pagination.js';
import { callPaseoRpc, getPaseoPublicOrigin, isPaseoEmbed, postPaseoAction } from './paseo-bridge.js';
import { routeTo } from './reader.js';
import { extractMathPlaceholders, fixBrokenEmphasis, parseYamlFrontmatter, sanitizeRenderedHtml, stripFrontmatterBlock } from './sanitize.js';
import { el, mathStore, mermaidStore, state } from './state.js';
import { generateTOC } from './toc.js';
import { copyTextToClipboard, encodeRoutePath, escapeHtml, joinRoute, mergeOverlappingPaths, normalizePath, safeDecodeURIComponent, versionedAssetUrl } from './utils.js';

let shareChapterHandler = null;

export function registerShareChapterHandler(fn) {
  shareChapterHandler = typeof fn === 'function' ? fn : null;
}

let katexLoadingPromise = null;

let mdParser = null;

export function initMarkdownParser() {
  if (window.markdownit) {
    mdParser = window.markdownit({
      html: true,
      breaks: true,
      linkify: true,
      typographer: false
    });
    if (typeof window.markdownitTaskLists === 'function') {
      mdParser.use(window.markdownitTaskLists, { enabled: false });
    }
    mdParser.use(MarkdownItGitHubAlerts, {
      icons: {},
      titles: { note: '', tip: '', important: '', warning: '', caution: '' }
    });
    mdParser.renderer.rules.alert_open = (tokens, idx) => {
      const { title, type } = tokens[idx].meta;
      const inlineHeader = title ? `<p>${mdParser.renderInline(title)}</p>` : '';
      return `<div class="markdown-alert markdown-alert-${type}">${inlineHeader}`;
    };
  }
}

function ensureKatexLoaded() {
  if (window.katex && typeof window.katex.render === 'function') {
    return Promise.resolve(window.katex);
  }
  if (katexLoadingPromise) return katexLoadingPromise;
  katexLoadingPromise = new Promise((resolve, reject) => {
    if (!document.getElementById('doclensKatexCss')) {
      const link = document.createElement('link');
      link.id = 'doclensKatexCss';
      link.rel = 'stylesheet';
      link.href = versionedAssetUrl('/css/katex.min.css');
      document.head.appendChild(link);
    }
    const script = document.createElement('script');
    script.src = versionedAssetUrl('/js/katex.min.js');
    script.async = true;
    script.onload = () => {
      if (window.katex) resolve(window.katex);
      else {
        katexLoadingPromise = null;
        reject(new Error('KaTeX loaded without global katex'));
      }
    };
    script.onerror = (err) => {
      katexLoadingPromise = null;
      reject(err);
    };
    document.head.appendChild(script);
  });
  return katexLoadingPromise;
}

async function renderMathFormulasAsync() {
  if (!el.articleBody || mathStore.size === 0) return;
  const nodes = el.articleBody.querySelectorAll('.doclens-math-block[data-math-key], .doclens-math-inline[data-math-key]');
  if (!nodes.length) return;
  try {
    const katex = await ensureKatexLoaded();
    nodes.forEach((node) => {
      const key = node.getAttribute('data-math-key');
      const entry = mathStore.get(key);
      if (!entry) return;
      try {
        katex.render(entry.tex, node, {
          displayMode: !!entry.display,
          throwOnError: false,
          strict: false,
          trust: false
        });
      } catch (_) {}
    });
  } catch (err) {
    console.warn('[KaTeX] Failed to load math renderer:', err);
  }
}

function hydrateMathPlaceholders(container) {
  if (!container || mathStore.size === 0 || typeof document.createTreeWalker !== 'function') return;
  const tokenRe = /DOCLENS(MATHBLOCK|MATHINLINE)(\d+)END/g;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const val = node.nodeValue || '';
      if (!val.includes('DOCLENSMATH')) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || p.closest('code, pre, script, style, .doc-properties-card')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const textNodes = [];
  let current;
  while ((current = walker.nextNode())) {
    textNodes.push(current);
  }
  const blockNodes = [];
  for (const textNode of textNodes) {
    const val = textNode.nodeValue || '';
    tokenRe.lastIndex = 0;
    let match;
    let lastIndex = 0;
    let changed = false;
    const frag = document.createDocumentFragment();
    while ((match = tokenRe.exec(val)) !== null) {
      const kind = match[1];
      const id = match[2];
      const entry = mathStore.get(id);
      if (!entry) continue;
      changed = true;
      if (match.index > lastIndex) {
        frag.appendChild(document.createTextNode(val.slice(lastIndex, match.index)));
      }
      const isBlock = kind === 'MATHBLOCK';
      const elNode = document.createElement(isBlock ? 'div' : 'span');
      elNode.className = isBlock ? 'doclens-math-block' : 'doclens-math-inline';
      elNode.dataset.mathKey = id;
      elNode.textContent = entry.tex;
      frag.appendChild(elNode);
      if (isBlock) blockNodes.push(elNode);
      lastIndex = match.index + match[0].length;
    }
    if (!changed) continue;
    if (lastIndex < val.length) {
      frag.appendChild(document.createTextNode(val.slice(lastIndex)));
    }
    textNode.parentNode.replaceChild(frag, textNode);
  }
  // 若 <p> 中仅包含单个块级公式节点，则解包 <p> 保持合法 HTML 结构
  for (const node of blockNodes) {
    const parent = node.parentElement;
    if (parent && parent.tagName === 'P') {
      const meaningful = Array.from(parent.childNodes).filter((n) => n.nodeType !== Node.TEXT_NODE || n.nodeValue.trim() !== '');
      if (meaningful.length === 1 && meaningful[0] === node && parent.parentNode) {
        parent.parentNode.replaceChild(node, parent);
      }
    }
  }
}

function hydrateMermaidBlocks(container) {
  if (!container) return;
  const t = window.t || ((k) => k);
  let mermaidCounter = 0;
  const codeNodes = Array.from(container.querySelectorAll('pre > code.language-mermaid'));
  for (const codeEl of codeNodes) {
    const preEl = codeEl.parentElement;
    if (!preEl || !preEl.parentNode) continue;
    mermaidCounter++;
    const uniqueKey = `mermaid-${Date.now()}-${mermaidCounter}`;
    const cleanCode = (codeEl.textContent || '').trim();
    mermaidStore.set(uniqueKey, cleanCode);

    const wrapper = document.createElement('div');
    wrapper.className = 'mermaid-wrapper';
    wrapper.dataset.chartKey = uniqueKey;
    wrapper.innerHTML = `
      <div style="color:var(--text-muted);font-size:12.5px;display:flex;align-items:center;gap:6px;padding:20px 18px;">
        ${icon('loader-circle', { size: 15, className: 'spin-icon' })}
        <span>${escapeHtml(t('article.mermaidParsing'))}</span>
      </div>
    `;
    preEl.parentNode.replaceChild(wrapper, preEl);
  }
}

export function renderMarkdownDoc(rawMarkdown, serverFrontmatter = null, serverRawYaml = '') {
  mermaidStore.clear();
  mathStore.clear();

  let frontmatter = null;
  let rawYaml = '';
  let body = rawMarkdown || '';
  if (serverFrontmatter && typeof serverFrontmatter === 'object' && Object.keys(serverFrontmatter).length > 0) {
    frontmatter = serverFrontmatter;
    rawYaml = serverRawYaml || '';
    body = stripFrontmatterBlock(body);
  } else {
    const parsed = parseYamlFrontmatter(body);
    frontmatter = parsed.frontmatter;
    rawYaml = parsed.rawYaml;
    body = parsed.body;
  }
  const propertiesHtml = buildPropertiesCardHtml(frontmatter, rawYaml);

  const mathProtected = extractMathPlaceholders(body, mathStore);
  const preprocessed = fixBrokenEmphasis(mathProtected);
  const html = mdParser ? sanitizeRenderedHtml(mdParser.render(preprocessed)) : '<pre>' + escapeHtml(body) + '</pre>';

  el.articleBody.innerHTML = `<div class="markdown-body">${propertiesHtml}${html}</div>`;
  const mdContainer = el.articleBody.querySelector('.markdown-body');
  // 严禁在 DOMPurify 之后执行字符串正则替换 HTML：改为纯 DOM 文本节点/元素替换，彻底杜绝属性逃逸注入
  hydrateMathPlaceholders(mdContainer);
  hydrateMermaidBlocks(mdContainer);

  // 表格外包滚动容器：窄表保持满宽无右侧空洞，宽表仍顺滑横滚
  el.articleBody.querySelectorAll('.markdown-body table:not(.doc-properties-table)').forEach((tbl) => {
    if (!tbl.parentElement || tbl.parentElement.classList.contains('table-scroll-wrap')) return;
    const wrap = document.createElement('div');
    wrap.className = 'table-scroll-wrap';
    tbl.parentElement.insertBefore(wrap, tbl);
    wrap.appendChild(tbl);
  });

  bindPropertiesCardEvents();
  resolveMarkdownImages();
  interceptMarkdownLinks();
  enhanceCodeBlocksAsync();
  renderMathFormulasAsync();
  setupLazyMermaidObserver();

  requestAnimationFrame(() => {
    generateTOC();
  });
}

// 资源与图片 URL 智能解析器：相对当前文档目录 -> 本地 blob: / 分享 /api/share/raw / 托管 /raw
function resolveAssetUrl(url) {
  if (!url) return '';
  const trimmed = url.trim();
  if (/^(https?:|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/raw/')) {
    return trimmed;
  }

  // 本地文件夹零上传预览模式：在 DOMPurify 清洗后按需解析相对图片为同源 blob: URL
  if (isLocalFolderActive()) {
    const localUrl = resolveLocalAssetUrl(trimmed, state.currentDoc?.rel_path || '');
    if (localUrl) return localUrl;
  }

  // 若处于单篇或专栏只读分享模式，所有相对静态资源经由免密沙箱 /api/share/raw 加载
  if (state.isShareMode && state.shareId) {
    const relFile = trimmed.replace(/^\.\//, '');
    const subParam = state.sharedActiveSubpath ? '&subpath=' + encodeURIComponent(state.sharedActiveSubpath) : '';
    return `/api/share/raw?id=${encodeURIComponent(state.shareId)}&file=${encodeURIComponent(relFile)}${subParam}`;
  }

  const repoPrefix = (state.currentRepo?.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
  const fullPrefix = repoPrefix ? '/' + repoPrefix : '';
  let fullRoute;

  if (trimmed.startsWith('/')) {
    if (fullPrefix && (trimmed === fullPrefix || trimmed.startsWith(fullPrefix + '/'))) {
      fullRoute = normalizePath(trimmed);
    } else {
      fullRoute = normalizePath(joinRoute(repoPrefix, trimmed));
    }
  } else {
    const curPath = state.currentDoc?.path || state.currentPath || '';
    let currentDir;
    if (/\.[a-zA-Z0-9]+$/.test(curPath)) {
      currentDir = curPath.substring(0, curPath.lastIndexOf('/'));
    } else {
      currentDir = curPath.replace(/\/+$/, '');
    }
    if (!currentDir) currentDir = fullPrefix || '';

    const stripped = trimmed.replace(/^\.\//, '');
    fullRoute = normalizePath(mergeOverlappingPaths(currentDir, stripped));
  }

  return '/raw' + encodeRoutePath(fullRoute);
}

// 智能图片链接处理：自动将相对图片路径改写为 /raw 地址，支持懒加载与点击放大
function resolveMarkdownImages() {
  const t = window.t || ((k) => k);
  const embedMode = isPaseoEmbed();
  const embedQueue = [];
  let activeLoads = 0;

  const pumpEmbedQueue = () => {
    while (activeLoads < 3 && embedQueue.length > 0) {
      const job = embedQueue.shift();
      activeLoads += 1;
      callPaseoRpc('rawImage', { path: job.rawPath })
        .then((res) => {
          if (res && res.dataUrl) {
            job.img.setAttribute('src', res.dataUrl);
            return;
          }
          job.fallback(res && res.tooLarge ? '图片超过 1.5MB，点此在浏览器看原图' : '无法内联此图片，点此在浏览器看原图');
        })
        .catch(() => {
          job.fallback('图片加载失败，点此在浏览器看原图');
        })
        .finally(() => {
          activeLoads -= 1;
          pumpEmbedQueue();
        });
    }
  };

  el.articleBody.querySelectorAll('.markdown-body img').forEach(img => {
    const src = img.getAttribute('src');
    if (!src) return;
    const alt = img.getAttribute('alt');
    img.setAttribute('title', alt ? t('article.imgZoomHintWithAlt', { alt }) : t('article.imgZoomHint'));

    if (embedMode && state.rawInlineImages && typeof state.rawInlineImages === 'object') {
      const stripped = src.replace(/^\.\//, '');
      const decoded = safeDecodeURIComponent(src);
      const decodedStripped = decoded.replace(/^\.\//, '');
      const inlined =
        state.rawInlineImages[src] ||
        state.rawInlineImages[stripped] ||
        state.rawInlineImages[decoded] ||
        state.rawInlineImages[decodedStripped];
      if (inlined) {
        img.setAttribute('src', inlined);
        img.addEventListener('click', (e) => {
          if (img.closest('a')) return;
          e.stopPropagation();
          openImageLightbox(img.src, alt || '');
        });
        return;
      }
    }

    const resolved = resolveAssetUrl(src);

    if (embedMode && resolved && resolved.startsWith('/raw/')) {
      img.removeAttribute('src');
      const fallback = (label) => {
        img.style.display = 'none';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'embed-img-fallback';
        btn.innerHTML = `${icon('image', { size: 14 })}<span>${escapeHtml(label)}</span>`;
        btn.addEventListener('click', () => {
          postPaseoAction('doclens:openExternal', { url: getPaseoPublicOrigin() + resolved });
        });
        if (img.parentNode) img.parentNode.insertBefore(btn, img);
      };
      img.addEventListener('click', (e) => {
        if (img.closest('a') || !img.src) return;
        e.stopPropagation();
        openImageLightbox(img.src, alt || '');
      });
      embedQueue.push({ img, rawPath: resolved, fallback });
      return;
    }

    if (resolved && resolved !== src) {
      img.setAttribute('src', resolved);
    }
    img.setAttribute('loading', 'lazy');

    img.addEventListener('click', (e) => {
      if (img.closest('a')) return;
      e.stopPropagation();
      openImageLightbox(img.src, alt || '');
    });

    img.addEventListener('error', () => {
      img.style.display = 'none';
      const hint = document.createElement('div');
      hint.className = 'img-broken-hint';
      hint.innerHTML = `${icon('alert-circle', { size: 14 })}<span>${escapeHtml(t('article.imgBrokenHint', { src }))}</span>`;
      if (img.parentNode) {
        img.parentNode.insertBefore(hint, img);
      }
    }, { once: true });
  });

  if (embedMode && embedQueue.length > 0) {
    pumpEmbedQueue();
  }
}

// 智能文档路径与扩展名补齐（支持省略 .md，或者直接链接目录名跳至其 README/index）
function resolveDocExtension(targetRoute) {
  if (!targetRoute) return targetRoute;
  let tree = state.treeData;
  if (!tree && state.currentRepo && state.repoTreeCache) {
    tree = state.repoTreeCache.get(state.currentRepo.ID);
  }
  const docs = getFlattenedDocList(tree, state.currentRepo?.RoutePrefix);

  if (docs.some(d => d.fullRoute === targetRoute)) {
    return targetRoute;
  }
  if (docs.some(d => d.fullRoute === targetRoute + '.md')) {
    return targetRoute + '.md';
  }
  if (docs.some(d => d.fullRoute === targetRoute + '/README.md')) {
    return targetRoute + '/README.md';
  }
  if (docs.some(d => d.fullRoute === targetRoute + '/index.md')) {
    return targetRoute + '/index.md';
  }
  if (!/\.[a-zA-Z0-9]+$/.test(targetRoute)) {
    return targetRoute + '.md';
  }
  return targetRoute;
}

// Markdown 文档内链全息智能路由解析器：
// 自动兼容：相对当前文档目录、相对知识库根目录、省略 .md、链接目录名自动找 README/index、消除重复路径层级
function smartResolveMarkdownRoute(rawPath) {
  if (!rawPath) return '';
  const cleanRaw = rawPath.trim();
  if (!cleanRaw) return '';

  const repoPrefix = '/' + (state.currentRepo?.RoutePrefix || '').replace(/^\/+|\/+$/g, '');

  // 1. 获取当前文档实际所在目录路由
  const curPath = state.currentDoc?.path || state.currentPath || '';
  let currentDir;
  if (/\.[a-zA-Z0-9]+$/.test(curPath)) {
    currentDir = curPath.substring(0, curPath.lastIndexOf('/'));
  } else {
    currentDir = curPath.replace(/\/+$/, '');
  }
  if (!currentDir) currentDir = repoPrefix || '';

  // 2. 提取当前知识库全部文档线性列表（用于真值校验）
  let tree = state.treeData;
  if (!tree && state.currentRepo && state.repoTreeCache) {
    tree = state.repoTreeCache.get(state.currentRepo.ID);
  }
  const docs = getFlattenedDocList(tree, state.currentRepo?.RoutePrefix);

  const findInDocs = (r) => {
    if (!r || docs.length === 0) return null;
    const cleanR = normalizePath(r);
    // 精确匹配
    let hit = docs.find(d => d.fullRoute === cleanR);
    if (hit) return hit.fullRoute;
    // 补齐 .md
    hit = docs.find(d => d.fullRoute === cleanR + '.md');
    if (hit) return hit.fullRoute;
    // 目录 README.md / index.md
    hit = docs.find(d => d.fullRoute === cleanR + '/README.md');
    if (hit) return hit.fullRoute;
    hit = docs.find(d => d.fullRoute === cleanR + '/index.md');
    if (hit) return hit.fullRoute;
    return null;
  };

  // 3. 绝对路径情况：/xxx
  if (cleanRaw.startsWith('/')) {
    let cand;
    if (repoPrefix && (cleanRaw === repoPrefix || cleanRaw.startsWith(repoPrefix + '/'))) {
      cand = normalizePath(cleanRaw);
    } else {
      cand = normalizePath(`${repoPrefix}/${cleanRaw.replace(/^\/+/, '')}`);
    }
    const match = findInDocs(cand);
    if (match) return match;
    return resolveDocExtension(cand);
  }

  // 4. 相对路径情况：生成各维度候选
  const strippedRaw = cleanRaw.replace(/^\.\//, '');

  // 候选 A：重叠智能合并（解决当前目录包含相同前缀时被重复叠加的问题）
  const candOverlap = normalizePath(mergeOverlappingPaths(currentDir, strippedRaw));
  // 候选 B：纯相对当前文档目录
  const candRelative = normalizePath(`${currentDir}/${cleanRaw}`);
  // 候选 C：相对知识库根目录（解决直接写 01-价值篇... 的全库根相对习惯）
  const candRepoRoot = normalizePath(`${repoPrefix}/${strippedRaw}`);

  // 按优先级匹配树中真实存在的文档
  const matchOverlap = findInDocs(candOverlap);
  if (matchOverlap) return matchOverlap;

  const matchRel = findInDocs(candRelative);
  if (matchRel) return matchRel;

  const matchRoot = findInDocs(candRepoRoot);
  if (matchRoot) return matchRoot;

  // 5. 若文档树中未命中（如首次加载树尚未就绪或未来待建文档）：
  // 消除相邻重复路径层级（如 /a/b/b/c -> /a/b/c）
  let fallback = candOverlap;
  const parts = fallback.split('/').filter(Boolean);
  const dedupParts = [];
  for (const p of parts) {
    if (dedupParts.length === 0 || dedupParts[dedupParts.length - 1] !== p) {
      dedupParts.push(p);
    }
  }
  fallback = '/' + dedupParts.join('/');

  return resolveDocExtension(fallback);
}

// 平滑滚动至页面标题锚点
export function scrollToAnchor(hash) {
  if (!hash) return;
  const cleanHash = safeDecodeURIComponent(hash.replace(/^#/, ''));
  if (!cleanHash) return;

  let target = document.getElementById(cleanHash) || document.getElementById('doc-h-' + cleanHash);
  if (!target && el.articleBody) {
    const headings = Array.from(el.articleBody.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const targetClean = cleanHash.toLowerCase();
    target = headings.find(h => {
      const rawHeadingText = (h.dataset.headingText || h.textContent || '').trim().toLowerCase();
      return rawHeadingText === targetClean || h.id.toLowerCase() === targetClean || rawHeadingText.replace(/^[0-9一二三四五六七八九十\.\s、]+/, '').trim() === targetClean;
    });
  }

  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// Markdown 文档内链全量智能拦截器：处理绝对/相对路径、上级 ../ 跳转、分享专栏切章、本地预览与纯锚点
function interceptMarkdownLinks() {
  const assetExts = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.zip', '.tar', '.gz', '.rar', '.7z', '.mp4', '.webm', '.mp3', '.wav', '.ogg'];
  el.articleBody.querySelectorAll('.markdown-body a').forEach(a => {
    const href = a.getAttribute('href');
    if (!href) return;

    // 1. 外部协议（大小写不敏感）直接新标签页打开（Paseo 嵌入态走宿主 openExternal，防 HtmlFrame 拦截报错）
    if (/^(https?:|mailto:|tel:)/i.test(href)) {
      if (isPaseoEmbed()) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          postPaseoAction('doclens:openExternal', { url: href });
        });
      } else {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      }
      return;
    }

    // 2. 本文内部纯锚点跳转
    if (href.startsWith('#')) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        scrollToAnchor(href);
      });
      return;
    }

    a.addEventListener('click', (e) => {
      e.preventDefault();

      const [rawPath, hashPart] = href.split('#');
      if (!rawPath && hashPart) {
        scrollToAnchor('#' + hashPart);
        return;
      }

      const lowerPath = rawPath.toLowerCase();
      const dotIdx = lowerPath.lastIndexOf('.');
      const rawExt = dotIdx !== -1 ? lowerPath.slice(dotIdx) : '';

      // 分享模式：严禁调用 routeTo 跳出 /s/:id 触发 401
      if (state.isShareMode && state.shareId) {
        if (assetExts.includes(rawExt)) {
          const shareAssetUrl = resolveAssetUrl(rawPath);
          if (shareAssetUrl) {
            window.open(shareAssetUrl, '_blank', 'noopener,noreferrer');
          }
          return;
        }
        if (shareChapterHandler && state.isSharedFolder) {
          const curSub = String(state.sharedActiveSubpath || '');
          const curSubDir = curSub.includes('/') ? curSub.slice(0, curSub.lastIndexOf('/')) : '';
          const combined = rawPath.startsWith('/') ? rawPath.replace(/^\/+/, '') : (curSubDir ? `${curSubDir}/${rawPath}` : rawPath);
          let nextSub = normalizePath('/' + combined).replace(/^\/+/, '');
          if (!/\.[a-z0-9]+$/i.test(nextSub)) nextSub += '.md';
          shareChapterHandler(nextSub, hashPart ? '#' + hashPart : '');
        }
        return;
      }

      let targetRoute = smartResolveMarkdownRoute(rawPath);
      if (!targetRoute) return;

      const targetExtIdx = targetRoute.lastIndexOf('.');
      const ext = targetExtIdx !== -1 ? targetRoute.substring(targetExtIdx).toLowerCase() : '';
      if (assetExts.includes(ext)) {
        if (isPaseoEmbed()) {
          postPaseoAction('doclens:openExternal', { url: getPaseoPublicOrigin() + '/raw' + encodeRoutePath(targetRoute) });
          return;
        }
        const assetUrl = isLocalFolderActive()
          ? (resolveLocalAssetUrl(rawPath, state.currentDoc?.rel_path || '') || '')
          : ('/raw' + encodeRoutePath(targetRoute));
        if (assetUrl) {
          window.open(assetUrl, '_blank', 'noopener,noreferrer');
        }
        return;
      }

      routeTo(targetRoute, true, hashPart ? { hash: hashPart } : undefined);
    });
  });
}

// 2. 构建属性折叠卡片 HTML（遵循 Notion/Obsidian 极简低对比风格，默认轻量折叠）
function buildPropertiesCardHtml(fm, rawYaml) {
  if (!fm) return '';
  const keys = Object.keys(fm);
  if (keys.length === 0) return '';

  const t = window.t || ((k) => k);
  // 生成折叠状态下的一行预览信息（提取 tags、date 或 author）
  const previewItems = [];
  if (fm.tags && Array.isArray(fm.tags) && fm.tags.length > 0) {
    const previewTags = fm.tags.slice(0, 3).map(tag => `<span class="prop-preview-tag">${escapeHtml(String(tag))}</span>`).join('');
    previewItems.push(`<span class="prop-preview-tags">${previewTags}${fm.tags.length > 3 ? '<span class="prop-preview-more">...</span>' : ''}</span>`);
  } else if (fm.tag) {
    previewItems.push(`<span class="prop-preview-tag">${escapeHtml(String(fm.tag))}</span>`);
  }

  if (fm.author) {
    previewItems.push(`<span class="prop-preview-meta"><span class="inline-meta-svg">${SVG_ICONS.user}</span>${escapeHtml(String(fm.author))}</span>`);
  }
  if (fm.date) {
    previewItems.push(`<span class="prop-preview-meta"><span class="inline-meta-svg">${SVG_ICONS.calendar}</span>${escapeHtml(String(fm.date))}</span>`);
  }

  // 生成展开后的属性行
  let rowsHtml = '';
  for (const key of keys) {
    const val = fm[key];
    let valHtml = '';

    if (Array.isArray(val)) {
      if (val.length === 0) {
        valHtml = '<span class="prop-empty">-</span>';
      } else {
        valHtml = '<div class="prop-tags-list">' + val.map(item => {
          return `<span class="prop-pill-tag">${escapeHtml(String(item))}</span>`;
        }).join('') + '</div>';
      }
    } else if (typeof val === 'string' && (val.startsWith('http://') || val.startsWith('https://'))) {
      valHtml = `<a href="${escapeHtml(val)}" target="_blank" rel="noopener noreferrer" class="prop-link">${escapeHtml(val)}</a>`;
    } else if (val !== null && typeof val === 'object') {
      valHtml = `<code class="prop-value-text">${escapeHtml(JSON.stringify(val))}</code>`;
    } else {
      valHtml = `<span class="prop-value-text">${escapeHtml(String(val == null ? '' : val))}</span>`;
    }

    rowsHtml += `
      <tr class="prop-row">
        <td class="prop-key">${escapeHtml(key)}</td>
        <td class="prop-value">${valHtml}</td>
      </tr>
    `;
  }

  const previewHtml = previewItems.length > 0
    ? `<div class="doc-properties-preview">${previewItems.join('')}</div>`
    : '';

  return `
    <div class="doc-properties-card is-collapsed" id="docPropertiesCard">
      <div class="doc-properties-header" id="docPropertiesHeader" role="button" tabindex="0" aria-expanded="false" title="${escapeHtml(t('article.propertiesTitle'))}">
        <div class="doc-properties-title">
          <span class="doc-properties-icon">${SVG_ICONS.properties}</span>
          <span>${escapeHtml(t('article.propertiesTitle'))}</span>
          <span class="doc-properties-count">${keys.length}</span>
        </div>
        ${previewHtml}
        <div class="doc-properties-toggle-btn">
          <span class="toggle-text">${escapeHtml(t('common.expand'))}</span>
          <span class="toggle-chevron">${SVG_ICONS.chevronDown}</span>
        </div>
      </div>
      <div class="doc-properties-body" id="docPropertiesBody">
        <table class="doc-properties-table">
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
        <div class="doc-properties-footer">
          <button type="button" class="prop-raw-toggle-btn" id="propRawToggleBtn">${escapeHtml(t('article.viewRawYaml'))}</button>
          <div class="prop-raw-yaml-wrapper" id="propRawYamlWrapper" style="display:none;">
            <pre class="prop-raw-yaml-code"><code>${escapeHtml(rawYaml)}</code></pre>
          </div>
        </div>
      </div>
    </div>
  `;
}

// 3. 绑定属性折叠卡片交互
function bindPropertiesCardEvents() {
  const card = document.getElementById('docPropertiesCard');
  const header = document.getElementById('docPropertiesHeader');
  if (!card || !header) return;
  const t = window.t || ((k) => k);

  const toggleProps = () => {
    const isCollapsed = card.classList.toggle('is-collapsed');
    header.setAttribute('aria-expanded', String(!isCollapsed));
    const toggleText = card.querySelector('.toggle-text');
    if (toggleText) {
      toggleText.textContent = isCollapsed ? t('common.expand') : t('common.collapse');
    }
  };
  header.addEventListener('click', toggleProps);
  header.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleProps();
    }
  });

  const rawBtn = document.getElementById('propRawToggleBtn');
  const rawWrapper = document.getElementById('propRawYamlWrapper');
  if (rawBtn && rawWrapper) {
    rawBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = rawWrapper.style.display === 'none';
      rawWrapper.style.display = isHidden ? 'block' : 'none';
      rawBtn.textContent = isHidden ? t('article.hideRawYaml') : t('article.viewRawYaml');
    });
  }
}

export { enhanceCodeBlocksAsync, getLanguageInfo };
