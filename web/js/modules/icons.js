// ==========================================================================
// DocLens 统一矢量图标组件 (<dl-icon>) 与单源图标注册表
// - Light DOM Custom Element：兼容所有现有 CSS 继承/悬停变色规则，零构建零外部依赖
// - 强约束尺寸：始终输出显式 width/height，杜绝 flex 容器下 SVG 撑爆回归
// ==========================================================================

const SAFE_COLOR_RE = /^(currentColor|none|#[0-9a-fA-F]{3,8}|var\(--[a-zA-Z0-9_-]+\)|rgba?\([\d.,\s%]+\))$/;

export const ICON_DEFS = {
  // 品牌与导航
  'brand-logo': {
    strokeWidth: 2.1,
    body: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" fill="rgba(255,255,255,0.2)"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" fill="rgba(255,255,255,0.36)"></path>'
  },
  'menu': '<line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line>',
  'list': '<line x1="4" y1="6" x2="20" y2="6"></line><line x1="4" y1="12" x2="20" y2="12"></line><line x1="4" y1="18" x2="20" y2="18"></line>',
  'home': '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline>',
  'chevron-left': '<polyline points="15 18 9 12 15 6"></polyline>',
  'chevron-right': { strokeWidth: 2.5, body: '<polyline points="9 18 15 12 9 6"></polyline>' },
  'chevron-down': { strokeWidth: 2.5, body: '<polyline points="6 9 12 15 18 9"></polyline>' },
  'chevron-up': { strokeWidth: 2.2, body: '<polyline points="18 15 12 9 6 15"></polyline>' },
  'chevrons-left': { strokeWidth: 2.2, body: '<polyline points="11 17 6 12 11 7"></polyline><polyline points="18 17 13 12 18 7"></polyline>' },
  'chevrons-right': { strokeWidth: 2.2, body: '<polyline points="13 17 18 12 13 7"></polyline><polyline points="6 17 11 12 6 7"></polyline>' },
  'arrow-left': { strokeWidth: 2.5, body: '<line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline>' },
  'arrow-right': { strokeWidth: 2.5, body: '<line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline>' },
  'maximize': '<polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line>',
  'minimize': '<polyline points="4 14 10 14 10 20"></polyline><polyline points="20 10 14 10 14 4"></polyline><line x1="14" y1="10" x2="21" y2="3"></line><line x1="3" y1="21" x2="10" y2="14"></line>',
  'external-link': '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line>',
  'direction-horizontal': { strokeWidth: 2.2, body: '<path d="M7 8l-4 4 4 4M3 12h14M21 5v14"/>' },
  'direction-vertical': { strokeWidth: 2.2, body: '<path d="M8 7l4-4 4 4M12 3v14M5 21h14"/>' },

  // 文件、目录与知识库
  'folder': '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>',
  'folder-open': '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path><line x1="2" y1="10" x2="22" y2="10"></line>',
  'repo': '<line x1="6" y1="3" x2="6" y2="15"></line><circle cx="18" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><path d="M18 9a9 9 0 0 1-9 9"></path>',
  'book': '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>',
  'book-open': '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path>',
  'markdown': { strokeWidth: 1.8, body: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="13" y1="17" x2="8" y2="17"></line><line x1="10" y1="9" x2="8" y2="9"></line>' },
  'file': { strokeWidth: 1.8, body: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline>' },
  'pdf': { strokeWidth: 1.8, body: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline><path d="M8 16v-4h1.5a1.5 1.5 0 0 1 0 3H8"></path><path d="M14 16v-4h2"></path><path d="M14 14h1.5"></path>' },
  'code': '<polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline>',
  'html': '<circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>',
  'globe': '<circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>',
  'text': { strokeWidth: 1.8, body: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line>' },
  'properties': { strokeWidth: 1.8, body: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline>' },
  'package': '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><polyline points="3.29 7 12 12 20.71 7"></polyline><line x1="12" y1="22" x2="12" y2="12"></line>',
  'layout-panel': '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line>',

  // 动作与工具
  'search': '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line>',
  'hash': '<line x1="4" y1="9" x2="20" y2="9"></line><line x1="4" y1="15" x2="20" y2="15"></line><line x1="10" y1="3" x2="8" y2="21"></line><line x1="16" y1="3" x2="14" y2="21"></line>',
  'copy': '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>',
  'check': { strokeWidth: 2.4, body: '<polyline points="20 6 9 17 4 12"></polyline>' },
  'plus': '<line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>',
  'minus': '<line x1="5" y1="12" x2="19" y2="12"></line>',
  'x': '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>',
  'trash': '<polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>',
  'refresh': '<polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>',
  'download': '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>',
  'printer': '<polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect>',
  'shuffle': '<polyline points="16 3 21 3 21 8"></polyline><line x1="4" y1="20" x2="21" y2="3"></line><polyline points="21 16 21 21 16 21"></polyline><line x1="15" y1="15" x2="21" y2="21"></line><line x1="4" y1="4" x2="9" y2="9"></line>',
  'share': '<circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>',
  'link': '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>',
  'mindmap': { strokeWidth: 1.8, body: '<rect x="3" y="9.5" width="5" height="5" rx="1.5"></rect><rect x="16" y="3.5" width="5" height="4" rx="1"></rect><rect x="16" y="10" width="5" height="4" rx="1"></rect><rect x="16" y="16.5" width="5" height="4" rx="1"></rect><path d="M8 12h8"></path><path d="M8 12c2.8 0 4.2-6.5 8-6.5"></path><path d="M8 12c2.8 0 4.2 6.5 8 6.5"></path>' },
  'more-horizontal': '<circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle>',
  'star': '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>',
  'star-filled': { fill: '#f59e0b', stroke: '#f59e0b', body: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>' },
  'sparkles': '<path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>',
  'sparkle-star': '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path>',
  'quote': '<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"></path><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"></path>',
  'target': { strokeWidth: 2.5, body: '<circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="3"></circle>' },
  'align-narrow': '<line x1="6" y1="6" x2="18" y2="6"></line><line x1="6" y1="12" x2="18" y2="12"></line><line x1="6" y1="18" x2="15" y2="18"></line>',
  'align-wide': '<line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="18" x2="18" y2="18"></line>',

  // 音频与媒体
  'headphones': '<path d="M3 18v-6a9 9 0 0 1 18 0v6"></path><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"></path>',
  'play': { strokeWidth: 2.2, body: '<polygon points="5 3 19 12 5 21 5 3"></polygon>' },
  'pause': { strokeWidth: 2.2, body: '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>' },
  'play-solid': { fill: 'currentColor', stroke: 'none', body: '<polygon points="6 4 20 12 6 20 6 4"></polygon>' },
  'pause-solid': { fill: 'currentColor', stroke: 'none', body: '<rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect>' },
  'skip-back': '<polygon points="19 20 9 12 19 4 19 20"></polygon><line x1="5" y1="19" x2="5" y2="5"></line>',
  'skip-forward': '<polygon points="5 4 15 12 5 20 5 4"></polygon><line x1="19" y1="5" x2="19" y2="19"></line>',

  // 主题、时间、状态与安全
  'sun': '<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>',
  'moon': '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>',
  'monitor': '<rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line>',
  'clock': '<circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>',
  'calendar': '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>',
  'zap': '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>',
  'eye': '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle>',
  'user': '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle>',
  'pin': '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle>',
  'alert-circle': '<circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line>',
  'alert-triangle': '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>',
  'lock': '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>',
  'unlock': '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path>',
  'logout': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line>',
  'shield-off': '<path d="M19.69 14a6.9 6.9 0 0 0 .31-2V5l-8-3-3.16 1.18"></path><path d="M4.73 4.73 4 5v7c0 6 8 10 8 10a20.29 20.29 0 0 0 5.62-4.38"></path><line x1="1" y1="1" x2="23" y2="23"></line>'
};

function toKebabCase(str) {
  return String(str || '').trim().replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

function clampNum(val, min, max, fallback) {
  const n = parseFloat(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeColor(val, fallback) {
  if (!val || typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return SAFE_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

function escapeAttr(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function resolveIconDef(name) {
  if (!name || typeof name !== 'string') return null;
  const key = Object.prototype.hasOwnProperty.call(ICON_DEFS, name) ? name : toKebabCase(name);
  if (!Object.prototype.hasOwnProperty.call(ICON_DEFS, key)) return null;
  const raw = ICON_DEFS[key];
  return typeof raw === 'string' ? { body: raw } : raw;
}

export function renderIconSvg(name, opts = {}) {
  const def = resolveIconDef(name);
  if (!def) return '';
  const size = clampNum(opts.size, 6, 96, def.size ?? 14);
  const strokeWidth = clampNum(opts.strokeWidth, 0.5, 4, def.strokeWidth ?? 2);
  const baseFill = def.fill ?? 'none';
  const baseStroke = def.stroke ?? (baseFill === 'currentColor' ? 'none' : 'currentColor');
  let fill = baseFill;
  let stroke = baseStroke;
  if (opts.color) {
    if (baseStroke === 'none') {
      fill = sanitizeColor(opts.color, baseFill);
    } else {
      stroke = sanitizeColor(opts.color, baseStroke);
      if (baseFill !== 'none') fill = stroke;
    }
  }
  const viewBox = def.viewBox || '0 0 24 24';
  const strokeAttrs = stroke === 'none'
    ? ''
    : ` stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"`;
  return `<svg width="${size}" height="${size}" viewBox="${viewBox}" fill="${fill}"${strokeAttrs} aria-hidden="true">${def.body}</svg>`;
}

export function icon(name, opts = {}) {
  const attrs = [`name="${escapeAttr(name)}"`];
  if (opts.size != null) attrs.push(`size="${escapeAttr(opts.size)}"`);
  if (opts.strokeWidth != null) attrs.push(`stroke-width="${escapeAttr(opts.strokeWidth)}"`);
  if (opts.color) attrs.push(`color="${escapeAttr(opts.color)}"`);
  if (opts.className) attrs.push(`class="${escapeAttr(opts.className)}"`);
  if (opts.id) attrs.push(`id="${escapeAttr(opts.id)}"`);
  if (opts.style) attrs.push(`style="${escapeAttr(opts.style)}"`);
  return `<dl-icon ${attrs.join(' ')}></dl-icon>`;
}

export function defineDocLensIconElement() {
  if (typeof customElements === 'undefined' || typeof HTMLElement === 'undefined') return;
  if (customElements.get('dl-icon')) return;

  class DocLensIcon extends HTMLElement {
    static get observedAttributes() {
      return ['name', 'size', 'stroke-width', 'color'];
    }

    connectedCallback() {
      this._render();
    }

    attributeChangedCallback() {
      if (this.isConnected) this._render();
    }

    _render() {
      if (!this.hasAttribute('aria-hidden')) {
        this.setAttribute('aria-hidden', 'true');
      }
      this.innerHTML = renderIconSvg(this.getAttribute('name') || '', {
        size: this.getAttribute('size'),
        strokeWidth: this.getAttribute('stroke-width'),
        color: this.getAttribute('color')
      });
    }
  }

  customElements.define('dl-icon', DocLensIcon);
}

defineDocLensIconElement();

// 兼容既有 SVG_ICONS 调用点，统一收敛输出 <dl-icon> 组件标签
export const SVG_ICONS = {
  folder: icon('folder', { size: 14 }),
  folderOpen: icon('folder-open', { size: 14 }),
  repo: icon('repo', { size: 14 }),
  markdown: icon('markdown', { size: 14 }),
  pdf: icon('pdf', { size: 14 }),
  code: icon('code', { size: 14 }),
  html: icon('html', { size: 14 }),
  text: icon('text', { size: 14 }),
  copy: icon('copy', { size: 13 }),
  check: icon('check', { size: 13, strokeWidth: 2.5, color: '#10b981' }),
  sun: icon('sun', { size: 16 }),
  moon: icon('moon', { size: 16 }),
  monitor: icon('monitor', { size: 16 }),
  sparkles: icon('sparkles', { size: 14 }),
  link: icon('link', { size: 13 }),
  star: icon('star', { size: 13 }),
  starFilled: icon('star-filled', { size: 13 }),
  chevronRight: icon('chevron-right', { size: 12 }),
  chevronDown: icon('chevron-down', { size: 12 }),
  properties: icon('properties', { size: 13 }),
  headphones: icon('headphones', { size: 14 }),
  mindmap: icon('mindmap', { size: 14 }),
  share: icon('share', { size: 13 }),
  moreHorizontal: icon('more-horizontal', { size: 14 }),
  clock: icon('clock', { size: 12.5 }),
  bookOpen: icon('book-open', { size: 13 }),
  eye: icon('eye', { size: 13 }),
  lock: icon('lock', { size: 12 }),
  unlock: icon('unlock', { size: 12 }),
  download: icon('download', { size: 13 }),
  printer: icon('printer', { size: 13 }),
  externalLink: icon('external-link', { size: 13 }),
  pause: icon('pause', { size: 13 }),
  play: icon('play', { size: 13 }),
  playSolid: icon('play-solid', { size: 16 }),
  pauseSolid: icon('pause-solid', { size: 16 }),
  refresh: icon('refresh', { size: 13 }),
  search: icon('search', { size: 13 }),
  user: icon('user', { size: 12 }),
  calendar: icon('calendar', { size: 12 }),
  pin: icon('pin', { size: 12 }),
  logout: icon('logout', { size: 13 }),
  shieldOff: icon('shield-off', { size: 13 })
};
