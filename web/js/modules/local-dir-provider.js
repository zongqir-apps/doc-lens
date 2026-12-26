import { parseYamlFrontmatter, stripFrontmatterBlock } from './sanitize.js';
import { setLocalAssetResolver, state } from './state.js';
import { searchStaticEntries } from './static-provider.js';
import { safeDecodeURIComponent } from './utils.js';

const LOCAL_REPO_ID = 'local_folder';
const LOCAL_ROUTE_PREFIX = '/local';
const MAX_LOCAL_FILES = 1500;
const MAX_LOCAL_TEXT_BYTES = 4 * 1024 * 1024;

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', '__pycache__', '.venv', 'venv', '.DS_Store',
  'dist', 'target', 'build', '.pytest_cache', '.mypy_cache', '.idea',
  '.vscode', 'cache', '.cache', '.turbo', 'tmp', 'temp', 'vendor', 'coverage'
]);

const DOC_EXTS = new Set([
  '.md', '.markdown', '.mdown', '.txt', '.html', '.htm', '.pdf',
  '.json', '.yaml', '.yml', '.toml', '.xml', '.csv', '.ini', '.conf',
  '.go', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh',
  '.bash', '.zsh', '.css', '.scss', '.sql', '.rs', '.java', '.c',
  '.cpp', '.h', '.hpp', '.rb', '.php', '.swift', '.kt', '.vue', '.svelte'
]);

const MARKDOWN_EXTS = new Set(['.md', '.markdown', '.mdown']);
const HTML_EXTS = new Set(['.html', '.htm']);
const IMAGE_OR_RAW_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.pdf', '.html', '.htm'
]);

const localSession = {
  active: false,
  folderName: '',
  repo: null,
  tree: null,
  filesByRoute: new Map(),
  rawFilesByRel: new Map(),
  blobUrls: new Map(),
  recentFiles: [],
  searchIndex: null,
  indexBuildPromise: null
};

function getExt(name) {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx).toLowerCase() : '';
}

function isAllowedDoc(name) {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile') return true;
  return DOC_EXTS.has(getExt(name));
}

function naturalCompare(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
}

function sortTreeRecursive(node) {
  if (!node || !Array.isArray(node.children)) return;
  node.children.sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return naturalCompare(a.name, b.name);
  });
  for (const child of node.children) {
    if (child.is_dir) sortTreeRecursive(child);
  }
}

function pruneEmptyDirs(node) {
  if (!node || !Array.isArray(node.children)) return false;
  const kept = [];
  for (const child of node.children) {
    if (!child.is_dir) {
      kept.push(child);
    } else if (pruneEmptyDirs(child)) {
      kept.push(child);
    }
  }
  node.children = kept;
  return kept.length > 0;
}

export function isLocalFolderSupported() {
  if (typeof window === 'undefined') return false;
  return typeof window.showDirectoryPicker === 'function' || typeof document !== 'undefined';
}

export function isLocalFolderActive() {
  return localSession.active;
}

export function getLocalFolderName() {
  return localSession.folderName;
}

export function clearLocalFolderSession() {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const url of localSession.blobUrls.values()) {
      try { URL.revokeObjectURL(url); } catch (_) {}
    }
  }
  localSession.active = false;
  state.isLocalFolderMode = false;
  setLocalAssetResolver(null);
  localSession.folderName = '';
  localSession.repo = null;
  localSession.tree = null;
  localSession.filesByRoute.clear();
  localSession.rawFilesByRel.clear();
  localSession.blobUrls.clear();
  localSession.recentFiles = [];
  localSession.searchIndex = null;
  localSession.indexBuildPromise = null;
}

function ingestFileEntries(folderName, entries) {
  const t = (typeof window !== 'undefined' && typeof window.t === 'function') ? window.t : null;
  const repo = {
    ID: LOCAL_REPO_ID,
    Name: folderName || (t ? t('header.localFilesDefaultName') : 'Local Files'),
    RoutePrefix: LOCAL_ROUTE_PREFIX,
    Description: t ? t('header.localFolderDesc') : 'Zero-upload local folder preview'
  };
  const rootNode = {
    name: repo.Name,
    path: '',
    is_dir: true,
    is_repo: true,
    mod_time: Math.floor(Date.now() / 1000),
    children: []
  };
  const dirMap = new Map([['', rootNode]]);
  const nextRawFiles = new Map();
  const nextFilesByRoute = new Map();

  const ensureDir = (dirRel) => {
    if (dirMap.has(dirRel)) return dirMap.get(dirRel);
    const parts = dirRel.split('/').filter(Boolean);
    let curPath = '';
    let parent = rootNode;
    for (const part of parts) {
      curPath = curPath ? `${curPath}/${part}` : part;
      if (!dirMap.has(curPath)) {
        const node = {
          name: part,
          path: curPath,
          is_dir: true,
          mod_time: 0,
          children: []
        };
        parent.children.push(node);
        dirMap.set(curPath, node);
      }
      parent = dirMap.get(curPath);
    }
    return parent;
  };

  const recent = [];
  let count = 0;

  for (const entry of entries) {
    if (count >= MAX_LOCAL_FILES) break;
    const rel = String(entry.relPath || '').replace(/^\/+/, '').replace(/\\/g, '/');
    if (!rel) continue;
    const segments = rel.split('/').filter(Boolean);
    if (segments.some((s) => s.startsWith('.') || IGNORED_DIRS.has(s))) continue;

    const name = segments[segments.length - 1];
    const ext = getExt(name);
    const fileObj = entry.file;
    if (!fileObj) continue;

    if (IMAGE_OR_RAW_EXTS.has(ext)) {
      nextRawFiles.set(rel, fileObj);
    }

    if (!isAllowedDoc(name)) continue;
    count++;

    const modSec = Math.floor((fileObj.lastModified || Date.now()) / 1000);
    const dirRel = segments.slice(0, -1).join('/');
    const parentNode = ensureDir(dirRel);
    const fullRoute = `${LOCAL_ROUTE_PREFIX}/${rel}`;

    const fileNode = {
      name,
      path: rel,
      is_dir: false,
      size: fileObj.size || 0,
      mod_time: modSec,
      ext
    };
    parentNode.children.push(fileNode);
    if (modSec > (parentNode.mod_time || 0)) parentNode.mod_time = modSec;

    nextFilesByRoute.set(fullRoute, { file: fileObj, relPath: rel, name, ext, modSec });
    if (MARKDOWN_EXTS.has(ext)) {
      const cleanRoute = fullRoute.slice(0, -ext.length);
      if (!nextFilesByRoute.has(cleanRoute)) {
        nextFilesByRoute.set(cleanRoute, { file: fileObj, relPath: rel, name, ext, modSec });
      }
    }

    recent.push({
      name,
      path: rel,
      full_route: fullRoute,
      mod_time: modSec,
      size: fileObj.size || 0,
      repo_id: repo.ID,
      repo_name: repo.Name
    });
  }

  // 空目录保护：无任何可预览文档时绝不覆盖或清空当前托管站点会话
  if (count === 0) {
    return {
      repo: null,
      tree: null,
      fileCount: 0,
      firstRoute: ''
    };
  }

  pruneEmptyDirs(rootNode);
  sortTreeRecursive(rootNode);
  recent.sort((a, b) => (b.mod_time || 0) - (a.mod_time || 0));

  clearLocalFolderSession();
  localSession.active = true;
  state.isLocalFolderMode = true;
  setLocalAssetResolver(resolveLocalAssetUrl);
  localSession.folderName = repo.Name;
  localSession.repo = repo;
  localSession.tree = rootNode;
  localSession.rawFilesByRel = nextRawFiles;
  localSession.filesByRoute = nextFilesByRoute;
  localSession.recentFiles = recent.slice(0, 50);

  return {
    repo,
    tree: rootNode,
    fileCount: count,
    firstRoute: recent.length > 0 ? recent[0].full_route : ''
  };
}

export async function openLocalDirectoryHandle(dirHandle) {
  const entries = [];
  async function walk(handle, prefix = '') {
    for await (const [name, child] of handle.entries()) {
      if (entries.length >= MAX_LOCAL_FILES * 2) break;
      if (name.startsWith('.') || IGNORED_DIRS.has(name)) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (child.kind === 'directory') {
        await walk(child, rel);
      } else if (child.kind === 'file') {
        const file = await child.getFile();
        entries.push({ relPath: rel, file });
      }
    }
  }
  await walk(dirHandle, '');
  return ingestFileEntries(dirHandle.name || 'Local Folder', entries);
}

export function openLocalFileList(fileList) {
  const arr = Array.from(fileList || []);
  if (!arr.length) return null;
  let folderName = '';
  const entries = [];
  for (const file of arr) {
    const rawRel = String(file.webkitRelativePath || file.name || '').replace(/\\/g, '/');
    const parts = rawRel.split('/').filter(Boolean);
    if (parts.length > 1) {
      folderName = parts[0];
      entries.push({ relPath: parts.slice(1).join('/'), file });
    } else {
      entries.push({ relPath: rawRel, file });
    }
  }
  const t = (typeof window !== 'undefined' && typeof window.t === 'function') ? window.t : null;
  return ingestFileEntries(folderName || (t ? t('header.localFilesDefaultName') : 'Local Files'), entries);
}

export function getLocalRepos() {
  return localSession.active && localSession.repo ? [localSession.repo] : [];
}

export function getLocalTree() {
  return localSession.active ? localSession.tree : null;
}

export function getLocalRecent(limit = 30) {
  return localSession.active ? localSession.recentFiles.slice(0, Math.max(1, Number(limit) || 30)) : [];
}

function getOrCreateBlobUrl(relPath, fileObj) {
  if (localSession.blobUrls.has(relPath)) return localSession.blobUrls.get(relPath);
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
  const url = URL.createObjectURL(fileObj);
  localSession.blobUrls.set(relPath, url);
  return url;
}

// DOMPurify 清洗后的相对资源 URL 解析：保持原始 Markdown 不被改写，按需生成同源 blob: URL
export function resolveLocalAssetUrl(rawUrl, docRelPath = '') {
  if (!localSession.active || !rawUrl || localSession.rawFilesByRel.size === 0) return '';
  const trimmed = String(rawUrl).trim();
  if (!trimmed || /^(https?:|data:|blob:)/i.test(trimmed)) return '';
  const cleanRelDoc = String(docRelPath || '').replace(/^\/+/, '');
  const docDir = cleanRelDoc.includes('/') ? cleanRelDoc.slice(0, cleanRelDoc.lastIndexOf('/')) : '';
  const withoutQuery = trimmed.split('#')[0].split('?')[0];
  const decoded = safeDecodeURIComponent(withoutQuery.replace(/^\.\//, ''));
  const combined = withoutQuery.startsWith('/') ? decoded.replace(/^\/+/, '') : (docDir ? `${docDir}/${decoded}` : decoded);
  const parts = combined.split('/');
  const norm = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') norm.pop();
    else norm.push(seg);
  }
  const resolvedRel = norm.join('/');
  const fileObj = localSession.rawFilesByRel.get(resolvedRel);
  if (!fileObj) return '';
  return getOrCreateBlobUrl(resolvedRel, fileObj);
}

export async function getLocalDocument(fullRoute) {
  const t = (typeof window !== 'undefined' && typeof window.t === 'function') ? window.t : null;
  if (!localSession.active) {
    throw new Error(t ? t('header.localFolderNotActive') : 'No local folder is currently open');
  }
  const clean = '/' + safeDecodeURIComponent(String(fullRoute || '')).split('#')[0].split('?')[0].replace(/^\/+|\/+$/g, '');
  const entry = localSession.filesByRoute.get(clean);
  if (!entry) {
    throw new Error(t ? t('header.localDocNotFound') : 'Document not found in the selected local folder');
  }
  const { file, relPath, ext, modSec } = entry;
  const repo = localSession.repo;

  if (ext === '.pdf') {
    const blobUrl = getOrCreateBlobUrl(relPath, file);
    return {
      notModified: false,
      etag: `"local_${modSec}_${file.size}"`,
      doc: {
        path: `${LOCAL_ROUTE_PREFIX}/${relPath}`,
        rel_path: relPath,
        repo_id: repo.ID,
        repo_name: repo.Name,
        type: 'pdf',
        raw_url: blobUrl,
        size: file.size || 0,
        lines: 0,
        mod_time: modSec,
        route_prefix: LOCAL_ROUTE_PREFIX
      }
    };
  }

  if ((file.size || 0) > MAX_LOCAL_TEXT_BYTES) {
    throw new Error(t ? t('header.localFileTooLarge') : 'File exceeds the 4 MB local browser preview limit');
  }

  const rawText = await file.text();
  const lines = rawText ? rawText.split(/\r?\n/).length : 0;
  let type = 'code';
  let content = rawText;
  let frontmatter = null;
  let rawFrontmatter = '';

  let rawUrl = '';
  if (MARKDOWN_EXTS.has(ext)) {
    type = 'markdown';
    const parsed = parseYamlFrontmatter(rawText);
    if (parsed && parsed.frontmatter && Object.keys(parsed.frontmatter).length > 0) {
      frontmatter = parsed.frontmatter;
      rawFrontmatter = parsed.rawYaml || '';
    }
    content = parsed ? parsed.body : stripFrontmatterBlock(rawText);
  } else if (HTML_EXTS.has(ext)) {
    type = 'html';
    content = rawText;
    rawUrl = getOrCreateBlobUrl(relPath, file);
  }

  return {
    notModified: false,
    etag: `"local_${modSec}_${file.size}"`,
    doc: {
      path: `${LOCAL_ROUTE_PREFIX}/${relPath}`,
      rel_path: relPath,
      repo_id: repo.ID,
      repo_name: repo.Name,
      type,
      content,
      raw_url: rawUrl || undefined,
      frontmatter: frontmatter || undefined,
      raw_frontmatter: rawFrontmatter || undefined,
      size: file.size || 0,
      lines,
      mod_time: modSec,
      route_prefix: LOCAL_ROUTE_PREFIX
    }
  };
}

export async function searchLocalDocs(query, mode = 'title', limit = 35) {
  if (!localSession.active) return [];
  // 标题检索直接扫内存元数据，无需预读全部正文文件
  if (mode !== 'content') {
    const titleEntries = [];
    const seenRel = new Set();
    for (const info of localSession.filesByRoute.values()) {
      if (seenRel.has(info.relPath)) continue;
      seenRel.add(info.relPath);
      titleEntries.push({
        repo_id: localSession.repo.ID,
        repo_name: localSession.repo.Name,
        path: info.relPath,
        full_route: `${LOCAL_ROUTE_PREFIX}/${info.relPath}`,
        title: info.name.replace(/\.[^.]+$/, ''),
        ext: info.ext,
        mod_time: info.modSec,
        text: ''
      });
    }
    return searchStaticEntries(titleEntries, query, 'title', limit);
  }
  if (!localSession.searchIndex) {
    if (!localSession.indexBuildPromise) {
      localSession.indexBuildPromise = (async () => {
        const entries = [];
        const seenRel = new Set();
        for (const info of localSession.filesByRoute.values()) {
          if (seenRel.has(info.relPath)) continue;
          seenRel.add(info.relPath);
          let text = '';
          if (info.ext !== '.pdf' && (info.file.size || 0) <= 512 * 1024) {
            try {
              text = await info.file.text();
            } catch (_) {}
          }
          entries.push({
            repo_id: localSession.repo.ID,
            repo_name: localSession.repo.Name,
            path: info.relPath,
            full_route: `${LOCAL_ROUTE_PREFIX}/${info.relPath}`,
            title: info.name.replace(/\.[^.]+$/, ''),
            ext: info.ext,
            mod_time: info.modSec,
            text: text.slice(0, 20000)
          });
        }
        localSession.searchIndex = entries;
        return entries;
      })().finally(() => {
        localSession.indexBuildPromise = null;
      });
    }
    await localSession.indexBuildPromise;
  }
  return searchStaticEntries(localSession.searchIndex || [], query, mode, limit);
}
