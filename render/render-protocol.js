// ==========================================================================
// 通用无源沙盒文档渲染通信协议（与具体宿主解耦，可被任意 iframe/WebView 宿主复用）
// ==========================================================================

const RPC_TIMEOUT_MS = 25_000;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

const pendingRpcMap = new Map();
let rpcSeq = 0;
let protocolInitialized = false;
let headingTimer = null;
let protocolCallbacks = {
  onRender: null,
  onTheme: null
};

export function hasHostParent() {
  return typeof window !== 'undefined' && Boolean(window.parent && window.parent !== window);
}

export function postToHost(type, payload = {}) {
  if (!hasHostParent()) return false;
  try {
    window.parent.postMessage({ type, ...payload }, '*');
    return true;
  } catch (_) {
    return false;
  }
}

export function callHostRpc(method, params = {}, signal = null) {
  if (!hasHostParent()) {
    return Promise.reject(new Error('No host parent available for RPC'));
  }
  if (signal && signal.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  const id = `r_${Date.now()}_${++rpcSeq}`;
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      pendingRpcMap.delete(id);
      clearTimeout(timer);
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = signal ? () => {
      cleanup();
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    } : null;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`RPC timeout: ${method}`));
    }, RPC_TIMEOUT_MS);

    pendingRpcMap.set(id, { resolve, reject, timer, signal, onAbort });
    if (onAbort && signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (!postToHost('doclens:rpc', { id, method, params })) {
      cleanup();
      reject(new Error(`Failed to send RPC to host: ${method}`));
    }
  });
}

export function normalizeRenderStyle(p) {
  const input = (p && typeof p === 'object') ? p : {};
  let themeMode = null;
  if (typeof input.isDark === 'boolean') {
    themeMode = input.isDark ? 'dark' : 'light';
  } else if (input.theme && typeof input.theme === 'object') {
    if (input.theme.mode === 'dark' || input.theme.mode === 'light') {
      themeMode = input.theme.mode;
    } else if (typeof input.theme.isDark === 'boolean') {
      themeMode = input.theme.isDark ? 'dark' : 'light';
    }
  } else if (input.theme === 'dark' || input.theme === 'light') {
    themeMode = input.theme;
  }

  let fontSize = null;
  if (typeof input.fontSize === 'number' && Number.isFinite(input.fontSize) && input.fontSize > 0) {
    fontSize = Math.max(12, Math.min(28, input.fontSize));
  }

  let fontStyle = null;
  if (input.fontStyle === 'serif' || input.fontStyle === 'default') {
    fontStyle = input.fontStyle;
  }

  const rawBg = typeof input.bgColor === 'string' ? input.bgColor.trim() : '';
  const bgColor = HEX_COLOR_RE.test(rawBg) ? rawBg : '';

  const autoHeight = typeof input.autoHeight === 'boolean' ? input.autoHeight : null;

  let lang = null;
  if (input.lang === 'zh' || input.lang === 'en') {
    lang = input.lang;
  } else if (typeof input.lang === 'string') {
    if (input.lang.toLowerCase().startsWith('en')) lang = 'en';
    else if (input.lang.toLowerCase().startsWith('zh')) lang = 'zh';
  }

  return { themeMode, fontSize, fontStyle, bgColor, autoHeight, lang };
}

export function applyRenderStyling(p, onThemeApplied) {
  const style = normalizeRenderStyle(p);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    const body = document.body;

    if (style.themeMode) {
      root?.setAttribute('data-theme', style.themeMode);
      if (typeof onThemeApplied === 'function') {
        onThemeApplied(style.themeMode);
      }
    }
    if (style.fontSize !== null) {
      root?.style.setProperty('--render-font-size', `${style.fontSize}px`);
    }
    if (style.fontStyle !== null && body) {
      body.classList.toggle('is-serif', style.fontStyle === 'serif');
    }
    if (style.autoHeight !== null) {
      root?.classList.toggle('is-autoheight', style.autoHeight);
    }
    if (style.bgColor) {
      root?.style.setProperty('--bg-app', style.bgColor);
      if (root) root.style.backgroundColor = style.bgColor;
      if (body) body.style.backgroundColor = style.bgColor;
    } else if (p && typeof p === 'object' && 'bgColor' in p) {
      root?.style.removeProperty('--bg-app');
      if (root) root.style.backgroundColor = '';
      if (body) body.style.backgroundColor = '';
    }
  }
  return style;
}

export function scheduleHeadingOffsets(articleBody, scrollRoot = null) {
  if (typeof window === 'undefined' || !articleBody) return;
  if (headingTimer) {
    clearTimeout(headingTimer);
    headingTimer = null;
  }
  const measure = () => {
    const nodes = articleBody.querySelectorAll('h1, h2, h3, h4');
    const isAuto = Boolean(typeof document !== 'undefined' && document.documentElement?.classList.contains('is-autoheight'));
    const useScrollRoot = !isAuto && scrollRoot && typeof scrollRoot.getBoundingClientRect === 'function';
    const baseTop = useScrollRoot ? scrollRoot.getBoundingClientRect().top : 0;
    const scrollOffset = useScrollRoot ? (scrollRoot.scrollTop || 0) : (window.scrollY || 0);
    const offsets = [];
    nodes.forEach((node) => {
      offsets.push(Math.round(node.getBoundingClientRect().top - baseTop + scrollOffset));
    });
    postToHost('doclens:headingOffsets', { offsets });
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(measure);
  } else {
    measure();
  }
  headingTimer = setTimeout(() => {
    headingTimer = null;
    measure();
  }, 240);
}

function handleInboundMessage(event) {
  const data = event && event.data;
  if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;

  if (data.type === 'doclens:render' || data.type === 'doclens:init' || data.type === 'doclens:renderRaw') {
    if (typeof protocolCallbacks.onRender === 'function') {
      protocolCallbacks.onRender(data);
    }
    return;
  }

  if (data.type === 'doclens:theme') {
    if (typeof protocolCallbacks.onTheme === 'function') {
      protocolCallbacks.onTheme(data);
    }
    return;
  }

  if (data.type === 'doclens:rpc:res') {
    const entry = pendingRpcMap.get(data.id);
    if (!entry) return;
    pendingRpcMap.delete(data.id);
    clearTimeout(entry.timer);
    if (entry.onAbort && entry.signal) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
    if (data.ok === false) {
      const err = new Error(data.error || `RPC error: ${data.code || 'unknown'}`);
      err.code = data.code;
      err.status = data.status;
      entry.reject(err);
    } else {
      entry.resolve(data.data);
    }
  }
}

export function initRenderProtocol(callbacks = {}) {
  protocolCallbacks = {
    onRender: callbacks.onRender || null,
    onTheme: callbacks.onTheme || null
  };
  if (!protocolInitialized && typeof window !== 'undefined') {
    protocolInitialized = true;
    window.addEventListener('message', handleInboundMessage);
  }
  postToHost('doclens:ready', { version: 2, mode: 'render' });
}

export function __resetRenderProtocolForTest() {
  for (const [, entry] of pendingRpcMap) {
    clearTimeout(entry.timer);
    if (entry.onAbort && entry.signal) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
  }
  pendingRpcMap.clear();
  if (headingTimer) {
    clearTimeout(headingTimer);
    headingTimer = null;
  }
  protocolCallbacks = { onRender: null, onTheme: null };
  rpcSeq = 0;
  if (protocolInitialized && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('message', handleInboundMessage);
    protocolInitialized = false;
  }
}
