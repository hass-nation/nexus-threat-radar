import { describe, expect, it } from 'vitest';
import {
  COUNTRY_BRIEF_NOTICE,
  briefFilename,
  buildCountryBrief,
  countryDisplayName,
  formatBriefTimestamp,
  formatCountryBriefText,
  localNewsCountryName,
} from '../src/lib/countryBrief';
import type { MarketSnapshot, SnapshotLocalNewsItem } from '../src/lib/marketLive';
import type { Overview } from '../src/lib/types';

const GENERATED = Date.UTC(2026, 11, 21, 12, 45, 0);
const PUBLISHED = Date.UTC(2026, 11, 21, 10, 30, 0);

function geo(overrides: Partial<Overview['geo'][number]> = {}): Overview['geo'][number] {
  return {
    cc: 'DE',
    name: 'Germany',
    layer: 'L3',
    direction: 'origin',
    value: 12.5,
    unit: '%',
    lat: 51,
    lon: 10.5,
    h3_r2: '',
    h3_r3: '',
    h3_r4: '',
    ...overrides,
  };
}

function outage(overrides: Partial<Overview['outages'][number]> = {}): Overview['outages'][number] {
  return {
    id: 'ioda-bgp-DE-1',
    event_type: 'IODA bgp',
    scope: 'country',
    description: 'BGP visibility drop',
    locations: ['DE'],
    asns: [3320],
    start_date: '2026-12-21T09:00:00Z',
    end_date: null,
    outage_cause: 'warning',
    outage_type: 'bgp',
    data_source: 'ioda',
    linked_url: 'https://ioda.inetintel.cc.gatech.edu/event/1',
    ...overrides,
  };
}

function overview(overrides: Partial<Overview> = {}): Overview {
  return {
    generated_at: GENERATED,
    data_state: 'live',
    feed: {
      last_fetched_at: GENERATED,
      latest_observation_at: GENERATED,
      schema_version: 1,
      source: 'public_live_feeds',
      stale_after_ms: 3_600_000,
    },
    series: [],
    geo: [],
    flows: [],
    outages: [],
    bgp_events: [],
    anomalies: [],
    provenance: [],
    ...overrides,
  };
}

function localItem(overrides: Partial<SnapshotLocalNewsItem> = {}): SnapshotLocalNewsItem {
  return {
    id: 'local:DE:1',
    source_id: 'local',
    source: 'Google News',
    title: 'Berlin transit strike ends',
    url: 'https://news.google.com/rss/articles/1',
    domain: 'tagesspiegel.de',
    published_at: PUBLISHED,
    country: 'Germany',
    country_code: 'DE',
    language: 'de',
    ...overrides,
  };
}

function snapshot(localNews: SnapshotLocalNewsItem[] = []): MarketSnapshot {
  return {
    schema_version: 1,
    fetched_at: GENERATED,
    checked_at: GENERATED,
    notice: 'Scheduled static snapshot',
    news: [],
    local_news: localNews,
    quotes: [],
    sources: {},
  };
}

describe('country brief', () => {
  it('prefers local-news name, then geo name, then flow name, then the code', () => {
    const withLocal = snapshot([localItem()]);
    expect(localNewsCountryName(withLocal, 'de')).toBe('Germany');
    expect(localNewsCountryName(null, 'DE')).toBeNull();

    expect(countryDisplayName('DE', overview(), withLocal)).toBe('Germany');

    const geoOnly = overview({ geo: [geo()] });
    expect(countryDisplayName('DE', geoOnly, snapshot())).toBe('Germany');

    const flowOnly = overview({
      flows: [
        {
          layer: 'L7',
          origin_cc: 'FR',
          origin_name: 'France',
          target_cc: 'DE',
          target_name: 'Federal Republic of Germany',
          value: 4,
          unit: '%',
          origin_lat: 46,
          origin_lon: 2,
          target_lat: 51,
          target_lon: 10.5,
        },
      ],
    });
    expect(countryDisplayName('DE', flowOnly, null)).toBe('Federal Republic of Germany');
    expect(countryDisplayName('DE', overview(), null)).toBe('DE');
  });

  it('produces an explicit no-data brief when nothing is loaded', () => {
    const brief = buildCountryBrief({
      cc: ' de ',
      overview: overview(),
      snapshot: snapshot(),
      generatedAt: GENERATED,
    });
    expect(brief.cc).toBe('DE');
    expect(brief.name).toBe('DE');
    expect(brief.notice).toBe(COUNTRY_BRIEF_NOTICE);
    expect(brief.has_telemetry).toBe(false);
    expect(brief.has_local_news).toBe(false);
    expect(brief.geo).toEqual([]);
    expect(brief.outages).toEqual([]);
    expect(brief.local_news).toEqual([]);

    const text = formatCountryBriefText(brief);
    expect(text).toContain('NEXUS COUNTRY BRIEF — DE (DE)');
    expect(text).toContain('Generated: 2026-12-21 12:45 UTC');
    expect(text).toContain('NO COUNTRY-LEVEL TELEMETRY FOR DE');
    expect(text).toContain('NO OUTAGE ANNOTATIONS FOR DE');
    expect(text).toContain('NO LOCAL HEADLINES FOR DE');
    expect(text).toContain(COUNTRY_BRIEF_NOTICE);
  });

  it('builds a brief from geo, outages and local headlines for the country only', () => {
    const local = [
      localItem(),
      localItem({
        id: 'local:DE:2',
        title: 'Script link item',
        url: 'javascript:alert(1)',
        domain: 'bad.example',
      }),
      localItem({
        id: 'local:DE:3',
        title: 'No link item',
        url: null,
        domain: null,
      }),
      localItem({
        id: 'local:US:1',
        title: 'US headline',
        country: 'United States',
        country_code: 'US',
      }),
    ];
    const ov = overview({
      geo: [geo(), geo({ layer: 'L3', direction: 'target', value: 4 }), geo({ cc: 'US', name: 'United States', value: 50 })],
      outages: [outage(), outage({ id: 'other', locations: ['US'] })],
    });
    const brief = buildCountryBrief({
      cc: 'de',
      overview: ov,
      snapshot: snapshot(local),
      generatedAt: GENERATED,
    });

    expect(brief.name).toBe('Germany');
    expect(brief.has_telemetry).toBe(true);
    expect(brief.has_local_news).toBe(true);
    expect(brief.geo).toEqual([
      { layer: 'L3', direction: 'origin', value: 12.5, unit: '%' },
      { layer: 'L3', direction: 'target', value: 4, unit: '%' },
    ]);
    expect(brief.outages).toHaveLength(1);
    expect(brief.outages[0]).toMatchObject({
      id: 'ioda-bgp-DE-1',
      event_type: 'IODA bgp',
      cause: 'warning',
      type: 'bgp',
      linked_url: 'https://ioda.inetintel.cc.gatech.edu/event/1',
    });
    expect(brief.local_news).toHaveLength(1);
    expect(brief.local_news[0]).toMatchObject({
      title: 'Berlin transit strike ends',
      source: 'Google News',
      domain: 'tagesspiegel.de',
      url: 'https://news.google.com/rss/articles/1',
      published_at: PUBLISHED,
      country: 'Germany',
    });

    const text = formatCountryBriefText(brief);
    expect(text).toContain('== COUNTRY TELEMETRY · AGGREGATE (DE) ==');
    expect(text).toContain('- L3 ORIGIN: 12.50% (%)');
    expect(text).toContain('- L3 TARGET: 4.00% (%)');
    expect(text).toContain('== OUTAGE ANNOTATIONS TOUCHING DE ==');
    expect(text).toContain('- IODA bgp · warning · bgp');
    expect(text).toContain('Reference: https://ioda.inetintel.cc.gatech.edu/event/1');
    expect(text).toContain('== LOCAL HEADLINES · GOOGLE NEWS (DE) ==');
    expect(text).toContain('1. Berlin transit strike ends');
    expect(text).toContain('Google News · tagesspiegel.de · 2026-12-21 10:30 UTC');
    expect(text).toContain('https://news.google.com/rss/articles/1');
    expect(text).not.toContain('Script link item');
    expect(text).not.toContain('No link item');
    expect(text).not.toContain('US headline');
  });

  it('uses explicit localNews input when provided and keeps non-http(s) outage links out', () => {
    const brief = buildCountryBrief({
      cc: 'DE',
      overview: overview({ outages: [outage({ linked_url: 'javascript:alert(1)' })] }),
      snapshot: snapshot([localItem()]),
      localNews: [
        localItem({ id: 'local:DE:9', title: 'Override headline', url: 'http://example.org/story' }),
      ],
      generatedAt: GENERATED,
    });
    expect(brief.local_news.map((item) => item.title)).toEqual(['Override headline']);
    expect(brief.outages[0].linked_url).toBeNull();
    expect(formatCountryBriefText(brief)).not.toContain('javascript:');
  });

  it('formats timestamps and download file names', () => {
    expect(formatBriefTimestamp(GENERATED)).toBe('2026-12-21 12:45 UTC');
    expect(formatBriefTimestamp(Number.NaN)).toBe('—');
    expect(briefFilename('de', GENERATED)).toBe('nexus-brief-DE-20261221.json');
    expect(briefFilename('', GENERATED)).toBe('nexus-brief-XX-20261221.json');
  });
});
