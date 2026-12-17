import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  getOverview,
  mapIodaOutageEvents,
  mapIodaSignalSeries,
  risAnnouncementToBgpEvent,
  shiftDemoTimestamps,
} from '../src/lib/api';

function stubFetch(status: number, body: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('gateway HTTP client errors', () => {
  it('summarises HTML error bodies instead of dumping markup into banners', async () => {
    stubFetch(404, '<!DOCTYPE html><html><head><title>404</title></head><body>Not Found</body></html>');
    const error = await getOverview().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).toContain('non-JSON');
    expect((error as Error).message).not.toContain('<!DOCTYPE');
    expect((error as Error).message).not.toContain('<html');
  });

  it('passes through JSON gateway error messages', async () => {
    stubFetch(404, JSON.stringify({ error: 'boom' }));
    await expect(getOverview()).rejects.toThrow('HTTP 404: boom');
  });
});

describe('static demo snapshot timestamps', () => {
  const BASE = 1_765_000_000_000;
  const NOW = BASE + 86_400_000;

  function snapshot() {
    return {
      generated_at: BASE,
      data_state: 'live',
      feed: { last_fetched_at: BASE, latest_observation_at: BASE - 3_600_000, schema_version: 1, source: 'synthetic_test_fixture', stale_after_ms: 3_600_000 },
      series: [
        {
          series_key: 'attacks.layer7.requests.global',
          points: [
            { ts: BASE - 3_600_000, value: 1000 },
            { ts: BASE, value: 5000 },
          ],
          observed_at: BASE,
          fetched_at: BASE,
          last_updated: BASE,
        },
      ],
      anomalies: [{ id: 'a1', ts: BASE, detected_at: BASE + 5 }],
      provenance: [{ kind: 'series', fetched_at: BASE, observed_at: BASE - 5 }],
      outages: [{ id: 'o1', start_date: '2026-12-17T00:00:00Z' }],
    };
  }

  it('shifts every epoch-ms field by one shared delta without mutating the input', () => {
    const raw = snapshot();
    const shifted = shiftDemoTimestamps(raw, NOW) as ReturnType<typeof snapshot>;
    expect(shifted.generated_at).toBe(NOW);
    expect(shifted.feed.last_fetched_at).toBe(NOW);
    expect(shifted.feed.latest_observation_at).toBe(NOW - 3_600_000);
    expect(shifted.series[0].points[0].ts).toBe(NOW - 3_600_000);
    expect(shifted.series[0].points[1].value).toBe(5000);
    expect(shifted.series[0].last_updated).toBe(NOW);
    expect(shifted.anomalies[0].detected_at).toBe(NOW + 5);
    expect(shifted.provenance[0].observed_at).toBe(NOW - 5);
    // ISO-string annotation dates and the original object stay untouched.
    expect(shifted.outages[0].start_date).toBe('2026-12-17T00:00:00Z');
    expect(raw.generated_at).toBe(BASE);
    expect(raw.series[0].points[1].ts).toBe(BASE);
  });

  it('returns snapshots without a usable generated_at unchanged', () => {
    expect(shiftDemoTimestamps({ hello: 'world' }, NOW)).toEqual({ hello: 'world' });
    expect(shiftDemoTimestamps(null, NOW)).toBeNull();
  });
});

describe('live public-API mappers (IODA / RIS Live)', () => {
  it('maps an IODA signals response to timestamped points, dropping nulls', () => {
    const raw = {
      data: [
        [
          {
            entityCode: 'US',
            entityName: 'United States',
            datasource: 'bgp',
            from: 1_000,
            step: 3_600,
            values: [10, null, 30],
          },
        ],
      ],
    };
    const series = mapIodaSignalSeries(raw, 'US', 'United States', 9_999_999);
    expect(series?.series_key).toBe('ioda.bgp.visibility.us');
    expect(series?.source).toBe('ioda');
    expect(series?.points).toEqual([
      { ts: 1_000_000, value: 10 },
      { ts: 8_200_000, value: 30 },
    ]);
    expect(mapIodaSignalSeries(raw, 'JP', 'Japan', 0)).toBeNull();
    expect(mapIodaSignalSeries({ data: [] }, 'US', 'United States', 0)).toBeNull();
  });

  it('aggregates IODA events into geo shares and outage rows, dropping unmapped countries from geo only', () => {
    const raw = {
      data: [
        { location: 'country/BW', location_name: 'Botswana', start: 1_700_000_000, duration: 3_600, score: 100, datasource: 'bgp', method: 'median' },
        { location: 'country/PF', location_name: 'French Polynesia', start: 1_700_000_000, duration: 7_200, score: 300, datasource: 'ping-slash24', method: 'median' },
        { location: 'country/SG', location_name: 'Singapore', start: 1_700_000_000, duration: 3_600, score: 9_999, datasource: 'bgp', method: 'median' },
        { location: 'country/XX', start: 'nope', score: 5 },
      ],
    };
    const centroids = new Map([
      ['BW', { name: 'Botswana', lat: -22, lon: 24 }],
      ['PF', { name: 'French Polynesia', lat: -15, lon: -140 }],
    ]);
    const { geo, outages } = mapIodaOutageEvents(raw, centroids);
    // SG has the biggest score but no label point in the committed dataset:
    // excluded from geo shares (no invented coordinates), kept in outages.
    expect(geo.map((g) => g.cc)).toEqual(['PF', 'BW']);
    expect(geo[0].value).toBeCloseTo(75);
    expect(geo[1].value).toBeCloseTo(25);
    expect(outages[0].locations).toEqual(['SG']);
    expect(outages[0].start_date).toBe(new Date(1_700_000_000_000).toISOString());
    expect(outages[0].end_date).toBe(new Date(1_700_003_600_000).toISOString());
    expect(outages[0].data_source).toBe('ioda');
  });

  it('maps RIS Live UPDATE announcements and rejects non-announcements', () => {
    const event = risAnnouncementToBgpEvent({
      type: 'UPDATE',
      id: 'peer-1',
      host: 'rrc21.ripe.net',
      peer_asn: '15547',
      timestamp: 1_700_000_000,
      path: [15547, 174, 3356],
      announcements: [{ prefixes: ['185.194.173.0/24'] }, { prefixes: ['203.0.113.0/24', '198.51.100.0/24'] }],
    });
    expect(event?.prefixes).toEqual(['185.194.173.0/24', '203.0.113.0/24', '198.51.100.0/24']);
    expect(event?.origin_asns).toEqual([3356]);
    expect(event?.start_time).toBe(new Date(1_700_000_000_000).toISOString());
    expect(risAnnouncementToBgpEvent({ type: 'KEEPALIVE' })).toBeNull();
    expect(risAnnouncementToBgpEvent({ type: 'UPDATE', announcements: [] })).toBeNull();
    expect(risAnnouncementToBgpEvent(null)).toBeNull();
  });
});
