(function () {
  try {
    var t = localStorage.getItem('doc_lens_theme') ||
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', t);
    var m = document.getElementById('metaThemeColor');
    if (m) m.setAttribute('content', t === 'dark' ? '#141519' : '#ffffff');
  } catch (e) {}
})();
