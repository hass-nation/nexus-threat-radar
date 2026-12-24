import { describe, expect, it } from 'vitest';
import {
  assessFreshness,
  type ChokepointTransit,
  type EarthquakeEvent,
  type MarketOverview,
  type MarketSnapshot,
  type MarketSourceResult,
  type SnapshotLocalNewsItem,
  type SnapshotNewsItem,
  type VesselPosition,
} from '../src/lib/marketLive';
import {
  OPEN_METEO_SOURCE_URL,
  type CountryWeather,
  type DisasterAlert,
  type HazardOverview,
  type NaturalEvent,
  type SpaceWeather,
} from '../src/lib/environment';
import {
  SITUATION_SOURCES,
  buildCountrySituation,
  buildGlobalTimeline,
  filterSituation,
} from '../src/lib/situation';
import { emptyOverview, type BgpEvent, type Overview } from '../src/lib/types';
import { correlateSituation } from '../src/lib/correlation';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const HOUR = 3_600_000;

function ok<T>(data: T, observedAt = NOW): MarketSourceResult<T> {
  return {
    status: 'ok',
    data,
    error: null,
    source: 'test_source',
    source_name: 'Test source',
    source_url: 'https://example.test/source',
    fetched_at: NOW,
    observed_at: observedAt,
    freshness: assessFreshness(observedAt, NOW, 6 * HOUR),
  };
}

function failed<T>(error = 'boom'): MarketSourceResult<T> {
  return {
    status: 'error',
    data: null,
    error,
    source: 'test_source',
    source_name: 'Test source',
    source_url: 'https://example.test/source',
    fetched_at: null,
    observed_at: null,
    freshness: assessFreshness(null, NOW, 6 * HOUR),
  };
}

function missing<T>(): MarketSourceResult<T> {
  return {
    status: 'missing',
    data: null,
    error: null,
    source: 'test_source',
    source_name: 'Test source',
    source_url: 'https://example.test/source',
    fetched_at: NOW,
    observed_at: null,
    freshness: assessFreshness(null, NOW, 6 * HOUR),
  };
}

function quake(overrides: Partial<EarthquakeEvent> & { id: string }): EarthquakeEvent {
  return {
    magnitude: 5.2,
    place: 'Test quake',
    time: NOW - HOUR,
    lat: 52.52,
    lon: 13.405,
    depth_km: 10,
    tsunami: false,
    url: 'https://example.test/quake',
    ...overrides,
  };
}

function gdacs(overrides: Partial<DisasterAlert> & { id: string }): DisasterAlert {
  return {
    event_type: 'EQ',
    event_label: 'Earthquake',
    name: 'Test alert',
    alert_level: 'red',
    alert_score: 3.2,
    country: 'Germany',
    lat: 52.52,
    lon: 13.405,
    from_at: NOW - 2 * HOUR,
    to_at: null,
    modified_at: NOW - 2 * HOUR,
    report_url: 'https://example.test/gdacs',
    source: 'GDACS',
    ...overrides,
  };
}

function eonet(overrides: Partial<NaturalEvent> & { id: string }): NaturalEvent {
  return {
    title: 'Test natural event',
    category_id: 'wildfires',
    category_label: 'Wildfires',
    observed_at: NOW - 3 * HOUR,
    lat: 52.52,
    lon: 13.405,
    magnitude: 12.5,
    magnitude_unit: 'acres',
    event_url: 'https://example.test/eonet',
    source_name: 'TEST',
    source_url: 'https://example.test/eonet-source',
    ...overrides,
  };
}

function chokepoint(overrides: Partial<ChokepointTransit> & { portid: string }): ChokepointTransit {
  return {
    portname: 'Test Strait',
    date: '2026-12-22',
    observed_at: Date.UTC(2026, 11, 22),
    tanker_transits: 12,
    cargo_transits: 30,
    total_transits: 42,
    tanker_capacity: null,
    lat: 53.0,
    lon: 12.0,
    ...overrides,
  };
}

function vessel(overrides: Partial<VesselPosition> & { mmsi: string }): VesselPosition {
  return {
    name: `VESSEL ${overrides.mmsi}`,
    ship_type: 80,
    vessel_class: 'tanker',
    class_label: 'Tanker',
    type_label: 'Tanker',
    lat: 54.3,
    lon: 14.0,
    speed_kn: 11.2,
    course_deg: 90,
    heading_deg: 92,
    nav_status: 0,
    nav_status_label: 'Under way using engine',
    destination: 'DEHAM',
    imo: null,
    call_sign: null,
    draught_m: 8.5,
    observed_at: NOW - 11 * HOUR,
    ...overrides,
  };
}

function news(overrides: Partial<SnapshotNewsItem> & { id: string }): SnapshotNewsItem {
  return {
    source_id: 'bbc',
    source: 'BBC News',
    title: 'World headline',
    url: 'https://example.test/news',
    domain: 'example.test',
    published_at: NOW - 6 * HOUR,
    country: null,
    language: 'en',
    ...overrides,
  };
}

function localNews(
  overrides: Partial<SnapshotLocalNewsItem> & { id: string },
): SnapshotLocalNewsItem {
  return {
    source_id: 'local',
    source: 'Google News',
    title: 'Local headline',
    url: 'https://example.test/local-news',
    domain: 'example.test',
    published_at: NOW - 90 * 60_000,
    country: 'Germany',
    country_code: 'DE',
    language: 'en',
    ...overrides,
  };
}

function snapshotOf(
  newsItems: SnapshotNewsItem[] = [],
  localItems: SnapshotLocalNewsItem[] = [],
): MarketSnapshot {
  return {
    schema_version: 1,
    fetched_at: NOW - HOUR,
    checked_at: NOW - HOUR,
    notice: 'test snapshot',
    news: newsItems,
    local_news: localItems,
    quotes: [],
    sources: {},
  };
}

function weatherOf(overrides: Partial<CountryWeather> = {}): CountryWeather {
  return {
    weather: {
      temperature_c: 5.2,
      apparent_c: 2.1,
      humidity_pct: 81,
      precipitation_mm: 0.4,
      cloud_cover_pct: 90,
      wind_speed_kmh: 14.4,
      wind_gusts_kmh: 30.1,
      wind_direction_deg: 240,
      weather_code: 3,
      observed_at: NOW - 7 * HOUR,
    },
    air: {
      pm2_5: 8.6,
      pm10: 12.4,
      european_aqi: 34,
      observed_at: NOW - 7 * HOUR,
    },
    weather_error: null,
    air_error: null,
    warnings: [],
    ...overrides,
  };
}

function spaceOf(): SpaceWeather {
  return {
    kp: [{ at: NOW - 8 * HOUR, kp: 5.33, a_running: 20, station_count: 8 }],
    latest_kp: { at: NOW - 8 * HOUR, kp: 5.33, a_running: 20, station_count: 8 },
    dst: { value: -45, at: NOW - 8 * HOUR },
    solar_wind: {
      speed_km_s: 410,
      speed_at: NOW - 8 * HOUR,
      bt_nt: 12,
      bz_gsm_nt: -4,
      mag_at: NOW - 8 * HOUR,
    },
    flux: { sfu: 120, at: NOW - 8 * HOUR },
    alerts: [
      {
        product_id: 'WATA20',
        issued_at: NOW - 9 * HOUR,
        headline: 'WARNING: Geomagnetic Storm Category G1 Predicted',
        detail: 'WARNING: Geomagnetic Storm Category G1 Predicted',
      },
    ],
    warnings: [],
  };
}

interface FixtureOptions {
  usgs?: MarketSourceResult<EarthquakeEvent[]>;
  portwatch?: MarketSourceResult<ChokepointTransit[]>;
  vessels?: MarketSourceResult<VesselPosition[]>;
  snapshot?: MarketSourceResult<MarketSnapshot>;
  gdacs?: MarketSourceResult<DisasterAlert[]>;
  eonet?: MarketSourceResult<NaturalEvent[]>;
  space?: MarketSourceResult<SpaceWeather>;
  weather?: MarketSourceResult<CountryWeather>;
  overview?: Overview;
}

function fixture(options: FixtureOptions = {}) {
  const overview = options.overview ?? {
    ...emptyOverview(NOW),
    data_state: 'live' as const,
    outages: [
      {
        id: 'ioda-DE-1',
        event_type: 'outage',
        scope: 'country',
        description: 'IODA bgp outage signal in Germany (score 42)',
        locations: ['DE'],
        asns: [],
        start_date: new Date(NOW - 4 * HOUR).toISOString(),
        end_date: null,
        outage_cause: 'bgp',
        outage_type: 'ioda_outage_event',
        data_source: 'ioda',
        linked_url: null,
      },
    ],
    bgp_events: [
      {
        id: 'bgp-1',
        event_category: 'hijack',
        prefixes: ['203.0.113.0/24'],
        hijacker_asn: 64500,
        victim_asns: [64501],
        detected_ts: NOW - 5 * HOUR,
        confidence_score: 0.9,
      } satisfies BgpEvent,
    ],
  };
  const market: MarketOverview = {
    generated_at: NOW,
    notice: 'test market',
    portwatch: options.portwatch ?? ok([chokepoint({ portid: 'test' })]),
    vessels:
      options.vessels ??
      ok([
        vessel({ mmsi: '111' }),
        vessel({ mmsi: '222', name: 'CARGO TEST', vessel_class: 'cargo', class_label: 'Cargo', type_label: 'Cargo ship', ship_type: 70 }),
      ]),
    frankfurter: ok([]),
    coingecko: ok([]),
    usgs: options.usgs ?? ok([quake({ id: 'q1' })]),
    snapshot:
      options.snapshot ??
      ok(snapshotOf([news({ id: 'n1' })], [localNews({ id: 'l1' })])),
  };
  const hazards: HazardOverview = {
    generated_at: NOW,
    gdacs: options.gdacs ?? ok([gdacs({ id: 'g1' })]),
    eonet: options.eonet ?? ok([eonet({ id: 'e1' })]),
  };
  const space = options.space ?? ok(spaceOf());
  const weather = options.weather ?? ok(weatherOf(), NOW - 7 * HOUR);
  return { overview, market, hazards, space, weather };
}

describe('buildGlobalTimeline', () => {
  it('merges every source into one newest-first list with counts', () => {
    const f = fixture();
    const result = buildGlobalTimeline({
      ...f,
      countryWeather: f.weather,
      weatherCountry: 'DE',
    });

    expect(result.issues).toEqual([]);
    expect(result.limits).toEqual([]);
    for (const source of SITUATION_SOURCES) {
      expect(result.counts[source]).toBeGreaterThan(0);
    }
    // 1 quake + 1 GDACS + 1 EONET + 1 outage + 1 BGP + 1 news + 1 weather
    // + 1 Kp + 1 SWPC alert + 1 chokepoint + 1 AIS snapshot = 11.
    expect(result.events).toHaveLength(11);
    expect(result.counts.space).toBe(2);
    expect(result.counts.vessel).toBe(1);
    for (let i = 1; i < result.events.length; i += 1) {
      const previous = result.events[i - 1].time;
      const current = result.events[i].time;
      expect(previous).not.toBeNull();
      expect(current).not.toBeNull();
      expect(previous as number).toBeGreaterThanOrEqual(current as number);
    }
    const times = result.events.map((event) => event.time);
    expect(times).toEqual([...times].sort((a, b) => (b as number) - (a as number)));
  });

  it('keeps real source details for each merged row', () => {
    const f = fixture();
    const result = buildGlobalTimeline({
      ...f,
      countryWeather: f.weather,
      weatherCountry: 'DE',
    });
    const bySource = (source: string) => result.events.filter((event) => event.source === source);

    expect(bySource('quake')[0]).toMatchObject({
      badge: 'M5.2',
      title: 'Test quake',
      cc: 'DE',
      time: NOW - HOUR,
      url: 'https://example.test/quake',
    });
    expect(bySource('quake')[0].detail).toContain('10 km deep');
    expect(bySource('gdacs')[0]).toMatchObject({ badge: 'RED', tone: 'red', cc: 'DE' });
    expect(bySource('eonet')[0]).toMatchObject({ badge: 'EONET', tone: 'amber', cc: 'DE' });
    expect(bySource('eonet')[0].detail).toContain('Wildfires');
    expect(bySource('outage')[0]).toMatchObject({ badge: 'OUTAGE', cc: 'DE', scope: 'global' });
    expect(bySource('outage')[0].detail).toContain('SRC ioda');
    expect(bySource('bgp')[0]).toMatchObject({ badge: 'HIJACK', tone: 'red' });
    expect(bySource('bgp')[0].detail).toContain('PREFIX 203.0.113.0/24');
    expect(bySource('news')[0]).toMatchObject({ title: 'World headline', badge: 'NEWS' });
    expect(bySource('weather')[0]).toMatchObject({
      badge: 'WEATHER',
      cc: 'DE',
      title: '5.2 °C · Overcast',
      url: OPEN_METEO_SOURCE_URL,
      time: NOW - 7 * HOUR,
    });
    expect(bySource('weather')[0].detail).toContain('AQI 34');
    expect(bySource('weather')[0].detail).toContain('DE label point');
    expect(bySource('space').map((event) => event.badge).sort()).toEqual(['KP 5.33', 'WATA20']);
    expect(bySource('space').find((event) => event.badge === 'KP 5.33')!.tone).toBe('red');
    expect(bySource('chokepoint')[0]).toMatchObject({
      badge: 'PORTWATCH',
      tone: 'cyan',
      title: 'Test Strait · 12 tankers / 42 transits',
    });
    expect(bySource('vessel')).toHaveLength(1);
    expect(bySource('vessel')[0].title).toContain('2 vessels');
    expect(bySource('vessel')[0].detail).toContain('Tanker 1');
    expect(bySource('vessel')[0].detail).toContain('Cargo 1');
  });

  it('uses ISO start_time for live RIS BGP announcements', () => {
    const f = fixture({
      overview: {
        ...emptyOverview(NOW),
        bgp_events: [
          {
            id: 'ris-1',
            event_type: 'UPDATE',
            event_category: 'announcement',
            description: 'RIPE RIS Live announcement via rrc21 · peer AS64512',
            prefixes: ['198.51.100.0/24', '198.51.101.0/24'],
            start_time: '2026-12-23T11:00:00Z',
            source: 'ripe_ris_live',
          },
        ],
      },
    });
    const result = buildGlobalTimeline({ ...f, countryWeather: null, weatherCountry: null });
    const bgp = result.events.filter((event) => event.source === 'bgp');
    expect(bgp).toHaveLength(1);
    expect(bgp[0].time).toBe(Date.UTC(2026, 11, 23, 11, 0, 0));
    expect(bgp[0].badge).toBe('BGP');
    expect(bgp[0].title).toBe('198.51.100.0/24, 198.51.101.0/24');
    expect(bgp[0].detail).toContain('RIPE RIS Live announcement');
  });

  it('sorts undated rows to the end and never invents a time', () => {
    const f = fixture({
      snapshot: ok(snapshotOf([news({ id: 'undated', published_at: null, title: 'No clock headline' })])),
    });
    const result = buildGlobalTimeline({ ...f, countryWeather: null, weatherCountry: null });
    const last = result.events[result.events.length - 1];
    expect(last.title).toBe('No clock headline');
    expect(last.time).toBeNull();
  });

  it('omits selected-country weather when no country weather belongs to this view', () => {
    const f = fixture();
    const result = buildGlobalTimeline({ ...f, countryWeather: f.weather, weatherCountry: null });
    expect(result.counts.weather).toBe(0);
  });

  it('reports failed sources in issues without inventing rows', () => {
    const f = fixture({
      usgs: failed('USGS down'),
      gdacs: failed('GDACS down'),
      portwatch: failed('PortWatch down'),
    });
    const result = buildGlobalTimeline({ ...f, countryWeather: null, weatherCountry: null });
    expect(result.issues).toContain('USGS quakes');
    expect(result.issues).toContain('GDACS');
    expect(result.issues).toContain('IMF PortWatch');
    expect(result.counts.quake).toBe(0);
    expect(result.counts.gdacs).toBe(0);
    expect(result.counts.chokepoint).toBe(0);
  });
});

describe('buildCountrySituation', () => {
  it('merges country-linked rows with global context for Germany', () => {
    const f = fixture({
      usgs: ok([
        quake({ id: 'de-1', place: 'Germany quake' }),
        quake({ id: 'jp-1', place: 'Japan quake', lat: 35.68, lon: 139.69, time: NOW - 30 * 60_000 }),
      ]),
      gdacs: ok([
        gdacs({ id: 'de-alert', name: 'Germany alert' }),
        gdacs({ id: 'at-alert', name: 'Austria alert', country: 'Austria', lat: 47.5, lon: 13.5 }),
        gdacs({ id: 'jp-alert', name: 'Japan alert', country: 'Japan', lat: 35.68, lon: 139.69 }),
      ]),
      eonet: ok([
        eonet({ id: 'de-fire', title: 'Germany wildfire' }),
        eonet({ id: 'jp-storm', title: 'Japan storm', category_id: 'severeStorms', category_label: 'Severe Storms', lat: 35.68, lon: 139.69 }),
      ]),
      portwatch: ok([
        chokepoint({ portid: 'near', portname: 'Near Strait', lat: 54.0, lon: 12.0 }),
        chokepoint({ portid: 'far', portname: 'Far Strait', lat: 1.2, lon: 103.4, observed_at: Date.UTC(2026, 11, 21) }),
      ]),
      vessels: ok([
        vessel({ mmsi: 'near-1', lat: 54.3, lon: 14.0, observed_at: NOW - 20 * 60_000 }),
        vessel({ mmsi: 'far-1', lat: 35.0, lon: 139.0, observed_at: NOW - 15 * 60_000 }),
      ]),
      snapshot: ok(
        snapshotOf(
          [
            news({ id: 'de-world', title: 'Germany announces new plan', published_at: NOW - 25 * 60_000 }),
            news({ id: 'other-world', title: 'Unrelated world headline', published_at: NOW - 26 * 60_000 }),
          ],
          [localNews({ id: 'de-local', title: 'Local Germany headline' })],
        ),
      ),
    });
    const result = buildCountrySituation({
      country: 'DE',
      ...f,
      countryWeather: f.weather,
      weatherCountry: 'DE',
    });

    expect(result.issues).toEqual([]);
    const titles = result.events.map((event) => event.title);
    expect(titles).toContain('Germany quake');
    expect(titles).not.toContain('Japan quake');
    expect(titles).toContain('Germany alert');
    expect(titles).toContain('Austria alert');
    expect(titles).not.toContain('Japan alert');
    expect(titles).toContain('Germany wildfire');
    expect(titles).not.toContain('Japan storm');
    expect(titles).toContain('Near Strait · 12 tankers / 42 transits');
    expect(titles).not.toContain('Far Strait · 12 tankers / 42 transits');
    expect(titles).toContain('Germany announces new plan');
    expect(titles).not.toContain('Unrelated world headline');
    expect(titles).toContain('Local Germany headline');

    const vesselTitles = result.events.filter((event) => event.source === 'vessel').map((event) => event.title);
    expect(vesselTitles).toContain('VESSEL near-1');
    expect(vesselTitles).not.toContain('VESSEL far-1');

    const quakeRow = result.events.find((event) => event.title === 'Germany quake')!;
    expect(quakeRow.scope).toBe('nearby');
    expect(quakeRow.detail).toContain('km from label point');
    const austriaRow = result.events.find((event) => event.title === 'Austria alert')!;
    expect(austriaRow.scope).toBe('nearby');
    expect(austriaRow.detail).toContain('km from label point');

    // Global context rows are explicitly marked.
    expect(result.events.filter((event) => event.source === 'bgp').every((event) => event.scope === 'global')).toBe(true);
    expect(result.events.filter((event) => event.source === 'space').every((event) => event.scope === 'global')).toBe(true);
    expect(result.events.some((event) => event.cc === 'DE' && event.source === 'quake')).toBe(true);
    expect(result.events.some((event) => event.source === 'weather' && event.title === '5.2 °C · Overcast')).toBe(true);

    // Newest first overall.
    for (let i = 1; i < result.events.length; i += 1) {
      const previous = result.events[i - 1].time;
      const current = result.events[i].time;
      if (previous !== null && current !== null) expect(previous).toBeGreaterThanOrEqual(current);
      if (previous === null) expect(current).toBeNull();
    }
  });

  it('caps global BGP context to the newest six events', () => {
    const bgpEvents: BgpEvent[] = Array.from({ length: 9 }, (_, index) => ({
      id: `bgp-${index}`,
      event_category: 'leak',
      prefixes: [`203.0.113.${index}/32`],
      leak_asn: 64500 + index,
      detected_ts: NOW - (index + 1) * HOUR,
    }));
    const f = fixture({ overview: { ...emptyOverview(NOW), outages: [], bgp_events: bgpEvents } });
    const result = buildCountrySituation({ country: 'DE', ...f, countryWeather: null, weatherCountry: 'DE' });
    const bgp = result.events.filter((event) => event.source === 'bgp');
    expect(bgp).toHaveLength(6);
    expect(bgp.map((event) => event.title)).toEqual([
      'LEAK · bgp-0',
      'LEAK · bgp-1',
      'LEAK · bgp-2',
      'LEAK · bgp-3',
      'LEAK · bgp-4',
      'LEAK · bgp-5',
    ]);
  });

  it('matches multi-country GDACS lists and guards compound country names', () => {
    const alert = gdacs({
      id: 'drc-alert',
      name: 'DR Congo flood',
      country: 'Burundi, Democratic Republic of Congo, Kenya',
      lat: 35.68,
      lon: 139.69,
    });
    const southSudan = gdacs({
      id: 'ss-alert',
      name: 'South Sudan flood',
      country: 'South Sudan',
      lat: 35.68,
      lon: 139.69,
    });
    const papua = gdacs({
      id: 'pg-alert',
      name: 'Papua New Guinea quake',
      country: 'Papua New Guinea',
      lat: 40.0,
      lon: -74.0,
    });
    const f = fixture({ gdacs: ok([alert, southSudan, papua]), eonet: ok([]) });

    const cd = buildCountrySituation({ country: 'CD', ...f, countryWeather: null, weatherCountry: null });
    expect(cd.events.some((event) => event.title === 'DR Congo flood')).toBe(true);
    expect(cd.events.some((event) => event.title === 'Papua New Guinea quake')).toBe(false);

    const cg = buildCountrySituation({ country: 'CG', ...f, countryWeather: null, weatherCountry: null });
    expect(cg.events.some((event) => event.title === 'DR Congo flood')).toBe(false);

    const ss = buildCountrySituation({ country: 'SS', ...f, countryWeather: null, weatherCountry: null });
    expect(ss.events.some((event) => event.title === 'South Sudan flood')).toBe(true);

    const sd = buildCountrySituation({ country: 'SD', ...f, countryWeather: null, weatherCountry: null });
    expect(sd.events.some((event) => event.title === 'South Sudan flood')).toBe(false);

    const gn = buildCountrySituation({ country: 'GN', ...f, countryWeather: null, weatherCountry: null });
    expect(gn.events.some((event) => event.title === 'Papua New Guinea quake')).toBe(false);
  });

  it('includes EONET events whose title names the country even when far from the label point', () => {
    const f = fixture({
      eonet: ok([
        eonet({ id: 'title-match', title: 'Wildfire in Germany', lat: 35.68, lon: 139.69 }),
        eonet({ id: 'no-match', title: 'Wildfire elsewhere', lat: 35.68, lon: 139.69 }),
      ]),
      gdacs: ok([]),
    });
    const result = buildCountrySituation({ country: 'DE', ...f, countryWeather: null, weatherCountry: null });
    const titles = result.events.map((event) => event.title);
    expect(titles).toContain('Wildfire in Germany');
    expect(titles).not.toContain('Wildfire elsewhere');
    const row = result.events.find((event) => event.title === 'Wildfire in Germany')!;
    expect(row.scope).toBe('local');
    expect(row.detail).not.toContain('km from label point');
  });

  it('deduplicates local and world news with the same URL', () => {
    const shared = news({ id: 'same', title: 'Germany shared headline', url: 'https://example.test/same' });
    const f = fixture({
      snapshot: ok(
        snapshotOf(
          [shared],
          [localNews({ id: 'same-local', title: 'Germany shared headline', url: 'https://example.test/same' })],
        ),
      ),
    });
    const result = buildCountrySituation({ country: 'DE', ...f, countryWeather: null, weatherCountry: null });
    const newsRows = result.events.filter((event) => event.source === 'news');
    expect(newsRows).toHaveLength(1);
  });

  it('skips weather that belongs to another country and reports feed errors', () => {
    const f = fixture({
      usgs: failed('USGS down'),
      vessels: failed('AIS down'),
      weather: ok(weatherOf()),
    });
    const result = buildCountrySituation({
      country: 'FR',
      ...f,
      weatherCountry: 'DE',
    });
    expect(result.counts.weather).toBe(0);
    expect(result.counts.quake).toBe(0);
    expect(result.counts.vessel).toBe(0);
    expect(result.issues).toContain('USGS quakes');
    expect(result.issues).toContain('Digitraffic AIS');
  });

  it('does not match DR Congo titles as the Republic of the Congo', () => {
    const f = fixture({
      snapshot: ok(
        snapshotOf([
          news({
            id: 'drc-1',
            title: 'Democratic Republic of the Congo faces floods',
            url: 'https://example.test/drc-1',
          }),
          news({
            id: 'drc-2',
            title: 'Congo, Dem. Rep. health update',
            url: 'https://example.test/drc-2',
          }),
          news({
            id: 'cg-1',
            title: 'Republic of the Congo opens port',
            url: 'https://example.test/cg-1',
          }),
        ]),
      ),
      eonet: ok([]),
      gdacs: ok([]),
    });
    const cd = buildCountrySituation({ country: 'CD', ...f, countryWeather: null, weatherCountry: null });
    const cg = buildCountrySituation({ country: 'CG', ...f, countryWeather: null, weatherCountry: null });
    const cdTitles = cd.events.map((event) => event.title);
    const cgTitles = cg.events.map((event) => event.title);
    expect(cdTitles).toContain('Democratic Republic of the Congo faces floods');
    expect(cdTitles).toContain('Congo, Dem. Rep. health update');
    expect(cdTitles).not.toContain('Republic of the Congo opens port');
    expect(cgTitles).toContain('Republic of the Congo opens port');
    expect(cgTitles).not.toContain('Democratic Republic of the Congo faces floods');
    expect(cgTitles).not.toContain('Congo, Dem. Rep. health update');
  });

  it('reports missing feeds as issues without rows', () => {
    const f = fixture({
      snapshot: missing<MarketSnapshot>(),
      usgs: missing<EarthquakeEvent[]>(),
    });
    const global = buildGlobalTimeline({ ...f, countryWeather: f.weather, weatherCountry: 'DE' });
    expect(global.issues).toContain('News snapshot');
    expect(global.issues).toContain('USGS quakes');
    expect(global.counts.news).toBe(0);
    expect(global.counts.quake).toBe(0);
    const country = buildCountrySituation({ country: 'DE', ...f, countryWeather: null, weatherCountry: null });
    expect(country.issues).toEqual(expect.arrayContaining(['News snapshot', 'USGS quakes']));
  });

  it('discloses per-source caps with shown and available counts', () => {
    const quakes = Array.from({ length: 14 }, (_, i) =>
      quake({ id: `q-${i}`, lat: 52.52 + i * 0.05, lon: 13.405 }),
    );
    const chokepoints = Array.from({ length: 7 }, (_, i) =>
      chokepoint({ portid: `p-${i}`, portname: `Strait ${i}`, lat: 53 + i * 0.1, lon: 12 }),
    );
    const vessels = Array.from({ length: 10 }, (_, i) =>
      vessel({ mmsi: `${1000 + i}`, lat: 54.3 + i * 0.1, lon: 14 }),
    );
    const space = spaceOf();
    space.alerts = Array.from({ length: 7 }, (_, i) => ({
      product_id: `WAT${i}`,
      issued_at: NOW - (9 + i) * HOUR,
      headline: `WATCH: test alert ${i}`,
      detail: `test alert ${i}`,
    }));
    const mentions = Array.from({ length: 12 }, (_, i) =>
      news({ id: `m-${i}`, title: `Germany update ${i}`, url: `https://example.test/m-${i}` }),
    );
    const bgpEvents: BgpEvent[] = Array.from({ length: 9 }, (_, i) => ({
      id: `bgp-${i}`,
      event_category: 'hijack',
      prefixes: ['203.0.113.0/24'],
      hijacker_asn: 64500,
      victim_asns: [64501],
      detected_ts: NOW - (i + 1) * HOUR,
      confidence_score: 0.9,
    }));
    const f = fixture({
      usgs: ok(quakes),
      portwatch: ok(chokepoints),
      vessels: ok(vessels),
      space: ok(space),
      snapshot: ok(snapshotOf(mentions)),
      overview: { ...emptyOverview(NOW), data_state: 'live', outages: [], bgp_events: bgpEvents },
    });
    const result = buildCountrySituation({ country: 'DE', ...f, countryWeather: null, weatherCountry: null });
    expect(result.counts.quake).toBe(12);
    expect(result.counts.chokepoint).toBe(5);
    expect(result.counts.vessel).toBe(8);
    expect(result.counts.bgp).toBe(6);
    expect(result.counts.space).toBe(6);
    expect(result.counts.news).toBe(10);
    expect(result.limits).toEqual(
      expect.arrayContaining([
        { label: 'QUAKES', shown: 12, available: 14 },
        { label: 'CHOKEPOINTS', shown: 5, available: 7 },
        { label: 'VESSELS', shown: 8, available: 10 },
        { label: 'BGP EVENTS', shown: 6, available: 9 },
        { label: 'SWPC ALERTS', shown: 5, available: 7 },
        { label: 'WORLD NEWS MENTIONS', shown: 10, available: 12 },
      ]),
    );
  });

  it('returns an empty result without a valid country code', () => {
    const f = fixture();
    expect(buildCountrySituation({ country: null, ...f })).toEqual({
      events: [],
      counts: Object.fromEntries(SITUATION_SOURCES.map((source) => [source, 0])),
      limits: [],
      issues: [],
    });
    expect(buildCountrySituation({ country: 'X', ...f }).events).toEqual([]);
  });

  it('filters by source and returns a copy', () => {
    const f = fixture();
    const result = buildCountrySituation({
      country: 'DE',
      ...f,
      countryWeather: f.weather,
      weatherCountry: 'DE',
    });
    const vessels = filterSituation(result.events, 'vessel');
    expect(vessels.length).toBeGreaterThan(0);
    expect(vessels.every((event) => event.source === 'vessel')).toBe(true);
    const all = filterSituation(result.events, 'all');
    expect(all).toEqual(result.events);
    all.pop();
    expect(all.length).toBe(result.events.length - 1);
  });
});

describe('country association integration', () => {
  it('only associates headlines mentioning a candidate country, not its edition alone', () => {
    const f = fixture({ snapshot: ok(snapshotOf(
      [news({ id: 'mention', title: 'Germany infrastructure update' })],
      [localNews({ id: 'edition', title: 'London stock market rises' })],
    )) });
    const country = buildCountrySituation({ country: 'DE', ...f });
    const global = buildGlobalTimeline(f);
    for (const result of [country, global]) {
      const news = result.events.find(event => event.id === 'news:mention');
      expect(news?.associations).toEqual([{ cc: 'DE', basis: 'headline-mention' }]);
      const group = correlateSituation(result.events, NOW).groups.find(group => group.country === 'DE');
      expect(group?.sources).toContain('news');
      expect(group?.sources).toContain('outage');
    }
    expect(country.events.find(event => event.id === 'local-news:edition')?.associations).toBeUndefined();
  });

  it('does not assign a nearby foreign map point to the selected country', () => {
    const f = fixture({ usgs: ok([quake({ id: 'foreign', lat: 48.8566, lon: 2.3522 })]) });
    const result = buildCountrySituation({ country: 'DE', ...f });
    const foreign = result.events.find(event => event.id === 'quake:foreign');
    if (foreign) expect(foreign.associations).toEqual([{ cc: 'FR', basis: 'map-point' }]);
    expect(correlateSituation(result.events, NOW, 24, 'DE').groups.flatMap(g => g.evidence).some(e => e.event.id === 'quake:foreign')).toBe(false);
  });
});
