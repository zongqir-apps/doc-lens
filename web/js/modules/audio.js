import {
  advanceListenQueueAfterEnd,
  clearAudioSleepTimer,
  clearListenQueue,
  closeListenQueue,
  playAdjacentQueueItem,
  playListenItem,
  positionListenQueue,
  renderListenCurrentDocCard,
  saveListenProgress,
  syncPodcastSheetUI,
  toggleListenQueue
} from './listen-queue.js';
import { syncFabPosition } from './fab.js';
import { icon } from './icons.js';
import { cacheListenQueueOffline } from './pwa-offline.js';
import { postMessageToSW, showPwaToast } from './pwa.js';
import { audioSleepState, audioState, el, offlineCachedAudioUrls, state } from './state.js';
import { versionedAssetUrl } from './utils.js';

let playSeq = 0;
let playAbortCtrl = null;
let isSeeking = false;
let activeSharedAudio = null;
let audioPlayerInitialized = false;

export function setActiveSharedAudio(ctx) {
  activeSharedAudio = ctx || null;
}

export function cancelPendingAudioFetch() {
  playSeq += 1;
  if (playAbortCtrl) {
    try { playAbortCtrl.abort(); } catch (_) {}
    playAbortCtrl = null;
  }
}

export function initAudioPlayer() {
  if (audioPlayerInitialized) return;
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
  audioPlayerInitialized = true;
  if (el.listenQueueBtn) el.listenQueueBtn.dataset.audioReady = '1';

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
    if (tEl && tEl.closest && tEl.closest('#listenQueueBtn, #sharedAudioBtn, #sheetQueueBtn')) return;
    closeListenQueue();
  });
  if (el.audioPrevBtn) el.audioPrevBtn.addEventListener('click', () => playAdjacentQueueItem(-1));
  if (el.audioNextBtn) el.audioNextBtn.addEventListener('click', () => playAdjacentQueueItem(1));
  initMediaSession();

  // 恢复历史音色偏好
  if (el.audioVoiceSelect) {
    el.audioVoiceSelect.value = audioState.voice;
    el.audioVoiceSelect.addEventListener('change', () => {
      audioState.voice = el.audioVoiceSelect.value;
      try { localStorage.setItem('doc_lens_tts_voice', audioState.voice); } catch (_) {}
      const resumeAt = (audioState.audio && Number.isFinite(audioState.audio.currentTime)) ? audioState.audio.currentTime : 0;
      if (audioState.currentDoc) {
        audioState.restorePosition = resumeAt;
        playDocAudio(audioState.currentDoc, false);
      } else if (audioState.queueItem && audioState.queueItem.share_id) {
        const item = audioState.queueItem;
        item.position = resumeAt;
        playListenItem(item, true);
      } else if (activeSharedAudio && typeof activeSharedAudio.replay === 'function') {
        activeSharedAudio.replay(resumeAt);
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
      try { localStorage.setItem('doc_lens_tts_speed', audioState.speed.toString()); } catch (_) {}
      updateMediaSessionPosition();
    });
  }

  // 播放/暂停切换
  if (el.audioPlayToggleBtn) {
    el.audioPlayToggleBtn.addEventListener('click', () => {
      if (!audioState.audio.src) return;
      if (audioState.audio.paused) {
        audioState.audio.play().catch(() => {});
      } else {
        audioState.audio.pause();
      }
    });
  }

  // 进度条拖动
  if (el.audioProgressSlider) {
    const startSeek = () => { isSeeking = true; };
    const endSeek = () => { isSeeking = false; };
    el.audioProgressSlider.addEventListener('pointerdown', startSeek);
    el.audioProgressSlider.addEventListener('mousedown', startSeek);
    el.audioProgressSlider.addEventListener('touchstart', startSeek, { passive: true });
    el.audioProgressSlider.addEventListener('pointerup', endSeek);
    el.audioProgressSlider.addEventListener('mouseup', endSeek);
    el.audioProgressSlider.addEventListener('touchend', endSeek, { passive: true });
    el.audioProgressSlider.addEventListener('pointercancel', endSeek);
    el.audioProgressSlider.addEventListener('input', () => {
      isSeeking = true;
      el.audioProgressSlider.style.setProperty('--audio-pct', `${el.audioProgressSlider.value}%`);
      if (audioState.audio.duration) {
        const seekTime = (el.audioProgressSlider.value / 100) * audioState.audio.duration;
        el.audioCurrentTime.textContent = formatAudioTime(seekTime);
      }
    });
    el.audioProgressSlider.addEventListener('change', () => {
      isSeeking = false;
      if (audioState.audio.duration) {
        audioState.audio.currentTime = (el.audioProgressSlider.value / 100) * audioState.audio.duration;
        updateMediaSessionPosition();
      }
    });
  }

  // 音频核心事件监听
  audioState.audio.addEventListener('timeupdate', () => {
    if (!audioState.audio.duration) return;
    if (!isSeeking) {
      const pct = (audioState.audio.currentTime / audioState.audio.duration) * 100;
      el.audioProgressSlider.value = pct;
      el.audioProgressSlider.style.setProperty('--audio-pct', `${pct.toFixed(2)}%`);
      el.audioCurrentTime.textContent = formatAudioTime(audioState.audio.currentTime);
    }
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
      setMediaSessionPlaybackState('none');
      clearAudioSleepTimer();
      showPwaToast(window.t ? window.t('audio.sleepTrackEnded') : '本篇已播完，睡前定时关闭已生效');
      if (audioState.queueItem) {
        saveListenProgress(audioState.queueItem.id, 0, 'completed');
      }
      return;
    }
    if (audioState.queueItem) {
      advanceListenQueueAfterEnd(audioState.queueItem);
    } else {
      setMediaSessionPlaybackState('none');
    }
  });

  audioState.audio.addEventListener('error', () => {
    audioState.isPlaying = false;
    setMediaSessionPlaybackState('none');
    updateAudioPlayButtonUI(false);
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusLoadError') : '加载失败';
      el.audioStatusPill.className = 'audio-status-pill';
    }
    if (el.listenQueueBtn) el.listenQueueBtn.classList.remove('is-playing');
    const sharedBtn = document.getElementById('sharedAudioBtn');
    if (sharedBtn) sharedBtn.classList.remove('is-playing');
    renderListenCurrentDocCard();
  });

  // 关闭音频播放器
  if (el.audioCloseBtn) {
    el.audioCloseBtn.addEventListener('click', () => {
      cancelPendingAudioFetch();
      activeSharedAudio = null;
      clearAudioSleepTimer();
      setMediaSessionPlaybackState('none');
      if (audioState.audio) {
        audioState.audio.pause();
      }
      if (el.docAudioBar) {
        el.docAudioBar.style.display = 'none';
      }
      positionListenQueue();
      requestAnimationFrame(() => syncFabPosition());
      if (el.listenQueueBtn) el.listenQueueBtn.classList.remove('is-playing');
      const sharedBtn = document.getElementById('sharedAudioBtn');
      if (sharedBtn) sharedBtn.classList.remove('is-playing');
      renderListenCurrentDocCard();
    });
  }
}

export function formatAudioTime(secs) {
  if (!secs || isNaN(secs) || secs < 0) return '00:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

function updateAudioPlayButtonUI(isPlaying) {
  if (el.audioPlayIcon) {
    el.audioPlayIcon.innerHTML = icon(isPlaying ? 'pause' : 'play', { size: 15, solid: true });
  }
  syncPodcastSheetUI();
}

function initMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const handlers = {
    play: () => audioState.audio && audioState.audio.play().catch(() => {}),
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

export function seekAudioBy(seconds) {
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
        { src: versionedAssetUrl('/icons/icon-192.png'), sizes: '192x192', type: 'image/png' },
        { src: versionedAssetUrl('/icons/icon-512.png'), sizes: '512x512', type: 'image/png' }
      ]
    });
  }
  updateMediaSessionPosition();
}

export function setMediaSessionPlaybackState(playbackState) {
  if (!('mediaSession' in navigator)) return;
  try { navigator.mediaSession.playbackState = playbackState; } catch (e) {}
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

export async function toggleDocAudio(doc) {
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
  cancelPendingAudioFetch();
  const seq = playSeq;
  const ctrl = new AbortController();
  playAbortCtrl = ctrl;
  const signal = ctrl.signal;
  activeSharedAudio = null;
  audioState.currentDoc = doc;
  const repoId = doc.repo_id || (state.currentRepo ? state.currentRepo.ID : '');
  const relPath = (doc.rel_path || doc.path || '').replace(/^\/+/, '');
  const docTitle = relPath.split('/').pop().replace(/\.md$/i, '') || (window.t ? window.t('audio.defaultTrackTitle') : '文档音频');
  const queueItems = Array.isArray(audioState.queue?.items) ? audioState.queue.items : [];
  audioState.queueItem = queueItems.find(item => item.repo_id === repoId && item.path === relPath) || null;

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
      if (offlineCachedAudioUrls.has(audioUrl) || !navigator.onLine) {
        if (seq !== playSeq || signal.aborted) return;
        startAudioPlayback(audioUrl, docTitle);
        return;
      }
      // 先检查是否有现成缓存
      try {
        const checkRes = await fetch(`${audioUrl}&check=true`, { signal });
        if (seq !== playSeq || signal.aborted) return;
        if (checkRes.ok) {
          const checkData = await checkRes.json();
          if (seq !== playSeq || signal.aborted) return;
          if (checkData.cached) {
            startAudioPlayback(audioUrl, docTitle);
            return;
          }
        }
      } catch (checkErr) {
        if (seq !== playSeq || signal.aborted || (checkErr && checkErr.name === 'AbortError')) return;
        const swRes = await postMessageToSW({ type: 'QUERY_OFFLINE_URLS', urls: [audioUrl] }, 2500);
        if (seq !== playSeq || signal.aborted) return;
        if (swRes && Array.isArray(swRes.cachedUrls) && swRes.cachedUrls.includes(audioUrl)) {
          offlineCachedAudioUrls.add(audioUrl);
          startAudioPlayback(audioUrl, docTitle);
          return;
        }
      }
    }

    if (seq !== playSeq || signal.aborted) return;

    // 未缓存或强制切换：调用生成
    if (el.audioStatusPill) {
      el.audioStatusPill.textContent = window.t ? window.t('audio.statusSynthesizing') : '正在合成解说音频 (约2~5秒)...';
    }

    const genRes = await fetch('/api/audio/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        repo: repoId,
        path: relPath,
        voice: voice
      })
    });
    if (seq !== playSeq || signal.aborted) return;

    if (!genRes.ok) {
      const errJson = await genRes.json().catch(() => ({}));
      throw new Error(errJson.error || (window.t ? window.t('audio.statusSynthError') : '合成音频失败'));
    }

    const genData = await genRes.json();
    if (seq !== playSeq || signal.aborted) return;
    startAudioPlayback(genData.url || audioUrl, docTitle);
  } catch (err) {
    if (seq !== playSeq || signal.aborted || (err && err.name === 'AbortError')) return;
    console.error('[Audio] Error synthesizing audio:', err);
    if (el.audioStatusPill) {
      const failPrefix = window.t ? window.t('audio.statusSynthFailed') : '合成失败: ';
      el.audioStatusPill.textContent = failPrefix + err.message;
      el.audioStatusPill.className = 'audio-status-pill';
    }
    if (el.audioPlayToggleBtn) {
      el.audioPlayToggleBtn.disabled = false;
    }
  } finally {
    if (playAbortCtrl === ctrl) playAbortCtrl = null;
  }
}

export function startAudioPlayback(url, title) {
  if (!audioState.audio) return;
  audioPlayerInitialized = true;
  if (el.listenQueueBtn) el.listenQueueBtn.dataset.audioReady = '1';
  positionListenQueue();
  requestAnimationFrame(() => syncFabPosition());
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
