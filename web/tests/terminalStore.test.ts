import { describe, expect, it } from 'vitest';
import {
  COMMAND_HISTORY_LIMIT,
  SAVED_LOOKUP_LIMIT,
  TERMINAL_CACHE_KEY,
  TERMINAL_CACHE_MAX_AGE_MS,
  TERMINAL_HISTORY_KEY,
  TERMINAL_LOOKUPS_KEY,
  loadCommandHistory,
  loadSavedLookups,
  loadTimeMode,
  readTerminalCache,
  saveCommandHistory,
  saveSavedLookups,
  saveTimeMode,
  writeTerminalCache,
  type StorageLike,
} from '../src/lib/terminalStore';
import type { TerminalResults, TerminalSourceResult } from '../src/lib/terminal';

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

const NOW = 1_700_000_000_000;

function ok<T>(data: T, fetchedAt = NOW - 60_000): TerminalSourceResult<T> {
  return {
    status: 'ok',
    data,
    error: null,
    warning: null,
    fetched_at: fetchedAt,
    observed_at: null,
    last_attempt_at: fetchedAt,
  };
}

describe('terminal cache storage', () => {
  it('writes successful rows and restores them with their real fetch time', () => {
    const storage = memoryStorage();
    const results: TerminalResults = {
      binance: ok([
        {
          symbol: 'BTCUSDT',
          base: 'BTC',
          name: 'Bitcoin',
          last: 95000,
          change_24h_pct: 1,
          high: 96000,
          low: 94000,
          volume: 1,
          quote_volume: 100,
        },
      ]),
      iss: ok({ lat: 1, lon: 2, altitude_km: 400, velocity_kmh: 27000, visibility: 'daylight', observed_at: null }),
      nvd: {
        status: 'error',
        data: null,
        error: 'HTTP 500',
        warning: null,
        fetched_at: null,
        observed_at: null,
        last_attempt_at: NOW,
      },
    };
    writeTerminalCache(storage, results, NOW);
    const raw = JSON.parse(storage.data.get(TERMINAL_CACHE_KEY) ?? '{}');
    expect(raw.version).toBe(1);
    expect(raw.sources.binance.data[0].last).toBe(95000);
    expect(raw.sources.nvd).toBeUndefined();

    const restored = readTerminalCache(storage, NOW + 5 * 60_000);
    expect(restored.binance).toMatchObject({ fetched_at: NOW - 60_000, warning: null });
    expect(restored.iss?.data).toMatchObject({ lat: 1 });
    expect(restored.nvd).toBeUndefined();
  });

  it('drops expired, future, malformed and wrongly shaped rows', () => {
    const storage = memoryStorage();
    storage.setItem(
      TERMINAL_CACHE_KEY,
      JSON.stringify({
        version: 1,
        sources: {
          binance: { data: [], warning: null, fetched_at: NOW - TERMINAL_CACHE_MAX_AGE_MS - 1, observed_at: null },
          iss: { data: { lat: 1 }, warning: null, fetched_at: NOW + 10 * 60_000, observed_at: null },
          nvd: { data: { not: 'array' }, warning: null, fetched_at: NOW - 1000, observed_at: null },
          grid: { data: { actual: 100 }, warning: 42, fetched_at: NOW - 1000, observed_at: null },
          hn: { data: [], warning: null, fetched_at: 'yesterday', observed_at: null },
        },
      }),
    );
    expect(readTerminalCache(storage, NOW)).toEqual({});
    expect(
      readTerminalCache(
        {
          getItem: () => 'not json',
          setItem: () => {},
        },
        NOW,
      ),
    ).toEqual({});
    expect(readTerminalCache(null, NOW)).toEqual({});
  });
});

describe('saved lookups, history and time mode', () => {
  it('cleans, dedupes and caps saved lookups', () => {
    const storage = memoryStorage();
    const many = Array.from({ length: SAVED_LOOKUP_LIMIT + 4 }, (_, index) => `TICKER${index}`);
    saveSavedLookups(storage, ['  BTC   price ', 'btc price', ...many, '', '   ']);
    const saved = loadSavedLookups(storage);
    expect(saved).toHaveLength(SAVED_LOOKUP_LIMIT);
    expect(saved[0]).toBe('BTC price');
    expect(saved.filter((item) => item.toLowerCase() === 'btc price')).toHaveLength(1);
    expect(saved).not.toContain('');
    saveSavedLookups(storage, []);
    expect(storage.data.has(TERMINAL_LOOKUPS_KEY)).toBe(false);
    expect(loadSavedLookups(storage)).toEqual([]);
    expect(loadSavedLookups(null)).toEqual([]);
  });

  it('caps command history and ignores corrupt storage', () => {
    const storage = memoryStorage();
    const history = Array.from({ length: COMMAND_HISTORY_LIMIT + 5 }, (_, index) => `CMD${index}`);
    saveCommandHistory(storage, history);
    expect(loadCommandHistory(storage)).toHaveLength(COMMAND_HISTORY_LIMIT);
    expect(loadCommandHistory(storage)[0]).toBe('CMD0');
    storage.setItem(TERMINAL_HISTORY_KEY, '{broken');
    expect(loadCommandHistory(storage)).toEqual([]);
    saveCommandHistory(storage, []);
    expect(storage.data.has(TERMINAL_HISTORY_KEY)).toBe(false);
  });

  it('stores the UTC or local time display choice with UTC as the default', () => {
    const storage = memoryStorage();
    expect(loadTimeMode(storage)).toBe('utc');
    saveTimeMode(storage, 'local');
    expect(loadTimeMode(storage)).toBe('local');
    saveTimeMode(storage, 'utc');
    expect(loadTimeMode(storage)).toBe('utc');
    expect(loadTimeMode(null)).toBe('utc');
  });
});
