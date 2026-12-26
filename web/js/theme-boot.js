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

    // 仅英文用户或英文静态书首屏按需并行预取 i18n-en.js，中文用户零额外请求
    var storedLang = localStorage.getItem('doc_lens_lang');
    var docLang = (document.documentElement.getAttribute('lang') || '').toLowerCase();
    var navLang = (navigator.language || navigator.userLanguage || '').toLowerCase();
    var needEn = storedLang === 'en-US' || (!storedLang && (docLang.indexOf('en') === 0 || navLang.indexOf('zh') !== 0));
    if (needEn && !(window.__DOCLENS_I18N_EN__ && window.__DOCLENS_I18N_EN__.share)) {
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
          s.async = true;
          s.onload = function () { resolve(true); };
          s.onerror = function () { resolve(false); };
          (document.head || document.documentElement).appendChild(s);
        });
      };
      window.__DOCLENS_I18N_EN_PROMISE__ = Promise.all([
        loadScript('/js/i18n-en.js'),
        loadScript('/js/i18n-en-extra.js')
      ]);
    }
  } catch (e) {}
})();
