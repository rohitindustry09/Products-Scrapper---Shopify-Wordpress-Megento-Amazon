/**
 * Photos the user adds from their computer on the Arrange page. They are kept per job in output/uploads/ and are
 * addressed as /api/jobs/<job>/uploads/<name>; only addresses of exactly that shape ever map to a file.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const UPLOADS_DIR = path.join(process.cwd(), 'output', 'uploads');
const EXTENSIONS = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif', heif: 'avif' };
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };
const NAME = /^[a-f0-9]{16}\.(jpg|png|webp|gif|avif)$/;
const URL_SHAPE = /^\/api\/jobs\/([A-Za-z0-9-]+)\/uploads\/([a-f0-9]{16}\.(?:jpg|png|webp|gif|avif))$/;

export const uploadUrl = (jobId, name) => `/api/jobs/${jobId}/uploads/${name}`;
export const isUploadOf = (url, jobId) => typeof url === 'string' && URL_SHAPE.exec(url)?.[1] === jobId;
export const uploadType = (name) => TYPES[name.split('.').pop()];

/** The file behind an upload address, or null for any other address. */
export function uploadPath(url) {
  const match = URL_SHAPE.exec(url);
  return match ? path.join(UPLOADS_DIR, match[1], match[2]) : null;
}

/** Returns { url } or { error }. */
export async function saveUpload(jobId, bytes) {
  if (!bytes || bytes.length === 0) return { error: 'Choose a JPG, PNG, WebP, GIF or AVIF photo under 20 MB.' };
  if (bytes.length > MAX_UPLOAD_BYTES) return { error: 'The photo is larger than 20 MB.' };
  const unsupported = { error: 'Choose a JPG, PNG, WebP, GIF or AVIF photo.' };
  let meta;
  let stored = bytes;
  try {
    meta = await sharp(bytes).metadata();
    if (!EXTENSIONS[meta.format] || (meta.format === 'heif' && meta.compression !== 'av1')) return unsupported;
    // Phone photos are often stored sideways with a "rotate me" flag, which the ZIP conversion would lose.
    if (meta.orientation > 1) stored = await sharp(bytes).rotate().toFormat(meta.format, { quality: 95 }).toBuffer();
  } catch {
    return unsupported;
  }
  const name = `${createHash('sha1').update(stored).digest('hex').slice(0, 16)}.${EXTENSIONS[meta.format]}`;
  const url = uploadUrl(jobId, name);
  await mkdir(path.dirname(uploadPath(url)), { recursive: true });
  await writeFile(uploadPath(url), stored);
  return { url };
}

export async function readUpload(jobId, name) {
  const file = NAME.test(name) ? uploadPath(uploadUrl(jobId, name)) : null;
  if (!file) return null;
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export const deleteUploads = (jobId) => rm(path.join(UPLOADS_DIR, path.basename(jobId)), { recursive: true, force: true });
export const deleteAllUploads = () => rm(UPLOADS_DIR, { recursive: true, force: true });
