import sharp from 'sharp';

/**
 * Server-side image conversion for the media export. Mirrors the options of the
 * Web-Editor "Media Format Converter": output format, quality, max file size,
 * 25-megapixel cap, exact custom size and a rename pattern.
 */

export const MEGAPIXEL_LIMIT = 25_000_000;
const MIN_QUALITY = 35;
const SIZE_SEARCH_STEPS = 3;
const DEFAULT_QUALITY = 80;
const MAX_DIMENSION = 20_000;
const MAX_RENAME_LENGTH = 120;

/** Output formats offered to the user -> encoder + file extension. */
const FORMATS = {
  jpg: { encoder: 'jpeg', ext: 'jpg' },
  jpeg: { encoder: 'jpeg', ext: 'jpeg' },
  png: { encoder: 'png', ext: 'png' },
  webp: { encoder: 'webp', ext: 'webp' },
  avif: { encoder: 'avif', ext: 'avif' },
  tiff: { encoder: 'tiff', ext: 'tiff' },
  gif: { encoder: 'gif', ext: 'gif' },
};

/** What sharp reports for a source -> the extension to keep when re-encoding "as original". */
const SOURCE_FORMATS = { jpeg: 'jpg', png: 'png', webp: 'webp', avif: 'avif', tiff: 'tiff', gif: 'gif' };

// Lossless or palette formats: a quality slider (and a size cap) can't shrink them.
const LOSSLESS = new Set(['png', 'gif', 'tiff']);

export const FORMAT_CHOICES = Object.keys(FORMATS);

export const NO_CONVERSION = Object.freeze({
  format: 'original',
  quality: DEFAULT_QUALITY,
  maxBytes: null,
  capMegapixels: false,
  resize: null,
  renamePattern: '',
});

const toInt = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : NaN;
};

/**
 * Reads the conversion options out of a query string. Returns the settings, or
 * `{ error }` when a value is out of range. Missing options mean "leave as is".
 */
export function parseConversion(query = {}) {
  const format = String(query.format ?? 'original').toLowerCase();
  if (format !== 'original' && !FORMATS[format]) {
    return { error: `format must be "original" or one of: ${FORMAT_CHOICES.join(', ')}.` };
  }

  const quality = query.quality === undefined || query.quality === '' ? DEFAULT_QUALITY : toInt(query.quality);
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) return { error: 'quality must be a number from 1 to 100.' };

  let maxBytes = null;
  if (query.maxKb !== undefined && query.maxKb !== '' && query.maxKb !== '0') {
    const kb = toInt(query.maxKb);
    if (!Number.isInteger(kb) || kb < 1 || kb > 100_000) return { error: 'maxKb must be a whole number of KB (1-100000), or left empty for no limit.' };
    maxBytes = kb * 1024;
  }

  let resize = null;
  const hasWidth = query.width !== undefined && query.width !== '';
  const hasHeight = query.height !== undefined && query.height !== '';
  if (hasWidth || hasHeight) {
    const width = toInt(query.width);
    const height = toInt(query.height);
    const valid = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_DIMENSION;
    if (!hasWidth || !hasHeight || !valid(width) || !valid(height)) {
      return { error: `Custom size needs both a width and a height between 1 and ${MAX_DIMENSION} pixels.` };
    }
    resize = { width, height };
  }

  return {
    format,
    quality,
    maxBytes,
    capMegapixels: query.mp === '1' || query.mp === 'true',
    resize,
    renamePattern: String(query.rename ?? '').trim().slice(0, MAX_RENAME_LENGTH),
  };
}

/** True when the settings would change the image bytes at all. */
export const needsProcessing = (settings) =>
  settings.format !== 'original' || settings.capMegapixels || settings.resize !== null || settings.maxBytes !== null;

/** Largest size within the megapixel limit, aspect kept, both sides rounded down. */
export function fitWithinMegapixels(width, height, limit = MEGAPIXEL_LIMIT) {
  if (width * height <= limit) return { width, height };
  const scale = Math.sqrt(limit / (width * height));
  let w = Math.max(1, Math.floor(width * scale));
  let h = Math.max(1, Math.floor(height * scale));
  while (w * h > limit && (w > 1 || h > 1)) {
    if (w >= h) w -= 1;
    else h -= 1;
  }
  return { width: w, height: h };
}

/**
 * Output file name for one image. `{name}` is the image's position number, `{folder}` its
 * product folder, `{index}` the running number across the whole export, `{ext}` the output
 * extension. A blank pattern keeps `<position>.<ext>`. Path separators are never allowed through.
 */
export function applyRenamePattern(pattern, { name, folder, index, ext }) {
  const base = pattern
    ? pattern.replaceAll('{name}', name).replaceAll('{folder}', folder).replaceAll('{index}', String(index)).replaceAll('{ext}', ext)
    : `${name}.${ext}`;
  const cleaned = base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+/, '').trim();
  return cleaned || `${name}.${ext}`;
}

function encode(pipeline, encoder, quality) {
  switch (encoder) {
    case 'jpeg': return pipeline.jpeg({ quality, mozjpeg: true }).toBuffer();
    case 'webp': return pipeline.webp({ quality }).toBuffer();
    case 'avif': return pipeline.avif({ quality, effort: 4 }).toBuffer();
    case 'png': return pipeline.png({ compressionLevel: 9 }).toBuffer();
    case 'gif': return pipeline.gif().toBuffer();
    case 'tiff': return pipeline.tiff({ quality, compression: 'jpeg' }).toBuffer();
    default: throw new Error(`Unsupported output format: ${encoder}`);
  }
}

/**
 * Converts one downloaded image. Resolves to `{ buffer, ext }` where `ext` is the output
 * extension, or `{ buffer, ext: null }` when the original bytes were passed through untouched
 * (the caller then keeps the extension the file already had).
 */
export async function convertImage(input, settings) {
  if (!needsProcessing(settings)) return { buffer: input, ext: null };

  const keepsOriginal = settings.format === 'original';
  const cannotResize = !settings.capMegapixels && !settings.resize;
  const underCap = !settings.maxBytes || input.length <= settings.maxBytes;

  let meta;
  try {
    meta = await sharp(input, { animated: false }).metadata();
  } catch (error) {
    // An unreadable file is only acceptable when nothing was asked of it beyond keeping it as is.
    if (keepsOriginal && !settings.resize) return { buffer: input, ext: null };
    throw new Error(`could not be decoded for conversion (${error.message})`);
  }

  if (keepsOriginal && cannotResize && underCap) return { buffer: input, ext: null };
  // A GIF is a flat palette format; re-encoding it as "original" just to apply a size cap would flatten animation for nothing.
  if (keepsOriginal && cannotResize && meta.format === 'gif') return { buffer: input, ext: null };

  const sourceFormat = meta.format === 'heif' ? 'avif' : meta.format; // sharp reports AVIF files as "heif"
  const choice = keepsOriginal
    ? { encoder: SOURCE_FORMATS[sourceFormat] ? sourceFormat : 'png', ext: SOURCE_FORMATS[sourceFormat] ?? 'png' }
    : FORMATS[settings.format];
  const encoder = choice.encoder;

  let pipeline = sharp(input, { animated: false }).rotate();
  const rotated = meta.orientation && meta.orientation >= 5; // 5-8 swap width and height
  const srcWidth = rotated ? meta.height : meta.width;
  const srcHeight = rotated ? meta.width : meta.height;

  if (settings.resize) {
    pipeline = pipeline.resize(settings.resize.width, settings.resize.height, { fit: 'fill', kernel: 'lanczos3' });
  } else if (settings.capMegapixels && srcWidth && srcHeight && srcWidth * srcHeight > MEGAPIXEL_LIMIT) {
    const fit = fitWithinMegapixels(srcWidth, srcHeight);
    pipeline = pipeline.resize(fit.width, fit.height, { fit: 'fill', kernel: 'lanczos3' });
  }
  // JPEG has no transparency: paint on white rather than letting it come out black.
  if (encoder === 'jpeg') pipeline = pipeline.flatten({ background: '#ffffff' });

  const quality = settings.quality;
  let output = await encode(pipeline.clone(), encoder, quality);

  const cap = settings.maxBytes;
  if (cap && !LOSSLESS.has(encoder) && output.length > cap) {
    // Try the lowest allowed quality once: if even that misses the cap, nothing in between can meet it.
    const floor = await encode(pipeline.clone(), encoder, MIN_QUALITY);
    output = floor;
    if (floor.length <= cap && quality > MIN_QUALITY) {
      let low = MIN_QUALITY;
      let high = quality;
      for (let step = 0; step < SIZE_SEARCH_STEPS; step += 1) {
        const mid = Math.round((low + high) / 2);
        const candidate = await encode(pipeline.clone(), encoder, mid);
        if (candidate.length <= cap) {
          output = candidate;
          low = mid;
        } else {
          high = mid;
        }
      }
    }
  }

  return { buffer: output, ext: choice.ext };
}
