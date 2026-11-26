export type StorePlatform = 'shopify' | 'wordpress' | 'magento';
export type PlatformTab = StorePlatform | 'amazon';

export interface PlatformConfig {
  tab: PlatformTab;
  tabLabel: string;
}

export const PLATFORM_TABS: PlatformConfig[] = [
  { tab: 'shopify', tabLabel: 'Shopify' },
  { tab: 'wordpress', tabLabel: 'WooCommerce' },
  { tab: 'magento', tabLabel: 'Magento' },
  { tab: 'amazon', tabLabel: 'Amazon' },
];

export interface StoreFormConfig {
  note: string;
  urlModeLabel: string;
  urlLabel: string;
  urlPlaceholder: string;
  storePlaceholder: string;
  fieldsPlaceholder: string;
  classesPlaceholder: string;
  hasInsecureTls: boolean;
}

export const STORE_FORMS: Record<StorePlatform, StoreFormConfig> = {
  shopify: {
    note: "Uses the store's public /products.json API for structured data, plus the live page for custom spec fields and videos.",
    urlModeLabel: 'Specific collection URL',
    urlLabel: 'Collection URL',
    urlPlaceholder: 'https://bhunes.com/collections/brass-pooja-articles',
    storePlaceholder: 'https://bhunes.com',
    fieldsPlaceholder: 'Dimension\nPackage Contents\nMaterial\nWeight',
    classesPlaceholder: 'internal-features-list',
    hasInsecureTls: false,
  },
  wordpress: {
    note: 'Tries the WooCommerce REST API first for a full-store list, and falls back to crawling the category or shop page.',
    urlModeLabel: 'Specific category / shop URL',
    urlLabel: 'Category or shop URL',
    urlPlaceholder: 'https://blesskin.in/product-category/combo/',
    storePlaceholder: 'https://blesskin.in',
    fieldsPlaceholder: 'Dimension\nMaterial\nWeight',
    classesPlaceholder: 'internal-features-list',
    hasInsecureTls: true,
  },
  magento: {
    note: "Uses the store's public /graphql API (the same one its own storefront uses), so no per-product page fetch is needed unless you set a container class.",
    urlModeLabel: 'Specific category URL',
    urlLabel: 'Category URL',
    urlPlaceholder: 'https://www.dsc-cricket.com/gear/cricket-bats/english-willow.html',
    storePlaceholder: 'https://www.dsc-cricket.com',
    fieldsPlaceholder: 'Weight\nHandle',
    classesPlaceholder: 'product-attributes',
    hasInsecureTls: false,
  },
};

export const SKU_PLACEHOLDER = 'BHU5759A\nBHU5766A\nBHU5767A';
