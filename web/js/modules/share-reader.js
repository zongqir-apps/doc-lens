import { startAudioPlayback } from './audio.js';
import { SVG_ICONS } from './icons.js';
import { openListenQueue, renderListenCurrentDocCard, saveGuestListenQueue } from './listen-queue.js';
import { renderMarkdownDoc } from './markdown.js';
import { openDocMindmap } from './mindmap.js';
import { applyTtsCapability, closeModal, openModal } from './preferences.js';
import { renderCodeDoc, renderDocumentSkeleton, renderHtmlDoc, renderPdfDoc, resetDocScroll } from './reader.js';
import { audioState, el, state } from './state.js';
import { cleanDocTitle, copyTextToClipboard, escapeHtml, estimateReadingStats, formatStorageBytes, formatTimeAgo } from './utils.js';

export function getStoredSharePasscode(shareId) {
  if (!shareId) return '';
  try {
    return sessionStorage.getItem('doc_lens_share_pass_' + shareId) || '';
  } catch (e) {
    return '';
  }
}

export function setStoredSharePasscode(shareId, code) {
  if (!shareId) return;
  try {
    if (code) {
      sessionStorage.setItem('doc_lens_share_pass_' + shareId, code);
    } else {
      sessionStorage.removeItem('doc_lens_share_pass_' + shareId);
    }
  } catch (e) {}
}

export function filterSharedTree(query = '') {
  if (!state.sharedFolderTree || !el.fileTree) return;
  const q = (query || '').toLowerCase().trim();
  if (!q) {
    renderSharedColumnTree(state.sharedFolderTree, el.fileTree, state.sharedActiveSubpath);
    return;
  }
  function filterNode(n) {
    if (!n) return null;
    if (!n.is_dir) {
      if ((n.name || '').toLowerCase().includes(q) || (n.subpath || '').toLowerCase().includes(q)) {
        return { ...n };
      }
      return null;
    }
    const matchedChildren = [];
    if (n.children) {
      n.children.forEach(c => {
        const matched = filterNode(c);
        if (matched) matchedChildren.push(matched);
      });
    }
    if (matchedChildren.length > 0 || (n.name || '').toLowerCase().includes(q)) {
      return { ...n, children: matchedChildren };
    }
    return null;
  }
  const filtered = filterNode(state.sharedFolderTree);
  renderSharedColumnTree(filtered || { name: state.sharedFolderTree.name, children: [] }, el.fileTree, state.sharedActiveSubpath);
}

// 访客端：加载分享文档内容
export async function loadSharedDoc(shareId, passcode = '', subpath = '') {
  if (!shareId) return;

  const effectivePass = passcode || state.sharePasscode || getStoredSharePasscode(shareId) || '';

  renderDocumentSkeleton('/s/' + shareId);

  try {
    let url = `/api/share/content?id=${encodeURIComponent(shareId)}`;
    if (subpath) url += `&subpath=${encodeURIComponent(subpath)}`;
    // 安全边界：提取码通过请求头 X-DocLens-Passcode 传递，杜绝明文进入 URL、浏览器历史与 access.log
    const headers = effectivePass ? { 'X-DocLens-Passcode': effectivePass } : {};
    const res = await fetch(url, { headers, credentials: 'same-origin' });

    if (res.status === 401) {
      setStoredSharePasscode(shareId, '');
      state.sharePasscode = '';
      const errData = await res.json().catch(() => ({}));
      if (errData.error === 'need_passcode') {
        if (el.sharePasscodePromptText && errData.title) {
          el.sharePasscodePromptText.textContent = `《${errData.title}》已被作者设置访问保护，请输入密码继续：`;
        }
        openModal(el.sharePasscodeModal);
        if (el.guestPasscodeInput) {
          el.guestPasscodeInput.value = '';
          el.guestPasscodeInput.focus();
        }
        return;
      }
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      let errMsg = '该分享链接不存在、超出有效期限或已被作者撤销。';
      if (errData.error === 'disabled') {
        errMsg = '抱歉，此公开分享链接已被所有者暂时关闭。';
      } else if (errData.error === 'expired') {
        errMsg = '抱歉，此分享链接已超出有效期限，无法继续阅读。';
      }
      renderShareErrorPage(errMsg);
      return;
    }

    const docData = await res.json();
    state.currentShareDoc = docData;
    if (typeof docData.tts_enabled === 'boolean') {
      applyTtsCapability(docData.tts_enabled);
    }
    state.sharePasscode = effectivePass;
    setStoredSharePasscode(shareId, effectivePass);
    closeModal(el.sharePasscodeModal);

    if (docData.is_folder) {
      document.body.classList.add('is-share-folder');
      state.sharedActiveSubpath = docData.subpath;
      state.sharedFolderTree = docData.tree;
      renderSharedFolder(docData);
    } else {
      document.body.classList.remove('is-share-folder');
      renderSharedDocument(docData);
    }
  } catch (err) {
    renderShareErrorPage('网络加载失败，请检查网络连接或稍后重试。');
  }
}

export function handleGuestPasscodeSubmit(e) {
  e.preventDefault();
  if (!el.guestPasscodeInput) return;
  const code = el.guestPasscodeInput.value.trim();
  if (!code) return;
  if (el.sharePasscodeError) el.sharePasscodeError.textContent = '';
  state.sharePasscode = code;
  setStoredSharePasscode(state.shareId, code);
  const subpath = decodeURIComponent((window.location.hash || '').replace(/^#/, ''));
  loadSharedDoc(state.shareId, code, subpath);
}

function renderShareErrorPage(msg) {
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  if (el.articleBody) {
    el.articleBody.innerHTML = `
      <div style="text-align:center;padding:60px 20px;max-width:500px;margin:0 auto;">
        <div class="empty-icon-svg" style="margin:0 auto 16px;">
          <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
        </div>
        <h2 style="font-size:18px;font-weight:700;margin-bottom:10px;color:var(--text-primary);">分享链接不可访问</h2>
        <p style="font-size:14px;color:var(--text-muted);line-height:1.6;margin-bottom:24px;">${escapeHtml(msg)}</p>
        <a href="/" class="btn btn-primary" style="display:inline-flex;align-items:center;padding:8px 20px;text-decoration:none;">进入 DocLens 知识库</a>
      </div>
    `;
  }
  resetDocScroll();
}

function flattenSharedChapters(node) {
  const list = [];
  function walk(n) {
    if (!n) return;
    if (!n.is_dir && n.subpath) {
      list.push({
        name: n.name,
        title: /^(readme|index)\.md$/i.test(n.name) ? '专栏总览 / 前言' : cleanDocTitle(n.name),
        subpath: n.subpath,
        ext: n.ext
      });
    }
    if (n.children) {
      // 将 README.md / index.md 置于首位
      const sortedChildren = [...n.children].sort((a, b) => {
        const aIsReadme = !a.is_dir && /^(readme|index)\.md$/i.test(a.name);
        const bIsReadme = !b.is_dir && /^(readme|index)\.md$/i.test(b.name);
        if (aIsReadme && !bIsReadme) return -1;
        if (!aIsReadme && bIsReadme) return 1;
        if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });
      sortedChildren.forEach(walk);
    }
  }
  walk(node);
  return list;
}

export async function switchSharedChapter(subpath) {
  if (!state.shareId || !subpath || state.sharedActiveSubpath === subpath) return;
  state.sharedActiveSubpath = subpath;

  // 防止 hash 变更循环触发 popstate 全量重载
  state.isInternalHashChange = true;
  window.location.hash = '#' + encodeURIComponent(subpath);
  setTimeout(() => { state.isInternalHashChange = false; }, 80);

  if (el.fileTree) {
    el.fileTree.querySelectorAll('.tree-file-row').forEach(row => {
      row.classList.toggle('shared-chapter-active', row.getAttribute('data-subpath') === subpath);
    });
  }

  renderDocumentSkeleton('/s/' + state.shareId + '#' + subpath);

  try {
    const effectivePass = state.sharePasscode || getStoredSharePasscode(state.shareId) || '';
    const url = `/api/share/content?id=${encodeURIComponent(state.shareId)}&subpath=${encodeURIComponent(subpath)}`;
    const headers = effectivePass ? { 'X-DocLens-Passcode': effectivePass } : {};
    const res = await fetch(url, { headers, credentials: 'same-origin' });
    if (res.status === 401) {
      setStoredSharePasscode(state.shareId, '');
      state.sharePasscode = '';
      openModal(el.sharePasscodeModal);
      return;
    }
    if (!res.ok) {
      renderShareErrorPage('章节加载失败或已被移除');
      return;
    }
    const docData = await res.json();
    state.currentShareDoc = docData;
    renderSharedFolder(docData);
  } catch (err) {
    renderShareErrorPage('章节网络加载失败，请重试');
  }
}

function renderSharedColumnTree(rootNode, container, activeSubpath) {
  if (!container) return;
  container.innerHTML = '';
  if (!rootNode || !rootNode.children || rootNode.children.length === 0) {
    container.innerHTML = '<div class="section-empty-hint">此专栏暂无章节</div>';
    return;
  }

  function createNodeEl(node) {
    const wrapper = document.createElement('div');
    wrapper.className = 'tree-item-group';

    if (node.is_dir) {
      const item = document.createElement('div');
      item.className = 'tree-item-row tree-dir-row';
      item.setAttribute('role', 'treeitem');
      item.innerHTML = `
        <span class="tree-chevron open">${SVG_ICONS.chevronRight}</span>
        <span class="tree-item-icon">${SVG_ICONS.folderOpen}</span>
        <span class="tree-item-label" title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</span>
      `;
      wrapper.appendChild(item);

      const childrenContainer = document.createElement('div');
      childrenContainer.className = 'tree-children-container';
      childrenContainer.style.display = 'block';

      if (node.children) {
        const sorted = [...node.children].sort((a, b) => {
          const aIsReadme = !a.is_dir && /^(readme|index)\.md$/i.test(a.name);
          const bIsReadme = !b.is_dir && /^(readme|index)\.md$/i.test(b.name);
          if (aIsReadme && !bIsReadme) return -1;
          if (!aIsReadme && bIsReadme) return 1;
          if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });
        sorted.forEach(c => {
          childrenContainer.appendChild(createNodeEl(c));
        });
      }
      wrapper.appendChild(childrenContainer);

      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const willOpen = childrenContainer.style.display === 'none';
        childrenContainer.style.display = willOpen ? 'block' : 'none';
        const ch = item.querySelector('.tree-chevron');
        if (ch) ch.classList.toggle('open', willOpen);
        const ic = item.querySelector('.tree-item-icon');
        if (ic) ic.innerHTML = willOpen ? SVG_ICONS.folderOpen : SVG_ICONS.folder;
      });
    } else {
      const item = document.createElement('a');
      const isActive = node.subpath === activeSubpath;
      item.className = `tree-item-row tree-file-row ${isActive ? 'shared-chapter-active' : ''}`;
      item.setAttribute('data-subpath', node.subpath);
      item.href = '#' + encodeURIComponent(node.subpath);

      let iconSvg = SVG_ICONS.text;
      if (['.md', '.markdown'].includes(node.ext)) iconSvg = SVG_ICONS.markdown;
      else if (node.ext === '.pdf') iconSvg = SVG_ICONS.pdf;
      else if (['.html', '.htm'].includes(node.ext)) iconSvg = SVG_ICONS.html;
      else iconSvg = SVG_ICONS.code;

      const displayName = /^(readme|index)\.md$/i.test(node.name) ? '专栏总览 / 序言' : cleanDocTitle(node.name);

      item.innerHTML = `
        <span class="tree-item-icon">${iconSvg}</span>
        <span class="tree-item-label" title="${escapeHtml(node.name)}">${escapeHtml(displayName)}</span>
      `;

      item.addEventListener('click', (e) => {
        e.preventDefault();
        switchSharedChapter(node.subpath);
      });
      wrapper.appendChild(item);
    }
    return wrapper;
  }

  const fragment = document.createDocumentFragment();
  const sortedRootChildren = [...rootNode.children].sort((a, b) => {
    const aIsReadme = !a.is_dir && /^(readme|index)\.md$/i.test(a.name);
    const bIsReadme = !b.is_dir && /^(readme|index)\.md$/i.test(b.name);
    if (aIsReadme && !bIsReadme) return -1;
    if (!aIsReadme && bIsReadme) return 1;
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  sortedRootChildren.forEach(c => {
    fragment.appendChild(createNodeEl(c));
  });
  container.appendChild(fragment);
}

export function buildSharedAudioUrl(shareId, subpath) {
  // 安全边界：不将明文提取码拼入音频流 URL，依赖服务端下发的 HttpOnly 限域分享 Cookie 鉴权
  const params = new URLSearchParams({ id: shareId, voice: audioState.voice });
  if (subpath) params.set('subpath', subpath);
  return `/api/share/audio.mp3?${params}`;
}

export function playSharedAudio(docData) {
  if (!audioState.audio || !state.shareId) return;
  const subpath = docData.is_folder ? (docData.subpath || '') : '';
  const url = buildSharedAudioUrl(state.shareId, subpath);
  if (audioState.audio.src === new URL(url, window.location.href).href) {
    if (audioState.audio.paused) audioState.audio.play().catch(() => {});
    else audioState.audio.pause();
    return;
  }
  const queueItem = audioState.queue.items.find(item => item.share_id === state.shareId && item.subpath === subpath) || null;
  audioState.queueItem = queueItem;
  if (queueItem) audioState.queue.current_id = queueItem.id;
  audioState.currentDoc = null;
  audioState.restorePosition = queueItem ? (queueItem.position || 0) : 0;
  if (el.docAudioBar) el.docAudioBar.style.display = 'block';
  startAudioPlayback(url, docData.doc_title ? cleanDocTitle(docData.doc_title) : docData.title);
  if (queueItem) saveGuestListenQueue();
}

export function renderSharedFolder(docData) {
  if (!docData) return;
  const t = window.t || ((k) => k);
  const folderTitle = docData.title || t('share.columnBadge');
  const isReadmeDoc = docData.subpath && /^(readme|index)\.md$/i.test(docData.subpath);
  const docTitle = isReadmeDoc ? t('share.columnOverview') : (docData.doc_title ? cleanDocTitle(docData.doc_title) : folderTitle);
  document.title = `${docTitle} - 《${folderTitle}》 - DocLens`;

  // 1. 侧边栏专属定制：展示专栏大纲目录
  if (el.sidebar) el.sidebar.style.display = '';
  if (el.tocSidebar) el.tocSidebar.style.display = '';

  const fileTreeHeader = document.querySelector('#headerFileTree .section-title');
  if (fileTreeHeader) {
    fileTreeHeader.innerHTML = `
      <span class="shared-column-badge">${t('share.columnCatalog')}</span>
      <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(folderTitle)}">${escapeHtml(folderTitle)}</span>
    `;
  }
  if (el.searchInput && el.searchInput.value.trim()) {
    filterSharedTree(el.searchInput.value.trim());
  } else {
    renderSharedColumnTree(docData.tree, el.fileTree, docData.subpath);
  }

  // 2. 顶部面包屑与文章头部
  if (el.articleHeader) el.articleHeader.style.display = 'block';
  if (el.headerBreadcrumbs) {
    el.headerBreadcrumbs.innerHTML = `
      <span class="breadcrumb-item breadcrumb-home">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
        <span>${escapeHtml(docData.repo_name || '知识库')}</span>
      </span>
      <span class="breadcrumb-sep">/</span>
      <span class="breadcrumb-item"><span class="shared-column-badge" style="margin-right:2px;">${t('share.columnBadge')}</span>${escapeHtml(folderTitle)}</span>
      <span class="breadcrumb-sep">/</span>
      <span class="breadcrumb-item active">${escapeHtml(docTitle)}</span>
    `;
  }

  const curLang = (window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh-CN';
  const fullDateStr = new Date((docData.mod_time || 0) * 1000).toLocaleString(curLang, { hour12: false });
  const relTimeStr = formatTimeAgo((docData.mod_time || 0) * 1000);
  const docType = docData.doc_type || 'markdown';
  const isMarkdown = docType === 'markdown';
  const isPdf = docType === 'pdf';
  if (el.articleMeta) {
    const metaParts = [
      `<span class="article-meta-item" title="${escapeHtml(fullDateStr)}">${SVG_ICONS.clock}<span>${escapeHtml(t('article.updatedAgo', { time: relTimeStr }))}</span></span>`
    ];
    if (isMarkdown) {
      const stats = estimateReadingStats(docData.content || '');
      metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.bookOpen}<span>${escapeHtml(t('article.readingTime', { min: stats.minutes }))}</span></span>`);
    } else if (isPdf) {
      metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.pdf}<span>PDF · ${escapeHtml(formatStorageBytes(docData.size || 0))}</span></span>`);
    } else {
      metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${docData.lines || 0} ${escapeHtml(t('article.lines'))}</span>`);
    }
    metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.eye}<span>${escapeHtml(t('share.viewCounter', { count: docData.view_count || 1 }))}</span></span>`);
    el.articleMeta.innerHTML = metaParts.join('');
  }

  if (el.articleActions) {
    el.articleActions.innerHTML = `
      ${isMarkdown ? `
      <button class="btn-ghost btn-audio ${audioState.isPlaying ? 'is-playing' : ''}" id="sharedAudioBtn" title="${escapeHtml(t('article.listenDocTitle'))}">${SVG_ICONS.headphones} <span class="btn-text-full">${escapeHtml(t('article.listenDoc'))}</span></button>
      <button class="btn-ghost btn-mindmap" id="docMindmapBtn" title="${escapeHtml(t('article.mindmapTitle'))}">
        ${SVG_ICONS.mindmap}
        <span class="btn-text-full">${escapeHtml(t('article.mindmap'))}</span>
        <span class="btn-text-short">${escapeHtml(t('article.mindmapShort'))}</span>
      </button>` : ''}
      <button class="btn-ghost" id="copyShareLinkBtn" title="${escapeHtml(t('share.copyChapterLinkTitle'))}">
        ${SVG_ICONS.link}
        <span class="btn-text-full">${escapeHtml(t('share.copyChapterLink'))}</span>
        <span class="btn-text-short">${escapeHtml(t('article.copyLinkShort'))}</span>
      </button>
    `;

    if (isMarkdown) {
      document.getElementById('sharedAudioBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openListenQueue();
      });
      const mindmapBtn = document.getElementById('docMindmapBtn');
      if (mindmapBtn) {
        mindmapBtn.addEventListener('click', () => {
          openDocMindmap({
            path: docData.subpath,
            name: docTitle,
            content: docData.content
          });
        });
      }
    }
    renderListenCurrentDocCard();

    const copyBtn = document.getElementById('copyShareLinkBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        let shareUrl = `${window.location.origin}/s/${docData.id}`;
        if (state.sharePasscode) {
          shareUrl += `?pwd=${encodeURIComponent(state.sharePasscode)}`;
        }
        shareUrl += `#${encodeURIComponent(docData.subpath || '')}`;
        await copyTextToClipboard(shareUrl);
        copyBtn.classList.add('copy-success');
        const copiedTxt = escapeHtml(t('article.codeCopied'));
        copyBtn.innerHTML = `${SVG_ICONS.check} <span class="btn-text-full" style="color:#10b981;">${copiedTxt}</span><span class="btn-text-short" style="color:#10b981;">${copiedTxt}</span>`;
        setTimeout(() => {
          copyBtn.classList.remove('copy-success');
          copyBtn.innerHTML = `${SVG_ICONS.link} <span class="btn-text-full">${escapeHtml(t('share.copyChapterLink'))}</span><span class="btn-text-short">${escapeHtml(t('article.copyLinkShort'))}</span>`;
        }, 2000);
      });
    }
  }

  if (docType === 'markdown') {
    renderMarkdownDoc(docData.content, docData.frontmatter, docData.raw_frontmatter);
  } else if (docType === 'pdf') {
    const sharePdfUrl = `/api/share/raw?id=${encodeURIComponent(docData.id)}&file=${encodeURIComponent(docData.subpath || '')}`;
    renderPdfDoc(sharePdfUrl, docTitle);
  } else if (docType === 'html') {
    renderHtmlDoc(docData.path, docData.content);
  } else {
    renderCodeDoc(docData.content, docData.path);
  }

  // 3. 章节底部上下翻页（上一讲 / 下一讲）
  const chapters = flattenSharedChapters(docData.tree);
  const curIdx = chapters.findIndex(c => c.subpath === docData.subpath);
  const prevChapter = curIdx > 0 ? chapters[curIdx - 1] : null;
  const nextChapter = (curIdx >= 0 && curIdx < chapters.length - 1) ? chapters[curIdx + 1] : null;

  if (el.docPagination) {
    if (!prevChapter && !nextChapter) {
      el.docPagination.style.display = 'none';
      el.docPagination.innerHTML = '';
    } else {
      let html = '';
      if (prevChapter) {
        html += `
          <div class="doc-pagination-card-wrapper doc-pagination-prev-wrapper">
            <a href="#${encodeURIComponent(prevChapter.subpath)}" class="doc-pagination-card doc-pagination-prev" data-subpath="${escapeHtml(prevChapter.subpath)}" title="上一讲: ${escapeHtml(prevChapter.title)}">
              <div class="doc-pagination-header">
                <svg class="doc-pagination-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="19" y1="12" x2="5" y2="12"></line>
                  <polyline points="12 19 5 12 12 5"></polyline>
                </svg>
                <span class="doc-pagination-label">上一讲</span>
              </div>
              <div class="doc-pagination-title">${escapeHtml(prevChapter.title)}</div>
            </a>
          </div>
        `;
      } else {
        html += `<div class="doc-pagination-spacer"></div>`;
      }

      if (nextChapter) {
        html += `
          <div class="doc-pagination-card-wrapper doc-pagination-next-wrapper">
            <a href="#${encodeURIComponent(nextChapter.subpath)}" class="doc-pagination-card doc-pagination-next" data-subpath="${escapeHtml(nextChapter.subpath)}" title="下一讲: ${escapeHtml(nextChapter.title)}">
              <div class="doc-pagination-header">
                <span class="doc-pagination-label">下一讲</span>
                <svg class="doc-pagination-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                  <polyline points="12 5 19 12 12 19"></polyline>
                </svg>
              </div>
              <div class="doc-pagination-title">${escapeHtml(nextChapter.title)}</div>
            </a>
          </div>
        `;
      } else {
        html += `<div class="doc-pagination-spacer"></div>`;
      }

      el.docPagination.innerHTML = html;
      el.docPagination.style.display = 'grid';

      el.docPagination.querySelectorAll('.doc-pagination-card').forEach(card => {
        card.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const targetSub = card.getAttribute('data-subpath');
          if (targetSub) {
            resetDocScroll();
            switchSharedChapter(targetSub);
          }
        });
      });
    }
  }

  // 4. 专栏阅读器底部标识（挂载在 articleContainer 底部）
  let footerEl = document.getElementById('sharedReaderFooter');
  if (!footerEl && el.articleContainer) {
    footerEl = document.createElement('div');
    footerEl.id = 'sharedReaderFooter';
    footerEl.className = 'shared-reader-footer';
    el.articleContainer.appendChild(footerEl);
  }
  if (footerEl) {
    footerEl.innerHTML = `
      <div>由 <strong>DocLens</strong> 轻量技术知识库驱动 · 专栏体系只读保护</div>
      <a href="/" target="_self">进入主知识库</a>
    `;
    footerEl.style.display = 'flex';
  }

  resetDocScroll();
}

export function renderSharedDocument(docData) {
  if (!docData) return;
  const title = docData.title || (docData.rel_path ? docData.rel_path.split('/').pop() : '技术文档');
  document.title = `${title} - DocLens 分享阅读`;

  if (el.articleHeader) el.articleHeader.style.display = 'block';
  if (el.tocSidebar) el.tocSidebar.style.display = '';

  if (el.headerBreadcrumbs) {
    el.headerBreadcrumbs.innerHTML = `
      <span class="breadcrumb-item breadcrumb-home">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
        <span>${escapeHtml(docData.repo_name || '知识库')}</span>
      </span>
      <span class="breadcrumb-sep">/</span>
      <span class="breadcrumb-item active">${escapeHtml(title)}</span>
    `;
  }

  const curLang = (window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh-CN';
  const fullDateStr = new Date((docData.mod_time || 0) * 1000).toLocaleString(curLang, { hour12: false });
  const relTimeStr = formatTimeAgo((docData.mod_time || 0) * 1000);
  const t = window.t || ((k) => k);
  const isMarkdown = docData.type === 'markdown';
  const isPdf = docData.type === 'pdf';
  if (el.articleMeta) {
    const metaParts = [
      `<span class="article-meta-item" title="${escapeHtml(fullDateStr)}">${SVG_ICONS.clock}<span>${escapeHtml(t('article.updatedAgo', { time: relTimeStr }))}</span></span>`
    ];
    if (isMarkdown) {
      const stats = estimateReadingStats(docData.content || '');
      metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.bookOpen}<span>${escapeHtml(t('article.readingTime', { min: stats.minutes }))}</span></span>`);
    } else if (isPdf) {
      metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.pdf}<span>PDF · ${escapeHtml(formatStorageBytes(docData.size || 0))}</span></span>`);
    } else {
      metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${docData.lines || 0} ${escapeHtml(t('article.lines'))}</span>`);
    }
    metaParts.push(`<span class="article-meta-sep">·</span><span class="article-meta-item">${SVG_ICONS.eye}<span>${escapeHtml(t('share.viewCounter', { count: docData.view_count || 1 }))}</span></span>`);
    el.articleMeta.innerHTML = metaParts.join('');
  }

  if (el.articleActions) {
    el.articleActions.innerHTML = `
      ${isMarkdown ? `
      <button class="btn-ghost btn-audio ${audioState.isPlaying ? 'is-playing' : ''}" id="sharedAudioBtn" title="${escapeHtml(t('article.listenDocTitle'))}">${SVG_ICONS.headphones} <span class="btn-text-full">${escapeHtml(t('article.listenDoc'))}</span></button>
      <button class="btn-ghost btn-mindmap" id="docMindmapBtn" title="${escapeHtml(t('article.mindmapTitle'))}">
        ${SVG_ICONS.mindmap}
        <span class="btn-text-full">${escapeHtml(t('article.mindmap'))}</span>
        <span class="btn-text-short">${escapeHtml(t('article.mindmapShort'))}</span>
      </button>` : ''}
      <button class="btn-ghost" id="copyShareLinkBtn" title="${escapeHtml(t('share.copyShareLinkTitle'))}">
        ${SVG_ICONS.link}
        <span class="btn-text-full">${escapeHtml(t('article.copyLink'))}</span>
        <span class="btn-text-short">${escapeHtml(t('article.copyLinkShort'))}</span>
      </button>
    `;

    if (isMarkdown) {
      document.getElementById('sharedAudioBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openListenQueue();
      });
      const mindmapBtn = document.getElementById('docMindmapBtn');
      if (mindmapBtn) {
        mindmapBtn.addEventListener('click', () => {
          openDocMindmap({
            path: docData.rel_path,
            name: docData.title,
            content: docData.content
          });
        });
      }
    }
    renderListenCurrentDocCard();

    const copyBtn = document.getElementById('copyShareLinkBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        await copyTextToClipboard(window.location.href);
        copyBtn.classList.add('copy-success');
        const copiedTxt = escapeHtml(t('article.codeCopied'));
        copyBtn.innerHTML = `${SVG_ICONS.check} <span class="btn-text-full" style="color:#10b981;">${copiedTxt}</span><span class="btn-text-short" style="color:#10b981;">${copiedTxt}</span>`;
        setTimeout(() => {
          copyBtn.classList.remove('copy-success');
          copyBtn.innerHTML = `${SVG_ICONS.link} <span class="btn-text-full">${escapeHtml(t('article.copyLink'))}</span><span class="btn-text-short">${escapeHtml(t('article.copyLinkShort'))}</span>`;
        }, 2000);
      });
    }
  }

  if (docData.type === 'markdown') {
    renderMarkdownDoc(docData.content, docData.frontmatter, docData.raw_frontmatter);
  } else if (docData.type === 'pdf') {
    const fileBase = (docData.rel_path || '').split('/').pop() || 'document.pdf';
    const sharePdfUrl = `/api/share/raw?id=${encodeURIComponent(docData.id)}&file=${encodeURIComponent(fileBase)}`;
    renderPdfDoc(sharePdfUrl, title);
  } else if (docData.type === 'html') {
    renderHtmlDoc(docData.path, docData.content);
  } else {
    renderCodeDoc(docData.content, docData.path);
  }

  if (el.docPagination) {
    el.docPagination.style.display = 'none';
    el.docPagination.innerHTML = '';
  }

  let footerEl = document.getElementById('sharedReaderFooter');
  if (!footerEl && el.articleContainer) {
    footerEl = document.createElement('div');
    footerEl.id = 'sharedReaderFooter';
    footerEl.className = 'shared-reader-footer';
    el.articleContainer.appendChild(footerEl);
  }
  if (footerEl) {
    footerEl.innerHTML = `
      <div>由 <strong>DocLens</strong> 轻量技术知识库驱动 · 单篇只读保护</div>
      <a href="/" target="_self">进入主知识库</a>
    `;
    footerEl.style.display = 'flex';
  }

  resetDocScroll();
}
