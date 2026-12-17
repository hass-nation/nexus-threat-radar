import { describe, expect, it } from 'vitest';
import {
  buildReplayFrames,
  buildReplayProvenance,
  clampReplayCursor,
  overviewFromReplayFrame,
} from '../src/lib/replay';
import {
  SERIES_KEYS,
  type Anomaly,
  type Flow,
  type GeoDensity,
  type ReplayRow,
  type SeriesSnapshot,
} from '../src/lib/types';

const T0 = 1_700_000_000_000;

function series(key: string, values: number[], fetchedAt: number): SeriesSnapshot {
  const points = values.map((value, index) => ({ ts: T0 + index * 3_600_000, value }));
  return {
    series_key: key,
    kind: 'attack_l7',
    label: 'Replay fixture',
    layer: 'L7',
    unit: 'requests',
    agg_interval: '1h',
    normalization: 'RAW_VALUES',
    points,
    observed_at: points[points.length - 1].ts,
    fetched_at: fetchedAt,
    last_updated: fetchedAt,
    source: 'cloudflare_radar',
    source_url: 'https://example.invalid/radar',
    confidence: 5,
    date_start: '',
    date_end: '',
  };
}

function geo(cc: string, value: number): GeoDensity {
  return {
    cc,
    name: 'Fixtureland',
    layer: 'L7',
    direction: 'origin',
    value,
    unit: '%',
    lat: 10,
    lon: 20,
    h3_r2: '82a107fffffffff',
    h3_r3: '83a107fffffffff',
    h3_r4: '84a107fffffffff',
  };
}

function flow(origin: string, target: string, value: number): Flow {
  return {
    layer: 'L7',
    origin_cc: origin,
    origin_name: 'Origin',
    target_cc: target,
    target_name: 'Target',
    value,
    unit: '%',
    origin_lat: 10,
    origin_lon: 20,
    target_lat: 30,
    target_lon: 40,
  };
}

function anomaly(id: string, ts: number): Anomaly {
  return {
    id,
    series_key: SERIES_KEYS.l7,
    ts,
    observed: 500,
    baseline_median: 100,
    baseline_mad: 10,
    modified_z: 6,
    delta_pct: 400,
    severity: 'critical',
    direction: 'above',
    method: 'modified_z_score_mad',
    window_size: 24,
    detected_at: ts + 1,
  };
}

function row(partial: ReplayRow): ReplayRow {
  return partial;
}

describe('historical replay timeline', () => {
  const rows: ReplayRow[] = [
    row({
      kind: 'series',
      scope: SERIES_KEYS.l7,
      observed_at: T0 + 3_600_000,
      fetched_at: T0 + 1_000,
      payload: series(SERIES_KEYS.l7, [100, 120], T0 + 1_000),
    }),
    row({
      kind: 'geo',
      scope: 'global',
      observed_at: T0 + 3_600_000,
      fetched_at: T0 + 1_000,
      payload: [geo('US', 12.5)],
    }),
    row({
      kind: 'unknown_kind',
      scope: 'global',
      observed_at: T0 + 3_600_000,
      fetched_at: T0 + 1_000,
      payload: { ignored: true },
    }),
    row({
      kind: 'series',
      scope: SERIES_KEYS.l7,
      observed_at: T0 + 7_200_000,
      fetched_at: T0 + 2_000,
      payload: series(SERIES_KEYS.l7, [100, 120, 500], T0 + 2_000),
    }),
    row({
      kind: 'flows',
      scope: 'global',
      observed_at: T0 + 7_200_000,
      fetched_at: T0 + 2_000,
      payload: [flow('US', 'FR', 4.2)],
    }),
    row({
      kind: 'anomalies',
      scope: `${SERIES_KEYS.l7}:${T0 + 7_200_000}`,
      observed_at: T0 + 7_200_000,
      fetched_at: T0 + 2_000,
      payload: anomaly('a1', T0 + 7_200_000),
    }),
  ];

  it('groups rows by fetch time into cumulative frames in ascending order', () => {
    const frames = buildReplayFrames([...rows].reverse());
    expect(frames).toHaveLength(2);

    const [first, second] = frames;
    expect(first.fetched_at).toBe(T0 + 1_000);
    expect(first.row_count).toBe(3);
    expect(first.state.series).toHaveLength(1);
    expect(first.state.series[0].points).toHaveLength(2);
    expect(first.state.geo).toHaveLength(1);
    expect(first.state.geo[0].cc).toBe('US');
    expect(first.state.flows).toHaveLength(0);
    expect(first.state.anomalies).toHaveLength(0);

    expect(second.fetched_at).toBe(T0 + 2_000);
    expect(second.row_count).toBe(3);
    expect(second.state.series).toHaveLength(1);
    expect(second.state.series[0].points).toHaveLength(3);
    expect(second.state.geo).toHaveLength(1);
    expect(second.state.flows).toHaveLength(1);
    expect(second.state.flows[0].target_cc).toBe('FR');
    expect(second.state.anomalies.map((item) => item.id)).toEqual(['a1']);
    expect(second.observed_at).toBe(T0 + 7_200_000);
  });

  it('replaces array kinds and keeps series keys unique when a new snapshot arrives', () => {
    const later = buildReplayFrames([
      row({
        kind: 'geo',
        scope: 'global',
        observed_at: T0,
        fetched_at: T0 + 100,
        payload: [geo('US', 9), geo('DE', 8)],
      }),
      row({
        kind: 'geo',
        scope: 'global',
        observed_at: T0 + 60_000,
        fetched_at: T0 + 200,
        payload: [geo('FR', 7)],
      }),
    ]);
    expect(later).toHaveLength(2);
    expect(later[0].state.geo.map((item) => item.cc)).toEqual(['US', 'DE']);
    expect(later[1].state.geo.map((item) => item.cc)).toEqual(['FR']);
  });

  it('ignores malformed timestamps and returns no frames for empty input', () => {
    expect(buildReplayFrames([])).toHaveLength(0);
    expect(
      buildReplayFrames([
        row({ kind: 'geo', scope: 'global', observed_at: NaN, fetched_at: NaN, payload: [] }),
        row({ kind: 'geo', scope: 'global', observed_at: 0, fetched_at: 0, payload: [] }),
        row({ kind: '', scope: 'global', observed_at: T0, fetched_at: T0, payload: [] }),
      ]),
    ).toHaveLength(0);
  });

  it('clamps replay cursors safely', () => {
    expect(clampReplayCursor(-5, 3)).toBe(0);
    expect(clampReplayCursor(1.9, 3)).toBe(1);
    expect(clampReplayCursor(99, 3)).toBe(2);
    expect(clampReplayCursor(2, 0)).toBe(0);
    expect(clampReplayCursor(Number.NaN, 4)).toBe(0);
  });

  it('composes an explicitly replay-backed overview and provenance', () => {
    const frames = buildReplayFrames(rows);
    const frame = frames[1];
    const replayOverview = overviewFromReplayFrame(frame, null);
    expect(replayOverview.data_state).toBe('live');
    expect(replayOverview.feed.last_fetched_at).toBe(T0 + 2_000);
    expect(replayOverview.feed.latest_observation_at).toBe(T0 + 7_200_000);
    expect(replayOverview.series).toHaveLength(1);
    expect(replayOverview.flows).toHaveLength(1);
    expect(replayOverview.anomalies).toHaveLength(1);
    expect(replayOverview.provenance.map((item) => item.kind)).toEqual([
      'series',
      'geo',
      'flows',
      'anomalies',
    ]);

    const provenance = buildReplayProvenance(frame, null);
    expect(provenance.find((item) => item.kind === 'series')?.source_url).toBe('https://example.invalid/radar');
    expect(provenance.find((item) => item.kind === 'flows')?.fetched_at).toBe(T0 + 2_000);
  });
});
