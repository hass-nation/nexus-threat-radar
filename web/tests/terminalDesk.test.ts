import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import { countOkSources, createTerminalDesk, type TerminalDesk } from '../src/lib/createTerminalDesk';
import {
  TERMINAL_LOADERS,
  TERMINAL_SOURCE_DEFS,
  lookupCve,
  lookupIp,
  lookupTicker,
  resetCveContextCache,
  terminalFreshness,
} from '../src/lib/terminal';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

type RouteReply = Response | unknown | (() => Response | Promise<Response>);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetch(routes: Record<string, RouteReply>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [needle, reply] of Object.entries(routes)) {
      if (!url.includes(needle)) continue;
      if (typeof reply === 'function') return (reply as () => Response | Promise<Response>)();
      if (reply instanceof Response) return reply;
      return jsonResponse(reply);
    }
    return new Response(`not mocked: ${url}`, { status: 404 });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const ISS_BODY = {
  latitude: 1,
  longitude: 2,
  altitude: 400,
  velocity: 27000,
  visibility: 'daylight',
  timestamp: 999,
};

const KRAKEN_BODY = { error: [], result: { XXBTZUSD: { c: ['95000.0', '1'] } } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('terminal loader truthfulness', () => {
  it('rejects malformed Binance and NVD payloads instead of returning empty data', async () => {
    mockFetch({ 'api.binance.com': {} });
    await expect(TERMINAL_LOADERS.binance()).rejects.toThrow(/invalid Binance response/);

    mockFetch({ 'api.binance.com': [{ symbol: 'BTCUSDT', lastPrice: '0' }] });
    await expect(TERMINAL_LOADERS.binance()).rejects.toThrow(/no valid tickers/);

    mockFetch({ 'services.nvd.nist.gov': {} });
    await expect(TERMINAL_LOADERS.nvd()).rejects.toThrow(/invalid NVD response/);

    mockFetch({ 'services.nvd.nist.gov': { vulnerabilities: [{ cve: { id: 'bad' } }], totalResults: 1 } });
    await expect(TERMINAL_LOADERS.nvd()).rejects.toThrow(/no valid CVEs/);
  });

  it('rejects non-empty Polymarket payloads with no usable market', async () => {
    mockFetch({
      'gamma-api.polymarket.com': [
        { id: 'm1', question: 'Bad price', outcomes: '["Yes","No"]', outcomePrices: '["abc","0.5"]' },
      ],
    });
    await expect(TERMINAL_LOADERS.polymarket()).rejects.toThrow(/no valid active markets/);
  });

  it('reports partial failures for venue and metal quotes', async () => {
    mockFetch({
      'api.coinbase.com': new Response('boom', { status: 500 }),
      'api.kraken.com': KRAKEN_BODY,
    });
    const venues = await TERMINAL_LOADERS.venues();
    expect(venues.data).toHaveLength(1);
    expect(venues.data[0]).toMatchObject({ venue: 'Kraken', price: 95000 });
    expect(venues.warning).toMatch(/Coinbase unavailable: HTTP 500/);

    mockFetch({
      'price/XAU': {
        symbol: 'XAU',
        name: 'Gold',
        price: 4300,
        updatedAt: '2026-12-29T10:00:00Z',
        currency: 'USD',
      },
      'price/XAG': new Response('down', { status: 503 }),
    });
    const metals = await TERMINAL_LOADERS.metals();
    expect(metals.data.map((metal) => metal.symbol)).toEqual(['XAU']);
    expect(metals.warning).toMatch(/Silver \(XAG\) unavailable: HTTP 503/);
  });
});

describe('createTerminalDesk', () => {
  it('refreshes on TTL, keeps last good rows on failure and waits 60 s before retrying', async () => {
    let clock = 1_000_000;
    let reply: RouteReply = ISS_BODY;
    const fetchMock = mockFetch({});
    fetchMock.mockImplementation(async () => {
      if (typeof reply === 'function') return (reply as () => Response)();
      return reply instanceof Response ? reply : jsonResponse(reply);
    });
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => clock, random: () => 0.5, storage: null });
      return cleanup;
    });
    try {
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(desk.data('iss')).toMatchObject({ lat: 1, lon: 2, altitude_km: 400, observed_at: 999_000 });
      expect(countOkSources(desk.results())).toBe(1);

      // Not due yet: no extra request.
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      clock += 15_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // A failed refresh keeps the last good rows and records the error.
      reply = new Response('down', { status: 500 });
      clock += 15_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(desk.data('iss')).toMatchObject({ lat: 1, lon: 2, altitude_km: 400 });
      expect(desk.results().iss?.error).toContain('HTTP 500');
      expect(countOkSources(desk.results())).toBe(0);
      expect(terminalFreshness(desk.results().iss, TERMINAL_SOURCE_DEFS.iss, clock).label).toMatch(
        /^LAST GOOD · /,
      );

      // Failure retry waits at least 60 s even when the source TTL is 15 s.
      clock += 30_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      clock += 30_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      dispose();
    }
  });

  it('restores the last good rows from browser storage as LAST GOOD and refreshes them', async () => {
    const storage = memoryStorage();
    let clock = 50_000_000;
    mockFetch({
      'api.binance.com': [
        { symbol: 'BTCUSDT', lastPrice: '95000', priceChangePercent: '1.2', highPrice: '96000', quoteVolume: '1000000' },
      ],
    });
    let first!: TerminalDesk;
    const disposeFirst = createRoot((cleanup) => {
      first = createTerminalDesk({ now: () => clock, storage });
      return cleanup;
    });
    try {
      await first.refreshSource('binance');
    } finally {
      disposeFirst();
    }
    expect(storage.getItem('nexus.terminal.cache.v1')).toContain('95000');

    clock += 5 * 60_000;
    let second!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      second = createTerminalDesk({ now: () => clock, storage });
      return cleanup;
    });
    try {
      expect(second.results().binance?.cached).toBe(true);
      expect(second.data('binance')?.[0].last).toBe(95000);
      expect(countOkSources(second.results())).toBe(0);
      const view = terminalFreshness(second.results().binance, TERMINAL_SOURCE_DEFS.binance, clock);
      expect(view.label).toMatch(/^LAST GOOD · /);
      expect(view.title).toContain('cached from an earlier visit');
      await second.refreshSource('binance');
      expect(second.results().binance?.cached).toBeUndefined();
      expect(countOkSources(second.results())).toBe(1);
      expect(terminalFreshness(second.results().binance, TERMINAL_SOURCE_DEFS.binance, clock).label).toMatch(/^LIVE · /);
    } finally {
      dispose();
    }
  });

  it('drops cached rows older than 24 hours and ignores malformed cache entries', () => {
    const storage = memoryStorage();
    const clock = 100_000_000;
    storage.setItem(
      'nexus.terminal.cache.v1',
      JSON.stringify({
        version: 1,
        sources: {
          binance: { data: [{ base: 'BTC' }], warning: null, fetched_at: clock - 25 * 60 * 60 * 1000, observed_at: null },
          iss: { data: { lat: 1 }, warning: null, fetched_at: clock - 60_000, observed_at: null },
          nvd: { data: { not: 'array' }, warning: null, fetched_at: clock - 60_000, observed_at: null },
        },
      }),
    );
    const dispose = createRoot((cleanup) => {
      const desk = createTerminalDesk({ now: () => clock, storage });
      expect(desk.results().binance).toBeUndefined();
      expect(desk.results().nvd).toBeUndefined();
      expect(desk.results().iss?.cached).toBe(true);
      return cleanup;
    });
    dispose();
  });

  it('backs off on 429 and 5xx responses, honors Retry-After and resets after success', async () => {
    let clock = 20_000_000;
    const fetchMock = mockFetch({});
    let reply: Response = new Response('slow down', {
      status: 429,
      headers: { 'Retry-After': '120' },
    });
    fetchMock.mockImplementation(async () => reply);
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => clock, random: () => 0.5, storage: null });
      return cleanup;
    });
    try {
      await desk.refreshSource('iss');
      expect(desk.results().iss?.error).toContain('HTTP 429');
      // Retry-After (120 s) wins over the 60 s base wait.
      clock += 119_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      clock += 1_000;
      reply = new Response('down', { status: 500 });
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // Second full failure doubles the wait to 120 s.
      clock += 119_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      clock += 1_000;
      reply = jsonResponse(ISS_BODY);
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(desk.results().iss?.error).toBeNull();
      // After a success the 15 s TTL applies again.
      clock += 15_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      dispose();
    }
  });

  it('keeps retry backoff within the 60 s floor and 15 min ceiling', async () => {
    let clock = 40_000_000;
    const fetchMock = mockFetch({});
    fetchMock.mockImplementation(async () => new Response('slow down', { status: 429 }));
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => clock, random: () => 0, storage: null });
      return cleanup;
    });
    try {
      // random 0 → 0.8 jitter: the first 429 must still wait the full 60 s.
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      clock += 59_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      clock += 1_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // Attempt 2 has a 120 s base; 0.8 jitter gives 96 s.
      clock += 95_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      clock += 1_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
    }
  });

  it('caps 429/5xx backoff at 15 minutes even with high jitter', async () => {
    let clock = 60_000_000;
    const fetchMock = mockFetch({});
    fetchMock.mockImplementation(async () => new Response('down', { status: 503 }));
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => clock, random: () => 1, storage: null });
      return cleanup;
    });
    try {
      // Attempts 1..4 with 1.2 jitter wait 72 s, 144 s, 288 s and 576 s.
      const delays = [72_000, 144_000, 288_000, 576_000];
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      for (let index = 0; index < delays.length; index += 1) {
        clock += delays[index]! - 1_000;
        await desk.refreshSource('iss');
        expect(fetchMock).toHaveBeenCalledTimes(index + 1);
        clock += 1_000;
        await desk.refreshSource('iss');
        expect(fetchMock).toHaveBeenCalledTimes(index + 2);
      }
      // After the 5th failure the 15-minute base is clamped to 900 s, not 1080 s.
      clock += 899_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(5);
      clock += 1_000;
      await desk.refreshSource('iss');
      expect(fetchMock).toHaveBeenCalledTimes(6);
    } finally {
      dispose();
    }
  });

  it('pauses polling while the tab is hidden and refreshes due sources when it is visible again', async () => {
    vi.useFakeTimers();
    let hidden = true;
    const listeners = new Map<string, Set<() => void>>();
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (type: string, handler: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(handler);
      },
      removeEventListener: (type: string, handler: () => void) => {
        listeners.get(type)?.delete(handler);
      },
    });
    const requested: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requested.push(String(input));
        return jsonResponse({});
      }),
    );
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => Date.now(), isHidden: () => hidden, random: () => 0.5, storage: null });
      desk.setActive(true);
      return cleanup;
    });
    try {
      // Hidden: the staggered start requests do not run and the 5 s tick is skipped.
      await vi.advanceTimersByTimeAsync(6_000);
      expect(requested).toHaveLength(0);
      hidden = false;
      for (const handler of listeners.get('visibilitychange') ?? []) handler();
      await vi.advanceTimersByTimeAsync(0);
      const started = requested.length;
      // All 19 sources start; some loaders make more than one request.
      expect(started).toBeGreaterThanOrEqual(19);
      hidden = true;
      for (const handler of listeners.get('visibilitychange') ?? []) handler();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(requested).toHaveLength(started);
    } finally {
      dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('starts the first feed requests spread over time, not all at once', async () => {
    vi.useFakeTimers();
    const requested: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requested.push(String(input));
        return jsonResponse({});
      }),
    );
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => Date.now(), isHidden: () => false, random: () => 0.5, storage: null });
      desk.setActive(true);
      return cleanup;
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(requested).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(240);
      const mid = requested.length;
      expect(mid).toBeGreaterThan(1);
      await vi.advanceTimersByTimeAsync(120 * 16 + 10);
      const all = requested.length;
      expect(all).toBeGreaterThan(mid);
      expect(all).toBeGreaterThanOrEqual(19);
    } finally {
      dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('keeps lookup history and saved lookups in browser storage', async () => {
    const storage = memoryStorage();
    mockFetch({
      'klines': [
        [1, '1', '2', '0.5', '10'],
        [2, '1', '2', '0.5', '11'],
      ],
      'ticker/24hr': {
        symbol: 'BTCUSDT',
        lastPrice: '95000',
        priceChangePercent: '1.2',
        highPrice: '96000',
        quoteVolume: '1000000',
      },
    });
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => 30_000_000, storage, random: () => 0.5 });
      return cleanup;
    });
    try {
      await desk.runCommand('BTC');
      expect(desk.lookupQuery()).toBe('BTC');
      expect(desk.lookup().status).toBe('done');
      expect(desk.history()[0]).toBe('BTC');
      expect(desk.saved()).toEqual([]);
      desk.saveCurrentLookup();
      expect(desk.saved()).toEqual(['BTC']);
      desk.saveCurrentLookup();
      expect(desk.saved()).toEqual(['BTC']);
      await desk.runCommand('help');
      expect(desk.lookupQuery()).toBeNull();
      expect(desk.history().slice(0, 2)).toEqual(['help', 'BTC']);
      desk.clearCommand();
      expect(desk.lookupQuery()).toBeNull();

      let second!: TerminalDesk;
      const disposeSecond = createRoot((cleanupSecond) => {
        second = createTerminalDesk({ now: () => 30_000_000, storage });
        return cleanupSecond;
      });
      expect(second.saved()).toEqual(['BTC']);
      expect(second.history().slice(0, 2)).toEqual(['help', 'BTC']);
      second.removeSavedLookup('btc');
      expect(second.saved()).toEqual([]);
      disposeSecond();
    } finally {
      dispose();
    }
  });

  it('keeps a malformed 200 from replacing last good Binance rows', async () => {
    let clock = 5_000_000;
    let reply: RouteReply = [
      { symbol: 'BTCUSDT', lastPrice: '95000', priceChangePercent: '1.2', highPrice: '96000', quoteVolume: '1000000' },
    ];
    const fetchMock = mockFetch({ 'api.binance.com': () => jsonResponse(reply) });
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => clock });
      return cleanup;
    });
    try {
      await desk.refreshSource('binance');
      expect(desk.data('binance')).toHaveLength(1);

      reply = {};
      clock += 60_000;
      await desk.refreshSource('binance');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(desk.data('binance')).toHaveLength(1);
      expect(desk.data('binance')?.[0].base).toBe('BTC');
      expect(desk.results().binance?.error).toContain('invalid Binance response');
    } finally {
      dispose();
    }
  });

  it('marks a partial venue result PARTIAL and excludes it from the fully OK count', async () => {
    let clock = 9_000_000;
    mockFetch({
      'api.coinbase.com': new Response('boom', { status: 500 }),
      'api.kraken.com': KRAKEN_BODY,
    });
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => clock });
      return cleanup;
    });
    try {
      await desk.refreshSource('venues');
      expect(desk.data('venues')).toHaveLength(1);
      expect(desk.results().venues?.warning).toMatch(/Coinbase unavailable/);
      expect(desk.results().venues?.error).toBeNull();
      expect(countOkSources(desk.results())).toBe(0);
      const view = terminalFreshness(desk.results().venues, TERMINAL_SOURCE_DEFS.venues, clock);
      expect(view.label).toMatch(/^PARTIAL · /);
      expect(view.title).toContain('Coinbase unavailable');
    } finally {
      dispose();
    }
  });

  it('runs local search and commands, and ignores stale lookup results', async () => {
    let resolveFetch!: (response: Response) => void;
    const deferredFetch = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    let desk!: TerminalDesk;
    const dispose = createRoot((cleanup) => {
      desk = createTerminalDesk({ now: () => Date.now() });
      return cleanup;
    });
    try {
      // Seed one binance row through the real loader.
      mockFetch({
        'api.binance.com': [
          { symbol: 'BTCUSDT', lastPrice: '95000', priceChangePercent: '1.2', highPrice: '96000', quoteVolume: '1000000' },
        ],
      });
      await desk.refreshSource('binance');

      await desk.runCommand('bitcoin');
      expect(desk.lookup()).toMatchObject({ status: 'done', outcome: { kind: 'search', query: 'bitcoin' } });
      const search = desk.lookup();
      if (search.status !== 'done' || search.outcome.kind !== 'search') throw new Error('expected search result');
      expect(search.outcome.hits.length).toBeGreaterThan(0);
      expect(search.outcome.hits[0].panel).toBe('CRYPTO');

      await desk.runCommand('help');
      expect(desk.lookup()).toEqual({ status: 'done', outcome: { kind: 'help' } });

      await desk.runCommand('CLS');
      expect(desk.command()).toBe('');
      expect(desk.lookup()).toEqual({ status: 'idle' });

      // Start a ticker lookup, then supersede it with HELP before the fetch resolves.
      // Both the ticker and kline requests wait on the same deferred response.
      vi.stubGlobal('fetch', vi.fn(() => deferredFetch));
      const pending = desk.runCommand('BTC');
      await desk.runCommand('help');
      resolveFetch(
        jsonResponse({
          symbol: 'BTCUSDT',
          lastPrice: '95000',
          priceChangePercent: '1.2',
          highPrice: '96000',
          quoteVolume: '1000000',
        }),
      );
      await pending;
      expect(desk.lookup()).toEqual({ status: 'done', outcome: { kind: 'help' } });
    } finally {
      dispose();
    }
  });
});

describe('terminal on-demand lookups', () => {
  it('returns partial IP data and rejects only when both providers fail', async () => {
    mockFetch({
      'internetdb.shodan.io': {
        ip: '8.8.8.8',
        ports: [53, 443],
        hostnames: ['dns.google'],
        tags: [],
        vulns: ['CVE-2022-0001'],
      },
      'stat.ripe.net': new Response('down', { status: 503 }),
    });
    const ip = await lookupIp('8.8.8.8');
    expect(ip.shodan).toMatchObject({ ip: '8.8.8.8', ports: [53, 443], vulns: ['CVE-2022-0001'] });
    expect(ip.shodan_error).toBeNull();
    expect(ip.ripestat).toBeNull();
    expect(ip.ripestat_error).toContain('HTTP 503');

    mockFetch({
      'internetdb.shodan.io': new Response('', { status: 404 }),
      'stat.ripe.net': new Response('down', { status: 503 }),
    });
    await expect(lookupIp('192.0.2.1')).rejects.toThrow(/lookup failed/);
  });

  it('fetches a MITRE CVE record and reports a missing record', async () => {
    mockFetch({
      'cveawg.mitre.org': {
        cveMetadata: { cveId: 'CVE-2024-3094', assignerShortName: 'mitre' },
        containers: { cna: { descriptions: [{ lang: 'en', value: 'Malicious code in xz.' }] } },
      },
    });
    await expect(lookupCve('cve-2024-3094')).resolves.toMatchObject({
      id: 'CVE-2024-3094',
      title: 'Malicious code in xz.',
      assigner: 'mitre',
      score: null,
      severity: 'UNKNOWN',
    });

    mockFetch({ 'cveawg.mitre.org': new Response('', { status: 404 }) });
    await expect(lookupCve('CVE-1999-0001')).rejects.toThrow(/CVE record not found \(CVE-1999-0001\)/);
  });

  it('adds a 24 h kline close series to Binance ticker lookups and reports a missing series', async () => {
    mockFetch({
      'klines': [
        [1, '1', '2', '0.5', '94000'],
        [2, '1', '2', '0.5', '95000'],
        [3, '1', '2', '0.5', '96000'],
      ],
      'ticker/24hr': {
        symbol: 'BTCUSDT',
        lastPrice: '95000',
        priceChangePercent: '1.5',
        highPrice: '96000',
        lowPrice: '94000',
        volume: '12.5',
        quoteVolume: '1200000',
      },
    });
    const btc = await lookupTicker('btc');
    expect(btc.sparkline).toEqual([94000, 95000, 96000]);
    expect(btc.sparkline_error).toBeNull();

    mockFetch({
      'klines': new Response('blocked', { status: 451 }),
      'ticker/24hr': { symbol: 'BTCUSDT', lastPrice: '95000', priceChangePercent: '1.5' },
    });
    const noLine = await lookupTicker('BTC');
    expect(noLine.sparkline).toBeNull();
    expect(noLine.sparkline_error).toContain('HTTP 451');

    mockFetch({
      'api.gold-api.com/price/XAU': {
        symbol: 'XAU',
        name: 'Gold',
        price: 4300.25,
        updatedAt: '2026-12-29T10:00:00Z',
        currency: 'USD',
      },
    });
    const gold = await lookupTicker('XAU');
    expect(gold.sparkline).toBeNull();
    expect(gold.sparkline_error).toBeNull();
  });

  it('adds CISA KEV and FIRST EPSS context to CVE lookups without inventing missing data', async () => {
    resetCveContextCache();
    const kev = {
      catalogVersion: '2026.12.29',
      dateReleased: '2026-12-29T17:00:00Z',
      vulnerabilities: [
        {
          cveID: 'CVE-2024-3094',
          vendorProject: 'XZ Utils',
          product: 'xz',
          vulnerabilityName: 'XZ Utils Backdoor',
          shortDescription: 'Malicious code in xz.',
          dateAdded: '2024-03-30',
          dueDate: '2024-04-19',
          knownRansomwareCampaignUse: 'Unknown',
          cwes: ['CWE-506'],
          notes: 'https://example.gov/note',
        },
      ],
    };
    const epss = {
      schema: 1,
      generated_at: '2026-12-29T17:32:33Z',
      score_date: '2026-12-29',
      scores: { 'CVE-2024-3094': [0.943, 0.9998] },
    };
    mockFetch({
      'cveawg.mitre.org': {
        cveMetadata: { cveId: 'CVE-2024-3094', assignerShortName: 'mitre' },
        containers: { cna: { descriptions: [{ lang: 'en', value: 'Malicious code in xz.' }] } },
      },
      'raw.githubusercontent.com': kev,
      'epss-kev.json': epss,
    });
    const listed = await lookupCve('CVE-2024-3094');
    expect(listed.kev).toMatchObject({
      listed: true,
      vendor: 'XZ Utils',
      product: 'xz',
      name: 'XZ Utils Backdoor',
      ransomware: false,
    });
    expect(listed.kev?.date_added).toBe(Date.parse('2024-03-30T00:00:00Z'));
    expect(listed.kev_released_at).toBe(Date.parse('2026-12-29T17:00:00Z'));
    expect(listed.epss).toEqual({ listed: true, score: 0.943, percentile: 0.9998 });
    expect(listed.epss_score_date).toBe(Date.parse('2026-12-29T00:00:00Z'));
    expect(listed.kev_error).toBeNull();
    expect(listed.epss_error).toBeNull();

    // The short context cache serves the next lookup; a CVE in neither feed is reported as not listed.
    mockFetch({
      'cveawg.mitre.org': {
        cveMetadata: { cveId: 'CVE-2026-0001', assignerShortName: 'mitre' },
        containers: { cna: { descriptions: [{ lang: 'en', value: 'Other issue.' }] } },
      },
    });
    const absent = await lookupCve('CVE-2026-0001');
    expect(absent.kev).toMatchObject({ listed: false, vendor: '', product: '' });
    expect(absent.epss).toEqual({ listed: false, score: null, percentile: null });
    expect(absent.kev_released_at).toBe(Date.parse('2026-12-29T17:00:00Z'));

    // When the context feeds fail, show the error; never claim "not listed" or a zero score.
    resetCveContextCache();
    mockFetch({
      'cveawg.mitre.org': {
        cveMetadata: { cveId: 'CVE-2026-0002', assignerShortName: 'mitre' },
        containers: { cna: { descriptions: [{ lang: 'en', value: 'Third issue.' }] } },
      },
      'raw.githubusercontent.com': new Response('down', { status: 503 }),
      'epss-kev.json': new Response('', { status: 404 }),
    });
    const failed = await lookupCve('CVE-2026-0002');
    expect(failed.kev).toBeNull();
    expect(failed.kev_error).toContain('HTTP 503');
    expect(failed.epss).toBeNull();
    expect(failed.epss_error).toContain('snapshot not published yet');
  });

  it('looks up Binance USDT pairs, missing pairs and Gold API metals', async () => {
    mockFetch({
      'api.binance.com': {
        symbol: 'BTCUSDT',
        lastPrice: '95000.5',
        priceChangePercent: '1.5',
        highPrice: '96000',
        lowPrice: '94000',
        volume: '12.5',
        quoteVolume: '1200000',
      },
    });
    const btc = await lookupTicker('btc');
    expect(btc).toMatchObject({
      source: 'Binance',
      symbol: 'BTCUSDT',
      name: 'Bitcoin',
      last: 95000.5,
      change_24h_pct: 1.5,
      volume: 12.5,
      quote_volume: 1200000,
    });
    expect(btc.url).toContain('/trade/BTC_USDT');

    mockFetch({ 'api.binance.com': new Response('', { status: 400 }) });
    await expect(lookupTicker('NOTREAL')).rejects.toThrow(/No Binance USDT pair for NOTREAL/);

    mockFetch({
      'api.gold-api.com/price/XAU': {
        symbol: 'XAU',
        name: 'Gold',
        price: 4300.25,
        updatedAt: '2026-12-29T10:00:00Z',
        currency: 'USD',
      },
    });
    await expect(lookupTicker('gold')).resolves.toMatchObject({
      source: 'Gold API',
      symbol: 'XAU',
      name: 'Gold',
      last: 4300.25,
      change_24h_pct: null,
    });
  });
});
