import { applyStaticBranding, getActiveLocaleInfo, isMultiLocaleStaticBook, updateStaticLocalFolderControls } from './api.js';
import { clearRecentReads, loadRecentCreated } from './favorites.js';
import { closeAllModals, closeMobileSidebar, closeModal, toggleMobileSidebar } from './preferences.js';
import { replaceAppHistory, showPwaToast } from './pwa.js';
import { routeTo } from './reader.js';
import { el, isLocalFolderActive, state } from './state.js';
import { toggleDesktopSidebar } from './toc.js';
import { checkAuth, clearSearch, closeRepoDropdown, collapseAllTreeNodes, ensureCurrentRepoTreeLoaded, handleLoginSubmit, loadRepos, loadTree, onSearchInput, selectRepo, toggleRepoDropdown } from './tree.js';
import { copyTextToClipboard } from './utils.js';

let shareAdminModPromise = null;
function loadShareAdmin() {
  if (!shareAdminModPromise) shareAdminModPromise = import('./share-admin.js');
  return shareAdminModPromise;
}

let searchModPromise = null;
function loadSearchMod() {
  if (!searchModPromise) searchModPromise = import('./search.js');
  return searchModPromise;
}

function generateLocalPasscode() {
  const chars = '23456789abcdefghjkmnpqrstuvwxyz';
  let out = '';
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export function bindDOMElements() {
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
      import('./dashboard.js').then((m) => m.renderWelcomeDashboard()).catch(() => {});
    }
    updateStaticLocalFolderControls();
    import('./excerpts-store.js').then((m) => m.loadExcerpts(false)).catch(() => {});
    showPwaToast(t('header.localFolderLoadedToast', { name: result.repo.Name, count: result.fileCount }), 3400);
  };

  if (el.openLocalFolderBtn) {
    el.openLocalFolderBtn.addEventListener('click', async () => {
      if (!isTouchMobileDevice() && typeof window.showDirectoryPicker === 'function') {
        try {
          const handle = await window.showDirectoryPicker({ mode: 'read' });
          const localMod = await import('./local-dir-provider.js');
          const result = await localMod.openLocalDirectoryHandle(handle);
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
    const localMod = await import('./local-dir-provider.js');
    const result = localMod.openLocalFileList(files);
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
      const localMod = await import('./local-dir-provider.js');
      localMod.clearLocalFolderSession();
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
        import('./dashboard.js').then((m) => m.renderWelcomeDashboard()).catch(() => {});
      }
      applyStaticBranding(state.staticManifest);
      updateStaticLocalFolderControls();
      import('./excerpts-store.js').then((m) => m.loadExcerpts(false)).catch(() => {});
      showPwaToast(t('header.localFolderExitedToast'), 2600);
    });
  }

  if (el.mainCopyShareBtn) {
    el.mainCopyShareBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.copyMainShareUrl()).catch(() => {}));
  }

  if (el.safeCopyShareBtn) {
    el.safeCopyShareBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.copySafeShareUrl()).catch(() => {}));
  }

  if (el.shareNativeBtn) {
    el.shareNativeBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.shareActiveLinkNatively()).catch(() => {}));
  }

  if (el.activeShareCopyPassBtn) {
    el.activeShareCopyPassBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.copyActiveSharePasscode()).catch(() => {}));
  }

  if (el.cancelShareBtn) {
    el.cancelShareBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.handleCancelShare()).catch(() => {}));
  }

  if (el.shareChannelPills) {
    el.shareChannelPills.addEventListener('click', (e) => {
      const btn = e.target.closest('.share-channel-pill');
      if (!btn) return;
      const ch = btn.getAttribute('data-channel');
      if (ch) loadShareAdmin().then((m) => m.setShareChannel(ch)).catch(() => {});
    });
  }

  if (el.sharesHubBtn) {
    el.sharesHubBtn.addEventListener('click', () => {
      import('./share-hub.js')
        .then((m) => m.openSharesHub())
        .catch(() => {});
    });
  }

  if (el.activeShareExpireSelect) {
    el.activeShareExpireSelect.addEventListener('change', (e) => loadShareAdmin().then((m) => m.handleActiveExpireChange(e)).catch(() => {}));
  }

  if (el.activeShareEditPassToggle) {
    el.activeShareEditPassToggle.addEventListener('click', () => {
      if (!el.activeSharePassDrawer) return;
      const isHidden = el.activeSharePassDrawer.style.display === 'none';
      el.activeSharePassDrawer.style.display = isHidden ? 'block' : 'none';
      if (isHidden && el.activeSharePassInput) {
        if (!el.activeSharePassInput.value) {
          el.activeSharePassInput.value = generateLocalPasscode();
        }
        el.activeSharePassInput.focus();
      }
    });
  }

  if (el.activeShareDiceBtn) {
    el.activeShareDiceBtn.addEventListener('click', () => {
      if (el.activeSharePassInput) el.activeSharePassInput.value = generateLocalPasscode();
    });
  }

  if (el.activeShareSavePassBtn) {
    el.activeShareSavePassBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.handleActiveSavePasscode()).catch(() => {}));
  }

  if (el.activeShareRemovePassBtn) {
    el.activeShareRemovePassBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.handleActiveRemovePasscode()).catch(() => {}));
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
          el.newSharePassInput.value = generateLocalPasscode();
        }
      } else {
        if (el.newSharePassWrap) el.newSharePassWrap.style.display = 'none';
      }
    });
  }

  if (el.newShareDiceBtn) {
    el.newShareDiceBtn.addEventListener('click', () => {
      if (el.newSharePassInput) el.newSharePassInput.value = generateLocalPasscode();
    });
  }

  if (el.startShareBtn) {
    el.startShareBtn.addEventListener('click', () => loadShareAdmin().then((m) => m.handleStartShare()).catch(() => {}));
  }

  if (el.sharePasscodeForm) {
    el.sharePasscodeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      import('./share-reader.js').then((m) => m.handleGuestPasscodeSubmit(e)).catch(() => {});
    });
  }

  // 轻摘录按需首击入口：在后台闲时加载完成前点击摘录本或右侧栏摘录 Tab 时瞬间按需拉起
  const excerptsHubBtn = document.getElementById('excerptsHubBtn');
  if (excerptsHubBtn) {
    excerptsHubBtn.addEventListener('click', () => {
      if (state.excerptsUiReady) return;
      import('./excerpts-ui.js').then((m) => {
        m.initExcerptsFeature();
        m.openExcerptsHub();
      }).catch(() => {});
    });
  }
  document.querySelectorAll('#tocModeTabs .toc-mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.excerptsUiReady) return;
      const tab = btn.getAttribute('data-toc-tab');
      import('./excerpts-ui.js').then((m) => {
        m.initExcerptsFeature();
        m.switchDesktopTocTab(tab);
      }).catch(() => {});
    });
  });
  document.querySelectorAll('#mobileTocModeTabs .toc-mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.excerptsUiReady) return;
      const tab = btn.getAttribute('data-mobile-toc-tab');
      import('./excerpts-ui.js').then((m) => {
        m.initExcerptsFeature();
        m.switchMobileTocTab(tab);
      }).catch(() => {});
    });
  });

  if (el.menuBtn) {
    el.menuBtn.addEventListener('click', () => {
      if (window.innerWidth <= 900) {
        toggleMobileSidebar();
      } else {
        toggleDesktopSidebar();
        ensureCurrentRepoTreeLoaded();
      }
    });
  }
  if (el.sidebarCollapseBtn) {
    el.sidebarCollapseBtn.addEventListener('click', () => toggleDesktopSidebar(true));
  }
  if (el.desktopSidebarFloatBtn) {
    el.desktopSidebarFloatBtn.addEventListener('click', () => {
      toggleDesktopSidebar(false);
      ensureCurrentRepoTreeLoaded();
    });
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
        import('./mindmap.js').then((m) => m.openDocMindmap(targetDoc)).catch(() => {});
      }
    });
  }
  if (el.copyOriginDocLinkBtn) {
    let originCopyTimer = null;
    el.copyOriginDocLinkBtn.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      let targetUrl = window.location.href;
      try {
        const m = await loadShareAdmin();
        targetUrl = m.getCurrentShareTargetUrl() || window.location.href;
      } catch (_) {}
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
      loadSearchMod().then((m) => m.openQuickSearchModal()).catch(() => {});
    });
    el.quickSearchBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        loadSearchMod().then((m) => m.openQuickSearchModal()).catch(() => {});
      }
    });
  }

  if (el.modalSearchInput) {
    el.modalSearchInput.addEventListener('input', (e) => loadSearchMod().then((m) => m.onModalSearchInput(e)).catch(() => {}));
    el.modalSearchInput.addEventListener('keydown', (e) => loadSearchMod().then((m) => m.onModalSearchKeydown(e)).catch(() => {}));
  }
  if (el.modalSearchClearBtn) {
    el.modalSearchClearBtn.addEventListener('click', () => loadSearchMod().then((m) => m.clearModalSearch()).catch(() => {}));
  }
  if (el.searchTabTitle) {
    el.searchTabTitle.addEventListener('click', () => loadSearchMod().then((m) => m.switchSearchMode('title')).catch(() => {}));
  }
  if (el.searchTabContent) {
    el.searchTabContent.addEventListener('click', () => loadSearchMod().then((m) => m.switchSearchMode('content')).catch(() => {}));
  }
  if (el.modalSearchScope) {
    el.modalSearchScope.addEventListener('change', () => {
      const val = el.modalSearchScope.value;
      state.searchModalScope = (val === '' || val === 'all_with_utility') ? val : 'all';
      try { localStorage.setItem('doc_lens_search_scope', state.searchModalScope); } catch (_) {}
      loadSearchMod().then((m) => m.triggerModalSearch(true)).catch(() => {});
    });
  }
  if (el.modalSearchResults) {
    el.modalSearchResults.addEventListener('touchmove', () => {
      if (el.modalSearchInput) el.modalSearchInput.blur();
    }, { passive: true });
  }

  const brandTitle = document.querySelector('.brand-title');
  if (brandTitle) {
    brandTitle.addEventListener('click', (e) => {
      e.preventDefault();
      if (state.isShareMode) {
        if (state.isSharedFolder && state.sharedDefaultSubpath) {
          import('./share-reader.js').then((m) => m.switchSharedChapter(state.sharedDefaultSubpath)).catch(() => {});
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
