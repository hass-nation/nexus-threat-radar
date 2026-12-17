import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ALERT_RULES,
  clampStaleSeconds,
  clampZThreshold,
  evaluateAlerts,
  parseAlertRules,
  type AlertRuleConfig,
} from '../src/lib/alerts';
import { modifiedZScore } from '../src/lib/stats';
import {
  SERIES_KEYS,
  emptyOverview,
  type Anomaly,
  type BgpEvent,
  type Outage,
  type Overview,
  type SeriesSnapshot,
} from '../src/lib/types';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

function makeSeries(key: string, values: number[], fetchedAt = NOW): SeriesSnapshot {
  const points = values.map((value, index) => ({
    ts: NOW - (values.length - 1 - index) * HOUR,
    value,
  }));
  return {
    series_key: key,
    kind: 'attack_l7',
    label: 'Fixture series',
    layer: 'L7',
    unit: 'requests',
    agg_interval: '1h',
    normalization: 'RAW_VALUES',
    points,
    observed_at: points[points.length - 1]?.ts ?? fetchedAt,
    fetched_at: fetchedAt,
    last_updated: fetchedAt,
    source: 'cloudflare_radar',
    source_url: 'https://example.invalid/radar',
    confidence: 5,
    date_start: '',
    date_end: '',
  };
}

function makeOverview(overrides: Partial<Overview> = {}): Overview {
  const base = emptyOverview(NOW);
  return {
    ...base,
    data_state: 'live',
    feed: { ...base.feed, last_fetched_at: NOW, latest_observation_at: NOW },
    ...overrides,
  };
}

function baselineOf24(): number[] {
  return Array.from({ length: 24 }, (_, index) => 100 + (index % 2) * 2);
}

function makeAnomaly(overrides: Partial<Anomaly> = {}): Anomaly {
  return {
    id: 'anomaly-1',
    series_key: SERIES_KEYS.l7,
    ts: NOW,
    observed: 500,
    baseline_median: 101,
    baseline_mad: 1,
    modified_z: 5.2,
    delta_pct: 395.05,
    severity: 'elevated',
    direction: 'above',
    method: 'modified_z_score_mad',
    window_size: 24,
    detected_at: NOW,
    ...overrides,
  };
}

function makeOutage(overrides: Partial<Outage> = {}): Outage {
  return {
    id: '550',
    event_type: 'OUTAGE',
    scope: 'Test region',
    description: null,
    locations: ['US'],
    asns: [64512],
    start_date: '2027-01-14T10:00:00Z',
    end_date: null,
    outage_cause: 'CABLE_CUT',
    outage_type: 'REGIONAL',
    data_source: 'ALL',
    linked_url: null,
    ...overrides,
  };
}

describe('local defensive alert evaluation', () => {
  it('detects a trailing-baseline outlier with the injected z engine', () => {
    const values = [...baselineOf24(), 500];
    const overview = makeOverview({ series: [makeSeries(SERIES_KEYS.l7, values)] });
    const seen: number[][] = [];
    const zEngine = vi.fn((sample: number[]) => {
      seen.push(sample);
      return modifiedZScore(sample);
    });

    const result = evaluateAlerts(overview, DEFAULT_ALERT_RULES, zEngine, NOW);

    expect(zEngine).toHaveBeenCalledTimes(1);
    expect(seen[0]).toHaveLength(25);
    expect(result.baselines).toHaveLength(1);
    expect(result.baselines[0].series_key).toBe(SERIES_KEYS.l7);
    expect(result.baselines[0].observed).toBe(500);
    expect(result.baselines[0].baseline_median).toBe(101);
    expect(result.baselines[0].baseline_mad).toBe(1);
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0].source).toBe('anomaly');
    expect(result.alerts[0].severity).toBe('critical');
    expect(result.alerts[0].id).toBe(`local:${SERIES_KEYS.l7}:${NOW}`);
    expect(result.alerts[0].rule).toContain('LOCAL MODIFIED-Z ENGINE');
  });

  it('respects the configured threshold and anomaly toggle', () => {
    const values = [...baselineOf24(), 500];
    const overview = makeOverview({ series: [makeSeries(SERIES_KEYS.l7, values)] });
    const moderate = vi.fn(() => 4.2);

    const triggered = evaluateAlerts(overview, { ...DEFAULT_ALERT_RULES, zThreshold: 3.5 }, moderate, NOW);
    expect(triggered.alerts).toHaveLength(1);
    expect(triggered.alerts[0].severity).toBe('watch');

    const filtered = evaluateAlerts(overview, { ...DEFAULT_ALERT_RULES, zThreshold: 5 }, moderate, NOW);
    expect(filtered.alerts).toHaveLength(0);
    expect(filtered.baselines).toHaveLength(1);

    const disabled = evaluateAlerts(
      overview,
      { ...DEFAULT_ALERT_RULES, anomalyEnabled: false, zThreshold: 1 },
      moderate,
      NOW,
    );
    expect(disabled.alerts).toHaveLength(0);
  });

  it('never emits an anomaly for a zero-MAD baseline', () => {
    const values = [...Array.from({ length: 24 }, () => 100), 500];
    const overview = makeOverview({ series: [makeSeries(SERIES_KEYS.l7, values)] });
    const result = evaluateAlerts(overview, DEFAULT_ALERT_RULES, modifiedZScore, NOW);
    expect(result.alerts).toHaveLength(0);
    expect(result.baselines).toHaveLength(0);
  });

  it('filters processor anomalies with the local threshold', () => {
    const overview = makeOverview({ anomalies: [makeAnomaly({ id: 'a1', modified_z: 5.2 })] });
    const included = evaluateAlerts(overview, DEFAULT_ALERT_RULES, modifiedZScore, NOW);
    expect(included.alerts.map((alert) => alert.id)).toContain('anomaly:a1');

    const excluded = evaluateAlerts(overview, { ...DEFAULT_ALERT_RULES, zThreshold: 6 }, modifiedZScore, NOW);
    expect(excluded.alerts).toHaveLength(0);
  });

  it('raises outage, BGP and staleness watches that can be disabled individually', () => {
    const staleFeed = { last_fetched_at: NOW - 2 * HOUR, latest_observation_at: NOW - 2 * HOUR };
    const events: BgpEvent[] = [
      {
        event_category: 'hijack',
        hijacker_asn: 64512,
        prefixes: ['203.0.113.0/24'],
        confidence_score: 9,
        detected_ts: '2027-01-15T06:00:00Z',
      },
    ];
    const overview = makeOverview({
      feed: { ...emptyOverview(NOW).feed, ...staleFeed },
      outages: [makeOutage()],
      bgp_events: events,
    });

    const all = evaluateAlerts(overview, DEFAULT_ALERT_RULES, modifiedZScore, NOW);
    const sources = all.alerts.map((alert) => alert.source).sort();
    expect(sources).toEqual(['bgp', 'outage', 'stale']);
    expect(all.alerts.find((alert) => alert.source === 'bgp')?.severity).toBe('critical');
    expect(all.alerts.find((alert) => alert.source === 'outage')?.detail).toContain('Cable Cut');

    const quiet: AlertRuleConfig = {
      ...DEFAULT_ALERT_RULES,
      outageEnabled: false,
      bgpEnabled: false,
      staleEnabled: false,
    };
    expect(evaluateAlerts(overview, quiet, modifiedZScore, NOW).alerts).toHaveLength(0);
  });

  it('labels IODA outages as IODA signals and times RIS events by start_time', () => {
    const overview = makeOverview({
      outages: [makeOutage({ data_source: 'ioda', outage_type: 'ioda_outage_event' })],
      bgp_events: [
        {
          id: 'ris-1',
          event_category: 'announcement',
          start_time: new Date(NOW - 60_000).toISOString(),
          prefixes: ['203.0.113.0/24'],
          source: 'ripe_ris_live',
        },
      ],
    });
    const result = evaluateAlerts(overview, DEFAULT_ALERT_RULES, modifiedZScore, NOW);
    const outageAlert = result.alerts.find((alert) => alert.source === 'outage');
    expect(outageAlert?.title).toContain('IODA OUTAGE SIGNAL');
    expect(outageAlert?.rule).toBe('IODA OUTAGE WATCH');
    const bgpAlert = result.alerts.find((alert) => alert.source === 'bgp');
    expect(bgpAlert?.ts).toBe(NOW - 60_000);
  });

  it('ignores staleness when the feed timestamp matches the local limit', () => {
    const overview = makeOverview();
    const result = evaluateAlerts(
      overview,
      { ...DEFAULT_ALERT_RULES, staleSeconds: 60 },
      modifiedZScore,
      NOW,
    );
    expect(result.alerts).toHaveLength(0);
  });
});

describe('alert rule parsing and clamping', () => {
  it('clamps persisted values into safe ranges and falls back on malformed input', () => {
    expect(clampZThreshold(50)).toBe(10);
    expect(clampZThreshold(-4)).toBe(1);
    expect(clampZThreshold(Number.NaN)).toBe(3.5);
    expect(clampStaleSeconds(5)).toBe(60);
    expect(clampStaleSeconds(10_000_000)).toBe(86_400);

    const parsed = parseAlertRules(
      JSON.stringify({
        zThreshold: 99,
        staleSeconds: 2,
        anomalyEnabled: false,
        outageEnabled: false,
        bgpEnabled: true,
        staleEnabled: false,
      }),
    );
    expect(parsed).toEqual({
      zThreshold: 10,
      staleSeconds: 60,
      anomalyEnabled: false,
      outageEnabled: false,
      bgpEnabled: true,
      staleEnabled: false,
    });

    expect(parseAlertRules('{not json')).toEqual(DEFAULT_ALERT_RULES);
    expect(parseAlertRules(null)).toEqual(DEFAULT_ALERT_RULES);
  });
});
