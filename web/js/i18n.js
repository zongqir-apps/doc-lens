// doc-lens: 极简纯原生国际化运行时 (Native Lightweight i18n Engine)
(function() {
  'use strict';

  const STORAGE_KEY = 'doc_lens_lang';

  const TRANSLATIONS = {
    'zh-CN': window.__DOCLENS_I18N_ZH__ || {},
    'en-US': window.__DOCLENS_I18N_EN__ || {}
  };

  function detectLanguage() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && (stored === 'zh-CN' || stored === 'en-US')) {
        return stored;
      }
    } catch (_) {}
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

  const i18n = {
    getLang: function() {
      return currentLang;
    },

    setLang: function(lang, options) {
      if (lang !== 'zh-CN' && lang !== 'en-US') {
        lang = 'zh-CN';
      }
      const opts = (options && typeof options === 'object') ? options : {};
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
    },

    t: function(key, params) {
      let val = getNestedValue(TRANSLATIONS[currentLang], key);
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      i18n.apply(document);
    });
  } else {
    i18n.apply(document);
  }
})();
