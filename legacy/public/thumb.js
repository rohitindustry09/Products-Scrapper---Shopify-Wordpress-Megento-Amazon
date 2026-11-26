/* Sliding thumb for segmented controls (.mode-toggle, .seg, .inv-filter).
   A single absolutely-positioned element glides under whichever option is active, so switching
   feels continuous instead of one pill vanishing and another appearing. Pure progressive
   enhancement: without this script the old per-option highlight still works. */
(function () {
  var SELECTOR = '.mode-toggle, .seg, .inv-filter, .ptabs';

  function activeOf(container) {
    var current = container.querySelector('.is-active');
    if (current) return current;
    var checked = container.querySelector('input:checked');
    return checked ? checked.closest('label') : null;
  }

  function place(container, thumb) {
    var active = activeOf(container);
    if (!active || container.offsetWidth === 0) {
      thumb.classList.remove('is-ready');
      return;
    }
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.height = active.offsetHeight + 'px';
    thumb.style.transform = 'translate(' + active.offsetLeft + 'px,' + active.offsetTop + 'px)';
    // First placement happens without a transition so the thumb doesn't slide in from the corner.
    if (!thumb.classList.contains('is-ready')) {
      void thumb.offsetWidth;
      requestAnimationFrame(function () { thumb.classList.add('is-ready'); });
    }
  }

  function setup(container) {
    if (container.querySelector(':scope > .thumb')) return;
    var thumb = document.createElement('span');
    thumb.className = 'thumb';
    thumb.setAttribute('aria-hidden', 'true');
    container.prepend(thumb);
    container.setAttribute('data-thumb', '1');

    var queued = false;
    var update = function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; place(container, thumb); });
    };
    container.addEventListener('click', update);
    container.addEventListener('change', update);
    new MutationObserver(update).observe(container, { subtree: true, attributes: true, attributeFilter: ['class', 'checked', 'hidden'] });
    if (window.ResizeObserver) new ResizeObserver(update).observe(container);
    update();
  }

  function init() {
    document.querySelectorAll(SELECTOR).forEach(setup);
    // Segmented controls the page adds later get a thumb too.
    new MutationObserver(function (records) {
      records.forEach(function (r) {
        r.addedNodes.forEach(function (n) {
          if (n.nodeType !== 1) return;
          if (n.matches && n.matches(SELECTOR)) setup(n);
          if (n.querySelectorAll) n.querySelectorAll(SELECTOR).forEach(setup);
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () {
      document.querySelectorAll(SELECTOR).forEach(function (c) { var t = c.querySelector(':scope > .thumb'); if (t) place(c, t); });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
