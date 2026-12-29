import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import { countOkSources, createTerminalDesk, type TerminalDesk } from '../src/lib/createTerminalDesk';
import {
  TERMINAL_LOADERS,
  TERMINAL_SOURCE_DEFS,
  lookupCve,
  lookupIp,
  lookupTicker,
  terminalFreshness,
} from '../src/lib/terminal';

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
      desk = createTerminalDesk({ now: () => clock });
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
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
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
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              resolveFetch = resolve;
            }),
        ),
      );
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
