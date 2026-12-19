import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { splitSearchTerms } from '../../web/js/modules/search.js';
import { slugifyHeading } from '../../web/js/modules/toc.js';
import {
  mergeFavoritesLists,
  mergeRecentReadsLists,
  mergeScrollPositionMaps
} from '../../web/js/modules/user-state.js';
import {
  estimateReadingStats,
  getStoredThemeMode,
  resolveEffectiveTheme
} from '../../web/js/modules/utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('slugifyHeading generates deterministic CJK/Latin anchors with duplicate suffixes', () => {
  const used = new Map();
  assert.equal(slugifyHeading('1. 系统架构设计 (Overview)', used), '1-系统架构设计-overview');
  assert.equal(slugifyHeading('API & Auth: v2', used), 'api-auth-v2');
  assert.equal(slugifyHeading('总结', used), '总结');
  assert.equal(slugifyHeading('总结', used), '总结-2');
  assert.equal(slugifyHeading('总结', used), '总结-3');
  assert.equal(slugifyHeading('   !!!   ', used), 'section');
});

test('estimateReadingStats strips frontmatter and code fences and counts CJK + Latin units', () => {
  const md = [
    '---',
    'title: 测试',
    'tags: [go, web]',
    '---',
    '# 架构分析',
    '这是一段用于测试阅读时长估算的中文正文。',
    '```go',
    'func main() { fmt.Println("should not be counted as prose") }',
    '```',
    'Additional English prose words here.'
  ].join('\n');

  const stats = estimateReadingStats(md);
  assert.ok(stats.chars >= 20 && stats.chars < 60, `unexpected char count: ${stats.chars}`);
  assert.equal(stats.minutes, 1);

  const longMd = '中文测试内容'.repeat(120); // 720 CJK chars -> ~2 min
  assert.equal(estimateReadingStats(longMd).minutes, 2);
});

test('theme mode supports system/light/dark with legacy fallback', () => {
  const origLS = globalThis.localStorage;
  const origWin = globalThis.window;
  const store = new Map();
  try {
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    };
    globalThis.window = {
      matchMedia: () => ({ matches: true })
    };

    assert.equal(getStoredThemeMode(), 'system');
    assert.equal(resolveEffectiveTheme('system'), 'dark');
    assert.equal(resolveEffectiveTheme('light'), 'light');

    store.set('doc_lens_theme', 'light');
    assert.equal(getStoredThemeMode(), 'light');

    store.set('doc_lens_theme_mode', 'dark');
    assert.equal(getStoredThemeMode(), 'dark');
  } finally {
    if (origLS === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = origLS;
    if (origWin === undefined) delete globalThis.window;
    else globalThis.window = origWin;
  }
});

test('splitSearchTerms splits multi-term queries, dedupes case-insensitively, and orders longest-first', () => {
  assert.deepEqual(splitSearchTerms('  docker   Compose DOCKER  net '), ['Compose', 'docker', 'net']);
  assert.deepEqual(splitSearchTerms(''), []);
});

test('user-state merge helpers resolve favorites, recent reads, and scroll maps by latest timestamp', () => {
  const favs = mergeFavoritesLists(
    [{ type: 'file', repoId: 'r1', path: '/r1/a.md', name: 'a.md', timestamp: 200 }],
    [
      { type: 'file', repoId: 'r1', path: '/r1/a.md', name: 'old', timestamp: 100 },
      { type: 'dir', repoId: 'r1', path: 'docs', name: 'docs', timestamp: 300 }
    ]
  );
  assert.equal(favs.length, 2);
  assert.equal(favs[0].type, 'dir');
  assert.equal(favs[1].name, 'a.md');

  const recent = mergeRecentReadsLists(
    [{ path: '/r1/a.md', name: 'a.md', timestamp: 500 }],
    [{ path: '/r1/a.md', name: 'a.md', timestamp: 200 }, { path: '/r1/b.md', name: 'b.md', timestamp: 400 }]
  );
  assert.deepEqual(recent.map((x) => x.path), ['/r1/a.md', '/r1/b.md']);
  assert.equal(recent[0].timestamp, 500);

  const scrolls = mergeScrollPositionMaps(
    { '/r1/a.md': { top: 640, ratio: 0.42, updatedAt: 900 } },
    { '/r1/a.md': { top: 200, ratio: 0.12, updatedAt: 500 }, '/r1/b.md': { top: 300, ratio: 0.25, updatedAt: 800 } }
  );
  assert.equal(scrolls['/r1/a.md'].top, 640);
  assert.equal(scrolls['/r1/b.md'].top, 300);
});

test('CSS integrity: no unscoped mermaid-viewport collision, zero undefined tokens, and 800-line cap respected', () => {
  const modalCss = fs.readFileSync(path.join(repoRoot, 'web/css/05a-toc-modals.css'), 'utf8');
  assert.equal(/^\.mermaid-viewport\s*\{/m.test(modalCss), false, '05a-toc-modals.css must scope .mermaid-viewport under #mermaidModal');
  assert.ok(modalCss.includes('#mermaidModal .mermaid-viewport'), '05a-toc-modals.css should scope lightbox viewport');

  const cssDir = path.join(repoRoot, 'web/css');
  const cssFiles = fs.readdirSync(cssDir)
    .filter((f) => f.endsWith('.css') && !f.endsWith('.min.css'))
    .map((f) => path.join(cssDir, f));

  const definedVars = new Set();
  const usedNoFallback = new Set();
  for (const file of cssFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const lines = src.split('\n').length;
    assert.ok(lines <= 800, `${path.basename(file)} exceeds 800 lines (${lines})`);
    for (const m of src.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) definedVars.add(m[1]);
    for (const m of src.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) usedNoFallback.add(m[1]);
  }
  const missingVars = [...usedNoFallback].filter((v) => !definedVars.has(v));
  assert.deepEqual(missingVars, [], `undefined CSS custom properties without fallback: ${missingVars.join(', ')}`);

  const modulesDir = path.join(repoRoot, 'web/js/modules');
  for (const f of fs.readdirSync(modulesDir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(modulesDir, f), 'utf8');
    const lines = src.split('\n').length;
    assert.ok(lines <= 800, `${f} exceeds 800 lines (${lines})`);
  }
});

test('UI icon consistency: zero stray decorative emojis in HTML, i18n, and first-party JS modules', () => {
  const emojiRe = /[\u{1F300}-\u{1FAFF}]/u;
  const targets = [
    path.join(repoRoot, 'web/index.html'),
    path.join(repoRoot, 'web/js/i18n.js'),
    path.join(repoRoot, 'web/js/app.js'),
    ...fs.readdirSync(path.join(repoRoot, 'web/js/modules'))
      .filter((f) => f.endsWith('.js') && !['floating-ui.js', 'markdown-it-github-alerts.js'].includes(f))
      .map((f) => path.join(repoRoot, 'web/js/modules', f))
  ];
  const violations = [];
  for (const file of targets) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (emojiRe.test(line)) {
        violations.push(`${path.relative(repoRoot, file)}:${idx + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(violations, [], `found stray decorative emojis:\n${violations.join('\n')}`);
});

test('official vendored Lucide integration: CSP-safe bundle, 100% valid Lucide icons, zero raw <svg> or <dl-icon>', async () => {
  const require = createRequire(import.meta.url);
  const lucide = require('../../web/js/lucide.min.js');
  const lucideSrc = fs.readFileSync(path.join(repoRoot, 'web/js/lucide.min.js'), 'utf8');
  assert.equal(/\beval\s*\(/.test(lucideSrc), false, 'lucide.min.js must not call eval()');
  assert.equal(/\bnew\s+Function\s*\(/.test(lucideSrc), false, 'lucide.min.js must not call new Function()');
  assert.ok(Object.keys(lucide.icons).length > 1000, 'vendored lucide bundle should expose full icons registry');

  const { ICON_PRESETS, SVG_ICONS, icon, toLucidePascalName } = await import('../../web/js/modules/icons.js');

  for (const [key, [lucideName]] of Object.entries(ICON_PRESETS)) {
    const pascal = toLucidePascalName(lucideName);
    assert.ok(lucide.icons[pascal], `ICON_PRESETS.${key} -> '${lucideName}' (${pascal}) not found in lucide.icons`);
    const markup = SVG_ICONS[key];
    assert.ok(markup.includes(`data-lucide="${lucideName}"`), `SVG_ICONS.${key} missing data-lucide="${lucideName}"`);
    assert.ok(/\bwidth="\d+(\.\d+)?"/.test(markup), `SVG_ICONS.${key} missing explicit width`);
    assert.ok(/\bheight="\d+(\.\d+)?"/.test(markup), `SVG_ICONS.${key} missing explicit height`);
  }

  // XSS sanitization check in fallback and browser paths
  const safeColored = icon('check', { color: '"><script>alert(1)</script>' });
  assert.equal(safeColored.includes('<script>'), false);

  // Exercise real lucide.createElement() with a lightweight SVG DOM shim
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  try {
    const makeEl = (tag) => {
      const attrs = new Map();
      const children = [];
      return {
        tagName: tag,
        setAttribute: (k, v) => attrs.set(k, String(v)),
        appendChild: (c) => children.push(c),
        get outerHTML() {
          const a = [...attrs.entries()].map(([k, v]) => `${k}="${v}"`).join(' ');
          const inner = children.map((c) => c.outerHTML).join('');
          return `<${tag}${a ? ' ' + a : ''}>${inner}</${tag}>`;
        }
      };
    };
    globalThis.window = { lucide };
    globalThis.document = { createElementNS: (_, tag) => makeEl(tag) };

    const rendered = icon('folder-open', { size: 16, strokeWidth: 2.2 });
    assert.ok(rendered.startsWith('<svg '), 'browser icon() must render official <svg> via lucide.createElement');
    assert.ok(rendered.includes('class="lucide lucide-folder-open"'), 'rendered SVG must carry lucide classes');
    assert.ok(rendered.includes('width="16"') && rendered.includes('height="16"'), 'rendered SVG must keep explicit width/height');
    assert.ok(rendered.includes('<path '), 'rendered SVG must include official Lucide path nodes');

    const solidPlay = icon('play', { size: 15, solid: true });
    assert.ok(solidPlay.includes('fill="currentColor"') && solidPlay.includes('stroke="none"'), 'solid option must set fill without stroke');
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }

  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  const lucidePos = indexHtml.indexOf('<script data-cfasync="false" defer src="/js/lucide.min.js"></script>');
  const appPos = indexHtml.indexOf('<script data-cfasync="false" type="module" src="/js/app.js"></script>');
  assert.ok(lucidePos > 0 && lucidePos < appPos, 'index.html must defer-load /js/lucide.min.js before app.js with data-cfasync="false"');

  const firstPartyTargets = [
    path.join(repoRoot, 'web/index.html'),
    path.join(repoRoot, 'web/js/app.js'),
    ...fs.readdirSync(path.join(repoRoot, 'web/js/modules'))
      .filter((f) => f.endsWith('.js') && !['floating-ui.js', 'markdown-it-github-alerts.js'].includes(f))
      .map((f) => path.join(repoRoot, 'web/js/modules', f))
  ];
  const rawSvgs = [];
  const unknownIcons = [];
  const strayDlIcons = [];
  let htmlLucideCount = 0;

  for (const file of firstPartyTargets) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(repoRoot, file);
    if (src.includes('dl-icon')) strayDlIcons.push(rel);
    for (const m of src.matchAll(/<svg\b[^>]*>/g)) {
      if (m[0].includes('id="mindmapSvg"')) continue;
      rawSvgs.push(`${rel}: ${m[0].slice(0, 70)}`);
    }
    if (file.endsWith('index.html')) {
      for (const m of src.matchAll(/<i\b([^>]*\bdata-lucide="([^"]+)"[^>]*)>/g)) {
        htmlLucideCount++;
        const attrs = m[1];
        const name = m[2];
        const pascal = toLucidePascalName(name);
        if (!lucide.icons[pascal]) unknownIcons.push(`${rel}: data-lucide="${name}"`);
        const wM = attrs.match(/\bwidth="([^"]+)"/);
        const hM = attrs.match(/\bheight="([^"]+)"/);
        assert.ok(wM && hM, `${rel} <i data-lucide="${name}"> must have explicit width & height`);
        const w = parseFloat(wM[1]);
        const h = parseFloat(hM[1]);
        assert.ok(w >= 10 && w <= 64 && h >= 10 && h <= 64, `${rel} <i data-lucide="${name}"> has suspect size ${w}x${h}`);
      }
    } else if (!file.endsWith('icons.js')) {
      for (const m of src.matchAll(/\bicon\(\s*([^,\n)]+)/g)) {
        const firstArg = m[1];
        for (const lit of firstArg.matchAll(/['"]([a-zA-Z0-9-]+)['"]/g)) {
          const name = lit[1];
          if (!lucide.icons[toLucidePascalName(name)]) {
            unknownIcons.push(`${rel}: icon('${name}')`);
          }
        }
      }
    }
  }

  for (const cssFile of fs.readdirSync(path.join(repoRoot, 'web/css')).filter((f) => f.endsWith('.css'))) {
    const src = fs.readFileSync(path.join(repoRoot, 'web/css', cssFile), 'utf8');
    if (src.includes('dl-icon')) strayDlIcons.push(`web/css/${cssFile}`);
  }

  assert.equal(htmlLucideCount, 116, `expected 116 <i data-lucide> icons in web/index.html, got ${htmlLucideCount}`);
  assert.deepEqual(rawSvgs, [], `found unmigrated raw <svg> tags:\n${rawSvgs.join('\n')}`);
  assert.deepEqual(unknownIcons, [], `found invalid Lucide icon names:\n${unknownIcons.join('\n')}`);
  assert.deepEqual(strayDlIcons, [], `found leftover dl-icon references:\n${strayDlIcons.join('\n')}`);
});

test('UI refinement guards: zero native dialogs/glyphs, prism load order, mobile font var, a11y & dialog ARIA', () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  const prismIdx = indexHtml.indexOf('/css/prism.min.css');
  const codeCssIdx = indexHtml.indexOf('/css/04b-markdown-code-media.css');
  assert.ok(prismIdx > 0 && prismIdx < codeCssIdx, 'prism.min.css must load before 04b-markdown-code-media.css');

  assert.equal(indexHtml.includes('id="mermaidModal"') && indexHtml.slice(indexHtml.indexOf('id="mermaidModal"'), indexHtml.indexOf('id="mermaidModal"') + 450).includes('data-lucide="clock"'), false, 'mermaidModal must not use clock icon');
  assert.ok(indexHtml.slice(indexHtml.indexOf('id="mobileMindmapBtn"'), indexHtml.indexOf('id="mobileMindmapBtn"') + 260).includes('data-lucide="network"'), 'mobileMindmapBtn must use network icon');
  assert.ok(indexHtml.includes('id="appMenuPopover"') && indexHtml.includes('id="appConfirmModal"'), 'split app menu and confirm modal must exist in index.html');

  const modalCards = [...indexHtml.matchAll(/class="modal-card[^"]*"[^>]*>/g)];
  assert.ok(modalCards.length >= 9, `expected >= 9 modal-card elements, got ${modalCards.length}`);
  for (const m of modalCards) {
    assert.ok(/role="(dialog|alertdialog)"/.test(m[0]) && m[0].includes('aria-modal="true"'), `modal-card missing dialog ARIA: ${m[0]}`);
  }

  const respCss = fs.readFileSync(path.join(repoRoot, 'web/css/06b-responsive-skeleton.css'), 'utf8');
  assert.ok(respCss.includes('font-size: var(--article-font-size, 15px);'), 'mobile <=640px .markdown-body must preserve --article-font-size');

  const refineCss = fs.readFileSync(path.join(repoRoot, 'web/css/12-ui-refinement.css'), 'utf8');
  assert.ok(refineCss.includes(':focus-visible'), '12-ui-refinement.css must define keyboard :focus-visible rings');
  assert.ok(refineCss.includes('prefers-reduced-motion: reduce'), '12-ui-refinement.css must support prefers-reduced-motion');

  const mobileV2Css = fs.readFileSync(path.join(repoRoot, 'web/css/10-pwa-mobile-v2.css'), 'utf8');
  assert.equal(mobileV2Css.includes('.fab-container {\n    bottom:'), false, '10-pwa-mobile-v2.css must not force bottom !important on .fab-container');

  const modulesDir = path.join(repoRoot, 'web/js/modules');
  const firstPartyModules = fs.readdirSync(modulesDir)
    .filter((f) => f.endsWith('.js') && !['floating-ui.js', 'markdown-it-github-alerts.js'].includes(f))
    .map((f) => path.join(modulesDir, f));

  const nativeDialogs = [];
  const rawGlyphButtons = [];
  for (const file of [path.join(repoRoot, 'web/index.html'), ...firstPartyModules]) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(repoRoot, file);
    if (file.endsWith('.js') && /\b(alert|confirm)\s*\(/.test(src)) {
      nativeDialogs.push(rel);
    }
    if (/>[✕✓▶‹›]</.test(src)) {
      rawGlyphButtons.push(rel);
    }
  }
  assert.deepEqual(nativeDialogs, [], `found native alert/confirm calls in: ${nativeDialogs.join(', ')}`);
  assert.deepEqual(rawGlyphButtons, [], `found raw Unicode glyph controls in: ${rawGlyphButtons.join(', ')}`);

  assert.ok(indexHtml.includes('id="pwaDiagBox"') && indexHtml.includes('data-select-mode="locked"'), 'PWA diagnostics box and anti-popup selection lock must exist in index.html');
  assert.ok(refineCss.includes('html.reading-select-lock'), '12-ui-refinement.css must style reading-select-lock');
  const swSrc = fs.readFileSync(path.join(repoRoot, 'web/sw.js'), 'utf8');
  assert.ok(swSrc.includes('!resp.redirected') || swSrc.includes('resp.redirected'), 'sw.js must refuse caching redirected Cloudflare Access responses');

  // Share Hub UI polish & dual-channel regression guards
  assert.ok(indexHtml.includes('id="hubShareChannelBar"') && indexHtml.includes('id="hubShareChannelPills"'), 'Share Hub must expose synchronized multi-channel switcher bar');
  const shareHubCss = fs.readFileSync(path.join(repoRoot, 'web/css/08b-share-hub.css'), 'utf8');
  assert.ok(/\.share-card-views-tag\s*\{[^}]*display:\s*inline-flex;[^}]*white-space:\s*nowrap;/s.test(shareHubCss), '08b-share-hub.css must keep .share-card-views-tag inline-flex and nowrap');
  assert.ok(/\.shares-hub-modal-body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:/s.test(shareHubCss), '08b-share-hub.css must space Share Hub sections vertically');
  assert.ok(/\.shares-repo-filter,\s*\.shares-status-filter\s*\{[^}]*background-image:/s.test(shareHubCss), '08b-share-hub.css must render dropdown chevrons for filter selects');
  const polishCss = fs.readFileSync(path.join(repoRoot, 'web/css/11-polish-print.css'), 'utf8');
  assert.ok(/\.metric-label-with-dot\s*\{[^}]*justify-content:\s*flex-start;/s.test(polishCss), '11-polish-print.css must left-align .metric-label-with-dot to match KPI numbers');

  const pwaSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/pwa.js'), 'utf8');
  assert.ok(pwaSrc.includes('if (state.isShareMode) return { updated: false };') && pwaSrc.includes('!state.isShareMode && \'serviceWorker\' in navigator'), 'pwa.js must skip SW registration and /api/version checks in public share mode');

  // Mobile full-screen reading guard: no bottom 4-button fake tab bar, top header controls restored
  assert.equal(indexHtml.includes('id="mobileTabBar"'), false, 'index.html must not render bottom mobileTabBar');
  assert.equal(refineCss.includes('body:not(.is-share-mode) #menuBtn'), false, '12-ui-refinement.css must keep top header menu/search/listen buttons visible on mobile');
  assert.equal(mobileV2Css.includes('.mobile-tab-bar'), false, '10-pwa-mobile-v2.css must not keep dead mobile-tab-bar rules');
});

test('share-admin multi-channel state: strips emoji labels, switches channels, and notifies hub subscribers', async () => {
  const {
    configureShareChannels,
    getActiveShareChannelConfig,
    getShareChannelList,
    getShareUrl,
    onShareChannelChange,
    setShareChannel
  } = await import('../../web/js/modules/share-admin.js');

  const origLS = globalThis.localStorage;
  const origWin = globalThis.window;
  const store = new Map();
  try {
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    };
    globalThis.window = { location: { origin: 'https://docs.example.com' } };

    const events = [];
    const unsub = onShareChannelChange((ch) => events.push(ch));
    configureShareChannels([
      { key: 'doc', label: '🌐 外网通用 (share.example.com)', origin: 'https://share.example.com/', tip: 'HTTPS' },
      { key: 'fn', label: '⚡ 飞牛直连 (direct.example.com)', origin: 'http://direct.example.com:18086/', tip: 'IPv6' }
    ]);

    const list = getShareChannelList();
    assert.deepEqual(list.map((c) => c.key), ['doc', 'fn', 'current']);
    assert.equal(list[0].label, '外网通用 (share.example.com)');
    assert.equal(list[0].shortLabel, '外网通用');
    assert.equal(list[0].iconName, 'globe');
    assert.equal(list[1].label, '飞牛直连 (direct.example.com)');
    assert.equal(list[1].shortLabel, '飞牛直连');
    assert.equal(list[1].iconName, 'zap');

    assert.equal(getActiveShareChannelConfig().key, 'doc');
    assert.equal(getShareUrl('abc123', false), 'https://share.example.com/s/abc123');
    assert.equal(getShareUrl('abc123', true, '8392'), 'https://share.example.com/s/abc123?pwd=8392');

    setShareChannel('fn');
    assert.equal(getActiveShareChannelConfig().key, 'fn');
    assert.equal(getShareUrl('abc123', false), 'http://direct.example.com:18086/s/abc123');
    assert.deepEqual(events, ['doc', 'fn']);
    unsub();
  } finally {
    if (origLS === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = origLS;
    if (origWin === undefined) delete globalThis.window;
    else globalThis.window = origWin;
  }
});
