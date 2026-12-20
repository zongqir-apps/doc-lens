import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  __resetRenderProtocolForTest,
  callHostRpc,
  initRenderProtocol,
  normalizeRenderStyle,
  postToHost
} from '../../render/render-protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('render-protocol normalizes, clamps, and validates styling inputs', () => {
  assert.deepEqual(normalizeRenderStyle({}), {
    themeMode: null,
    fontSize: null,
    fontStyle: null,
    bgColor: '',
    autoHeight: null,
    lang: null
  });

  assert.deepEqual(normalizeRenderStyle({
    isDark: true,
    fontSize: 40,
    fontStyle: 'serif',
    bgColor: '#1a1b1e',
    autoHeight: true,
    lang: 'en-US'
  }), {
    themeMode: 'dark',
    fontSize: 28,
    fontStyle: 'serif',
    bgColor: '#1a1b1e',
    autoHeight: true,
    lang: 'en'
  });

  const invalid = normalizeRenderStyle({
    theme: { mode: 'light' },
    fontSize: 6,
    bgColor: 'javascript:alert(1)',
    lang: 'zh-CN'
  });
  assert.equal(invalid.themeMode, 'light');
  assert.equal(invalid.fontSize, 12);
  assert.equal(invalid.bgColor, '');
  assert.equal(invalid.lang, 'zh');
});

test('render-protocol handles ready handshake, render/theme events, and RPC round-trip', async () => {
  __resetRenderProtocolForTest();
  const posted = [];
  const listeners = new Map();
  let rendered = null;
  let themed = null;

  const prevWindow = globalThis.window;
  globalThis.window = {
    parent: {
      postMessage(msg) {
        posted.push(msg);
      }
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    }
  };

  try {
    initRenderProtocol({
      onRender: (p) => { rendered = p; },
      onTheme: (t) => { themed = t; }
    });
    assert.deepEqual(posted[0], { type: 'doclens:ready', version: 2, mode: 'render' });

    const onMsg = listeners.get('message');
    assert.equal(typeof onMsg, 'function');

    onMsg({ data: { type: 'doclens:render', markdown: '# Hi', isDark: true } });
    assert.equal(rendered.markdown, '# Hi');
    onMsg({ data: { type: 'doclens:theme', isDark: false } });
    assert.equal(themed.isDark, false);

    // RPC success round-trip
    const okPromise = callHostRpc('renderMermaid', { code: 'graph TD\nA-->B', isDark: true });
    const reqMsg = posted[posted.length - 1];
    assert.equal(reqMsg.type, 'doclens:rpc');
    assert.equal(reqMsg.method, 'renderMermaid');
    onMsg({ data: { type: 'doclens:rpc:res', id: reqMsg.id, ok: true, data: { ok: true, svg: '<svg/>' } } });
    assert.deepEqual(await okPromise, { ok: true, svg: '<svg/>' });

    // RPC error rejection
    const errPromise = callHostRpc('rawImage', { path: '/raw/bad.png' });
    const errReq = posted[posted.length - 1];
    onMsg({ data: { type: 'doclens:rpc:res', id: errReq.id, ok: false, error: 'forbidden', status: 403 } });
    await assert.rejects(errPromise, (err) => err.message === 'forbidden' && err.status === 403);

    // RPC abort
    const ctrl = new AbortController();
    const abortPromise = callHostRpc('rawImage', { path: '/raw/a.png' }, ctrl.signal);
    ctrl.abort();
    await assert.rejects(abortPromise, { name: 'AbortError' });
  } finally {
    __resetRenderProtocolForTest();
    globalThis.window = prevWindow;
  }

  // Outside iframe host, postToHost is a safe no-op
  assert.equal(postToHost('doclens:ready'), false);
});

test('embed_render/render.html is compact, self-contained, and decoupled', () => {
  const renderHtmlPath = path.join(repoRoot, 'embed_render', 'render.html');
  assert.ok(fs.existsSync(renderHtmlPath), 'embed_render/render.html must exist');
  const html = fs.readFileSync(renderHtmlPath, 'utf8');
  const bytes = Buffer.byteLength(html, 'utf8');
  assert.ok(bytes < 420 * 1024, `render.html should be < 420 KB, got ${(bytes / 1024).toFixed(1)} KB`);
  assert.equal(/<script[^>]+src="\//i.test(html), false, 'must not reference external / scripts');
  assert.equal(/<link[^>]+rel="stylesheet"[^>]+href="\//i.test(html), false, 'must not reference external / stylesheets');
  assert.equal(/src="\/icons\//i.test(html), false, 'must not reference /icons/');
  assert.equal(/is-paseo/i.test(html), false, 'must not contain is-paseo strings');
  assert.equal(html.includes('@keyframes spin'), true, 'must include @keyframes spin for .spin-icon');
  assert.equal(html.includes('.doclens-math-block.is-rendered'), true, 'must include rendered MathML styles');
  assert.equal(html.includes('.toc-sidebar'), false, 'must not bundle dead .toc-sidebar CSS');
  assert.equal(html.includes('.header-doc-nav-group'), false, 'must not bundle dead .header-doc-nav-group CSS');
});

test('web/js stays completely free of Paseo coupling', () => {
  const webJsDir = path.join(repoRoot, 'web', 'js');
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
  };
  for (const file of walk(webJsDir)) {
    const src = fs.readFileSync(file, 'utf8');
    assert.equal(src.includes('isPaseoEmbed'), false, `${file} must not reference isPaseoEmbed`);
    assert.equal(src.includes('paseo-bridge'), false, `${file} must not reference paseo-bridge`);
  }
});
