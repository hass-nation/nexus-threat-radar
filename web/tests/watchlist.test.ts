import { describe, expect, it } from 'vitest';
import type { MarketSnapshot, SnapshotLocalNewsItem } from '../src/lib/marketLive';
import {
  LAST_VISIT_STORAGE_KEY,
  MAX_WATCHLIST,
  WATCHLIST_STORAGE_KEY,
  countNewLocalForCodes,
  countNewLocalForCountry,
  filterNewItems,
  isNewSince,
  loadLastVisit,
  loadWatchlist,
  newestPublishedAt,
  parseLastVisit,
  parseWatchlist,
  saveLastVisit,
  saveWatchlist,
  toggleWatchlist,
} from '../src/lib/watchlist';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

function localItem(cc: string, published: number | null, id: string): SnapshotLocalNewsItem {
  return {
    id,
    source_id: 'local',
    source: 'Google News',
    title: `Headline ${id}`,
    url: `https://example.org/${id}`,
    domain: 'example.org',
    published_at: published,
    country: cc,
    country_code: cc,
    language: 'en',
  };
}

function snapshot(local: SnapshotLocalNewsItem[]): MarketSnapshot {
  return {
    schema_version: 1,
    fetched_at: NOW,
    checked_at: NOW,
    notice: 'snapshot',
    news: [],
    local_news: local,
    quotes: [],
    sources: {},
  };
}

describe('watchlist storage', () => {
  it('parses valid unique codes and drops invalid entries', () => {
    expect(parseWatchlist(null)).toEqual([]);
    expect(parseWatchlist('not json')).toEqual([]);
    expect(parseWatchlist('{"a":1}')).toEqual([]);
    expect(parseWatchlist(JSON.stringify(['de', 'US', 'de', 'DEU', 42, '', 'fr']))).toEqual(['DE', 'US', 'FR']);
  });

  it('caps the watchlist at the maximum length', () => {
    const many = Array.from({ length: MAX_WATCHLIST + 10 }, (_, i) => String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)));
    expect(parseWatchlist(JSON.stringify(many))).toHaveLength(MAX_WATCHLIST);
  });

  it('loads and saves through storage with defensive fallbacks', () => {
    const storage = memoryStorage();
    saveWatchlist(storage, ['de', 'us']);
    expect(storage.getItem(WATCHLIST_STORAGE_KEY)).toBe('["DE","US"]');
    expect(loadWatchlist(storage)).toEqual(['DE', 'US']);
    expect(loadWatchlist(null)).toEqual([]);
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadWatchlist(broken)).toEqual([]);
    expect(() => saveWatchlist(broken, ['DE'])).not.toThrow();
  });

  it('toggles codes without mutating the input and refuses invalid codes', () => {
    const base = ['DE'];
    expect(toggleWatchlist(base, 'us')).toEqual(['DE', 'US']);
    expect(toggleWatchlist(base, 'DE')).toEqual([]);
    expect(base).toEqual(['DE']);
    expect(toggleWatchlist(base, 'X')).toEqual(['DE']);
    expect(toggleWatchlist(base, '')).toEqual(['DE']);
  });
});

describe('last visit and NEW markers', () => {
  it('parses and saves the last-visit time', () => {
    expect(parseLastVisit(null)).toBeNull();
    expect(parseLastVisit('abc')).toBeNull();
    expect(parseLastVisit('0')).toBeNull();
    expect(parseLastVisit(String(NOW))).toBe(NOW);
    const storage = memoryStorage();
    saveLastVisit(storage, NOW);
    expect(storage.getItem(LAST_VISIT_STORAGE_KEY)).toBe(String(NOW));
    expect(loadLastVisit(storage)).toBe(NOW);
    expect(loadLastVisit(null)).toBeNull();
    saveLastVisit(storage, Number.NaN);
    expect(storage.getItem(LAST_VISIT_STORAGE_KEY)).toBe(String(NOW));
  });

  it('marks only headlines published strictly after the last visit', () => {
    expect(isNewSince(NOW + 1, NOW)).toBe(true);
    expect(isNewSince(NOW, NOW)).toBe(false);
    expect(isNewSince(NOW - 1, NOW)).toBe(false);
    expect(isNewSince(null, NOW)).toBe(false);
    expect(isNewSince(NOW + 1, null)).toBe(false);
    expect(isNewSince(NOW + 1, 0)).toBe(false);
  });

  it('counts new local headlines for one country and a list of codes', () => {
    const snap = snapshot([
      localItem('DE', NOW + 5_000, 'de-new'),
      localItem('DE', NOW - 5_000, 'de-old'),
      localItem('US', NOW + 9_000, 'us-new'),
      localItem('FR', NOW + 9_000, 'fr-new'),
      localItem('DE', null, 'de-unknown'),
    ]);
    expect(countNewLocalForCountry(snap, 'de', NOW)).toBe(1);
    expect(countNewLocalForCountry(snap, 'DE', null)).toBe(0);
    expect(countNewLocalForCountry(null, 'DE', NOW)).toBe(0);
    expect(countNewLocalForCodes(snap, ['DE', 'US'], NOW)).toBe(2);
    expect(countNewLocalForCodes(snap, ['DE', 'US'], null)).toBe(0);
    expect(countNewLocalForCodes(snap, [], NOW)).toBe(0);
  });

  it('filters new items and finds the newest published time', () => {
    const items = [
      { published_at: NOW + 1 },
      { published_at: NOW - 1 },
      { published_at: null },
      { published_at: NOW },
    ];
    expect(filterNewItems(items, NOW)).toEqual([{ published_at: NOW + 1 }]);
    expect(filterNewItems(items, null)).toEqual([]);
    expect(newestPublishedAt(items)).toBe(NOW + 1);
    expect(newestPublishedAt([{ published_at: null }])).toBeNull();
  });
});
