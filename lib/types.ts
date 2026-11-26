export type Platform = 'shopify' | 'wordpress' | 'magento' | 'amazon' | 'generic';
export type JobStatus = 'queued' | 'discovering' | 'scraping' | 'done' | 'error' | 'cancelled' | 'interrupted';

export const RUNNING_STATUSES: readonly string[] = ['queued', 'discovering', 'scraping'];
export const FINISHED_STATUSES: readonly string[] = ['done', 'error', 'cancelled', 'interrupted'];
export const RESUMABLE_STATUSES: readonly string[] = ['cancelled', 'interrupted', 'error'];

export interface JobSummary {
  id: string;
  platform: Platform;
  mode: string;
  status: string;
  statusMessage: string;
  inputUrl: string;
  keywords?: string[];
  urls?: string[];
  skus?: string[];
  scrapedCount: number;
  failedCount: number;
  totalDiscovered: number;
  failureCount?: number;
  maxImages?: number;
  /** Every image link across all the job's products. */
  totalImages?: number;
  cancelRequested?: boolean;
  finishedAt?: string;
  error?: string;
}

export interface CustomField {
  label: string;
  value: string;
}

export interface Product {
  name: string;
  url: string;
  sku?: string;
  price?: number | null;
  compareAtPrice?: number | null;
  images?: string[];
  videos?: string[];
  customFields?: CustomField[];
  isOutOfStock?: boolean | null;
  stockQuantity?: number | null;
  availability?: string;
}

export interface Failure {
  input: string;
  error: string;
}

export interface CachedJob {
  jobId: string;
  scrapedCount: number;
  totalDiscovered: number;
  failedCount: number;
  finishedAt: string;
}

export interface InventoryJobSummary {
  id: string;
  origin: string;
  status: string;
  statusMessage: string;
  error?: string;
  skus?: string[];
  missingSkus?: string[];
  totalProducts?: number;
  products?: unknown[];
  withExactQuantity: number;
  withoutQuantity: number;
  cancelRequested?: boolean;
  scopeGranted: boolean | null;
  scopeReason?: string;
  rateLimited?: boolean;
  rateLimitRetryAfterSeconds?: number;
  rateLimitHits?: number;
  rateLimitResumesAt?: string;
}

export interface InventoryVariant {
  title?: string;
  sku?: string | null;
  price?: number | null;
  available: boolean;
  quantity: number | null;
  quantitySource?: string;
}

export interface InventoryRow {
  product: { url: string; title: string };
  variant: InventoryVariant;
}

export interface MediaPreview {
  products: number;
  images: number;
  selected: number;
  maxImages: number;
  positionCounts: number[];
  site: string;
  rows?: number;
  skipped?: number;
  sample: Array<{ name: string; sku: string; image: string; imageCount: number }>;
}

export interface Page<T> {
  total: number;
  items: T[];
}
