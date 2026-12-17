import { describe, expect, it } from 'vitest';
import {
  fmtAge,
  fmtUtcCompact,
  formatBytes,
  formatDeltaPct,
  formatValue,
  isHttpUrl,
  normalizeOverview,
  parseTimeMs,
  summarizeBgpEvent,
} from '../src/lib/format';
import { readOnlySqlError } from '../src/lib/sqlGuard';
import { filterActions, fuzzyScore } from '../src/lib/palette';

describe('formatters', () => {
  it('formats units returned by the API without inventing precision', () => {
    expect(formatBytes(1536)).toBe('1.5 KiB');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatValue(1536, 'bytes')).toBe('1.5 KiB');
    expect(formatValue(12.345, '%')).toBe('12.35%');
    expect(formatValue(1234, 'requests')).toBe('1.23K requests');
    expect(formatValue(Number.NaN, 'requests')).toBe('—');
  });

  it('formats UTC clocks and ages deterministically', () => {
    expect(fmtUtcCompact(Date.UTC(2026, 11, 17, 13, 5))).toBe('17 DEC 13:05 UTC');
    expect(fmtAge(1_000_000, 1_042_000)).toBe('T-42s');
    expect(fmtAge(1_000_000, 1_180_000)).toBe('T-3m');
    expect(fmtAge(null, 1_180_000)).toBe('T-—');
    expect(Number.isFinite(parseTimeMs('2026-12-17T00:00:00Z'))).toBe(true);
    expect(parseTimeMs('not-a-time')).toBeNaN();
  });

  it('computes directional deltas with zero-baseline safety', () => {
    expect(formatDeltaPct(110, 100)).toEqual({ text: 'Δ +10%', direction: 'up' });
    expect(formatDeltaPct(90, 100)).toEqual({ text: 'Δ −10%', direction: 'down' });
    expect(formatDeltaPct(100, 100)).toEqual({ text: 'Δ ±0%', direction: 'flat' });
    expect(formatDeltaPct(5, 0)).toEqual({ text: 'Δ —', direction: 'none' });
  });
});

describe('URL allowlist at the normalization boundary', () => {
  it('accepts only http(s) URLs (render sites guard hrefs with the same check)', () => {
    expect(isHttpUrl('https://example.com/a')).toBe(true);
    expect(isHttpUrl('http://example.com')).toBe(true);
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpUrl('data:text/html;base64,x')).toBe(false);
    expect(isHttpUrl('//example.com/path')).toBe(false);
    expect(isHttpUrl(null)).toBe(false);
  });

  it('strips non-http(s) source/linked URLs during normalization', () => {
    const overview = normalizeOverview({
      data_state: 'live',
      generated_at: 0,
      series: [{ series_key: 'k', source_url: 'javascript:alert(1)', points: [] }],
      outages: [{ id: 'o1', linked_url: 'https://example.com/outage' }],
      provenance: [{ kind: 'geo', source_url: 'data:text/html;base64,x' }],
    });
    expect(overview.series[0].source_url).toBe('');
    expect(overview.outages[0].linked_url).toBe('https://example.com/outage');
    expect(overview.provenance[0].source_url).toBeNull();
  });
});

describe('BGP event summaries', () => {
  it('renders only fields present on the published event', () => {
    const summary = summarizeBgpEvent({
      event_category: 'hijack',
      hijacker_asn: 64512,
      prefixes: ['203.0.113.0/24'],
      confidence_score: 9,
      detected_ts: '2027-01-15T06:00:00Z',
    });
    expect(summary.category).toBe('hijack');
    expect(summary.title).toContain('HIJACK');
    expect(summary.title).toContain('2027-01-15T06:00:00Z');
    const labels = summary.lines.map((line) => line.label);
    expect(labels).toEqual(['ASN', 'PREFIX', 'CONFIDENCE', 'DETECTED']);
    expect(summary.lines.find((line) => line.label === 'ASN')?.value).toContain('hijacker AS64512');
    expect(summary.lines.find((line) => line.label === 'PREFIX')?.value).toBe('203.0.113.0/24');
    expect(labels).not.toContain('VICTIM');
  });

  it('handles an empty event without fabricating values', () => {
    const summary = summarizeBgpEvent({});
    expect(summary.category).toBe('bgp event');
    expect(summary.lines).toEqual([]);
    expect(summary.title).toBe('BGP EVENT');
  });
});

describe('local SQL read-only guard', () => {
  it('accepts analytical statements and rejects mutation', () => {
    expect(readOnlySqlError('SELECT * FROM series')).toBeNull();
    expect(readOnlySqlError('  -- comment\nWITH x AS (SELECT 1) SELECT * FROM x')).toBeNull();
    expect(readOnlySqlError('/* block */ SUMMARIZE series')).toBeNull();
    expect(readOnlySqlError('')).toBe('ENTER A SQL QUERY');
    expect(readOnlySqlError('DROP TABLE series')).toContain('READ-ONLY');
    expect(readOnlySqlError('INSERT INTO series VALUES (1)')).toContain('READ-ONLY');
    expect(readOnlySqlError('COPY series TO \'x.csv\'')).toContain('READ-ONLY');
  });
});

describe('command palette fuzzy matching', () => {
  it('ranks direct and contiguous matches ahead of scattered subsequences', () => {
    expect(fuzzyScore('', 'anything')).toBe(1);
    expect(fuzzyScore('globe', 'Focus globe observatory')).toBeGreaterThan(0);
    expect(fuzzyScore('globe', 'Focus globe observatory')).toBeGreaterThan(fuzzyScore('gob', 'Focus globe observatory'));
    expect(fuzzyScore('zzz', 'Focus globe observatory')).toBe(0);
  });

  it('filters and preserves declaration order for empty queries', () => {
    const actions = [
      { label: 'Focus globe observatory', group: 'NAVIGATE', keywords: 'earth camera' },
      { label: 'Open DuckDB-Wasm SQL console', group: 'ANALYSE', keywords: 'sql query' },
      { label: 'Run synthetic GPU benchmark', group: 'BENCHMARK', keywords: 'fps performance' },
    ];
    expect(filterActions(actions, '')).toHaveLength(3);
    expect(filterActions(actions, 'sql')[0].label).toBe('Open DuckDB-Wasm SQL console');
    expect(filterActions(actions, 'benchmark')[0].label).toBe('Run synthetic GPU benchmark');
    expect(filterActions(actions, 'nothing-matches-this')).toHaveLength(0);
  });
});
