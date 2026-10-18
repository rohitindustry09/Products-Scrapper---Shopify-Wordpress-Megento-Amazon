const PRICE_PATTERN = /[\d][\d,]*(?:\.\d+)?/;

/** "₹1,050.00" -> 1050 ; returns null when no number is present. */
export const toNumber = (text) => {
  if (!text) return null;
  const match = String(text).match(PRICE_PATTERN);
  if (!match) return null;
  const value = Number.parseFloat(match[0].replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
};

const discountPercent = (price, compareAtPrice) => {
  if (!price || !compareAtPrice || compareAtPrice <= price) return null;
  return Math.round(((compareAtPrice - price) / compareAtPrice) * 100);
};

/**
 * WooCommerce renders a discounted product as <del>old</del><ins>new</ins> and a
 * full-price product as a bare amount. Normalises both into the same shape.
 */
export function parsePrice($, $scope) {
  const saleText = $scope.find('ins .woocommerce-Price-amount').first().text();
  const strikeText = $scope.find('del .woocommerce-Price-amount').first().text();

  const salePrice = toNumber(saleText);
  const compareAtPrice = toNumber(strikeText);

  if (salePrice !== null) {
    return {
      price: salePrice,
      compareAtPrice,
      discountPercent: discountPercent(salePrice, compareAtPrice),
      onSale: compareAtPrice !== null,
    };
  }

  const regularPrice = toNumber($scope.find('.woocommerce-Price-amount').first().text());
  return {
    price: regularPrice,
    compareAtPrice: null,
    discountPercent: null,
    onSale: false,
  };
}
