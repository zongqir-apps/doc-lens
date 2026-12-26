import { icon, SVG_ICONS } from './icons.js';
import { openMobileSidebar } from './preferences.js';
import { routeTo } from './reader.js';
import { getRepoAccent, getRepoIconName, getSpecialDocKind, isAgentMetaDirName, parseRepoDisplay, resolveDocDisplayTitle } from './repo-meta.js';
import { openQuickSearchModal } from './search.js';
import { el, state } from './state.js';
import { buildHomeToc } from './toc.js';
import { expandPathToNode, findRepoForRoute } from './tree.js';
import { getSavedScrollPos } from './user-state.js';
import { cleanDocTitle, escapeHtml, formatTimeAgo, joinRoute, safeDecodeURIComponent } from './utils.js';
import { isGlobalDeskEnabled, syncWorkspaceSwitcherUI } from './workspace-switcher.js';

const INITIAL_CHAPTER_DOCS = 6;
const INITIAL_SKILLS_DOCS = 8;
const DOC_FILE_RE = /\.(md|markdown|mdown|html|txt|pdf)$/i;
const ROOT_DOC_FILE_RE = /\.(md|markdown|mdown|html|pdf)$/i;
const SKILL_ENTRY_FILE_RE = /^skill\.md$/i;
const SKILL_CONTAINER_DIR_RE = /^skills?$/i;

function formatCompactDocDate(modTimeSec) {
  const ts = Number(modTimeSec) || 0;
  if (ts <= 0) return '';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const nowYear = new Date().getFullYear();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y === nowYear ? `${m}.${day}` : `${String(y).slice(-2)}.${m}.${day}`;
}

export function extractRootSpecialDocs(treeData, cleanPrefix) {
  if (!treeData || !Array.isArray(treeData.children)) return [];
  const readmes = [];
  const agents = [];
  for (const child of treeData.children) {
    if (!child || child.is_dir) continue;
    const kind = getSpecialDocKind(child.name);
    if (!kind) continue;
    const item = {
      kind,
      name: child.name,
      baseLabel: String(child.name || '').replace(/\.[^.]+$/, '').toUpperCase(),
      path: child.path,
      fullRoute: joinRoute(cleanPrefix, child.path)
    };
    if (kind === 'readme') readmes.push(item);
    else if (kind === 'agents') agents.push(item);
  }
  return [...readmes, ...agents];
}

export function extractAgentSkillsFromTree(treeData, cleanPrefix) {
  if (!treeData || !Array.isArray(treeData.children)) {
    return { docs: [], skillCount: 0, dirLabel: '.agents/skills' };
  }

  const agentDirs = treeData.children.filter((node) => node && node.is_dir && isAgentMetaDirName(node.name));
  if (agentDirs.length === 0) {
    return { docs: [], skillCount: 0, dirLabel: '.agents/skills' };
  }

  const docs = [];
  let detectedDirLabel = '';

  const formatSkillDoc = (fileNode, rootAgentName) => {
    const rawPath = String(fileNode.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const segs = rawPath.split('/').filter(Boolean);
    let idx = 0;
    if (segs[idx] && isAgentMetaDirName(segs[idx])) idx++;
    let hasSkillContainer = false;
    if (segs[idx] && SKILL_CONTAINER_DIR_RE.test(segs[idx])) {
      if (!detectedDirLabel) detectedDirLabel = `${rootAgentName}/${segs[idx]}`;
      hasSkillContainer = true;
      idx++;
    }
    const relSegs = segs.slice(idx);
    const rawName = fileNode.name || relSegs[relSegs.length - 1] || '';
    const isSkillEntry = SKILL_ENTRY_FILE_RE.test(rawName);
    const dirSegs = relSegs.slice(0, -1);

    let name = cleanDocTitle(rawName);
    let skillName = '';
    let kind = 'doc';

    if (isSkillEntry) {
      kind = 'skill';
      if (dirSegs.length > 0) {
        skillName = dirSegs[dirSegs.length - 1];
        name = dirSegs.length === 1 ? skillName : `${dirSegs.join(' / ')}`;
      } else {
        skillName = name;
      }
    } else if (dirSegs.length > 0) {
      skillName = dirSegs[0];
      kind = hasSkillContainer ? 'ref' : 'doc';
      if (dirSegs.length === 2 && /^references?$/i.test(dirSegs[1])) {
        name = `${dirSegs[0]} / ${cleanDocTitle(rawName)}`;
      } else {
        name = `${dirSegs.join(' / ')} / ${cleanDocTitle(rawName)}`;
      }
    }

    return {
      name,
      rawName,
      skillName,
      kind,
      isSkillEntry,
      path: rawPath,
      fullRoute: joinRoute(cleanPrefix, rawPath),
      modTime: fileNode.mod_time || 0,
      size: fileNode.size || 0,
      ext: fileNode.ext || ''
    };
  };

  const walk = (node, rootAgentName) => {
    if (!node || !Array.isArray(node.children)) return;
    for (const child of node.children) {
      if (!child) continue;
      if (child.is_dir) {
        walk(child, rootAgentName);
      } else if (DOC_FILE_RE.test(child.name)) {
        docs.push(formatSkillDoc(child, rootAgentName));
      }
    }
  };

  for (const dir of agentDirs) {
    walk(dir, dir.name);
  }

  docs.sort((a, b) => {
    if (a.isSkillEntry !== b.isSkillEntry) return a.isSkillEntry ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  const skillEntryCount = docs.filter((d) => d.isSkillEntry).length;
  return {
    docs,
    skillCount: skillEntryCount > 0 ? skillEntryCount : docs.length,
    dirLabel: detectedDirLabel || agentDirs[0].name
  };
}

export function extractChaptersFromTree(treeData, cleanPrefix, { excludeRootPaths = null, rootChapterLabel = '', includeAgentFallback = true } = {}) {
  if (!treeData || !Array.isArray(treeData.children)) return [];
  const chapters = [];
  const t = (typeof window !== 'undefined' && window.t) ? window.t : ((k) => k);
  const excluded = excludeRootPaths instanceof Set ? excludeRootPaths : new Set(excludeRootPaths || []);

  const toDocItem = (c) => ({
    name: cleanDocTitle(c.name),
    rawName: c.name,
    path: c.path,
    fullRoute: joinRoute(cleanPrefix, c.path),
    modTime: c.mod_time || 0,
    size: c.size || 0,
    ext: c.ext || ''
  });

  function collectDocs(node) {
    let docs = [];
    if (!node || !Array.isArray(node.children)) return docs;
    node.children.forEach((c) => {
      if (!c.is_dir) {
        if (DOC_FILE_RE.test(c.name)) {
          docs.push(toDocItem(c));
        }
      } else {
        docs = docs.concat(collectDocs(c));
      }
    });
    return docs;
  }

  // 纯拓扑探测顶层含文档目录与子目录分布（零目录名硬编码）；.agents/.agent 技能目录不参与解包判定
  const allDirEntries = treeData.children
    .filter((node) => node && node.is_dir)
    .map((node) => {
      const directNonMetaDocs = (node.children || [])
        .filter((c) => c && !c.is_dir && DOC_FILE_RE.test(c.name) && !getSpecialDocKind(c.name))
        .map(toDocItem);
      const nonEmptySubDirs = (node.children || [])
        .filter((c) => c && c.is_dir)
        .map((sub) => ({ node: sub, docs: collectDocs(sub) }))
        .filter((entry) => entry.docs.length > 0);
      const allDocs = collectDocs(node);
      return { node, directNonMetaDocs, nonEmptySubDirs, allDocs };
    })
    .filter((entry) => entry.allDocs.length > 0);

  const normalDirEntries = allDirEntries.filter((entry) => !isAgentMetaDirName(entry.node.name));
  const agentDirEntries = allDirEntries.filter((entry) => isAgentMetaDirName(entry.node.name));
  const dirsWithSubDirsCount = normalDirEntries.filter((entry) => entry.nonEmptySubDirs.length > 0).length;

  normalDirEntries.forEach(({ node, directNonMetaDocs, nonEmptySubDirs, allDocs }) => {
    // 唯一顶层含文档目录，或全库唯一含 >=3 个子目录的纯容器目录：自动展开一层子目录为章节
    const isSingleWrapper = normalDirEntries.length === 1 && nonEmptySubDirs.length >= 2;
    const isSoleBranchWrapper = dirsWithSubDirsCount === 1
      && nonEmptySubDirs.length >= 3
      && directNonMetaDocs.length === 0;

    if (isSingleWrapper || isSoleBranchWrapper) {
      nonEmptySubDirs.forEach(({ node: sub, docs }) => {
        chapters.push({ name: sub.name, path: sub.path, docs });
      });
      if (directNonMetaDocs.length > 0) {
        chapters.push({ name: node.name, path: node.path, docs: directNonMetaDocs });
      }
    } else {
      chapters.push({ name: node.name, path: node.path, docs: allDocs });
    }
  });

  // 单一事实源去重：仅排除已被刊头提权展示的根目录文档，剩余普通根文档置于章末不破坏首行两栏对齐
  const remainingRootDocs = treeData.children
    .filter((c) => c && !c.is_dir && ROOT_DOC_FILE_RE.test(c.name))
    .filter((c) => !excluded.has(c.path))
    .map(toDocItem);

  if (remainingRootDocs.length > 0) {
    chapters.push({
      name: rootChapterLabel || t('dashboard.rootDocsChapter'),
      path: '',
      docs: remainingRootDocs
    });
  }

  if (includeAgentFallback && chapters.length === 0 && agentDirEntries.length > 0) {
    agentDirEntries.forEach(({ node, allDocs }) => {
      chapters.push({ name: node.name, path: node.path, docs: allDocs });
    });
  }

  return chapters;
}

export function renderWelcomeDashboard() {
  state.isGlobalDesk = false;
  state.currentDoc = null;
  state.prevDoc = null;
  state.nextDoc = null;
  if (el.articleContainer) {
    el.articleContainer.classList.add('is-dashboard');
    el.articleContainer.classList.remove('is-global-desk');
  }
  if (typeof document !== 'undefined' && document.body?.classList) {
    document.body.classList.add('is-home-view');
    document.body.classList.remove('is-global-desk-view', 'desk-sidebar-peek');
  }
  if (el.articleHeader) el.articleHeader.style.display = 'none';
  if (el.docPagination) el.docPagination.style.display = 'none';
  const progressBar = document.getElementById('readingProgressBar');
  if (progressBar) progressBar.classList.remove('is-visible');
  if (el.listenQueueDrawer && el.listenQueueDrawer.style.display !== 'none') {
    import('./listen-queue.js').then((m) => m.renderListenCurrentDocCard()).catch(() => {});
  }
  syncWorkspaceSwitcherUI();
  if (!state.repos || state.repos.length === 0) return;

  const t = window.t || ((k) => k);
  const currentRepo = state.currentRepo || state.repos[0];
  const disp = parseRepoDisplay(currentRepo);
  const repoAccent = getRepoAccent(currentRepo);
  const repoIconName = getRepoIconName(currentRepo);
  const repoName = disp.shortName || t('header.repoBreadcrumb');
  const brandName = (typeof document !== 'undefined' && document.querySelector('.brand-name')?.textContent?.trim()) || 'DocLens';
  if (typeof document !== 'undefined') {
    document.title = currentRepo?.Description ? `${repoName} - ${currentRepo.Description}` : `${repoName} - ${brandName}`;
  }
  const cleanPrefix = '/' + (currentRepo.RoutePrefix || '').replace(/^\/+|\/+$/g, '');
  const multiRepo = isGlobalDeskEnabled();

  if (el.headerBreadcrumbs) {
    el.headerBreadcrumbs.innerHTML = `
      ${multiRepo ? `
        <span class="breadcrumb-item breadcrumb-desk" id="breadcrumbDeskBtn" role="button" tabindex="0">
          ${icon('layout-grid', { size: 13 })}
          <span>${escapeHtml(t('desk.shortTitle'))}</span>
        </span>
        <span class="breadcrumb-separator">/</span>
      ` : ''}
      <span class="breadcrumb-current" id="breadcrumbHomeBtn" title="${escapeHtml(repoName)}" role="button" tabindex="0">
        <span>${escapeHtml(repoName)}</span>
      </span>
    `;
    document.getElementById('breadcrumbDeskBtn')?.addEventListener('click', () => routeTo('/', true));
    document.getElementById('breadcrumbHomeBtn')?.addEventListener('click', () => {
      if (el.contentArea) el.contentArea.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // 1. 当前知识库的上次阅读记录
  let allRecent = [];
  try {
    allRecent = JSON.parse(localStorage.getItem('doc_lens_recent_reads') || '[]');
  } catch (_) {}

  const repoRecent = Array.isArray(allRecent) ? allRecent.filter((r) => {
    if (!r || !r.path) return false;
    if (r.repoId) return r.repoId === currentRepo.ID;
    const matched = findRepoForRoute(r.path);
    return matched && matched.ID === currentRepo.ID;
  }) : [];

  let lastRead = repoRecent[0] || null;
  if (!lastRead) {
    const lastActivePath = localStorage.getItem('doc_lens_last_active_' + currentRepo.ID);
    if (lastActivePath && lastActivePath !== '/' && lastActivePath !== cleanPrefix) {
      const rawName = safeDecodeURIComponent(lastActivePath.split('/').pop() || '');
      if (rawName) {
        lastRead = {
          name: cleanDocTitle(rawName),
          path: lastActivePath,
          timestamp: Date.now(),
          repoId: currentRepo.ID
        };
      }
    }
  }

  // 2. 先提取刊头专属元文档（README / AGENTS / CLAUDE）与 .agents/skills 技能集，再生成正文章节目录
  const rootSpecialDocs = extractRootSpecialDocs(state.treeData, cleanPrefix);
  const agentSkills = extractAgentSkillsFromTree(state.treeData, cleanPrefix);
  const hasSkills = agentSkills.docs.length > 0;
  const promotedRootPaths = new Set(rootSpecialDocs.map((d) => d.path));
  const chapters = extractChaptersFromTree(state.treeData, cleanPrefix, {
    excludeRootPaths: promotedRootPaths,
    rootChapterLabel: t('dashboard.rootDocsChapter'),
    includeAgentFallback: !hasSkills
  });
  const repoDocCount = Number(currentRepo.doc_count)
    || (chapters.reduce((acc, ch) => acc + ch.docs.length, 0) + rootSpecialDocs.length + agentSkills.docs.length);
  const latestModTime = Number(currentRepo.latest_mod_time) || 0;
  const latestTimeLabel = latestModTime > 0 ? formatTimeAgo(latestModTime * 1000) : '';

  const skillsPillHtml = hasSkills ? `
    <button type="button"
            class="monograph-meta-pill is-skills"
            id="monographSkillsPillBtn"
            aria-controls="monographSkillsSection">
      ${icon('sparkles', { size: 13.5, strokeWidth: 2 })}
      <span>${escapeHtml(t('metaDocs.skillsPill', { count: agentSkills.skillCount }))}</span>
      ${icon('chevron-down', { size: 11.5, strokeWidth: 2.1, className: 'monograph-meta-pill-arrow is-down' })}
    </button>
  ` : '';

  const metaPillsHtml = (rootSpecialDocs.length > 0 || hasSkills) ? `
    <div class="monograph-meta-pills">
      ${rootSpecialDocs.map((doc) => {
        const isReadme = doc.kind === 'readme';
        const label = isReadme ? t('metaDocs.readmePill') : t('metaDocs.agentsPill', { name: doc.baseLabel });
        return `
          <a href="${escapeHtml(doc.fullRoute)}"
             class="monograph-meta-pill ${isReadme ? 'is-readme' : 'is-agents'}"
             data-path="${escapeHtml(doc.fullRoute)}"
             data-ctx-type="file"
             data-ctx-full-route="${escapeHtml(doc.fullRoute)}"
             data-ctx-repo-id="${escapeHtml(currentRepo.ID)}"
             data-ctx-name="${escapeHtml(doc.name)}">
            ${icon(isReadme ? 'book-open' : 'bot', { size: 13.5, strokeWidth: 2 })}
            <span>${escapeHtml(label)}</span>
            ${icon('arrow-right', { size: 11.5, strokeWidth: 2.1, className: 'monograph-meta-pill-arrow' })}
          </a>
        `;
      }).join('')}
      ${skillsPillHtml}
    </div>
  ` : '';

  // 3. 扉页内联续读条（Craft 柔和单行条）
  let lastReadStripHtml = '';
  if (lastRead) {
    const savedScroll = getSavedScrollPos(lastRead.path);
    const pct = savedScroll && typeof savedScroll.ratio === 'number'
      ? Math.round(Math.max(0, Math.min(1, savedScroll.ratio)) * 100)
      : 0;
    const showProgress = pct >= 3 && pct <= 99;
    const cleanLastName = resolveDocDisplayTitle(lastRead.name, lastRead.path);
    lastReadStripHtml = `
      <div class="monograph-resume-strip" id="welcomeLastReadCard" role="button" tabindex="0" data-path="${escapeHtml(lastRead.path)}">
        <div class="monograph-resume-left">
          <span class="monograph-resume-tag">${escapeHtml(t('desk.resumeLabel'))}</span>
          <span class="monograph-resume-sep" aria-hidden="true">·</span>
          <a href="${escapeHtml(lastRead.path)}" class="monograph-resume-title" id="lastReadLink">${escapeHtml(cleanLastName)}</a>
        </div>
        <div class="monograph-resume-right">
          ${showProgress ? `
            <span class="desk-progress-wrap">
              <span class="desk-progress-track"><span class="desk-progress-fill" style="width:${pct}%;"></span></span>
              <span class="desk-progress-pct">${pct}%</span>
            </span>
          ` : ''}
          <button type="button" class="monograph-resume-go" id="continueReadBtn">
            <span>${escapeHtml(t('dashboard.continueRead'))}</span>
            ${icon('arrow-right', { size: 13, strokeWidth: 2.2 })}
          </button>
        </div>
      </div>
    `;
  }

  // 4. 两栏书籍目录页（每章默认 6 篇 + 原地展开全部）
  const decodedLastPath = lastRead ? safeDecodeURIComponent(lastRead.path) : '';
  let chaptersHtml = '';
  if (chapters.length > 0) {
    chaptersHtml = chapters.map((ch, idx) => {
      const hasOverflow = ch.docs.length > INITIAL_CHAPTER_DOCS;
      const rowsHtml = ch.docs.map((doc, dIdx) => {
        const isDocActive = Boolean(decodedLastPath && safeDecodeURIComponent(doc.fullRoute) === decodedLastPath);
        const isOverflow = dIdx >= INITIAL_CHAPTER_DOCS;
        const dateStr = formatCompactDocDate(doc.modTime);
        const searchHaystack = `${doc.name} ${doc.path} ${ch.name}`.toLowerCase();
        return `
          <a href="${escapeHtml(doc.fullRoute)}"
             class="monograph-toc-row ${isDocActive ? 'is-active' : ''} ${isOverflow ? 'is-overflow' : ''}"
             data-path="${escapeHtml(doc.fullRoute)}"
             data-search="${escapeHtml(searchHaystack)}"
             data-ctx-type="file"
             data-ctx-full-route="${escapeHtml(doc.fullRoute)}"
             data-ctx-repo-id="${escapeHtml(currentRepo.ID)}"
             data-ctx-name="${escapeHtml(doc.rawName || doc.name)}">
            <span class="monograph-toc-title" data-full-title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</span>
            <span class="monograph-toc-right">
              ${isDocActive
                ? `<span class="monograph-toc-reading">${escapeHtml(t('dashboard.readingNow'))}</span>`
                : (dateStr ? `<span class="monograph-toc-date">${escapeHtml(dateStr)}</span>` : '')}
            </span>
          </a>
        `;
      }).join('');

      const expandBtnHtml = hasOverflow ? `
        <button type="button" class="monograph-ch-toggle" data-ch-idx="${idx}" data-total="${ch.docs.length}" aria-expanded="false">
          <span class="monograph-ch-toggle-text">${escapeHtml(t('dashboard.viewAllDocs', { count: ch.docs.length }))}</span>
          ${icon('chevron-down', { size: 13, strokeWidth: 2.1, className: 'monograph-ch-toggle-icon' })}
        </button>
      ` : '';

      return `
        <section class="monograph-chapter" id="chapter-card-${idx}" data-chapter-idx="${idx}" data-chapter-path="${escapeHtml(ch.path)}">
          <div class="monograph-ch-head">
            <h2 class="monograph-ch-name" data-full-title="${escapeHtml(ch.name)}">${escapeHtml(ch.name)}</h2>
            <span class="monograph-ch-count">${escapeHtml(t('dashboard.docsCount', { count: ch.docs.length }))}</span>
          </div>
          <div class="monograph-toc-list">
            ${rowsHtml}
          </div>
          ${expandBtnHtml}
        </section>
      `;
    }).join('');
  } else if (rootSpecialDocs.length === 0 && !hasSkills) {
    chaptersHtml = `<div class="dashboard-empty-grid-hint">${escapeHtml(t('dashboard.chaptersEmpty'))}</div>`;
  }

  let skillsSectionHtml = '';
  if (hasSkills) {
    const hasSkillOverflow = agentSkills.docs.length > INITIAL_SKILLS_DOCS;
    const skillsCountLabel = agentSkills.docs.length > agentSkills.skillCount
      ? t('dashboard.skillsWithRefsCount', { skills: agentSkills.skillCount, docs: agentSkills.docs.length })
      : t('dashboard.skillsCount', { count: agentSkills.skillCount });
    const skillRowsHtml = agentSkills.docs.map((doc, sIdx) => {
      const isDocActive = Boolean(decodedLastPath && safeDecodeURIComponent(doc.fullRoute) === decodedLastPath);
      const isOverflow = sIdx >= INITIAL_SKILLS_DOCS;
      const dateStr = formatCompactDocDate(doc.modTime);
      const searchHaystack = `${doc.name} ${doc.rawName} ${doc.skillName} ${doc.path} skill skills .agents`.toLowerCase();
      const tagHtml = doc.isSkillEntry
        ? '<span class="monograph-skill-tag is-skill">SKILL</span>'
        : (doc.kind === 'ref' ? '<span class="monograph-skill-tag is-ref">REF</span>' : '');
      return `
        <a href="${escapeHtml(doc.fullRoute)}"
           class="monograph-toc-row monograph-skill-row ${doc.isSkillEntry ? 'is-skill-entry' : 'is-skill-ref'} ${isDocActive ? 'is-active' : ''} ${isOverflow ? 'is-overflow' : ''}"
           data-path="${escapeHtml(doc.fullRoute)}"
           data-search="${escapeHtml(searchHaystack)}"
           data-ctx-type="file"
           data-ctx-full-route="${escapeHtml(doc.fullRoute)}"
           data-ctx-repo-id="${escapeHtml(currentRepo.ID)}"
           data-ctx-name="${escapeHtml(doc.rawName || doc.name)}">
          <span class="monograph-toc-title" data-full-title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</span>
          <span class="monograph-toc-right">
            ${tagHtml}
            ${isDocActive
              ? `<span class="monograph-toc-reading">${escapeHtml(t('dashboard.readingNow'))}</span>`
              : (dateStr ? `<span class="monograph-toc-date">${escapeHtml(dateStr)}</span>` : '')}
          </span>
        </a>
      `;
    }).join('');

    const skillsToggleHtml = hasSkillOverflow ? `
      <button type="button" class="monograph-ch-toggle" id="monographSkillsToggleBtn" data-total="${agentSkills.docs.length}" aria-expanded="false">
        <span class="monograph-ch-toggle-text">${escapeHtml(t('dashboard.viewAllDocs', { count: agentSkills.docs.length }))}</span>
        ${icon('chevron-down', { size: 13, strokeWidth: 2.1, className: 'monograph-ch-toggle-icon' })}
      </button>
    ` : '';

    skillsSectionHtml = `
      <section class="monograph-skills-section ${chapters.length === 0 ? 'is-standalone' : ''}" id="monographSkillsSection">
        <div class="monograph-skills-head">
          <div class="monograph-skills-title-wrap">
            <span class="monograph-skills-icon" aria-hidden="true">${icon('sparkles', { size: 15, strokeWidth: 2 })}</span>
            <h2 class="monograph-skills-title">${escapeHtml(t('dashboard.skillsSectionTitle'))}</h2>
            <span class="monograph-skills-dir">${escapeHtml(agentSkills.dirLabel)}</span>
          </div>
          <span class="monograph-ch-count">${escapeHtml(skillsCountLabel)}</span>
        </div>
        <div class="monograph-skills-grid">
          ${skillRowsHtml}
        </div>
        ${skillsToggleHtml}
      </section>
    `;
  }

  const backBtnHtml = multiRepo ? `
    <button type="button" class="monograph-back-btn" id="backToDeskBtn">
      ${icon('arrow-left', { size: 13, strokeWidth: 2.2 })}
      <span>${escapeHtml(t('desk.backToDesk'))}</span>
    </button>
  ` : '';

  el.articleBody.innerHTML = `
    <div class="welcome-dashboard-container monograph-container">
      ${backBtnHtml}
      <header class="monograph-titlepage" style="--repo-accent:${escapeHtml(repoAccent)};">
        <div class="monograph-tp-row">
          <div class="monograph-hero-top">
            <span class="monograph-hero-icon" aria-hidden="true">${icon(repoIconName, { size: 20, strokeWidth: 1.9 })}</span>
            <div class="monograph-hero-titles">
              <h1 class="welcome-title">${escapeHtml(disp.shortName)}</h1>
              <p class="welcome-desc">${escapeHtml(currentRepo.Description || t('dashboard.defaultDesc'))}</p>
              <div class="monograph-stats">
                <span>${escapeHtml(t('dashboard.docsCount', { count: repoDocCount }))}</span>
                ${chapters.length > 0 ? `<span aria-hidden="true">·</span><span>${escapeHtml(t('desk.sectionsCount', { count: chapters.length }))}</span>` : ''}
                ${latestTimeLabel ? `<span aria-hidden="true">·</span><span>${escapeHtml(t('article.updatedAgo', { time: latestTimeLabel }))}</span>` : ''}
              </div>
              ${metaPillsHtml}
            </div>
          </div>

          <div class="monograph-filter-wrap">
            ${SVG_ICONS.search}
            <input type="text" class="monograph-filter-input" id="monographFilterInput" placeholder="${escapeHtml(t('dashboard.filterRepoPlaceholder'))}" autocomplete="off" spellcheck="false">
            <button type="button" class="monograph-filter-clear" id="monographFilterClearBtn" style="display:none;" aria-label="${escapeHtml(t('common.clear'))}" title="${escapeHtml(t('common.clear'))}">
              ${icon('x', { size: 11, strokeWidth: 2.4 })}
            </button>
          </div>
        </div>
        ${lastReadStripHtml}
      </header>

      <div class="monograph-toc-spread" id="homeSectionChapters">
        ${chaptersHtml}
      </div>
      ${skillsSectionHtml}
    </div>
  `;

  // 绑定事件
  document.getElementById('backToDeskBtn')?.addEventListener('click', () => {
    routeTo('/', true);
  });

  if (lastRead) {
    const openLast = () => routeTo(lastRead.path);
    const resumeStrip = document.getElementById('welcomeLastReadCard');
    resumeStrip?.addEventListener('click', (e) => {
      if (e.target.closest('a, button')) return;
      openLast();
    });
    resumeStrip?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openLast();
      }
    });
    document.getElementById('continueReadBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openLast();
    });
    document.getElementById('lastReadLink')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openLast();
    });
  }

  // 目录文章与根目录导读/协议胶囊点击（Skills 胶囊为页内滚动按钮，单独绑定）
  document.querySelectorAll('.monograph-toc-row, a.monograph-meta-pill').forEach((row) => {
    row.addEventListener('click', (e) => {
      e.preventDefault();
      const p = row.getAttribute('data-path');
      if (p) routeTo(p);
    });
  });

  // 刊头 Skills 胶囊：平滑定位到扉页 Agent Skills 区块并自动展开
  const skillsSectionEl = document.getElementById('monographSkillsSection');
  const skillsToggleBtn = document.getElementById('monographSkillsToggleBtn');
  const setSkillsExpanded = (expanded) => {
    if (!skillsSectionEl) return;
    skillsSectionEl.classList.toggle('is-expanded', expanded);
    if (skillsToggleBtn) {
      skillsToggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      const total = Number(skillsToggleBtn.getAttribute('data-total')) || 0;
      const labelEl = skillsToggleBtn.querySelector('.monograph-ch-toggle-text');
      if (labelEl) {
        labelEl.textContent = expanded
          ? t('dashboard.collapseDocs')
          : t('dashboard.viewAllDocs', { count: total });
      }
    }
  };

  if (skillsToggleBtn && skillsSectionEl) {
    skillsToggleBtn.addEventListener('click', () => {
      setSkillsExpanded(!skillsSectionEl.classList.contains('is-expanded'));
    });
  }

  // 扉页极轻「筛选本刊」实时过滤（同时覆盖正文章节与 .agents/skills 技能文档）
  const filterInput = document.getElementById('monographFilterInput');
  const filterClear = document.getElementById('monographFilterClearBtn');
  const spreadEl = document.getElementById('homeSectionChapters');

  let skillsSpotlightTimer = null;
  document.getElementById('monographSkillsPillBtn')?.addEventListener('click', () => {
    if (!skillsSectionEl) return;
    if (filterInput && filterInput.value.trim() && skillsSectionEl.style.display === 'none') {
      filterInput.value = '';
      filterInput.dispatchEvent(new Event('input'));
    }
    if (skillsToggleBtn && !skillsSectionEl.classList.contains('is-expanded')) {
      setSkillsExpanded(true);
    }
    skillsSectionEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    skillsSectionEl.classList.remove('is-spotlight');
    void skillsSectionEl.offsetWidth;
    skillsSectionEl.classList.add('is-spotlight');
    if (skillsSpotlightTimer) clearTimeout(skillsSpotlightTimer);
    skillsSpotlightTimer = setTimeout(() => {
      skillsSpotlightTimer = null;
      skillsSectionEl.classList.remove('is-spotlight');
    }, 1400);
  });

  // 章节原地展开 / 收起
  document.querySelectorAll('.monograph-chapter .monograph-ch-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = btn.closest('.monograph-chapter');
      if (!sec) return;
      const expanded = sec.classList.toggle('is-expanded');
      btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      const total = Number(btn.getAttribute('data-total')) || 0;
      const labelEl = btn.querySelector('.monograph-ch-toggle-text');
      if (labelEl) {
        labelEl.textContent = expanded
          ? t('dashboard.collapseDocs')
          : t('dashboard.viewAllDocs', { count: total });
      }
    });
  });

  if (filterInput && spreadEl) {
    filterInput.addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      if (filterClear) filterClear.style.display = q ? 'inline-flex' : 'none';
      spreadEl.classList.toggle('is-filtering', Boolean(q));

      let chapterMatchesTotal = 0;
      spreadEl.querySelectorAll('.monograph-chapter').forEach((sec) => {
        let chMatches = 0;
        sec.querySelectorAll('.monograph-toc-row').forEach((row) => {
          const hay = row.getAttribute('data-search') || '';
          const match = !q || hay.includes(q);
          row.style.display = match ? '' : 'none';
          if (match) chMatches++;
        });
        sec.style.display = (!q || chMatches > 0) ? '' : 'none';
        const toggleBtn = sec.querySelector('.monograph-ch-toggle');
        if (toggleBtn) toggleBtn.style.display = q ? 'none' : '';
        chapterMatchesTotal += chMatches;
      });

      let skillMatchesTotal = 0;
      if (skillsSectionEl) {
        skillsSectionEl.classList.toggle('is-filtering', Boolean(q));
        skillsSectionEl.querySelectorAll('.monograph-skill-row').forEach((row) => {
          const hay = row.getAttribute('data-search') || '';
          const match = !q || hay.includes(q);
          row.style.display = match ? '' : 'none';
          if (match) skillMatchesTotal++;
        });
        skillsSectionEl.style.display = (!q || skillMatchesTotal > 0) ? '' : 'none';
        skillsSectionEl.classList.toggle('is-filter-only', Boolean(q && chapterMatchesTotal === 0 && skillMatchesTotal > 0));
        if (skillsToggleBtn) skillsToggleBtn.style.display = q ? 'none' : '';
      }

      spreadEl.style.display = (q && chapterMatchesTotal === 0 && skillMatchesTotal > 0) ? 'none' : '';

      const totalMatches = chapterMatchesTotal + skillMatchesTotal;
      let noMatchEl = document.getElementById('monographNoMatchHint');
      if (q && totalMatches === 0) {
        if (!noMatchEl) {
          noMatchEl = document.createElement('div');
          noMatchEl.id = 'monographNoMatchHint';
          noMatchEl.className = 'dashboard-nomatch-hint';
          spreadEl.appendChild(noMatchEl);
        }
        noMatchEl.innerHTML = `
          <span>${escapeHtml(t('dashboard.filterNoMatch', { query: q }))}</span>
          <button type="button" class="btn btn-sm btn-primary" id="openGlobalSearchWithQuery">${escapeHtml(t('dashboard.searchGlobalBtn'))}</button>
        `;
        document.getElementById('openGlobalSearchWithQuery')?.addEventListener('click', () => openQuickSearchModal(q));
      } else if (noMatchEl) {
        noMatchEl.remove();
      }
    });

    filterClear?.addEventListener('click', () => {
      filterInput.value = '';
      filterInput.dispatchEvent(new Event('input'));
      filterInput.focus();
    });
  }

  // 右侧大纲同步本刊章节与 Agent Skills 跳转，同时将侧栏「摘录」切为本知识库作用域
  buildHomeToc(lastRead, [], chapters, hasSkills ? agentSkills : null);
  if (state.excerptsUiReady) {
    import('./excerpts-ui.js').then((m) => m.notifyExcerptsDocChanged()).catch(() => {});
  }
}
