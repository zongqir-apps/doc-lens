import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  analyzeMermaidTopology,
  autoHealMermaidSyntax,
  autoWrapLongMermaidLabels,
  detectBestFlowchartDirection,
  ensureVerticalStackForIsolatedNodes,
  getMermaidFlowchartInfo,
  isFlowchartVisuallyVertical,
  switchMermaidFlowchartDirection
} from '../../web/js/modules/mermaid-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('all frontend ES modules resolve every named import and load cleanly in Node', async () => {
  const modulesDir = path.join(repoRoot, 'web/js/modules');
  const moduleFiles = fs.readdirSync(modulesDir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => path.join(modulesDir, f));
  const allJsFiles = [path.join(repoRoot, 'web/js/app.js'), ...moduleFiles];

  const exportsByFile = new Map();
  for (const file of allJsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const exps = new Set();
    for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm)) {
      exps.add(m[1]);
    }
    for (const m of src.matchAll(/^export\s*\{([^}]+)\}/gm)) {
      m[1].split(',').map((s) => s.trim()).filter(Boolean).forEach((part) => {
        const asParts = part.split(/\s+as\s+/);
        exps.add(asParts[asParts.length - 1].trim());
      });
    }
    exportsByFile.set(path.resolve(file), exps);
  }

  for (const file of allJsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      const names = m[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((p) => p.split(/\s+as\s+/)[0].trim());
      const target = path.resolve(path.dirname(file), m[2]);
      assert.ok(exportsByFile.has(target), `${path.relative(repoRoot, file)} imports missing target ${m[2]}`);
      const targetExps = exportsByFile.get(target);
      for (const name of names) {
        assert.ok(
          targetExps.has(name),
          `${path.relative(repoRoot, file)} imports '${name}' from '${m[2]}', but target does not export it`
        );
      }
    }
  }

  for (const file of moduleFiles) {
    const mod = await import(pathToFileURL(file).href);
    assert.ok(mod && typeof mod === 'object', `module ${path.basename(file)} should import cleanly`);
  }
});

test('all modular CSS stylesheets in web/css are linked in web/index.html with zero orphans', () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  const linked = [...indexHtml.matchAll(/<link\s+rel="stylesheet"\s+href="(\/css\/[^"?]+)"/g)].map((m) => m[1]);
  assert.ok(linked.length >= 10, 'expected modular stylesheets to be linked');

  for (const href of linked) {
    const full = path.join(repoRoot, 'web', href.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(full), `linked stylesheet ${href} must exist on disk`);
  }

  const diskCss = fs.readdirSync(path.join(repoRoot, 'web/css'))
    .filter((f) => f.endsWith('.css') && !f.endsWith('.min.css'))
    .sort()
    .map((f) => `/css/${f}`);
  const linkedSet = new Set(linked);
  for (const cssHref of diskCss) {
    assert.ok(linkedSet.has(cssHref), `first-party stylesheet ${cssHref} must be linked in web/index.html`);
  }
});

test('mermaid-engine autoHealMermaidSyntax heals colons, subgraphs, fences, and missing end', () => {
  const broken = [
    '```mermaid',
    'subgraph: 核心链路 (A/B)',
    '  A[服务: 网关 (8080)] ——>|超时: 3s| B[存储]',
    '```'
  ].join('\n');

  const healed = autoHealMermaidSyntax(broken);
  assert.ok(healed.startsWith('flowchart TD\n'), 'should prepend missing flowchart header');
  assert.ok(healed.includes('subgraph "核心链路 (A/B)"'), 'should quote subgraph title and strip leading colon');
  assert.ok(healed.includes('A["服务: 网关 (8080)"]'), 'should quote node labels with special chars');
  assert.ok(healed.includes('-->|"超时: 3s"|'), 'should normalize arrow and quote pipe edge label');
  assert.ok(healed.trim().endsWith('\nend'), 'should close unclosed subgraph with end');
});

test('mermaid-engine topology analyzer, orientation selector, and soft-wrap work deterministically', () => {
  const fanOut = 'flowchart TD\nA --> B\nA --> C\nA --> D\nA --> E';
  const topo = analyzeMermaidTopology(fanOut);
  assert.equal(topo.isBranching, true);
  assert.equal(topo.maxOut, 4);
  assert.equal(detectBestFlowchartDirection(fanOut, false), 'LR');
  assert.equal(detectBestFlowchartDirection(fanOut, true), 'LR');
  assert.equal(isFlowchartVisuallyVertical(fanOut, 'LR'), true);
  assert.equal(getMermaidFlowchartInfo(fanOut).isTD, true);
  assert.ok(switchMermaidFlowchartDirection(fanOut, 'LR').startsWith('flowchart LR'));

  const isolated = 'flowchart TD\nA[Card 1]\nB[Card 2]';
  const stacked = ensureVerticalStackForIsolatedNodes(isolated);
  assert.ok(stacked.includes('A --- B'), 'should add invisible chain for isolated nodes');

  const longNode = 'flowchart TD\nA["架构核心说明：这是一段非常长的中文说明文本需要自动折行避免撑爆屏幕"]';
  const wrapped = autoWrapLongMermaidLabels(longNode);
  assert.ok(wrapped.includes('<br/>'), 'should soft-wrap long node label');
});
