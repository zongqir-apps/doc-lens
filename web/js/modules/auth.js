import { fetchAuthMe } from './api.js';
import { clearMemoryDocCache } from './doc-cache.js';
import { loadRecentCreated, renderFavorites, renderRecentReads } from './favorites.js';
import { applyTtsCapability, closeModal, openModal } from './preferences.js';
import { clearPwaPrivateCache } from './pwa.js';
import { routeTo } from './reader.js';
import { el, isLocalFolderActive, setRawShareChannels, state } from './state.js';
import { loadRepos, selectRepo } from './tree.js';
import { syncUserStateFromServer } from './user-state.js';

export function clearPrivateSessionState() {
  clearMemoryDocCache();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('doc_lens_excerpts_srv_v1');
      localStorage.removeItem('doc_lens_excerpts_pending_v1');
    }
  } catch (_) {}
  if (state.excerptsUiReady) {
    import('./excerpts-store.js').then((m) => m.clearPrivateServerExcerptsCache()).catch(() => {});
  }
  if (state.repoTreeCache && typeof state.repoTreeCache.clear === 'function') {
    state.repoTreeCache.clear();
  }
  if (state.inFlightTrees && typeof state.inFlightTrees.clear === 'function') {
    state.inFlightTrees.clear();
  }
  if (state.docAbortController) {
    try { state.docAbortController.abort(); } catch (_) {}
    state.docAbortController = null;
  }
  if (state.treeAbortController) {
    try { state.treeAbortController.abort(); } catch (_) {}
    state.treeAbortController = null;
    state.treeAbortRepoID = null;
  }
  state.currentDoc = null;
  state.currentPath = '';
  state.treeData = null;
  state.prevDoc = null;
  state.nextDoc = null;
  state.repos = [];
  state.currentRepo = null;
  state.globalRecentCache = null;
  state.globalRecentFetchedAt = 0;
  state.bootstrapData = null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('doc_lens_repos_cache_v1');
      localStorage.removeItem('doc_lens_global_recent_v1');
    }
  } catch (_) {}
  try {
    if (typeof sessionStorage !== 'undefined') {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('doc_lens_')) {
          sessionStorage.removeItem(k);
        }
      }
    }
  } catch (_) {}
  if (el.articleBody) el.articleBody.innerHTML = '';
  if (el.fileTree) el.fileTree.innerHTML = '';
  if (el.tocList) el.tocList.innerHTML = '';
  if (el.mobileTocList) el.mobileTocList.innerHTML = '';
  if (el.docPagination) {
    el.docPagination.innerHTML = '';
    el.docPagination.style.display = 'none';
  }
}

export async function checkAuth(options = {}) {
  try {
    const data = await fetchAuthMe(options);
    if (data && data.reauthRedirect) {
      return null;
    }
    state.authenticated = !!data.authenticated;
    if (typeof data.tts_enabled === 'boolean') {
      applyTtsCapability(data.tts_enabled);
    }
    setRawShareChannels(data.share_channels);
    if (!state.authenticated) {
      state.bootstrapData = null;
      clearPrivateSessionState();
      clearPwaPrivateCache();
      openModal(el.loginModal);
      if (el.loginPass) el.loginPass.focus();
      return null;
    }
    state.bootstrapData = (data.repos || data.user_state || data.global_recent) ? data : null;
    closeModal(el.loginModal);
    return state.bootstrapData;
  } catch (e) {
    // 离线冷启动且本地已有知识库缓存时，允许离线只读进入而非被登录弹层锁死
    let hasOfflineRepos = false;
    try {
      hasOfflineRepos = typeof localStorage !== 'undefined' && !!localStorage.getItem('doc_lens_repos_cache_v1');
    } catch (_) {}
    if (typeof navigator !== 'undefined' && navigator.onLine === false && hasOfflineRepos) {
      state.authenticated = true;
      state.bootstrapData = null;
      closeModal(el.loginModal);
      return null;
    }
    openModal(el.loginModal);
    return null;
  }
}

export async function handleLoginSubmit(e) {
  e.preventDefault();
  if (el.loginError) el.loginError.textContent = '';
  const pass = el.loginPass ? el.loginPass.value.trim() : '';
  if (!pass) return;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pass })
    });
    const data = await res.json();
    if (!res.ok) {
      if (el.loginError) el.loginError.textContent = data.error || '密码授权失败';
      return;
    }
    state.authenticated = true;
    if (typeof data.tts_enabled === 'boolean') {
      applyTtsCapability(data.tts_enabled);
    }
    setRawShareChannels(data.share_channels);
    closeModal(el.loginModal);
    if (el.loginPass) el.loginPass.value = '';
    await syncUserStateFromServer();
    import('./excerpts-store.js').then((m) => m.loadExcerpts(true)).catch(() => {});
    renderFavorites();
    renderRecentReads();
    if (state.ttsEnabled && !state.isShareMode && !state.isStaticMode && !isLocalFolderActive()) {
      import('./listen-queue.js').then((m) => m.loadListenQueue()).catch(() => {});
    }
    await loadRepos();

    const curPath = window.location.pathname;
    if (curPath && curPath !== '/') {
      await routeTo(curPath, false);
    } else if (state.repos.length > 0) {
      await selectRepo(state.repos[0].ID, true, { replaceHistory: true });
      if (window.location.pathname === '/' || window.location.pathname === state.repos[0].RoutePrefix) {
        import('./dashboard.js').then((m) => m.renderWelcomeDashboard()).catch(() => {});
      }
      if (state.activeSidebarTab === 'recent') loadRecentCreated(state.repos[0].ID);
    }
  } catch (err) {
    if (el.loginError) el.loginError.textContent = '网络通信失败，请检查服务状态';
  }
}
