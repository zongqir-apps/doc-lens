import { applyStaticBranding, getActiveLocaleInfo, initRuntimeMode, isMultiLocaleStaticBook, resolveLocaleForRoute, translateRouteToLocale, updateStaticLocalFolderControls } from './modules/api.js';
import { bindDOMElements } from './modules/app-bindings.js';
import { hydrateGlobalRecentFromBootstrap, renderGlobalDesk } from './modules/desk.js';
import { renderFavorites, renderRecentReads } from './modules/favorites.js';
import { initLucideIcons, initVisibleShellIcons } from './modules/icons.js';
import { registerShareChapterHandler } from './modules/markdown.js';
import { applyTheme, applyTtsCapability, bindGlobalKeybindings, initFabDragAndPosition, initFontPreferences, initI18nListener, initSessionSecurityActions, initSidebarTabs } from './modules/preferences.js';
import { handlePwaShortcutAction, initPwaExperience, replaceAppHistory, scheduleDeferredPwaUX, syncPwaNavIndexFromHistory } from './modules/pwa.js';
import { initReadingProgressTracker, routeTo } from './modules/reader.js';
import { isUtilityRepo } from './modules/repo-meta.js';
import { el, isExcerptsEnabledLite, isLocalFolderActive, state } from './modules/state.js';
import { initDesktopSidebar, initDesktopToc, initTocLevelControl } from './modules/toc.js';
import { checkAuth, loadRepos, prepareBackgroundRepoForDesk, selectRepo } from './modules/tree.js';
import { flushPendingScrollSync, syncUserStateFromServer } from './modules/user-state.js';
import { safeDecodeURIComponent } from './modules/utils.js';
import { initWorkspaceSwitcher, isGlobalDeskEnabled, syncWorkspaceSwitcherUI } from './modules/workspace-switcher.js';

function schedulePostPaintIdle(fn, delayMs = 500, timeoutMs = 2200) {
  const kick = () => {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => fn(), { timeout: timeoutMs });
    } else {
      setTimeout(fn, 200);
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(kick, delayMs));
  } else {
    setTimeout(kick, delayMs);
  }
}

function syncExcerptEntryVisibility(optimistic = false) {
  const enabled = optimistic ? !state.isShareMode : isExcerptsEnabledLite();
  const show = enabled ? 'inline-flex' : 'none';
  const hide = enabled ? 'none' : 'inline-flex';
  const setDisp = (id, val) => {
    const n = document.getElementById(id);
    if (n) n.style.display = val;
  };
  setDisp('excerptsHubBtn', show);
  setDisp('tocModeTabs', show);
  setDisp('tocFallbackTitle', hide);
  setDisp('mobileTocModeTabs', show);
  setDisp('mobileTocFallbackTitle', hide);
}

let shareReaderModPromise = null;
function loadShareReaderModule() {
  if (!shareReaderModPromise) {
    shareReaderModPromise = import('./modules/share-reader.js').then((m) => {
      registerShareChapterHandler(m.switchSharedChapter);
      return m;
    });
  }
  return shareReaderModPromise;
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
  initVisibleShellIcons();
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
  initTocLevelControl();
  initDesktopToc();
  initDesktopSidebar();
  bindGlobalKeybindings();
  initFabDragAndPosition();
  initWorkspaceSwitcher();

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

  window.addEventListener('popstate', async (event) => {
    if (state.isInternalHashChange) return;
    syncPwaNavIndexFromHistory(event.state);
    const sm = window.location.pathname.match(/^\/(s|share)\/([a-zA-Z0-9_-]+)\/?$/);
    if (sm) {
      const shareMod = await loadShareReaderModule();
      const targetShareId = sm[2];
      const hashSub = safeDecodeURIComponent((window.location.hash || '').replace(/^#/, ''));
      // 如果已处于该专栏分享中，仅仅是 hash (subpath) 变动（含回退至默认根章节空 hash），只平滑切章节不重计 view_count
      if (state.isShareMode && state.shareId === targetShareId && state.currentShareDoc && state.currentShareDoc.is_folder) {
        const targetSub = hashSub || state.sharedDefaultSubpath || '';
        if (targetSub && targetSub !== state.sharedActiveSubpath) {
          shareMod.switchSharedChapter(targetSub);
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
      const effectivePass = state.sharePasscode || shareMod.getStoredSharePasscode(targetShareId) || '';
      shareMod.loadSharedDoc(targetShareId, effectivePass, hashSub);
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
    const [shareMod, audioMod, queueMod] = await Promise.all([
      loadShareReaderModule(),
      import('./modules/audio.js'),
      import('./modules/listen-queue.js')
    ]);
    audioMod.initAudioPlayer();
    queueMod.initPodcastSheetAndSleepTimer();
    const initSubpath = safeDecodeURIComponent((window.location.hash || '').replace(/^#/, ''));
    window.addEventListener('hashchange', () => {
      if (state.isInternalHashChange) return;
      if (state.isShareMode && state.currentShareDoc && state.currentShareDoc.is_folder) {
        const newSub = safeDecodeURIComponent((window.location.hash || '').replace(/^#/, ''));
        const targetSub = newSub || state.sharedDefaultSubpath || '';
        if (targetSub && targetSub !== state.sharedActiveSubpath) {
          shareMod.switchSharedChapter(targetSub);
        }
      }
    });
    const urlParams = new URLSearchParams(window.location.search);
    const urlPass = urlParams.get('pwd') || urlParams.get('passcode') || '';
    const effectivePass = urlPass || state.sharePasscode || shareMod.getStoredSharePasscode(state.shareId) || '';
    if (urlPass) {
      state.sharePasscode = urlPass;
      shareMod.setStoredSharePasscode(state.shareId, urlPass);
      // 安全边界：立即抹除地址栏中的明文 pwd/passcode，防止泄露进浏览器历史与外链 Referer
      urlParams.delete('pwd');
      urlParams.delete('passcode');
      const remaining = urlParams.toString();
      const scrubbedUrl = window.location.pathname + (remaining ? '?' + remaining : '') + window.location.hash;
      replaceAppHistory(scrubbedUrl);
    }
    await shareMod.loadSharedDoc(state.shareId, effectivePass, initSubpath);
    schedulePostPaintIdle(() => {
      scheduleDeferredPwaUX();
      initLucideIcons(document);
    }, 500, 1500);
    return;
  }

  await initRuntimeMode();
  updateStaticLocalFolderControls();
  const isHomeRoute = !initPath || initPath === '/';

  // 手机 PWA 书桌首屏乐观秒绘：在 /api/auth/me?bootstrap=1 往返完成前先用本地已授权缓存秒出书桌，消除白屏等待
  let paintedOptimisticDesk = false;
  if (isHomeRoute && !state.isStaticMode && !isLocalFolderActive()) {
    try {
      const cachedRepos = JSON.parse(localStorage.getItem('doc_lens_repos_cache_v1') || 'null');
      if (Array.isArray(cachedRepos) && cachedRepos.length > 0) {
        state.repos = cachedRepos;
        if (isGlobalDeskEnabled()) {
          state.isGlobalDesk = true;
          state.currentPath = '/';
          syncExcerptEntryVisibility(true);
          syncWorkspaceSwitcherUI();
          renderGlobalDesk({ skipNetworkFeed: true });
          paintedOptimisticDesk = true;
        } else {
          state.repos = [];
        }
      }
    } catch (_) {
      state.repos = [];
    }
  }

  const boot = await checkAuth({
    bootstrap: !state.isStaticMode,
    recent: !state.isStaticMode && isHomeRoute
  });
  syncExcerptEntryVisibility(false);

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
        prepareBackgroundRepoForDesk(bgRepo);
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
            const dashMod = await import('./modules/dashboard.js');
            dashMod.renderWelcomeDashboard();
          }
        }
      }
    }
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.bootSettled = '1';
      if (paintedOptimisticDesk) document.documentElement.dataset.bootOptimistic = '1';
    }
    schedulePostPaintIdle(() => {
      scheduleDeferredPwaUX();
      initLucideIcons(document);
      if (typeof window !== 'undefined' && (!window.matchMedia || !window.matchMedia('(hover: none) and (pointer: coarse)').matches)) {
        import('./modules/tooltip.js').then((m) => m.initGlobalTooltips()).catch(() => {});
      }
      if (state.ttsEnabled && !state.isShareMode && !state.isStaticMode && !isLocalFolderActive()) {
        Promise.all([import('./modules/audio.js'), import('./modules/listen-queue.js')])
          .then(([audioMod, queueMod]) => {
            audioMod.initAudioPlayer();
            queueMod.initPodcastSheetAndSleepTimer();
            return queueMod.loadListenQueue();
          })
          .catch(() => {});
      }
      if (!state.isStaticMode && state.capabilities?.share !== false) {
        import('./modules/share-hub.js')
          .then((m) => m.loadAllShares())
          .catch(() => {}); // 异步预加载公开链接数据与更新 Header 角标
      }
      if (!state.isShareMode) {
        Promise.all([import('./modules/excerpts-ui.js'), import('./modules/excerpts-store.js')])
          .then(([uiMod, storeMod]) => {
            uiMod.initExcerptsFeature();
            return storeMod.loadExcerpts(false);
          })
          .catch(() => {});
      }
    }, 500, 2200);
    handlePwaShortcutAction();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
