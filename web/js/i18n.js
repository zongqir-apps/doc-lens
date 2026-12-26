// doc-lens: 极简纯原生国际化运行时 (Native Lightweight i18n Engine)
(function() {
  'use strict';

  const STORAGE_KEY = 'doc_lens_lang';

  const TRANSLATIONS = {
    'zh-CN': window.__DOCLENS_I18N_ZH__ || {},
    'en-US': window.__DOCLENS_I18N_EN__ || null
  };

  let enLoadPromise = null;

  function resolveAssetUrl(basePath) {
    let url = basePath;
    try {
      const meta = document.querySelector('meta[name="doclens-asset-hashes"]');
      if (meta && meta.content) {
        const map = JSON.parse(meta.content);
        if (map && map[basePath]) {
          url += '?v=' + encodeURIComponent(map[basePath]);
        }
      }
    } catch (_) {}
    return url;
  }

  function loadScriptOnce(basePath) {
    return new Promise(function(resolve) {
      const s = document.createElement('script');
      s.src = resolveAssetUrl(basePath);
      s.setAttribute('data-cfasync', 'false');
      s.async = true;
      s.onload = function() { resolve(true); };
      s.onerror = function() { resolve(false); };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  function hasCompleteEnDict() {
    const d = window.__DOCLENS_I18N_EN__;
    return !!(d && d.common && d.share && d.excerpts);
  }

  function loadEnDict() {
    if (hasCompleteEnDict()) {
      TRANSLATIONS['en-US'] = window.__DOCLENS_I18N_EN__;
      return Promise.resolve(TRANSLATIONS['en-US']);
    }
    if (TRANSLATIONS['en-US'] && TRANSLATIONS['en-US'].common && TRANSLATIONS['en-US'].share) {
      return Promise.resolve(TRANSLATIONS['en-US']);
    }
    if (enLoadPromise) {
      return enLoadPromise;
    }
    const existingPromise = window.__DOCLENS_I18N_EN_PROMISE__;
    if (existingPromise && typeof existingPromise.then === 'function') {
      enLoadPromise = existingPromise.then(function() {
        if (window.__DOCLENS_I18N_EN__) {
          TRANSLATIONS['en-US'] = window.__DOCLENS_I18N_EN__;
        }
        return TRANSLATIONS['en-US'] || {};
      }).catch(function() {
        enLoadPromise = null;
        return {};
      });
      return enLoadPromise;
    }
    enLoadPromise = Promise.all([
      loadScriptOnce('/js/i18n-en.js'),
      loadScriptOnce('/js/i18n-en-extra.js')
    ]).then(function() {
      TRANSLATIONS['en-US'] = window.__DOCLENS_I18N_EN__ || {};
      return TRANSLATIONS['en-US'];
    }).catch(function() {
      enLoadPromise = null;
      return {};
    });
    return enLoadPromise;
  }

  function detectLanguage() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && (stored === 'zh-CN' || stored === 'en-US')) {
        return stored;
      }
    } catch (_) {}
    const docLang = (document.documentElement.getAttribute('lang') || '').toLowerCase();
    if (docLang.startsWith('en')) {
      return 'en-US';
    }
    const navLang = (navigator.language || navigator.userLanguage || '').toLowerCase();
    if (navLang.startsWith('zh')) {
      return 'zh-CN';
    }
    return 'en-US';
  }

  let currentLang = detectLanguage();

  function getNestedValue(obj, keyPath) {
    if (!obj || !keyPath) return null;
    const parts = keyPath.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length; i++) {
      if (cur == null || typeof cur !== 'object') return null;
      cur = cur[parts[i]];
    }
    return cur;
  }

  function formatString(template, params) {
    if (typeof template !== 'string') return template;
    if (!params || typeof params !== 'object') return template;
    return template.replace(/\{(\w+)\}/g, function(_, k) {
      return params[k] !== undefined ? params[k] : '{' + k + '}';
    });
  }

  function applyLangState(lang, opts) {
    currentLang = lang;
    if (opts.persist !== false) {
      try {
        localStorage.setItem(STORAGE_KEY, lang);
      } catch (_) {}
    }
    document.documentElement.lang = lang;
    i18n.apply(document);
    if (!opts.silent) {
      window.dispatchEvent(new CustomEvent('i18n-changed', { detail: { lang: lang } }));
    }
  }

  const i18n = {
    ready: Promise.resolve(),

    getLang: function() {
      return currentLang;
    },

    setLang: function(lang, options) {
      if (lang !== 'zh-CN' && lang !== 'en-US') {
        lang = 'zh-CN';
      }
      const opts = (options && typeof options === 'object') ? options : {};
      if (lang === 'en-US' && !TRANSLATIONS['en-US'] && !window.__DOCLENS_I18N_EN__) {
        return loadEnDict().then(function() {
          applyLangState(lang, opts);
        });
      }
      if (lang === 'en-US' && window.__DOCLENS_I18N_EN__) {
        TRANSLATIONS['en-US'] = window.__DOCLENS_I18N_EN__;
      }
      applyLangState(lang, opts);
      return Promise.resolve();
    },

    t: function(key, params) {
      let val = TRANSLATIONS[currentLang] ? getNestedValue(TRANSLATIONS[currentLang], key) : null;
      if (val == null) {
        val = getNestedValue(TRANSLATIONS['zh-CN'], key);
      }
      if (val == null) {
        return key;
      }
      if (typeof val === 'function') {
        return val(params);
      }
      return formatString(val, params);
    },

    apply: function(root) {
      if (!root) root = document;

      root.querySelectorAll('[data-i18n]').forEach(function(el) {
        const key = el.getAttribute('data-i18n');
        if (key) {
          el.textContent = i18n.t(key);
        }
      });

      root.querySelectorAll('[data-i18n-html]').forEach(function(el) {
        const key = el.getAttribute('data-i18n-html');
        if (key) {
          el.innerHTML = i18n.t(key);
        }
      });

      root.querySelectorAll('[data-i18n-placeholder]').forEach(function(el) {
        const key = el.getAttribute('data-i18n-placeholder');
        if (key) {
          el.placeholder = i18n.t(key);
        }
      });

      root.querySelectorAll('[data-i18n-title]').forEach(function(el) {
        const key = el.getAttribute('data-i18n-title');
        if (key) {
          el.title = i18n.t(key);
        }
      });

      root.querySelectorAll('[data-i18n-aria]').forEach(function(el) {
        const key = el.getAttribute('data-i18n-aria');
        if (key) {
          el.setAttribute('aria-label', i18n.t(key));
        }
      });

      root.querySelectorAll('.lang-opt-btn').forEach(function(btn) {
        const bLang = btn.getAttribute('data-lang');
        if (bLang === currentLang) {
          btn.classList.add('active');
        } else {
          btn.classList.remove('active');
        }
      });
    }
  };

  window.i18n = i18n;
  window.t = function(key, params) {
    return i18n.t(key, params);
  };

  document.documentElement.lang = currentLang;

  if (currentLang === 'en-US' && !TRANSLATIONS['en-US']) {
    i18n.ready = loadEnDict().then(function() {
      i18n.apply(document);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      i18n.apply(document);
    });
  } else {
    i18n.apply(document);
  }
})();
