import {
  buildAudioUrl,
  cancelPendingAudioFetch,
  formatAudioTime,
  playDocAudio,
  seekAudioBy,
  setActiveSharedAudio,
  setMediaSessionPlaybackState,
  startAudioPlayback,
  toggleDocAudio
} from './audio.js';
import { showConfirmDialog } from './dialog.js';
import { syncFabPosition } from './fab.js';
import { icon, initLucideIcons, SVG_ICONS } from './icons.js';
import { closeAllModals, openModal } from './preferences.js';
import { refreshListenQueueOfflineStatus } from './pwa-offline.js';
import { postMessageToSW, showPwaToast, syncAppBadge } from './pwa.js';
import { routeTo } from './reader.js';
import { audioSleepState, audioState, el, offlineCachedAudioUrls, state } from './state.js';
import { cleanDocTitle, escapeHtml, joinRoute } from './utils.js';

function buildSharedAudioUrlLocal(shareId, subpath) {
  const params = new URLSearchParams({ id: shareId, voice: audioState.voice });
  if (subpath) params.set('subpath', subpath);
  return `/api/share/audio.mp3?${params}`;
}

const guestListenQueueKey = 'doc_lens_guest_listen_queue_v1';

function readGuestListenQueue() {
  try {
    const stored = JSON.parse(localStorage.getItem(guestListenQueueKey) || '{}');
    const items = Array.isArray(stored.items) ? stored.items.filter(item =>
      item && typeof item.id === 'string' && typeof item.share_id === 'string' &&
      typeof item.title === 'string' && typeof item.subpath === 'string'
    ) : [];
    return { current_id: typeof stored.current_id === 'string' ? stored.current_id : '', items };
  } catch (e) {
    return { current_id: '', items: [] };
  }
}

export function saveGuestListenQueue() {
  try { localStorage.setItem(guestListenQueueKey, JSON.stringify(audioState.queue)); } catch (e) {}
  updateListenQueueUI();
}

export function normalizeListenQueue(queue) {
  return {
    current_id: queue && typeof queue.current_id === 'string' ? queue.current_id : '',
    items: queue && Array.isArray(queue.items) ? queue.items : []
  };
}

function getQueueItems() {
  if (!audioState.queue || !Array.isArray(audioState.queue.items)) {
    audioState.queue = normalizeListenQueue(audioState.queue);
  }
  return audioState.queue.items;
}

export async function loadListenQueue() {
  if (state.isStaticMode || state.isLocalFolderMode || state.capabilities?.tts === false || state.ttsEnabled === false) {
    audioState.queue = { current_id: '', items: [] };
    updateListenQueueUI();
    return;
  }
  const loadVersion = ++audioState.queueLoadVersion;
  if (state.isShareMode) {
    if (audioState.queueItem && !audioState.queueItem.share_id) audioState.queueItem = null;
    audioState.queue = readGuestListenQueue();
    updateListenQueueUI();
    return;
  }
  const res = await fetch('/api/listen-queue', { cache: 'no-store' });
  if (!res.ok) return;
  const queue = await res.json();
  if (loadVersion !== audioState.queueLoadVersion || state.isShareMode) return;
  if (audioState.queueItem && audioState.queueItem.share_id) audioState.queueItem = null;
  audioState.queue = normalizeListenQueue(queue);
  updateListenQueueUI();
}

function updateListenQueueUI() {
  const count = getQueueItems().length;
  const badge = document.getElementById('listenQueueCount');
  if (badge) {
    badge.textContent = count;
    badge.style.display = count ? 'inline-flex' : 'none';
  }
  syncAppBadge();
  renderListenQueue();
}

export function isDocInListenQueue(repoId, relPath) {
  const cleanRel = String(relPath || '').replace(/^\/+/, '');
  if (!cleanRel) return false;
  return getQueueItems().some((item) => (!repoId || item.repo_id === repoId) && item.path === cleanRel);
}

export async function addToListenQueue(doc) {
  const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
  const title = relPath.split('/').pop().replace(/\.md$/i, '');
  const res = await fetch('/api/listen-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ RepoID: repoId, Path: relPath, Title: title }) });
  if (!res.ok) { showPwaToast(window.t ? window.t('audio.queueAddFail') : '加入稍后听失败', 3200); return false; }
  await loadListenQueue();
  return true;
}

function addSharedToListenQueue(docData) {
  if (!state.shareId) return false;
  const subpath = docData.is_folder ? (docData.subpath || '') : '';
  const id = `${state.shareId}:${subpath}`;
  const items = getQueueItems();
  const existing = items.find(item => item.id === id);
  if (!existing) {
    items.push({
      id, share_id: state.shareId, subpath,
      title: docData.doc_title ? cleanDocTitle(docData.doc_title) : (docData.title || (window.t ? window.t('audio.sharedDocTitle') : '分享文章')),
      position: 0, status: 'pending'
    });
    saveGuestListenQueue();
    updateListenQueueUI();
  }
  return !existing;
}

export function openListenQueue() {
  if (!el.listenQueueDrawer) return;
  initLucideIcons(el.listenQueueDrawer);
  renderListenCurrentDocCard();
  el.listenQueueDrawer.style.display = 'flex';
  if (el.listenQueueBtn) el.listenQueueBtn.setAttribute('aria-expanded', 'true');
  positionListenQueue();
  loadListenQueue().catch(() => {});
}

export async function toggleListenQueue() {
  if (el.listenQueueDrawer && el.listenQueueDrawer.style.display !== 'none') {
    closeListenQueue();
    return;
  }
  openListenQueue();
}

export function closeListenQueue() {
  if (el.listenQueueDrawer) el.listenQueueDrawer.style.display = 'none';
  if (el.listenQueueBtn) el.listenQueueBtn.setAttribute('aria-expanded', 'false');
}

export function renderListenCurrentDocCard() {
  if (!el.listenCurrentDocCard) return;
  const t = window.t || ((k) => k);
  let docInfo = null;

  if (state.isShareMode && state.currentShareDoc) {
    const sDoc = state.currentShareDoc;
    const isMd = (sDoc.doc_type || sDoc.type) === 'markdown';
    if (isMd && state.shareId) {
      const subpath = sDoc.is_folder ? (sDoc.subpath || '') : '';
      const id = `${state.shareId}:${subpath}`;
      const title = sDoc.doc_title ? cleanDocTitle(sDoc.doc_title) : (sDoc.title || t('audio.sharedDocTitle'));
      const expectedUrl = new URL(buildSharedAudioUrlLocal(state.shareId, subpath), window.location.href).href;
      const isCurrentPlaying = !!(audioState.isPlaying && audioState.audio && audioState.audio.src === expectedUrl);
      const isInQueue = getQueueItems().some(item => item.id === id);
      docInfo = {
        title,
        isCurrentPlaying,
        isInQueue,
        onPlay: () => {
          import('./share-reader.js').then((m) => m.playSharedAudio(sDoc)).catch(() => {});
          if (!isCurrentPlaying) closeListenQueue();
        },
        onQueue: () => {
          addSharedToListenQueue(sDoc);
        }
      };
    }
  } else if (!state.isShareMode && state.currentDoc && state.currentDoc.type === 'markdown' && el.articleHeader && el.articleHeader.style.display !== 'none') {
    const doc = state.currentDoc;
    const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
    const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
    const title = cleanDocTitle(relPath.split('/').pop() || t('audio.defaultTrackTitle'));
    const curPlayingRepo = audioState.currentDoc ? (audioState.currentDoc.repo_id || '') : '';
    const curPlayingPath = audioState.currentDoc ? (audioState.currentDoc.rel_path || audioState.currentDoc.path || '').replace(/^\/+/, '') : '';
    const isCurrentPlaying = !!(audioState.isPlaying && curPlayingRepo === repoId && curPlayingPath === relPath);
    const isInQueue = getQueueItems().some(item => item.repo_id === repoId && item.path === relPath);
    docInfo = {
      title,
      isCurrentPlaying,
      isInQueue,
      onPlay: () => {
        toggleDocAudio(doc);
        if (!isCurrentPlaying) closeListenQueue();
      },
      onQueue: async () => {
        await addToListenQueue(doc);
      }
    };
  }

  if (!docInfo) {
    el.listenCurrentDocCard.style.display = 'none';
    el.listenCurrentDocCard.innerHTML = '';
    syncListenQueueSectionHeader();
    return;
  }

  const statusPill = docInfo.isCurrentPlaying
    ? `<span class="listen-current-doc-pill is-playing">${escapeHtml(t('audio.statusPlaying'))}</span>`
    : (docInfo.isInQueue ? `<span class="listen-current-doc-pill">${escapeHtml(t('audio.queueAlreadyIn'))}</span>` : '');

  const playIcon = icon(docInfo.isCurrentPlaying ? 'pause' : 'play', { size: 13, solid: true });
  const queueIcon = icon(docInfo.isInQueue ? 'check' : 'plus', { size: 13, strokeWidth: docInfo.isInQueue ? 2.4 : 2.2 });

  el.listenCurrentDocCard.style.display = 'block';
  el.listenCurrentDocCard.innerHTML = `
    <div class="listen-current-doc-meta">
      <span>${escapeHtml(t('audio.currentDocLabel'))}</span>
      ${statusPill}
    </div>
    <div class="listen-current-doc-title" data-full-title="${escapeHtml(docInfo.title)}">${escapeHtml(docInfo.title)}</div>
    <div class="listen-current-doc-actions">
      <button type="button" class="btn btn-sm btn-primary" id="listenNowCurrentBtn">${playIcon}<span>${escapeHtml(docInfo.isCurrentPlaying ? t('audio.pauseCurrentBtn') : t('audio.playCurrentBtn'))}</span></button>
      <button type="button" class="btn btn-sm ${docInfo.isInQueue ? 'is-queued' : ''}" id="queueCurrentBtn" ${docInfo.isInQueue ? 'disabled' : ''}>${queueIcon}<span>${escapeHtml(docInfo.isInQueue ? t('audio.alreadyInQueueBtn') : t('audio.addToQueueBtn'))}</span></button>
    </div>
  `;

  syncListenQueueSectionHeader();

  const playBtn = document.getElementById('listenNowCurrentBtn');
  if (playBtn) playBtn.addEventListener('click', docInfo.onPlay);
  const queueBtn = document.getElementById('queueCurrentBtn');
  if (queueBtn && !docInfo.isInQueue) queueBtn.addEventListener('click', docInfo.onQueue);
}

function syncListenQueueSectionHeader() {
  const t = window.t || ((k) => k);
  const count = getQueueItems().length;
  const hasCurrentCard = !!(el.listenCurrentDocCard && el.listenCurrentDocCard.style.display !== 'none');
  if (el.listenQueueSectionBar) {
    el.listenQueueSectionBar.style.display = (hasCurrentCard || count > 0) ? 'flex' : 'none';
  }
  if (el.listenQueueSectionLabel) {
    el.listenQueueSectionLabel.textContent = t('audio.queueListLabel');
  }
  if (el.listenQueueSectionCount) {
    el.listenQueueSectionCount.textContent = String(count);
    el.listenQueueSectionCount.style.display = count > 0 ? 'inline-flex' : 'none';
  }
  if (el.listenQueueCacheBtn) {
    el.listenQueueCacheBtn.style.display = (!state.isShareMode && count > 0 && 'serviceWorker' in navigator) ? '' : 'none';
  }
  if (el.listenQueueClearBtn) {
    el.listenQueueClearBtn.style.display = count > 0 ? '' : 'none';
  }
}

export async function clearListenQueue() {
  if (!getQueueItems().length) return;
  const t = window.t || ((k) => k);
  const confirmed = await showConfirmDialog({
    title: t('common.clear'),
    message: t('audio.queueClearConfirm'),
    confirmText: t('common.clear'),
    danger: true
  });
  if (!confirmed) return;
  audioState.queueLoadVersion++;
  audioState.queue = { current_id: '', items: [] };
  audioState.queueItem = null;
  updateListenQueueUI();
  if (state.isShareMode) {
    saveGuestListenQueue();
    showPwaToast(t('audio.queueClearedToast'));
    return;
  }
  try {
    const res = await fetch('/api/listen-queue', { method: 'DELETE' });
    if (!res.ok) {
      showPwaToast(t('audio.queueClearFail'), 3200);
      await loadListenQueue();
      return;
    }
  } catch (_) {
    showPwaToast(t('audio.queueClearFail'), 3200);
    await loadListenQueue().catch(() => {});
    return;
  }
  // 顺手刷新 SW 离线缓存中的 /api/listen-queue，避免断网时复活旧队列
  fetch('/api/listen-queue', { cache: 'no-store' }).catch(() => {});
  showPwaToast(t('audio.queueClearedToast'));
}

async function removeListenQueueItem(item) {
  if (!item) return;
  const t = window.t || ((k) => k);
  audioState.queueLoadVersion++;
  audioState.queue.items = getQueueItems().filter(v => v.id !== item.id);
  if (audioState.queue.current_id === item.id) {
    audioState.queue.current_id = audioState.queue.items.length ? audioState.queue.items[0].id : '';
  }
  if (audioState.queueItem && audioState.queueItem.id === item.id) audioState.queueItem = null;
  updateListenQueueUI();
  if (state.isShareMode) {
    saveGuestListenQueue();
    return;
  }
  try {
    const res = await fetch('/api/listen-queue?id=' + encodeURIComponent(item.id), { method: 'DELETE' });
    if (!res.ok) {
      showPwaToast(t('common.deleteFailed'), 3200);
      await loadListenQueue();
      return;
    }
  } catch (_) {
    showPwaToast(t('common.deleteFailed'), 3200);
    await loadListenQueue().catch(() => {});
    return;
  }
  fetch('/api/listen-queue', { cache: 'no-store' }).catch(() => {});
}

export function positionListenQueue() {
  if (!el.listenQueueDrawer || el.listenQueueDrawer.style.display === 'none') return;
  const playerVisible = el.docAudioBar && el.docAudioBar.style.display !== 'none';
  if (!playerVisible) {
    el.listenQueueDrawer.style.removeProperty('bottom');
    return;
  }
  const playerTop = el.docAudioBar.getBoundingClientRect().top;
  el.listenQueueDrawer.style.bottom = Math.max(82, window.innerHeight - playerTop + 10) + 'px';
}

export function renderListenQueue() {
  renderListenCurrentDocCard();
  syncListenQueueSectionHeader();
  if (!el.listenQueueList) return;
  const items = getQueueItems();
  if (!items.length) {
    el.listenQueueList.innerHTML = `<div class="listen-queue-empty">${window.t ? window.t('audio.queueEmpty') : '暂无待播内容，可在文章顶部点击「稍后听」添加'}</div>`;
    return;
  }
  el.listenQueueList.innerHTML = items.map((item, index) => {
    const t = window.t || ((k) => k);
    const audioUrl = item.share_id ? '' : buildAudioUrl(item.repo_id, item.path, audioState.voice);
    const isCached = audioUrl && offlineCachedAudioUrls.has(audioUrl);
    const offlineBadge = isCached ? `<span class="listen-offline-tag">${escapeHtml(t('audio.offlineTag'))}</span>` : '';
    const posText = item.position ? t('audio.listenedAt', { time: formatAudioTime(item.position) }) : t('audio.unplayed');
    const playGlyph = item.status === 'completed'
      ? icon('check', { size: 13, strokeWidth: 2.5 })
      : icon('play', { size: 12, solid: true });
    const removeGlyph = icon('x', { size: 13, strokeWidth: 2.2 });
    return `<div class="listen-queue-item ${item.id === audioState.queue.current_id ? 'active' : ''}" data-id="${escapeHtml(item.id)}"><button type="button" class="listen-item-play" aria-label="${escapeHtml(t('audio.playOrPause'))}">${playGlyph}</button><div class="listen-item-info"><strong>${escapeHtml(item.title)}${offlineBadge}</strong><small>${index + 1} · ${escapeHtml(posText)}</small></div><button type="button" class="listen-item-remove" aria-label="${escapeHtml(t('common.close'))}">${removeGlyph}</button></div>`;
  }).join('');
  el.listenQueueList.querySelectorAll('.listen-queue-item').forEach(row => {
    const item = getQueueItems().find(v => v.id === row.dataset.id);
    row.querySelector('.listen-item-play').addEventListener('click', () => playListenItem(item));
    row.querySelector('.listen-item-info').addEventListener('click', () => playListenItem(item));
    row.querySelector('.listen-item-remove').addEventListener('click', () => removeListenQueueItem(item));
  });
  refreshListenQueueOfflineStatus();
}

export function playListenItem(item, immediate) {
  if (!item) return;
  audioState.queue.current_id = item.id;
  audioState.queueItem = item;
  audioState.restorePosition = item.position || 0;
  if (item.share_id) {
    cancelPendingAudioFetch();
    audioState.currentDoc = null;
    setActiveSharedAudio({
      replay: (resumeAt) => {
        item.position = resumeAt;
        playListenItem(item, true);
      }
    });
    if (el.docAudioBar) {
      el.docAudioBar.style.display = 'block';
      requestAnimationFrame(() => syncFabPosition());
    }
    if (el.audioTrackTitle) {
      el.audioTrackTitle.textContent = item.title;
      el.audioTrackTitle.title = item.title;
    }
    startAudioPlayback(buildSharedAudioUrlLocal(item.share_id, item.subpath), item.title);
    saveGuestListenQueue();
    return;
  }
  const repoObj = Array.isArray(state.repos) ? state.repos.find(r => r.ID === item.repo_id) : null;
  const fullRoute = item.route || (repoObj ? joinRoute(repoObj.RoutePrefix, item.path) : '');
  const doc = { repo_id: item.repo_id, rel_path: item.path, path: item.path, fullRoute };
  if (immediate) {
    cancelPendingAudioFetch();
    setActiveSharedAudio(null);
    audioState.currentDoc = doc;
    if (el.docAudioBar) {
      el.docAudioBar.style.display = 'block';
      requestAnimationFrame(() => syncFabPosition());
    }
    if (el.audioTrackTitle) {
      el.audioTrackTitle.textContent = item.title;
      el.audioTrackTitle.title = item.title;
    }
    startAudioPlayback(buildAudioUrl(item.repo_id, item.path, audioState.voice), item.title);
  } else {
    playDocAudio(doc, false);
  }
  renderListenQueue();
}

export function advanceListenQueueAfterEnd(finishedItem) {
  const items = getQueueItems();
  const finishedIndex = items.findIndex(item => item.id === finishedItem.id);
  const nextItem = finishedIndex >= 0 ? items[finishedIndex + 1] : null;

  // 锁屏时必须在 ended 事件的同步调用链里立即更换音频，避免等待网络请求后丢失播放权限。
  audioState.queue.items = items.filter(item => item.id !== finishedItem.id);
  audioState.queueItem = null;
  if (nextItem) {
    playListenItem(nextItem, true);
  } else {
    audioState.queue.current_id = '';
    setMediaSessionPlaybackState('none');
    renderListenQueue();
  }
  const badge = document.getElementById('listenQueueCount');
  if (badge) {
    badge.textContent = audioState.queue.items.length;
    badge.style.display = audioState.queue.items.length ? 'inline-flex' : 'none';
  }

  if (finishedItem.share_id) {
    saveGuestListenQueue();
    return;
  }

  fetch('/api/listen-queue?id=' + encodeURIComponent(finishedItem.id), { method: 'DELETE', keepalive: true })
    .then(res => { if (!res.ok) throw new Error('remove failed'); })
    .then(() => loadListenQueue())
    .catch(() => saveListenProgress(finishedItem.id, 0, 'completed'));
}

export function playAdjacentQueueItem(direction) {
  const items = getQueueItems();
  if (!items.length) return;
  let index = items.findIndex(item => item.id === (audioState.queueItem && audioState.queueItem.id));
  if (index < 0) index = items.findIndex(item => item.id === audioState.queue.current_id);
  const next = index + direction;
  if (next >= 0 && next < items.length) playListenItem(items[next]);
}

export function saveListenProgress(id, position, status) {
  if (!id) return;
  const item = getQueueItems().find(v => v.id === id);
  if (item) { item.position = position; item.status = status; audioState.queue.current_id = id; }
  if (item && item.share_id) {
    saveGuestListenQueue();
    return;
  }
  fetch('/api/listen-progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, position, status }), keepalive: true }).catch(() => {});
}

export function clearAudioSleepTimer() {
  if (audioSleepState.timerId) {
    clearInterval(audioSleepState.timerId);
    audioSleepState.timerId = null;
  }
  audioSleepState.mode = 'off';
  audioSleepState.endAt = 0;
  updateSleepTimerUI();
}

export function updateSleepTimerUI() {
  const t = window.t || ((k) => k);
  const miniBtn = document.getElementById('audioSleepBtn');
  const miniText = document.getElementById('audioSleepText');
  const sheetBtn = document.getElementById('sheetSleepBtn');
  const sheetText = document.getElementById('sheetSleepText');
  let miniLabel = t('audio.sleepOffShort');
  let sheetLabel = t('audio.sleepOffBtn');
  let active = false;

  if (audioSleepState.mode === 'after-track') {
    active = true;
    miniLabel = t('audio.sleepAfterTrackShort');
    sheetLabel = t('audio.sleepAfterTrackBtn');
  } else if (audioSleepState.mode === 'minutes' && audioSleepState.endAt > Date.now()) {
    active = true;
    const remSec = Math.max(0, Math.ceil((audioSleepState.endAt - Date.now()) / 1000));
    const m = Math.floor(remSec / 60);
    const s = remSec % 60;
    const mmss = `${m}:${String(s).padStart(2, '0')}`;
    miniLabel = mmss;
    sheetLabel = t('audio.sleepRemainingBtn', { time: mmss });
  }

  if (miniBtn) {
    if (miniText) miniText.textContent = miniLabel;
    else miniBtn.textContent = miniLabel;
    miniBtn.classList.toggle('is-active', active);
  }
  if (sheetBtn) {
    if (sheetText) sheetText.textContent = sheetLabel;
    else sheetBtn.textContent = sheetLabel;
    sheetBtn.classList.toggle('is-active', active);
  }
}

function cycleAudioSleepTimer() {
  const t = window.t || ((k) => k);
  const steps = [
    { mode: 'after-track', minutes: 0, label: t('audio.sleepStepAfterTrack') },
    { mode: 'minutes', minutes: 15, label: t('audio.sleepStepMinutes', { min: 15 }) },
    { mode: 'minutes', minutes: 30, label: t('audio.sleepStepMinutes', { min: 30 }) },
    { mode: 'minutes', minutes: 45, label: t('audio.sleepStepMinutes', { min: 45 }) },
    { mode: 'minutes', minutes: 60, label: t('audio.sleepStepMinutes', { min: 60 }) },
    { mode: 'off', minutes: 0, label: t('audio.sleepStepOff') }
  ];

  let nextIdx = 0;
  if (audioSleepState.mode === 'after-track') {
    nextIdx = 1;
  } else if (audioSleepState.mode === 'minutes') {
    const remMin = Math.ceil((audioSleepState.endAt - Date.now()) / 60000);
    if (remMin <= 15) nextIdx = 2;
    else if (remMin <= 30) nextIdx = 3;
    else if (remMin <= 45) nextIdx = 4;
    else nextIdx = 5;
  }

  const next = steps[nextIdx];
  clearAudioSleepTimer();
  if (next.mode === 'after-track') {
    audioSleepState.mode = 'after-track';
  } else if (next.mode === 'minutes') {
    audioSleepState.mode = 'minutes';
    audioSleepState.endAt = Date.now() + next.minutes * 60 * 1000;
    audioSleepState.timerId = setInterval(() => {
      if (Date.now() >= audioSleepState.endAt) {
        if (audioState.audio && !audioState.audio.paused) {
          audioState.audio.pause();
        }
        clearAudioSleepTimer();
        showPwaToast(t('audio.sleepTriggered'));
        return;
      }
      updateSleepTimerUI();
    }, 1000);
  }
  updateSleepTimerUI();
  showPwaToast(next.label);
}

export function syncPodcastSheetUI() {
  const sheet = document.getElementById('audioPlayerSheet');
  if (!sheet || !sheet.classList.contains('open')) return;
  const t = window.t || ((k) => k);
  const titleEl = document.getElementById('sheetTrackTitle');
  const subEl = document.getElementById('sheetTrackSub');
  const statusEl = document.getElementById('sheetStatusText');
  const slider = document.getElementById('sheetProgressSlider');
  const curEl = document.getElementById('sheetCurrentTime');
  const durEl = document.getElementById('sheetDuration');
  const playBtn = document.getElementById('sheetPlayToggleBtn');
  const speedBtn = document.getElementById('sheetSpeedBtn');
  const coverWrap = document.getElementById('podcastCoverWrap');

  if (titleEl && el.audioTrackTitle) titleEl.textContent = el.audioTrackTitle.textContent || t('audio.noTrack');
  if (subEl) subEl.textContent = (state.currentRepo && state.currentRepo.Name) ? t('podcast.subtitleRepo', { repo: state.currentRepo.Name }) : t('podcast.subtitleDefault');
  if (statusEl && el.audioStatusPill) statusEl.textContent = el.audioStatusPill.textContent || t('podcast.listening');
  if (audioState.audio) {
    const dur = audioState.audio.duration;
    const cur = audioState.audio.currentTime || 0;
    if (slider && Number.isFinite(dur) && dur > 0) {
      const pct = (cur / dur) * 100;
      slider.value = pct;
      slider.style.setProperty('--audio-pct', `${pct.toFixed(2)}%`);
    }
    if (curEl) curEl.textContent = formatAudioTime(cur);
    if (durEl) durEl.textContent = Number.isFinite(dur) && dur > 0 ? formatAudioTime(dur) : '--:--';
  }
  if (playBtn) playBtn.innerHTML = icon(audioState.isPlaying ? 'pause' : 'play', { size: 22, solid: true });
  if (coverWrap) coverWrap.classList.toggle('is-playing', !!audioState.isPlaying);
  if (speedBtn) speedBtn.textContent = `${audioState.speed}x`;
  updateSleepTimerUI();
}

export function openAudioPlayerSheet() {
  const sheet = document.getElementById('audioPlayerSheet');
  if (!sheet) return;
  openModal(sheet);
  syncPodcastSheetUI();
}

let podcastSheetBound = false;

export function initPodcastSheetAndSleepTimer() {
  if (podcastSheetBound) return;
  podcastSheetBound = true;
  const trackInfo = document.getElementById('audioTrackInfoBtn');
  if (trackInfo) {
    trackInfo.addEventListener('click', openAudioPlayerSheet);
    trackInfo.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openAudioPlayerSheet();
      }
    });
  }

  const miniSleepBtn = document.getElementById('audioSleepBtn');
  if (miniSleepBtn) miniSleepBtn.addEventListener('click', cycleAudioSleepTimer);

  const sheetSleepBtn = document.getElementById('sheetSleepBtn');
  if (sheetSleepBtn) sheetSleepBtn.addEventListener('click', cycleAudioSleepTimer);

  const sheetPlayBtn = document.getElementById('sheetPlayToggleBtn');
  if (sheetPlayBtn) {
    sheetPlayBtn.addEventListener('click', () => {
      if (el.audioPlayToggleBtn) el.audioPlayToggleBtn.click();
      setTimeout(syncPodcastSheetUI, 40);
    });
  }

  const sheetPrev = document.getElementById('sheetPrevBtn');
  if (sheetPrev) sheetPrev.addEventListener('click', () => playAdjacentQueueItem(-1));
  const sheetNext = document.getElementById('sheetNextBtn');
  if (sheetNext) sheetNext.addEventListener('click', () => playAdjacentQueueItem(1));
  const sheetBack = document.getElementById('sheetSeekBackBtn');
  if (sheetBack) sheetBack.addEventListener('click', () => { seekAudioBy(-15); syncPodcastSheetUI(); });
  const sheetFwd = document.getElementById('sheetSeekFwdBtn');
  if (sheetFwd) sheetFwd.addEventListener('click', () => { seekAudioBy(30); syncPodcastSheetUI(); });

  const sheetSlider = document.getElementById('sheetProgressSlider');
  if (sheetSlider) {
    sheetSlider.addEventListener('input', () => {
      if (audioState.audio && Number.isFinite(audioState.audio.duration)) {
        audioState.audio.currentTime = (parseFloat(sheetSlider.value) / 100) * audioState.audio.duration;
        syncPodcastSheetUI();
      }
    });
  }

  const sheetSpeed = document.getElementById('sheetSpeedBtn');
  if (sheetSpeed) {
    sheetSpeed.addEventListener('click', () => {
      if (el.audioSpeedBtn) el.audioSpeedBtn.click();
      setTimeout(syncPodcastSheetUI, 30);
    });
  }

  const sheetQueue = document.getElementById('sheetQueueBtn');
  if (sheetQueue) {
    sheetQueue.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllModals();
      openListenQueue();
    });
  }

  const sheetOpenDoc = document.getElementById('sheetOpenDocBtn');
  if (sheetOpenDoc) {
    sheetOpenDoc.addEventListener('click', () => {
      closeAllModals();
      let route = (audioState.queueItem && audioState.queueItem.route) || (audioState.currentDoc && audioState.currentDoc.fullRoute) || '';
      if (!route && audioState.currentDoc && audioState.currentDoc.path && String(audioState.currentDoc.path).startsWith('/')) {
        route = audioState.currentDoc.path;
      }
      if (!route) {
        const repoId = (audioState.currentDoc && audioState.currentDoc.repo_id) || (audioState.queueItem && audioState.queueItem.repo_id) || '';
        const relPath = (audioState.currentDoc && (audioState.currentDoc.rel_path || audioState.currentDoc.path)) || (audioState.queueItem && audioState.queueItem.path) || '';
        const repoObj = Array.isArray(state.repos) ? state.repos.find(r => r.ID === repoId) : null;
        if (repoObj && relPath) route = joinRoute(repoObj.RoutePrefix, relPath);
      }
      if (route && !state.isShareMode) routeTo(route);
    });
  }

  const sheetOffline = document.getElementById('sheetOfflineBtn');
  if (sheetOffline) {
    sheetOffline.addEventListener('click', async () => {
      const t = window.t || ((k) => k);
      if (state.isShareMode || !('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
        showPwaToast(t('podcast.offlineNeedHttps'));
        return;
      }
      const doc = audioState.currentDoc || (audioState.queueItem ? { repo_id: audioState.queueItem.repo_id, rel_path: audioState.queueItem.path } : null);
      if (!doc || !doc.repo_id || !doc.rel_path) return;
      const audioUrl = buildAudioUrl(doc.repo_id, doc.rel_path, audioState.voice);
      showPwaToast(t('podcast.cachingAudio'), 6000);
      const resp = await postMessageToSW({ type: 'CACHE_OFFLINE_URLS', urls: [audioUrl] }, 60000);
      if (resp && resp.cached > 0) {
        offlineCachedAudioUrls.add(audioUrl);
        showPwaToast(t('podcast.cachedAudioOk'));
        refreshListenQueueOfflineStatus();
      } else {
        showPwaToast(t('podcast.cachedAudioFail'));
      }
    });
  }
}
