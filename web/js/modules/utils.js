export function getStoredThemeMode() {
  try {
    const mode = localStorage.getItem('doc_lens_theme_mode');
    if (mode === 'system' || mode === 'light' || mode === 'dark') return mode;
    const legacy = localStorage.getItem('doc_lens_theme');
    if (legacy === 'light' || legacy === 'dark') return legacy;
    return 'system';
  } catch (e) {
    return 'system';
  }
}

export function resolveEffectiveTheme(mode) {
  if (mode === 'light' || mode === 'dark') return mode;
  try {
    return (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
      ? 'dark'
      : 'light';
  } catch (e) {
    return 'dark';
  }
}

export function getStoredTheme() {
  return resolveEffectiveTheme(getStoredThemeMode());
}

export function estimateReadingStats(content) {
  if (!content || typeof content !== 'string') return { chars: 0, minutes: 1 };
  // 剥离 YAML frontmatter、代码块与 Markdown 符号，得到真实可读文本量
  const stripped = content
    .replace(/^---[\s\S]*?---\s*/, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|-]+/g, ' ');
  const cjkCount = (stripped.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || []).length;
  const latinWords = (stripped.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  const totalUnits = cjkCount + latinWords;
  // 按中文 350 字/分钟 + 英文 220 词/分钟估算深度阅读时长
  const minutes = Math.max(1, Math.round(cjkCount / 350 + latinWords / 220));
  return { chars: totalUnits, minutes };
}

// 安全的 URL 解码器，彻底解决文件名包含 %（如 100%完成.md）、非法转义字符时抛出 URI malformed 导致页面无响应的问题
export function safeDecodeURIComponent(str) {
  if (!str || typeof str !== 'string') return str || '';
  try {
    return decodeURIComponent(str);
  } catch (e) {
    try {
      // 将未正确配对的单个裸百分号转义为 %25 后再次尝试解码
      return decodeURIComponent(str.replace(/%(?![0-9a-fA-F]{2})/g, '%25'));
    } catch (_) {
      return str;
    }
  }
}

let customClipboardProvider = null;

export function setClipboardProvider(fn) {
  customClipboardProvider = typeof fn === 'function' ? fn : null;
}

// 跨平台与跨网络协议(HTTP/HTTPS)剪贴板复制工具，含移动端/局域网降级支持
export async function copyTextToClipboard(text) {
  if (!text) return false;
  if (customClipboardProvider) {
    return Boolean(await customClipboardProvider(text));
  }
  // 优先尝试标准 Clipboard API（仅在 HTTPS 或 localhost 等安全上下文生效）
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // Fallback below
    }
  }
  // 降级方案：创建不可见 textarea 使用 document.execCommand('copy')，兼容 HTTP 局域网及各类移动端浏览器
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.width = '2em';
    ta.style.height = '2em';
    ta.style.padding = '0';
    ta.style.border = 'none';
    ta.style.outline = 'none';
    ta.style.boxShadow = 'none';
    ta.style.background = 'transparent';
    ta.setAttribute('readonly', '');
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const successful = document.execCommand('copy');
    document.body.removeChild(ta);
    return !!successful;
  } catch (err) {
    return false;
  }
}

const relativeTimeFormatterCache = new Map();

function getRelativeTimeFormatter(lang) {
  if (typeof Intl === 'undefined' || typeof Intl.RelativeTimeFormat !== 'function') return null;
  if (!relativeTimeFormatterCache.has(lang)) {
    try {
      relativeTimeFormatterCache.set(lang, new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'narrow' }));
    } catch (_) {
      return null;
    }
  }
  return relativeTimeFormatterCache.get(lang);
}

export function formatTimeAgo(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '-';
  const diff = Math.floor((Date.now() - ms) / 1000);
  const curLang = (typeof window !== 'undefined' && window.i18n && window.i18n.getLang) ? window.i18n.getLang() : 'zh-CN';
  const t = typeof window !== 'undefined' ? window.t : null;
  if (diff < 60) return t ? t('time.justNow') : '刚刚';

  const rtf = getRelativeTimeFormatter(curLang);
  if (diff < 3600) {
    const mins = Math.floor(diff / 60);
    return rtf ? rtf.format(-mins, 'minute') : (t ? t('time.minutesAgo', { min: mins }) : `${mins}分钟前`);
  }
  if (diff < 86400) {
    const hours = Math.floor(diff / 3600);
    return rtf ? rtf.format(-hours, 'hour') : (t ? t('time.hoursAgo', { hours }) : `${hours}小时前`);
  }
  if (diff < 86400 * 30) {
    const days = Math.floor(diff / 86400);
    return rtf ? rtf.format(-days, 'day') : (t ? t('time.daysAgo', { days }) : `${days}天前`);
  }
  return new Date(ms).toLocaleDateString([curLang], { month: 'numeric', day: 'numeric' });
}

export function joinRoute(prefix, relPath) {
  const cleanPrefix = String(prefix || '').replace(/^\/+|\/+$/g, '');
  const cleanRel = String(relPath || '').replace(/^\/+/, '');
  if (!cleanPrefix && !cleanRel) return '/';
  if (!cleanPrefix) return '/' + cleanRel;
  if (!cleanRel) return '/' + cleanPrefix;
  return `/${cleanPrefix}/${cleanRel}`;
}

export function encodeRoutePath(routePath) {
  if (!routePath || typeof routePath !== 'string') return '';
  const isAbs = routePath.startsWith('/');
  const encoded = routePath
    .split('/')
    .filter((seg, idx) => seg !== '' || (idx === 0 && !isAbs))
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return isAbs ? '/' + encoded : encoded;
}

export function cleanDocTitle(name) {
  if (!name) return '';
  return name.replace(/\.(md|markdown|mdown)$/i, '');
}

// 路径规范化函数：解析 . 与 ..，消除双斜杠，返回标准绝对路径
export function normalizePath(pathStr) {
  if (!pathStr) return '/';
  const isAbs = pathStr.startsWith('/');
  const parts = pathStr.split('/');
  const stack = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(p);
    }
  }
  const res = stack.join('/');
  return isAbs ? '/' + res : (res || '.');
}

// 智能路径重叠拼接：如果 dirRoute 后缀与 relPath 前缀重叠，自动消除重复段
// 例如 dirRoute = "/product/01-价值篇", relPath = "01-价值篇/README.md" -> "/product/01-价值篇/README.md"
export function mergeOverlappingPaths(dirRoute, relPath) {
  const cleanDir = (dirRoute || '').replace(/^\/+|\/+$/g, '');
  const cleanRel = (relPath || '').replace(/^\/+|\/+$/g, '');
  if (!cleanDir) return '/' + cleanRel;
  if (!cleanRel) return '/' + cleanDir;

  const dirParts = cleanDir.split('/').filter(Boolean);
  const relParts = cleanRel.split('/').filter(Boolean);

  // 从最大可能重叠长度开始向下贪婪匹配
  const maxOverlap = Math.min(dirParts.length, relParts.length);
  for (let k = maxOverlap; k > 0; k--) {
    let isOverlap = true;
    for (let i = 0; i < k; i++) {
      if (dirParts[dirParts.length - k + i] !== relParts[i]) {
        isOverlap = false;
        break;
      }
    }
    if (isOverlap) {
      return '/' + dirParts.concat(relParts.slice(k)).join('/');
    }
  }

  return '/' + dirParts.concat(relParts).join('/');
}

export function formatStorageBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

export function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function unescapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&amp;/g, '&');
}

let cachedAssetHashes = null;

function readEmbeddedAssetHashes() {
  if (cachedAssetHashes !== null) return cachedAssetHashes;
  cachedAssetHashes = {};
  if (typeof document === 'undefined') return cachedAssetHashes;
  const meta = document.querySelector('meta[name="doclens-asset-hashes"]');
  const raw = meta ? meta.getAttribute('content') : '';
  if (!raw || raw.startsWith('__DOCLENS_')) return cachedAssetHashes;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      cachedAssetHashes = parsed;
    }
  } catch (_) {}
  return cachedAssetHashes;
}

// 为懒加载第三方库自动附加服务端编译期内容哈希 (?v=)，避免升级后被 immutable 强缓存锁死
export function versionedAssetUrl(assetPath, hashMapOverride = null) {
  if (!assetPath || typeof assetPath !== 'string') return '';
  if (assetPath.includes('?')) return assetPath;
  const hashes = hashMapOverride && typeof hashMapOverride === 'object'
    ? hashMapOverride
    : readEmbeddedAssetHashes();
  const h = hashes[assetPath];
  return h ? `${assetPath}?v=${encodeURIComponent(h)}` : assetPath;
}

// 从 Markdown 正文提取首段纯文本摘录（用于全局书桌「继续阅读」上下文预览）
export function extractDocExcerpt(markdown, maxLen = 110) {
  const raw = String(markdown || '');
  if (!raw.trim()) return '';
  let body = raw.replace(/^\uFEFF/, '');
  // 剥离 YAML Frontmatter
  body = body.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  // 剔除围栏代码块与多行公式块
  body = body.replace(/```[\s\S]*?```/g, '\n').replace(/~~~[\s\S]*?~~~/g, '\n').replace(/\$\$[\s\S]*?\$\$/g, '\n');

  const lines = body.split(/\r?\n/);
  const proseParts = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (proseParts.length > 0 && proseParts.join(' ').length >= 36) break;
      continue;
    }
    // 跳过标题、分割线、表格、纯图片、HTML 注释/标签、Alert 标记
    if (/^(#{1,6}\s|[-*_]{3,}$|\||!\[|<!--|<\/?[a-z]|>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])/i.test(line)) {
      if (proseParts.length > 0 && proseParts.join(' ').length >= 36) break;
      continue;
    }
    const cleaned = line
      .replace(/^>\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(\*\*|__|\*|_|~~)/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 4) continue;
    proseParts.push(cleaned);
    if (proseParts.join(' ').length >= maxLen + 20) break;
  }

  const joined = proseParts.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return '';
  const chars = Array.from(joined);
  if (chars.length <= maxLen) return joined;
  return chars.slice(0, maxLen).join('').replace(/[，。、；：,.;:\s]+$/, '') + '…';
}

export function canUseNativeShare() {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export async function shareViaSystem({ title = '', text = '', url = '', files = null } = {}) {
  if (!canUseNativeShare()) return { ok: false, unsupported: true };
  const payload = {};
  if (title) payload.title = String(title);
  if (text) payload.text = String(text);
  if (url) payload.url = String(url);
  if (Array.isArray(files) && files.length > 0 && typeof navigator.canShare === 'function') {
    try {
      if (navigator.canShare({ files })) payload.files = files;
    } catch (_) {}
  }
  try {
    await navigator.share(payload);
    return { ok: true };
  } catch (err) {
    if (err && err.name === 'AbortError') return { ok: false, cancelled: true };
    return { ok: false, error: err };
  }
}

export function resolveLastReadRoute(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  if (!storage || typeof storage.getItem !== 'function') return '';
  try {
    const raw = storage.getItem('doc_lens_recent_reads');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sorted = [...parsed]
          .filter((item) => item && typeof item.path === 'string' && item.path && item.path !== '/')
          .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        if (sorted.length > 0) return sorted[0].path;
      }
    }
  } catch (_) {}
  try {
    const lastRepo = storage.getItem('doc_lens_last_repo');
    if (lastRepo) {
      const lastActive = storage.getItem('doc_lens_last_active_' + lastRepo);
      if (lastActive && lastActive !== '/') return lastActive;
    }
  } catch (_) {}
  return '';
}
