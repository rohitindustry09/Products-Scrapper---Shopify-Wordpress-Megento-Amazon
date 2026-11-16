import { getSettings, startScrape, importProducts, dashboardUrl } from './api.js';

// Both actions come from the on-page bar (the popup is already closed by then), so this worker talks to the
// dashboard and opens it on the new job.
async function openJob(jobId) {
  const { serverUrl } = await getSettings();
  await chrome.tabs.create({ url: dashboardUrl(serverUrl, jobId) });
}

const HANDLERS = {
  // A known store type (Shopify / WooCommerce / Magento / Amazon): the dashboard scrapes the chosen product links.
  async 'scrape-selection'(message) {
    const containerClasses = String(message.containerClasses || '');
    // Custom fields are skipped by Quick mode, so a container class always means a full read.
    const { jobId } = await startScrape({ platform: message.platform, urls: message.urls, containerClasses, quick: containerClasses ? false : undefined });
    await openJob(jobId);
    return { jobId };
  },
  // Any other website: the page already read the products; the dashboard just stores them as a job.
  async 'import-products'(message) {
    const { jobId } = await importProducts({ url: message.url, products: message.products, unreadable: message.unreadable });
    await openJob(jobId);
    return { jobId };
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = HANDLERS[message?.type];
  if (!handler) return false;

  handler(message)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true; // keep the channel open for the async response
});
