import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { getAutoFontSize, normalizeReadingWidth } from '../../web/js/modules/preferences.js';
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
  const topJsDir = path.join(repoRoot, 'web/js');
  for (const f of fs.readdirSync(topJsDir).filter((x) => x.endsWith('.js') && !x.endsWith('.min.js'))) {
    const src = fs.readFileSync(path.join(topJsDir, f), 'utf8');
    const lines = src.split('\n').length;
    assert.ok(lines <= 800, `web/js/${f} exceeds 800 lines (${lines})`);
  }
});

test('UI icon consistency: zero stray decorative emojis in HTML, i18n, and first-party JS modules', () => {
  const emojiRe = /[\u{1F300}-\u{1FAFF}]/u;
  const targets = [
    path.join(repoRoot, 'web/index.html'),
    path.join(repoRoot, 'web/js/i18n.js'),
    path.join(repoRoot, 'web/js/i18n-zh.js'),
    path.join(repoRoot, 'web/js/i18n-zh-extra.js'),
    path.join(repoRoot, 'web/js/i18n-en.js'),
    path.join(repoRoot, 'web/js/i18n-en-extra.js'),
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
  const fullLucide = require('../../scripts/vendor/lucide.full.min.js');
  const lucide = require('../../web/js/lucide.min.js');
  const lucideSrc = fs.readFileSync(path.join(repoRoot, 'web/js/lucide.min.js'), 'utf8');
  assert.equal(/\beval\s*\(/.test(lucideSrc), false, 'lucide.min.js must not call eval()');
  assert.equal(/\bnew\s+Function\s*\(/.test(lucideSrc), false, 'lucide.min.js must not call new Function()');
  assert.ok(Object.keys(fullLucide.icons).length > 1000, 'vendored full lucide bundle should expose full icons registry');
  const subsetCount = Object.keys(lucide.icons).length;
  assert.ok(subsetCount >= 70 && subsetCount <= 200, `expected lean lucide subset (70..200 icons), got ${subsetCount}`);
  const subsetGz = zlib.gzipSync(lucideSrc).length;
  assert.ok(subsetGz < 25 * 1024, `expected lucide.min.js gzip < 25 KB, got ${subsetGz} B`);
  for (const [iconKey, def] of Object.entries(lucide.icons)) {
    assert.deepEqual(def, fullLucide.icons[iconKey], `subset icon ${iconKey} must match official lucide.full.min.js verbatim`);
  }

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
      if (m[0].includes('id="mindmapSvg"') || m[0].includes('class="brand-logo-svg"')) continue;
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
      for (const m of src.matchAll(/\b(?:icon|iconName)\s*:\s*([^,\n}]+)/g)) {
        const expr = m[1].trim();
        if (/^[a-zA-Z_$][\w$.]*$/.test(expr) || expr.includes('(')) continue;
        for (const lit of expr.matchAll(/['"]([a-zA-Z0-9-]+)['"]/g)) {
          const name = lit[1];
          if (!lucide.icons[toLucidePascalName(name)]) {
            unknownIcons.push(`${rel}: icon prop '${name}'`);
          }
        }
      }
    }
  }

  for (const cssFile of fs.readdirSync(path.join(repoRoot, 'web/css')).filter((f) => f.endsWith('.css'))) {
    const src = fs.readFileSync(path.join(repoRoot, 'web/css', cssFile), 'utf8');
    if (src.includes('dl-icon')) strayDlIcons.push(`web/css/${cssFile}`);
  }

  assert.equal(htmlLucideCount, 138, `expected 138 <i data-lucide> icons in web/index.html, got ${htmlLucideCount}`);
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

  // Mobile full-screen reading guard: no bottom 4-button fake tab bar, top header controls restored & never clip on 360-480px phones
  assert.equal(indexHtml.includes('id="mobileTabBar"'), false, 'index.html must not render bottom mobileTabBar');
  assert.equal(refineCss.includes('body:not(.is-share-mode) #menuBtn'), false, '12-ui-refinement.css must keep top header menu/search/listen buttons visible on mobile');
  assert.equal(mobileV2Css.includes('.mobile-tab-bar'), false, '10-pwa-mobile-v2.css must not keep dead mobile-tab-bar rules');
  assert.ok(refineCss.includes('@media (max-width: 480px)') && /width:\s*30px(?:\s*!important)?;/.test(refineCss) && refineCss.includes('min-width: 0;'), '12-ui-refinement.css must shrink mobile header icons to 30px and allow header-left to shrink so 6 right tools never clip');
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

test('pwa back button hides on mobile/touch, shows on desktop PWA only with true in-app back history', async () => {
  const {
    PWA_NAV_INDEX_KEY,
    initPwaHistoryTracker,
    isMobilePwaDevice,
    pushAppHistory,
    replaceAppHistory,
    shouldShowPwaBackBtn,
    syncPwaNavIndexFromHistory
  } = await import('../../web/js/modules/pwa.js');
  const { pwaState } = await import('../../web/js/modules/state.js');

  const fineMatch = () => ({ matches: false });
  const coarseMatch = (q) => ({ matches: q.includes('pointer: coarse') });

  // Device classification matrix
  assert.equal(isMobilePwaDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Xiaomi)', innerWidth: 393, matchMedia: coarseMatch }), true);
  assert.equal(isMobilePwaDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Xiaomi)', innerWidth: 860, matchMedia: coarseMatch }), true);
  assert.equal(isMobilePwaDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', innerWidth: 852, matchMedia: coarseMatch }), true);
  assert.equal(isMobilePwaDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', innerWidth: 1024, matchMedia: coarseMatch }), true);
  assert.equal(isMobilePwaDevice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', innerWidth: 1280, matchMedia: fineMatch }), false);
  assert.equal(isMobilePwaDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)', innerWidth: 960, matchMedia: fineMatch }), false);
  assert.equal(isMobilePwaDevice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', innerWidth: 720, matchMedia: fineMatch }), true);

  // Pure visibility matrix
  assert.equal(shouldShowPwaBackBtn({ isStandalone: true, isMobile: true, navIndex: 3, historyLength: 5 }), false);
  assert.equal(shouldShowPwaBackBtn({ isStandalone: false, isMobile: false, navIndex: 3, historyLength: 5 }), false);
  assert.equal(shouldShowPwaBackBtn({ isStandalone: true, isMobile: false, navIndex: 0, historyLength: 5 }), false);
  assert.equal(shouldShowPwaBackBtn({ isStandalone: true, isMobile: false, navIndex: 2, historyLength: 1 }), false);
  assert.equal(shouldShowPwaBackBtn({ isStandalone: true, isMobile: false, navIndex: 1, historyLength: 2 }), true);

  // Full history lifecycle simulation
  const origWin = globalThis.window;
  const origDoc = globalThis.document;
  const origStandalone = pwaState.isStandalone;
  const origNavIndex = pwaState.navIndex;
  const backBtnEl = { style: { display: 'none' } };
  const stack = [{ state: null, url: 'https://docs.example.com/' }];
  let cursor = 0;

  try {
    globalThis.document = {
      getElementById: (id) => (id === 'pwaBackBtn' ? backBtnEl : null)
    };
    globalThis.window = {
      innerWidth: 1280,
      matchMedia: fineMatch,
      location: { href: 'https://docs.example.com/' },
      history: {
        get length() { return stack.length; },
        get state() { return stack[cursor].state; },
        pushState(st, _title, url) {
          stack.splice(cursor + 1);
          stack.push({ state: st, url });
          cursor = stack.length - 1;
        },
        replaceState(st, _title, url) {
          stack[cursor] = { state: st, url };
        }
      }
    };
    pwaState.isStandalone = true;

    // 1. Cold start on / -> navIndex 0, button hidden
    assert.equal(initPwaHistoryTracker(), 0);
    assert.equal(stack[0].state[PWA_NAV_INDEX_KEY], 0);
    assert.equal(backBtnEl.style.display, 'none');

    // 2. Cold start auto-restores last doc via replaceState -> still navIndex 0, button stays hidden
    assert.equal(replaceAppHistory('/os/last-doc.md'), 0);
    assert.equal(stack.length, 1);
    assert.equal(stack[0].state[PWA_NAV_INDEX_KEY], 0);
    assert.equal(backBtnEl.style.display, 'none');

    // 3. User navigates to another doc -> navIndex 1, button appears on desktop PWA
    assert.equal(pushAppHistory('/os/next-doc.md'), 1);
    assert.equal(stack.length, 2);
    assert.equal(stack[1].state[PWA_NAV_INDEX_KEY], 1);
    assert.equal(backBtnEl.style.display, 'inline-flex');

    // 4. TOC anchor replaceState preserves navIndex 1
    assert.equal(replaceAppHistory('/os/next-doc.md#section-1'), 1);
    assert.equal(stack[1].state[PWA_NAV_INDEX_KEY], 1);
    assert.equal(backBtnEl.style.display, 'inline-flex');

    // 5. User navigates back to initial entry -> popstate syncs navIndex 0, button hides even though history.length is still 2
    cursor = 0;
    assert.equal(syncPwaNavIndexFromHistory(stack[cursor].state), 0);
    assert.equal(globalThis.window.history.length, 2);
    assert.equal(backBtnEl.style.display, 'none');

    // 6. User navigates forward -> popstate restores navIndex 1, button reappears
    cursor = 1;
    assert.equal(syncPwaNavIndexFromHistory(stack[cursor].state), 1);
    assert.equal(backBtnEl.style.display, 'inline-flex');

    // 7. Reloading on entry 1 preserves navIndex 1
    assert.equal(initPwaHistoryTracker(), 1);
    assert.equal(backBtnEl.style.display, 'inline-flex');

    // 8. Resizing down to mobile viewport hides button immediately
    globalThis.window.innerWidth = 390;
    assert.equal(syncPwaNavIndexFromHistory(stack[cursor].state), 1);
    assert.equal(backBtnEl.style.display, 'none');
  } finally {
    pwaState.isStandalone = origStandalone;
    pwaState.navIndex = origNavIndex;
    if (origWin === undefined) delete globalThis.window;
    else globalThis.window = origWin;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }

  // CSS & router wiring static regression guards
  const pwaCss = fs.readFileSync(path.join(repoRoot, 'web/css/09-pwa-wco.css'), 'utf8');
  assert.ok(
    /@media\s*\(max-width:\s*768px\),\s*\(hover:\s*none\)\s*and\s*\(pointer:\s*coarse\)\s*\{\s*\.pwa-back-btn\s*\{\s*display:\s*none\s*!important;\s*\}\s*\}/s.test(pwaCss),
    '09-pwa-wco.css must force-hide .pwa-back-btn on mobile viewports and coarse touch devices'
  );
  const appSrc = fs.readFileSync(path.join(repoRoot, 'web/js/app.js'), 'utf8');
  const treeSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/tree.js'), 'utf8');
  const readerSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/reader.js'), 'utf8');
  const tocSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/toc.js'), 'utf8');
  const dashSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/dashboard.js'), 'utf8');
  assert.ok(appSrc.includes('selectRepo(defaultRepo.ID, true, { replaceHistory: true })'), 'app.js cold start must replace history when restoring last doc');
  assert.ok(appSrc.includes('syncPwaNavIndexFromHistory(event.state)'), 'app.js popstate must sync PWA nav index');
  assert.ok(treeSrc.includes('routeTo(lastDoc, !replaceHistory, { replaceState: replaceHistory })'), 'tree.js selectRepo must support replaceState on cold restore');
  assert.equal(readerSrc.includes('history.pushState('), false, 'reader.js must route pushState through pushAppHistory');
  assert.equal(dashSrc.includes('history.pushState('), false, 'dashboard.js must route pushState through pushAppHistory');
  assert.equal(tocSrc.includes('history.replaceState('), false, 'toc.js must route replaceState through replaceAppHistory');
});

test('UI audit regression guards: dark selector scoping, mobile Share Hub, mindmap, TOC, share-reader, Escape, i18n & GB formatting', async () => {
  const { formatStorageBytes } = await import('../../web/js/modules/utils.js');
  assert.equal(formatStorageBytes(10 * 1024 * 1024 * 1024), '10.00 GB');

  const baseCss = fs.readFileSync(path.join(repoRoot, 'web/css/01-base-header.css'), 'utf8');
  const printCss = fs.readFileSync(path.join(repoRoot, 'web/css/11-polish-print.css'), 'utf8');
  assert.equal(/^[ \t]*\[data-theme="dark"\]\s*\{/m.test(baseCss), false, '01-base-header.css must scope dark tokens to :root[data-theme="dark"]');
  assert.equal(/^[ \t]*\[data-theme="dark"\]\s*\{/m.test(printCss), false, '11-polish-print.css must scope dark tokens to :root[data-theme="dark"]');
  assert.ok(baseCss.includes(':root[data-theme="dark"] .btn-primary'), '01-base-header.css must keep crisp dark-mode .btn-primary contrast');

  const shareMobileCss = fs.readFileSync(path.join(repoRoot, 'web/css/08c-share-hub-mobile.css'), 'utf8');
  assert.ok(/\.shares-metrics-bar\s*\{[^}]*flex-shrink:\s*0(?:\s*!important)?;/s.test(shareMobileCss), 'mobile .shares-metrics-bar must not shrink in flex column');
  assert.ok(/\.share-card-url-left\s*\{[^}]*flex:\s*0\s+0\s+auto(?:\s*!important)?;/s.test(shareMobileCss), 'mobile .share-card-url-left must not collapse to 0px height');

  const mindmapCss = fs.readFileSync(path.join(repoRoot, 'web/css/05b-mindmap-auth.css'), 'utf8');
  assert.ok(/\.markmap-foreign\s*\{[^}]*overflow:\s*visible;/s.test(mindmapCss), '.markmap-foreign must allow overflow: visible');
  assert.equal(/\.markmap-foreign\s*\{[^}]*padding:\s*2px\s+6px;/s.test(mindmapCss), false, '.markmap-foreign must not steal foreignObject width with padding');

  const tocCss = fs.readFileSync(path.join(repoRoot, 'web/css/05a-toc-modals.css'), 'utf8');
  assert.ok(tocCss.includes('.toc-item > .toc-link.active'), '05a-toc-modals.css must override h2/h3 link specificity for active state');
  assert.ok(tocCss.includes('.toc-item::before') && tocCss.includes('.toc-item:has(> .toc-link.active)::before'), '05a-toc-modals.css must draw active TOC indicator via straight .toc-item::before rail bar');
  assert.equal(/\.toc-link\s*\{[^}]*border-left:\s*2px\s+solid/s.test(tocCss), false, '05a-toc-modals.css must not combine rounded .toc-link with 2px border-left');

  const fabFontCss = fs.readFileSync(path.join(repoRoot, 'web/css/06a-fab-typography.css'), 'utf8');
  assert.ok(fabFontCss.includes(':root[data-font-style="puhuiti"]') && fabFontCss.includes('--font-sans: "AlibabaPuHuiTi"'), '06a-fab-typography.css must apply selected DocLens font globally via --font-sans on :root/body');

  const shareReaderSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/share-reader.js'), 'utf8');
  assert.equal(shareReaderSrc.includes('setTimeout(() => scrollToAnchor(anchor), 30)'), false, 'share-reader.js must not reference undeclared anchor');
  assert.equal(shareReaderSrc.includes('breadcrumb-sep"'), false, 'share-reader.js must use .breadcrumb-separator');

  const prefsSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/preferences.js'), 'utf8');
  assert.ok(prefsSrc.includes("moreMenu.style.display !== 'none'"), 'Escape handler must check articleMoreMenu style.display');
  assert.ok(prefsSrc.includes('currentRepoName') && prefsSrc.includes('state.currentRepo.Name'), 'i18n listener must restore currentRepoName');
  assert.ok(prefsSrc.includes('refreshShareChannelI18n()'), 'i18n listener must refresh share channel labels');
});

test('mobile PWA Layer 2 guards: offline header, podcast sheet, TOC active, gestures, FAB clearance & offline error card', () => {
  const wcoCss = fs.readFileSync(path.join(repoRoot, 'web/css/09-pwa-wco.css'), 'utf8');
  assert.ok(wcoCss.includes('padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px));'), '09-pwa-wco.css must preserve 10px bottom padding on .doc-audio-bar');
  assert.ok(wcoCss.includes('body.is-offline .header .brand-name'), '09-pwa-wco.css must tuck brand-name on narrow offline header');

  const fabCss = fs.readFileSync(path.join(repoRoot, 'web/css/06a-fab-typography.css'), 'utf8');
  assert.ok(fabCss.includes('.mobile-toc-link.active'), '06a-fab-typography.css must style active mobile TOC link');

  const mobileV2Css = fs.readFileSync(path.join(repoRoot, 'web/css/10-pwa-mobile-v2.css'), 'utf8');
  assert.ok(/\.podcast-sheet-header\s*\{[^}]*grid-template-columns:\s*1fr auto 1fr;/s.test(mobileV2Css), '.podcast-sheet-header must use centered 3-column grid');
  assert.ok(/\.podcast-ctrl-btn\s*\{[^}]*display:\s*inline-flex;/s.test(mobileV2Css), '.podcast-ctrl-btn must center icons with inline-flex');
  assert.ok(mobileV2Css.includes('mobile-header-hidden'), '10-pwa-mobile-v2.css must support immersive mobile-header-hidden');
  assert.ok(/\.offline-storage-actions\s*\{[^}]*grid-template-columns:\s*1fr 1fr;/s.test(mobileV2Css), 'mobile .offline-storage-actions must use 2-col grid');

  const respCss = fs.readFileSync(path.join(repoRoot, 'web/css/06b-responsive-skeleton.css'), 'utf8');
  assert.ok(/\.modal-mindmap-card,\s*\.modal-mermaid-card\s*\{[^}]*100dvh/s.test(respCss), 'fullscreen mobile lightboxes must use 100dvh');

  const pwaMobileSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/pwa-mobile.js'), 'utf8');
  assert.ok(pwaMobileSrc.includes('export function initMobileSheetAndDrawerGestures()'), 'pwa-mobile.js must export initMobileSheetAndDrawerGestures');
  assert.ok(pwaMobileSrc.includes('export function initMobileImmersiveHeader()'), 'pwa-mobile.js must export initMobileImmersiveHeader');

  const fabSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/fab.js'), 'utf8');
  assert.ok(fabSrc.includes('export function syncFabPosition()') && fabSrc.includes('docAudioBar'), 'fab.js must export syncFabPosition and clear docAudioBar');

  const viewerSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/doc-viewers.js'), 'utf8');
  assert.ok(viewerSrc.includes('navigator.onLine === false') && viewerSrc.includes('openOfflineShelfModal'), 'doc-viewers.js must offer offline shelf recovery card when offline');

  assert.ok(/\.article-container\s*\{[^}]*overflow-x:\s*clip(?:\s*!important)?;[^}]*overflow-y:\s*visible(?:\s*!important)?;/s.test(respCss), '06b-responsive-skeleton.css must use overflow-x: clip and overflow-y: visible on .article-container to avoid nested scroll trap');
  const lightboxSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/mermaid-lightbox.js'), 'utf8');
  assert.ok(lightboxSrc.includes('Math.max(targetScale, 0.15)') && !lightboxSrc.includes('Math.max(targetScale, 0.35)'), 'mermaid-lightbox.js must allow initial fit scale down to 0.15 on narrow portrait viewports');
  assert.ok(lightboxSrc.includes('mermaidLightboxBar') && lightboxSrc.includes('renderLightboxActionBar'), 'mermaid-lightbox.js must render bottom floating media action bar inside fullscreen lightbox');
  assert.equal(/body\.mobile-header-hidden:not\(\.modal-open\)\s+\.reading-progress-bar\s*\{[^}]*position:\s*fixed/s.test(mobileV2Css), false, '10-pwa-mobile-v2.css must not use position: fixed for .reading-progress-bar inside backdrop-filter .header');
});

test('unified reading column layout: pure geometry 3 width presets (700/780/960px), large-screen auto font scaling & zero breakout jitter', () => {
  assert.equal(normalizeReadingWidth('narrow'), 'narrow');
  assert.equal(normalizeReadingWidth('standard'), 'standard');
  assert.equal(normalizeReadingWidth('wide'), 'wide');
  assert.equal(normalizeReadingWidth('unknown'), 'standard');
  assert.equal(normalizeReadingWidth(''), 'standard');

  assert.equal(getAutoFontSize(390, 390), 15);
  assert.equal(getAutoFontSize(960, 1280), 15.5);
  assert.equal(getAutoFontSize(1280, 1440), 16.5);
  assert.equal(getAutoFontSize(1680, 2560), 17);

  const bootSrc = fs.readFileSync(path.join(repoRoot, 'web/js/theme-boot.js'), 'utf8');
  assert.ok(bootSrc.includes("w === 'narrow' || w === 'wide'"), 'theme-boot.js must preserve narrow/standard/wide on first paint');

  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  assert.ok(indexHtml.includes('/css/15-reading-breakout.css'), 'index.html must link 15-reading-breakout.css');
  assert.ok(indexHtml.includes('data-width="narrow"') && indexHtml.includes('data-width="standard"') && indexHtml.includes('data-width="wide"'), 'index.html must expose narrow/standard/wide reading width buttons');

  const breakoutCss = fs.readFileSync(path.join(repoRoot, 'web/css/15-reading-breakout.css'), 'utf8');
  assert.ok(breakoutCss.includes('container-name: reader-stage;'), '15-reading-breakout.css must declare reader-stage inline-size container');
  assert.equal(/background(?:-color)?\s*:|box-shadow\s*:|border(?:-color|-radius)?\s*:/i.test(breakoutCss), false, '15-reading-breakout.css must remain pure geometry with zero theme background/border/shadow overrides');
  assert.ok(breakoutCss.includes('--reading-column-max: 700px;') && breakoutCss.includes('--reading-column-max: 780px;') && breakoutCss.includes('--reading-column-max: 960px;'), '15-reading-breakout.css must define unified 700/780/960px column presets');
  assert.ok(breakoutCss.includes('@container reader-stage (min-width: 1280px)') && breakoutCss.includes('@container reader-stage (min-width: 1680px)'), '15-reading-breakout.css must define large-screen adaptive font size tiers');
  assert.equal(breakoutCss.includes('width: fit-content;'), false, '15-reading-breakout.css must not greedily break out tables with fit-content');
  assert.equal(breakoutCss.includes('.markdown-body > .mermaid-wrapper'), false, '15-reading-breakout.css must keep mermaid diagrams aligned to unified reading column');
  assert.ok(breakoutCss.includes('container-type: normal !important;'), '15-reading-breakout.css must reset container-type in @media print');

  const mediaCss = fs.readFileSync(path.join(repoRoot, 'web/css/04b-markdown-code-media.css'), 'utf8');
  assert.equal(/\.mermaid-wrapper:hover\s*\{[^}]*border-color:\s*var\(--border-focus/s.test(mediaCss), false, '04b-markdown-code-media.css must use calm neutral hover border on .mermaid-wrapper');

  const mdSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/markdown.js'), 'utf8');
  assert.ok(mdSrc.includes("parentP.classList.add('md-figure-p')"), 'markdown.js must tag standalone image paragraphs with md-figure-p');

  const codeSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/markdown-code.js'), 'utf8');
  assert.ok(codeSrc.includes("wrapper.classList.add('is-wide-code')"), 'markdown-code.js must tag wide code blocks with is-wide-code');
  assert.ok(codeSrc.includes('const shouldCollapse = Boolean(defaultCollapsed);'), 'markdown-code.js must collapse all markdown code blocks by default when defaultCollapsed is true');

  const mermaidSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/mermaid.js'), 'utf8');
  assert.ok(mermaidSrc.includes('useMaxWidth: true') && mermaidSrc.includes('chartSvgEl.style.width = `min(${Math.ceil(vbW)}px, 100%)`;'), 'mermaid.js must scale wide diagrams smoothly to fit all viewports without horizontal drag');
  assert.equal(mermaidSrc.includes('Math.min(vbW, 600)'), false, 'mermaid.js must not force 600px horizontal overflow min-width on mobile viewports');
});

test('i18n integrity: every t() call and data-i18n attribute resolves in both zh-CN and en-US dictionaries', () => {
  const loadDict = (relPaths, globalKey) => {
    const ctx = { window: {} };
    for (const relPath of relPaths) {
      vm.runInNewContext(fs.readFileSync(path.join(repoRoot, relPath), 'utf8'), ctx);
    }
    return ctx.window[globalKey];
  };
  const zh = loadDict(['web/js/i18n-zh.js', 'web/js/i18n-zh-extra.js'], '__DOCLENS_I18N_ZH__');
  const en = loadDict(['web/js/i18n-en.js', 'web/js/i18n-en-extra.js'], '__DOCLENS_I18N_EN__');
  const hasKey = (dict, key) => key.split('.').reduce((o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined), dict) !== undefined;

  const missing = [];
  const jsFiles = [
    path.join(repoRoot, 'web/js/app.js'),
    ...fs.readdirSync(path.join(repoRoot, 'web/js/modules'))
      .filter((f) => f.endsWith('.js') && !['floating-ui.js', 'markdown-it-github-alerts.js'].includes(f))
      .map((f) => path.join(repoRoot, 'web/js/modules', f))
  ];
  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(repoRoot, file);
    for (const m of src.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/g)) {
      const key = m[1];
      if (!key.includes('.')) continue;
      if (!hasKey(zh, key) || !hasKey(en, key)) {
        missing.push(`${rel}: ${key} (zh=${hasKey(zh, key)}, en=${hasKey(en, key)})`);
      }
    }
  }
  const html = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  for (const m of html.matchAll(/data-i18n(?:-[a-z]+)?="([a-zA-Z0-9_.-]+)"/g)) {
    const key = m[1];
    if (!hasKey(zh, key) || !hasKey(en, key)) {
      missing.push(`web/index.html: ${key} (zh=${hasKey(zh, key)}, en=${hasKey(en, key)})`);
    }
  }
  assert.deepEqual(missing, [], `missing i18n keys:\n${missing.join('\n')}`);
});

test('CSS architecture guards: @layer coverage, ratcheting !important cap, canonical breakpoints, and header ownership', () => {
  const cssDir = path.join(repoRoot, 'web/css');
  const allCss = fs.readdirSync(cssDir).filter((f) => f.endsWith('.css')).sort();
  const baseCss = fs.readFileSync(path.join(cssDir, '01-base-header.css'), 'utf8');
  assert.ok(
    baseCss.startsWith('@layer vendor, base, layout, components, responsive, features, overrides;'),
    '01-base-header.css must declare canonical @layer order on line 1'
  );

  const validLayers = new Set(['vendor', 'base', 'layout', 'components', 'responsive', 'features', 'overrides']);
  const allowedWidthBreakpoints = new Set(['480px', '768px', '769px', '900px', '901px', '1120px', '1280px', '1680px']);
  let totalImportant = 0;
  const unlayered = [];
  const badBreakpoints = [];

  for (const file of allCss) {
    const src = fs.readFileSync(path.join(cssDir, file), 'utf8');
    const layerMatch = src.match(/@layer\s+([a-z]+)\s*\{/);
    if (!layerMatch || !validLayers.has(layerMatch[1])) {
      unlayered.push(file);
    }
    if (file.endsWith('.min.css')) continue;
    totalImportant += (src.match(/!important\b/g) || []).length;
    for (const m of src.matchAll(/@media[^{]*\{/g)) {
      for (const wm of m[0].matchAll(/\(\s*(?:max|min)-width:\s*(\d+px)\s*\)/g)) {
        if (!allowedWidthBreakpoints.has(wm[1])) {
          badBreakpoints.push(`${file}: ${wm[1]}`);
        }
      }
    }
  }

  assert.deepEqual(unlayered, [], `CSS files missing valid @layer wrapper: ${unlayered.join(', ')}`);
  assert.ok(totalImportant <= 220, `!important count regressed above ratchet cap: ${totalImportant} > 220`);
  assert.deepEqual(badBreakpoints, [], `non-canonical @media width breakpoints found: ${badBreakpoints.join(', ')}`);

  const articleCss = fs.readFileSync(path.join(cssDir, '03a-article-layout.css'), 'utf8');
  const respCss = fs.readFileSync(path.join(cssDir, '06b-responsive-skeleton.css'), 'utf8');
  assert.equal(/\.header\s*\{/.test(articleCss), false, '03a-article-layout.css must not own .header rules');
  assert.equal(/\.header\s*\{/.test(respCss), false, '06b-responsive-skeleton.css must not own .header rules');
});

test('headings avoid text-wrap: balance and keep .heading-anchor-btn out of inline flow', () => {
  const typoCss = fs.readFileSync(path.join(repoRoot, 'web/css/04a-markdown-typography.css'), 'utf8');
  const polishCss = fs.readFileSync(path.join(repoRoot, 'web/css/11-polish-print.css'), 'utf8');

  assert.equal(typoCss.includes('text-wrap: balance'), false, '04a-markdown-typography.css must not apply text-wrap: balance to headings');

  const anchorRule = polishCss.match(/\.heading-anchor-btn\s*\{([^}]*)\}/s);
  assert.ok(anchorRule, '11-polish-print.css must define .heading-anchor-btn');
  assert.ok(anchorRule[1].includes('position: absolute;'), '.heading-anchor-btn must use position: absolute');
  assert.ok(anchorRule[1].includes('right: 100%;'), '.heading-anchor-btn must sit in the left gutter via right: 100%');
  assert.equal(anchorRule[1].includes('margin-left:'), false, '.heading-anchor-btn must not reserve inline margin-left');

  assert.ok(
    /@media\s*\(max-width:\s*768px\)\s*\{\s*\.heading-anchor-btn\s*\{\s*display:\s*none;\s*\}\s*\}/s.test(polishCss),
    '11-polish-print.css must hide .heading-anchor-btn at max-width: 768px'
  );
});

test('desktop TOC renders as matching rounded sheet with clean single-line ellipsis items', () => {
  const baseCss = fs.readFileSync(path.join(repoRoot, 'web/css/01-base-header.css'), 'utf8');
  const tocCss = fs.readFileSync(path.join(repoRoot, 'web/css/05a-toc-modals.css'), 'utf8');
  const excerptsCss = fs.readFileSync(path.join(repoRoot, 'web/css/16-excerpts.css'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  const tocJs = fs.readFileSync(path.join(repoRoot, 'web/js/modules/toc.js'), 'utf8');

  assert.ok(baseCss.includes('--toc-width: 268px;'), '01-base-header.css must set --toc-width to 268px');
  assert.ok(/cssVar:\s*'--toc-width'[\s\S]*?defaultWidth:\s*268\b/.test(tocJs), 'toc.js defaultWidth must match --toc-width (268px)');
  assert.ok(
    /class="toc-header-actions"[\s\S]*?id="tocLevelCtrl"[\s\S]*?id="tocCollapseBtn"/.test(indexHtml) && indexHtml.includes('toc-level-ctrl toc-level-cycle'),
    'web/index.html must place #tocLevelCtrl (.toc-level-cycle) inside .toc-header-actions'
  );
  assert.ok(/#tocSidebar\s+\.toc-mode-tabs\s*\{[^}]*background:\s*transparent;/s.test(excerptsCss), '16-excerpts.css must style desktop #tocSidebar .toc-mode-tabs as frameless');
  assert.ok(
    /@media\s*\(min-width:\s*901px\)\s*\{\s*\.toc-sidebar\s*\{[^}]*background-color:\s*var\(--bg-sheet\);[^}]*border-radius:\s*16px;/s.test(tocCss),
    '05a-toc-modals.css must style desktop .toc-sidebar as a rounded card matching .content-area'
  );
  assert.equal(tocCss.includes('.toc-list::before'), false, '05a-toc-modals.css must omit vertical timeline spine');
  assert.ok(/\.toc-link-text\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s.test(tocCss), '05a-toc-modals.css must truncate .toc-link-text cleanly on a single line');
  assert.ok(/\.toc-item\s*>\s*\.toc-link\.active,\s*\.toc-link\.active\s*\{[^}]*background-color:\s*var\(--bg-surface-hover\);/s.test(tocCss), '05a-toc-modals.css must highlight active TOC item with neutral hover tint');
  assert.ok(tocCss.includes('.toc-item:has(> .toc-link.active)::before'), '05a-toc-modals.css must render straight accent bar on active item');
  assert.ok((tocJs.match(/toc-link-text/g) || []).length >= 3, 'toc.js must wrap all 3 desktop TOC builders in .toc-link-text');
  assert.ok(tocJs.includes('DESKTOP_TOC_LEVEL_CYCLE'), 'toc.js must keep DESKTOP_TOC_LEVEL_CYCLE');
  assert.equal(/a\.title\s*=\s*text;/.test(tocJs), false, 'toc.js must not use ugly browser-native title tooltip on desktop .toc-link');
  assert.ok(
    (tocJs.includes("from './tooltip.js'") || tocJs.includes("import('./tooltip.js')")) && tocJs.includes('dataset.fullTitle = text'),
    'toc.js must delegate truncated hover tooltips to shared tooltip.js'
  );
  assert.ok(
    /\.doclens-floating-tooltip\s*\{[^}]*z-index:\s*var\(--z-popover\);[^}]*max-width:\s*min\(320px,\s*calc\(100vw - 24px\)\);/s.test(tocCss),
    '05a-toc-modals.css must style .doclens-floating-tooltip with --z-popover and bounded max-width'
  );
});

test('global UI polish guards: shared tooltip, breadcrumb ellipsis, share TOC padding, color-scheme, wrapping & tree hover overlay', () => {
  const tooltipJs = fs.readFileSync(path.join(repoRoot, 'web/js/modules/tooltip.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(repoRoot, 'web/js/app.js'), 'utf8');
  const treeJs = fs.readFileSync(path.join(repoRoot, 'web/js/modules/tree.js'), 'utf8');
  const favJs = fs.readFileSync(path.join(repoRoot, 'web/js/modules/favorites.js'), 'utf8');
  const dashJs = fs.readFileSync(path.join(repoRoot, 'web/js/modules/dashboard.js'), 'utf8');
  const readerJs = fs.readFileSync(path.join(repoRoot, 'web/js/modules/reader.js'), 'utf8');
  const baseCss = fs.readFileSync(path.join(repoRoot, 'web/css/01-base-header.css'), 'utf8');
  const treeCss = fs.readFileSync(path.join(repoRoot, 'web/css/02b-sidebar-tree.css'), 'utf8');
  const dashCss = fs.readFileSync(path.join(repoRoot, 'web/css/03b-welcome-dashboard.css'), 'utf8');
  const searchCss = fs.readFileSync(path.join(repoRoot, 'web/css/07-search-audio.css'), 'utf8');
  const shareCss = fs.readFileSync(path.join(repoRoot, 'web/css/08a-share-modal-reader.css'), 'utf8');

  assert.ok(tooltipJs.includes("from './floating-ui.js'") && tooltipJs.includes('target.scrollWidth > target.clientWidth') && tooltipJs.includes('doclens-floating-tooltip'), 'tooltip.js must use @floating-ui/dom and truncation detection');
  assert.ok(appJs.includes('initGlobalTooltips()'), 'app.js must initialize global tooltips');
  assert.equal(/class="tree-item-label"\s+title=/.test(treeJs), false, 'tree.js must not put native title on .tree-item-label');
  assert.equal(/class="recent-item-title"\s+title=/.test(favJs), false, 'favorites.js must not put native title on .recent-item-title');
  assert.equal(/class="monograph-toc-title"\s+title=/.test(dashJs), false, 'dashboard.js must not put native title on .monograph-toc-title');
  assert.equal(/class="breadcrumb-current"[^>]*\stitle=/.test(readerJs), false, 'reader.js must not put native title on .breadcrumb-current');

  assert.ok(baseCss.includes('color-scheme: light;') && baseCss.includes('color-scheme: dark;'), '01-base-header.css must declare light/dark color-scheme');
  assert.ok(/\.breadcrumb-current\s*\{[^}]*display:\s*block;[^}]*min-width:\s*0;[^}]*text-overflow:\s*ellipsis;/s.test(baseCss), '.breadcrumb-current must be display: block with min-width: 0 for ellipsis');
  assert.ok(/body\.is-share-mode\s+\.toc-sidebar\s*\{[^}]*padding:\s*0\s+10px\s+16px;/s.test(shareCss), '08a-share-modal-reader.css must align share-mode TOC padding with sticky header');
  assert.ok(shareCss.includes('.share-modern-select option') && searchCss.includes('.search-scope-select option'), 'select options must receive themed surface/text tokens');
  assert.ok(/\.search-item-snippet\s*\{[^}]*overflow-wrap:\s*anywhere;/s.test(searchCss) && !/\.search-item-snippet\s*\{[^}]*word-break:\s*break-all;/s.test(searchCss), '.search-item-snippet must avoid break-all');
  assert.ok(/\.recent-card-title\s*\{[^}]*overflow-wrap:\s*anywhere;/s.test(dashCss) && !/\.recent-card-title\s*\{[^}]*word-break:\s*break-all;/s.test(dashCss), '.recent-card-title must avoid break-all');
  assert.ok(/\.tree-dir-actions\s*\{[^}]*position:\s*absolute;/s.test(treeCss), '.tree-dir-actions must overlay absolutely so folder names never jump on hover');
});
