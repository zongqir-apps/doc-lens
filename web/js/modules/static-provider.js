import { isMetaDocName, isUtilityRepo } from './repo-meta.js';
import { safeDecodeURIComponent } from './utils.js';

const STATIC_DATA_BASE = '/static-data';

let manifestCache = null;
let reposCache = null;
const treeCache = new Map();
const recentCache = new Map();
const routeMapCache = new Map();
const searchIndexCache = new Map();

export function resetStaticProviderCache() {
  manifestCache = null;
  reposCache = null;
  treeCache.clear();
  recentCache.clear();
  routeMapCache.clear();
  searchIndexCache.clear();
}

export function isStaticBuildDocument(doc = null) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || typeof targetDoc.querySelector !== 'function') return false;
  const meta = targetDoc.querySelector('meta[name="doclens-mode"]');
  return !!(meta && meta.getAttribute('content') === 'static');
}

function getFetch(fetchImpl) {
  const fn = fetchImpl || (typeof globalThis !== 'undefined' ? globalThis.fetch : null);
  if (typeof fn !== 'function') {
    throw new Error('fetch API unavailable');
  }
  return fn;
}

function makeAbortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function checkAborted(signal) {
  if (signal && signal.aborted) {
    throw makeAbortError();
  }
}

export function normalizeStaticRoute(rawRoute) {
  const decoded = safeDecodeURIComponent(String(rawRoute || ''));
  const stripped = decoded.split('#')[0].split('?')[0].trim();
  if (!stripped || stripped === '/') return '/';
  const collapsed = '/' + stripped.replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
  return collapsed;
}

function encodeStaticAssetPath(relPath) {
  return String(relPath || '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function fetchJson(url, { fetchImpl = null, signal = null, cache = 'default' } = {}) {
  checkAborted(signal);
  const fn = getFetch(fetchImpl);
  const opts = {};
  if (signal) opts.signal = signal;
  if (cache && cache !== 'default') opts.cache = cache;
  const res = await fn(url, opts);
  if (!res.ok) {
    const err = new Error(`Static resource load failed (${res.status}): ${url}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export async function loadStaticManifest(fetchImpl = null, signal = null) {
  if (manifestCache) return manifestCache;
  const data = await fetchJson(`${STATIC_DATA_BASE}/manifest.json`, { fetchImpl, signal, cache: 'no-cache' });
  manifestCache = data && typeof data === 'object' ? data : {};
  return manifestCache;
}

export async function getStaticRepos(fetchImpl = null, signal = null) {
  if (reposCache) return reposCache;
  const data = await fetchJson(`${STATIC_DATA_BASE}/repos.json`, { fetchImpl, signal });
  reposCache = Array.isArray(data) ? data : [];
  return reposCache;
}

export async function getStaticTree(repoID, fetchImpl = null, signal = null) {
  if (!repoID) throw new Error('repository id required');
  if (treeCache.has(repoID)) {
    checkAborted(signal);
    return treeCache.get(repoID);
  }
  const url = `${STATIC_DATA_BASE}/trees/${encodeURIComponent(repoID)}.json`;
  const data = await fetchJson(url, { fetchImpl, signal });
  treeCache.set(repoID, data);
  return data;
}

function collectRecentFromTree(treeRoot, repo, limit = 30) {
  const out = [];
  const prefix = '/' + String(repo?.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
  function walk(node) {
    if (!node) return;
    if (!node.is_dir) {
      const cleanRel = String(node.path || '').replace(/^\/+/, '');
      const fullRoute = prefix === '/' ? '/' + cleanRel : `${prefix}/${cleanRel}`;
      out.push({
        name: node.name,
        path: cleanRel,
        full_route: fullRoute,
        mod_time: node.mod_time || 0,
        size: node.size || 0,
        repo_id: repo?.ID || '',
        repo_name: repo?.Name || ''
      });
      return;
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  }
  walk(treeRoot);
  out.sort((a, b) => (b.mod_time || 0) - (a.mod_time || 0));
  return out.slice(0, limit);
}

export async function getStaticRecent(repoID, limit = 30, fetchImpl = null, signal = null) {
  const maxItems = Math.max(1, Math.min(100, Number(limit) || 30));
  if (repoID === 'all') {
    const cacheKey = '__all__';
    if (recentCache.has(cacheKey)) {
      checkAborted(signal);
      return recentCache.get(cacheKey).slice(0, maxItems);
    }
    const repos = await getStaticRepos(fetchImpl, signal);
    const libRepos = repos.filter((r) => !isUtilityRepo(r));
    const targets = libRepos.length > 0 ? libRepos : repos;
    const nonMeta = [];
    const meta = [];
    const seenRoutes = new Set();
    for (const repo of targets) {
      checkAborted(signal);
      let list = [];
      try {
        list = await getStaticRecent(repo.ID, 40, fetchImpl, signal);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        continue;
      }
      for (const item of list) {
        if (!item || !item.full_route || seenRoutes.has(item.full_route)) continue;
        seenRoutes.add(item.full_route);
        if (isMetaDocName(item.name || item.path)) meta.push(item);
        else nonMeta.push(item);
      }
    }
    const chosen = nonMeta.length > 0 ? nonMeta : meta;
    chosen.sort((a, b) => (b.mod_time || 0) - (a.mod_time || 0));
    recentCache.set(cacheKey, chosen);
    return chosen.slice(0, maxItems);
  }
  if (recentCache.has(repoID)) {
    checkAborted(signal);
    return recentCache.get(repoID).slice(0, maxItems);
  }
  const url = `${STATIC_DATA_BASE}/recent/${encodeURIComponent(repoID)}.json`;
  try {
    const data = await fetchJson(url, { fetchImpl, signal });
    const list = Array.isArray(data) ? data : [];
    recentCache.set(repoID, list);
    return list.slice(0, maxItems);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    const repos = await getStaticRepos(fetchImpl, signal);
    const repo = repos.find((r) => r.ID === repoID) || repos[0];
    if (!repo) return [];
    const tree = await getStaticTree(repo.ID, fetchImpl, signal);
    const computed = collectRecentFromTree(tree, repo, 50);
    recentCache.set(repoID, computed);
    return computed.slice(0, maxItems);
  }
}

export function findStaticRepoForRoute(repos, rawRoute) {
  if (!Array.isArray(repos) || repos.length === 0) return null;
  const clean = normalizeStaticRoute(rawRoute);
  const sorted = [...repos].sort((a, b) => String(b.RoutePrefix || '').length - String(a.RoutePrefix || '').length);
  for (const r of sorted) {
    const prefix = normalizeStaticRoute(r.RoutePrefix || '/');
    if (prefix === '/') return r;
    if (clean === prefix || clean.startsWith(prefix + '/')) {
      return r;
    }
  }
  return repos.length === 1 ? repos[0] : null;
}

async function loadRouteMap(repoID, fetchImpl = null, signal = null) {
  if (routeMapCache.has(repoID)) {
    checkAborted(signal);
    return routeMapCache.get(repoID);
  }
  const url = `${STATIC_DATA_BASE}/routes/${encodeURIComponent(repoID)}.json`;
  const data = await fetchJson(url, { fetchImpl, signal });
  const map = data && typeof data === 'object' ? data : {};
  routeMapCache.set(repoID, map);
  return map;
}

export async function resolveStaticDocUrl(fullRoute, fetchImpl = null, signal = null) {
  const repos = await getStaticRepos(fetchImpl, signal);
  const repo = findStaticRepoForRoute(repos, fullRoute);
  if (!repo) return '';
  const routeMap = await loadRouteMap(repo.ID, fetchImpl, signal);
  const clean = normalizeStaticRoute(fullRoute);
  const candidates = [clean];
  if (clean.endsWith('.html')) {
    const noHtml = clean.slice(0, -5);
    candidates.push(noHtml, `${noHtml}.md`);
  } else if (!/\.[a-z0-9]{1,8}$/i.test(clean)) {
    candidates.push(`${clean}.md`, `${clean}/README.md`, `${clean}/index.md`);
  }
  for (const key of candidates) {
    if (routeMap[key]) {
      return `${STATIC_DATA_BASE}/${encodeStaticAssetPath(routeMap[key])}`;
    }
  }
  // 大小写不敏感兜底
  const lowerClean = clean.toLowerCase();
  for (const [k, v] of Object.entries(routeMap)) {
    if (k.toLowerCase() === lowerClean) {
      return `${STATIC_DATA_BASE}/${encodeStaticAssetPath(v)}`;
    }
  }
  return '';
}

export function resolveCachedStaticDocUrl(fullRoute, repos = null) {
  const repoList = Array.isArray(repos) && repos.length ? repos : reposCache;
  const repo = findStaticRepoForRoute(repoList, fullRoute);
  if (!repo) return '';
  const routeMap = routeMapCache.get(repo.ID);
  if (!routeMap) return '';
  const clean = normalizeStaticRoute(fullRoute);
  const target = routeMap[clean] || routeMap[`${clean}.md`];
  return target ? `${STATIC_DATA_BASE}/${encodeStaticAssetPath(target)}` : '';
}

export async function getStaticDocument(fullRoute, { fetchImpl = null, signal = null } = {}) {
  const docUrl = await resolveStaticDocUrl(fullRoute, fetchImpl, signal);
  if (!docUrl) {
    const msg = (typeof window !== 'undefined' && window.t)
      ? window.t('header.staticDocNotFound')
      : 'Document not found in this static book bundle';
    throw new Error(msg);
  }
  const doc = await fetchJson(docUrl, { fetchImpl, signal });
  return {
    notModified: false,
    doc,
    etag: doc && doc.mod_time ? `"static_${doc.mod_time}_${doc.size || 0}"` : ''
  };
}

async function loadSearchIndex(repoID, fetchImpl = null, signal = null) {
  if (searchIndexCache.has(repoID)) {
    checkAborted(signal);
    return searchIndexCache.get(repoID);
  }
  const url = `${STATIC_DATA_BASE}/search/${encodeURIComponent(repoID)}.json`;
  const data = await fetchJson(url, { fetchImpl, signal });
  const list = Array.isArray(data) ? data : [];
  searchIndexCache.set(repoID, list);
  return list;
}

function buildContentSnippet(text, terms) {
  if (!text) return { snippet: '', lineNumber: 0 };
  const lower = text.toLowerCase();
  let firstIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }
  if (firstIdx === -1) return { snippet: '', lineNumber: 0 };

  let lineNumber = 1;
  for (let i = 0; i < firstIdx; i++) {
    if (text.charCodeAt(i) === 10) lineNumber++;
  }
  const start = Math.max(0, firstIdx - 48);
  const end = Math.min(text.length, firstIdx + 120);
  const raw = text.slice(start, end).replace(/\s+/g, ' ').trim();
  const snippet = (start > 0 ? '...' : '') + raw + (end < text.length ? '...' : '');
  return { snippet, lineNumber };
}

export function searchStaticEntries(entries, query, mode = 'title', limit = 35) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !Array.isArray(entries) || entries.length === 0) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const maxResults = Math.max(1, Math.min(100, Number(limit) || 35));
  const isContent = mode === 'content';

  const scored = [];
  for (const item of entries) {
    if (!item) continue;
    const title = String(item.title || '');
    const pathStr = String(item.path || '');
    const titleLower = title.toLowerCase();
    const pathLower = pathStr.toLowerCase();

    if (!isContent) {
      const combined = `${titleLower} ${pathLower}`;
      if (!terms.every((t) => combined.includes(t))) continue;
      let score = 40;
      if (titleLower === q) score = 200;
      else if (titleLower.startsWith(q)) score = 150;
      else if (titleLower.includes(q)) score = 110;
      else if (terms.every((t) => titleLower.includes(t))) score = 95;
      else if (pathLower.includes(q)) score = 70;
      scored.push({
        score,
        item: {
          repo_id: item.repo_id || '',
          repo_name: item.repo_name || '',
          path: pathStr,
          full_route: item.full_route || '',
          title,
          snippet: item.summary || '',
          line_number: 0,
          ext: item.ext || '.md',
          mod_time: item.mod_time || 0
        }
      });
    } else {
      const body = String(item.text || '');
      const bodyLower = body.toLowerCase();
      const combined = `${titleLower}\n${pathLower}\n${bodyLower}`;
      if (!terms.every((t) => combined.includes(t))) continue;
      let score = 50;
      if (bodyLower.includes(q)) score += 60;
      if (titleLower.includes(q)) score += 45;
      const { snippet, lineNumber } = buildContentSnippet(body, terms);
      scored.push({
        score,
        item: {
          repo_id: item.repo_id || '',
          repo_name: item.repo_name || '',
          path: pathStr,
          full_route: item.full_route || '',
          title,
          snippet: snippet || item.summary || pathStr,
          line_number: lineNumber,
          ext: item.ext || '.md',
          mod_time: item.mod_time || 0
        }
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.item.mod_time || 0) - (a.item.mod_time || 0);
  });
  return scored.slice(0, maxResults).map((s) => s.item);
}

export async function searchStaticDocs(query, repoID = '', mode = 'title', limit = 35, fetchImpl = null, signal = null) {
  const repos = await getStaticRepos(fetchImpl, signal);
  const targetRepos = (!repoID || repoID === 'all')
    ? repos
    : repos.filter((r) => r.ID === repoID);
  if (targetRepos.length === 0) return [];
  const batches = await Promise.all(
    targetRepos.map((r) => loadSearchIndex(r.ID, fetchImpl, signal).catch((err) => {
      if (err && err.name === 'AbortError') throw err;
      return [];
    }))
  );
  checkAborted(signal);
  const merged = batches.flat();
  return searchStaticEntries(merged, query, mode, limit);
}

export async function getStaticVersion(fetchImpl = null, signal = null) {
  try {
    const data = await fetchJson(`${STATIC_DATA_BASE}/version.json`, { fetchImpl, signal, cache: 'no-store' });
    return (data && data.version) ? String(data.version).trim() : '';
  } catch (_) {
    return '';
  }
}
