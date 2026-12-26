import { applyStaticBranding, getActiveLocaleInfo, initRuntimeMode, isMultiLocaleStaticBook, resolveLocaleForRoute, translateRouteToLocale, updateStaticLocalFolderControls } from './modules/api.js';
import { bindDOMElements } from './modules/app-bindings.js';
import { initAudioPlayer } from './modules/audio.js';
import { renderWelcomeDashboard } from './modules/dashboard.js';
import { hydrateGlobalRecentFromBootstrap, renderGlobalDesk } from './modules/desk.js';
import { loadExcerpts } from './modules/excerpts-store.js';
import { initExcerptsFeature } from './modules/excerpts-ui.js';
import { renderFavorites, renderRecentReads } from './modules/favorites.js';
import { initLucideIcons } from './modules/icons.js';
import { loadListenQueue } from './modules/listen-queue.js';
import { isLocalFolderActive } from './modules/local-dir-provider.js';
import { initMarkdownParser, registerShareChapterHandler } from './modules/markdown.js';
import { initMermaid } from './modules/mermaid.js';
import { initMermaidLightboxEvents } from './modules/mermaid-lightbox.js';
import { applyTheme, applyTtsCapability, bindGlobalKeybindings, initFabDragAndPosition, initFontPreferences, initI18nListener, initSessionSecurityActions, initSidebarTabs } from './modules/preferences.js';
import { handlePwaShortcutAction, initPwaExperience, replaceAppHistory, syncPwaNavIndexFromHistory } from './modules/pwa.js';
import { initReadingProgressTracker, routeTo } from './modules/reader.js';
import { isUtilityRepo } from './modules/repo-meta.js';
import { getStoredSharePasscode, loadSharedDoc, setStoredSharePasscode, switchSharedChapter } from './modules/share-reader.js';
import { el, state } from './modules/state.js';
import { initDesktopSidebar, initDesktopToc, initTocLevelControl } from './modules/toc.js';
import { initGlobalTooltips } from './modules/tooltip.js';
import { checkAuth, loadRepos, selectRepo } from './modules/tree.js';
import { flushPendingScrollSync, syncUserStateFromServer } from './modules/user-state.js';
import { safeDecodeURIComponent } from './modules/utils.js';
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

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
