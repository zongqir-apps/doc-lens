// ==========================================================================
// Lucide 图标库轻量适配层 (官方 lucide@1.94.0 UMD: /js/lucide.min.js)
// 零手写 SVG path：静态 HTML 用 <i data-lucide="..."></i> + initLucideIcons()，
// 动态 JS 模板通过 icon(name, opts) 直调 lucide.createElement() 同步生成带显式宽高的官方 SVG。
// ==========================================================================

const SAFE_COLOR_RE = /^(currentColor|none|#[0-9a-fA-F]{3,8}|var\(--[a-zA-Z0-9_-]+\)|rgba?\([\d.,\s%]+\))$/;

export function toLucidePascalName(name) {
  return String(name || '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/(^|-)([a-z0-9])/g, (_, __, ch) => ch.toUpperCase());
}

function clampSize(val, fallback = 14) {
  const n = parseFloat(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(6, Math.min(96, n));
}

function clampStrokeWidth(val) {
  const n = parseFloat(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(0.5, Math.min(4, n));
}

function sanitizeColor(val) {
  if (!val || typeof val !== 'string') return '';
  const trimmed = val.trim();
  return SAFE_COLOR_RE.test(trimmed) ? trimmed : '';
}

function escapeAttr(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function initLucideIcons(root) {
  if (typeof window === 'undefined' || !window.lucide) {
    return;
  }
  const scope = (root && root !== document) ? root : document;
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  const lucideRef = window.lucide;
  if (lucideRef.icons && typeof lucideRef.createElement === 'function') {
    const nodes = scope.querySelectorAll('i[data-lucide]');
    if (!nodes.length) return;
    nodes.forEach((node) => {
      const name = node.getAttribute('data-lucide');
      const def = lucideRef.icons[toLucidePascalName(name)];
      if (!def) return;
      const attrs = { 'aria-hidden': 'true' };
      Array.from(node.attributes).forEach((at) => { attrs[at.name] = at.value; });
      attrs.class = ['lucide', `lucide-${name}`, attrs.class || ''].filter(Boolean).join(' ');
      const svg = lucideRef.createElement(def, attrs);
      if (node.parentNode) node.parentNode.replaceChild(svg, node);
    });
    return;
  }
  if (typeof lucideRef.createIcons === 'function') {
    const opts = { attrs: { 'aria-hidden': 'true' } };
    if (scope !== document) opts.root = scope;
    lucideRef.createIcons(opts);
  }
}

const VISIBLE_SHELL_ICON_SELECTORS = [
  'header',
  '#sidebar',
  '#tocSidebar',
  '#fabContainer',
  '#pwaUpdateToast',
  '#docAudioBar',
  '#desktopSidebarFloatBtn',
  '#desktopTocFloatBtn'
];

export function initVisibleShellIcons() {
  if (typeof document === 'undefined') return;
  for (const sel of VISIBLE_SHELL_ICON_SELECTORS) {
    const elNode = document.querySelector(sel);
    if (elNode) initLucideIcons(elNode);
  }
}

export function icon(name, opts = {}) {
  const size = clampSize(opts.size, 14);
  const sw = opts.strokeWidth != null ? clampStrokeWidth(opts.strokeWidth) : null;
  const stroke = sanitizeColor(opts.color || opts.stroke);
  const fill = sanitizeColor(opts.fill);
  const pascal = toLucidePascalName(name);

  const lucideRef = typeof window !== 'undefined' ? window.lucide : null;
  const iconNode = lucideRef && lucideRef.icons ? lucideRef.icons[pascal] : null;

  if (iconNode && typeof lucideRef.createElement === 'function' && typeof document !== 'undefined' && typeof document.createElementNS === 'function') {
    const attrs = {
      width: size,
      height: size,
      'aria-hidden': 'true',
      'data-lucide': String(name || ''),
      class: ['lucide', `lucide-${String(name || '')}`, opts.className || ''].filter(Boolean).join(' ')
    };
    if (sw != null) attrs['stroke-width'] = sw;
    if (opts.solid) {
      attrs.fill = fill || stroke || 'currentColor';
      attrs.stroke = 'none';
    } else {
      if (fill) attrs.fill = fill;
      if (stroke) attrs.stroke = stroke;
    }
    if (opts.id) attrs.id = opts.id;
    if (opts.style) attrs.style = opts.style;
    return lucideRef.createElement(iconNode, attrs).outerHTML;
  }

  // Headless / 降级占位：同样带 data-lucide 与显式宽高
  const attrs = [`data-lucide="${escapeAttr(name)}"`, `width="${size}"`, `height="${size}"`, 'aria-hidden="true"'];
  if (sw != null) attrs.push(`stroke-width="${sw}"`);
  if (opts.solid) {
    attrs.push(`fill="${escapeAttr(fill || stroke || 'currentColor')}"`, 'stroke="none"');
  } else {
    if (fill) attrs.push(`fill="${escapeAttr(fill)}"`);
    if (stroke) attrs.push(`stroke="${escapeAttr(stroke)}"`);
  }
  if (opts.className) attrs.push(`class="${escapeAttr(opts.className)}"`);
  if (opts.id) attrs.push(`id="${escapeAttr(opts.id)}"`);
  if (opts.style) attrs.push(`style="${escapeAttr(opts.style)}"`);
  return `<i ${attrs.join(' ')}></i>`;
}

export const ICON_PRESETS = {
  folder: ['folder', { size: 14 }],
  folderOpen: ['folder-open', { size: 14 }],
  repo: ['git-branch', { size: 14 }],
  markdown: ['file-text', { size: 14, strokeWidth: 1.8 }],
  pdf: ['file-type', { size: 14, strokeWidth: 1.8 }],
  code: ['code', { size: 14 }],
  html: ['globe', { size: 14 }],
  text: ['file-text', { size: 14, strokeWidth: 1.8 }],
  copy: ['copy', { size: 13 }],
  check: ['check', { size: 13, strokeWidth: 2.5, color: '#10b981' }],
  sun: ['sun', { size: 16 }],
  moon: ['moon', { size: 16 }],
  monitor: ['monitor', { size: 16 }],
  sparkles: ['sparkles', { size: 14 }],
  link: ['link', { size: 13 }],
  star: ['star', { size: 13 }],
  starFilled: ['star', { size: 13, fill: '#f59e0b', color: '#f59e0b' }],
  chevronRight: ['chevron-right', { size: 12, strokeWidth: 2.5 }],
  chevronDown: ['chevron-down', { size: 12, strokeWidth: 2.5 }],
  properties: ['sliders-horizontal', { size: 13, strokeWidth: 1.8 }],
  headphones: ['headphones', { size: 14 }],
  mindmap: ['network', { size: 14, strokeWidth: 1.8 }],
  share: ['share-2', { size: 13 }],
  moreHorizontal: ['ellipsis', { size: 14 }],
  clock: ['clock', { size: 12.5 }],
  bookOpen: ['book-open', { size: 13 }],
  eye: ['eye', { size: 13 }],
  lock: ['lock', { size: 12 }],
  unlock: ['lock-open', { size: 12 }],
  download: ['download', { size: 13 }],
  printer: ['printer', { size: 13 }],
  externalLink: ['external-link', { size: 13 }],
  pause: ['pause', { size: 13, strokeWidth: 2.2 }],
  play: ['play', { size: 13, strokeWidth: 2.2 }],
  playSolid: ['play', { size: 16, solid: true }],
  pauseSolid: ['pause', { size: 16, solid: true }],
  refresh: ['refresh-cw', { size: 13 }],
  search: ['search', { size: 13 }],
  user: ['user', { size: 12 }],
  calendar: ['calendar', { size: 12 }],
  pin: ['map-pin', { size: 12 }],
  logout: ['log-out', { size: 13 }],
  shieldOff: ['shield-off', { size: 13 }],
  close: ['x', { size: 13, strokeWidth: 2.2 }],
  chevronUp: ['chevron-up', { size: 13, strokeWidth: 2.2 }],
  chevronLeft: ['chevron-left', { size: 13, strokeWidth: 2.2 }],
  alertTriangle: ['alert-triangle', { size: 16 }]
};

export const SVG_ICONS = {};
for (const [key, [lucideName, opts]] of Object.entries(ICON_PRESETS)) {
  Object.defineProperty(SVG_ICONS, key, {
    enumerable: true,
    get() {
      return icon(lucideName, opts);
    }
  });
}
