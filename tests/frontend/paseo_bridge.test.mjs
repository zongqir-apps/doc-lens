import test from 'node:test';
import assert from 'node:assert/strict';

import {
  __resetPaseoBridgeForTest,
  callPaseoRpc,
  getPaseoPublicOrigin,
  initPaseoBridge,
  isPaseoEmbed,
  postPaseoAction,
  waitForPaseoInit
} from '../../web/js/modules/paseo-bridge.js';

test('paseo-bridge stays inactive outside HtmlFrame', () => {
  __resetPaseoBridgeForTest();
  assert.equal(isPaseoEmbed(), false);
  assert.equal(postPaseoAction('doclens:ready'), false);
  assert.equal(getPaseoPublicOrigin(), 'https://docs.zongqir.com');
});

test('paseo-bridge handles ready handshake, init, and RPC round-trip inside mock HtmlFrame', async () => {
  __resetPaseoBridgeForTest();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const sent = [];
  const listeners = new Set();

  globalThis.document = {
    documentElement: { dataset: { paseoPlatform: 'android' } }
  };
  globalThis.window = {
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    parent: {
      postMessage(msg) {
        sent.push(msg);
      }
    }
  };
  globalThis.window.parent !== globalThis.window;

  try {
    assert.equal(isPaseoEmbed(), true);
    let themed = null;
    initPaseoBridge({ onTheme: (t) => { themed = t; } });
    assert.equal(sent[0].type, 'doclens:ready');

    const initPromise = waitForPaseoInit(500);
    for (const fn of listeners) {
      fn({ data: { type: 'doclens:init', publicOrigin: 'https://docs.zongqir.com/', theme: { isDark: true }, prefs: { lastRepo: 'world_lens' } } });
    }
    const initData = await initPromise;
    assert.equal(initData.prefs.lastRepo, 'world_lens');
    assert.equal(themed.isDark, true);
    assert.equal(getPaseoPublicOrigin(), 'https://docs.zongqir.com');

    const rpcPromise = callPaseoRpc('repos', {});
    const reqMsg = sent.find((m) => m.type === 'doclens:rpc');
    assert.ok(reqMsg && reqMsg.id);
    assert.equal(reqMsg.method, 'repos');
    for (const fn of listeners) {
      fn({ data: { type: 'doclens:rpc:res', id: reqMsg.id, ok: true, data: [{ ID: 'world_lens' }] } });
    }
    const repos = await rpcPromise;
    assert.deepEqual(repos, [{ ID: 'world_lens' }]);
  } finally {
    __resetPaseoBridgeForTest();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
