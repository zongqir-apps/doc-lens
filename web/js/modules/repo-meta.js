// ==========================================================================
// Pure Repository Metadata, Display Parsing, Grouping & Color Spine Helpers
// Zero DOM dependency at import time — safe in Node unit tests and browser.
// ==========================================================================

export const LINEAR_SPINE_PALETTE = [
  '#4f62d8', // muted indigo
  '#0f766e', // deep teal
  '#475569', // slate
  '#6d28d9', // restrained violet
  '#0369a1', // steel blue
  '#b45309', // aged amber
  '#be123c', // muted crimson
  '#047857'  // pine emerald
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PAREN_SUFFIX_RE = /^(.*?)\s*[\(（]([^()（）]+)[\)）]\s*$/;

const META_DOC_NAMES = new Set([
  'readme.md',
  'agents.md',
  'claude.md',
  'summary.md',
  'index.md',
  'changelog.md',
  'license.md',
  'contributing.md',
  'todo.md'
]);

export function parseRepoDisplay(repo) {
  const fullName = String(repo?.Name || repo?.name || repo?.ID || repo?.id || '').trim();
  const routeFallback = String(repo?.RoutePrefix || repo?.route_prefix || repo?.ID || repo?.id || '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toUpperCase();

  const m = fullName.match(PAREN_SUFFIX_RE);
  if (m && m[1].trim() && m[2].trim()) {
    return {
      shortName: m[1].trim(),
      subtitle: m[2].trim().toUpperCase(),
      fullName
    };
  }
  return {
    shortName: fullName || routeFallback || 'KB',
    subtitle: routeFallback,
    fullName: fullName || routeFallback || 'KB'
  };
}

export function isUtilityRepo(repo) {
  return String(repo?.Role || repo?.role || '').trim().toLowerCase() === 'utility';
}

export function getRepoAccent(repo) {
  const explicit = String(repo?.Accent || repo?.accent || '').trim();
  if (HEX_COLOR_RE.test(explicit)) {
    return explicit;
  }
  const key = String(repo?.ID || repo?.id || repo?.Name || repo?.name || 'default');
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = Math.abs(hash) % LINEAR_SPINE_PALETTE.length;
  return LINEAR_SPINE_PALETTE[idx];
}

export function isMetaDocName(nameOrPath) {
  const raw = String(nameOrPath || '').trim();
  if (!raw) return false;
  const base = raw.split('/').pop() || raw;
  return META_DOC_NAMES.has(base.toLowerCase());
}

export function isRepoFresh(modTimeSec, nowSec = Math.floor(Date.now() / 1000)) {
  const ts = Number(modTimeSec) || 0;
  if (ts <= 0) return false;
  return (nowSec - ts) >= 0 && (nowSec - ts) <= 7 * 86400;
}

export function isDocVeryFresh(modTimeSec, nowSec = Math.floor(Date.now() / 1000)) {
  const ts = Number(modTimeSec) || 0;
  if (ts <= 0) return false;
  return (nowSec - ts) >= 0 && (nowSec - ts) <= 2 * 86400;
}

export function groupLibraryRepos(repos, otherGroupLabel = '其他知识库') {
  const list = Array.isArray(repos) ? repos : [];
  const libraryRepos = [];
  const utilityRepos = [];

  for (const r of list) {
    if (!r) continue;
    if (isUtilityRepo(r)) utilityRepos.push(r);
    else libraryRepos.push(r);
  }

  const groupMap = new Map();
  const groupOrder = [];
  const ungrouped = [];

  for (const r of libraryRepos) {
    const g = String(r.Group || r.group || '').trim();
    if (!g) {
      ungrouped.push(r);
      continue;
    }
    if (!groupMap.has(g)) {
      groupMap.set(g, []);
      groupOrder.push(g);
    }
    groupMap.get(g).push(r);
  }

  if (groupOrder.length === 0) {
    return {
      groups: libraryRepos.length > 0 ? [{ name: '', repos: libraryRepos }] : [],
      utilityRepos,
      hasGroups: false
    };
  }

  const groups = groupOrder.map((name) => ({ name, repos: groupMap.get(name) }));
  if (ungrouped.length > 0) {
    groups.push({ name: otherGroupLabel, repos: ungrouped });
  }
  return { groups, utilityRepos, hasGroups: true };
}

export function shouldUseGlobalDesk(repos, ctx = {}) {
  if (!Array.isArray(repos) || repos.length <= 1) return false;
  if (ctx.isShareMode || ctx.isLocalFolder || ctx.isMultiLocaleStatic || ctx.singleBook) {
    return false;
  }
  return true;
}

export function matchesRepoQuery(repo, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const disp = parseRepoDisplay(repo);
  const fields = [
    disp.shortName,
    disp.subtitle,
    disp.fullName,
    repo?.ID || repo?.id || '',
    repo?.RoutePrefix || repo?.route_prefix || '',
    repo?.Description || repo?.description || '',
    repo?.Group || repo?.group || ''
  ];
  return fields.some((f) => String(f).toLowerCase().includes(q));
}
