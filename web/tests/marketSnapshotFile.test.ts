import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MAX_SNAPSHOT_NEWS,
  SNAPSHOT_SOURCE_ORDER,
  normalizeMarketSnapshot,
  quoteFreshness,
  snapshotLocalCountries,
  snapshotSourceHealthList,
} from '../src/lib/marketLive';

// The committed snapshot produced by scripts/fetch-market-snapshot.py.
const raw = readFileSync(new URL('../data/market-snapshot.json', import.meta.url), 'utf-8');
const snapshot = normalizeMarketSnapshot(JSON.parse(raw));

describe('committed market snapshot file', () => {
  it('parses and follows the published contract', () => {
    expect(snapshot).not.toBeNull();
    expect(snapshot!.schema_version).toBe(1);
    expect(snapshot!.fetched_at).toBeGreaterThan(0);
    expect(snapshot!.news.length).toBeGreaterThan(0);
    expect(snapshot!.news.length).toBeLessThanOrEqual(MAX_SNAPSHOT_NEWS);
    for (const key of SNAPSHOT_SOURCE_ORDER) {
      // Existing schema-v1 files may predate the new feed; its health must report missing.
      if (key !== "un_sanctions") expect(snapshot!.sources[key], `source ${key}`).toBeDefined();
    }
    for (const item of snapshot!.news) {
      expect(item.url).toMatch(/^https?:\/\//);
      expect(item.title.length).toBeGreaterThan(0);
    }
    expect(snapshot!.local_news.length).toBeGreaterThan(0);
    for (const item of snapshot!.local_news) {
      expect(item.source_id).toBe('local');
      expect(item.country_code).toMatch(/^[A-Z]{2}$/);
      expect(item.country).toBeTruthy();
      expect(item.url).toMatch(/^https?:\/\//);
      expect(item.title.length).toBeGreaterThan(0);
    }
    expect(snapshotLocalCountries(snapshot!).length).toBeGreaterThan(150);
    const order = ['BRENT', 'WTI', 'US10Y', 'US2Y', 'VIX'];
    const positions = snapshot!.quotes.map((q) => order.indexOf(q.symbol));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(snapshot!.quotes.length).toBeGreaterThan(0);
  });

  it('yields dated quote labels and per-source health for every source', () => {
    const now = snapshot!.fetched_at + 60 * 60 * 1000;
    for (const quote of snapshot!.quotes) {
      expect(quoteFreshness(quote, now).label).toMatch(/AS OF/);
    }
    const health = snapshotSourceHealthList(snapshot!, now);
    expect(health.map((entry) => entry.id)).toEqual([...SNAPSHOT_SOURCE_ORDER]);
    for (const entry of health) {
      expect(['ok', 'error', 'missing']).toContain(entry.status);
      if (entry.status === 'ok') {
        expect(entry.fetched_at).toBeGreaterThan(0);
      }
      if (entry.status === 'error') {
        expect(entry.error).toBeTruthy();
      }
    }
  });
});
