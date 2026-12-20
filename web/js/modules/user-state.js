import { state } from './state.js';

const SCROLL_STORAGE_KEY = 'doc_lens_scroll_positions_v1';
const FAVORITES_KEY = 'doc_lens_favorites';
const RECENT_READS_KEY = 'doc_lens_recent_reads';
const MAX_LOCAL_SCROLLS = 160;

let pendingScrollPatch = {};
let scrollSyncTimer = null;

function readScrollMap() {
  try {
    const raw = localStorage.getItem(SCROLL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeScrollMap(map) {
  try {
    const entries = Object.entries(map || {});
    if (entries.length > MAX_LOCAL_SCROLLS) {
      entries.sort((a, b) => ((b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0)));
      map = Object.fromEntries(entries.slice(0, MAX_LOCAL_SCROLLS));
    }
    localStorage.setItem(SCROLL_STORAGE_KEY, JSON.stringify(map));
  } catch (_) {}
}

export function getSavedScrollPos(route) {
  if (!route) return null;
  const map = readScrollMap();
  const entry = map[route];
  if (!entry || typeof entry.top !== 'number' || entry.top < 0) return null;
  return entry;
}

export function saveDocScrollPos(route, top, ratio, syncNow = false) {
  if (!route || typeof top !== 'number' || !Number.isFinite(top) || top < 0) return;
  const clampedRatio = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const entry = {
    top: Math.round(top),
    ratio: Math.round(clampedRatio * 1000) / 1000,
    updatedAt: Date.now()
  };

  const map = readScrollMap();
  map[route] = entry;
  writeScrollMap(map);

  if (state.isShareMode || state.isStaticMode || state.capabilities?.serverUserState === false || !state.authenticated) return;
  pendingScrollPatch[route] = entry;

  if (syncNow) {
    flushPendingScrollSync();
  } else if (!scrollSyncTimer) {
    scrollSyncTimer = setTimeout(flushPendingScrollSync, 2200);
  }
}

export function flushPendingScrollSync() {
  if (scrollSyncTimer) {
    clearTimeout(scrollSyncTimer);
    scrollSyncTimer = null;
  }
  const keys = Object.keys(pendingScrollPatch);
  if (keys.length === 0 || state.isShareMode || state.isStaticMode || state.capabilities?.serverUserState === false || !state.authenticated) return;
  const batch = pendingScrollPatch;
  pendingScrollPatch = {};
  pushUserStatePatch({ scroll_positions: batch, positions_updated_at: Date.now() }, true);
}

export function pushUserStatePatch(patch, useKeepalive = false) {
  if (state.isShareMode || state.isStaticMode || state.capabilities?.serverUserState === false || !state.authenticated || !patch) return Promise.resolve(false);
  const now = Date.now();
  const payload = { ...patch };
  if (Array.isArray(payload.favorites) && !payload.favorites_updated_at) {
    payload.favorites_updated_at = now;
  }
  if (Array.isArray(payload.recent_reads) && !payload.recent_updated_at) {
    payload.recent_updated_at = now;
  }
  if (payload.scroll_positions && !payload.positions_updated_at) {
    payload.positions_updated_at = now;
  }
  return fetch('/api/user-state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: !!useKeepalive
  })
    .then((res) => res.ok)
    .catch(() => false);
}

export function mergeFavoritesLists(serverFavs, localFavs) {
  const byKey = new Map();
  const ingest = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || !item.path) continue;
      const type = item.type === 'dir' ? 'dir' : 'file';
      const key = `${type}|${item.repoId || ''}|${item.path}`;
      const existing = byKey.get(key);
      if (!existing || (item.timestamp || 0) > (existing.timestamp || 0)) {
        byKey.set(key, { ...item, type });
      }
    }
  };
  ingest(localFavs);
  ingest(serverFavs);
  return Array.from(byKey.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 300);
}

export function mergeRecentReadsLists(serverRecent, localRecent) {
  const byPath = new Map();
  const ingest = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || !item.path) continue;
      const existing = byPath.get(item.path);
      if (!existing || (item.timestamp || 0) > (existing.timestamp || 0)) {
        const merged = (!item.excerpt && existing?.excerpt)
          ? { ...item, excerpt: existing.excerpt }
          : item;
        byPath.set(item.path, merged);
      } else if (existing && !existing.excerpt && item.excerpt) {
        byPath.set(item.path, { ...existing, excerpt: item.excerpt });
      }
    }
  };
  ingest(localRecent);
  ingest(serverRecent);
  return Array.from(byPath.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 80);
}

export function mergeScrollPositionMaps(serverMap, localMap) {
  const out = {};
  const ingest = (src) => {
    if (!src || typeof src !== 'object') return;
    for (const [k, v] of Object.entries(src)) {
      if (!k || !v || typeof v.top !== 'number') continue;
      const prev = out[k];
      if (!prev || (v.updatedAt || 0) >= (prev.updatedAt || 0)) {
        out[k] = v;
      }
    }
  };
  ingest(localMap);
  ingest(serverMap);
  return out;
}

function applyRemoteUserState(remote) {
  if (!remote || typeof remote !== 'object') return false;

  let localFavs = [];
  let localRecent = [];
  try {
    const f = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    if (Array.isArray(f)) localFavs = f;
  } catch (_) {}
  try {
    const r = JSON.parse(localStorage.getItem(RECENT_READS_KEY) || '[]');
    if (Array.isArray(r)) localRecent = r;
  } catch (_) {}
  const localScrolls = readScrollMap();

  const remoteFavs = Array.isArray(remote.favorites) ? remote.favorites : [];
  const remoteRecent = Array.isArray(remote.recent_reads) ? remote.recent_reads : [];
  const remoteScrolls = (remote.scroll_positions && typeof remote.scroll_positions === 'object') ? remote.scroll_positions : {};

  // 分域时间戳判定：新版服务端按 favorites/recent/positions 独立维护时间戳，避免纯滚动同步误覆盖收藏或最近阅读；旧数据无分域字段时回退 global updated_at
  const isLegacyServer = !remote.favorites_updated_at && !remote.recent_updated_at && !remote.positions_updated_at;
  const hasRemoteFavs = isLegacyServer ? !!remote.updated_at : !!remote.favorites_updated_at;
  const hasRemoteRecent = isLegacyServer ? !!remote.updated_at : !!remote.recent_updated_at;
  const finalFavs = hasRemoteFavs ? remoteFavs : mergeFavoritesLists(remoteFavs, localFavs);
  const finalRecent = hasRemoteRecent ? remoteRecent : mergeRecentReadsLists(remoteRecent, localRecent);
  const finalScrolls = mergeScrollPositionMaps(remoteScrolls, localScrolls);

  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(finalFavs));
    localStorage.setItem(RECENT_READS_KEY, JSON.stringify(finalRecent));
  } catch (_) {}
  writeScrollMap(finalScrolls);

  if ((!hasRemoteFavs && finalFavs.length > 0) || (!hasRemoteRecent && finalRecent.length > 0) || (!remote.updated_at && Object.keys(finalScrolls).length > 0)) {
    pushUserStatePatch({
      favorites: finalFavs,
      recent_reads: finalRecent,
      scroll_positions: finalScrolls
    });
  }
  return true;
}

export async function syncUserStateFromServer(prefetchedRemote = null) {
  if (state.isShareMode || state.isStaticMode || state.capabilities?.serverUserState === false || !state.authenticated) return false;
  if (prefetchedRemote && typeof prefetchedRemote === 'object') {
    return applyRemoteUserState(prefetchedRemote);
  }
  try {
    const res = await fetch('/api/user-state', { cache: 'no-store' });
    if (!res.ok) return false;
    const remote = await res.json();
    return applyRemoteUserState(remote);
  } catch (_) {
    return false;
  }
}
