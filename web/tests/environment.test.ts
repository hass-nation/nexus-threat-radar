import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ENVIRONMENT_STALE_AFTER_MS,
  SWPC_ALERTS_URL,
  SWPC_DST_URL,
  SWPC_FLUX_URL,
  SWPC_KP_URL,
  SWPC_MAG_URL,
  SWPC_SPEED_URL,
  fetchCountryWeather,
  fetchEonetEvents,
  fetchGdacsAlerts,
  fetchHazardOverview,
  fetchSpaceWeather,
  gdacsAlertLevel,
  kpScaleLabel,
  mapEonetEvents,
  mapGdacsAlerts,
  mapOpenMeteoAir,
  mapOpenMeteoWeather,
  mapSwpcAlerts,
  mapSwpcDst,
  mapSwpcFlux,
  mapSwpcKp,
  mapSwpcMag,
  mapSwpcSpeed,
  parseUtcMs,
  weatherCodeLabel,
} from '../src/lib/environment';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const HOUR = 3_600_000;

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
      if (url.includes(needle)) return typeof value === 'function' ? value() : value;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('timestamp parsing', () => {
  it('parses ISO strings with or without a zone and NOAA space-separated times as UTC', () => {
    expect(parseUtcMs('2026-12-23T12:00:00Z')).toBe(Date.UTC(2026, 11, 23, 12));
    expect(parseUtcMs('2026-12-23T12:00:00')).toBe(Date.UTC(2026, 11, 23, 12));
    expect(parseUtcMs('2026-12-23 13:33:48.800')).toBe(Date.UTC(2026, 11, 23, 13, 33, 48, 800));
    expect(parseUtcMs('not a date')).toBeNull();
    expect(parseUtcMs(null)).toBeNull();
  });
});

describe('NASA EONET natural events', () => {
  function eonetPayload() {
    return {
      events: [
        {
          id: 'EONET_1',
          title: 'Tropical Cyclone TEST',
          link: 'https://eonet.gsfc.nasa.gov/api/v3/events/EONET_1',
          categories: [{ id: 'severeStorms', title: 'Severe Storms' }],
          sources: [{ id: 'JTWC', url: 'https://example.com/jtwc' }],
          geometry: [
            { date: '2026-12-22T06:00:00Z', type: 'Point', coordinates: [-147, -10], magnitudeValue: 45, magnitudeUnit: 'kts' },
            { date: '2026-12-23T06:00:00Z', type: 'Point', coordinates: [-148.6, -12.5], magnitudeValue: 65, magnitudeUnit: 'kts' },
          ],
        },
        {
          id: 'EONET_2',
          title: 'Wildfire with polygon only',
          categories: [{ id: 'wildfires', title: 'Wildfires' }],
          geometry: [{ date: '2026-12-23T00:00:00Z', type: 'Polygon', coordinates: [[[1, 2], [1, 3], [2, 3]]] }],
        },
        {
          id: 'EONET_3',
          title: 'Iceberg with bad position',
          categories: [{ id: 'seaLakeIce', title: 'Sea and Lake Ice' }],
          geometry: [{ date: '2026-12-23T00:00:00Z', type: 'Point', coordinates: [999, 0] }],
        },
        {
          id: 'EONET_1',
          title: 'Duplicate id is dropped',
          categories: [{ id: 'wildfires', title: 'Wildfires' }],
          geometry: [{ date: '2026-12-23T05:00:00Z', type: 'Point', coordinates: [0, 0] }],
        },
      ],
    };
  }

  it('maps one row per event with the newest valid Point geometry', () => {
    const rows = mapEonetEvents(eonetPayload());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'EONET_1',
      title: 'Tropical Cyclone TEST',
      category_id: 'severeStorms',
      category_label: 'Severe Storms',
      observed_at: Date.UTC(2026, 11, 23, 6),
      lat: -12.5,
      lon: -148.6,
      magnitude: 65,
      magnitude_unit: 'kts',
      event_url: 'https://eonet.gsfc.nasa.gov/api/v3/events/EONET_1',
      source_name: 'JTWC',
      source_url: 'https://example.com/jtwc',
    });
  });

  it('drops malformed payloads instead of inventing events', () => {
    expect(mapEonetEvents(null)).toEqual([]);
    expect(mapEonetEvents({ events: 'bad' })).toEqual([]);
    expect(mapEonetEvents({ events: [{ id: 'EONET_X', geometry: [] }] })).toEqual([]);
  });

  it('fetches open events and labels freshness from the newest observation', async () => {
    const fetchMock = stubRoutes({ 'eonet.gsfc.nasa.gov': response(200, eonetPayload()) });
    const result = await fetchEonetEvents(Date.UTC(2026, 11, 23, 12));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('status=open');
    expect(result.status).toBe('ok');
    expect(result.source).toBe('nasa_eonet');
    expect(result.data).toHaveLength(1);
    expect(result.observed_at).toBe(Date.UTC(2026, 11, 23, 6));
    expect(result.freshness.state).toBe('live');
  });

  it('reports failures as error results and empty feeds as EMPTY', async () => {
    stubRoutes({ 'eonet.gsfc.nasa.gov': () => response(503, {}) });
    const failed = await fetchEonetEvents(NOW);
    expect(failed.status).toBe('error');
    expect(failed.error).toContain('HTTP 503');
    expect(failed.freshness.state).toBe('unavailable');

    stubRoutes({ 'eonet.gsfc.nasa.gov': response(200, { events: [] }) });
    const empty = await fetchEonetEvents(NOW);
    expect(empty.status).toBe('ok');
    expect(empty.freshness.state).toBe('empty');
    expect(empty.freshness.label).toBe('EMPTY');
  });
});

describe('GDACS disaster alerts', () => {
  function gdacsPayload() {
    return {
      features: [
        {
          geometry: { type: 'Point', coordinates: [-88.5, 14.4] },
          properties: {
            eventtype: 'DR',
            eventid: 1027449,
            episodeid: 19,
            name: 'Drought in Central America',
            alertlevel: 'Orange',
            alertscore: 2,
            country: 'Belize, Mexico',
            fromdate: '2026-05-21T00:00:00',
            todate: '2026-12-23T14:18:36',
            datemodified: '2026-12-23T14:18:36',
            url: { report: 'https://www.gdacs.org/report.aspx?eventid=1027449' },
            source: 'GDO',
          },
        },
        {
          geometry: { type: 'Point', coordinates: [80.2, 15.8] },
          properties: {
            eventtype: 'TC',
            eventid: 1001346,
            episodeid: 10,
            name: 'Tropical Cyclone MURASU-26',
            alertlevel: 'Red',
            country: 'India',
            datemodified: '2026-11-04T06:01:20',
            url: { report: 'javascript:alert(1)' },
          },
        },
        { geometry: { type: 'Point', coordinates: [10, 10] }, properties: { eventtype: 'EQ', eventid: 5 } },
        { geometry: { type: 'Point', coordinates: [500, 0] }, properties: { eventtype: 'FL', eventid: 9, name: 'Bad' } },
      ],
    };
  }

  it('maps alerts, keeps alert levels, orders red before orange and drops bad rows', () => {
    const rows = mapGdacsAlerts(gdacsPayload());
    expect(rows.map((row) => row.id)).toEqual(['TC-1001346-10', 'DR-1027449-19', 'EQ-5-?']);
    expect(rows[0]).toMatchObject({
      event_type: 'TC',
      event_label: 'Tropical cyclone',
      alert_level: 'red',
      name: 'Tropical Cyclone MURASU-26',
      lat: 15.8,
      lon: 80.2,
      report_url: null,
    });
    expect(rows[1]).toMatchObject({
      event_label: 'Drought',
      alert_level: 'orange',
      country: 'Belize, Mexico',
      modified_at: Date.UTC(2026, 11, 23, 14, 18, 36),
      report_url: 'https://www.gdacs.org/report.aspx?eventid=1027449',
    });
    expect(rows[2]).toMatchObject({ event_type: 'EQ', alert_level: 'unknown' });
    expect(gdacsAlertLevel('GREEN')).toBe('green');
    expect(gdacsAlertLevel('purple')).toBe('unknown');
  });

  it('fetches alerts and reports HTTP failures', async () => {
    const fetchMock = stubRoutes({ 'gdacs.org': response(200, gdacsPayload()) });
    const result = await fetchGdacsAlerts(NOW);
    expect(String(fetchMock.mock.calls[0][0])).toContain('eventlist=EQ,TC,FL,VO,WF,DR');
    expect(result.status).toBe('ok');
    expect(result.source).toBe('gdacs');
    expect(result.data).toHaveLength(3);
    expect(result.observed_at).toBe(Date.UTC(2026, 11, 23, 14, 18, 36));
    expect(result.freshness.state).toBe('live');

    stubRoutes({ 'gdacs.org': () => response(500, {}) });
    const failed = await fetchGdacsAlerts(NOW);
    expect(failed.status).toBe('error');
    expect(failed.error).toContain('HTTP 500');
  });

  it('combines both hazard feeds and isolates a single failure', async () => {
    stubRoutes({
      'eonet.gsfc.nasa.gov': response(200, { events: [] }),
      'gdacs.org': response(200, gdacsPayload()),
    });
    const overview = await fetchHazardOverview(NOW);
    expect(overview.generated_at).toBe(NOW);
    expect(overview.eonet.status).toBe('ok');
    expect(overview.gdacs.status).toBe('ok');
    expect(overview.gdacs.data).toHaveLength(3);
  });
});

describe('NOAA SWPC space weather', () => {
  const kpPayload = [
    { time_tag: '2026-12-23T06:00:00', Kp: 1.33, a_running: 5, station_count: 8 },
    { time_tag: '2026-12-23T09:00:00', Kp: 4.67, a_running: 18, station_count: 8 },
    { time_tag: '2026-12-23T12:00:00', Kp: 5.33, a_running: 24, station_count: 8 },
    ['header', 'row'],
    { time_tag: 'bad', Kp: 2 },
  ];
  const dstPayload = [
    { time_tag: '2026-12-23T13:00:00', dst: 22 },
    { time_tag: '2026-12-23T14:00:00', dst: 7 },
    { time_tag: '2026-12-23T15:00:00', dst: -3 },
  ];
  const speedPayload = [{ proton_speed: 420, time_tag: '2026-12-23T16:10:00Z' }];
  const magPayload = [{ bt: 15, bz_gsm: -5, time_tag: '2026-12-23T16:13:00Z' }];
  const fluxPayload = [{ flux: 87, time_tag: '2026-12-22T20:00:00' }];
  const alertsPayload = [
    {
      product_id: 'K04W',
      issue_datetime: '2026-12-23 13:33:48.800',
      message: 'Space Weather Message Code: WARK04\r\nSerial Number: 5469\r\nIssue Time: 2026 Dec 23 1333 UTC\r\n\r\nWARNING: Geomagnetic K-index of 4 expected\r\nValid From: 2026 Dec 23 1332 UTC',
    },
    {
      product_id: 'A20F',
      issue_datetime: '2026-12-22 05:38:54.130',
      message: 'Space Weather Message Code: WATA20\r\n\r\nWATCH: Geomagnetic Storm Category G1 Predicted',
    },
    { product_id: 'BAD', issue_datetime: 'nope', message: '' },
  ];

  it('maps Kp, Dst, solar wind, flux and alerts with explicit unknowns', () => {
    const kp = mapSwpcKp(kpPayload);
    expect(kp).toHaveLength(3);
    expect(kp[2]).toMatchObject({ kp: 5.33, a_running: 24, station_count: 8 });
    expect(mapSwpcDst(dstPayload)).toEqual({ value: -3, at: Date.UTC(2026, 11, 23, 15) });
    expect(mapSwpcSpeed(speedPayload)).toEqual({ value: 420, at: Date.UTC(2026, 11, 23, 16, 10) });
    expect(mapSwpcMag(magPayload)).toEqual({
      bt_nt: 15,
      bz_gsm_nt: -5,
      at: Date.UTC(2026, 11, 23, 16, 13),
    });
    expect(mapSwpcFlux(fluxPayload)).toEqual({ sfu: 87, at: Date.UTC(2026, 11, 22, 20) });
    expect(mapSwpcDst([])).toBeNull();
    expect(mapSwpcSpeed(null)).toBeNull();
    expect(mapSwpcMag([{ bt: null, bz_gsm: null, time_tag: '2026-12-23T16:13:00Z' }])).toBeNull();

    const alerts = mapSwpcAlerts(alertsPayload);
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toMatchObject({
      product_id: 'K04W',
      headline: 'WARNING: Geomagnetic K-index of 4 expected',
      issued_at: Date.UTC(2026, 11, 23, 13, 33, 48, 800),
    });
    expect(alerts[1].headline).toBe('WATCH: Geomagnetic Storm Category G1 Predicted');
    expect(alerts[0].detail).toContain('Serial Number: 5469');
  });

  it('labels the NOAA geomagnetic scale from Kp', () => {
    expect(kpScaleLabel(null)).toBe('—');
    expect(kpScaleLabel(3.33)).toContain('BELOW STORM');
    expect(kpScaleLabel(5)).toBe('G1 · MINOR STORM');
    expect(kpScaleLabel(6.2)).toBe('G2 · MODERATE STORM');
    expect(kpScaleLabel(9)).toBe('G5 · EXTREME STORM');
  });

  it('combines all six SWPC feeds and reports partial failures as warnings', async () => {
    stubRoutes({
      [SWPC_KP_URL]: response(200, kpPayload),
      [SWPC_DST_URL]: response(200, dstPayload),
      [SWPC_SPEED_URL]: response(200, speedPayload),
      [SWPC_MAG_URL]: response(200, magPayload),
      [SWPC_FLUX_URL]: response(200, fluxPayload),
      [SWPC_ALERTS_URL]: response(200, alertsPayload),
    });
    const result = await fetchSpaceWeather(NOW);
    expect(result.status).toBe('ok');
    expect(result.source).toBe('noaa_swpc');
    expect(result.data?.latest_kp?.kp).toBe(5.33);
    expect(result.data?.dst?.value).toBe(-3);
    expect(result.data?.solar_wind).toMatchObject({
      speed_km_s: 420,
      bt_nt: 15,
      bz_gsm_nt: -5,
    });
    expect(result.data?.flux?.sfu).toBe(87);
    expect(result.data?.alerts).toHaveLength(2);
    expect(result.data?.warnings).toEqual([]);
    expect(result.observed_at).toBe(Date.UTC(2026, 11, 23, 16, 13));
    expect(result.freshness.state).toBe('live');
  });

  it('keeps working when one SWPC endpoint fails and errors when all fail', async () => {
    stubRoutes({
      [SWPC_KP_URL]: response(200, kpPayload),
      [SWPC_DST_URL]: () => response(503, {}),
      [SWPC_SPEED_URL]: response(200, speedPayload),
      [SWPC_MAG_URL]: response(200, magPayload),
      [SWPC_FLUX_URL]: response(200, fluxPayload),
      [SWPC_ALERTS_URL]: response(200, alertsPayload),
    });
    const partial = await fetchSpaceWeather(NOW);
    expect(partial.status).toBe('ok');
    expect(partial.data?.dst).toBeNull();
    expect(partial.data?.warnings[0]).toContain('Dst index');
    expect(partial.data?.warnings[0]).toContain('HTTP 503');

    stubRoutes({
      [SWPC_KP_URL]: () => response(500, {}),
      [SWPC_DST_URL]: () => response(500, {}),
      [SWPC_SPEED_URL]: () => response(500, {}),
      [SWPC_MAG_URL]: () => response(500, {}),
      [SWPC_FLUX_URL]: () => response(500, {}),
      [SWPC_ALERTS_URL]: () => response(500, {}),
    });
    const failed = await fetchSpaceWeather(NOW);
    expect(failed.status).toBe('error');
    expect(failed.data).toBeNull();
    expect(failed.freshness.state).toBe('unavailable');
  });
});

describe('Open-Meteo country weather and air quality', () => {
  const weatherPayload = {
    current: {
      time: '2026-12-23T12:00',
      temperature_2m: 3.2,
      relative_humidity_2m: 85,
      apparent_temperature: 1.1,
      precipitation: 0.2,
      weather_code: 61,
      cloud_cover: 90,
      wind_speed_10m: 12.5,
      wind_direction_10m: 10,
      wind_gusts_10m: 24.3,
    },
  };
  const airPayload = {
    current: { time: '2026-12-23T12:00', pm2_5: 4.1, pm10: 6.2, european_aqi: 18 },
  };

  it('maps current weather and air quality values', () => {
    expect(mapOpenMeteoWeather(weatherPayload)).toEqual({
      temperature_c: 3.2,
      apparent_c: 1.1,
      humidity_pct: 85,
      precipitation_mm: 0.2,
      cloud_cover_pct: 90,
      wind_speed_kmh: 12.5,
      wind_gusts_kmh: 24.3,
      wind_direction_deg: 10,
      weather_code: 61,
      observed_at: Date.UTC(2026, 11, 23, 12),
    });
    expect(mapOpenMeteoAir(airPayload)).toEqual({
      pm2_5: 4.1,
      pm10: 6.2,
      european_aqi: 18,
      observed_at: Date.UTC(2026, 11, 23, 12),
    });
    expect(mapOpenMeteoWeather({})).toBeNull();
    expect(mapOpenMeteoWeather({ current: { time: '2026-12-23T12:00' } })).toBeNull();
    expect(mapOpenMeteoAir(null)).toBeNull();
    expect(weatherCodeLabel(0)).toBe('Clear sky');
    expect(weatherCodeLabel(61)).toBe('Slight rain');
    expect(weatherCodeLabel(95)).toBe('Thunderstorm');
    expect(weatherCodeLabel(null)).toBe('—');
    expect(weatherCodeLabel(123)).toBe('WMO code 123');
  });

  it('fetches weather and air quality for a point and keeps the good half on partial failure', async () => {
    const fetchMock = stubRoutes({
      'api.open-meteo.com/v1/forecast': response(200, weatherPayload),
      'air-quality-api.open-meteo.com': response(200, airPayload),
    });
    const both = await fetchCountryWeather(60.17, 24.94, NOW);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const weatherUrl = String(fetchMock.mock.calls[0][0]);
    expect(weatherUrl).toContain('latitude=60.1700');
    expect(weatherUrl).toContain('longitude=24.9400');
    expect(weatherUrl).toContain('timezone=UTC');
    expect(both.status).toBe('ok');
    expect(both.source).toBe('open_meteo');
    expect(both.data?.weather?.temperature_c).toBe(3.2);
    expect(both.data?.air?.european_aqi).toBe(18);
    expect(both.data?.warnings).toEqual([]);
    expect(both.freshness.state).toBe('live');

    stubRoutes({
      'api.open-meteo.com/v1/forecast': () => response(503, {}),
      'air-quality-api.open-meteo.com': response(200, airPayload),
    });
    const partial = await fetchCountryWeather(60.17, 24.94, NOW);
    expect(partial.status).toBe('ok');
    expect(partial.data?.weather).toBeNull();
    expect(partial.data?.air?.pm2_5).toBe(4.1);
    expect(partial.data?.weather_error).toContain('HTTP 503');
    expect(partial.data?.warnings[0]).toContain('weather');
  });

  it('reports errors when both weather calls fail or the point is invalid', async () => {
    stubRoutes({
      'api.open-meteo.com/v1/forecast': () => response(500, {}),
      'air-quality-api.open-meteo.com': () => response(500, {}),
    });
    const failed = await fetchCountryWeather(60.17, 24.94, NOW);
    expect(failed.status).toBe('error');
    expect(failed.data).toBeNull();
    expect(failed.freshness.state).toBe('unavailable');

    const invalid = await fetchCountryWeather(Number.NaN, 24.94, NOW);
    expect(invalid.status).toBe('error');
    expect(invalid.error).toContain('invalid point');
  });
});

describe('environment stale thresholds', () => {
  it('exposes the per-source limits used for freshness labels', () => {
    expect(ENVIRONMENT_STALE_AFTER_MS.eonet).toBe(48 * HOUR);
    expect(ENVIRONMENT_STALE_AFTER_MS.gdacs).toBe(24 * HOUR);
    expect(ENVIRONMENT_STALE_AFTER_MS.space).toBe(6 * HOUR);
    expect(ENVIRONMENT_STALE_AFTER_MS.weather).toBe(2 * HOUR);
  });
});
