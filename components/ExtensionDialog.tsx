'use client';

import { useEffect, useRef, useState } from 'react';

interface ExtensionDialogProps {
  open: boolean;
  onClose: () => void;
}

const FOCUSABLE = 'a[href], button:not([disabled])';

/** A short install guide with the download. Chrome cannot install an extension from a page, so this walks through "Load unpacked". */
export function ExtensionDialog({ open, onClose }: ExtensionDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const downloadRef = useRef<HTMLAnchorElement>(null);
  const [copied, setCopied] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const [env, setEnv] = useState({ isEdge: false, isLocal: true, host: '' });

  useEffect(() => {
    setEnv({
      isEdge: /Edg\//.test(navigator.userAgent),
      isLocal: /^(localhost|127\.0\.0\.1)$/.test(location.hostname),
      host: location.host,
    });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    downloadRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const address = env.isEdge ? 'edge://extensions' : 'chrome://extensions';
  const browser = env.isEdge ? 'Edge' : 'Chrome';

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied('Copied');
    } catch {
      setCopied('Select and copy it by hand');
    }
    setTimeout(() => setCopied(''), 2500);
  };

  return (
    <div
      className="inv-modal-backdrop"
      id="ext-dialog"
      data-dialog=""
      role="dialog"
      aria-modal="true"
      aria-labelledby="ext-title"
      hidden={!open}
      ref={dialogRef}
      onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="inv-modal ext-modal">
        <h2 id="ext-title">Add the browser extension</h2>
        <p>Open any website, then scrape its products or click product cards to pick them. Everything lands in this dashboard.</p>
        <a className="btn btn--primary ext-download" id="ext-download" href="/api/extension.zip" download="store-scraper-extension.zip" ref={downloadRef} onClick={() => setDownloaded(true)}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 16h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span>Download extension</span>
        </a>
        <p className="ext-download__note" role="status">
          {downloaded ? 'Download started. Unzip it, then follow the steps below.' : 'Store Scraper extension · .zip file'}
        </p>
        <ol className="ext-steps">
          <li><strong>Unzip</strong> the file you just downloaded.</li>
          <li>
            In a new tab, open <code>{address}</code> (paste it into the address bar).<br />
            <button type="button" className="btn btn--ghost btn--small" onClick={copyAddress}>Copy address</button> <span role="status">{copied}</span>
          </li>
          <li>Turn on <strong>Developer mode</strong> (top right of that page).</li>
          <li>Click <strong>Load unpacked</strong> and choose the unzipped <code>store-scraper-extension</code> folder.</li>
          <li>Pin it from the puzzle-piece menu, then click it on any site.</li>
        </ol>
        <p className="inv-modal__esc">
          {browser} only allows extensions outside its web store to be added this way, so a page cannot install it in one click.{' '}
          {env.isLocal
            ? <>The dashboard must be running (<code>npm run dashboard</code>) whenever you use the extension.</>
            : <>The extension is already set up for this dashboard (<code>{env.host}</code>), so there is nothing to configure.</>}
        </p>
        <div className="ext-actions"><button type="button" className="btn btn--ghost" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
