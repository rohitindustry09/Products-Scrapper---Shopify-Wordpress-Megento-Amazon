type Props = {
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
};

/** "1–100 of 1,240" with previous / next buttons. `page` is zero-based. */
export function Pager({ total, page, pageSize, onPage }: Props) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const start = total === 0 ? 0 : page * pageSize + 1;
  const end = Math.min(total, (page + 1) * pageSize);

  return (
    <div className="pager">
      <button type="button" title="Previous page" aria-label="Previous page" disabled={page <= 0} onClick={() => onPage(page - 1)}>‹</button>
      <span className="pager__range">{start.toLocaleString()}–{end.toLocaleString()} of {total.toLocaleString()}</span>
      <button type="button" title="Next page" aria-label="Next page" disabled={page + 1 >= pageCount} onClick={() => onPage(page + 1)}>›</button>
    </div>
  );
}
