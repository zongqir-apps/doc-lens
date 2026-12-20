import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchBrowserSession } from './cdp-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const RAW_I18N_KEY_RE = /\b(?:dashboard|common|header|desk|switcher|sidebar|toc|article|excerpts|share|audio|pwa)\.[a-zA-Z0-9_]+\b/;
const INIT_LANG_SCRIPT = `try { if (!localStorage.getItem('doc_lens_lang')) localStorage.setItem('doc_lens_lang', 'zh-CN'); } catch {}`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function parseArgs(argv) {
  let distDir = path.join(repoRoot, 'dist-pages');
  let screenshotsDir = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dist' && argv[i + 1]) {
      distDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--screenshots' && argv[i + 1]) {
      screenshotsDir = path.resolve(argv[++i]);
    }
  }
  return { distDir, screenshotsDir };
}

function startStaticServer(distDir) {
  const root = path.resolve(distDir);
  const indexHtml = path.join(root, 'index.html');
  assert.ok(fs.existsSync(indexHtml), `dist directory missing index.html: ${root}`);

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(reqUrl.pathname);
      const safeRel = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^[/\\]+/, '');

      const candidates = [];
      if (safeRel === '' || safeRel === '.') {
        candidates.push(indexHtml);
      } else {
        candidates.push(path.join(root, safeRel));
        if (!path.extname(safeRel)) {
          candidates.push(path.join(root, `${safeRel}.html`));
          candidates.push(path.join(root, safeRel, 'index.html'));
        }
      }
      candidates.push(indexHtml);

      let target = '';
      for (const cand of candidates) {
        if (!cand.startsWith(root + path.sep) && cand !== indexHtml) continue;
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          target = cand;
          break;
        }
      }
      if (!target) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(target).pipe(res);
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

async function applyTheme(page, theme) {
  await page.evaluate(`(() => {
    localStorage.setItem('doc_lens_theme_mode', ${JSON.stringify(theme)});
    localStorage.setItem('doc_lens_theme', ${JSON.stringify(theme)});
    document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
    return true;
  })()`);
  await page.settle();
}

async function waitForMermaidSvgs(page, expectedCount, timeoutMs = 18000) {
  const deadline = Date.now() + timeoutMs;
  let lastCount = 0;
  let nextScrollIdx = 0;
  while (Date.now() < deadline) {
    const info = await page.evaluate(`(() => {
      const wrappers = Array.from(document.querySelectorAll('.mermaid-wrapper'));
      const rendered = document.querySelectorAll('.mermaid-wrapper .mermaid-viewport svg').length;
      const pending = wrappers.filter((w) => !w.querySelector('.mermaid-viewport svg'));
      if (pending.length > 0) {
        pending[${nextScrollIdx} % pending.length].scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      return { total: wrappers.length, rendered };
    })()`).catch(() => ({ total: 0, rendered: 0 }));
    lastCount = info.rendered;
    if (info.rendered >= expectedCount) return;
    nextScrollIdx++;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${expectedCount} Mermaid SVG(s) (rendered=${lastCount})`);
}

async function assertStaticHeaderAndViewport(page, label) {
  const res = await page.evaluate(`(() => {
    const vw = window.innerWidth;
    const htmlScrollW = document.documentElement.scrollWidth;
    const header = document.querySelector('.header');
    const headerScrollW = header.scrollWidth;
    const headerClientW = header.clientWidth;

    const selectors = [
      '#menuBtn',
      '.brand-title',
      '#quickSearchBtn',
      '#fontSettingBtn',
      '#excerptsHubBtn',
      '#langQuickToggleBtn',
      '#openLocalFolderBtn',
      '#appMenuBtn'
    ];
    const controls = [];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
      controls.push({ sel, left: r.left, right: r.right, width: r.width, height: r.height });
    }
    const rawMatch = (document.body.innerText || '').match(${RAW_I18N_KEY_RE.toString()});
    const isStaticMode = document.body.classList.contains('is-static-mode');
    const isHidden = (id) => {
      const node = document.getElementById(id);
      if (!node) return true;
      const cs = getComputedStyle(node);
      return cs.display === 'none' || cs.visibility === 'hidden' || node.getBoundingClientRect().width === 0;
    };
    return {
      vw, htmlScrollW, headerScrollW, headerClientW, controls,
      rawKey: rawMatch ? rawMatch[0] : '',
      isStaticMode,
      sharesHidden: isHidden('sharesHubBtn'),
      listenHidden: isHidden('listenQueueBtn'),
      excerptsVisible: !isHidden('excerptsHubBtn'),
      langVisible: !isHidden('langQuickToggleBtn'),
      localFolderVisible: !isHidden('openLocalFolderBtn')
    };
  })()`);

  assert.equal(res.isStaticMode, true, `[${label}] body.is-static-mode missing`);
  assert.equal(res.rawKey, '', `[${label}] raw i18n key leaked: ${res.rawKey}`);
  assert.equal(res.sharesHidden, true, `[${label}] #sharesHubBtn must be hidden in static mode`);
  assert.equal(res.listenHidden, true, `[${label}] #listenQueueBtn must be hidden in static mode`);
  assert.equal(res.excerptsVisible, true, `[${label}] #excerptsHubBtn should be visible in static mode`);
  assert.equal(res.langVisible, true, `[${label}] #langQuickToggleBtn should be visible in multi-locale static showcase`);
  assert.equal(res.localFolderVisible, true, `[${label}] #openLocalFolderBtn should be visible in static mode`);
  assert.ok(res.htmlScrollW <= res.vw + 1, `[${label}] horizontal overflow: ${res.htmlScrollW} > ${res.vw}`);
  assert.ok(res.headerScrollW <= res.headerClientW + 1, `[${label}] header overflow: ${res.headerScrollW} > ${res.headerClientW}`);

  const ordered = [...res.controls].sort((a, b) => a.left - b.left);
  for (const c of ordered) {
    assert.ok(c.left >= 0.5, `[${label}] header control ${c.sel} clipped left (${c.left.toFixed(1)})`);
    assert.ok(c.right <= res.vw - 0.5, `[${label}] header control ${c.sel} clipped right (${c.right.toFixed(1)} > ${res.vw})`);
  }
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const cur = ordered[i];
    assert.ok(prev.right <= cur.left + 1, `[${label}] header overlap: ${prev.sel} (${prev.right.toFixed(1)}) vs ${cur.sel} (${cur.left.toFixed(1)})`);
  }
}

async function assertOverviewBody(page, label) {
  await waitForMermaidSvgs(page, 1, 18000);
  await page.evaluate(`document.getElementById('contentArea')?.scrollTo({ top: 0, behavior: 'instant' })`);
  await page.settle();

  const metrics = await page.evaluate(`(() => {
    const wrap = document.querySelector('.mermaid-wrapper');
    const vp = wrap?.querySelector('.mermaid-viewport');
    const svg = vp?.querySelector('svg');
    const wr = wrap?.getBoundingClientRect();
    const sr = svg?.getBoundingClientRect();
    const taskItems = Array.from(document.querySelectorAll('li.task-list-item')).map((li) => getComputedStyle(li).listStyleType);
    return {
      mermaidFit: Boolean(wr && sr && sr.width <= wr.width + 2 && vp.scrollWidth <= vp.clientWidth + 2),
      mermaidInfo: wr && sr && vp ? { wrapW: wr.width, svgW: sr.width, scrollW: vp.scrollWidth, clientW: vp.clientWidth } : null,
      taskItems
    };
  })()`);

  assert.equal(metrics.mermaidFit, true, `[${label}] mermaid diagram overflowed: ${JSON.stringify(metrics.mermaidInfo)}`);
  assert.ok(metrics.taskItems.length > 0, `[${label}] expected task list items on overview page`);
  assert.equal(metrics.taskItems.every((t) => t === 'none'), true, `[${label}] task list double bullet detected: ${JSON.stringify(metrics.taskItems)}`);
}

async function runProfile(browser, baseUrl, p, screenshotsDir) {
  const t0 = performance.now();
  const shot = (name) => (screenshotsDir ? path.join(screenshotsDir, name) : '');
  const page = await browser.openPage({ initScript: INIT_LANG_SCRIPT });
  const issues = [];

  try {
    await page.setViewport({ width: p.width, height: p.height, mobile: p.mobile });

    if (p.id === 'static-desktop-light') {
      await page.navigate(`${baseUrl}/`);
      await applyTheme(page, 'light');
      await page.waitFor(`document.querySelectorAll('.monograph-chapter').length > 0`, 12000);
      await assertStaticHeaderAndViewport(page, `${p.id}:home`);
      await page.navigate(`${baseUrl}/zh/00-overview`);
      await applyTheme(page, 'light');
      await page.waitFor(`document.querySelector('.markdown-body') && document.querySelector('.mermaid-wrapper')`, 12000);
      await assertOverviewBody(page, `${p.id}:zh`);
      await assertStaticHeaderAndViewport(page, `${p.id}:zh`);
      if (screenshotsDir) await page.screenshot(shot('static-01-desktop-zh-light.png'));

      await page.evaluate(`document.getElementById('langQuickToggleBtn').click()`);
      await page.waitFor(`location.pathname.startsWith('/en') && document.body.innerText.includes('Static Book Showcase')`, 12000);
      await assertOverviewBody(page, `${p.id}:en`);
      await assertStaticHeaderAndViewport(page, `${p.id}:en`);
      if (screenshotsDir) await page.screenshot(shot('static-02-desktop-en-light.png'));
    } else if (p.id === 'static-desktop-dark') {
      await page.navigate(`${baseUrl}/zh/01-typography-and-math`);
      await applyTheme(page, 'dark');
      await page.waitFor(`document.querySelector('.katex') && document.querySelector('.markdown-alert') && document.querySelector('.table-scroll-wrap')`, 12000);
      await page.settle();
      await assertStaticHeaderAndViewport(page, `${p.id}:zh-math`);
      if (screenshotsDir) await page.screenshot(shot('static-03-desktop-zh-dark.png'));
    } else if (p.id === 'static-mobile-360-dark') {
      await page.navigate(`${baseUrl}/`);
      await applyTheme(page, 'dark');
      await page.waitFor(`document.querySelectorAll('.monograph-chapter').length > 0`, 12000);
      await assertStaticHeaderAndViewport(page, `${p.id}:home`);
      await page.navigate(`${baseUrl}/zh/00-overview`);
      await applyTheme(page, 'dark');
      await page.waitFor(`document.querySelector('.markdown-body') && document.querySelector('.mermaid-wrapper')`, 12000);
      await assertOverviewBody(page, `${p.id}:zh`);
      await assertStaticHeaderAndViewport(page, `${p.id}:zh`);

      await page.evaluate(`document.getElementById('excerptsHubBtn').click()`);
      await page.waitFor(`document.getElementById('excerptsHubModal')?.classList.contains('open')`, 5000);
      await page.settle();
      const exBox = await page.evaluate(`(() => {
        const card = document.querySelector('#excerptsHubModal .modal-excerpts-hub-card');
        const r = card.getBoundingClientRect();
        return { vw: window.innerWidth, left: r.left, right: r.right, scrollW: card.scrollWidth, clientW: card.clientWidth };
      })()`);
      assert.ok(exBox.left >= -1 && exBox.right <= exBox.vw + 1 && exBox.scrollW <= exBox.clientW + 2, `[${p.id}] #excerptsHubModal overflow: ${JSON.stringify(exBox)}`);
      await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await page.waitFor(`!document.getElementById('excerptsHubModal')?.classList.contains('open')`, 5000);

      await page.evaluate(`document.getElementById('fabTocBtn').click()`);
      await page.waitFor(`document.getElementById('mobileTocModal')?.classList.contains('open')`, 5000);
      await new Promise((r) => setTimeout(r, 200));
      const tocBox = await page.evaluate(`(() => {
        const card = document.querySelector('#mobileTocModal .bottom-sheet-card');
        const r = card.getBoundingClientRect();
        return { vw: window.innerWidth, left: r.left, right: r.right, scrollW: card.scrollWidth, clientW: card.clientWidth };
      })()`);
      assert.ok(tocBox.left >= -1 && tocBox.right <= tocBox.vw + 1 && tocBox.scrollW <= tocBox.clientW + 2, `[${p.id}] #mobileTocModal overflow: ${JSON.stringify(tocBox)}`);
      await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await page.waitFor(`!document.getElementById('mobileTocModal')?.classList.contains('open')`, 5000);

      if (screenshotsDir) await page.screenshot(shot('static-04-mobile-360-zh-dark.png'));

      await page.evaluate(`document.getElementById('langQuickToggleBtn').click()`);
      await page.waitFor(`location.pathname.startsWith('/en') && document.body.innerText.includes('Static Book Showcase')`, 12000);
      await assertOverviewBody(page, `${p.id}:en`);
      await assertStaticHeaderAndViewport(page, `${p.id}:en`);
      if (screenshotsDir) await page.screenshot(shot('static-05-mobile-360-en-dark.png'));
    }

    const errs = page.getErrors();
    if (errs.length > 0) issues.push(...errs.map((e) => `[${p.id}:runtime] ${e}`));
    return { id: p.id, ms: Math.round(performance.now() - t0), issues };
  } catch (err) {
    issues.push(err instanceof Error ? err.message : String(err));
    return { id: p.id, ms: Math.round(performance.now() - t0), issues };
  } finally {
    page.close();
  }
}

async function main() {
  const startedAt = performance.now();
  const { distDir, screenshotsDir } = parseArgs(process.argv.slice(2));
  if (screenshotsDir) fs.mkdirSync(screenshotsDir, { recursive: true });

  const srv = await startStaticServer(distDir);
  const browser = await launchBrowserSession();
  try {
    const profiles = [
      { id: 'static-desktop-light', width: 1440, height: 900, mobile: false },
      { id: 'static-desktop-dark', width: 1440, height: 900, mobile: false },
      { id: 'static-mobile-360-dark', width: 360, height: 780, mobile: true }
    ];
    const results = await Promise.all(profiles.map((p) => runProfile(browser, srv.baseUrl, p, screenshotsDir)));
    const allIssues = [];
    for (const r of results) {
      console.log(`${r.issues.length === 0 ? 'PASS' : 'FAIL'} ${r.id} [${r.ms}ms]`);
      allIssues.push(...r.issues);
    }
    const totalMs = Math.round(performance.now() - startedAt);
    assert.deepEqual(allIssues, [], `Static smoke gate detected ${allIssues.length} issue(s):\n${allIssues.join('\n')}`);
    console.log(`Static smoke gate (${browser.isHeadlessShell ? 'headless-shell' : 'chrome'}): ALL ${profiles.length} profiles passed in ${totalMs}ms.`);
  } finally {
    await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
