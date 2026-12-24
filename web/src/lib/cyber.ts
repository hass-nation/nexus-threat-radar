// Live cyber-threat feeds for the static site.
//
// Browser-fetched, keyless sources that allow direct cross-origin requests:
//   - CISA Known Exploited Vulnerabilities, from CISA's official GitHub mirror
//     (cisagov/kev-data; synchronised with cisa.gov within minutes)
//   - GitHub Advisory Database, reviewed advisories (unauthenticated REST,
//     60 requests per hour per visitor IP)
//   - Tor Project Onionoo, running relays aggregated per country
// One scheduled snapshot written by .github/workflows/epss-snapshot.yml:
//   - FIRST EPSS exploit-prediction scores for every CVE in the KEV catalog
//
// Every result carries its real source, observation time and freshness label.
// Missing values stay null and failures stay visible; nothing is invented.

import { assessFreshness, type Freshness, type MarketSourceResult } from './marketLive';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Age limits before a cyber source is labelled STALE instead of LIVE. */
export const CYBER_STALE_AFTER_MS = {
  /** CISA adds KEV entries on most working days; allow a long weekend. */
  kev: 5 * DAY_MS,
  /** GitHub reviews and publishes advisories continuously. */
  advisories: 2 * DAY_MS,
  /** Tor publishes a new relay consensus every hour. */
  tor: 6 * HOUR_MS,
  /** FIRST publishes EPSS once a day; the snapshot job runs daily. */
  epss: 3 * DAY_MS,
} as const;

export const KEV_URL =
  'https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json';
export const KEV_SOURCE_URL = 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog';
export const KEV_MIRROR_URL = 'https://github.com/cisagov/kev-data';

export const ADVISORIES_URL =
  'https://api.github.com/advisories?type=reviewed&sort=published&direction=desc&per_page=50';
export const ADVISORIES_SOURCE_URL = 'https://github.com/advisories';

export const TOR_URL =
  'https://onionoo.torproject.org/details?type=relay&running=true&fields=country,observed_bandwidth,flags';
export const TOR_SOURCE_URL = 'https://metrics.torproject.org/rs.html';

export const EPSS_SNAPSHOT_URL = `${import.meta.env.BASE_URL}data/epss-kev.json`;
export const EPSS_SOURCE_URL = 'https://www.first.org/epss/';
export const EPSS_SNAPSHOT_PROVENANCE_URL =
  'https://github.com/hass-nation/nexus-threat-radar/blob/main/web/data/epss-kev.json';

/* ------------------------------------------------------------------------ */
/* Parsing helpers                                                           */
/* ------------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function finite(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function describeError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'request timed out';
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Parse an ISO timestamp, a bare `YYYY-MM-DD` date or Onionoo's `YYYY-MM-DD HH:MM:SS` as UTC. */
export function parseUtc(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  let clean = value.trim().replace(' ', 'T');
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) clean += 'T00:00:00Z';
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(clean)) clean += 'Z';
  const ms = Date.parse(clean);
  return Number.isFinite(ms) ? ms : null;
}

const CVE_RE = /^CVE-\d{4}-\d{4,}$/;

function firstHttpUrl(notes: string): string | null {
  const match = notes.match(/https?:\/\/[^\s;]+/i);
  return match ? match[0] : null;
}

async function requestJson(url: string, timeoutMs = 20_000, headers: Record<string, string> = {}): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...headers },
        signal: controller.signal,
      });
    } catch (error) {
      throw new Error(`fetch failed: ${describeError(error)}`);
    }
    if (response.status === 403 || response.status === 429) {
      throw new Error(`HTTP ${response.status} (rate limited; retry later)`);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new Error('invalid JSON response');
    }
  } finally {
    clearTimeout(timer);
  }
}

function okResult<T>(
  source: string,
  sourceName: string,
  sourceUrl: string,
  data: T,
  hasData: boolean,
  observedAt: number | null,
  nowMs: number,
  staleAfterMs: number,
): MarketSourceResult<T> {
  const freshness: Freshness = hasData
    ? assessFreshness(observedAt, nowMs, staleAfterMs)
    : { state: 'empty', age_ms: null, stale_after_ms: staleAfterMs, observed_at: null, label: 'EMPTY' };
  return {
    status: 'ok',
    data,
    error: null,
    source,
    source_name: sourceName,
    source_url: sourceUrl,
    fetched_at: nowMs,
    observed_at: hasData ? observedAt : null,
    freshness,
  };
}

function failureResult<T>(
  source: string,
  sourceName: string,
  sourceUrl: string,
  staleAfterMs: number,
  error: unknown,
  status: 'error' | 'missing' = 'error',
): MarketSourceResult<T> {
  return {
    status,
    data: null,
    error: describeError(error),
    source,
    source_name: sourceName,
    source_url: sourceUrl,
    fetched_at: null,
    observed_at: null,
    freshness: assessFreshness(null, 0, staleAfterMs),
  };
}

let regionNames: Intl.DisplayNames | null | undefined;

/** English country name for an ISO 3166-1 alpha-2 code, or the code itself. */
export function countryNameFor(cc: string): string {
  if (regionNames === undefined) {
    try {
      regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
    } catch {
      regionNames = null;
    }
  }
  try {
    return regionNames?.of(cc) ?? cc;
  } catch {
    return cc;
  }
}

/* ------------------------------------------------------------------------ */
/* CISA Known Exploited Vulnerabilities                                      */
/* ------------------------------------------------------------------------ */

export interface KevEntry {
  cve: string;
  vendor: string;
  product: string;
  name: string;
  description: string;
  /** UTC midnight of the day CISA added the entry. */
  date_added: number;
  /** Federal remediation due date (UTC midnight), when given. */
  due_date: number | null;
  /** CISA's "knownRansomwareCampaignUse" field: only "Known" counts as true. */
  ransomware: boolean;
  cwes: string[];
  /** First vendor or advisory link from CISA's notes field. */
  reference_url: string | null;
  nvd_url: string;
}

export interface KevCatalog {
  version: string;
  /** Catalog release time published by CISA. */
  released_at: number | null;
  /** Newest first. */
  entries: KevEntry[];
}

export function mapKevCatalog(raw: unknown): KevCatalog {
  const root = asRecord(raw);
  const list = Array.isArray(root.vulnerabilities) ? root.vulnerabilities : [];
  const entries: KevEntry[] = [];
  for (const item of list) {
    const row = asRecord(item);
    const cve = text(row.cveID).toUpperCase();
    const dateAdded = parseUtc(row.dateAdded);
    if (!CVE_RE.test(cve) || dateAdded === null) continue;
    const cwes = Array.isArray(row.cwes) ? row.cwes.map(text).filter(Boolean) : [];
    entries.push({
      cve,
      vendor: text(row.vendorProject),
      product: text(row.product),
      name: text(row.vulnerabilityName),
      description: text(row.shortDescription),
      date_added: dateAdded,
      due_date: parseUtc(row.dueDate),
      ransomware: text(row.knownRansomwareCampaignUse).toLowerCase() === 'known',
      cwes,
      reference_url: firstHttpUrl(text(row.notes)),
      nvd_url: `https://nvd.nist.gov/vuln/detail/${cve}`,
    });
  }
  entries.sort((a, b) => b.date_added - a.date_added || b.cve.localeCompare(a.cve));
  return {
    version: text(root.catalogVersion),
    released_at: parseUtc(root.dateReleased),
    entries,
  };
}

/** Entries added within `days` days of `nowMs` (inclusive of today). */
export function kevAddedWithin(entries: KevEntry[], days: number, nowMs: number): KevEntry[] {
  const cutoff = nowMs - days * DAY_MS;
  return entries.filter((entry) => entry.date_added >= cutoff);
}

export async function fetchKevCatalog(nowMs = Date.now()): Promise<MarketSourceResult<KevCatalog>> {
  const source = 'cisa_kev';
  const sourceName = 'CISA Known Exploited Vulnerabilities';
  const staleAfter = CYBER_STALE_AFTER_MS.kev;
  try {
    const data = mapKevCatalog(await requestJson(KEV_URL, 30_000));
    const observedAt = data.released_at ?? data.entries[0]?.date_added ?? null;
    return okResult(source, sourceName, KEV_SOURCE_URL, data, data.entries.length > 0, observedAt, nowMs, staleAfter);
  } catch (error) {
    return failureResult(source, sourceName, KEV_SOURCE_URL, staleAfter, error);
  }
}

/* ------------------------------------------------------------------------ */
/* GitHub Advisory Database                                                  */
/* ------------------------------------------------------------------------ */

export type AdvisorySeverity = 'critical' | 'high' | 'medium' | 'low' | 'unknown';

export interface Advisory {
  id: string;
  cve: string | null;
  summary: string;
  severity: AdvisorySeverity;
  published_at: number;
  url: string;
  ecosystems: string[];
  packages: string[];
  cvss: number | null;
  /** EPSS probability (0..1) as GitHub reports it, when present. */
  epss: number | null;
}

function advisorySeverity(value: unknown): AdvisorySeverity {
  const s = text(value).toLowerCase();
  return s === 'critical' || s === 'high' || s === 'medium' || s === 'low' ? s : 'unknown';
}

export function mapAdvisories(raw: unknown): Advisory[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: Advisory[] = [];
  for (const item of list) {
    const row = asRecord(item);
    const id = text(row.ghsa_id);
    const url = text(row.html_url);
    const published = parseUtc(row.published_at);
    if (!id || !/^https:\/\/github\.com\//.test(url) || published === null) continue;
    const ecosystems = new Set<string>();
    const packages: string[] = [];
    for (const vuln of Array.isArray(row.vulnerabilities) ? row.vulnerabilities : []) {
      const pkg = asRecord(asRecord(vuln).package);
      const eco = text(pkg.ecosystem);
      const name = text(pkg.name);
      if (eco) ecosystems.add(eco);
      if (name && !packages.includes(name)) packages.push(name);
    }
    const epssList = Array.isArray(row.epss) ? row.epss : [];
    const epssPct = finite(asRecord(epssList[0]).percentage);
    const cve = text(row.cve_id).toUpperCase();
    out.push({
      id,
      cve: CVE_RE.test(cve) ? cve : null,
      summary: text(row.summary),
      severity: advisorySeverity(row.severity),
      published_at: published,
      url,
      ecosystems: [...ecosystems],
      packages,
      cvss: finite(asRecord(row.cvss).score),
      epss: epssPct !== null && epssPct >= 0 && epssPct <= 1 ? epssPct : null,
    });
  }
  out.sort((a, b) => b.published_at - a.published_at);
  return out;
}

export async function fetchAdvisories(nowMs = Date.now()): Promise<MarketSourceResult<Advisory[]>> {
  const source = 'github_advisories';
  const sourceName = 'GitHub Advisory Database (reviewed)';
  const staleAfter = CYBER_STALE_AFTER_MS.advisories;
  try {
    const data = mapAdvisories(
      // Accept is CORS-safelisted, so this stays a simple request (no preflight).
      await requestJson(ADVISORIES_URL, 20_000, { Accept: 'application/vnd.github+json' }),
    );
    return okResult(source, sourceName, ADVISORIES_SOURCE_URL, data, data.length > 0, data[0]?.published_at ?? null, nowMs, staleAfter);
  } catch (error) {
    return failureResult(source, sourceName, ADVISORIES_SOURCE_URL, staleAfter, error);
  }
}

/* ------------------------------------------------------------------------ */
/* Tor relays per country (Onionoo)                                          */
/* ------------------------------------------------------------------------ */

export interface TorCountry {
  /** Upper-case ISO alpha-2 code. */
  cc: string;
  relays: number;
  exits: number;
  /** Sum of observed relay bandwidth, bytes per second. */
  bandwidth: number;
}

export interface TorSummary {
  /** Consensus publication time reported by Onionoo. */
  published_at: number | null;
  relays: number;
  exits: number;
  bandwidth: number;
  /** Relays Onionoo could not place in a country. */
  unknown_country: number;
  /** Most relays first. */
  countries: TorCountry[];
}

export function mapTorRelays(raw: unknown): TorSummary {
  const root = asRecord(raw);
  const relays = Array.isArray(root.relays) ? root.relays : [];
  const byCountry = new Map<string, TorCountry>();
  let total = 0;
  let exits = 0;
  let bandwidth = 0;
  let unknown = 0;
  for (const item of relays) {
    const row = asRecord(item);
    const bw = Math.max(0, finite(row.observed_bandwidth) ?? 0);
    const isExit = Array.isArray(row.flags) && row.flags.includes('Exit');
    total += 1;
    bandwidth += bw;
    if (isExit) exits += 1;
    const cc = text(row.country).toUpperCase();
    // Onionoo uses "xz" (and sometimes nothing) for relays without a GeoIP match.
    if (!/^[A-Z]{2}$/.test(cc) || cc === 'XZ') {
      unknown += 1;
      continue;
    }
    const entry = byCountry.get(cc) ?? { cc, relays: 0, exits: 0, bandwidth: 0 };
    entry.relays += 1;
    entry.bandwidth += bw;
    if (isExit) entry.exits += 1;
    byCountry.set(cc, entry);
  }
  const countries = [...byCountry.values()].sort((a, b) => b.relays - a.relays || b.bandwidth - a.bandwidth);
  return {
    published_at: parseUtc(root.relays_published),
    relays: total,
    exits,
    bandwidth,
    unknown_country: unknown,
    countries,
  };
}

export async function fetchTorRelays(nowMs = Date.now()): Promise<MarketSourceResult<TorSummary>> {
  const source = 'tor_onionoo';
  const sourceName = 'Tor Project Onionoo (running relays)';
  const staleAfter = CYBER_STALE_AFTER_MS.tor;
  try {
    const data = mapTorRelays(await requestJson(TOR_URL, 30_000));
    return okResult(source, sourceName, TOR_SOURCE_URL, data, data.relays > 0, data.published_at, nowMs, staleAfter);
  } catch (error) {
    return failureResult(source, sourceName, TOR_SOURCE_URL, staleAfter, error);
  }
}

/* ------------------------------------------------------------------------ */
/* FIRST EPSS snapshot (written by the scheduled job)                        */
/* ------------------------------------------------------------------------ */

export interface EpssScore {
  /** Probability of exploitation activity in the next 30 days, 0..1. */
  epss: number;
  /** Percentile among all scored CVEs, 0..1. */
  percentile: number;
}

export interface EpssSnapshot {
  generated_at: number | null;
  /** Score date published by FIRST. */
  score_date: number | null;
  model_version: string;
  scores: Map<string, EpssScore>;
}

export function mapEpssSnapshot(raw: unknown): EpssSnapshot {
  const root = asRecord(raw);
  const scores = new Map<string, EpssScore>();
  for (const [cve, value] of Object.entries(asRecord(root.scores))) {
    if (!CVE_RE.test(cve) || !Array.isArray(value)) continue;
    const epss = finite(value[0]);
    const percentile = finite(value[1]);
    if (epss === null || percentile === null || epss < 0 || epss > 1 || percentile < 0 || percentile > 1) continue;
    scores.set(cve, { epss, percentile });
  }
  return {
    generated_at: parseUtc(root.generated_at),
    score_date: parseUtc(root.score_date),
    model_version: text(root.model_version),
    scores,
  };
}

export async function fetchEpssSnapshot(nowMs = Date.now()): Promise<MarketSourceResult<EpssSnapshot>> {
  const source = 'first_epss_snapshot';
  const sourceName = 'FIRST EPSS scores for KEV CVEs (daily snapshot)';
  const staleAfter = CYBER_STALE_AFTER_MS.epss;
  let raw: unknown;
  try {
    const response = await fetch(EPSS_SNAPSHOT_URL, { cache: 'no-store' });
    if (response.status === 404) {
      return failureResult(source, sourceName, EPSS_SNAPSHOT_PROVENANCE_URL, staleAfter, new Error('snapshot not published yet'), 'missing');
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    raw = await response.json();
  } catch (error) {
    return failureResult(source, sourceName, EPSS_SNAPSHOT_PROVENANCE_URL, staleAfter, error);
  }
  const data = mapEpssSnapshot(raw);
  return okResult(source, sourceName, EPSS_SOURCE_URL, data, data.scores.size > 0, data.score_date ?? data.generated_at, nowMs, staleAfter);
}

/* ------------------------------------------------------------------------ */
/* Combined overview                                                         */
/* ------------------------------------------------------------------------ */

export interface CyberOverview {
  generated_at: number;
  kev: MarketSourceResult<KevCatalog>;
  epss: MarketSourceResult<EpssSnapshot>;
  advisories: MarketSourceResult<Advisory[]>;
  tor: MarketSourceResult<TorSummary>;
}

/** Fetch every cyber feed; one failing source never drops the others. */
export async function fetchCyberOverview(nowMs = Date.now()): Promise<CyberOverview> {
  const [kev, epss, advisories, tor] = await Promise.all([
    fetchKevCatalog(nowMs),
    fetchEpssSnapshot(nowMs),
    fetchAdvisories(nowMs),
    fetchTorRelays(nowMs),
  ]);
  return { generated_at: nowMs, kev, epss, advisories, tor };
}
