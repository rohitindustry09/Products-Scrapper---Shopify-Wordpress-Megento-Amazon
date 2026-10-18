import { detectInventory } from './inventory.js';

/**
 * Catalog JSON already has everything except real inventory detection, so
 * the only extra request this makes is one HTML fetch per product — and
 * even that is skipped entirely when incremental mode confirms the product
 * is unchanged since the last run (see cache.isUnchanged).
 */
export async function resolveProductInventory(rawProduct, { origin, httpClient, cache, incrementalEnabled }) {
  const productKey = rawProduct.handle;
  const updatedAt = rawProduct.updated_at ?? null;

  if (incrementalEnabled && cache?.isUnchanged(productKey, updatedAt)) {
    return { inventoryByVariantId: cache.getLedgerRecord(productKey), fromCache: true };
  }

  const anyVariantTrackedAndAvailable = (rawProduct.variants ?? []).some(
    (v) => v.available !== false, // could still be unavailable with no explicit flag; worth checking either way
  );

  // Only fetch the page when a variant is actually in stock (or ambiguous) —
  // a confirmed-unavailable variant's quantity is already known to be 0
  // straight from the catalog JSON, no page fetch needed for it.
  const needsPageFetch = anyVariantTrackedAndAvailable;
  const html = needsPageFetch
    ? await httpClient.getText(`${origin}/products/${rawProduct.handle}`)
    : null;

  const inventoryByVariantId = {};
  for (const variant of rawProduct.variants ?? []) {
    inventoryByVariantId[variant.id] = detectInventory(variant, html);
  }

  if (incrementalEnabled) cache?.remember(productKey, updatedAt, inventoryByVariantId);
  return { inventoryByVariantId, fromCache: false };
}
