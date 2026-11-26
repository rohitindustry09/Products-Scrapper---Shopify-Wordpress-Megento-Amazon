'use client';

import { useRef, useState, type DragEvent, type FormEvent } from 'react';
import { api, getErrorMessage } from '@/lib/api';
import type { MediaPreview } from '@/lib/types';
import { MediaExportOptions, useMediaExport } from '../scraper/MediaExport';
import { Skeleton } from '../ui/Skeleton';

const FRAME_NAME = 'media-download-frame';
const MAX_CHIPS = 30;

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** How many images the chosen image numbers pick, from the per-position counts the server worked out. */
function selectedCount(preview: MediaPreview, selection: string[]): number {
  if (selection.includes('all')) return preview.images;
  return selection.reduce((sum, value) => sum + (preview.positionCounts[Number(value) - 1] ?? 0), 0);
}

/** Download the images of every product in a products CSV (the extension's or the dashboard's export), converted if wanted. */
export function MediaCsvPage() {
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<MediaPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [started, setStarted] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const media = useMediaExport(null, preview?.maxImages ?? 0);

  const load = async (chosen: File) => {
    setLoading(true);
    setError('');
    setStarted('');
    setPreview(null);
    setFile({ name: chosen.name, size: chosen.size });
    try {
      const text = await chosen.text();
      const result = await api<MediaPreview>('/media/preview', { method: 'POST', body: JSON.stringify({ csv: text }) });
      setCsv(text);
      setPreview(result);
    } catch (failure) {
      setCsv('');
      setError(getErrorMessage(failure));
    } finally {
      setLoading(false);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files[0];
    if (dropped) void load(dropped);
  };

  const startDownload = (event: FormEvent) => {
    if (!preview || !media.fields) {
      event.preventDefault();
      return;
    }
    // The form posts into a hidden frame, so the browser saves the streamed ZIP straight to disk.
    setStarted(`Download started: your browser is saving ${preview.site}-media.zip. The app fetches and converts every image first, so a big list takes a while. Keep the app running until it finishes.`);
  };

  const picked = preview ? selectedCount(preview, media.state.selection) : 0;
  const canDownload = Boolean(preview && media.fields && picked > 0);

  return (
    <>
      <div className="page-head">
        <h1 data-text-reveal="">Media from CSV</h1>
        <p>Pick a products CSV exported by the extension or the dashboard, and download every product&apos;s images as one ZIP, converted to the format you choose.</p>
      </div>

      <div className="bento">
        <section className="tile span-5 csv-pick" aria-labelledby="csv-pick-title">
          <h2 className="card-title" id="csv-pick-title">1. Choose the CSV</h2>
          <label
            className={`dropzone${dragging ? ' is-dragging' : ''}${file ? ' has-file' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <input type="file" accept=".csv,text/csv" onChange={(event) => { const chosen = event.target.files?.[0]; if (chosen) void load(chosen); event.target.value = ''; }} />
            <span className="dropzone__icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" /></svg></span>
            <span className="dropzone__title">{file ? file.name : 'Drop a CSV here, or click to choose'}</span>
            <span className="dropzone__hint">{file ? formatBytes(file.size) : 'Export CSV from the extension, or the dashboard\'s Export CSV. Shopify import files work too.'}</span>
          </label>
          <p className={`probe-result${error ? ' fail' : ''}`} role="alert">{error}</p>
        </section>

        <section className="tile span-7 csv-summary" aria-labelledby="csv-summary-title" aria-busy={loading}>
          <h2 className="card-title" id="csv-summary-title">What is in it</h2>
          {loading && (
            <div className="skel-stack" role="status" aria-label="Reading the CSV">
              <div className="stats"><Skeleton className="skel--stat" /><Skeleton className="skel--stat" /><Skeleton className="skel--stat" /></div>
              <Skeleton className="skel--line" style={{ width: '70%' }} />
              <Skeleton className="skel--line" style={{ width: '55%' }} />
            </div>
          )}
          {!loading && !preview && <p className="card-sub">Nothing loaded yet. Once you pick a CSV, its products and image count show here.</p>}
          {!loading && preview && (
            <div className="swap" key={file?.name}>
              <div className="stats">
                <div className="stat"><span>{preview.products.toLocaleString()}</span><label>products</label></div>
                <div className="stat"><span>{preview.images.toLocaleString()}</span><label>images</label></div>
                <div className="stat"><span>{preview.maxImages}</span><label>max per product</label></div>
              </div>
              <p className="card-sub csv-summary__site">Site folder: <code>{preview.site}</code>{preview.skipped ? ` · ${preview.skipped} row(s) without images skipped` : ''}</p>
              <ul className="csv-sample">
                {preview.sample.map((item, index) => (
                  <li key={`${item.name}-${index}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails come from arbitrary stores */}
                    <img src={item.image} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    <span className="csv-sample__name">{item.name || '(no title)'}</span>
                    <span className="csv-sample__meta">{item.imageCount} image{item.imageCount === 1 ? '' : 's'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {preview && (
          <section className="tile is-main span-12 job csv-export" aria-labelledby="csv-export-title">
            <div className="job__head">
              <div>
                <h2 id="csv-export-title">2. Choose images and format</h2>
                <p className="job__status">{picked.toLocaleString()} image{picked === 1 ? '' : 's'} will be downloaded{media.state.format !== 'original' ? ` as ${media.state.format.toUpperCase()}` : ''}.</p>
              </div>
              <div className="export-group">
                <button type="submit" form="media-csv-form" className="btn btn--primary" disabled={!canDownload} title={media.fields ? undefined : media.title}>Download ZIP</button>
              </div>
            </div>
            <MediaExportOptions model={{ ...media, chipCount: Math.min(preview.maxImages, MAX_CHIPS) }} title="Options" />
            <p className="capped-warning" hidden={!started} role="status">{started}</p>
          </section>
        )}
      </div>

      {/* A plain form post: the browser streams the ZIP to disk, so even tens of thousands of images never sit in memory. */}
      <form id="media-csv-form" ref={form} method="post" action="/api/media/convert" target={FRAME_NAME} onSubmit={startDownload} hidden>
        <textarea name="csv" value={csv} readOnly />
        {Object.entries(media.fields ?? {}).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      </form>
      <iframe name={FRAME_NAME} title="Media download" hidden />
    </>
  );
}
