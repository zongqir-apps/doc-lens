import { el, state } from './state.js';
import { findRepoForRoute } from './tree.js';
import { cleanDocTitle, encodeRoutePath, safeDecodeURIComponent } from './utils.js';

const MARKDOWN_EXT_RE = /\.(md|markdown|mdown)$/i;

export function isEditableTarget(target) {
  if (!target || target.nodeType !== 1 || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

export function resolveDocMetaFromRoute(fullRoute, fallback = {}) {
  const decodedRoute = safeDecodeURIComponent(String(fullRoute || '').split('#')[0].split('?')[0]);
  const repo = (fallback.repoId && (state.repos || []).find((r) => r.ID === fallback.repoId))
    || findRepoForRoute(decodedRoute)
    || state.currentRepo;
  const repoPrefix = repo ? ('/' + String(repo.RoutePrefix || '').replace(/^\/+|\/+$/g, '')) : '';
  let relPath = fallback.relPath || '';
  if (!relPath) {
    if (repoPrefix && repoPrefix !== '/' && (decodedRoute === repoPrefix || decodedRoute.startsWith(repoPrefix + '/'))) {
      relPath = decodedRoute.slice(repoPrefix.length).replace(/^\/+/, '');
    } else {
      relPath = decodedRoute.replace(/^\/+/, '');
    }
  }
  const rawName = fallback.name || (relPath.split('/').pop() || decodedRoute.split('/').pop() || '');
  const title = cleanDocTitle(rawName);
  const extMatch = rawName.match(/(\.[a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  const isMarkdown = !ext || MARKDOWN_EXT_RE.test(rawName);
  const origin = (typeof window !== 'undefined' && window.location) ? window.location.origin : '';
  const absUrl = origin ? `${origin}${encodeRoutePath(decodedRoute)}` : decodedRoute;
  return {
    fullRoute: decodedRoute,
    path: decodedRoute,
    rel_path: relPath,
    repo_id: repo ? repo.ID : (fallback.repoId || ''),
    repo_name: repo ? repo.Name : '',
    repo_prefix: repo ? (repo.RoutePrefix || '') : '',
    name: rawName,
    title,
    isMarkdown,
    url: absUrl
  };
}

export function resolveContextTarget(targetEl, selectionText = '', env = {}) {
  if (!targetEl || targetEl.nodeType !== 1 || typeof targetEl.closest !== 'function') {
    return env.isMobile ? null : { kind: 'page' };
  }

  const trimmedSel = String(selectionText || '').trim();
  if (trimmedSel.length >= 1 && targetEl.closest('.markdown-body, .code-block-wrapper, .raw-source-pre')) {
    return { kind: 'selection', text: trimmedSel };
  }

  const dirEl = targetEl.closest('.tree-dir-row:not([data-is-repo="true"]), .recent-item-card[data-ctx-type="dir"]');
  if (dirEl) {
    const relPath = (dirEl.dataset?.ctxPath || dirEl.dataset?.path || '').replace(/^\/+|\/+$/g, '');
    const fullRoute = dirEl.dataset?.ctxFullRoute || dirEl.dataset?.fullRoute || dirEl.getAttribute?.('href') || '';
    const repoId = dirEl.dataset?.ctxRepoId || dirEl.dataset?.repoId || (state.currentRepo ? state.currentRepo.ID : '');
    const name = dirEl.dataset?.ctxName || dirEl.dataset?.name || relPath.split('/').pop() || '';
    return {
      kind: 'dir',
      el: dirEl,
      relPath,
      fullRoute,
      repoId,
      name,
      subtitle: relPath || fullRoute
    };
  }

  const fileEl = targetEl.closest('.tree-file-row, .desk-feed-row, .desk-also-chip, .desk-resume-title, .monograph-toc-row, .monograph-meta-pill, .monograph-resume-title, .welcome-recent-card, .recent-item-card[data-ctx-type="file"]');
  if (fileEl) {
    const rawRoute = fileEl.dataset?.ctxFullRoute || fileEl.dataset?.fullRoute || fileEl.dataset?.deskRoute || fileEl.dataset?.path || fileEl.getAttribute?.('href') || '';
    if (rawRoute && rawRoute !== '/') {
      const meta = resolveDocMetaFromRoute(rawRoute, {
        repoId: fileEl.dataset?.ctxRepoId || fileEl.dataset?.repoId || '',
        relPath: fileEl.dataset?.ctxPath || (fileEl.classList?.contains('tree-file-row') ? fileEl.dataset?.path : '') || '',
        name: fileEl.dataset?.ctxName || fileEl.dataset?.name || fileEl.querySelector?.('.desk-feed-title, .monograph-toc-title, .recent-card-title, .recent-item-title, .tree-item-label')?.textContent?.trim() || ''
      });
      return {
        kind: 'file',
        el: fileEl,
        ...meta,
        subtitle: meta.rel_path || meta.fullRoute
      };
    }
  }

  const mermaidEl = targetEl.closest('.mermaid-wrapper');
  if (mermaidEl) {
    return {
      kind: 'mermaid',
      el: mermaidEl,
      title: 'Mermaid',
      subtitle: state.currentDoc ? cleanDocTitle((state.currentDoc.rel_path || state.currentDoc.path || '').split('/').pop()) : ''
    };
  }

  const imgEl = targetEl.closest('.markdown-body img');
  if (imgEl) {
    const src = imgEl.getAttribute?.('src') || imgEl.src || '';
    const alt = (imgEl.getAttribute?.('alt') || '').trim();
    const fname = safeDecodeURIComponent(src.split('?')[0].split('#')[0].split('/').pop() || '');
    return {
      kind: 'image',
      el: imgEl,
      src,
      alt,
      title: alt || fname || 'Image',
      subtitle: fname
    };
  }

  const codeEl = targetEl.closest('.code-block-wrapper');
  if (codeEl) {
    const langTag = codeEl.querySelector?.('.code-lang-tag')?.textContent?.trim() || 'CODE';
    return {
      kind: 'code',
      el: codeEl,
      lang: langTag,
      isCollapsed: Boolean(codeEl.classList?.contains('is-collapsed')),
      title: langTag,
      subtitle: codeEl.querySelector?.('.code-lines-badge')?.textContent?.trim() || ''
    };
  }

  const headingEl = targetEl.closest('.markdown-body h1[id], .markdown-body h2[id], .markdown-body h3[id], .markdown-body h4[id]');
  if (headingEl) {
    const id = headingEl.getAttribute?.('id') || headingEl.id || '';
    const text = (headingEl.textContent || '').replace(/^\s*#\s*/, '').trim();
    return {
      kind: 'heading',
      el: headingEl,
      id,
      title: text || `#${id}`,
      subtitle: `#${id}`
    };
  }

  const linkEl = targetEl.closest('.markdown-body a[href]');
  if (linkEl) {
    const href = (linkEl.getAttribute?.('href') || '').trim();
    if (href && !href.startsWith('javascript:')) {
      const text = (linkEl.textContent || '').trim();
      const isExternal = /^https?:\/\//i.test(href) && (typeof window === 'undefined' || !href.startsWith(window.location.origin));
      const isHashOnly = href.startsWith('#');
      let absUrl = href;
      let internalRoute = '';
      if (typeof window !== 'undefined' && window.location) {
        try {
          const parsed = new URL(href, window.location.href);
          absUrl = parsed.href;
          if (!isExternal && !isHashOnly && parsed.origin === window.location.origin && !parsed.pathname.startsWith('/raw/')) {
            internalRoute = safeDecodeURIComponent(parsed.pathname);
          }
        } catch (_) {}
      }
      return {
        kind: 'link',
        el: linkEl,
        href,
        url: absUrl,
        text,
        title: text || href,
        subtitle: href,
        isInternalDoc: Boolean(internalRoute && internalRoute !== '/'),
        internalRoute
      };
    }
  }

  if (env.isMobile) {
    return null;
  }

  const inContent = Boolean(targetEl.closest('.content-area'));
  const hasDoc = typeof env.hasCurrentDoc === 'boolean'
    ? env.hasCurrentDoc
    : Boolean((state.currentDoc || state.currentShareDoc) && !el.articleContainer?.classList?.contains('is-dashboard'));
  if (inContent && hasDoc) {
    return { kind: 'article' };
  }

  return { kind: 'page' };
}

export function buildContextMenuItems(target, caps = {}, t = (k) => k) {
  if (!target || !target.kind) return [];
  const isShareMode = Boolean(caps.isShareMode);
  const isLocalFolder = Boolean(caps.isLocalFolder);
  const isStaticMode = Boolean(caps.isStaticMode);
  const isMobile = Boolean(caps.isMobile);
  const canShare = !isShareMode && !isLocalFolder && !isStaticMode && caps.share !== false;
  const canTts = !isStaticMode && !isLocalFolder && caps.tts !== false;
  const canOffline = !isShareMode && !isLocalFolder && Boolean(caps.hasSW);
  const canNativeShare = Boolean(caps.canNativeShare);
  const canAi = !isShareMode;
  const items = [];

  if (target.kind === 'selection') {
    items.push({ id: 'copy-selection', label: t('pwa.ctxCopyPlain'), icon: 'copy', shortcut: isMobile ? '' : 'Ctrl+C' });
    items.push({ id: 'copy-quote', label: t('pwa.ctxCopyQuote'), icon: 'quote' });
    if (canAi) items.push({ id: 'copy-selection-ai', label: t('pwa.ctxCopyAi'), icon: 'sparkles' });
    if (!isShareMode) items.push({ id: 'search-selection', label: t('pwa.ctxSearchText'), icon: 'search', dividerBefore: true });
    return items;
  }

  if (target.kind === 'file') {
    if (!isMobile) items.push({ id: 'open-new-window', label: t('pwa.ctxOpenNewWindow'), icon: 'external-link' });
    if (canTts && target.isMarkdown) {
      items.push({ id: 'play-file-audio', label: t('pwa.ctxPlayNow'), icon: 'play', dividerBefore: !isMobile });
      items.push({
        id: 'queue-file-audio',
        label: caps.isQueued ? t('audio.alreadyInQueueBtn') : t('pwa.ctxAddListenQueue'),
        icon: caps.isQueued ? 'check' : 'headphones',
        active: Boolean(caps.isQueued)
      });
    }
    if (!isShareMode) {
      items.push({
        id: 'toggle-file-fav',
        label: caps.isFav ? t('article.unstarDocTitle') : t('article.starDocTitle'),
        icon: 'star',
        active: Boolean(caps.isFav),
        dividerBefore: items.length > 0
      });
    }
    if (canOffline) items.push({ id: 'cache-file-offline', label: t('pwa.ctxCacheOffline'), icon: 'download' });
    if (canShare) items.push({ id: 'share-file', label: t('pwa.ctxPublicShare'), icon: 'share-2' });
    if (canNativeShare) items.push({ id: 'native-share-file', label: t('pwa.ctxNativeShare'), icon: 'send' });
    items.push({ id: 'copy-file-link', label: t('article.copyLink'), icon: 'link', dividerBefore: items.length > 0 });
    if (canAi) items.push({ id: 'copy-file-ai', label: t('article.copyForAi'), icon: 'sparkles' });
    return items;
  }

  if (target.kind === 'dir') {
    items.push({ id: 'expand-dir-all', label: t('pwa.ctxExpandDirAll'), icon: 'maximize-2' });
    items.push({ id: 'collapse-dir-all', label: t('pwa.ctxCollapseDirAll'), icon: 'minimize-2' });
    if (!isMobile) items.push({ id: 'filter-dir', label: t('pwa.ctxFilterDir'), icon: 'filter' });
    if (!isShareMode) {
      items.push({
        id: 'toggle-dir-fav',
        label: caps.isFav ? t('sidebar.unstarDirTitle') : t('sidebar.starDirTitle'),
        icon: 'star',
        active: Boolean(caps.isFav),
        dividerBefore: true
      });
    }
    if (canOffline) items.push({ id: 'cache-dir-offline', label: t('pwa.ctxCacheDirOffline'), icon: 'download' });
    if (canShare) items.push({ id: 'share-dir', label: t('sidebar.shareDirTitle'), icon: 'share-2' });
    return items;
  }

  if (target.kind === 'image' || target.kind === 'mermaid') {
    const isMermaid = target.kind === 'mermaid';
    items.push({ id: 'zoom-media', label: t('pwa.ctxZoomMedia'), icon: 'maximize-2' });
    items.push({ id: 'copy-media', label: isMermaid ? t('pwa.ctxCopySvg') : t('pwa.ctxCopyImage'), icon: 'copy' });
    items.push({ id: 'download-media', label: isMermaid ? t('pwa.ctxDownloadSvg') : t('pwa.ctxDownloadImage'), icon: 'download' });
    if (canNativeShare) items.push({ id: 'native-share-media', label: t('pwa.ctxNativeShare'), icon: 'send' });
    if (!isMermaid && !isMobile) items.push({ id: 'open-media-tab', label: t('pwa.ctxOpenRawImage'), icon: 'external-link', dividerBefore: true });
    return items;
  }

  if (target.kind === 'code') {
    items.push({ id: 'copy-code', label: t('article.copyCodeTitle'), icon: 'copy' });
    if (canAi) items.push({ id: 'copy-code-ai', label: t('pwa.ctxCopyCodeAi'), icon: 'sparkles' });
    items.push({
      id: 'toggle-code-collapse',
      label: target.isCollapsed ? t('article.expandCode') : t('article.collapseCode'),
      icon: target.isCollapsed ? 'chevron-down' : 'chevron-up',
      dividerBefore: true
    });
    return items;
  }

  if (target.kind === 'heading') {
    items.push({ id: 'copy-heading-link', label: t('pwa.ctxCopyHeadingLink'), icon: 'hash' });
    if (canAi) items.push({ id: 'copy-heading-ai', label: t('pwa.ctxCopySectionAi'), icon: 'sparkles' });
    items.push({ id: 'scroll-heading', label: t('pwa.ctxScrollHeading'), icon: 'arrow-up', dividerBefore: true });
    return items;
  }

  if (target.kind === 'link') {
    items.push({ id: 'open-link-new', label: t('pwa.ctxOpenNewWindow'), icon: 'external-link' });
    items.push({ id: 'copy-link-url', label: t('article.copyLink'), icon: 'link' });
    if (target.isInternalDoc && canTts) {
      items.push({ id: 'queue-link-audio', label: t('pwa.ctxAddListenQueue'), icon: 'headphones', dividerBefore: true });
    }
    if (target.isInternalDoc && canOffline) {
      items.push({ id: 'cache-link-offline', label: t('pwa.ctxCacheOffline'), icon: 'download' });
    }
    return items;
  }

  if (target.kind === 'article') {
    const isMarkdown = Boolean(caps.isMarkdown);
    const isPdf = Boolean(caps.isPdf);
    if (caps.hasBackHistory) items.push({ id: 'nav-back', label: t('header.backBtn'), icon: 'chevron-left' });
    items.push({ id: 'toggle-sidebar', label: t('header.toggleSidebar'), icon: 'panel-left', shortcut: 'Alt+B' });
    if (isMarkdown) items.push({ id: 'open-mindmap', label: t('article.mindmap'), icon: 'network' });
    if (!isShareMode) {
      items.push({
        id: 'toggle-current-fav',
        label: caps.isFav ? t('article.unstarDocTitle') : t('article.starDocTitle'),
        icon: 'star',
        active: Boolean(caps.isFav),
        dividerBefore: true
      });
    }
    if (canTts && isMarkdown) items.push({ id: 'play-current-audio', label: t('pwa.ctxPlayCurrent'), icon: 'headphones' });
    if (isMarkdown && !isShareMode) {
      items.push({
        id: 'toggle-raw-source',
        label: caps.isRawMode ? t('article.viewRendered') : t('article.viewRawSource'),
        icon: 'code'
      });
    }
    items.push({ id: 'copy-current-link', label: t('article.copyLink'), icon: 'link', dividerBefore: true });
    if (canOffline && !isPdf) items.push({ id: 'cache-current-offline', label: t('article.cacheOffline'), icon: 'download' });
    if (canShare) items.push({ id: 'share-current', label: t('pwa.ctxPublicShare'), icon: 'share-2' });
    if (canNativeShare) items.push({ id: 'native-share-current', label: t('pwa.ctxNativeShare'), icon: 'send' });
    if (!isShareMode) items.push({ id: 'refresh-current', label: t('pwa.ctxForceRefreshDoc'), icon: 'refresh-cw', dividerBefore: true });
    if (!isPdf) items.push({ id: 'print-doc', label: t('article.printPdf'), icon: 'printer' });
    return items;
  }

  if (target.kind === 'page') {
    if (caps.hasBackHistory) items.push({ id: 'nav-back', label: t('header.backBtn'), icon: 'chevron-left' });
    if (!isShareMode) items.push({ id: 'open-search', label: t('header.searchPlaceholder'), icon: 'search', shortcut: 'Ctrl+K' });
    items.push({ id: 'toggle-sidebar', label: t('header.toggleSidebar'), icon: 'panel-left', shortcut: 'Alt+B' });
    items.push({ id: 'refresh-page', label: t('pwa.ctxReloadPage'), icon: 'refresh-cw', dividerBefore: true });
    return items;
  }

  return items;
}
