/* "Extension" button in the top bar: a short install guide with the download. Chrome can't install an
   extension from a web page in one click, so this walks through "Load unpacked". */
(function () {
  'use strict';
  var button = document.getElementById('extension-btn');
  if (!button) return;

  var isEdge = /Edg\//.test(navigator.userAgent);
  var isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var serverNote = isLocal
    ? 'The dashboard must be running (<code>npm run dashboard</code>) whenever you use the extension.'
    : 'The extension is already set up for this dashboard (<code>' + location.host + '</code>), so there is nothing to configure.';
  var address = isEdge ? 'edge://extensions' : 'chrome://extensions';
  var browser = isEdge ? 'Edge' : 'Chrome';

  var dialog = document.createElement('div');
  dialog.className = 'inv-modal-backdrop';
  dialog.id = 'ext-dialog';
  dialog.setAttribute('data-dialog', '');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'ext-title');
  dialog.hidden = true;
  dialog.innerHTML =
    '<div class="inv-modal ext-modal">' +
    '<h2 id="ext-title">Add the browser extension</h2>' +
    '<p>Open any website, then scrape its products or click product cards to pick them. Everything lands in this dashboard.</p>' +
    '<a class="btn btn--primary ext-download" id="ext-download" href="/api/extension.zip" download="store-scraper-extension.zip">' +
    '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 16h12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
    '<span>Download extension</span></a>' +
    '<p class="ext-download__note" id="ext-download-note" role="status">Store Scraper extension &middot; .zip file</p>' +
    '<ol class="ext-steps">' +
    '<li><strong>Unzip</strong> the file you just downloaded.</li>' +
    '<li>In a new tab, open <code>' + address + '</code> (paste it into the address bar).<br>' +
    '<button type="button" class="btn btn--ghost btn--small" id="ext-copy">Copy address</button> <span id="ext-copied" role="status"></span></li>' +
    '<li>Turn on <strong>Developer mode</strong> (top right of that page).</li>' +
    '<li>Click <strong>Load unpacked</strong> and choose the unzipped <code>store-scraper-extension</code> folder.</li>' +
    '<li>Pin it from the puzzle-piece menu, then click it on any site.</li>' +
    '</ol>' +
    '<p class="inv-modal__esc">' + browser + ' only allows extensions outside its web store to be added this way, so a page can\'t install it in one click. ' + serverNote + '</p>' +
    '<div class="ext-actions"><button type="button" class="btn btn--ghost" id="ext-close">Close</button></div>' +
    '</div>';
  document.body.appendChild(dialog);

  var copied = dialog.querySelector('#ext-copied');
  var timer = 0;

  function focusable() {
    return Array.prototype.slice.call(dialog.querySelectorAll('a[href], button:not([disabled])'));
  }

  function open() {
    dialog.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    var first = dialog.querySelector('#ext-download');
    if (first) first.focus();
  }

  function close() {
    if (dialog.hidden) return;
    dialog.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  }

  function say(text) {
    copied.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(function () { copied.textContent = ''; }, 2500);
  }

  function copyAddress() {
    var done = function () { say('Copied'); };
    var fallback = function () {
      var input = document.createElement('input');
      input.value = address;
      document.body.appendChild(input);
      input.select();
      try { document.execCommand('copy'); done(); } catch (e) { say('Select and copy it by hand'); }
      input.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(address).then(done, fallback);
    else fallback();
  }

  dialog.querySelector('#ext-download').addEventListener('click', function () {
    dialog.querySelector('#ext-download-note').textContent = 'Download started. Unzip it, then follow the steps below.';
  });

  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', open);
  dialog.querySelector('#ext-close').addEventListener('click', close);
  dialog.querySelector('#ext-copy').addEventListener('click', copyAddress);
  dialog.addEventListener('pointerdown', function (event) { if (event.target === dialog) close(); });
  document.addEventListener('keydown', function (event) {
    if (dialog.hidden) return;
    if (event.key === 'Escape') { close(); return; }
    if (event.key !== 'Tab') return;
    var items = focusable();
    if (!items.length) return;
    var first = items[0];
    var last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
})();
