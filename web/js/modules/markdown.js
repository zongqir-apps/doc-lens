import { icon, SVG_ICONS } from './icons.js';
import MarkdownItGitHubAlerts from './markdown-it-github-alerts.js';
import { setupLazyMermaidObserver } from './mermaid.js';
import { openImageLightbox } from './mermaid-lightbox.js';
import { getFlattenedDocList } from './pagination.js';
import { routeTo } from './reader.js';
import { extractMathPlaceholders, fixBrokenEmphasis, parseYamlFrontmatter, sanitizeRenderedHtml, stripFrontmatterBlock } from './sanitize.js';
import { el, mathStore, mermaidStore, state } from './state.js';
import { generateTOC } from './toc.js';
import { copyTextToClipboard, escapeHtml, mergeOverlappingPaths, normalizePath, unescapeHtml, versionedAssetUrl } from './utils.js';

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
  let html = mdParser ? sanitizeRenderedHtml(mdParser.render(preprocessed)) : '<pre>' + escapeHtml(body) + '</pre>';

  if (mathStore.size > 0) {
    const renderBlockTag = (id) => {
      const entry = mathStore.get(id);
      return entry ? `<div class="doclens-math-block" data-math-key="${id}">${escapeHtml(entry.tex)}</div>` : '';
    };
    const renderInlineTag = (id) => {
      const entry = mathStore.get(id);
      return entry ? `<span class="doclens-math-inline" data-math-key="${id}">${escapeHtml(entry.tex)}</span>` : '';
    };
    html = html.replace(/<p>\s*DOCLENSMATHBLOCK(\d+)END\s*<\/p>/g, (_, id) => renderBlockTag(id));
    html = html.replace(/DOCLENSMATHBLOCK(\d+)END/g, (_, id) => renderBlockTag(id));
    html = html.replace(/DOCLENSMATHINLINE(\d+)END/g, (_, id) => renderInlineTag(id));
  }

  let mermaidCounter = 0;
  const t = window.t || ((k) => k);
  html = html.replace(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/gi, (match, code) => {
    mermaidCounter++;
    const uniqueKey = `mermaid-${Date.now()}-${mermaidCounter}`;
    const cleanCode = unescapeHtml(code.trim());
    mermaidStore.set(uniqueKey, cleanCode);

    return `
      <div class="mermaid-wrapper" data-chart-key="${uniqueKey}">
        <div style="color:var(--text-muted);font-size:12.5px;display:flex;align-items:center;gap:6px;padding:20px 18px;">
          ${icon('loader-circle', { size: 15, className: 'spin-icon' })}
          <span>${escapeHtml(t('article.mermaidParsing'))}</span>
        </div>
      </div>
    `;
  });

  el.articleBody.innerHTML = `<div class="markdown-body">${propertiesHtml}${html}</div>`;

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

// 资源与图片 URL 智能解析器：相对当前文档目录 -> /raw 静态服务地址（自动消除重复目录段）
function resolveAssetUrl(url) {
  if (!url) return '';
  const trimmed = url.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }
  if (trimmed.startsWith('/raw/')) {
    return trimmed;
  }

  // 若处于单篇或专栏只读分享模式，所有相对静态资源经由免密沙箱 /api/share/raw 加载
  // 安全边界：不再在图片 URL 拼接明文 passcode，依赖解锁后服务端签发的 HttpOnly 限域 Cookie
  if (state.isShareMode && state.shareId) {
    const relFile = trimmed.replace(/^\.\//, '');
    const subParam = state.sharedActiveSubpath ? '&subpath=' + encodeURIComponent(state.sharedActiveSubpath) : '';
    return `/api/share/raw?id=${encodeURIComponent(state.shareId)}&file=${encodeURIComponent(relFile)}${subParam}`;
  }

  const repoPrefix = '/' + (state.currentRepo?.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
  let fullRoute;

  if (trimmed.startsWith('/')) {
    // 绝对路径：如果已经带了当前仓库前缀，则直接保留；否则拼接当前仓库前缀
    if (repoPrefix && (trimmed === repoPrefix || trimmed.startsWith(repoPrefix + '/'))) {
      fullRoute = normalizePath(trimmed);
    } else {
      fullRoute = normalizePath(`${repoPrefix}/${trimmed.replace(/^\/+/, '')}`);
    }
  } else {
    // 相对路径：基于当前文档所在目录进行相对计算并消除目录重叠
    let curPath = state.currentDoc?.path || state.currentPath || '';
    let currentDir;
    if (/\.[a-zA-Z0-9]+$/.test(curPath)) {
      currentDir = curPath.substring(0, curPath.lastIndexOf('/'));
    } else {
      currentDir = curPath.replace(/\/+$/, '');
    }
    if (!currentDir) currentDir = repoPrefix || '';

    const stripped = trimmed.replace(/^\.\//, '');
    fullRoute = normalizePath(mergeOverlappingPaths(currentDir, stripped));
  }

  return '/raw' + fullRoute;
}

// 智能图片链接处理：自动将相对图片路径改写为 /raw 地址，支持懒加载与点击放大
function resolveMarkdownImages() {
  const t = window.t || ((k) => k);
  el.articleBody.querySelectorAll('.markdown-body img').forEach(img => {
    const src = img.getAttribute('src');
    if (!src) return;
    const resolved = resolveAssetUrl(src);
    if (resolved && resolved !== src) {
      img.setAttribute('src', resolved);
    }
    img.setAttribute('loading', 'lazy');
    const alt = img.getAttribute('alt');
    img.setAttribute('title', alt ? t('article.imgZoomHintWithAlt', { alt }) : t('article.imgZoomHint'));

    img.addEventListener('click', () => {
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
  const cleanHash = decodeURIComponent(hash.replace(/^#/, ''));
  if (!cleanHash) return;

  let target = document.getElementById(cleanHash);
  if (!target && el.articleBody) {
    const headings = Array.from(el.articleBody.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    target = headings.find(h => {
      const text = h.textContent.trim().toLowerCase();
      const targetClean = cleanHash.toLowerCase();
      return text === targetClean || h.id.toLowerCase() === targetClean || text.replace(/^[0-9一二三四五六七八九十\.\s、]+/, '').trim() === targetClean;
    });
  }

  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// Markdown 文档内链全量智能拦截器：处理绝对/相对路径、上级 ../ 跳转、文档缺省扩展名与纯锚点
function interceptMarkdownLinks() {
  el.articleBody.querySelectorAll('.markdown-body a').forEach(a => {
    const href = a.getAttribute('href');
    if (!href) return;

    // 1. 外部协议直接新标签页打开
    if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:') || href.startsWith('tel:')) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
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

      // 拆分 path 与 hash 锚点
      const [rawPath, hashPart] = href.split('#');

      if (!rawPath && hashPart) {
        scrollToAnchor('#' + hashPart);
        return;
      }

      let targetRoute = smartResolveMarkdownRoute(rawPath);
      if (!targetRoute) return;

      // 3. 检查是否为非文档类静态资源（如图片、压缩包、音视频等），PDF 走站内阅读器
      const ext = targetRoute.substring(targetRoute.lastIndexOf('.')).toLowerCase();
      const assetExts = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.zip', '.tar', '.gz', '.rar', '.7z', '.mp4', '.mp3'];
      if (assetExts.includes(ext)) {
        window.open('/raw' + targetRoute, '_blank');
        return;
      }

      routeTo(targetRoute, true);

      // 4. 若带有跨文档锚点，在文章加载后自动平滑滚动
      if (hashPart) {
        setTimeout(() => {
          scrollToAnchor('#' + hashPart);
        }, 250);
      }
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
      <div class="doc-properties-header" id="docPropertiesHeader" title="${escapeHtml(t('article.propertiesTitle'))}">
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

  header.addEventListener('click', () => {
    const isCollapsed = card.classList.toggle('is-collapsed');
    const toggleText = card.querySelector('.toggle-text');
    if (toggleText) {
      toggleText.textContent = isCollapsed ? t('common.expand') : t('common.collapse');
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

export function getLanguageInfo(filePath) {
  if (!filePath) return { lang: 'none', display: 'CODE' };
  const cleanPath = filePath.split('?')[0].split('#')[0];
  const filename = cleanPath.substring(cleanPath.lastIndexOf('/') + 1).toLowerCase();

  if (filename === 'dockerfile' || filename.startsWith('dockerfile.')) {
    return { lang: 'dockerfile', display: 'DOCKER' };
  }
  if (filename === 'makefile' || filename === 'gnumakefile') {
    return { lang: 'makefile', display: 'MAKE' };
  }
  if (filename === 'jenkinsfile') {
    return { lang: 'groovy', display: 'GROOVY' };
  }

  const dotIndex = filename.lastIndexOf('.');
  const ext = dotIndex !== -1 ? filename.substring(dotIndex + 1) : filename;

  const extMap = {
    // 常用标记与配置
    yml: { lang: 'yaml', display: 'YAML' },
    yaml: { lang: 'yaml', display: 'YAML' },
    json: { lang: 'json', display: 'JSON' },
    toml: { lang: 'toml', display: 'TOML' },
    xml: { lang: 'xml', display: 'XML' },
    svg: { lang: 'svg', display: 'SVG' },
    html: { lang: 'html', display: 'HTML' },
    htm: { lang: 'html', display: 'HTML' },
    ini: { lang: 'ini', display: 'INI' },
    conf: { lang: 'ini', display: 'CONF' },
    properties: { lang: 'properties', display: 'PROPERTIES' },

    // 常见后端与系统语言
    java: { lang: 'java', display: 'JAVA' },
    py: { lang: 'python', display: 'PYTHON' },
    go: { lang: 'go', display: 'GO' },
    rs: { lang: 'rust', display: 'RUST' },
    rust: { lang: 'rust', display: 'RUST' },
    c: { lang: 'c', display: 'C' },
    h: { lang: 'c', display: 'C' },
    cpp: { lang: 'cpp', display: 'C++' },
    hpp: { lang: 'cpp', display: 'C++' },
    cc: { lang: 'cpp', display: 'C++' },
    cs: { lang: 'csharp', display: 'C#' },
    csharp: { lang: 'csharp', display: 'C#' },
    kt: { lang: 'kotlin', display: 'KOTLIN' },
    kts: { lang: 'kotlin', display: 'KOTLIN' },
    scala: { lang: 'scala', display: 'SCALA' },
    proto: { lang: 'protobuf', display: 'PROTOBUF' },
    protobuf: { lang: 'protobuf', display: 'PROTOBUF' },
    gradle: { lang: 'groovy', display: 'GRADLE' },

    // 运维、脚本与数据库
    sh: { lang: 'bash', display: 'SHELL' },
    bash: { lang: 'bash', display: 'BASH' },
    zsh: { lang: 'bash', display: 'ZSH' },
    shell: { lang: 'bash', display: 'SHELL' },
    sql: { lang: 'sql', display: 'SQL' },
    docker: { lang: 'dockerfile', display: 'DOCKER' },
    dockerfile: { lang: 'dockerfile', display: 'DOCKER' },

    // 前端语言
    js: { lang: 'javascript', display: 'JAVASCRIPT' },
    javascript: { lang: 'javascript', display: 'JAVASCRIPT' },
    jsx: { lang: 'javascript', display: 'JSX' },
    mjs: { lang: 'javascript', display: 'JAVASCRIPT' },
    cjs: { lang: 'javascript', display: 'JAVASCRIPT' },
    ts: { lang: 'typescript', display: 'TYPESCRIPT' },
    typescript: { lang: 'typescript', display: 'TYPESCRIPT' },
    tsx: { lang: 'typescript', display: 'TSX' },
    css: { lang: 'css', display: 'CSS' },
    scss: { lang: 'css', display: 'SCSS' },
    less: { lang: 'css', display: 'LESS' },

    // 文档与纯文本
    md: { lang: 'markdown', display: 'MARKDOWN' },
    markdown: { lang: 'markdown', display: 'MARKDOWN' },
    txt: { lang: 'none', display: 'TEXT' },
    csv: { lang: 'none', display: 'CSV' },
    log: { lang: 'none', display: 'LOG' }
  };

  if (ext && extMap[ext]) {
    return extMap[ext];
  }
  return { lang: ext || 'none', display: (ext || 'CODE').toUpperCase() };
}

const CODE_AUTO_COLLAPSE_LINES = 18;

export function enhanceCodeBlocksAsync(defaultCollapsed = true) {
  const pres = Array.from(el.articleBody.querySelectorAll('pre:not([data-enhanced="true"])'));
  if (pres.length === 0) return;

  const immediateHighlightQueue = [];

  pres.forEach(pre => {
    pre.setAttribute('data-enhanced', 'true');
    const code = pre.querySelector('code');
    let lang = 'CODE';
    if (code) {
      const cls = code.className || '';
      const match = cls.match(/language-([\w-]+)/);
      if (match) {
        const l = match[1].toLowerCase();
        const info = getLanguageInfo('.' + l);
        lang = info.display || l.toUpperCase();
      }
    }

    const rawText = (code || pre).textContent || '';
    const lineCount = rawText ? rawText.replace(/\n$/, '').split('\n').length : 1;
    const shouldCollapse = defaultCollapsed && lineCount > CODE_AUTO_COLLAPSE_LINES;

    const wrapper = document.createElement('div');
    wrapper.className = 'code-block-wrapper';
    if (shouldCollapse) {
      wrapper.classList.add('is-collapsed');
    } else {
      immediateHighlightQueue.push(pre);
    }
    pre.parentNode.insertBefore(wrapper, pre);

    const headerBar = document.createElement('div');
    headerBar.className = 'code-header-bar';
    headerBar.setAttribute('role', 'button');
    headerBar.setAttribute('tabindex', '0');
    const t = window.t || ((k) => k);
    headerBar.setAttribute('title', shouldCollapse ? t('article.expandCode') : t('article.collapseCode'));
    headerBar.innerHTML = `
      <div class="code-header-left">
        <span class="code-lang-tag">${lang}</span>
        <span class="code-lines-badge">${lineCount} ${t('article.lines')}</span>
      </div>
      <div class="code-header-actions">
        <button class="code-toggle-btn" type="button" aria-expanded="${!shouldCollapse}" title="${shouldCollapse ? t('article.expandCode') : t('article.collapseCode')}">
          ${icon('chevron-down', { size: 13, strokeWidth: 2.5, className: 'code-toggle-icon' })}
          <span class="code-toggle-text">${shouldCollapse ? t('article.expand') : t('article.collapse')}</span>
        </button>
        <button class="code-copy-btn" type="button" title="${t('article.copyCodeTitle')}">
          ${SVG_ICONS.copy}
          <span>${t('article.copyCode')}</span>
        </button>
      </div>
    `;

    const toggleBtn = headerBar.querySelector('.code-toggle-btn');
    const toggleText = headerBar.querySelector('.code-toggle-text');
    const copyBtn = headerBar.querySelector('.code-copy-btn');

    function toggleCollapse() {
      const isCollapsed = wrapper.classList.toggle('is-collapsed');
      if (isCollapsed) {
        toggleBtn.setAttribute('aria-expanded', 'false');
        toggleBtn.title = t('article.expandCode');
        toggleText.textContent = t('article.expand');
      } else {
        toggleBtn.setAttribute('aria-expanded', 'true');
        toggleBtn.title = t('article.collapseCode');
        toggleText.textContent = t('article.collapse');
        if (window.Prism && code && !code.dataset.highlighted) {
          try {
            Prism.highlightElement(code);
            code.dataset.highlighted = 'true';
          } catch (e) {}
        }
      }
    }

    headerBar.addEventListener('click', (e) => {
      if (e.target.closest('.code-copy-btn')) return;
      toggleCollapse();
    });

    headerBar.addEventListener('keydown', (e) => {
      if (e.target.closest('.code-copy-btn')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleCollapse();
      }
    });

    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await copyTextToClipboard((code || pre).innerText);
      copyBtn.innerHTML = `${SVG_ICONS.check} <span style="color:#10b981;">${t('article.codeCopied')}</span>`;
      setTimeout(() => {
        copyBtn.innerHTML = `${SVG_ICONS.copy} <span>${t('article.copyCode')}</span>`;
      }, 2000);
    });

    wrapper.appendChild(headerBar);
    wrapper.appendChild(pre);
  });

  let idx = 0;
  function highlightNextChunk() {
    const deadline = performance.now() + 14;
    while (idx < immediateHighlightQueue.length && performance.now() < deadline) {
      const pre = immediateHighlightQueue[idx];
      const code = pre.querySelector('code');
      if (window.Prism && code && !code.dataset.highlighted) {
        try {
          Prism.highlightElement(code);
          code.dataset.highlighted = 'true';
        } catch (e) {}
      }
      idx++;
    }
    if (idx < immediateHighlightQueue.length) {
      if (window.requestIdleCallback) {
        requestIdleCallback(highlightNextChunk);
      } else {
        setTimeout(highlightNextChunk, 16);
      }
    }
  }
  highlightNextChunk();
}
