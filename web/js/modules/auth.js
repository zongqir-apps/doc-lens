import { fetchAuthMe } from './api.js';
import { renderWelcomeDashboard } from './dashboard.js';
import { clearMemoryDocCache } from './doc-cache.js';
import { clearPrivateServerExcerptsCache, loadExcerpts } from './excerpts-store.js';
import { loadRecentCreated, renderFavorites, renderRecentReads } from './favorites.js';
import { isLocalFolderActive } from './local-dir-provider.js';
import { loadListenQueue } from './listen-queue.js';
import { applyTtsCapability, closeModal, openModal } from './preferences.js';
import { clearPwaPrivateCache } from './pwa.js';
import { routeTo } from './reader.js';
import { configureShareChannels } from './share-admin.js';
import { el, state } from './state.js';
import { loadRepos, selectRepo } from './tree.js';
import { syncUserStateFromServer } from './user-state.js';

export function clearPrivateSessionState() {
  clearMemoryDocCache();
  clearPrivateServerExcerptsCache();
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

export async function checkAuth() {
  try {
    const data = await fetchAuthMe();
    state.authenticated = !!data.authenticated;
    if (typeof data.tts_enabled === 'boolean') {
      applyTtsCapability(data.tts_enabled);
    }
    configureShareChannels(data.share_channels);
    if (!state.authenticated) {
      clearPrivateSessionState();
      clearPwaPrivateCache();
      openModal(el.loginModal);
      if (el.loginPass) el.loginPass.focus();
    } else {
      closeModal(el.loginModal);
    }
  } catch (e) {
    openModal(el.loginModal);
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
    configureShareChannels(data.share_channels);
    closeModal(el.loginModal);
    if (el.loginPass) el.loginPass.value = '';
    await syncUserStateFromServer();
    loadExcerpts(true).catch(() => {});
    renderFavorites();
    renderRecentReads();
    if (state.ttsEnabled && !state.isShareMode && !state.isStaticMode && !isLocalFolderActive()) {
      await loadListenQueue();
    }
    await loadRepos();

    const curPath = window.location.pathname;
    if (curPath && curPath !== '/') {
      await routeTo(curPath, false);
    } else if (state.repos.length > 0) {
      await selectRepo(state.repos[0].ID, true, { replaceHistory: true });
      if (window.location.pathname === '/' || window.location.pathname === state.repos[0].RoutePrefix) {
        renderWelcomeDashboard();
      }
      loadRecentCreated(state.repos[0].ID);
    }
  } catch (err) {
    if (el.loginError) el.loginError.textContent = '网络通信失败，请检查服务状态';
  }
}
