import { isLocalFolderActive } from './local-dir-provider.js';
import { state } from './state.js';

export const DOC_STORAGE_PREFIX = 'doc_lens_doc_v2_';
export const DOC_REVALIDATE_MS = 20 * 1000;
const MAX_MEMORY_DOC_CACHE = 120;
const MAX_MEMORY_DOC_BYTES = 12 * 1024 * 1024;
const docCacheMeta = new Map();
let memoryDocCacheBytes = 0;

function estimateDocBytes(doc) {
  if (!doc || typeof doc !== 'object') return 0;
  const contentLen = typeof doc.content === 'string' ? doc.content.length * 2 : 0;
  const sizeHint = Number(doc.size || 0);
  return Math.max(contentLen, sizeHint, 256);
}

export function getStoredDoc(path) {
  if (isLocalFolderActive()) return null;
  try {
    const raw = sessionStorage.getItem(DOC_STORAGE_PREFIX + path);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data && parsed.ts) {
      return parsed;
    }
  } catch (e) {}
  return null;
}

export function saveStoredDoc(path, doc, etag = '') {
  if (isLocalFolderActive()) return;
  const payload = JSON.stringify({
    ts: Date.now(),
    etag: etag || docCacheMeta.get(path)?.etag || '',
    data: doc
  });
  try {
    sessionStorage.setItem(DOC_STORAGE_PREFIX + path, payload);
  } catch (e) {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(DOC_STORAGE_PREFIX) && k !== (DOC_STORAGE_PREFIX + path)) {
          sessionStorage.removeItem(k);
          break;
        }
      }
      sessionStorage.setItem(DOC_STORAGE_PREFIX + path, payload);
    } catch (err) {}
  }
}

export function invalidateDocCache(path) {
  if (state.docCache && state.docCache.has(path)) {
    const prevMeta = docCacheMeta.get(path);
    memoryDocCacheBytes = Math.max(0, memoryDocCacheBytes - (prevMeta?.bytes || 0));
    state.docCache.delete(path);
  }
  docCacheMeta.delete(path);
  if (state.inFlightDocs) state.inFlightDocs.delete(path);
  try {
    sessionStorage.removeItem(DOC_STORAGE_PREFIX + path);
  } catch (e) {}
}

export function clearMemoryDocCache() {
  if (state.docCache && typeof state.docCache.clear === 'function') {
    state.docCache.clear();
  }
  docCacheMeta.clear();
  memoryDocCacheBytes = 0;
  if (state.inFlightDocs && typeof state.inFlightDocs.clear === 'function') {
    state.inFlightDocs.clear();
  }
}

export function putDocCache(route, doc, etag = '', checkedAt = Date.now()) {
  if (!state.docCache) state.docCache = new Map();
  if (state.docCache.size === 0) {
    memoryDocCacheBytes = 0;
  }
  const prevMeta = docCacheMeta.get(route);
  if (state.docCache.has(route)) {
    memoryDocCacheBytes = Math.max(0, memoryDocCacheBytes - (prevMeta?.bytes || 0));
    state.docCache.delete(route);
  }
  const docBytes = estimateDocBytes(doc);
  state.docCache.set(route, doc);
  memoryDocCacheBytes += docBytes;
  docCacheMeta.set(route, {
    ts: checkedAt,
    etag: etag || prevMeta?.etag || '',
    bytes: docBytes
  });
  while (
    state.docCache.size > MAX_MEMORY_DOC_CACHE ||
    (memoryDocCacheBytes > MAX_MEMORY_DOC_BYTES && state.docCache.size > 1)
  ) {
    const oldestKey = state.docCache.keys().next().value;
    const oldMeta = docCacheMeta.get(oldestKey);
    memoryDocCacheBytes = Math.max(0, memoryDocCacheBytes - (oldMeta?.bytes || 0));
    state.docCache.delete(oldestKey);
    docCacheMeta.delete(oldestKey);
  }
}

export function getMemoryDocEntry(route) {
  if (!route || !state.docCache || !state.docCache.has(route)) return null;
  return {
    doc: state.docCache.get(route),
    meta: docCacheMeta.get(route) || null
  };
}

export function putMemoryDocCache(route, doc, etag = '', checkedAt = Date.now()) {
  putDocCache(route, doc, etag, checkedAt);
}

export function touchMemoryDocCheckedAt(route, etag = '', checkedAt = Date.now()) {
  if (!route || !state.docCache || !state.docCache.has(route)) return;
  const prevMeta = docCacheMeta.get(route) || { bytes: estimateDocBytes(state.docCache.get(route)) };
  docCacheMeta.set(route, {
    ts: checkedAt,
    etag: etag || prevMeta.etag || '',
    bytes: prevMeta.bytes || 0
  });
}
