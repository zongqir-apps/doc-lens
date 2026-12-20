// ==========================================================================
// Paseo HtmlFrame 通信桥接模块 (零外链 / 无源沙盒 / 双向 postMessage RPC)
// 独立浏览器运行态下 isPaseoEmbed() 恒为 false，所有现有路径 100% 保持不变。
// ==========================================================================

const RPC_TIMEOUT_MS = 30_000;

const pendingRpcMap = new Map();
let rpcSeq = 0;
let bridgeInitialized = false;
let initResolved = false;
let initPayload = null;
let initWaiters = [];
let bridgeCallbacks = {
  onTheme: null,
  onNavigate: null,
  onRenderRaw: null
};

export function getPaseoPlatform() {
  if (typeof document === 'undefined') return '';
  const val = document.documentElement?.dataset?.paseoPlatform;
  return typeof val === 'string' ? val.trim() : '';
}

export function isPaseoEmbed() {
  return getPaseoPlatform().length > 0;
}

export function getPaseoPublicOrigin() {
  const raw = initPayload && typeof initPayload.publicOrigin === 'string'
    ? initPayload.publicOrigin.trim()
    : '';
  return (raw || 'https://docs.zongqir.com').replace(/\/+$/, '');
}

export function getPaseoInitPrefs() {
  return (initPayload && initPayload.prefs && typeof initPayload.prefs === 'object')
    ? initPayload.prefs
    : {};
}

export function getPaseoInitPayload() {
  return initPayload;
}

export function postPaseoAction(type, payload = {}) {
  if (typeof window === 'undefined' || !window.parent || window.parent === window) {
    return false;
  }
  try {
    window.parent.postMessage({ type, ...payload }, '*');
    return true;
  } catch (_) {
    return false;
  }
}

function handleInboundMessage(event) {
  const data = event && event.data;
  if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;

  if (data.type === 'doclens:init') {
    initPayload = data;
    initResolved = true;
    const waiters = initWaiters;
    initWaiters = [];
    for (const resolve of waiters) {
      try { resolve(data); } catch (_) {}
    }
    if (typeof bridgeCallbacks.onTheme === 'function' && data.theme) {
      bridgeCallbacks.onTheme(data.theme);
    }
    return;
  }

  if (data.type === 'doclens:theme') {
    if (typeof bridgeCallbacks.onTheme === 'function' && data.theme) {
      bridgeCallbacks.onTheme(data.theme);
    }
    return;
  }

  if (data.type === 'doclens:navigate') {
    if (typeof bridgeCallbacks.onNavigate === 'function' && typeof data.path === 'string') {
      bridgeCallbacks.onNavigate(data.path, data);
    }
    return;
  }

  if (data.type === 'doclens:renderRaw') {
    if (typeof bridgeCallbacks.onRenderRaw === 'function') {
      bridgeCallbacks.onRenderRaw(data);
    }
    return;
  }

  if (data.type === 'doclens:rpc:res') {
    const id = data.id;
    const entry = pendingRpcMap.get(id);
    if (!entry) return;
    pendingRpcMap.delete(id);
    clearTimeout(entry.timer);
    if (entry.onAbort && entry.signal) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
    if (data.ok) {
      entry.resolve(data.data);
    } else {
      const err = new Error(typeof data.error === 'string' && data.error ? data.error : 'RPC request failed');
      err.code = data.code || 'rpc_error';
      if (data.status) err.status = data.status;
      entry.reject(err);
    }
  }
}

export function initPaseoBridge(callbacks = {}) {
  bridgeCallbacks = {
    onTheme: typeof callbacks.onTheme === 'function' ? callbacks.onTheme : null,
    onNavigate: typeof callbacks.onNavigate === 'function' ? callbacks.onNavigate : null,
    onRenderRaw: typeof callbacks.onRenderRaw === 'function' ? callbacks.onRenderRaw : null
  };
  if (typeof window === 'undefined') return;
  if (!bridgeInitialized) {
    bridgeInitialized = true;
    window.addEventListener('message', handleInboundMessage);
  }
  postPaseoAction('doclens:ready', { version: 1 });
}

export function waitForPaseoInit(timeoutMs = 2000) {
  if (initResolved && initPayload) return Promise.resolve(initPayload);
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => done(initPayload), timeoutMs);
    initWaiters.push(done);
  });
}

export function callPaseoRpc(method, params = {}, signal = null) {
  if (!isPaseoEmbed()) {
    return Promise.reject(new Error('Not running inside Paseo HtmlFrame'));
  }
  if (signal && signal.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    return Promise.reject(abortErr);
  }
  const id = `dl_${++rpcSeq}_${Date.now()}`;
  return new Promise((resolve, reject) => {
    let onAbort = null;
    const cleanup = () => {
      pendingRpcMap.delete(id);
      clearTimeout(timer);
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`RPC timeout: ${method}`));
    }, RPC_TIMEOUT_MS);
    if (signal) {
      onAbort = () => {
        cleanup();
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    pendingRpcMap.set(id, { resolve, reject, timer, signal, onAbort });
    const sent = postPaseoAction('doclens:rpc', { id, method, params });
    if (!sent) {
      cleanup();
      reject(new Error('Failed to send postMessage to Paseo host'));
    }
  });
}

export async function bootstrapPaseoEmbedApp(deps) {
  const initData = await waitForPaseoInit(2000);
  if (initData?.theme && typeof initData.theme.isDark === 'boolean') {
    deps.applyTheme(initData.theme.isDark ? 'dark' : 'light');
  }
  deps.state.authenticated = true;
  deps.applyTtsCapability(false);
  if (initData?.mode === 'raw' && typeof deps.renderRawMarkdown === 'function') {
    if (typeof document !== 'undefined') {
      document.body?.classList.add('is-paseo-raw');
      if (initData.autoHeight) {
        document.documentElement?.classList.add('is-paseo-autoheight');
        document.body?.classList.add('is-paseo-autoheight');
      }
    }
    deps.renderRawMarkdown(initData);
    return;
  }
  await deps.syncUserStateFromServer();
  deps.renderFavorites();
  deps.renderRecentReads();
  await deps.loadRepos();
  const prefs = getPaseoInitPrefs();
  const targetRoute = (initData?.initialRoute && initData.initialRoute !== '/')
    ? initData.initialRoute
    : (prefs.lastPath && prefs.lastPath !== '/' ? prefs.lastPath : '');
  if (targetRoute) {
    await deps.routeTo(targetRoute, true, { replaceState: true });
  } else if (deps.state.repos.length > 0) {
    const wantedRepo = (prefs.lastRepo && deps.state.repos.some(r => r.ID === prefs.lastRepo))
      ? prefs.lastRepo
      : (deps.state.repos.find(r => r.ID === 'world_lens')?.ID || deps.state.repos[0].ID);
    await deps.selectRepo(wantedRepo, false, { replaceHistory: true });
    deps.renderWelcomeDashboard();
  }
}

// 供单元测试重置桥接内部状态
export function __resetPaseoBridgeForTest() {
  for (const [, entry] of pendingRpcMap) {
    clearTimeout(entry.timer);
  }
  pendingRpcMap.clear();
  initResolved = false;
  initPayload = null;
  initWaiters = [];
  bridgeCallbacks = { onTheme: null, onNavigate: null, onRenderRaw: null };
}

let rawHeadingTimer = null;

export function applyEmbedRawStyling(p, applyTheme) {
  if (!p || typeof p !== 'object') return;
  if (typeof p.isDark === 'boolean') applyTheme(p.isDark ? 'dark' : 'light');
  else if (typeof p.theme?.isDark === 'boolean') applyTheme(p.theme.isDark ? 'dark' : 'light');
  if (typeof document === 'undefined') return;
  if (typeof p.fontSize === 'number' && p.fontSize > 0) {
    document.documentElement.style.setProperty('--embed-font-size', `${p.fontSize}px`);
  }
  if (p.fontStyle === 'serif' || p.fontStyle === 'default') {
    document.body?.classList.toggle('is-paseo-serif', p.fontStyle === 'serif');
  }
  const bg = typeof p.bgColor === 'string' ? p.bgColor.trim() : '';
  if (bg && /^#[0-9a-fA-F]{3,8}$/.test(bg)) {
    document.documentElement.style.setProperty('--bg-primary', bg);
    if (document.body) document.body.style.background = bg;
  } else {
    document.documentElement.style.removeProperty('--bg-primary');
    if (document.body) document.body.style.background = '';
  }
}

export function scheduleRawHeadingOffsets(articleBody) {
  if (typeof window === 'undefined' || !articleBody) return;
  if (rawHeadingTimer) {
    clearTimeout(rawHeadingTimer);
    rawHeadingTimer = null;
  }
  const measure = () => {
    const nodes = articleBody.querySelectorAll('h1, h2, h3, h4');
    const offsets = [];
    nodes.forEach((node) => {
      offsets.push(Math.round(node.getBoundingClientRect().top + (window.scrollY || 0)));
    });
    postPaseoAction('doclens:headingOffsets', { offsets });
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(measure);
  } else {
    measure();
  }
  rawHeadingTimer = setTimeout(() => {
    rawHeadingTimer = null;
    measure();
  }, 260);
}
