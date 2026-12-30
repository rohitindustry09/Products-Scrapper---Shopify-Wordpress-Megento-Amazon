import { importStore, getSettings, dashboardUrl } from './api.js';

const MAX_RUNS = 30;

/** Saves one finished scrape in the extension's own storage and returns its id. */
async function saveRun({ url, products, unreadable }) {
  const id = String(Date.now());
  let host = url;
  try { host = new URL(url).hostname; } catch { /* keep raw */ }
  const run = { id, url, host, createdAt: new Date().toISOString(), unreadable: unreadable || 0, products };
  const { runs = [] } = await chrome.storage.local.get('runs');
  const kept = [{ id, host, url, createdAt: run.createdAt, count: products.length }, ...runs].slice(0, MAX_RUNS);
  const dropped = runs.slice(MAX_RUNS - 1).map((r) => `run:${r.id}`);
  await chrome.storage.local.set({ runs: kept, [`run:${id}`]: run });
  if (dropped.length) await chrome.storage.local.remove(dropped);
  return id;
}

const HANDLERS = {
  async 'import-store'(message) {
    const { jobId, count } = await importStore(message);
    const { serverUrl } = await getSettings();
    await chrome.tabs.create({ url: dashboardUrl(serverUrl, jobId) });
    return { jobId, count };
  },
  async 'save-run'(message) {
    const runId = await saveRun(message);
    await chrome.tabs.create({ url: chrome.runtime.getURL(`results.html?run=${runId}`) });
    return { runId };
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = HANDLERS[message?.type];
  if (!handler) return false;
  handler(message)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
