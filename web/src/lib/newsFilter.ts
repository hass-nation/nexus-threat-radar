// Pure headline filtering helpers for the NEWS pane. No SolidJS, no DOM.
// Filtering only hides rows that are already in the snapshot; it never
// invents or reorders headlines.

import type { MarketSnapshot, SnapshotLocalNewsItem, SnapshotNewsItem } from './marketLive';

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

/** Normalize a country name for matching: trim, lowercase, collapse spaces. */
function normalizeCountryName(name: string | null | undefined): string {
  return (name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Country-name variants that GDELT and other feeds use for a map country. */
const COUNTRY_NAME_ALIASES: Record<string, string> = {
  'united states': 'US',
  'united states of america': 'US',
  'usa': 'US',
  'u.s.': 'US',
  'u.s.a.': 'US',
  'china': 'CN',
  "people's republic of china": 'CN',
  'uk': 'GB',
  'britain': 'GB',
  'great britain': 'GB',
  'türkiye': 'TR',
  'turkiye': 'TR',
  'czechia': 'CZ',
  'ivory coast': 'CI',
  "côte d'ivoire": 'CI',
  "cote d'ivoire": 'CI',
  'burma': 'MM',
  'bahamas': 'BS',
  'gambia': 'GM',
  'swaziland': 'SZ',
  'macedonia': 'MK',
  'dr congo': 'CD',
  'drc': 'CD',
  'congo-kinshasa': 'CD',
  'congo': 'CG',
  'congo-brazzaville': 'CG',
  'timor-leste': 'TL',
  'viet nam': 'VN',
  'republic of korea': 'KR',
  'korea, south': 'KR',
  'russian federation': 'RU',
  'syrian arab republic': 'SY',
  'lao pdr': 'LA',
  'taiwan, province of china': 'TW',
  'state of palestine': 'PS',
};

interface LocalCountryIndex {
  codes: Set<string>;
  byName: Map<string, string>;
}

/** One country index per snapshot object; rebuilding it on every row is wasteful. */
const countryIndexCache = new WeakMap<MarketSnapshot, LocalCountryIndex>();

function localCountryIndex(snapshot: MarketSnapshot): LocalCountryIndex {
  const cached = countryIndexCache.get(snapshot);
  if (cached) return cached;
  const codes = new Set<string>();
  const byName = new Map<string, string>();
  for (const row of snapshot.local_news) {
    const code = (row.country_code ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) continue;
    codes.add(code);
    const name = normalizeCountryName(row.country);
    if (name && !byName.has(name)) byName.set(name, code);
  }
  const index: LocalCountryIndex = { codes, byName };
  countryIndexCache.set(snapshot, index);
  return index;
}

/**
 * ISO alpha-2 country code that links a headline to a map country, or null.
 * Local headlines already carry their code. Other headlines may carry a country
 * name (GDELT); resolve it against the local-news country names of the same
 * snapshot, then a small alias list. Only codes present in the snapshot are
 * returned, so every link points to a country the map can show.
 */
export function newsItemCountryCode(
  item: SnapshotNewsItem,
  snapshot: MarketSnapshot | null | undefined,
): string | null {
  if (!snapshot) return null;
  const index = localCountryIndex(snapshot);
  if (index.codes.size === 0) return null;
  const direct = ((item as Partial<SnapshotLocalNewsItem>).country_code ?? '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(direct) && index.codes.has(direct)) return direct;
  const name = normalizeCountryName(item.country);
  if (!name) return null;
  const byName = index.byName.get(name);
  if (byName) return byName;
  const alias = COUNTRY_NAME_ALIASES[name];
  return alias && index.codes.has(alias) ? alias : null;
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
