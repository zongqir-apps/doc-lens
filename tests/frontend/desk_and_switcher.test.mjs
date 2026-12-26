import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractAgentSkillsFromTree, extractChaptersFromTree, extractRootSpecialDocs } from '../../web/js/modules/dashboard.js';
import {
  LINEAR_SPINE_PALETTE,
  deriveSkillDisplayName,
  getRepoAccent,
  getRepoIconName,
  getSpecialDocKind,
  groupLibraryRepos,
  isAgentMetaDirName,
  isDocVeryFresh,
  isMetaDocName,
  isRepoFresh,
  isSkillDocPath,
  isUtilityRepo,
  matchesRepoQuery,
  parseRepoDisplay,
  resolveDocDisplayTitle,
  shouldUseGlobalDesk,
  sortTreeChildrenWithMetaFirst
} from '../../web/js/modules/repo-meta.js';
import {
  filterTreeNodes,
  findTreeNodeByPath,
  hasTruncatedDescendants,
  mergeFetchedSubtree,
  shouldUseLazySubtree
} from '../../web/js/modules/tree-helpers.js';
import { mergeRecentReadsLists } from '../../web/js/modules/user-state.js';
import { extractDocExcerpt } from '../../web/js/modules/utils.js';
import { computeWorkspaceSwitcherRect } from '../../web/js/modules/workspace-switcher.js';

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

  assert.equal(isAgentMetaDirName('.agents'), true);
  assert.equal(isAgentMetaDirName('.agent'), true);
  assert.equal(isAgentMetaDirName('.git'), false);

  assert.equal(isMetaDocName('README.md'), true);
  assert.equal(isMetaDocName('dir/AGENTS.md'), true);
  assert.equal(isMetaDocName('SKILL.md'), true);
  assert.equal(isMetaDocName('.agents/skills/a/references/guide.md'), true);
  assert.equal(isMetaDocName('sub/.agent/foo.md'), true);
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

test('workspace switcher anchors directly below top header trigger on desktop and mobile (never bottom-sheet)', () => {
  // Desktop WCO (38px header, trigger at left=182, bottom=34)
  const wco = computeWorkspaceSwitcherRect({
    triggerRect: { left: 182, bottom: 34, width: 112, height: 30 },
    viewportWidth: 1440,
    viewportHeight: 900
  });
  assert.equal(wco.left, 182);
  assert.equal(wco.top, 40);
  assert.equal(wco.width, 356);
  assert.equal(wco.maxHeight, 650);

  // Desktop narrow viewport clamps left safely inside viewport
  const narrowDesk = computeWorkspaceSwitcherRect({
    triggerRect: { left: 600, bottom: 42, width: 112, height: 30 },
    viewportWidth: 820,
    viewportHeight: 620
  });
  assert.equal(narrowDesk.left, 820 - 356 - 12);
  assert.equal(narrowDesk.top, 48);
  assert.equal(narrowDesk.maxHeight, 620 - 48 - 16);

  // Mobile portrait (390x844) unfolds downward directly under header with 10px side inset
  const mobile = computeWorkspaceSwitcherRect({
    triggerRect: { left: 92, bottom: 42, width: 108, height: 30 },
    viewportWidth: 390,
    viewportHeight: 844
  });
  assert.equal(mobile.left, 10);
  assert.equal(mobile.top, 48);
  assert.equal(mobile.width, 370);
  assert.equal(mobile.maxHeight, 560);

  // Mobile with soft keyboard open shrinks maxHeight cleanly above keyboard
  const mobileKbd = computeWorkspaceSwitcherRect({
    triggerRect: { left: 92, bottom: 42, width: 108, height: 30 },
    viewportWidth: 390,
    viewportHeight: 420
  });
  assert.equal(mobileKbd.top, 48);
  assert.equal(mobileKbd.maxHeight, 420 - 48 - 14);

  // Static regression guards: no .bottom-sheet-card hijack, no bottom alignment, no bottom-sheet swipe handler
  const html = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  const wsIdx = html.indexOf('id="workspaceSwitcherModal"');
  const wsSlice = html.slice(wsIdx, wsIdx + 420);
  assert.equal(wsSlice.includes('bottom-sheet-card'), false, 'workspaceSwitcherModal must not inherit bottom-sheet-card fixed-bottom positioning');
  assert.equal(wsSlice.includes('drag-handle'), false, 'top-anchored workspaceSwitcherModal must not render bottom-sheet drag-handle');

  const switcherCss = fs.readFileSync(path.join(repoRoot, 'web/css/13a-workspace-switcher.css'), 'utf8');
  assert.ok(switcherCss.includes('bottom: auto;') && switcherCss.includes('translateY(-6px)'), '13a-workspace-switcher.css must top-anchor and unfold downward');
  assert.equal(switcherCss.includes('align-items: flex-end;'), false, '13a-workspace-switcher.css must not push workspace switcher to bottom');
  assert.ok(switcherCss.includes('background: transparent;'), 'desktop workspace switcher overlay must stay transparent without screen blur');

  const mobileJs = fs.readFileSync(path.join(repoRoot, 'web/js/modules/pwa-mobile.js'), 'utf8');
  assert.equal(mobileJs.includes("overlayId: 'workspaceSwitcherModal'"), false, 'pwa-mobile.js must not bind bottom-sheet swipe-down to top-anchored workspaceSwitcherModal');
});

test('monograph chapter extraction deduplicates hero-promoted README/AGENTS and unwraps wrapper folders purely by tree topology', () => {
  // 1. Repo with sole branch wrapper (like world_lens: 专题 has 3+ subdirs, siblings are flat) + root README/AGENTS
  const worldTree = {
    children: [
      { name: 'README.md', path: 'README.md', is_dir: false },
      { name: 'AGENTS.md', path: 'AGENTS.md', is_dir: false },
      {
        name: '任意容器名',
        path: '任意容器名',
        is_dir: true,
        children: [
          { name: '1_章一', path: '任意容器名/1_章一', is_dir: true, children: [{ name: 'a.md', path: '任意容器名/1_章一/a.md', is_dir: false }] },
          { name: '2_章二', path: '任意容器名/2_章二', is_dir: true, children: [{ name: 'b.md', path: '任意容器名/2_章二/b.md', is_dir: false }] },
          { name: '3_章三', path: '任意容器名/3_章三', is_dir: true, children: [{ name: 'c.md', path: '任意容器名/3_章三/c.md', is_dir: false }] }
        ]
      },
      { name: '随笔', path: '随笔', is_dir: true, children: [{ name: 'd.md', path: '随笔/d.md', is_dir: false }] }
    ]
  };
  const worldSpecial = extractRootSpecialDocs(worldTree, '/world');
  assert.deepEqual(worldSpecial.map((d) => d.name), ['README.md', 'AGENTS.md']);
  const worldChapters = extractChaptersFromTree(worldTree, '/world', {
    excludeRootPaths: new Set(worldSpecial.map((d) => d.path)),
    rootChapterLabel: '根目录文档'
  });
  assert.deepEqual(worldChapters.map((c) => c.name), ['1_章一', '2_章二', '3_章三', '随笔']);

  // 2. Single wrapper folder (like vault/ or docs/) unwraps without hardcoded folder names; extra root doc appended at end
  const vaultTree = {
    children: [
      { name: 'README.md', path: 'README.md', is_dir: false },
      { name: 'NOW.md', path: 'NOW.md', is_dir: false },
      {
        name: 'vault',
        path: 'vault',
        is_dir: true,
        children: [
          { name: 'topic-a', path: 'vault/topic-a', is_dir: true, children: [{ name: 'r1.md', path: 'vault/topic-a/r1.md', is_dir: false }] },
          { name: 'topic-b', path: 'vault/topic-b', is_dir: true, children: [{ name: 'r2.md', path: 'vault/topic-b/r2.md', is_dir: false }] }
        ]
      }
    ]
  };
  const vaultSpecial = extractRootSpecialDocs(vaultTree, '/rf');
  const vaultChapters = extractChaptersFromTree(vaultTree, '/rf', {
    excludeRootPaths: new Set(vaultSpecial.map((d) => d.path)),
    rootChapterLabel: '根目录文档'
  });
  assert.deepEqual(vaultChapters.map((c) => c.name), ['topic-a', 'topic-b', '根目录文档']);
  assert.deepEqual(vaultChapters[2].docs.map((d) => d.rawName), ['NOW.md']);

  // 3. Peer top-level dirs that each contain subdirs (like reliability) must NOT be unwrapped
  const peerTree = {
    children: [
      { name: 'README.md', path: 'README.md', is_dir: false },
      {
        name: '01-runtime',
        path: '01-runtime',
        is_dir: true,
        children: [
          { name: 'go', path: '01-runtime/go', is_dir: true, children: [{ name: 'g.md', path: '01-runtime/go/g.md', is_dir: false }] },
          { name: 'py', path: '01-runtime/py', is_dir: true, children: [{ name: 'p.md', path: '01-runtime/py/p.md', is_dir: false }] }
        ]
      },
      {
        name: '02-platform',
        path: '02-platform',
        is_dir: true,
        children: [
          { name: 'k8s', path: '02-platform/k8s', is_dir: true, children: [{ name: 'k.md', path: '02-platform/k8s/k.md', is_dir: false }] }
        ]
      }
    ]
  };
  const peerSpecial = extractRootSpecialDocs(peerTree, '/rel');
  const peerChapters = extractChaptersFromTree(peerTree, '/rel', {
    excludeRootPaths: new Set(peerSpecial.map((d) => d.path)),
    rootChapterLabel: '根目录文档'
  });
  assert.deepEqual(peerChapters.map((c) => c.name), ['01-runtime', '02-platform']);

  // 4. Static guard: dashboard.js must not hardcode folder names '专题' / 'chapters' / 'docs'
  const dashSrc = fs.readFileSync(path.join(repoRoot, 'web/js/modules/dashboard.js'), 'utf8');
  assert.equal(dashSrc.includes("node.name === '专题'"), false, 'dashboard.js must not hardcode wrapper directory names');

  // 5. .agents directory must not break wrapper unwrapping, and pure-.agents repos fall back cleanly
  const worldWithAgent = {
    children: [
      ...worldTree.children,
      {
        name: '.agents',
        path: '.agents',
        is_dir: true,
        children: [
          { name: 'skills', path: '.agents/skills', is_dir: true, children: [{ name: 'SKILL.md', path: '.agents/skills/SKILL.md', is_dir: false }] }
        ]
      }
    ]
  };
  assert.deepEqual(
    extractChaptersFromTree(worldWithAgent, '/world', {
      excludeRootPaths: new Set(worldSpecial.map((d) => d.path)),
      rootChapterLabel: '根目录文档'
    }).map((c) => c.name),
    ['1_章一', '2_章二', '3_章三', '随笔']
  );

  const pureAgentTree = {
    children: [
      {
        name: '.agents',
        path: '.agents',
        is_dir: true,
        children: [
          { name: 'skills', path: '.agents/skills', is_dir: true, children: [{ name: 'SKILL.md', path: '.agents/skills/SKILL.md', is_dir: false }] }
        ]
      }
    ]
  };
  assert.deepEqual(
    extractChaptersFromTree(pureAgentTree, '/agent', { rootChapterLabel: '根目录文档' }).map((c) => c.name),
    ['.agents']
  );
  assert.deepEqual(
    extractChaptersFromTree(pureAgentTree, '/agent', { rootChapterLabel: '根目录文档', includeAgentFallback: false }),
    []
  );
});

test('extractAgentSkillsFromTree extracts, names, and sorts .agents/.agent skill entries ahead of reference docs', () => {
  const tree = {
    children: [
      { name: 'README.md', path: 'README.md', is_dir: false },
      {
        name: '.agents',
        path: '.agents',
        is_dir: true,
        children: [
          { name: 'hooks.json', path: '.agents/hooks.json', is_dir: false },
          {
            name: 'scripts',
            path: '.agents/scripts',
            is_dir: true,
            children: [{ name: 'fix.py', path: '.agents/scripts/fix.py', is_dir: false }]
          },
          {
            name: 'skills',
            path: '.agents/skills',
            is_dir: true,
            children: [
              {
                name: 'policy-decoder',
                path: '.agents/skills/policy-decoder',
                is_dir: true,
                children: [
                  { name: 'SKILL.md', path: '.agents/skills/policy-decoder/SKILL.md', is_dir: false, mod_time: 100 }
                ]
              },
              {
                name: 'kb-explore',
                path: '.agents/skills/kb-explore',
                is_dir: true,
                children: [
                  {
                    name: 'references',
                    path: '.agents/skills/kb-explore/references',
                    is_dir: true,
                    children: [
                      { name: 'lenses.md', path: '.agents/skills/kb-explore/references/lenses.md', is_dir: false, mod_time: 120 }
                    ]
                  },
                  { name: 'SKILL.md', path: '.agents/skills/kb-explore/SKILL.md', is_dir: false, mod_time: 110 }
                ]
              }
            ]
          }
        ]
      }
    ]
  };

  const extracted = extractAgentSkillsFromTree(tree, '/world_lens');
  assert.equal(extracted.skillCount, 2);
  assert.equal(extracted.dirLabel, '.agents/skills');
  assert.deepEqual(
    extracted.docs.map((d) => ({ name: d.name, isSkillEntry: d.isSkillEntry, kind: d.kind, route: d.fullRoute })),
    [
      { name: 'kb-explore', isSkillEntry: true, kind: 'skill', route: '/world_lens/.agents/skills/kb-explore/SKILL.md' },
      { name: 'policy-decoder', isSkillEntry: true, kind: 'skill', route: '/world_lens/.agents/skills/policy-decoder/SKILL.md' },
      { name: 'kb-explore / lenses', isSkillEntry: false, kind: 'ref', route: '/world_lens/.agents/skills/kb-explore/references/lenses.md' }
    ]
  );

  // Empty when repo has no .agents / .agent directory
  const noSkills = extractAgentSkillsFromTree({ children: [{ name: 'README.md', path: 'README.md', is_dir: false }] }, '/fin');
  assert.deepEqual(noSkills.docs, []);
  assert.equal(noSkills.skillCount, 0);
});

test('SKILL.md semantic display title resolution and utility lazy subtree helpers', () => {
  assert.equal(getSpecialDocKind('SKILL.md'), 'skill');
  assert.equal(isSkillDocPath('.agents/skills/policy-decoder/SKILL.md'), true);
  assert.equal(deriveSkillDisplayName('/world_lens/.agents/skills/policy-decoder/SKILL.md'), 'policy-decoder');
  assert.equal(deriveSkillDisplayName('.agents/skills/nested/sub/SKILL.md'), 'nested / sub');
  assert.equal(resolveDocDisplayTitle('SKILL.md', '/world_lens/.agents/skills/policy-decoder/SKILL.md'), 'policy-decoder');
  assert.equal(resolveDocDisplayTitle('SKILL', '/world_lens/.agents/skills/policy-decoder/SKILL.md'), 'policy-decoder');
  assert.equal(
    resolveDocDisplayTitle('SKILL.md', '/world_lens/.agents/skills/foo/SKILL.md', { name: 'custom-skill' }),
    'custom-skill'
  );
  assert.equal(resolveDocDisplayTitle('01_guide.md', '/kb/01_guide.md', { title: 'Guide Title' }), 'Guide Title');

  assert.equal(shouldUseLazySubtree({ ID: 'all-code', Role: 'utility' }, { isStaticMode: false, isLocalFolder: false, isShareMode: false }), true);
  assert.equal(shouldUseLazySubtree({ ID: 'all-code', Role: 'utility' }, { isStaticMode: true }), false);
  assert.equal(shouldUseLazySubtree({ ID: 'kb', Role: '' }, {}), false);

  const prunedRoot = {
    name: 'Code Root',
    path: '',
    is_dir: true,
    children: [
      {
        name: 'tool',
        path: 'tool',
        is_dir: true,
        has_children: true,
        children: [
          { name: 'doc-lens', path: 'tool/doc-lens', is_dir: true, has_children: true, children_truncated: true }
        ]
      }
    ]
  };
  assert.equal(hasTruncatedDescendants(prunedRoot), true);
  const target = findTreeNodeByPath(prunedRoot, 'tool/doc-lens');
  assert.equal(target?.path, 'tool/doc-lens');
  mergeFetchedSubtree(target, {
    name: 'doc-lens',
    path: 'tool/doc-lens',
    is_dir: true,
    children: [{ name: 'README.md', path: 'tool/doc-lens/README.md', is_dir: false }]
  });
  assert.equal(target.children_truncated, false);
  assert.equal(hasTruncatedDescendants(prunedRoot), false);
  const filtered = filterTreeNodes(prunedRoot, 'readme');
  assert.equal(filtered?.children?.[0]?.children?.[0]?.children?.[0]?.name, 'README.md');
});
