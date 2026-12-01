/**
 * Supabase (PostgREST) caps every response at `max-rows` — 1000 by default —
 * and silently drops the rest. A branch with more deposits than that would
 * lose customers from the list and from every dashboard total, so full reads go
 * through here and are fetched page by page.
 */

export const PAGE_SIZE = 1000;

/** Upper bound so a runaway loop can never hammer the database. */
export const MAX_PAGES = 200;

type PageResult<T> = {
  data: T[] | null;
  error: { message: string } | null;
};

/**
 * `fetchPage(from, to)` must return rows `from..to` (inclusive) of a query with
 * a STABLE, unique ordering (e.g. created_at + id), otherwise rows could be
 * skipped or repeated between pages. Pages are requested until one comes back
 * empty, so this works whatever `max-rows` the project is configured with —
 * even one smaller than PAGE_SIZE.
 */
export async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize: number = PAGE_SIZE,
): Promise<{ data: T[]; error: null } | { data: null; error: { message: string } }> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = rows.length;
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) return { data: null, error };
    if (!data || data.length === 0) return { data: rows, error: null };
    rows.push(...data);
  }
  return {
    data: null,
    error: { message: `more than ${MAX_PAGES} pages of rows` },
  };
}
