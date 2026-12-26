// ==========================================================================
// Pure Repository Metadata, Display Parsing, Grouping & Color Spine Helpers
// Zero DOM dependency at import time — safe in Node unit tests and browser.
// ==========================================================================

export const LINEAR_SPINE_PALETTE = [
  '#356ae6', // 0: sky blue    (世界透视)
  '#d4556b', // 1: crimson rose(金融透视)
  '#d4832a', // 2: warm amber  (搞钱认知)
  '#0f9488', // 3: deep teal   (系统可靠性)
  '#2b88c9', // 4: ocean blue  (产品工程)
  '#5b6982', // 5: steel slate (架构演进)
  '#2b9a66', // 6: emerald     (网络安全)
  '#7c63e6', // 7: soft iris   (职业发展)
  '#b465c8'  // 8: soft plum   (专题调研)
];

const REPO_SEMANTIC_RULES = [
  [/world|geo|macro|全球|世界/i, 'globe', 0],
  [/finance|bank|market|金融/i, 'landmark', 1],
  [/money|wealth|搞钱|财务/i, 'trending-up', 2],
  [/xdr|\bsec(?:urity)?\b|安全/i, 'shield-check', 6],
  [/reliab|sre|ops|可靠|高可用/i, 'activity', 3],
  [/product|design|产品/i, 'layers', 4],
  [/evol|\barch(?:itecture)?\b|架构|演进/i, 'git-branch', 5],
  [/career|grow|职业/i, 'compass', 7],
  [/research|study|专题|调研/i, 'telescope', 8],
  [/\bskills?\b|技能/i, 'sparkles', 3]
];

function matchRepoSemanticRule(repo) {
  if (!repo) return null;
  const text = `${repo.ID || repo.id || ''} ${repo.Name || repo.name || ''}`;
  for (const rule of REPO_SEMANTIC_RULES) {
    if (rule[0].test(text)) return rule;
  }
  return null;
}

export function getRepoIconName(repo) {
  if (!repo) return 'book-open';
  if (isUtilityRepo(repo)) return 'folder';
  const hit = matchRepoSemanticRule(repo);
  return hit ? hit[1] : 'book-open';
}

export function getSpecialDocKind(nameOrPath) {
  const raw = String(nameOrPath || '').trim();
  if (!raw) return '';
  const base = (raw.replace(/\\/g, '/').split('/').pop() || '').toLowerCase();
  if (base === 'readme.md' || base === 'readme.markdown') return 'readme';
  if (base === 'agents.md' || base === 'claude.md') return 'agents';
  if (base === 'skill.md') return 'skill';
  return '';
}

export function isSkillDocPath(nameOrPath) {
  return getSpecialDocKind(nameOrPath) === 'skill';
}

export function deriveSkillDisplayName(pathOrRelPath) {
  const raw = String(pathOrRelPath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!raw) return '';
  const segs = raw.split('/').filter(Boolean);
  if (segs.length < 2 || !isSkillDocPath(segs[segs.length - 1])) return '';
  const dirSegs = segs.slice(0, -1);
  const agentIdx = dirSegs.findIndex((s) => isAgentMetaDirName(s));
  if (agentIdx >= 0) {
    let start = agentIdx + 1;
    if (start < dirSegs.length && /^skills?$/i.test(dirSegs[start])) {
      start += 1;
    }
    const rem = dirSegs.slice(start);
    if (rem.length > 0) return rem.join(' / ');
  }
  const parent = dirSegs[dirSegs.length - 1] || '';
  if (!parent || isAgentMetaDirName(parent) || /^skills?$/i.test(parent)) return '';
  return parent;
}

export function resolveDocDisplayTitle(rawName, pathHint = '', frontmatter = null) {
  const nameStr = String(rawName || '').trim();
  const pathStr = String(pathHint || '').trim();
  const isSkill = isSkillDocPath(nameStr) || isSkillDocPath(pathStr) || /^skill$/i.test(nameStr);
  if (isSkill) {
    const fmName = frontmatter && typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
    if (fmName) return fmName;
    const derived = deriveSkillDisplayName(pathStr || nameStr);
    if (derived) return derived;
  }
  const fmTitle = frontmatter && typeof frontmatter.title === 'string' ? frontmatter.title.trim() : '';
  if (fmTitle) return fmTitle;
  const fallbackBase = nameStr || (pathStr.replace(/\\/g, '/').split('/').pop() || '');
  return fallbackBase.replace(/\.(md|markdown|mdown|html|htm|pdf)$/i, '').replace(/[_]+/g, ' ').trim() || fallbackBase;
}

export function sortTreeChildrenWithMetaFirst(children) {
  const list = Array.isArray(children) ? children : [];
  const readmes = [];
  const agents = [];
  const skills = [];
  const others = [];
  for (const child of list) {
    if (!child || child.is_dir) {
      others.push(child);
      continue;
    }
    const kind = getSpecialDocKind(child.name);
    if (kind === 'readme') readmes.push(child);
    else if (kind === 'agents') agents.push(child);
    else if (kind === 'skill') skills.push(child);
    else others.push(child);
  }
  const specials = [...readmes, ...agents, ...skills];
  return {
    ordered: [...specials, ...others],
    specialCount: specials.length,
    hasNormalAfter: specials.length > 0 && others.length > 0
  };
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PAREN_SUFFIX_RE = /^(.*?)\s*[\(（]([^()（）]+)[\)）]\s*$/;

const META_DOC_NAMES = new Set([
  'readme.md',
  'agents.md',
  'claude.md',
  'skill.md',
  'summary.md',
  'index.md',
  'changelog.md',
  'license.md',
  'contributing.md',
  'todo.md'
]);

export function isAgentMetaDirName(name) {
  const trimmed = String(name || '').trim();
  return trimmed === '.agents' || trimmed === '.agent';
}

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
  const semanticHit = matchRepoSemanticRule(repo);
  if (semanticHit && LINEAR_SPINE_PALETTE[semanticHit[2]]) {
    return LINEAR_SPINE_PALETTE[semanticHit[2]];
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
  const parts = raw.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.some((part) => isAgentMetaDirName(part))) return true;
  const base = parts[parts.length - 1] || raw;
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
