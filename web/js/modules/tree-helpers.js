import { isUtilityRepo } from './repo-meta.js';
import { isLocalFolderActive } from './state.js';
import { escapeHtml, joinRoute } from './utils.js';

export const UTILITY_TREE_INITIAL_DEPTH = 2;
export const TREE_STORAGE_PREFIX = 'doc_lens_tree_v3_';
const MAX_STORED_TREE_CHARS = 512 * 1024;

export function getStoredTree(repoID) {
  if (isLocalFolderActive()) return null;
  try {
    const raw = sessionStorage.getItem(TREE_STORAGE_PREFIX + repoID);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data && parsed.ts) return parsed;
  } catch (_) {}
  return null;
}

export function saveStoredTree(repoID, data) {
  if (isLocalFolderActive()) return;
  try {
    const serialized = JSON.stringify({ ts: Date.now(), data });
    if (serialized.length > MAX_STORED_TREE_CHARS) {
      sessionStorage.removeItem(TREE_STORAGE_PREFIX + repoID);
      return;
    }
    sessionStorage.setItem(TREE_STORAGE_PREFIX + repoID, serialized);
  } catch (_) {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(TREE_STORAGE_PREFIX) && k !== (TREE_STORAGE_PREFIX + repoID)) {
          sessionStorage.removeItem(k);
        }
      }
      const serialized = JSON.stringify({ ts: Date.now(), data });
      if (serialized.length <= MAX_STORED_TREE_CHARS) {
        sessionStorage.setItem(TREE_STORAGE_PREFIX + repoID, serialized);
      }
    } catch (err) {}
  }
}

export function renderHighlightedText(text, query) {
  const raw = String(text == null ? '' : text);
  if (!query) return escapeHtml(raw);
  const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = regex.exec(raw)) !== null) {
    if (m.index > lastIdx) out += escapeHtml(raw.slice(lastIdx, m.index));
    out += `<mark>${escapeHtml(m[0])}</mark>`;
    lastIdx = m.index + m[0].length;
    if (m[0].length === 0) break;
  }
  if (lastIdx < raw.length) out += escapeHtml(raw.slice(lastIdx));
  return out;
}

export function shouldUseLazySubtree(repo, ctx = {}) {
  if (!repo || !isUtilityRepo(repo)) return false;
  if (ctx.isStaticMode || ctx.isLocalFolder || ctx.isShareMode) return false;
  return true;
}

export function hasTruncatedDescendants(node) {
  if (!node || !node.is_dir) return false;
  if (node.children_truncated) return true;
  if (!Array.isArray(node.children)) return false;
  for (const child of node.children) {
    if (child && child.is_dir && hasTruncatedDescendants(child)) {
      return true;
    }
  }
  return false;
}

export function findTreeNodeByPath(root, relPath) {
  if (!root) return null;
  const target = String(relPath || '').replace(/^\/+|\/+$/g, '');
  if (!target) return root;
  const segs = target.split('/').filter(Boolean);
  let cur = root;
  for (const seg of segs) {
    if (!cur || !Array.isArray(cur.children)) return null;
    cur = cur.children.find((c) => c && c.name === seg) || null;
  }
  return cur;
}

export function mergeFetchedSubtree(targetNode, fetchedSubtree) {
  if (!targetNode || !fetchedSubtree) return [];
  const nextChildren = Array.isArray(fetchedSubtree.children) ? fetchedSubtree.children : [];
  targetNode.children = nextChildren;
  targetNode.has_children = nextChildren.length > 0;
  targetNode.children_truncated = false;
  return nextChildren;
}

export function filterTreeNodes(rootNode, query) {
  if (!rootNode) return null;
  const q = String(query || '').toLowerCase().trim();
  if (!q) return rootNode;

  function searchSubtree(node) {
    if (!node) return null;
    const nameMatches = (node.name || '').toLowerCase().includes(q);
    const pathMatches = (node.path || '').toLowerCase().includes(q);

    if (!node.is_dir) {
      return (nameMatches || pathMatches) ? { ...node } : null;
    }

    const matchedChildren = [];
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const matchedChild = searchSubtree(child);
        if (matchedChild) matchedChildren.push(matchedChild);
      }
    }

    if (nameMatches || pathMatches) {
      return {
        ...node,
        children: matchedChildren.length > 0 ? matchedChildren : (node.children || [])
      };
    }
    if (matchedChildren.length > 0) {
      return {
        ...node,
        children: matchedChildren
      };
    }
    return null;
  }

  return searchSubtree(rootNode);
}

// 提取当前知识库中按修改/生成时间倒序排列的最新文档
export function extractRecentDocsFromTree(treeData, cleanPrefix, limit = 8) {
  if (!treeData) return [];
  const allDocs = [];

  function walk(node) {
    if (!node) return;
    if (!node.is_dir) {
      const ext = (node.name.split('.').pop() || '').toLowerCase();
      if (['md', 'markdown', 'mdown'].includes(ext)) {
        const rawName = node.name;
        const cleanName = rawName.replace(/\.(md|markdown|mdown)$/i, '');
        const dirPath = node.path ? node.path.split('/').slice(0, -1).join('/') || '/' : '/';
        allDocs.push({
          name: cleanName,
          rawName: rawName,
          path: node.path,
          fullRoute: joinRoute(cleanPrefix, node.path),
          modTime: node.mod_time || 0,
          dirPath: dirPath
        });
      }
      return;
    }
    if (node.children) {
      for (const child of node.children) {
        walk(child);
      }
    }
  }

  walk(treeData);
  allDocs.sort((a, b) => (b.modTime || 0) - (a.modTime || 0));
  return allDocs.slice(0, limit);
}
