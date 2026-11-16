import archiver from 'archiver';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXTENSION_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
const FOLDER_NAME = 'store-scraper-extension';
const DEFAULT_SERVER = 'http://localhost:4173';
const DEFAULT_ORIGINS = new Set([DEFAULT_SERVER, 'http://127.0.0.1:4173']);

async function listFiles(dir, prefix = '') {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(path.join(dir, entry.name), relative)));
    else files.push(relative);
  }
  return files;
}

/** The address this dashboard is being reached at (honours a reverse proxy's forwarded protocol), or null. */
function requestOrigin(req) {
  const proto = String(req.get('x-forwarded-proto') ?? req.protocol).split(',')[0].trim();
  try {
    const url = new URL(`${proto}://${req.get('host')}`);
    return /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Streams the browser extension as a ZIP. When the dashboard is reached somewhere other than the default
 * localhost address (e.g. a hosted copy), the ZIP is pointed at that address and given permission to reach it,
 * so the extension works straight after install without any settings.
 */
export async function streamExtensionZip(req, res) {
  const origin = requestOrigin(req);
  const retarget = origin && !DEFAULT_ORIGINS.has(origin) ? origin : null;

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (error) => {
    console.error('Extension ZIP failed:', error.message);
    if (!res.headersSent) res.status(500).json({ error: 'Could not build the extension ZIP.' });
    else res.end();
  });

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${FOLDER_NAME}.zip"`);
  archive.pipe(res);

  for (const file of await listFiles(EXTENSION_DIR)) {
    const fullPath = path.join(EXTENSION_DIR, file);
    let content = await readFile(fullPath);

    if (retarget && file === 'api.js') {
      content = Buffer.from(content.toString('utf8').replace(`serverUrl: '${DEFAULT_SERVER}'`, `serverUrl: ${JSON.stringify(retarget)}`));
    }
    if (retarget && file === 'manifest.json') {
      const manifest = JSON.parse(content.toString('utf8'));
      manifest.host_permissions = [...new Set([...manifest.host_permissions, `${retarget}/*`])];
      content = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    }
    archive.append(content, { name: `${FOLDER_NAME}/${file}` });
  }
  await archive.finalize();
}
