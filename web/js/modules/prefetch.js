import { isLocalFolderActive } from './local-dir-provider.js';
import { isPaseoEmbed } from './paseo-bridge.js';
import { getMemoryDocEntry, isPrimaryDocLoading, putMemoryDocCache, touchMemoryDocCheckedAt } from './reader.js';
import { state } from './state.js';

export const DIR_PREFETCH_MAX_DOCS = 24;
export const DIR_PREFETCH_MAX_SINGLE_BYTES = 256 * 1024;
export const DIR_PREFETCH_MAX_TOTAL_BYTES = 1536 * 1024;
const PREFETCH_FRESH_MS = 20 * 1000;

let prefetchDelayTimer = null;
let prefetchIdleHandle = null;
let prefetchAbortController = null;

export function shouldSkipBackgroundPrefetch(env = null) {
  if (isPaseoEmbed() || state.isPaseoEmbed || state.isShareMode || state.isStaticMode || isLocalFolderActive() || state.isLocalFolderMode) return true;
  const nav = env && 'navigator' in env ? env.navigator : (typeof navigator !== 'undefined' ? navigator : null);
  if (!nav) return false;
  if (nav.onLine === false) return true;
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  if (conn) {
    if (conn.saveData) return true;
    if (conn.effectiveType === '2g' || conn.effectiveType === 'slow-2g') return true;
  }
  return false;
}

/**
 * 立刻取消一切挂起或进行中的后台目录预缓，确保 P0 主文档点击 100% 独占带宽与主线程。
 */
export function cancelBackgroundPrefetch() {
  if (prefetchDelayTimer !== null) {
    clearTimeout(prefetchDelayTimer);
    prefetchDelayTimer = null;
  }
  if (prefetchIdleHandle !== null) {
    if (typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(prefetchIdleHandle);
    } else {
      clearTimeout(prefetchIdleHandle);
    }
    prefetchIdleHandle = null;
  }
  if (prefetchAbortController) {
    try { prefetchAbortController.abort(); } catch (_) {}
    prefetchAbortController = null;
  }
}

/**
 * 根据目录树节点的元数据 (mod_time, size) 与前台内存缓存，构造待增量批拉的直属文件清单：
 * - 仅扫描当前目录直属文件（不递归子目录）
 * - 过滤掉单篇 > 256KB、总计 > 1.5MB 或超出 24 篇的文档
 * - 元数据未变化且刚校验过的文档直接 0 请求跳过
 * - 内存已有但可能过期/元数据有变动的文档携带 ETag 走纳秒级增量比对
 */
export function buildDirectoryPrefetchPlan(dirNode, routePrefix, options = {}) {
  if (!dirNode || !Array.isArray(dirNode.children) || dirNode.children.length === 0) {
    return [];
  }
  const {
    excludeRoute = '',
    getEntry = getMemoryDocEntry,
    now = Date.now(),
    maxDocs = DIR_PREFETCH_MAX_DOCS,
    maxSingleBytes = DIR_PREFETCH_MAX_SINGLE_BYTES,
    maxTotalBytes = DIR_PREFETCH_MAX_TOTAL_BYTES
  } = options;

  const cleanPrefix = (routePrefix || '').replace(/\/+$/, '');
  const normExclude = (excludeRoute || '').replace(/\/+$/, '');
  const plan = [];
  let budgetedBytes = 0;

  for (const child of dirNode.children) {
    if (!child || child.is_dir || !child.path) continue;
    if (plan.length >= maxDocs) break;

    const childSize = Number(child.size || 0);
    if (childSize > maxSingleBytes) continue;

    const cleanPath = String(child.path).replace(/^\/+/, '');
    const fullRoute = cleanPrefix ? `${cleanPrefix}/${cleanPath}` : `/${cleanPath}`;
    if (normExclude && fullRoute === normExclude) continue;

    const entry = typeof getEntry === 'function' ? getEntry(fullRoute) : null;
    if (entry && entry.doc) {
      const sameMeta = child.mod_time > 0 &&
        entry.doc.mod_time === child.mod_time &&
        (childSize === 0 || entry.doc.size === childSize);
      const isFresh = entry.meta && entry.meta.ts && (now - entry.meta.ts) < PREFETCH_FRESH_MS;
      if (sameMeta && isFresh) {
        continue;
      }
      // 内存已有文档：携带已有 ETag 交给后端纳秒级增量判定，未变则零正文传输
      if (entry.meta && entry.meta.etag) {
        if (!sameMeta) {
          const estBytes = childSize > 0 ? childSize : 8192;
          if (plan.length > 0 && budgetedBytes + estBytes > maxTotalBytes) {
            continue;
          }
          budgetedBytes += estBytes;
        }
        plan.push({ path: fullRoute, etag: entry.meta.etag });
        continue;
      }
    }

    const estBytes = childSize > 0 ? childSize : 8192;
    if (plan.length > 0 && budgetedBytes + estBytes > maxTotalBytes) {
      continue;
    }
    budgetedBytes += estBytes;
    plan.push({ path: fullRoute });
  }

  return plan;
}

export function findParentDirNode(rootNode, relPath) {
  if (!rootNode || !rootNode.is_dir) return null;
  const normRel = String(relPath || '').replace(/^\/+|\/+$/g, '');
  const lastSlash = normRel.lastIndexOf('/');
  const parentDirRel = lastSlash > 0 ? normRel.slice(0, lastSlash) : '';
  if (!parentDirRel) return rootNode;

  function walk(node) {
    if (!node || !node.is_dir) return null;
    const nodeRel = String(node.path || '').replace(/^\/+|\/+$/g, '');
    if (nodeRel === parentDirRel) return node;
    if (!Array.isArray(node.children)) return null;
    for (const c of node.children) {
      if (c && c.is_dir) {
        const hit = walk(c);
        if (hit) return hit;
      }
    }
    return null;
  }
  return walk(rootNode);
}

async function runDirectoryBatchPrefetch(plan) {
  if (!plan.length) return;
  if (shouldSkipBackgroundPrefetch() || isPrimaryDocLoading() || !state.authenticated) return;

  const startRepoId = state.currentRepo?.ID || '';
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  prefetchAbortController = controller;

  try {
    const fetchOpts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: plan }),
      credentials: 'same-origin'
    };
    if (controller) fetchOpts.signal = controller.signal;
    // 浏览器支持 Fetch Priority Hints 时显式标为 low，进一步向主内容让路
    fetchOpts.priority = 'low';

    const res = await fetch('/api/content/batch', fetchOpts);
    if (!res.ok) return;
    if (controller && controller.signal.aborted) return;
    if (!state.authenticated || state.isShareMode || (startRepoId && state.currentRepo?.ID !== startRepoId)) return;

    const payload = await res.json();
    const items = payload && Array.isArray(payload.items) ? payload.items : [];
    const now = Date.now();

    for (const item of items) {
      if (!item || !item.path) continue;
      if (item.not_modified) {
        touchMemoryDocCheckedAt(item.path, item.etag || '', now);
      } else if (item.doc) {
        putMemoryDocCache(item.path, item.doc, item.etag || '', now);
      }
    }
  } catch (_) {
    // 后台低优预缓允许静默中止或忽略网络抖动，绝不干扰阅读
  } finally {
    if (prefetchAbortController === controller) {
      prefetchAbortController = null;
    }
  }
}

export function scheduleDirectoryPrefetch(dirNode, routePrefix, options = {}) {
  if (!dirNode || shouldSkipBackgroundPrefetch()) return;
  const { delayMs = 350, excludeRoute = '' } = options;

  cancelBackgroundPrefetch();

  const triggerWhenIdle = () => {
    prefetchDelayTimer = null;
    if (shouldSkipBackgroundPrefetch() || isPrimaryDocLoading()) return;

    const execute = () => {
      prefetchIdleHandle = null;
      if (shouldSkipBackgroundPrefetch() || isPrimaryDocLoading()) return;
      const plan = buildDirectoryPrefetchPlan(dirNode, routePrefix, { excludeRoute });
      if (plan.length > 0) {
        runDirectoryBatchPrefetch(plan);
      }
    };

    if (typeof requestIdleCallback === 'function') {
      prefetchIdleHandle = requestIdleCallback(execute, { timeout: 1500 });
    } else {
      prefetchIdleHandle = setTimeout(execute, 40);
    }
  };

  if (delayMs > 0) {
    prefetchDelayTimer = setTimeout(triggerWhenIdle, delayMs);
  } else {
    triggerWhenIdle();
  }
}

/**
 * 当前主文档渲染完成后，在浏览器空闲期后台增量预缓同级目录的其他文档。
 */
export function scheduleSiblingDirectoryPrefetch(doc, repo = null) {
  if (!doc || shouldSkipBackgroundPrefetch()) return;
  const targetRepo = repo || state.currentRepo;
  if (!targetRepo) return;

  let tree = null;
  if (state.repoTreeCache && state.repoTreeCache.has(targetRepo.ID)) {
    tree = state.repoTreeCache.get(targetRepo.ID);
  } else if (state.treeData && (!state.currentRepo || state.currentRepo.ID === targetRepo.ID) && !state.treeAbortController) {
    tree = state.treeData;
  }
  if (!tree) return;

  const parentDir = findParentDirNode(tree, doc.rel_path || '');
  if (!parentDir) return;

  scheduleDirectoryPrefetch(parentDir, targetRepo.RoutePrefix || doc.route_prefix || '', {
    delayMs: 220,
    excludeRoute: doc.path || state.currentPath || ''
  });
}
