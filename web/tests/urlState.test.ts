import { describe, expect, it } from 'vitest';
import { DEFAULT_ALERT_RULES } from '../src/lib/alerts';
import { MAP_HEIGHT, MAP_WIDTH } from '../src/lib/worldMap';
import {
  buildUrlSearch,
  isTerminalHistoryEntry,
  parseCameraParam,
  parseMapParam,
  parseRulesParam,
  parseUrlState,
  RIGHT_TABS,
  screenFromSearch,
} from '../src/lib/urlState';

const EMPTY = {
  country: null,
  tab: null,
  screen: null,
  lookup: null,
  view: null,
  chokepoints: null,
  quakes: null,
  vessels: null,
  hazards: null,
  map: null,
  globe: null,
  compare: null,
  rules: null,
  query: null,
  source: null,
};

describe('parseUrlState', () => {
  it('returns null state for an empty query string', () => {
    expect(parseUrlState('')).toEqual(EMPTY);
  });

  it('accepts a valid country code and uppercases it', () => {
    expect(parseUrlState('?country=de')).toMatchObject({ country: 'DE', tab: null });
    expect(parseUrlState('?country=fr&tab=news')).toMatchObject({ country: 'FR', tab: 'news' });
  });

  it('ignores an invalid country code', () => {
    expect(parseUrlState('?country=DEU').country).toBeNull();
    expect(parseUrlState('?country=D1').country).toBeNull();
    expect(parseUrlState('?country=').country).toBeNull();
  });

  it('ignores an invalid tab', () => {
    expect(parseUrlState('?tab=unknown').tab).toBeNull();
    expect(parseUrlState('?tab=').tab).toBeNull();
  });

  it('accepts every known tab', () => {
    for (const tab of RIGHT_TABS) {
      expect(parseUrlState(`?tab=${tab}`).tab).toBe(tab);
    }
    expect(RIGHT_TABS).not.toContain('terminal');
  });

  it('opens the terminal screen from ?screen=terminal and the legacy ?tab=terminal alias', () => {
    expect(parseUrlState('?screen=terminal')).toMatchObject({ screen: 'terminal', tab: null });
    expect(parseUrlState('?screen=TERMINAL')).toMatchObject({ screen: 'terminal', tab: null });
    expect(parseUrlState('?tab=terminal')).toMatchObject({ screen: 'terminal', tab: null });
    expect(parseUrlState('?tab=news&screen=terminal')).toMatchObject({ screen: 'terminal', tab: 'news' });
    expect(parseUrlState('?screen=dashboard&tab=news')).toMatchObject({ screen: null, tab: 'news' });
    expect(parseUrlState('?screen=bogus')).toMatchObject({ screen: null, tab: null });
  });

  it('does not throw on malformed input', () => {
    expect(parseUrlState('?%E0%A4%A=broken&&country=us')).toMatchObject({ country: 'US', tab: null });
    expect(parseUrlState('not-a-query')).toEqual(EMPTY);
  });

  it('parses view mode, layers, compare, query and source', () => {
    const state = parseUrlState('?view=globe&choke=0&quakes=1&compare=CN&q=oil%20prices&src=bbc');
    expect(state.view).toBe('globe');
    expect(state.chokepoints).toBe(false);
    expect(state.quakes).toBe(true);
    expect(state.compare).toBe('CN');
    expect(state.query).toBe('oil prices');
    expect(state.source).toBe('bbc');
  });

  it('parses and builds the tilted map view', () => {
    expect(parseUrlState('?view=tilt').view).toBe('tilt');
    expect(buildUrlSearch({ country: null, tab: null, view: 'tilt' }, '')).toBe('?view=tilt');
    expect(buildUrlSearch({ country: null, tab: null, view: 'map' }, '?view=tilt')).toBe('');
  });

  it('parses and builds the flights board view', () => {
    expect(parseUrlState('?view=flights').view).toBe('flights');
    expect(buildUrlSearch({ country: null, tab: null, view: 'flights' }, '')).toBe('?view=flights');
    expect(buildUrlSearch({ country: null, tab: null, view: 'map' }, '?view=flights')).toBe('');
  });

  it('parses and builds the vessels and hazards layer flags and tabs', () => {
    expect(parseUrlState('?vessels=0').vessels).toBe(false);
    expect(parseUrlState('?vessels=1').vessels).toBe(true);
    expect(parseUrlState('?vessels=yes').vessels).toBeNull();
    expect(parseUrlState('?hazards=0').hazards).toBe(false);
    expect(parseUrlState('?hazards=1').hazards).toBe(true);
    expect(parseUrlState('?hazards=yes').hazards).toBeNull();
    // Legacy tankers parameters still parse and are rewritten as vessels.
    expect(parseUrlState('?tankers=0').vessels).toBe(false);
    expect(parseUrlState('?tankers=1').vessels).toBe(true);
    expect(buildUrlSearch({ country: null, tab: null, vessels: false }, '')).toBe('?vessels=0');
    expect(buildUrlSearch({ country: null, tab: null, vessels: false }, '?tankers=0')).toBe(
      '?vessels=0',
    );
    expect(buildUrlSearch({ country: null, tab: null, vessels: true, hazards: true }, '')).toBe('');
    expect(buildUrlSearch({ country: null, tab: null, hazards: false }, '')).toBe('?hazards=0');
    expect(parseUrlState('?tab=vessels').tab).toBe('vessels');
    expect(parseUrlState('?tab=tankers').tab).toBe('vessels');
    expect(parseUrlState('?tab=hazards').tab).toBe('hazards');
    expect(parseUrlState('?tab=space').tab).toBe('space');
    expect(parseUrlState('?tab=timeline').tab).toBe('timeline');
    expect(parseUrlState('?country=CN&tab=graph')).toMatchObject({country:'CN',tab:'graph'});
    expect(parseUrlState('?country=GB&tab=alerts')).toMatchObject({country:'GB',tab:'alerts'});
    expect(buildUrlSearch({country:'GB',tab:'alerts'},'')).toBe('?country=GB&tab=alerts');
    expect(buildUrlSearch({country:'CN',tab:'graph'},'')).toBe('?country=CN&tab=graph');
    expect(buildUrlSearch({ country: 'DE', tab: 'timeline' }, '')).toBe('?country=DE&tab=timeline');
  });

  it('ignores invalid view, layer, compare, query and source values', () => {
    const state = parseUrlState('?view=orbit&choke=yes&quakes=2&compare=CHN&q=&src=BAD%20SRC');
    expect(state.view).toBeNull();
    expect(state.chokepoints).toBeNull();
    expect(state.quakes).toBeNull();
    expect(state.compare).toBeNull();
    expect(state.query).toBeNull();
    expect(state.source).toBeNull();
  });

  it('trims and caps a long query', () => {
    const state = parseUrlState(`?q=${encodeURIComponent('  a  '.repeat(60))}`);
    expect(state.query).not.toBeNull();
    expect(state.query!.length).toBeLessThanOrEqual(80);
    expect(state.query!.startsWith('a a')).toBe(true);
  });
});

describe('screenFromSearch', () => {
  it('returns the terminal screen for ?screen=terminal and the legacy tab alias', () => {
    expect(screenFromSearch('?screen=terminal')).toBe('terminal');
    expect(screenFromSearch('?tab=terminal')).toBe('terminal');
    expect(screenFromSearch('?tab=news&screen=terminal')).toBe('terminal');
  });

  it('returns the dashboard for every other query string', () => {
    expect(screenFromSearch('')).toBe('dashboard');
    expect(screenFromSearch('?tab=news')).toBe('dashboard');
    expect(screenFromSearch('?screen=dashboard')).toBe('dashboard');
    expect(screenFromSearch('?screen=bogus')).toBe('dashboard');
  });
});

describe('isTerminalHistoryEntry', () => {
  it('recognises only the pushed terminal entry marker', () => {
    expect(isTerminalHistoryEntry({ nexusScreen: 'terminal' })).toBe(true);
    expect(isTerminalHistoryEntry({ nexusScreen: 'dashboard' })).toBe(false);
    expect(isTerminalHistoryEntry(null)).toBe(false);
    expect(isTerminalHistoryEntry(undefined)).toBe(false);
    expect(isTerminalHistoryEntry('terminal')).toBe(false);
    expect(isTerminalHistoryEntry({})).toBe(false);
  });
});

describe('parseMapParam', () => {
  it('parses and clamps a view box', () => {
    expect(parseMapParam('100,50,500')).toEqual({ x: 100, y: 50, w: 500, h: 250 });
    const clamped = parseMapParam('-50,999,100000');
    expect(clamped).toEqual({ x: 0, y: 0, w: MAP_WIDTH, h: MAP_HEIGHT });
  });

  it('rejects malformed boxes', () => {
    expect(parseMapParam(null)).toBeNull();
    expect(parseMapParam('1,2')).toBeNull();
    expect(parseMapParam('1,2,3,4')).toBeNull();
    expect(parseMapParam('a,b,c')).toBeNull();
    expect(parseMapParam('0,0,0')).toBeNull();
    expect(parseMapParam('0,0,-5')).toBeNull();
    // A tiny or oversized positive width is clamped into the map range.
    expect(parseMapParam('0,0,10')).toMatchObject({ w: MAP_WIDTH / 8 });
    expect(parseMapParam('0,0,5000')).toEqual({ x: 0, y: 0, w: MAP_WIDTH, h: MAP_HEIGHT });
  });
});

describe('parseCameraParam', () => {
  it('converts degrees to radians and clamps', () => {
    const cam = parseCameraParam('10.3,15.5,2.72')!;
    expect(cam.yaw).toBeCloseTo(0.18, 2);
    expect(cam.pitch).toBeCloseTo(0.27, 2);
    expect(cam.distance).toBe(2.72);

    const clamped = parseCameraParam('190,-72,2.72');
    expect(clamped).not.toBeNull();
    expect(clamped!.yaw).toBeLessThanOrEqual(Math.PI + 1e-9);
    expect(clamped!.pitch).toBeCloseTo(-1.22, 5);
  });

  it('rejects malformed values and distances outside the camera range', () => {
    expect(parseCameraParam(null)).toBeNull();
    expect(parseCameraParam('1,2')).toBeNull();
    expect(parseCameraParam('x,y,z')).toBeNull();
    expect(parseCameraParam('0,0,1')).toBeNull();
    expect(parseCameraParam('0,0,9')).toBeNull();
    expect(parseCameraParam('0,80,2.7')).toBeNull();
  });
});

describe('parseRulesParam', () => {
  it('parses six fields and clamps thresholds', () => {
    expect(parseRulesParam('3.5,3600,1,1,1,1')).toEqual(DEFAULT_ALERT_RULES);
    const rules = parseRulesParam('99,1,0,1,0,1')!;
    expect(rules.zThreshold).toBe(10);
    expect(rules.staleSeconds).toBe(60);
    expect(rules.anomalyEnabled).toBe(false);
    expect(rules.outageEnabled).toBe(true);
    expect(rules.bgpEnabled).toBe(false);
    expect(rules.staleEnabled).toBe(true);
  });

  it('rejects malformed rule strings', () => {
    expect(parseRulesParam(null)).toBeNull();
    expect(parseRulesParam('3.5,3600,1')).toBeNull();
    expect(parseRulesParam('x,3600,1,1,1,1')).toBeNull();
    expect(parseRulesParam('3.5,3600,1,1,true,1')).toBeNull();
  });
});

describe('buildUrlSearch', () => {
  it('returns empty string for empty state and no current search', () => {
    expect(buildUrlSearch({ country: null, tab: null })).toBe('');
  });

  it('sets country and tab parameters', () => {
    expect(buildUrlSearch({ country: 'de', tab: 'news' })).toBe('?country=DE&tab=news');
  });

  it('removes country and tab when state is cleared', () => {
    expect(buildUrlSearch({ country: null, tab: null }, '?country=DE&tab=news')).toBe('');
  });

  it('preserves unrelated parameters', () => {
    const search = buildUrlSearch({ country: 'DE', tab: null }, '?utm_source=test&tab=news&x=1');
    const params = new URLSearchParams(search);
    expect(params.get('country')).toBe('DE');
    expect(params.get('tab')).toBeNull();
    expect(params.get('utm_source')).toBe('test');
    expect(params.get('x')).toBe('1');
    expect(search.startsWith('?')).toBe(true);
  });

  it('ignores invalid country and tab values', () => {
    expect(buildUrlSearch({ country: 'X', tab: null }, '?country=DE')).toBe('');
    expect(buildUrlSearch({ country: null, tab: 'bogus' as never }, '?tab=news')).toBe('');
  });

  it('builds and clears the terminal screen parameter', () => {
    expect(buildUrlSearch({ country: null, tab: null, screen: 'terminal' }, '')).toBe('?screen=terminal');
    expect(buildUrlSearch({ country: 'DE', tab: 'news', screen: 'terminal' }, '')).toBe(
      '?country=DE&tab=news&screen=terminal',
    );
    expect(buildUrlSearch({ country: 'DE', tab: 'news', screen: null }, '?country=DE&tab=news&screen=terminal')).toBe(
      '?country=DE&tab=news',
    );
    const state = parseUrlState(buildUrlSearch({ country: 'DE', tab: 'news', screen: 'terminal' }, ''));
    expect(state).toMatchObject({ country: 'DE', tab: 'news', screen: 'terminal' });
  });

  it('parses and builds the terminal lookup parameter only on the terminal screen', () => {
    expect(parseUrlState('?screen=terminal&lookup=CVE-2024-3094')).toMatchObject({
      screen: 'terminal',
      lookup: 'CVE-2024-3094',
    });
    expect(parseUrlState('?screen=terminal&lookup=%20%20BTC%20%20')).toMatchObject({ lookup: 'BTC' });
    expect(parseUrlState('?screen=terminal&lookup=').lookup).toBeNull();
    expect(buildUrlSearch({ screen: 'terminal', lookup: 'CVE-2024-3094' }, '')).toBe(
      '?screen=terminal&lookup=CVE-2024-3094',
    );
    expect(buildUrlSearch({ screen: 'terminal', lookup: '8.8.8.8', query: 'oil' }, '')).toBe(
      '?screen=terminal&lookup=8.8.8.8&q=oil',
    );
    expect(buildUrlSearch({ screen: 'terminal', lookup: '   ' }, '?screen=terminal&lookup=BTC')).toBe('?screen=terminal');
    expect(buildUrlSearch({ screen: null, lookup: 'BTC' }, '?screen=terminal&lookup=BTC')).toBe('');
    // The news search parameter q is separate from the terminal lookup.
    const state = parseUrlState('?screen=terminal&lookup=BTC&q=oil');
    expect(state.lookup).toBe('BTC');
    expect(state.query).toBe('oil');
  });

  it('round-trips the full view state', () => {
    const search = buildUrlSearch({
      country: 'DE',
      tab: 'news',
      view: 'globe',
      chokepoints: false,
      quakes: false,
      vessels: false,
      hazards: false,
      map: { x: 100, y: 50, w: 500, h: 250 },
      globe: { yaw: 0.4, pitch: 0.2, distance: 2.5 },
      compare: 'FR',
      rules: { ...DEFAULT_ALERT_RULES, zThreshold: 4.5, outageEnabled: false },
      query: 'oil prices',
      source: 'bbc',
    });
    const state = parseUrlState(search);
    expect(state.country).toBe('DE');
    expect(state.tab).toBe('news');
    expect(state.view).toBe('globe');
    expect(state.chokepoints).toBe(false);
    expect(state.quakes).toBe(false);
    expect(state.vessels).toBe(false);
    expect(state.hazards).toBe(false);
    expect(state.map).toEqual({ x: 100, y: 50, w: 500, h: 250 });
    expect(state.globe!.yaw).toBeCloseTo(0.4, 2);
    expect(state.globe!.pitch).toBeCloseTo(0.2, 2);
    expect(state.globe!.distance).toBe(2.5);
    expect(state.compare).toBe('FR');
    expect(state.rules).toEqual({ ...DEFAULT_ALERT_RULES, zThreshold: 4.5, outageEnabled: false });
    expect(state.query).toBe('oil prices');
    expect(state.source).toBe('bbc');
  });

  it('omits default values so a plain view has a clean URL', () => {
    const search = buildUrlSearch({
      country: null,
      tab: null,
      view: null,
      chokepoints: true,
      quakes: true,
      vessels: true,
      hazards: true,
      map: { x: 0, y: 0, w: MAP_WIDTH, h: MAP_HEIGHT },
      globe: { yaw: 0.18, pitch: 0.27, distance: 2.72 },
      compare: null,
      rules: DEFAULT_ALERT_RULES,
      query: '   ',
      source: 'all',
    });
    expect(search).toBe('');
  });

  it('removes view parameters when they are cleared', () => {
    const previous =
      '?view=globe&choke=0&quakes=0&vessels=0&hazards=0&tankers=0&map=0,0,500&cam=10,10,2.5&compare=FR&rules=4,3600,1,1,1,1&q=oil&src=bbc';
    expect(buildUrlSearch({ country: null, tab: null }, previous)).toBe('');
  });
});
