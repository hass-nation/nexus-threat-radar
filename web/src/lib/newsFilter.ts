// Pure headline filtering helpers for the NEWS pane. No SolidJS, no DOM.
// Filtering only hides rows that are already in the snapshot; it never
// invents or reorders headlines.

import type { SnapshotNewsItem } from './marketLive';

/** Source filter value that shows every source. */
export const ALL_NEWS_SOURCES = 'all';

/** Trim and lowercase a user query; an empty string means "no query". */
export function normalizeNewsQuery(query: string): string {
  return (query ?? '').trim().toLowerCase();
}

/** True when the item matches the query on title, source label or domain. */
export function newsItemMatches(item: SnapshotNewsItem, query: string): boolean {
  const needle = normalizeNewsQuery(query);
  if (!needle) return true;
  const fields = [item.title, item.source, item.domain ?? ''];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

/** Filter headlines by query only (case-insensitive; empty query keeps all). */
export function filterNewsByQuery<T extends SnapshotNewsItem>(
  items: readonly T[],
  query: string,
): T[] {
  const needle = normalizeNewsQuery(query);
  if (!needle) return [...items];
  return items.filter((item) => newsItemMatches(item, needle));
}

/** Filter headlines by source id; `ALL_NEWS_SOURCES` keeps everything. */
export function filterNewsBySource<T extends SnapshotNewsItem>(
  items: readonly T[],
  sourceId: string,
): T[] {
  if (!sourceId || sourceId === ALL_NEWS_SOURCES) return [...items];
  return items.filter((item) => item.source_id === sourceId);
}

/** Combined query + source filter for the world headline list. */
export function filterNewsItems<T extends SnapshotNewsItem>(
  items: readonly T[],
  query: string,
  sourceId: string = ALL_NEWS_SOURCES,
): T[] {
  return filterNewsBySource(filterNewsByQuery(items, query), sourceId);
}

/** Unique source ids present in the list, in first-appearance order. */
export function newsSourceIds<T extends SnapshotNewsItem>(items: readonly T[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of items) {
    if (!item.source_id || seen.has(item.source_id)) continue;
    seen.add(item.source_id);
    ids.push(item.source_id);
  }
  return ids;
}
