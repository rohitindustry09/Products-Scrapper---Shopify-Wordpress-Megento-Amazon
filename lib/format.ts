export const money = (value: number | null | undefined): string =>
  typeof value === 'number' ? `₹${value.toLocaleString('en-IN')}` : '—';

export function relativeTime(isoString: string): string {
  const minutes = Math.round((Date.now() - new Date(isoString).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export const PLATFORM_LABELS: Record<string, string> = {
  shopify: 'Shopify',
  wordpress: 'WordPress',
  magento: 'Magento',
  amazon: 'Amazon',
  generic: 'Website',
};

export function jobTarget(job: { platform: string; inputUrl: string; keywords?: string[]; urls?: string[]; skus?: string[] }): string {
  if (job.platform === 'amazon' && job.keywords?.length) return job.keywords.join(', ');
  if (job.urls?.length) return `${job.inputUrl} · ${job.urls.length} selected`;
  if (job.skus?.length) return `${job.inputUrl} · ${job.skus.length} SKU${job.skus.length === 1 ? '' : 's'}`;
  return job.inputUrl;
}
