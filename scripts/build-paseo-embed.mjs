#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const webDir = path.join(repoRoot, 'web');
const outDir = path.join(repoRoot, 'embed_paseo');
const outFile = path.join(outDir, 'embed.html');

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

const cssOrder = [
  '01-base-header.css',
  'prism.min.css',
  '02a-layout-workspace.css',
  '02b-sidebar-tree.css',
  '03a-article-layout.css',
  '03b-welcome-dashboard.css',
  '04a-markdown-typography.css',
  '04b-markdown-code-media.css',
  '05a-toc-modals.css',
  '05b-mindmap-auth.css',
  '06a-fab-typography.css',
  '06b-responsive-skeleton.css',
  '07-search-audio.css',
  '09-pwa-wco.css',
  '10-pwa-mobile-v2.css',
  '11-polish-print.css',
  '12-ui-refinement.css',
];

const cssParts = cssOrder.map((name) => {
  const full = path.join(webDir, 'css', name);
  return `/* ${name} */\n` + fs.readFileSync(full, 'utf8');
});
const embedCssPath = path.join(outDir, 'paseo-embed.css');
if (fs.existsSync(embedCssPath)) {
  cssParts.push('/* paseo-embed.css */\n' + fs.readFileSync(embedCssPath, 'utf8'));
}
const combinedCss = escapeInlineStyle(cssParts.join('\n'));

const vendorScripts = [
  'markdown-it.min.js',
  'markdown-it-task-lists.min.js',
  'purify.min.js',
  'panzoom.min.js',
  'prism.min.js',
  'lucide.min.js',
  'i18n-zh.js',
  'i18n-en.js',
  'i18n.js',
];
const vendorJs = vendorScripts
  .map((name) => fs.readFileSync(path.join(webDir, 'js', name), 'utf8'))
  .join('\n;\n');

const esbuildBin = resolveEsbuild();
const tmpBundle = path.join(os.tmpdir(), `doclens-paseo-embed-${process.pid}.js`);
let appBundle = '';
try {
  execFileSync(esbuildBin, [
    path.join(webDir, 'js/app.js'),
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

const rawIndex = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
const bodyMatch = rawIndex.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
if (!bodyMatch) {
  throw new Error('Failed to extract <body> from web/index.html');
}
const cleanedBody = bodyMatch[1]
  .replace(/<script\b[\s\S]*?<\/script>/gi, '')
  .replace(/\s+src="\/icons\/[^"]*"/gi, '');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="#ffffff" id="metaThemeColor">
  <title>DocLens</title>
  <style>${combinedCss}</style>
</head>
<body class="is-paseo-embed">
${cleanedBody}
<script>${escapeInlineScript(vendorJs)}</script>
<script>${escapeInlineScript(appBundle)}</script>
</body>
</html>
`;

if (/<script[^>]+src="\//i.test(html)) {
  throw new Error('Assertion failed: embed.html contains external / script reference');
}
if (/<link[^>]+rel="stylesheet"[^>]+href="\//i.test(html)) {
  throw new Error('Assertion failed: embed.html contains external / stylesheet reference');
}
if (/src="\/icons\//i.test(html)) {
  throw new Error('Assertion failed: embed.html contains relative /icons/ asset reference');
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outFile, html, 'utf8');
const bytes = Buffer.byteLength(html, 'utf8');
console.log(`Built ${path.relative(repoRoot, outFile)}: ${bytes} bytes (${(bytes / 1024).toFixed(1)} KB, ${(bytes / (1024 * 1024)).toFixed(2)} MB)`);
console.log(`  CSS: ${(Buffer.byteLength(combinedCss, 'utf8') / 1024).toFixed(1)} KB`);
console.log(`  Vendor JS: ${(Buffer.byteLength(vendorJs, 'utf8') / 1024).toFixed(1)} KB`);
console.log(`  App bundle: ${(Buffer.byteLength(appBundle, 'utf8') / 1024).toFixed(1)} KB`);
