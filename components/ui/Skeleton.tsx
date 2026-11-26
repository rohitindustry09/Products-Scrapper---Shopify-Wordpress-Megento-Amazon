import type { CSSProperties } from 'react';

type SkeletonProps = {
  className?: string;
  style?: CSSProperties;
};

/** A shimmering placeholder block. Size it with `style` or a modifier class (skel--line, skel--pill, ...). */
export function Skeleton({ className = '', style }: SkeletonProps) {
  return <span className={`skel ${className}`.trim()} style={style} aria-hidden="true" />;
}

const widths = (...values: number[]) => values.map((value) => ({ width: `${value}%` }));

/** Placeholder rows for the "Recent jobs" / "Recent runs" lists. */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading recent runs">
      {Array.from({ length: rows }, (_, index) => (
        <div className="skel-row" key={index}>
          <div className="skel-line-group">
            <Skeleton className="skel--pill" style={{ width: 72 }} />
            <Skeleton className="skel--line" style={{ width: '38%', marginLeft: 'auto' }} />
          </div>
          <Skeleton className="skel--line" style={widths(78 - index * 10)[0]} />
        </div>
      ))}
    </div>
  );
}

/** Placeholder for the active-job card while its first status is on the way. */
export function JobSkeleton() {
  return (
    <section className="tile is-main span-12 job tile--skeleton" role="status" aria-busy="true" aria-label="Loading job">
      <div className="skel-stack">
        <Skeleton className="skel--title" style={{ width: 'min(420px, 60%)' }} />
        <Skeleton className="skel--line" style={{ width: 'min(260px, 40%)' }} />
      </div>
      <div className="stats">
        <Skeleton className="skel--stat" />
        <Skeleton className="skel--stat" />
        <Skeleton className="skel--stat" />
      </div>
      <Skeleton className="skel--bar" style={{ marginTop: 18 }} />
    </section>
  );
}

/** Placeholder product cards, laid out in the same grid as the real ones. */
export function ResultsSkeleton({ cards = 8 }: { cards?: number }) {
  return (
    <div className="results__list" role="status" aria-busy="true" aria-label="Loading products">
      {Array.from({ length: cards }, (_, index) => (
        <article className="product-card product-card--skeleton" key={index}>
          <div className="product-card__media"><Skeleton className="skel--fill" /></div>
          <div className="product-card__body">
            <Skeleton className="skel--line" style={{ width: '88%' }} />
            <Skeleton className="skel--line" style={{ width: '56%' }} />
            <Skeleton className="skel--line" style={{ width: '34%' }} />
          </div>
        </article>
      ))}
    </div>
  );
}

/** Placeholder rows for the inventory table body. */
export function TableSkeleton({ rows = 6, columns = 6 }: { rows?: number; columns?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <tr key={row} aria-hidden="true">
          {Array.from({ length: columns }, (_, column) => (
            <td key={column}><Skeleton className="skel--line" style={{ width: column === 0 ? '80%' : '55%' }} /></td>
          ))}
        </tr>
      ))}
    </>
  );
}
