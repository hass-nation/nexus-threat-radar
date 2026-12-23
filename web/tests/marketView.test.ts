import { describe, expect, it } from 'vitest';
import {
  MARKET_STALE_AFTER_MS,
  normalizeMarketSnapshot,
  snapshotSourceHealth,
  type MarketOverview,
  type MarketSourceResult,
} from '../src/lib/marketLive';
import {
  formatFxRate,
  formatQuoteValue,
  formatSignedPercent,
  quoteView,
  snapshotHealthView,
  sourceFreshnessView,
  tickerRows,
  toneForFreshness,
} from '../src/lib/marketView';

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const DAY = 86_400_000;

function okResult<T>(
  data: T,
  observedAt: number | null,
  staleAfterMs: number,
  source = 'portwatch',
): MarketSourceResult<T> {
  return {
    status: 'ok',
    data,
    error: null,
    source,
    source_name: source,
    source_url: 'https://example.com',
    fetched_at: NOW,
    observed_at: observedAt,
    freshness: {
      state: 'live',
      age_ms: 0,
      stale_after_ms: staleAfterMs,
      observed_at: observedAt,
      label: 'LIVE · T-0s',
    },
  };
}

function errorResult<T>(source: string, error: string): MarketSourceResult<T> {
  return {
    status: 'error',
    data: null,
    error,
    source,
    source_name: source,
    source_url: 'https://example.com',
    fetched_at: null,
    observed_at: null,
    freshness: {
      state: 'unavailable',
      age_ms: null,
      stale_after_ms: 60_000,
      observed_at: null,
      label: 'UNAVAILABLE',
    },
  };
}

function snapshotData(now: number) {
  return normalizeMarketSnapshot({
    schema_version: 1,
    fetched_at: now,
    checked_at: now,
    notice: 'test',
    sources: {
      fed: { status: 'ok', fetched_at: now, observed_at: now, error: null },
      gdelt: { status: 'error', fetched_at: null, observed_at: null, error: 'HTTP 429' },
    },
    news: [],
    quotes: [
      {
        symbol: 'BRENT',
        source_id: 'oil',
        label: 'Brent crude spot (Europe)',
        value: 83.33,
        unit: 'USD/bbl',
        date: '2026-12-18',
        observed_at: Date.UTC(2026, 11, 18),
        source: 'U.S. EIA',
      },
      {
        symbol: 'WTI',
        source_id: 'oil',
        label: 'WTI crude spot (Cushing)',
        value: 77.73,
        unit: 'USD/bbl',
        date: '2026-12-18',
        observed_at: Date.UTC(2026, 11, 18),
        source: 'U.S. EIA',
      },
      {
        symbol: 'US10Y',
        source_id: 'macro',
        label: 'US 10Y Treasury yield',
        value: 4.98,
        unit: '%',
        date: '2026-12-18',
        observed_at: Date.UTC(2026, 11, 18),
        source: 'U.S. Treasury',
      },
      {
        symbol: 'US2Y',
        source_id: 'macro',
        label: 'US 2Y Treasury yield',
        value: 4.81,
        unit: '%',
        date: '2026-12-18',
        observed_at: Date.UTC(2026, 11, 18),
        source: 'U.S. Treasury',
      },
    ],
  })!;
}

function market(now: number): MarketOverview {
  return {
    generated_at: now,
    notice: 'test notice',
    portwatch: okResult([], null, MARKET_STALE_AFTER_MS.portwatch),
    tankers: okResult([], null, MARKET_STALE_AFTER_MS.tankers, 'digitraffic_ais'),
    frankfurter: okResult([], null, MARKET_STALE_AFTER_MS.frankfurter, 'frankfurter'),
    coingecko: okResult(
      [
        {
          id: 'bitcoin',
          symbol: 'BTC',
          name: 'Bitcoin',
          usd: 87123.456,
          change_24h_pct: 3.7668,
          observed_at: now,
        },
      ],
      now,
      MARKET_STALE_AFTER_MS.coingecko,
      'coingecko',
    ),
    usgs: okResult([], null, MARKET_STALE_AFTER_MS.usgs, 'usgs'),
    snapshot: okResult(snapshotData(now), now, MARKET_STALE_AFTER_MS.snapshot, 'market_snapshot'),
  };
}

describe('freshness views', () => {
  it('maps freshness states to badge tones', () => {
    expect(toneForFreshness({ ...okResult([], NOW, DAY).freshness })).toBe('green');
    expect(toneForFreshness({ ...okResult([], NOW, DAY).freshness, state: 'stale' })).toBe('amber');
    expect(toneForFreshness({ ...okResult([], NOW, DAY).freshness, state: 'empty' })).toBe('dim');
    expect(toneForFreshness({ ...okResult([], NOW, DAY).freshness, state: 'unavailable' })).toBe('red');
  });

  it('recomputes a browser source label as time passes and handles failures', () => {
    const result = okResult([], NOW - 10 * 60_000, 5 * 60_000);
    expect(sourceFreshnessView(result, NOW).label).toBe('STALE · T-10m');
    expect(sourceFreshnessView(result, NOW).tone).toBe('amber');
    expect(sourceFreshnessView(result, NOW - 6 * 60_000).label).toBe('LIVE · T-4m');

    expect(sourceFreshnessView(null, NOW, true)).toMatchObject({ label: 'LOADING', tone: 'amber' });
    expect(sourceFreshnessView(null, NOW, false)).toMatchObject({ label: 'UNAVAILABLE', tone: 'red' });
    const failed = errorResult('coingecko', 'HTTP 429');
    expect(sourceFreshnessView(failed, NOW)).toMatchObject({
      label: 'UNAVAILABLE',
      tone: 'red',
      title: 'HTTP 429',
    });
    const missing: MarketSourceResult<unknown> = {
      ...failed,
      status: 'missing',
      error: 'not published',
    };
    expect(sourceFreshnessView(missing, NOW)).toMatchObject({ label: 'MISSING', tone: 'amber' });
  });

  it('shows snapshot source errors in red and missing sources in amber', () => {
    const snapshot = snapshotData(NOW);
    const gdelt = snapshotSourceHealth(snapshot, 'gdelt', NOW);
    expect(snapshotHealthView(gdelt)).toMatchObject({ label: 'ERROR', tone: 'red', title: 'HTTP 429' });
    const eia = snapshotSourceHealth(snapshot, 'eia', NOW);
    expect(snapshotHealthView(eia)).toMatchObject({ label: 'MISSING', tone: 'amber' });
    const fed = snapshotSourceHealth(snapshot, 'fed', NOW);
    expect(snapshotHealthView(fed).tone).toBe('green');
  });

  it('labels daily quotes with real dates and formats values', () => {
    const quote = snapshotData(NOW).quotes[0];
    expect(quoteView(quote, NOW)).toMatchObject({ label: 'AS OF 18 DEC 2026', tone: 'green' });
    expect(quoteView(quote, NOW + 7 * DAY)).toMatchObject({
      label: 'STALE · AS OF 18 DEC 2026',
      tone: 'amber',
    });
    expect(formatQuoteValue(quote)).toBe('83.33 USD/bbl');
    expect(formatQuoteValue({ value: 4.98, unit: '%' })).toBe('4.98%');
    expect(formatQuoteValue({ value: 17.39, unit: 'points' })).toBe('17.39 points');
    expect(formatQuoteValue({ value: Number.NaN, unit: '%' })).toBe('—');
  });

  it('formats signed percentages and FX rates', () => {
    expect(formatSignedPercent(3.7668)).toBe('+3.77%');
    expect(formatSignedPercent(-4.75)).toBe('-4.75%');
    expect(formatSignedPercent(0)).toBe('±0%');
    expect(formatSignedPercent(null)).toBe('—');
    expect(formatFxRate(0.8567, 'EUR')).toBe('0.8567');
    expect(formatFxRate(150.2, 'JPY')).toBe('150.2');
    expect(formatFxRate(Number.NaN, 'EUR')).toBe('—');
  });
});

describe('ticker rows', () => {
  it('returns the five fixed symbols in order with real values and dates', () => {
    const rows = tickerRows(market(NOW), NOW);
    expect(rows.map((row) => row.symbol)).toEqual(['BRENT', 'WTI', 'US10Y', 'US2Y', 'BTC']);
    expect(rows[0]).toMatchObject({
      value: '83.33 USD/bbl',
      detail: 'U.S. EIA · 18 DEC',
      tone: 'green',
    });
    expect(rows[2]).toMatchObject({ value: '4.98%', detail: 'U.S. Treasury · 18 DEC' });
    expect(rows[4]).toMatchObject({
      value: '$87,123',
      detail: '24H +3.77%',
      tone: 'green',
    });
    expect(rows[4].title).toContain('CoinGecko');
  });

  it('shows honest placeholders when sources fail or the snapshot is missing', () => {
    const noSnapshot = market(NOW);
    noSnapshot.snapshot = {
      ...errorResult('market_snapshot', 'HTTP 404'),
      status: 'missing',
      error: 'snapshot file is not published yet',
    };
    noSnapshot.coingecko = errorResult('coingecko', 'HTTP 429');
    const rows = tickerRows(noSnapshot, NOW);
    expect(rows[0]).toMatchObject({ value: '—', detail: 'NO SNAPSHOT', tone: 'amber' });
    expect(rows[4]).toMatchObject({ value: '—', detail: 'UNAVAILABLE', tone: 'red' });

    const snapshotError = market(NOW);
    snapshotError.snapshot = errorResult('market_snapshot', 'HTTP 500');
    snapshotError.coingecko = okResult([], NOW, MARKET_STALE_AFTER_MS.coingecko, 'coingecko');
    const failedRows = tickerRows(snapshotError, NOW);
    expect(failedRows[1]).toMatchObject({ value: '—', detail: 'SNAPSHOT ERROR', tone: 'red' });
    expect(failedRows[4]).toMatchObject({ value: '—', detail: 'NOT REPORTED', tone: 'dim' });

    const nullRows = tickerRows(null, NOW);
    expect(nullRows.every((row) => row.value === '—')).toBe(true);
    expect(nullRows[0].detail).toBe('NO SNAPSHOT');
    expect(nullRows[4].detail).toBe('UNAVAILABLE');
  });
});
