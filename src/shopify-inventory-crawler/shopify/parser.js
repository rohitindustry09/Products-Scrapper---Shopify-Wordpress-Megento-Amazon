const toMoney = (value) => {
  const num = Number.parseFloat(value);
  return Number.isFinite(num) ? num : null; // plain decimal currency units, e.g. 1299.00 — matches this repo's other exporters
};

/** Normalizes a raw Shopify catalog product + its resolved inventory into the output contract. */
export function parseProduct(rawProduct, origin, inventoryByVariantId) {
  return {
    id: String(rawProduct.id),
    title: rawProduct.title,
    handle: rawProduct.handle,
    url: `${origin}/products/${rawProduct.handle}`,
    vendor: rawProduct.vendor ?? null,
    productType: rawProduct.product_type || null,
    tags: rawProduct.tags ?? [],
    images: (rawProduct.images ?? []).map((img) => img.src),
    variants: (rawProduct.variants ?? []).map((variant) => {
      const inventory = inventoryByVariantId?.[variant.id] ?? {
        available: variant.available ?? null,
        quantity: null,
        quantitySource: 'not_checked',
      };
      return {
        id: String(variant.id),
        title: variant.title,
        sku: variant.sku || null,
        price: toMoney(variant.price),
        compareAtPrice: toMoney(variant.compare_at_price),
        available: inventory.available,
        quantity: inventory.quantity,
        quantitySource: inventory.quantitySource,
      };
    }),
  };
}
