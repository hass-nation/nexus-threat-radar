import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FLIGHT_SNAPSHOT_URL,
  FLIGHT_STALE_AFTER_MS,
  altitudeBand,
  countFlights,
  flightFreshness,
  formatFlightAltitude,
  formatFlightSpeed,
  formatFlightTrack,
  formatFlightVerticalRate,
  loadFlightSnapshot,
  matchesFlightQuery,
  normalizeFlightSnapshot,
  searchFlights,
  visibleFlights,
  type FlightAircraft,
} from '../src/lib/flights';
import { getFlightMapGeometry, pickNearestFlight, projectFlightLonLat } from '../src/lib/flightMap';
import { MAP_HEIGHT, MAP_WIDTH } from '../src/lib/worldMap';

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;

function snapshotPayload(observedAt = NOW - MINUTE) {
  return {
    schema_version: 1,
    source: 'OpenSky Network',
    source_url: 'https://opensky-network.org/',
    notice: 'OpenSky Network global state vectors',
    observed_at: observedAt,
    fetched_at: observedAt + 5_000,
    countries: ['United States', 'Ireland'],
    aircraft: [
      ['a39be7', 'JBU1800', 0, -76.3, 36.8, 10200, 240.5, 90, 0, 0.5, '1200'],
      ['4ca123', '', 1, -6.2, 53.4, -1, -1, -1, 1, 0, ''],
      ['badhex', 'NO', 0, 0, 0, 1000, 100, 0, 0, 0, ''],
      ['abc999', 'NOPOS', 0, 500, 0, 1000, 100, 0, 0, 0, ''],
      ['abc124', 'TRACK', 0, 10, 20, 5000, 120, 370, 0, -4, '7700'],
    ],
  };
}

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('normalizeFlightSnapshot', () => {
  it('decodes valid rows, resolves countries and drops invalid rows', () => {
    const snapshot = normalizeFlightSnapshot(snapshotPayload());
    expect(snapshot).not.toBeNull();
    expect(snapshot!.source).toBe('OpenSky Network');
    expect(snapshot!.observed_at).toBe(NOW - MINUTE);
    expect(snapshot!.fetched_at).toBe(NOW - MINUTE + 5_000);
    expect(snapshot!.notice).toContain('OpenSky');
    expect(snapshot!.source_url).toBe('https://opensky-network.org/');
    expect(snapshot!.aircraft.map((item) => item.hex)).toEqual(['a39be7', '4ca123', 'abc124']);

    const first = snapshot!.aircraft[0];
    expect(first).toMatchObject({
      callsign: 'JBU1800',
      country: 'United States',
      alt_m: 10200,
      speed_ms: 240.5,
      track_deg: 90,
      on_ground: false,
      vertical_rate_ms: 0.5,
      squawk: '1200',
    });

    const ground = snapshot!.aircraft[1];
    expect(ground).toMatchObject({
      callsign: '',
      country: 'Ireland',
      alt_m: null,
      speed_ms: null,
      track_deg: null,
      on_ground: true,
      squawk: null,
    });

    const wrapped = snapshot!.aircraft[2];
    expect(wrapped.track_deg).toBe(10);
    expect(wrapped.vertical_rate_ms).toBe(-4);
    expect(wrapped.squawk).toBe('7700');
  });

  it('rejects snapshots with the wrong schema, missing observation time or no aircraft list', () => {
    expect(normalizeFlightSnapshot({ ...snapshotPayload(), schema_version: 2 })).toBeNull();
    expect(normalizeFlightSnapshot({ ...snapshotPayload(), observed_at: 0 })).toBeNull();
    expect(normalizeFlightSnapshot({ ...snapshotPayload(), observed_at: 'soon' })).toBeNull();
    expect(normalizeFlightSnapshot({ ...snapshotPayload(), aircraft: 'nope' })).toBeNull();
    expect(normalizeFlightSnapshot(null)).toBeNull();
    expect(normalizeFlightSnapshot({ ...snapshotPayload(), countries: undefined })!.aircraft[0].country).toBe('');
  });

  it('never decodes unknown altitude, speed or track sentinels as zero', () => {
    const snapshot = normalizeFlightSnapshot(snapshotPayload());
    const ground = snapshot!.aircraft[1];
    expect(ground.alt_m).toBeNull();
    expect(ground.speed_ms).toBeNull();
    expect(ground.track_deg).toBeNull();
  });
});

describe('flight freshness', () => {
  it('labels a recent snapshot LIVE and an old snapshot STALE', () => {
    const snapshot = normalizeFlightSnapshot(snapshotPayload(NOW - 2 * MINUTE))!;
    expect(flightFreshness(snapshot, NOW).state).toBe('live');
    expect(flightFreshness(snapshot, NOW).label).toContain('LIVE');
    const old = normalizeFlightSnapshot(snapshotPayload(NOW - FLIGHT_STALE_AFTER_MS - MINUTE))!;
    expect(flightFreshness(old, NOW).state).toBe('stale');
  });

  it('reports EMPTY for a snapshot with no aircraft', () => {
    const empty = normalizeFlightSnapshot({ ...snapshotPayload(), aircraft: [] })!;
    const fresh = flightFreshness(empty, NOW);
    expect(fresh.state).toBe('empty');
    expect(fresh.label).toBe('EMPTY');
  });
});

describe('loadFlightSnapshot', () => {
  it('loads the published snapshot from raw.githubusercontent.com with a cache buster', async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => response(200, snapshotPayload(NOW - 30_000)));
    vi.stubGlobal('fetch', fetchMock);
    const result = await loadFlightSnapshot(NOW);
    expect(result.status).toBe('ok');
    expect(result.source).toBe('opensky_flights');
    expect(result.source_name).toContain('OpenSky');
    expect(result.data?.aircraft).toHaveLength(3);
    expect(result.observed_at).toBe(NOW - 30_000);
    expect(result.freshness.state).toBe('live');
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url.startsWith(`${FLIGHT_SNAPSHOT_URL}?t=`)).toBe(true);
    expect(url).toContain(`t=${NOW}`);
  });

  it('reports a 404 as missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(404, {})));
    const result = await loadFlightSnapshot(NOW);
    expect(result.status).toBe('missing');
    expect(result.data).toBeNull();
    expect(result.error).toContain('not published');
    expect(result.freshness.state).toBe('unavailable');
  });

  it('reports HTTP, schema and network failures as error results', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(503, {})));
    const http = await loadFlightSnapshot(NOW);
    expect(http.status).toBe('error');
    expect(http.error).toContain('HTTP 503');
    expect(http.freshness.state).toBe('unavailable');

    vi.stubGlobal('fetch', vi.fn(async () => response(200, { schema_version: 99 })));
    const schema = await loadFlightSnapshot(NOW);
    expect(schema.status).toBe('error');
    expect(schema.error).toContain('schema_version');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    const network = await loadFlightSnapshot(NOW);
    expect(network.status).toBe('error');
    expect(network.error).toContain('fetch failed');
  });
});

describe('flight filters and search', () => {
  const aircraft = normalizeFlightSnapshot(snapshotPayload())!.aircraft;

  it('counts and filters airborne and ground aircraft', () => {
    expect(countFlights(aircraft)).toEqual({ all: 3, airborne: 2, ground: 1 });
    expect(visibleFlights(aircraft, 'all', '')).toHaveLength(3);
    expect(visibleFlights(aircraft, 'airborne', '').map((item) => item.hex)).toEqual(['a39be7', 'abc124']);
    expect(visibleFlights(aircraft, 'ground', '').map((item) => item.hex)).toEqual(['4ca123']);
  });

  it('matches callsign, hex, country and squawk text', () => {
    expect(matchesFlightQuery(aircraft[0], 'jbu')).toBe(true);
    expect(matchesFlightQuery(aircraft[0], 'a39b')).toBe(true);
    expect(matchesFlightQuery(aircraft[0], 'united')).toBe(true);
    expect(matchesFlightQuery(aircraft[2], '7700')).toBe(true);
    expect(matchesFlightQuery(aircraft[0], 'zzz')).toBe(false);
  });

  it('ranks callsign prefix matches before hex, country and squawk matches', () => {
    expect(searchFlights(aircraft, '').length).toBe(0);
    expect(searchFlights(aircraft, 'jbu')[0].hex).toBe('a39be7');
    expect(searchFlights(aircraft, 'ireland')[0].hex).toBe('4ca123');
    expect(searchFlights(aircraft, '7700')[0].hex).toBe('abc124');
    expect(searchFlights(aircraft, 'abc', 1)).toHaveLength(1);
  });

  it('combines the state filter with the search text', () => {
    expect(visibleFlights(aircraft, 'all', '')).toHaveLength(3);
    expect(visibleFlights(aircraft, 'airborne', 'united').map((item) => item.hex)).toEqual(['a39be7', 'abc124']);
    expect(visibleFlights(aircraft, 'ground', 'jbu')).toHaveLength(0);
    expect(visibleFlights(aircraft, 'all', '7700').map((item) => item.hex)).toEqual(['abc124']);
  });
});

describe('flight formatting', () => {
  it('formats altitude, speed, track and vertical rate with explicit unknown dashes', () => {
    expect(formatFlightAltitude(null)).toBe('—');
    expect(formatFlightAltitude(null, true)).toBe('ON GROUND');
    expect(formatFlightAltitude(1000)).toContain('3,281 ft');
    expect(formatFlightAltitude(1000)).toContain('1,000 m');
    expect(formatFlightSpeed(null)).toBe('—');
    expect(formatFlightSpeed(100)).toContain('194 kt');
    expect(formatFlightSpeed(100)).toContain('360 km/h');
    expect(formatFlightTrack(null)).toBe('—');
    expect(formatFlightTrack(90)).toBe('090°');
    expect(formatFlightVerticalRate(null)).toBe('—');
    expect(formatFlightVerticalRate(0)).toBe('LEVEL');
    expect(formatFlightVerticalRate(-5)).toBe('-984 ft/min');
    expect(formatFlightVerticalRate(5)).toBe('+984 ft/min');
  });

  it('assigns altitude bands', () => {
    expect(altitudeBand(10000, true)).toBe('ground');
    expect(altitudeBand(null, false)).toBe('low');
    expect(altitudeBand(2999, false)).toBe('low');
    expect(altitudeBand(3000, false)).toBe('mid');
    expect(altitudeBand(8999, false)).toBe('mid');
    expect(altitudeBand(9000, false)).toBe('high');
  });
});

describe('Mollweide flight map geometry', () => {
  it('projects the world into the shared 1000x500 box as an ellipse', () => {
    expect(projectFlightLonLat(0, 0)).toEqual([MAP_WIDTH / 2, MAP_HEIGHT / 2]);
    const east = projectFlightLonLat(180, 0);
    const west = projectFlightLonLat(-180, 0);
    expect(east[0]).toBeCloseTo(MAP_WIDTH, 5);
    expect(west[0]).toBeCloseTo(0, 5);
    expect(east[1]).toBeCloseTo(MAP_HEIGHT / 2, 5);
    const quarter = projectFlightLonLat(90, 0);
    expect(quarter[0]).toBeCloseTo(750, 5);
    const north = projectFlightLonLat(0, 90);
    const south = projectFlightLonLat(0, -90);
    expect(north[0]).toBeCloseTo(500, 5);
    expect(north[1]).toBeCloseTo(0, 5);
    expect(south[1]).toBeCloseTo(MAP_HEIGHT, 5);
    const mid = projectFlightLonLat(0, 30);
    expect(mid[1]).toBeGreaterThan(0);
    expect(mid[1]).toBeLessThan(MAP_HEIGHT / 2);
  });

  it('clamps out-of-range coordinates to the map box', () => {
    expect(projectFlightLonLat(999, 0)).toEqual(projectFlightLonLat(180, 0));
    expect(projectFlightLonLat(-999, 0)).toEqual(projectFlightLonLat(-180, 0));
    expect(projectFlightLonLat(0, 999)).toEqual(projectFlightLonLat(0, 90));
    expect(projectFlightLonLat(0, -999)).toEqual(projectFlightLonLat(0, -90));
    for (const [lon, lat] of [
      [-180, -90],
      [-73, 45],
      [12, 78],
      [139, -33],
      [180, 90],
    ] as const) {
      const [x, y] = projectFlightLonLat(lon, lat);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(MAP_WIDTH);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(MAP_HEIGHT);
    }
  });

  it('builds cached land outlines and a graticule with one equator', () => {
    const geometry = getFlightMapGeometry();
    expect(geometry.land.length).toBeGreaterThan(100);
    expect(geometry.graticule.length).toBeGreaterThan(10);
    expect(geometry.graticule.filter((line) => line.equator)).toHaveLength(1);
    for (const line of geometry.graticule) {
      expect(line.d.startsWith('M')).toBe(true);
    }
    expect(getFlightMapGeometry()).toBe(geometry);
  });

  it('picks the nearest aircraft within the click radius only', () => {
    const hits = [
      { hex: 'a', x: 10, y: 10 },
      { hex: 'b', x: 20, y: 10 },
      { hex: 'c', x: 100, y: 100 },
    ];
    expect(pickNearestFlight(hits, 12, 11, 12)).toBe(0);
    expect(pickNearestFlight(hits, 18, 10, 12)).toBe(1);
    expect(pickNearestFlight(hits, 60, 60, 12)).toBe(-1);
    expect(pickNearestFlight([], 0, 0, 12)).toBe(-1);
  });
});

describe('flight aircraft type', () => {
  it('keeps optional fields nullable', () => {
    const sample: FlightAircraft = {
      hex: 'abcdef',
      callsign: '',
      country: '',
      lon: 0,
      lat: 0,
      alt_m: null,
      speed_ms: null,
      track_deg: null,
      on_ground: true,
      vertical_rate_ms: null,
      squawk: null,
    };
    expect(altitudeBand(sample.alt_m, sample.on_ground)).toBe('ground');
  });
});
