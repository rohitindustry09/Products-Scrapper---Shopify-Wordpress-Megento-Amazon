import test from 'node:test';
import assert from 'node:assert/strict';
import { hasRulerLines } from '../server/sizeLines.js';
import { hasMeasurement } from '../server/sizeText.js';

const SIZE = 200;
const canvas = () => Buffer.alloc(SIZE * SIZE * 3, 255);
const paint = (pixels, x, y, [r, g, b] = [0, 0, 0]) => pixels.set([r, g, b], (y * SIZE + x) * 3);
const check = (pixels) => hasRulerLines(pixels, SIZE, SIZE);

test('a long solid ruler counts, upright or level', () => {
  const upright = canvas();
  for (let y = 20; y < 180; y += 1) paint(upright, 30, y);
  const level = canvas();
  for (let x = 40; x < 160; x += 1) paint(level, x, 180);
  assert.equal(check(upright), true);
  assert.equal(check(level), true);
});

test('dotted and coloured rulers count', () => {
  const pixels = canvas();
  for (let y = 20; y < 180; y += 2) paint(pixels, 30, y, [150, 30, 30]);
  assert.equal(check(pixels), true);
});

test('a blank photo, a solid product and the edge of one do not count', () => {
  const product = canvas();
  for (let y = 40; y < 170; y += 1) for (let x = 60; x < 140; x += 1) paint(product, x, y, [160, 110, 50]);
  assert.equal(check(canvas()), false);
  assert.equal(check(product), false);
});

test('short strokes do not count', () => {
  const pixels = canvas();
  for (let y = 20; y < 50; y += 1) paint(pixels, 30, y);
  assert.equal(check(pixels), false);
});

test('a printed measurement is recognised, stray text is not', () => {
  for (const text of ['14CM', '33 cm', '2.5 Inches', 'height 9inch', '40mm']) assert.equal(hasMeasurement(text), true, text);
  for (const text of ['', 'The Brasstown', '9\n\nIN', 'cm', '12 cmyk']) assert.equal(hasMeasurement(text), false, JSON.stringify(text));
});
