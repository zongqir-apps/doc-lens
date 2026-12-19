import { SVG_ICONS } from './icons.js';
import { enhanceCodeBlocksAsync, getLanguageInfo } from './markdown.js';
import { showPwaToast } from './pwa.js';
import { el, state } from './state.js';
import { copyTextToClipboard, escapeHtml } from './utils.js';

export function renderErrorDocument(path, errorMsg) {
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  el.articleBody.innerHTML = `
    <div style="padding:48px 16px;text-align:center;background:var(--bg-surface);border:1px solid var(--border-default);border-radius:var(--radius-lg);margin-top:16px;">
      <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="1.8" style="margin-bottom:12px;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
      <h3 style="font-size:17px;font-weight:600;color:var(--text-primary);margin-bottom:8px;">文档未找到或读取异常</h3>
      <p style="font-size:13px;color:var(--text-secondary);max-width:440px;margin:0 auto 14px;line-height:1.5;">${escapeHtml(errorMsg)}</p>
      <div style="font-family:var(--font-mono);font-size:11.5px;color:var(--text-muted);background:var(--bg-subtle);display:inline-block;padding:5px 12px;border-radius:var(--radius-sm);word-break:break-all;">${escapeHtml(path)}</div>
    </div>
  `;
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

export function renderHtmlDoc(path, content) {
  if (el.tocList) el.tocList.innerHTML = '';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '';
  if (el.tocLevelCtrl) el.tocLevelCtrl.style.display = 'none';
  if (el.mobileTocLevelCtrl) el.mobileTocLevelCtrl.style.display = 'none';
  const rawUrl = '/raw' + path;
  const safeRawUrl = escapeHtml(rawUrl);
  el.articleBody.innerHTML = `
    <div style="margin-bottom:14px;display:flex;gap:10px;">
      <button class="btn btn-primary" id="viewRenderBtn">${SVG_ICONS.html}<span>安全沙箱预览</span></button>
      <button class="btn" id="viewSourceBtn">${SVG_ICONS.code}<span>查看网页源码</span></button>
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
    document.getElementById('htmlContainer').innerHTML = `<pre style="max-height:75vh;"><code class="language-html">${escapeHtml(content)}</code></pre>`;
    if (window.Prism) Prism.highlightAll();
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
    <pre style="max-height:80vh;"><code class="language-${info.lang}">${escapeHtml(content)}</code></pre>
  `;
  enhanceCodeBlocksAsync(false);
}

export async function copyContextForAgent(doc, selectedQuote = '', triggerBtn = null) {
  const t = window.t || ((k) => k);
  const repoName = (doc && doc.repo_name) || (state.currentRepo && state.currentRepo.Name) || '';
  const relPath = (doc && (doc.rel_path || doc.path)) || state.currentPath || '';
  const docUrl = window.location.href;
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
