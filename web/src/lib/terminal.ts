// Multi-API terminal desk data for the backend-free static site.
//
// Every feed below is fetched directly by the browser from a key-free public
// API that allows cross-origin requests. Each result keeps its provider name,
// source link, fetch time and observation time. Failed refreshes keep the last
// good rows and are labelled LAST GOOD; nothing is estimated or filled in.
// Informational only — not investment advice.

import { fmtAge, fmtUtcCompact, formatCompact, formatNumber, parseTimeMs } from './format';
import { fetchEpssSnapshot, fetchKevCatalog, type EpssSnapshot, type KevCatalog } from './cyber';
import type { MarketSourceResult } from './marketLive';

/* ------------------------------------------------------------------------ */
/* Result envelope and source metadata                                      */
/* ------------------------------------------------------------------------ */

export type TerminalTone = 'green' | 'amber' | 'red' | 'dim' | 'cyan';

export interface TerminalSourceResult<T> {
  status: 'ok' | 'error';
  data: T | null;
  error: string | null;
  /** Partial failure note for a successful fetch (for example one venue failed). */
  warning?: string | null;
  /** Last successful browser fetch; null when the source never succeeded. */
  fetched_at: number | null;
  /** Newest observation time reported by the payload, when one exists. */
  observed_at: number | null;
  /** Time of the most recent attempt (success or failure). */
  last_attempt_at: number;
  /** True when these rows were restored from browser storage and not yet refreshed. */
  cached?: boolean;
}

export interface TerminalFetchPayload<T> {
  data: T;
  observed_at: number | null;
  warning?: string | null;
}

export interface TerminalSourceDef {
  key: TerminalSourceKey;
  provider: string;
  label: string;
  ttl_ms: number;
  stale_after_ms: number;
}

export interface CryptoQuote {
  symbol: string;
  base: string;
  name: string;
  last: number;
  change_24h_pct: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  quote_volume: number | null;
}

export interface CryptoGlobal {
  market_cap_usd: number;
  volume_24h_usd: number;
  btc_dominance_pct: number | null;
  currencies: number | null;
  market_cap_change_24h_pct: number | null;
  updated_at: number | null;
}

export interface FearGreed {
  value: number;
  classification: string;
  observed_at: number | null;
  /** Previous day's value when the API returned it. */
  previous: number | null;
}

export interface DefiChain {
  name: string;
  symbol: string;
  tvl: number;
}

export interface MempoolFees {
  fastest: number;
  half_hour: number | null;
  hour: number | null;
  economy: number | null;
  minimum: number | null;
}

export interface VenueQuote {
  venue: 'Coinbase' | 'Kraken';
  price: number;
}

export interface PredictionOutcome {
  label: string;
  probability: number;
}

export interface PredictionMarket {
  id: string;
  question: string;
  slug: string;
  url: string;
  leading: string;
  /** Market-implied probability of the leading outcome (0..1). */
  probability: number;
  outcomes: PredictionOutcome[];
  volume_24h: number | null;
  end_date: number | null;
}

export interface DebtSnapshot {
  date: string;
  total: number;
  public_debt: number | null;
  intragovernmental: number | null;
  /** Change from the previous published daily record. */
  change: number | null;
}

export interface InterestRate {
  security: string;
  type: string;
  rate: number;
  date: string;
}

export interface MetalQuote {
  symbol: string;
  name: string;
  price: number;
  currency: string;
  updated_at: number | null;
}

export interface FemaDeclaration {
  id: string;
  number: number;
  type: string;
  state: string;
  incident: string;
  title: string;
  date: number;
  url: string;
}

export interface NwsAlert {
  id: string;
  event: string;
  severity: string;
  headline: string;
  area: string;
  sent: number | null;
  expires: number | null;
}

export interface CveItem {
  id: string;
  score: number | null;
  severity: string;
  description: string;
  published_at: number;
  url: string;
}

export interface HnStory {
  id: string;
  rank: number;
  title: string;
  url: string;
  hn_url: string | null;
  points: number;
  comments: number;
  author: string;
  published_at: number | null;
  domain: string;
}

export interface WikiArticle {
  rank: number;
  title: string;
  views: number;
  url: string;
  date: string | null;
}

export interface IssPosition {
  lat: number;
  lon: number;
  altitude_km: number | null;
  velocity_kmh: number | null;
  visibility: string;
  observed_at: number | null;
}

export interface LaunchItem {
  id: string;
  name: string;
  provider: string;
  status: string;
  start: number;
  location: string;
  url: string | null;
}

export interface SpaceNewsItem {
  id: string;
  title: string;
  site: string;
  url: string;
  published_at: number | null;
  summary: string;
}

export interface GridFuel {
  fuel: string;
  pct: number;
}

export interface GridHistoryPoint {
  from: string;
  actual: number | null;
  forecast: number | null;
}

export interface GridData {
  actual: number | null;
  forecast: number | null;
  index: string;
  from: string;
  to: string;
  mix: GridFuel[];
  history: GridHistoryPoint[];
}

export interface TerminalDataMap {
  binance: CryptoQuote[];
  cryptoGlobal: CryptoGlobal;
  fearGreed: FearGreed;
  defi: DefiChain[];
  mempool: MempoolFees;
  venues: VenueQuote[];
  polymarket: PredictionMarket[];
  fiscalDebt: DebtSnapshot;
  fiscalRates: InterestRate[];
  metals: MetalQuote[];
  fema: FemaDeclaration[];
  nws: NwsAlert[];
  nvd: CveItem[];
  hn: HnStory[];
  wikimedia: WikiArticle[];
  iss: IssPosition;
  launches: LaunchItem[];
  spaceNews: SpaceNewsItem[];
  grid: GridData;
}

export type TerminalSourceKey = keyof TerminalDataMap;
export type TerminalResults = Partial<{
  [K in TerminalSourceKey]: TerminalSourceResult<TerminalDataMap[K]>;
}>;
export type TerminalLoaders = {
  [K in TerminalSourceKey]: () => Promise<TerminalFetchPayload<TerminalDataMap[K]>>;
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export const TERMINAL_SOURCE_KEYS: TerminalSourceKey[] = [
  'binance',
  'cryptoGlobal',
  'fearGreed',
  'defi',
  'mempool',
  'venues',
  'polymarket',
  'fiscalDebt',
  'fiscalRates',
  'metals',
  'fema',
  'nws',
  'nvd',
  'hn',
  'wikimedia',
  'iss',
  'launches',
  'spaceNews',
  'grid',
];

export const TERMINAL_SOURCE_DEFS: Record<TerminalSourceKey, TerminalSourceDef> = {
  binance: {
    key: 'binance',
    provider: 'Binance',
    label: 'Spot crypto 24h tickers',
    ttl_ms: MINUTE,
    stale_after_ms: 10 * MINUTE,
  },
  cryptoGlobal: {
    key: 'cryptoGlobal',
    provider: 'CoinPaprika',
    label: 'Global crypto market statistics',
    ttl_ms: 2 * MINUTE,
    stale_after_ms: 15 * MINUTE,
  },
  fearGreed: {
    key: 'fearGreed',
    provider: 'Alternative.me',
    label: 'Crypto Fear and Greed Index',
    ttl_ms: 5 * MINUTE,
    stale_after_ms: HOUR,
  },
  defi: {
    key: 'defi',
    provider: 'DefiLlama',
    label: 'DeFi chain TVL',
    ttl_ms: 5 * MINUTE,
    stale_after_ms: HOUR,
  },
  mempool: {
    key: 'mempool',
    provider: 'mempool.space',
    label: 'Bitcoin recommended fees',
    ttl_ms: MINUTE,
    stale_after_ms: 15 * MINUTE,
  },
  venues: {
    key: 'venues',
    provider: 'Coinbase · Kraken',
    label: 'BTC spot venue comparison',
    ttl_ms: MINUTE,
    stale_after_ms: 10 * MINUTE,
  },
  polymarket: {
    key: 'polymarket',
    provider: 'Polymarket',
    label: 'Prediction markets by 24h volume',
    ttl_ms: 2 * MINUTE,
    stale_after_ms: 15 * MINUTE,
  },
  fiscalDebt: {
    key: 'fiscalDebt',
    provider: 'FiscalData',
    label: 'US public debt outstanding',
    ttl_ms: 15 * MINUTE,
    stale_after_ms: 24 * HOUR,
  },
  fiscalRates: {
    key: 'fiscalRates',
    provider: 'FiscalData',
    label: 'Average interest rates on Treasury securities',
    ttl_ms: 15 * MINUTE,
    stale_after_ms: 24 * HOUR,
  },
  metals: {
    key: 'metals',
    provider: 'Gold API',
    label: 'Gold and silver spot prices',
    ttl_ms: MINUTE,
    stale_after_ms: 10 * MINUTE,
  },
  fema: {
    key: 'fema',
    provider: 'FEMA',
    label: 'Latest US disaster declarations',
    ttl_ms: 15 * MINUTE,
    stale_after_ms: 6 * HOUR,
  },
  nws: {
    key: 'nws',
    provider: 'NWS',
    label: 'Active US extreme weather alerts',
    ttl_ms: 2 * MINUTE,
    stale_after_ms: 15 * MINUTE,
  },
  nvd: {
    key: 'nvd',
    provider: 'NVD',
    label: 'Critical CVEs published in the last 48 hours',
    ttl_ms: 5 * MINUTE,
    stale_after_ms: 30 * MINUTE,
  },
  hn: {
    key: 'hn',
    provider: 'Hacker News',
    label: 'Hacker News front page via Algolia',
    ttl_ms: 3 * MINUTE,
    stale_after_ms: 30 * MINUTE,
  },
  wikimedia: {
    key: 'wikimedia',
    provider: 'Wikimedia',
    label: 'Most-read English Wikipedia articles',
    ttl_ms: 10 * MINUTE,
    stale_after_ms: 6 * HOUR,
  },
  iss: {
    key: 'iss',
    provider: 'Where-The-ISS',
    label: 'International Space Station position',
    ttl_ms: 15 * SECOND,
    stale_after_ms: 2 * MINUTE,
  },
  launches: {
    key: 'launches',
    provider: 'Launch Library 2',
    label: 'Upcoming orbital launches',
    ttl_ms: 5 * MINUTE,
    stale_after_ms: HOUR,
  },
  spaceNews: {
    key: 'spaceNews',
    provider: 'Spaceflight News',
    label: 'Spaceflight news headlines',
    ttl_ms: 5 * MINUTE,
    stale_after_ms: HOUR,
  },
  grid: {
    key: 'grid',
    provider: 'Carbon Intensity UK',
    label: 'UK grid carbon intensity and generation mix',
    ttl_ms: 5 * MINUTE,
    stale_after_ms: 2 * HOUR,
  },
};

export const TERMINAL_LOOKUP_PROVIDERS = [
  'Shodan InternetDB',
  'RIPEstat',
  'MITRE CVE Services',
  'CISA KEV',
  'FIRST EPSS',
] as const;

/**
 * Unique background providers plus the five on-demand lookup providers.
 * Coinbase and Kraken share one `venues` source row, so add one for the split.
 */
export const TERMINAL_PROVIDER_COUNT =
  new Set(Object.values(TERMINAL_SOURCE_DEFS).map((def) => def.provider)).size +
  1 +
  TERMINAL_LOOKUP_PROVIDERS.length;

/* ------------------------------------------------------------------------ */
/* Endpoints                                                                */
/* ------------------------------------------------------------------------ */

export const BINANCE_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
] as const;

const CRYPTO_META: Record<string, { base: string; name: string }> = {
  BTCUSDT: { base: 'BTC', name: 'Bitcoin' },
  ETHUSDT: { base: 'ETH', name: 'Ethereum' },
  SOLUSDT: { base: 'SOL', name: 'Solana' },
  BNBUSDT: { base: 'BNB', name: 'BNB' },
  XRPUSDT: { base: 'XRP', name: 'XRP' },
  DOGEUSDT: { base: 'DOGE', name: 'Dogecoin' },
  ADAUSDT: { base: 'ADA', name: 'Cardano' },
  AVAXUSDT: { base: 'AVAX', name: 'Avalanche' },
};

export const BINANCE_URL = `https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(
  JSON.stringify(BINANCE_SYMBOLS),
)}`;
export const BINANCE_TICKER_URL = 'https://api.binance.com/api/v3/ticker/24hr';
export const BINANCE_KLINES_URL = 'https://api.binance.com/api/v3/klines';
export const COINPAPRIKA_URL = 'https://api.coinpaprika.com/v1/global';
export const FEAR_GREED_URL = 'https://api.alternative.me/fng/?limit=2';
export const DEFILLAMA_URL = 'https://api.llama.fi/v2/chains';
export const MEMPOOL_FEES_URL = 'https://mempool.space/api/v1/fees/recommended';
export const COINBASE_BTC_URL = 'https://api.coinbase.com/v2/prices/BTC-USD/spot';
export const KRAKEN_BTC_URL = 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD';
export const POLYMARKET_URL =
  'https://gamma-api.polymarket.com/markets?limit=10&active=true&closed=false&order=volume24hr&ascending=false';
export const FISCAL_DEBT_URL =
  'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=5';
export const FISCAL_RATES_URL =
  'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page%5Bsize%5D=10';
export const GOLD_API_BASE = 'https://api.gold-api.com/price';
export const FEMA_DECLARATIONS_URL =
  'https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries?$top=40&$orderby=declarationDate%20desc&$select=disasterNumber,declarationType,declarationDate,state,incidentType,declarationTitle';
export const NWS_EXTREME_URL =
  'https://api.weather.gov/alerts/active?status=actual&severity=Extreme';
export const NVD_CVES_URL = 'https://services.nvd.nist.gov/rest/json/cves/2.0';
export const HN_FRONT_URL = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=8';
export const WIKIMEDIA_PAGEVIEWS_BASE =
  'https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access';
export const ISS_URL = 'https://api.wheretheiss.at/v1/satellites/25544';
export const LAUNCHES_URL = 'https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=5';
export const SPACE_NEWS_URL = 'https://api.spaceflightnewsapi.net/v4/articles/?limit=5';
export const CARBON_CURRENT_URL = 'https://api.carbonintensity.org.uk/intensity';
export const CARBON_GENERATION_URL = 'https://api.carbonintensity.org.uk/generation';
export const SHODAN_INTERNETDB_BASE = 'https://internetdb.shodan.io';
export const RIPESTAT_PREFIX_URL = 'https://stat.ripe.net/data/prefix-overview/data.json';
export const MITRE_CVE_BASE = 'https://cveawg.mitre.org/api/cve';

export function goldApiUrl(symbol: string): string {
  return `${GOLD_API_BASE}/${encodeURIComponent(symbol.toUpperCase())}`;
}

/** Binance hourly klines: 25 closes span 24 hourly intervals, including the current hour. */
export function binanceKlinesUrl(pair: string): string {
  return `${BINANCE_KLINES_URL}?symbol=${encodeURIComponent(pair)}&interval=1h&limit=25`;
}

export function shodanUrl(ip: string): string {
  return `${SHODAN_INTERNETDB_BASE}/${encodeURIComponent(ip)}`;
}

export function ripestatUrl(ip: string): string {
  return `${RIPESTAT_PREFIX_URL}?resource=${encodeURIComponent(ip)}`;
}

export function mitreCveUrl(cve: string): string {
  return `${MITRE_CVE_BASE}/${encodeURIComponent(cve.toUpperCase())}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Wikimedia top pageviews for a UTC day (offsetDays back from nowMs). */
export function wikimediaPageviewsUrl(nowMs: number, offsetDays = 2): string {
  const date = new Date(nowMs - offsetDays * 24 * HOUR);
  return `${WIKIMEDIA_PAGEVIEWS_BASE}/${date.getUTCFullYear()}/${pad2(date.getUTCMonth() + 1)}/${pad2(
    date.getUTCDate(),
  )}`;
}

/** NVD CVE query for critical CVEs published in the 48 hours before nowMs. */
export function nvdQueryUrl(nowMs: number, startIndex = 0): string {
  const start = new Date(nowMs - 48 * HOUR).toISOString();
  const end = new Date(nowMs).toISOString();
  const index = startIndex > 0 ? `&startIndex=${startIndex}` : '';
  return `${NVD_CVES_URL}?resultsPerPage=50&pubStartDate=${start}&pubEndDate=${end}&cvssV3Severity=CRITICAL${index}`;
}

const HALF_HOUR = 30 * MINUTE;

function slotIso(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16)}Z`;
}

/** 24 hours of half-hourly UK carbon intensity ending at the current slot. */
export function carbonRangeUrl(nowMs: number): string {
  const slotEnd = Math.floor(nowMs / HALF_HOUR) * HALF_HOUR + HALF_HOUR;
  const from = slotIso(slotEnd - 24 * HOUR);
  const to = slotIso(slotEnd);
  return `${CARBON_CURRENT_URL}/${from}/${to}`;
}

/* ------------------------------------------------------------------------ */
/* Fetch plumbing                                                           */
/* ------------------------------------------------------------------------ */

export class TerminalFetchError extends Error {
  status: number;
  /** Delay requested by the provider (Retry-After header), when given. */
  retry_after_ms: number | null;
  constructor(message: string, status = 0, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'TerminalFetchError';
    this.status = status;
    this.retry_after_ms = retryAfterMs;
  }
}

export const MAX_RETRY_AFTER_MS = 30 * MINUTE;

/** Parse a Retry-After header (seconds or HTTP date); capped at 30 minutes. */
export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text) * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(text);
  if (!Number.isFinite(date)) return null;
  return Math.min(Math.max(0, date - Date.now()), MAX_RETRY_AFTER_MS);
}

export function terminalErrorText(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'request timed out';
  if (error instanceof Error) return error.message;
  return String(error);
}

async function fetchJson(url: string, timeoutMs = 15_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (error) {
      throw new TerminalFetchError(`fetch failed: ${terminalErrorText(error)}`, 0);
    }
    if (!response.ok) {
      const retryAfter =
        response.status === 429 || response.status >= 500
          ? parseRetryAfter(response.headers.get('retry-after'))
          : null;
      throw new TerminalFetchError(`HTTP ${response.status}`, response.status, retryAfter);
    }
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new TerminalFetchError('invalid JSON response', response.status);
    }
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------------ */
/* Small parsing helpers                                                    */
/* ------------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function httpUrl(value: unknown): string | null {
  const text = str(value);
  return /^https?:\/\//i.test(text) ? text : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
    : [];
}

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'string' ? item : String(item)));
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map((item) => (typeof item === 'string' ? item : String(item)));
      }
    } catch {
      // Fall through to an empty list for malformed JSON strings.
    }
  }
  return [];
}

/* ------------------------------------------------------------------------ */
/* Display helpers                                                          */
/* ------------------------------------------------------------------------ */

export function formatSignedPercentValue(value: number | null | undefined, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.abs(value) < 0.005 ? 0 : value;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '±';
  return `${sign}${formatNumber(Math.abs(rounded), digits)}%`;
}

export function formatCryptoPrice(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1000) return formatNumber(value, 2);
  if (value >= 0.01) return formatNumber(value, 4);
  return formatNumber(value, 6);
}

export function formatUsd(value: number, digits = 2): string {
  return `$${formatNumber(value, digits)}`;
}

export function formatUsdCompact(value: number, digits = 2): string {
  return `$${formatCompact(value, digits)}`;
}

export function formatProbability(value: number): string {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return `${formatNumber(pct, pct >= 10 ? 0 : 1)}%`;
}

export function formatBps(value: number): string {
  const rounded = Math.abs(value) < 0.05 ? 0 : value;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '±';
  return `${sign}${formatNumber(Math.abs(rounded), 1)} bps`;
}

/* ------------------------------------------------------------------------ */
/* Time display mode (display only; source times stay UTC)                  */
/* ------------------------------------------------------------------------ */

export type TerminalTimeMode = 'utc' | 'local';

const SHORT_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** `YYYY-MM-DD HH:MM:SS UTC` or the same clock in this device's local time. */
export function formatClockTime(ms: number, mode: TerminalTimeMode): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  if (mode === 'utc') {
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(
      d.getUTCMinutes(),
    )}:${pad2(d.getUTCSeconds())} UTC`;
  }
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes(),
  )}:${pad2(d.getSeconds())} LOCAL`;
}

/** `17 DEC 13:32 UTC` or the same instant in this device's local time (`LOCAL`). */
export function formatCompactTime(ms: number, mode: TerminalTimeMode): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  if (mode === 'utc') {
    return `${pad2(d.getUTCDate())} ${SHORT_MONTHS[d.getUTCMonth()]} ${pad2(d.getUTCHours())}:${pad2(
      d.getUTCMinutes(),
    )} UTC`;
  }
  return `${pad2(d.getDate())} ${SHORT_MONTHS[d.getMonth()]} ${pad2(d.getHours())}:${pad2(
    d.getMinutes(),
  )} LOCAL`;
}

/* ------------------------------------------------------------------------ */
/* Pure mappers                                                             */
/* ------------------------------------------------------------------------ */

export function mapCryptoQuote(raw: unknown): CryptoQuote | null {
  const r = asRecord(raw);
  const symbol = str(r.symbol).toUpperCase();
  const last = num(r.lastPrice);
  if (!symbol || last === null || last <= 0) return null;
  const meta = CRYPTO_META[symbol];
  const base = meta?.base ?? symbol.replace(/USDT$/, '');
  return {
    symbol,
    base,
    name: meta?.name ?? base,
    last,
    change_24h_pct: num(r.priceChangePercent),
    high: num(r.highPrice),
    low: num(r.lowPrice),
    volume: num(r.volume),
    quote_volume: num(r.quoteVolume),
  };
}

export function mapCryptoQuotes(raw: unknown): CryptoQuote[] {
  if (!Array.isArray(raw)) return [];
  const bySymbol = new Map<string, CryptoQuote>();
  for (const item of raw) {
    const quote = mapCryptoQuote(item);
    if (quote) bySymbol.set(quote.symbol, quote);
  }
  const ordered: CryptoQuote[] = [];
  for (const symbol of BINANCE_SYMBOLS) {
    const quote = bySymbol.get(symbol);
    if (quote) {
      ordered.push(quote);
      bySymbol.delete(symbol);
    }
  }
  for (const quote of bySymbol.values()) ordered.push(quote);
  return ordered;
}

export function mapCryptoGlobal(raw: unknown): CryptoGlobal | null {
  const r = asRecord(raw);
  const marketCap = num(r.market_cap_usd);
  const volume = num(r.volume_24h_usd);
  if (marketCap === null || volume === null) return null;
  const updated = num(r.last_updated);
  return {
    market_cap_usd: marketCap,
    volume_24h_usd: volume,
    btc_dominance_pct: num(r.bitcoin_dominance_percentage),
    currencies: num(r.cryptocurrencies_number),
    market_cap_change_24h_pct: num(r.market_cap_change_24h),
    updated_at: updated !== null ? updated * 1000 : null,
  };
}

export function mapFearGreed(raw: unknown): FearGreed | null {
  const itemsRaw = asRecord(raw).data;
  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) return null;
  const current = asRecord(itemsRaw[0]);
  const value = num(current.value);
  if (value === null) return null;
  const timestamp = num(current.timestamp);
  const previous = itemsRaw.length > 1 ? num(asRecord(itemsRaw[1]).value) : null;
  return {
    value,
    classification: str(current.value_classification) || 'UNKNOWN',
    observed_at: timestamp !== null ? timestamp * 1000 : null,
    previous,
  };
}

export function mapDefiChains(raw: unknown, limit = 6): DefiChain[] {
  if (!Array.isArray(raw)) return [];
  const out: DefiChain[] = [];
  for (const item of raw) {
    const r = asRecord(item);
    const name = str(r.name);
    const tvl = num(r.tvl);
    if (!name || tvl === null || tvl <= 0) continue;
    out.push({ name, symbol: str(r.tokenSymbol), tvl });
  }
  out.sort((a, b) => b.tvl - a.tvl);
  return out.slice(0, limit);
}

export function mapMempool(raw: unknown): MempoolFees | null {
  const r = asRecord(raw);
  const fastest = num(r.fastestFee);
  if (fastest === null) return null;
  return {
    fastest,
    half_hour: num(r.halfHourFee),
    hour: num(r.hourFee),
    economy: num(r.economyFee),
    minimum: num(r.minimumFee),
  };
}

/** Closes from Binance klines rows ([openTime, open, high, low, close, …]), last 25 kept. */
export function mapKlines(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const closes: number[] = [];
  for (const item of raw) {
    if (!Array.isArray(item)) continue;
    const close = num(item[4]);
    if (close === null || close <= 0) continue;
    closes.push(close);
  }
  return closes.length >= 2 ? closes.slice(-25) : null;
}

export function mapCoinbaseSpot(raw: unknown): number | null {
  const data = asRecord(asRecord(raw).data);
  const amount = num(data.amount);
  return amount !== null && amount > 0 ? amount : null;
}

export function mapKrakenSpot(raw: unknown): number | null {
  const result = asRecord(asRecord(raw).result);
  const first = result[Object.keys(result)[0] ?? ''];
  const record = asRecord(first);
  const last = Array.isArray(record.c) ? num(record.c[0]) : null;
  return last !== null && last > 0 ? last : null;
}

export function mapPolymarket(raw: unknown, limit = 8): PredictionMarket[] {
  if (!Array.isArray(raw)) return [];
  const out: PredictionMarket[] = [];
  for (const item of raw) {
    const r = asRecord(item);
    if (r.active === false || r.closed === true) continue;
    const outcomes = parseStringArray(r.outcomes);
    const rawPrices = parseStringArray(r.outcomePrices);
    if (outcomes.length === 0 || outcomes.length !== rawPrices.length) continue;
    // Drop the whole row when any outcome price is missing, non-numeric or
    // outside 0..1; never replace a missing probability with 0%.
    const prices: number[] = [];
    for (const price of rawPrices) {
      const value = num(price);
      if (value === null || value < 0 || value > 1) break;
      prices.push(value);
    }
    if (prices.length !== outcomes.length) continue;
    let best = 0;
    for (let i = 1; i < prices.length; i += 1) {
      if (prices[i] > prices[best]) best = i;
    }
    const question = str(r.question) || str(r.title);
    if (!question) continue;
    const slug = str(r.slug);
    const events = Array.isArray(r.events) ? r.events : [];
    const eventSlug = str(asRecord(events[0]).slug) || slug;
    const url = eventSlug
      ? `https://polymarket.com/event/${encodeURIComponent(eventSlug)}`
      : 'https://polymarket.com/';
    const end = parseTimeMs(r.endDate);
    out.push({
      id: str(r.id) || slug || question,
      question,
      slug,
      url,
      leading: outcomes[best],
      probability: prices[best],
      outcomes: outcomes.map((label, index) => ({ label, probability: prices[index] })),
      volume_24h: num(r.volume24hr),
      end_date: Number.isFinite(end) ? end : null,
    });
  }
  out.sort((a, b) => (b.volume_24h ?? -1) - (a.volume_24h ?? -1));
  return out.slice(0, limit);
}

interface DebtRow {
  date: string;
  at: number;
  total: number;
  publicDebt: number | null;
  intragovernmental: number | null;
}

export function mapFiscalDebt(raw: unknown): DebtSnapshot | null {
  const rowsRaw = asRecord(raw).data;
  if (!Array.isArray(rowsRaw)) return null;
  const rows: DebtRow[] = [];
  for (const item of rowsRaw) {
    const r = asRecord(item);
    const date = str(r.record_date);
    const total = num(r.tot_pub_debt_out_amt);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || total === null) continue;
    rows.push({
      date,
      at: Date.parse(`${date}T00:00:00Z`),
      total,
      publicDebt: num(r.debt_held_public_amt),
      intragovernmental: num(r.intragov_hold_amt),
    });
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => b.at - a.at);
  const latest = rows[0];
  const previous = rows.find((row) => row.date < latest.date);
  return {
    date: latest.date,
    total: latest.total,
    public_debt: latest.publicDebt,
    intragovernmental: latest.intragovernmental,
    change: previous ? latest.total - previous.total : null,
  };
}

interface RateRow {
  security: string;
  type: string;
  rate: number;
  date: string;
  line: number;
}

export function mapFiscalRates(raw: unknown, limit = 6): InterestRate[] {
  const rowsRaw = asRecord(raw).data;
  if (!Array.isArray(rowsRaw)) return [];
  const rows: RateRow[] = [];
  for (const item of rowsRaw) {
    const r = asRecord(item);
    const date = str(r.record_date);
    const security = str(r.security_desc);
    const rate = num(r.avg_interest_rate_amt);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !security || rate === null) continue;
    rows.push({
      security,
      type: str(r.security_type_desc),
      rate,
      date,
      line: num(r.src_line_nbr) ?? 0,
    });
  }
  if (rows.length === 0) return [];
  const latestDate = rows.reduce((latest, row) => (row.date > latest ? row.date : latest), rows[0].date);
  return rows
    .filter((row) => row.date === latestDate)
    .sort((a, b) => a.line - b.line || a.security.localeCompare(b.security))
    .slice(0, limit)
    .map((row) => ({ security: row.security, type: row.type, rate: row.rate, date: row.date }));
}

export function mapMetalQuote(raw: unknown, expected?: string): MetalQuote | null {
  const r = asRecord(raw);
  const symbol = str(r.symbol).toUpperCase();
  const price = num(r.price);
  if (!symbol || price === null || price <= 0) return null;
  if (expected && symbol !== expected.toUpperCase()) return null;
  const updated = parseTimeMs(r.updatedAt);
  return {
    symbol,
    name: str(r.name) || symbol,
    price,
    currency: str(r.currency) || 'USD',
    updated_at: Number.isFinite(updated) ? updated : null,
  };
}

export function mapFema(raw: unknown, limit = 8): FemaDeclaration[] {
  const rows = asRecord(raw).DisasterDeclarationsSummaries;
  if (!Array.isArray(rows)) return [];
  const seen = new Set<number>();
  const out: FemaDeclaration[] = [];
  for (const item of rows) {
    const r = asRecord(item);
    const number = num(r.disasterNumber);
    const date = parseTimeMs(r.declarationDate);
    if (number === null || seen.has(number) || !Number.isFinite(date)) continue;
    seen.add(number);
    out.push({
      id: `fema-${number}`,
      number,
      type: str(r.declarationType).toUpperCase() || 'DR',
      state: str(r.state).toUpperCase(),
      incident: str(r.incidentType),
      title: str(r.declarationTitle),
      date,
      url: `https://www.fema.gov/disaster/${number}`,
    });
  }
  out.sort((a, b) => b.date - a.date);
  return out.slice(0, limit);
}

export function mapNws(raw: unknown, limit = 6): NwsAlert[] {
  const features = asRecord(raw).features;
  if (!Array.isArray(features)) return [];
  const seen = new Set<string>();
  const out: NwsAlert[] = [];
  for (const item of features) {
    const feature = asRecord(item);
    const p = asRecord(feature.properties);
    const event = str(p.event);
    if (!event) continue;
    const area = str(p.areaDesc);
    const sent = parseTimeMs(p.sent);
    const expires = parseTimeMs(p.expires);
    const headline = str(p.headline) || `${event} · ${area}`;
    const key = `${event}|${area}|${str(p.sent)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: str(p.id) || str(feature.id) || key,
      event,
      severity: str(p.severity) || 'Extreme',
      headline,
      area: area || 'Area not listed',
      sent: Number.isFinite(sent) ? sent : null,
      expires: Number.isFinite(expires) ? expires : null,
    });
  }
  out.sort((a, b) => (b.sent ?? 0) - (a.sent ?? 0));
  return out.slice(0, limit);
}

export function severityFromScore(score: number): string {
  if (score >= 9) return 'CRITICAL';
  if (score >= 7) return 'HIGH';
  if (score >= 4) return 'MEDIUM';
  if (score > 0) return 'LOW';
  return 'NONE';
}

interface NvdMetricView {
  score: number | null;
  severity: string;
  vector: string | null;
}

function nvdMetric(metricsRaw: unknown): NvdMetricView {
  const metrics = asRecord(metricsRaw);
  for (const key of ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2']) {
    const list = metrics[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const data = asRecord(asRecord(entry).cvssData);
      const score = num(data.baseScore);
      if (score === null) continue;
      return {
        score,
        severity: str(data.baseSeverity).toUpperCase() || severityFromScore(score),
        vector: str(data.vectorString) || null,
      };
    }
  }
  return { score: null, severity: 'UNKNOWN', vector: null };
}

export function mapNvd(raw: unknown, limit = 8): CveItem[] {
  const rows = asRecord(raw).vulnerabilities;
  if (!Array.isArray(rows)) return [];
  const out: CveItem[] = [];
  for (const item of rows) {
    const cve = asRecord(asRecord(item).cve);
    const id = str(cve.id).toUpperCase();
    if (!/^CVE-\d{4}-\d{4,}$/.test(id)) continue;
    const published = parseTimeMs(cve.published);
    if (!Number.isFinite(published)) continue;
    const descriptions = Array.isArray(cve.descriptions) ? cve.descriptions : [];
    const english =
      descriptions.map(asRecord).find((entry) => str(entry.lang).toLowerCase() === 'en') ??
      asRecord(descriptions[0]);
    const metric = nvdMetric(cve.metrics);
    out.push({
      id,
      score: metric.score,
      severity: metric.severity,
      description: str(english.value) || 'No English description in the NVD record.',
      published_at: published,
      url: `https://nvd.nist.gov/vuln/detail/${id}`,
    });
  }
  out.sort((a, b) => b.published_at - a.published_at);
  return out.slice(0, limit);
}

export function mapHn(raw: unknown, limit = 6): HnStory[] {
  const hits = asRecord(raw).hits;
  if (!Array.isArray(hits)) return [];
  const out: HnStory[] = [];
  for (const item of hits) {
    const h = asRecord(item);
    const title = str(h.title);
    if (!title) continue;
    const id = str(h.objectID);
    const hnUrl = id ? `https://news.ycombinator.com/item?id=${encodeURIComponent(id)}` : null;
    const external = httpUrl(h.url);
    const url = external ?? hnUrl;
    if (!url) continue;
    const created = parseTimeMs(h.created_at);
    let domain = '';
    if (external) {
      try {
        domain = new URL(external).hostname.replace(/^www\./i, '');
      } catch {
        domain = '';
      }
    }
    out.push({
      id: id || `hn-${out.length}`,
      rank: out.length + 1,
      title,
      url,
      hn_url: hnUrl,
      points: num(h.points) ?? 0,
      comments: num(h.num_comments) ?? 0,
      author: str(h.author),
      published_at: Number.isFinite(created) ? created : null,
      domain,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function mapWikimedia(raw: unknown, limit = 6): WikiArticle[] {
  const items = asRecord(raw).items;
  if (!Array.isArray(items) || items.length === 0) return [];
  const item = asRecord(items[0]);
  const year = str(item.year);
  const month = str(item.month).padStart(2, '0');
  const day = str(item.day).padStart(2, '0');
  const date =
    /^\d{4}$/.test(year) && /^\d{2}$/.test(month) && /^\d{2}$/.test(day) ? `${year}-${month}-${day}` : null;
  const articles = Array.isArray(item.articles) ? item.articles : [];
  const out: WikiArticle[] = [];
  for (const articleRaw of articles) {
    const article = asRecord(articleRaw);
    const title = str(article.article);
    const views = num(article.views);
    if (!title || views === null) continue;
    // Keep encyclopedia pages; skip the main page and namespace pages.
    if (title === 'Main_Page' || title.includes(':')) continue;
    out.push({
      rank: out.length + 1,
      title: title.replace(/_/g, ' '),
      views,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      date,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function mapIss(raw: unknown): IssPosition | null {
  const r = asRecord(raw);
  const lat = num(r.latitude);
  const lon = num(r.longitude);
  if (lat === null || lon === null) return null;
  const timestamp = num(r.timestamp);
  return {
    lat,
    lon,
    altitude_km: num(r.altitude),
    velocity_kmh: num(r.velocity),
    visibility: str(r.visibility) || 'unknown',
    observed_at: timestamp !== null ? timestamp * 1000 : null,
  };
}

export function mapLaunches(raw: unknown, nowMs: number, limit = 4): LaunchItem[] {
  const results = asRecord(raw).results;
  if (!Array.isArray(results)) return [];
  const out: LaunchItem[] = [];
  for (const item of results) {
    const r = asRecord(item);
    const name = str(r.name);
    if (!name) continue;
    const start = parseTimeMs(r.window_start ?? r.net);
    if (!Number.isFinite(start) || start < nowMs - 5 * MINUTE) continue;
    const status = str(asRecord(r.status).name);
    if (/success|failure|failed/i.test(status)) continue;
    const provider = str(asRecord(r.launch_service_provider).name);
    const pad = asRecord(r.pad);
    const location = str(asRecord(pad.location).name) || str(pad.name);
    out.push({
      id: str(r.id) || name,
      name,
      provider,
      status: status || 'Scheduled',
      start,
      location,
      url: httpUrl(r.url),
    });
  }
  out.sort((a, b) => a.start - b.start);
  return out.slice(0, limit);
}

export function mapSpaceNews(raw: unknown, limit = 4): SpaceNewsItem[] {
  const results = asRecord(raw).results;
  if (!Array.isArray(results)) return [];
  const out: SpaceNewsItem[] = [];
  for (const item of results) {
    const r = asRecord(item);
    const title = str(r.title);
    const url = httpUrl(r.url);
    if (!title || !url) continue;
    const published = parseTimeMs(r.published_at);
    const numericId = num(r.id);
    out.push({
      id: str(r.id) || (numericId !== null ? String(numericId) : url),
      title,
      site: str(r.news_site) || 'Spaceflight News',
      url,
      published_at: Number.isFinite(published) ? published : null,
      summary: str(r.summary).replace(/\s+/g, ' ').slice(0, 220),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function mapGrid(currentRaw: unknown, generationRaw: unknown, rangeRaw: unknown): GridData | null {
  const currentRows = asRecord(currentRaw).data;
  if (!Array.isArray(currentRows) || currentRows.length === 0) return null;
  const first = asRecord(currentRows[0]);
  const intensity = asRecord(first.intensity);
  const actual = num(intensity.actual);
  const forecast = num(intensity.forecast);
  if (actual === null && forecast === null) return null;

  const mixRaw = asRecord(asRecord(generationRaw).data).generationmix;
  const mix: GridFuel[] = [];
  if (Array.isArray(mixRaw)) {
    for (const item of mixRaw) {
      const r = asRecord(item);
      const fuel = str(r.fuel);
      const pct = num(r.perc);
      if (fuel && pct !== null) mix.push({ fuel, pct });
    }
  }
  mix.sort((a, b) => b.pct - a.pct);

  const history: GridHistoryPoint[] = [];
  const rangeRows = asRecord(rangeRaw).data;
  if (Array.isArray(rangeRows)) {
    for (const item of rangeRows) {
      const r = asRecord(item);
      const from = str(r.from);
      const values = asRecord(r.intensity);
      const a = num(values.actual);
      const f = num(values.forecast);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(from) || (a === null && f === null)) continue;
      history.push({ from, actual: a, forecast: f });
    }
  }

  return {
    actual,
    forecast,
    index: str(intensity.index) || 'unknown',
    from: str(first.from),
    to: str(first.to),
    mix,
    history: history.slice(-48),
  };
}

/* ------------------------------------------------------------------------ */
/* Loaders                                                                  */
/* ------------------------------------------------------------------------ */

export const TERMINAL_LOADERS: TerminalLoaders = {
  binance: async () => {
    const raw = await fetchJson(BINANCE_URL, 12_000);
    if (!Array.isArray(raw)) throw new TerminalFetchError('invalid Binance response', 200);
    const data = mapCryptoQuotes(raw);
    if (data.length === 0) throw new TerminalFetchError('no valid tickers in Binance response', 200);
    return { data, observed_at: Date.now() };
  },
  cryptoGlobal: async () => {
    const raw = await fetchJson(COINPAPRIKA_URL, 12_000);
    const data = mapCryptoGlobal(raw);
    if (!data) throw new TerminalFetchError('invalid CoinPaprika response', 200);
    return { data, observed_at: data.updated_at ?? Date.now() };
  },
  fearGreed: async () => {
    const raw = await fetchJson(FEAR_GREED_URL, 12_000);
    const data = mapFearGreed(raw);
    if (!data) throw new TerminalFetchError('invalid Alternative.me response', 200);
    return { data, observed_at: data.observed_at ?? Date.now() };
  },
  defi: async () => {
    const raw = await fetchJson(DEFILLAMA_URL, 15_000);
    if (!Array.isArray(raw)) throw new TerminalFetchError('invalid DefiLlama response', 200);
    const data = mapDefiChains(raw);
    if (raw.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid chains in DefiLlama response', 200);
    }
    return { data, observed_at: Date.now() };
  },
  mempool: async () => {
    const raw = await fetchJson(MEMPOOL_FEES_URL, 12_000);
    const data = mapMempool(raw);
    if (!data) throw new TerminalFetchError('invalid mempool.space response', 200);
    return { data, observed_at: Date.now() };
  },
  venues: async () => {
    const [coinbase, kraken] = await Promise.allSettled([
      fetchJson(COINBASE_BTC_URL, 12_000),
      fetchJson(KRAKEN_BTC_URL, 12_000),
    ]);
    const quotes: VenueQuote[] = [];
    const issues: string[] = [];
    if (coinbase.status === 'fulfilled') {
      const price = mapCoinbaseSpot(coinbase.value);
      if (price !== null) quotes.push({ venue: 'Coinbase', price });
      else issues.push('Coinbase returned no valid price');
    } else {
      issues.push(`Coinbase unavailable: ${terminalErrorText(coinbase.reason)}`);
    }
    if (kraken.status === 'fulfilled') {
      const price = mapKrakenSpot(kraken.value);
      if (price !== null) quotes.push({ venue: 'Kraken', price });
      else issues.push('Kraken returned no valid price');
    } else {
      issues.push(`Kraken unavailable: ${terminalErrorText(kraken.reason)}`);
    }
    if (quotes.length === 0) {
      throw new TerminalFetchError(`venue quotes failed: ${issues.join(' · ')}`, 0);
    }
    return {
      data: quotes,
      observed_at: Date.now(),
      warning: issues.length > 0 ? issues.join(' · ') : null,
    };
  },
  polymarket: async () => {
    const raw = await fetchJson(POLYMARKET_URL, 15_000);
    if (!Array.isArray(raw)) throw new TerminalFetchError('invalid Polymarket response', 200);
    const data = mapPolymarket(raw);
    if (raw.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid active markets in Polymarket response', 200);
    }
    return { data, observed_at: Date.now() };
  },
  fiscalDebt: async () => {
    const raw = await fetchJson(FISCAL_DEBT_URL, 15_000);
    const data = mapFiscalDebt(raw);
    if (!data) throw new TerminalFetchError('invalid FiscalData debt response', 200);
    return { data, observed_at: Date.now() };
  },
  fiscalRates: async () => {
    const raw = await fetchJson(FISCAL_RATES_URL, 15_000);
    const rows = asRecord(raw).data;
    if (!Array.isArray(rows)) {
      throw new TerminalFetchError('invalid FiscalData rates response', 200);
    }
    const data = mapFiscalRates(raw);
    if (rows.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid rows in FiscalData rates response', 200);
    }
    return { data, observed_at: Date.now() };
  },
  metals: async () => {
    const [gold, silver] = await Promise.allSettled([
      fetchJson(goldApiUrl('XAU'), 12_000),
      fetchJson(goldApiUrl('XAG'), 12_000),
    ]);
    const quotes: MetalQuote[] = [];
    const issues: string[] = [];
    if (gold.status === 'fulfilled') {
      const quote = mapMetalQuote(gold.value, 'XAU');
      if (quote) quotes.push(quote);
      else issues.push('Gold (XAU) returned no valid price');
    } else {
      issues.push(`Gold (XAU) unavailable: ${terminalErrorText(gold.reason)}`);
    }
    if (silver.status === 'fulfilled') {
      const quote = mapMetalQuote(silver.value, 'XAG');
      if (quote) quotes.push(quote);
      else issues.push('Silver (XAG) returned no valid price');
    } else {
      issues.push(`Silver (XAG) unavailable: ${terminalErrorText(silver.reason)}`);
    }
    if (quotes.length === 0) {
      throw new TerminalFetchError(`metal quotes failed: ${issues.join(' · ')}`, 0);
    }
    const observed = Math.max(...quotes.map((quote) => quote.updated_at ?? 0));
    return {
      data: quotes,
      observed_at: observed > 0 ? observed : Date.now(),
      warning: issues.length > 0 ? issues.join(' · ') : null,
    };
  },
  fema: async () => {
    const raw = await fetchJson(FEMA_DECLARATIONS_URL, 20_000);
    const rows = asRecord(raw).DisasterDeclarationsSummaries;
    if (!Array.isArray(rows)) {
      throw new TerminalFetchError('invalid FEMA response', 200);
    }
    const data = mapFema(raw);
    if (rows.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid declarations in FEMA response', 200);
    }
    return { data, observed_at: Date.now() };
  },
  nws: async () => {
    const raw = await fetchJson(NWS_EXTREME_URL, 15_000);
    const features = asRecord(raw).features;
    if (!Array.isArray(features)) {
      throw new TerminalFetchError('invalid NWS response', 200);
    }
    const data = mapNws(raw);
    if (features.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid alerts in NWS response', 200);
    }
    return { data, observed_at: Date.now() };
  },
  nvd: async () => {
    const now = Date.now();
    const first = await fetchJson(nvdQueryUrl(now), 20_000);
    const firstRecord = asRecord(first);
    if (!Array.isArray(firstRecord.vulnerabilities)) {
      throw new TerminalFetchError('invalid NVD response', 200);
    }
    const rows = firstRecord.vulnerabilities;
    const total = num(firstRecord.totalResults) ?? rows.length;
    let effective = first;
    if (total > rows.length && rows.length > 0) {
      try {
        const second = await fetchJson(nvdQueryUrl(now, total - rows.length), 20_000);
        if (Array.isArray(asRecord(second).vulnerabilities)) effective = second;
      } catch {
        effective = first;
      }
    }
    const effectiveRows = asRecord(effective).vulnerabilities as unknown[];
    const data = mapNvd(effective);
    if (effectiveRows.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid CVEs in NVD response', 200);
    }
    return { data, observed_at: now };
  },
  hn: async () => {
    const raw = await fetchJson(HN_FRONT_URL, 12_000);
    const hits = asRecord(raw).hits;
    if (!Array.isArray(hits)) throw new TerminalFetchError('invalid HN response', 200);
    const data = mapHn(raw);
    if (hits.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid stories in HN response', 200);
    }
    return { data, observed_at: Date.now() };
  },
  wikimedia: async () => {
    const now = Date.now();
    let lastError: unknown = null;
    for (const offset of [2, 3]) {
      try {
        const raw = await fetchJson(wikimediaPageviewsUrl(now, offset), 15_000);
        const data = mapWikimedia(raw);
        if (data.length > 0) return { data, observed_at: now };
        lastError = new TerminalFetchError('no article rows returned', 200);
      } catch (error) {
        lastError = error;
      }
    }
    throw new TerminalFetchError(`Wikimedia pageviews failed: ${terminalErrorText(lastError)}`, 0);
  },
  iss: async () => {
    const raw = await fetchJson(ISS_URL, 12_000);
    const data = mapIss(raw);
    if (!data) throw new TerminalFetchError('invalid ISS response', 200);
    return { data, observed_at: data.observed_at ?? Date.now() };
  },
  launches: async () => {
    const now = Date.now();
    const raw = await fetchJson(LAUNCHES_URL, 20_000);
    if (!Array.isArray(asRecord(raw).results)) {
      throw new TerminalFetchError('invalid Launch Library response', 200);
    }
    return { data: mapLaunches(raw, now), observed_at: now };
  },
  spaceNews: async () => {
    const raw = await fetchJson(SPACE_NEWS_URL, 15_000);
    const results = asRecord(raw).results;
    if (!Array.isArray(results)) {
      throw new TerminalFetchError('invalid Spaceflight News response', 200);
    }
    const data = mapSpaceNews(raw);
    if (results.length > 0 && data.length === 0) {
      throw new TerminalFetchError('no valid articles in Spaceflight News response', 200);
    }
    return { data, observed_at: Date.now() };
  },
  grid: async () => {
    const now = Date.now();
    const [current, generation, range] = await Promise.allSettled([
      fetchJson(CARBON_CURRENT_URL, 12_000),
      fetchJson(CARBON_GENERATION_URL, 12_000),
      fetchJson(carbonRangeUrl(now), 15_000),
    ]);
    if (current.status === 'rejected') {
      throw new TerminalFetchError(`UK grid feed failed: ${terminalErrorText(current.reason)}`, 0);
    }
    const data = mapGrid(
      current.value,
      generation.status === 'fulfilled' ? generation.value : null,
      range.status === 'fulfilled' ? range.value : null,
    );
    if (!data) throw new TerminalFetchError('invalid carbon intensity response', 200);
    const parsed = parseTimeMs(data.from);
    return { data, observed_at: Number.isFinite(parsed) ? Math.min(parsed, now) : now };
  },
};

/* ------------------------------------------------------------------------ */
/* Freshness view                                                           */
/* ------------------------------------------------------------------------ */

export interface TerminalFreshnessView {
  label: string;
  tone: TerminalTone;
  title: string;
}

export function terminalFreshness(
  result: TerminalSourceResult<unknown> | undefined,
  def: TerminalSourceDef,
  nowMs: number,
  loading = false,
): TerminalFreshnessView {
  if (!result) {
    return {
      label: loading ? 'LOADING' : 'PENDING',
      tone: loading ? 'amber' : 'dim',
      title: `${def.provider} · not loaded yet`,
    };
  }
  if (result.status === 'error' || result.data === null) {
    return {
      label: 'UNAVAILABLE',
      tone: 'red',
      title: `${def.provider} failed: ${result.error ?? 'request failed'}`,
    };
  }
  const fetched = result.fetched_at;
  const fetchedNote = fetched !== null ? ` · last fetch ${fmtUtcCompact(fetched)}` : '';
  const refreshNote = result.error ? ` · refresh failed: ${result.error}` : '';
  const partialNote = !result.error && result.warning ? ` · partial: ${result.warning}` : '';
  const cachedNote = result.cached ? ' · cached from an earlier visit in this browser' : '';
  const title = `${def.provider} · ${def.label}${refreshNote}${partialNote}${fetchedNote}${cachedNote}`;
  if (result.error) {
    return {
      label: fetched !== null ? `LAST GOOD · ${fmtAge(fetched, nowMs)}` : 'LAST GOOD',
      tone: 'amber',
      title,
    };
  }
  if (fetched === null) {
    return { label: 'UNAVAILABLE', tone: 'red', title };
  }
  if (result.cached) {
    return {
      label: `LAST GOOD · ${fmtAge(fetched, nowMs)}`,
      tone: 'amber',
      title,
    };
  }
  const age = Math.max(0, nowMs - fetched);
  if (result.warning) {
    return { label: `PARTIAL · ${fmtAge(fetched, nowMs)}`, tone: 'amber', title };
  }
  if (age > def.stale_after_ms) {
    return { label: `STALE · ${fmtAge(fetched, nowMs)}`, tone: 'amber', title };
  }
  return { label: `LIVE · ${fmtAge(fetched, nowMs)}`, tone: 'green', title };
}

const HEALTH_TONE_RANK: Record<TerminalTone, number> = {
  dim: 1,
  green: 0,
  amber: 2,
  red: 3,
  cyan: 0,
};

export interface TerminalHealthIssue {
  key: TerminalSourceKey;
  provider: string;
  tone: 'red' | 'amber';
  text: string;
}

export interface TerminalPanelHealth {
  tone: TerminalTone;
  label: string;
  issues: TerminalHealthIssue[];
}

/** Worst freshness tone across one panel's sources, plus its failed or partial sources. */
export function terminalPanelHealth(
  results: TerminalResults,
  keys: readonly TerminalSourceKey[],
  nowMs: number,
  loading: (key: TerminalSourceKey) => boolean = () => false,
): TerminalPanelHealth {
  const issues: TerminalHealthIssue[] = [];
  let worst: TerminalTone = 'green';
  let liveCount = 0;
  for (const key of keys) {
    const def = TERMINAL_SOURCE_DEFS[key];
    const result = results[key];
    const view = terminalFreshness(result, def, nowMs, loading(key));
    if (view.tone === 'green') liveCount += 1;
    if (HEALTH_TONE_RANK[view.tone] > HEALTH_TONE_RANK[worst]) worst = view.tone;
    if (result?.error) {
      issues.push({ key, provider: def.provider, tone: result.data !== null ? 'amber' : 'red', text: result.error });
    } else if (result?.warning) {
      issues.push({ key, provider: def.provider, tone: 'amber', text: result.warning });
    }
  }
  const label =
    issues.length > 0
      ? `${issues.length} ISSUE${issues.length === 1 ? '' : 'S'} · ${liveCount}/${keys.length} LIVE`
      : worst === 'green'
        ? `ALL ${keys.length} LIVE`
        : worst === 'dim'
          ? 'LOADING'
          : 'STALE OR CACHED';
  return { tone: worst, label, issues };
}

/* ------------------------------------------------------------------------ */
/* Command parsing and on-demand lookups                                    */
/* ------------------------------------------------------------------------ */

export type TerminalCommand =
  | { kind: 'help' }
  | { kind: 'clear' }
  | { kind: 'refresh' }
  | { kind: 'ip'; value: string }
  | { kind: 'cve'; value: string }
  | { kind: 'ticker'; value: string }
  | { kind: 'search'; value: string };

/** Uppercase symbols handled as ticker lookups without the `$` prefix. */
export const KNOWN_TICKERS = new Set([
  'BTC',
  'ETH',
  'SOL',
  'BNB',
  'XRP',
  'DOGE',
  'ADA',
  'AVAX',
  'LINK',
  'DOT',
  'LTC',
  'BCH',
  'XLM',
  'TRX',
  'SHIB',
  'UNI',
  'ATOM',
  'XMR',
  'ETC',
  'FIL',
  'APT',
  'ARB',
  'OP',
  'NEAR',
  'INJ',
  'SUI',
  'TON',
  'PEPE',
  'WIF',
  'BONK',
  'JUP',
  'AAVE',
  'MKR',
  'LDO',
  'CRV',
  'ALGO',
  'VET',
  'ICP',
  'HBAR',
  'MATIC',
  'POL',
  'SEI',
  'TIA',
  'RUNE',
  'ORDI',
  'GOLD',
  'SILVER',
  'XAU',
  'XAG',
]);

export function isIpv4(input: string): boolean {
  const parts = input.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    const value = Number(part);
    return value >= 0 && value <= 255;
  });
}

export function isIpv6(input: string): boolean {
  if (!input.includes(':') || input.length > 39 || !/^[0-9a-fA-F:]+$/.test(input)) return false;
  try {
    new URL(`http://[${input}]/`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Classify one command-bar entry:
 * - HELP, CLEAR / CLS, REFRESH / RELOAD are commands;
 * - CVE-YYYY-NNNN is a CVE lookup;
 * - a valid IPv4 / IPv6 address is an IP lookup;
 * - a known uppercase symbol, a *USDT pair, or `$SYMBOL` is a quote lookup;
 * - anything else is a text search over the loaded terminal rows.
 */
export function parseTerminalCommand(raw: string): TerminalCommand | null {
  const input = raw.trim();
  if (!input) return null;
  const upper = input.toUpperCase();
  if (upper === 'HELP' || upper === '?') return { kind: 'help' };
  if (upper === 'CLEAR' || upper === 'CLS') return { kind: 'clear' };
  if (upper === 'REFRESH' || upper === 'RELOAD') return { kind: 'refresh' };
  if (/^CVE-\d{4}-\d{4,}$/i.test(input)) return { kind: 'cve', value: input.toUpperCase() };
  if (isIpv4(input) || isIpv6(input)) return { kind: 'ip', value: input };
  if (input.startsWith('$')) {
    const forced = input.slice(1).toUpperCase();
    if (/^[A-Z0-9]{2,12}$/.test(forced)) return { kind: 'ticker', value: forced };
    return { kind: 'search', value: input };
  }
  if (/^[A-Z0-9]{2,12}$/.test(input) && (KNOWN_TICKERS.has(input) || input.endsWith('USDT'))) {
    return { kind: 'ticker', value: input };
  }
  return { kind: 'search', value: input };
}

export interface ShodanRecord {
  ip: string;
  ports: number[];
  hostnames: string[];
  tags: string[];
  vulns: string[];
}

export interface RipestatRecord {
  resource: string;
  announced: boolean | null;
  asns: { asn: number | null; holder: string }[];
  block: string | null;
  related_prefixes: string[];
}

export interface IpLookupResult {
  ip: string;
  shodan: ShodanRecord | null;
  shodan_error: string | null;
  ripestat: RipestatRecord | null;
  ripestat_error: string | null;
}

/** CISA KEV membership for one CVE (from the NEXUS KEV catalog feed). */
export interface CveKevContext {
  listed: boolean;
  date_added: number | null;
  due_date: number | null;
  ransomware: boolean | null;
  vendor: string;
  product: string;
  name: string;
}

/** FIRST EPSS score for one CVE (from the daily KEV-CVE snapshot). */
export interface CveEpssContext {
  listed: boolean;
  score: number | null;
  percentile: number | null;
}

export interface CveLookupResult {
  id: string;
  title: string;
  description: string;
  published_at: number | null;
  updated_at: number | null;
  assigner: string;
  score: number | null;
  severity: string;
  vector: string | null;
  url: string;
  nvd_url: string;
  /** CISA KEV context; null when the KEV feed failed (see kev_error). */
  kev: CveKevContext | null;
  kev_error: string | null;
  /** Catalog release time published by CISA, when known. */
  kev_released_at: number | null;
  /** FIRST EPSS context; null when the snapshot failed (see epss_error). */
  epss: CveEpssContext | null;
  epss_error: string | null;
  /** Score date published by FIRST for the snapshot, when known. */
  epss_score_date: number | null;
}

export interface TickerLookupResult {
  source: 'Binance' | 'Gold API';
  symbol: string;
  name: string;
  last: number;
  change_24h_pct: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  quote_volume: number | null;
  updated_at: number | null;
  url: string | null;
  /** Hourly closes for the last 24 hours (25 points) from Binance klines; null when unavailable. */
  sparkline: number[] | null;
  /** Why the 24 h line is missing, when the provider request failed. */
  sparkline_error: string | null;
}

export interface TerminalSearchHit {
  panel: string;
  title: string;
  detail: string;
  url: string | null;
}

export type TerminalLookupOutcome =
  | { kind: 'help' }
  | { kind: 'ip'; data: IpLookupResult }
  | { kind: 'cve'; data: CveLookupResult }
  | { kind: 'ticker'; data: TickerLookupResult }
  | { kind: 'search'; query: string; hits: TerminalSearchHit[]; loadingFeeds: boolean };

/** Short sentence for screen readers when a query desk lookup completes. */
export function lookupAnnouncementText(
  state:
    | { status: 'idle' }
    | { status: 'searching'; query: string }
    | { status: 'done'; outcome: TerminalLookupOutcome }
    | { status: 'error'; query: string; error: string },
): string {
  if (state.status === 'idle') return '';
  if (state.status === 'searching') return `Looking up ${state.query}.`;
  if (state.status === 'error') return `Lookup failed for ${state.query}.`;
  const outcome = state.outcome;
  switch (outcome.kind) {
    case 'help':
      return 'Command help is shown.';
    case 'ip':
      return `IP lookup ready for ${outcome.data.ip}.`;
    case 'cve':
      return `CVE lookup ready for ${outcome.data.id}. ${outcome.data.severity}${
        outcome.data.score !== null ? `, CVSS ${outcome.data.score}` : ''
      }.`;
    case 'ticker':
      return `Ticker lookup ready for ${outcome.data.symbol} from ${outcome.data.source}.`;
    case 'search': {
      const count = outcome.hits.length;
      if (count === 0 && outcome.loadingFeeds) return 'Feeds are still loading. Run the search again in a moment.';
      return `Search for ${outcome.query} found ${count} ${count === 1 ? 'hit' : 'hits'}.`;
    }
  }
}

export function mapShodan(raw: unknown, fallbackIp: string): ShodanRecord | null {
  const r = asRecord(raw);
  const arrays = ['ports', 'hostnames', 'tags', 'vulns'].filter((key) => Array.isArray(r[key]));
  if (arrays.length === 0) return null;
  const ip = str(r.ip) || fallbackIp;
  if (!ip) return null;
  return {
    ip,
    ports: (Array.isArray(r.ports) ? r.ports : [])
      .map(num)
      .filter((port): port is number => port !== null),
    hostnames: stringArray(r.hostnames),
    tags: stringArray(r.tags),
    vulns: stringArray(r.vulns),
  };
}

export function mapRipestat(raw: unknown): RipestatRecord | null {
  const data = asRecord(asRecord(raw).data);
  const resource = str(data.resource);
  if (!resource) return null;
  const asns: RipestatRecord['asns'] = [];
  if (Array.isArray(data.asns)) {
    for (const item of data.asns) {
      const r = asRecord(item);
      const asn = num(r.asn);
      const holder = str(r.holder);
      if (asn !== null || holder) asns.push({ asn, holder });
    }
  }
  const blockRecord = asRecord(data.block);
  const blockParts = [str(blockRecord.resource), str(blockRecord.desc)].filter(Boolean);
  return {
    resource,
    announced: typeof data.announced === 'boolean' ? data.announced : null,
    asns,
    block: blockParts.length > 0 ? blockParts.join(' · ') : null,
    related_prefixes: stringArray(data.related_prefixes),
  };
}

function lookupError(label: string, error: unknown): string {
  if (error instanceof TerminalFetchError && error.status === 404) return `${label}: no record`;
  return `${label}: ${terminalErrorText(error)}`;
}

export async function lookupIp(rawIp: string): Promise<IpLookupResult> {
  const ip = rawIp.trim();
  const [shodanResult, ripeResult] = await Promise.allSettled([
    fetchJson(shodanUrl(ip), 12_000),
    fetchJson(ripestatUrl(ip), 15_000),
  ]);
  let shodan: ShodanRecord | null = null;
  let shodanError: string | null = null;
  let ripestat: RipestatRecord | null = null;
  let ripestatError: string | null = null;

  if (shodanResult.status === 'fulfilled') {
    shodan = mapShodan(shodanResult.value, ip);
    if (!shodan) shodanError = 'Shodan InternetDB: invalid response';
  } else {
    shodanError = lookupError('Shodan InternetDB', shodanResult.reason);
  }
  if (ripeResult.status === 'fulfilled') {
    ripestat = mapRipestat(ripeResult.value);
    if (!ripestat) ripestatError = 'RIPEstat: invalid response';
  } else {
    ripestatError = lookupError('RIPEstat', ripeResult.reason);
  }

  if (!shodan && !ripestat) {
    throw new TerminalFetchError(
      `lookup failed · ${shodanError ?? 'Shodan InternetDB: no data'} · ${ripestatError ?? 'RIPEstat: no data'}`,
    );
  }
  return {
    ip,
    shodan,
    shodan_error: shodanError,
    ripestat,
    ripestat_error: ripestatError,
  };
}

export function parseCveRecord(raw: unknown): CveLookupResult | null {
  const root = asRecord(raw);
  const meta = asRecord(root.cveMetadata);
  const id = str(meta.cveId).toUpperCase();
  if (!/^CVE-\d{4}-\d{4,}$/.test(id)) return null;
  const containers = asRecord(root.containers);
  const cna = asRecord(containers.cna);
  const descriptions = Array.isArray(cna.descriptions) ? cna.descriptions : [];
  const english =
    descriptions.map(asRecord).find((entry) => str(entry.lang).toLowerCase() === 'en') ??
    asRecord(descriptions[0]);
  const description = (str(english.value) || 'No description in record.').replace(/\s+/g, ' ').trim();
  const title = str(cna.title) || description.slice(0, 120);

  const metricLists: unknown[] = [];
  if (Array.isArray(cna.metrics)) metricLists.push(...cna.metrics);
  const adp = Array.isArray(containers.adp) ? containers.adp : [];
  for (const item of adp) {
    const metrics = asRecord(item).metrics;
    if (Array.isArray(metrics)) metricLists.push(...metrics);
  }
  let best: { score: number; severity: string; vector: string | null } | null = null;
  for (const entry of metricLists) {
    const metric = asRecord(entry);
    for (const key of Object.keys(metric)) {
      if (!key.toLowerCase().startsWith('cvssv')) continue;
      const data = asRecord(metric[key]);
      const score = num(data.baseScore);
      if (score === null) continue;
      const candidate = {
        score,
        severity: str(data.baseSeverity).toUpperCase() || severityFromScore(score),
        vector: str(data.vectorString) || null,
      };
      if (!best || candidate.score > best.score) best = candidate;
    }
  }

  const published = parseTimeMs(meta.datePublished);
  const updated = parseTimeMs(meta.dateUpdated);
  return {
    id,
    title,
    description,
    published_at: Number.isFinite(published) ? published : null,
    updated_at: Number.isFinite(updated) ? updated : null,
    assigner: str(meta.assignerShortName),
    score: best?.score ?? null,
    severity: best?.severity ?? 'UNKNOWN',
    vector: best?.vector ?? null,
    url: `https://www.cve.org/CVERecord?id=${encodeURIComponent(id)}`,
    nvd_url: `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(id)}`,
    kev: null,
    kev_error: null,
    kev_released_at: null,
    epss: null,
    epss_error: null,
    epss_score_date: null,
  };
}

const CVE_CONTEXT_TTL_MS = 10 * MINUTE;

interface CveContextResult {
  kev: MarketSourceResult<KevCatalog>;
  epss: MarketSourceResult<EpssSnapshot>;
}

let cveContextCache: { at: number; value: CveContextResult } | null = null;

/** Drop the short KEV/EPSS lookup cache (used by tests). */
export function resetCveContextCache(): void {
  cveContextCache = null;
}

/** Fetch the existing NEXUS KEV catalog and EPSS snapshot feeds; cache both only when both succeed. */
async function loadCveContext(): Promise<CveContextResult> {
  const now = Date.now();
  if (cveContextCache && now - cveContextCache.at < CVE_CONTEXT_TTL_MS) return cveContextCache.value;
  const [kev, epss] = await Promise.all([fetchKevCatalog(now), fetchEpssSnapshot(now)]);
  const value = { kev, epss };
  if (kev.status === 'ok' && epss.status === 'ok') cveContextCache = { at: now, value };
  return value;
}

export async function lookupCve(rawId: string): Promise<CveLookupResult> {
  const id = rawId.trim().toUpperCase();
  const [recordResult, contextResult] = await Promise.allSettled([
    fetchJson(mitreCveUrl(id), 15_000),
    loadCveContext(),
  ]);
  if (recordResult.status === 'rejected') {
    const error = recordResult.reason;
    if (error instanceof TerminalFetchError && error.status === 404) {
      throw new TerminalFetchError(`CVE record not found (${id})`, 404);
    }
    throw error;
  }
  const parsed = parseCveRecord(recordResult.value);
  if (!parsed) throw new TerminalFetchError('invalid MITRE CVE record', 200);
  if (contextResult.status === 'fulfilled') {
    const { kev, epss } = contextResult.value;
    if (kev.status === 'ok' && kev.data) {
      const entry = kev.data.entries.find((item) => item.cve === id) ?? null;
      parsed.kev = entry
        ? {
            listed: true,
            date_added: entry.date_added,
            due_date: entry.due_date,
            ransomware: entry.ransomware,
            vendor: entry.vendor,
            product: entry.product,
            name: entry.name,
          }
        : {
            listed: false,
            date_added: null,
            due_date: null,
            ransomware: null,
            vendor: '',
            product: '',
            name: '',
          };
      parsed.kev_released_at = kev.data.released_at ?? null;
    } else {
      parsed.kev_error = kev.error ?? 'KEV catalog unavailable';
    }
    if (epss.status === 'ok' && epss.data) {
      const score = epss.data.scores.get(id) ?? null;
      parsed.epss = score
        ? { listed: true, score: score.epss, percentile: score.percentile }
        : { listed: false, score: null, percentile: null };
      parsed.epss_score_date = epss.data.score_date ?? null;
    } else {
      parsed.epss_error = epss.error ?? 'EPSS snapshot unavailable';
    }
  } else {
    const message = terminalErrorText(contextResult.reason);
    parsed.kev_error = message;
    parsed.epss_error = message;
  }
  return parsed;
}

export async function lookupTicker(rawValue: string): Promise<TickerLookupResult> {
  const value = rawValue.trim().toUpperCase();
  const symbol = value === 'GOLD' ? 'XAU' : value === 'SILVER' ? 'XAG' : value;
  if (symbol === 'XAU' || symbol === 'XAG') {
    const raw = await fetchJson(goldApiUrl(symbol), 12_000);
    const quote = mapMetalQuote(raw, symbol);
    if (!quote) throw new TerminalFetchError('invalid Gold API response', 200);
    return {
      source: 'Gold API',
      symbol: quote.symbol,
      name: quote.name,
      last: quote.price,
      change_24h_pct: null,
      high: null,
      low: null,
      volume: null,
      quote_volume: null,
      updated_at: quote.updated_at,
      url: goldApiUrl(quote.symbol),
      sparkline: null,
      sparkline_error: null,
    };
  }
  const pair = symbol.endsWith('USDT') ? symbol : `${symbol}USDT`;
  if (!/^[A-Z0-9]{2,16}$/.test(pair)) throw new TerminalFetchError('invalid ticker symbol');
  const [ticker, klines] = await Promise.allSettled([
    fetchJson(`${BINANCE_TICKER_URL}?symbol=${encodeURIComponent(pair)}`, 12_000),
    fetchJson(binanceKlinesUrl(pair), 12_000),
  ]);
  if (ticker.status === 'rejected') {
    const error = ticker.reason;
    if (error instanceof TerminalFetchError && error.status === 400) {
      throw new TerminalFetchError(`No Binance USDT pair for ${symbol}`, 400);
    }
    throw error;
  }
  const quote = mapCryptoQuote(ticker.value);
  if (!quote) throw new TerminalFetchError('invalid Binance ticker response', 200);
  let sparkline: number[] | null = null;
  let sparklineError: string | null = null;
  if (klines.status === 'fulfilled') {
    sparkline = mapKlines(klines.value);
    if (!sparkline) sparklineError = 'no valid kline rows';
  } else {
    sparklineError = terminalErrorText(klines.reason);
  }
  return {
    source: 'Binance',
    symbol: quote.symbol,
    name: quote.name,
    last: quote.last,
    change_24h_pct: quote.change_24h_pct,
    high: quote.high,
    low: quote.low,
    volume: quote.volume,
    quote_volume: quote.quote_volume,
    // Browser fetch time only: the Binance ticker payload has no update timestamp.
    updated_at: Date.now(),
    url: `https://www.binance.com/en/trade/${encodeURIComponent(quote.base)}_USDT`,
    sparkline,
    sparkline_error: sparklineError,
  };
}

/* ------------------------------------------------------------------------ */
/* Unified text search over loaded terminal rows                            */
/* ------------------------------------------------------------------------ */

export function searchTerminalResults(results: TerminalResults, rawQuery: string): TerminalSearchHit[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const tokens = query.split(/\s+/).filter(Boolean);
  const scored: { hit: TerminalSearchHit; score: number; order: number }[] = [];
  let order = 0;

  const add = (panel: string, title: string, detail: string, url: string | null = null): void => {
    order += 1;
    const haystack = `${panel} ${title} ${detail}`.toLowerCase();
    if (!tokens.every((token) => haystack.includes(token))) return;
    const titleText = title.toLowerCase();
    const score = tokens.filter((token) => titleText.includes(token)).length;
    scored.push({ hit: { panel, title, detail, url }, score, order });
  };
  const data = <K extends TerminalSourceKey>(key: K): TerminalDataMap[K] | null => {
    const result = results[key];
    return result && result.status === 'ok' ? result.data : null;
  };

  const quotes = data('binance');
  if (quotes) {
    for (const q of quotes) {
      add(
        'CRYPTO',
        `${q.base} · ${formatCryptoPrice(q.last)} USDT`,
        `${q.name} · 24H ${formatSignedPercentValue(q.change_24h_pct)} · vol ${
          q.quote_volume !== null ? `${formatCompact(q.quote_volume, 2)} USDT` : '—'
        }`,
      );
    }
  }
  const cryptoGlobal = data('cryptoGlobal');
  if (cryptoGlobal) {
    add(
      'CRYPTO',
      `Crypto market cap ${formatUsdCompact(cryptoGlobal.market_cap_usd)}`,
      `CoinPaprika · 24H volume ${formatUsdCompact(cryptoGlobal.volume_24h_usd)} · BTC dominance ${
        cryptoGlobal.btc_dominance_pct !== null ? formatNumber(cryptoGlobal.btc_dominance_pct, 1) : '—'
      }%`,
    );
  }
  const fng = data('fearGreed');
  if (fng) {
    add('CRYPTO', `Fear & Greed ${fng.value} · ${fng.classification}`, 'Alternative.me crypto sentiment index');
  }
  const defi = data('defi');
  if (defi) {
    for (const chain of defi) {
      add('ONCHAIN', `${chain.name} TVL ${formatUsdCompact(chain.tvl)}`, `DefiLlama · ${chain.symbol || 'chain'} locked value`);
    }
  }
  const mempool = data('mempool');
  if (mempool) {
    add(
      'ONCHAIN',
      `Bitcoin fee ${mempool.fastest} sat/vB fastest`,
      `mempool.space · half hour ${mempool.half_hour ?? '—'} · hour ${mempool.hour ?? '—'} · economy ${
        mempool.economy ?? '—'
      }`,
    );
  }
  const venues = data('venues');
  if (venues) {
    for (const venue of venues) {
      add('CRYPTO', `BTC on ${venue.venue} · $${formatCryptoPrice(venue.price)}`, 'BTC spot venue comparison · USD');
    }
  }
  const predictions = data('polymarket');
  if (predictions) {
    for (const market of predictions) {
      add(
        'PREDICTIONS',
        market.question,
        `Polymarket · ${market.leading} ${formatProbability(market.probability)} · 24H vol ${
          market.volume_24h !== null ? formatUsdCompact(market.volume_24h) : '—'
        }`,
        market.url,
      );
    }
  }
  const rates = data('fiscalRates');
  if (rates) {
    for (const rate of rates) {
      add(
        'RATES',
        `${rate.security} average rate ${formatNumber(rate.rate, 3)}%`,
        `FiscalData · as of ${rate.date}`,
      );
    }
  }
  const debt = data('fiscalDebt');
  if (debt) {
    add(
      'RATES',
      `US public debt ${formatUsdCompact(debt.total)}`,
      `FiscalData · as of ${debt.date} · public debt ${debt.public_debt !== null ? formatUsdCompact(debt.public_debt) : '—'}`,
    );
  }
  const metals = data('metals');
  if (metals) {
    for (const metal of metals) {
      add('METALS', `${metal.name} (${metal.symbol}) · $${formatCryptoPrice(metal.price)}`, 'Gold API spot price');
    }
  }
  const fema = data('fema');
  if (fema) {
    for (const item of fema) {
      add('EMERGENCY', `${item.type}-${item.number} · ${item.incident} · ${item.state}`, `FEMA · ${item.title}`, item.url);
    }
  }
  const nws = data('nws');
  if (nws) {
    for (const alert of nws) {
      add('EMERGENCY', `${alert.event} · ${alert.area}`, `NWS extreme alert · ${alert.headline}`);
    }
  }
  const nvd = data('nvd');
  if (nvd) {
    for (const cve of nvd) {
      add(
        'CYBER',
        `${cve.id} · CVSS ${cve.score !== null ? formatNumber(cve.score, 1) : '—'}`,
        `NVD critical CVE · ${cve.description}`,
        cve.url,
      );
    }
  }
  const hn = data('hn');
  if (hn) {
    for (const story of hn) {
      add(
        'TECH',
        story.title,
        `Hacker News · ${story.points} points · ${story.comments} comments · ${story.domain || 'news.ycombinator.com'}`,
        story.url,
      );
    }
  }
  const wiki = data('wikimedia');
  if (wiki) {
    for (const article of wiki) {
      add('TECH', article.title, `Wikipedia · ${formatNumber(article.views, 0)} views`, article.url);
    }
  }
  const iss = data('iss');
  if (iss) {
    add(
      'SPACE',
      'International Space Station',
      `ISS · lat ${formatNumber(iss.lat, 2)} · lon ${formatNumber(iss.lon, 2)} · alt ${
        iss.altitude_km !== null ? formatNumber(iss.altitude_km, 1) : '—'
      } km`,
    );
  }
  const launches = data('launches');
  if (launches) {
    for (const launch of launches) {
      add(
        'SPACE',
        launch.name,
        `Launch Library 2 · ${launch.provider || 'provider not listed'} · ${launch.status} · ${
          launch.location || 'site not listed'
        }`,
      );
    }
  }
  const spaceNews = data('spaceNews');
  if (spaceNews) {
    for (const item of spaceNews) {
      add('SPACE', item.title, `Spaceflight News · ${item.site} · ${item.summary}`, item.url);
    }
  }
  const grid = data('grid');
  if (grid) {
    add(
      'GRID',
      `UK carbon intensity ${grid.actual ?? grid.forecast ?? '—'} gCO2/kWh`,
      `Carbon Intensity UK · ${grid.index} · ${grid.from} to ${grid.to}`,
    );
    for (const fuel of grid.mix) {
      add('GRID', `UK grid ${fuel.fuel} ${formatNumber(fuel.pct, 1)}%`, 'Carbon Intensity UK generation mix');
    }
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, 30).map((entry) => entry.hit);
}
