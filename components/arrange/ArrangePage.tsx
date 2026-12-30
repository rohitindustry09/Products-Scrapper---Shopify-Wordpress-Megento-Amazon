'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, getErrorMessage } from '@/lib/api';
import { commit, emptyHistory, moveItem, redo, sameOrders, siteOrder, undo, type History, type Orders } from '@/lib/arrange';
import { ArrangeGrid, type NumberedProduct } from './ArrangeGrid';
import type { ArrangeProduct } from './ArrangeRow';
import { Lightbox } from './Lightbox';
import { useSizeScan } from './useSizeScan';
import { useAddPhotos, type Arrangement } from './useAddPhotos';

const FRAME_NAME = 'arrange-download-frame';

export function ArrangePage({ jobId }: { jobId: string }) {
  const [data, setData] = useState<Arrangement | null>(null);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<History>(() => emptyHistory({}));
  const [saved, setSaved] = useState<Orders>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState<'sku' | 'title'>('sku');
  const [format, setFormat] = useState<'jpg' | 'original'>('jpg');
  const [preview, setPreview] = useState<{ key: string; slot: number } | null>(null);
  const payload = useRef<HTMLInputElement>(null);
  const { sizes, scan, start: startScan, stop: stopScan } = useSizeScan(jobId);
  const search = useDeferredValue(query.trim().toLowerCase());

  useEffect(() => {
    let stale = false;
    api<Arrangement>(`/jobs/${jobId}/arrangement`)
      .then((result) => {
        if (stale) return;
        const orders: Orders = Object.fromEntries(result.products.flatMap((p) => (p.order ? [[p.key, p.order]] : [])));
        setData(result);
        setHistory(emptyHistory(orders));
        setSaved(orders);
        document.title = `Arrange photos — ${result.site}`;
      })
      .catch((failure) => { if (!stale) setError(getErrorMessage(failure)); });
    return () => { stale = true; };
  }, [jobId]);

  const numbered = useMemo<NumberedProduct[]>(() => (data?.products ?? []).map((product, index) => ({ product, number: index + 1 })), [data]);
  const byKey = useMemo(() => new Map(numbered.map((r) => [r.product.key, r.product])), [numbered]);
  const rows = useMemo(
    () => (search ? numbered.filter((r) => `${r.product.sku} ${r.product.name}`.toLowerCase().includes(search)) : numbered),
    [numbered, search],
  );
  const sizeSummary = useMemo(() => {
    const lists = Object.values(sizes);
    return { checked: lists.length, photos: lists.reduce((sum, list) => sum + list.length, 0), without: lists.filter((list) => list.length === 0).length };
  }, [sizes]);

  const orders = history.orders;
  const imageCount = useMemo(() => numbered.reduce((sum, r) => sum + (orders[r.product.key]?.length ?? r.product.siteCount), 0), [numbered, orders]);
  const dirty = !sameOrders(orders, saved);
  const changedCount = Object.keys(orders).length;

  const move = useCallback((key: string, from: number, to: number) => {
    setNotice('');
    setHistory((current) => {
      const site = byKey.get(key)?.siteCount ?? 0;
      const before = current.orders[key] ?? siteOrder(site);
      return commit(current, [{ key, site, before, after: moveItem(before, from, to) }]);
    });
  }, [byKey]);

  const reset = useCallback((key: string) => {
    const site = byKey.get(key)?.siteCount ?? 0;
    setHistory((current) => {
      const before = current.orders[key];
      return before ? commit(current, [{ key, site, before, after: siteOrder(site) }]) : current;
    });
  }, [byKey]);

  const resetAll = () => {
    if (!confirm(`Put the photos of all ${changedCount} changed product(s) back to the site's? Added photos are taken off and deleted ones return. You can undo this.`)) return;
    setHistory((current) => commit(current, Object.entries(current.orders).map(([key, before]) => {
      const site = byKey.get(key)?.siteCount ?? 0;
      return { key, site, before, after: siteOrder(site) };
    })));
  };

  const remove = useCallback((key: string, slot: number) => {
    const product = byKey.get(key);
    if (!product) return;
    if (!confirm(`Delete photo ${slot + 1} of ${product.sku || product.name}? It is left out of the ZIP and the numbers close up. You can undo this.`)) return;
    setNotice('');
    setHistory((current) => {
      const before = current.orders[key] ?? siteOrder(product.siteCount);
      return commit(current, [{ key, site: product.siteCount, before, after: before.filter((_, at) => at !== slot) }]);
    });
  }, [byKey]);

  const { adding, addPhotos } = useAddPhotos({ jobId, data, setData, setHistory, setNotice });
  const picker = useRef<HTMLInputElement>(null);
  const pickerKey = useRef('');
  const pickPhotos = useCallback((key: string) => {
    pickerKey.current = key;
    picker.current?.click();
  }, []);

  /** The server is told which site photos by number and which added photos by address. */
  const wireOrder = useCallback((current: Orders) => Object.fromEntries(Object.entries(current).map(([key, order]) => {
    const product = byKey.get(key);
    return [key, order.map((index) => (product && index >= product.siteCount ? product.images[index] : index))];
  })), [byKey]);

  const save = useCallback(async () => {
    const snapshot = history.orders;
    setSaving(true);
    try {
      await api(`/jobs/${jobId}/arrangement`, { method: 'PUT', body: JSON.stringify({ order: wireOrder(snapshot) }) });
      setSaved(snapshot);
      setNotice('');
    } catch (failure) {
      setNotice(`Couldn't save: ${getErrorMessage(failure)}`);
    } finally {
      setSaving(false);
    }
  }, [history.orders, jobId, wireOrder]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      const typing = (event.target as HTMLElement).closest?.('input, textarea');
      if (key === 's') {
        event.preventDefault();
        void save();
      } else if (!typing && key === 'z') {
        event.preventDefault();
        setHistory(event.shiftKey ? redo : undo);
      } else if (!typing && key === 'y') {
        event.preventDefault();
        setHistory(redo);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // The order on screen goes with the download, so unsaved changes are included.
  const startDownload = (event: FormEvent) => {
    if (!payload.current) {
      event.preventDefault();
      return;
    }
    payload.current.value = JSON.stringify({ order: wireOrder(orders), folder, format });
    setNotice(`Download started: your browser is saving ${data?.site}.zip. ${imageCount.toLocaleString()} photos are fetched first, so a big list takes a while.`);
  };

  // A successful download never "loads" the hidden frame; an error reply does.
  const onFrameLoad = (frame: HTMLIFrameElement) => {
    const text = frame.contentDocument?.body?.textContent?.trim();
    if (!text) return;
    try {
      setNotice(`Couldn't download: ${(JSON.parse(text) as { error?: string }).error ?? text}`);
    } catch {
      setNotice(`Couldn't download: ${text.slice(0, 200)}`);
    }
  };

  const previewProduct = preview ? byKey.get(preview.key) : undefined;
  const previewImages = preview && previewProduct
    ? (orders[preview.key] ?? siteOrder(previewProduct.siteCount)).map((i) => previewProduct.images[i])
    : [];

  return (
    <div className="arr">
      <header className="arr-bar">
        <div className="arr-bar__title">
          <h1>Arrange photos</h1>
          <p>
            {data ? `${data.site} · ${numbered.length.toLocaleString()} products · ${imageCount.toLocaleString()} photos` : 'Loading…'}
            {data && <span className={`arr-status${dirty ? ' is-dirty' : ''}`} role="status">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'}</span>}
          </p>
        </div>
        <input className="arr-search" type="search" placeholder="Find SKU or title" aria-label="Find a product by SKU or title" value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="arr-bar__actions">
          {scan.running
            ? <button type="button" className="btn btn--small arr-size-btn" onClick={stopScan}>Stop checking</button>
            : <button type="button" className="btn btn--small arr-size-btn" disabled={numbered.length === 0} onClick={() => void startScan(numbered.map((r) => r.product.key))} title="Mark photos that show measurements in green">Find size photos</button>}
          <button type="button" className="btn btn--ghost btn--small" disabled={history.past.length === 0} onClick={() => setHistory(undo)} title="Undo (Ctrl+Z)">↶ Undo</button>
          <button type="button" className="btn btn--ghost btn--small" disabled={history.future.length === 0} onClick={() => setHistory(redo)} title="Redo (Ctrl+Y)">↷ Redo</button>
          <button type="button" className="btn btn--ghost btn--small" disabled={changedCount === 0} onClick={resetAll}>Reset all</button>
          <button type="button" className="btn btn--primary btn--small" disabled={!dirty || saving} onClick={() => void save()} title="Save (Ctrl+S)">Save</button>
        </div>
        <form className="arr-bar__download" method="post" action={`/api/jobs/${jobId}/arrangement/download`} target={FRAME_NAME} onSubmit={startDownload}>
          <label>Folders
            <select value={folder} onChange={(event) => setFolder(event.target.value as 'sku' | 'title')}>
              <option value="sku">SKU</option>
              <option value="title">Product title</option>
            </select>
          </label>
          <label>Files
            <select value={format} onChange={(event) => setFormat(event.target.value as 'jpg' | 'original')}>
              <option value="jpg">1.jpg, 2.jpg …</option>
              <option value="original">Original format</option>
            </select>
          </label>
          <input ref={payload} type="hidden" name="payload" />
          <button type="submit" className="btn btn--primary btn--small" disabled={imageCount === 0}>Download ZIP</button>
        </form>
      </header>
      <input
        ref={picker}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = ''; // so the same file can be chosen again
          if (files.length > 0) void addPhotos(pickerKey.current, files);
        }}
      />
      <iframe name={FRAME_NAME} title="Photo download" hidden onLoad={(event) => onFrameLoad(event.currentTarget)} />

      <main className="arr-main">
        {notice && <p className="arr-notice" role="status">{notice}<button type="button" aria-label="Dismiss" onClick={() => setNotice('')}>✕</button></p>}
        {error && <p className="probe-result fail">{error}</p>}
        {(scan.running || sizeSummary.checked > 0 || scan.error) && (
          <div className="arr-scan" role="status">
            {scan.running && <progress max={scan.total} value={scan.checked} aria-label="Products checked" />}
            <span>
              {scan.running && `Checking ${scan.checked.toLocaleString()} of ${scan.total.toLocaleString()} products · `}
              <b>{sizeSummary.photos.toLocaleString()} size photos</b> marked in green
              {sizeSummary.without > 0 && ` · ${sizeSummary.without.toLocaleString()} products have none`}
              {scan.failed > 0 && ` · ${scan.failed.toLocaleString()} photos couldn't be fetched (click again to retry)`}
              {scan.error && ` · Stopped: ${scan.error}`}
            </span>
          </div>
        )}
        {!data && !error && <div className="arr-skeleton" role="status" aria-label="Loading photos">{[0, 1, 2].map((n) => <span key={n} className="skel" />)}</div>}
        {data && rows.length === 0 && <p className="arr-empty">{search ? 'No product matches that search.' : 'This job has no photos.'}</p>}
        {data && <ArrangeGrid rows={rows} orders={orders} sizes={sizes} adding={adding} onAdd={pickPhotos} onRemove={remove} onMove={move} onReset={reset} onPreview={(key, slot) => setPreview({ key, slot })} />}
      </main>

      {preview && previewProduct && preview.slot < previewImages.length && (
        <Lightbox
          title={previewProduct.sku || previewProduct.name}
          images={previewImages}
          slot={preview.slot}
          onSlot={(slot) => setPreview({ key: preview.key, slot })}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}
