import { isUtilityRepo } from './repo-meta.js';
import { joinRoute } from './utils.js';

export const UTILITY_TREE_INITIAL_DEPTH = 2;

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
