// Items per load comes from the Appearance panel (50 / 100 / 200). It only changes how much is shown, never the data.
let PAGE_SIZE = window.UI ? window.UI.get('itemsPerLoad') : 100;
if (window.UI) {
  window.UI.onChange((key) => {
    if (key !== 'itemsPerLoad' && key !== 'reset') return;
    PAGE_SIZE = window.UI.get('itemsPerLoad');
    state.currentPage = 0;
    if (state.activeJobId) loadResultsPage(state.activeJobId, 0).catch(() => {});
  });
}

const state = {
  activeJobId: null,
  pollTimer: null,
  currentPage: 0, // 0-indexed -> "1-50" is page 0
  cappedChecked: false,
  mediaSelection: new Set(['all']),
  mediaFolder: 'sku',
  mediaChipCount: -1,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const money = (value) => (typeof value === 'number' ? `₹${value.toLocaleString('en-IN')}` : '—');

async function api(path, options) {
  const response = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

// ---------- Panel wiring (mode toggle + probe + submit) ----------

function wirePanel(panel) {
  const platform = panel.dataset.platform;
  const form = $('[data-scrape-form]', panel);
  const modeToggle = $('[data-mode-toggle]', panel);
  const urlLabel = $('[data-url-label]', panel);
  const probeBtn = $('[data-probe-btn]', panel);
  const probeResult = $('[data-probe-result]', panel);
  const cacheBanner = $('[data-cache-banner]', panel);
  const cacheBannerText = $('[data-cache-banner-text]', panel);
  const cacheLoadBtn = $('[data-cache-load-btn]', panel);
  const cacheDismissBtn = $('[data-cache-dismiss-btn]', panel);

  let mode = 'url';
  let cachedJobId = null;

  const hideCacheBanner = () => { cacheBanner.hidden = true; cachedJobId = null; };

  const relativeTime = (isoString) => {
    const minutes = Math.round((Date.now() - new Date(isoString).getTime()) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  };

  /** Also returns the cache hit (or null) so callers other than the "Test URL" banner can act on it directly. */
  const checkCache = async (url) => {
    try {
      const { cached } = await api(`/jobs/cache-check?platform=${encodeURIComponent(platform)}&mode=${encodeURIComponent(mode)}&url=${encodeURIComponent(url)}&quick=${form.quick.checked ? 1 : 0}`);
      if (!cached) { hideCacheBanner(); return null; }
      cachedJobId = cached.jobId;
      cacheBannerText.textContent = `📦 Cached: ${cached.scrapedCount}/${cached.totalDiscovered} products, scraped ${relativeTime(cached.finishedAt)}.`;
      cacheBanner.hidden = false;
      return cached;
    } catch {
      hideCacheBanner();
      return null;
    }
  };

  cacheLoadBtn.addEventListener('click', () => {
    if (cachedJobId) watchJob(cachedJobId, { scroll: true });
  });
  cacheDismissBtn.addEventListener('click', hideCacheBanner);
  form.url.addEventListener('input', hideCacheBanner);

  const URL_LABELS = { shopify: 'Collection URL', wordpress: 'Category or shop URL', magento: 'Category URL' };
  const STORE_URL_PLACEHOLDERS = { shopify: 'https://bhunes.com', wordpress: 'https://blesskin.in', magento: 'https://www.dsc-cricket.com' };

  $$('.mode-toggle__opt', modeToggle).forEach((btn) => {
    btn.addEventListener('click', () => {
      mode = btn.dataset.mode;
      $$('.mode-toggle__opt', modeToggle).forEach((b) => b.classList.toggle('is-active', b === btn));
      urlLabel.textContent = mode === 'store' ? 'Store URL (home page or domain)' : URL_LABELS[platform];
      form.url.placeholder = mode === 'store' ? STORE_URL_PLACEHOLDERS[platform] : form.url.placeholder;
      probeResult.textContent = '';
      probeResult.className = 'probe-result';
      hideCacheBanner();
    });
  });

  probeBtn.addEventListener('click', async () => {
    const url = form.url.value.trim();
    if (!url) return;
    probeResult.textContent = 'Checking…';
    probeResult.className = 'probe-result';
    checkCache(url); // runs alongside the reachability probe, not blocking on it
    try {
      const result = await api('/probe', { method: 'POST', body: JSON.stringify({ platform, url, allowInsecureTls: form.allowInsecureTls?.checked ?? false }) });
      probeResult.textContent = result.detail;
      probeResult.className = `probe-result ${result.ok ? 'ok' : 'fail'}`;
    } catch (error) {
      probeResult.textContent = error.message;
      probeResult.className = 'probe-result fail';
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitBtn = $('.btn--primary', form);
    submitBtn.disabled = true;
    const url = form.url.value.trim();
    try {
      // A SKU search is always fresh: it must never be answered by a cached whole-store run.
      if (form.useCache.checked && !form.skus.value.trim()) {
        const cached = await checkCache(url);
        if (cached) {
          watchJob(cached.jobId, { scroll: true });
          return;
        }
      }
      const { jobId } = await api('/scrape', {
        method: 'POST',
        body: JSON.stringify({
          platform,
          mode,
          url,
          customFields: form.customFields.value,
          containerClasses: form.containerClasses.value,
          allowInsecureTls: form.allowInsecureTls?.checked ?? false,
          workers: Number(form.workers.value),
          quick: form.quick.checked,
          skus: form.skus.value,
        }),
      });
      watchJob(jobId, { scroll: true });
    } catch (error) {
      probeResult.textContent = error.message;
      probeResult.className = 'probe-result fail';
    } finally {
      submitBtn.disabled = false;
    }
  });
}

// ---------- Active job panel ----------

const PLATFORM_LABELS = { shopify: 'Shopify', wordpress: 'WordPress', magento: 'Magento', amazon: 'Amazon', generic: 'Website' };

function renderJobStatus(job) {
  $('#job-panel').hidden = false;
  const jobTarget = job.platform === 'amazon' && job.keywords?.length
    ? job.keywords.join(', ')
    : (job.urls?.length ? `${job.inputUrl} \u00b7 ${job.urls.length} selected` : (job.skus?.length ? `${job.inputUrl} \u00b7 ${job.skus.length} SKU${job.skus.length === 1 ? '' : 's'}` : job.inputUrl));
  $('#job-title').textContent = `${PLATFORM_LABELS[job.platform] ?? job.platform} — ${jobTarget}`;
  $('#job-status').textContent = job.statusMessage;
  $('#job-scraped').textContent = job.scrapedCount;
  $('#job-failed').textContent = job.failedCount;
  $('#job-total').textContent = job.totalDiscovered;

  const running = ['queued', 'discovering', 'scraping'].includes(job.status);
  $('#job-panel').classList.toggle('is-live', running);
  // Count up once when a run finishes; never while live numbers are still arriving.
  if (job.status === 'done' && state.countedUpFor !== job.id && window.UI) {
    state.countedUpFor = job.id;
    window.UI.countUp($('#job-scraped'), job.scrapedCount);
    window.UI.countUp($('#job-total'), job.totalDiscovered);
  }
  $('#cancel-btn').hidden = !running;
  $('#cancel-btn').disabled = Boolean(job.cancelRequested);
  $('#resume-btn').hidden = !['cancelled', 'interrupted', 'error'].includes(job.status);

  const failedBtn = $('#job-failed-btn');
  failedBtn.hidden = job.failedCount === 0;
  // Keep an open failure list in sync as more failures come in while scraping.
  if (job.failedCount > 0 && !$('#failures').hidden) loadFailures(job.id);

  const pct = job.totalDiscovered > 0
    ? Math.min(100, Math.round(((job.scrapedCount + job.failedCount) / job.totalDiscovered) * 100))
    : (job.status === 'done' ? 100 : 8);
  $('#progress-fill').style.width = `${pct}%`;

  const exportBtn = $('#export-csv-btn');
  const exportShopifyBtn = $('#export-shopify-btn');
  const exportMediaBtn = $('#export-media-btn');
  if (job.scrapedCount > 0) {
    exportBtn.hidden = false;
    exportBtn.href = `/api/jobs/${job.id}/export.csv`;
    exportShopifyBtn.hidden = false;
    exportShopifyBtn.href = `/api/jobs/${job.id}/export-shopify.csv`;
    exportMediaBtn.hidden = false;
    renderMediaPicker(job);
  }

  // Checked once the job settles — tells you up front which products (if
  // any) will have their image count trimmed to 250 in the Shopify import
  // file, so it's not a surprise at import time.
  if (job.status === 'done' && !state.cappedChecked) {
    state.cappedChecked = true;
    checkCappedProducts(job.id);
  }

  if (job.status === 'error') {
    $('#job-status').textContent = `Error: ${job.error}`;
  }
}

async function checkCappedProducts(jobId) {
  try {
    const { cappedProducts } = await api(`/jobs/${jobId}/export-shopify/capped-products`);
    const warning = $('#capped-warning');
    if (cappedProducts.length === 0) {
      warning.hidden = true;
      return;
    }
    const names = cappedProducts.slice(0, 3).map((p) => `${p.name} (${p.totalFound} images)`).join(', ');
    const more = cappedProducts.length > 3 ? ` and ${cappedProducts.length - 3} more` : '';
    warning.textContent = `⚠ ${cappedProducts.length} product(s) have more than 250 images — Shopify's per-product limit. The Shopify import file keeps only the first 250 for: ${names}${more}. (The regular CSV export still has all of them.)`;
    warning.hidden = false;
  } catch {
    // Non-critical — leave the warning hidden if this check fails.
  }
}

async function pollJob(jobId) {
  try {
    const job = await api(`/jobs/${jobId}`);
    renderJobStatus(job);

    if (job.scrapedCount > 0) {
      await loadResultsPage(jobId, state.currentPage);
    }

    if (['done', 'error', 'cancelled', 'interrupted'].includes(job.status)) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      loadHistory();
    }
  } catch (error) {
    $('#job-status').textContent = `Error: ${error.message}`;
    clearInterval(state.pollTimer);
  }
}

function watchJob(jobId, { scroll = false } = {}) {
  state.activeJobId = jobId;
  try { localStorage.setItem('scraper.activeJobId', jobId); } catch { /* private mode: resume-on-refresh just won't work */ }
  state.currentPage = 0;
  state.cappedChecked = false;
  $('#results').hidden = true;
  $('#export-csv-btn').hidden = true;
  $('#export-shopify-btn').hidden = true;
  $('#export-media-btn').hidden = true;
  state.mediaSelection = new Set(['all']);
  state.mediaChipCount = -1;
  $('#media-picker').hidden = true;
  $('#media-folder-picker').hidden = true;
  $('#capped-warning').hidden = true;
  $('#failures').hidden = true;
  $('#job-failed-btn').hidden = true;
  if (state.pollTimer) clearInterval(state.pollTimer);
  const first = pollJob(jobId);
  state.pollTimer = setInterval(() => pollJob(jobId), 1500);
  // The job tile sits below the forms; bring it into view when the user starts, resumes or opens a job.
  if (scroll) {
    first.then(() => $('#job-panel').scrollIntoView({ behavior: window.UI && window.UI.motionScale() > 0 ? 'smooth' : 'auto', block: 'start' }));
  }
}

// ---------- Failed products ----------

async function loadFailures(jobId) {
  const { failures } = await api(`/jobs/${jobId}/failures`);
  const list = $('#failures-list');
  list.innerHTML = '';

  if (failures.length === 0) {
    list.innerHTML = '<p style="color:var(--text-faint);font-size:0.85rem;">No failures.</p>';
    return;
  }

  failures.forEach(({ input, error }) => {
    const row = document.createElement('div');
    row.className = 'failure-row';
    const inputEl = document.createElement('div');
    inputEl.className = 'failure-row__input';
    inputEl.textContent = input;
    const errorEl = document.createElement('div');
    errorEl.className = 'failure-row__error';
    errorEl.textContent = error;
    row.append(inputEl, errorEl);
    list.appendChild(row);
  });
}

$('#job-failed-btn').addEventListener('click', async () => {
  const panel = $('#failures');
  panel.hidden = !panel.hidden;
  if (!panel.hidden && state.activeJobId) await loadFailures(state.activeJobId);
});

$('#failures-close').addEventListener('click', () => {
  $('#failures').hidden = true;
});

$('#failures-retry').addEventListener('click', async (event) => {
  if (!state.activeJobId) return;
  const btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Retrying…';
  try {
    const { jobId } = await api(`/jobs/${state.activeJobId}/retry-failed`, { method: 'POST' });
    $('#failures').hidden = true;
    watchJob(jobId, { scroll: true });
  } catch (error) {
    alert(`Couldn't start retry: ${error.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Retry Failed';
  }
});

// ---------- Results list + pagination ----------

function renderPager(total) {
  const pager = $('#pager');
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const start = total === 0 ? 0 : state.currentPage * PAGE_SIZE + 1;
  const end = Math.min(total, (state.currentPage + 1) * PAGE_SIZE);
  pager.innerHTML = '';

  const step = (label, delta, title) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.disabled = state.currentPage + delta < 0 || state.currentPage + delta >= pageCount;
    btn.addEventListener('click', () => {
      state.currentPage += delta;
      loadResultsPage(state.activeJobId, state.currentPage);
    });
    return btn;
  };
  const range = document.createElement('span');
  range.className = 'pager__range';
  range.textContent = `${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`;
  pager.append(step('‹', -1, 'Previous page'), range, step('›', 1, 'Next page'));
}

function renderProductCard(product) {
  const template = $('#product-row-template');
  const node = template.content.cloneNode(true);
  const card = $('.product-card', node);

  const img = $('img', card);
  img.src = product.images?.[0] || '';
  img.alt = product.name;
  $('.product-card__media-count', card).textContent = `${product.images?.length ?? 0} img${product.videos?.length ? ` · ${product.videos.length} video` : ''}`;

  const badge = $('.product-card__stock-badge', card);
  const hasConfirmedQuantity = product.stockQuantity != null;
  if (product.isOutOfStock === true) {
    badge.textContent = 'Out of stock';
    badge.title = 'Confirmed unavailable by the store.';
    badge.className = 'product-card__stock-badge out-of-stock';
  } else if (product.isOutOfStock === false && hasConfirmedQuantity) {
    // A real number the store itself chose to publish (e.g. a low-stock countdown widget).
    badge.textContent = `${product.stockQuantity} left`;
    badge.title = 'Exact count published by the store.';
    badge.className = 'product-card__stock-badge in-stock in-stock--confirmed';
  } else if (product.isOutOfStock === false) {
    // In stock, but the store never publishes an exact count for this product
    // (no low-stock widget triggered) — this is the platform withholding the
    // number, not something the scraper missed.
    badge.textContent = 'In stock';
    badge.title = "This store doesn't publish an exact quantity for this product.";
    badge.className = 'product-card__stock-badge in-stock in-stock--unconfirmed';
  } else {
    // Neither engine could confirm stock status for this product.
    badge.textContent = product.availability || '';
    badge.className = 'product-card__stock-badge unknown';
  }

  $('h4', card).textContent = product.name;

  const priceEl = $('.product-card__price', card);
  priceEl.innerHTML = money(product.price) + (product.compareAtPrice ? ` <s>${money(product.compareAtPrice)}</s>` : '');

  $('.product-card__meta', card).textContent = product.sku ? `SKU ${product.sku}` : '';

  const fieldsEl = $('.product-card__fields', card);
  const allFields = product.customFields ?? [];
  const VISIBLE_FIELD_COUNT = 6;
  allFields.slice(0, VISIBLE_FIELD_COUNT).forEach((f) => {
    const span = document.createElement('span');
    span.textContent = `${f.label}: ${f.value}`;
    fieldsEl.appendChild(span);
  });
  if (allFields.length > VISIBLE_FIELD_COUNT) {
    const more = document.createElement('span');
    more.textContent = `+${allFields.length - VISIBLE_FIELD_COUNT} more`;
    fieldsEl.appendChild(more);
  }

  const link = $('.product-card__link', card);
  link.href = product.url;

  return node;
}

async function loadResultsPage(jobId, page) {
  const { total, items } = await api(`/jobs/${jobId}/results?offset=${page * PAGE_SIZE}&limit=${PAGE_SIZE}`);
  $('#results').hidden = total === 0;
  renderPager(total);

  const list = $('#results-list');
  list.innerHTML = '';
  items.forEach((product) => list.appendChild(renderProductCard(product)));
}

// ---------- Job history ----------

async function loadHistory() {
  const { jobs } = await api('/jobs');
  const list = $('#history-list');
  list.innerHTML = '';

  if (jobs.length === 0) {
    $('#history-delete-all').hidden = true;
    list.innerHTML = '<p style="color:var(--text-faint);font-size:0.85rem;">No jobs yet — start one above.</p>';
    return;
  }

  jobs.slice(0, 12).forEach((job) => {
    const row = document.createElement('div');
    row.className = 'history-item';
    const failedBit = job.failedCount > 0 ? ` · <span style="color:var(--danger)">${job.failedCount} failed</span>` : '';
    row.innerHTML = `
      <span class="history-item__platform ${job.platform}">${PLATFORM_LABELS[job.platform] ?? job.platform}</span>
      <span class="history-item__url">${job.platform === 'amazon' && job.keywords?.length ? job.keywords.join(', ') : (job.urls?.length ? `${job.inputUrl} \u00b7 ${job.urls.length} selected` : job.inputUrl)}</span>
      <span class="history-item__status">${job.scrapedCount}/${job.totalDiscovered || '?'} · ${job.status}${failedBit}</span>
    `;
    row.addEventListener('click', () => watchJob(job.id, { scroll: true }));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'history-item__delete';
    del.textContent = '\u2715';
    del.title = 'Delete this job';
    del.setAttribute('aria-label', 'Delete this job');
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteJobById(job.id, job.status);
    });
    row.appendChild(del);
    list.appendChild(row);
  });
  $('#history-delete-all').hidden = false;
}

function forgetActiveJob() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  state.activeJobId = null;
  try { localStorage.removeItem('scraper.activeJobId'); } catch { /* ignore */ }
  $('#job-panel').hidden = true;
  $('#results').hidden = true;
}

async function deleteJobById(jobId, status) {
  const running = ['queued', 'discovering', 'scraping'].includes(status);
  if (running) {
    alert('This job is still running. Cancel it first, then delete it.');
    return;
  }
  if (!confirm('Delete this job and its saved results? (Products already cached stay cached.)')) return;
  try {
    await api(`/jobs/${jobId}`, { method: 'DELETE' });
    if (state.activeJobId === jobId) forgetActiveJob();
    await loadHistory();
  } catch (error) {
    alert(`Couldn't delete: ${error.message}`);
  }
}

$('#history-delete-all').addEventListener('click', async () => {
  if (!confirm('Delete ALL jobs and their saved results? Running jobs are kept. (Products already cached stay cached.)')) return;
  try {
    const { deleted, skippedRunning } = await api('/jobs', { method: 'DELETE' });
    if (state.activeJobId && skippedRunning === 0) forgetActiveJob();
    else if (state.activeJobId) {
      try { await api(`/jobs/${state.activeJobId}`); } catch { forgetActiveJob(); }
    }
    await loadHistory();
    if (skippedRunning > 0) alert(`Deleted ${deleted} job(s). ${skippedRunning} running job(s) were kept \u2014 cancel them to delete.`);
  } catch (error) {
    alert(`Couldn't delete: ${error.message}`);
  }
});

// ---------- Init ----------

$$('.panel[data-platform]').forEach(wirePanel);
loadHistory();


// ---------- Cancel / Resume / reattach after refresh ----------

$('#cancel-btn').addEventListener('click', async () => {
  if (!state.activeJobId) return;
  try {
    await api(`/jobs/${state.activeJobId}/cancel`, { method: 'POST' });
    $('#cancel-btn').disabled = true;
  } catch (error) {
    alert(`Couldn't cancel: ${error.message}`);
  }
});

$('#resume-btn').addEventListener('click', async (event) => {
  if (!state.activeJobId) return;
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    const { jobId } = await api(`/jobs/${state.activeJobId}/resume`, { method: 'POST' });
    watchJob(jobId, { scroll: true });
  } catch (error) {
    alert(`Couldn't resume: ${error.message}`);
  } finally {
    btn.disabled = false;
  }
});

(async function reattachToLastJob() {
  // The browser extension opens the dashboard as /?job=<id> right after it starts a scrape.
  let jobId = new URLSearchParams(location.search).get('job');
  if (jobId) history.replaceState(null, '', location.pathname);
  if (!jobId) { try { jobId = localStorage.getItem('scraper.activeJobId'); } catch { /* ignore */ } }
  if (!jobId) return;
  try {
    await api(`/jobs/${jobId}`);
    watchJob(jobId);
  } catch {
    try { localStorage.removeItem('scraper.activeJobId'); } catch { /* ignore */ }
  }
})();


// ---------- Amazon panel (keyword search, no URL/mode toggle) ----------

(function wireAmazonPanel() {
  const form = $('[data-amazon-form]');
  if (!form) return;
  const result = $('[data-amazon-result]', form);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitBtn = $('.btn--primary', form);
    submitBtn.disabled = true;
    result.textContent = '';
    result.className = 'probe-result';
    try {
      const { jobId } = await api('/scrape', {
        method: 'POST',
        body: JSON.stringify({
          platform: 'amazon',
          mode: 'keywords',
          keywords: form.keywords.value,
          url: form.url.value.trim(),
          maxPages: Number(form.maxPages.value),
          fetchDetails: form.fetchDetails.checked,
          fresh: form.fresh.checked,
          workers: Number(form.workers.value),
        }),
      });
      watchJob(jobId, { scroll: true });
    } catch (error) {
      result.textContent = error.message;
      result.className = 'probe-result fail';
    } finally {
      submitBtn.disabled = false;
    }
  });
})();


// ---------- Media export: choose which image positions to download ----------

// "All" is selected by default. Picking numbers replaces it; with nothing selected the button is disabled.
const MAX_MEDIA_CHIPS = 30;

function mediaChip(value, text) {
  const label = document.createElement('label');
  label.className = 'chip';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.value = value;
  const span = document.createElement('span');
  span.textContent = text;
  label.append(input, span);
  return label;
}

// ---------- Media export: optional image conversion ----------

/** Query-string pieces for the chosen conversion options. Empty when nothing is being converted. */
function conversionQuery() {
  const params = new URLSearchParams();
  const format = $('#mc-format').value;
  if (format !== 'original') {
    params.set('format', format);
    params.set('quality', $('#mc-quality').value);
  }
  const maxKb = $('#mc-maxkb').value.trim();
  if (maxKb) params.set('maxKb', maxKb);
  const width = $('#mc-width').value.trim();
  const height = $('#mc-height').value.trim();
  if (width && height) {
    params.set('width', width);
    params.set('height', height);
  }
  if ($('#mc-mp').checked) params.set('mp', '1');
  const rename = $('#mc-rename').value.trim();
  if (rename) params.set('rename', rename);
  const text = params.toString();
  return text ? `&${text}` : '';
}

const LOSSLESS_FORMATS = new Set(['png', 'gif', 'tiff']);

/** A problem with the current options (blocks the export and shows in the note), or ''. */
function conversionProblem() {
  const width = $('#mc-width').value.trim();
  const height = $('#mc-height').value.trim();
  if (Boolean(width) !== Boolean(height)) return 'Enter both a width and a height for a custom size, or clear both.';
  return '';
}

function syncConversionNote() {
  const format = $('#mc-format').value;
  const lossless = LOSSLESS_FORMATS.has(format);
  $('#mc-quality').disabled = format === 'original' || format === 'png' || format === 'gif';
  $('#mc-quality-value').textContent = $('#mc-quality').value;
  const notes = [];
  if (format === 'original') notes.push('Images are downloaded exactly as the store serves them unless a size limit or resize is set.');
  else if (lossless) notes.push(`${format.toUpperCase()} output ignores the max size limit.`);
  else if (format === 'jpg' || format === 'jpeg') notes.push('Transparent areas are filled white when saving as JPG/JPEG.');
  if ($('#mc-width').value.trim() && $('#mc-height').value.trim()) notes.push('Custom size sets every image to exactly that width and height.');
  $('#mc-note').textContent = conversionProblem() || notes.join(' ');
}

function syncMediaPicker(jobId) {
  const selection = state.mediaSelection;
  $$('#media-chips input').forEach((input) => { input.checked = selection.has(input.value); });

  const btn = $('#export-media-btn');
  if (selection.size === 0) {
    btn.removeAttribute('href');
    btn.setAttribute('aria-disabled', 'true');
    btn.title = 'Pick All, or at least one image number, to enable the export.';
    return;
  }
  const positions = selection.has('all') ? 'all' : [...selection].map(Number).sort((a, b) => a - b).join(',');
  const problem = conversionProblem();
  if (problem) {
    btn.removeAttribute('href');
    btn.setAttribute('aria-disabled', 'true');
    btn.title = problem;
    return;
  }
  const folder = state.mediaFolder === 'title' ? 'title' : 'sku';
  btn.href = `/api/jobs/${jobId}/export-media.zip?positions=${positions}&folder=${folder}${conversionQuery()}`;
  btn.removeAttribute('aria-disabled');
  btn.title = selection.has('all')
    ? "ZIP of every product's images, one folder per product: site-domain/SKU/1.jpg, 2.jpg, ..."
    : `ZIP with only image number ${positions.replace(/,/g, ', ')} from each product, named by that number.`;
}

function renderMediaPicker(job) {
  const picker = $('#media-picker');
  const count = Math.min(job.maxImages || 0, MAX_MEDIA_CHIPS);
  picker.hidden = count === 0;
  $('#media-folder-picker').hidden = count === 0;
  $('#media-convert').hidden = count === 0;

  if (state.mediaChipCount !== count) {
    state.mediaChipCount = count;
    const chips = $('#media-chips');
    chips.innerHTML = '';
    chips.append(mediaChip('all', 'All'));
    for (let n = 1; n <= count; n += 1) chips.append(mediaChip(String(n), String(n)));
    for (const value of [...state.mediaSelection]) {
      if (value !== 'all' && Number(value) > count) state.mediaSelection.delete(value);
    }
  }
  syncMediaPicker(job.id);
}

$('#media-chips').addEventListener('change', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !state.activeJobId) return;
  const selection = state.mediaSelection;

  if (input.value === 'all') {
    selection.clear();
    if (input.checked) selection.add('all');
  } else {
    selection.delete('all');
    if (input.checked) selection.add(input.value); else selection.delete(input.value);
  }
  syncMediaPicker(state.activeJobId);
});

$('#export-media-btn').addEventListener('click', (event) => {
  if (event.currentTarget.getAttribute('aria-disabled') === 'true') event.preventDefault();
});


// Quick media mode ignores the custom-field boxes, so grey them out while it's on.
$$('.panel[data-platform] form').forEach((form) => {
  const quick = form.elements.quick;
  if (!quick) return;
  const sync = () => {
    ['customFields', 'containerClasses'].forEach((name) => {
      if (form.elements[name]) form.elements[name].disabled = quick.checked;
    });
  };
  quick.addEventListener('change', sync);
  sync();
});

$('#media-folder-picker').addEventListener('change', (event) => {
  if (event.target.name !== 'media-folder' || !state.activeJobId) return;
  state.mediaFolder = event.target.value;
  syncMediaPicker(state.activeJobId);
});

$('#media-convert').addEventListener('input', () => {
  syncConversionNote();
  if (state.activeJobId) syncMediaPicker(state.activeJobId);
});
syncConversionNote();
