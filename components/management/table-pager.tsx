"use client";

import { useState } from "react";

/** A batch can hold 1,000 learners; drawing them all at once makes the page slow. */
const ROWS_PER_PAGE = 100;

/** Shows a long list 100 rows at a time. The page stays valid when the list gets shorter. */
export function usePagedRows(total: number) {
  const [chosenPage, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(total / ROWS_PER_PAGE));
  const page = Math.min(chosenPage, pageCount);
  const start = (page - 1) * ROWS_PER_PAGE;
  return { end: Math.min(start + ROWS_PER_PAGE, total), page, pageCount, setPage, start, total };
}

export function TablePager({ paging: { end, page, pageCount, setPage, start, total } }: { paging: ReturnType<typeof usePagedRows> }) {
  if (pageCount <= 1) {
    return null;
  }
  const buttonClassName = "rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-50";
  return (
    <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-xs text-slate-600 sm:px-5">
      <span>
        {start + 1}–{end} of {total} learners
      </span>
      <span className="flex gap-2">
        <button type="button" className={buttonClassName} disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Previous
        </button>
        <button type="button" className={buttonClassName} disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
          Next
        </button>
      </span>
    </div>
  );
}
