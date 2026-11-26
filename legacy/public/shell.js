/* Shell behaviour: platform tabs on the scraper page and the sidebar's server-status chip. */
(function () {
  var TAB_KEY = 'scraper.platformTab';

  function setupTabs() {
    var tabs = document.querySelector('.ptabs');
    if (!tabs) return;
    var buttons = Array.prototype.slice.call(tabs.querySelectorAll('[data-tab]'));
    var panels = Array.prototype.slice.call(document.querySelectorAll('[data-panel]'));

    function show(name) {
      buttons.forEach(function (b) {
        var on = b.dataset.tab === name;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      panels.forEach(function (p) { p.hidden = p.dataset.panel !== name; });
      try { localStorage.setItem(TAB_KEY, name); } catch (e) { /* private mode: the choice just isn't remembered */ }
    }

    buttons.forEach(function (b, i) {
      b.addEventListener('click', function () { show(b.dataset.tab); });
      b.addEventListener('keydown', function (e) {
        var next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : null;
        if (next === null) return;
        e.preventDefault();
        var target = buttons[(next + buttons.length) % buttons.length];
        show(target.dataset.tab);
        target.focus();
      });
    });

    var saved = null;
    try { saved = localStorage.getItem(TAB_KEY); } catch (e) { saved = null; }
    show(saved && buttons.some(function (b) { return b.dataset.tab === saved; }) ? saved : 'shopify');
  }

  function setupStatus() {
    var box = document.getElementById('server-status');
    var text = document.getElementById('server-status-text');
    if (!box || !text) return;

    function check() {
      fetch('/api/jobs', { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('bad status'); return r.json(); })
        .then(function (data) {
          var n = (data.jobs || []).length;
          box.dataset.state = 'ok';
          text.textContent = 'Online · ' + n + ' saved run' + (n === 1 ? '' : 's');
        })
        .catch(function () {
          box.dataset.state = 'down';
          text.textContent = 'Server not reachable';
        });
    }
    check();
    setInterval(function () { if (!document.hidden) check(); }, 30000);
  }

  function init() { setupTabs(); setupStatus(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
