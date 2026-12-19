import test from 'node:test';
import assert from 'node:assert/strict';

import {
  escapeHtml,
  unescapeHtml,
  safeDecodeURIComponent,
  normalizePath,
  mergeOverlappingPaths,
  cleanDocTitle
} from '../../web/js/modules/utils.js';

import {
  isSafeHtmlUrl,
  sanitizeRenderedHtml,
  extractMathPlaceholders,
  fixBrokenEmphasis,
  parseYamlFrontmatter
} from '../../web/js/modules/sanitize.js';

import { SVG_ICONS } from '../../web/js/modules/icons.js';
import { state, el, audioState } from '../../web/js/modules/state.js';

test('core leaf modules load cleanly in Node without DOM/localStorage crashes', () => {
  assert.ok(SVG_ICONS.folder.includes('<svg'));
  assert.equal(state.authenticated, false);
  assert.equal(typeof el, 'object');
  assert.equal(audioState.voice, 'zh-CN-YunyangNeural');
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
  // Blocked dangerous schemes
  assert.equal(isSafeHtmlUrl('javascript:alert(1)', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('java\tscript:alert(1)', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('  JaVaScRiPt:alert(1)', 'src', 'img'), false);
  assert.equal(isSafeHtmlUrl('vbscript:msgbox(1)', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('data:text/html,<script>alert(1)</script>', 'href', 'a'), false);
  assert.equal(isSafeHtmlUrl('data:image/svg+xml;base64,PHN2Zz4=', 'src', 'img'), false);
  assert.equal(isSafeHtmlUrl('//evil.example/x.js', 'src', 'img'), false);

  // Allowed safe URLs
  assert.equal(isSafeHtmlUrl('https://example.com/a?b=1', 'href', 'a'), true);
  assert.equal(isSafeHtmlUrl('mailto:test@example.com', 'href', 'a'), true);
  assert.equal(isSafeHtmlUrl('#section-1', 'href', 'a'), true);
  assert.equal(isSafeHtmlUrl('./assets/架构图 1.png', 'src', 'img'), true);
  assert.equal(isSafeHtmlUrl('images/diagram.png', 'src', 'img'), true);
  assert.equal(isSafeHtmlUrl('data:image/png;base64,iVBORw0KGgo=', 'src', 'img'), true);
  assert.equal(isSafeHtmlUrl('data:image/png;base64,iVBORw0KGgo=', 'href', 'a'), false);
});

test('sanitizeRenderedHtml drops dangerous tags/mXSS vectors and enforces safe attributes', () => {
  // Minimal DOM implementation to exercise the DOMParser branch deterministically in Node
  class MockNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of child.childNodes) this.childNodes.push(c);
      } else {
        this.childNodes.push(child);
      }
      return child;
    }
  }
  class MockText extends MockNode {
    constructor(val) { super(3); this.nodeValue = val; }
  }
  class MockFragment extends MockNode {
    constructor() { super(11); }
  }
  class MockElement extends MockNode {
    constructor(tag, attrs = []) {
      super(1);
      this.tagName = tag.toUpperCase();
      this.attributes = attrs.map(([name, value]) => ({ name, value }));
    }
    getAttribute(name) {
      const f = this.attributes.find(a => a.name.toLowerCase() === name.toLowerCase());
      return f ? f.value : null;
    }
    setAttribute(name, value) {
      const idx = this.attributes.findIndex(a => a.name.toLowerCase() === name.toLowerCase());
      if (idx >= 0) this.attributes[idx].value = String(value);
      else this.attributes.push({ name, value: String(value) });
    }
    get innerHTML() {
      const ser = (n) => {
        if (n.nodeType === 3) return escapeHtml(n.nodeValue);
        const tag = n.tagName.toLowerCase();
        const attrStr = n.attributes.map(a => ` ${a.name}="${escapeHtml(a.value)}"`).join('');
        const inner = n.childNodes.map(ser).join('');
        return `<${tag}${attrStr}>${inner}</${tag}>`;
      };
      return this.childNodes.map(ser).join('');
    }
  }

  class MockDOMParser {
    parseFromString() {
      const body = new MockElement('body');
      // 1. <script>alert(1)</script>
      const sc = new MockElement('script');
      sc.appendChild(new MockText('alert(1)'));
      body.appendChild(sc);
      // 2. <noscript><p title="</noscript><img src=x onerror=alert(1)>"></p></noscript>
      const ns = new MockElement('noscript');
      ns.appendChild(new MockElement('p', [['title', '</noscript><img src=x onerror=alert(1)>']]));
      body.appendChild(ns);
      // 3. <svg onload="alert(1)"><script>x</script></svg>
      body.appendChild(new MockElement('svg', [['onload', 'alert(1)']]));
      // 4. <template><img src=x onerror=alert(1)></template>
      body.appendChild(new MockElement('template'));
      // 5. <a href="javascript:alert(1)" onclick="evil()" target="_blank">bad</a>
      const badA = new MockElement('a', [['href', 'javascript:alert(1)'], ['onclick', 'evil()'], ['target', '_blank']]);
      badA.appendChild(new MockText('bad'));
      body.appendChild(badA);
      // 6. <a href="https://example.com" target="_blank" style="position:fixed">good</a>
      const goodA = new MockElement('a', [['href', 'https://example.com'], ['target', '_blank'], ['style', 'position:fixed']]);
      goodA.appendChild(new MockText('good'));
      body.appendChild(goodA);
      // 7. GFM task checkbox <input type="checkbox" checked> vs <input type="text">
      body.appendChild(new MockElement('input', [['type', 'checkbox'], ['checked', '']]));
      body.appendChild(new MockElement('input', [['type', 'text'], ['value', 'phish']]));

      const doc = {
        body,
        createElement: (tag) => new MockElement(tag),
        createTextNode: (v) => new MockText(v),
        createDocumentFragment: () => new MockFragment(),
      };
      doc.implementation = { createHTMLDocument: () => doc };
      return doc;
    }
  }

  const clean = sanitizeRenderedHtml('<dummy>', MockDOMParser);
  assert.ok(!clean.includes('<script'), 'script must be dropped');
  assert.ok(!clean.includes('<noscript'), 'noscript mXSS vector must be dropped');
  assert.ok(!clean.includes('<svg'), 'svg must be dropped');
  assert.ok(!clean.includes('<template'), 'template must be dropped');
  assert.ok(!clean.includes('javascript:'), 'javascript: URL must be stripped');
  assert.ok(!clean.includes('onclick'), 'event handlers must be stripped');
  assert.ok(!clean.includes('style='), 'inline style must be stripped');
  assert.ok(!clean.includes('type="text"'), 'non-checkbox input must be dropped');
  assert.ok(clean.includes('href="https://example.com"'), 'safe href must be preserved');
  assert.ok(clean.includes('rel="noopener noreferrer"'), 'target=_blank must enforce noopener noreferrer');
  assert.ok(clean.includes('type="checkbox"') && clean.includes('disabled=""'), 'GFM checkbox preserved as disabled');
});

test('extractMathPlaceholders, fixBrokenEmphasis, and parseYamlFrontmatter work cleanly', () => {
  const store = new Map();
  const out = extractMathPlaceholders('Cost is $100 and $x^2 + y^2 = z^2$ inline.', store);
  assert.ok(out.includes('$100'), 'currency $100 must not be treated as math');
  assert.equal(store.size, 1);
  assert.equal(store.get('0').tex, 'x^2 + y^2 = z^2');

  assert.equal(fixBrokenEmphasis('** bold ** and * italic *'), '**bold** and *italic*');
  const parsed = parseYamlFrontmatter('---\ntitle: Test\ntags: [a, b]\n---\n# Hello');
  assert.equal(parsed.frontmatter.title, 'Test');
  assert.equal(parsed.body.trim(), '# Hello');
});
