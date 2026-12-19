import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

test('dl-icon registry: all ICON_DEFS render sized SVGs, sanitize inputs, and zero stray raw <svg> tags exist', async () => {
  const { ICON_DEFS, SVG_ICONS, icon, renderIconSvg, resolveIconDef } = await import('../../web/js/modules/icons.js');

  for (const name of Object.keys(ICON_DEFS)) {
    const svg = renderIconSvg(name);
    assert.ok(svg.startsWith('<svg '), `ICON_DEFS['${name}'] must render <svg>`);
    assert.ok(/\bwidth="\d+(\.\d+)?"/.test(svg), `ICON_DEFS['${name}'] missing explicit width`);
    assert.ok(/\bheight="\d+(\.\d+)?"/.test(svg), `ICON_DEFS['${name}'] missing explicit height`);
  }

  assert.equal(renderIconSvg('nonexistent-icon-xyz'), '');
  const safeColored = renderIconSvg('check', { color: '"><script>alert(1)</script>' });
  assert.equal(safeColored.includes('<script>'), false);
  assert.ok(icon('folder-open', { size: 16 }).includes('<dl-icon name="folder-open" size="16"></dl-icon>'));

  for (const [key, markup] of Object.entries(SVG_ICONS)) {
    const m = markup.match(/^<dl-icon\b[^>]*\bname="([^"]+)"/);
    assert.ok(m, `SVG_ICONS.${key} must output <dl-icon>`);
    assert.ok(resolveIconDef(m[1]), `SVG_ICONS.${key} references unknown icon '${m[1]}'`);
  }

  const targets = [
    path.join(repoRoot, 'web/index.html'),
    path.join(repoRoot, 'web/js/app.js'),
    ...fs.readdirSync(path.join(repoRoot, 'web/js/modules'))
      .filter((f) => f.endsWith('.js') && !['icons.js', 'floating-ui.js', 'markdown-it-github-alerts.js'].includes(f))
      .map((f) => path.join(repoRoot, 'web/js/modules', f))
  ];
  const rawSvgs = [];
  const unknownIcons = [];
  for (const file of targets) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/<svg\b[^>]*>/g)) {
      if (m[0].includes('id="mindmapSvg"')) continue;
      rawSvgs.push(`${path.relative(repoRoot, file)}: ${m[0].slice(0, 70)}`);
    }
    for (const m of src.matchAll(/<dl-icon\b([^>]*)>/g)) {
      const attrs = m[1];
      const nameM = attrs.match(/\bname="([^"]+)"/);
      if (nameM && !resolveIconDef(nameM[1])) unknownIcons.push(`${path.relative(repoRoot, file)}: ${nameM[1]}`);
      const sizeM = attrs.match(/\bsize="([^"]+)"/);
      if (sizeM) {
        const num = parseFloat(sizeM[1]);
        assert.ok(num >= 10 && num <= 64, `${path.relative(repoRoot, file)} has suspect <dl-icon> size="${sizeM[1]}"`);
      }
    }
    for (const m of src.matchAll(/\bicon\(\s*'([a-zA-Z0-9-]+)'/g)) {
      if (!resolveIconDef(m[1])) unknownIcons.push(`${path.relative(repoRoot, file)}: ${m[1]}`);
    }
  }
  assert.deepEqual(rawSvgs, [], `found unmigrated raw <svg> tags:\n${rawSvgs.join('\n')}`);
  assert.deepEqual(unknownIcons, [], `found invalid <dl-icon> names:\n${unknownIcons.join('\n')}`);
});
