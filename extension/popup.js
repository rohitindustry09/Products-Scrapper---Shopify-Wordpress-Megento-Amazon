import { getSettings, saveSettings, normalizeServerUrl, checkServer, startScrape, dashboardUrl, DEFAULT_SETTINGS } from './api.js';

const $ = (id) => document.getElementById(id);
const LABELS = { shopify: 'Shopify store', wordpress: 'WooCommerce store', magento: 'Magento store', amazon: 'Amazon', generic: 'Website' };
const PAGE_TYPES = { product: 'a product page', collection: 'a product list', search: 'a search page', home: 'the home page', other: 'a page' };
const DEFAULT_ORIGINS = new Set(['http://localhost:4173', 'http://127.0.0.1:4173']);

let settings = { ...DEFAULT_SETTINGS };
let tab = null;
let info = null;

function say(text, tone = '') {
  const el = $('msg');
  el.textContent = text;
  el.className = `msg ${tone}`.trim();
}

const platformNow = () => ($('platform').value === 'auto' ? (info && info.platform) || 'generic' : $('platform').value);

/** What the main button does for this site type and page type. */
function planFor(platform) {
  const type = info ? info.pageType : 'other';
  const count = info ? info.productCount : 0;
  const known = platform !== 'generic';

  if (platform === 'amazon') {
    if (type === 'search') return { label: 'Scrape these results', run: () => runKnown({ platform, mode: 'keywords', keywords: tab.url, maxPages: Number($('pages').value) || 3, fetchDetails: $('details').checked }) };
    if (type === 'product') return { label: 'Scrape this product', run: () => runKnown({ platform, urls: [tab.url] }) };
    return { hint: 'Open an Amazon search results page or a product page, or select products.' };
  }
  if (known) {
    if (type === 'collection') return { label: 'Scrape this collection', run: () => runKnown({ platform, mode: 'url', url: tab.url }) };
    if (type === 'product') return { label: 'Scrape this product', run: () => runKnown({ platform, urls: [tab.url] }) };
    if (type === 'home') return { hint: 'Open a collection or category page, or scrape the entire store.' };
    return { hint: 'Open a collection or category page, or select products on the page.' };
  }
  if (type === 'product') return { label: 'Scrape this product', run: () => runInPage({ pages: 1 }) };
  if (count >= 2) return { label: `Scrape the ${count} products here`, run: () => runInPage({ pages: Number($('pages').value) || 1 }) };
  return { hint: 'No products found on this page. Open a product list or a product page.' };
}

function render() {
  const platform = platformNow();
  const known = platform !== 'generic';
  const plan = planFor(platform);

  $('site').textContent = info ? new URL(info.url).hostname : 'This page';
  const detected = info && info.platform ? LABELS[info.platform] : 'Website';
  $('what').textContent = info
    ? `${detected} · ${PAGE_TYPES[info.pageType] || 'a page'}${info.productCount ? ` · ${info.productCount} products visible` : ''}`
    : "Can't read this page.";

  const page = $('btn-page');
  page.disabled = !plan.run;
  page.textContent = plan.label || 'Scrape this page';
  $('hint').textContent = info ? (plan.hint || '') : '';
  $('btn-select').disabled = !info;
  $('btn-store').hidden = !(known && platform !== 'amazon' && info);

  $('row-pages').hidden = !info || !(platform === 'amazon' || !known);
  $('pages-label').textContent = platform === 'amazon' ? 'Result pages (1–7)' : 'Pages to scan (follows "Next")';
  $('row-details').hidden = platform !== 'amazon';
  $('row-quick').hidden = platform === 'amazon' || !known;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** The dashboard comes from where the extension was downloaded: show it as status, not as something to fill in. */
function showServer() {
  let host = settings.serverUrl;
  let local = false;
  try {
    const url = new URL(settings.serverUrl);
    host = url.host;
    local = LOCAL_HOSTS.has(url.hostname);
  } catch { /* keep the raw text */ }
  $('server-summary').textContent = `Dashboard: ${host}`;
  $('server-hint').textContent = local
    ? 'The dashboard must be running on this computer: npm run dashboard'
    : 'Set automatically from the dashboard this extension was downloaded from. Change it only if the dashboard moves.';
}

function runKnown(body) {
  // Everything is read live in the page; results open in the extension's own results page.
  if (body.urls) return runInPage({ urls: body.urls });
  runInPage({ pages: body.mode === 'store' ? 50 : (Number($('pages').value) || 1) });
}

function runInPage(options) {
  chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (opts) => window.__ssScraper.scrapeGeneric(opts), args: [options] })
    .then(() => window.close())
    .catch((error) => say(`Couldn't start on this page: ${error.message}`, 'bad'));
}

async function readPage() {
  if (!tab || !/^https?:/i.test(tab.url || '')) {
    say('Open a website first. Browser pages and the Web Store can\'t be scraped.', 'bad');
    return;
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__ssScraper.detect() });
    info = result;
  } catch {
    say("This page can't be read (the browser blocks extensions here).", 'bad');
  }
}

async function init() {
  settings = await getSettings();
  $('quick').checked = settings.quick;
  $('details').checked = settings.amazonDetails;
  $('pages').value = settings.amazonPages;
  $('server').value = settings.serverUrl;
  showServer();

  checkServer(settings.serverUrl).then((ok) => {
    $('server-dot').className = `dot ${ok ? 'ok' : 'bad'}`;
    $('server-dot').title = ok ? 'Dashboard connected' : `Can't reach the dashboard at ${settings.serverUrl}`;
    if (!ok) say(`Can't reach the dashboard at ${settings.serverUrl}. Start it with "npm run dashboard".`, 'bad');
  });

  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await readPage();
  render();
}

$('platform').addEventListener('change', render);
$('quick').addEventListener('change', () => saveSettings({ quick: $('quick').checked }));
$('details').addEventListener('change', () => saveSettings({ amazonDetails: $('details').checked }));
$('pages').addEventListener('change', () => saveSettings({ amazonPages: Math.min(Math.max(Number($('pages').value) || 1, 1), 7) }));

$('btn-page').addEventListener('click', () => planFor(platformNow()).run?.());

$('btn-select').addEventListener('click', async () => {
  const platform = platformNow();
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (p) => window.__ssScraper.startSelection(p), args: [platform === 'generic' ? 'generic' : platform] });
    window.close();
  } catch (error) {
    say(`Couldn't start selecting: ${error.message}`, 'bad');
  }
});

async function importWholeStore() {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['store-import.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.__ssStore.run(); } });
    window.close();
  } catch (error) {
    say(`Couldn't start on this page: ${error.message}`, 'bad');
  }
}

$('btn-store').addEventListener('click', () => {
  if (platformNow() === 'shopify') {
    if (confirm(`Send the ENTIRE store (${info.origin}) to your dashboard? Keep this tab open until it finishes.`)) importWholeStore();
    return;
  }
  if (!confirm(`Scrape the ENTIRE ${LABELS[platformNow()]} (${info.origin})? Large stores can take many minutes.`)) return;
  runKnown({ platform: platformNow(), mode: 'store', url: info.origin });
});

$('save').addEventListener('click', async () => {
  const serverUrl = normalizeServerUrl($('server').value);
  if (!serverUrl) { say('That address is not valid. Example: http://localhost:4173', 'bad'); return; }
  if (!DEFAULT_ORIGINS.has(serverUrl)) {
    const granted = await chrome.permissions.request({ origins: [`${serverUrl}/*`] });
    if (!granted) { say('Permission to reach that address was not granted.', 'bad'); return; }
  }
  await saveSettings({ serverUrl });
  settings.serverUrl = serverUrl;
  $('server').value = serverUrl;
  showServer();
  const ok = await checkServer(serverUrl);
  $('server-dot').className = `dot ${ok ? 'ok' : 'bad'}`;
  say(ok ? 'Saved. Dashboard connected.' : `Saved, but the dashboard isn't answering at ${serverUrl}.`, ok ? 'ok' : 'bad');
});

init();
