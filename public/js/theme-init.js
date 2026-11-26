/* Loaded synchronously in <head>: applies saved Appearance settings before first paint (no flash of wrong theme/density). */
(function () {
  var KEY = 'ui.settings.v1';
  var DEFAULTS = { theme: 'system', motion: 'auto', density: 'comfortable', layout: 'bento', itemsPerLoad: 100 };

  function read() {
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { saved = {}; }
    var s = {};
    for (var k in DEFAULTS) s[k] = saved[k] !== undefined ? saved[k] : DEFAULTS[k];
    return s;
  }

  function apply(s) {
    var root = document.documentElement;
    var dark = s.theme === 'dark' || (s.theme === 'system' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.motion = s.motion === 'auto' ? (reduced ? 'off' : 'full') : s.motion;
    root.dataset.density = s.density;
    root.dataset.layout = s.layout;
  }

  // Sidebar fold state is applied before first paint too, so the layout never jumps on load.
  try { if (localStorage.getItem('ui.side') === 'collapsed') document.documentElement.dataset.side = 'collapsed'; } catch (e) { }

  window.UIBoot = { KEY: KEY, DEFAULTS: DEFAULTS, read: read, apply: apply };
  apply(read());
})();
