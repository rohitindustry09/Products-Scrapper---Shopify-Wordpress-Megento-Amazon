'use client';

import { useState } from 'react';

const MAX_MEDIA_CHIPS = 30;
const LOSSLESS_FORMATS = new Set(['png', 'gif', 'tiff']);
const FORMAT_OPTIONS: Array<[string, string]> = [
  ['original', 'Keep original'], ['jpg', 'JPG'], ['jpeg', 'JPEG'], ['png', 'PNG'], ['webp', 'WebP'], ['avif', 'AVIF'], ['tiff', 'TIFF'], ['gif', 'GIF'],
];

type FolderMode = 'sku' | 'title';

interface MediaState {
  selection: string[];
  folder: FolderMode;
  format: string;
  quality: number;
  maxKb: string;
  width: string;
  height: string;
  rename: string;
  shrinkMegapixels: boolean;
}

const INITIAL: MediaState = {
  selection: ['all'], folder: 'sku', format: 'original', quality: 80, maxKb: '', width: '', height: '', rename: '', shrinkMegapixels: false,
};

/** A problem with the current options (blocks the export and shows in the note), or ''. */
function conversionProblem(state: MediaState): string {
  if (Boolean(state.width.trim()) !== Boolean(state.height.trim())) {
    return 'Enter both a width and a height for a custom size, or clear both.';
  }
  return '';
}

function conversionQuery(state: MediaState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.format !== 'original') {
    params.set('format', state.format);
    params.set('quality', String(state.quality));
  }
  if (state.maxKb.trim()) params.set('maxKb', state.maxKb.trim());
  if (state.width.trim() && state.height.trim()) {
    params.set('width', state.width.trim());
    params.set('height', state.height.trim());
  }
  if (state.shrinkMegapixels) params.set('mp', '1');
  if (state.rename.trim()) params.set('rename', state.rename.trim());
  return params;
}

function conversionNote(state: MediaState): string {
  const problem = conversionProblem(state);
  if (problem) return problem;
  const notes: string[] = [];
  if (state.format === 'original') notes.push('Images are downloaded exactly as the store serves them unless a size limit or resize is set.');
  else if (LOSSLESS_FORMATS.has(state.format)) notes.push(`${state.format.toUpperCase()} output ignores the max size limit.`);
  else if (state.format === 'jpg' || state.format === 'jpeg') notes.push('Transparent areas are filled white when saving as JPG/JPEG.');
  if (state.width.trim() && state.height.trim()) notes.push('Custom size sets every image to exactly that width and height.');
  return notes.join(' ');
}

export interface MediaExportModel {
  state: MediaState;
  update: (patch: Partial<MediaState>) => void;
  chipCount: number;
  /** Download link for a stored job (null when there is no job or the options are not valid). */
  href: string | null;
  /** The options as form fields (positions, folder, conversion), or null while they are not valid. */
  fields: Record<string, string> | null;
  title: string;
}

/** Everything the media export needs: chosen image numbers, folder naming and conversion settings, and the resulting download link. */
export function useMediaExport(jobId: string | null, maxImages: number): MediaExportModel {
  const [state, setState] = useState<MediaState>(INITIAL);
  const chipCount = Math.min(maxImages, MAX_MEDIA_CHIPS);
  const update = (patch: Partial<MediaState>) => setState((current) => ({ ...current, ...patch }));

  // Numbers above the available count (a smaller job was loaded) can never be exported.
  const selection = state.selection.filter((value) => value === 'all' || Number(value) <= chipCount);
  const positions = selection.includes('all') ? 'all' : selection.map(Number).sort((a, b) => a - b).join(',');

  let href: string | null = null;
  let fields: Record<string, string> | null = null;
  let title = '';
  if (selection.length === 0) {
    title = 'Pick All, or at least one image number, to enable the export.';
  } else if (conversionProblem(state)) {
    title = conversionProblem(state);
  } else {
    const params = new URLSearchParams({ positions, folder: state.folder });
    conversionQuery(state).forEach((value, key) => params.set(key, value));
    fields = Object.fromEntries(params);
    href = jobId ? `/api/jobs/${jobId}/export-media.zip?${params}` : null;
    title = positions === 'all'
      ? "ZIP of every product's images, one folder per product: site-domain/SKU/1.jpg, 2.jpg, ..."
      : `ZIP with only image number ${positions.replace(/,/g, ', ')} from each product, named by that number.`;
  }
  return { state: { ...state, selection }, update, chipCount, href, fields, title };
}

type Props = {
  model: MediaExportModel;
  title?: string;
};

/** The "Media export" section: which image numbers, how to name folders, and optional format conversion. */
export function MediaExportOptions({ model, title = 'Media export' }: Props) {
  const { state, update, chipCount } = model;
  const hasImages = chipCount > 0;
  const qualityDisabled = state.format === 'original' || state.format === 'png' || state.format === 'gif';

  const toggleChip = (value: string, checked: boolean) => {
    if (value === 'all') {
      update({ selection: checked ? ['all'] : [] });
      return;
    }
    const others = state.selection.filter((item) => item !== 'all' && item !== value);
    update({ selection: checked ? [...others, value] : others });
  };

  const chips = ['all', ...Array.from({ length: chipCount }, (_, index) => String(index + 1))];

  return (
    <div className="job__export">
      <p className="job__export-title">{title}</p>
      <div className="media-picker" hidden={!hasImages}>
        <span className="media-picker__label" id="media-picker-label">Images to export</span>
        <div className="media-picker__chips" role="group" aria-labelledby="media-picker-label">
          {chips.map((value) => (
            <label className="chip" key={value}>
              <input type="checkbox" value={value} checked={state.selection.includes(value)} onChange={(event) => toggleChip(value, event.target.checked)} />
              <span>{value === 'all' ? 'All' : value}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="media-picker" hidden={!hasImages}>
        <span className="media-picker__label" id="media-folder-label">Name each product folder by</span>
        <div className="seg seg--inline" role="radiogroup" aria-labelledby="media-folder-label">
          <label><input type="radio" name="media-folder" value="sku" checked={state.folder === 'sku'} onChange={() => update({ folder: 'sku' })} /><span>SKU</span></label>
          <label><input type="radio" name="media-folder" value="title" checked={state.folder === 'title'} onChange={() => update({ folder: 'title' })} /><span>Product title</span></label>
        </div>
      </div>
      <div className="media-convert" hidden={!hasImages}>
        <span className="media-picker__label">Convert images <em>(optional — leave on &quot;Keep original&quot; to download them untouched)</em></span>
        <div className="media-convert__grid">
          <label className="mini-field"><span>Format</span>
            <select value={state.format} onChange={(event) => update({ format: event.target.value })}>
              {FORMAT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="mini-field"><span>Quality: <b>{state.quality}</b>%</span>
            <input type="range" min={1} max={100} value={state.quality} disabled={qualityDisabled} onChange={(event) => update({ quality: Number(event.target.value) })} />
          </label>
          <label className="mini-field"><span>Max size (KB)</span>
            <input type="number" min={1} max={100000} placeholder="No limit" inputMode="numeric" value={state.maxKb} onChange={(event) => update({ maxKb: event.target.value })} />
          </label>
          <label className="mini-field"><span>Width (px)</span>
            <input type="number" min={1} max={20000} placeholder="Auto" inputMode="numeric" value={state.width} onChange={(event) => update({ width: event.target.value })} />
          </label>
          <label className="mini-field"><span>Height (px)</span>
            <input type="number" min={1} max={20000} placeholder="Auto" inputMode="numeric" value={state.height} onChange={(event) => update({ height: event.target.value })} />
          </label>
          <label className="mini-field mini-field--wide"><span>File name pattern <em>{'{name} {folder} {index} {ext}'}</em></span>
            <input type="text" maxLength={120} placeholder="Blank = 1.webp, 2.webp, ..." value={state.rename} onChange={(event) => update({ rename: event.target.value })} />
          </label>
        </div>
        <label className="checkbox-field checkbox-field--tight">
          <input type="checkbox" checked={state.shrinkMegapixels} onChange={(event) => update({ shrinkMegapixels: event.target.checked })} />
          <span>Shrink images over 25 megapixels <em>(keeps the aspect ratio)</em></span>
        </label>
        <p className="media-convert__note">{conversionNote(state)}</p>
      </div>
    </div>
  );
}
