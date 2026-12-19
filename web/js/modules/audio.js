import { closeAllModals, openModal } from './preferences.js';
import { cacheListenQueueOffline, postMessageToSW, refreshListenQueueOfflineStatus, showPwaToast, syncAppBadge } from './pwa.js';
import { routeTo } from './reader.js';
import { buildSharedAudioUrl, playSharedAudio } from './share-reader.js';
import { audioSleepState, audioState, el, offlineCachedAudioUrls, state } from './state.js';
import { cleanDocTitle, escapeHtml } from './utils.js';

export function initAudioPlayer() {
  el.docAudioBar = document.getElementById('docAudioBar');
  el.audioPlayToggleBtn = document.getElementById('audioPlayToggleBtn');
  el.audioPlayIcon = document.getElementById('audioPlayIcon');
  el.audioTrackTitle = document.getElementById('audioTrackTitle');
  el.audioCurrentTime = document.getElementById('audioCurrentTime');
  el.audioDuration = document.getElementById('audioDuration');
  el.audioStatusPill = document.getElementById('audioStatusPill');
  el.audioProgressSlider = document.getElementById('audioProgressSlider');
  el.audioVoiceSelect = document.getElementById('audioVoiceSelect');
  el.audioSpeedBtn = document.getElementById('audioSpeedBtn');
  el.audioDownloadBtn = document.getElementById('audioDownloadBtn');
  el.audioCloseBtn = document.getElementById('audioCloseBtn');
  el.audioPrevBtn = document.getElementById('audioPrevBtn');
  el.audioNextBtn = document.getElementById('audioNextBtn');
  el.listenQueueBtn = document.getElementById('listenQueueBtn');
  el.listenQueueDrawer = document.getElementById('listenQueueDrawer');
  el.listenQueueCloseBtn = document.getElementById('listenQueueCloseBtn');
  el.listenCurrentDocCard = document.getElementById('listenCurrentDocCard');
  el.listenQueueSectionBar = document.getElementById('listenQueueSectionBar');
  el.listenQueueSectionLabel = document.getElementById('listenQueueSectionLabel');
  el.listenQueueSectionCount = document.getElementById('listenQueueSectionCount');
  el.listenQueueList = document.getElementById('listenQueueList');
  el.listenQueueClearBtn = document.getElementById('listenQueueClearBtn');
  el.listenQueueCacheBtn = document.getElementById('listenQueueCacheBtn');
  audioState.audio = document.getElementById('globalAudioPlayer');

  if (!audioState.audio) return;

  if (el.listenQueueBtn) el.listenQueueBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleListenQueue();
  });
  if (el.listenQueueCloseBtn) el.listenQueueCloseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeListenQueue();
  });
  if (el.listenQueueClearBtn) el.listenQueueClearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    clearListenQueue();
  });
  if (el.listenQueueCacheBtn) el.listenQueueCacheBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    cacheListenQueueOffline();
  });
  window.addEventListener('resize', positionListenQueue);
  document.addEventListener('click', (event) => {
    if (!el.listenQueueDrawer || el.listenQueueDrawer.style.display === 'none') return;
    const tEl = event.target;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (el.listenQueueDrawer.contains(tEl) || path.includes(el.listenQueueDrawer)) return;
    if (tEl && tEl.closest && tEl.closest('#listenQueueBtn, #sharedAudioBtn, #sheetQueueBtn, .mobile-tab-item[data-mob-tab="listen"]')) return;
    closeListenQueue();
  });
  if (el.audioPrevBtn) el.audioPrevBtn.addEventListener('click', () => playAdjacentQueueItem(-1));
  if (el.audioNextBtn) el.audioNextBtn.addEventListener('click', () => playAdjacentQueueItem(1));
  initMediaSession();
  loadListenQueue().catch(() => {});

  // 恢复历史音色偏好
  if (el.audioVoiceSelect) {
    el.audioVoiceSelect.value = audioState.voice;
    el.audioVoiceSelect.addEventListener('change', () => {
      audioState.voice = el.audioVoiceSelect.value;
      localStorage.setItem('doc_lens_tts_voice', audioState.voice);
      if (audioState.currentDoc) {
        playDocAudio(audioState.currentDoc, true);
      } else if (audioState.queueItem && audioState.queueItem.share_id) {
        const item = audioState.queueItem;
        item.position = audioState.audio.currentTime || 0;
        playListenItem(item, true);
      }
    });
  }

  // 恢复历史倍速
  if (el.audioSpeedBtn) {
    el.audioSpeedBtn.textContent = audioState.speed + 'x';
    audioState.audio.playbackRate = audioState.speed;
    el.audioSpeedBtn.addEventListener('click', () => {
      const speeds = [1.0, 1.25, 1.5, 1.75, 2.0];
      let idx = speeds.indexOf(audioState.speed);
      idx = (idx + 1) % speeds.length;
      audioState.speed = speeds[idx];
      audioState.audio.playbackRate = audioState.speed;
      el.audioSpeedBtn.textContent = audioState.speed + 'x';
      localStorage.setItem('doc_lens_tts_speed', audioState.speed.toString());
    });
  }

  // 播放/暂停切换
  if (el.audioPlayToggleBtn) {
    el.audioPlayToggleBtn.addEventListener('click', () => {
      if (!audioState.audio.src) return;
      if (audioState.audio.paused) {
        audioState.audio.play();
      } else {
        audioState.audio.pause();
      }
    });
  }

  // 进度条拖动
  if (el.audioProgressSlider) {
    el.audioProgressSlider.addEventListener('input', () => {
      if (audioState.audio.duration) {
        const seekTime = (el.audioProgressSlider.value / 100) * audioState.audio.duration;
        el.audioCurrentTime.textContent = formatAudioTime(seekTime);
      }
    });
    el.audioProgressSlider.addEventListener('change', () => {
      if (audioState.audio.duration) {
        audioState.audio.currentTime = (el.audioProgressSlider.value / 100) * audioState.audio.duration;
      }
    });
  }

  // 音频核心事件监听
  audioState.audio.addEventListener('timeupdate', () => {
    if (!audioState.audio.duration) return;
    const pct = (audioState.audio.currentTime / audioState.audio.duration) * 100;
    el.audioProgressSlider.value = pct;
    el.audioCurrentTime.textContent = formatAudioTime(audioState.audio.currentTime);
    syncPodcastSheetUI();
    if (audioState.queueItem && Date.now() - audioState.lastProgressSave > 10000) {
      audioState.lastProgressSave = Date.now();
      saveListenProgress(audioState.queueItem.id, audioState.audio.currentTime, 'playing');
    }
    if (Date.now() - audioState.lastMediaPositionUpdate > 5000) {
      audioState.lastMediaPositionUpdate = Date.now();
      updateMediaSessionPosition();
    }
  });

  audioState.audio.addEventListener('loadedmetadata', () => {
    el.audioDuration.textContent = formatAudioTime(audioState.audio.duration);
    audioState.audio.playbackRate = audioState.speed;
    if (audioState.restorePosition > 0 && audioState.restorePosition < audioState.audio.duration - 5) audioState.audio.currentTime = audioState.restorePosition;
    audioState.restorePosition = 0;
    syncPodcastSheetUI();
    updateMediaSessionPosition();
  });

  audioState.audio.addEventListener('play', () => {
    audioState.isPlaying = true;
    setMediaSessionPlaybackState('playing');
    updateAudioPlayButtonUI(true);
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusPlaying') : '播放中';
      el.audioStatusPill.className = 'audio-status-pill playing';
    }
    if (el.listenQueueBtn) el.listenQueueBtn.classList.add('is-playing');
    const sharedBtn = document.getElementById('sharedAudioBtn');
    if (sharedBtn) sharedBtn.classList.add('is-playing');
    renderListenCurrentDocCard();
  });

  audioState.audio.addEventListener('pause', () => {
    audioState.isPlaying = false;
    setMediaSessionPlaybackState('paused');
    updateAudioPlayButtonUI(false);
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusPaused') : '已暂停';
      el.audioStatusPill.className = 'audio-status-pill';
    }
    if (el.listenQueueBtn) el.listenQueueBtn.classList.remove('is-playing');
    const sharedBtn = document.getElementById('sharedAudioBtn');
    if (sharedBtn) sharedBtn.classList.remove('is-playing');
    renderListenCurrentDocCard();
    if (audioState.queueItem && !audioState.audio.ended) saveListenProgress(audioState.queueItem.id, audioState.audio.currentTime, 'paused');
  });

  audioState.audio.addEventListener('ended', async () => {
    audioState.isPlaying = false;
    updateAudioPlayButtonUI(false);
    el.audioProgressSlider.value = 0;
    el.audioCurrentTime.textContent = '00:00';
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusEnded') : '已播完';
      el.audioStatusPill.className = 'audio-status-pill';
    }
    if (el.listenQueueBtn) el.listenQueueBtn.classList.remove('is-playing');
    const sharedBtn = document.getElementById('sharedAudioBtn');
    if (sharedBtn) sharedBtn.classList.remove('is-playing');
    renderListenCurrentDocCard();
    if (audioSleepState.mode === 'after-track') {
      clearAudioSleepTimer();
      showPwaToast(window.t ? window.t('audio.sleepTrackEnded') : '🌙 本篇已播完，睡前定时关闭已生效');
      if (audioState.queueItem) {
        saveListenProgress(audioState.queueItem.id, 0, 'completed');
      }
      return;
    }
    if (audioState.queueItem) advanceListenQueueAfterEnd(audioState.queueItem);
  });

  audioState.audio.addEventListener('error', () => {
    audioState.isPlaying = false;
    updateAudioPlayButtonUI(false);
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusLoadError') : '加载失败';
      el.audioStatusPill.className = 'audio-status-pill';
    }
    if (el.listenQueueBtn) el.listenQueueBtn.classList.remove('is-playing');
    renderListenCurrentDocCard();
  });

  // 关闭音频播放器
  if (el.audioCloseBtn) {
    el.audioCloseBtn.addEventListener('click', () => {
      if (audioState.audio) {
        audioState.audio.pause();
      }
      if (el.docAudioBar) {
        el.docAudioBar.style.display = 'none';
      }
      positionListenQueue();
      if (el.listenQueueBtn) el.listenQueueBtn.classList.remove('is-playing');
      const sharedBtn = document.getElementById('sharedAudioBtn');
      if (sharedBtn) sharedBtn.classList.remove('is-playing');
      renderListenCurrentDocCard();
    });
  }
}

function formatAudioTime(secs) {
  if (!secs || isNaN(secs) || secs < 0) return '00:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

function updateAudioPlayButtonUI(isPlaying) {
  if (el.audioPlayIcon) {
    if (isPlaying) {
      el.audioPlayIcon.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`;
    } else {
      el.audioPlayIcon.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
    }
  }
  syncPodcastSheetUI();
  const listenTab = document.querySelector('.mobile-tab-item[data-mob-tab="listen"]');
  if (listenTab) listenTab.classList.toggle('is-playing', !!isPlaying);
}

function initMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const handlers = {
    play: () => audioState.audio && audioState.audio.play(),
    pause: () => audioState.audio && audioState.audio.pause(),
    previoustrack: () => playAdjacentQueueItem(-1),
    nexttrack: () => playAdjacentQueueItem(1),
    seekbackward: details => seekAudioBy(-(details.seekOffset || 15)),
    seekforward: details => seekAudioBy(details.seekOffset || 30),
    seekto: details => {
      if (audioState.audio && Number.isFinite(details.seekTime)) audioState.audio.currentTime = details.seekTime;
    }
  };
  Object.entries(handlers).forEach(([action, handler]) => {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) {}
  });
}

function seekAudioBy(seconds) {
  if (!audioState.audio || !Number.isFinite(audioState.audio.duration)) return;
  audioState.audio.currentTime = Math.max(0, Math.min(audioState.audio.duration, audioState.audio.currentTime + seconds));
}

function updateMediaSession(title) {
  if (!('mediaSession' in navigator)) return;
  if (title && 'MediaMetadata' in window) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist: 'DocLens',
      album: window.t ? window.t('audio.queueTitle') : '稍后听',
      artwork: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }
      ]
    });
  }
  updateMediaSessionPosition();
}

function setMediaSessionPlaybackState(state) {
  if (!('mediaSession' in navigator)) return;
  try { navigator.mediaSession.playbackState = state; } catch (e) {}
}

function updateMediaSessionPosition() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState || !audioState.audio) return;
  const duration = audioState.audio.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: audioState.audio.playbackRate || 1,
      position: Math.min(audioState.audio.currentTime || 0, duration)
    });
  } catch (e) {}
}

async function toggleDocAudio(doc) {
  if (!doc) return;
  const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
  const curRelPath = audioState.currentDoc ? (audioState.currentDoc.rel_path || audioState.currentDoc.path || '').replace(/^\/+/, '') : '';
  const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const curRepoId = audioState.currentDoc ? (audioState.currentDoc.repo_id || '') : '';

  if (curRelPath === relPath && curRepoId === repoId && audioState.audio.src) {
    if (audioState.audio.paused) {
      audioState.audio.play();
    } else {
      audioState.audio.pause();
    }
    return;
  }
  playDocAudio(doc, false);
}

export async function playDocAudio(doc, forceRegenerate) {
  if (!doc) return;
  audioState.currentDoc = doc;
  const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
  const docTitle = relPath.split('/').pop().replace(/\.md$/i, '') || (window.t ? window.t('audio.defaultTrackTitle') : '文档音频');
  audioState.queueItem = audioState.queue.items.find(item => item.repo_id === repoId && item.path === relPath) || null;

  if (el.docAudioBar) {
    el.docAudioBar.style.display = 'block';
  }
  if (el.audioTrackTitle) {
    el.audioTrackTitle.textContent = docTitle;
    el.audioTrackTitle.title = docTitle;
  }
  if (el.audioStatusPill) {
    el.audioStatusPill.textContent = window.t ? window.t('audio.statusChecking') : '检查中...';
    el.audioStatusPill.className = 'audio-status-pill generating';
  }
  if (el.audioPlayToggleBtn) {
    el.audioPlayToggleBtn.disabled = true;
  }

  const voice = audioState.voice;
  const audioUrl = buildAudioUrl(repoId, relPath, voice);

  try {
    if (!forceRegenerate) {
      // 先检查是否有现成缓存
      const checkRes = await fetch(`${audioUrl}&check=true`);
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        if (checkData.cached) {
          startAudioPlayback(audioUrl, docTitle);
          return;
        }
      }
    }

    // 未缓存或强制切换：调用生成
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusSynthesizing') : '🎙️ 正在合成解说音频 (约2~5秒)...';
    }

    const genRes = await fetch('/api/audio/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: repoId,
        path: relPath,
        voice: voice
      })
    });

    if (!genRes.ok) {
      const errJson = await genRes.json().catch(() => ({}));
      throw new Error(errJson.error || (window.t ? window.t('audio.statusSynthError') : '合成音频失败'));
    }

    const genData = await genRes.json();
    startAudioPlayback(genData.url || audioUrl, docTitle);
  } catch (err) {
    console.error('[Audio] Error synthesizing audio:', err);
    if (el.audioStatusPill) {
      const failPrefix = window.t ? window.t('audio.statusSynthFailed') : '合成失败: ';
      el.audioStatusPill.textContent = failPrefix + err.message;
      el.audioStatusPill.className = 'audio-status-pill';
    }
    if (el.audioPlayToggleBtn) {
      el.audioPlayToggleBtn.disabled = false;
    }
  }
}

export function startAudioPlayback(url, title) {
  if (!audioState.audio) return;
  positionListenQueue();
  audioState.audio.src = url;
  audioState.audio.load();
  audioState.audio.playbackRate = audioState.speed;
  updateMediaSession(title);
  audioState.audio.play().catch(e => {
    console.warn('[Audio] Autoplay blocked or deferred:', e);
    setMediaSessionPlaybackState('paused');
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusTapPlay') : '点击播放以继续';
      el.audioStatusPill.className = 'audio-status-pill';
    }
  });

  if (el.audioDownloadBtn) {
    el.audioDownloadBtn.href = url;
    el.audioDownloadBtn.download = `${title}.mp3`;
  }

  if (el.audioPlayToggleBtn) {
    el.audioPlayToggleBtn.disabled = false;
  }

  if (el.audioStatusPill) {
    el.audioStatusPill.textContent = window.t ? window.t('audio.statusReady') : '已就绪';
    el.audioStatusPill.className = 'audio-status-pill playing';
  }
}

export function buildAudioUrl(repoId, relPath, voice) {
  return `/api/audio.mp3?repo=${encodeURIComponent(repoId)}&path=${encodeURIComponent(relPath)}&voice=${encodeURIComponent(voice)}`;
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

export async function loadListenQueue() {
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
  audioState.queue = queue;
  updateListenQueueUI();
}

function updateListenQueueUI() {
  const count = audioState.queue.items.length;
  const badge = document.getElementById('listenQueueCount');
  if (badge) {
    badge.textContent = count;
    badge.style.display = count ? 'inline-flex' : 'none';
  }
  const mobBadge = document.getElementById('mobileTabListenBadge');
  if (mobBadge) {
    mobBadge.textContent = count > 99 ? '99+' : String(count);
    mobBadge.style.display = count ? 'inline-flex' : 'none';
  }
  syncAppBadge();
  renderListenQueue();
}

async function addToListenQueue(doc) {
  const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
  const title = relPath.split('/').pop().replace(/\.md$/i, '');
  const res = await fetch('/api/listen-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ RepoID: repoId, Path: relPath, Title: title }) });
  if (!res.ok) { alert(window.t ? window.t('audio.queueAddFail') : '加入稍后听失败'); return false; }
  await loadListenQueue();
  return true;
}

function addSharedToListenQueue(docData) {
  if (!state.shareId) return false;
  const subpath = docData.is_folder ? (docData.subpath || '') : '';
  const id = `${state.shareId}:${subpath}`;
  const existing = audioState.queue.items.find(item => item.id === id);
  if (!existing) {
    audioState.queue.items.push({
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

function closeListenQueue() {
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
      const expectedUrl = new URL(buildSharedAudioUrl(state.shareId, subpath), window.location.href).href;
      const isCurrentPlaying = !!(audioState.isPlaying && audioState.audio && audioState.audio.src === expectedUrl);
      const isInQueue = audioState.queue.items.some(item => item.id === id);
      docInfo = {
        title,
        isCurrentPlaying,
        isInQueue,
        onPlay: () => {
          playSharedAudio(sDoc);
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
    const isInQueue = audioState.queue.items.some(item => item.repo_id === repoId && item.path === relPath);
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

  const playIcon = docInfo.isCurrentPlaying
    ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>'
    : '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>';
  const queueIcon = docInfo.isInQueue
    ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>'
    : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';

  el.listenCurrentDocCard.style.display = 'block';
  el.listenCurrentDocCard.innerHTML = `
    <div class="listen-current-doc-meta">
      <span>${escapeHtml(t('audio.currentDocLabel'))}</span>
      ${statusPill}
    </div>
    <div class="listen-current-doc-title" title="${escapeHtml(docInfo.title)}">${escapeHtml(docInfo.title)}</div>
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
  const count = audioState.queue.items.length;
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

async function clearListenQueue() {
  if (!audioState.queue.items.length) return;
  if (!confirm(window.t ? window.t('audio.queueClearConfirm') : '确定清空全部稍后听内容吗？')) return;
  audioState.queueLoadVersion++;
  audioState.queue = { current_id: '', items: [] };
  audioState.queueItem = null;
  updateListenQueueUI();
  if (state.isShareMode) {
    saveGuestListenQueue();
    showPwaToast(window.t ? window.t('audio.queueClearedToast') : '🗑️ 已清空待播队列');
    return;
  }
  const res = await fetch('/api/listen-queue', { method: 'DELETE' });
  if (!res.ok) {
    alert(window.t ? window.t('audio.queueClearFail') : '清空稍后听失败，请稍后重试');
    await loadListenQueue();
    return;
  }
  // 顺手刷新 SW 离线缓存中的 /api/listen-queue，避免断网时复活旧队列
  fetch('/api/listen-queue', { cache: 'no-store' }).catch(() => {});
  showPwaToast(window.t ? window.t('audio.queueClearedToast') : '🗑️ 已清空待播队列');
}

async function removeListenQueueItem(item) {
  if (!item) return;
  audioState.queueLoadVersion++;
  audioState.queue.items = audioState.queue.items.filter(v => v.id !== item.id);
  if (audioState.queue.current_id === item.id) {
    audioState.queue.current_id = audioState.queue.items.length ? audioState.queue.items[0].id : '';
  }
  if (audioState.queueItem && audioState.queueItem.id === item.id) audioState.queueItem = null;
  updateListenQueueUI();
  if (state.isShareMode) {
    saveGuestListenQueue();
    return;
  }
  const res = await fetch('/api/listen-queue?id=' + encodeURIComponent(item.id), { method: 'DELETE' });
  if (!res.ok) {
    alert('删除失败，请稍后重试');
    await loadListenQueue();
    return;
  }
  fetch('/api/listen-queue', { cache: 'no-store' }).catch(() => {});
}

function positionListenQueue() {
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
  if (!audioState.queue.items.length) {
    el.listenQueueList.innerHTML = `<div class="listen-queue-empty">${window.t ? window.t('audio.queueEmpty') : '暂无待播内容，可在文章顶部点击「稍后听」添加'}</div>`;
    return;
  }
  el.listenQueueList.innerHTML = audioState.queue.items.map((item, index) => {
    const t = window.t || ((k) => k);
    const audioUrl = item.share_id ? '' : buildAudioUrl(item.repo_id, item.path, audioState.voice);
    const isCached = audioUrl && offlineCachedAudioUrls.has(audioUrl);
    const offlineBadge = isCached ? `<span class="listen-offline-tag">${escapeHtml(t('audio.offlineTag'))}</span>` : '';
    const posText = item.position ? t('audio.listenedAt', { time: formatAudioTime(item.position) }) : t('audio.unplayed');
    return `<div class="listen-queue-item ${item.id === audioState.queue.current_id ? 'active' : ''}" data-id="${escapeHtml(item.id)}"><button class="listen-item-play">${item.status === 'completed' ? '✓' : '▶'}</button><div class="listen-item-info"><strong>${escapeHtml(item.title)}${offlineBadge}</strong><small>${index + 1} · ${escapeHtml(posText)}</small></div><button class="listen-item-remove">✕</button></div>`;
  }).join('');
  el.listenQueueList.querySelectorAll('.listen-queue-item').forEach(row => {
    const item = audioState.queue.items.find(v => v.id === row.dataset.id);
    row.querySelector('.listen-item-play').addEventListener('click', () => playListenItem(item));
    row.querySelector('.listen-item-info').addEventListener('click', () => playListenItem(item));
    row.querySelector('.listen-item-remove').addEventListener('click', () => removeListenQueueItem(item));
  });
  refreshListenQueueOfflineStatus();
}

function playListenItem(item, immediate) {
  if (!item) return;
  audioState.queue.current_id = item.id;
  audioState.queueItem = item;
  audioState.restorePosition = item.position || 0;
  if (item.share_id) {
    audioState.currentDoc = null;
    if (el.docAudioBar) el.docAudioBar.style.display = 'block';
    if (el.audioTrackTitle) {
      el.audioTrackTitle.textContent = item.title;
      el.audioTrackTitle.title = item.title;
    }
    startAudioPlayback(buildSharedAudioUrl(item.share_id, item.subpath), item.title);
    saveGuestListenQueue();
    return;
  }
  const doc = { repo_id: item.repo_id, rel_path: item.path, path: item.path };
  if (immediate) {
    audioState.currentDoc = doc;
    if (el.docAudioBar) el.docAudioBar.style.display = 'block';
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

function advanceListenQueueAfterEnd(finishedItem) {
  const finishedIndex = audioState.queue.items.findIndex(item => item.id === finishedItem.id);
  const nextItem = finishedIndex >= 0 ? audioState.queue.items[finishedIndex + 1] : null;

  // 锁屏时必须在 ended 事件的同步调用链里立即更换音频，避免等待网络请求后丢失播放权限。
  audioState.queue.items = audioState.queue.items.filter(item => item.id !== finishedItem.id);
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

function playAdjacentQueueItem(direction) {
  const items = audioState.queue.items || [];
  if (!items.length) return;
  let index = items.findIndex(item => item.id === (audioState.queueItem && audioState.queueItem.id));
  if (index < 0) index = items.findIndex(item => item.id === audioState.queue.current_id);
  const next = index + direction;
  if (next >= 0 && next < items.length) playListenItem(items[next]);
}

function saveListenProgress(id, position, status) {
  if (!id) return;
  const item = audioState.queue.items.find(v => v.id === id);
  if (item) { item.position = position; item.status = status; audioState.queue.current_id = id; }
  if (item && item.share_id) {
    saveGuestListenQueue();
    return;
  }
  fetch('/api/listen-progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, position, status }), keepalive: true }).catch(() => {});
}

function clearAudioSleepTimer() {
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
  const sheetBtn = document.getElementById('sheetSleepBtn');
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
    miniLabel = `🌙 ${mmss}`;
    sheetLabel = t('audio.sleepRemainingBtn', { time: mmss });
  }

  if (miniBtn) {
    miniBtn.textContent = miniLabel;
    miniBtn.classList.toggle('is-active', active);
  }
  if (sheetBtn) {
    sheetBtn.textContent = sheetLabel;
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
  showPwaToast(`🌙 ${next.label}`);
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
    if (slider && Number.isFinite(dur) && dur > 0) slider.value = (cur / dur) * 100;
    if (curEl) curEl.textContent = formatAudioTime(cur);
    if (durEl) durEl.textContent = Number.isFinite(dur) && dur > 0 ? formatAudioTime(dur) : '--:--';
  }
  if (playBtn) playBtn.textContent = audioState.isPlaying ? '⏸' : '▶';
  if (coverWrap) coverWrap.classList.toggle('is-playing', !!audioState.isPlaying);
  if (speedBtn) speedBtn.textContent = `⚡ ${audioState.speed}x`;
  updateSleepTimerUI();
}

export function openAudioPlayerSheet() {
  const sheet = document.getElementById('audioPlayerSheet');
  if (!sheet) return;
  openModal(sheet);
  syncPodcastSheetUI();
}

export function initPodcastSheetAndSleepTimer() {
  const trackInfo = document.getElementById('audioTrackInfoBtn');
  if (trackInfo) trackInfo.addEventListener('click', openAudioPlayerSheet);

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
      const route = (audioState.queueItem && audioState.queueItem.route) || (audioState.currentDoc && audioState.currentDoc.path);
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
