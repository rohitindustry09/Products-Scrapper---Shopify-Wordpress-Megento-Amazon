/* Appearance panel + motion helper. Content never depends on this file: if it fails, every page still shows everything. */
(function () {
  'use strict';
  var boot = window.UIBoot;
  if (!boot) return;

  var root = document.documentElement;
  var settings = boot.read();
  var listeners = [];

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var css = function (name) { return getComputedStyle(root).getPropertyValue(name).trim(); };
  var num = function (name) { return parseFloat(css(name)) || 0; };
  var scale = function () { return num('--motion'); };
  var D = function (name) { return num('--d-' + name) * scale(); };
  var ease = function (name) { return css('--ease-' + name); };
  var finePointer = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)');

  function animate(el, frames, opts) {
    if (!el || !el.animate || scale() === 0) return null;
    try { return el.animate(frames, opts); } catch (e) { return null; }
  }
  function save() {
    try { localStorage.setItem(boot.KEY, JSON.stringify(settings)); } catch (e) { }
  }
  function change(key, value) {
    var prevTheme = root.dataset.theme;
    settings[key] = value;
    save();
    root.classList.add('theme-fading');
    boot.apply(settings);
    setTimeout(function () { root.classList.remove('theme-fading'); }, D('slow') + 50);
    if (key === 'theme' && root.dataset.theme !== prevTheme) {
      animate($('#appearance-btn .nav__icon'), [{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: D('slow') * 0.8, easing: ease('out') });
    }
    listeners.forEach(function (fn) { fn(key, settings); });
  }
  var OPTIONS = [
    { key: 'theme', label: 'Theme', values: [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] },
    { key: 'motion', label: 'Motion', values: [['full', 'Full'], ['reduced', 'Reduced'], ['off', 'Off']] },
    { key: 'density', label: 'Density', values: [['comfortable', 'Comfortable'], ['compact', 'Compact']] },
    { key: 'layout', label: 'Layout', values: [['bento', 'Bento'], ['list', 'List']] },
    { key: 'itemsPerLoad', label: 'Items per load', values: [[50, '50'], [100, '100'], [200, '200']] },
  ];
  var panel, trigger;

  function effective(key) {
    if (key === 'motion') return root.dataset.motion;
    return settings[key];
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.className = 'popover';
    panel.id = 'appearance-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Appearance');
    panel.hidden = true;
    var html = '<h2>Appearance</h2>';
    OPTIONS.forEach(function (o) {
      html += '<fieldset class="setting"><legend>' + o.label + '</legend><div class="seg">';
      o.values.forEach(function (v) {
        html += '<label><input type="radio" name="ui-' + o.key + '" value="' + v[0] + '"><span>' + v[1] + '</span></label>';
      });
      html += '</div></fieldset>';
    });
    html += '<div class="popover__foot"><small>Saved on this device only</small><button type="button" class="btn btn--ghost btn--small" data-reset>Reset to defaults</button></div>';
    panel.innerHTML = html;
    document.body.appendChild(panel);

    panel.addEventListener('change', function (e) {
      var input = e.target;
      if (!input.name || input.name.indexOf('ui-') !== 0) return;
      var key = input.name.slice(3);
      change(key, key === 'itemsPerLoad' ? Number(input.value) : input.value);
    });
    $('[data-reset]', panel).addEventListener('click', function () {
      settings = JSON.parse(JSON.stringify(boot.DEFAULTS));
      try { localStorage.removeItem(boot.KEY); } catch (e) { }
      root.classList.add('theme-fading');
      boot.apply(settings);
      setTimeout(function () { root.classList.remove('theme-fading'); }, D('slow') + 50);
      syncRadios();
      listeners.forEach(function (fn) { fn('reset', settings); });
    });
  }

  function syncRadios() {
    OPTIONS.forEach(function (o) {
      var current = String(o.key === 'motion' ? (settings.motion === 'auto' ? root.dataset.motion : settings.motion) : settings[o.key]);
      $$('input[name="ui-' + o.key + '"]', panel).forEach(function (r) { r.checked = r.value === current; });
    });
  }

  function place() {
    var r = trigger.getBoundingClientRect();
    var w = Math.min(340, innerWidth - 24);
    var below = innerHeight - r.bottom - 12;
    var above = r.top - 12;
    var openBelow = below >= above;
    var room = Math.max(160, (openBelow ? below : above) - 4);
    panel.style.maxHeight = room + 'px';
    var left = Math.min(Math.max(12, r.right - w), innerWidth - w - 12);
    panel.style.left = left + 'px';
    panel.style.right = 'auto';
    if (openBelow) { panel.style.top = r.bottom + 8 + 'px'; panel.style.bottom = 'auto'; }
    else { panel.style.bottom = innerHeight - r.top + 8 + 'px'; panel.style.top = 'auto'; }
    panel.style.transformOrigin = (openBelow ? 'top' : 'bottom') + ' right';
  }

  function openPanel() {
    syncRadios();
    panel.hidden = false;
    place();
    trigger.setAttribute('aria-expanded', 'true');
    animate(panel, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'scale(1)' }], { duration: D('base'), easing: ease('out') });
    var checked = $('input:checked', panel);
    if (checked) checked.focus({ preventScroll: true });
  }
  function closePanel(returnFocus) {
    if (panel.hidden) return;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus) trigger.focus();
  }

  function wireAppearance() {
    trigger = $('#appearance-btn');
    if (!trigger) return;
    buildPanel();
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', 'appearance-panel');
    trigger.addEventListener('click', function () { panel.hidden ? openPanel() : closePanel(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePanel(true); });
    document.addEventListener('pointerdown', function (e) {
      if (!panel.hidden && !panel.contains(e.target) && !trigger.contains(e.target)) closePanel(false);
    });
    addEventListener('resize', function () { if (!panel.hidden) place(); });
  }
  function intro() {
    if (scale() === 0) return;
    var nav = $('.nav');
    var from = getComputedStyle(nav).position === 'fixed' ? 'translateY(14px)' : 'translateY(-14px)';
    animate(nav, [{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], { duration: D('base'), easing: ease('out') });
    var tiles = $$('.bento > .tile').filter(function (t) {
      var r = t.getBoundingClientRect();
      return !t.hidden && r.height > 0 && r.top < innerHeight;
    }).slice(0, 12);
    var dur = Math.min(D('base'), 250 * scale());
    var step = tiles.length > 1 ? Math.min(num('--stagger') * scale(), (450 * scale() - dur) / (tiles.length - 1)) : 0;
    tiles.forEach(function (t, i) {
      animate(t, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: dur, delay: i * step, easing: ease('out'), fill: 'backwards' });
    });
    setTimeout(function () { document.getAnimations().forEach(function (a) { if (a.effect && a.effect.getTiming().iterations === 1) a.finish(); }); }, 1600);
  }

  function scrollReveal() {
    if (scale() === 0 || !('IntersectionObserver' in window)) return;
    var pending = $$('.bento > .tile').filter(function (t) { return !t.hidden && t.getBoundingClientRect().top >= innerHeight; });
    if (!pending.length) return;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target;
        io.unobserve(el);
        el.classList.remove('is-pending');
        animate(el, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: D('base'), easing: ease('out') });
      });
    }, { rootMargin: '0px 0px -8% 0px' });
    pending.forEach(function (el) { el.classList.add('is-pending'); io.observe(el); });
    setTimeout(function () { $$('.is-pending').forEach(function (el) { el.classList.remove('is-pending'); }); }, 4000);
  }
  function pointerEffects() {
    var frame = 0;
    document.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse' || root.dataset.motion === 'off' || frame) return;
      frame = requestAnimationFrame(function () {
        frame = 0;
        var tile = e.target.closest && e.target.closest('.tile');
        if (tile) {
          var r = tile.getBoundingClientRect();
          tile.style.setProperty('--mx', e.clientX - r.left + 'px');
          tile.style.setProperty('--my', e.clientY - r.top + 'px');
        }
        var btn = e.target.closest && e.target.closest('.btn--primary');
        $$('.btn--primary[data-mag]').forEach(function (b) {
          if (b !== btn) { b.style.setProperty('--tx', '0px'); b.style.setProperty('--ty', '0px'); b.removeAttribute('data-mag'); }
        });
        if (btn && !btn.disabled) {
          var b = btn.getBoundingClientRect();
          var dx = (e.clientX - (b.left + b.width / 2)) / (b.width / 2);
          var dy = (e.clientY - (b.top + b.height / 2)) / (b.height / 2);
          btn.setAttribute('data-mag', '1');
          btn.style.setProperty('--tx', Math.max(-1, Math.min(1, dx)) * 8 * scale() + 'px');
          btn.style.setProperty('--ty', Math.max(-1, Math.min(1, dy)) * 8 * scale() + 'px');
        }
      });
    }, { passive: true });

    document.addEventListener('pointerdown', function (e) {
      var btn = e.target.closest && e.target.closest('.btn');
      if (!btn || btn.disabled || scale() === 0) return;
      var r = btn.getBoundingClientRect();
      var size = Math.max(r.width, r.height) * 2;
      var dot = document.createElement('span');
      dot.className = 'ripple';
      dot.style.cssText = 'width:' + size + 'px;height:' + size + 'px;left:' + (e.clientX - r.left - size / 2) + 'px;top:' + (e.clientY - r.top - size / 2) + 'px';
      btn.appendChild(dot);
      var a = animate(dot, [{ transform: 'scale(0)', opacity: 0.3 }, { transform: 'scale(1)', opacity: 0 }], { duration: 500 * scale(), easing: ease('out') });
      if (a) a.onfinish = function () { dot.remove(); }; else dot.remove();
    });
  }
  function pageTransition() {
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (a.target && a.target !== '_self') return;
      if (a.hasAttribute('download') || a.origin !== location.origin || a.pathname.indexOf('/api/') === 0) return;
      if (a.pathname === location.pathname && a.search === location.search) return;
      var page = $('.page');
      var fade = animate(page, [{ opacity: 1 }, { opacity: 0 }], { duration: Math.min(100 * scale(), 100), easing: ease('in'), fill: 'forwards' });
      if (!fade) return;
      e.preventDefault();
      var go = function () { location.href = a.href; };
      fade.onfinish = go;
      setTimeout(go, 250);
    });
    addEventListener('pageshow', function () { var p = $('.page'); if (p) p.style.opacity = ''; });
  }
  function textReveal() {
    $$('[data-text-reveal]').forEach(function (el) {
      if (scale() === 0 || !el.animate) return;
      var text = el.textContent;
      el.setAttribute('aria-label', text);
      el.innerHTML = '';
      text.split(' ').forEach(function (word, i, all) {
        var mask = document.createElement('span');
        mask.className = 'text-reveal__word';
        mask.setAttribute('aria-hidden', 'true');
        var inner = document.createElement('span');
        inner.className = 'text-reveal__inner';
        inner.textContent = word;
        mask.appendChild(inner);
        el.appendChild(mask);
        if (i < all.length - 1) el.appendChild(document.createTextNode(' '));
        animate(inner, [{ transform: 'translateY(110%)' }, { transform: 'none' }], { duration: D('slow'), delay: i * num('--stagger') * scale(), easing: ease('out'), fill: 'backwards' });
      });
    });
  }

  function countUp(el, to) {
    var target = Number(to);
    if (!el || !isFinite(target)) return;
    var time = D('slow');
    if (!time || target < 2) { el.textContent = target; return; }
    var start = performance.now();
    (function tick(now) {
      var t = Math.min(1, (now - start) / time);
      el.textContent = Math.round(target * (1 - Math.pow(1 - t, 3)));
      if (t < 1 && !document.hidden) requestAnimationFrame(tick); else el.textContent = target;
    })(start);
  }
  function watchLists() {
    if (!('MutationObserver' in window)) return;
    var signatures = new WeakMap();
    var sign = function (el) {
      var kids = el.children;
      if (!kids.length) return '';
      return kids.length + '|' + el.textContent.length + '|' + kids[0].textContent.slice(0, 40) + '|' + kids[kids.length - 1].textContent.slice(-40);
    };
    $$('[data-list]').forEach(function (list) {
      signatures.set(list, sign(list));
      new MutationObserver(function () {
        var sig = sign(list);
        if (sig === signatures.get(list)) return; // same data arrived again (polling): no flicker
        signatures.set(list, sig);
        $$(':scope > *', list).slice(0, 12).forEach(function (child, i) {
          animate(child, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: D('base'), delay: i * num('--stagger') * scale(), easing: ease('out'), fill: 'backwards' });
        });
      }).observe(list, { childList: true });
    });
  }
  function watchDialogs() {
    $$('[data-dialog]').forEach(function (backdrop) {
      new MutationObserver(function () {
        if (backdrop.hidden) return;
        var box = backdrop.firstElementChild;
        animate(backdrop, [{ opacity: 0 }, { opacity: 1 }], { duration: D('base'), easing: ease('out') });
        animate(box, [{ opacity: 0, transform: 'scale(0.94)' }, { opacity: 1, transform: 'scale(1)' }], { duration: D('base'), easing: ease('out') });
      }).observe(backdrop, { attributes: true, attributeFilter: ['hidden'] });
    });
  }

  document.addEventListener('visibilitychange', function () { root.dataset.hidden = document.hidden ? '1' : ''; });

  window.UI = {
    get: function (key) { return settings[key]; },
    onChange: function (fn) { listeners.push(fn); },
    countUp: countUp,
    motionScale: scale,
  };

  function init() {
    var steps = [wireAppearance, textReveal, intro, scrollReveal, pointerEffects, pageTransition, watchLists, watchDialogs];
    steps.forEach(function (step) { try { step(); } catch (e) { } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
