import { detectInventory } from '../shopify/inventory.js';

/**
 * Opt-in, lazy-loaded fallback for the rare case a theme injects product
 * data via a client-side XHR/fetch call after page load (so a static HTML
 * fetch never sees it) rather than embedding it in the initial HTML. Only
 * ever used when `config.browserFallbackEnabled` is true — this module is
 * never imported, and Playwright is never launched, otherwise.
 *
 * Note on expectations: in the research behind this crawler, inventory
 * quantity was never found even in the fully-rendered DOM, because Shopify
 * simply never sends it to the client at all (static or dynamic) unless the
 * store owner explicitly renders a number. Enabling this fallback will not
 * conjure a quantity out of thin air on a store that doesn't publish one —
 * it only helps for products whose *existing* public data loads late.
 *
 * Requires the optional `playwright` package (`npm install playwright`),
 * which is NOT a dependency of this module — installing it is your choice,
 * made only if you decide you need this fallback.
 */

let sharedBrowserPromise = null;

async function getBrowser() {
  if (!sharedBrowserPromise) {
    sharedBrowserPromise = (async () => {
      let chromium;
      try {
        ({ chromium } = await import('playwright'));
      } catch (error) {
        throw new Error(
          'Browser fallback is enabled but the optional "playwright" package is not installed. '
          + 'Run `npm install playwright` (and `npx playwright install chromium`) to use it, '
          + 'or leave browserFallbackEnabled off.',
        );
      }
      return chromium.launch({ headless: true });
    })();
  }
  return sharedBrowserPromise;
}

/** Renders a product page and re-runs inventory detection against the live DOM. */
export async function resolveInventoryViaBrowser(productUrl, variant) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.goto(productUrl, { waitUntil: 'networkidle', timeout: 20_000 });
    const html = await page.content();
    return detectInventory(variant, html);
  } finally {
    await page.close();
  }
}

export async function closeSharedBrowser() {
  if (!sharedBrowserPromise) return;
  const browser = await sharedBrowserPromise;
  await browser.close();
  sharedBrowserPromise = null;
}
