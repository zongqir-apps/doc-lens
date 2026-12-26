import { versionedAssetUrl } from './utils.js';

const scriptPromises = new Map();
let markdownDepsPromise = null;

export function loadVendorScriptOnce(basePath) {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (scriptPromises.has(basePath)) return scriptPromises.get(basePath);

  const p = new Promise((resolve) => {
    const url = versionedAssetUrl(basePath);
    const existing = document.querySelector(`script[data-doclens-vendor="${basePath}"]`);
    if (existing) {
      if (existing.dataset.loaded === '1') {
        resolve(true);
        return;
      }
      existing.addEventListener('load', () => resolve(true), { once: true });
      existing.addEventListener('error', () => {
        scriptPromises.delete(basePath);
        resolve(false);
      }, { once: true });
      return;
    }

    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.setAttribute('data-cfasync', 'false');
    s.setAttribute('data-doclens-vendor', basePath);
    s.onload = () => {
      s.dataset.loaded = '1';
      resolve(true);
    };
    s.onerror = () => {
      scriptPromises.delete(basePath);
      resolve(false);
    };
    (document.head || document.documentElement).appendChild(s);
  });

  scriptPromises.set(basePath, p);
  return p;
}

export function isMarkdownDepsReady() {
  if (typeof window === 'undefined') return true;
  return Boolean(window.markdownit && window.DOMPurify);
}

export function ensureMarkdownDepsLoaded() {
  if (typeof window === 'undefined') return Promise.resolve(true);
  if (window.markdownit && window.DOMPurify && window.markdownitTaskLists) {
    return Promise.resolve(true);
  }
  if (markdownDepsPromise) return markdownDepsPromise;

  const headPreload = window.__DOCLENS_MD_DEPS_PROMISE__;
  const basePromise = (headPreload && typeof headPreload.then === 'function')
    ? headPreload.then(() => {
        const missing = [];
        if (!window.markdownit) missing.push(loadVendorScriptOnce('/js/markdown-it.min.js'));
        if (!window.markdownitTaskLists) missing.push(loadVendorScriptOnce('/js/markdown-it-task-lists.min.js'));
        if (!window.DOMPurify) missing.push(loadVendorScriptOnce('/js/purify.min.js'));
        return missing.length ? Promise.all(missing) : true;
      })
    : Promise.all([
        window.markdownit ? true : loadVendorScriptOnce('/js/markdown-it.min.js'),
        window.markdownitTaskLists ? true : loadVendorScriptOnce('/js/markdown-it-task-lists.min.js'),
        window.DOMPurify ? true : loadVendorScriptOnce('/js/purify.min.js')
      ]);

  markdownDepsPromise = basePromise
    .then(() => {
      const ok = Boolean(window.markdownit && window.DOMPurify);
      if (!ok) markdownDepsPromise = null;
      return ok;
    })
    .catch(() => {
      markdownDepsPromise = null;
      return false;
    });
  return markdownDepsPromise;
}

export function ensurePrismLoaded() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Prism) return Promise.resolve(true);
  return loadVendorScriptOnce('/js/prism.min.js').then(() => Boolean(window.Prism));
}

export function ensurePanzoomLoaded() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (typeof window.Panzoom === 'function') return Promise.resolve(true);
  return loadVendorScriptOnce('/js/panzoom.min.js').then(() => typeof window.Panzoom === 'function');
}
