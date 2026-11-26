import archiver from 'archiver';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

// Resolved from the project root: bundled server code has no useful import.meta.url.
const EXTENSION_DIR = path.join(process.cwd(), 'extension');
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
export function requestOrigin(headers, fallbackProtocol = 'http') {
  const proto = String(headers.get('x-forwarded-proto') ?? fallbackProtocol).split(',')[0].trim();
  try {
    const url = new URL(`${proto}://${headers.get('host')}`);
    return /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Writes the browser extension as a ZIP into `out` (a Node writable). When the dashboard is reached somewhere
 * other than the default localhost address (e.g. a hosted copy), the ZIP is pointed at that address and given
 * permission to reach it, so the extension works straight after install without any settings.
 */
export async function streamExtensionZip(origin, out) {
  const retarget = origin && !DEFAULT_ORIGINS.has(origin) ? origin : null;

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (error) => {
    console.error('Extension ZIP failed:', error.message);
    out.destroy(error);
  });
  archive.pipe(out);

  for (const file of await listFiles(EXTENSION_DIR)) {
    const fullPath = path.join(EXTENSION_DIR, file);
    let content = await readFile(fullPath);

    if (retarget && file === 'api.js') {
      content = Buffer.from(content.toString('utf8').replace(`serverUrl: '${DEFAULT_SERVER}'`, `serverUrl: ${JSON.stringify(retarget)}`));
    }
    if (retarget && file === 'manifest.json') {
      const manifest = JSON.parse(content.toString('utf8'));
      manifest.host_permissions = [...new Set([...manifest.host_permissions, `${retarget}/*`])];
      content = Buffer.from(`${JSON.stringify(manifest, null, 2)}
`);
    }
    archive.append(content, { name: `${FOLDER_NAME}/${file}` });
  }
  await archive.finalize();
}
