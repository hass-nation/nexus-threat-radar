import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_NOTICE,
  HISTORY_STALE_AFTER_MS,
  historyTrend,
  historyValue,
  historyWindow,
  loadMarketHistory,
  normalizeHistory,
  normalizeHistoryDay,
  sparklinePath,
  type HistoryDay,
} from '../src/lib/history';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

function day(date: string, overrides: Partial<HistoryDay> = {}): HistoryDay {
  return {
    date,
    fetched_at: Date.parse(`${date}T12:00:00Z`),
    news_count: 10,
    local_news_count: 20,
    local_countries: 5,
    sources_ok: 12,
    sources_total: 13,
    quotes: { BRENT: 80, US10Y: 4.5, VIX: 16 },
    ...overrides,
  };
}

describe('normalizeHistory', () => {
  it('rejects unsupported or invalid documents', () => {
    expect(normalizeHistory(null)).toBeNull();
    expect(normalizeHistory({ schema_version: 2, days: [] })).toBeNull();
    expect(normalizeHistory({ days: [] })).toBeNull();
  });

  it('keeps valid days sorted, deduped and capped at 30', () => {
    const days = [];
    for (let i = 0; i < 35; i += 1) {
      days.push({ date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, news_count: i });
    }
    const raw = {
      schema_version: 1,
      updated_at: NOW,
      days: [...days, { date: 'bad' }, null, { date: '2026-12-20', news_count: 'x', quotes: { brent: 81, BAD: 'x', '!!': 2 } }],
    };
    const history = normalizeHistory(raw)!;
    expect(history.schema_version).toBe(1);
    expect(history.updated_at).toBe(NOW);
    expect(history.notice).toBe(HISTORY_NOTICE);
    expect(history.days.length).toBeLessThanOrEqual(30);
    const dates = history.days.map((d) => d.date);
    expect(dates).toEqual([...dates].sort());
    const last = history.days.find((d) => d.date === '2026-12-20')!;
    expect(last.news_count).toBe(0);
    expect(last.quotes).toEqual({ BRENT: 81 });
  });

  it('normalizes one day with defensive defaults', () => {
    expect(normalizeHistoryDay({ date: '2026-12-21' })).toEqual({
      date: '2026-12-21',
      fetched_at: null,
      news_count: 0,
      local_news_count: 0,
      local_countries: 0,
      sources_ok: 0,
      sources_total: 0,
      quotes: {},
    });
    expect(normalizeHistoryDay({ date: '21-12-2026' })).toBeNull();
  });
});

describe('history trends', () => {
  const days = [
    day('2026-12-15', { news_count: 8, quotes: { BRENT: 80 } }),
    day('2026-12-16', { news_count: 10, quotes: { BRENT: 82 } }),
    day('2026-12-17', { news_count: 12, quotes: {} }),
    day('2026-12-18', { news_count: 16, quotes: { BRENT: 88 } }),
  ];

  it('reads values per key and leaves missing quote days out', () => {
    expect(historyValue(days[0], 'news_count')).toBe(8);
    expect(historyValue(days[0], 'sources_ok')).toBe(12);
    expect(historyValue(days[2], 'BRENT')).toBeNull();
    expect(historyValue(days[0], 'VIX')).toBeNull();
  });

  it('builds a 7-day window and skips missing values without filling', () => {
    const trend = historyTrend(days, 'BRENT', 7);
    expect(trend.points).toEqual([
      { date: '2026-12-15', value: 80 },
      { date: '2026-12-16', value: 82 },
      { date: '2026-12-18', value: 88 },
    ]);
    expect(trend.latest).toBe(88);
    expect(trend.change_pct).toBeCloseTo(10, 5);
  });

  it('limits the 30-day window from the most recent days', () => {
    const many = Array.from({ length: 40 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 10, 1) + i * DAY_MS).toISOString().slice(0, 10);
      return day(d, { news_count: i });
    });
    expect(historyWindow(many, 7)).toHaveLength(7);
    expect(historyWindow(many, 30)).toHaveLength(30);
    expect(historyWindow(many, 7)[0].news_count).toBe(33);
    const trend = historyTrend(many, 'news_count', 7);
    expect(trend.latest).toBe(39);
    expect(trend.points).toHaveLength(7);
  });

  it('returns null change for a single point or a zero start', () => {
    expect(historyTrend([day('2026-12-21')], 'news_count', 7).change_pct).toBeNull();
    expect(historyTrend([day('2026-12-20', { news_count: 0 }), day('2026-12-21', { news_count: 5 })], 'news_count', 7).change_pct).toBeNull();
    expect(historyTrend([], 'news_count', 7).latest).toBeNull();
  });

  it('treats a zero sources_total as no value', () => {
    expect(historyValue(day('2026-12-21', { sources_ok: 0, sources_total: 0 }), 'sources_ok')).toBeNull();
  });
});

describe('sparklinePath', () => {
  it('returns empty strings for no data or invalid size', () => {
    expect(sparklinePath([], 100, 30)).toBe('');
    expect(sparklinePath([{ value: 1 }], 0, 30)).toBe('');
  });

  it('draws a flat line for one point and a polyline for many', () => {
    expect(sparklinePath([{ value: 5 }], 100, 30)).toBe('M1.0 15.0L99.0 15.0');
    const path = sparklinePath([{ value: 1 }, { value: 2 }, { value: 3 }], 100, 30);
    expect(path.startsWith('M1.0 29.0')).toBe(true);
    expect(path).toContain('L50.0 15.0');
    expect(path.endsWith('L99.0 1.0')).toBe(true);
  });

  it('does not divide by zero for equal values', () => {
    const path = sparklinePath([{ value: 4 }, { value: 4 }], 100, 30);
    expect(path).toBe('M1.0 15.0L99.0 15.0');
  });
});

describe('loadMarketHistory', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads and normalizes a valid history file', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        schema_version: 1,
        updated_at: NOW - 60_000,
        days: [day('2026-12-21')],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await loadMarketHistory(NOW);
    expect(result.status).toBe('ok');
    expect(result.data?.days).toHaveLength(1);
    expect(result.freshness.state).toBe('live');
    expect(result.source).toBe('history');
  });

  it('reports a missing file separately from an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }));
    const missing = await loadMarketHistory(NOW);
    expect(missing.status).toBe('missing');
    expect(missing.data).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));
    const failed = await loadMarketHistory(NOW);
    expect(failed.status).toBe('error');
    expect(failed.error).toContain('HTTP 500');
  });

  it('marks an old history file stale and rejects invalid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          schema_version: 1,
          updated_at: NOW - HISTORY_STALE_AFTER_MS - 1,
          days: [day('2026-12-20')],
        }),
      }),
    );
    const stale = await loadMarketHistory(NOW);
    expect(stale.freshness.state).toBe('stale');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ schema_version: 9 }),
      }),
    );
    const invalid = await loadMarketHistory(NOW);
    expect(invalid.status).toBe('error');
  });
});
