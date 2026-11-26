'use client';

import { useState, type FormEvent } from 'react';
import { getErrorMessage, post } from '@/lib/api';

type Props = {
  hidden: boolean;
  onStart: (jobId: string) => void;
};

/** Amazon keyword search: no URL or mode toggle, deliberately slow so Amazon does not block the run. */
export function AmazonForm({ hidden, onStart }: Props) {
  const [keywords, setKeywords] = useState('');
  const [url, setUrl] = useState('');
  const [maxPages, setMaxPages] = useState(3);
  const [workers, setWorkers] = useState(2);
  const [fetchDetails, setFetchDetails] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { jobId } = await post<{ jobId: string }>('/scrape', {
        platform: 'amazon', mode: 'keywords', keywords, url: url.trim(), maxPages, fetchDetails, fresh, workers,
      });
      onStart(jobId);
    } catch (failure) {
      setError(getErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel panel--amazon" id="panel-amazon" role="tabpanel" hidden={hidden}>
      <p className="panel__note">Searches Amazon like a shopper would — no API key. Slow and polite by design: if Amazon shows a robot check, the run stops, keeps what it collected, and can be resumed later.</p>
      <form className="panel__form" onSubmit={submit}>
        <label className="field">
          <span className="field__label">Categories / keywords <em>(separate with commas or new lines — or paste an Amazon search URL)</em></span>
          <textarea name="keywords" rows={3} placeholder="keyboard Prodot, mouse HP, gaming headset" required value={keywords} onChange={(event) => setKeywords(event.target.value)} />
          <small className="field__hint">Add a brand after the category to keep <b>only that brand</b>: <code>keyboard Prodot</code>. For a multi-word brand use a bar: <code>keyboard | Logitech G</code>. No brand = every brand.</small>
        </label>

        <div className="fgrid">
          <label className="field">
            <span className="field__label">Amazon site <em>(optional — defaults to amazon.in)</em></span>
            <input type="text" name="url" placeholder="https://www.amazon.in" value={url} onChange={(event) => setUrl(event.target.value)} />
          </label>
          <label className="field field--workers">
            <span className="field__label">Result pages per keyword <em>(1–7, about 16–24 products each)</em></span>
            <input type="number" name="maxPages" min={1} max={7} inputMode="numeric" value={maxPages} onChange={(event) => setMaxPages(Number(event.target.value))} />
          </label>
        </div>

        <div className="opts">
          <label className="opt">
            <input type="checkbox" name="fetchDetails" checked={fetchDetails} onChange={(event) => setFetchDetails(event.target.checked)} />
            <span><span className="opt__t">Also open every product page</span><span className="opt__d">Adds description, all images, brand and spec table. Needed for a full Shopify import, but slower and more likely to be blocked.</span></span>
          </label>
          <label className="opt">
            <input type="checkbox" name="fresh" checked={fresh} onChange={(event) => setFresh(event.target.checked)} />
            <span><span className="opt__t">Fetch fresh data</span><span className="opt__d">Ignore results saved in the last 12 hours to pick up new prices and stock.</span></span>
          </label>
        </div>

        <details className="adv">
          <summary>Advanced options</summary>
          <div className="adv__body">
            <label className="field field--workers">
              <span className="field__label">Workers <em>(only when opening product pages; 1–4 — keep it low so Amazon does not block you)</em></span>
              <input type="number" name="workers" min={1} max={4} inputMode="numeric" value={workers} onChange={(event) => setWorkers(Number(event.target.value))} />
            </label>
          </div>
        </details>

        <div className="panel__actions">
          <button type="submit" className="btn btn--primary" disabled={busy}>Start scraping</button>
        </div>
        <p className={`probe-result${error ? ' fail' : ''}`}>{error}</p>
      </form>
    </div>
  );
}
