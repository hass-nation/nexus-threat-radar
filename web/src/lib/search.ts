// Global search matchers for the command palette.
//
// Pure ranking helpers over data the browser already holds: Natural Earth
// country names, the static news snapshot, IMF PortWatch chokepoints and the
// USGS earthquake list. Search never invents a row and never fetches.

import { getCountryFeatures } from './countryGeometry';
import type { ChokepointTransit, EarthquakeEvent, MarketSnapshot, SnapshotNewsItem } from './marketLive';
import { fuzzyScore } from './palette';

export interface SearchableCountry {
  cc: string;
  name: string;
}

let countryCache: SearchableCountry[] | null = null;

/** Every Natural Earth 1:50m country with an ISO alpha-2 code, sorted by name. */
export function searchableCountries(): SearchableCountry[] {
  if (countryCache) return countryCache;
  const seen = new Set<string>();
  const out: SearchableCountry[] = [];
  for (const feature of getCountryFeatures()) {
    if (!feature.cc || seen.has(feature.cc)) continue;
    if (!/^[A-Z]{2}$/.test(feature.cc)) continue;
    seen.add(feature.cc);
    out.push({ cc: feature.cc, name: feature.name || feature.cc });
  }
  out.sort((a, b) => a.name.localeCompare(b.name) || a.cc.localeCompare(b.cc));
  countryCache = out;
  return countryCache;
}

function rank<T>(items: readonly T[], query: string, score: (item: T) => number, limit: number): T[] {
  const q = query.trim();
  if (!q) return [];
  return items
    .map((item, index) => ({ item, index, value: score(item) }))
    .filter((entry) => entry.value > 0)
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.item);
}

/** Match countries by name or ISO code (code match ranks first on exact hit). */
export function matchCountries(
  countries: readonly SearchableCountry[],
  query: string,
  limit = 6,
): SearchableCountry[] {
  const q = query.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(q)) return rank(countries, query, (c) => fuzzyScore(query, c.name), limit);
  const exact = countries.find((c) => c.cc === q);
  if (exact) return [exact];
  const rest = rank(countries, query, (c) => Math.max(fuzzyScore(query, c.name), fuzzyScore(query, c.cc) * 0.8), limit);
  return rest;
}

/** Word-level match: exact token beats prefix, prefix beats inner substring. */
function termScore(q: string, text: string): number {
  const needle = q.trim().toLowerCase();
  if (!needle) return 0;
  let best = 0;
  for (const token of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!token) continue;
    if (token === needle) best = Math.max(best, 160);
    else if (token.startsWith(needle)) best = Math.max(best, 120);
    else if (token.includes(needle)) best = Math.max(best, 100);
  }
  return best;
}

/** Match snapshot headlines by title, source label or publisher domain. */
export function matchNews(snapshot: MarketSnapshot | null, query: string, limit = 6): SnapshotNewsItem[] {
  if (!snapshot) return [];
  const q = query.trim();
  if (q.length < 2) return [];
  const seen = new Set<string>();
  const pool: SnapshotNewsItem[] = [];
  for (const item of [...snapshot.local_news, ...snapshot.news]) {
    const key = (item.url ?? item.title).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    pool.push(item);
  }
  return rank(
    pool,
    q,
    (item) =>
      Math.max(
        fuzzyScore(q, item.title) * 1.2,
        termScore(q, `${item.source} ${item.domain ?? ''}`) * 0.5,
      ),
    limit,
  );
}

/** Match IMF PortWatch chokepoints by name or id. */
export function matchChokepoints(
  rows: readonly ChokepointTransit[],
  query: string,
  limit = 3,
): ChokepointTransit[] {
  return rank(rows, query, (row) => Math.max(fuzzyScore(query, row.portname), fuzzyScore(query, row.portid) * 0.4), limit);
}

/** Match USGS earthquakes by place name. */
export function matchQuakes(events: readonly EarthquakeEvent[], query: string, limit = 3): EarthquakeEvent[] {
  return rank(events, query, (event) => fuzzyScore(query, event.place), limit);
}

/** Trim a long headline for a single palette row without inventing text. */
export function clipLabel(text: string, max = 84): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}
