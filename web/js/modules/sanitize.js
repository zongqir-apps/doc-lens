import { escapeHtml } from './utils.js';

/**
 * fixBrokenEmphasis — CommonMark 定界符侧翼判定容错层
 *
 * 修正 AI 生成内容中常见的 emphasis 标记错误，使 markdown-it 能正确识别：
 *   "* text*"  → "*text*"     (开启星号后的空格)
 *   "*text *"  → "*text*"     (闭合星号前的空格)
 *   "** text**" → "**text**"  (strong 版本同理)
 */
export function fixBrokenEmphasis(text) {
  const lines = text.split('\n');
  const result = [];
  let inFencedBlock = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();

    // 围栏代码块开关 (精确匹配开启字符与最小长度，防止嵌套围栏误切换)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFencedBlock) {
        inFencedBlock = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        result.push(line);
        continue;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*$/.test(trimmed.slice(marker.length))) {
        inFencedBlock = false;
        fenceChar = '';
        fenceLen = 0;
        result.push(line);
        continue;
      }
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

    // 严格保护行首列表项标记（如 "* ", "  * ", "- ", "1. "），彻底隔离列表结构符号
    const listMatch = line.match(/^([ \t]*[*+-] +|[ \t]*\d+\. +)/);
    const prefix = listMatch ? listMatch[0] : '';
    const body = listMatch ? line.slice(prefix.length) : line;

    const segments = body.split(/(`{1,2}[^`]+`{1,2})/);
    const fixed = segments.map((seg, idx) => {
      if (idx % 2 === 1) return seg;

      let s = seg;

      // 1. 粗斜体: *** content *** → ***content***
      s = s.replace(/(?<!\*)\*{3}([ \t]*)([\s\S]+?)([ \t]*)\*{3}(?!\*)/g, (match, p1, p2, p3) => {
        const t = p2.trim();
        if (!t || /^\*+$/.test(t)) return match;
        if (!p1 && !p3) return match;
        return `***${t}***`;
      });

      // 2. 粗体: ** content ** → **content**
      s = s.replace(/(?<!\*)\*{2}([ \t]*)([\s\S]+?)([ \t]*)\*{2}(?!\*)/g, (match, p1, p2, p3) => {
        const t = p2.trim();
        if (!t || /^\*+$/.test(t)) return match;
        if (!p1 && !p3) return match;
        return `**${t}**`;
      });

      // 3. 斜体: * content * → *content*（保留乘法运算符 2 * 3 * 4 与通配符 *.js and *.ts）
      s = s.replace(/(?<!\*)\*([ \t]*)([^\n*+=<>]+?)([ \t]*)\*(?!\*)/g, (match, p1, p2, p3, offset, full) => {
        if (!p1 && !p3) return match;
        const t = p2.trim();
        if (!t) return match;
        const prevChar = offset > 0 ? full[offset - 1] : '';
        const nextChar = full[offset + match.length] || '';
        // 两侧均为纯空格的独立星号（如 "2 * 3 * 4"）是算术乘法，不改写
        if (p1 && p3 && /\s/.test(prevChar) && /\s/.test(nextChar)) return match;
        // 闭合星号紧跟文件名后缀且开启星号后无空格（如 "*.js and *.ts"）属于 glob，不改写
        if (!p1 && p3 && /\.[a-z0-9]+$/i.test(nextChar ? full.slice(offset + match.length) : '')) return match;
        return `*${t}*`;
      });

      return s;
    }).join('');

    result.push(prefix + fixed);
  }

  return result.join('\n');
}

export function isSafeHtmlUrl(rawVal, attrName, tagName) {
  if (!rawVal) return false;
  const trimmed = String(rawVal).trim();
  if (!trimmed) return false;
  // 剔除控制字符和空白后检测协议，防止 "java\tscript:" 等绕过，同时拦截 //, /\, \\ 协议相对 URL
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (/^[/\\]{2}/.test(normalized)) return false;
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
    // 仅允许安全的栅格图片 data URI 或同源本地文件夹预览 blob: URL，严禁 data:image/svg+xml
    if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(normalized)) {
      return true;
    }
    if (typeof location !== 'undefined' && location.origin && location.origin !== 'null' && normalized.startsWith('blob:' + location.origin.toLowerCase() + '/')) {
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

// DOMPurify 严格安全配置：禁用 SVG/MathML/表单/样式与任意 data-*，仅保留必要 GFM 与占位属性
export const DOMPURIFY_CONFIG = {
  USE_PROFILES: { html: true },
  ADD_TAGS: ['input'],
  ADD_ATTR: ['target', 'data-math-key', 'data-chart-key', 'data-line'],
  FORBID_TAGS: [
    'script', 'style', 'iframe', 'object', 'embed', 'applet', 'base', 'meta', 'link',
    'form', 'textarea', 'select', 'option', 'button', 'frame', 'frameset',
    'noscript', 'template', 'svg', 'math', 'title', 'xmp', 'noembed', 'noframes'
  ],
  FORBID_ATTR: ['style', 'srcdoc', 'id', 'name'],
  SANITIZE_NAMED_PROPS: true,
  ALLOW_DATA_ATTR: false
};

const hookedPurifyInstances = new WeakSet();

export function configureDomPurifyInstance(purify) {
  if (!purify || typeof purify.addHook !== 'function' || hookedPurifyInstances.has(purify)) {
    return purify;
  }
  hookedPurifyInstances.add(purify);

  // 仅放行 GFM 任务列表 checkbox，其余 <input> 一律剥离，并强制 disabled
  purify.addHook('uponSanitizeElement', (node, data) => {
    if (data && data.tagName === 'input' && node && typeof node.getAttribute === 'function') {
      const inputType = (node.getAttribute('type') || '').toLowerCase();
      if (inputType !== 'checkbox') {
        if (node.parentNode) node.parentNode.removeChild(node);
      }
    }
  });

  // 强制执行严格 URL 协议校验与外链 noopener noreferrer 隔离
  purify.addHook('afterSanitizeAttributes', (node) => {
    if (!node || !node.tagName || typeof node.getAttribute !== 'function') return;
    const tag = node.tagName.toLowerCase();

    if (tag === 'input') {
      const inputType = (node.getAttribute('type') || '').toLowerCase();
      if (inputType !== 'checkbox') {
        if (node.parentNode) node.parentNode.removeChild(node);
        return;
      }
      node.setAttribute('type', 'checkbox');
      node.setAttribute('disabled', '');
    }

    for (const attrName of ['href', 'src', 'poster', 'cite', 'action', 'formaction', 'xlink:href']) {
      if (node.hasAttribute && node.hasAttribute(attrName)) {
        const val = node.getAttribute(attrName);
        if (!isSafeHtmlUrl(val, attrName, tag)) {
          node.removeAttribute(attrName);
        }
      }
    }

    if (node.hasAttribute && node.hasAttribute('srcset')) {
      const srcsetVal = node.getAttribute('srcset') || '';
      const candidates = srcsetVal.split(',').map((s) => s.trim()).filter(Boolean);
      const allSafe = candidates.length > 0 && candidates.every((entry) => {
        const urlToken = entry.split(/\s+/)[0];
        return isSafeHtmlUrl(urlToken, 'src', tag);
      });
      if (!allSafe) {
        node.removeAttribute('srcset');
      }
    }

    if (node.hasAttribute && node.hasAttribute('target')) {
      const targetVal = (node.getAttribute('target') || '').trim();
      if (targetVal !== '_blank' && targetVal !== '_self') {
        node.removeAttribute('target');
      } else if (tag === 'a' && targetVal === '_blank') {
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  });

  return purify;
}

export function sanitizeRenderedHtml(dirtyHtml, customPurify = null) {
  if (!dirtyHtml) return '';
  try {
    const purify = customPurify || (typeof window !== 'undefined' && window.DOMPurify ? window.DOMPurify : null);
    if (purify && typeof purify.sanitize === 'function') {
      configureDomPurifyInstance(purify);
      return purify.sanitize(dirtyHtml, DOMPURIFY_CONFIG);
    }
    // Fail-closed：若 DOMPurify 未就绪，拒绝输出未清洗 HTML，退化为纯转义文本
    return escapeHtml(dirtyHtml);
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
        // 未闭合反引号必须前移游标，杜绝 indexOf 返回当前位置导致的无限死循环 / 标签页 OOM
        parts.push({ code: false, text: line.slice(i, i + ticks) });
        i += ticks;
        continue;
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

// 剥离 Markdown 顶部 YAML Frontmatter 围栏（正常路径由 Go 后端 yaml.v3 解析下发结构化 frontmatter）
export function stripFrontmatterBlock(markdown) {
  if (!markdown || typeof markdown !== 'string') return '';
  const clean = markdown.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/);
  return match ? clean.slice(match[0].length) : markdown;
}

// 兼容兜底：仅用于旧版离线缓存或未携带服务端 frontmatter 字段的场景
export function parseYamlFrontmatter(markdown) {
  if (!markdown || typeof markdown !== 'string') {
    return { frontmatter: null, rawYaml: '', body: markdown || '' };
  }
  const clean = markdown.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/);
  if (!match) {
    return { frontmatter: null, rawYaml: '', body: markdown };
  }

  const rawYaml = match[1];
  const body = clean.slice(match[0].length);
  const data = {};
  const lines = rawYaml.split(/\r?\n/);
  let currentKey = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey && Array.isArray(data[currentKey])) {
      data[currentKey].push(listMatch[1].trim().replace(/^['"](.*)['"]$/, '$1'));
      continue;
    }

    const kvMatch = line.match(/^([a-zA-Z0-9_\u4e00-\u9fa5-]+)\s*:\s*(.*)$/);
    if (kvMatch) {
      const key = kvMatch[1].trim();
      const rawVal = kvMatch[2].trim();
      currentKey = key;
      if (!rawVal) {
        data[key] = [];
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        data[key] = rawVal.slice(1, -1).split(',').map(s => s.trim().replace(/^['"](.*)['"]$/, '$1')).filter(Boolean);
      } else {
        data[key] = rawVal.replace(/^['"](.*)['"]$/, '$1');
      }
    }
  }

  return Object.keys(data).length > 0
    ? { frontmatter: data, rawYaml, body }
    : { frontmatter: null, rawYaml, body };
}
