import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  escapeHtml,
  unescapeHtml,
  safeDecodeURIComponent,
  normalizePath,
  mergeOverlappingPaths,
  cleanDocTitle,
  formatTimeAgo,
  versionedAssetUrl
} from '../../web/js/modules/utils.js';

import {
  sanitizeMindmapTree,
  extractNodeTitle
} from '../../web/js/modules/mindmap.js';

import { normalizeListenQueue } from '../../web/js/modules/listen-queue.js';
import { getFavorites } from '../../web/js/modules/favorites.js';

import {
  DOMPURIFY_CONFIG,
  configureDomPurifyInstance,
  isSafeHtmlUrl,
  sanitizeRenderedHtml,
  extractMathPlaceholders,
  fixBrokenEmphasis,
  stripFrontmatterBlock,
  parseYamlFrontmatter
} from '../../web/js/modules/sanitize.js';

import MarkdownItGitHubAlerts from '../../web/js/modules/markdown-it-github-alerts.js';
import { icon, SVG_ICONS } from '../../web/js/modules/icons.js';
import { state, el, audioState } from '../../web/js/modules/state.js';

const require = createRequire(import.meta.url);

test('core leaf modules load cleanly in Node without DOM/localStorage crashes', () => {
  assert.ok(SVG_ICONS.folder.includes('data-lucide="folder"'));
  assert.ok(icon('folder', { size: 16 }).includes('width="16"'));
  assert.equal(state.authenticated, false);
  assert.equal(typeof el, 'object');
  assert.equal(audioState.voice, 'zh-CN-YunyangNeural');
  assert.ok(typeof formatTimeAgo(Date.now() - 5 * 60 * 1000) === 'string');
});

test('escapeHtml and unescapeHtml handle single quotes and HTML entities', () => {
  const raw = `<a href="x" title='y'>a & b</a>`;
  const escaped = escapeHtml(raw);
  assert.equal(escaped, '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;a &amp; b&lt;/a&gt;');
  assert.equal(unescapeHtml(escaped), raw);
  assert.equal(unescapeHtml('it&#x27;s'), "it's");
});

test('path helpers normalize traversal and deduplicate overlapping segments', () => {
  assert.equal(normalizePath('/a/b/../c//d/./e.md'), '/a/c/d/e.md');
  assert.equal(mergeOverlappingPaths('/product/01-价值篇', '01-价值篇/README.md'), '/product/01-价值篇/README.md');
  assert.equal(safeDecodeURIComponent('100%完成.md'), '100%完成.md');
  assert.equal(cleanDocTitle('01-guide.md'), '01-guide');
});

test('isSafeHtmlUrl blocks XSS protocols and allows safe URLs', () => {
  assert.equal(isSafeHtmlUrl('javascript:alert(1)', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('java\tscript:alert(1)', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('  JaVaScRiPt:alert(1)', 'src', 'img'), false);
  assert.equal(isSafeHtmlUrl('vbscript:msgbox(1)', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('data:text/html,<script>alert(1)</script>', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('data:image/svg+xml;base64,PHN2Zz4=', 'src', 'img'), false);
  assert.equal(isSafeHtmlUrl('//evil.example/x.js', 'src', 'img'), false);

  assert.equal(isSafeHtmlUrl('https://example.com/a?b=1', 'href', 'a'), true);
  assert.equal(isSafeHtmlUrl('mailto:test@example.com', 'href', 'a'), true);
  assert.equal(isSafeHtmlUrl('#section-1', 'href', 'a'), true);
  assert.equal(isSafeHtmlUrl('./assets/架构图 1.png', 'src', 'img'), true);
  assert.equal(isSafeHtmlUrl('images/diagram.png', 'src', 'img'), true);
  assert.equal(isSafeHtmlUrl('data:image/png;base64,iVBORw0KGgo=', 'src', 'img'), true);
  assert.equal(isSafeHtmlUrl('data:image/png;base64,iVBORw0KGgo=', 'href', 'a'), false);
});

test('DOMPurify config and security hooks enforce strict XSS/mXSS boundaries and fail closed', () => {
  assert.equal(DOMPURIFY_CONFIG.ALLOW_DATA_ATTR, false);
  assert.ok(DOMPURIFY_CONFIG.FORBID_TAGS.includes('svg'));
  assert.ok(DOMPURIFY_CONFIG.FORBID_TAGS.includes('noscript'));
  assert.ok(DOMPURIFY_CONFIG.FORBID_TAGS.includes('template'));
  assert.ok(DOMPURIFY_CONFIG.FORBID_ATTR.includes('style'));
  assert.ok(DOMPURIFY_CONFIG.ADD_ATTR.includes('data-math-key'));

  // Fail-closed when DOMPurify is absent
  const failClosed = sanitizeRenderedHtml('<script>alert(1)</script>');
  assert.equal(failClosed, '&lt;script&gt;alert(1)&lt;/script&gt;');

  // Exercise real hook registration and attribute/element enforcement
  const hooks = {};
  const fakePurify = {
    addHook(name, fn) { hooks[name] = fn; },
    sanitize(html, cfg) {
      assert.equal(cfg, DOMPURIFY_CONFIG);
      return html;
    }
  };
  configureDomPurifyInstance(fakePurify);
  assert.equal(typeof hooks.uponSanitizeElement, 'function');
  assert.equal(typeof hooks.afterSanitizeAttributes, 'function');

  // Hook 1: non-checkbox <input> must be detached
  let removed = false;
  const textInput = {
    tagName: 'INPUT',
    getAttribute: (k) => (k === 'type' ? 'text' : null),
    parentNode: { removeChild: () => { removed = true; } }
  };
  hooks.uponSanitizeElement(textInput, { tagName: 'input' });
  assert.equal(removed, true);

  // Hook 2: checkbox <input> forced disabled, unsafe href removed, target=_blank enforces noopener noreferrer
  const attrs = new Map([['href', '//evil.example/phish'], ['target', '_blank']]);
  const anchorNode = {
    tagName: 'A',
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => attrs.get(k) ?? null,
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k)
  };
  hooks.afterSanitizeAttributes(anchorNode);
  assert.equal(attrs.has('href'), false, 'protocol-relative href must be removed');
  assert.equal(attrs.get('rel'), 'noopener noreferrer');

  const cbAttrs = new Map([['type', 'checkbox']]);
  const cbNode = {
    tagName: 'INPUT',
    hasAttribute: (k) => cbAttrs.has(k),
    getAttribute: (k) => cbAttrs.get(k) ?? null,
    setAttribute: (k, v) => cbAttrs.set(k, v),
    removeAttribute: (k) => cbAttrs.delete(k)
  };
  hooks.afterSanitizeAttributes(cbNode);
  assert.equal(cbAttrs.get('disabled'), '');
});

test('markdown-it plugins render GitHub alerts & task lists without corrupting fenced code blocks', () => {
  const MarkdownIt = require('../../web/js/markdown-it.min.js');
  const taskLists = require('../../web/js/markdown-it-task-lists.min.js');

  const md = new MarkdownIt({ html: true, breaks: true, linkify: true, typographer: false });
  md.use(taskLists, { enabled: false });
  md.use(MarkdownItGitHubAlerts, {
    icons: {},
    titles: { note: '', tip: '', important: '', warning: '', caution: '' }
  });
  md.renderer.rules.alert_open = (tokens, idx) => {
    const { title, type } = tokens[idx].meta;
    const inlineHeader = title ? `<p>${md.renderInline(title)}</p>` : '';
    return `<div class="markdown-alert markdown-alert-${type}">${inlineHeader}`;
  };

  const sample = [
    '> [!NOTE]',
    '> 正常提示卡片',
    '',
    '```markdown',
    '> [!WARNING] 代码块里的示例绝不能被解析成 alert div',
    '```',
    '',
    '- [x] 完成项',
    '- [ ] 待办项'
  ].join('\n');

  const out = md.render(sample);
  assert.ok(out.includes('<div class="markdown-alert markdown-alert-note"><p>正常提示卡片</p>'), 'alert should render cleanly');
  assert.ok(out.includes('&gt; [!WARNING] 代码块里的示例绝不能被解析成 alert div'), 'fenced code block alert must remain raw code');
  assert.ok(!out.includes('markdown-alert-warning'), 'fenced code block must not produce warning alert div');
  assert.ok(out.includes('class="task-list-item-checkbox"'), 'task list plugin should render GFM checkboxes');
});

test('extractMathPlaceholders, fixBrokenEmphasis, stripFrontmatterBlock, and parseYamlFrontmatter work cleanly', () => {
  const store = new Map();
  const out = extractMathPlaceholders('Cost is $100 and $200, while $x^2 + y^2 = z^2$ inline.', store);
  assert.ok(out.includes('$100') && out.includes('$200'), 'currency amounts must not be treated as math');
  assert.equal(store.size, 1);
  assert.equal(store.get('0').tex, 'x^2 + y^2 = z^2');

  assert.equal(fixBrokenEmphasis('** bold ** and * italic *'), '**bold** and *italic*');
  assert.equal(stripFrontmatterBlock('---\ntitle: Test\n---\n# Hello').trim(), '# Hello');
  const parsed = parseYamlFrontmatter('---\ntitle: Test\ntags: [a, b]\n---\n# Hello');
  assert.equal(parsed.frontmatter.title, 'Test');
  assert.equal(parsed.body.trim(), '# Hello');
});

test('mindmap sanitizeMindmapTree sanitizes nested nodes and extractNodeTitle strips tags safely', () => {
  const fakePurify = {
    addHook() {},
    sanitize(html) {
      return String(html).replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+="[^"]*"/gi, '');
    }
  };

  const tree = {
    content: '<strong>Root</strong><script>alert(1)</script>',
    children: [
      {
        content: '<img src="x" onerror="alert(2)"><span>Child</span>',
        children: []
      }
    ]
  };
  sanitizeMindmapTree(tree, fakePurify);
  assert.ok(!tree.content.includes('<script>'), 'root script tag must be removed');
  assert.ok(!tree.children[0].content.includes('onerror'), 'nested event handler must be stripped');
  assert.equal(extractNodeTitle({ content: '<b>架构</b> <em>总览</em>' }), '架构 总览');

  // Fail-closed: 未提供 DOMPurify 时必须退化为安全转义文本，绝不放行原始 HTML
  const failClosedTree = { content: '<script>evil()</script>', children: [] };
  sanitizeMindmapTree(failClosedTree, null);
  assert.equal(failClosedTree.content, '&lt;script&gt;evil()&lt;/script&gt;');
});

test('versionedAssetUrl appends content hash once and preserves existing query strings', () => {
  const hashes = { '/js/mermaid.min.js': 'a1b2c3d4', '/css/katex.min.css': 'deadbeef' };
  assert.equal(versionedAssetUrl('/js/mermaid.min.js', hashes), '/js/mermaid.min.js?v=a1b2c3d4');
  assert.equal(versionedAssetUrl('/css/katex.min.css', hashes), '/css/katex.min.css?v=deadbeef');
  assert.equal(versionedAssetUrl('/js/mermaid.min.js?v=manual', hashes), '/js/mermaid.min.js?v=manual');
  assert.equal(versionedAssetUrl('/js/unknown.js', hashes), '/js/unknown.js');
});

test('normalizeListenQueue and getFavorites guard against null JSON payloads', () => {
  assert.deepEqual(normalizeListenQueue(null), { current_id: '', items: [] });
  assert.deepEqual(normalizeListenQueue({ current_id: '', items: null }), { current_id: '', items: [] });
  assert.deepEqual(normalizeListenQueue({ current_id: 'abc', items: [{ id: 'abc' }] }), { current_id: 'abc', items: [{ id: 'abc' }] });

  const prevLS = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => 'null' };
  try {
    assert.deepEqual(getFavorites(), []);
  } finally {
    if (prevLS === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLS;
  }
});
