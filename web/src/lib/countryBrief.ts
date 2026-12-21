// Pure country brief builder for the COUNTRY tab.
//
// A brief contains only data already loaded into the browser: aggregate rows
// from the gateway buffer and local headlines from the static snapshot.
// Missing sections stay explicitly empty; nothing is estimated or invented.
// DOM, clipboard and download code lives in the component, not here.

import { isHttpUrl } from './format';
import {
  localNewsForCountry,
  snapshotLocalCountries,
  type MarketSnapshot,
  type SnapshotLocalNewsItem,
} from './marketLive';
import type { GeoDensity, Outage, Overview } from './types';

export const COUNTRY_BRIEF_NOTICE =
  'Aggregate public telemetry and scheduled news headlines. Informational only — not investment advice. No values are estimated or invented.';

export interface CountryBriefGeo {
  layer: string;
  direction: string;
  value: number;
  unit: string;
}

export interface CountryBriefOutage {
  id: string;
  event_type: string;
  cause: string | null;
  type: string | null;
  description: string | null;
  start_date: string;
  end_date: string | null;
  locations: string[];
  data_source: string;
  linked_url: string | null;
}

export interface CountryBriefNewsItem {
  title: string;
  source: string;
  source_id: string;
  domain: string | null;
  url: string;
  published_at: number | null;
  country: string;
}

export interface CountryBrief {
  cc: string;
  name: string;
  generated_at: number;
  notice: string;
  has_telemetry: boolean;
  has_local_news: boolean;
  geo: CountryBriefGeo[];
  outages: CountryBriefOutage[];
  local_news: CountryBriefNewsItem[];
}

export interface CountryBriefInput {
  cc: string;
  overview: Overview | null;
  snapshot: MarketSnapshot | null;
  /** Optional override; when omitted, local headlines are read from the snapshot. */
  localNews?: SnapshotLocalNewsItem[];
  generatedAt: number;
}

/** `YYYY-MM-DD HH:MM UTC` for brief headers and headline rows. */
export function formatBriefTimestamp(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())} UTC`;
}

/** Local-news country name from the snapshot, or null when absent. */
export function localNewsCountryName(snapshot: MarketSnapshot | null, cc: string): string | null {
  const code = cc.trim().toUpperCase();
  if (!snapshot || code.length !== 2) return null;
  const match = snapshotLocalCountries(snapshot).find((entry) => entry.code === code);
  return match ? match.name : null;
}

/**
 * Display name for a country. Fallback order: local-news country name from the
 * snapshot, geo row name, flow endpoint name, then the raw country code.
 */
export function countryDisplayName(
  cc: string,
  overview: Overview | null,
  snapshot: MarketSnapshot | null,
): string {
  const code = cc.trim().toUpperCase();
  if (!code) return '';
  const local = localNewsCountryName(snapshot, code);
  if (local) return local;
  const geo = (overview?.geo ?? []).find((row) => row.cc === code && row.name.trim());
  if (geo) return geo.name;
  for (const flow of overview?.flows ?? []) {
    if (flow.origin_cc === code && flow.origin_name.trim()) return flow.origin_name;
    if (flow.target_cc === code && flow.target_name.trim()) return flow.target_name;
  }
  return code;
}

/** Download file name: `nexus-brief-<CC>-<YYYYMMDD>.json` (UTC date). */
export function briefFilename(cc: string, generatedAt: number): string {
  const code = cc.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'XX';
  const d = new Date(typeof generatedAt === 'number' && Number.isFinite(generatedAt) ? generatedAt : 0);
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  return `nexus-brief-${code}-${day}.json`;
}

function briefGeoRow(row: GeoDensity): CountryBriefGeo {
  return {
    layer: row.layer,
    direction: row.direction,
    value: row.value,
    unit: row.unit,
  };
}

function briefOutage(row: Outage): CountryBriefOutage {
  return {
    id: row.id,
    event_type: row.event_type,
    cause: row.outage_cause,
    type: row.outage_type,
    description: row.description,
    start_date: row.start_date,
    end_date: row.end_date,
    locations: [...row.locations],
    data_source: row.data_source,
    linked_url: isHttpUrl(row.linked_url) ? row.linked_url : null,
  };
}

/**
 * Build a country brief from loaded data only. Local headlines without an
 * http(s) URL are dropped; no placeholder rows are added.
 */
export function buildCountryBrief(input: CountryBriefInput): CountryBrief {
  const code = input.cc.trim().toUpperCase();
  const overview = input.overview;
  const snapshot = input.snapshot;
  const name = countryDisplayName(code, overview, snapshot);
  const geo = (overview?.geo ?? [])
    .filter((row) => row.cc === code)
    .sort((a, b) => b.value - a.value)
    .map(briefGeoRow);
  const outages = (overview?.outages ?? [])
    .filter((row) => row.locations.some((loc) => loc.toUpperCase() === code))
    .map(briefOutage);
  const sourceNews = input.localNews ?? (snapshot ? localNewsForCountry(snapshot, code) : []);
  const localNews: CountryBriefNewsItem[] = [];
  for (const item of sourceNews) {
    if (item.country_code.trim().toUpperCase() !== code) continue;
    const title = item.title.trim();
    if (!title || !isHttpUrl(item.url)) continue;
    localNews.push({
      title,
      source: item.source,
      source_id: item.source_id,
      domain: item.domain,
      url: item.url,
      published_at: item.published_at,
      country: item.country,
    });
  }
  return {
    cc: code,
    name,
    generated_at: input.generatedAt,
    notice: COUNTRY_BRIEF_NOTICE,
    has_telemetry: geo.length > 0 || outages.length > 0,
    has_local_news: localNews.length > 0,
    geo,
    outages,
    local_news: localNews,
  };
}

function formatPercent(value: number): string {
  return `${Number.isFinite(value) ? value.toFixed(2) : '—'}%`;
}

/** Compact plain-text brief with explicit NO DATA markers. */
export function formatCountryBriefText(brief: CountryBrief): string {
  const lines: string[] = [];
  lines.push(`NEXUS COUNTRY BRIEF — ${brief.name.toUpperCase()} (${brief.cc})`);
  lines.push(`Generated: ${formatBriefTimestamp(brief.generated_at)}`);
  lines.push(`Notice: ${brief.notice}`);
  lines.push('');

  lines.push(`== COUNTRY TELEMETRY · AGGREGATE (${brief.cc}) ==`);
  if (brief.geo.length > 0) {
    for (const row of brief.geo) {
      lines.push(`- ${row.layer} ${row.direction.toUpperCase()}: ${formatPercent(row.value)} (${row.unit})`);
    }
  } else {
    lines.push(`NO COUNTRY-LEVEL TELEMETRY FOR ${brief.cc}`);
  }
  lines.push('');

  lines.push(`== OUTAGE ANNOTATIONS TOUCHING ${brief.cc} ==`);
  if (brief.outages.length > 0) {
    for (const outage of brief.outages) {
      const cause = outage.cause || 'cause not stated';
      const type = outage.type || 'type not stated';
      const end = outage.end_date || 'not stated / ongoing';
      lines.push(`- ${outage.event_type} · ${cause} · ${type}`);
      lines.push(`  Location: ${outage.locations.length > 0 ? outage.locations.join(', ') : 'not stated'}`);
      lines.push(`  Start: ${outage.start_date || 'unknown'} · End: ${end}`);
      if (outage.description) lines.push(`  Note: ${outage.description}`);
      lines.push(`  Source: ${outage.data_source || 'not stated'}`);
      if (outage.linked_url) lines.push(`  Reference: ${outage.linked_url}`);
    }
  } else {
    lines.push(`NO OUTAGE ANNOTATIONS FOR ${brief.cc}`);
  }
  lines.push('');

  lines.push(`== LOCAL HEADLINES · GOOGLE NEWS (${brief.cc}) ==`);
  if (brief.local_news.length > 0) {
    brief.local_news.forEach((item, index) => {
      lines.push(`${index + 1}. ${item.title}`);
      const meta = [item.source, item.domain, formatBriefTimestamp(item.published_at ?? NaN)]
        .filter((part) => part && part !== '—');
      if (meta.length > 0) lines.push(`   ${meta.join(' · ')}`);
      lines.push(`   ${item.url}`);
    });
  } else {
    lines.push(`NO LOCAL HEADLINES FOR ${brief.cc}`);
  }
  return lines.join('\n');
}
