import { useEffect, useRef, useState } from 'react';
import { money } from '@/lib/format';
import type { Product } from '@/lib/types';
import { Pager } from '../Pager';
import { ResultsSkeleton } from '../ui/Skeleton';

const VISIBLE_FIELD_COUNT = 6;

function StockBadge({ product }: { product: Product }) {
  if (product.isOutOfStock === true) {
    return <span className="product-card__stock-badge out-of-stock" title="Confirmed unavailable by the store.">Out of stock</span>;
  }
  if (product.isOutOfStock === false && product.stockQuantity != null) {
    // A real number the store itself chose to publish (e.g. a low-stock countdown widget).
    return <span className="product-card__stock-badge in-stock in-stock--confirmed" title="Exact count published by the store.">{product.stockQuantity} left</span>;
  }
  if (product.isOutOfStock === false) {
    // In stock, but the platform withholds the exact number: not something the scraper missed.
    return <span className="product-card__stock-badge in-stock in-stock--unconfirmed" title="This store doesn't publish an exact quantity for this product.">In stock</span>;
  }
  return <span className="product-card__stock-badge unknown">{product.availability || ''}</span>;
}

/** The image fades and de-blurs in once it has loaded, over a shimmering placeholder. */
function ProductImage({ src, alt }: { src?: string; alt: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);

  // A cached image can finish loading before React attaches onLoad.
  useEffect(() => {
    if (ref.current?.complete) setLoaded(true);
  }, [src]);

  return (
    // eslint-disable-next-line @next/next/no-img-element -- images come from arbitrary scraped stores
    <img ref={ref} className={loaded ? 'is-loaded' : undefined} loading="lazy" src={src} alt={alt} onLoad={() => setLoaded(true)} onError={() => setLoaded(true)} />
  );
}

function ProductCard({ product, removing, onRemove }: { product: Product; removing: boolean; onRemove: (product: Product) => void }) {
  const fields = product.customFields ?? [];
  const videoCount = product.videos?.length ?? 0;

  return (
    <article className={`product-card${removing ? ' is-removing' : ''}`}>
      <div className="product-card__media">
        <button
          type="button"
          className="product-card__remove"
          title="Remove this product from the list"
          aria-label={`Remove ${product.name} from the list`}
          onClick={() => onRemove(product)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
        <ProductImage src={product.images?.[0] || undefined} alt={product.name} />
        <StockBadge product={product} />
        <span className="product-card__media-count">{product.images?.length ?? 0} img{videoCount ? ` · ${videoCount} video` : ''}</span>
      </div>
      <div className="product-card__body">
        <h4>{product.name}</h4>
        <div className="product-card__price">{money(product.price)}{product.compareAtPrice ? <> <s>{money(product.compareAtPrice)}</s></> : null}</div>
        <div className="product-card__meta">{product.sku ? `SKU ${product.sku}` : ''}</div>
        <div className="product-card__fields">
          {fields.slice(0, VISIBLE_FIELD_COUNT).map((field, index) => <span key={`${field.label}-${index}`}>{field.label}: {field.value}</span>)}
          {fields.length > VISIBLE_FIELD_COUNT && <span>+{fields.length - VISIBLE_FIELD_COUNT} more</span>}
        </div>
      </div>
      <a className="product-card__link" href={product.url} target="_blank" rel="noopener noreferrer">Open ↗</a>
    </article>
  );
}

type Props = {
  /** True until the first page of results has arrived. */
  loading: boolean;
  /** True while another page is being fetched (the old one stays, softened). */
  refreshing: boolean;
  total: number;
  /** Images across every product in the job (not just this page). */
  totalImages: number;
  items: Product[];
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  /** Products whose removal is in progress (they play their exit animation). */
  removing: ReadonlySet<Product>;
  onRemove: (product: Product) => void;
};

export function ResultsPanel({ loading, refreshing, total, totalImages, items, page, pageSize, onPage, removing, onRemove }: Props) {
  return (
    <section className="tile is-main span-12 results" id="results" hidden={!loading && total === 0}>
      <div className="results__toolbar">
        <p className="results__totals"><strong>{total.toLocaleString()}</strong> products · <strong>{totalImages.toLocaleString()}</strong> images</p>
        <Pager total={total} page={page} pageSize={pageSize} onPage={onPage} />
      </div>
      {loading ? <ResultsSkeleton /> : (
        <div className={`results__list${refreshing ? ' is-refreshing' : ''}`} data-list="">
          {items.map((product, index) => <ProductCard key={`${product.url}-${index}`} product={product} removing={removing.has(product)} onRemove={onRemove} />)}
        </div>
      )}
    </section>
  );
}
