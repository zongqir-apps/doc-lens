import { escapeHtml } from './utils.js';

/**
 * fixBrokenEmphasis — CommonMark 定界符侧翼判定容错层
 *
 * 修正 AI 生成内容中常见的 emphasis 标记错误，使 markdown-it 能正确识别：
 *   "* text*"  → "*text*"     (开启星号后的空格)
 *   "*text *"  → "*text*"     (闭合星号前的空格)
 *   "** text**" → "**text**"  (strong 版本同理)
 *
 * 安全排除：
 *   - 行首 `* ` / `- ` / `1. ` 等列表项不动
 *   - `---` / `***` / `___` 水平线不动
 *   - ``` ` ``` 和 ``` `` ``` 行内代码内部不动
 *   - ``` ``` ``` 围栏代码块整段跳过
 */
export function fixBrokenEmphasis(text) {
  const lines = text.split('\n');
  const result = [];
  let inFencedBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();

    // 围栏代码块开关 (``` or ~~~)
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFencedBlock = !inFencedBlock;
      result.push(line);
      continue;
    }
    if (inFencedBlock) {
      result.push(line);
      continue;
    }

    // 水平线不动
    if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(trimmed)) {
      result.push(line);
      continue;
    }

    // 严格保护行首列表项标记（如 "* ", "  * ", "- ", "1. "），彻底隔离列表结构符号，避免被正则误伤
    const listMatch = line.match(/^([ \t]*[*+-] +|[ \t]*\d+\. +)/);
    const prefix = listMatch ? listMatch[0] : '';
    const body = listMatch ? line.slice(prefix.length) : line;

    // 对非代码块行，跳过行内代码段后修复 emphasis 内部首尾空格
    // 策略：按行内代码分割，采用成对定界符匹配，仅修剪内部空格，绝不吞噬定界符外部空格
    const segments = body.split(/(`{1,2}[^`]+`{1,2})/);
    const fixed = segments.map((seg, idx) => {
      // 奇数索引是行内代码匹配，不动
      if (idx % 2 === 1) return seg;

      let s = seg;

      // 1. 粗斜体: *** content *** → ***content***
      s = s.replace(/(?<!\*)\*{3}([ \t]*)([\s\S]+?)([ \t]*)\*{3}(?!\*)/g, (match, p1, p2, p3) => {
        const t = p2.trim();
        if (!t || /^\*+$/.test(t)) return match;
        if (!p1 && !p3) return match;
        return `***${t}***`;
      });

      // 2. 粗体: ** content ** → **content** (修复开启/闭合多余空格，成对处理避免吞噬外部正常空格)
      s = s.replace(/(?<!\*)\*{2}([ \t]*)([\s\S]+?)([ \t]*)\*{2}(?!\*)/g, (match, p1, p2, p3) => {
        const t = p2.trim();
        if (!t || /^\*+$/.test(t)) return match;
        if (!p1 && !p3) return match;
        return `**${t}**`;
      });

      // 3. 斜体: * content * → *content* (仅处理成对且无比较/数学符号的安全斜体)
      s = s.replace(/(?<!\*)\*([ \t]*)([^\n*+=<>]+?)([ \t]*)\*(?!\*)/g, (match, p1, p2, p3) => {
        if (!p1 && !p3) return match;
        const t = p2.trim();
        if (!t) return match;
        return `*${t}*`;
      });

      return s;
    }).join('');

    result.push(prefix + fixed);
  }

  return result.join('\n');
}

// 严格白名单 HTML 清洗器：防黑名单遗漏与 <noscript>/<template>/<svg> 命名空间混淆型 mXSS
const ALLOWED_HTML_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'hr', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'a', 'img', 'strong', 'b', 'em', 'i', 'del', 's', 'ins', 'u', 'sub', 'sup',
  'mark', 'kbd', 'samp', 'var', 'abbr', 'cite', 'q', 'small',
  'span', 'div', 'details', 'summary', 'figure', 'figcaption',
  'section', 'article', 'header', 'footer', 'nav', 'aside',
  'ruby', 'rt', 'rp', 'wbr', 'input'
]);

// 不允许其子节点落盘的危险容器标签（连同子树整体丢弃）
const DROP_SUBTREE_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'applet', 'base', 'meta', 'link',
  'form', 'textarea', 'select', 'option', 'button', 'frame', 'frameset',
  'noscript', 'template', 'svg', 'math', 'title', 'xmp', 'noembed', 'noframes'
]);

const ALLOWED_GLOBAL_ATTRS = new Set([
  'class', 'id', 'title', 'dir', 'lang', 'role', 'aria-label', 'aria-hidden'
]);

const ALLOWED_TAG_ATTRS = {
  a: new Set(['href', 'target', 'rel']),
  img: new Set(['src', 'alt', 'width', 'height', 'loading', 'decoding']),
  th: new Set(['colspan', 'rowspan', 'align', 'valign', 'scope']),
  td: new Set(['colspan', 'rowspan', 'align', 'valign']),
  col: new Set(['span', 'width']),
  colgroup: new Set(['span']),
  ol: new Set(['start', 'reversed', 'type']),
  li: new Set(['value']),
  details: new Set(['open']),
  input: new Set(['type', 'checked', 'disabled'])
};

export function isSafeHtmlUrl(rawVal, attrName, tagName) {
  if (!rawVal) return false;
  const trimmed = String(rawVal).trim();
  if (!trimmed) return false;
  // 剔除控制字符和空白后检测协议，防止 "java\tscript:" 等绕过
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (normalized.startsWith('//')) return false;
  if (normalized.startsWith('#') || normalized.startsWith('/') || normalized.startsWith('./') || normalized.startsWith('../')) {
    return true;
  }
  if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
    return true;
  }
  if (attrName === 'href' && normalized.startsWith('mailto:')) {
    return true;
  }
  if (tagName === 'img' && attrName === 'src') {
    // 仅允许安全的栅格图片 data URI，严禁 data:image/svg+xml 或 data:text/html
    if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(normalized)) {
      return true;
    }
  }
  // 相对文件名（不含冒号协议头）
  const firstColon = normalized.indexOf(':');
  const firstSlash = normalized.indexOf('/');
  const firstQ = normalized.indexOf('?');
  const firstHash = normalized.indexOf('#');
  const firstSep = [firstSlash, firstQ, firstHash].filter(i => i !== -1).sort((a, b) => a - b)[0];
  if (firstColon === -1 || (firstSep !== undefined && firstColon > firstSep)) {
    return true;
  }
  return false;
}

export function sanitizeRenderedHtml(dirtyHtml, customParser = null) {
  if (!dirtyHtml) return '';
  try {
    const ParserCtor = customParser || (typeof DOMParser !== 'undefined' ? DOMParser : null);
    if (!ParserCtor) {
      return escapeHtml(dirtyHtml);
    }
    const parser = new ParserCtor();
    const doc = parser.parseFromString(dirtyHtml, 'text/html');
    const outDoc = doc.implementation && doc.implementation.createHTMLDocument
      ? doc.implementation.createHTMLDocument('')
      : doc;

    const rebuildNode = (srcNode) => {
      if (srcNode.nodeType === 3) {
        return outDoc.createTextNode(srcNode.nodeValue || '');
      }
      if (srcNode.nodeType !== 1) {
        return null;
      }
      const tag = srcNode.tagName.toLowerCase();
      if (DROP_SUBTREE_TAGS.has(tag)) {
        return null;
      }
      if (!ALLOWED_HTML_TAGS.has(tag)) {
        // 未知非危险标签剥壳保留安全文本子树
        const frag = outDoc.createDocumentFragment();
        for (const child of Array.from(srcNode.childNodes || [])) {
          const rebuilt = rebuildNode(child);
          if (rebuilt) frag.appendChild(rebuilt);
        }
        return frag;
      }
      if (tag === 'input') {
        const inputType = (srcNode.getAttribute('type') || '').toLowerCase();
        if (inputType !== 'checkbox') {
          return null;
        }
      }

      const cleanEl = outDoc.createElement(tag);
      const tagAllowed = ALLOWED_TAG_ATTRS[tag];
      for (const attr of Array.from(srcNode.attributes || [])) {
        const name = attr.name.toLowerCase();
        const val = (attr.value || '').trim();
        if (name.startsWith('on') || name === 'style' || name === 'srcdoc') continue;
        const allowed = ALLOWED_GLOBAL_ATTRS.has(name) ||
          (tagAllowed && tagAllowed.has(name)) ||
          name === 'data-math-key' || name === 'data-chart-key' || name === 'data-line';
        if (!allowed) continue;

        if (name === 'href' || name === 'src') {
          if (!isSafeHtmlUrl(val, name, tag)) continue;
        }
        if (name === 'target') {
          if (val !== '_blank' && val !== '_self') continue;
        }
        cleanEl.setAttribute(name, val);
      }

      if (tag === 'input') {
        cleanEl.setAttribute('type', 'checkbox');
        cleanEl.setAttribute('disabled', '');
      }
      if (tag === 'a' && cleanEl.getAttribute('target') === '_blank') {
        cleanEl.setAttribute('rel', 'noopener noreferrer');
      }

      for (const child of Array.from(srcNode.childNodes || [])) {
        const rebuilt = rebuildNode(child);
        if (rebuilt) cleanEl.appendChild(rebuilt);
      }
      return cleanEl;
    };

    const container = outDoc.createElement('div');
    for (const child of Array.from(doc.body.childNodes || [])) {
      const rebuilt = rebuildNode(child);
      if (rebuilt) container.appendChild(rebuilt);
    }
    return container.innerHTML;
  } catch (_) {
    return escapeHtml(dirtyHtml);
  }
}

export function extractMathPlaceholders(markdown, store) {
  if (!markdown || !markdown.includes('$')) return markdown;
  let counter = 0;
  const addMath = (tex, display) => {
    const id = counter++;
    store.set(String(id), { tex, display });
    return display ? `DOCLENSMATHBLOCK${id}END` : `DOCLENSMATHINLINE${id}END`;
  };

  const protectLineMath = (line) => {
    if (!line.includes('$')) return line;
    // 跳过行内代码 `...`
    const parts = [];
    let i = 0;
    const n = line.length;
    while (i < n) {
      if (line[i] === '`') {
        let ticks = 0;
        while (i + ticks < n && line[i + ticks] === '`') ticks++;
        const closeIdx = line.indexOf('`'.repeat(ticks), i + ticks);
        if (closeIdx !== -1) {
          parts.push({ code: true, text: line.slice(i, closeIdx + ticks) });
          i = closeIdx + ticks;
          continue;
        }
      }
      const nextTick = line.indexOf('`', i);
      if (nextTick === -1) {
        parts.push({ code: false, text: line.slice(i) });
        break;
      }
      parts.push({ code: false, text: line.slice(i, nextTick) });
      i = nextTick;
    }

    return parts.map(part => {
      if (part.code || !part.text.includes('$')) return part.text;
      const s = part.text;
      let out = '';
      let p = 0;
      const len = s.length;
      while (p < len) {
        if (s[p] === '\\' && p + 1 < len && s[p + 1] === '$') {
          out += '\\$';
          p += 2;
          continue;
        }
        // 单行块级公式 $$...$$
        if (s[p] === '$' && p + 1 < len && s[p + 1] === '$') {
          let q = p + 2;
          let found = -1;
          while (q + 1 < len) {
            if (s[q] === '\\') { q += 2; continue; }
            if (s[q] === '$' && s[q + 1] === '$') { found = q; break; }
            q++;
          }
          if (found !== -1) {
            const tex = s.slice(p + 2, found).trim();
            if (tex) {
              out += addMath(tex, true);
              p = found + 2;
              continue;
            }
          }
          out += '$$';
          p += 2;
          continue;
        }
        // 行内公式 $...$（遵循 Pandoc/GFM 严格边界，杜绝 $100 或 $10 ~ $20 误匹配）
        if (s[p] === '$') {
          const prev = p > 0 ? s[p - 1] : '';
          const next = p + 1 < len ? s[p + 1] : '';
          if (next && !/\s/.test(next) && next !== '$' && !/\d/.test(prev)) {
            let q = p + 1;
            let found = -1;
            while (q < len) {
              if (s[q] === '\\') { q += 2; continue; }
              if (s[q] === '$') {
                if (q + 1 < len && s[q + 1] === '$') break;
                found = q;
                break;
              }
              q++;
            }
            if (found !== -1 && found > p + 1) {
              const inner = s.slice(p + 1, found);
              const afterClose = found + 1 < len ? s[found + 1] : '';
              if (!/\s/.test(inner[inner.length - 1]) && !/\d/.test(afterClose) && !/^\d[\d,.\s]*$/.test(inner)) {
                out += addMath(inner, false);
                p = found + 1;
                continue;
              }
            }
          }
        }
        out += s[p++];
      }
      return out;
    }).join('');
  };

  const lines = markdown.split('\n');
  const result = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        result.push(line);
        continue;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*$/.test(line.slice(fenceMatch[0].length))) {
        inFence = false;
        result.push(line);
        continue;
      }
    }
    if (inFence) {
      result.push(line);
      continue;
    }

    // 多行块级公式：独立 $$ 起止行（兼容引用块 > $$）
    const openBlockMatch = line.match(/^((?:\s*>\s*)*)\s*\$\$\s*$/);
    if (openBlockMatch) {
      const bqPrefix = openBlockMatch[1] || '';
      const buf = [];
      let endIdx = -1;
      for (let j = idx + 1; j < lines.length; j++) {
        const stripped = bqPrefix ? lines[j].replace(/^(?:\s*>\s*)+/, '') : lines[j];
        if (/^\s*\$\$\s*$/.test(stripped)) {
          endIdx = j;
          break;
        }
        buf.push(stripped);
      }
      if (endIdx !== -1 && buf.join('\n').trim()) {
        result.push(bqPrefix + addMath(buf.join('\n').trim(), true));
        idx = endIdx;
        continue;
      }
    }

    result.push(protectLineMath(line));
  }

  return result.join('\n');
}

// 1. 轻量解析 Markdown 顶部的 YAML Frontmatter（纯原生，零外部依赖，毫秒级解析）
export function parseYamlFrontmatter(markdown) {
  if (!markdown || typeof markdown !== 'string' || !markdown.startsWith('---')) {
    return { frontmatter: null, rawYaml: '', body: markdown || '' };
  }

  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { frontmatter: null, rawYaml: '', body: markdown };
  }

  const rawYaml = match[1];
  const body = markdown.slice(match[0].length);
  const data = {};
  const lines = rawYaml.split(/\r?\n/);
  let currentKey = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // 多行列表项匹配: "  - item" 或 "- item"
    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey && Array.isArray(data[currentKey])) {
      let val = listMatch[1].trim().replace(/^['"](.*)['"]$/, '$1');
      data[currentKey].push(val);
      continue;
    }

    // 键值对匹配: "key: value" 或 "key:"
    const kvMatch = line.match(/^([a-zA-Z0-9_\u4e00-\u9fa5-]+)\s*:\s*(.*)$/);
    if (kvMatch) {
      const key = kvMatch[1].trim();
      let rawVal = kvMatch[2].trim();
      currentKey = key;

      if (!rawVal) {
        data[key] = [];
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        const inner = rawVal.slice(1, -1);
        const items = inner.split(',').map(s => s.trim().replace(/^['"](.*)['"]$/, '$1')).filter(Boolean);
        data[key] = items;
      } else {
        let val = rawVal.replace(/^['"](.*)['"]$/, '$1');
        data[key] = val;
      }
    }
  }

  if (Object.keys(data).length === 0) {
    return { frontmatter: null, rawYaml, body };
  }

  return { frontmatter: data, rawYaml, body };
}
