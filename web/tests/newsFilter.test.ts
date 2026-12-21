import { describe, expect, it } from 'vitest';
import {
  ALL_NEWS_SOURCES,
  filterNewsByQuery,
  filterNewsBySource,
  filterNewsItems,
  newsItemMatches,
  newsSourceIds,
  normalizeNewsQuery,
} from '../src/lib/newsFilter';
import type { SnapshotLocalNewsItem, SnapshotNewsItem } from '../src/lib/marketLive';

function item(overrides: Partial<SnapshotNewsItem> & { id: string }): SnapshotNewsItem {
  return {
    source_id: 'bbc',
    source: 'BBC News',
    title: 'Headline',
    url: null,
    domain: null,
    published_at: null,
    country: null,
    language: null,
    ...overrides,
  };
}

function local(overrides: Partial<SnapshotLocalNewsItem> & { id: string }): SnapshotLocalNewsItem {
  return {
    source_id: 'local',
    source: 'Google News',
    title: 'Local headline',
    url: null,
    domain: null,
    published_at: null,
    country: 'Germany',
    country_code: 'DE',
    language: 'de',
    ...overrides,
  };
}

const WORLD: SnapshotNewsItem[] = [
  item({
    id: 'fed:1',
    source_id: 'fed',
    source: 'Federal Reserve',
    title: 'Federal Reserve issues FOMC statement',
    domain: 'federalreserve.gov',
  }),
  item({
    id: 'bbc:1',
    source_id: 'bbc',
    source: 'BBC News',
    title: 'Ceasefire talks resume in Geneva',
    domain: 'bbc.co.uk',
  }),
  item({
    id: 'gdelt:1',
    source_id: 'gdelt',
    source: 'GDELT',
    title: 'Port strike enters second week',
    domain: null,
  }),
];

describe('news query normalization', () => {
  it('trims, lowercases and treats blank input as no query', () => {
    expect(normalizeNewsQuery('  FOMC  ')).toBe('fomc');
    expect(normalizeNewsQuery('   ')).toBe('');
    expect(normalizeNewsQuery('')).toBe('');
  });
});

describe('headline query filtering', () => {
  it('returns every item in order for an empty or whitespace query', () => {
    expect(filterNewsByQuery(WORLD, '').map((row) => row.id)).toEqual([
      'fed:1',
      'bbc:1',
      'gdelt:1',
    ]);
    expect(filterNewsByQuery(WORLD, '   ').map((row) => row.id)).toEqual([
      'fed:1',
      'bbc:1',
      'gdelt:1',
    ]);
    expect(filterNewsByQuery([], 'anything')).toEqual([]);
  });

  it('matches the title case-insensitively', () => {
    expect(filterNewsByQuery(WORLD, 'fomc').map((row) => row.id)).toEqual(['fed:1']);
    expect(filterNewsByQuery(WORLD, '  CEASEFIRE ').map((row) => row.id)).toEqual(['bbc:1']);
  });

  it('matches the source label and the domain', () => {
    expect(filterNewsByQuery(WORLD, 'bbc news').map((row) => row.id)).toEqual(['bbc:1']);
    expect(filterNewsByQuery(WORLD, 'federalreserve.gov').map((row) => row.id)).toEqual(['fed:1']);
    expect(filterNewsByQuery(WORLD, 'GDELT').map((row) => row.id)).toEqual(['gdelt:1']);
  });

  it('returns no rows when nothing matches', () => {
    expect(filterNewsByQuery(WORLD, 'zzzz-no-match')).toEqual([]);
    expect(newsItemMatches(WORLD[2], 'bbc')).toBe(false);
  });

  it('filters local country headlines by query too', () => {
    const DE = [
      local({ id: 'local:DE:1', title: 'Berliner Senat beschließt Haushalt', domain: 'tagesspiegel.de' }),
      local({ id: 'local:DE:2', title: 'Bundesliga: Union gewinnt', domain: 'sportschau.de' }),
    ];
    expect(filterNewsByQuery(DE, 'BERLIN').map((row) => row.id)).toEqual(['local:DE:1']);
    expect(filterNewsByQuery(DE, 'sportschau').map((row) => row.id)).toEqual(['local:DE:2']);
    expect(filterNewsByQuery(DE, 'united states')).toEqual([]);
  });
});

describe('headline source filtering', () => {
  it('keeps all items for ALL and filters by source id otherwise', () => {
    expect(filterNewsBySource(WORLD, ALL_NEWS_SOURCES).map((row) => row.id)).toEqual([
      'fed:1',
      'bbc:1',
      'gdelt:1',
    ]);
    expect(filterNewsBySource(WORLD, 'bbc').map((row) => row.id)).toEqual(['bbc:1']);
    expect(filterNewsBySource(WORLD, 'cnbc')).toEqual([]);
  });

  it('lists unique source ids in first-appearance order', () => {
    expect(newsSourceIds(WORLD)).toEqual(['fed', 'bbc', 'gdelt']);
    const repeated = [item({ id: 'a', source_id: 'bbc' }), item({ id: 'b', source_id: 'fed' }), item({ id: 'c', source_id: 'bbc' })];
    expect(newsSourceIds(repeated)).toEqual(['bbc', 'fed']);
    expect(newsSourceIds([])).toEqual([]);
  });

  it('combines query and source filters for the world list', () => {
    expect(filterNewsItems(WORLD, 'ceasefire', 'bbc').map((row) => row.id)).toEqual(['bbc:1']);
    expect(filterNewsItems(WORLD, 'ceasefire', 'fed')).toEqual([]);
    expect(filterNewsItems(WORLD, '', 'fed').map((row) => row.id)).toEqual(['fed:1']);
    expect(filterNewsItems(WORLD, '', ALL_NEWS_SOURCES)).toHaveLength(3);
  });
});
