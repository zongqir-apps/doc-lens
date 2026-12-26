import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractMarkdownRawImageUrls } from '../../web/js/modules/pwa-offline.js';
import { canUseNativeShare, resolveLastReadRoute, shareViaSystem } from '../../web/js/modules/pwa.js';
import { buildContextMenuItems, isEditableTarget, resolveContextTarget } from '../../web/js/modules/pwa-context-menu.js';
import { state } from '../../web/js/modules/state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('extractMarkdownRawImageUrls extracts relative, root, /raw and HTML images while skipping code fences & externals', () => {
  const md = [
    '# Report',
    '![arch](./images/arch.png "Diagram")',
    '![nested](assets/sub/chart.webp)',
    '![parent](../shared/logo.svg)',
    '![repoRoot](/cover/banner.jpg)',
    '![alreadyRaw](/raw/docs/fixed/pic.avif?v=1#top)',
    '![external](https://example.com/remote.png)',
    '![dataUri](data:image/png;base64,AAA)',
    '![notImage](./spec.pdf)',
    '<img src="inline/photo.jpeg" alt="photo">',
    '```markdown',
    '![insideFence](./ignored.png)',
    '<img src="ignored2.jpg">',
    '```',
    '![dup](./images/arch.png)'
  ].join('\n');

  const urls = extractMarkdownRawImageUrls(md, '/career/2026/guide.md', '/career');
  assert.deepEqual(urls, [
    '/raw/career/2026/images/arch.png',
    '/raw/career/2026/assets/sub/chart.webp',
    '/raw/career/shared/logo.svg',
    '/raw/career/cover/banner.jpg',
    '/raw/docs/fixed/pic.avif',
    '/raw/career/2026/inline/photo.jpeg'
  ]);
});

test('service worker caches /raw/ images with size limit, 3-bucket prune and 401 eviction', () => {
  const swSrc = fs.readFileSync(path.join(repoRoot, 'web/sw.js'), 'utf8');
  assert.ok(swSrc.includes('function isOfflineRawAssetPath('), 'sw.js must classify /raw/ image paths');
  assert.ok(swSrc.includes('MAX_SINGLE_OFFLINE_ASSET_BYTES'), 'sw.js must cap single offline asset size');
  assert.ok(swSrc.includes('MAX_OFFLINE_ASSET_ENTRIES'), 'sw.js must bound offline image entries independently');
  assert.ok(swSrc.includes('async function handleOfflineRawAsset('), 'sw.js must serve cached /raw/ images offline');
  assert.ok(swSrc.includes('isOfflineRawAssetPath(url.pathname)'), 'sw.js fetch handler must route /raw/ images');
  assert.ok(swSrc.includes('assetCount') && swSrc.includes('assetBytes'), 'LIST_OFFLINE_CACHE must report image asset stats');
});

test('manifest.webmanifest includes resume shortcut and resolveLastReadRoute picks latest doc or repo fallback', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'web/manifest.webmanifest'), 'utf8'));
  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 4, 'manifest should declare 4 shortcuts');
  assert.equal(manifest.shortcuts[0].url, '/?action=resume', 'first shortcut should resume last read document');

  const makeStorage = (obj) => ({ getItem: (k) => (k in obj ? obj[k] : null) });
  const recentStorage = makeStorage({
    doc_lens_recent_reads: JSON.stringify([
      { path: '/os/older.md', timestamp: 1000 },
      { path: '/os/newest.md', timestamp: 5000 },
      { path: '/', timestamp: 9000 }
    ])
  });
  assert.equal(resolveLastReadRoute(recentStorage), '/os/newest.md');

  const fallbackStorage = makeStorage({
    doc_lens_last_repo: 'career',
    doc_lens_last_active_career: '/career/plan.md'
  });
  assert.equal(resolveLastReadRoute(fallbackStorage), '/career/plan.md');
  assert.equal(resolveLastReadRoute(makeStorage({})), '');
});

test('shareViaSystem handles unsupported environment, success, and AbortError silently', async () => {
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    assert.equal(canUseNativeShare(), false);
    const unsup = await shareViaSystem({ title: 'T', url: 'https://example.com' });
    assert.equal(unsup.unsupported, true);

    let sharedPayload = null;
    Object.defineProperty(globalThis, 'navigator', {
      value: { share: async (p) => { sharedPayload = p; } },
      configurable: true
    });
    assert.equal(canUseNativeShare(), true);
    const ok = await shareViaSystem({ title: 'Doc', url: 'https://example.com/a' });
    assert.equal(ok.ok, true);
    assert.deepEqual(sharedPayload, { title: 'Doc', url: 'https://example.com/a' });

    Object.defineProperty(globalThis, 'navigator', {
      value: {
        share: async () => {
          const e = new Error('cancelled');
          e.name = 'AbortError';
          throw e;
        }
      },
      configurable: true
    });
    const cancelled = await shareViaSystem({ title: 'Doc', url: 'https://example.com/a' });
    assert.equal(cancelled.cancelled, true);
  } finally {
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    else delete globalThis.navigator;
  }
});

test('resolveContextTarget and buildContextMenuItems enforce target dispatch, mobile plain-text guard, and capability gating', () => {
  const origRepos = state.repos;
  const origRepo = state.currentRepo;
  try {
    state.repos = [{ ID: 'career', Name: '职业发展', RoutePrefix: '/career' }];
    state.currentRepo = state.repos[0];

    const makeEl = (matchesMap = {}, extra = {}) => ({
      nodeType: 1,
      dataset: extra.dataset || {},
      classList: { contains: (c) => (extra.classes || []).includes(c) },
      textContent: extra.textContent || '',
      getAttribute: (k) => (extra.attrs || {})[k] || '',
      querySelector: () => null,
      closest(sel) {
        for (const [k, v] of Object.entries(matchesMap)) {
          if (sel.includes(k)) return v;
        }
        return null;
      }
    });

    // 1. Editable guard
    const inputEl = makeEl({ input: {} });
    assert.equal(isEditableTarget(inputEl), true);

    // 2. Plain paragraph on mobile MUST return null (never pop up menu on body text!)
    const plainParagraph = makeEl({ '.content-area': {} });
    assert.equal(resolveContextTarget(plainParagraph, '', { isMobile: true, hasCurrentDoc: true }), null);
    assert.equal(resolveContextTarget(plainParagraph, '', { isMobile: false, hasCurrentDoc: true }).kind, 'article');

    // 3. Selection menu puts plain copy first
    const mdNode = makeEl({ '.markdown-body': {} });
    const selTarget = resolveContextTarget(mdNode, 'hello world', { isMobile: false });
    assert.equal(selTarget.kind, 'selection');
    const selItems = buildContextMenuItems(selTarget, { isShareMode: false, isMobile: false });
    assert.equal(selItems[0].id, 'copy-selection');
    assert.ok(selItems.some((i) => i.id === 'copy-quote'));
    assert.ok(selItems.some((i) => i.id === 'copy-selection-ai'));

    // 4. Tree file item: desktop includes open-new-window; mobile hides it & includes native-share when supported
    const fileNode = makeEl({}, {
      dataset: { path: 'guide.md', fullRoute: '/career/guide.md', repoId: 'career', name: 'guide.md' },
      classes: ['tree-file-row']
    });
    fileNode.closest = (sel) => (sel.includes('.tree-file-row') ? fileNode : null);
    const fileTarget = resolveContextTarget(fileNode, '', { isMobile: false });
    assert.equal(fileTarget.kind, 'file');
    assert.equal(fileTarget.rel_path, 'guide.md');

    const deskFileItems = buildContextMenuItems(fileTarget, {
      isShareMode: false, isLocalFolder: false, isStaticMode: false, isMobile: false,
      share: true, tts: true, hasSW: true, canNativeShare: false
    });
    assert.equal(deskFileItems[0].id, 'open-new-window');
    assert.ok(deskFileItems.some((i) => i.id === 'queue-file-audio'));
    assert.ok(deskFileItems.some((i) => i.id === 'cache-file-offline'));

    const mobileShareItems = buildContextMenuItems(fileTarget, {
      isShareMode: true, isLocalFolder: false, isStaticMode: false, isMobile: true,
      share: true, tts: false, hasSW: true, canNativeShare: true
    });
    assert.equal(mobileShareItems.some((i) => i.id === 'open-new-window'), false);
    assert.equal(mobileShareItems.some((i) => i.id === 'share-file'), false);
    assert.equal(mobileShareItems.some((i) => i.id === 'cache-file-offline'), false);
    assert.equal(mobileShareItems.some((i) => i.id === 'copy-file-ai'), false);
    assert.equal(mobileShareItems.some((i) => i.id === 'native-share-file'), true);
  } finally {
    state.repos = origRepos;
    state.currentRepo = origRepo;
  }
});

test('PWA v3 structural guards: Shift escape hatch, mobile selection dock, FAB toolbox & i18n parity', () => {
  const ctxUiSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/pwa-context-ui.js'), 'utf8');
  assert.ok(ctxUiSrc.includes('if (e.shiftKey)'), 'desktop contextmenu must allow Shift + Right-click escape hatch');
  assert.ok(ctxUiSrc.includes('registerFabLongPressHandler'), 'FAB long-press must open quick tools sheet');
  assert.ok(ctxUiSrc.includes('registerFabOpenTocHandler'), 'FAB click must refresh TOC quick bar for discoverability');
  assert.equal(ctxUiSrc.includes("'.mermaid-wrapper'"), false, 'mobile long-press must not hijack .mermaid-wrapper which already has inline toolbar and tap-to-zoom');
  assert.ok(ctxUiSrc.includes('.mermaid-toolbar') && ctxUiSrc.includes('.mermaid-tool-btn'), 'mobile long-press must exclude mermaid toolbar controls');

  const ctxActionsSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/pwa-context-actions.js'), 'utf8');
  assert.ok(ctxActionsSrc.includes("querySelector('.mermaid-viewport svg')"), 'pwa-context-actions.js must query .mermaid-viewport svg rather than toolbar icon svg');
  assert.equal(ctxActionsSrc.includes("target.el?.querySelector('svg')"), false, 'pwa-context-actions.js must not select bare svg inside .mermaid-wrapper');

  const selSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/pwa-selection.js'), 'utf8');
  assert.ok(selSrc.includes('is-mobile-dock'), 'pwa-selection.js must switch to bottom dock on mobile touch devices');

  const mobileSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/pwa-mobile.js'), 'utf8');
  assert.ok(mobileSrc.includes('mobileActionSheet') && mobileSrc.includes('mobileQuickToolsSheet'), 'pwa-mobile.js must bind swipe-down gestures for new sheets');

  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  for (const id of ['docContextMenu', 'mobileActionSheet', 'mobileQuickToolsSheet', 'mobileTocQuickBar', 'shareNativeBtn', 'selCopyPlainBtn', 'selDismissBtn']) {
    assert.ok(indexHtml.includes(`id="${id}"`), `web/index.html must contain #${id}`);
  }

  const zhSrc = fs.readFileSync(path.join(repoRoot, 'web/js/i18n-zh.js'), 'utf8');
  const enSrc = fs.readFileSync(path.join(repoRoot, 'web/js/i18n-en.js'), 'utf8');
  for (const key of ['ctxShiftNativeHint', 'ctxCopyPlain', 'ctxNativeShare', 'quickToolsTitle', 'resumeNoneToast', 'docCachedWithImagesToast', 'shareTargetDialogTitle']) {
    assert.ok(zhSrc.includes(`${key}:`), `i18n-zh.js missing pwa.${key}`);
    assert.ok(enSrc.includes(`${key}:`), `i18n-en.js missing pwa.${key}`);
  }
});

test('Mobile PWA startup performance budget: lean static ESM graph, lazy vendors, delta SW & head early-flight', () => {
  // 1. Traverse static ES module graph from web/js/app.js
  const visited = new Set();
  const queue = [path.join(repoRoot, 'web/js/app.js')];
  const importRe = /^\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const src = fs.readFileSync(cur, 'utf8');
    let m;
    while ((m = importRe.exec(src)) !== null) {
      const resolved = path.resolve(path.dirname(cur), m[1]);
      if (!visited.has(resolved)) queue.push(resolved);
    }
  }
  const relVisited = new Set([...visited].map((p) => path.relative(repoRoot, p)));
  assert.ok(relVisited.size <= 30, `static startup ESM graph regressed to ${relVisited.size} modules (cap <= 30)`);

  const mustBeLazy = [
    'web/js/modules/mermaid.js',
    'web/js/modules/mermaid-engine.js',
    'web/js/modules/mermaid-lightbox.js',
    'web/js/modules/mindmap.js',
    'web/js/modules/excerpts-ui.js',
    'web/js/modules/excerpts-store.js',
    'web/js/modules/excerpts-hub.js',
    'web/js/modules/share-reader.js',
    'web/js/modules/share-admin.js',
    'web/js/modules/share-hub.js',
    'web/js/modules/audio.js',
    'web/js/modules/listen-queue.js',
    'web/js/modules/pwa-offline.js',
    'web/js/modules/local-dir-provider.js',
    'web/js/modules/static-provider.js',
    'web/js/modules/dashboard.js',
    'web/js/modules/search.js',
    'web/js/modules/floating-ui.js'
  ];
  for (const mod of mustBeLazy) {
    assert.equal(relVisited.has(mod), false, `lazy feature module ${mod} leaked into static startup ESM graph`);
  }

  // 2. index.html must not eagerly block on lazy vendor scripts
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  for (const vendor of ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'purify.min.js', 'panzoom.min.js', 'prism.min.js']) {
    assert.equal(indexHtml.includes(`src="/js/${vendor}"`), false, `index.html must not eagerly load /js/${vendor}`);
  }

  // 3. theme-boot.js fires early-flight auth/content/md deps in <head> with rejection guards
  const bootSrc = fs.readFileSync(path.join(repoRoot, 'web/js/theme-boot.js'), 'utf8');
  assert.ok(bootSrc.includes('__DOCLENS_AUTH_BOOT__') && bootSrc.includes('__DOCLENS_CONTENT_BOOT__'), 'theme-boot.js must fire early-flight auth and content promises');
  assert.ok(bootSrc.includes('__DOCLENS_MD_DEPS_PROMISE__'), 'theme-boot.js must pre-warm markdown deps on article/share routes');
  assert.ok(bootSrc.includes('authP.catch(') && bootSrc.includes('contentP.catch('), 'theme-boot.js must attach catch guards to prevent unhandled rejections');

  // 4. sw.js performs delta carry-over across doclens-shell-* caches with bounded concurrency
  const swSrc = fs.readFileSync(path.join(repoRoot, 'web/sw.js'), 'utf8');
  assert.ok(swSrc.includes('const CONCURRENCY =') && swSrc.includes("k.startsWith('doclens-shell-')"), 'sw.js must carry over unchanged ?v= assets and cap precache concurrency');
});
