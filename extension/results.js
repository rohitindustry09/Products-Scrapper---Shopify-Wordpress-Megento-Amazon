import { previewMedia, startMediaDownload } from './api.js';

const $ = (id) => document.getElementById(id);
const runId = new URLSearchParams(location.search).get('run');
let run = null;
let allRuns = [];
let lastRemoved = null; // { product, index } of the most recent x, for Undo

// ------------------------------------------------------------ helpers
const csvCell = (v) => (v == null ? '' : /[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const stripHtml = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const slug = (t) => String(t || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'product';
const unique = (list) => [...new Set(list || [])];
const fieldsText = (p) => (p.customFields || []).map((f) => `${f.label}: ${f.value}`).join('\n');

function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ------------------------------------------------------------ CSV exports
function buildCsv(products) {
  const head = ['platform', 'productId', 'name', 'url', 'sku', 'price', 'compareAtPrice', 'availability', 'vendor', 'categories', 'tags', 'shortDescription', 'description', 'imageCount', 'images', 'customFields'];
  const rows = products.map((p) => [p.platform, p.productId, p.name, p.url, p.sku, p.price, p.compareAtPrice, p.availability, p.vendor,
    (p.categories || []).join(' | '), (p.tags || []).join(' | '), p.shortDescription, stripHtml(p.descriptionHtml),
    (p.images || []).length, (p.images || []).join(' | '), fieldsText(p)]);
  return `﻿${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const METAFIELD = 'Additional Details (product.metafields.custom.additional_details)';
const SHOPIFY_HEADER = ['Handle', 'Title', 'Body (HTML)', 'Vendor', 'Product Category', 'Type', 'Tags', 'Published', 'Option1 Name', 'Option1 Value', 'Option1 Linked To', 'Option2 Name', 'Option2 Value', 'Option2 Linked To', 'Option3 Name', 'Option3 Value', 'Option3 Linked To', 'Variant SKU', 'Variant Grams', 'Variant Inventory Tracker', 'Variant Inventory Qty', 'Variant Inventory Policy', 'Variant Fulfillment Service', 'Variant Price', 'Variant Compare At Price', 'Variant Requires Shipping', 'Variant Taxable', 'Unit Price Total Measure', 'Unit Price Total Measure Unit', 'Unit Price Base Measure', 'Unit Price Base Measure Unit', 'Variant Barcodes', 'Image Src', 'Image Position', 'Image Alt Text', 'Gift Card', 'SEO Title', 'SEO Description', METAFIELD, 'Variant Image', 'Variant Weight Unit', 'Variant Tax Code', 'Cost per item', 'Status'];
const MAX_IMAGES = 250; // Shopify's own per-product media limit

function buildShopifyCsv(products) {
  const blank = () => SHOPIFY_HEADER.map(() => '');
  const set = (row, name, v) => { row[SHOPIFY_HEADER.indexOf(name)] = v; };
  const money = (v) => (typeof v === 'number' ? v.toFixed(2) : '');
  const rows = products.flatMap((p) => {
    const handle = slug(p.slug || p.name);
    const images = (p.images || []).slice(0, MAX_IMAGES);
    const main = blank();
    set(main, 'Handle', handle); set(main, 'Title', p.name); set(main, 'Body (HTML)', p.descriptionHtml || '');
    set(main, 'Vendor', p.vendor || '');
    set(main, 'Tags', (p.tags && p.tags.length ? p.tags : (p.categories || []).map((c) => c.toLowerCase())).join(', '));
    set(main, 'Published', 'true'); set(main, 'Option1 Name', 'Title'); set(main, 'Option1 Value', 'Default Title');
    set(main, 'Variant SKU', p.sku || ''); set(main, 'Variant Grams', '0.0'); set(main, 'Variant Inventory Tracker', 'shopify');
    set(main, 'Variant Inventory Policy', 'deny'); set(main, 'Variant Fulfillment Service', 'manual');
    set(main, 'Variant Price', money(p.price)); set(main, 'Variant Compare At Price', money(p.compareAtPrice));
    set(main, 'Variant Requires Shipping', 'true'); set(main, 'Variant Taxable', 'true');
    set(main, 'Image Src', images[0] || ''); set(main, 'Image Position', images.length ? '1' : ''); set(main, 'Gift Card', 'false');
    set(main, METAFIELD, fieldsText(p)); set(main, 'Variant Weight Unit', 'kg'); set(main, 'Status', 'active');
    const extra = images.slice(1).map((src, i) => { const r = blank(); set(r, 'Handle', handle); set(r, 'Image Src', src); set(r, 'Image Position', String(i + 2)); return r; });
    return [main, ...extra];
  });
  return `﻿${[SHOPIFY_HEADER, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ------------------------------------------------------------ media ZIP (stored, no compression)
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (bytes) => { let c = 0xffffffff; for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function makeZip(files) { // files: [{ name, bytes }]
  const enc = new TextEncoder(); const parts = []; const central = []; let offset = 0; let centralSize = 0;
  files.forEach(({ name, bytes }) => {
    const n = enc.encode(name); const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint32(14, crc, true); local.setUint32(18, bytes.length, true); local.setUint32(22, bytes.length, true); local.setUint16(26, n.length, true);
    parts.push(local, n, bytes);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, bytes.length, true); c.setUint32(24, bytes.length, true); c.setUint16(28, n.length, true); c.setUint32(42, offset, true);
    central.push(c, n);
    centralSize += 46 + n.length;
    offset += 30 + n.length + bytes.length;
  });
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

const safeName = (t) => String(t || '').replace(/[\u0000-\u001f]/g, ' ').replace(/[\/\\:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[\s.\-]+$/, '');

function parsePositions(text) {
  const v = String(text || 'all').trim().toLowerCase();
  if (!v || v === 'all') return null;
  const nums = v.split(',').map((x) => Number(x.trim()));
  return nums.some((n) => !Number.isInteger(n) || n < 1) ? 'invalid' : new Set(nums);
}

function planMedia(positions) {
  const used = new Map(); const tasks = [];
  run.products.forEach((p, i) => {
    const base = ($('folder').value === 'title' && safeName(p.name)) || safeName(p.sku) || `product-${i + 1}`;
    const n = (used.get(base.toLowerCase()) || 0) + 1; used.set(base.toLowerCase(), n);
    const folder = n === 1 ? base : `${base} (${n})`;
    unique(p.images).forEach((src, k) => {
      if (positions && !positions.has(k + 1)) return;
      let ext = 'jpg';
      try { ext = ((new URL(src, run.url).pathname.match(/\.(jpe?g|png|webp|gif|avif)$/i) || [])[1] || 'jpg').toLowerCase(); } catch { /* default */ }
      tasks.push({ src, name: `${run.host}/${folder}/${k + 1}.${ext}` });
    });
  });
  return tasks;
}

// ------------------------------------------------------------ optional conversion (done by the dashboard)
const LOSSLESS = new Set(['png', 'gif', 'tiff']);
let csvText = null; // text of a CSV chosen as the source instead of the stored run

/** The conversion options as the dashboard expects them, or null when nothing is being converted. */
function conversionOptions() {
  const format = $('mcFormat').value;
  const maxKb = $('mcMaxKb').value.trim();
  const width = $('mcWidth').value.trim();
  const height = $('mcHeight').value.trim();
  const rename = $('mcRename').value.trim();
  const shrink = $('mcMp').checked;
  const resize = Boolean(width && height);
  if (format === 'original' && !maxKb && !resize && !rename && !shrink) return null;
  const options = {};
  if (format !== 'original') { options.format = format; options.quality = Number($('mcQuality').value); }
  if (maxKb) options.maxKb = Number(maxKb);
  if (resize) { options.width = Number(width); options.height = Number(height); }
  if (shrink) options.mp = '1';
  if (rename) options.rename = rename;
  return options;
}

function conversionProblem() {
  return Boolean($('mcWidth').value.trim()) !== Boolean($('mcHeight').value.trim()) ? 'Enter both a width and a height for a custom size, or clear both.' : '';
}

function syncConversionNote() {
  const format = $('mcFormat').value;
  $('mcQuality').disabled = format === 'original' || format === 'png' || format === 'gif';
  $('mcQualityValue').textContent = $('mcQuality').value;
  const notes = [];
  if (format === 'original' && !conversionOptions()) notes.push(csvText ? 'Images are zipped exactly as the store serves them.' : 'Images are downloaded straight by the browser, exactly as the store serves them.');
  else if (LOSSLESS.has(format)) notes.push(`${format.toUpperCase()} output ignores the max size limit.`);
  else if (format === 'jpg' || format === 'jpeg') notes.push('Transparent areas are filled white when saving as JPG/JPEG.');
  $('mcNote').textContent = conversionProblem() || notes.join(' ');
}

/**
 * Exports through the dashboard: the stored run's products or a chosen CSV, with any conversion options.
 * The dashboard checks the request first (so a bad CSV is explained here), then the browser streams the ZIP to disk.
 */
async function exportViaDashboard(options) {
  const fields = { positions: String($('positions').value || 'all').trim() || 'all', folder: $('folder').value, ...(options || {}) };
  const source = csvText
    ? { csv: csvText }
    : { url: run.url, products: run.products.map((p) => ({ name: p.name, sku: p.sku, productId: p.productId, slug: p.slug, images: unique(p.images) })) };
  $('mediaGo').disabled = true;
  $('mediaMsg').textContent = 'Checking with the dashboard…';
  try {
    const info = await previewMedia({ ...source, ...fields });
    await startMediaDownload({ fields, ...source });
    $('mediaMsg').textContent = `Download started: ${info.selected.toLocaleString()} images from ${info.products.toLocaleString()} products, saved as ${info.site}-media.zip by your browser. The dashboard fetches every image first, so it can take a while; keep it running.`;
  } catch (e) {
    $('mediaMsg').textContent = e.message;
  } finally {
    $('mediaGo').disabled = false;
  }
}

/** Choosing a CSV makes it the source of the export; clearing it goes back to the stored run. */
function setCsvSource(name, text) {
  csvText = text;
  $('csvInfo').textContent = text ? `Using ${name}: images from every row of the file.` : '';
  $('csvClear').hidden = !text;
  syncConversionNote();
}

async function pickCsv(file) {
  $('mediaMsg').textContent = 'Reading the CSV…';
  try {
    const text = await file.text();
    const info = await previewMedia({ csv: text, positions: 'all', folder: 'sku' });
    setCsvSource(`${file.name} (${info.products.toLocaleString()} products, ${info.images.toLocaleString()} images)`, text);
    $('mediaMsg').textContent = '';
  } catch (e) {
    setCsvSource('', null);
    $('mediaMsg').textContent = e.message;
  }
}

async function exportMedia() {
  const positions = parsePositions($('positions').value);
  if (positions === 'invalid') { $('mediaMsg').textContent = 'Positions must be "all" or numbers like 1,2,3.'; return; }
  const problem = conversionProblem();
  if (problem) { $('mediaMsg').textContent = problem; return; }
  const options = conversionOptions();
  if (csvText || options) { await exportViaDashboard(options); return; }
  const granted = await chrome.permissions.request({ origins: ['https://*/*', 'http://*/*'] });
  if (!granted) { $('mediaMsg').textContent = 'Image download needs permission to reach the image servers.'; return; }

  const tasks = planMedia(positions);
  const files = []; const failed = []; let cursor = 0; let done = 0;
  const lane = async () => {
    while (cursor < tasks.length) {
      const t = tasks[cursor]; cursor += 1;
      try {
        const r = await fetch(t.src);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        files.push({ name: t.name, bytes: new Uint8Array(await r.arrayBuffer()) });
      } catch (e) { failed.push(`${t.src} (${e.message})`); }
      done += 1; $('mediaMsg').textContent = `Downloading ${done} / ${tasks.length}…`;
    }
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  if (failed.length) files.push({ name: `${run.host}/_failed-downloads.txt`, bytes: new TextEncoder().encode(failed.join('\n')) });
  if (!files.length) { $('mediaMsg').textContent = 'No images to download.'; return; }
  download(`${run.host}-media.zip`, makeZip(files), 'application/zip');
  $('mediaMsg').textContent = `Done: ${tasks.length - failed.length} images${failed.length ? `, ${failed.length} failed (listed in the ZIP)` : ''}.`;
}

// ------------------------------------------------------------ rendering
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const safeUrl = (u) => (/^https?:/i.test(u) ? u : '#');

function render() {
  const q = $('search').value.trim().toLowerCase();
  const list = run.products.map((p, i) => ({ p, i })).filter(({ p }) => !q || [p.name, p.sku, p.vendor].some((v) => String(v || '').toLowerCase().includes(q)));
  $('grid').innerHTML = list.map(({ p, i }) => `
    <article class="card"><button class="x" data-remove="${i}" title="Remove this product from the list" aria-label="Remove ${esc(p.name)} from the list"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>${p.images && p.images[0] ? `<img src="${esc(safeUrl(p.images[0]))}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <div class="b"><a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.name)}</a>
        <div class="meta">${p.price != null ? `${esc(p.currency || '')} ${esc(p.price)}` : ''} ${p.sku ? `· ${esc(p.sku)}` : ''} · ${(p.images || []).length} images</div>
        ${(p.customFields || []).length ? `<details><summary>${p.customFields.length} fields</summary>${p.customFields.map((f) => `<div><b>${esc(f.label)}:</b> ${esc(f.value)}</div>`).join('')}</details>` : ''}
      </div></article>`).join('') || '<p>No matching products.</p>';
}

const imageTotal = () => run.products.reduce((sum, p) => sum + (p.images || []).length, 0);
const subText = () => `${run.products.length.toLocaleString()} products · ${imageTotal().toLocaleString()} images${run.unreadable ? ` · ${run.unreadable} unreadable` : ''} · ${new Date(run.createdAt).toLocaleString()}`;

/** Saves the run (and its product count in the run list) after products were removed or put back. */
async function saveRun() {
  allRuns = allRuns.map((r) => (r.id === run.id ? { ...r, count: run.products.length } : r));
  await chrome.storage.local.set({ [`run:${run.id}`]: run, runs: allRuns });
  $('sub').textContent = subText();
  await showRuns(allRuns);
  render();
}

/** The round x on a card: drops an accidentally listed product from this run, with Undo. */
async function removeProduct(index) {
  const [product] = run.products.splice(index, 1);
  if (!product) return;
  lastRemoved = { product, index };
  $('removeText').textContent = `Removed "${product.name}".`;
  $('removeNote').hidden = false;
  await saveRun();
}

async function undoRemove() {
  if (!lastRemoved) return;
  run.products.splice(Math.min(lastRemoved.index, run.products.length), 0, lastRemoved.product);
  lastRemoved = null;
  $('removeNote').hidden = true;
  await saveRun();
}

async function showRuns(runs) {
  $('runs').innerHTML = runs.length
    ? `<h2>Previous runs</h2>${runs.map((r) => `<a href="results.html?run=${esc(r.id)}">${esc(r.host)} · ${r.count} products · ${esc(new Date(r.createdAt).toLocaleString())}</a>`).join('')}`
    : '';
}

function wireMedia() {
  $('media').addEventListener('input', syncConversionNote);
  $('csvFile').addEventListener('change', (event) => { const file = event.target.files[0]; event.target.value = ''; if (file) pickCsv(file); });
  $('csvClear').addEventListener('click', () => setCsvSource('', null));
  $('mediaGo').addEventListener('click', () => exportMedia().catch((e) => { $('mediaMsg').textContent = e.message; }));
  syncConversionNote();
}

async function init() {
  const { runs = [] } = await chrome.storage.local.get('runs');
  allRuns = runs;
  await showRuns(runs);
  const id = runId || (runs[0] && runs[0].id);
  const stored = id ? (await chrome.storage.local.get(`run:${id}`))[`run:${id}`] : null;
  if (!stored) {
    $('sub').textContent = 'No results yet. Open a store, click the extension, and scrape. You can still download images from a CSV file below.';
    ['search', 'csv', 'shopify', 'del', 'mediaBtn'].forEach((id) => { $(id).hidden = true; });
    $('media').hidden = false;
    wireMedia();
    return;
  }
  run = stored;
  $('title').textContent = run.host;
  $('sub').textContent = subText();
  render();
  $('grid').addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove]');
    if (button) removeProduct(Number(button.dataset.remove)).catch((e) => { $('removeText').textContent = e.message; $('removeNote').hidden = false; });
  });
  $('undo').addEventListener('click', () => undoRemove().catch(() => {}));
  $('search').addEventListener('input', render);
  $('csv').addEventListener('click', () => download(`${run.host}-products.csv`, buildCsv(run.products), 'text/csv;charset=utf-8'));
  $('shopify').addEventListener('click', () => download(`${run.host}-shopify-import.csv`, buildShopifyCsv(run.products), 'text/csv;charset=utf-8'));
  $('mediaBtn').addEventListener('click', () => { $('media').hidden = !$('media').hidden; });
  wireMedia();
  $('del').addEventListener('click', async () => {
    if (!confirm('Delete this run from the extension?')) return;
    await chrome.storage.local.set({ runs: allRuns.filter((r) => r.id !== run.id) });
    await chrome.storage.local.remove(`run:${run.id}`);
    location.href = 'results.html';
  });
}
init();
