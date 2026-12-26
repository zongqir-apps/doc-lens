import { icon, SVG_ICONS } from './icons.js';
import { el } from './state.js';
import { copyTextToClipboard, escapeHtml } from './utils.js';
import { ensurePrismLoaded } from './vendor-loader.js';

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
    sh: { lang: 'bash', display: 'SHELL' },
    bash: { lang: 'bash', display: 'BASH' },
    zsh: { lang: 'bash', display: 'ZSH' },
    shell: { lang: 'bash', display: 'SHELL' },
    sql: { lang: 'sql', display: 'SQL' },
    docker: { lang: 'dockerfile', display: 'DOCKER' },
    dockerfile: { lang: 'dockerfile', display: 'DOCKER' },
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
    md: { lang: 'markdown', display: 'MARKDOWN' },
    markdown: { lang: 'markdown', display: 'MARKDOWN' },
    txt: { lang: 'none', display: 'TEXT' },
    csv: { lang: 'none', display: 'CSV' },
    log: { lang: 'none', display: 'LOG' }
  };

  if (ext && extMap[ext]) {
    return extMap[ext];
  }
  const safeExt = /^[a-z0-9_-]+$/i.test(ext || '') ? ext.toLowerCase() : 'none';
  return { lang: safeExt, display: safeExt === 'none' ? 'CODE' : safeExt.toUpperCase() };
}

export function enhanceCodeBlocksAsync(defaultCollapsed = true) {
  if (!el.articleBody) return;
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
    const lines = rawText ? rawText.replace(/\n$/, '').split('\n') : [''];
    const lineCount = lines.length;
    const maxLineLen = lines.reduce((m, line) => Math.max(m, line.length), 0);
    const shouldCollapse = Boolean(defaultCollapsed);

    const wrapper = document.createElement('div');
    wrapper.className = 'code-block-wrapper';
    if (maxLineLen >= 72) {
      wrapper.classList.add('is-wide-code');
    }
    if (shouldCollapse) {
      wrapper.classList.add('is-collapsed');
    } else {
      immediateHighlightQueue.push(pre);
    }
    pre.parentNode.insertBefore(wrapper, pre);

    const headerBar = document.createElement('div');
    headerBar.className = 'code-header-bar';
    const t = window.t || ((k) => k);
    headerBar.setAttribute('title', shouldCollapse ? t('article.expandCode') : t('article.collapseCode'));
    headerBar.innerHTML = `
      <div class="code-header-left">
        <span class="code-lang-tag">${escapeHtml(lang)}</span>
        <span class="code-lines-badge">${lineCount} ${escapeHtml(t('article.lines'))}</span>
      </div>
      <div class="code-header-actions">
        <button class="code-toggle-btn" type="button" aria-expanded="${!shouldCollapse}" title="${escapeHtml(shouldCollapse ? t('article.expandCode') : t('article.collapseCode'))}">
          ${icon('chevron-down', { size: 13, strokeWidth: 2.5, className: 'code-toggle-icon' })}
          <span class="code-toggle-text">${escapeHtml(shouldCollapse ? t('article.expand') : t('article.collapse'))}</span>
        </button>
        <button class="code-copy-btn" type="button" title="${escapeHtml(t('article.copyCodeTitle'))}">
          ${SVG_ICONS.copy}
          <span>${escapeHtml(t('article.copyCode'))}</span>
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
        if (code && !code.dataset.highlighted) {
          const runHighlight = () => {
            if (!window.Prism || code.dataset.highlighted) return;
            try {
              window.Prism.highlightElement(code);
              code.dataset.highlighted = 'true';
            } catch (e) {}
          };
          if (window.Prism) {
            runHighlight();
          } else {
            ensurePrismLoaded().then(runHighlight).catch(() => {});
          }
        }
      }
    }

    headerBar.addEventListener('click', (e) => {
      if (e.target.closest('.code-copy-btn') || e.target.closest('.code-toggle-btn')) return;
      toggleCollapse();
    });

    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCollapse();
    });

    let copyTimer = null;
    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const copied = await copyTextToClipboard((code || pre).textContent || '');
      if (!copied) return;
      if (copyTimer) clearTimeout(copyTimer);
      copyBtn.innerHTML = `${SVG_ICONS.check} <span style="color:#10b981;">${escapeHtml(t('article.codeCopied'))}</span>`;
      copyTimer = setTimeout(() => {
        copyTimer = null;
        copyBtn.innerHTML = `${SVG_ICONS.copy} <span>${escapeHtml(t('article.copyCode'))}</span>`;
      }, 2000);
    });

    wrapper.appendChild(headerBar);
    wrapper.appendChild(pre);
  });

  if (immediateHighlightQueue.length === 0) return;

  let idx = 0;
  function highlightNextChunk() {
    const deadline = performance.now() + 14;
    while (idx < immediateHighlightQueue.length && performance.now() < deadline) {
      const pre = immediateHighlightQueue[idx];
      const code = pre.querySelector('code');
      if (window.Prism && code && !code.dataset.highlighted) {
        try {
          window.Prism.highlightElement(code);
          code.dataset.highlighted = 'true';
        } catch (e) {}
      }
      idx++;
    }
    if (idx < immediateHighlightQueue.length) {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(highlightNextChunk);
      } else {
        setTimeout(highlightNextChunk, 16);
      }
    }
  }

  if (window.Prism) {
    highlightNextChunk();
  } else {
    ensurePrismLoaded().then((ok) => {
      if (ok) highlightNextChunk();
    }).catch(() => {});
  }
}
