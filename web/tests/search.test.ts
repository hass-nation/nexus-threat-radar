import { describe, expect, it } from 'vitest';
import type { ChokepointTransit, EarthquakeEvent, MarketSnapshot } from '../src/lib/marketLive';
import {
  clipLabel,
  matchChokepoints,
  matchCountries,
  matchNews,
  matchQuakes,
  searchableCountries,
} from '../src/lib/search';

const COUNTRIES = [
  { cc: 'DE', name: 'Germany' },
  { cc: 'FR', name: 'France' },
  { cc: 'US', name: 'United States' },
  { cc: 'CN', name: 'China' },
  { cc: 'JP', name: 'Japan' },
];

function snapshot(): MarketSnapshot {
  return {
    schema_version: 1,
    fetched_at: 1,
    checked_at: 1,
    notice: 'snapshot',
    news: [
      {
        id: 'fed:1',
        source_id: 'fed',
        source: 'Federal Reserve',
        title: 'Federal Reserve holds rates steady',
        url: 'https://example.org/fed-1',
        domain: 'federalreserve.gov',
        published_at: 10,
        country: 'United States',
        language: 'English',
      },
      {
        id: 'bbc:1',
        source_id: 'bbc',
        source: 'BBC News',
        title: 'Oil prices rise after OPEC meeting',
        url: 'https://example.org/bbc-1',
        domain: 'bbc.co.uk',
        published_at: 11,
        country: null,
        language: 'English',
      },
    ],
    local_news: [
      {
        id: 'local:DE:1',
        source_id: 'local',
        source: 'Google News',
        title: 'Berlin transit strike ends',
        url: 'https://example.org/de-1',
        domain: 'tagesspiegel.de',
        published_at: 12,
        country: 'Germany',
        country_code: 'DE',
        language: 'de',
      },
      {
        id: 'local:DE:2',
        source_id: 'local',
        source: 'Google News',
        title: 'Oil prices lift DAX',
        url: 'https://example.org/de-2',
        domain: 'handelsblatt.de',
        published_at: 13,
        country: 'Germany',
        country_code: 'DE',
        language: 'de',
      },
    ],
    quotes: [],
    sources: {},
  };
}

describe('matchCountries', () => {
  it('returns nothing for an empty query', () => {
    expect(matchCountries(COUNTRIES, '')).toEqual([]);
  });

  it('ranks an exact ISO code first', () => {
    expect(matchCountries(COUNTRIES, 'de')[0]).toEqual({ cc: 'DE', name: 'Germany' });
    expect(matchCountries(COUNTRIES, 'us')[0]).toEqual({ cc: 'US', name: 'United States' });
  });

  it('matches names and respects the limit', () => {
    expect(matchCountries(COUNTRIES, 'germ', 3).map((c) => c.cc)).toEqual(['DE']);
    expect(matchCountries(COUNTRIES, 'an', 2)).toHaveLength(2);
  });

  it('exposes the bundled Natural Earth countries with ISO codes', () => {
    const all = searchableCountries();
    expect(all.length).toBeGreaterThan(200);
    expect(all.some((c) => c.cc === 'DE' && c.name.length > 0)).toBe(true);
    expect(all.every((c) => /^[A-Z]{2}$/.test(c.cc))).toBe(true);
  });
});

describe('matchNews', () => {
  it('ignores one-character queries and empty snapshots', () => {
    expect(matchNews(snapshot(), 'o')).toEqual([]);
    expect(matchNews(null, 'oil')).toEqual([]);
  });

  it('finds local and world headlines by title or domain', () => {
    const oil = matchNews(snapshot(), 'oil', 6);
    expect(oil.length).toBeGreaterThanOrEqual(2);
    expect(oil.every((item) => /oil/i.test(`${item.title} ${item.domain}`))).toBe(true);
    expect(oil.some((item) => item.id === 'local:DE:2')).toBe(true);
    expect(oil.some((item) => item.id === 'bbc:1')).toBe(true);
    expect(matchNews(snapshot(), 'tagesspiegel', 6)[0].id).toBe('local:DE:1');
  });

  it('dedupes identical urls and respects the limit', () => {
    const snap = snapshot();
    snap.news.push({ ...snap.news[0], id: 'dup', title: 'Federal Reserve duplicate' });
    const hits = matchNews(snap, 'federal', 1);
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe('fed:1');
  });
});

describe('matchChokepoints and matchQuakes', () => {
  const chokes: ChokepointTransit[] = [
    {
      portid: 'chokepoint1',
      portname: 'Strait of Hormuz',
      date: '2026-12-20',
      observed_at: 1,
      tanker_transits: 40,
      cargo_transits: 10,
      total_transits: 50,
      tanker_capacity: null,
      lat: 26,
      lon: 56,
    },
    {
      portid: 'chokepoint4',
      portname: 'Suez Canal',
      date: '2026-12-20',
      observed_at: 1,
      tanker_transits: 20,
      cargo_transits: 30,
      total_transits: 50,
      tanker_capacity: null,
      lat: 30,
      lon: 32,
    },
  ];
  const quakes: EarthquakeEvent[] = [
    {
      id: 'q1',
      magnitude: 5.2,
      place: '20 km SSW of Hualien, Taiwan',
      time: 100,
      lat: 23.8,
      lon: 121.6,
      depth_km: 12,
      tsunami: false,
      url: 'https://earthquake.usgs.gov/q1',
    },
    {
      id: 'q2',
      magnitude: 4.8,
      place: 'Fiji region',
      time: 90,
      lat: -18,
      lon: 178,
      depth_km: 500,
      tsunami: false,
      url: null,
    },
  ];

  it('matches chokepoints by name', () => {
    expect(matchChokepoints(chokes, 'hormuz').map((row) => row.portid)).toEqual(['chokepoint1']);
    expect(matchChokepoints(chokes, 'suez')[0].portid).toBe('chokepoint4');
    expect(matchChokepoints(chokes, '')).toEqual([]);
  });

  it('matches earthquakes by place', () => {
    expect(matchQuakes(quakes, 'taiwan').map((row) => row.id)).toEqual(['q1']);
    expect(matchQuakes(quakes, 'fiji')[0].id).toBe('q2');
    expect(matchQuakes(quakes, 'nonexistent')).toEqual([]);
  });
});

describe('clipLabel', () => {
  it('keeps short text and trims long text without inventing content', () => {
    expect(clipLabel('  Oil   prices rise ')).toBe('Oil prices rise');
    const long = clipLabel('a'.repeat(200), 20);
    expect(long.length).toBeLessThanOrEqual(20);
    expect(long.endsWith('…')).toBe(true);
  });
});
