// Talks to the Store Scraper dashboard server (default http://localhost:4173). Shared by the popup and the background worker.

export const DEFAULT_SETTINGS = { serverUrl: 'http://localhost:4173', quick: false, amazonPages: 3, amazonDetails: false };

export async function getSettings() {
  const saved = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return { ...DEFAULT_SETTINGS, ...saved };
}

export const saveSettings = (patch) => chrome.storage.local.set(patch);

/** "localhost:4173/" -> "http://localhost:4173". Returns null if it isn't a usable http(s) address. */
export function normalizeServerUrl(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
    return url.origin;
  } catch {
    return null;
  }
}

async function call(serverUrl, path, options) {
  let response;
  try {
    response = await fetch(`${serverUrl}/api${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
  } catch {
    throw new Error(`Can't reach the dashboard at ${serverUrl}. Start it on that computer with "npm run dashboard".`);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The dashboard answered with an error (${response.status}).`);
  return data;
}

export async function checkServer(serverUrl) {
  try {
    await call(serverUrl, '/jobs');
    return true;
  } catch {
    return false;
  }
}

/** Starts a scrape on the dashboard and returns { jobId }. `body` is the same JSON the dashboard's own forms send. */
export async function startScrape(body) {
  const settings = await getSettings();
  const payload = { ...body };
  if (payload.platform !== 'amazon' && payload.quick === undefined) payload.quick = settings.quick;
  return call(settings.serverUrl, '/scrape', { method: 'POST', body: JSON.stringify(payload) });
}

/**
 * Asks the dashboard what a media export would contain (and checks the CSV / products / options are valid) without
 * downloading anything. `body` is { csv } or { url, products }, plus { positions, folder, format, quality, maxKb, width, height, mp, rename }.
 * Resolves to { products, images, selected, site, ... } or throws an Error with the dashboard's explanation.
 */
export async function previewMedia(body) {
  const { serverUrl } = await getSettings();
  return call(serverUrl, '/media/preview', { method: 'POST', body: JSON.stringify(body) });
}

/**
 * Starts the media ZIP download. The request is a plain form post into a hidden frame, so the browser saves the streamed
 * ZIP straight to disk: tens of thousands of images never have to fit in the extension's memory, and there is no size limit.
 * `fields` are the options; give either `csv` (the file's text) or `products` + `url`.
 */
export async function startMediaDownload({ fields, csv, products, url }) {
  const { serverUrl } = await getSettings();
  const frame = Object.assign(document.createElement('iframe'), { hidden: true, name: `media-download-${Date.now()}` });
  const form = Object.assign(document.createElement('form'), { method: 'POST', action: `${serverUrl}/api/media/convert`, target: frame.name, hidden: true });
  const add = (name, value) => {
    const input = Object.assign(document.createElement('textarea'), { name, value: String(value) });
    form.appendChild(input);
  };
  Object.entries(fields).forEach(([name, value]) => add(name, value));
  if (csv) add('csv', csv);
  else add('payload', JSON.stringify({ url, products }));
  document.body.append(frame, form);
  form.submit();
  // The download keeps going after the form is gone; clean the helper nodes up once it has had time to start.
  setTimeout(() => { form.remove(); frame.remove(); }, 60_000);
}

export const dashboardUrl = (serverUrl, jobId) => `${serverUrl}/?job=${encodeURIComponent(jobId)}`;

/** Hands products the extension read straight from a website over to the dashboard as a finished job. */
export async function importProducts({ url, products, unreadable }) {
  const settings = await getSettings();
  return call(settings.serverUrl, '/import', { method: 'POST', body: JSON.stringify({ url, products, unreadable }) });
}

/** Hands a whole Shopify store's product list (read by store-import.js) to the dashboard. */
export async function importStore({ url, products }) {
  const settings = await getSettings();
  return call(settings.serverUrl, '/import/shopify', { method: 'POST', body: JSON.stringify({ url, products }) });
}
