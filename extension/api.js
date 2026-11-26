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
 * Asks the dashboard to download, convert and zip product images (format, quality, size cap, resize, rename), then
 * returns the finished ZIP as a Blob. `payload` is { url, products, positions, folder, format, quality, maxKb, width, height, mp, rename }.
 */
export async function convertMedia(payload, { signal } = {}) {
  const { serverUrl } = await getSettings();
  let response;
  try {
    response = await fetch(`${serverUrl}/api/media/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(`Can't reach the dashboard at ${serverUrl}. Start it on that computer with "npm run dashboard".`);
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `The dashboard answered with an error (${response.status}).`);
  }
  return response.blob();
}

export const dashboardUrl = (serverUrl, jobId) => `${serverUrl}/?job=${encodeURIComponent(jobId)}`;

/** Hands products the extension read straight from a website over to the dashboard as a finished job. */
export async function importProducts({ url, products, unreadable }) {
  const settings = await getSettings();
  return call(settings.serverUrl, '/import', { method: 'POST', body: JSON.stringify({ url, products, unreadable }) });
}
