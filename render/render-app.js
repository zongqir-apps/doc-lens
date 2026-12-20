// ==========================================================================
// 通用纯 Markdown / Mermaid / 代码块渲染壳入口（与宿主完全解耦）
// ==========================================================================

import { icon, initLucideIcons, SVG_ICONS } from '../web/js/modules/icons.js';
import { enhanceCodeBlocksAsync } from '../web/js/modules/markdown-code.js';
import MarkdownItGitHubAlerts from '../web/js/modules/markdown-it-github-alerts.js';
import {
  extractMathPlaceholders,
  fixBrokenEmphasis,
  parseYamlFrontmatter,
  sanitizeRenderedHtml,
  stripFrontmatterBlock
} from '../web/js/modules/sanitize.js';
import { el } from '../web/js/modules/state.js';
import { escapeHtml, safeDecodeURIComponent, setClipboardProvider } from '../web/js/modules/utils.js';
import { initRenderLightbox, openImageLightbox } from './render-lightbox.js';
import { clearMermaidStore, rerenderMermaidForTheme, setMermaidCode, setupMermaidRendering } from './render-mermaid.js';
import {
  applyRenderStyling,
  callHostRpc,
  hasHostParent,
  initRenderProtocol,
  postToHost,
  scheduleHeadingOffsets
} from './render-protocol.js';

const I18N_DICT = {
  zh: {
    'article.expandCode': '点击展开代码',
    'article.collapseCode': '点击折叠代码',
    'article.lines': '行',
    'article.expand': '展开',
    'article.collapse': '折叠',
    'article.copyCodeTitle': '复制代码',
    'article.copyCode': '复制',
    'article.codeCopied': '已复制',
    'article.mermaidParsing': '正在解析图表...',
    'article.propertiesTitle': '文档属性',
    'article.viewRawYaml': '查看原始 YAML',
    'article.hideRawYaml': '隐藏原始 YAML',
    'article.imgZoomHint': '点击放大查看',
    'article.imgZoomHintWithAlt': '点击放大查看：{alt}',
    'common.expand': '展开',
    'common.collapse': '收起'
  },
  en: {
    'article.expandCode': 'Expand code block',
    'article.collapseCode': 'Collapse code block',
    'article.lines': 'lines',
    'article.expand': 'Expand',
    'article.collapse': 'Collapse',
    'article.copyCodeTitle': 'Copy code',
    'article.copyCode': 'Copy',
    'article.codeCopied': 'Copied',
    'article.mermaidParsing': 'Rendering diagram...',
    'article.propertiesTitle': 'Properties',
    'article.viewRawYaml': 'View raw YAML',
    'article.hideRawYaml': 'Hide raw YAML',
    'article.imgZoomHint': 'Click to zoom',
    'article.imgZoomHintWithAlt': 'Click to zoom: {alt}',
    'common.expand': 'Expand',
    'common.collapse': 'Collapse'
  }
};

let currentLang = 'zh';
let currentIsDark = false;
let currentAutoHeight = false;
let currentPublicOrigin = '';
let mdParser = null;
let articleResizeObserver = null;
let renderSeq = 0;
const mathStore = new Map();
const mathHtmlCache = new Map();
const MAX_MATH_CACHE_ENTRIES = 200;

function sanitizeMathMl(rawHtml) {
  if (typeof rawHtml !== 'string' || !rawHtml) return '';
  if (typeof window === 'undefined' || !window.DOMPurify || typeof window.DOMPurify.sanitize !== 'function') {
    return '';
  }
  const clean = window.DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { mathMl: true, html: true },
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['id', 'name'],
    SANITIZE_NAMED_PROPS: true
  });
  return clean && clean.includes('<math') ? clean : '';
}

function setMathCache(key, html) {
  if (mathHtmlCache.has(key)) mathHtmlCache.delete(key);
  mathHtmlCache.set(key, html);
  if (mathHtmlCache.size > MAX_MATH_CACHE_ENTRIES) {
    const oldestKey = mathHtmlCache.keys().next().value;
    if (oldestKey !== undefined) mathHtmlCache.delete(oldestKey);
  }
}

function installTranslator() {
  window.t = (key, vars) => {
    const table = I18N_DICT[currentLang] || I18N_DICT.zh;
    let out = table[key] || I18N_DICT.zh[key] || key;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
      }
    }
    return out;
  };
}

function initParser() {
  if (!window.markdownit) return;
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

function buildPropertiesCardHtml(fm, rawYaml) {
  if (!fm || typeof fm !== 'object') return '';
  const keys = Object.keys(fm).filter((k) => fm[k] !== undefined && fm[k] !== null && fm[k] !== '');
  if (keys.length === 0) return '';

  const t = window.t || ((k) => k);
  const previewItems = [];
  if (Array.isArray(fm.tags) && fm.tags.length > 0) {
    const tags = fm.tags.slice(0, 3).map((tag) => `<span class="prop-preview-tag">${escapeHtml(String(tag))}</span>`).join('');
    previewItems.push(`<span class="prop-preview-tags">${tags}${fm.tags.length > 3 ? '<span class="prop-preview-more">...</span>' : ''}</span>`);
  } else if (fm.tag) {
    previewItems.push(`<span class="prop-preview-tag">${escapeHtml(String(fm.tag))}</span>`);
  }
  if (fm.author) previewItems.push(`<span class="prop-preview-meta"><span class="inline-meta-svg">${SVG_ICONS.user}</span>${escapeHtml(String(fm.author))}</span>`);
  if (fm.date) previewItems.push(`<span class="prop-preview-meta"><span class="inline-meta-svg">${SVG_ICONS.calendar}</span>${escapeHtml(String(fm.date))}</span>`);

  const rowsHtml = keys.map((key) => {
    const val = fm[key];
    let valHtml;
    if (Array.isArray(val)) {
      valHtml = val.length === 0
        ? '<span class="prop-empty">-</span>'
        : `<div class="prop-tags-list">${val.map((item) => `<span class="prop-pill-tag">${escapeHtml(String(item))}</span>`).join('')}</div>`;
    } else if (typeof val === 'string' && /^https?:\/\//i.test(val)) {
      valHtml = `<a href="${escapeHtml(val)}" target="_blank" rel="noopener noreferrer" class="prop-link">${escapeHtml(val)}</a>`;
    } else if (val !== null && typeof val === 'object') {
      valHtml = `<code class="prop-value-text">${escapeHtml(JSON.stringify(val))}</code>`;
    } else {
      valHtml = `<span class="prop-value-text">${escapeHtml(String(val))}</span>`;
    }
    return `<tr class="prop-row"><td class="prop-key">${escapeHtml(key)}</td><td class="prop-value">${valHtml}</td></tr>`;
  }).join('');

  return `
    <div class="doc-properties-card is-collapsed" id="docPropertiesCard">
      <div class="doc-properties-header" id="docPropertiesHeader" role="button" tabindex="0" aria-expanded="false">
        <div class="doc-properties-title">
          <span class="doc-properties-icon">${SVG_ICONS.properties}</span>
          <span>${escapeHtml(t('article.propertiesTitle'))}</span>
          <span class="doc-properties-count">${keys.length}</span>
        </div>
        ${previewItems.length ? `<div class="doc-properties-preview">${previewItems.join('')}</div>` : ''}
        <div class="doc-properties-toggle-btn">
          <span class="toggle-text">${escapeHtml(t('common.expand'))}</span>
          <span class="toggle-chevron">${SVG_ICONS.chevronDown}</span>
        </div>
      </div>
      <div class="doc-properties-body" id="docPropertiesBody">
        <table class="doc-properties-table"><tbody>${rowsHtml}</tbody></table>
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

function bindPropertiesCardEvents() {
  const card = document.getElementById('docPropertiesCard');
  const header = document.getElementById('docPropertiesHeader');
  if (!card || !header) return;
  const t = window.t || ((k) => k);
  const toggleProps = () => {
    const isCollapsed = card.classList.toggle('is-collapsed');
    header.setAttribute('aria-expanded', String(!isCollapsed));
    const txt = card.querySelector('.toggle-text');
    if (txt) txt.textContent = isCollapsed ? t('common.expand') : t('common.collapse');
  };
  header.addEventListener('click', toggleProps);
  header.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleProps();
    }
  });
  const rawBtn = document.getElementById('propRawToggleBtn');
  const rawWrap = document.getElementById('propRawYamlWrapper');
  rawBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const hidden = rawWrap.style.display === 'none';
    rawWrap.style.display = hidden ? 'block' : 'none';
    rawBtn.textContent = hidden ? t('article.hideRawYaml') : t('article.viewRawYaml');
  });
}

function hydrateMathPlaceholders(container, seq) {
  if (!container || mathStore.size === 0 || typeof document.createTreeWalker !== 'function') return;
  const tokenRe = /DOCLENS(MATHBLOCK|MATHINLINE)(\d+)END/g;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const val = node.nodeValue || '';
      if (!val.includes('DOCLENSMATH')) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || p.closest('code, pre, script, style, .doc-properties-card')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const textNodes = [];
  let cur;
  while ((cur = walker.nextNode())) textNodes.push(cur);

  const blockNodes = [];
  const pending = [];
  for (const textNode of textNodes) {
    const val = textNode.nodeValue || '';
    tokenRe.lastIndex = 0;
    let match;
    let lastIndex = 0;
    let changed = false;
    const frag = document.createDocumentFragment();
    while ((match = tokenRe.exec(val)) !== null) {
      const entry = mathStore.get(match[2]);
      if (!entry) continue;
      changed = true;
      if (match.index > lastIndex) frag.appendChild(document.createTextNode(val.slice(lastIndex, match.index)));
      const isBlock = match[1] === 'MATHBLOCK';
      const display = Boolean(entry.display);
      const cacheKey = `${display ? 'D' : 'I'}:${entry.tex}`;
      const node = document.createElement(isBlock ? 'div' : 'span');
      node.className = isBlock ? 'doclens-math-block' : 'doclens-math-inline';
      node.dataset.mathKey = match[2];
      if (window.katex && typeof window.katex.render === 'function') {
        try {
          window.katex.render(entry.tex, node, { displayMode: display, throwOnError: false, strict: false, trust: false });
          node.classList.add('is-rendered');
        } catch (_) {
          node.textContent = entry.tex;
        }
      } else {
        const cached = mathHtmlCache.get(cacheKey);
        if (cached) {
          node.innerHTML = cached;
          node.classList.add('is-rendered');
        } else {
          node.textContent = entry.tex;
          pending.push({ key: match[2], cacheKey, tex: entry.tex, display, node });
        }
      }
      frag.appendChild(node);
      if (isBlock) blockNodes.push(node);
      lastIndex = match.index + match[0].length;
    }
    if (!changed) continue;
    if (lastIndex < val.length) frag.appendChild(document.createTextNode(val.slice(lastIndex)));
    textNode.parentNode.replaceChild(frag, textNode);
  }
  for (const node of blockNodes) {
    const parent = node.parentElement;
    if (parent && parent.tagName === 'P') {
      const meaningful = Array.from(parent.childNodes).filter((n) => n.nodeType !== Node.TEXT_NODE || n.nodeValue.trim() !== '');
      if (meaningful.length === 1 && meaningful[0] === node && parent.parentNode) {
        parent.parentNode.replaceChild(node, parent);
      }
    }
  }
  if (pending.length > 0 && hasHostParent()) {
    callHostRpc('renderMath', {
      items: pending.map(({ key, tex, display }) => ({ key, tex, display }))
    }).then((res) => {
      if (seq !== renderSeq || !res || typeof res !== 'object' || !res.rendered || typeof res.rendered !== 'object') {
        return;
      }
      let updated = false;
      for (const item of pending) {
        const rawHtml = res.rendered[item.key];
        if (typeof rawHtml !== 'string' || !rawHtml) continue;
        const safe = sanitizeMathMl(rawHtml);
        if (!safe) continue;
        setMathCache(item.cacheKey, safe);
        if (item.node.isConnected) {
          item.node.innerHTML = safe;
          item.node.classList.add('is-rendered');
          updated = true;
        }
      }
      if (updated) notifyLayout();
    }).catch(() => {
      // Host without renderMath keeps immediate monospace TeX fallback.
    });
  }
}

function hydrateMermaidBlocks(container) {
  if (!container) return;
  const t = window.t || ((k) => k);
  let counter = 0;
  for (const codeEl of Array.from(container.querySelectorAll('pre > code.language-mermaid'))) {
    const preEl = codeEl.parentElement;
    if (!preEl || !preEl.parentNode) continue;
    counter += 1;
    const key = `mermaid-${Date.now()}-${counter}`;
    setMermaidCode(key, (codeEl.textContent || '').trim());
    const wrapper = document.createElement('div');
    wrapper.className = 'mermaid-wrapper';
    wrapper.dataset.chartKey = key;
    wrapper.innerHTML = `<div style="color:var(--text-muted);font-size:12.5px;display:flex;align-items:center;gap:6px;padding:20px 18px;">${icon('loader-circle', { size: 15, className: 'spin-icon' })}<span>${escapeHtml(t('article.mermaidParsing'))}</span></div>`;
    preEl.parentNode.replaceChild(wrapper, preEl);
  }
}

function resolveImages(container, inlineImages) {
  if (!container) return;
  const t = window.t || ((k) => k);
  const imgMap = (inlineImages && typeof inlineImages === 'object') ? inlineImages : null;
  const queue = [];
  let active = 0;

  const pump = () => {
    while (active < 3 && queue.length > 0) {
      const job = queue.shift();
      active += 1;
      callHostRpc('rawImage', { path: job.rawPath })
        .then((res) => {
          if (res && res.dataUrl) job.img.setAttribute('src', res.dataUrl);
          else job.fallback(res && res.tooLarge ? '图片超过 1.5MB，点击查看原图' : '无法加载此图片');
        })
        .catch(() => job.fallback('图片加载失败'))
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  };

  container.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src');
    if (!src) return;
    const alt = img.getAttribute('alt') || '';
    img.setAttribute('title', alt ? t('article.imgZoomHintWithAlt', { alt }) : t('article.imgZoomHint'));
    img.addEventListener('click', (e) => {
      if (img.closest('a') || !img.src) return;
      e.stopPropagation();
      openImageLightbox(img.src, alt);
    });

    if (imgMap) {
      const stripped = src.replace(/^\.\//, '');
      const decoded = safeDecodeURIComponent(src);
      const inlined = imgMap[src] || imgMap[stripped] || imgMap[decoded] || imgMap[decoded.replace(/^\.\//, '')];
      if (inlined) {
        img.setAttribute('src', inlined);
        return;
      }
    }

    if (src.startsWith('/raw/') && hasHostParent()) {
      img.removeAttribute('src');
      const fallback = (label) => {
        img.style.display = 'none';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'render-img-fallback';
        btn.innerHTML = `${icon('image', { size: 14 })}<span>${escapeHtml(label)}</span>`;
        btn.addEventListener('click', () => {
          const url = currentPublicOrigin ? `${currentPublicOrigin}${src}` : src;
          postToHost('doclens:openExternal', { url });
        });
        img.parentNode?.insertBefore(btn, img);
      };
      queue.push({ img, rawPath: src, fallback });
    } else if (/^(https?:|data:|blob:)/i.test(src)) {
      img.setAttribute('loading', 'lazy');
    }
  });
  if (queue.length > 0) pump();
}

function slugifyHeadingText(text, usedCounts) {
  const base = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
  const count = usedCounts.get(base) || 0;
  usedCounts.set(base, count + 1);
  return count === 0 ? base : `${base}-${count + 1}`;
}

function assignHeadingSlugs(container) {
  if (!container) return;
  const used = new Map();
  container.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
    const slug = slugifyHeadingText(h.textContent || '', used);
    h.dataset.headingSlug = slug;
  });
}

function interceptLinks(container) {
  if (!container) return;
  container.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (!href) return;
    if (/^(https?:|mailto:|tel:)/i.test(href)) {
      a.addEventListener('click', (e) => {
        if (!hasHostParent()) return;
        e.preventDefault();
        postToHost('doclens:openExternal', { url: href });
      });
      if (!hasHostParent()) {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      }
      return;
    }
    if (href.startsWith('#')) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const rawSlug = safeDecodeURIComponent(href.slice(1)).trim().toLowerCase();
        if (!rawSlug) return;
        const normalizedSlug = slugifyHeadingText(rawSlug, new Map());
        const headings = container.querySelectorAll('h1, h2, h3, h4, h5, h6');
        let target = null;
        for (const h of headings) {
          const cur = (h.dataset.headingSlug || '').toLowerCase();
          if (cur === rawSlug || cur === normalizedSlug) {
            target = h;
            break;
          }
        }
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  });
}

function notifyLayout() {
  const body = document.getElementById('articleBody');
  const scrollRoot = document.getElementById('renderScroll');
  scheduleHeadingOffsets(body, scrollRoot);
}

function applyThemePayload(payload) {
  const style = applyRenderStyling(payload, (mode) => {
    currentIsDark = mode === 'dark';
  });
  if (style.lang) currentLang = style.lang;
  if (style.autoHeight !== null) currentAutoHeight = style.autoHeight;
  const body = document.getElementById('articleBody');
  rerenderMermaidForTheme(body, currentIsDark, notifyLayout);
  notifyLayout();
}

function renderPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (typeof payload.publicOrigin === 'string') {
    currentPublicOrigin = payload.publicOrigin.trim().replace(/\/+$/, '');
  }
  const style = applyRenderStyling(payload, (mode) => {
    currentIsDark = mode === 'dark';
  });
  if (style.lang) currentLang = style.lang;
  if (style.autoHeight !== null) currentAutoHeight = style.autoHeight;

  const articleBody = document.getElementById('articleBody');
  const scrollRoot = document.getElementById('renderScroll');
  if (!articleBody) return;

  if (typeof payload.markdown !== 'string') {
    rerenderMermaidForTheme(articleBody, currentIsDark, notifyLayout);
    notifyLayout();
    return;
  }

  const seq = ++renderSeq;
  clearMermaidStore();
  mathStore.clear();

  let frontmatter = null;
  let rawYaml = '';
  let body = payload.markdown;
  if (payload.frontmatter && typeof payload.frontmatter === 'object' && Object.keys(payload.frontmatter).length > 0) {
    frontmatter = payload.frontmatter;
    rawYaml = typeof payload.rawYaml === 'string' ? payload.rawYaml : '';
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
  const html = mdParser ? sanitizeRenderedHtml(mdParser.render(preprocessed)) : `<pre>${escapeHtml(body)}</pre>`;

  articleBody.innerHTML = `<div class="markdown-body">${propertiesHtml}${html}</div>`;
  const mdContainer = articleBody.querySelector('.markdown-body');

  hydrateMathPlaceholders(mdContainer, seq);
  hydrateMermaidBlocks(mdContainer);
  assignHeadingSlugs(mdContainer);

  mdContainer?.querySelectorAll('table:not(.doc-properties-table)').forEach((tbl) => {
    if (!tbl.parentElement || tbl.parentElement.classList.contains('table-scroll-wrap')) return;
    const wrap = document.createElement('div');
    wrap.className = 'table-scroll-wrap';
    tbl.parentElement.insertBefore(wrap, tbl);
    wrap.appendChild(tbl);
  });

  bindPropertiesCardEvents();
  resolveImages(mdContainer, payload.inlineImages);
  interceptLinks(mdContainer);

  el.articleBody = articleBody;
  enhanceCodeBlocksAsync(true);
  setupMermaidRendering(mdContainer, {
    scrollRoot,
    autoHeight: currentAutoHeight,
    isDark: currentIsDark,
    onLayoutChange: notifyLayout
  });
  notifyLayout();
}

function bootstrap() {
  installTranslator();
  initParser();
  initLucideIcons();
  initRenderLightbox();

  if (hasHostParent()) {
    setClipboardProvider((text) => postToHost('doclens:copy', { text }));
  }

  const articleBody = document.getElementById('articleBody');
  el.articleBody = articleBody;

  if (articleBody && typeof ResizeObserver === 'function') {
    articleResizeObserver = new ResizeObserver(() => notifyLayout());
    articleResizeObserver.observe(articleBody);
  }

  window.DocLensRender = {
    render: renderPayload,
    setTheme: (theme) => applyThemePayload(typeof theme === 'string' ? { theme } : theme)
  };

  initRenderProtocol({
    onRender: renderPayload,
    onTheme: applyThemePayload
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
}
