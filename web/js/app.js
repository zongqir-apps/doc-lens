import { applyStaticBranding, getActiveLocaleInfo, initRuntimeMode, isMultiLocaleStaticBook, resolveLocaleForRoute, translateRouteToLocale, updateStaticLocalFolderControls } from './modules/api.js';
import { initLucideIcons } from './modules/icons.js';
import { initAudioPlayer } from './modules/audio.js';
import { renderWelcomeDashboard } from './modules/dashboard.js';
import { hydrateGlobalRecentFromBootstrap, renderGlobalDesk } from './modules/desk.js';
import { clearRecentReads, loadRecentCreated, renderFavorites, renderRecentReads } from './modules/favorites.js';
import { loadExcerpts } from './modules/excerpts-store.js';
import { initExcerptsFeature } from './modules/excerpts-ui.js';
import { clearLocalFolderSession, isLocalFolderActive, openLocalDirectoryHandle, openLocalFileList } from './modules/local-dir-provider.js';
import { loadListenQueue } from './modules/listen-queue.js';
import { initMarkdownParser, registerShareChapterHandler } from './modules/markdown.js';
import { initMermaid } from './modules/mermaid.js';
import { initMermaidLightboxEvents } from './modules/mermaid-lightbox.js';
import { initMindmapEvents, openDocMindmap } from './modules/mindmap.js';
import { applyTheme, applyTtsCapability, bindGlobalKeybindings, closeAllModals, closeMobileSidebar, closeModal, initFabDragAndPosition, initFontPreferences, initI18nListener, initSessionSecurityActions, initSidebarTabs, toggleMobileSidebar } from './modules/preferences.js';
import { handlePwaShortcutAction, initPwaExperience, replaceAppHistory, showPwaToast, syncPwaNavIndexFromHistory } from './modules/pwa.js';
import { initReadingProgressTracker, routeTo } from './modules/reader.js';
import { isUtilityRepo } from './modules/repo-meta.js';
import { clearModalSearch, onModalSearchInput, onModalSearchKeydown, openQuickSearchModal, switchSearchMode, triggerModalSearch } from './modules/search.js';
import { copyActiveSharePasscode, copyMainShareUrl, copySafeShareUrl, generateRandomPasscode, getCurrentShareTargetUrl, handleActiveExpireChange, handleActiveRemovePasscode, handleActiveSavePasscode, handleCancelShare, handleStartShare, setShareChannel, shareActiveLinkNatively } from './modules/share-admin.js';
import { getStoredSharePasscode, handleGuestPasscodeSubmit, loadSharedDoc, setStoredSharePasscode, switchSharedChapter } from './modules/share-reader.js';
import { el, state } from './modules/state.js';
import { initDesktopSidebar, initDesktopToc, initTocLevelControl, toggleDesktopSidebar } from './modules/toc.js';
import { initGlobalTooltips } from './modules/tooltip.js';
import { checkAuth, clearSearch, closeRepoDropdown, collapseAllTreeNodes, handleLoginSubmit, loadRepos, loadTree, onSearchInput, selectRepo, toggleRepoDropdown } from './modules/tree.js';
import { flushPendingScrollSync, syncUserStateFromServer } from './modules/user-state.js';
import { copyTextToClipboard, safeDecodeURIComponent } from './modules/utils.js';
import { initWorkspaceSwitcher, isGlobalDeskEnabled, syncWorkspaceSwitcherUI } from './modules/workspace-switcher.js';

function scheduleIdleTask(fn, timeoutMs = 300, fallbackDelayMs = 80) {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => fn(), { timeout: timeoutMs });
  } else {
    setTimeout(fn, fallbackDelayMs);
  }
}

async function initApp() {
  try {
    if (!localStorage.getItem('doc_lens_cleaned_expanded_v1')) {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('doc_lens_expanded_dirs_')) {
          localStorage.removeItem(k);
        }
      }
      localStorage.setItem('doc_lens_cleaned_expanded_v1', '1');
    }
  } catch (e) {}

  if ('scrollRestoration' in history) {
    try { history.scrollRestoration = 'manual'; } catch (e) {}
  }

  bindDOMElements();
  initLucideIcons();
  const quickKbd = document.getElementById('quickSearchKbd');
  if (quickKbd && typeof navigator !== 'undefined') {
    const isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
    quickKbd.textContent = isApple ? '⌘K' : 'Ctrl K';
  }
  if (window.i18n && window.i18n.ready) {
    await window.i18n.ready;
  }
  if (window.i18n && window.i18n.apply) window.i18n.apply();
  initI18nListener();
  applyTheme(state.themeMode);
  initFontPreferences();
  initSessionSecurityActions();
  applyTtsCapability(state.ttsEnabled);
  initReadingProgressTracker();
  initMarkdownParser();
  registerShareChapterHandler(switchSharedChapter);
  initMermaid();
  initMermaidLightboxEvents();
  initTocLevelControl();
  initDesktopToc();
  initGlobalTooltips();
  initDesktopSidebar();
  bindGlobalKeybindings();
  initAudioPlayer();
  initFabDragAndPosition();
  initWorkspaceSwitcher();
  initExcerptsFeature();

  // 提前识别访客分享模式，避免 PWA 在访客页注册 SW 或轮询受 CF Access 保护的 / 与 /api/version
  const initPath = window.location.pathname;
  const shareMatch = initPath.match(/^\/(s|share)\/([a-zA-Z0-9_-]+)\/?$/);
  if (shareMatch) {
    state.isShareMode = true;
    state.shareId = shareMatch[2];
    document.body.classList.add('is-share-mode');
  }
  initPwaExperience();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingScrollSync();
  });
  window.addEventListener('pagehide', () => flushPendingScrollSync());

  initSidebarTabs();
  renderRecentReads();
  renderFavorites();

  window.addEventListener('popstate', (event) => {
    if (state.isInternalHashChange) return;
    syncPwaNavIndexFromHistory(event.state);
    const sm = window.location.pathname.match(/^\/(s|share)\/([a-zA-Z0-9_-]+)\/?$/);
    if (sm) {
      const targetShareId = sm[2];
      const hashSub = safeDecodeURIComponent((window.location.hash || '').replace(/^#/, ''));
      // 如果已处于该专栏分享中，仅仅是 hash (subpath) 变动（含回退至默认根章节空 hash），只平滑切章节不重计 view_count
      if (state.isShareMode && state.shareId === targetShareId && state.currentShareDoc && state.currentShareDoc.is_folder) {
        const targetSub = hashSub || state.sharedDefaultSubpath || '';
        if (targetSub && targetSub !== state.sharedActiveSubpath) {
          switchSharedChapter(targetSub);
          return;
        }
        if (hashSub === state.sharedActiveSubpath || (!hashSub && state.sharedActiveSubpath === state.sharedDefaultSubpath)) {
          return;
        }
      }
      state.isShareMode = true;
      state.shareId = targetShareId;
      document.body.classList.add('is-share-mode');
      if (el.sharedBadge) el.sharedBadge.style.display = 'inline-flex';
      if (el.sharedHomeBtn) el.sharedHomeBtn.style.display = 'inline-flex';
      const effectivePass = state.sharePasscode || getStoredSharePasscode(targetShareId) || '';
      loadSharedDoc(targetShareId, effectivePass, hashSub);
    } else {
      if (state.isShareMode) {
        state.isShareMode = false;
        state.shareId = null;
        state.sharedFolderTree = null;
        state.sharedActiveSubpath = '';
        state.sharedDefaultSubpath = '';
        document.body.classList.remove('is-share-mode', 'is-share-folder');
        if (el.sharedBadge) el.sharedBadge.style.display = 'none';
        if (el.sharedHomeBtn) el.sharedHomeBtn.style.display = 'none';
      }
      const nextPath = safeDecodeURIComponent(window.location.pathname).replace(/\/+$/, '') || '/';
      if (nextPath === state.currentPath && window.location.hash) {
        return;
      }
      if (isMultiLocaleStaticBook()) {
        const routeLocale = resolveLocaleForRoute(nextPath);
        if (routeLocale && window.i18n?.getLang && window.i18n.getLang() !== routeLocale) {
          window.i18n.setLang(routeLocale, { silent: true });
          applyStaticBranding(state.staticManifest, routeLocale);
        }
      }
      routeTo(window.location.pathname, false, { restoreScroll: true });
    }
  });

  // 检查是否为对外公开分享专属链接 (/s/:id 或 /share/:id)
  if (shareMatch) {
    state.isShareMode = true;
    state.shareId = shareMatch[2];
    document.body.classList.add('is-share-mode');
    if (el.sharedBadge) el.sharedBadge.style.display = 'inline-flex';
    if (el.sharedHomeBtn) el.sharedHomeBtn.style.display = 'inline-flex';
    const initSubpath = safeDecodeURIComponent((window.location.hash || '').replace(/^#/, ''));
    window.addEventListener('hashchange', () => {
      if (state.isInternalHashChange) return;
      if (state.isShareMode && state.currentShareDoc && state.currentShareDoc.is_folder) {
        const newSub = safeDecodeURIComponent((window.location.hash || '').replace(/^#/, ''));
        const targetSub = newSub || state.sharedDefaultSubpath || '';
        if (targetSub && targetSub !== state.sharedActiveSubpath) {
          switchSharedChapter(targetSub);
        }
      }
    });
    const urlParams = new URLSearchParams(window.location.search);
    const urlPass = urlParams.get('pwd') || urlParams.get('passcode') || '';
    const effectivePass = urlPass || state.sharePasscode || getStoredSharePasscode(state.shareId) || '';
    if (urlPass) {
      state.sharePasscode = urlPass;
      setStoredSharePasscode(state.shareId, urlPass);
      // 安全边界：立即抹除地址栏中的明文 pwd/passcode，防止泄露进浏览器历史与外链 Referer
      urlParams.delete('pwd');
      urlParams.delete('passcode');
      const remaining = urlParams.toString();
      const scrubbedUrl = window.location.pathname + (remaining ? '?' + remaining : '') + window.location.hash;
      replaceAppHistory(scrubbedUrl);
    }
    await loadSharedDoc(state.shareId, effectivePass, initSubpath);
    return;
  }

  await initRuntimeMode();
  updateStaticLocalFolderControls();
  const isHomeRoute = !initPath || initPath === '/';
  const boot = await checkAuth({
    bootstrap: !state.isStaticMode,
    recent: !state.isStaticMode && isHomeRoute
  });

  if (state.authenticated) {
    const canServerState = !state.isStaticMode && state.capabilities?.serverUserState !== false;
    if (boot && (boot.repos || boot.user_state)) {
      const tasks = [];
      if (canServerState) {
        tasks.push(syncUserStateFromServer(boot.user_state || null));
      }
      tasks.push(loadRepos(Array.isArray(boot.repos) ? boot.repos : null));
      await Promise.all(tasks);
      if (Array.isArray(boot.global_recent)) {
        hydrateGlobalRecentFromBootstrap(boot.global_recent);
      }
    } else {
      await Promise.all([
        canServerState ? syncUserStateFromServer() : Promise.resolve(),
        loadRepos()
      ]);
    }
    renderFavorites();
    renderRecentReads();
    syncWorkspaceSwitcherUI();
    if (!isHomeRoute) {
      // 如果访客直接打开特定语种链接（如 /en/02-mermaid-and-mindmap），静默同步界面语言避免触发 syncStaticBookLocale 竞态覆写深链
      if (isMultiLocaleStaticBook()) {
        const routeLocale = resolveLocaleForRoute(initPath);
        if (routeLocale && window.i18n && window.i18n.getLang && window.i18n.getLang() !== routeLocale) {
          await window.i18n.setLang(routeLocale, { silent: true });
          applyStaticBranding(state.staticManifest, routeLocale);
        }
      }
      await routeTo(initPath, false);
    } else if (state.repos.length > 0) {
      const useGlobalDesk = isGlobalDeskEnabled();
      const savedRepoId = isMultiLocaleStaticBook() ? '' : localStorage.getItem('doc_lens_last_repo');
      if (useGlobalDesk) {
        const savedRepo = state.repos.find(r => r.ID === savedRepoId && !isUtilityRepo(r));
        const bgRepo = savedRepo || state.repos.find(r => !isUtilityRepo(r)) || state.repos[0];
        state.isGlobalDesk = true;
        state.currentPath = '/';
        renderGlobalDesk();
        selectRepo(bgRepo.ID, false, { silentDashboard: true });
      } else {
        const localeInfo = isMultiLocaleStaticBook() ? getActiveLocaleInfo() : null;
        const manifestDefaultRepo = (localeInfo && localeInfo.repo_id) || state.staticManifest?.default_repo || '';
        const defaultRepo = state.repos.find(r => r.ID === manifestDefaultRepo) || state.repos.find(r => r.ID === savedRepoId) || state.repos.find(r => !isUtilityRepo(r)) || state.repos[0];
        await selectRepo(defaultRepo.ID, true, { replaceHistory: true });
        const rawDefaultDoc = state.staticManifest?.default_doc || '';
        const manifestDefaultDoc = (isMultiLocaleStaticBook() && rawDefaultDoc)
          ? (translateRouteToLocale(rawDefaultDoc, window.i18n?.getLang?.() || '') || rawDefaultDoc)
          : rawDefaultDoc;
        if (window.location.pathname === '/' || window.location.pathname === defaultRepo.RoutePrefix) {
          const lastDoc = localStorage.getItem('doc_lens_last_active_' + defaultRepo.ID);
          if (!lastDoc && manifestDefaultDoc) {
            await routeTo(manifestDefaultDoc, false, { replaceState: true });
          } else if (!lastDoc) {
            renderWelcomeDashboard();
          }
        }
      }
    }
    scheduleIdleTask(() => {
      if (state.ttsEnabled && !state.isShareMode && !state.isStaticMode && !isLocalFolderActive()) {
        loadListenQueue().catch(() => {});
      }
      if (!state.isStaticMode && state.capabilities?.share !== false) {
        import('./modules/share-hub.js')
          .then((m) => m.loadAllShares())
          .catch(() => {}); // 异步预加载公开链接数据与更新 Header 角标
      }
      loadExcerpts(false).catch(() => {});
    });
    handlePwaShortcutAction();
  }
}

function bindDOMElements() {
  el.menuBtn = document.getElementById('menuBtn');
  el.sidebar = document.getElementById('sidebar');
  el.sidebarOverlay = document.getElementById('sidebarOverlay');
  el.closeSidebarBtn = document.getElementById('closeSidebarBtn');
  el.sidebarCollapseBtn = document.getElementById('sidebarCollapseBtn');
  el.desktopSidebarFloatBtn = document.getElementById('desktopSidebarFloatBtn');
  el.sidebarResizer = document.getElementById('sidebarResizer');
  el.searchInput = document.getElementById('searchInput');
  el.clearSearchBtn = document.getElementById('clearSearchBtn');
  el.quickSearchBtn = document.getElementById('quickSearchBtn');

  el.searchModal = document.getElementById('searchModal');
  el.modalSearchInput = document.getElementById('modalSearchInput');
  el.modalSearchClearBtn = document.getElementById('modalSearchClearBtn');
  el.searchTabTitle = document.getElementById('searchTabTitle');
  el.searchTabContent = document.getElementById('searchTabContent');
  el.modalSearchScope = document.getElementById('modalSearchScope');
  el.modalSearchResults = document.getElementById('modalSearchResults');
  el.modalSearchCount = document.getElementById('modalSearchCount');
  el.fileTree = document.getElementById('fileTree');
  el.collapseAllBtn = document.getElementById('collapseAllBtn');
  el.refreshTreeBtn = document.getElementById('refreshTreeBtn');
  el.headerBreadcrumbs = document.getElementById('headerBreadcrumbs');

  el.headerFavorites = document.getElementById('headerFavorites');
  el.favoritesList = document.getElementById('favoritesList');
  el.favoritesCountBadge = document.getElementById('favoritesCountBadge');

  el.headerRecentReads = document.getElementById('headerRecentReads');
  el.clearRecentReadsBtn = document.getElementById('clearRecentReadsBtn');
  el.headerRecentCreated = document.getElementById('headerRecentCreated');
  el.refreshRecentCreatedBtn = document.getElementById('refreshRecentCreatedBtn');
  el.headerFileTree = document.getElementById('headerFileTree');

  el.contentArea = document.getElementById('contentArea');
  el.articleContainer = document.getElementById('articleContainer') || document.querySelector('.article-container');
  el.articleHeader = document.getElementById('articleHeader');
  el.articleMeta = document.getElementById('articleMeta');
  el.articleActions = document.getElementById('articleActions');
  el.articleBody = document.getElementById('articleBody');
  el.docPagination = document.getElementById('docPagination');

  el.tocSidebar = document.getElementById('tocSidebar');
  el.tocList = document.getElementById('tocList');
  el.mobileTocList = document.getElementById('mobileTocList');
  el.tocLevelCtrl = document.getElementById('tocLevelCtrl');
  el.mobileTocLevelCtrl = document.getElementById('mobileTocLevelCtrl');
  el.tocCollapseBtn = document.getElementById('tocCollapseBtn');
  el.desktopTocFloatBtn = document.getElementById('desktopTocFloatBtn');
  el.tocResizer = document.getElementById('tocResizer');
  el.fabTocBtn = document.getElementById('fabTocBtn');
  el.fabContainer = document.getElementById('fabContainer');
  el.mobileMindmapBtn = document.getElementById('mobileMindmapBtn');
  el.mobileTocModal = document.getElementById('mobileTocModal');
  el.copyOriginDocLinkBtn = document.getElementById('copyOriginDocLinkBtn');
  el.copyOriginLinkText = document.getElementById('copyOriginLinkText');

  el.loginModal = document.getElementById('loginModal');
  el.loginForm = document.getElementById('loginForm');
  el.loginPass = document.getElementById('loginPass');
  el.loginError = document.getElementById('loginError');

  // 分享功能相关 DOM 元素 (单卡片一体化无缝修改模型)
  el.shareDocModal = document.getElementById('shareDocModal');
  el.shareModalHeading = document.getElementById('shareModalHeading');
  el.shareModalDocIcon = document.getElementById('shareModalDocIcon');
  el.shareModalDocTitle = document.getElementById('shareModalDocTitle');
  el.shareModalDocPath = document.getElementById('shareModalDocPath');
  el.shareCreateIntro = document.getElementById('shareCreateIntro');

  el.shareActivePanel = document.getElementById('shareActivePanel');
  el.shareActiveStatusWrap = document.getElementById('shareActiveStatusWrap');
  el.shareLiveDot = document.getElementById('shareLiveDot');
  el.shareLiveText = document.getElementById('shareLiveText');
  el.shareActiveUrlInput = document.getElementById('shareActiveUrlInput');
  el.mainCopyShareBtn = document.getElementById('mainCopyShareBtn');
  el.copyBtnText = document.getElementById('copyBtnText');
  el.safeCopyShareBtn = document.getElementById('safeCopyShareBtn');
  el.shareNativeBtn = document.getElementById('shareNativeBtn');
  el.safeCopyBtnText = document.getElementById('safeCopyBtnText');
  el.activeShareCopyPassBtn = document.getElementById('activeShareCopyPassBtn');
  el.shareViewCounter = document.getElementById('shareViewCounter');
  el.cancelShareBtn = document.getElementById('cancelShareBtn');
  el.shareChannelBar = document.getElementById('shareChannelBar');
  el.shareChannelPills = document.getElementById('shareChannelPills');
  el.shareChannelTip = document.getElementById('shareChannelTip');

  el.activeShareExpireSelect = document.getElementById('activeShareExpireSelect');
  el.activeShareExpireDesc = document.getElementById('activeShareExpireDesc');
  el.activeSharePassDesc = document.getElementById('activeSharePassDesc');
  el.activeShareEditPassToggle = document.getElementById('activeShareEditPassToggle');
  el.activeSharePassDrawer = document.getElementById('activeSharePassDrawer');
  el.activeSharePassInput = document.getElementById('activeSharePassInput');
  el.activeShareDiceBtn = document.getElementById('activeShareDiceBtn');
  el.activeShareSavePassBtn = document.getElementById('activeShareSavePassBtn');
  el.activeShareRemovePassBtn = document.getElementById('activeShareRemovePassBtn');
  el.activeShareClosePassBtn = document.getElementById('activeShareClosePassBtn');

  el.shareCreatePanel = document.getElementById('shareCreatePanel');
  el.newShareExpireSelect = document.getElementById('newShareExpireSelect');
  el.newShareEnablePass = document.getElementById('newShareEnablePass');
  el.newSharePassWrap = document.getElementById('newSharePassWrap');
  el.newSharePassInput = document.getElementById('newSharePassInput');
  el.newShareDiceBtn = document.getElementById('newShareDiceBtn');
  el.startShareBtn = document.getElementById('startShareBtn');

  // 全局公开链接管理弹窗
  el.sharesHubBtn = document.getElementById('sharesHubBtn');
  el.sharesCountBadge = document.getElementById('sharesCountBadge');
  el.sharesHubModal = document.getElementById('sharesHubModal');
  el.hubShareChannelBar = document.getElementById('hubShareChannelBar');
  el.hubShareChannelPills = document.getElementById('hubShareChannelPills');
  el.hubShareChannelTip = document.getElementById('hubShareChannelTip');
  el.sharesListContainer = document.getElementById('sharesListContainer');
  el.sharesSearchInput = document.getElementById('sharesSearchInput');
  el.sharesClearSearchBtn = document.getElementById('sharesClearSearchBtn');
  el.sharesRepoFilter = document.getElementById('sharesRepoFilter');
  el.sharesStatusFilter = document.getElementById('sharesStatusFilter');
  el.refreshSharesBtn = document.getElementById('refreshSharesBtn');

  el.sharePasscodeModal = document.getElementById('sharePasscodeModal');
  el.sharePasscodeForm = document.getElementById('sharePasscodeForm');
  el.guestPasscodeInput = document.getElementById('guestPasscodeInput');
  el.sharePasscodeError = document.getElementById('sharePasscodeError');
  el.sharePasscodePromptText = document.getElementById('sharePasscodePromptText');

  el.sharedBadge = document.getElementById('sharedBadge');
  el.sharedHomeBtn = document.getElementById('sharedHomeBtn');
  el.workspaceCtxSep = document.getElementById('workspaceCtxSep');
  el.workspaceSwitcherBtn = document.getElementById('workspaceSwitcherBtn');
  el.workspaceCtxDot = document.getElementById('workspaceCtxDot');
  el.workspaceCtxLabel = document.getElementById('workspaceCtxLabel');
  el.workspaceSwitcherModal = document.getElementById('workspaceSwitcherModal');
  el.workspaceSwitcherInput = document.getElementById('workspaceSwitcherInput');
  el.workspaceSwitcherClearBtn = document.getElementById('workspaceSwitcherClearBtn');
  el.workspaceSwitcherList = document.getElementById('workspaceSwitcherList');
  el.workspaceSwitcherFooter = document.getElementById('workspaceSwitcherFooter');
  el.openLocalFolderBtn = document.getElementById('openLocalFolderBtn');
  el.exitLocalFolderBtn = document.getElementById('exitLocalFolderBtn');
  el.langQuickToggleBtn = document.getElementById('langQuickToggleBtn');
  el.localFolderFileInput = document.getElementById('localFolderFileInput');
  el.localFilesMobileInput = document.getElementById('localFilesMobileInput');

  if (el.langQuickToggleBtn) {
    el.langQuickToggleBtn.addEventListener('click', () => {
      if (!window.i18n || typeof window.i18n.setLang !== 'function') return;
      const next = window.i18n.getLang() === 'zh-CN' ? 'en-US' : 'zh-CN';
      window.i18n.setLang(next);
    });
  }

  const isTouchMobileDevice = () => {
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    const coarse = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua) || coarse;
  };

  const activateLocalFolderResult = async (result) => {
    const t = window.t || ((k) => k);
    if (!result || !result.fileCount) {
      showPwaToast(t('header.localFolderEmptyToast'), 3200);
      return;
    }
    state.isLocalFolderMode = true;
    if (state.docCache) state.docCache.clear();
    if (state.repoTreeCache) state.repoTreeCache.clear();
    await loadRepos();
    await selectRepo(result.repo.ID, false);
    if (result.fileCount === 1 && result.firstRoute) {
      await routeTo(result.firstRoute, false);
    } else {
      replaceAppHistory(result.repo.RoutePrefix || '/local');
      renderWelcomeDashboard();
    }
    updateStaticLocalFolderControls();
    loadExcerpts(false).catch(() => {});
    showPwaToast(t('header.localFolderLoadedToast', { name: result.repo.Name, count: result.fileCount }), 3400);
  };

  if (el.openLocalFolderBtn) {
    el.openLocalFolderBtn.addEventListener('click', async () => {
      if (!isTouchMobileDevice() && typeof window.showDirectoryPicker === 'function') {
        try {
          const handle = await window.showDirectoryPicker({ mode: 'read' });
          const result = await openLocalDirectoryHandle(handle);
          await activateLocalFolderResult(result);
        } catch (err) {
          if (err && err.name !== 'AbortError') {
            showPwaToast(err.message || '打开本地目录失败', 3000);
          }
        }
        return;
      }
      // 移动端浏览器普遍禁用或静默忽略 webkitdirectory，自动切换为多文件原生选择器确保 100% 可响应
      const supportsDirInput = !isTouchMobileDevice() && el.localFolderFileInput && ('webkitdirectory' in el.localFolderFileInput);
      const targetInput = supportsDirInput ? el.localFolderFileInput : (el.localFilesMobileInput || el.localFolderFileInput);
      if (targetInput) {
        targetInput.value = '';
        targetInput.click();
      }
    });
  }

  const handleLocalFilesSelected = async (e) => {
    const files = e.target && e.target.files ? e.target.files : [];
    if (!files.length) return;
    const result = openLocalFileList(files);
    await activateLocalFolderResult(result);
  };

  if (el.localFolderFileInput) {
    el.localFolderFileInput.addEventListener('change', handleLocalFilesSelected);
  }
  if (el.localFilesMobileInput) {
    el.localFilesMobileInput.addEventListener('change', handleLocalFilesSelected);
  }

  if (el.exitLocalFolderBtn) {
    el.exitLocalFolderBtn.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      clearLocalFolderSession();
      state.isLocalFolderMode = false;
      if (state.docCache) state.docCache.clear();
      if (state.repoTreeCache) state.repoTreeCache.clear();
      await loadRepos();
      if (state.repos.length > 0) {
        const localeInfo = isMultiLocaleStaticBook() ? getActiveLocaleInfo() : null;
        const targetRepoId = (localeInfo && localeInfo.repo_id) || state.staticManifest?.default_repo;
        const defaultRepo = state.repos.find(r => r.ID === targetRepoId) || state.repos[0];
        await selectRepo(defaultRepo.ID, false);
        replaceAppHistory('/');
        renderWelcomeDashboard();
      }
      applyStaticBranding(state.staticManifest);
      updateStaticLocalFolderControls();
      loadExcerpts(false).catch(() => {});
      showPwaToast(t('header.localFolderExitedToast'), 2600);
    });
  }

  if (el.mainCopyShareBtn) {
    el.mainCopyShareBtn.addEventListener('click', copyMainShareUrl);
  }

  if (el.safeCopyShareBtn) {
    el.safeCopyShareBtn.addEventListener('click', copySafeShareUrl);
  }

  if (el.shareNativeBtn) {
    el.shareNativeBtn.addEventListener('click', shareActiveLinkNatively);
  }

  if (el.activeShareCopyPassBtn) {
    el.activeShareCopyPassBtn.addEventListener('click', copyActiveSharePasscode);
  }

  if (el.cancelShareBtn) {
    el.cancelShareBtn.addEventListener('click', handleCancelShare);
  }

  if (el.shareChannelPills) {
    el.shareChannelPills.addEventListener('click', (e) => {
      const btn = e.target.closest('.share-channel-pill');
      if (!btn) return;
      const ch = btn.getAttribute('data-channel');
      if (ch) setShareChannel(ch);
    });
  }

  if (el.sharesHubBtn) {
    el.sharesHubBtn.addEventListener('click', () => {
      import('./modules/share-hub.js')
        .then((m) => m.openSharesHub())
        .catch(() => {});
    });
  }

  if (el.activeShareExpireSelect) {
    el.activeShareExpireSelect.addEventListener('change', handleActiveExpireChange);
  }

  if (el.activeShareEditPassToggle) {
    el.activeShareEditPassToggle.addEventListener('click', () => {
      if (!el.activeSharePassDrawer) return;
      const isHidden = el.activeSharePassDrawer.style.display === 'none';
      el.activeSharePassDrawer.style.display = isHidden ? 'block' : 'none';
      if (isHidden && el.activeSharePassInput) {
        if (!el.activeSharePassInput.value) {
          el.activeSharePassInput.value = generateRandomPasscode();
        }
        el.activeSharePassInput.focus();
      }
    });
  }

  if (el.activeShareDiceBtn) {
    el.activeShareDiceBtn.addEventListener('click', () => {
      if (el.activeSharePassInput) el.activeSharePassInput.value = generateRandomPasscode();
    });
  }

  if (el.activeShareSavePassBtn) {
    el.activeShareSavePassBtn.addEventListener('click', handleActiveSavePasscode);
  }

  if (el.activeShareRemovePassBtn) {
    el.activeShareRemovePassBtn.addEventListener('click', handleActiveRemovePasscode);
  }

  if (el.activeShareClosePassBtn) {
    el.activeShareClosePassBtn.addEventListener('click', () => {
      if (el.activeSharePassDrawer) el.activeSharePassDrawer.style.display = 'none';
    });
  }

  if (el.newShareEnablePass) {
    el.newShareEnablePass.addEventListener('change', () => {
      if (el.newShareEnablePass.checked) {
        if (el.newSharePassWrap) el.newSharePassWrap.style.display = 'flex';
        if (el.newSharePassInput && !el.newSharePassInput.value) {
          el.newSharePassInput.value = generateRandomPasscode();
        }
      } else {
        if (el.newSharePassWrap) el.newSharePassWrap.style.display = 'none';
      }
    });
  }

  if (el.newShareDiceBtn) {
    el.newShareDiceBtn.addEventListener('click', () => {
      if (el.newSharePassInput) el.newSharePassInput.value = generateRandomPasscode();
    });
  }

  if (el.startShareBtn) {
    el.startShareBtn.addEventListener('click', handleStartShare);
  }

  if (el.sharePasscodeForm) {
    el.sharePasscodeForm.addEventListener('submit', handleGuestPasscodeSubmit);
  }

  if (el.menuBtn) {
    el.menuBtn.addEventListener('click', () => {
      if (window.innerWidth <= 900) {
        toggleMobileSidebar();
      } else {
        toggleDesktopSidebar();
      }
    });
  }
  if (el.sidebarCollapseBtn) {
    el.sidebarCollapseBtn.addEventListener('click', () => toggleDesktopSidebar(true));
  }
  if (el.desktopSidebarFloatBtn) {
    el.desktopSidebarFloatBtn.addEventListener('click', () => toggleDesktopSidebar(false));
  }
  if (el.sidebarOverlay) el.sidebarOverlay.addEventListener('click', closeMobileSidebar);
  if (el.closeSidebarBtn) el.closeSidebarBtn.addEventListener('click', closeMobileSidebar);

  const repoSwitcherBtn = document.getElementById('repoSwitcherBtn');
  const repoDropdownMenu = document.getElementById('repoDropdownMenu');
  if (repoSwitcherBtn && repoDropdownMenu) {
    repoSwitcherBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleRepoDropdown();
    });

    document.addEventListener('click', (e) => {
      if (!repoDropdownMenu.contains(e.target) && e.target !== repoSwitcherBtn && !repoSwitcherBtn.contains(e.target)) {
        closeRepoDropdown();
      }
    });
  }


  if (el.mobileMindmapBtn) {
    el.mobileMindmapBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (el.mobileTocModal) closeModal(el.mobileTocModal);
      const targetDoc = state.isShareMode ? state.currentShareDoc : state.currentDoc;
      if (targetDoc) {
        openDocMindmap(targetDoc);
      }
    });
  }
  if (el.copyOriginDocLinkBtn) {
    let originCopyTimer = null;
    el.copyOriginDocLinkBtn.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      const targetUrl = getCurrentShareTargetUrl() || window.location.href;
      const ok = await copyTextToClipboard(targetUrl);
      if (!ok) return;
      if (originCopyTimer) clearTimeout(originCopyTimer);
      if (el.copyOriginLinkText) el.copyOriginLinkText.textContent = t('article.copySuccessTip');
      el.copyOriginDocLinkBtn.style.color = '#10b981';
      originCopyTimer = setTimeout(() => {
        originCopyTimer = null;
        if (el.copyOriginLinkText) el.copyOriginLinkText.textContent = t('share.copyOriginLinkBtn');
        el.copyOriginDocLinkBtn.style.color = '';
      }, 2000);
    });
  }
  if (el.loginForm) el.loginForm.addEventListener('submit', handleLoginSubmit);
  if (el.searchInput) el.searchInput.addEventListener('input', onSearchInput);
  if (el.clearSearchBtn) el.clearSearchBtn.addEventListener('click', clearSearch);
  if (el.quickSearchBtn) {
    el.quickSearchBtn.addEventListener('click', () => {
      openQuickSearchModal();
    });
    el.quickSearchBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openQuickSearchModal();
      }
    });
  }

  if (el.modalSearchInput) {
    el.modalSearchInput.addEventListener('input', onModalSearchInput);
    el.modalSearchInput.addEventListener('keydown', onModalSearchKeydown);
  }
  if (el.modalSearchClearBtn) {
    el.modalSearchClearBtn.addEventListener('click', clearModalSearch);
  }
  if (el.searchTabTitle) {
    el.searchTabTitle.addEventListener('click', () => switchSearchMode('title'));
  }
  if (el.searchTabContent) {
    el.searchTabContent.addEventListener('click', () => switchSearchMode('content'));
  }
  if (el.modalSearchScope) {
    el.modalSearchScope.addEventListener('change', () => {
      state.searchModalScope = el.modalSearchScope.value === '' ? '' : 'all';
      try { localStorage.setItem('doc_lens_search_scope', state.searchModalScope); } catch (_) {}
      triggerModalSearch(true);
    });
  }
  if (el.modalSearchResults) {
    el.modalSearchResults.addEventListener('touchmove', () => {
      if (el.modalSearchInput) el.modalSearchInput.blur();
    }, { passive: true });
  }

  initMindmapEvents();

  const brandTitle = document.querySelector('.brand-title');
  if (brandTitle) {
    brandTitle.addEventListener('click', (e) => {
      e.preventDefault();
      if (state.isShareMode) {
        if (state.isSharedFolder && state.sharedDefaultSubpath) {
          switchSharedChapter(state.sharedDefaultSubpath);
        }
        return;
      }
      if (isMultiLocaleStaticBook() && !isLocalFolderActive()) {
        const info = getActiveLocaleInfo();
        routeTo(info?.route_prefix || '/', true);
        return;
      }
      routeTo('/', true);
    });
  }

  if (el.collapseAllBtn) {
    el.collapseAllBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      collapseAllTreeNodes();
    });
  }
  if (el.refreshTreeBtn) {
    el.refreshTreeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.currentRepo) loadTree(state.currentRepo.ID, true);
    });
  }

  function toggleSidebarSection(secId) {
    const sec = document.getElementById(secId);
    if (sec) sec.classList.toggle('collapsed');
  }

  if (el.headerFavorites) {
    el.headerFavorites.addEventListener('click', () => {
      const sec = document.getElementById('sectionFavorites');
      if (sec) sec.dataset.userToggled = 'true';
      toggleSidebarSection('sectionFavorites');
    });
  }

  if (el.headerRecentReads) {
    el.headerRecentReads.addEventListener('click', (e) => {
      if (e.target.closest('#clearRecentReadsBtn')) return;
      const sec = document.getElementById('sectionRecentReads');
      if (sec) sec.dataset.userToggled = 'true';
      toggleSidebarSection('sectionRecentReads');
    });
  }
  if (el.clearRecentReadsBtn) {
    el.clearRecentReadsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      clearRecentReads();
    });
  }

  if (el.headerRecentCreated) {
    el.headerRecentCreated.addEventListener('click', (e) => {
      if (e.target.closest('#refreshRecentCreatedBtn')) return;
      toggleSidebarSection('sectionRecentCreated');
    });
  }
  if (el.refreshRecentCreatedBtn) {
    el.refreshRecentCreatedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.currentRepo) loadRecentCreated(state.currentRepo.ID);
    });
  }

  if (el.headerFileTree) {
    el.headerFileTree.addEventListener('click', (e) => {
      if (e.target.closest('#collapseAllBtn') || e.target.closest('#refreshTreeBtn')) return;
      toggleSidebarSection('sectionFileTree');
    });
  }

  const scrollContainer = document.querySelector('.sidebar-scrollable-content');
  if (scrollContainer) {
    let sidebarScrollDebounce = null;
    scrollContainer.addEventListener('scroll', () => {
      if (state.currentRepo) {
        clearTimeout(sidebarScrollDebounce);
        sidebarScrollDebounce = setTimeout(() => {
          try {
            localStorage.setItem('doc_lens_sidebar_scroll_' + state.currentRepo.ID, scrollContainer.scrollTop);
          } catch (e) {}
        }, 100);
      }
    }, { passive: true });
  }



  // 通用模态框关闭与遮罩背景点击过滤（确认弹层与强制鉴权弹窗禁止点击背景误关）
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    if (overlay.id === 'appConfirmModal') return;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay && overlay.dataset.dismissible !== 'false') {
        closeAllModals();
      }
    });
  });

  document.querySelectorAll('.close-modal-btn').forEach(btn => {
    btn.addEventListener('click', closeAllModals);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
