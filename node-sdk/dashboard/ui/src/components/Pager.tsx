import { PAGE_SIZES } from "../preferences";

/**
 * The page numbers to show around `current`: always the first and the last
 * known page and the current page's neighbours, with "…" for each gap. When
 * the total is a lower bound (`exact` false) a trailing "…" says there is more.
 */
export function pageNumbers(current: number, last: number, exact: boolean): Array<number | "…"> {
  const wanted = new Set([1, last, current - 1, current, current + 1].filter((n) => n >= 1 && n <= last));
  const sorted = [...wanted].sort((a, b) => a - b);
  const items: Array<number | "…"> = [];
  sorted.forEach((n, index) => {
    if (index > 0 && n - sorted[index - 1] > 1) items.push("…");
    items.push(n);
  });
  if (!exact) items.push("…");
  return items;
}

export function Pager({ page, pageSize, shown, total, exact, onPage, onPageSize }: {
  page: number;
  pageSize: number;
  shown: number;
  total: number;
  exact: boolean;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const last = Math.max(page, Math.ceil(total / pageSize));
  const from = (page - 1) * pageSize + 1;
  const hasNext = exact ? page < last : true;
  return (
    <div className="pager">
      <span className="muted small">Showing {from}–{from + shown - 1} of {total.toLocaleString("en-US")}{exact ? "" : "+"} keys</span>
      <nav aria-label="Pages" className="pager-pages">
        <button type="button" className="ghost" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
        {pageNumbers(page, last, exact).map((item, index) => item === "…"
          ? <span key={`gap-${index}`} className="muted" aria-hidden="true">…</span>
          : (
            <button
              key={item}
              type="button"
              className={item === page ? "page current" : "page ghost"}
              aria-label={`Page ${item}`}
              aria-current={item === page ? "page" : undefined}
              onClick={() => onPage(item)}
            >{item}</button>
          ))}
        <button type="button" className="ghost" aria-label="Next page" disabled={!hasNext} onClick={() => onPage(page + 1)}>›</button>
      </nav>
      <label className="muted small pager-size">Rows per page
        <select value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))}>
          {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
    </div>
  );
}
