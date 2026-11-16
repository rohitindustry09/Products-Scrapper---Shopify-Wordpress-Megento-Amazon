/**
 * Finds a product's measurement block (Height / Length / Width / Depth / Weight / Diameter ...) by PATTERN, with
 * no class name needed, and hands the whole block to the caller to read in full.
 *
 * A "measurement row" is a label that is a measurement word and a short value that contains a number:
 *   <tr><th>Height</th><td>2 Inches</td></tr>                       table row
 *   <div class="row"><span>Height</span><span>2 Inches</span></div> cells made of any tags
 *   <dt>Weight</dt><dd>0.040 Kgs</dd>                               definition list
 *   <p><strong>Height:</strong> 2 Inches</p>                        label + loose text
 *   <li>Height: 2 Inches</li>                                       one-line pair
 * The rows' shared parent is "the parent of the dimensions". It is read in full, so neighbouring rows such as
 * Material or Package Contents come along with it.
 */

const MEASURE = '(?:height|length|width|depth|breadth|thickness|diameter|weight|dimensions?|size|capacity|volume|girth|circumference)';
const LABEL_PATTERN = `(?:[a-z.]+\\s+){0,2}${MEASURE}(?:\\s*\\([^)]*\\))?`;
const LABEL_ONLY = new RegExp(`^${LABEL_PATTERN}\\s*:?$`, 'i');
const LABEL_VALUE_PAIR = new RegExp(`^(${LABEL_PATTERN})\\s*[:=\\-\\u2013]\\s*(.{1,60})$`, 'i');

const HAS_DIGIT = /\d/;
const MAX_VALUE_LENGTH = 60;
const MAX_CLIMB = 4;
const MAX_ROW_TEXT = 140; // a row (label + value) is short; anything bigger is a section, not a row
const MAX_BLOCK_TEXT = 1500;
const MAX_BLOCK_LINKS = 10;

const NOT_PRODUCT_CONTENT = 'script, style, noscript, svg, nav, footer, dialog, [data-popup], .modal, .drawer';
const CONTROLS = 'input, select, button, textarea';

const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const stripSeparators = (text) => text.replace(/^[\s:=\-–]+|[\s:=\-–]+$/g, '');

/**
 * @param {import('cheerio').CheerioAPI} $
 * @param {(el: object) => Array<{label: string, value: string}>} readBlock reads one whole block's rows
 * @returns {Array<{label: string, value: string}>} fields, block by block in page order
 */
export function detectMeasurementFields($, readBlock) {
  const rows = [];

  const isLabelLeaf = (el) => {
    if (el.type !== 'tag' || $(el).children().length > 0) return false;
    const text = clean($(el).text());
    return text.length > 0 && text.length <= 40 && LABEL_ONLY.test(text);
  };
  const countLabelLeaves = ($scope) => $scope.find('*').toArray().filter(isLabelLeaf).length;

  $('body *').each((_, el) => {
    if (el.type !== 'tag' || $(el).children().length > 0) return; // only leaf elements can be labels
    if ($(el).closest(NOT_PRODUCT_CONTENT).length > 0) return;
    const text = clean($(el).text());
    if (!text || text.length > 80) return;

    // One element holding the whole pair: "Height: 2 Inches"
    const pair = text.match(LABEL_VALUE_PAIR);
    if (pair && HAS_DIGIT.test(pair[2])) {
      rows.push({ block: el.parent, label: clean(pair[1]), value: clean(pair[2]) });
      return;
    }

    if (text.length > 40 || !LABEL_ONLY.test(text)) return;
    const label = stripSeparators(text);

    // Label and value in a wrapper of their own: climb until the wrapper is just "label + short value".
    let node = el;
    for (let depth = 0; depth < MAX_CLIMB && node.parent && node.parent.name !== 'body'; depth += 1) {
      const wrapper = node.parent;
      const $wrapper = $(wrapper);
      const wrapperText = clean($wrapper.text());
      if (wrapperText.length > MAX_ROW_TEXT) break;
      if ($wrapper.find(CONTROLS).length > 0) break;

      const remainder = stripSeparators(clean(wrapperText.replace(text, '')));
      if (remainder && remainder.length <= MAX_VALUE_LENGTH && HAS_DIGIT.test(remainder) && countLabelLeaves($wrapper) === 1) {
        rows.push({ block: wrapper.parent ?? wrapper, label, value: remainder });
        return;
      }
      node = wrapper;
    }

    // Label and value as neighbouring cells inside a bigger list (dt/dd, or a flat run of spans/divs).
    const next = $(el).next();
    if (next.length > 0 && next.find(CONTROLS).length === 0) {
      const value = clean(next.text());
      if (value && value.length <= MAX_VALUE_LENGTH && HAS_DIGIT.test(value) && !LABEL_ONLY.test(value)) {
        rows.push({ block: el.parent, label, value });
      }
    }
  });

  // Group the rows by their shared parent and read each parent block once, in full.
  const blocks = new Map();
  for (const row of rows) {
    if (!row.block) continue;
    if (!blocks.has(row.block)) blocks.set(row.block, []);
    blocks.get(row.block).push(row);
  }

  const same = (a, b) => a.label.toLowerCase() === b.label.toLowerCase() && a.value === b.value;
  const fields = [];
  for (const [block, blockRows] of blocks) {
    const $block = $(block);
    const compact = clean($block.text()).length <= MAX_BLOCK_TEXT && $block.find('a').length <= MAX_BLOCK_LINKS;

    // The whole block, minus anything that isn't a clean "label -> value" pair.
    const read = (compact ? readBlock(block) : []).filter((f) =>
      !/^Feature \d+$/.test(f.label) && f.label.length <= 40 && !f.label.includes(':') && f.value.length <= 120);

    if (blockRows.every((row) => read.some((f) => same(f, row)))) {
      fields.push(...read); // the block read back every measurement row intact: keep it exactly as the page orders it
      continue;
    }

    // Otherwise trust the measurement rows, and add only neighbouring rows that don't clash with them.
    fields.push(...blockRows.map(({ label, value }) => ({ label, value })));
    fields.push(...read.filter((f) => !blockRows.some((row) => row.label.toLowerCase() === f.label.toLowerCase()
      || f.value.toLowerCase().includes(row.label.toLowerCase()))));
  }
  return fields;
}
