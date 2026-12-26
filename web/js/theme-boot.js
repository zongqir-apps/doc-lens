(function () {
  try {
    var mode = localStorage.getItem('doc_lens_theme_mode') || localStorage.getItem('doc_lens_theme') || 'system';
    var resolved = mode === 'dark' || mode === 'light'
      ? mode
      : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-theme-mode', mode);
    var m = document.getElementById('metaThemeColor');
    if (m) m.setAttribute('content', resolved === 'dark' ? '#121316' : '#f2f3f5');
    var w = localStorage.getItem('doc_lens_reading_width') || 'standard';
    document.documentElement.setAttribute('data-reading-width', (w === 'narrow' || w === 'wide') ? w : 'standard');

    var hashMeta = document.querySelector('meta[name="doclens-asset-hashes"]');
    var hashMap = null;
    if (hashMeta && hashMeta.content) {
      try { hashMap = JSON.parse(hashMeta.content); } catch (_) {}
    }
    var loadScript = function (basePath) {
      var url = basePath;
      if (hashMap && hashMap[basePath]) {
        url += '?v=' + encodeURIComponent(hashMap[basePath]);
      }
      return new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = url;
        s.setAttribute('data-cfasync', 'false');
        s.setAttribute('data-doclens-vendor', basePath);
        s.async = true;
        s.onload = function () { s.dataset.loaded = '1'; resolve(true); };
        s.onerror = function () { resolve(false); };
        (document.head || document.documentElement).appendChild(s);
      });
    };

    // 1. 仅英文用户或英文静态书首屏按需并行预取 i18n-en*.js，中文用户零额外请求
    var storedLang = localStorage.getItem('doc_lens_lang');
    var docLang = (document.documentElement.getAttribute('lang') || '').toLowerCase();
    var navLang = (navigator.language || navigator.userLanguage || '').toLowerCase();
    var needEn = storedLang === 'en-US' || (!storedLang && (docLang.indexOf('en') === 0 || navLang.indexOf('zh') !== 0));
    if (needEn && !(window.__DOCLENS_I18N_EN__ && window.__DOCLENS_I18N_EN__.share)) {
      window.__DOCLENS_I18N_EN_PROMISE__ = Promise.all([
        loadScript('/js/i18n-en.js'),
        loadScript('/js/i18n-en-extra.js')
      ]);
    }

    // 2. <head> 阶段并行早飞网络与按需引擎：与 JS/CSS 下载解析完全重叠，消除手机端串行 RTT 等待
    var pathname = (window.location && window.location.pathname) || '/';
    var isShare = /^\/(s|share)\/[a-zA-Z0-9_-]+\/?$/.test(pathname);
    var modeMeta = document.querySelector('meta[name="doclens-mode"]');
    var isStatic = !!(modeMeta && modeMeta.getAttribute('content') === 'static');
    var cleanSegs = pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    var isLikelyArticle = isShare || cleanSegs.length >= 2;

    if (isLikelyArticle) {
      window.__DOCLENS_MD_DEPS_PROMISE__ = Promise.all([
        loadScript('/js/markdown-it.min.js'),
        loadScript('/js/markdown-it-task-lists.min.js'),
        loadScript('/js/purify.min.js')
      ]);
    }

    if (!isShare && !isStatic && typeof fetch === 'function' && navigator.onLine !== false) {
      var isHome = !pathname || pathname === '/';
      var bootUrl = '/api/auth/me?bootstrap=1' + (isHome ? '&recent=1' : '');
      var authP = fetch(bootUrl, { credentials: 'same-origin', redirect: 'manual' });
      authP.catch(function () {});
      window.__DOCLENS_AUTH_BOOT__ = {
        url: bootUrl,
        promise: authP
      };

      if (cleanSegs.length >= 2) {
        var decodedPath = pathname;
        try { decodedPath = decodeURIComponent(pathname); } catch (_) {}
        decodedPath = decodedPath.replace(/\/+$/, '') || '/';
        var contentUrl = '/api/content?path=' + encodeURIComponent(decodedPath);
        var contentP = fetch(contentUrl, { credentials: 'same-origin' });
        contentP.catch(function () {});
        window.__DOCLENS_CONTENT_BOOT__ = {
          path: decodedPath,
          promise: contentP
        };
      }
    }
  } catch (e) {}
})();
