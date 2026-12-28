/**
 * First test for measurement ("size") photos: ruler lines. A ruler is a thin, perfectly straight stroke (solid or
 * dotted) with blank background on both sides, running a long way. Product detail is rarely all of those at once.
 */

/** Longest side the photo is analysed at. */
export const ANALYSIS_SIZE = 480;

const INK_MAX = 170; // darkest channel of a stroke pixel: black, grey and coloured rulers all qualify
const BACKGROUND_MIN = 200; // both sides of a stroke must be at least this light
const SIDE = 4;
const MIN_COVER = 0.35; // share of a stroke that must be inked, so dotted rulers count

/** One long stroke in either direction, or a shorter pair (one upright, one level) with wider dot spacing. */
const SINGLE = { gap: 3, vertical: 0.22, horizontal: 0.18 };
const PAIR = { gap: 10, vertical: 0.18, horizontal: 0.1 };

/** Marks pixels that look like part of a thin stroke. `at(across, along)` reads a pixel's darkest channel. */
function thinPixels(at, across, length) {
  const thin = new Uint8Array(across * length);
  for (let a = SIDE; a < across - SIDE; a += 1) {
    for (let l = 0; l < length; l += 1) {
      if (at(a, l) < INK_MAX && at(a - SIDE, l) > BACKGROUND_MIN && at(a + SIDE, l) > BACKGROUND_MIN) thin[a * length + l] = 1;
    }
  }
  return thin;
}

/** Longest stroke, as a share of `length`. It may sit up to one pixel to either side (anti-aliasing). */
function longestStroke(thin, across, length, maxGap) {
  let longest = 0;
  for (let a = SIDE; a < across - SIDE; a += 1) {
    let start = -1;
    let last = -1;
    let hits = 0;
    for (let l = 0; l < length; l += 1) {
      if (!thin[a * length + l] && !thin[(a - 1) * length + l] && !thin[(a + 1) * length + l]) continue;
      if (start < 0 || l - last - 1 > maxGap) {
        start = l;
        hits = 0;
      }
      last = l;
      hits += 1;
      const span = l - start + 1;
      if (span > longest && hits / span >= MIN_COVER) longest = span;
    }
  }
  return longest / length;
}

/** `pixels` is raw RGB (3 bytes per pixel). */
export function hasRulerLines(pixels, width, height) {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i += 1) ink[i] = Math.min(pixels[i * 3], pixels[i * 3 + 1], pixels[i * 3 + 2]);
  const upright = thinPixels((x, y) => ink[y * width + x], width, height);
  const level = thinPixels((y, x) => ink[y * width + x], height, width);
  const measure = (gap) => ({ vertical: longestStroke(upright, width, height, gap), horizontal: longestStroke(level, height, width, gap) });

  const single = measure(SINGLE.gap);
  if (single.vertical >= SINGLE.vertical || single.horizontal >= SINGLE.horizontal) return true;
  const pair = measure(PAIR.gap);
  return pair.vertical >= PAIR.vertical && pair.horizontal >= PAIR.horizontal;
}
