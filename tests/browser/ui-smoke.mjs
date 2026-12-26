import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchBrowserSession } from './cdp-client.mjs';
import { startFixtureServer } from './fixture.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

const ARTICLE_ROUTE = '/world_lens/' + encodeURIComponent('专题') + '/' + encodeURIComponent('1_极端危机与地缘博弈') + '/' + encodeURIComponent('00_综合排版与渲染压测.md');
const EXTREME_ROUTE = '/world_lens/' + encodeURIComponent('专题') + '/' + encodeURIComponent('1_极端危机与地缘博弈') + '/' + encodeURIComponent('01_极端边界压测-超长无空格与多标签与复杂图表.md');
const RAW_I18N_KEY_RE = /\b(?:dashboard|common|header|desk|switcher|sidebar|toc|article|excerpts|share|audio|pwa)\.[a-zA-Z0-9_]+\b/;
const INIT_LANG_SCRIPT = `try { if (!localStorage.getItem('doc_lens_lang')) localStorage.setItem('doc_lens_lang', 'zh-CN'); } catch {}`;

function parseArgs(argv) {
  let screenshotsDir = '';
  let binPath = path.join(repoRoot, 'bin', 'doc-lens');
  let suite = 'full';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--screenshots' && argv[i + 1]) {
      screenshotsDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--bin' && argv[i + 1]) {
      binPath = path.resolve(argv[++i]);
    } else if (argv[i] === '--suite' && argv[i + 1]) {
      suite = argv[++i];
    }
  }
  if (!['fast', 'full'].includes(suite)) {
    throw new Error(`Invalid --suite value "${suite}". Expected "fast" or "full".`);
  }
  return { screenshotsDir, binPath, suite };
}

function ensureBinary(binPath) {
  if (!fs.existsSync(binPath)) {
    fs.mkdirSync(path.dirname(binPath), { recursive: true });
    execFileSync('go', ['build', '-ldflags=-s -w', '-o', binPath, '.'], { cwd: repoRoot, stdio: 'inherit' });
  }
}

async function loginViaAPIAndSeed(baseUrl, password, seedData) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  if (!res.ok) {
    throw new Error(`Fixture login API failed: HTTP ${res.status}`);
  }
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  const sessionCookie = setCookies
    .map((c) => c.split(';')[0].trim())
    .find((kv) => kv.startsWith('doc_lens_session='));
  if (!sessionCookie) {
    throw new Error('Fixture login response did not return doc_lens_session cookie');
  }
  const sessionValue = sessionCookie.slice('doc_lens_session='.length);

  if (seedData) {
    const authHeaders = {
      'Content-Type': 'application/json',
      Cookie: sessionCookie
    };
    const shareRes = await fetch(`${baseUrl}/api/shares`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        repo_id: 'world_lens',
        rel_path: '专题/1_极端危机与地缘博弈/00_综合排版与渲染压测.md',
        doc_title: '综合排版与渲染压测-超长标题用于移动端分享卡片零溢出校验',
        expire_days: 7,
        passcode: '8392',
        type: 'doc'
      })
    });
    if (!shareRes.ok) {
      throw new Error(`Fixture share seed failed: HTTP ${shareRes.status} ${await shareRes.text()}`);
    }
    const excerptRes = await fetch(`${baseUrl}/api/annotations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        repo_id: 'world_lens',
        repo_name: '世界透视',
        route: decodeURIComponent(ARTICLE_ROUTE),
        rel_path: '专题/1_极端危机与地缘博弈/00_综合排版与渲染压测.md',
        doc_title: '综合排版与渲染压测',
        quote: '普通引用块测试：用于验证淡浅绿圆角无边框引用在亮暗双主题和手机窄屏下的留白、折行与字体表现',
        note: '这是一条用于检验摘录本在 360px 窄屏与 1440px 宽屏下渲染边界与换行表现的压测批注。',
        style: 'amber'
      })
    });
    if (!excerptRes.ok) {
      throw new Error(`Fixture excerpt seed failed: HTTP ${excerptRes.status} ${await excerptRes.text()}`);
    }
  }

  return sessionValue;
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

async function waitRouteReady(page, readyExpr, label) {
  await page.waitFor(readyExpr, 12000);
  await page.settle();
  const rawKey = await page.evaluate(`(() => {
    const txt = document.body.innerText || '';
    const m = txt.match(${RAW_I18N_KEY_RE.toString()});
    return m ? m[0] : '';
  })()`);
  assert.equal(rawKey, '', `[${label}] found raw untranslated i18n key: ${rawKey}`);
}

async function assertCommonViewportAndHeader(page, label, { isMobile }) {
  const result = await page.evaluate(`(() => {
    const vw = window.innerWidth;
    const htmlScrollW = document.documentElement.scrollWidth;
    const header = document.querySelector('.header');
    const headerRect = header.getBoundingClientRect();
    const headerScrollW = header.scrollWidth;
    const headerClientW = header.clientWidth;

    const controlSelectors = [
      '#menuBtn',
      '.brand-title',
      '#workspaceSwitcherBtn',
      '#quickSearchBtn',
      '#fontSettingBtn',
      '#excerptsHubBtn',
      '#listenQueueBtn',
      '#sharesHubBtn',
      '#appMenuBtn'
    ];
    const controls = [];
    for (const sel of controlSelectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
      controls.push({ sel, left: r.left, right: r.right, width: r.width, height: r.height });
    }

    const rightControls = Array.from(document.querySelectorAll('.header-right > *')).filter((el) => {
      if (el.classList.contains('visually-hidden-file-input')) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0' && r.width >= 4 && r.height >= 4;
    }).map((el) => el.id || el.className);

    const badgeLeak = Boolean(document.getElementById('excerptsCountBadge') || document.getElementById('sharesCountBadge'));
    return {
      vw,
      htmlScrollW,
      headerScrollW,
      headerClientW,
      headerWidth: headerRect.width,
      controls,
      rightControlCount: rightControls.length,
      rightControls,
      badgeLeak
    };
  })()`);

  assert.equal(result.badgeLeak, false, `[${label}] #excerptsCountBadge / #sharesCountBadge must be removed from header`);
  assert.ok(result.htmlScrollW <= result.vw + 1, `[${label}] horizontal overflow: scrollWidth=${result.htmlScrollW} > innerWidth=${result.vw}`);
  assert.ok(result.headerScrollW <= result.headerClientW + 1, `[${label}] header overflow: scrollWidth=${result.headerScrollW} > clientWidth=${result.headerClientW}`);
  if (isMobile) {
    assert.ok(result.rightControlCount <= 6, `[${label}] mobile header right budget exceeded: ${result.rightControlCount} (${result.rightControls.join(', ')})`);
  }

  const ordered = [...result.controls].sort((a, b) => a.left - b.left);
  for (const c of ordered) {
    assert.ok(c.left >= 0.5, `[${label}] header control ${c.sel} clipped on left (${c.left})`);
    assert.ok(c.right <= result.vw - 0.5, `[${label}] header control ${c.sel} clipped on right (${c.right} > ${result.vw})`);
    assert.ok(c.width >= 22, `[${label}] header control ${c.sel} too narrow (${c.width})`);
  }
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const cur = ordered[i];
    assert.ok(prev.right <= cur.left + 1, `[${label}] header controls overlap: ${prev.sel} (${prev.right.toFixed(1)}) vs ${cur.sel} (${cur.left.toFixed(1)})`);
  }

  if (isMobile) {
    const stress = await page.evaluate(`(() => {
      const listen = document.getElementById('listenQueueBtn');
      const hadInline = listen ? listen.style.display : null;
      const hidden = listen && getComputedStyle(listen).display === 'none';
      if (hidden) listen.style.display = 'inline-flex';
      const header = document.querySelector('.header');
      const vw = window.innerWidth;
      const headerScrollW = header.scrollWidth;
      const headerClientW = header.clientWidth;
      const menuBtn = document.getElementById('appMenuBtn');
      const menuRight = menuBtn ? menuBtn.getBoundingClientRect().right : 0;
      const items = [
        '#menuBtn', '.brand-title', '#workspaceSwitcherBtn', '#quickSearchBtn',
        '#fontSettingBtn', '#excerptsHubBtn', '#listenQueueBtn', '#sharesHubBtn', '#appMenuBtn'
      ].map((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0) return null;
        return { sel, left: r.left, right: r.right };
      }).filter(Boolean).sort((a, b) => a.left - b.left);
      if (hidden) listen.style.display = hadInline;
      return { vw, headerScrollW, headerClientW, menuRight, items };
    })()`);
    assert.ok(stress.headerScrollW <= stress.headerClientW + 1, `[${label}:6-icon] header overflow: ${stress.headerScrollW} > ${stress.headerClientW}`);
    assert.ok(stress.menuRight <= stress.vw - 0.5, `[${label}:6-icon] #appMenuBtn clipped on right: ${stress.menuRight} > ${stress.vw}`);
    for (let i = 1; i < stress.items.length; i++) {
      const prev = stress.items[i - 1];
      const cur = stress.items[i];
      assert.ok(prev.right <= cur.left + 1, `[${label}:6-icon] header overlap: ${prev.sel} (${prev.right.toFixed(1)}) vs ${cur.sel} (${cur.left.toFixed(1)})`);
    }
  }
}

async function assertWorkspaceSwitcher(page, label, { isDesktop, screenshotPath }) {
  await page.evaluate(`document.getElementById('workspaceSwitcherBtn').click()`);
  await page.waitFor(`document.getElementById('workspaceSwitcherModal')?.classList.contains('open')`, 5000);
  await new Promise((r) => setTimeout(r, 200));

  const info = await page.evaluate(`(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const btn = document.getElementById('workspaceSwitcherBtn').getBoundingClientRect();
    const overlay = document.getElementById('workspaceSwitcherModal');
    const overlayCS = getComputedStyle(overlay);
    const card = overlay.querySelector('.workspace-switcher-card').getBoundingClientRect();
    return {
      vw,
      vh,
      btnBottom: btn.bottom,
      card: { top: card.top, bottom: card.bottom, left: card.left, right: card.right, width: card.width, height: card.height },
      overlayBg: overlayCS.backgroundColor,
      overlayBlur: overlayCS.backdropFilter,
      focusedCount: overlay.querySelectorAll('.ws-item.is-focused').length,
      repoIconCount: overlay.querySelectorAll('.ws-repo-icon').length
    };
  })()`);

  assert.ok(info.card.top >= info.btnBottom - 2 && info.card.top <= info.btnBottom + 24, `[${label}] switcher not anchored below trigger: card.top=${info.card.top}, btn.bottom=${info.btnBottom}`);
  assert.ok(info.card.top < info.vh * 0.25, `[${label}] switcher drifted away from top: card.top=${info.card.top}, vh=${info.vh}`);
  assert.ok(info.card.left >= 4 && info.card.right <= info.vw - 4 && info.card.bottom <= info.vh - 4, `[${label}] switcher clipped by viewport: ${JSON.stringify(info.card)} in ${info.vw}x${info.vh}`);
  assert.equal(info.focusedCount, 0, `[${label}] switcher should not pre-focus an item on empty-query open`);
  assert.equal(info.repoIconCount, 9, `[${label}] switcher should render 9 semantic repo icons`);
  if (isDesktop) {
    assert.equal(info.overlayBg, 'rgba(0, 0, 0, 0)', `[${label}] desktop switcher overlay must stay transparent, got ${info.overlayBg}`);
    assert.equal(info.overlayBlur, 'none', `[${label}] desktop switcher overlay must not blur background, got ${info.overlayBlur}`);
  }
  if (screenshotPath) await page.screenshot(screenshotPath);
  await page.evaluate(`document.getElementById('workspaceSwitcherModal').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await page.waitFor(`!document.getElementById('workspaceSwitcherModal')?.classList.contains('open')`, 5000);
}

async function assertHeaderPopovers(page, label) {
  for (const [btnId, popId] of [['fontSettingBtn', 'fontPopover'], ['appMenuBtn', 'appMenuPopover']]) {
    await page.evaluate(`document.getElementById(${JSON.stringify(btnId)}).click()`);
    await page.waitFor(`(() => { const p = document.getElementById(${JSON.stringify(popId)}); return p && getComputedStyle(p).display !== 'none' && getComputedStyle(p).visibility === 'visible'; })()`, 5000);
    await page.settle();
    const box = await page.evaluate(`(() => {
      const r = document.getElementById(${JSON.stringify(popId)}).getBoundingClientRect();
      return { vw: window.innerWidth, vh: window.innerHeight, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    })()`);
    assert.ok(box.left >= 4 && box.right <= box.vw - 4 && box.bottom <= box.vh - 4, `[${label}] ${popId} overflows viewport: ${JSON.stringify(box)}`);
    await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.settle();
  }
}

async function assertGlobalDesk(page, label, { isDesktop }) {
  await page.waitFor(`document.querySelectorAll('.desk-feed-row').length > 0`, 5000);
  await page.settle();
  const desk = await page.evaluate(`(() => {
    const cards = Array.from(document.querySelectorAll('.desk-book-card'));
    const iconClasses = cards.map((c) => {
      const svg = c.querySelector('.desk-book-icon svg');
      return svg ? svg.getAttribute('class') || '' : '';
    });
    const fab = document.querySelector('.fab-container');
    const sidebar = document.getElementById('sidebar');
    const rawSlashMetas = Array.from(document.querySelectorAll('.desk-feed-meta'))
      .map((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim())
      .filter((t) => t.includes('· /') || t.endsWith('/'));
    const rail = document.getElementById('deskFilterRail');
    const railOverflow = rail ? { scrollW: rail.scrollWidth, clientW: rail.clientWidth } : null;
    return {
      cardCount: cards.length,
      distinctIcons: new Set(iconClasses.filter(Boolean)).size,
      utilityBarCount: document.querySelectorAll('.desk-utility-bar').length,
      fabDisplay: fab ? getComputedStyle(fab).display : 'missing',
      rawSlashMetas,
      railOverflow,
      sidebarHidden: Boolean(sidebar && (getComputedStyle(sidebar).display === 'none' || sidebar.getBoundingClientRect().width < 2))
    };
  })()`);
  assert.equal(desk.cardCount, 9, `[${label}] expected 9 library book cards, got ${desk.cardCount}`);
  assert.equal(desk.distinctIcons, 9, `[${label}] expected 9 distinct book icons, got ${desk.distinctIcons}`);
  assert.ok(desk.utilityBarCount >= 1, `[${label}] expected separated utility repo bar`);
  assert.equal(desk.fabDisplay, 'none', `[${label}] FAB must stay hidden on global desk`);
  assert.deepEqual(desk.rawSlashMetas, [], `[${label}] desk feed meta leaked raw slash: ${JSON.stringify(desk.rawSlashMetas)}`);
  assert.ok(desk.railOverflow && desk.railOverflow.scrollW <= desk.railOverflow.clientW + 1, `[${label}] desk filter rail clipped horizontally: ${JSON.stringify(desk.railOverflow)}`);
  const skillPillCount = await page.evaluate(`document.querySelectorAll('.desk-book-skill-pill').length`);
  assert.ok(skillPillCount >= 1, `[${label}] global desk should display skill pill badge on repos with skills (got ${skillPillCount})`);
  if (isDesktop) {
    await page.waitFor(`(() => { const s = document.getElementById('sidebar'); return Boolean(s && (getComputedStyle(s).display === 'none' || s.getBoundingClientRect().width < 2)); })()`, 2000).catch(() => {});
    const sidebarHidden = await page.evaluate(`(() => { const s = document.getElementById('sidebar'); return Boolean(s && (getComputedStyle(s).display === 'none' || s.getBoundingClientRect().width < 2)); })()`);
    assert.equal(sidebarHidden, true, `[${label}] desktop sidebar should auto-collapse on global desk`);
  }
}

async function assertDesktopTocHeader(page, label) {
  const tocCheck = await page.evaluate(`(() => {
    const header = document.querySelector('#tocSidebar .toc-header');
    const btns = Array.from(document.querySelectorAll('#tocLevelCtrl .toc-level-btn'));
    const visibleBtns = btns.filter((b) => b.getBoundingClientRect().height > 0);
    return {
      headerScrollW: header ? header.scrollWidth : 0,
      headerClientW: header ? header.clientWidth : 0,
      btnHeights: visibleBtns.map((b) => ({ text: b.textContent.trim(), height: b.getBoundingClientRect().height }))
    };
  })()`);
  assert.ok(tocCheck.headerScrollW <= tocCheck.headerClientW + 1, `[${label}] desktop .toc-header overflow: ${tocCheck.headerScrollW} > ${tocCheck.headerClientW}`);
  for (const b of tocCheck.btnHeights) {
    assert.ok(b.height <= 28, `[${label}] desktop #tocLevelCtrl button "${b.text}" wrapped vertically (height=${b.height})`);
  }

  const hasExcerptsTab = await page.evaluate(`(() => {
    const t = document.querySelector('#tocModeTabs [data-toc-tab="excerpts"]');
    return Boolean(t && t.getBoundingClientRect().height > 0);
  })()`);
  if (hasExcerptsTab) {
    const hadLevelCtrl = tocCheck.btnHeights.length > 0;
    await page.evaluate(`document.querySelector('#tocModeTabs [data-toc-tab="excerpts"]').click()`);
    await page.settle();
    const hiddenH = await page.evaluate(`document.getElementById('tocLevelCtrl')?.getBoundingClientRect().height || 0`);
    assert.equal(hiddenH, 0, `[${label}] #tocLevelCtrl must be hidden on excerpts tab (height=${hiddenH})`);
    await page.evaluate(`document.querySelector('#tocModeTabs [data-toc-tab="toc"]').click()`);
    await page.settle();
    if (hadLevelCtrl) {
      const restoredH = await page.evaluate(`document.getElementById('tocLevelCtrl')?.getBoundingClientRect().height || 0`);
      assert.ok(restoredH > 0, `[${label}] #tocLevelCtrl failed to restore on toc tab`);
    }
  }
}

async function assertMonographViews(page, baseUrl, label, { isMobile, screenshotPath }) {
  await page.navigate(`${baseUrl}/world_lens`);
  await waitRouteReady(page, `document.querySelectorAll('.monograph-chapter').length > 0`, `${label}:world_lens`);
  await assertCommonViewportAndHeader(page, `${label}:world_lens`, { isMobile });

  const info = await page.evaluate(`(() => {
    const pills = Array.from(document.querySelectorAll('.monograph-meta-pill')).map((a) => a.textContent.trim());
    const chapterTitles = Array.from(document.querySelectorAll('.monograph-ch-name')).map((h) => h.textContent.trim());
    const toggle = document.querySelector('.monograph-ch-toggle');
    const skillRows = Array.from(document.querySelectorAll('#monographSkillsSection .monograph-skill-row .monograph-toc-title')).map((el) => el.textContent.trim());
    return { pills, chapterTitles, toggleTextBefore: toggle ? toggle.textContent.trim() : '', skillRows };
  })()`);
  assert.ok(info.pills.some((p) => p.includes('README')) && info.pills.some((p) => p.includes('AGENTS')) && info.pills.some((p) => p.includes('Skills')), `[${label}] missing README/AGENTS/Skills hero pills: ${JSON.stringify(info.pills)}`);
  assert.equal(info.chapterTitles.includes('概览与导读'), false, `[${label}] duplicate 概览与导读 chapter must not appear`);
  assert.equal(info.chapterTitles.includes('根目录文档'), false, `[${label}] promoted README/AGENTS must not create 根目录文档`);
  assert.ok(info.toggleTextBefore.includes('8'), `[${label}] expected expand toggle text for 8 docs, got: ${info.toggleTextBefore}`);
  assert.ok(info.skillRows.includes('policy-decoder') && info.skillRows.includes('geopolitics-decoder'), `[${label}] monograph skills section missing expected skills: ${JSON.stringify(info.skillRows)}`);

  if (screenshotPath) await page.screenshot(screenshotPath);
  if (!isMobile) await assertDesktopTocHeader(page, `${label}:world_lens`);

  // Verify hero Skills pill jump + monograph inline filter hits skills cleanly
  await page.evaluate(`document.getElementById('monographSkillsPillBtn')?.click()`);
  await new Promise((r) => setTimeout(r, 350));
  await page.settle();
  if (screenshotPath && !isMobile) {
    await page.screenshot(screenshotPath.replace(/\.png$/, '-skills.png'));
  }
  await page.evaluate(`(() => {
    const inp = document.getElementById('monographFilterInput');
    if (inp) { inp.value = 'policy-decoder'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
  })()`);
  await page.settle();
  const skillFilterCheck = await page.evaluate(`(() => {
    const sec = document.getElementById('monographSkillsSection');
    const visibleSkills = Array.from(document.querySelectorAll('#monographSkillsSection .monograph-skill-row'))
      .filter((r) => getComputedStyle(r).display !== 'none')
      .map((r) => r.querySelector('.monograph-toc-title')?.textContent?.trim() || '');
    const noMatch = Boolean(document.getElementById('monographNoMatchHint'));
    return { secVisible: Boolean(sec && getComputedStyle(sec).display !== 'none'), visibleSkills, noMatch };
  })()`);
  assert.equal(skillFilterCheck.secVisible, true, `[${label}] skills section should remain visible when filtering skills`);
  assert.equal(skillFilterCheck.noMatch, false, `[${label}] filtering skills must not trigger no-match hint`);
  assert.ok(skillFilterCheck.visibleSkills.includes('policy-decoder'), `[${label}] skill filter missed policy-decoder: ${JSON.stringify(skillFilterCheck.visibleSkills)}`);
  await page.evaluate(`document.getElementById('monographFilterClearBtn')?.click()`);
  await page.settle();

  await page.evaluate(`document.querySelector('.monograph-ch-toggle').click()`);
  await page.settle();
  const afterToggle = await page.evaluate(`(() => {
    const btn = document.querySelector('.monograph-ch-toggle');
    return {
      expanded: Boolean(btn?.closest('.monograph-chapter')?.classList.contains('is-expanded')),
      text: btn?.textContent.trim() || ''
    };
  })()`);
  assert.equal(afterToggle.expanded, true, `[${label}] chapter failed to expand`);
  assert.equal(afterToggle.text, '收起', `[${label}] expanded toggle label should be 收起, got ${afterToggle.text}`);

  await page.navigate(`${baseUrl}/research_flow`);
  await waitRouteReady(page, `document.querySelectorAll('.monograph-chapter').length > 0`, `${label}:research_flow`);
  const rfChapters = await page.evaluate(`Array.from(document.querySelectorAll('.monograph-ch-name')).map((h) => h.textContent.trim())`);
  assert.deepEqual(rfChapters, ['topic-a', 'topic-b'], `[${label}] research_flow dossier/ must auto-unwrap into topic-a, topic-b`);

  // Verify SKILL.md reading page: semantic tab title, SKILL badge, copy button, and Frontmatter preview
  await page.navigate(`${baseUrl}/world_lens/.agents/skills/policy-decoder/SKILL.md`);
  await waitRouteReady(page, `document.querySelector('.article-special-badge.is-skill') !== null`, `${label}:skill-doc`);
  const skillDocInfo = await page.evaluate(`(() => {
    const badge = document.querySelector('.article-special-badge.is-skill')?.textContent?.trim() || '';
    const copyBtn = document.querySelector('#copyAgentsRawBtn.btn-skill-copy')?.textContent?.trim() || '';
    const fmName = document.querySelector('.doc-properties-card .prop-preview-name')?.textContent?.trim() || '';
    const fmDesc = document.querySelector('.doc-properties-card .prop-preview-desc')?.textContent?.trim() || '';
    return { title: document.title, badge, copyBtn, fmName, fmDesc };
  })()`);
  assert.ok(skillDocInfo.title.includes('policy-decoder') && !skillDocInfo.title.startsWith('SKILL -'), `[${label}] SKILL.md tab title must resolve to skill name, got: ${skillDocInfo.title}`);
  assert.ok(skillDocInfo.badge.includes('policy-decoder'), `[${label}] SKILL.md badge missing skill name: ${skillDocInfo.badge}`);
  assert.ok(skillDocInfo.copyBtn.length > 0, `[${label}] SKILL.md copy button missing`);
  assert.equal(skillDocInfo.fmName, 'policy-decoder', `[${label}] SKILL.md frontmatter collapsed preview missing name`);
  assert.ok(skillDocInfo.fmDesc.includes('政策解读'), `[${label}] SKILL.md frontmatter collapsed preview missing description: ${skillDocInfo.fmDesc}`);
  if (screenshotPath && !isMobile) {
    await page.screenshot(screenshotPath.replace(/\.png$/, '-skill-doc.png'));
  }

  // Verify global quick search resolves SKILL.md as semantic skill title with SKILL badge
  if (!isMobile) {
    await page.evaluate(`document.getElementById('quickSearchBtn')?.click()`);
    await page.waitFor(`document.getElementById('searchModal')?.classList.contains('open')`, 4000);
    await page.evaluate(`(() => {
      const inp = document.getElementById('modalSearchInput');
      if (inp) { inp.value = 'policy-decoder'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
    })()`);
    await page.waitFor(`document.querySelectorAll('#modalSearchResults .search-item-skill-tag').length > 0`, 5000);
    const searchSkillInfo = await page.evaluate(`(() => {
      const first = document.querySelector('#modalSearchResults .search-result-item');
      return {
        text: first ? first.textContent.trim() : '',
        hasTag: Boolean(first && first.querySelector('.search-item-skill-tag'))
      };
    })()`);
    assert.equal(searchSkillInfo.hasTag, true, `[${label}] search result for policy-decoder missing SKILL tag`);
    assert.ok(searchSkillInfo.text.includes('policy-decoder'), `[${label}] search result missing skill title: ${searchSkillInfo.text}`);
    await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`!document.getElementById('searchModal')?.classList.contains('open')`, 4000);

    // Verify utility repo (all-code) lazy subtree expansion on deep route
    await page.navigate(`${baseUrl}/files/level1/level2/level3/deep-doc.md`);
    await waitRouteReady(page, `document.getElementById('articleBody')?.textContent?.includes('Deep Utility Doc')`, `${label}:utility-lazy-doc`);
    await page.waitFor(`document.querySelector('.tree-file-row[data-path="level1/level2/level3/deep-doc.md"]') !== null`, 5000);
  }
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
        const target = pending[${nextScrollIdx} % pending.length];
        target.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      return { total: wrappers.length, rendered, pending: pending.length };
    })()`).catch(() => ({ total: 0, rendered: 0, pending: 1 }));
    lastCount = info.rendered;
    if (info.rendered >= expectedCount) return;
    nextScrollIdx++;
    await new Promise((r) => setTimeout(r, 250));
  }
  const errs = page.getErrors();
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${expectedCount} Mermaid SVG(s) (rendered=${lastCount}, errors=${JSON.stringify(errs)})`);
}

async function assertArticleView(page, baseUrl, label, { isMobile, isDesktopLight, screenshotPath }) {
  await page.navigate(`${baseUrl}${ARTICLE_ROUTE}`);
  await waitRouteReady(page, `document.querySelectorAll('.mermaid-wrapper').length > 0`, `${label}:article-mount`);
  await waitForMermaidSvgs(page, 1, 18000);
  await page.evaluate(`document.getElementById('contentArea')?.scrollTo({ top: 0, behavior: 'instant' })`);
  await page.settle();
  await assertCommonViewportAndHeader(page, `${label}:article`, { isMobile });

  const metrics = await page.evaluate(`(() => {
    const article = document.getElementById('articleContainer');
    const ar = article.getBoundingClientRect();
    const tableWrap = document.querySelector('.table-scroll-wrap');
    const tr = tableWrap ? tableWrap.getBoundingClientRect() : null;
    const codeBlocks = Array.from(document.querySelectorAll('.code-block-wrapper'));
    const allCollapsed = codeBlocks.length >= 2 && codeBlocks.every((el) => el.classList.contains('is-collapsed'));
    const mermaidWrap = document.querySelector('.mermaid-wrapper');
    const mermaidVp = mermaidWrap.querySelector('.mermaid-viewport');
    const mermaidSvg = mermaidVp.querySelector('svg');
    const mwr = mermaidWrap.getBoundingClientRect();
    const msr = mermaidSvg.getBoundingClientRect();
    const fab = document.querySelector('.fab-container');
    const fr = fab ? fab.getBoundingClientRect() : null;
    const fabCS = fab ? getComputedStyle(fab) : null;
    return {
      vw: window.innerWidth, vh: window.innerHeight, articleWidth: ar.width,
      tableWrapWidth: tr ? tr.width : 0, codeCount: codeBlocks.length, allCollapsed,
      mermaidWrapWidth: mwr.width, mermaidSvgWidth: msr.width,
      mermaidScrollW: mermaidVp.scrollWidth, mermaidClientW: mermaidVp.clientWidth,
      fabDisplay: fabCS ? fabCS.display : 'missing',
      fabRect: fr ? { left: fr.left, right: fr.right, top: fr.top, bottom: fr.bottom } : null
    };
  })()`);

  assert.ok(metrics.tableWrapWidth > 0 && metrics.tableWrapWidth <= metrics.articleWidth + 2, `[${label}] table-scroll-wrap broke out of article column: ${metrics.tableWrapWidth} > ${metrics.articleWidth}`);
  assert.equal(metrics.allCollapsed, true, `[${label}] all code blocks must default to collapsed (count=${metrics.codeCount})`);
  assert.ok(metrics.mermaidSvgWidth <= metrics.mermaidWrapWidth + 2, `[${label}] mermaid SVG overflowed wrapper: ${metrics.mermaidSvgWidth} > ${metrics.mermaidWrapWidth}`);
  assert.ok(metrics.mermaidScrollW <= metrics.mermaidClientW + 2, `[${label}] mermaid viewport forced horizontal scroll: ${metrics.mermaidScrollW} > ${metrics.mermaidClientW}`);

  if (isMobile) {
    assert.notEqual(metrics.fabDisplay, 'none', `[${label}] mobile article must display FAB`);
    assert.ok(metrics.fabRect && metrics.fabRect.left >= 0 && metrics.fabRect.right <= metrics.vw + 1 && metrics.fabRect.bottom <= metrics.vh + 1, `[${label}] mobile FAB out of viewport: ${JSON.stringify(metrics.fabRect)}`);
  }
  if (screenshotPath) await page.screenshot(screenshotPath);
  if (!isMobile) await assertDesktopTocHeader(page, `${label}:article`);

  await page.evaluate(`document.querySelector('.mermaid-fullscreen-btn').click()`);
  await page.waitFor(`document.getElementById('mermaidModal')?.classList.contains('open')`, 5000);
  await page.settle();
  const barBox = await page.evaluate(`(() => {
    const bar = document.getElementById('mermaidLightboxBar');
    if (!bar) return null;
    const r = bar.getBoundingClientRect();
    return { vw: window.innerWidth, vh: window.innerHeight, left: r.left, right: r.right, bottom: r.bottom, height: r.height };
  })()`);
  assert.ok(barBox && barBox.height > 0 && barBox.left >= 0 && barBox.right <= barBox.vw + 1 && barBox.bottom <= barBox.vh + 1, `[${label}] mermaid lightbox action bar out of viewport: ${JSON.stringify(barBox)}`);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`!document.getElementById('mermaidModal')?.classList.contains('open')`, 5000);

  if (isDesktopLight) {
    await page.evaluate(`document.getElementById('fontSettingBtn').click()`);
    await page.waitFor(`document.getElementById('fontPopover') && getComputedStyle(document.getElementById('fontPopover')).display !== 'none'`, 5000);
    await page.evaluate(`document.querySelector('.font-opt-btn[data-font="puhuiti"]').click()`);
    await page.settle();
    const fontFamily = await page.evaluate(`getComputedStyle(document.body).fontFamily`);
    assert.ok(fontFamily.includes('AlibabaPuHuiTi'), `[${label}] global font switch failed: body fontFamily=${fontFamily}`);
    await page.evaluate(`document.querySelector('.font-opt-btn[data-font="system"]').click()`);
    await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  }
}

async function assertExtremeArticle(page, baseUrl, label, { isMobile, screenshotPath }) {
  await page.navigate(`${baseUrl}${EXTREME_ROUTE}`);
  await waitRouteReady(page, `document.querySelectorAll('.mermaid-wrapper').length >= 2`, `${label}:extreme-mount`);
  await waitForMermaidSvgs(page, 2, 18000);
  await page.evaluate(`document.getElementById('contentArea')?.scrollTo({ top: 0, behavior: 'instant' })`);
  await page.settle();
  await assertCommonViewportAndHeader(page, `${label}:extreme`, { isMobile });

  const checks = await page.evaluate(`(() => {
    const vw = window.innerWidth;
    const htmlScrollW = document.documentElement.scrollWidth;
    const article = document.getElementById('articleContainer');
    const ar = article.getBoundingClientRect();

    // 1. Check .doc-properties-card preview tags never clip mid-glyph
    const card = document.getElementById('docPropertiesCard');
    const preview = card ? card.querySelector('.doc-properties-preview') : null;
    const pr = preview ? preview.getBoundingClientRect() : null;
    const clippedTags = [];
    if (preview && pr) {
      preview.querySelectorAll('.prop-preview-tag').forEach((tag) => {
        const cs = getComputedStyle(tag);
        const tr = tag.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || tr.width === 0) return;
        if (tr.right > pr.right + 1 || tag.scrollWidth > tag.clientWidth + 1) {
          clippedTags.push({ text: tag.textContent.trim(), tagRight: tr.right, previewRight: pr.right, scrollW: tag.scrollWidth, clientW: tag.clientWidth });
        }
      });
    }

    // 2. Check all text/heading/link/inline-code/blockquote/math elements fit viewport
    const overflows = [];
    document.querySelectorAll('.markdown-body > p, .markdown-body > h1, .markdown-body > h2, .markdown-body > h3, .markdown-body > blockquote, .markdown-body > ul, .markdown-body a, .markdown-body code:not(pre code)').forEach((el) => {
      if (el.closest('.table-scroll-wrap, .mermaid-wrapper, .code-block-wrapper')) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      if (r.right > vw + 1.5) {
        overflows.push({ tag: el.tagName, text: (el.textContent || '').trim().slice(0, 32), right: r.right, vw });
      }
    });

    // 3. Check 12-col table scroll container width
    const tblWrap = document.querySelector('.table-scroll-wrap');
    const tblWrapW = tblWrap ? tblWrap.getBoundingClientRect().width : 0;

    // 4. Check math block fits or scrolls internally
    const mathBlock = document.querySelector('.doclens-math-block');
    const mathOverflowPage = mathBlock ? (mathBlock.getBoundingClientRect().right > vw + 1.5) : false;

    // 5. Check all Mermaid SVGs
    const mermaidIssues = [];
    document.querySelectorAll('.mermaid-wrapper').forEach((wrap, idx) => {
      const vp = wrap.querySelector('.mermaid-viewport');
      const svg = vp?.querySelector('svg');
      if (!svg) {
        mermaidIssues.push({ idx, issue: 'missing svg' });
        return;
      }
      const wr = wrap.getBoundingClientRect();
      const sr = svg.getBoundingClientRect();
      if (sr.width > wr.width + 2) mermaidIssues.push({ idx, issue: 'svg wider than wrapper', svgW: sr.width, wrapW: wr.width });
      if (vp.scrollWidth > vp.clientWidth + 2) mermaidIssues.push({ idx, issue: 'viewport forces scroll', scrollW: vp.scrollWidth, clientW: vp.clientWidth });
    });

    // 6. Check task-list items have no leading bullet
    const taskItems = Array.from(document.querySelectorAll('li.task-list-item')).map((li) => getComputedStyle(li).listStyleType);

    return {
      vw, htmlScrollW, articleW: ar.width, clippedTags, overflows, tblWrapW, mathOverflowPage, mermaidIssues, taskItems
    };
  })()`);

  const issues = [];
  if (checks.htmlScrollW > checks.vw + 1) issues.push(`page horizontal overflow: ${checks.htmlScrollW} > ${checks.vw}`);
  if (checks.clippedTags.length > 0) issues.push(`clipped .prop-preview-tag: ${JSON.stringify(checks.clippedTags)}`);
  if (checks.overflows.length > 0) issues.push(`inline/block overflow: ${JSON.stringify(checks.overflows.slice(0, 5))}`);
  if (checks.tblWrapW > checks.articleW + 2) issues.push(`12-col table broke out: ${checks.tblWrapW} > ${checks.articleW}`);
  if (checks.mathOverflowPage) issues.push('math block overflowed viewport');
  if (checks.mermaidIssues.length > 0) issues.push(`mermaid issues: ${JSON.stringify(checks.mermaidIssues)}`);
  if (checks.taskItems.length === 0) issues.push('expected task-list items in extreme article');
  if (checks.taskItems.some((t) => t !== 'none')) issues.push(`task-list double bullet detected: ${JSON.stringify(checks.taskItems)}`);

  if (screenshotPath) await page.screenshot(screenshotPath);

  // Expand properties card and confirm zero overflow
  await page.evaluate(`document.getElementById('docPropertiesHeader')?.click()`);
  await page.settle();
  const expandedOverflow = await page.evaluate(`({ scrollW: document.documentElement.scrollWidth, vw: window.innerWidth })`);
  if (expandedOverflow.scrollW > expandedOverflow.vw + 1) {
    issues.push(`expanded doc-properties-card overflow: ${expandedOverflow.scrollW} > ${expandedOverflow.vw}`);
  }
  await page.evaluate(`document.getElementById('docPropertiesHeader')?.click()`);

  // Toggle direction on complex flowchart if button exists
  const hasDirToggle = await page.evaluate(`Boolean(document.querySelector('.mermaid-dir-toggle-btn'))`);
  if (hasDirToggle) {
    await page.evaluate(`document.querySelector('.mermaid-dir-toggle-btn').click()`);
    await new Promise((r) => setTimeout(r, 150));
  }

  return issues;
}

async function assertModalAndDrawerMatrix(page, label, { isMobile, screenshots = {} }) {
  const issues = [];

  // 1. Search Modal
  await page.evaluate(`document.getElementById('quickSearchBtn').click()`);
  await page.waitFor(`document.getElementById('searchModal')?.classList.contains('open')`, 5000);
  await page.evaluate(`(() => {
    const inp = document.getElementById('modalSearchInput');
    if (inp) { inp.value = '压测'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
  })()`);
  await page.waitFor(`!document.querySelector('#searchModal .search-modal-recent-header') && document.querySelectorAll('#searchModal .search-result-item .search-highlight').length > 0`, 5000);
  await page.settle();
  const searchBox = await page.evaluate(`(() => {
    const card = document.querySelector('#searchModal .modal-search-card');
    const r = card.getBoundingClientRect();
    const badgeOverflow = Array.from(document.querySelectorAll('#searchModal .search-result-item')).some((it) => {
      const ir = it.getBoundingClientRect();
      const b = it.querySelector('.search-item-repo-badge');
      return ir.right > r.right + 1 || (b && b.getBoundingClientRect().right > ir.right + 1);
    });
    return { vw: window.innerWidth, vh: window.innerHeight, left: r.left, right: r.right, bottom: r.bottom, scrollW: card.scrollWidth, clientW: card.clientWidth, badgeOverflow };
  })()`);
  if (searchBox.left < -1 || searchBox.right > searchBox.vw + 1 || searchBox.scrollW > searchBox.clientW + 2 || searchBox.badgeOverflow) {
    issues.push(`#searchModal overflow: ${JSON.stringify(searchBox)}`);
  }
  if (screenshots.search) await page.screenshot(screenshots.search);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`!document.getElementById('searchModal')?.classList.contains('open')`, 5000);

  // 2. Share Hub Modal (with pre-seeded share card!)
  await page.evaluate(`document.getElementById('sharesHubBtn').click()`);
  await page.waitFor(`document.getElementById('sharesHubModal')?.classList.contains('open')`, 5000);
  await page.waitFor(`document.querySelectorAll('#sharesHubModal .share-card-item').length > 0`, 5000);
  await page.settle();
  const shareBox = await page.evaluate(`(() => {
    const card = document.querySelector('#sharesHubModal .modal-shares-hub-card');
    const item = document.querySelector('#sharesHubModal .share-card-item');
    const metricsBar = document.querySelector('#sharesHubModal .shares-metrics-bar');
    const cr = card.getBoundingClientRect();
    const ir = item.getBoundingClientRect();
    const metricCards = Array.from(document.querySelectorAll('#sharesHubModal .share-metric-card'));
    const clippedMetric = metricCards.some((m) => {
      const mr = m.getBoundingClientRect();
      return mr.left < cr.left - 1 || mr.right > cr.right + 1;
    });
    return {
      vw: window.innerWidth, cardLeft: cr.left, cardRight: cr.right,
      cardScrollW: card.scrollWidth, cardClientW: card.clientWidth, itemRight: ir.right,
      metricsScrollW: metricsBar ? metricsBar.scrollWidth : 0,
      metricsClientW: metricsBar ? metricsBar.clientWidth : 0,
      metricCount: metricCards.length, clippedMetric
    };
  })()`);
  if (shareBox.cardLeft < -1 || shareBox.cardRight > shareBox.vw + 1 || shareBox.itemRight > shareBox.vw + 1 || shareBox.cardScrollW > shareBox.cardClientW + 2) {
    issues.push(`#sharesHubModal overflow: ${JSON.stringify(shareBox)}`);
  }
  if (shareBox.metricCount !== 5 || shareBox.metricsScrollW > shareBox.metricsClientW + 1 || shareBox.clippedMetric) {
    issues.push(`#sharesHubModal metrics bar clipped: ${JSON.stringify(shareBox)}`);
  }
  if (screenshots.shareHub) await page.screenshot(screenshots.shareHub);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`!document.getElementById('sharesHubModal')?.classList.contains('open')`, 5000);

  // 3. Excerpts Hub Modal (on extreme article: 0 doc excerpts, 1 repo excerpt -> auto-fallback to 'repo')
  await page.evaluate(`document.getElementById('excerptsHubBtn').click()`);
  await page.waitFor(`document.getElementById('excerptsHubModal')?.classList.contains('open')`, 5000);
  await page.waitFor(`document.querySelectorAll('#excerptsHubModal .excerpt-card').length > 0`, 5000);
  await page.settle();
  const exBox = await page.evaluate(`(() => {
    const card = document.querySelector('#excerptsHubModal .modal-excerpts-hub-card');
    const r = card.getBoundingClientRect();
    const activeScope = document.querySelector('#excerptsHubScopes .excerpts-scope-btn.active')?.getAttribute('data-hub-scope') || '';
    const statusHidden = getComputedStyle(document.getElementById('excerptsHubStatusBar')).display === 'none';
    const repoSelectHidden = getComputedStyle(document.getElementById('excerptsHubRepoFilter')).display === 'none';
    const repoPillCount = document.querySelectorAll('#excerptsHubList .excerpt-repo-pill').length;
    return {
      vw: window.innerWidth, left: r.left, right: r.right, scrollW: card.scrollWidth, clientW: card.clientWidth,
      activeScope, statusHidden, repoSelectHidden, repoPillCount
    };
  })()`);
  if (exBox.left < -1 || exBox.right > exBox.vw + 1 || exBox.scrollW > exBox.clientW + 2) {
    issues.push(`#excerptsHubModal overflow: ${JSON.stringify(exBox)}`);
  }
  if (exBox.activeScope !== 'repo' || !exBox.statusHidden || !exBox.repoSelectHidden || exBox.repoPillCount !== 0) {
    issues.push(`#excerptsHubModal smart repo-fallback state mismatch: ${JSON.stringify(exBox)}`);
  }
  if (screenshots.excerptsHub) await page.screenshot(screenshots.excerptsHub);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`!document.getElementById('excerptsHubModal')?.classList.contains('open')`, 5000);

  if (isMobile) {
    // 4. Mobile Sidebar Drawer
    await page.evaluate(`document.getElementById('menuBtn').click()`);
    await page.waitFor(`document.getElementById('sidebar')?.classList.contains('open')`, 5000);
    await new Promise((r) => setTimeout(r, 220));
    const sbBox = await page.evaluate(`(() => {
      const sb = document.getElementById('sidebar');
      const r = sb.getBoundingClientRect();
      return { vw: window.innerWidth, left: r.left, right: r.right, scrollW: sb.scrollWidth, clientW: sb.clientWidth };
    })()`);
    if (sbBox.right > sbBox.vw + 1 || sbBox.scrollW > sbBox.clientW + 2) {
      issues.push(`mobile #sidebar overflow: ${JSON.stringify(sbBox)}`);
    }
    await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.settle();

    // 5. Mobile TOC Bottom Sheet (on extreme article with long CJK heading)
    await page.evaluate(`document.getElementById('fabTocBtn').click()`);
    await page.waitFor(`document.getElementById('mobileTocModal')?.classList.contains('open')`, 5000);
    await new Promise((r) => setTimeout(r, 220));
    const tocBox = await page.evaluate(`(() => {
      const card = document.querySelector('#mobileTocModal .bottom-sheet-card');
      const r = card.getBoundingClientRect();
      const btns = Array.from(document.querySelectorAll('#mobileTocLevelCtrl .toc-level-btn'))
        .filter((b) => b.getBoundingClientRect().height > 0)
        .map((b) => ({ text: b.textContent.trim(), height: b.getBoundingClientRect().height }));
      return { vw: window.innerWidth, left: r.left, right: r.right, scrollW: card.scrollWidth, clientW: card.clientWidth, btns };
    })()`);
    if (tocBox.left < -1 || tocBox.right > tocBox.vw + 1 || tocBox.scrollW > tocBox.clientW + 2) {
      issues.push(`#mobileTocModal overflow: ${JSON.stringify(tocBox)}`);
    }
    for (const b of tocBox.btns) {
      if (b.height > 28) issues.push(`#mobileTocLevelCtrl button "${b.text}" wrapped vertically (height=${b.height})`);
    }
    if (screenshots.mobileToc) await page.screenshot(screenshots.mobileToc);
    await page.evaluate(`document.querySelector('#mobileTocLevelCtrl .toc-level-btn[data-level="all"]')?.click()`);
    const hasMobileExTab = await page.evaluate(`Boolean(document.querySelector('#mobileTocModeTabs [data-mobile-toc-tab="excerpts"]')?.getBoundingClientRect().height > 0)`);
    if (hasMobileExTab) {
      await page.evaluate(`document.querySelector('#mobileTocModeTabs [data-mobile-toc-tab="excerpts"]').click()`);
      await page.settle();
      const exHidden = await page.evaluate(`({
        levelH: document.getElementById('mobileTocLevelCtrl')?.getBoundingClientRect().height || 0,
        mindmapH: document.getElementById('mobileMindmapBtn')?.getBoundingClientRect().height || 0
      })`);
      if (exHidden.levelH > 0 || exHidden.mindmapH > 0) {
        issues.push(`#mobileTocModal excerpts tab did not hide level/mindmap controls: ${JSON.stringify(exHidden)}`);
      }
      await page.evaluate(`document.querySelector('#mobileTocModeTabs [data-mobile-toc-tab="toc"]').click()`);
      await page.settle();
      const tocRestored = await page.evaluate(`({
        levelH: document.getElementById('mobileTocLevelCtrl')?.getBoundingClientRect().height || 0,
        mindmapH: document.getElementById('mobileMindmapBtn')?.getBoundingClientRect().height || 0
      })`);
      if (tocBox.btns.length > 0 && tocRestored.levelH === 0) {
        issues.push(`#mobileTocModal toc tab failed to restore #mobileTocLevelCtrl`);
      }
      if (tocRestored.mindmapH === 0) {
        issues.push(`#mobileTocModal toc tab failed to restore #mobileMindmapBtn`);
      }
    }
    await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`!document.getElementById('mobileTocModal')?.classList.contains('open')`, 5000);
  }

  return issues;
}

async function runProfile(browser, fixture, sessionValue, p, { suite, screenshotsDir }) {
  const t0 = performance.now();
  const shot = (name) => (screenshotsDir ? path.join(screenshotsDir, name) : '');
  const page = await browser.openPage({ initScript: INIT_LANG_SCRIPT });
  const collectedIssues = [];

  try {
    await page.setCookie({
      name: 'doc_lens_session',
      value: sessionValue,
      url: fixture.baseUrl,
      httpOnly: true,
      path: '/'
    });
    await page.setViewport({ width: p.width, height: p.height, mobile: p.mobile });
    await page.navigate(`${fixture.baseUrl}/`);
    await applyTheme(page, p.theme);
    await waitRouteReady(page, `document.querySelectorAll('.desk-book-card').length === 9`, `${p.id}:desk`);
    await assertCommonViewportAndHeader(page, `${p.id}:desk`, { isMobile: p.mobile });
    await assertGlobalDesk(page, `${p.id}:desk`, { isDesktop: !p.mobile });

    if (p.id === 'desktop-light') {
      if (screenshotsDir) await page.screenshot(shot('01-desk-desktop-light.png'));
      await assertWorkspaceSwitcher(page, p.id, { isDesktop: true, screenshotPath: shot('03-switcher-desktop-light.png') });
      await assertHeaderPopovers(page, p.id);
      await assertMonographViews(page, fixture.baseUrl, p.id, { isMobile: false, screenshotPath: shot('02-monograph-desktop-light.png') });
      await assertArticleView(page, fixture.baseUrl, p.id, { isMobile: false, isDesktopLight: true, screenshotPath: '' });
      if (suite === 'full') {
        const ext = await assertExtremeArticle(page, fixture.baseUrl, p.id, { isMobile: false, screenshotPath: shot('08-extreme-desktop-light.png') });
        collectedIssues.push(...ext.map((e) => `[${p.id}:extreme] ${e}`));
        const mod = await assertModalAndDrawerMatrix(page, p.id, { isMobile: false });
        collectedIssues.push(...mod.map((e) => `[${p.id}:modal] ${e}`));
      }
    } else if (p.id === 'desktop-dark') {
      await assertArticleView(page, fixture.baseUrl, p.id, { isMobile: false, isDesktopLight: false, screenshotPath: shot('04-article-desktop-dark.png') });
    } else if (p.id === 'mobile-393-light') {
      await assertWorkspaceSwitcher(page, p.id, { isDesktop: false, screenshotPath: shot('06-switcher-mobile-393-light.png') });
      await assertMonographViews(page, fixture.baseUrl, p.id, { isMobile: true, screenshotPath: shot('16-monograph-mobile-393-light.png') });
      await assertArticleView(page, fixture.baseUrl, p.id, { isMobile: true, isDesktopLight: false, screenshotPath: shot('05-article-mobile-393-light.png') });
      if (suite === 'full') {
        await page.evaluate(`document.getElementById('excerptsHubBtn').click()`);
        await page.waitFor(`document.getElementById('excerptsHubModal')?.classList.contains('open')`, 5000);
        await page.waitFor(`document.querySelectorAll('#excerptsHubModal .excerpt-card').length > 0`, 5000);
        await page.settle();
        const docHub = await page.evaluate(`(() => {
          const activeScope = document.querySelector('#excerptsHubScopes .excerpts-scope-btn.active')?.getAttribute('data-hub-scope') || '';
          const statusHidden = getComputedStyle(document.getElementById('excerptsHubStatusBar')).display === 'none';
          const repoSelectHidden = getComputedStyle(document.getElementById('excerptsHubRepoFilter')).display === 'none';
          const docMetaCount = document.querySelectorAll('#excerptsHubList .excerpt-repo-pill, #excerptsHubList .excerpt-doc-name').length;
          const compactHeaderCount = document.querySelectorAll('#excerptsHubList .excerpt-card-doc').length;
          const inlineTimeCount = document.querySelectorAll('#excerptsHubList .excerpt-card-actions .excerpt-time').length;
          const actionsEl = document.querySelector('#excerptsHubList .excerpt-card-actions');
          const actionsHeight = actionsEl ? Math.round(actionsEl.getBoundingClientRect().height) : 0;
          return { activeScope, statusHidden, repoSelectHidden, docMetaCount, compactHeaderCount, inlineTimeCount, actionsHeight };
        })()`);
        if (docHub.activeScope !== 'doc' || !docHub.statusHidden || !docHub.repoSelectHidden || docHub.docMetaCount !== 0 || docHub.compactHeaderCount !== 0 || docHub.inlineTimeCount !== 1 || docHub.actionsHeight === 0 || docHub.actionsHeight > 34) {
          collectedIssues.push(`[${p.id}:excerpts-doc] smart doc scope mismatch: ${JSON.stringify(docHub)}`);
        }
        await page.evaluate(`document.getElementById('excerptsHubMoreBtn').click()`);
        await page.settle();
        const moreOpen = await page.evaluate(`getComputedStyle(document.getElementById('excerptsHubMoreMenu')).display !== 'none'`);
        if (!moreOpen) collectedIssues.push(`[${p.id}:excerpts-doc] #excerptsHubMoreMenu failed to open`);
        await page.evaluate(`document.getElementById('excerptsHubMoreBtn').click()`);
        await page.settle();
        if (screenshotsDir) await page.screenshot(shot('15-excerpts-hub-mobile-393-light.png'));
        await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await page.waitFor(`!document.getElementById('excerptsHubModal')?.classList.contains('open')`, 5000);
      }
    } else if (p.id === 'mobile-360-dark') {
      if (suite === 'full' && screenshotsDir) await page.screenshot(shot('11-desk-mobile-360-dark.png'));
      await assertWorkspaceSwitcher(page, p.id, { isDesktop: false, screenshotPath: '' });
      await assertHeaderPopovers(page, p.id);
      await assertArticleView(page, fixture.baseUrl, p.id, { isMobile: true, isDesktopLight: false, screenshotPath: shot('07-article-mobile-360-dark.png') });
      if (suite === 'full') {
        const ext = await assertExtremeArticle(page, fixture.baseUrl, p.id, { isMobile: true, screenshotPath: shot('09-extreme-mobile-360-dark.png') });
        collectedIssues.push(...ext.map((e) => `[${p.id}:extreme] ${e}`));
        const mod = await assertModalAndDrawerMatrix(page, p.id, {
          isMobile: true,
          screenshots: {
            shareHub: shot('10-shares-hub-mobile-360-dark.png'),
            mobileToc: shot('12-mobile-toc-360-dark.png'),
            excerptsHub: shot('13-excerpts-hub-mobile-360-dark.png'),
            search: shot('14-search-mobile-360-dark.png')
          }
        });
        collectedIssues.push(...mod.map((e) => `[${p.id}:modal] ${e}`));
      }
    }

    const runtimeErrors = page.getErrors();
    if (runtimeErrors.length > 0) {
      collectedIssues.push(...runtimeErrors.map((e) => `[${p.id}:runtime] ${e}`));
    }

    const ms = Math.round(performance.now() - t0);
    return { id: p.id, width: p.width, height: p.height, theme: p.theme, ms, issues: collectedIssues };
  } finally {
    page.close();
  }
}

async function main() {
  const startedAt = performance.now();
  const { screenshotsDir, binPath, suite } = parseArgs(process.argv.slice(2));
  ensureBinary(binPath);
  if (screenshotsDir) fs.mkdirSync(screenshotsDir, { recursive: true });

  const fixture = await startFixtureServer({ binPath });
  const browser = await launchBrowserSession();
  try {
    const sessionValue = await loginViaAPIAndSeed(fixture.baseUrl, fixture.password, suite === 'full');
    const allProfiles = [
      { id: 'desktop-light', width: 1440, height: 900, mobile: false, theme: 'light' },
      { id: 'desktop-dark', width: 1440, height: 900, mobile: false, theme: 'dark' },
      { id: 'mobile-393-light', width: 393, height: 844, mobile: true, theme: 'light' },
      { id: 'mobile-360-dark', width: 360, height: 780, mobile: true, theme: 'dark' }
    ];
    const profiles = suite === 'fast'
      ? allProfiles.filter((p) => p.id === 'desktop-light' || p.id === 'mobile-360-dark')
      : allProfiles;

    const results = await Promise.all(
      profiles.map((p) => runProfile(browser, fixture, sessionValue, p, { suite, screenshotsDir }))
    );

    const allIssues = [];
    for (const r of results) {
      const tag = r.issues.length === 0 ? 'PASS' : 'FAIL';
      console.log(`${tag} ${r.id} (${r.width}x${r.height} ${r.theme}) [${r.ms}ms]`);
      allIssues.push(...r.issues);
    }

    const totalMs = Math.round(performance.now() - startedAt);
    assert.deepEqual(allIssues, [], `UI smoke gate (${suite}) detected ${allIssues.length} issue(s):\n${allIssues.join('\n')}`);
    console.log(`UI smoke gate [${suite}] (${browser.isHeadlessShell ? 'headless-shell' : 'chrome'}): ALL ${profiles.length} profiles passed in ${totalMs}ms.`);
  } finally {
    await browser.close();
    await fixture.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
