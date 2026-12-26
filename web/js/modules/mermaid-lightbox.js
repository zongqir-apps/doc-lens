import { icon } from './icons.js';
import { openModal } from './preferences.js';
import { canUseNativeShare, shareViaSystem, showPwaToast } from './pwa.js';
import { copyTextToClipboard, escapeHtml, safeDecodeURIComponent } from './utils.js';
import { ensurePanzoomLoaded } from './vendor-loader.js';

// ==========================================================================
// 全屏架构图 / 图片高清视窗（基于 @panzoom/panzoom 4.6 统一 Pointer Events 缩放与拖拽）
// ==========================================================================
let panzoomInstance = null;
let contentWidth = 0;
let contentHeight = 0;
let eventsInitialized = false;
let lightboxOpenSeq = 0;
let lightboxFitTimer = null;
let activeLightboxMedia = null;

function triggerLightboxBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

function getActiveLightboxSvgMarkup() {
  const canvas = document.getElementById('mermaidCanvas');
  const svg = canvas ? canvas.querySelector('svg') : null;
  if (!svg) return '';
  return new XMLSerializer().serializeToString(svg);
}

async function handleLightboxAction(actionId) {
  if (!activeLightboxMedia) return;
  const t = window.t || ((k) => k);
  const { kind, src, alt } = activeLightboxMedia;

  if (actionId === 'copy') {
    if (kind === 'mermaid') {
      const raw = getActiveLightboxSvgMarkup();
      if (!raw) return;
      const ok = await copyTextToClipboard(raw);
      showPwaToast(ok ? t('pwa.ctxSvgCopiedToast') : t('pwa.copyFailToast'));
      return;
    }
    if (kind === 'image' && src) {
      try {
        if (typeof ClipboardItem === 'function' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
          const res = await fetch(src, { credentials: 'same-origin' });
          if (res.ok) {
            let blob = await res.blob();
            if (blob.type !== 'image/png' && typeof createImageBitmap === 'function') {
              try {
                const bitmap = await createImageBitmap(blob);
                const c = document.createElement('canvas');
                c.width = bitmap.width;
                c.height = bitmap.height;
                const ctx = c.getContext('2d');
                if (ctx) {
                  ctx.drawImage(bitmap, 0, 0);
                  const pngBlob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
                  if (pngBlob) blob = pngBlob;
                }
              } catch (_) {}
            }
            await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
            showPwaToast(t('pwa.ctxImageCopiedToast'));
            return;
          }
        }
      } catch (_) {}
      const absUrl = new URL(src, window.location.href).href;
      const ok = await copyTextToClipboard(absUrl);
      showPwaToast(ok ? t('pwa.ctxImageLinkCopiedToast') : t('pwa.copyFailToast'));
    }
    return;
  }

  if (actionId === 'download') {
    if (kind === 'mermaid') {
      const raw = getActiveLightboxSvgMarkup();
      if (!raw) return;
      triggerLightboxBlobDownload(new Blob([raw], { type: 'image/svg+xml;charset=utf-8' }), 'diagram.svg');
      showPwaToast(t('pwa.ctxDownloadStartedToast'));
      return;
    }
    if (kind === 'image' && src) {
      try {
        const res = await fetch(src, { credentials: 'same-origin' });
        if (res.ok) {
          const blob = await res.blob();
          const fname = safeDecodeURIComponent(src.split('?')[0].split('#')[0].split('/').pop() || 'image.png');
          triggerLightboxBlobDownload(blob, fname);
          showPwaToast(t('pwa.ctxDownloadStartedToast'));
          return;
        }
      } catch (_) {}
      window.open(src, '_blank', 'noopener,noreferrer');
    }
    return;
  }

  if (actionId === 'share') {
    try {
      if (kind === 'mermaid') {
        const raw = getActiveLightboxSvgMarkup();
        if (!raw) return;
        const file = new File([raw], 'diagram.svg', { type: 'image/svg+xml' });
        const res = await shareViaSystem({ title: document.title, files: [file], url: window.location.href });
        if (res && res.ok) showPwaToast(t('pwa.nativeShareDoneToast'));
        return;
      }
      if (kind === 'image' && src) {
        const absUrl = new URL(src, window.location.href).href;
        let files = null;
        try {
          const resp = await fetch(src, { credentials: 'same-origin' });
          if (resp.ok) {
            const blob = await resp.blob();
            const fname = safeDecodeURIComponent(src.split('?')[0].split('/').pop() || 'image.png');
            files = [new File([blob], fname, { type: blob.type || 'image/png' })];
          }
        } catch (_) {}
        const res = await shareViaSystem({ title: alt || document.title, url: absUrl, files });
        if (res && res.ok) showPwaToast(t('pwa.nativeShareDoneToast'));
      }
    } catch (_) {}
  }
}

function renderLightboxActionBar(kind) {
  const body = document.getElementById('mermaidModalBody');
  if (!body) return;
  let bar = document.getElementById('mermaidLightboxBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'mermaidLightboxBar';
    bar.className = 'mermaid-lightbox-bar';
    bar.setAttribute('role', 'toolbar');
    const stopEvent = (e) => e.stopPropagation();
    bar.addEventListener('pointerdown', stopEvent);
    bar.addEventListener('touchstart', stopEvent, { passive: true });
    bar.addEventListener('dblclick', stopEvent);
    bar.addEventListener('wheel', stopEvent, { passive: true });
    bar.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target.closest('.mermaid-lb-btn');
      if (!btn) return;
      const action = btn.getAttribute('data-lb-action');
      if (action) handleLightboxAction(action);
    });
    body.appendChild(bar);
  }

  const t = window.t || ((k) => k);
  const isMermaid = kind === 'mermaid';
  const copyLabel = isMermaid ? t('pwa.ctxCopySvg') : t('pwa.ctxCopyImage');
  const dlLabel = isMermaid ? t('pwa.ctxDownloadSvg') : t('pwa.ctxDownloadImage');
  const showShare = canUseNativeShare();

  bar.innerHTML = `
    <button type="button" class="mermaid-lb-btn" data-lb-action="copy">
      ${icon('copy', { size: 14, strokeWidth: 2 })}
      <span>${escapeHtml(copyLabel)}</span>
    </button>
    <button type="button" class="mermaid-lb-btn" data-lb-action="download">
      ${icon('download', { size: 14, strokeWidth: 2 })}
      <span>${escapeHtml(dlLabel)}</span>
    </button>
    ${showShare ? `
    <button type="button" class="mermaid-lb-btn" data-lb-action="share">
      ${icon('send', { size: 14, strokeWidth: 2 })}
      <span>${escapeHtml(t('pwa.ctxNativeShare'))}</span>
    </button>` : ''}
  `;
}

function updateZoomLabel(scale) {
  const label = document.getElementById('mermaidZoomLabel');
  if (label && Number.isFinite(scale)) {
    label.textContent = `${Math.round(scale * 100)}%`;
  }
}

function ensurePanzoomInstance() {
  const canvas = document.getElementById('mermaidCanvas');
  const viewport = document.getElementById('mermaidViewport');
  if (!canvas || !viewport || typeof window === 'undefined' || typeof window.Panzoom !== 'function') {
    return null;
  }
  if (panzoomInstance) return panzoomInstance;

  panzoomInstance = window.Panzoom(canvas, {
    origin: '0 0',
    minScale: 0.15,
    maxScale: 6.0,
    step: 0.25,
    canvas: true,
    cursor: 'grab'
  });

  canvas.addEventListener('panzoomchange', (e) => {
    if (e && e.detail) updateZoomLabel(e.detail.scale);
  });
  canvas.addEventListener('panzoomstart', () => viewport.classList.add('grabbing'));
  canvas.addEventListener('panzoomend', () => viewport.classList.remove('grabbing'));

  return panzoomInstance;
}

function fitLightboxContent(isInitial = false) {
  const viewport = document.getElementById('mermaidViewport');
  const pz = ensurePanzoomInstance();
  if (!viewport || !pz || !contentWidth || !contentHeight) return;

  const vW = viewport.clientWidth;
  const vH = viewport.clientHeight;
  if (vW <= 0 || vH <= 0) return;

  const padding = 32;
  const bottomReserve = 64;
  const availableW = Math.max(vW - padding * 2, 100);
  const availableH = Math.max(vH - padding - bottomReserve, 100);

  let targetScale = Math.min(availableW / contentWidth, availableH / contentHeight);
  if (isInitial) {
    if (targetScale < 1.0) {
      targetScale = Math.max(targetScale, 0.15);
    } else {
      targetScale = Math.min(targetScale * 1.2, 2.0);
    }
  }
  targetScale = Math.max(0.15, Math.min(6.0, targetScale));

  // Panzoom 采用 scale(s) translate(tx, ty) 且 origin: 0 0，留出底部操作栏净空居中
  const visualCenterY = (vH - bottomReserve + padding) / 2;
  const panX = (vW - contentWidth * targetScale) / (2 * targetScale);
  const panY = (visualCenterY - (contentHeight * targetScale) / 2) / targetScale;

  pz.zoom(targetScale, { animate: !isInitial, force: true });
  pz.pan(panX, panY, { animate: !isInitial, force: true });
  updateZoomLabel(targetScale);
}

export function openMermaidLightbox(rawSvgString) {
  initMermaidLightboxEvents();
  const modal = document.getElementById('mermaidModal');
  const canvas = document.getElementById('mermaidCanvas');
  const viewport = document.getElementById('mermaidViewport');
  if (!modal || !canvas || !viewport) return;

  const seq = ++lightboxOpenSeq;
  if (lightboxFitTimer) {
    clearTimeout(lightboxFitTimer);
    lightboxFitTimer = null;
  }

  canvas.innerHTML = rawSvgString;
  const svg = canvas.querySelector('svg');
  if (!svg) return;

  activeLightboxMedia = { kind: 'mermaid' };
  renderLightboxActionBar('mermaid');
  openModal(modal);
  const runMermaidFit = () => {
    if (seq !== lightboxOpenSeq || !modal.classList.contains('open')) return;
    ensurePanzoomInstance();
    fitLightboxContent(true);
  };
  if (typeof window.Panzoom === 'function') {
    ensurePanzoomInstance();
  } else {
    ensurePanzoomLoaded().then(runMermaidFit).catch(() => {});
  }

  let vbW = 600;
  let vbH = 400;
  const vbAttr = svg.getAttribute('viewBox');
  if (vbAttr) {
    const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      vbW = parts[2];
      vbH = parts[3];
    }
  } else {
    const b = svg.getBoundingClientRect();
    vbW = b.width || 600;
    vbH = b.height || 400;
  }

  contentWidth = vbW;
  contentHeight = vbH;

  svg.style.maxWidth = 'none';
  svg.style.maxHeight = 'none';
  svg.style.minWidth = '';
  svg.style.aspectRatio = '';
  svg.style.width = `${vbW}px`;
  svg.style.height = `${vbH}px`;
  svg.setAttribute('width', String(vbW));
  svg.setAttribute('height', String(vbH));

  lightboxFitTimer = setTimeout(() => {
    lightboxFitTimer = null;
    if (seq !== lightboxOpenSeq || !modal.classList.contains('open')) return;
    fitLightboxContent(true);
  }, 60);
}

export function openImageLightbox(src, alt = '') {
  initMermaidLightboxEvents();
  if (!src) return;
  const modal = document.getElementById('mermaidModal');
  const canvas = document.getElementById('mermaidCanvas');
  const viewport = document.getElementById('mermaidViewport');
  if (!modal || !canvas || !viewport) {
    window.open(src, '_blank', 'noopener,noreferrer');
    return;
  }

  const seq = ++lightboxOpenSeq;
  if (lightboxFitTimer) {
    clearTimeout(lightboxFitTimer);
    lightboxFitTimer = null;
  }

  canvas.innerHTML = '';
  const img = document.createElement('img');
  img.src = src;
  img.alt = alt || '';
  img.draggable = false;
  img.style.display = 'block';
  img.style.maxWidth = 'none';
  img.style.maxHeight = 'none';
  img.style.userSelect = 'none';
  img.style.borderRadius = '6px';
  canvas.appendChild(img);

  const applyImageFit = () => {
    if (seq !== lightboxOpenSeq || !modal.classList.contains('open')) return;
    contentWidth = img.naturalWidth || img.width || 800;
    contentHeight = img.naturalHeight || img.height || 600;
    img.style.width = `${contentWidth}px`;
    img.style.height = `${contentHeight}px`;
    fitLightboxContent(true);
  };

  activeLightboxMedia = { kind: 'image', src, alt };
  renderLightboxActionBar('image');
  openModal(modal);
  if (typeof window.Panzoom === 'function') {
    ensurePanzoomInstance();
  } else {
    ensurePanzoomLoaded().then(() => {
      if (seq !== lightboxOpenSeq || !modal.classList.contains('open')) return;
      ensurePanzoomInstance();
      if (img.complete && img.naturalWidth > 0) applyImageFit();
    }).catch(() => {});
  }
  if (img.complete && img.naturalWidth > 0) {
    lightboxFitTimer = setTimeout(() => {
      lightboxFitTimer = null;
      applyImageFit();
    }, 60);
  } else {
    img.addEventListener('load', () => {
      if (seq !== lightboxOpenSeq || !modal.classList.contains('open')) return;
      if (lightboxFitTimer) clearTimeout(lightboxFitTimer);
      lightboxFitTimer = setTimeout(() => {
        lightboxFitTimer = null;
        applyImageFit();
      }, 30);
    }, { once: true });
  }
}

export function initMermaidLightboxEvents() {
  if (eventsInitialized) return;
  eventsInitialized = true;

  const viewport = document.getElementById('mermaidViewport');
  const zoomInBtn = document.getElementById('mermaidZoomInBtn');
  const zoomOutBtn = document.getElementById('mermaidZoomOutBtn');
  const fitBtn = document.getElementById('mermaidFitBtn');
  const zoomLabel = document.getElementById('mermaidZoomLabel');

  if (zoomInBtn) {
    zoomInBtn.addEventListener('click', () => {
      const pz = ensurePanzoomInstance();
      if (pz) pz.zoomIn({ animate: true });
    });
  }
  if (zoomOutBtn) {
    zoomOutBtn.addEventListener('click', () => {
      const pz = ensurePanzoomInstance();
      if (pz) pz.zoomOut({ animate: true });
    });
  }
  if (fitBtn) {
    fitBtn.addEventListener('click', () => fitLightboxContent(false));
  }
  if (zoomLabel) {
    const resetZoom = () => {
      const pz = ensurePanzoomInstance();
      if (pz) {
        pz.zoom(1.0, { animate: true });
        updateZoomLabel(1.0);
      }
    };
    zoomLabel.addEventListener('click', resetZoom);
    zoomLabel.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        resetZoom();
      }
    });
  }

  if (!viewport) return;

  // 鼠标滚轮以指针为焦点无级缩放
  viewport.addEventListener('wheel', (e) => {
    const pz = ensurePanzoomInstance();
    if (!pz) return;
    e.preventDefault();
    pz.zoomWithWheel(e);
  }, { passive: false });

  // 双击居中适配视野
  viewport.addEventListener('dblclick', (e) => {
    if (e.target.closest('.btn')) return;
    fitLightboxContent(false);
  });

  window.addEventListener('resize', () => {
    const modal = document.getElementById('mermaidModal');
    if (modal && modal.classList.contains('open')) {
      fitLightboxContent(false);
    }
  });
}
