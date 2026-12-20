import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  LINEAR_SPINE_PALETTE,
  getRepoAccent,
  groupLibraryRepos,
  isDocVeryFresh,
  isMetaDocName,
  isRepoFresh,
  isUtilityRepo,
  matchesRepoQuery,
  parseRepoDisplay,
  shouldUseGlobalDesk
} from '../../web/js/modules/repo-meta.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('parseRepoDisplay splits ASCII and CJK parenthetical English names with route fallback', () => {
  assert.deepEqual(parseRepoDisplay({ ID: 'world_lens', Name: '世界透视 (World Lens)', RoutePrefix: '/world_lens' }), {
    shortName: '世界透视',
    subtitle: 'WORLD LENS',
    fullName: '世界透视 (World Lens)'
  });
  assert.deepEqual(parseRepoDisplay({ ID: 'xdr', Name: '网络安全（Security & XDR）', RoutePrefix: '/xdr' }), {
    shortName: '网络安全',
    subtitle: 'SECURITY & XDR',
    fullName: '网络安全（Security & XDR）'
  });
  assert.deepEqual(parseRepoDisplay({ ID: 'my_notes', Name: '我的笔记', RoutePrefix: '/my-notes' }), {
    shortName: '我的笔记',
    subtitle: 'MY NOTES',
    fullName: '我的笔记'
  });
});

test('repo-meta grouping, utility separation, accent determinism, and freshness helpers work cleanly', () => {
  const repos = [
    { ID: 'a', Name: '甲 (A)', Group: 'G1', RoutePrefix: '/a' },
    { ID: 'b', Name: '乙 (B)', Group: 'G2', RoutePrefix: '/b' },
    { ID: 'c', Name: '丙 (C)', RoutePrefix: '/c' },
    { ID: 'u', Name: '全库 (Root)', Role: 'utility', RoutePrefix: '/files' }
  ];

  const grouped = groupLibraryRepos(repos, '其他知识库');
  assert.equal(grouped.hasGroups, true);
  assert.deepEqual(grouped.groups.map((g) => g.name), ['G1', 'G2', '其他知识库']);
  assert.equal(grouped.utilityRepos.length, 1);
  assert.equal(grouped.utilityRepos[0].ID, 'u');
  assert.equal(isUtilityRepo(repos[3]), true);
  assert.equal(isUtilityRepo(repos[0]), false);

  const flat = groupLibraryRepos([{ ID: 'x', Name: 'X' }, { ID: 'y', Name: 'Y' }]);
  assert.equal(flat.hasGroups, false);
  assert.equal(flat.groups.length, 1);
  assert.equal(flat.groups[0].name, '');

  assert.equal(getRepoAccent({ ID: 'a', Accent: '#123456' }), '#123456');
  const autoAccent = getRepoAccent({ ID: 'world_lens' });
  assert.ok(LINEAR_SPINE_PALETTE.includes(autoAccent));
  assert.equal(autoAccent, getRepoAccent({ ID: 'world_lens' }));

  assert.equal(isMetaDocName('README.md'), true);
  assert.equal(isMetaDocName('dir/AGENTS.md'), true);
  assert.equal(isMetaDocName('dir/2026-real-doc.md'), false);

  const now = 1700000000;
  assert.equal(isRepoFresh(now - 3 * 86400, now), true);
  assert.equal(isRepoFresh(now - 9 * 86400, now), false);
  assert.equal(isDocVeryFresh(now - 86400, now), true);
  assert.equal(isDocVeryFresh(now - 4 * 86400, now), false);

  assert.equal(matchesRepoQuery(repos[0], '甲'), true);
  assert.equal(matchesRepoQuery(repos[0], 'G1'), true);
  assert.equal(matchesRepoQuery(repos[0], 'nonexistent'), false);

  assert.equal(shouldUseGlobalDesk(repos, {}), true);
  assert.equal(shouldUseGlobalDesk([repos[0]], {}), false);
  assert.equal(shouldUseGlobalDesk(repos, { isShareMode: true }), false);
  assert.equal(shouldUseGlobalDesk(repos, { isLocalFolder: true }), false);
  assert.equal(shouldUseGlobalDesk(repos, { singleBook: true }), false);
  assert.equal(shouldUseGlobalDesk(repos, { isMultiLocaleStatic: true }), false);
});

test('cross-repo redesign guards: no home-repo-pills, no hardcoded world_lens, FAB hidden on home views', () => {
  const dashSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/dashboard.js'), 'utf8');
  assert.equal(dashSrc.includes('home-repo-pills'), false, 'dashboard.js must not render legacy home-repo-pills');
  assert.equal(dashSrc.includes('home-repo-pill'), false, 'dashboard.js must not bind legacy home-repo-pill');

  const appSrc = fs.readFileSync(path.join(repoRoot, 'web/js/app.js'), 'utf8');
  assert.equal(appSrc.includes("'world_lens'"), false, 'app.js must not hardcode world_lens fallback');

  const polishCss = fs.readFileSync(path.join(repoRoot, 'web/css/11-polish-print.css'), 'utf8');
  assert.equal(polishCss.includes('.home-repo-pills'), false, '11-polish-print.css must remove dead .home-repo-pills styles');

  const switcherCss = fs.readFileSync(path.join(repoRoot, 'web/css/13a-workspace-switcher.css'), 'utf8');
  assert.ok(switcherCss.includes('body.is-home-view .fab-container'), '13a-workspace-switcher.css must hide mobile FAB on home views');
  assert.ok(switcherCss.includes(':root[data-theme="dark"]'), '13a-workspace-switcher.css must scope dark tokens under :root[data-theme="dark"]');
});
