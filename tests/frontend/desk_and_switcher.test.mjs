import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  LINEAR_SPINE_PALETTE,
  getRepoAccent,
  getRepoIconName,
  getSpecialDocKind,
  groupLibraryRepos,
  isDocVeryFresh,
  isMetaDocName,
  isRepoFresh,
  isUtilityRepo,
  matchesRepoQuery,
  parseRepoDisplay,
  shouldUseGlobalDesk,
  sortTreeChildrenWithMetaFirst
} from '../../web/js/modules/repo-meta.js';
import { mergeRecentReadsLists } from '../../web/js/modules/user-state.js';
import { extractDocExcerpt } from '../../web/js/modules/utils.js';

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
  assert.equal(getRepoIconName({ ID: 'world_lens', Name: '世界透视 (World Lens)', Group: '认知与财富' }), 'globe');
  assert.equal(getRepoIconName({ ID: 'finance_lens', Name: '金融透视 (Finance Lens)', Group: '认知与财富' }), 'landmark');
  assert.equal(getRepoIconName({ ID: 'money_mechanics', Name: '搞钱认知 (Money Mechanics)', Group: '认知与财富' }), 'trending-up');
  assert.equal(getRepoIconName({ ID: 'reliability', Name: '系统可靠性 (Reliability)', Group: '工程与架构' }), 'activity');
  assert.equal(getRepoIconName({ ID: 'product', Name: '产品工程 (Product)', Group: '工程与架构' }), 'layers');
  assert.equal(getRepoIconName({ ID: 'evolution', Name: '架构演进 (Evolution)', Group: '工程与架构' }), 'git-branch');
  assert.equal(getRepoIconName({ ID: 'xdr', Name: '网络安全 (Security & XDR)', Group: '工程与架构' }), 'shield-check');
  assert.equal(getRepoIconName({ ID: 'career', Name: '职业发展 (Career)', Group: '实战与专题' }), 'compass');
  assert.equal(getRepoIconName({ ID: 'research_flow', Name: '专题调研 (Research Flow)', Group: '实战与专题' }), 'telescope');
  assert.equal(getRepoIconName({ ID: 'all-code', Role: 'utility' }), 'folder');
  assert.equal(getRepoIconName({ ID: 'misc', Name: '随笔' }), 'book-open');

  const nineRepoIds = ['world_lens', 'finance_lens', 'money_mechanics', 'reliability', 'product', 'evolution', 'xdr', 'career', 'research_flow'];
  const nineAccents = nineRepoIds.map((ID) => getRepoAccent({ ID }));
  assert.equal(new Set(nineAccents).size, 9, 'all 9 semantic repos should receive distinct non-colliding accents');

  assert.equal(getSpecialDocKind('README.md'), 'readme');
  assert.equal(getSpecialDocKind('dir/readme.markdown'), 'readme');
  assert.equal(getSpecialDocKind('AGENTS.md'), 'agents');
  assert.equal(getSpecialDocKind('sub/CLAUDE.md'), 'agents');
  assert.equal(getSpecialDocKind('2026-note.md'), '');

  const sorted = sortTreeChildrenWithMetaFirst([
    { name: 'chapters', is_dir: true },
    { name: 'AGENTS.md', is_dir: false },
    { name: '01-intro.md', is_dir: false },
    { name: 'README.md', is_dir: false }
  ]);
  assert.deepEqual(sorted.ordered.map((x) => x.name), ['README.md', 'AGENTS.md', 'chapters', '01-intro.md']);
  assert.equal(sorted.specialCount, 2);
  assert.equal(sorted.hasNormalAfter, true);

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

  const deskSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/desk.js'), 'utf8');
  assert.ok(deskSrc.includes('is-global-desk-view') && deskSrc.includes('desk-columns'), 'desk.js must enable auto-collapsed sidebar and asymmetric desk columns');
  assert.ok(dashSrc.includes('monograph-toc-spread') && dashSrc.includes('monographFilterInput') && dashSrc.includes('monograph-ch-toggle'), 'dashboard.js must render two-column TOC spread, inline filter, and in-place chapter expand');
});

test('extractDocExcerpt strips frontmatter, headings, code fences, and formatting cleanly and preserves excerpt on merge', () => {
  const md = [
    '---',
    'title: 信用周期',
    'tags: [macro]',
    '---',
    '# 信用周期与流动性拐点',
    '',
    '```python',
    'pulse = 1 + 1',
    '```',
    '',
    '当名义增长与**真实利率**剪刀差收窄，真正重塑[估值中枢](https://example.com)的往往不是静态利率，而是广义信用扩张斜率的边际拐点。'
  ].join('\n');

  const excerpt = extractDocExcerpt(md, 42);
  assert.equal(excerpt.includes('title:'), false);
  assert.equal(excerpt.includes('pulse ='), false);
  assert.equal(excerpt.includes('**'), false);
  assert.equal(excerpt.includes('https://'), false);
  assert.ok(excerpt.startsWith('当名义增长与真实利率剪刀差收窄'));
  assert.ok(excerpt.endsWith('…'));

  const merged = mergeRecentReadsLists(
    [{ path: '/fin/a.md', name: 'a.md', timestamp: 300 }],
    [{ path: '/fin/a.md', name: 'a.md', excerpt: '首段摘录内容', timestamp: 200 }]
  );
  assert.equal(merged[0].excerpt, '首段摘录内容');
});
