import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MARKET_CACHE_MS,
  MARKET_SNAPSHOT_PROVENANCE_URL,
  MARKET_STALE_AFTER_MS,
  MAX_SNAPSHOT_NEWS,
  MAX_SNAPSHOT_QUOTES,
  QUOTE_STALE_AFTER_MS,
  SNAPSHOT_SOURCE_ORDER,
  SNAPSHOT_SOURCE_STALE_AFTER_MS,
  assessFreshness,
  clearMarketCache,
  fetchAisVessels,
  fetchCoinGeckoQuotes,
  fetchFrankfurterRates,
  fetchMarketOverview,
  fetchMarketOverviewUncached,
  fetchPortWatchChokepoints,
  fetchUsgsEarthquakes,
  loadMarketSnapshot,
  localNewsForCountry,
  mapCoinGeckoQuotes,
  mapDigitrafficVessels,
  mapFrankfurterRates,
  mapPortWatchChokepointCoords,
  mapPortWatchChokepoints,
  mapUsgsEarthquakes,
  mapUsgsGeneratedAt,
  normalizeMarketSnapshot,
  quoteFreshness,
  snapshotLocalCountries,
  snapshotLocalNewsCounts,
  snapshotSourceHealth,
  snapshotSourceHealthList,
  navStatusLabel,
  tankerTypeLabel,
  vesselClass,
  vesselTypeLabel,
  type SnapshotQuote,
} from '../src/lib/marketLive';

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 86_400_000;

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function stubRoutes(routes: Record<string, Response | (() => Response)>) {
  const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
    const url = String(input);
    for (const [needle, value] of Object.entries(routes)) {
      if (url.includes(needle)) {
        return typeof value === 'function' ? value() : value;
      }
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  clearMarketCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('freshness labels', () => {
  it('labels fresh data LIVE with its age', () => {
    const f = assessFreshness(NOW - 42_000, NOW, 5 * 60_000);
    expect(f.state).toBe('live');
    expect(f.age_ms).toBe(42_000);
    expect(f.label).toBe('LIVE · T-42s');
  });

  it('labels old data STALE once it passes the limit', () => {
    const f = assessFreshness(NOW - 3 * HOUR, NOW, 2 * HOUR);
    expect(f.state).toBe('stale');
    expect(f.age_ms).toBe(3 * HOUR);
    expect(f.label).toBe('STALE · T-3h 00m');
  });

  it('never labels a missing or invalid observation time as live', () => {
    for (const bad of [null, undefined, 0, -1, Number.NaN]) {
      const f = assessFreshness(bad, NOW, HOUR);
      expect(f.state).toBe('unavailable');
      expect(f.age_ms).toBeNull();
      expect(f.label).toBe('UNAVAILABLE');
    }
  });

  it('clamps small clock skew to zero age', () => {
    const f = assessFreshness(NOW + 5_000, NOW, HOUR);
    expect(f.age_ms).toBe(0);
    expect(f.state).toBe('live');
  });
});

function portwatchPayload() {
  return {
    features: [
      {
        attributes: {
          portid: 'chokepoint1',
          portname: 'Suez Canal',
          date: '2026-12-13',
          n_tanker: 11,
          n_cargo: 26,
          n_total: 37,
          capacity_tanker: 566528,
        },
      },
      {
        attributes: {
          portid: 'chokepoint6',
          portname: 'Strait of Hormuz',
          date: '2026-12-13',
          n_tanker: 0,
          n_cargo: 1,
          n_total: 1,
          capacity_tanker: 0,
        },
      },
      {
        attributes: {
          portid: 'chokepoint2',
          portname: 'Panama Canal',
          date: '2026-12-12',
          n_tanker: 4,
          n_cargo: 5,
          n_total: 9,
        },
      },
      {
        attributes: {
          portid: 'chokepoint2',
          portname: 'Panama Canal',
          date: '2026-12-13',
          n_tanker: 6,
          n_cargo: 8,
          n_total: 14,
          capacity_tanker: 100000,
        },
      },
      { attributes: { portid: 'bad-date', portname: 'Bad', date: 'not-a-date', n_tanker: 1, n_total: 1 } },
      { attributes: { portid: 'bad-nums', portname: 'Bad', date: '2026-12-13' } },
      { attributes: { date: '2026-12-13', n_tanker: 3, n_total: 3 } },
    ],
  };
}

describe('PortWatch chokepoint mapping', () => {
  it('keeps the newest row per chokepoint, keeps real zeros, and sorts by tanker transits', () => {
    const rows = mapPortWatchChokepoints(portwatchPayload());
    expect(rows.map((r) => r.portid)).toEqual(['chokepoint1', 'chokepoint2', 'chokepoint6']);
    const suez = rows[0];
    expect(suez).toMatchObject({
      portname: 'Suez Canal',
      date: '2026-12-13',
      observed_at: Date.UTC(2026, 11, 13),
      tanker_transits: 11,
      cargo_transits: 26,
      total_transits: 37,
      tanker_capacity: 566528,
    });
    // Panama: the newer 2026-12-13 row wins over the 2026-12-12 row.
    expect(rows[1].tanker_transits).toBe(6);
    expect(rows[1].tanker_capacity).toBe(100000);
    // Hormuz: zero tankers is a real reported value and must be kept.
    expect(rows[2]).toMatchObject({
      portid: 'chokepoint6',
      tanker_transits: 0,
      total_transits: 1,
      tanker_capacity: 0,
    });
    expect(mapPortWatchChokepoints({ features: 'nope' })).toEqual([]);
  });

  it('joins reference coordinates from the PortWatch chokepoints layer', () => {
    const coords = mapPortWatchChokepointCoords({
      features: [
        { attributes: { portid: 'chokepoint1', lat: 30.59, lon: 32.44 } },
        { attributes: { portid: 'chokepoint2', lat: 999, lon: 0 } },
        { attributes: { portid: 'chokepoint6', lat: 'nope', lon: 56.86 } },
      ],
    });
    expect([...coords.keys()]).toEqual(['chokepoint1']);
    const rows = mapPortWatchChokepoints(portwatchPayload(), coords);
    expect(rows[0]).toMatchObject({ portid: 'chokepoint1', lat: 30.59, lon: 32.44 });
    expect(rows[1]).toMatchObject({ portid: 'chokepoint2', lat: null, lon: null });
  });

  it('keeps transits when the chokepoint coordinate layer fails', async () => {
    stubRoutes({
      PortWatch_chokepoints_database: response(200, {
        features: [{ attributes: { portid: 'chokepoint1', lat: 30.59, lon: 32.44 } }],
      }),
      'services9.arcgis.com': response(200, portwatchPayload()),
    });
    const withCoords = await fetchPortWatchChokepoints(NOW);
    expect(withCoords.data?.[0]).toMatchObject({ portid: 'chokepoint1', lat: 30.59, lon: 32.44 });

    stubRoutes({
      PortWatch_chokepoints_database: () => response(503, {}),
      'services9.arcgis.com': response(200, portwatchPayload()),
    });
    const noCoords = await fetchPortWatchChokepoints(NOW);
    expect(noCoords.status).toBe('ok');
    expect(noCoords.data?.[0]).toMatchObject({ portid: 'chokepoint1', lat: null, lon: null });
  });

  it('fetches PortWatch directly and labels the result with its observation date', async () => {
    stubRoutes({ 'services9.arcgis.com': response(200, portwatchPayload()) });
    const result = await fetchPortWatchChokepoints(NOW);
    expect(result.status).toBe('ok');
    expect(result.source).toBe('portwatch');
    expect(result.fetched_at).toBe(NOW);
    expect(result.observed_at).toBe(Date.UTC(2026, 11, 13));
    expect(result.data).toHaveLength(3);
    // Latest PortWatch date (2026-12-13) is 6.5 days before NOW: within the weekly-update limit.
    expect(result.freshness.state).toBe('live');
    expect(result.freshness.label).toBe('LIVE · T-6d 12h');
  });

  it('returns an honest error result on HTTP failure and ArcGIS error payloads', async () => {
    stubRoutes({ 'services9.arcgis.com': () => response(503, {}) });
    const failed = await fetchPortWatchChokepoints(NOW);
    expect(failed.status).toBe('error');
    expect(failed.data).toBeNull();
    expect(failed.error).toContain('HTTP 503');
    expect(failed.freshness.state).toBe('unavailable');
    expect(failed.freshness.label).toBe('UNAVAILABLE');

    stubRoutes({
      'services9.arcgis.com': response(200, { error: { code: 400, message: 'Invalid query' } }),
    });
    const apiError = await fetchPortWatchChokepoints(NOW);
    expect(apiError.status).toBe('error');
    expect(apiError.error).toContain('Invalid query');
  });

  it('marks an empty PortWatch response as EMPTY, not live', async () => {
    stubRoutes({ 'services9.arcgis.com': response(200, { features: [] }) });
    const result = await fetchPortWatchChokepoints(NOW);
    expect(result.status).toBe('ok');
    expect(result.data).toEqual([]);
    expect(result.freshness.state).toBe('empty');
    expect(result.freshness.label).toBe('EMPTY');
  });
});

describe('Frankfurter FX mapping', () => {
  it('maps positive rates and drops invalid entries', () => {
    const rows = mapFrankfurterRates({
      amount: 1.0,
      base: 'usd',
      date: '2026-12-18',
      rates: { USD: 1, EUR: 0.85, JPY: 150.2, BAD: 'x', ZERO: 0 },
    });
    expect(rows.map((r) => r.code)).toEqual(['EUR', 'JPY', 'USD']);
    expect(rows[0]).toMatchObject({
      base: 'USD',
      code: 'EUR',
      rate: 0.85,
      date: '2026-12-18',
      observed_at: Date.UTC(2026, 11, 18),
    });
    // Unsupported base or bad date never becomes a live rate.
    expect(mapFrankfurterRates({ base: 'US', date: '2026-12-18', rates: { EUR: 1 } })).toEqual([]);
    expect(
      mapFrankfurterRates({ base: 'USD', date: 'bad', rates: { EUR: 1 } })[0].observed_at,
    ).toBeNull();
  });

  it('fetches Frankfurter directly with the USD base and expected symbols', async () => {
    const fetchMock = stubRoutes({
      'api.frankfurter.dev': response(200, {
        amount: 1.0,
        base: 'USD',
        date: '2026-12-18',
        rates: { EUR: 0.85, GBP: 0.75, JPY: 150.2 },
      }),
    });
    const result = await fetchFrankfurterRates(NOW);
    expect(result.status).toBe('ok');
    expect(result.data).toHaveLength(3);
    expect(result.freshness.state).toBe('live');
    expect(result.freshness.label).toBe('LIVE · T-1d 12h');
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain('base=USD');
    expect(calledUrl).toContain('symbols=EUR,GBP,JPY');
  });

  it('marks old FX dates stale', async () => {
    stubRoutes({
      'api.frankfurter.dev': response(200, {
        base: 'USD',
        date: '2026-12-01',
        rates: { EUR: 0.85 },
      }),
    });
    const result = await fetchFrankfurterRates(NOW);
    expect(result.freshness.state).toBe('stale');
    expect(result.freshness.stale_after_ms).toBe(MARKET_STALE_AFTER_MS.frankfurter);
  });
});

describe('CoinGecko mapping', () => {
  it('maps known coins, keeps null 24h change, and ignores unknown ids', () => {
    const rows = mapCoinGeckoQuotes(
      {
        bitcoin: { usd: 47164, usd_24h_change: 3.7668 },
        ethereum: { usd: 1562.66 },
        dogecoin: { usd: 0.12 },
        broken: { usd: 'nope' },
      },
      NOW,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'bitcoin',
      symbol: 'BTC',
      name: 'Bitcoin',
      usd: 47164,
      change_24h_pct: 3.7668,
      observed_at: NOW,
    });
    expect(rows[1].change_24h_pct).toBeNull();
  });

  it('fetches quotes directly and reports HTTP errors without throwing', async () => {
    stubRoutes({
      'api.coingecko.com': response(200, {
        bitcoin: { usd: 47164, usd_24h_change: 3.77 },
        ethereum: { usd: 1562.66, usd_24h_change: 4.75 },
      }),
    });
    const ok = await fetchCoinGeckoQuotes(NOW);
    expect(ok.status).toBe('ok');
    expect(ok.freshness.state).toBe('live');
    expect(ok.freshness.label).toBe('LIVE · T-0s');

    stubRoutes({ 'api.coingecko.com': () => response(429, {}) });
    const limited = await fetchCoinGeckoQuotes(NOW);
    expect(limited.status).toBe('error');
    expect(limited.error).toContain('HTTP 429');
    expect(limited.freshness.label).toBe('UNAVAILABLE');
  });
});

describe('USGS earthquake mapping', () => {
  function usgsPayload() {
    return {
      metadata: { generated: NOW - 120_000, title: 'USGS All Earthquakes, Past Day' },
      features: [
        {
          id: 'us1',
          properties: {
            mag: 5.2,
            place: '45 km ESE of Knik River, Alaska',
            time: NOW - HOUR,
            tsunami: 0,
            url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us1',
          },
          geometry: { coordinates: [-148.5, 61.4, 25.3] },
        },
        {
          id: 'us2',
          properties: {
            mag: 4.5,
            place: 'South of the Fiji Islands',
            time: NOW - 2 * HOUR,
            tsunami: 1,
            url: 'javascript:alert(1)',
          },
          geometry: { coordinates: [178.2, -25.1, 500] },
        },
        {
          id: 'us3',
          properties: { mag: 2.1, place: 'Too small', time: NOW - HOUR, tsunami: 0, url: '' },
          geometry: { coordinates: [10, 10, 5] },
        },
        {
          id: 'us4',
          properties: { mag: 6.0, place: 'No coords', time: NOW - HOUR },
          geometry: { coordinates: [] },
        },
      ],
    };
  }

  it('keeps quakes at or above the threshold, validates coordinates and sorts newest first', () => {
    const rows = mapUsgsEarthquakes(usgsPayload());
    expect(rows.map((r) => r.id)).toEqual(['us1', 'us2']);
    expect(rows[0]).toMatchObject({
      magnitude: 5.2,
      lat: 61.4,
      lon: -148.5,
      depth_km: 25.3,
      tsunami: false,
      url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us1',
    });
    expect(rows[1].tsunami).toBe(true);
    expect(rows[1].url).toBeNull();
    expect(mapUsgsGeneratedAt(usgsPayload())).toBe(NOW - 120_000);
    expect(mapUsgsGeneratedAt({})).toBeNull();
    // A custom threshold admits smaller quakes; ties keep feed order (us1 before us3).
    expect(mapUsgsEarthquakes(usgsPayload(), 2).map((r) => r.id)).toEqual(['us1', 'us3', 'us2']);
  });

  it('fetches the USGS feed and labels freshness from metadata.generated', async () => {
    stubRoutes({ 'earthquake.usgs.gov': response(200, usgsPayload()) });
    const result = await fetchUsgsEarthquakes(NOW);
    expect(result.status).toBe('ok');
    expect(result.data).toHaveLength(2);
    expect(result.observed_at).toBe(NOW - 120_000);
    expect(result.freshness.state).toBe('live');
    expect(result.freshness.label).toBe('LIVE · T-2m');
  });

  it('labels a USGS feed older than 30 minutes stale', async () => {
    const old = usgsPayload();
    old.metadata.generated = NOW - HOUR;
    stubRoutes({ 'earthquake.usgs.gov': response(200, old) });
    const result = await fetchUsgsEarthquakes(NOW);
    expect(result.freshness.state).toBe('stale');
    expect(result.freshness.label).toBe('STALE · T-1h 00m');
  });
});

function snapshotPayload(fetchedAt: number) {
  return {
    schema_version: 1,
    fetched_at: fetchedAt,
    checked_at: fetchedAt + 5_000,
    notice: 'Scheduled test snapshot',
    sources: {
      fed: { status: 'ok', fetched_at: fetchedAt, observed_at: fetchedAt - HOUR, error: null },
      gdelt: { status: 'error', fetched_at: null, observed_at: null, error: 'HTTP 429' },
      local: { status: 'ok', fetched_at: fetchedAt, observed_at: fetchedAt - HOUR, error: null },
    },
    news: [
      {
        id: 'fed:1',
        source_id: 'fed',
        source: 'Federal Reserve',
        title: 'Federal Reserve issues FOMC statement',
        url: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm',
        domain: 'federalreserve.gov',
        published_at: fetchedAt - HOUR,
        country: 'United States',
        language: 'English',
      },
      {
        source_id: 'gdelt',
        source: 'GDELT',
        title: 'Bad link item',
        url: 'javascript:alert(1)',
        published_at: 'nope',
      },
      { title: '' },
    ],
    local_news: [
      {
        id: 'local:US:1',
        source_id: 'local',
        source: 'Google News',
        title: 'Local US story',
        url: 'https://news.google.com/rss/articles/us',
        domain: 'example.org',
        published_at: fetchedAt - 2 * HOUR,
        country: 'United States',
        country_code: 'US',
        language: 'en',
      },
      {
        id: 'local:DE:bad',
        source_id: 'local',
        source: 'Google News',
        title: 'Bad country code',
        url: 'https://news.google.com/rss/articles/de',
        country: 'Germany',
        country_code: 'deu',
        published_at: fetchedAt - HOUR,
      },
      {
        id: 'local:KE:1',
        source_id: 'local',
        source: 'Google News',
        title: 'Kenya local story',
        url: 'https://news.google.com/rss/articles/ke',
        domain: 'nation.africa',
        published_at: fetchedAt - HOUR,
        country: 'Kenya',
        country_code: 'ke',
        language: 'en',
      },
    ],
    quotes: [
      {
        symbol: 'BRENT',
        source_id: 'oil',
        label: 'Brent crude spot (Europe)',
        value: 83.33,
        unit: 'USD/bbl',
        date: '2026-12-17',
        observed_at: Date.UTC(2026, 11, 17),
        source: 'U.S. EIA',
      },
      {
        symbol: 'us10y',
        source_id: 'macro',
        label: 'US 10Y Treasury yield',
        value: 4.98,
        unit: '%',
        date: '2026-12-18',
        observed_at: Date.UTC(2026, 11, 18),
        source: 'U.S. Treasury',
      },
      { symbol: 'BAD', value: 'nope' },
    ],
  };
}

describe('static market snapshot', () => {
  it('normalizes news, quotes and per-source status', () => {
    const snapshot = normalizeMarketSnapshot(snapshotPayload(NOW - 60_000));
    expect(snapshot).not.toBeNull();
    expect(snapshot?.notice).toBe('Scheduled test snapshot');
    expect(snapshot?.news).toHaveLength(2);
    expect(snapshot?.news[1]).toMatchObject({
      source: 'GDELT',
      source_id: 'gdelt',
      url: null,
      published_at: null,
      domain: null,
      language: null,
    });
    expect(snapshot?.news[1].id).toBe('gdelt:Bad link item');
    expect(snapshot?.quotes).toHaveLength(2);
    expect(snapshot?.quotes[1]).toMatchObject({
      symbol: 'US10Y',
      value: 4.98,
      unit: '%',
      observed_at: Date.UTC(2026, 11, 18),
    });
    expect(snapshot?.sources.gdelt).toEqual({
      status: 'error',
      fetched_at: null,
      observed_at: null,
      error: 'HTTP 429',
    });
    expect(snapshot?.checked_at).toBe(NOW - 55_000);
  });

  it('normalizes local news by country and drops invalid country codes', () => {
    const snapshot = normalizeMarketSnapshot(snapshotPayload(NOW - 60_000))!;
    expect(snapshot.local_news.map((item) => [item.country_code, item.id])).toEqual([
      ['KE', 'local:KE:1'],
      ['US', 'local:US:1'],
    ]);
    expect(snapshot.local_news[0]).toMatchObject({
      source_id: 'local',
      source: 'Google News',
      country: 'Kenya',
      domain: 'nation.africa',
    });
    expect(snapshotLocalCountries(snapshot)).toEqual([
      { code: 'KE', name: 'Kenya' },
      { code: 'US', name: 'United States' },
    ]);
    expect(localNewsForCountry(snapshot, ' us ').map((item) => item.id)).toEqual(['local:US:1']);
    expect(localNewsForCountry(snapshot, 'DE')).toEqual([]);
    expect(localNewsForCountry(snapshot, 'USA')).toEqual([]);
    expect([...snapshotLocalNewsCounts(snapshot)]).toEqual([
      ['KE', 1],
      ['US', 1],
    ]);
  });

  it('accepts older snapshots without local_news', () => {
    const base = snapshotPayload(NOW - 60_000);
    delete (base as { local_news?: unknown }).local_news;
    const snapshot = normalizeMarketSnapshot(base)!;
    expect(snapshot.local_news).toEqual([]);
    expect(snapshotLocalCountries(snapshot)).toEqual([]);
    expect(localNewsForCountry(snapshot, 'US')).toEqual([]);
    expect(snapshotLocalNewsCounts(snapshot).size).toBe(0);
  });

  it('rejects snapshots without a valid fetched_at', () => {
    expect(normalizeMarketSnapshot({})).toBeNull();
    expect(normalizeMarketSnapshot({ fetched_at: 'bad' })).toBeNull();
    expect(normalizeMarketSnapshot(null)).toBeNull();
  });

  it('loads the snapshot from the same-origin data path and labels its freshness', async () => {
    const fetchMock = stubRoutes({
      'data/market-snapshot.json': response(200, snapshotPayload(NOW - 60_000)),
    });
    const result = await loadMarketSnapshot(NOW);
    expect(result.status).toBe('ok');
    expect(result.data?.news).toHaveLength(2);
    expect(result.fetched_at).toBe(NOW - 55_000);
    expect(result.observed_at).toBe(NOW - 60_000);
    expect(result.freshness.state).toBe('live');
    expect(result.freshness.label).toBe('LIVE · T-1m');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/data/market-snapshot.json');
  });

  it('labels an old snapshot stale', async () => {
    stubRoutes({
      'data/market-snapshot.json': response(200, snapshotPayload(NOW - 3 * HOUR)),
    });
    const result = await loadMarketSnapshot(NOW);
    expect(result.status).toBe('ok');
    expect(result.freshness.state).toBe('stale');
    expect(result.freshness.label).toBe('STALE · T-3h 00m');
  });

  it('reports a missing snapshot as missing, not as an empty live feed', async () => {
    stubRoutes({ 'data/market-snapshot.json': () => response(404, {}) });
    const result = await loadMarketSnapshot(NOW);
    expect(result.status).toBe('missing');
    expect(result.data).toBeNull();
    expect(result.freshness.state).toBe('unavailable');
    expect(result.freshness.label).toBe('UNAVAILABLE');
  });

  it('reports an invalid snapshot file as an error', async () => {
    stubRoutes({ 'data/market-snapshot.json': response(200, { hello: 'world' }) });
    const result = await loadMarketSnapshot(NOW);
    expect(result.status).toBe('error');
    expect(result.error).toContain('fetched_at');
  });
});

function digitrafficLocations(now: number) {
  return {
    dataUpdatedTime: new Date(now - 30_000).toISOString(),
    features: [
      {
        mmsi: 230000001,
        geometry: { type: 'Point', coordinates: [24.95, 60.15] },
        properties: {
          sog: 12.34,
          cog: 359.8,
          heading: 3.2,
          navStat: 0,
        },
      },
      { mmsi: 230000002, geometry: { type: 'Point', coordinates: [25.5, 60.5] }, properties: { sog: 0, cog: 0 } },
      { mmsi: 230000003, geometry: { type: 'Point', coordinates: [20.1, 59.9] }, properties: { sog: 8.1, cog: 90 } },
      { mmsi: 230000004, geometry: { type: 'Point', coordinates: [200, 60] }, properties: { sog: 5, cog: 10 } },
      {
        mmsi: 230000005,
        geometry: { type: 'Point', coordinates: [25.0, 60.2] },
        properties: { sog: 4.2, cog: 180, heading: 511, navStat: 5 },
      },
    ],
  };
}

function digitrafficVessels() {
  return [
    { mmsi: 230000001, imo: 9876543, name: 'OIL TEST', shipType: 86, destination: 'helsinki', callSign: 'OIL1', draught: 85 },
    { mmsi: 230000002, imo: 1234567, name: 'GAS TEST', shipType: 84, destination: null },
    { mmsi: 230000003, imo: 1111111, name: 'CARGO TEST', shipType: 70, destination: 'turku' },
    { mmsi: 230000004, imo: 2222222, name: 'BAD POS', shipType: 80, destination: 'kotka' },
  ];
}

describe('Digitraffic AIS vessels', () => {
  it('maps AIS ship types to vessel classes and labels the main types', () => {
    expect(vesselClass(80)).toBe('tanker');
    expect(vesselClass(86)).toBe('tanker');
    expect(vesselClass(70)).toBe('cargo');
    expect(vesselClass(60)).toBe('passenger');
    expect(vesselClass(45)).toBe('passenger');
    expect(vesselClass(52)).toBe('tug');
    expect(vesselClass(50)).toBe('service');
    expect(vesselClass(55)).toBe('service');
    expect(vesselClass(30)).toBe('fishing');
    expect(vesselClass(37)).toBe('pleasure');
    expect(vesselClass(0)).toBe('other');
    expect(vesselClass(99)).toBe('other');
    expect(vesselClass(120)).toBe('other');
    expect(vesselClass(null)).toBe('other');
    expect(tankerTypeLabel(80)).toBe('Tanker');
    expect(tankerTypeLabel(84)).toBe('Liquefied gas tanker');
    expect(tankerTypeLabel(85)).toBe('Chemical tanker');
    expect(tankerTypeLabel(86)).toBe('Oil tanker');
    expect(vesselTypeLabel(70)).toBe('Cargo ship');
    expect(vesselTypeLabel(74)).toBe('Cargo · hazmat D');
    expect(vesselTypeLabel(60)).toBe('Passenger ship');
    expect(vesselTypeLabel(69)).toBe('Passenger · other');
    expect(vesselTypeLabel(52)).toBe('Tug');
    expect(vesselTypeLabel(30)).toBe('Fishing vessel');
    expect(vesselTypeLabel(37)).toBe('Pleasure craft');
    expect(vesselTypeLabel(0)).toBe('Ship type not reported');
    expect(vesselTypeLabel(null)).toBe('Ship type not reported');
    expect(navStatusLabel(0)).toBe('Under way using engine');
    expect(navStatusLabel(5)).toBe('Moored');
    expect(navStatusLabel(15)).toBe('Undefined');
    expect(navStatusLabel(null)).toBeNull();
  });

  it('joins locations with metadata for every class and keeps unmetadataed locations as unknown', () => {
    const rows = mapDigitrafficVessels(digitrafficLocations(NOW), digitrafficVessels());
    expect(rows.map((row) => row.mmsi)).toEqual(['230000001', '230000003', '230000005', '230000002']);
    expect(rows[0]).toMatchObject({
      name: 'OIL TEST',
      ship_type: 86,
      vessel_class: 'tanker',
      class_label: 'Tanker',
      type_label: 'Oil tanker',
      lat: 60.15,
      lon: 24.95,
      speed_kn: 12.3,
      course_deg: 359.8,
      heading_deg: 3.2,
      nav_status: 0,
      nav_status_label: 'Under way using engine',
      destination: 'HELSINKI',
      imo: '9876543',
      call_sign: 'OIL1',
      draught_m: 8.5,
    });
    expect(rows[0].observed_at).toBe(NOW - 30_000);
    expect(rows[1]).toMatchObject({
      name: 'CARGO TEST',
      vessel_class: 'cargo',
      type_label: 'Cargo ship',
      destination: 'TURKU',
      observed_at: NOW - 30_000,
    });
    expect(rows[2]).toMatchObject({
      name: 'MMSI 230000005',
      ship_type: null,
      vessel_class: 'other',
      class_label: 'Other / unknown',
      type_label: 'Ship type not reported',
      heading_deg: null,
      nav_status: 5,
      nav_status_label: 'Moored',
      imo: null,
      destination: null,
    });
    expect(rows[3]).toMatchObject({
      name: 'GAS TEST',
      vessel_class: 'tanker',
      type_label: 'Liquefied gas tanker',
      speed_kn: 0,
      destination: null,
    });
  });

  it('drops malformed payloads instead of inventing positions', () => {
    expect(mapDigitrafficVessels(null, null)).toEqual([]);
    expect(mapDigitrafficVessels({ features: 'bad' }, digitrafficVessels())).toEqual([]);
    expect(mapDigitrafficVessels({ dataUpdatedTime: 'not-a-date', features: [] }, digitrafficVessels())).toEqual([]);
    const rows = mapDigitrafficVessels(
      {
        dataUpdatedTime: new Date(NOW).toISOString(),
        features: [{ mmsi: 230000001, geometry: { coordinates: [NaN, 60] }, properties: {} }],
      },
      digitrafficVessels(),
    );
    expect(rows).toEqual([]);
  });

  it('fetches locations and vessels directly with the Digitraffic user header', async () => {
    const fetchMock = stubRoutes({
      'meri.digitraffic.fi/api/ais/v1/locations': response(200, digitrafficLocations(NOW)),
      'meri.digitraffic.fi/api/ais/v1/vessels': response(200, digitrafficVessels()),
    });
    const result = await fetchAisVessels(NOW);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/locations'))).toBe(true);
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers['Digitraffic-User']).toBe('nexus-threat-radar');
    }
    expect(result.status).toBe('ok');
    expect(result.source).toBe('digitraffic_ais');
    expect(result.source_name).toContain('Digitraffic');
    expect(result.data?.length).toBe(4);
    expect(result.observed_at).toBe(NOW - 30_000);
    expect(result.freshness.state).toBe('live');
  });

  it('returns an error result when a Digitraffic endpoint fails', async () => {
    stubRoutes({
      'meri.digitraffic.fi/api/ais/v1/locations': response(503, {}),
      'meri.digitraffic.fi/api/ais/v1/vessels': response(200, digitrafficVessels()),
    });
    const result = await fetchAisVessels(NOW);
    expect(result.status).toBe('error');
    expect(result.error).toContain('HTTP 503');
    expect(result.data).toBeNull();
    expect(result.freshness.state).toBe('unavailable');
  });
});

describe('market overview', () => {
  const routes = () => ({
    'services9.arcgis.com': response(200, portwatchPayload()),
    'meri.digitraffic.fi/api/ais/v1/locations': response(200, digitrafficLocations(NOW)),
    'meri.digitraffic.fi/api/ais/v1/vessels': response(200, digitrafficVessels()),
    'api.frankfurter.dev': response(200, {
      base: 'USD',
      date: '2026-12-18',
      rates: { EUR: 0.85 },
    }),
    'api.coingecko.com': response(200, {
      bitcoin: { usd: 47164, usd_24h_change: 3.77 },
      ethereum: { usd: 1562.66, usd_24h_change: 4.75 },
    }),
    'earthquake.usgs.gov': response(200, {
      metadata: { generated: NOW - 60_000 },
      features: [],
    }),
    'data/market-snapshot.json': response(200, snapshotPayload(NOW - 60_000)),
  });

  it('combines all public sources and keeps failures isolated', async () => {
    const isolated = routes();
    stubRoutes({ ...isolated, 'api.coingecko.com': () => response(429, {}) });
    const overview = await fetchMarketOverviewUncached(NOW);
    expect(overview.generated_at).toBe(NOW);
    expect(overview.notice).toContain('not investment advice');
    expect(overview.portwatch.status).toBe('ok');
    expect(overview.frankfurter.status).toBe('ok');
    expect(overview.usgs.status).toBe('ok');
    expect(overview.snapshot.status).toBe('ok');
    expect(overview.vessels.status).toBe('ok');
    expect(overview.vessels.data?.length).toBe(4);
    expect(overview.coingecko.status).toBe('error');
    expect(overview.coingecko.error).toContain('HTTP 429');
    expect(overview.coingecko.freshness.state).toBe('unavailable');
  });

  it('caches the overview for MARKET_CACHE_MS and fetches again after clearing', async () => {
    const fetchMock = stubRoutes(routes());
    const first = await fetchMarketOverview(NOW);
    const second = await fetchMarketOverview(NOW + 1_000);
    expect(second).toBe(first);
    // PortWatch makes two requests (transits and coordinates) and
    // Digitraffic two (AIS locations and vessel metadata): 8 in total.
    expect(fetchMock).toHaveBeenCalledTimes(8);
    await fetchMarketOverview(NOW + MARKET_CACHE_MS + 1);
    expect(fetchMock).toHaveBeenCalledTimes(16);
    clearMarketCache();
    await fetchMarketOverview(NOW + 10);
    expect(fetchMock).toHaveBeenCalledTimes(24);
  });

  it('records a missing snapshot without breaking other sources', async () => {
    const isolated = routes();
    stubRoutes({ ...isolated, 'data/market-snapshot.json': () => response(404, {}) });
    const overview = await fetchMarketOverviewUncached(NOW);
    expect(overview.snapshot.status).toBe('missing');
    expect(overview.portwatch.status).toBe('ok');
    expect(overview.frankfurter.status).toBe('ok');
  });
});

describe('snapshot contract and per-source freshness', () => {
  it('rejects unknown or missing schema versions', () => {
    const base = snapshotPayload(NOW);
    expect(normalizeMarketSnapshot({ ...base, schema_version: 2 })).toBeNull();
    expect(normalizeMarketSnapshot({ ...base, schema_version: undefined })).toBeNull();
    expect(normalizeMarketSnapshot({ ...base, schema_version: '1' })).toBeNull();
  });

  it('caps over-long news and quote arrays at the runtime boundary', () => {
    const base = snapshotPayload(NOW);
    const manyNews = Array.from({ length: MAX_SNAPSHOT_NEWS + 5 }, (_, i) => ({
      id: `fed:${i}`,
      source_id: 'fed',
      source: 'Federal Reserve',
      title: `Headline ${i}`,
      url: `https://example.com/${i}`,
      published_at: NOW - i * 1000,
    }));
    const manyQuotes = Array.from({ length: MAX_SNAPSHOT_QUOTES + 3 }, (_, i) => ({
      symbol: `S${i}`,
      source_id: 'snapshot',
      value: 1,
    }));
    const snapshot = normalizeMarketSnapshot({ ...base, news: manyNews, quotes: manyQuotes });
    expect(snapshot?.news).toHaveLength(MAX_SNAPSHOT_NEWS);
    expect(snapshot?.quotes).toHaveLength(MAX_SNAPSHOT_QUOTES);
  });

  it('points provenance at the GitHub snapshot file, not a relative asset path', async () => {
    stubRoutes({
      'data/market-snapshot.json': response(200, snapshotPayload(NOW - 60_000)),
    });
    const result = await loadMarketSnapshot(NOW);
    expect(result.source_url).toBe(MARKET_SNAPSHOT_PROVENANCE_URL);
    expect(result.source_url).toMatch(/^https:\/\//);
  });

  it('reports an unsupported schema_version as an error result', async () => {
    stubRoutes({
      'data/market-snapshot.json': response(200, { ...snapshotPayload(NOW), schema_version: 2 }),
    });
    const result = await loadMarketSnapshot(NOW);
    expect(result.status).toBe('error');
    expect(result.error).toContain('schema_version');
  });

  it('reports per-source health honestly when one source failed', () => {
    const snapshot = normalizeMarketSnapshot(snapshotPayload(NOW - 60_000))!;
    const fed = snapshotSourceHealth(snapshot, 'fed', NOW);
    expect(fed.status).toBe('ok');
    expect(fed.freshness.state).toBe('live');
    expect(fed.freshness.label).toBe('LIVE · T-1m');

    const gdelt = snapshotSourceHealth(snapshot, 'gdelt', NOW);
    expect(gdelt.status).toBe('error');
    expect(gdelt.freshness.state).toBe('unavailable');
    expect(gdelt.freshness.label).toBe('ERROR');
    expect(gdelt.error).toBe('HTTP 429');

    const missing = snapshotSourceHealth(snapshot, 'eia', NOW);
    expect(missing.status).toBe('missing');
    expect(missing.freshness.label).toBe('MISSING');

    const local = snapshotSourceHealth(snapshot, 'local', NOW);
    expect(local.label).toBe('Google News local');
    expect(local.status).toBe('ok');
  });

  it('marks a snapshot source stale after three hours and keeps the last OK time on errors', () => {
    const old = normalizeMarketSnapshot({
      ...snapshotPayload(NOW - 60_000),
      sources: {
        fed: { status: 'ok', fetched_at: NOW - 4 * HOUR, observed_at: NOW - 4 * HOUR, error: null },
        gdelt: {
          status: 'error',
          fetched_at: NOW - 30 * 60_000,
          observed_at: NOW - 2 * HOUR,
          error: 'HTTP 429',
        },
      },
    })!;
    const stale = snapshotSourceHealth(old, 'fed', NOW);
    expect(stale.freshness.state).toBe('stale');
    expect(stale.freshness.stale_after_ms).toBe(SNAPSHOT_SOURCE_STALE_AFTER_MS);

    const failed = snapshotSourceHealth(old, 'gdelt', NOW);
    expect(failed.status).toBe('error');
    expect(failed.freshness.state).toBe('unavailable');
    expect(failed.freshness.label).toBe('ERROR · last OK T-30m');
    expect(failed.fetched_at).toBe(NOW - 30 * 60_000);
  });

  it('lists every known snapshot source in a fixed order, including missing ones', () => {
    const snapshot = normalizeMarketSnapshot(snapshotPayload(NOW - 60_000))!;
    const list = snapshotSourceHealthList(snapshot, NOW);
    expect(list.map((entry) => entry.id)).toEqual([...SNAPSHOT_SOURCE_ORDER]);
    expect(list.find((entry) => entry.id === 'eia')?.status).toBe('missing');
    expect(list.find((entry) => entry.id === 'vol')?.status).toBe('missing');
  });

  it('labels daily quotes with their real as-of date, not LIVE', () => {
    const friday = Date.UTC(2026, 11, 18);
    const quote: SnapshotQuote = {
      symbol: 'US10Y',
      source_id: 'macro',
      label: 'US 10Y Treasury yield',
      value: 4.98,
      unit: '%',
      date: '2026-12-18',
      observed_at: friday,
      source: 'U.S. Treasury',
    };
    const sunday = Date.UTC(2026, 11, 20, 12, 0, 0);
    const sundayFresh = quoteFreshness(quote, sunday);
    expect(sundayFresh.state).toBe('live');
    expect(sundayFresh.label).toBe('AS OF 18 DEC 2026');

    const nextFriday = Date.UTC(2026, 11, 25, 12, 0, 0);
    const stale = quoteFreshness(quote, nextFriday);
    expect(stale.state).toBe('stale');
    expect(stale.label).toBe('STALE · AS OF 18 DEC 2026');
    expect(stale.stale_after_ms).toBe(QUOTE_STALE_AFTER_MS);

    expect(quoteFreshness({ ...quote, observed_at: null }, sunday).label).toBe('UNAVAILABLE');
  });
});
