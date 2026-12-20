#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const webDir = path.join(repoRoot, 'web');
const renderDir = path.join(repoRoot, 'render');
const outDir = path.join(repoRoot, 'embed_render');
const outFile = path.join(outDir, 'render.html');

function resolveEsbuild() {
  const candidates = [
    'esbuild',
    '/home/zongqir/.local/lib/node_modules/@getpaseo/cli/node_modules/.bin/esbuild',
    '/home/zongqir/.local/lib/node_modules/wrangler/node_modules/.bin/esbuild',
    path.join(os.homedir(), '.local/lib/node_modules/@getpaseo/cli/node_modules/.bin/esbuild'),
    path.join(os.homedir(), '.local/lib/node_modules/wrangler/node_modules/.bin/esbuild'),
  ];
  for (const bin of candidates) {
    if (bin === 'esbuild') {
      try {
        execFileSync('which', ['esbuild'], { stdio: 'ignore' });
        return bin;
      } catch (_) {}
    } else if (fs.existsSync(bin)) {
      return bin;
    }
  }
  throw new Error('Could not locate esbuild binary on PATH or under ~/.local/lib/node_modules');
}

function escapeInlineScript(js) {
  return js.replace(/<\/script/gi, '<\\/script');
}

function escapeInlineStyle(css) {
  return css.replace(/<\/style/gi, '<\\/style');
}

function sliceRequired(src, startMarker, endMarker, label) {
  const startIdx = startMarker ? src.indexOf(startMarker) : 0;
  if (startIdx === -1) {
    throw new Error(`CSS slice start marker not found for ${label}: ${startMarker}`);
  }
  if (!endMarker) {
    return src.slice(startIdx);
  }
  const endIdx = src.indexOf(endMarker, startIdx);
  if (endIdx === -1) {
    throw new Error(`CSS slice end marker not found for ${label}: ${endMarker}`);
  }
  return src.slice(startIdx, endIdx);
}

function buildLucideSubsetScript() {
  const requiredIcons = [
    'Copy',
    'Check',
    'ChevronDown',
    'SlidersHorizontal',
    'User',
    'Calendar',
    'LoaderCircle',
    'LayoutPanelLeft',
    'Sparkles',
    'ArrowLeftRight',
    'ArrowUpDown',
    'Maximize2',
    'AlertTriangle',
    'Image',
    'Workflow',
    'Minus',
    'Plus',
    'X',
    'ExternalLink',
  ];

  const fullVendorPath = path.join(repoRoot, 'scripts', 'vendor', 'lucide.full.min.js');
  const lucidePath = fs.existsSync(fullVendorPath)
    ? fullVendorPath
    : path.join(webDir, 'js', 'lucide.min.js');
  const lucideSrc = fs.readFileSync(lucidePath, 'utf8');
  const sandbox = { self: null, window: null, global: null, globalThis: null };
  sandbox.self = sandbox.window = sandbox.global = sandbox.globalThis = sandbox;
  vm.runInNewContext(lucideSrc, sandbox);
  const lucideLib = sandbox.lucide;
  if (!lucideLib || !lucideLib.icons) {
    throw new Error('Failed to load lucide.icons from web/js/lucide.min.js');
  }

  const subset = {};
  for (const name of requiredIcons) {
    const def = lucideLib.icons[name];
    if (!def) {
      throw new Error(`Missing required Lucide icon: ${name}`);
    }
    subset[name] = def;
  }

  return `(function(){var I=${JSON.stringify(subset)};var D={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":2,"stroke-linecap":"round","stroke-linejoin":"round"};function P(n){return String(n||"").trim().replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase().replace(/(^|-)([a-z0-9])/g,function(_,__,c){return c.toUpperCase();});}function E(node,attrs){var svg=document.createElementNS("http://www.w3.org/2000/svg","svg");var m=Object.assign({},D,attrs||{});Object.keys(m).forEach(function(k){if(m[k]!=null)svg.setAttribute(k,String(m[k]));});(node||[]).forEach(function(part){var child=document.createElementNS("http://www.w3.org/2000/svg",part[0]);var ca=part[1]||{};Object.keys(ca).forEach(function(k){if(ca[k]!=null)child.setAttribute(k,String(ca[k]));});svg.appendChild(child);});return svg;}function C(opts){var root=(opts&&opts.root)||document;var base=(opts&&opts.attrs)||{};root.querySelectorAll("[data-lucide]").forEach(function(el){var name=el.getAttribute("data-lucide");var def=I[P(name)];if(!def)return;var a=Object.assign({},base);Array.from(el.attributes).forEach(function(at){a[at.name]=at.value;});a.class=["lucide","lucide-"+name,a.class||""].filter(Boolean).join(" ");var svg=E(def,a);if(el.parentNode)el.parentNode.replaceChild(svg,el);});}window.lucide={icons:I,createElement:E,createIcons:C};})();`;
}

const esbuildBin = resolveEsbuild();

const readCss = (relPath) => fs.readFileSync(path.join(webDir, 'css', relPath), 'utf8');
const baseHeaderCss = readCss('01-base-header.css');
const tocModalsCss = readCss('05a-toc-modals.css');
const uiRefinementCss = readCss('12-ui-refinement.css');

const cssParts = [
  '/* 01-base-header.css (tokens/reset) */\n' + sliceRequired(baseHeaderCss, '', '.header {', '01-base-header.css tokens/reset'),
  '/* 01-base-header.css (buttons) */\n' + sliceRequired(baseHeaderCss, '.btn {', '', '01-base-header.css buttons'),
  '/* prism.min.css */\n' + readCss('prism.min.css'),
  '/* 04a-markdown-typography.css */\n' + readCss('04a-markdown-typography.css'),
  '/* 04b-markdown-code-media.css */\n' + readCss('04b-markdown-code-media.css'),
  '/* 05a-toc-modals.css (modals) */\n' + sliceRequired(tocModalsCss, '.modal-overlay {', '', '05a-toc-modals.css modals'),
  '/* 12-ui-refinement.css (markdown) */\n' + sliceRequired(uiRefinementCss, '.markdown-body > :first-child', '@media (max-width: 640px)', '12-ui-refinement.css markdown'),
  '/* render.css */\n' + fs.readFileSync(path.join(renderDir, 'render.css'), 'utf8'),
];
const rawCombinedCss = cssParts.join('\n');
const minifiedCss = execFileSync(esbuildBin, ['--loader=css', '--minify'], {
  input: rawCombinedCss,
  encoding: 'utf8',
});
const combinedCss = escapeInlineStyle(minifiedCss);

const vendorScripts = [
  'markdown-it.min.js',
  'markdown-it-task-lists.min.js',
  'purify.min.js',
  'panzoom.min.js',
  'prism.min.js',
];
const vendorJs = vendorScripts
  .map((name) => fs.readFileSync(path.join(webDir, 'js', name), 'utf8'))
  .join('\n;\n');
const lucideSubsetJs = buildLucideSubsetScript();

const tmpBundle = path.join(os.tmpdir(), `doclens-render-shell-${process.pid}.js`);
let appBundle = '';
try {
  execFileSync(esbuildBin, [
    path.join(renderDir, 'render-app.js'),
    '--bundle',
    '--minify',
    '--target=es2020',
    '--format=iife',
    `--outfile=${tmpBundle}`,
  ], { stdio: 'inherit' });
  appBundle = fs.readFileSync(tmpBundle, 'utf8');
} finally {
  try { fs.unlinkSync(tmpBundle); } catch (_) {}
}

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>DocLens Renderer</title>
  <style>${combinedCss}</style>
</head>
<body>
  <main class="render-scroll" id="renderScroll">
    <article class="render-article" id="articleBody"></article>
  </main>
  <div class="modal-overlay" id="mermaidModal">
    <div class="modal-card modal-mermaid-card" role="dialog" aria-modal="true" aria-label="架构拓扑图全屏查看">
      <div class="modal-header">
        <span class="modal-title-with-icon">
          <i data-lucide="workflow" width="16" height="16"></i>
          <span>架构拓扑图全屏查看</span>
        </span>
        <div class="mermaid-modal-actions">
          <div class="mermaid-zoom-controls">
            <button type="button" class="btn btn-icon-only" id="mermaidZoomOutBtn" aria-label="缩小" title="缩小 (-)">
              <i data-lucide="minus" width="14" height="14"></i>
            </button>
            <span class="mermaid-zoom-label" id="mermaidZoomLabel" role="button" tabindex="0" aria-label="复位缩放 100%" title="点击复位 100%">100%</span>
            <button type="button" class="btn btn-icon-only" id="mermaidZoomInBtn" aria-label="放大" title="放大 (+)">
              <i data-lucide="plus" width="14" height="14"></i>
            </button>
            <button type="button" class="btn btn-sm" id="mermaidFitBtn" title="居中自适应视野">
              <i data-lucide="maximize-2" width="13" height="13"></i>
              <span>适配</span>
            </button>
          </div>
          <button type="button" class="btn btn-icon-only close-modal-btn" aria-label="关闭">
            <i data-lucide="x" width="16" height="16"></i>
          </button>
        </div>
      </div>
      <div class="modal-body modal-mermaid-body" id="mermaidModalBody">
        <div class="mermaid-viewport" id="mermaidViewport">
          <div class="mermaid-canvas" id="mermaidCanvas"></div>
        </div>
      </div>
    </div>
  </div>
  <script>${escapeInlineScript(lucideSubsetJs)}</script>
  <script>${escapeInlineScript(vendorJs)}</script>
  <script>${escapeInlineScript(appBundle)}</script>
</body>
</html>
`;

if (/<script[^>]+src="\//i.test(html)) {
  throw new Error('Assertion failed: render.html contains external / script reference');
}
if (/<link[^>]+rel="stylesheet"[^>]+href="\//i.test(html)) {
  throw new Error('Assertion failed: render.html contains external / stylesheet reference');
}
if (/src="\/icons\//i.test(html)) {
  throw new Error('Assertion failed: render.html contains relative /icons/ asset reference');
}
if (/is-paseo/i.test(html)) {
  throw new Error('Assertion failed: render.html contains is-paseo coupling string');
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outFile, html, 'utf8');
const bytes = Buffer.byteLength(html, 'utf8');
console.log(`Built ${path.relative(repoRoot, outFile)}: ${bytes} bytes (${(bytes / 1024).toFixed(1)} KB, ${(bytes / (1024 * 1024)).toFixed(2)} MB)`);
console.log(`  CSS: ${(Buffer.byteLength(combinedCss, 'utf8') / 1024).toFixed(1)} KB`);
console.log(`  Lucide subset: ${(Buffer.byteLength(lucideSubsetJs, 'utf8') / 1024).toFixed(1)} KB`);
console.log(`  Vendor JS: ${(Buffer.byteLength(vendorJs, 'utf8') / 1024).toFixed(1)} KB`);
console.log(`  App bundle: ${(Buffer.byteLength(appBundle, 'utf8') / 1024).toFixed(1)} KB`);
