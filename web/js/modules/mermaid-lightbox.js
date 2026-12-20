import { openModal } from './preferences.js';

// ==========================================================================
// 全屏架构图 / 图片高清视窗（基于 @panzoom/panzoom 4.6 统一 Pointer Events 缩放与拖拽）
// ==========================================================================
let panzoomInstance = null;
let contentWidth = 0;
let contentHeight = 0;
let eventsInitialized = false;
let lightboxOpenSeq = 0;
let lightboxFitTimer = null;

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

  const padding = 36;
  const availableW = Math.max(vW - padding * 2, 100);
  const availableH = Math.max(vH - padding * 2, 100);

  let targetScale = Math.min(availableW / contentWidth, availableH / contentHeight);
  if (isInitial) {
    if (targetScale < 1.0) {
      targetScale = Math.max(targetScale, 0.15);
    } else {
      targetScale = Math.min(targetScale * 1.2, 2.0);
    }
  }
  targetScale = Math.max(0.15, Math.min(6.0, targetScale));

  // Panzoom 采用 scale(s) translate(tx, ty) 且 origin: 0 0，故平移坐标需除以目标缩放倍率
  const panX = (vW - contentWidth * targetScale) / (2 * targetScale);
  const panY = (vH - contentHeight * targetScale) / (2 * targetScale);

  pz.zoom(targetScale, { animate: !isInitial, force: true });
  pz.pan(panX, panY, { animate: !isInitial, force: true });
  updateZoomLabel(targetScale);
}

export function openMermaidLightbox(rawSvgString) {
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

  openModal(modal);
  ensurePanzoomInstance();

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

  openModal(modal);
  ensurePanzoomInstance();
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
