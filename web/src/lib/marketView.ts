// Pure view helpers for the market, maritime and news panels. They keep
// freshness labels honest at render time and never invent a value.

import { fmtUtcDayMonth, formatNumber } from './format';
import {
  assessFreshness,
  quoteFreshness,
  type Freshness,
  type MarketOverview,
  type MarketSourceResult,
  type SnapshotQuote,
  type SnapshotSourceHealth,
} from './marketLive';

export type MarketTone = 'green' | 'amber' | 'red' | 'dim' | 'violet';

export interface FreshnessView {
  label: string;
  tone: MarketTone;
  title: string;
}

export const TICKER_SYMBOLS = ['BRENT', 'WTI', 'US10Y', 'US2Y', 'BTC'] as const;
export type TickerSymbol = (typeof TICKER_SYMBOLS)[number];

export interface TickerRow {
  symbol: TickerSymbol;
  label: string;
  value: string;
  detail: string;
  tone: MarketTone;
  title: string;
}

const SYMBOL_LABELS: Record<TickerSymbol, string> = {
  BRENT: 'Brent crude spot (Europe)',
  WTI: 'WTI crude spot (Cushing)',
  US10Y: 'US 10Y Treasury yield',
  US2Y: 'US 2Y Treasury yield',
  BTC: 'Bitcoin spot (USD)',
};

export function toneForFreshness(freshness: Freshness): MarketTone {
  switch (freshness.state) {
    case 'live':
      return 'green';
    case 'stale':
      return 'amber';
    case 'empty':
      return 'dim';
    default:
      return 'red';
  }
}

/** Freshness badge for a browser-fetched source; the age is recomputed at nowMs. */
export function sourceFreshnessView(
  result: MarketSourceResult<unknown> | null | undefined,
  nowMs: number,
  loading = false,
): FreshnessView {
  if (!result) {
    return loading
      ? { label: 'LOADING', tone: 'amber', title: 'Market fetch in progress' }
      : { label: 'UNAVAILABLE', tone: 'red', title: 'Market source has not returned data' };
  }
  if (result.status === 'error') {
    return {
      label: 'UNAVAILABLE',
      tone: 'red',
      title: result.error ?? `${result.source_name} request failed`,
    };
  }
  if (result.status === 'missing') {
    return {
      label: 'MISSING',
      tone: 'amber',
      title: result.error ?? `${result.source_name} is not published`,
    };
  }
  if (result.freshness.state === 'empty') {
    return {
      label: 'EMPTY',
      tone: 'dim',
      title: `${result.source_name} returned no rows`,
    };
  }
  const freshness = assessFreshness(result.observed_at, nowMs, result.freshness.stale_after_ms);
  return {
    label: freshness.label,
    tone: toneForFreshness(freshness),
    title: `${result.source_name}${result.error ? ` · ${result.error}` : ''}`,
  };
}

/** Freshness badge for one source inside the static snapshot. */
export function snapshotHealthView(health: SnapshotSourceHealth): FreshnessView {
  let tone: MarketTone;
  if (health.status === 'error') tone = 'red';
  else if (health.status === 'missing') tone = 'amber';
  else tone = toneForFreshness(health.freshness);

  const title =
    health.error ??
    `${health.label}${
      health.fetched_at !== null ? ` · last fetch ${fmtUtcDayMonth(health.fetched_at)} 00:00 UTC` : ''
    }`;
  return { label: health.freshness.label, tone, title };
}

/** Freshness badge for a dated daily quote (shows the real quote date, never LIVE). */
export function quoteView(quote: SnapshotQuote, nowMs: number): FreshnessView {
  const freshness = quoteFreshness(quote, nowMs);
  const tone: MarketTone =
    freshness.state === 'unavailable' ? 'amber' : toneForFreshness(freshness);
  return {
    label: freshness.label,
    tone,
    title: `${quote.source ?? 'Snapshot'}${quote.date ? ` · ${quote.date}` : ''}`,
  };
}

export function formatQuoteValue(quote: Pick<SnapshotQuote, 'value' | 'unit'>): string {
  if (!Number.isFinite(quote.value)) return '—';
  const unit = (quote.unit ?? '').trim();
  if (unit === '%') return `${formatNumber(quote.value, 2)}%`;
  return `${formatNumber(quote.value, 2)}${unit ? ` ${unit}` : ''}`;
}

export function formatSignedPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.abs(value) < 0.005 ? 0 : value;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '±';
  return `${sign}${formatNumber(Math.abs(rounded), 2)}%`;
}

const FX_TWO_DECIMAL = new Set(['JPY', 'KRW']);

/** FX rates: 4 decimals, except JPY and KRW which use 2. */
export function formatFxRate(rate: number, code: string): string {
  if (!Number.isFinite(rate)) return '—';
  return formatNumber(rate, FX_TWO_DECIMAL.has(code.toUpperCase()) ? 2 : 4);
}

/** Fixed-order ticker rows: BRENT, WTI, US10Y, US2Y (snapshot) and BTC (CoinGecko). */
export function tickerRows(market: MarketOverview | null, nowMs: number): TickerRow[] {
  const snapshotResult = market?.snapshot;
  const snapshot = snapshotResult?.status === 'ok' ? snapshotResult.data : null;
  const quotes = snapshot?.quotes ?? [];
  const coingecko = market?.coingecko ?? null;
  const btc =
    coingecko?.status === 'ok'
      ? coingecko.data?.find((row) => row.symbol === 'BTC')
      : undefined;

  return TICKER_SYMBOLS.map((symbol) => {
    const label = SYMBOL_LABELS[symbol];
    if (symbol === 'BTC') {
      if (!btc || !coingecko) {
        const view = sourceFreshnessView(coingecko, nowMs);
        const reported = coingecko?.status === 'ok';
        return {
          symbol,
          label,
          value: '—',
          detail: reported ? 'NOT REPORTED' : view.label,
          tone: reported ? 'dim' : view.tone,
          title: `${label} · CoinGecko`,
        };
      }
      const freshness = assessFreshness(
        btc.observed_at,
        nowMs,
        coingecko.freshness.stale_after_ms,
      );
      return {
        symbol,
        label,
        value: `$${formatNumber(btc.usd, 0)}`,
        detail: `24H ${formatSignedPercent(btc.change_24h_pct)}`,
        tone: toneForFreshness(freshness),
        title: `${label} · CoinGecko · ${freshness.label}`,
      };
    }

    const quote = quotes.find((row) => row.symbol === symbol);
    if (quote) {
      const view = quoteView(quote, nowMs);
      const day =
        quote.observed_at !== null ? fmtUtcDayMonth(quote.observed_at) : quote.date ?? '—';
      return {
        symbol,
        label,
        value: formatQuoteValue(quote),
        detail: `${quote.source ?? 'Snapshot'} · ${day}`,
        tone: view.tone,
        title: `${label} · ${quote.source ?? 'snapshot'} · ${view.label}${
          quote.date ? ` · ${quote.date}` : ''
        }`,
      };
    }
    if (!market || snapshotResult?.status === 'missing') {
      return {
        symbol,
        label,
        value: '—',
        detail: 'NO SNAPSHOT',
        tone: 'amber',
        title: `${label} · market snapshot is not published`,
      };
    }
    if (snapshotResult?.status === 'error') {
      return {
        symbol,
        label,
        value: '—',
        detail: 'SNAPSHOT ERROR',
        tone: 'red',
        title: snapshotResult.error ?? 'snapshot request failed',
      };
    }
    return {
      symbol,
      label,
      value: '—',
      detail: 'NOT REPORTED',
      tone: 'dim',
      title: `${label} · no quote in the current snapshot`,
    };
  });
}
