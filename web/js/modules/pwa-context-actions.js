import { playDocAudio } from './audio.js';
import { copyContextForAgent } from './doc-viewers.js';
import { isDirectoryFavorite, isFavorite, toggleDirFavorite, toggleFavorite } from './favorites.js';
import { addToListenQueue, isDocInListenQueue } from './listen-queue.js';
import { isLocalFolderActive } from './local-dir-provider.js';
import { openImageLightbox, openMermaidLightbox } from './mermaid-lightbox.js';
import { openDocMindmap } from './mindmap.js';
import { closeMobileSidebar, switchSidebarTab } from './preferences.js';
import { resolveDocMetaFromRoute } from './pwa-context-menu.js';
import { cacheCurrentDocOffline, cacheDirectoryOffline, cacheDocRouteOffline } from './pwa-offline.js';
import { canUseNativeShare, shareViaSystem, showPwaToast } from './pwa.js';
import { isCurrentDocRawMode, routeTo, toggleCurrentDocRawMode } from './reader.js';
import { openQuickSearchModal, switchSearchMode } from './search.js';
import { openShareModal } from './share-admin.js';
import { el, pwaState, state } from './state.js';
import { toggleDesktopSidebar } from './toc.js';
import { filterFileTree, renderFileTree, setDirExpanded } from './tree.js';
import { cleanDocTitle, copyTextToClipboard, safeDecodeURIComponent } from './utils.js';

function findTreeNodeByPath(relPath, root = state.treeData) {
  if (!root || !relPath) return null;
  const cleanTarget = String(relPath).replace(/^\/+|\/+$/g, '');
  if (!cleanTarget) return root;
  const walk = (node) => {
    if (!node) return null;
    const nodePath = String(node.path || '').replace(/^\/+|\/+$/g, '');
    if (nodePath === cleanTarget) return node;
    if (Array.isArray(node.children)) {
      for (const ch of node.children) {
        const found = walk(ch);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(root);
}

function setSubtreeExpanded(dirPath, expand = true) {
  if (!dirPath || !el.fileTree) return;
  const targetNode = findTreeNodeByPath(dirPath);
  if (!targetNode || !targetNode.is_dir) return;
  const repoId = state.currentRepo ? state.currentRepo.ID : '';
  const walkDirs = (node) => {
    if (!node || !node.is_dir) return;
    if (node.path) setDirExpanded(repoId, node.path, expand);
    if (Array.isArray(node.children)) node.children.forEach(walkDirs);
  };
  walkDirs(targetNode);
  if (el.searchInput && el.searchInput.value.trim()) {
    filterFileTree(el.searchInput.value);
  } else if (state.treeData) {
    renderFileTree(state.treeData, el.fileTree);
  }
}

function filterTreeByDirectory(dirPath) {
  if (!dirPath || !el.searchInput) return;
  const clean = String(dirPath).replace(/^\/+|\/+$/g, '');
  if (!clean) return;
  switchSidebarTab('tree');
  el.searchInput.value = clean + '/';
  if (el.clearSearchBtn) el.clearSearchBtn.style.display = 'flex';
  filterFileTree(el.searchInput.value);
  el.searchInput.focus();
}

function collectHeadingSectionText(headingEl, maxChars = 1800) {
  if (!headingEl) return '';
  const level = parseInt((headingEl.tagName || 'H2').slice(1), 10) || 2;
  const parts = [(headingEl.textContent || '').trim()];
  let cursor = headingEl.nextElementSibling;
  while (cursor) {
    const tag = cursor.tagName || '';
    if (/^H[1-6]$/.test(tag)) {
      const nextLv = parseInt(tag.slice(1), 10);
      if (nextLv <= level) break;
    }
    const text = (cursor.textContent || '').trim();
    if (text) parts.push(text);
    if (parts.join('\n\n').length >= maxChars) break;
    cursor = cursor.nextElementSibling;
  }
  return parts.join('\n\n').slice(0, maxChars);
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

async function copyImageToClipboard(imgSrc, fallbackUrl) {
  const t = window.t || ((k) => k);
  try {
    if (typeof ClipboardItem === 'function' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
      const res = await fetch(imgSrc, { credentials: 'same-origin' });
      if (res.ok) {
        let blob = await res.blob();
        if (blob.type !== 'image/png' && typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
          try {
            const bitmap = await createImageBitmap(blob);
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(bitmap, 0, 0);
              const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
              if (pngBlob) blob = pngBlob;
            }
          } catch (_) {}
        }
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
        showPwaToast(t('pwa.ctxImageCopiedToast'));
        return;
      }
    }
  } catch (_) {}
  const copied = await copyTextToClipboard(fallbackUrl || imgSrc);
  showPwaToast(copied ? t('pwa.ctxImageLinkCopiedToast') : t('pwa.copyFailToast'));
}

function getMermaidDiagramSvg(wrapperEl) {
  return wrapperEl?.querySelector('.mermaid-viewport svg') || null;
}

async function downloadMediaTarget(target) {
  const t = window.t || ((k) => k);
  if (target.kind === 'mermaid') {
    const svg = getMermaidDiagramSvg(target.el);
    if (!svg) return;
    const raw = new XMLSerializer().serializeToString(svg);
    triggerBlobDownload(new Blob([raw], { type: 'image/svg+xml;charset=utf-8' }), 'diagram.svg');
    showPwaToast(t('pwa.ctxDownloadStartedToast'));
    return;
  }
  if (target.kind === 'image' && target.src) {
    try {
      const res = await fetch(target.src, { credentials: 'same-origin' });
      if (res.ok) {
        const blob = await res.blob();
        const fname = safeDecodeURIComponent(target.src.split('?')[0].split('#')[0].split('/').pop() || 'image.png');
        triggerBlobDownload(blob, fname);
        showPwaToast(t('pwa.ctxDownloadStartedToast'));
        return;
      }
    } catch (_) {}
    window.open(target.src, '_blank', 'noopener,noreferrer');
  }
}

async function shareMediaTargetNatively(target) {
  const t = window.t || ((k) => k);
  try {
    if (target.kind === 'mermaid') {
      const svg = getMermaidDiagramSvg(target.el);
      if (!svg) return;
      const raw = new XMLSerializer().serializeToString(svg);
      const file = new File([raw], 'diagram.svg', { type: 'image/svg+xml' });
      const res = await shareViaSystem({ title: document.title, files: [file], url: window.location.href });
      if (res && res.ok) showPwaToast(t('pwa.nativeShareDoneToast'));
      return;
    }
    if (target.kind === 'image' && target.src) {
      const absUrl = new URL(target.src, window.location.href).href;
      let files = null;
      try {
        const resp = await fetch(target.src, { credentials: 'same-origin' });
        if (resp.ok) {
          const blob = await resp.blob();
          const fname = safeDecodeURIComponent(target.src.split('?')[0].split('/').pop() || 'image.png');
          files = [new File([blob], fname, { type: blob.type || 'image/png' })];
        }
      } catch (_) {}
      const res = await shareViaSystem({ title: target.alt || document.title, url: absUrl, files });
      if (res && res.ok) showPwaToast(t('pwa.nativeShareDoneToast'));
    }
  } catch (_) {}
}

export function getRuntimeContextCapabilities(target, { isMobile = false } = {}) {
  const curDoc = state.isShareMode ? state.currentShareDoc : state.currentDoc;
  const docType = curDoc ? (curDoc.doc_type || curDoc.type || '') : '';
  let isFav = false;
  let isQueued = false;
  if (target) {
    if (target.kind === 'file') {
      isFav = isFavorite(target.fullRoute);
      isQueued = isDocInListenQueue(target.repo_id, target.rel_path);
    } else if (target.kind === 'dir') {
      isFav = isDirectoryFavorite(target.relPath, target.fullRoute, target.repoId);
    } else if (target.kind === 'article' && state.currentDoc) {
      isFav = isFavorite(state.currentDoc.path);
    }
  }
  return {
    isShareMode: Boolean(state.isShareMode),
    isLocalFolder: isLocalFolderActive(),
    isStaticMode: Boolean(state.isStaticMode),
    isMobile,
    share: state.capabilities?.share !== false,
    tts: state.capabilities?.tts !== false && state.ttsEnabled !== false,
    hasSW: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    canNativeShare: canUseNativeShare(),
    hasBackHistory: Boolean(pwaState.navIndex > 0 && typeof window !== 'undefined' && window.history && window.history.length > 1),
    isMarkdown: docType === 'markdown',
    isPdf: docType === 'pdf',
    isRawMode: isCurrentDocRawMode(),
    isFav,
    isQueued
  };
}

export async function executeContextAction(actionId, target) {
  const t = window.t || ((k) => k);
  if (!actionId || !target) return;

  switch (actionId) {
    case 'copy-selection': {
      const ok = await copyTextToClipboard(target.text || '');
      showPwaToast(ok ? t('pwa.ctxCopiedToast') : t('pwa.copyFailToast'));
      return;
    }
    case 'copy-quote': {
      const docTitle = state.currentDoc
        ? cleanDocTitle((state.currentDoc.rel_path || state.currentDoc.path || '').split('/').pop())
        : document.title;
      const quoted = `> ${(target.text || '').replace(/\n/g, '\n> ')}\n\n${t('pwa.selQuoteSource', { title: docTitle, url: window.location.href })}`;
      const ok = await copyTextToClipboard(quoted);
      showPwaToast(ok ? t('pwa.selQuoteCopiedToast') : t('pwa.copyFailToast'));
      return;
    }
    case 'copy-selection-ai':
      await copyContextForAgent(state.currentDoc, (target.text || '').slice(0, 1200));
      return;
    case 'search-selection':
      openQuickSearchModal((target.text || '').slice(0, 60));
      if (typeof switchSearchMode === 'function') switchSearchMode('content');
      return;
    case 'open-new-window':
      if (target.url) window.open(target.url, '_blank', 'noopener,noreferrer');
      return;
    case 'play-file-audio':
      playDocAudio({ repo_id: target.repo_id, rel_path: target.rel_path, path: target.fullRoute }, false);
      closeMobileSidebar();
      return;
    case 'queue-file-audio': {
      const added = await addToListenQueue({ repo_id: target.repo_id, rel_path: target.rel_path, path: target.fullRoute });
      if (added) showPwaToast(t('pwa.ctxAddedListenQueueToast'));
      return;
    }
    case 'toggle-file-fav':
      toggleFavorite({ path: target.fullRoute, repo_id: target.repo_id, repo_name: target.repo_name });
      showPwaToast(isFavorite(target.fullRoute) ? t('pwa.ctxStarredToast') : t('pwa.ctxUnstarredToast'));
      return;
    case 'cache-file-offline':
      await cacheDocRouteOffline(target.fullRoute, { repoPrefix: target.repo_prefix });
      return;
    case 'share-file':
      openShareModal({ repo_id: target.repo_id, rel_path: target.rel_path, path: target.fullRoute, name: target.name, title: target.title });
      return;
    case 'native-share-file': {
      const res = await shareViaSystem({ title: target.title || target.name, url: target.url });
      if (res && res.ok) showPwaToast(t('pwa.nativeShareDoneToast'));
      else if (res && res.unsupported) {
        const ok = await copyTextToClipboard(target.url);
        showPwaToast(ok ? t('article.copyLinkSuccess') : t('pwa.copyFailToast'));
      }
      return;
    }
    case 'copy-file-link': {
      const ok = await copyTextToClipboard(target.url || window.location.href);
      showPwaToast(ok ? t('article.copyLinkSuccess') : t('pwa.copyFailToast'));
      return;
    }
    case 'copy-file-ai':
      await copyContextForAgent({ repo_name: target.repo_name, rel_path: target.rel_path, path: target.fullRoute, custom_url: target.url });
      return;
    case 'expand-dir-all':
      setSubtreeExpanded(target.relPath, true);
      return;
    case 'collapse-dir-all':
      setSubtreeExpanded(target.relPath, false);
      return;
    case 'filter-dir':
      filterTreeByDirectory(target.relPath);
      return;
    case 'toggle-dir-fav': {
      const node = findTreeNodeByPath(target.relPath) || { is_dir: true, path: target.relPath, name: target.name };
      const repo = (state.repos || []).find((r) => r.ID === target.repoId) || state.currentRepo;
      toggleDirFavorite(node, repo ? repo.RoutePrefix : '');
      return;
    }
    case 'cache-dir-offline': {
      const node = findTreeNodeByPath(target.relPath);
      const repo = (state.repos || []).find((r) => r.ID === target.repoId) || state.currentRepo;
      if (node) await cacheDirectoryOffline(node, repo ? repo.RoutePrefix : '');
      else showPwaToast(t('pwa.dirCacheFail'));
      return;
    }
    case 'share-dir':
      openShareModal({
        is_dir: true,
        type: 'folder',
        path: target.relPath,
        rel_path: target.relPath,
        name: target.name,
        title: target.name,
        repo_id: target.repoId || (state.currentRepo ? state.currentRepo.ID : '')
      });
      return;
    case 'zoom-media':
      if (target.kind === 'mermaid') {
        const svg = getMermaidDiagramSvg(target.el);
        if (svg) openMermaidLightbox(svg.outerHTML);
      } else if (target.src) {
        openImageLightbox(target.src, target.alt || '');
      }
      return;
    case 'copy-media':
      if (target.kind === 'mermaid') {
        const svg = getMermaidDiagramSvg(target.el);
        if (!svg) return;
        const ok = await copyTextToClipboard(new XMLSerializer().serializeToString(svg));
        showPwaToast(ok ? t('pwa.ctxSvgCopiedToast') : t('pwa.copyFailToast'));
      } else if (target.src) {
        await copyImageToClipboard(target.src, new URL(target.src, window.location.href).href);
      }
      return;
    case 'download-media':
      await downloadMediaTarget(target);
      return;
    case 'native-share-media':
      await shareMediaTargetNatively(target);
      return;
    case 'open-media-tab':
      if (target.src) window.open(target.src, '_blank', 'noopener,noreferrer');
      return;
    case 'copy-code': {
      const text = target.el?.querySelector('code, pre')?.textContent || '';
      const ok = await copyTextToClipboard(text);
      showPwaToast(ok ? t('article.codeCopied') : t('pwa.copyFailToast'));
      return;
    }
    case 'copy-code-ai': {
      const raw = (target.el?.querySelector('code, pre')?.textContent || '').trim().slice(0, 1500);
      const lang = (target.lang || '').toLowerCase();
      await copyContextForAgent(state.currentDoc, `\`\`\`${lang === 'code' ? '' : lang}\n${raw}\n\`\`\``);
      return;
    }
    case 'toggle-code-collapse':
      target.el?.querySelector('.code-toggle-btn')?.click();
      return;
    case 'copy-heading-link': {
      const u = new URL(window.location.href);
      u.hash = target.id ? `#${encodeURIComponent(target.id)}` : '';
      const ok = await copyTextToClipboard(u.href);
      showPwaToast(ok ? t('pwa.ctxHeadingLinkCopiedToast') : t('pwa.copyFailToast'));
      return;
    }
    case 'copy-heading-ai':
      await copyContextForAgent(state.currentDoc, collectHeadingSectionText(target.el, 1600));
      return;
    case 'scroll-heading':
      target.el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      return;
    case 'open-link-new':
      if (target.url) window.open(target.url, '_blank', 'noopener,noreferrer');
      return;
    case 'copy-link-url': {
      const ok = await copyTextToClipboard(target.url || target.href || '');
      showPwaToast(ok ? t('article.copyLinkSuccess') : t('pwa.copyFailToast'));
      return;
    }
    case 'queue-link-audio':
      if (target.internalRoute) {
        const meta = resolveDocMetaFromRoute(target.internalRoute);
        const added = await addToListenQueue({ repo_id: meta.repo_id, rel_path: meta.rel_path, path: meta.fullRoute });
        if (added) showPwaToast(t('pwa.ctxAddedListenQueueToast'));
      }
      return;
    case 'cache-link-offline':
      if (target.internalRoute) {
        const meta = resolveDocMetaFromRoute(target.internalRoute);
        await cacheDocRouteOffline(meta.fullRoute, { repoPrefix: meta.repo_prefix });
      }
      return;
    case 'nav-back':
      if (window.history && window.history.length > 1) window.history.back();
      return;
    case 'toggle-sidebar':
      toggleDesktopSidebar();
      return;
    case 'open-mindmap': {
      const doc = state.isShareMode ? state.currentShareDoc : state.currentDoc;
      if (doc) openDocMindmap(doc);
      return;
    }
    case 'toggle-current-fav':
      if (state.currentDoc) {
        toggleFavorite(state.currentDoc);
        showPwaToast(isFavorite(state.currentDoc.path) ? t('pwa.ctxStarredToast') : t('pwa.ctxUnstarredToast'));
      }
      return;
    case 'play-current-audio':
      if (state.currentDoc) playDocAudio(state.currentDoc, false);
      return;
    case 'toggle-raw-source':
      toggleCurrentDocRawMode();
      return;
    case 'copy-current-link': {
      const ok = await copyTextToClipboard(window.location.href);
      showPwaToast(ok ? t('article.copyLinkSuccess') : t('pwa.copyFailToast'));
      return;
    }
    case 'cache-current-offline':
      await cacheCurrentDocOffline();
      return;
    case 'share-current':
      if (state.currentDoc) openShareModal(state.currentDoc);
      return;
    case 'native-share-current': {
      const res = await shareViaSystem({ title: document.title, url: window.location.href });
      if (res && res.ok) showPwaToast(t('pwa.nativeShareDoneToast'));
      else if (res && res.unsupported) {
        const ok = await copyTextToClipboard(window.location.href);
        showPwaToast(ok ? t('article.copyLinkSuccess') : t('pwa.copyFailToast'));
      }
      return;
    }
    case 'refresh-current':
      if (state.currentPath) {
        await routeTo(state.currentPath, false, { forceRefresh: true });
        showPwaToast(t('pwa.ctxRefreshedDocToast'));
      }
      return;
    case 'print-doc':
      window.print();
      return;
    case 'open-search':
      openQuickSearchModal();
      return;
    case 'refresh-page':
      window.location.reload();
  }
}
