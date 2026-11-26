import { money } from '@/lib/format';
import type { InventoryRow } from '@/lib/types';
import { Pager } from '../Pager';
import { TableSkeleton } from '../ui/Skeleton';

export type InventoryFilter = 'all' | 'exact' | 'none';

const FILTERS: Array<[InventoryFilter, string]> = [['all', 'All'], ['exact', 'With exact qty'], ['none', 'No count']];

type Props = {
  visible: boolean;
  loading: boolean;
  refreshing: boolean;
  rows: InventoryRow[];
  total: number;
  page: number;
  pageSize: number;
  filter: InventoryFilter;
  onFilter: (filter: InventoryFilter) => void;
  onPage: (page: number) => void;
};

function quantityClass(quantity: number | null): string {
  if (quantity == null) return 'qty--none';
  return quantity === 0 ? 'qty--zero' : 'qty--exact';
}

/** The per-variant stock table with its filter and pager. */
export function InventoryResults({ visible, loading, refreshing, rows, total, page, pageSize, filter, onFilter, onPage }: Props) {
  return (
    <section className="tile is-main span-12" id="results" hidden={!visible}>
      <div className="inv-toolbar">
        <div className="inv-filter" role="group" aria-label="Filter variants">
          {FILTERS.map(([value, label]) => (
            <button key={value} type="button" className={filter === value ? 'is-active' : ''} onClick={() => onFilter(value)}>{label}</button>
          ))}
        </div>
        <Pager total={total} page={page} pageSize={pageSize} onPage={onPage} />
      </div>
      <div className={`inv-table-wrap${refreshing ? ' is-refreshing' : ''}`}>
        <table className="inv-table">
          <thead>
            <tr><th>Product</th><th>SKU</th><th>Price</th><th>Status</th><th className="num">Quantity</th><th>Source</th></tr>
          </thead>
          <tbody data-list="">
            {loading && <TableSkeleton />}
            {!loading && rows.map(({ product, variant }, index) => (
              <tr key={`${product.url}-${variant.sku ?? ''}-${index}`}>
                <td className="title">
                  <a href={product.url} target="_blank" rel="noopener noreferrer">{product.title}</a>
                  {variant.title && variant.title !== 'Default Title' && <small>{variant.title}</small>}
                </td>
                <td>{variant.sku ?? '—'}</td>
                <td>{money(variant.price)}</td>
                <td><span className={`pill ${variant.available ? 'pill--in' : 'pill--out'}`}>{variant.available ? 'In stock' : 'Out of stock'}</span></td>
                <td className="num"><span className={`qty ${quantityClass(variant.quantity)}`}>{variant.quantity ?? '—'}</span></td>
                <td><span className="src">{variant.quantitySource ?? ''}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
