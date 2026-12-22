import { describe, expect, it } from 'vitest';
import {
  NEARBY_CHOKEPOINT_RADIUS_KM,
  NEARBY_QUAKE_RADIUS_KM,
  buildCountryBrief,
  formatCountryBriefHtml,
  formatCountryBriefText,
  haversineKm,
  nearbyChokepoints,
  nearbyQuakes,
} from '../src/lib/countryBrief';
import type { ChokepointTransit, EarthquakeEvent } from '../src/lib/marketLive';
import type { Overview } from '../src/lib/types';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const BERLIN = { lat: 52.52, lon: 13.405 };

function quake(overrides: Partial<EarthquakeEvent> = {}): EarthquakeEvent {
  return {
    id: 'q1',
    magnitude: 5.1,
    place: '50 km south of Berlin',
    time: NOW - 3_600_000,
    lat: 52.0,
    lon: 13.4,
    depth_km: 10,
    tsunami: false,
    url: 'https://earthquake.usgs.gov/earthquakes/eventpage/q1',
    ...overrides,
  };
}

function choke(overrides: Partial<ChokepointTransit> = {}): ChokepointTransit {
  return {
    portid: 'chokepoint2',
    portname: 'Turkish Straits',
    date: '2026-12-20',
    observed_at: NOW - 86_400_000,
    tanker_transits: 40,
    cargo_transits: 12,
    total_transits: 52,
    tanker_capacity: null,
    lat: 41.1,
    lon: 29.05,
    ...overrides,
  };
}

const EMPTY_OVERVIEW: Overview = {
  generated_at: NOW,
  data_state: 'live',
  feed: {
    last_fetched_at: NOW,
    latest_observation_at: NOW,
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
};

describe('haversineKm', () => {
  it('is zero for the same point and ~111 km per degree of latitude', () => {
    expect(haversineKm(52.52, 13.405, 52.52, 13.405)).toBe(0);
    expect(haversineKm(0, 0, 1, 0)).toBeCloseTo(111.19, 1);
    expect(haversineKm(52.52, 13.405, 48.85, 2.35)).toBeGreaterThan(800);
  });
});

describe('nearbyQuakes', () => {
  it('keeps events inside the radius, sorted by distance, and caps the list', () => {
    const far = quake({ id: 'far', lat: 10, lon: 10 });
    const near = quake({ id: 'near', lat: 52.5, lon: 13.4 });
    const mid = quake({ id: 'mid', lat: 51.0, lon: 13.4 });
    const rows = nearbyQuakes(BERLIN, [far, mid, near], NEARBY_QUAKE_RADIUS_KM, 5);
    expect(rows.map((row) => row.id)).toEqual(['near', 'mid']);
    expect(rows[0].distance_km).toBeLessThan(rows[1].distance_km);
    expect(rows.every((row) => row.distance_km <= NEARBY_QUAKE_RADIUS_KM)).toBe(true);
  });

  it('returns an empty list without a valid centre or list', () => {
    expect(nearbyQuakes(null, [quake()])).toEqual([]);
    expect(nearbyQuakes({ lat: 999, lon: 0 }, [quake()])).toEqual([]);
    expect(nearbyQuakes(BERLIN, null)).toEqual([]);
  });

  it('keeps only http(s) URLs and handles missing depth', () => {
    const rows = nearbyQuakes(BERLIN, [
      quake({ url: 'javascript:alert(1)' }),
      quake({ id: 'q2', depth_km: null, tsunami: true }),
    ]);
    expect(rows[0].url).toBeNull();
    expect(rows[1].depth_km).toBeNull();
    expect(rows[1].tsunami).toBe(true);
  });
});

describe('nearbyChokepoints', () => {
  it('keeps rows with coordinates inside the radius sorted by distance', () => {
    const hamburg = choke({ portid: 'near', portname: 'Nordsee route', lat: 54, lon: 8 });
    const hormuz = choke();
    const noCoord = choke({ portid: 'none', lat: null, lon: null });
    const rows = nearbyChokepoints(BERLIN, [hormuz, noCoord, hamburg], NEARBY_CHOKEPOINT_RADIUS_KM, 3);
    expect(rows.map((row) => row.portid)).toEqual(['near', 'chokepoint2']);
    expect(rows[0].distance_km).toBeLessThan(rows[1].distance_km);
    expect(rows[1].distance_km).toBeLessThanOrEqual(NEARBY_CHOKEPOINT_RADIUS_KM);
  });

  it('returns an empty list without a centre', () => {
    expect(nearbyChokepoints(null, [choke()])).toEqual([]);
  });
});

describe('country brief with nearby sections', () => {
  it('adds centre, quakes and chokepoints to the JSON and text', () => {
    const brief = buildCountryBrief({
      cc: 'DE',
      overview: EMPTY_OVERVIEW,
      snapshot: null,
      quakes: [quake()],
      chokepoints: [choke()],
      center: BERLIN,
      generatedAt: NOW,
    });
    expect(brief.center).toEqual(BERLIN);
    expect(brief.quakes).toHaveLength(1);
    expect(brief.chokepoints).toHaveLength(1);
    expect(brief.chokepoints[0]).toMatchObject({ portid: 'chokepoint2', portname: 'Turkish Straits', tanker_transits: 40 });
    const text = formatCountryBriefText(brief);
    expect(text).toContain(`== NEARBY EARTHQUAKES · USGS M≥4.5 (WITHIN ${NEARBY_QUAKE_RADIUS_KM} KM OF LABEL POINT) ==`);
    expect(text).toContain('- M5.1 · 58 km from label point · 10 km deep');
    expect(text).toContain('https://earthquake.usgs.gov/earthquakes/eventpage/q1');
    expect(text).toContain(`== NEAREST CHOKEPOINTS · IMF PORTWATCH (WITHIN ${NEARBY_CHOKEPOINT_RADIUS_KM} KM OF LABEL POINT) ==`);
    expect(text).toContain('- Turkish Straits · ');
    expect(text).toContain('40 tankers / 52 total transits · 2026-12-20');
  });

  it('keeps nearby sections explicitly empty without a centre or rows', () => {
    const noCenter = buildCountryBrief({
      cc: 'DE',
      overview: EMPTY_OVERVIEW,
      snapshot: null,
      quakes: [quake()],
      chokepoints: [choke()],
      center: null,
      generatedAt: NOW,
    });
    expect(noCenter.center).toBeNull();
    expect(noCenter.quakes).toEqual([]);
    expect(noCenter.chokepoints).toEqual([]);
    const text = formatCountryBriefText(noCenter);
    expect(text).toContain('NO COUNTRY LABEL POINT FOR DE — NEARBY DISTANCE NOT COMPUTED');

    const empty = buildCountryBrief({
      cc: 'DE',
      overview: EMPTY_OVERVIEW,
      snapshot: null,
      quakes: [],
      chokepoints: [],
      center: BERLIN,
      generatedAt: NOW,
    });
    const emptyText = formatCountryBriefText(empty);
    expect(emptyText).toContain('NO M≥4.5 EARTHQUAKES WITHIN 1000 KM OF THE LABEL POINT IN THE CURRENT USGS FEED');
    expect(emptyText).toContain('NO CHOKEPOINT WITH A REFERENCE POINT WITHIN 2500 KM OF THE LABEL POINT');
  });

  it('renders a printable HTML dossier with escaped text and http(s) links only', () => {
    const brief = buildCountryBrief({
      cc: 'DE',
      overview: EMPTY_OVERVIEW,
      snapshot: {
        schema_version: 1,
        fetched_at: NOW,
        checked_at: NOW,
        notice: '',
        news: [],
        local_news: [
          {
            id: 'local:DE:1',
            source_id: 'local',
            source: 'Google News',
            title: '<script>alert(1)</script> Berlin & Berlin',
            url: 'https://example.org/de-1',
            domain: 'example.org',
            published_at: NOW - 60_000,
            country: 'Germany',
            country_code: 'DE',
            language: 'de',
          },
        ],
        quotes: [],
        sources: {},
      },
      quakes: [quake({ place: '<b>Bad</b> place', url: 'javascript:alert(2)' })],
      chokepoints: [choke({ portname: 'Port <script>' })],
      center: BERLIN,
      generatedAt: NOW,
    });
    const html = formatCountryBriefHtml(brief);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('NEXUS COUNTRY BRIEF — Germany (DE)');
    expect(html).toContain('Generated 2026-12-21 12:00 UTC');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<script>alert(2)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Berlin &amp; Berlin');
    expect(html).toContain('&lt;b&gt;Bad&lt;/b&gt; place');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="https://example.org/de-1"');
    // The quake URL in this fixture is javascript:, so no USGS event link is rendered.
    expect(html).not.toContain('earthquake.usgs.gov');
    expect(html).toContain('NO COUNTRY-LEVEL TELEMETRY FOR DE');
    expect(html).toContain('NO OUTAGE ANNOTATIONS FOR DE');
    expect(html).toContain('@media print');
  });
});
