import { isLocalFolderActive } from './local-dir-provider.js';
import { state } from './state.js';
import { safeDecodeURIComponent } from './utils.js';

function normExcerptRoute(r) {
  return safeDecodeURIComponent(String(r || '').trim()).replace(/\/+$/, '');
}
function sameExcerptRoute(a, b) {
  const na = normExcerptRoute(a);
  return Boolean(na && na === normExcerptRoute(b));
}

// =========================================================================
// 轻摘录 4 轨存储适配层（Go 后端 / CF Pages 纯静态 / 本地目录 / 分享隔离）
// - 后端模式：乐观本地缓存 + /api/annotations 单条 CRUD + 断网待同步队列
// - 纯静态 / 本地目录：独立命名空间 localStorage + 首次软提示 + 未备份计数 + 导出/导入
// - 公开分享访客模式：严格禁用且绝不触碰后端，防止私人摘录泄露
// =========================================================================

const SERVER_CACHE_KEY = 'doc_lens_excerpts_srv_v1';
const SERVER_PENDING_KEY = 'doc_lens_excerpts_pending_v1';
const STATIC_STORE_KEY = 'doc_lens_excerpts_static_v1';
const LOCAL_PREFIX = 'doc_lens_excerpts_local_';
const NOTICE_SEEN_PREFIX = 'doc_lens_excerpts_notice_seen_';
const EXPORT_MARKER_PREFIX = 'doc_lens_excerpts_last_export_';
const PREFERRED_STYLE_KEY = 'doc_lens_excerpt_style_v1';
const MAX_LOCAL_EXCERPTS = 1500;

export const EXCERPT_STYLES = ['amber', 'blue', 'green', 'underline'];

export function normalizeExcerptStyle(style) {
  const s = String(style || '').trim().toLowerCase();
  return EXCERPT_STYLES.includes(s) ? s : 'amber';
}

export function getPreferredExcerptStyle(storage = getStorage()) {
  try {
    return normalizeExcerptStyle(storage?.getItem(PREFERRED_STYLE_KEY));
  } catch (_) {
    return 'amber';
  }
}

export function setPreferredExcerptStyle(style, storage = getStorage()) {
  const norm = normalizeExcerptStyle(style);
  try { storage?.setItem(PREFERRED_STYLE_KEY, norm); } catch (_) {}
  return norm;
}

let cachedMode = '';
let cachedBucketKey = '';
let itemsCache = [];
let loaded = false;
const listeners = new Set();

function getStorage(customStorage) {
  if (customStorage) return customStorage;
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

function simpleHash(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function generateExcerptId() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return 'ex_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return 'ex_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function getExcerptRuntimeMode(overrideState = null) {
  const st = overrideState || state;
  if (st.isShareMode) return 'share';
  const localActive = overrideState ? !!st.isLocalFolderMode : (isLocalFolderActive() || !!st.isLocalFolderMode);
  if (localActive) return 'local';
  if (st.isStaticMode || st.capabilities?.serverUserState === false) return 'static';
  return 'server';
}

export function isExcerptsEnabled(overrideState = null) {
  const st = overrideState || state;
  const mode = getExcerptRuntimeMode(st);
  if (mode === 'share') return false;
  if (mode === 'server' && !st.authenticated) return false;
  return true;
}

export function resolveStorageBucketKey(overrideState = null) {
  const st = overrideState || state;
  const mode = getExcerptRuntimeMode(st);
  if (mode === 'server') return SERVER_CACHE_KEY;
  if (mode === 'local') {
    const repoName = st.currentRepo?.Name || st.repos?.[0]?.Name || 'default';
    return `${LOCAL_PREFIX}${simpleHash(repoName)}_v1`;
  }
  if (mode === 'static') {
    const siteTag = st.staticManifest?.site_title || (typeof location !== 'undefined' ? location.host : 'static');
    return `${STATIC_STORE_KEY}_${simpleHash(siteTag)}`;
  }
  return '';
}

function readJsonArray(storage, key) {
  if (!storage || !key) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeJsonSafe(storage, key, value) {
  if (!storage || !key) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch (_) {
    return false;
  }
}

function sortByCreatedDesc(list) {
  return [...list].sort((a, b) => {
    const diff = (b.created_at || 0) - (a.created_at || 0);
    if (diff !== 0) return diff;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

export function normalizeExcerptRecord(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const quote = String(raw.quote || '').trim().slice(0, 4000);
  const route = String(raw.route || '').trim().slice(0, 1024);
  if (!quote || !route) return null;
  const id = /^[a-zA-Z0-9_-]{6,64}$/.test(String(raw.id || '').trim())
    ? String(raw.id).trim()
    : generateExcerptId();
  const createdAt = Number(raw.created_at) > 0 ? Number(raw.created_at) : now;
  const updatedAt = Number(raw.updated_at) > 0 ? Number(raw.updated_at) : createdAt;
  const ratio = Number(raw.scroll_ratio);
  return {
    id,
    repo_id: String(raw.repo_id || '').trim().slice(0, 256),
    repo_name: String(raw.repo_name || '').trim().slice(0, 256),
    route,
    rel_path: String(raw.rel_path || '').trim().slice(0, 1024),
    doc_title: String(raw.doc_title || route.split('/').pop() || '').trim().slice(0, 256),
    quote,
    note: String(raw.note || '').trim().slice(0, 4000),
    style: normalizeExcerptStyle(raw.style),
    prefix: String(raw.prefix || '').trim().slice(0, 128),
    suffix: String(raw.suffix || '').trim().slice(0, 128),
    heading_id: String(raw.heading_id || '').trim().slice(0, 256),
    heading_text: String(raw.heading_text || '').trim().slice(0, 256),
    block_head: String(raw.block_head || '').trim().slice(0, 160),
    scroll_ratio: Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0,
    created_at: createdAt,
    updated_at: updatedAt
  };
}

export function mergeExcerptsLists(baseList, incomingList, maxItems = MAX_LOCAL_EXCERPTS) {
  const byId = new Map();
  let added = 0;
  let updated = 0;
  const now = Date.now();

  for (const raw of (Array.isArray(baseList) ? baseList : [])) {
    const it = normalizeExcerptRecord(raw, now);
    if (it) byId.set(it.id, it);
  }
  for (const raw of (Array.isArray(incomingList) ? incomingList : [])) {
    const it = normalizeExcerptRecord(raw, now);
    if (!it) continue;
    const prev = byId.get(it.id);
    if (!prev) {
      byId.set(it.id, it);
      added++;
    } else if ((it.updated_at || 0) > (prev.updated_at || 0)) {
      byId.set(it.id, { ...it, created_at: prev.created_at });
      updated++;
    }
  }
  const merged = sortByCreatedDesc(Array.from(byId.values())).slice(0, maxItems);
  return { items: merged, added, updated };
}

function notifyListeners() {
  for (const fn of listeners) {
    try { fn(itemsCache, cachedMode); } catch (_) {}
  }
}

export function subscribeExcerpts(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function ensureBucketLoaded(storage = getStorage()) {
  const mode = getExcerptRuntimeMode();
  const key = resolveStorageBucketKey();
  if (!loaded || mode !== cachedMode || key !== cachedBucketKey) {
    cachedMode = mode;
    cachedBucketKey = key;
    itemsCache = key ? sortByCreatedDesc(readJsonArray(storage, key).map((x) => normalizeExcerptRecord(x)).filter(Boolean)) : [];
    loaded = true;
  }
  return { mode, key };
}

export function getAllExcerpts() {
  if (!isExcerptsEnabled()) return [];
  ensureBucketLoaded();
  return itemsCache;
}

export function getDocExcerpts(route) {
  if (!route || !isExcerptsEnabled()) return [];
  return getAllExcerpts().filter((it) => sameExcerptRoute(it.route, route));
}

export function hasSeenLocalNotice(mode = getExcerptRuntimeMode(), storage = getStorage()) {
  if (mode !== 'static' && mode !== 'local') return true;
  if (!storage) return false;
  try {
    return storage.getItem(NOTICE_SEEN_PREFIX + mode) === '1';
  } catch (_) {
    return false;
  }
}

export function markLocalNoticeSeen(mode = getExcerptRuntimeMode(), storage = getStorage()) {
  if ((mode !== 'static' && mode !== 'local') || !storage) return;
  try { storage.setItem(NOTICE_SEEN_PREFIX + mode, '1'); } catch (_) {}
}

export function getUnbackedLocalCount(overrideState = null, storage = getStorage()) {
  const mode = getExcerptRuntimeMode(overrideState);
  if (mode !== 'static' && mode !== 'local') return 0;
  const key = resolveStorageBucketKey(overrideState);
  const list = overrideState ? readJsonArray(storage, key) : getAllExcerpts();
  if (!list.length) return 0;
  let lastExportAt = 0;
  try {
    lastExportAt = Number(storage?.getItem(EXPORT_MARKER_PREFIX + key) || '0') || 0;
  } catch (_) {}
  return list.filter((it) => (it.updated_at || it.created_at || 0) > lastExportAt).length;
}

export function markLocalExported(overrideState = null, storage = getStorage()) {
  const mode = getExcerptRuntimeMode(overrideState);
  if (mode !== 'static' && mode !== 'local') return;
  const key = resolveStorageBucketKey(overrideState);
  if (!storage || !key) return;
  try {
    storage.setItem(EXPORT_MARKER_PREFIX + key, String(Date.now()));
  } catch (_) {}
  notifyListeners();
}

function enqueuePendingServerOp(op, storage = getStorage()) {
  const queue = readJsonArray(storage, SERVER_PENDING_KEY);
  queue.push({ ...op, queued_at: Date.now() });
  writeJsonSafe(storage, SERVER_PENDING_KEY, queue.slice(-200));
}

export function getPendingServerOpsCount(storage = getStorage()) {
  return readJsonArray(storage, SERVER_PENDING_KEY).length;
}

export async function flushPendingServerOps(fetchImpl = globalThis.fetch, storage = getStorage()) {
  if (getExcerptRuntimeMode() !== 'server' || !state.authenticated || typeof fetchImpl !== 'function') return false;
  const queue = readJsonArray(storage, SERVER_PENDING_KEY);
  if (queue.length === 0) return true;

  const remaining = [];
  for (let i = 0; i < queue.length; i++) {
    const op = queue[i];
    try {
      let res;
      if (op.type === 'create') {
        res = await fetchImpl('/api/annotations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(op.item)
        });
      } else if (op.type === 'update') {
        res = await fetchImpl(`/api/annotations/${encodeURIComponent(op.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(op.patch)
        });
      } else if (op.type === 'delete') {
        res = await fetchImpl(`/api/annotations/${encodeURIComponent(op.id)}`, {
          method: 'DELETE'
        });
        if (res && res.status === 404) res = { ok: true };
      } else if (op.type === 'relink') {
        res = await fetchImpl('/api/annotations/relink', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(op.payload)
        });
      }
      if (!res || !res.ok) {
        remaining.push(...queue.slice(i));
        break;
      }
    } catch (_) {
      remaining.push(...queue.slice(i));
      break;
    }
  }
  writeJsonSafe(storage, SERVER_PENDING_KEY, remaining);
  return remaining.length === 0;
}

export async function loadExcerpts(forceRemote = false, fetchImpl = globalThis.fetch, storage = getStorage()) {
  if (!isExcerptsEnabled()) {
    itemsCache = [];
    loaded = true;
    notifyListeners();
    return [];
  }
  const { mode, key } = ensureBucketLoaded(storage);
  if (mode !== 'server' || typeof fetchImpl !== 'function') {
    notifyListeners();
    return itemsCache;
  }

  await flushPendingServerOps(fetchImpl, storage);
  if (!forceRemote && typeof navigator !== 'undefined' && navigator.onLine === false) {
    notifyListeners();
    return itemsCache;
  }

  try {
    const res = await fetchImpl('/api/annotations', { cache: 'no-store' });
    if (!res.ok) return itemsCache;
    const data = await res.json();
    const remoteItems = Array.isArray(data?.items) ? data.items : [];
    const pendingCount = getPendingServerOpsCount(storage);
    // 无待同步离线队列时以服务端为真源；存在待同步队列时先与本地合并，避免覆盖未上传摘录
    const finalItems = pendingCount > 0
      ? mergeExcerptsLists(remoteItems, itemsCache).items
      : sortByCreatedDesc(remoteItems.map((x) => normalizeExcerptRecord(x)).filter(Boolean));
    itemsCache = finalItems;
    writeJsonSafe(storage, key, itemsCache);
    notifyListeners();
    return itemsCache;
  } catch (_) {
    notifyListeners();
    return itemsCache;
  }
}

export function normalizeExcerptQuoteKey(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

export function findDuplicateExcerpt(list, candidate) {
  if (!Array.isArray(list) || !candidate || !candidate.route) return null;
  const key = normalizeExcerptQuoteKey(candidate.quote);
  if (!key) return null;
  const cp = String(candidate.prefix || '').trim();
  const cs = String(candidate.suffix || '').trim();
  const ch = String(candidate.heading_id || '').trim();
  for (const ex of list) {
    if (!ex || !sameExcerptRoute(ex.route, candidate.route)) continue;
    if (normalizeExcerptQuoteKey(ex.quote) !== key) continue;
    const ep = String(ex.prefix || '').trim();
    const es = String(ex.suffix || '').trim();
    const eh = String(ex.heading_id || '').trim();
    const sameCtx = ep === cp && es === cs;
    const eitherEmptyCtx = (!ep && !es) || (!cp && !cs);
    const sameHeading = Boolean(ch && eh && ch === eh);
    if (sameCtx || eitherEmptyCtx || sameHeading) return ex;
  }
  return null;
}

export async function createExcerpt(rawPayload, fetchImpl = globalThis.fetch, storage = getStorage()) {
  if (!isExcerptsEnabled()) return null;
  const { mode, key } = ensureBucketLoaded(storage);
  const item = normalizeExcerptRecord(rawPayload, Date.now());
  if (!item) return null;

  const dup = findDuplicateExcerpt(itemsCache, item);
  if (dup) {
    return { item: dup, duplicate: true, mode, synced: true, showFirstLocalNotice: false };
  }

  const showFirstLocalNotice = (mode === 'static' || mode === 'local') && !hasSeenLocalNotice(mode, storage);
  if (showFirstLocalNotice) {
    markLocalNoticeSeen(mode, storage);
  }

  itemsCache = sortByCreatedDesc([item, ...itemsCache.filter((x) => x.id !== item.id)]).slice(0, MAX_LOCAL_EXCERPTS);
  writeJsonSafe(storage, key, itemsCache);
  notifyListeners();

  let synced = mode !== 'server';
  if (mode === 'server' && typeof fetchImpl === 'function') {
    try {
      const res = await fetchImpl('/api/annotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item)
      });
      if (res.ok) {
        const saved = await res.json().catch(() => item);
        const norm = normalizeExcerptRecord(saved) || item;
        itemsCache = sortByCreatedDesc([norm, ...itemsCache.filter((x) => x.id !== norm.id)]);
        writeJsonSafe(storage, key, itemsCache);
        synced = true;
        notifyListeners();
      } else {
        enqueuePendingServerOp({ type: 'create', item }, storage);
      }
    } catch (_) {
      enqueuePendingServerOp({ type: 'create', item }, storage);
    }
  }

  return { item, mode, synced, showFirstLocalNotice };
}

export async function updateExcerpt(id, patch, fetchImpl = globalThis.fetch, storage = getStorage()) {
  if (!id || !isExcerptsEnabled()) return null;
  const { mode, key } = ensureBucketLoaded(storage);
  const idx = itemsCache.findIndex((x) => x.id === id);
  if (idx < 0) return null;

  const updated = normalizeExcerptRecord({
    ...itemsCache[idx],
    ...patch,
    id,
    updated_at: Date.now()
  });
  if (!updated) return null;

  itemsCache[idx] = updated;
  writeJsonSafe(storage, key, itemsCache);
  notifyListeners();

  let synced = mode !== 'server';
  if (mode === 'server' && typeof fetchImpl === 'function') {
    try {
      const res = await fetchImpl(`/api/annotations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      if (res.ok) {
        synced = true;
      } else {
        enqueuePendingServerOp({ type: 'update', id, patch }, storage);
      }
    } catch (_) {
      enqueuePendingServerOp({ type: 'update', id, patch }, storage);
    }
  }
  return { item: updated, mode, synced };
}

export async function deleteExcerpt(id, fetchImpl = globalThis.fetch, storage = getStorage()) {
  if (!id || !isExcerptsEnabled()) return { deleted: false, synced: false };
  const { mode, key } = ensureBucketLoaded(storage);
  const before = itemsCache.length;
  itemsCache = itemsCache.filter((x) => x.id !== id);
  if (itemsCache.length === before) return { deleted: false, synced: true };

  writeJsonSafe(storage, key, itemsCache);
  notifyListeners();

  let synced = mode !== 'server';
  if (mode === 'server' && typeof fetchImpl === 'function') {
    try {
      const res = await fetchImpl(`/api/annotations/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      if (res.ok || res.status === 404) {
        synced = true;
      } else {
        enqueuePendingServerOp({ type: 'delete', id }, storage);
      }
    } catch (_) {
      enqueuePendingServerOp({ type: 'delete', id }, storage);
    }
  }
  return { deleted: true, mode, synced };
}

export async function relinkExcerptsRoute(oldRoute, newMeta, fetchImpl = globalThis.fetch, storage = getStorage()) {
  if (!oldRoute || !newMeta?.new_route || !isExcerptsEnabled()) return 0;
  const { mode, key } = ensureBucketLoaded(storage);
  const now = Date.now();
  let count = 0;
  itemsCache = itemsCache.map((it) => {
    if (!sameExcerptRoute(it.route, oldRoute)) return it;
    count++;
    return {
      ...it,
      route: newMeta.new_route,
      rel_path: newMeta.new_rel_path || it.rel_path,
      repo_id: newMeta.new_repo_id || it.repo_id,
      repo_name: newMeta.new_repo_name || it.repo_name,
      doc_title: newMeta.new_doc_title || it.doc_title,
      updated_at: now
    };
  });
  if (count === 0) return 0;
  writeJsonSafe(storage, key, itemsCache);
  notifyListeners();

  if (mode === 'server' && typeof fetchImpl === 'function') {
    const payload = {
      old_route: oldRoute,
      new_route: newMeta.new_route,
      new_rel_path: newMeta.new_rel_path || '',
      new_repo_id: newMeta.new_repo_id || '',
      new_repo_name: newMeta.new_repo_name || '',
      new_doc_title: newMeta.new_doc_title || ''
    };
    try {
      const res = await fetchImpl('/api/annotations/relink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) enqueuePendingServerOp({ type: 'relink', payload }, storage);
    } catch (_) {
      enqueuePendingServerOp({ type: 'relink', payload }, storage);
    }
  }
  return count;
}

export function formatExcerptsAsMarkdown(items, headingTitle = 'DocLens 摘录本') {
  const list = Array.isArray(items) ? items : [];
  const lines = [
    `# ${headingTitle}`,
    '',
    `> 导出时间：${new Date().toISOString().slice(0, 16).replace('T', ' ')} · 共 ${list.length} 条摘录`,
    ''
  ];

  // 按文档分组输出，方便直接归档进个人知识库或喂给 AI
  const groups = new Map();
  for (const it of list) {
    const gKey = it.route || it.doc_title || 'unknown';
    if (!groups.has(gKey)) {
      groups.set(gKey, {
        title: it.doc_title || gKey.split('/').pop() || gKey,
        repoName: it.repo_name || it.repo_id || '',
        route: it.route || '',
        items: []
      });
    }
    groups.get(gKey).items.push(it);
  }

  for (const g of groups.values()) {
    const prefix = g.repoName ? `[${g.repoName}] ` : '';
    lines.push(`## ${prefix}${g.title}`);
    if (g.route) lines.push(`- 路径：\`${g.route}\``);
    lines.push('');
    for (const it of g.items) {
      const quoted = String(it.quote || '').split('\n').map((l) => `> ${l}`).join('\n');
      lines.push(quoted);
      if (it.note) {
        lines.push('');
        lines.push(`- **批注**：${it.note}`);
      }
      const metaParts = [];
      if (it.heading_text) metaParts.push(`章节：${it.heading_text}`);
      if (it.created_at) metaParts.push(new Date(it.created_at).toISOString().slice(0, 16).replace('T', ' '));
      if (metaParts.length > 0) {
        lines.push(`- *${metaParts.join(' · ')}*`);
      }
      lines.push('');
    }
  }
  return lines.join('\n').trim() + '\n';
}

export function buildExcerptsPromptForAi(items, docTitle = '') {
  const list = Array.isArray(items) ? items : [];
  const header = docTitle
    ? `以下是我在阅读《${docTitle}》时整理的 ${list.length} 条重点摘录与批注，请结合这些要点帮我提炼、讨论或改写：`
    : `以下是我在知识库中整理的 ${list.length} 条摘录与批注，请帮我串联分析并提炼行动建议：`;
  const body = list.map((it, idx) => {
    const src = [it.repo_name, it.doc_title, it.heading_text].filter(Boolean).join(' / ');
    const pathLine = it.route ? `（路径：${it.route}）` : '';
    const noteLine = it.note ? `\n  我的批注：${it.note}` : '';
    return `${idx + 1}. [${src || '摘录'}]${pathLine}\n  > ${String(it.quote || '').replace(/\n/g, '\n  > ')}${noteLine}`;
  }).join('\n\n');
  return `${header}\n\n${body}`;
}

export function serializeExcerptsBackupJson(items) {
  return JSON.stringify({
    format: 'doclens-excerpts',
    version: 1,
    exported_at: Date.now(),
    items: Array.isArray(items) ? items : []
  }, null, 2);
}

export async function importExcerptsFromJsonText(rawText, fetchImpl = globalThis.fetch, storage = getStorage()) {
  if (!isExcerptsEnabled()) return { ok: false, error: 'disabled' };
  let parsed;
  try {
    parsed = JSON.parse(String(rawText || ''));
  } catch (_) {
    return { ok: false, error: 'invalid_json' };
  }
  const incoming = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : null);
  if (!incoming) return { ok: false, error: 'invalid_format' };

  const { mode, key } = ensureBucketLoaded(storage);
  const { items: merged, added, updated } = mergeExcerptsLists(itemsCache, incoming);
  itemsCache = merged;
  writeJsonSafe(storage, key, itemsCache);
  notifyListeners();

  if (mode === 'server' && typeof fetchImpl === 'function' && (added > 0 || updated > 0)) {
    try {
      const res = await fetchImpl('/api/annotations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: incoming })
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.items)) {
          itemsCache = sortByCreatedDesc(data.items.map((x) => normalizeExcerptRecord(x)).filter(Boolean));
          writeJsonSafe(storage, key, itemsCache);
          notifyListeners();
        }
      }
    } catch (_) {}
  }

  return { ok: true, added, updated, total: itemsCache.length };
}

function matchesRepoScope(it, repoId, repoPrefix) {
  if (!it) return false;
  if (repoId && it.repo_id === repoId) return true;
  const cleanPrefix = normExcerptRoute(repoPrefix);
  const cleanRoute = normExcerptRoute(it.route);
  return Boolean(cleanPrefix && cleanRoute && (cleanRoute === cleanPrefix || cleanRoute.startsWith(cleanPrefix + '/')));
}

export function filterExcerpts(items, {
  query = '',
  repoId = '',
  docRoute = '',
  scope = 'all',
  currentRoute = '',
  currentRepoId = '',
  currentRepoPrefix = '',
  onlyNoted = false
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((it) => {
    if (!it) return false;
    if ((scope === 'current' || scope === 'doc') && (!currentRoute || !sameExcerptRoute(it.route, currentRoute))) return false;
    if (scope === 'repo' && !matchesRepoScope(it, currentRepoId, currentRepoPrefix)) return false;
    if ((scope === 'noted' || onlyNoted) && !String(it.note || '').trim()) return false;
    if (repoId && it.repo_id !== repoId) return false;
    if (docRoute && !sameExcerptRoute(it.route, docRoute)) return false;
    if (terms.length > 0) {
      const hay = `${it.quote || ''}\n${it.note || ''}\n${it.doc_title || ''}\n${it.heading_text || ''}\n${it.repo_name || ''}`.toLowerCase();
      for (const term of terms) {
        if (!hay.includes(term)) return false;
      }
    }
    return true;
  });
}

export function summarizeExcerptCounts(items, currentRoute = '') {
  const list = Array.isArray(items) ? items : [];
  let currentDoc = 0;
  let noted = 0;
  for (const it of list) {
    if (!it) continue;
    if (currentRoute && sameExcerptRoute(it.route, currentRoute)) currentDoc++;
    if (String(it.note || '').trim()) noted++;
  }
  return { total: list.length, currentDoc, noted };
}

export function summarizeHubScopes(items, { currentRoute = '', currentRepoId = '', currentRepoPrefix = '' } = {}) {
  const list = Array.isArray(items) ? items : [];
  let currentDoc = 0;
  let currentRepo = 0;
  let noted = 0;
  for (const it of list) {
    if (!it) continue;
    if (currentRoute && sameExcerptRoute(it.route, currentRoute)) currentDoc++;
    if (matchesRepoScope(it, currentRepoId, currentRepoPrefix)) currentRepo++;
    if (String(it.note || '').trim()) noted++;
  }
  return { total: list.length, currentDoc, currentRepo, noted };
}

export function resolveHubDefaultScope(items, { isGlobalDesk = false, currentRoute = '', currentRepoId = '', currentRepoPrefix = '' } = {}) {
  if (isGlobalDesk || (!currentRoute && !currentRepoId && !currentRepoPrefix)) return 'all';
  const counts = summarizeHubScopes(items, { currentRoute, currentRepoId, currentRepoPrefix });
  if (currentRoute) {
    if (counts.currentDoc > 0) return 'doc';
    if (counts.currentRepo > 0) return 'repo';
    return 'all';
  }
  return counts.currentRepo > 0 ? 'repo' : 'all';
}

// 侧栏「摘录」Tab 三级上下文自动对齐（全局书桌 -> 全站摘录；知识库扉页 -> 本库摘录；具体文章 -> 本篇摘录）
export function resolveSidePanelExcerptContext(allItems, overrideState = null) {
  const st = overrideState || state;
  const list = Array.isArray(allItems) ? allItems : [];

  if (st.isGlobalDesk) {
    return { scope: 'global', items: list, label: '' };
  }

  if (st.currentDoc && st.currentPath) {
    return {
      scope: 'doc',
      items: list.filter((it) => it && sameExcerptRoute(it.route, st.currentPath)),
      label: st.currentDoc.rel_path || st.currentDoc.path || ''
    };
  }

  if (st.currentRepo) {
    const repoId = st.currentRepo.ID || '';
    const prefix = String(st.currentRepo.RoutePrefix || '').replace(/\/+$/, '');
    const repoItems = list.filter((it) => {
      if (!it) return false;
      if (repoId && it.repo_id === repoId) return true;
      if (prefix && typeof it.route === 'string' && (it.route === prefix || it.route.startsWith(prefix + '/'))) return true;
      return false;
    });
    return {
      scope: 'repo',
      items: repoItems,
      label: st.currentRepo.Name || repoId
    };
  }

  return { scope: 'global', items: list, label: '' };
}

export function clearPrivateServerExcerptsCache(storage = getStorage()) {
  if (cachedMode === 'server') {
    itemsCache = [];
    loaded = false;
  }
  if (storage) {
    try {
      storage.removeItem(SERVER_CACHE_KEY);
      storage.removeItem(SERVER_PENDING_KEY);
    } catch (_) {}
  }
  notifyListeners();
}

export function resetExcerptsStoreMemoryForTests() {
  cachedMode = '';
  cachedBucketKey = '';
  itemsCache = [];
  loaded = false;
  listeners.clear();
}
