/* DocLens Service Worker — 防脏缓存 App Shell + 离线阅读/稍后听音文缓存 + Range 206 播放 */
const APP_VERSION = '__DOCLENS_VERSION__';
const SHELL_CACHE = 'doclens-shell-' + APP_VERSION;
const STATIC_CACHE = 'doclens-static-v1';
const OFFLINE_DATA_CACHE = 'doclens-private-offline-v1';

const _cachePromises = Object.create(null);
function openCacheCached(name) {
  if (!_cachePromises[name]) {
    _cachePromises[name] = caches.open(name).catch((err) => {
      delete _cachePromises[name];
      throw err;
    });
  }
  return _cachePromises[name];
}
const getShellCache = () => openCacheCached(SHELL_CACHE);
const getStaticCache = () => openCacheCached(STATIC_CACHE);
const getOfflineCache = () => openCacheCached(OFFLINE_DATA_CACHE);

const MAX_OFFLINE_JSON_ENTRIES = 250;
const MAX_OFFLINE_AUDIO_ENTRIES = 30;
const MAX_OFFLINE_ASSET_ENTRIES = 160;
const MAX_SINGLE_OFFLINE_ASSET_BYTES = 5 * 1024 * 1024;
const OFFLINE_RAW_IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.bmp', '.ico'];

const PRECACHE_SHELL = /*__DOCLENS_PRECACHE_SHELL__*/;

const NEVER_CACHE_PREFIXES = [
  '/api/version',
  '/static-data/version.json',
  '/api/auth/',
  '/api/shares',
  '/api/share/',
  '/api/search',
  '/api/audio/generate',
  '/api/listen-progress',
  '/api/user-state',
  '/api/metrics',
  '/healthz',
  '/readyz'
];

const OFFLINE_API_PREFIXES = [
  '/api/content',
  '/api/tree',
  '/api/repos',
  '/api/recent',
  '/api/listen-queue',
  '/static-data/manifest.json'
];

function isImmutableStaticPath(pathname) {
  return (
    pathname.startsWith('/fonts/') ||
    (pathname.startsWith('/icons/') && pathname !== '/icons/icon-192.png') ||
    pathname.startsWith('/favicon.') ||
    pathname.includes('mermaid.min.js') ||
    pathname.includes('markmap.min.js') ||
    pathname.includes('katex.min.')
  );
}

function isCoreAppAsset(pathname) {
  return (
    (pathname.startsWith('/css/') && !pathname.includes('katex.min.')) ||
    pathname === '/js/app.js' ||
    pathname === '/js/i18n.js' ||
    pathname === '/js/i18n-zh.js' ||
    pathname === '/js/i18n-zh-extra.js' ||
    pathname === '/js/i18n-en.js' ||
    pathname === '/js/i18n-en-extra.js' ||
    pathname === '/js/lucide.min.js' ||
    pathname === '/js/theme-boot.js' ||
    pathname.startsWith('/js/modules/') ||
    pathname.includes('markdown-it') ||
    pathname.includes('purify.min.js') ||
    pathname.includes('panzoom.min.js') ||
    pathname.includes('prism.min.') ||
    pathname === '/icons/icon-192.png' ||
    pathname === '/manifest.webmanifest'
  );
}

function isNeverCachePath(pathname) {
  return NEVER_CACHE_PREFIXES.some((p) => pathname.startsWith(p));
}

function isOfflineApiPath(pathname) {
  return OFFLINE_API_PREFIXES.some((p) => pathname === p) ||
    (pathname.startsWith('/static-data/') && pathname !== '/static-data/version.json');
}

function isAudioStreamPath(pathname) {
  return pathname === '/api/audio.mp3' || pathname === '/api/audio';
}

function isOfflineRawAssetPath(pathname) {
  if (!pathname || !pathname.startsWith('/raw/')) return false;
  const lower = pathname.toLowerCase();
  return OFFLINE_RAW_IMAGE_EXTS.some((ext) => lower.endsWith(ext));
}

function isWithinOfflineAssetSizeLimit(resp) {
  if (!resp || !resp.headers) return false;
  const rawLen = resp.headers.get('Content-Length');
  if (!rawLen) return true;
  const n = parseInt(rawLen, 10);
  return Number.isNaN(n) || n <= MAX_SINGLE_OFFLINE_ASSET_BYTES;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await getShellCache();
      let prevCaches = [];
      try {
        const allKeys = await caches.keys();
        const prevNames = allKeys.filter((k) => k.startsWith('doclens-shell-') && k !== SHELL_CACHE);
        prevCaches = (await Promise.all(prevNames.map((k) => caches.open(k).catch(() => null)))).filter(Boolean);
      } catch (_) {}

      const toFetch = [];
      for (const url of PRECACHE_SHELL) {
        const hasVersion = url.includes('?v=');
        let carried = null;
        if (hasVersion && prevCaches.length > 0) {
          for (const pc of prevCaches) {
            try {
              carried = await pc.match(url);
              if (carried) break;
            } catch (_) {}
          }
        }
        if (carried) {
          await cache.put(url, carried.clone()).catch(() => {});
        } else {
          toFetch.push(url);
        }
      }

      // 限流并发拉取增量新增文件（每批 6 条），避免移动网络下 SW 更新挤爆带宽拖慢首屏 API
      const CONCURRENCY = 6;
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < toFetch.length) {
          const url = toFetch[cursor++];
          try {
            const cacheMode = url.includes('?v=') ? 'default' : 'reload';
            await cache.add(new Request(url, { cache: cacheMode, credentials: 'same-origin' }));
          } catch (_) {}
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, toFetch.length) }, () => runWorker())
      );
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      let deletedOldShell = false;
      await Promise.all(
        keys.map((key) => {
          if (key.startsWith('doclens-shell-') && key !== SHELL_CACHE) {
            deletedOldShell = true;
            return caches.delete(key);
          }
          return Promise.resolve();
        })
      );
      if (deletedOldShell) {
        try {
          const staticCache = await caches.open(STATIC_CACHE);
          const staticKeys = await staticCache.keys();
          await Promise.all(
            staticKeys.map((req) => {
              const u = new URL(req.url);
              if (u.searchParams.has('v') || u.pathname.startsWith('/icons/') || u.pathname.startsWith('/favicon.')) {
                return staticCache.delete(req);
              }
              return Promise.resolve();
            })
          );
        } catch (_) {}
      }
      await self.clients.claim();
    })()
  );
});

async function pruneOfflineCache(cache) {
  const keys = await cache.keys();
  const jsonKeys = [];
  const audioKeys = [];
  const assetKeys = [];
  for (const req of keys) {
    const u = new URL(req.url);
    if (isAudioStreamPath(u.pathname)) {
      audioKeys.push(req);
    } else if (isOfflineRawAssetPath(u.pathname)) {
      assetKeys.push(req);
    } else {
      jsonKeys.push(req);
    }
  }
  if (jsonKeys.length > MAX_OFFLINE_JSON_ENTRIES) {
    const overflow = jsonKeys.slice(0, jsonKeys.length - MAX_OFFLINE_JSON_ENTRIES);
    await Promise.all(overflow.map((k) => cache.delete(k)));
  }
  if (audioKeys.length > MAX_OFFLINE_AUDIO_ENTRIES) {
    const overflow = audioKeys.slice(0, audioKeys.length - MAX_OFFLINE_AUDIO_ENTRIES);
    await Promise.all(overflow.map((k) => cache.delete(k)));
  }
  if (assetKeys.length > MAX_OFFLINE_ASSET_ENTRIES) {
    const overflow = assetKeys.slice(0, assetKeys.length - MAX_OFFLINE_ASSET_ENTRIES);
    await Promise.all(overflow.map((k) => cache.delete(k)));
  }
}

async function buildRangeResponse(cachedResponse, rangeHeader) {
  const blob = await cachedResponse.blob();
  const total = blob.size;
  const contentType = cachedResponse.headers.get('Content-Type') || 'audio/mpeg';
  const match = /^bytes=(\d*)-(\d*)$/i.exec((rangeHeader || '').trim());
  if (!match) {
    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes',
        'X-DocLens-Offline-Cache': '1'
      }
    });
  }

  let start;
  let end;
  if (match[1] === '' && match[2] === '') {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': 'bytes */' + total }
    });
  } else if (match[1] === '') {
    const suffixLen = parseInt(match[2], 10);
    if (Number.isNaN(suffixLen) || suffixLen <= 0) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': 'bytes */' + total }
      });
    }
    start = Math.max(0, total - suffixLen);
    end = total - 1;
  } else {
    start = parseInt(match[1], 10);
    end = match[2] === '' ? total - 1 : parseInt(match[2], 10);
  }
  if (Number.isNaN(start) || start < 0) start = 0;
  if (Number.isNaN(end) || end >= total) end = total - 1;
  if (total === 0 || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': 'bytes */' + total }
    });
  }

  const chunk = blob.slice(start, end + 1, contentType);
  return new Response(chunk, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': contentType,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(chunk.size),
      'Accept-Ranges': 'bytes',
      'X-DocLens-Offline-Cache': '1'
    }
  });
}

function isCacheableSameOriginResponse(resp, expectedContentTypePart = '') {
  if (!resp || !resp.ok || resp.status !== 200 || resp.redirected) return false;
  if (resp.type && resp.type !== 'basic' && resp.type !== 'default') return false;
  if (resp.url) {
    try {
      if (new URL(resp.url).origin !== self.location.origin) return false;
    } catch (_) {
      return false;
    }
  }
  if (expectedContentTypePart) {
    const ct = (resp.headers.get('Content-Type') || '').toLowerCase();
    if (!ct.includes(expectedContentTypePart)) return false;
  }
  return true;
}

async function handleNavigation(request) {
  const url = new URL(request.url);
  const bypassShellCache =
    url.pathname.startsWith('/s/') ||
    url.pathname.startsWith('/share/') ||
    url.searchParams.has('__reauth');

  if (!bypassShellCache) {
    try {
      const cache = await getShellCache();
      const cachedShell = await cache.match('/');
      if (cachedShell) return cachedShell;
    } catch (_) {}
  }

  try {
    const networkResp = await fetch(request);
    if (
      !bypassShellCache &&
      isCacheableSameOriginResponse(networkResp, 'text/html')
    ) {
      getShellCache().then((cache) => cache.put('/', networkResp.clone())).catch(() => {});
    }
    return networkResp;
  } catch (_) {
    try {
      const cache = await getShellCache();
      const cachedShell = await cache.match('/');
      if (cachedShell) return cachedShell;
    } catch (_) {}
    return new Response('当前处于离线状态且暂无可用缓存，请恢复网络后重试。', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

async function handleCoreAsset(request) {
  const url = new URL(request.url);
  const cache = await getShellCache();
  // 带精确内容哈希 ?v= 的模块化 JS/CSS 安全走 Cache-First（新版本始终产生新哈希与新 SHELL_CACHE）
  if (url.searchParams.has('v')) {
    const exactCached = await cache.match(request);
    if (exactCached) return exactCached;
    try {
      const staticCache = await getStaticCache();
      const staticCached = await staticCache.match(request);
      if (staticCached) return staticCached;
    } catch (_) {}
  }
  try {
    const networkResp = await fetch(request);
    const expectType = url.pathname.endsWith('.webmanifest') ? 'json' : '';
    if (isCacheableSameOriginResponse(networkResp, expectType)) {
      cache.put(request, networkResp.clone()).catch(() => {});
      if (!url.searchParams.has('v')) {
        cache.put(url.pathname, networkResp.clone()).catch(() => {});
      }
    }
    return networkResp;
  } catch (_) {
    const cached = (await cache.match(request)) || (await cache.match(url.pathname));
    if (cached) return cached;
    try {
      const staticCache = await getStaticCache();
      const staticFallback = (await staticCache.match(request)) || (await staticCache.match(url.pathname));
      if (staticFallback) return staticFallback;
    } catch (_) {}
    return new Response('Offline asset unavailable', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

async function handleImmutableStatic(request) {
  const url = new URL(request.url);
  const cache = await getStaticCache();
  // 字体文件按路径天然不可变；懒加载 JS/CSS 仅在携带 ?v= 内容哈希时走 Cache-First，升级后自动切换新缓存键
  if (url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/icons/') || url.searchParams.has('v')) {
    const cached = await cache.match(request);
    if (cached) return cached;
    const networkResp = await fetch(request);
    if (isCacheableSameOriginResponse(networkResp)) {
      cache.put(request, networkResp.clone()).catch(() => {});
    }
    return networkResp;
  }
  try {
    const networkResp = await fetch(request);
    if (isCacheableSameOriginResponse(networkResp)) {
      cache.put(request, networkResp.clone()).catch(() => {});
    }
    return networkResp;
  } catch (_) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error('Static asset offline miss');
  }
}

async function handleOfflineApi(request) {
  const url = new URL(request.url);
  const cache = await getOfflineCache();
  const expectType = (url.pathname.startsWith('/api/') || url.pathname.startsWith('/static-data/')) ? 'application/json' : '';
  try {
    const networkResp = await fetch(request);
    if (networkResp.status === 401) {
      delete _cachePromises[OFFLINE_DATA_CACHE];
      caches.delete(OFFLINE_DATA_CACHE).catch(() => {});
      return networkResp;
    }
    if (isCacheableSameOriginResponse(networkResp, expectType)) {
      cache.put(request, networkResp.clone()).then(() => pruneOfflineCache(cache)).catch(() => {});
    }
    return networkResp;
  } catch (_) {
    const cached = await cache.match(request, { ignoreVary: true });
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set('X-DocLens-Offline-Cache', '1');
      return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers
      });
    }
    return new Response(JSON.stringify({ error: '当前离线且该文档未缓存' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}

async function handleOfflineRawAsset(request) {
  const cache = await getOfflineCache();
  try {
    const networkResp = await fetch(request);
    if (networkResp.status === 401) {
      delete _cachePromises[OFFLINE_DATA_CACHE];
      caches.delete(OFFLINE_DATA_CACHE).catch(() => {});
      return networkResp;
    }
    if (isCacheableSameOriginResponse(networkResp, 'image/') && isWithinOfflineAssetSizeLimit(networkResp)) {
      cache.put(request, networkResp.clone()).then(() => pruneOfflineCache(cache)).catch(() => {});
    }
    return networkResp;
  } catch (_) {
    const cached = await cache.match(request, { ignoreVary: true });
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set('X-DocLens-Offline-Cache', '1');
      return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers
      });
    }
    return new Response('Offline image unavailable', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

async function handleAudioRequest(request) {
  const url = new URL(request.url);
  const cacheKey = url.origin + url.pathname + url.search;
  const rangeHeader = request.headers.get('range');
  const cache = await getOfflineCache();
  const cached = await cache.match(cacheKey, { ignoreVary: true });
  if (cached) {
    if (rangeHeader) {
      return buildRangeResponse(cached, rangeHeader);
    }
    return cached;
  }
  return fetch(request);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname === '/sw.js' || isNeverCachePath(url.pathname)) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (isCoreAppAsset(url.pathname)) {
    event.respondWith(handleCoreAsset(request));
    return;
  }

  if (isImmutableStaticPath(url.pathname)) {
    event.respondWith(handleImmutableStatic(request));
    return;
  }

  if (isAudioStreamPath(url.pathname)) {
    if (url.searchParams.get('check') === 'true') return;
    event.respondWith(handleAudioRequest(request));
    return;
  }

  if (isOfflineRawAssetPath(url.pathname)) {
    event.respondWith(handleOfflineRawAsset(request));
    return;
  }

  if (isOfflineApiPath(url.pathname)) {
    event.respondWith(handleOfflineApi(request));
    return;
  }
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  const reply = (payload) => {
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage(payload);
    }
  };

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    reply({ ok: true });
    return;
  }

  if (data.type === 'GET_VERSION') {
    reply({ version: APP_VERSION });
    return;
  }

  if (data.type === 'CLEAR_PRIVATE_CACHE' || data.type === 'CLEAR_OFFLINE_CACHE') {
    delete _cachePromises[OFFLINE_DATA_CACHE];
    event.waitUntil(
      caches.delete(OFFLINE_DATA_CACHE).then(() => reply({ ok: true }))
    );
    return;
  }

  if (data.type === 'LIST_OFFLINE_CACHE') {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(OFFLINE_DATA_CACHE);
        const keys = await cache.keys();
        const docs = [];
        const audios = [];
        let assetCount = 0;
        let assetBytes = 0;
        for (const req of keys) {
          const u = new URL(req.url);
          if (u.pathname === '/api/content' || u.pathname.startsWith('/static-data/docs/')) {
            let p = u.searchParams.get('path') || '';
            const res = await cache.match(req, { ignoreVary: true });
            let title = p.split('/').pop() || u.pathname.split('/').pop() || p;
            let repoName = '';
            let size = 0;
            if (res) {
              try {
                const cloned = res.clone();
                const obj = await cloned.json();
                if (obj) {
                  if (!p && obj.path) p = obj.path;
                  repoName = obj.repo_name || '';
                  size = obj.size || 0;
                  if (obj.rel_path) title = obj.rel_path.split('/').pop();
                }
              } catch (_) {}
            }
            docs.push({ url: u.pathname + u.search, path: p, title, repoName, size });
          } else if (isAudioStreamPath(u.pathname)) {
            const pathParam = u.searchParams.get('path') || '';
            const voiceParam = u.searchParams.get('voice') || '';
            const repoParam = u.searchParams.get('repo') || '';
            const res = await cache.match(req, { ignoreVary: true });
            let size = 0;
            if (res) {
              const cl = res.headers.get('content-length');
              if (cl) size = parseInt(cl, 10) || 0;
            }
            audios.push({
              url: u.pathname + u.search,
              repo: repoParam,
              path: pathParam,
              voice: voiceParam,
              title: pathParam.split('/').pop() || pathParam,
              size
            });
          } else if (isOfflineRawAssetPath(u.pathname)) {
            assetCount++;
            const res = await cache.match(req, { ignoreVary: true });
            if (res) {
              const cl = res.headers.get('content-length');
              if (cl) assetBytes += parseInt(cl, 10) || 0;
            }
          }
        }
        reply({ docs, audios, assetCount, assetBytes });
      })()
    );
    return;
  }

  if (data.type === 'DELETE_OFFLINE_URL' && data.url) {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(OFFLINE_DATA_CACHE);
        const abs = new URL(data.url, self.location.origin).href;
        const ok = await cache.delete(abs, { ignoreVary: true });
        reply({ ok });
      })()
    );
    return;
  }

  if (data.type === 'QUERY_OFFLINE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(OFFLINE_DATA_CACHE);
        const cachedUrls = [];
        for (const rawUrl of data.urls) {
          try {
            const u = new URL(rawUrl, self.location.origin);
            if (u.origin !== self.location.origin) continue;
            const hit = await cache.match(u.href, { ignoreVary: true });
            if (hit) cachedUrls.push(rawUrl);
          } catch (_) {}
        }
        reply({ cachedUrls });
      })()
    );
    return;
  }

  if (data.type === 'CACHE_OFFLINE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(OFFLINE_DATA_CACHE);
        let cachedCount = 0;
        let failedCount = 0;
        const cachedUrls = [];
        for (const rawUrl of data.urls) {
          try {
            const u = new URL(rawUrl, self.location.origin);
            if (u.origin !== self.location.origin || isNeverCachePath(u.pathname)) {
              failedCount++;
              continue;
            }
            const abs = u.href;
            const existing = await cache.match(abs, { ignoreVary: true });
            if (existing) {
              cachedCount++;
              cachedUrls.push(rawUrl);
              continue;
            }
            let expectType = '';
            const isRawAsset = isOfflineRawAssetPath(u.pathname);
            if (isAudioStreamPath(u.pathname)) {
              expectType = 'audio/';
            } else if (isRawAsset) {
              expectType = 'image/';
            } else if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/static-data/')) {
              expectType = 'application/json';
            }
            const resp = await fetch(new Request(abs, { credentials: 'same-origin' }));
            if (isCacheableSameOriginResponse(resp, expectType) && (!isRawAsset || isWithinOfflineAssetSizeLimit(resp))) {
              await cache.put(abs, resp.clone());
              cachedCount++;
              cachedUrls.push(rawUrl);
            } else {
              failedCount++;
            }
          } catch (_) {
            failedCount++;
          }
        }
        await pruneOfflineCache(cache);
        reply({ cached: cachedCount, failed: failedCount, cachedUrls });
      })()
    );
  }
});
