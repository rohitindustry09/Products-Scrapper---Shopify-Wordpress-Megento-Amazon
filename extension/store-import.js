// Reads a whole Shopify store's public product list from inside the store's own tab, then hands it to the dashboard.
// Injected into the page on demand, so the requests come from your browser like any other visit.
(() => {
  const PAGE_LIMIT = 250;
  const GAP_MS = 1000;
  const MAX_ATTEMPTS = 6;
  const MAX_WAIT_SECONDS = 120;

  const slim = (p) => ({
    id: p.id, title: p.title, handle: p.handle, vendor: p.vendor, body_html: p.body_html, product_type: p.product_type, tags: p.tags,
    variants: (p.variants || []).slice(0, 1).map((v) => ({ sku: v.sku, price: v.price, compare_at_price: v.compare_at_price, available: v.available })),
    images: (p.images || []).map((image) => ({ src: image.src })),
  });

  /** Every product, or null if cancelled. Waits as long as the store asks when it says "too many requests". */
  async function collect({ origin, fetchFn = (url) => fetch(url, { credentials: 'same-origin' }), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onStatus = () => {}, isCancelled = () => false }) {
    const products = [];
    for (let page = 1; ; page += 1) {
      let response;
      for (let attempt = 1; ; attempt += 1) {
        if (isCancelled()) return null;
        response = await fetchFn(`${origin}/products.json?limit=${PAGE_LIMIT}&page=${page}`);
        if (response.status !== 429) break;
        if (attempt >= MAX_ATTEMPTS) throw new Error('The store kept answering "too many requests" (429). Wait a while and try again.');
        const asked = Number(response.headers.get('retry-after')) || 60;
        for (let left = Math.min(asked, MAX_WAIT_SECONDS); left > 0; left -= 1) {
          if (isCancelled()) return null;
          onStatus(`The store asked us to wait: ${left}s… (${products.length} products so far)`);
          await sleep(1000);
        }
      }
      if (response.status === 404) throw new Error('This site has no public product list, so it is not a Shopify store.');
      if (!response.ok) throw new Error(`The store answered with an error (${response.status}).`);
      const batch = (await response.json()).products || [];
      products.push(...batch.map(slim));
      onStatus(`Reading the store… ${products.length} products`);
      if (batch.length < PAGE_LIMIT) return products;
      await sleep(GAP_MS);
    }
  }

  let running = false;

  /** A small progress card on the store page; the popup is gone by the time the work is done. */
  function createCard(onCancel) {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;right:20px;bottom:20px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      .card{display:flex;gap:14px;align-items:center;max-width:380px;background:#0b0d12;color:#fff;padding:14px 18px;border-radius:18px;font:600 13px/1.4 system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.35)}
      button{font:inherit;background:#0763ff;color:#fff;border:0;border-radius:999px;padding:7px 14px;cursor:pointer}
    </style><div class="card" role="status"><span></span><button type="button">Cancel</button></div>`;
    const text = root.querySelector('span');
    const button = root.querySelector('button');
    let finished = false;
    button.addEventListener('click', () => {
      if (finished) { host.remove(); return; }
      onCancel();
      button.disabled = true;
    });
    document.documentElement.appendChild(host);
    return {
      say: (message) => { text.textContent = message; },
      finish: (message) => { text.textContent = message; finished = true; button.disabled = false; button.textContent = 'Close'; },
    };
  }

  async function run() {
    if (running) return;
    running = true;
    let cancelled = false;
    const card = createCard(() => { cancelled = true; });
    try {
      card.say('Reading the store…');
      const products = await collect({ origin: location.origin, onStatus: card.say, isCancelled: () => cancelled });
      if (!products) return card.finish('Cancelled.');
      if (products.length === 0) return card.finish('This store lists no products.');
      card.say(`Sending ${products.length} products to the dashboard…`);
      const answer = await chrome.runtime.sendMessage({ type: 'import-store', url: location.origin, products });
      if (!answer || !answer.ok) throw new Error((answer && answer.error) || 'No answer from the extension.');
      card.finish(`Done: ${answer.count} products sent. The dashboard is opening.`);
    } catch (error) {
      card.finish(error.message);
    } finally {
      running = false;
    }
  }

  globalThis.__ssStore = { collect, run };
})();
