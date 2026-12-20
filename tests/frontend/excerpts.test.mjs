import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { syncMetaThemeColor } from '../../web/js/modules/dialog.js';
import {
  clampAdjustedExcerptRange,
  clearDocExcerptMarks,
  findBestBlockFuzzyMatch,
  findBestFlatMatch,
  findContextClampMatch,
  findHeadingFallback,
  renderDocExcerptMarks
} from '../../web/js/modules/excerpt-locator.js';
import { extractSentenceAtOffset } from '../../web/js/modules/excerpt-pen-mode.js';
import {
  buildExcerptsPromptForAi,
  createExcerpt,
  EXCERPT_STYLES,
  filterExcerpts,
  findDuplicateExcerpt,
  flushPendingServerOps,
  formatExcerptsAsMarkdown,
  getAllExcerpts,
  getExcerptRuntimeMode,
  getPendingServerOpsCount,
  getPreferredExcerptStyle,
  getUnbackedLocalCount,
  importExcerptsFromJsonText,
  isExcerptsEnabled,
  markLocalExported,
  normalizeExcerptStyle,
  relinkExcerptsRoute,
  resetExcerptsStoreMemoryForTests,
  resolveHubDefaultScope,
  resolveSidePanelExcerptContext,
  resolveStorageBucketKey,
  serializeExcerptsBackupJson,
  setPreferredExcerptStyle,
  summarizeExcerptCounts,
  summarizeHubScopes
} from '../../web/js/modules/excerpts-store.js';
import { state } from '../../web/js/modules/state.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); }
  };
}

test('L1 exact match disambiguates duplicate quotes using prefix/suffix context', () => {
  const doc = '第一章讲到：核心原则是保持简单。后面又说：在架构演进中，核心原则是保持简单。切记过度设计。';
  const quote = '核心原则是保持简单';
  const hitSecond = findBestFlatMatch(doc, quote, '在架构演进中，', '。切记过度设计');
  assert.equal(hitSecond.level, 'L1');
  assert.equal(doc.slice(hitSecond.start, hitSecond.end), quote);
  assert.ok(hitSecond.start > 15, `expected second occurrence, got start=${hitSecond.start}`);
});

test('L2a normalized match tolerates punctuation, linebreaks, and spacing edits', () => {
  const doc = '我们认为，「轻摘录」比永久涂色更稳妥——原因在于 Markdown 原文经常改动！';
  const editedQuote = '轻摘录 比永久涂色更稳妥, 原因在于Markdown原文经常改动';
  const hit = findBestFlatMatch(doc, editedQuote);
  assert.ok(hit, 'expected L2a normalized hit');
  assert.equal(hit.level, 'L2');
  assert.equal(hit.reason, 'normalized');
  assert.ok(doc.slice(hit.start, hit.end).includes('轻摘录'));
});

test('L2b fuzzy block match locates edited paragraph and prioritizes matching heading', () => {
  const blocks = [
    { text: '这里是完全无关的背景介绍段落，讲述历史沿革。', headingId: 'intro', headingText: '背景' },
    { text: '在复杂工程实践中，真正拉上限的是问题定义能力，而不仅是写代码的速度与工具熟练度。', headingId: 'core', headingText: '核心原则' },
    { text: '最后总结一下部署流程和监控指标。', headingId: 'ops', headingText: '运维' }
  ];
  const hit = findBestBlockFuzzyMatch(blocks, {
    quote: '在复杂工程实践里，真正决定产出上限的是问题定义能力，而不是写代码速度。',
    headingId: 'core',
    headingText: '核心原则'
  });
  assert.ok(hit, 'expected L2b block match');
  assert.equal(hit.level, 'L2');
  assert.equal(hit.blockIndex, 1);
});

test('L3 context clamp finds surrounding passage when quoted sentence was deleted', () => {
  const doc = '前文明确指出要避免状态膨胀。接下来的关键做法是独立拆分存储文件并做单条增量同步。';
  const hit = findContextClampMatch(doc, '前文明确指出要避免状态膨胀。', '独立拆分存储文件并做单条增量');
  assert.ok(hit, 'expected L3 clamp hit');
  assert.equal(hit.level, 'L3');
});

test('L4 heading fallback resolves by id, normalized text, and partial text', () => {
  const headings = [
    { id: 'overview', text: '1. 系统总览' },
    { id: 'locator-v2', text: '2. 五级定位漏斗设计' }
  ];
  const byId = findHeadingFallback(headings, 'locator-v2', '');
  assert.equal(byId.level, 'L4');
  assert.equal(byId.headingIndex, 1);

  const byText = findHeadingFallback(headings, 'old-slug', '2 五级定位漏斗设计');
  assert.equal(byText.level, 'L4');
  assert.equal(byText.headingIndex, 1);

  const byPartial = findHeadingFallback(headings, 'old-slug', '五级定位漏斗');
  assert.equal(byPartial.level, 'L4');
  assert.equal(byPartial.headingIndex, 1);
});

test('4-mode runtime detection, share isolation, and storage bucket separation', () => {
  const serverSt = { isShareMode: false, isLocalFolderMode: false, isStaticMode: false, authenticated: true, capabilities: { serverUserState: true } };
  const staticSt = { isShareMode: false, isLocalFolderMode: false, isStaticMode: true, authenticated: true, capabilities: { serverUserState: false }, staticManifest: { site_title: 'BookA' } };
  const localStA = { isShareMode: false, isLocalFolderMode: true, isStaticMode: true, authenticated: true, currentRepo: { Name: 'FolderA' } };
  const localStB = { isShareMode: false, isLocalFolderMode: true, isStaticMode: true, authenticated: true, currentRepo: { Name: 'FolderB' } };
  const shareSt = { isShareMode: true, isLocalFolderMode: false, isStaticMode: false, authenticated: true };

  assert.equal(getExcerptRuntimeMode(serverSt), 'server');
  assert.equal(getExcerptRuntimeMode(staticSt), 'static');
  assert.equal(getExcerptRuntimeMode(localStA), 'local');
  assert.equal(getExcerptRuntimeMode(shareSt), 'share');

  assert.equal(isExcerptsEnabled(serverSt), true);
  assert.equal(isExcerptsEnabled(staticSt), true);
  assert.equal(isExcerptsEnabled(localStA), true);
  assert.equal(isExcerptsEnabled(shareSt), false, 'share mode must disable private excerpts');

  const kServer = resolveStorageBucketKey(serverSt);
  const kStatic = resolveStorageBucketKey(staticSt);
  const kLocalA = resolveStorageBucketKey(localStA);
  const kLocalB = resolveStorageBucketKey(localStB);
  assert.equal(new Set([kServer, kStatic, kLocalA, kLocalB]).size, 4, 'all 4 storage buckets must be isolated');
});

test('static mode triggers first-time notice once, tracks unbacked count, exports/imports cleanly', async () => {
  const prevState = {
    isShareMode: state.isShareMode,
    isStaticMode: state.isStaticMode,
    isLocalFolderMode: state.isLocalFolderMode,
    authenticated: state.authenticated,
    capabilities: { ...state.capabilities },
    staticManifest: state.staticManifest
  };
  const mem = createMemoryStorage();
  try {
    resetExcerptsStoreMemoryForTests();
    state.isShareMode = false;
    state.isStaticMode = true;
    state.isLocalFolderMode = false;
    state.authenticated = true;
    state.capabilities = { ...state.capabilities, serverUserState: false };
    state.staticManifest = { site_title: 'TestStaticBook' };

    const first = await createExcerpt({
      route: '/book/ch1.md',
      doc_title: '第一章',
      quote: '第一条静态摘录',
      note: '测试批注'
    }, null, mem);
    assert.equal(first.mode, 'static');
    assert.equal(first.showFirstLocalNotice, true);

    const second = await createExcerpt({
      route: '/book/ch1.md',
      doc_title: '第一章',
      quote: '第二条静态摘录'
    }, null, mem);
    assert.equal(second.showFirstLocalNotice, false);
    assert.equal(getUnbackedLocalCount(null, mem), 2);

    const md = formatExcerptsAsMarkdown(getAllExcerpts());
    assert.ok(md.includes('> 第一条静态摘录'));
    assert.ok(md.includes('**批注**：测试批注'));

    const aiPrompt = buildExcerptsPromptForAi(getAllExcerpts(), '第一章');
    assert.ok(aiPrompt.includes('/book/ch1.md'));

    const backupJson = serializeExcerptsBackupJson(getAllExcerpts());
    markLocalExported(null, mem);
    assert.equal(getUnbackedLocalCount(null, mem), 0);

    // Import into a clean storage verifies deduplicated restore
    const mem2 = createMemoryStorage();
    resetExcerptsStoreMemoryForTests();
    const imp = await importExcerptsFromJsonText(backupJson, null, mem2);
    assert.equal(imp.ok, true);
    assert.equal(imp.added, 2);
    assert.equal(imp.total, 2);

    // Relink updates all items under old route
    const moved = await relinkExcerptsRoute('/book/ch1.md', { new_route: '/book/v2/ch1.md', new_doc_title: '第一章 v2' }, null, mem2);
    assert.equal(moved, 2);
    assert.ok(getAllExcerpts().every((x) => x.route === '/book/v2/ch1.md'));
  } finally {
    Object.assign(state, prevState);
    resetExcerptsStoreMemoryForTests();
  }
});

test('server mode queues offline writes and flushes pending ops once online', async () => {
  const prevState = {
    isShareMode: state.isShareMode,
    isStaticMode: state.isStaticMode,
    isLocalFolderMode: state.isLocalFolderMode,
    authenticated: state.authenticated,
    capabilities: { ...state.capabilities }
  };
  const mem = createMemoryStorage();
  try {
    resetExcerptsStoreMemoryForTests();
    state.isShareMode = false;
    state.isStaticMode = false;
    state.isLocalFolderMode = false;
    state.authenticated = true;
    state.capabilities = { ...state.capabilities, serverUserState: true };

    const failingFetch = async () => { throw new Error('offline'); };
    const created = await createExcerpt({
      route: '/career/doc.md',
      quote: '断网期间写下的摘录'
    }, failingFetch, mem);
    assert.equal(created.mode, 'server');
    assert.equal(created.synced, false);
    assert.equal(getPendingServerOpsCount(mem), 1);

    const sentCalls = [];
    const okFetch = async (url, opts) => {
      sentCalls.push({ url, method: opts?.method });
      return { ok: true, status: 201, json: async () => created.item };
    };
    const flushed = await flushPendingServerOps(okFetch, mem);
    assert.equal(flushed, true);
    assert.equal(getPendingServerOpsCount(mem), 0);
    assert.equal(sentCalls.length, 1);
    assert.equal(sentCalls[0].url, '/api/annotations');
    assert.equal(sentCalls[0].method, 'POST');
  } finally {
    Object.assign(state, prevState);
    resetExcerptsStoreMemoryForTests();
  }
});

test('excerpts UI guards: checks .open modal class, one-click delete without confirm, and highlight styles', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const uiSrc = fs.readFileSync(path.resolve(dir, '../../web/js/modules/excerpts-ui.js'), 'utf8');
  const hubSrc = fs.readFileSync(path.resolve(dir, '../../web/js/modules/excerpts-hub.js'), 'utf8');
  const combined = `${uiSrc}\n${hubSrc}`;
  assert.equal(combined.includes("classList.contains('show')"), false, 'excerptsHubModal must check .open, never .show');
  assert.ok(hubSrc.includes("classList.contains('open')"), 'excerptsHubModal must check .open');
  assert.equal(combined.includes('showConfirmDialog'), false, 'deleting an excerpt must not prompt a second confirmation modal');
  assert.equal(typeof renderDocExcerptMarks, 'function');
  assert.equal(typeof clearDocExcerptMarks, 'function');

  assert.deepEqual(EXCERPT_STYLES, ['amber', 'blue', 'green', 'underline']);
  assert.equal(normalizeExcerptStyle('BLUE'), 'blue');
  assert.equal(normalizeExcerptStyle('invalid'), 'amber');
  const mem = createMemoryStorage();
  assert.equal(getPreferredExcerptStyle(mem), 'amber');
  setPreferredExcerptStyle('underline', mem);
  assert.equal(getPreferredExcerptStyle(mem), 'underline');
});

test('syncMetaThemeColor dims WCO theme-color while modal-open and restores on close', () => {
  const prevDoc = globalThis.document;
  let themeAttr = 'light';
  let modalOpen = false;
  let metaVal = '#f2f3f5';
  globalThis.document = {
    documentElement: { getAttribute: (k) => (k === 'data-theme' ? themeAttr : null) },
    body: { classList: { contains: (c) => c === 'modal-open' && modalOpen } },
    getElementById: (id) => (id === 'metaThemeColor' ? { setAttribute: (_, v) => { metaVal = v; } } : null)
  };
  try {
    syncMetaThemeColor('light');
    assert.equal(metaVal, '#f2f3f5');
    modalOpen = true;
    syncMetaThemeColor('light');
    assert.equal(metaVal, '#a0a2a4');
    themeAttr = 'dark';
    syncMetaThemeColor('dark');
    assert.equal(metaVal, '#0b0c0f');
    modalOpen = false;
    syncMetaThemeColor('dark');
    assert.equal(metaVal, '#121316');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('filterExcerpts & summarizeExcerptCounts support scope pills, doc/repo tags, and multi-term AND search', () => {
  const list = [
    { id: '1', repo_id: 'world', repo_name: '世界透视', route: '/world/a.md', doc_title: '中东格局', quote: '中东美以博弈的核心死结', note: '重点跟进' },
    { id: '2', repo_id: 'world', repo_name: '世界透视', route: '/world/b.md', doc_title: '能源走廊', quote: '霍尔木兹海峡航运风险', note: '' },
    { id: '3', repo_id: 'career', repo_name: '职业发展', route: '/career/c.md', doc_title: '架构复盘', quote: '问题定义决定上限', note: '值得复读' }
  ];
  assert.deepEqual(summarizeExcerptCounts(list, '/world/a.md'), { total: 3, currentDoc: 1, noted: 2 });
  assert.equal(filterExcerpts(list, { scope: 'current', currentRoute: '/world/a.md' }).length, 1);
  assert.equal(filterExcerpts(list, { scope: 'doc', currentRoute: '/world/a.md' }).length, 1);
  assert.equal(filterExcerpts(list, { scope: 'repo', currentRepoId: 'world' }).length, 2);
  assert.equal(filterExcerpts(list, { scope: 'repo', currentRepoId: 'world', onlyNoted: true }).length, 1);
  assert.equal(filterExcerpts(list, { scope: 'noted' }).length, 2);
  assert.equal(filterExcerpts(list, { repoId: 'world', docRoute: '/world/b.md' }).length, 1);
  assert.equal(filterExcerpts(list, { query: '中东 跟进' }).length, 1);
  assert.equal(filterExcerpts(list, { query: '中东 航运' }).length, 0);

  assert.deepEqual(
    summarizeHubScopes(list, { currentRoute: '/world/a.md', currentRepoId: 'world', currentRepoPrefix: '/world' }),
    { total: 3, currentDoc: 1, currentRepo: 2, noted: 2 }
  );
  assert.equal(resolveHubDefaultScope(list, { isGlobalDesk: true, currentRoute: '/world/a.md', currentRepoId: 'world' }), 'all');
  assert.equal(resolveHubDefaultScope(list, { isGlobalDesk: false, currentRoute: '/world/a.md', currentRepoId: 'world' }), 'doc');
  assert.equal(resolveHubDefaultScope(list, { isGlobalDesk: false, currentRoute: '/world/empty.md', currentRepoId: 'world' }), 'repo');
  assert.equal(resolveHubDefaultScope(list, { isGlobalDesk: false, currentRoute: '', currentRepoId: 'world', currentRepoPrefix: '/world' }), 'repo');
  assert.equal(resolveHubDefaultScope(list, { isGlobalDesk: false, currentRoute: '/empty/x.md', currentRepoId: 'empty' }), 'all');

  // 三级侧栏上下文自动适配：全局书桌 -> 全站；知识库扉页 -> 本库；具体文档 -> 本篇
  const ctxGlobal = resolveSidePanelExcerptContext(list, { isGlobalDesk: true, currentDoc: null, currentRepo: { ID: 'world', RoutePrefix: '/world' } });
  assert.equal(ctxGlobal.scope, 'global');
  assert.equal(ctxGlobal.items.length, 3);

  const ctxRepo = resolveSidePanelExcerptContext(list, { isGlobalDesk: false, currentDoc: null, currentPath: '/world', currentRepo: { ID: 'world', Name: '世界透视', RoutePrefix: '/world' } });
  assert.equal(ctxRepo.scope, 'repo');
  assert.equal(ctxRepo.items.length, 2);

  const ctxDoc = resolveSidePanelExcerptContext(list, { isGlobalDesk: false, currentDoc: { path: '/world/a.md' }, currentPath: '/world/a.md', currentRepo: { ID: 'world', RoutePrefix: '/world' } });
  assert.equal(ctxDoc.scope, 'doc');
  assert.equal(ctxDoc.items.length, 1);
});

test('extractSentenceAtOffset splits CJK/English sentences accurately without breaking decimals or quotes', () => {
  const cn = '2000 年淘宝根本还没出生。当年的中国互联网刚撞上“纳斯达克崩盘”。C2C 只有易趣！';
  const hit2 = extractSentenceAtOffset(cn, cn.indexOf('纳斯达克'));
  assert.equal(hit2.quote, '当年的中国互联网刚撞上“纳斯达克崩盘”。');
  assert.equal(hit2.prefix, '2000 年淘宝根本还没出生。');
  assert.equal(hit2.suffix, 'C2C 只有易趣！');

  const mixed = '版本 v2.1 提升了 3.14 倍性能。Next sentence works cleanly! Final line.';
  const hitFirst = extractSentenceAtOffset(mixed, mixed.indexOf('3.14'));
  assert.equal(hitFirst.quote, '版本 v2.1 提升了 3.14 倍性能。');

  const hitEn = extractSentenceAtOffset(mixed, mixed.indexOf('works'));
  assert.equal(hitEn.quote, 'Next sentence works cleanly!');

  const shortLead = '注。后面的正文解释了全部原因。';
  const hitShort = extractSentenceAtOffset(shortLead, 0);
  assert.equal(hitShort.quote, '注。后面的正文解释了全部原因。');

  // 首尾拖拽微调手柄区间夹紧：支持向左右扩缩，且严防手柄交叉反转
  assert.deepEqual(clampAdjustedExcerptRange(10, 30, 'start', 4, 100), { start: 4, end: 30 });
  assert.deepEqual(clampAdjustedExcerptRange(10, 30, 'start', 29, 100), { start: 28, end: 30 });
  assert.deepEqual(clampAdjustedExcerptRange(10, 30, 'end', 45, 100), { start: 10, end: 45 });
  assert.deepEqual(clampAdjustedExcerptRange(10, 30, 'end', 5, 100), { start: 10, end: 12 });
});

test('createExcerpt deduplicates identical quote in same doc while keeping distinct docs or contexts', async () => {
  const prevState = { ...state };
  const mem = createMemoryStorage();
  resetExcerptsStoreMemoryForTests();
  Object.assign(state, {
    isStaticMode: true,
    isShareMode: false,
    isLocalFolderMode: false,
    staticManifest: { mode: 'static', version: 'vdup', capabilities: { server_user_state: false } },
    capabilities: { serverUserState: false }
  });
  try {
    const r1 = await createExcerpt({ route: '/world/a.md', quote: '去中心化 运作弹性。', prefix: '初期', suffix: '后期' }, null, mem);
    const r2 = await createExcerpt({ route: '/world/a.md', quote: '去中心化  运作弹性。', prefix: '初期', suffix: '后期' }, null, mem);
    assert.equal(r1.duplicate, undefined);
    assert.equal(r2.duplicate, true);
    assert.equal(r2.item.id, r1.item.id);
    assert.ok(findDuplicateExcerpt([r1.item], { route: '/world/a.md', quote: '去中心化 运作弹性。' }));

    const rDiffDoc = await createExcerpt({ route: '/world/b.md', quote: '去中心化 运作弹性。', prefix: '初期', suffix: '后期' }, null, mem);
    const rDiffCtx = await createExcerpt({ route: '/world/a.md', quote: '去中心化 运作弹性。', prefix: '末期', suffix: '复盘' }, null, mem);
    assert.equal(rDiffDoc.duplicate, undefined);
    assert.equal(rDiffCtx.duplicate, undefined);
    assert.equal(getAllExcerpts().length, 3);
  } finally {
    Object.assign(state, prevState);
    resetExcerptsStoreMemoryForTests();
  }
});

test('route matching normalizes percent-encoded and decoded CJK routes consistently', () => {
  const encoded = '/world_lens/%E4%B8%93%E9%A2%98/00_%E6%B5%8B%E8%AF%95.md';
  const decoded = '/world_lens/专题/00_测试.md';
  const items = [{ id: 'ex_cjk1', repo_id: 'world_lens', route: encoded, quote: '引用', note: '' }];
  assert.equal(
    resolveHubDefaultScope(items, { currentRoute: decoded, currentRepoId: 'world_lens', currentRepoPrefix: '/world_lens' }),
    'doc'
  );
  const counts = summarizeHubScopes(items, { currentRoute: decoded, currentRepoId: 'world_lens', currentRepoPrefix: '/world_lens' });
  assert.equal(counts.currentDoc, 1);
  assert.equal(counts.currentRepo, 1);
  assert.equal(filterExcerpts(items, { scope: 'doc', currentRoute: decoded }).length, 1);
  assert.equal(filterExcerpts(items, { scope: 'doc', currentRoute: encoded }).length, 1);
  assert.ok(findDuplicateExcerpt(items, { route: decoded, quote: '引用' }));
});
