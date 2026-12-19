import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fetchAuthMe,
  fetchDocumentContent,
  fetchReposList,
  initRuntimeMode,
  resolveLocaleForRoute,
  resolveOfflineContentUrl,
  searchDocuments,
  syncStaticBookLocale,
  translateRouteToLocale
} from '../../web/js/modules/api.js';
import {
  clearLocalFolderSession,
  getLocalDocument,
  getLocalRepos,
  getLocalTree,
  isLocalFolderActive,
  openLocalFileList,
  searchLocalDocs
} from '../../web/js/modules/local-dir-provider.js';
import { state } from '../../web/js/modules/state.js';
import {
  getStaticDocument,
  getStaticRecent,
  getStaticRepos,
  getStaticTree,
  isStaticBuildDocument,
  normalizeStaticRoute,
  resetStaticProviderCache,
  searchStaticDocs,
  searchStaticEntries
} from '../../web/js/modules/static-provider.js';

function createMockFetch(fixtureMap) {
  return async (url, opts = {}) => {
    if (opts && opts.signal && opts.signal.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    const key = String(url).split('?')[0];
    if (!(key in fixtureMap)) {
      return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => '' },
      json: async () => fixtureMap[key]
    };
  };
}

test('static-provider loads manifest, routes clean URLs, and searches full-text in memory', async () => {
  resetStaticProviderCache();

  const mockDoc = {
    querySelector: (sel) => (sel === 'meta[name="doclens-mode"]' ? { getAttribute: () => 'static' } : null)
  };
  assert.equal(isStaticBuildDocument(mockDoc), true);
  assert.equal(isStaticBuildDocument({ querySelector: () => null }), false);
  assert.equal(normalizeStaticRoute('/book/ch1/01-intro.md#sec?x=1'), '/book/ch1/01-intro.md');

  const fixtures = {
    '/static-data/repos.json': [
      { ID: 'book', Name: 'Demo Book', RoutePrefix: '/book', Description: 'Zero backend' }
    ],
    '/static-data/trees/book.json': {
      name: 'Demo Book',
      path: '',
      is_dir: true,
      children: [
        { name: '01-intro.md', path: '01-intro.md', is_dir: false, mod_time: 200, size: 512, ext: '.md' },
        { name: '02-arch.md', path: '02-arch.md', is_dir: false, mod_time: 100, size: 1024, ext: '.md' }
      ]
    },
    '/static-data/routes/book.json': {
      '/book/01-intro.md': 'docs/book/aaa.json',
      '/book/01-intro': 'docs/book/aaa.json'
    },
    '/static-data/docs/book/aaa.json': {
      path: '/book/01-intro.md',
      rel_path: '01-intro.md',
      repo_id: 'book',
      repo_name: 'Demo Book',
      type: 'markdown',
      content: '# Intro\n\nZero backend Cloudflare Pages static book.',
      mod_time: 200,
      size: 512
    },
    '/static-data/search/book.json': [
      {
        repo_id: 'book',
        repo_name: 'Demo Book',
        path: '01-intro.md',
        full_route: '/book/01-intro.md',
        title: 'Zero Backend Intro',
        summary: 'Quick overview',
        ext: '.md',
        mod_time: 200,
        text: 'Line 1\nLine 2 Cloudflare Pages static book architecture'
      },
      {
        repo_id: 'book',
        repo_name: 'Demo Book',
        path: '02-arch.md',
        full_route: '/book/02-arch.md',
        title: 'Architecture Deep Dive',
        summary: 'Deep dive',
        ext: '.md',
        mod_time: 100,
        text: 'Mermaid self-healing and Panzoom'
      }
    ]
  };

  const mockFetch = createMockFetch(fixtures);
  const repos = await getStaticRepos(mockFetch);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].ID, 'book');

  const tree = await getStaticTree('book', mockFetch);
  assert.equal(tree.children.length, 2);

  // recent.json 缺失时自动回退到基于 tree 计算的最近列表
  const recent = await getStaticRecent('book', 10, mockFetch);
  assert.equal(recent.length, 2);
  assert.equal(recent[0].path, '01-intro.md');

  // 支持带后缀与 clean URL 两种路由读取同一篇文档
  const docByClean = await getStaticDocument('/book/01-intro', { fetchImpl: mockFetch });
  assert.equal(docByClean.doc.rel_path, '01-intro.md');
  const docByMd = await getStaticDocument('/book/01-intro.md', { fetchImpl: mockFetch });
  assert.equal(docByMd.doc.path, '/book/01-intro.md');

  // 标题搜索与正文全文搜索
  const titleHits = await searchStaticDocs('arch', 'book', 'title', 10, mockFetch);
  assert.equal(titleHits.length, 1);
  assert.equal(titleHits[0].full_route, '/book/02-arch.md');

  const contentHits = await searchStaticDocs('cloudflare architecture', 'all', 'content', 10, mockFetch);
  assert.equal(contentHits.length, 1);
  assert.equal(contentHits[0].line_number, 2);
  assert.ok(contentHits[0].snippet.includes('Cloudflare Pages'));

  // 空查询安全返回空数组
  assert.deepEqual(searchStaticEntries([], 'test'), []);
});

test('local-dir-provider ingests folder FileList, filters ignored dirs, reads frontmatter, and cleans up', async () => {
  clearLocalFolderSession();

  const makeMockFile = (relPath, textContent, lastModified = 1700000000000) => ({
    name: relPath.split('/').pop(),
    webkitRelativePath: relPath,
    size: Buffer.byteLength(textContent, 'utf8'),
    lastModified,
    text: async () => textContent
  });

  const files = [
    makeMockFile('MyNotes/.git/config', 'secret'),
    makeMockFile('MyNotes/node_modules/pkg/index.js', 'ignored'),
    makeMockFile('MyNotes/01-start.md', '---\ntitle: Start Here\n---\n\n# Start Here\n\nLocal zero upload reader.'),
    makeMockFile('MyNotes/sub/code.go', 'package main\nfunc main() {}')
  ];

  const res = openLocalFileList(files);
  assert.equal(isLocalFolderActive(), true);
  assert.equal(res.fileCount, 2);
  assert.equal(getLocalRepos()[0].Name, 'MyNotes');

  const tree = getLocalTree();
  assert.equal(tree.children.length, 2);

  const docRes = await getLocalDocument('/local/01-start.md');
  assert.equal(docRes.doc.type, 'markdown');
  assert.equal(docRes.doc.frontmatter?.title, 'Start Here');
  assert.ok(docRes.doc.content.includes('Local zero upload reader.'));

  const hits = await searchLocalDocs('zero upload', 'content', 10);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].path, '01-start.md');

  // 验证手机端平铺单文件（无 webkitRelativePath）能返回 firstRoute 且分组名优雅兜底
  const mobileRes = openLocalFileList([
    {
      name: 'note.md',
      webkitRelativePath: '',
      size: 16,
      lastModified: 1700000001000,
      text: async () => '# Mobile Note'
    }
  ]);
  assert.equal(mobileRes.fileCount, 1);
  assert.equal(mobileRes.firstRoute, '/local/note.md');
  assert.equal(mobileRes.repo.Name, 'Local Files');

  clearLocalFolderSession();
  assert.equal(isLocalFolderActive(), false);
  assert.deepEqual(getLocalRepos(), []);
});

test('positionAnchoredPopover portals popover to document.body and clamps inside narrow mobile viewports', async () => {
  const { positionAnchoredPopover } = await import('../../web/js/modules/dialog.js');
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  try {
    let appended = null;
    const mockBody = {
      appendChild(el) {
        appended = el;
        el.parentElement = mockBody;
      }
    };
    const mockHeader = { tagName: 'HEADER' };
    const popoverEl = {
      parentElement: mockHeader,
      offsetWidth: 280,
      style: {},
      getBoundingClientRect: () => ({ width: 280, height: 420, top: 0, left: 0, right: 280, bottom: 420 })
    };
    const triggerEl = {
      getBoundingClientRect: () => ({ width: 32, height: 32, top: 10, left: 340, right: 372, bottom: 42 })
    };

    globalThis.document = { body: mockBody };
    globalThis.window = {
      innerWidth: 360,
      innerHeight: 640,
      visualViewport: { width: 360, height: 640 }
    };

    await positionAnchoredPopover(triggerEl, popoverEl, { placement: 'bottom-end', offsetPx: 8, padding: 10 });
    assert.equal(appended, popoverEl, 'popover must be portaled out of backdrop-filter header to document.body');
    assert.equal(popoverEl.style.position, 'fixed');
    const leftVal = parseInt(popoverEl.style.left, 10);
    const topVal = parseInt(popoverEl.style.top, 10);
    const maxHVal = parseInt(popoverEl.style.maxHeight, 10);
    if (!Number.isNaN(leftVal)) {
      assert.ok(leftVal >= 10 && leftVal + 280 <= 350, `left=${leftVal} must stay clamped within 360px viewport`);
      assert.ok(topVal >= 10, `top=${topVal} must never flip off top of screen`);
      assert.ok(maxHVal >= 180 && topVal + maxHVal <= 630, `maxHeight=${maxHVal} must fit viewport`);
    }
  } finally {
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete globalThis.window;
    else globalThis.window = origWin;
  }
});

test('api.js switches cleanly between static mode and server mode without leaking auth/share', async () => {
  resetStaticProviderCache();
  clearLocalFolderSession();

  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  const origState = {
    isStaticMode: state.isStaticMode,
    isLocalFolderMode: state.isLocalFolderMode,
    staticManifest: state.staticManifest,
    capabilities: { ...state.capabilities },
    repos: state.repos
  };

  try {
    globalThis.document = {
      title: 'DocLens',
      body: { classList: { toggle() {} } },
      querySelector: (sel) => {
        if (sel === 'meta[name="doclens-mode"]') return { getAttribute: () => 'static' };
        return null;
      }
    };
    globalThis.fetch = createMockFetch({
      '/static-data/manifest.json': {
        mode: 'static',
        version: 'abc123',
        site_title: 'Test Handbook',
        single_book: true,
        capabilities: { auth: false, share: false, tts: false, server_user_state: false, local_folder: false }
      },
      '/static-data/repos.json': [{ ID: 'book', Name: 'Test Handbook', RoutePrefix: '/book' }],
      '/static-data/routes/book.json': { '/book/intro.md': 'docs/book/111.json' },
      '/static-data/docs/book/111.json': { path: '/book/intro.md', rel_path: 'intro.md', type: 'markdown', content: '# Hi' },
      '/static-data/search/book.json': [{ repo_id: 'book', repo_name: 'Test Handbook', path: 'intro.md', full_route: '/book/intro.md', title: 'Hi', text: 'Hi static' }]
    });

    const isStatic = await initRuntimeMode();
    assert.equal(isStatic, true);
    assert.equal(state.capabilities.auth, false);
    assert.equal(state.capabilities.share, false);
    assert.equal(state.capabilities.tts, false);

    const auth = await fetchAuthMe();
    assert.equal(auth.authenticated, true);
    assert.equal(auth.tts_enabled, false);

    const repos = await fetchReposList();
    state.repos = repos;
    assert.equal(repos[0].Name, 'Test Handbook');

    const doc = await fetchDocumentContent('/book/intro.md');
    assert.equal(doc.doc.content, '# Hi');
    assert.equal(await resolveOfflineContentUrl('/book/intro.md'), '/static-data/docs/book/111.json');

    const search = await searchDocuments({ q: 'static', repo: 'book', mode: 'content' });
    assert.equal(search.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    state.isStaticMode = origState.isStaticMode;
    state.isLocalFolderMode = origState.isLocalFolderMode;
    state.staticManifest = origState.staticManifest;
    state.capabilities = origState.capabilities;
    state.repos = origState.repos;
    resetStaticProviderCache();
    clearLocalFolderSession();
  }
});

test('multi-locale static book maps routes across zh-CN/en-US and switches matching chapter in place', async () => {
  resetStaticProviderCache();
  clearLocalFolderSession();

  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  const origState = {
    isStaticMode: state.isStaticMode,
    isLocalFolderMode: state.isLocalFolderMode,
    staticManifest: state.staticManifest,
    currentRepo: state.currentRepo,
    currentPath: state.currentPath,
    repos: state.repos
  };

  try {
    const manifest = {
      mode: 'static',
      single_book: true,
      default_locale: 'zh-CN',
      locales: {
        'zh-CN': { repo_id: 'book_zh_CN', route_prefix: '/zh', title: '中文展示书', subtitle: '中文副标题' },
        'en-US': { repo_id: 'book_en_US', route_prefix: '/en', title: 'English Showcase', subtitle: 'English subtitle' }
      }
    };
    assert.equal(resolveLocaleForRoute('/en/02-mermaid.md', manifest), 'en-US');
    assert.equal(resolveLocaleForRoute('/zh/00-overview', manifest), 'zh-CN');
    assert.equal(translateRouteToLocale('/zh/02-mermaid.md', 'en-US', manifest), '/en/02-mermaid.md');

    const brandEl = { textContent: '' };
    globalThis.document = {
      title: '',
      body: { classList: { toggle() {} } },
      querySelector: (sel) => (sel === '.brand-name' ? brandEl : null),
      getElementById: () => null
    };
    globalThis.fetch = createMockFetch({
      '/static-data/repos.json': [
        { ID: 'book_zh_CN', Name: '中文展示书', RoutePrefix: '/zh' },
        { ID: 'book_en_US', Name: 'English Showcase', RoutePrefix: '/en' }
      ],
      '/static-data/routes/book_en_US.json': {
        '/en/02-mermaid.md': 'docs/book_en_US/abc.json'
      }
    });

    state.isStaticMode = true;
    state.isLocalFolderMode = false;
    state.staticManifest = manifest;
    state.currentRepo = { ID: 'book_zh_CN', RoutePrefix: '/zh' };
    state.currentPath = '/zh/02-mermaid.md';

    let selectedRepo = '';
    let routedTo = '';
    const switched = await syncStaticBookLocale('en-US', {
      selectRepo: async (id) => { selectedRepo = id; },
      routeTo: async (p) => { routedTo = p; }
    });

    assert.equal(switched, true);
    assert.equal(brandEl.textContent, 'English Showcase');
    assert.equal(selectedRepo, 'book_en_US');
    assert.equal(routedTo, '/en/02-mermaid.md');
  } finally {
    globalThis.fetch = origFetch;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    state.isStaticMode = origState.isStaticMode;
    state.isLocalFolderMode = origState.isLocalFolderMode;
    state.staticManifest = origState.staticManifest;
    state.currentRepo = origState.currentRepo;
    state.currentPath = origState.currentPath;
    state.repos = origState.repos;
    resetStaticProviderCache();
    clearLocalFolderSession();
  }
});
