import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, getOverview, shiftDemoTimestamps } from '../src/lib/api';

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
