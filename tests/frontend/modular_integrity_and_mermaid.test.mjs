import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  analyzeMermaidTopology,
  autoHealMermaidSyntax,
  autoWrapLongMermaidLabels,
  detectBestFlowchartDirection,
  ensureVerticalStackForIsolatedNodes,
  getMermaidFlowchartInfo,
  isFlowchartVisuallyVertical,
  switchMermaidFlowchartDirection
} from '../../web/js/modules/mermaid-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('all frontend ES modules resolve every named import and load cleanly in Node', async () => {
  const modulesDir = path.join(repoRoot, 'web/js/modules');
  const moduleFiles = fs.readdirSync(modulesDir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => path.join(modulesDir, f));
  const allJsFiles = [path.join(repoRoot, 'web/js/app.js'), ...moduleFiles];

  const exportsByFile = new Map();
  for (const file of moduleFiles) {
    const mod = await import(pathToFileURL(file).href);
    assert.ok(mod && typeof mod === 'object', `module ${path.basename(file)} should import cleanly`);
    exportsByFile.set(path.resolve(file), new Set(Object.keys(mod)));
  }

  // 显式校验 vendored @floating-ui/dom 核心导出完整且无外链依赖
  const floatingUiPath = path.resolve(modulesDir, 'floating-ui.js');
  const floatingUiExps = exportsByFile.get(floatingUiPath);
  assert.ok(floatingUiExps, 'floating-ui.js must exist in web/js/modules');
  for (const sym of ['computePosition', 'flip', 'shift', 'offset', 'autoUpdate']) {
    assert.ok(floatingUiExps.has(sym), `floating-ui.js must export ${sym}`);
  }
  const floatingUiSrc = fs.readFileSync(floatingUiPath, 'utf8');
  assert.equal(/https?:\/\/|\beval\s*\(|new\s+Function\s*\(/.test(floatingUiSrc), false, 'floating-ui.js must be self-contained and CSP-safe');

  for (const file of allJsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      const names = m[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((p) => p.split(/\s+as\s+/)[0].trim());
      const target = path.resolve(path.dirname(file), m[2]);
      assert.ok(exportsByFile.has(target), `${path.relative(repoRoot, file)} imports missing target ${m[2]}`);
      const targetExps = exportsByFile.get(target);
      for (const name of names) {
        assert.ok(
          targetExps.has(name),
          `${path.relative(repoRoot, file)} imports '${name}' from '${m[2]}', but target does not export it`
        );
      }
    }
  }
});

test('service worker buildRangeResponse uses zero-copy blob.slice and handles RFC 9110 ranges', async () => {
  const swSrc = fs.readFileSync(path.join(repoRoot, 'web/sw.js'), 'utf8');
  const fnMatch = swSrc.match(/async function buildRangeResponse\([\s\S]*?\n\}/);
  assert.ok(fnMatch, 'buildRangeResponse should exist in web/sw.js');
  assert.equal(fnMatch[0].includes('arrayBuffer('), false, 'buildRangeResponse should avoid arrayBuffer() full-copy');
  assert.ok(fnMatch[0].includes('blob.slice('), 'buildRangeResponse should slice via Blob');

  const sandbox = { Response, Blob, Number, String, parseInt };
  vm.runInNewContext(`${fnMatch[0]}; this.buildRangeResponse = buildRangeResponse;`, sandbox);
  const { buildRangeResponse } = sandbox;

  const makeCached = () => new Response(new Blob(['0123456789'], { type: 'audio/mpeg' }), {
    headers: { 'Content-Type': 'audio/mpeg' }
  });

  const r1 = await buildRangeResponse(makeCached(), 'bytes=2-5');
  assert.equal(r1.status, 206);
  assert.equal(r1.headers.get('Content-Range'), 'bytes 2-5/10');
  assert.equal(r1.headers.get('Content-Length'), '4');
  assert.equal(await r1.text(), '2345');

  const r2 = await buildRangeResponse(makeCached(), 'bytes=7-');
  assert.equal(r2.status, 206);
  assert.equal(r2.headers.get('Content-Range'), 'bytes 7-9/10');
  assert.equal(await r2.text(), '789');

  const r3 = await buildRangeResponse(makeCached(), 'bytes=-3');
  assert.equal(r3.status, 206);
  assert.equal(r3.headers.get('Content-Range'), 'bytes 7-9/10');
  assert.equal(await r3.text(), '789');

  const r4 = await buildRangeResponse(makeCached(), 'bytes=20-30');
  assert.equal(r4.status, 416);
  assert.equal(r4.headers.get('Content-Range'), 'bytes */10');

  const r5 = await buildRangeResponse(makeCached(), 'bytes=-');
  assert.equal(r5.status, 416);
});

test('all modular CSS stylesheets in web/css are linked in web/index.html with zero orphans', () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  const linked = [...indexHtml.matchAll(/<link\s+rel="stylesheet"\s+href="(\/css\/[^"?]+)"/g)].map((m) => m[1]);
  assert.ok(linked.length >= 10, 'expected modular stylesheets to be linked');

  for (const href of linked) {
    const full = path.join(repoRoot, 'web', href.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(full), `linked stylesheet ${href} must exist on disk`);
  }

  const diskCss = fs.readdirSync(path.join(repoRoot, 'web/css'))
    .filter((f) => f.endsWith('.css') && !f.endsWith('.min.css'))
    .sort()
    .map((f) => `/css/${f}`);
  const linkedSet = new Set(linked);
  for (const cssHref of diskCss) {
    assert.ok(linkedSet.has(cssHref), `first-party stylesheet ${cssHref} must be linked in web/index.html`);
  }
});

test('mermaid-engine autoHealMermaidSyntax heals colons, subgraphs, fences, and missing end', () => {
  const broken = [
    '```mermaid',
    'subgraph: 核心链路 (A/B)',
    '  A[服务: 网关 (8080)] ——>|超时: 3s| B[存储]',
    '```'
  ].join('\n');

  const healed = autoHealMermaidSyntax(broken);
  assert.ok(healed.startsWith('flowchart TD\n'), 'should prepend missing flowchart header');
  assert.ok(healed.includes('subgraph "核心链路 (A/B)"'), 'should quote subgraph title and strip leading colon');
  assert.ok(healed.includes('A["服务: 网关 (8080)"]'), 'should quote node labels with special chars');
  assert.ok(healed.includes('-->|"超时: 3s"|'), 'should normalize arrow and quote pipe edge label');
  assert.ok(healed.trim().endsWith('\nend'), 'should close unclosed subgraph with end');
});

test('mermaid-engine topology analyzer, orientation selector, and soft-wrap work deterministically', () => {
  const fanOut = 'flowchart TD\nA --> B\nA --> C\nA --> D\nA --> E';
  const topo = analyzeMermaidTopology(fanOut);
  assert.equal(topo.isBranching, true);
  assert.equal(topo.maxOut, 4);
  assert.equal(detectBestFlowchartDirection(fanOut, false), 'LR');
  assert.equal(detectBestFlowchartDirection(fanOut, true), 'LR');
  assert.equal(isFlowchartVisuallyVertical(fanOut, 'LR'), true);
  assert.equal(getMermaidFlowchartInfo(fanOut).isTD, true);
  assert.ok(switchMermaidFlowchartDirection(fanOut, 'LR').startsWith('flowchart LR'));

  const isolated = 'flowchart TD\nA[Card 1]\nB[Card 2]';
  const stacked = ensureVerticalStackForIsolatedNodes(isolated);
  assert.ok(stacked.includes('A --- B'), 'should add invisible chain for isolated nodes');

  const longNode = 'flowchart TD\nA["架构核心说明：这是一段非常长的中文说明文本需要自动折行避免撑爆屏幕"]';
  const wrapped = autoWrapLongMermaidLabels(longNode);
  assert.ok(wrapped.includes('<br/>'), 'should soft-wrap long node label');
});

test('tree loadTree and search triggerModalSearch abort stale requests and prevent out-of-order overwrites', async () => {
  const { el, state } = await import('../../web/js/modules/state.js');
  const { loadTree } = await import('../../web/js/modules/tree.js');
  const { triggerModalSearch } = await import('../../web/js/modules/search.js');

  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  const origWindow = globalThis.window;

  try {
    globalThis.window = { t: (k) => k };
    globalThis.document = {
      createDocumentFragment: () => ({ appendChild: () => {} }),
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {}, appendChild() {}, addEventListener() {} }),
      querySelectorAll: () => [],
      getElementById: () => null
    };

    // 1. 测试 triggerModalSearch 乱序响应防覆写与 AbortController 中止旧请求
    const searchCalls = [];
    const resolvers = [];
    globalThis.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
      const rec = { url, signal: opts.signal, aborted: false };
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          rec.aborted = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }
      searchCalls.push(rec);
      resolvers.push(resolve);
    });

    el.modalSearchInput = { value: 'slow-query' };
    el.modalSearchScope = { value: 'all' };
    el.modalSearchResults = { innerHTML: '', querySelectorAll: () => [] };
    el.modalSearchCount = { style: {}, textContent: '' };
    state.searchModalMode = 'content';
    state.currentRepo = { ID: 'r1', Name: 'R1' };

    const p1 = triggerModalSearch(true);
    el.modalSearchInput.value = 'fast-query';
    const p2 = triggerModalSearch(true);

    assert.equal(searchCalls.length, 2);
    assert.equal(searchCalls[0].aborted, true, 'first slow search request must be aborted when newer query fires');

    resolvers[1]({
      ok: true,
      json: async () => ([{ title: 'FastMatch', path: 'fast.md', full_route: '/r1/fast.md', ext: '.md' }])
    });
    await Promise.allSettled([p1, p2]);
    assert.equal(state.searchModalResults.length, 1);
    assert.equal(state.searchModalResults[0].title, 'FastMatch');

    // 2. 测试 loadTree 跨仓快切中止旧仓库请求并防止旧响应覆写 state.treeData
    const treeCalls = [];
    const treeResolvers = [];
    globalThis.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
      const rec = { url, aborted: false };
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          rec.aborted = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }
      treeCalls.push(rec);
      treeResolvers.push(resolve);
    });

    el.fileTree = { innerHTML: '', appendChild: () => {} };
    el.searchInput = { value: '' };
    state.repoTreeCache = new Map();
    state.inFlightTrees = new Map();
    state.currentDoc = { path: '/r2/doc.md' };
    state.treeData = null;

    state.currentRepo = { ID: 'repoA', Name: 'Repo A', RoutePrefix: '/a' };
    const t1 = loadTree('repoA');
    state.currentRepo = { ID: 'repoB', Name: 'Repo B', RoutePrefix: '/b' };
    const t2 = loadTree('repoB');

    assert.equal(treeCalls.length, 2);
    assert.equal(treeCalls[0].aborted, true, 'switching repo must abort previous repo tree fetch');

    treeResolvers[1]({
      ok: true,
      status: 200,
      json: async () => ({ name: 'Repo B', path: '', is_dir: true, children: [] })
    });
    await Promise.allSettled([t1, t2]);
    assert.equal(state.treeData?.name, 'Repo B', 'state.treeData must reflect latest active repo');
  } finally {
    globalThis.fetch = origFetch;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
  }
});

test('reader.js revalidates memory docCache with If-None-Match and removes dead size>50 block', () => {
  const readerSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/reader.js'), 'utf8');
  assert.equal(readerSrc.includes('state.docCache.size > 50'), false, 'dead docCache.size > 50 block must be removed');
  assert.ok(readerSrc.includes('If-None-Match'), 'reader.js should revalidate cached docs conditionally with If-None-Match');
  assert.ok(readerSrc.includes("cache = 'no-cache'") || readerSrc.includes("cache: 'no-cache'"), 'reader.js SWR revalidation should bypass browser max-age with cache: no-cache');
  assert.ok(readerSrc.includes('preserveScroll'), 'SWR update should preserve scroll position on background refresh');
});

test('prefetch.js enforces directory budgets, metadata ETag diffing, Save-Data, and P0 abort', async () => {
  const {
    buildDirectoryPrefetchPlan,
    cancelBackgroundPrefetch,
    findParentDirNode,
    scheduleDirectoryPrefetch,
    shouldSkipBackgroundPrefetch
  } = await import('../../web/js/modules/prefetch.js');
  const { putMemoryDocCache } = await import('../../web/js/modules/reader.js');
  const { state } = await import('../../web/js/modules/state.js');

  const now = 1_700_000_000_000;
  const dirNode = {
    name: 'chapter',
    path: 'chapter',
    is_dir: true,
    children: [
      { name: 'nested', path: 'chapter/nested', is_dir: true, children: [] },
      { name: 'current.md', path: 'chapter/current.md', is_dir: false, size: 1024, mod_time: 100 },
      { name: 'fresh.md', path: 'chapter/fresh.md', is_dir: false, size: 1024, mod_time: 100 },
      { name: 'stale.md', path: 'chapter/stale.md', is_dir: false, size: 2048, mod_time: 200 },
      { name: 'huge.md', path: 'chapter/huge.md', is_dir: false, size: 300 * 1024, mod_time: 100 },
      { name: 'new.md', path: 'chapter/new.md', is_dir: false, size: 4096, mod_time: 150 }
    ]
  };

  const mockEntries = new Map([
    ['/docs/chapter/fresh.md', { doc: { mod_time: 100, size: 1024 }, meta: { etag: '"e1"', ts: now - 5000 } }],
    ['/docs/chapter/stale.md', { doc: { mod_time: 100, size: 2048 }, meta: { etag: '"e2"', ts: now - 5000 } }]
  ]);

  const plan = buildDirectoryPrefetchPlan(dirNode, '/docs', {
    excludeRoute: '/docs/chapter/current.md',
    getEntry: (route) => mockEntries.get(route) || null,
    now
  });

  // 应排除子目录、当前文档、超大文档、元数据未变且刚校验过的 fresh.md；
  // stale.md 带 ETag 走增量比对，new.md 直接拉取
  assert.deepEqual(plan, [
    { path: '/docs/chapter/stale.md', etag: '"e2"' },
    { path: '/docs/chapter/new.md' }
  ]);

  // 父目录查找
  const rootTree = { name: 'Root', path: '', is_dir: true, children: [dirNode] };
  assert.equal(findParentDirNode(rootTree, 'chapter/new.md'), dirNode);
  assert.equal(findParentDirNode(rootTree, 'README.md'), rootTree);

  // Save-Data / 2g 自动关闭预取
  state.isShareMode = false;
  assert.equal(shouldSkipBackgroundPrefetch({ navigator: { onLine: true, connection: { saveData: true } } }), true);
  assert.equal(shouldSkipBackgroundPrefetch({ navigator: { onLine: true, connection: { effectiveType: '2g' } } }), true);
  assert.equal(shouldSkipBackgroundPrefetch({ navigator: { onLine: true, connection: { saveData: false, effectiveType: '4g' } } }), false);

  // P0 抢占：点击文章触发 cancelBackgroundPrefetch 立即 abort 在途批量请求
  const origFetch = globalThis.fetch;
  let aborted = false;
  const origAuth = state.authenticated;
  try {
    state.authenticated = true;
    state.docCache = new Map();
    state.docAbortController = null;
    globalThis.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
      assert.equal(url, '/api/content/batch');
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          aborted = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }
    });
    scheduleDirectoryPrefetch(dirNode, '/docs', { delayMs: 0, excludeRoute: '/docs/chapter/current.md' });
    await new Promise(r => setTimeout(r, 80));
    cancelBackgroundPrefetch();
    assert.equal(aborted, true, 'P0 cancelBackgroundPrefetch must immediately abort in-flight batch fetch');

    // 验证内存双限额 LRU 字节驱逐（写入超 12MB 时自动淘汰最旧文档）
    state.docCache = new Map();
    const bigText = 'x'.repeat(2 * 1024 * 1024); // UTF-16 ~4MB per doc
    putMemoryDocCache('/docs/a.md', { content: bigText, size: bigText.length }, '"a"');
    putMemoryDocCache('/docs/b.md', { content: bigText, size: bigText.length }, '"b"');
    putMemoryDocCache('/docs/c.md', { content: bigText, size: bigText.length }, '"c"');
    putMemoryDocCache('/docs/d.md', { content: bigText, size: bigText.length }, '"d"');
    assert.equal(state.docCache.has('/docs/a.md'), false, 'oldest doc must be evicted when exceeding 12MB byte cap');
    assert.equal(state.docCache.has('/docs/d.md'), true, 'newest doc must stay cached');
  } finally {
    state.authenticated = origAuth;
    globalThis.fetch = origFetch;
  }
});
