// Items per load comes from the Appearance panel (50 / 100 / 200). It only changes how much is shown, never the data.
let PAGE_SIZE = window.UI ? window.UI.get('itemsPerLoad') : 100;
if (window.UI) {
  window.UI.onChange((key) => {
    if (key !== 'itemsPerLoad' && key !== 'reset') return;
    PAGE_SIZE = window.UI.get('itemsPerLoad');
    state.page = 0;
    if (state.jobId) loadPage(0).catch(() => {});
  });
}

const state = {
  jobId: null,
  page: 0,
  filter: 'all',
  pollTimer: null,
  countdownTimer: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function api(path, options) {
  const response = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

const money = (value) => (typeof value === 'number' ? `₹${value.toLocaleString('en-IN')}` : '—');

// ---------- Start a run ----------

$('#run-btn').addEventListener('click', async () => {
  const url = $('#store-url').value.trim();
  const errorEl = $('#run-error');
  if (!url) {
    errorEl.textContent = 'Enter a store URL first.';
    errorEl.className = 'probe-result fail';
    return;
  }

  errorEl.textContent = '';
  errorEl.className = 'probe-result';
  $('#run-btn').disabled = true;

  try {
    const { jobId } = await api('/inventory/scrape', { method: 'POST', body: JSON.stringify({ url, workers: Number($('#workers').value), skus: $('#skus').value }) });
    watchJob(jobId);
  } catch (error) {
    errorEl.textContent = error.message;
    errorEl.className = 'probe-result fail';
  } finally {
    $('#run-btn').disabled = false;
  }
});

function watchJob(jobId) {
  state.jobId = jobId;
  try { localStorage.setItem('inventory.activeJobId', jobId); } catch { /* private mode: resume-on-refresh just won't work */ }
  state.page = 0;
  $('#empty-state').hidden = true;
  $('#job-header').hidden = false;
  $('#progress-wrap').hidden = false;
  $('#results').hidden = true;
  $('#export-btn').hidden = true;

  if (state.pollTimer) clearInterval(state.pollTimer);
  poll();
  state.pollTimer = setInterval(poll, 1200);
}

// ---------- Polling + rendering ----------

async function poll() {
  try {
    const job = await api(`/inventory/jobs/${state.jobId}`);
    renderJob(job);

    if (job.products !== undefined || job.totalProducts > 0) {
      await loadPage(state.page).catch(() => {});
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

function renderJob(job) {
  $('#job-title').textContent = job.skus?.length ? `${job.origin} \u00b7 ${job.skus.length} SKU${job.skus.length === 1 ? '' : 's'}` : job.origin;
  const missing = $('#sku-missing');
  missing.hidden = !job.missingSkus?.length;
  if (job.missingSkus?.length) {
    missing.textContent = `${job.missingSkus.length} SKU${job.missingSkus.length === 1 ? '' : 's'} not found on this store: ${job.missingSkus.join(', ')}`;
  }
  $('#job-status').textContent = job.error ? `Error: ${job.error}` : job.statusMessage;
  $('#stat-products').textContent = job.products?.length ?? job.totalProducts ?? 0;
  $('#stat-exact').textContent = job.withExactQuantity;
  $('#stat-none').textContent = job.withoutQuantity;

  const total = job.withExactQuantity + job.withoutQuantity;
  const pct = total > 0 ? Math.round((job.withExactQuantity / total) * 100) : 0;
  $('#progress-fill').style.width = `${job.status === 'done' ? 100 : Math.min(95, pct || 10)}%`;

  const running = ['queued', 'detecting', 'fetching', 'resolving'].includes(job.status);
  $('#job-header').classList.toggle('is-live', running);
  $('#cancel-btn').hidden = !running;
  $('#cancel-btn').disabled = Boolean(job.cancelRequested);
  $('#resume-btn').hidden = !['cancelled', 'interrupted', 'error'].includes(job.status);

  renderSource(job);
  renderCoverage(job, pct, total);
  renderRateLimit(job);

  if (job.withExactQuantity + job.withoutQuantity > 0) {
    $('#results').hidden = false;
    $('#export-btn').hidden = false;
    $('#export-btn').href = `/api/inventory/jobs/${job.id}/export.csv`;
  }
}

function renderSource(job) {
  if (job.scopeGranted === null) return;
  const panel = $('#source-panel');
  const card = $('#source-card');
  panel.hidden = false;

  if (job.scopeGranted) {
    card.className = 'inv-source granted';
    card.innerHTML = `
      <div class="inv-source__title">✓ Storefront API — inventory permitted</div>
      <div class="inv-source__body">This store grants <code>unauthenticated_read_product_inventory</code>,
      so exact quantities come straight from Shopify for every variant.</div>`;
  } else {
    card.className = 'inv-source denied';
    card.innerHTML = `
      <div class="inv-source__title">⚠ Store does not publish quantities</div>
      <div class="inv-source__body">Shopify returned:<br><code>${escapeHtml(job.scopeReason ?? '')}</code><br><br>
      Exact counts are only available where the store displays them itself (its low-stock message).</div>`;
  }
}

function renderCoverage(job, pct, total) {
  if (total === 0) return;
  $('#coverage-panel').hidden = false;
  $('#cov-exact').textContent = job.withExactQuantity;
  $('#cov-none').textContent = job.withoutQuantity;
  $('#cov-bar').firstElementChild?.remove();
  $('#cov-bar').style.setProperty('--x', '0');
  $('#cov-bar').innerHTML = `<div style="width:${pct}%"></div>`;
  $('#cov-note').textContent = job.scopeGranted
    ? `${pct}% of variants have an exact quantity, direct from the Storefront API.`
    : `${pct}% of variants have an exact quantity (from the store's own low-stock display). The rest are in stock, but this store publishes no number for them.`;
}

// ---------- Rate limit popup ----------

function renderRateLimit(job) {
  const modal = $('#rate-modal');

  if (!job.rateLimited) {
    state.rateDismissed = false;
    modal.hidden = true;
    if (state.countdownTimer) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
    return;
  }

  modal.hidden = Boolean(state.rateDismissed);
  $('#rate-meta').textContent = `Shopify asked us to wait ${job.rateLimitRetryAfterSeconds}s · rate limit hit ${job.rateLimitHits}× this run`;

  if (state.countdownTimer) return; // already ticking
  const resumesAt = new Date(job.rateLimitResumesAt).getTime();
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((resumesAt - Date.now()) / 1000));
    $('#countdown').textContent = remaining;
    if (remaining <= 0) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
  };
  tick();
  state.countdownTimer = setInterval(tick, 250);
}

// ---------- Results table ----------

const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function loadPage(page) {
  const { total, items } = await api(`/inventory/jobs/${state.jobId}/results?offset=${page * PAGE_SIZE}&limit=${PAGE_SIZE}&filter=${state.filter}`);
  renderPager(total);

  $('#rows').innerHTML = items.map(({ product, variant }) => {
    const qtyClass = variant.quantity == null ? 'qty--none' : (variant.quantity === 0 ? 'qty--zero' : 'qty--exact');
    const qtyText = variant.quantity == null ? '—' : variant.quantity;
    return `
      <tr>
        <td class="title">
          <a href="${escapeHtml(product.url)}" target="_blank" rel="noopener">${escapeHtml(product.title)}</a>
          ${variant.title && variant.title !== 'Default Title' ? `<small>${escapeHtml(variant.title)}</small>` : ''}
        </td>
        <td>${escapeHtml(variant.sku ?? '—')}</td>
        <td>${money(variant.price)}</td>
        <td><span class="pill ${variant.available ? 'pill--in' : 'pill--out'}">${variant.available ? 'In stock' : 'Out of stock'}</span></td>
        <td class="num"><span class="qty ${qtyClass}">${qtyText}</span></td>
        <td><span class="src">${escapeHtml(variant.quantitySource ?? '')}</span></td>
      </tr>`;
  }).join('');
}

function renderPager(total) {
  const pager = $('#pager');
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  state.page = Math.min(state.page, pages - 1);
  const start = total === 0 ? 0 : state.page * PAGE_SIZE + 1;
  const end = Math.min(total, (state.page + 1) * PAGE_SIZE);
  pager.innerHTML = '';

  const step = (label, delta, title) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.disabled = state.page + delta < 0 || state.page + delta >= pages;
    btn.addEventListener('click', () => { state.page += delta; loadPage(state.page); });
    return btn;
  };
  const range = document.createElement('span');
  range.className = 'pager__range';
  range.textContent = `${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`;
  pager.append(step('‹', -1, 'Previous page'), range, step('›', 1, 'Next page'));
}

$$('.inv-filter button').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.filter = btn.dataset.filter;
    $$('.inv-filter button').forEach((b) => b.classList.toggle('is-active', b === btn));
    state.page = 0;
    loadPage(0);
  });
});

// ---------- History ----------

async function loadHistory() {
  const { jobs } = await api('/inventory/jobs');
  const list = $('#history');
  if (jobs.length === 0) {
    $('#history-delete-all').hidden = true;
    list.innerHTML = '<p style="color:var(--text-faint);font-size:0.76rem;margin:0;">No runs yet.</p>';
    return;
  }
  list.innerHTML = '';
  jobs.slice(0, 8).forEach((job) => {
    const row = document.createElement('div');
    row.className = 'inv-history__item';
    row.textContent = `${job.origin.replace(/^https?:\/\//, '')} — ${job.withExactQuantity} exact`;
    row.addEventListener('click', () => watchJob(job.id));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'inv-history__delete';
    del.textContent = '\u2715';
    del.title = 'Delete this run';
    del.setAttribute('aria-label', 'Delete this run');
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteRunById(job.id, job.status);
    });
    row.appendChild(del);
    list.appendChild(row);
  });
  $('#history-delete-all').hidden = false;
}

function forgetActiveRun() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  state.jobId = null;
  try { localStorage.removeItem('inventory.activeJobId'); } catch { /* ignore */ }
  $('#job-header').hidden = true;
  $('#progress-wrap').hidden = true;
  $('#results').hidden = true;
  $('#empty-state').hidden = false;
}

async function deleteRunById(jobId, status) {
  if (['queued', 'detecting', 'fetching', 'resolving'].includes(status)) {
    alert('This run is still going. Cancel it first, then delete it.');
    return;
  }
  if (!confirm('Delete this run and its saved results?')) return;
  try {
    await api(`/inventory/jobs/${jobId}`, { method: 'DELETE' });
    if (state.jobId === jobId) forgetActiveRun();
    await loadHistory();
  } catch (error) {
    alert(`Couldn't delete: ${error.message}`);
  }
}

$('#history-delete-all').addEventListener('click', async () => {
  if (!confirm('Delete ALL runs and their saved results? Running ones are kept.')) return;
  try {
    const { deleted, skippedRunning } = await api('/inventory/jobs', { method: 'DELETE' });
    if (state.jobId) {
      try { await api(`/inventory/jobs/${state.jobId}`); } catch { forgetActiveRun(); }
    }
    await loadHistory();
    if (skippedRunning > 0) alert(`Deleted ${deleted} run(s). ${skippedRunning} running run(s) were kept \u2014 cancel them to delete.`);
  } catch (error) {
    alert(`Couldn't delete: ${error.message}`);
  }
});

$('#cancel-btn').addEventListener('click', async () => {
  if (!state.jobId) return;
  try {
    await api(`/inventory/jobs/${state.jobId}/cancel`, { method: 'POST' });
    $('#cancel-btn').disabled = true;
  } catch (error) {
    alert(`Couldn't cancel: ${error.message}`);
  }
});

$('#resume-btn').addEventListener('click', async (event) => {
  if (!state.jobId) return;
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    await api(`/inventory/jobs/${state.jobId}/resume`, { method: 'POST' });
    watchJob(state.jobId);
  } catch (error) {
    alert(`Couldn't resume: ${error.message}`);
  } finally {
    btn.disabled = false;
  }
});

(async function reattachToLastJob() {
  let jobId = null;
  try { jobId = localStorage.getItem('inventory.activeJobId'); } catch { /* ignore */ }
  if (!jobId) return;
  try {
    await api(`/inventory/jobs/${jobId}`);
    watchJob(jobId);
  } catch {
    try { localStorage.removeItem('inventory.activeJobId'); } catch { /* ignore */ }
  }
})();

loadHistory();

// Esc hides the rate-limit dialog (the run keeps going; it reappears only for the next rate limit).
document.addEventListener('keydown', (event) => {
  const modal = $('#rate-modal');
  if (event.key === 'Escape' && !modal.hidden) {
    state.rateDismissed = true;
    modal.hidden = true;
  }
});
