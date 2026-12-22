// Local watchlist and "new since last visit" helpers.
//
// Everything lives in localStorage on this browser only. Nothing is sent
// anywhere and no headline is invented: the NEW marker only compares a real
// snapshot `published_at` with the stored time of the previous visit.

import type { MarketSnapshot, SnapshotNewsItem } from './marketLive';

export const WATCHLIST_STORAGE_KEY = 'nexus.watchlist.v1';
export const LAST_VISIT_STORAGE_KEY = 'nexus.lastVisit.v1';
export const MAX_WATCHLIST = 24;

const CODE_RE = /^[A-Z]{2}$/;

type ReadStorage = Pick<Storage, 'getItem'> | null | undefined;
type WriteStorage = Pick<Storage, 'setItem'> | null | undefined;

/** Parse a stored watchlist: 2-letter codes, unique, capped, in stored order. */
export function parseWatchlist(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  for (const value of parsed) {
    if (typeof value !== 'string') continue;
    const code = value.trim().toUpperCase();
    if (!CODE_RE.test(code) || out.includes(code)) continue;
    out.push(code);
    if (out.length >= MAX_WATCHLIST) break;
  }
  return out;
}

export function loadWatchlist(storage: ReadStorage): string[] {
  if (!storage) return [];
  try {
    return parseWatchlist(storage.getItem(WATCHLIST_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveWatchlist(storage: WriteStorage, codes: readonly string[]): void {
  if (!storage) return;
  try {
    storage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(parseWatchlist(JSON.stringify(codes))));
  } catch {
    // Private mode: the watchlist stays in memory for this session.
  }
}

/** Add or remove one country code. Returns a new list, never mutates input. */
export function toggleWatchlist(codes: readonly string[], cc: string): string[] {
  const code = cc.trim().toUpperCase();
  if (!CODE_RE.test(code)) return [...codes];
  if (codes.includes(code)) return codes.filter((item) => item !== code);
  if (codes.length >= MAX_WATCHLIST) return [...codes];
  return [...codes, code];
}

export function isValidWatchCode(cc: string): boolean {
  return CODE_RE.test(cc.trim().toUpperCase());
}

/** Parse the stored previous-visit time (epoch ms), or null when absent/invalid. */
export function parseLastVisit(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.trunc(value);
}

export function loadLastVisit(storage: ReadStorage): number | null {
  if (!storage) return null;
  try {
    return parseLastVisit(storage.getItem(LAST_VISIT_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveLastVisit(storage: WriteStorage, ms: number): void {
  if (!storage || !Number.isFinite(ms) || ms <= 0) return;
  try {
    storage.setItem(LAST_VISIT_STORAGE_KEY, String(Math.trunc(ms)));
  } catch {
    // Storage unavailable; the last-visit marker simply does not advance.
  }
}

/** True when a headline was published strictly after the stored last visit. */
export function isNewSince(publishedAt: number | null | undefined, lastVisit: number | null): boolean {
  if (typeof publishedAt !== 'number' || !Number.isFinite(publishedAt) || publishedAt <= 0) return false;
  if (typeof lastVisit !== 'number' || !Number.isFinite(lastVisit) || lastVisit <= 0) return false;
  return publishedAt > lastVisit;
}

/** Local headlines published since the last visit for one country code. */
export function countNewLocalForCountry(
  snapshot: MarketSnapshot | null,
  cc: string,
  lastVisit: number | null,
): number {
  if (!snapshot || !lastVisit) return 0;
  const code = cc.trim().toUpperCase();
  let count = 0;
  for (const item of snapshot.local_news) {
    if (item.country_code === code && isNewSince(item.published_at, lastVisit)) count += 1;
  }
  return count;
}

/** All local headlines published since the last visit across the given codes. */
export function countNewLocalForCodes(
  snapshot: MarketSnapshot | null,
  codes: readonly string[],
  lastVisit: number | null,
): number {
  if (!snapshot || !lastVisit || codes.length === 0) return 0;
  const set = new Set(codes.map((code) => code.trim().toUpperCase()));
  let count = 0;
  for (const item of snapshot.local_news) {
    if (set.has(item.country_code) && isNewSince(item.published_at, lastVisit)) count += 1;
  }
  return count;
}

/** World or local headlines in a list that were published since the last visit. */
export function filterNewItems<T extends Pick<SnapshotNewsItem, 'published_at'>>(
  items: readonly T[],
  lastVisit: number | null,
): T[] {
  if (!lastVisit) return [];
  return items.filter((item) => isNewSince(item.published_at, lastVisit));
}

/** Newest published time in a list, or null when none has a valid time. */
export function newestPublishedAt(items: readonly Pick<SnapshotNewsItem, 'published_at'>[]): number | null {
  let newest: number | null = null;
  for (const item of items) {
    const ts = item.published_at;
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0 && (newest === null || ts > newest)) newest = ts;
  }
  return newest;
}
