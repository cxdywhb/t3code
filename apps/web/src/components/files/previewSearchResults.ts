// Each page crosses the worker boundary with bounded snippets, even for millions of matches.
export const SEARCH_PAGE_SIZE = 40;
export interface PreviewHit {
  row: number;
  column?: number;
  chunk?: number;
  position?: number;
  text: string;
}
export interface SearchPage {
  total: number;
  hits: PreviewHit[];
}
export function collectHit(
  page: SearchPage,
  offset: number,
  row: number,
  column: number | undefined,
  value: string,
  at: number,
) {
  const index = page.total++;
  if (index < offset || index >= offset + SEARCH_PAGE_SIZE) return;
  const start = Math.max(0, at - 30);
  page.hits.push({
    row,
    ...(column !== undefined && { column }),
    text: (start ? "…" : "") + value.slice(start, start + 120),
  });
}

// Binary search the sorted skipped tracks. A skip at i moves every displayed index >= skipped[i] - i.
export function originalRow(display: number, skipped: readonly number[]) {
  let low = 0;
  let high = skipped.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (skipped[mid]! - mid <= display) low = mid + 1;
    else high = mid;
  }
  return display + low;
}

export function currentIndex(original: number, deleted: readonly number[]) {
  let low = 0;
  let high = deleted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (deleted[mid]! < original) low = mid + 1;
    else high = mid;
  }
  return original - low;
}
