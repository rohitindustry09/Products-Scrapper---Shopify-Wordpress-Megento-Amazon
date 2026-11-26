import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  convertImage, parseConversion, applyRenamePattern, fitWithinMegapixels, NO_CONVERSION, MEGAPIXEL_LIMIT,
} from '../server/imageConvert.js';

const photo = (width = 400, height = 300, channels = 3) =>
  sharp({ create: { width, height, channels, background: channels === 4 ? { r: 255, g: 0, b: 0, alpha: 0 } : { r: 200, g: 80, b: 40 } } })
    .png()
    .toBuffer();

test('parseConversion defaults to no conversion', () => {
  const s = parseConversion({});
  assert.equal(s.format, 'original');
  assert.equal(s.maxBytes, null);
  assert.equal(s.resize, null);
});

test('parseConversion rejects bad values', () => {
  assert.ok(parseConversion({ format: 'bmp' }).error);
  assert.ok(parseConversion({ quality: '0' }).error);
  assert.ok(parseConversion({ maxKb: 'abc' }).error);
  assert.ok(parseConversion({ width: '100' }).error);
});

test('parseConversion reads every option', () => {
  const s = parseConversion({ format: 'WEBP', quality: '70', maxKb: '50', width: '10', height: '20', mp: '1', rename: '{folder}-{index}.{ext}' });
  assert.deepEqual(s, { format: 'webp', quality: 70, maxBytes: 51200, capMegapixels: true, resize: { width: 10, height: 20 }, renamePattern: '{folder}-{index}.{ext}' });
});

test('untouched settings pass the original bytes through', async () => {
  const input = await photo();
  const { buffer, ext } = await convertImage(input, NO_CONVERSION);
  assert.equal(buffer, input);
  assert.equal(ext, null);
});

test('converts to every output format with the right type and extension', async () => {
  const input = await photo();
  const expected = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', webp: 'webp', avif: 'heif', tiff: 'tiff', gif: 'gif' };
  for (const [format, sharpName] of Object.entries(expected)) {
    const settings = { ...NO_CONVERSION, ...parseConversion({ format }) };
    const { buffer, ext } = await convertImage(input, settings);
    assert.equal(ext, format);
    assert.equal((await sharp(buffer).metadata()).format, sharpName, format);
  }
});

test('JPG output paints transparency on white, not black', async () => {
  const input = await photo(20, 20, 4);
  const { buffer } = await convertImage(input, parseConversion({ format: 'jpg' }));
  const { data } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 200 && data[1] > 200 && data[2] > 200);
});

test('custom size resizes to exactly that width and height', async () => {
  const input = await photo(400, 300);
  const { buffer } = await convertImage(input, parseConversion({ format: 'webp', width: '120', height: '90' }));
  const meta = await sharp(buffer).metadata();
  assert.equal(meta.width, 120);
  assert.equal(meta.height, 90);
});

test('max size picks a lower quality that fits the cap', async () => {
  const noise = await sharp({ create: { width: 800, height: 800, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
  const full = await convertImage(noise, parseConversion({ format: 'jpg', quality: '95' }));
  const capKb = Math.floor(full.buffer.length / 1024 / 2);
  const capped = await convertImage(noise, parseConversion({ format: 'jpg', quality: '95', maxKb: String(capKb) }));
  assert.ok(capped.buffer.length < full.buffer.length);
  assert.ok(capped.buffer.length <= capKb * 1024);
});

test('original format with only a size cap keeps the source format', async () => {
  const noise = await sharp({ create: { width: 600, height: 600, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg({ quality: 95 }).toBuffer();
  const capKb = Math.floor(noise.length / 1024 / 2);
  const { buffer, ext } = await convertImage(noise, parseConversion({ maxKb: String(capKb) }));
  assert.equal(ext, 'jpg');
  assert.ok(buffer.length < noise.length);
});

test('undecodable file is an error when a format is requested, passthrough when keeping original', async () => {
  const junk = Buffer.from('not an image');
  await assert.rejects(convertImage(junk, parseConversion({ format: 'webp' })), /could not be decoded/);
  const kept = await convertImage(junk, parseConversion({ maxKb: '1' }));
  assert.equal(kept.buffer, junk);
});

test('fitWithinMegapixels stays inside the limit and keeps the aspect ratio', () => {
  const { width, height } = fitWithinMegapixels(8000, 6000);
  assert.ok(width * height <= MEGAPIXEL_LIMIT);
  assert.ok(Math.abs(width / height - 8000 / 6000) < 0.01);
  assert.deepEqual(fitWithinMegapixels(100, 100), { width: 100, height: 100 });
});

test('applyRenamePattern fills tokens and never lets path separators through', () => {
  const ctx = { name: '2', folder: 'SKU-1', index: 7, ext: 'webp' };
  assert.equal(applyRenamePattern('', ctx), '2.webp');
  assert.equal(applyRenamePattern('{folder}_{name}.{ext}', ctx), 'SKU-1_2.webp');
  assert.equal(applyRenamePattern('../{index}.{ext}', ctx), '-7.webp');
});
