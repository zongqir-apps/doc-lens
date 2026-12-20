import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { autoHealMermaidSyntax, autoWrapLongMermaidLabels } from '../../web/js/modules/mermaid-engine.js';
import { DOMPURIFY_CONFIG, extractMathPlaceholders, fixBrokenEmphasis, isSafeHtmlUrl } from '../../web/js/modules/sanitize.js';
import { mergeFavoritesLists, mergeRecentReadsLists, mergeScrollPositionMaps, syncUserStateFromServer } from '../../web/js/modules/user-state.js';
import { state } from '../../web/js/modules/state.js';
import { encodeRoutePath, formatTimeAgo, joinRoute, unescapeHtml } from '../../web/js/modules/utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('utils hardening: single-pass unescapeHtml, joinRoute root, encodeRoutePath, formatTimeAgo bounds', () => {
  assert.equal(unescapeHtml('&amp;lt;script&amp;gt;'), '&lt;script&gt;');
  assert.equal(unescapeHtml('&lt;a title=&quot;x&quot;&gt;&#39;hi&#39;&lt;/a&gt;'), '<a title="x">\'hi\'</a>');
  assert.equal(joinRoute('/', 'a.md'), '/a.md');
  assert.equal(joinRoute('/docs/', '/sub/a.md'), '/docs/sub/a.md');
  assert.equal(encodeRoutePath('/docs/a#b c.md'), '/docs/a%23b%20c.md');
  assert.equal(formatTimeAgo(0), '-');
  assert.equal(formatTimeAgo(NaN), '-');
});

test('sanitize hardening: unclosed backtick terminates, DOMPurify forbids id/name, URL & emphasis guards', () => {
  const mathMap = new Map();
  const mathRes = extractMathPlaceholders('text with ``unclosed code and $a + b$', mathMap);
  assert.equal(typeof mathRes, 'string');
  assert.ok(mathMap.size >= 1);

  assert.equal(DOMPURIFY_CONFIG.SANITIZE_NAMED_PROPS, true);
  assert.ok(Array.isArray(DOMPURIFY_CONFIG.FORBID_ATTR));
  assert.ok(DOMPURIFY_CONFIG.FORBID_ATTR.includes('id'));
  assert.ok(DOMPURIFY_CONFIG.FORBID_ATTR.includes('name'));

  assert.equal(isSafeHtmlUrl('//evil.example/x.js'), false);
  assert.equal(isSafeHtmlUrl('\\\\evil.example\\x.js'), false);
  assert.equal(isSafeHtmlUrl('blob:https://example.com/1234', 'src', 'img'), false);
  assert.equal(isSafeHtmlUrl('javascript:alert(1)'), false);

  const mathExpr = 'Result is 2 * 3 * 4 and glob *.js';
  assert.equal(fixBrokenEmphasis(mathExpr), mathExpr);
  const fenced = '````md\n**“keep”**\n````\n';
  assert.equal(fixBrokenEmphasis(fenced), fenced);
});

test('mermaid-engine hardening: endpoint word, trapezoid shape, sequenceDiagram & URL wrap protection', () => {
  const withEndpoint = 'flowchart TD\n  subgraph G1 ["Group"]\n  endpoint[API Endpoint] --> B[/trap\\]';
  const healed = autoHealMermaidSyntax(withEndpoint);
  assert.ok(healed.endsWith('\nend'), `expected missing end appended when only 'endpoint' exists:\n${healed}`);

  const seq = 'sequenceDiagram\n  participant A[Client]\n  A->>B: hello [world]';
  assert.equal(autoHealMermaidSyntax(seq), seq);

  const urlChart = 'flowchart LR\n  A["https://example.com/very/long/path/that/should/not/wrap"]';
  const wrapped = autoWrapLongMermaidLabels(urlChart);
  assert.equal(wrapped.includes('<br/>'), false, 'must not inject <br/> into URL labels');
  assert.equal(autoWrapLongMermaidLabels(seq), seq);
});

test('user-state hardening: per-section timestamps preserve local recent when only remote favorites exist', async () => {
  assert.equal(mergeFavoritesLists([{ path: '/docs/a.md', timestamp: 500 }], [{ path: '/docs/a.md', timestamp: 100 }])[0].timestamp, 500);
  assert.equal(mergeRecentReadsLists([{ path: '/docs/b.md', timestamp: 200 }], [{ path: '/docs/b.md', timestamp: 900 }])[0].timestamp, 900);
  assert.equal(mergeScrollPositionMaps({ '/docs/s.md': { top: 10, ratio: 0.1, updatedAt: 100 } }, { '/docs/s.md': { top: 50, ratio: 0.5, updatedAt: 500 } })['/docs/s.md'].ratio, 0.5);

  const origLS = globalThis.localStorage;
  const origFetch = globalThis.fetch;
  const origAuth = state.authenticated;
  const origShare = state.isShareMode;
  const origStatic = state.isStaticMode;
  const origLocal = state.isLocalFolderMode;
  const store = new Map([
    ['doc_lens_favorites', JSON.stringify([{ path: '/docs/old.md', name: 'Old', timestamp: 100 }])],
    ['doc_lens_recent_reads', JSON.stringify([{ path: '/docs/new.md', name: 'New', timestamp: 900 }])],
    ['doc_lens_scroll_positions', JSON.stringify({ '/docs/s.md': { top: 50, ratio: 0.5, updatedAt: 500 } })]
  ]);
  let patchedBody = null;
  try {
    state.authenticated = true;
    state.isShareMode = false;
    state.isStaticMode = false;
    state.isLocalFolderMode = false;
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    };
    globalThis.fetch = async (url, opts = {}) => {
      if (opts.method === 'PUT') {
        patchedBody = JSON.parse(opts.body);
        return { ok: true, json: async () => ({}) };
      }
      return {
        ok: true,
        json: async () => ({
          favorites: [{ path: '/docs/fav.md', name: 'Fav', timestamp: 500 }],
          recent_reads: [],
          scroll_positions: { '/docs/s.md': { top: 10, ratio: 0.1, updatedAt: 100 } },
          favorites_updated_at: 500,
          recent_updated_at: 0,
          positions_updated_at: 100
        })
      };
    };
    await syncUserStateFromServer();
    assert.ok(patchedBody, 'expected sync to send merged patch back to server');
    assert.equal(JSON.parse(store.get('doc_lens_favorites'))[0].path, '/docs/fav.md');
    assert.equal(JSON.parse(store.get('doc_lens_recent_reads'))[0].path, '/docs/new.md');
    assert.equal(JSON.parse(store.get('doc_lens_scroll_positions'))['/docs/s.md'].ratio, 0.5);
  } finally {
    globalThis.localStorage = origLS;
    globalThis.fetch = origFetch;
    state.authenticated = origAuth;
    state.isShareMode = origShare;
    state.isStaticMode = origStatic;
    state.isLocalFolderMode = origLocal;
  }
});

test('HTML & CSS hardening: modal dismiss guards, i18n script order, no inline z-index, z-index tokens', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  assert.ok(/id="loginModal"[^>]*data-dismissible="false"/.test(html));
  assert.ok(/id="sharePasscodeModal"[^>]*data-dismissible="false"/.test(html));
  assert.equal(html.includes('style="z-index:45;"'), false);
  assert.equal(/\bautofocus\b/.test(html), false, 'hidden modals must not ship autofocus');

  const zhIdx = html.indexOf('/js/i18n-zh.js');
  const enIdx = html.indexOf('/js/i18n-en.js');
  const i18nIdx = html.indexOf('/js/i18n.js');
  assert.ok(zhIdx > 0 && zhIdx < i18nIdx, 'i18n-zh.js must load before i18n.js');
  assert.equal(enIdx, -1, 'i18n-en.js must not be eagerly loaded in web/index.html');
  const i18nSrc = fs.readFileSync(path.join(repoRoot, 'web/js/i18n.js'), 'utf8');
  const bootSrc = fs.readFileSync(path.join(repoRoot, 'web/js/theme-boot.js'), 'utf8');
  assert.ok(i18nSrc.includes('/js/i18n-en.js') && bootSrc.includes('/js/i18n-en.js'), 'i18n.js and theme-boot.js must support on-demand /js/i18n-en.js loading');

  const baseCss = fs.readFileSync(path.join(repoRoot, 'web/css/01-base-header.css'), 'utf8');
  const zModal = Number((baseCss.match(/--z-modal:\s*(\d+)/) || [])[1]);
  const zConfirm = Number((baseCss.match(/--z-confirm:\s*(\d+)/) || [])[1]);
  const zToast = Number((baseCss.match(/--z-toast:\s*(\d+)/) || [])[1]);
  assert.ok(zModal > 0 && zModal < zConfirm && zConfirm < zToast, `expected --z-modal < --z-confirm < --z-toast, got ${zModal}, ${zConfirm}, ${zToast}`);
});
