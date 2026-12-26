import { icon, SVG_ICONS } from './icons.js';
import { enhanceCodeBlocksAsync, getLanguageInfo } from './markdown-code.js';
import { showPwaToast } from './pwa.js';
import { el, state } from './state.js';
import { saveDocScrollPos } from './user-state.js';
import { copyTextToClipboard, encodeRoutePath, escapeHtml } from './utils.js';
import { ensurePrismLoaded } from './vendor-loader.js';

export function renderErrorDocument(path, errorMsg) {
  const t = window.t || ((k) => k);
  if (el.articleContainer) el.articleContainer.classList.remove('is-dashboard');
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  if (typeof navigator !== 'undefined' && navigator.onLine === false && !state.isShareMode) {
    el.articleBody.innerHTML = `
      <div style="padding:48px 16px;text-align:center;background:var(--bg-surface);border:1px solid var(--border-default);border-radius:var(--radius-lg);margin-top:16px;">
        ${icon('wifi-off', { size: 42, strokeWidth: 1.8, color: '#f59e0b', style: 'margin-bottom:12px;' })}
        <h3 style="font-size:17px;font-weight:600;color:var(--text-primary);margin-bottom:8px;">${escapeHtml(t('pwa.offlineDocTitle'))}</h3>
        <p style="font-size:13px;color:var(--text-secondary);max-width:440px;margin:0 auto 14px;line-height:1.55;">${escapeHtml(t('pwa.offlineDocDesc'))}</p>
        <div style="font-family:var(--font-mono);font-size:11.5px;color:var(--text-muted);background:var(--bg-subtle);display:inline-block;padding:5px 12px;border-radius:var(--radius-sm);word-break:break-all;margin-bottom:18px;">${escapeHtml(path)}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="btn btn-primary" id="offlineErrorOpenShelfBtn">${icon('package', { size: 14 })}<span>${escapeHtml(t('pwa.openShelfBtn'))}</span></button>
          <button type="button" class="btn" id="offlineErrorRetryBtn">${icon('refresh-cw', { size: 14 })}<span>${escapeHtml(t('common.retry'))}</span></button>
        </div>
      </div>
    `;
    document.getElementById('offlineErrorOpenShelfBtn')?.addEventListener('click', () => {
      import('./pwa-offline.js').then((m) => m.openOfflineShelfModal()).catch(() => {});
    });
    document.getElementById('offlineErrorRetryBtn')?.addEventListener('click', () => window.location.reload());
  } else {
    el.articleBody.innerHTML = `
      <div style="padding:48px 16px;text-align:center;background:var(--bg-surface);border:1px solid var(--border-default);border-radius:var(--radius-lg);margin-top:16px;">
        ${icon('alert-circle', { size: 44, strokeWidth: 1.8, color: '#ef4444', style: 'margin-bottom:12px;' })}
        <h3 style="font-size:17px;font-weight:600;color:var(--text-primary);margin-bottom:8px;">${escapeHtml(t('article.docNotFoundTitle'))}</h3>
        <p style="font-size:13px;color:var(--text-secondary);max-width:440px;margin:0 auto 14px;line-height:1.5;">${escapeHtml(errorMsg)}</p>
        <div style="font-family:var(--font-mono);font-size:11.5px;color:var(--text-muted);background:var(--bg-subtle);display:inline-block;padding:5px 12px;border-radius:var(--radius-sm);word-break:break-all;">${escapeHtml(path)}</div>
      </div>
    `;
  }
  if (el.tocList) el.tocList.innerHTML = '';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '';
}

export function renderPdfDoc(rawUrl, title = '') {
  if (el.tocList) el.tocList.innerHTML = '';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '';
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
  const t = window.t || ((k) => k);
  const safeUrl = escapeHtml(rawUrl);
  const fileName = (title || 'document.pdf').split('/').pop();
  el.articleBody.innerHTML = `
    <div class="pdf-viewer-toolbar">
      <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">
        ${SVG_ICONS.externalLink}
        <span>${escapeHtml(t('article.openInNewTab'))}</span>
      </a>
      <a href="${safeUrl}" download="${escapeHtml(fileName)}" class="btn btn-sm">
        ${SVG_ICONS.download}
        <span>${escapeHtml(t('article.downloadPdf'))}</span>
      </a>
    </div>
    <iframe src="${safeUrl}" class="pdf-viewer-frame" title="${escapeHtml(fileName)}"></iframe>
  `;
}

export function renderHtmlDoc(path, content, overrideRawUrl = '') {
  if (el.tocList) el.tocList.innerHTML = '';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '';
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
  const t = window.t || ((k) => k);
  const rawUrl = overrideRawUrl || ('/raw' + encodeRoutePath(path));
  const safeRawUrl = escapeHtml(rawUrl);
  el.articleBody.innerHTML = `
    <div style="margin-bottom:14px;display:flex;gap:10px;">
      <button type="button" class="btn btn-primary" id="viewRenderBtn">${SVG_ICONS.html}<span>${escapeHtml(t('article.htmlSandboxPreview'))}</span></button>
      <button type="button" class="btn" id="viewSourceBtn">${SVG_ICONS.code}<span>${escapeHtml(t('article.htmlViewSource'))}</span></button>
    </div>
    <div id="htmlContainer">
      <iframe src="${safeRawUrl}" sandbox="allow-scripts allow-forms" style="width:100%;height:75vh;border:1px solid var(--border-default);border-radius:var(--radius-md);background:#ffffff;"></iframe>
    </div>
  `;

  document.getElementById('viewRenderBtn').addEventListener('click', () => {
    document.getElementById('htmlContainer').innerHTML = `<iframe src="${safeRawUrl}" sandbox="allow-scripts allow-forms" style="width:100%;height:75vh;border:1px solid var(--border-default);border-radius:var(--radius-md);background:#ffffff;"></iframe>`;
    document.getElementById('viewRenderBtn').className = 'btn btn-primary';
    document.getElementById('viewSourceBtn').className = 'btn';
  });

  document.getElementById('viewSourceBtn').addEventListener('click', () => {
    document.getElementById('htmlContainer').innerHTML = `<pre class="raw-source-pre" style="max-height:75vh;"><code class="language-html">${escapeHtml(content)}</code></pre>`;
    const runHtmlHighlight = () => {
      const codeEl = document.querySelector('#htmlContainer code');
      if (window.Prism && codeEl) {
        try { window.Prism.highlightElement(codeEl); } catch (_) {}
      }
    };
    if (window.Prism) runHtmlHighlight();
    else ensurePrismLoaded().then(runHtmlHighlight).catch(() => {});
    document.getElementById('viewSourceBtn').className = 'btn btn-primary';
    document.getElementById('viewRenderBtn').className = 'btn';
  });
}

export function renderCodeDoc(content, path) {
  if (el.tocList) el.tocList.innerHTML = '';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '';
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
  const info = getLanguageInfo(path);
  el.articleBody.innerHTML = `
    <pre style="max-height:80vh;"><code class="language-${escapeHtml(info.lang)}">${escapeHtml(content)}</code></pre>
  `;
  enhanceCodeBlocksAsync(false);
}

export async function copyContextForAgent(doc, selectedQuote = '', triggerBtn = null) {
  const t = window.t || ((k) => k);
  const repoName = (doc && doc.repo_name) || (state.currentRepo && state.currentRepo.Name) || '';
  const relPath = (doc && (doc.rel_path || doc.path)) || state.currentPath || '';
  const docUrl = (doc && doc.custom_url) || window.location.href;
  const lines = [];

  if (selectedQuote && selectedQuote.trim()) {
    lines.push(t('pwa.aiPromptQuoteHeader'));
    if (repoName) lines.push(t('pwa.aiPromptRepo', { val: repoName }));
    if (relPath) lines.push(t('pwa.aiPromptPath', { val: relPath }));
    lines.push(t('pwa.aiPromptUrl', { val: docUrl }));
    lines.push('');
    lines.push(`> ${selectedQuote.trim().replace(/\n/g, '\n> ')}`);
  } else {
    lines.push(t('pwa.aiPromptDocHeader'));
    if (repoName) lines.push(t('pwa.aiPromptRepo', { val: repoName }));
    if (relPath) lines.push(t('pwa.aiPromptPath', { val: relPath }));
    lines.push(t('pwa.aiPromptUrl', { val: docUrl }));
  }

  const ok = await copyTextToClipboard(lines.join('\n'));
  if (ok) {
    if (triggerBtn) {
      const copiedText = t('article.codeCopied');
      triggerBtn.classList.add('copy-success');
      triggerBtn.innerHTML = `${SVG_ICONS.check} <span class="btn-text-full" style="color:#10b981;">${copiedText}</span><span class="btn-text-short" style="color:#10b981;">${copiedText}</span>`;
      setTimeout(() => {
        triggerBtn.classList.remove('copy-success');
        triggerBtn.innerHTML = `${SVG_ICONS.sparkles} <span class="btn-text-full">${t('article.copyForAi')}</span><span class="btn-text-short">${t('article.copyForAiShort')}</span>`;
      }, 2000);
    }
    if (typeof showPwaToast === 'function') {
      showPwaToast(selectedQuote ? t('pwa.aiCopiedQuoteToast') : t('pwa.aiCopiedDocToast'), 2800);
    }
  } else if (typeof showPwaToast === 'function') {
    showPwaToast(t('pwa.copyFailToast'));
  }
  return ok;
}

// =========================================================================
// 阅读区滚动复位器：切换文档时坚决瞬间归零至最开头的最初阅读点，杜绝停留在底部的异常
// =========================================================================
let scrollResetGen = 0;

export function bumpDocScrollResetGen() {
  scrollResetGen += 1;
  return scrollResetGen;
}

export function resetDocScroll() {
  const gen = ++scrollResetGen;
  if (document.activeElement && typeof document.activeElement.blur === 'function') {
    try { document.activeElement.blur(); } catch (e) {}
  }

  if (el.contentArea) {
    el.contentArea.scrollTop = 0;
    el.contentArea.scrollLeft = 0;
  }
  if (typeof window !== 'undefined') {
    try { window.scrollTo(0, 0); } catch (e) {}
  }
  if (document.documentElement) {
    document.documentElement.scrollTop = 0;
  }
  if (document.body) {
    document.body.scrollTop = 0;
  }

  const forceTop = () => {
    if (gen !== scrollResetGen) return;
    if (!window.location.hash) {
      if (el.contentArea && el.contentArea.scrollTop !== 0) {
        el.contentArea.scrollTop = 0;
      }
      if (typeof window !== 'undefined' && window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      if (document.documentElement && document.documentElement.scrollTop !== 0) {
        document.documentElement.scrollTop = 0;
      }
      if (document.body && document.body.scrollTop !== 0) {
        document.body.scrollTop = 0;
      }
    }
  };

  requestAnimationFrame(() => {
    forceTop();
    requestAnimationFrame(forceTop);
  });
  setTimeout(forceTop, 30);
  setTimeout(forceTop, 100);
  setTimeout(forceTop, 250);
}

let progressTrackerBound = false;
let scrollSaveTimer = null;

export function updateReadingProgressUI() {
  const bar = document.getElementById('readingProgressBar');
  const fill = document.getElementById('readingProgressFill');
  if (!bar || !fill || !el.contentArea) return;
  const hasDoc = !!(state.currentDoc || state.currentShareDoc);
  const maxScroll = Math.max(0, el.contentArea.scrollHeight - el.contentArea.clientHeight);
  if (!hasDoc || maxScroll < 160) {
    bar.classList.remove('is-visible');
    fill.style.width = '0%';
    return;
  }
  const ratio = Math.min(1, Math.max(0, el.contentArea.scrollTop / maxScroll));
  bar.classList.add('is-visible');
  fill.style.width = (ratio * 100).toFixed(1) + '%';
}

export function captureCurrentDocScroll(syncNow = false) {
  if (state.isShareMode || !state.currentDoc || !state.currentPath || !el.contentArea) return;
  const maxScroll = Math.max(0, el.contentArea.scrollHeight - el.contentArea.clientHeight);
  const top = el.contentArea.scrollTop;
  const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, top / maxScroll)) : 0;
  saveDocScrollPos(state.currentPath, top, ratio, syncNow);
}

export function initReadingProgressTracker() {
  if (progressTrackerBound || !el.contentArea) return;
  progressTrackerBound = true;
  el.contentArea.addEventListener('scroll', () => {
    updateReadingProgressUI();
    if (state.isShareMode || !state.currentDoc || !state.currentPath) return;
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(() => captureCurrentDocScroll(false), 320);
  }, { passive: true });
}
