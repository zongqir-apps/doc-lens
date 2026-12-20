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
  } catch (e) {}
})();
