import { describe, expect, it } from 'vitest';
import {
  BINANCE_SYMBOLS,
  TERMINAL_LOADERS,
  binanceKlinesUrl,
  formatClockTime,
  formatCompactTime,
  lookupAnnouncementText,
  mapKlines,
  parseRetryAfter,
  terminalPanelHealth,
  TERMINAL_LOOKUP_PROVIDERS,
  TERMINAL_PROVIDER_COUNT,
  TERMINAL_SOURCE_DEFS,
  TERMINAL_SOURCE_KEYS,
  carbonRangeUrl,
  formatBps,
  formatCryptoPrice,
  formatProbability,
  formatSignedPercentValue,
  formatUsdCompact,
  goldApiUrl,
  isIpv4,
  isIpv6,
  mapCoinbaseSpot,
  mapCryptoGlobal,
  mapCryptoQuote,
  mapCryptoQuotes,
  mapDefiChains,
  mapFearGreed,
  mapFema,
  mapFiscalDebt,
  mapFiscalRates,
  mapGrid,
  mapHn,
  mapIss,
  mapKrakenSpot,
  mapLaunches,
  mapMempool,
  mapMetalQuote,
  mapNvd,
  mapNws,
  mapPolymarket,
  mapRipestat,
  mapShodan,
  mapSpaceNews,
  mapWikimedia,
  mitreCveUrl,
  nvdQueryUrl,
  parseCveRecord,
  parseTerminalCommand,
  ripestatUrl,
  searchTerminalResults,
  severityFromScore,
  shodanUrl,
  terminalFreshness,
  wikimediaPageviewsUrl,
  type TerminalResults,
  type TerminalSourceResult,
} from '../src/lib/terminal';

const NOW = Date.parse('2026-12-29T12:10:00Z');

function ok<T>(data: T): TerminalSourceResult<T> {
  return {
    status: 'ok',
    data,
    error: null,
    fetched_at: NOW - 30_000,
    observed_at: null,
    last_attempt_at: NOW - 30_000,
  };
}

describe('terminal source registry', () => {
  it('keeps every source key, definition and loader in sync', () => {
    expect(TERMINAL_SOURCE_KEYS).toHaveLength(19);
    expect(new Set(TERMINAL_SOURCE_KEYS).size).toBe(TERMINAL_SOURCE_KEYS.length);
    for (const key of TERMINAL_SOURCE_KEYS) {
      const def = TERMINAL_SOURCE_DEFS[key];
      expect(def.key).toBe(key);
      expect(def.provider.length).toBeGreaterThan(0);
      expect(def.ttl_ms).toBeGreaterThan(0);
      expect(def.stale_after_ms).toBeGreaterThanOrEqual(def.ttl_ms);
      expect(typeof TERMINAL_LOADERS[key]).toBe('function');
    }
    expect(TERMINAL_LOOKUP_PROVIDERS).toHaveLength(5);
    // 18 unique background provider labels (Coinbase and Kraken share one row, +1) + 5 lookups.
    expect(TERMINAL_PROVIDER_COUNT).toBe(24);
  });

  it('requests eight Binance USDT pairs', () => {
    expect(BINANCE_SYMBOLS).toHaveLength(8);
    expect(BINANCE_SYMBOLS).toContain('BTCUSDT');
  });
});

describe('terminal URL builders', () => {
  it('builds encoded lookup URLs', () => {
    expect(goldApiUrl('xau')).toBe('https://api.gold-api.com/price/XAU');
    expect(shodanUrl('8.8.8.8')).toBe('https://internetdb.shodan.io/8.8.8.8');
    expect(ripestatUrl('2001:4860:4860::8888')).toBe(
      'https://stat.ripe.net/data/prefix-overview/data.json?resource=2001%3A4860%3A4860%3A%3A8888',
    );
    expect(mitreCveUrl('cve-2024-3094')).toBe('https://cveawg.mitre.org/api/cve/CVE-2024-3094');
    expect(binanceKlinesUrl('BTCUSDT')).toBe(
      'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=25',
    );
    expect(parseRetryAfter('120')).toBe(120_000);
    expect(parseRetryAfter('999999')).toBe(30 * 60_000);
    expect(parseRetryAfter('not-a-date')).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });

  it('builds Wikimedia pageview URLs with a UTC day offset', () => {
    expect(wikimediaPageviewsUrl(NOW)).toBe(
      'https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/2026/12/27',
    );
    expect(wikimediaPageviewsUrl(NOW, 0)).toMatch(/\/2026\/12\/29$/);
    const newYear = Date.parse('2027-01-01T00:30:00Z');
    expect(wikimediaPageviewsUrl(newYear, 2)).toMatch(/\/2026\/12\/30$/);
  });

  it('builds the NVD critical 48-hour query', () => {
    const url = nvdQueryUrl(NOW);
    expect(url).toContain('resultsPerPage=50');
    expect(url).toContain('pubStartDate=2026-12-27T12:10:00.000Z');
    expect(url).toContain('pubEndDate=2026-12-29T12:10:00.000Z');
    expect(url).toContain('cvssV3Severity=CRITICAL');
    expect(url).not.toContain('startIndex');
    expect(nvdQueryUrl(NOW, 50)).toContain('&startIndex=50');
  });

  it('builds a 24-hour half-hour UK carbon range ending at the current slot', () => {
    expect(carbonRangeUrl(NOW)).toBe(
      'https://api.carbonintensity.org.uk/intensity/2026-12-28T12:30Z/2026-12-29T12:30Z',
    );
    expect(carbonRangeUrl(Date.parse('2026-12-29T12:00:00Z'))).toBe(
      'https://api.carbonintensity.org.uk/intensity/2026-12-28T12:30Z/2026-12-29T12:30Z',
    );
  });
});

describe('terminal display formatters', () => {
  it('formats signed percentages and missing values', () => {
    expect(formatSignedPercentValue(2.5)).toBe('+2.5%');
    expect(formatSignedPercentValue(-1.234, 2)).toBe('-1.23%');
    expect(formatSignedPercentValue(null)).toBe('—');
    expect(formatSignedPercentValue(Number.NaN)).toBe('—');
  });

  it('formats crypto prices by magnitude', () => {
    expect(formatCryptoPrice(95000.126)).toBe('95,000.13');
    expect(formatCryptoPrice(3200.5)).toBe('3,200.5');
    expect(formatCryptoPrice(0.123456)).toBe('0.1235');
    expect(formatCryptoPrice(0.00001234)).toBe('0.000012');
    expect(formatCryptoPrice(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('formats probabilities, basis points and compact dollars', () => {
    expect(formatProbability(0.5)).toBe('50%');
    expect(formatProbability(0.045)).toBe('4.5%');
    expect(formatProbability(1.4)).toBe('100%');
    expect(formatProbability(-0.2)).toBe('0%');
    expect(formatBps(2.5)).toBe('+2.5 bps');
    expect(formatBps(-4)).toBe('-4 bps');
    expect(formatUsdCompact(2_310_000_000_000)).toBe('$2.31T');
    expect(formatUsdCompact(1_230_000_000)).toBe('$1.23B');
  });
});

describe('terminal mappers', () => {
  it('maps Binance quotes and keeps the configured symbol order', () => {
    const quote = mapCryptoQuote({
      symbol: 'ethusdt',
      lastPrice: '3200.5',
      priceChangePercent: '-1.25',
      highPrice: '3300',
      lowPrice: '3100',
      volume: '1000',
      quoteVolume: '3200000',
    });
    expect(quote).toEqual({
      symbol: 'ETHUSDT',
      base: 'ETH',
      name: 'Ethereum',
      last: 3200.5,
      change_24h_pct: -1.25,
      high: 3300,
      low: 3100,
      volume: 1000,
      quote_volume: 3200000,
    });
    expect(mapCryptoQuote({ symbol: 'BTCUSDT', lastPrice: '0' })).toBeNull();
    expect(mapCryptoQuote({ symbol: 'BTCUSDT' })).toBeNull();
    expect(mapCryptoQuotes('nope')).toEqual([]);

    const ordered = mapCryptoQuotes([
      { symbol: 'PEPEUSDT', lastPrice: 0.00001 },
      { symbol: 'ETHUSDT', lastPrice: 3000 },
      { symbol: 'BAD', lastPrice: -1 },
      { symbol: 'SOLUSDT', lastPrice: 150 },
    ]);
    expect(ordered.map((row) => row.base)).toEqual(['ETH', 'SOL', 'PEPE']);
  });

  it('maps global crypto stats, Fear & Greed, meme-free TVL and fees', () => {
    const global = mapCryptoGlobal({
      market_cap_usd: 2_310_000_000_000,
      volume_24h_usd: 120_000_000_000,
      bitcoin_dominance_percentage: 55.2,
      cryptocurrencies_number: 17000,
      market_cap_change_24h: 1.5,
      last_updated: 1767000000,
    });
    expect(global).toMatchObject({
      market_cap_usd: 2_310_000_000_000,
      btc_dominance_pct: 55.2,
      currencies: 17000,
      market_cap_change_24h_pct: 1.5,
      updated_at: 1_767_000_000_000,
    });
    expect(mapCryptoGlobal({ market_cap_usd: 1 })).toBeNull();

    const fng = mapFearGreed({
      data: [
        { value: '25', value_classification: 'Extreme Fear', timestamp: '1767000000' },
        { value: '30', value_classification: 'Fear', timestamp: '1766900000' },
      ],
    });
    expect(fng).toEqual({
      value: 25,
      classification: 'Extreme Fear',
      observed_at: 1_767_000_000_000,
      previous: 30,
    });
    expect(mapFearGreed({ data: [] })).toBeNull();

    const chains = mapDefiChains(
      [
        { name: 'Ethereum', tokenSymbol: 'ETH', tvl: 60_000_000_000 },
        { name: 'Zero', tvl: 0 },
        { name: 'Solana', tokenSymbol: 'SOL', tvl: 12_000_000_000 },
        { name: 'Base', tvl: 4_000_000_000 },
      ],
      2,
    );
    expect(chains.map((chain) => chain.name)).toEqual(['Ethereum', 'Solana']);
    expect(chains[1].symbol).toBe('SOL');

    expect(
      mapMempool({ fastestFee: 12, halfHourFee: 8, hourFee: 6, economyFee: 2, minimumFee: 1 }),
    ).toEqual({ fastest: 12, half_hour: 8, hour: 6, economy: 2, minimum: 1 });
    expect(mapMempool({})).toBeNull();
  });

  it('maps venue spot prices, metals and prediction markets', () => {
    expect(mapCoinbaseSpot({ data: { amount: '95432.10' } })).toBe(95432.1);
    expect(mapCoinbaseSpot({ data: { amount: '0' } })).toBeNull();
    expect(
      mapKrakenSpot({ error: [], result: { XXBTZUSD: { c: ['95450.0', '1'] } } }),
    ).toBe(95450);
    expect(mapKrakenSpot({ result: {} })).toBeNull();

    const metal = mapMetalQuote(
      { symbol: 'xau', name: 'Gold', price: 4321.5, updatedAt: '2026-12-29T10:00:00Z', currency: 'USD' },
      'XAU',
    );
    expect(metal).toEqual({
      symbol: 'XAU',
      name: 'Gold',
      price: 4321.5,
      currency: 'USD',
      updated_at: Date.parse('2026-12-29T10:00:00Z'),
    });
    expect(mapMetalQuote({ symbol: 'XAG', price: 60 }, 'XAU')).toBeNull();
    expect(mapMetalQuote({ symbol: 'XAU', price: -1 })).toBeNull();

    const markets = mapPolymarket(
      [
        {
          id: 'm1',
          question: 'Will X happen?',
          slug: 'will-x',
          outcomes: '["Yes","No"]',
          outcomePrices: '["0.67","0.33"]',
          volume24hr: 120000,
          endDate: '2026-12-31T00:00:00Z',
          active: true,
          closed: false,
          events: [{ slug: 'event-x' }],
        },
        {
          id: 'm2',
          question: 'Closed market',
          outcomes: '["Yes","No"]',
          outcomePrices: '["1","0"]',
          closed: true,
        },
        {
          id: 'm3',
          question: 'Mismatched market',
          outcomes: '["Yes","No"]',
          outcomePrices: '["0.5"]',
        },
        {
          id: 'm4',
          question: 'Lower volume market',
          slug: 'lower',
          outcomes: '["A","B","C"]',
          outcomePrices: '["0.1","0.2","0.7"]',
          volume24hr: 5000,
        },
        {
          id: 'm5',
          question: 'Missing prices',
          outcomes: '["Yes","No"]',
          volume24hr: 999999,
        },
        {
          id: 'm6',
          question: 'Out-of-range prices',
          outcomes: '["Yes","No"]',
          outcomePrices: '["1.5","-0.5"]',
          volume24hr: 999998,
        },
        {
          id: 'm7',
          question: 'Non-numeric price',
          outcomes: '["Yes","No"]',
          outcomePrices: '["abc","0.5"]',
          volume24hr: 999997,
        },
      ],
      2,
    );
    expect(markets).toHaveLength(2);
    expect(markets[0]).toMatchObject({
      id: 'm1',
      leading: 'Yes',
      probability: 0.67,
      volume_24h: 120000,
      url: 'https://polymarket.com/event/event-x',
      end_date: Date.parse('2026-12-31T00:00:00Z'),
    });
    expect(markets[1]).toMatchObject({
      id: 'm4',
      leading: 'C',
      probability: 0.7,
      url: 'https://polymarket.com/event/lower',
    });
    expect(mapPolymarket([{ question: 'No prices', outcomes: '["Yes","No"]' }])).toEqual([]);
  });

  it('maps FiscalData debt and average rates', () => {
    const debt = mapFiscalDebt({
      data: [
        {
          record_date: '2026-12-25',
          tot_pub_debt_out_amt: '38400000000000',
          debt_held_public_amt: '30000000000000',
          intragov_hold_amt: '8400000000000',
        },
        {
          record_date: '2026-12-26',
          tot_pub_debt_out_amt: '38500000000000',
          debt_held_public_amt: '30100000000000',
          intragov_hold_amt: '8400000000000',
        },
        { record_date: 'bad-date', tot_pub_debt_out_amt: '1' },
      ],
    });
    expect(debt).toMatchObject({
      date: '2026-12-26',
      total: 38_500_000_000_000,
      change: 100_000_000_000,
      public_debt: 30_100_000_000_000,
    });
    expect(mapFiscalDebt({ data: [{ record_date: '2026-12-26', tot_pub_debt_out_amt: '10' }] })).toMatchObject({
      change: null,
      public_debt: null,
    });
    expect(mapFiscalDebt({ data: [] })).toBeNull();

    const rates = mapFiscalRates({
      data: [
        { record_date: '2026-11-30', security_desc: 'Total Interest-bearing Debt', avg_interest_rate_amt: '3.4', src_line_nbr: '9' },
        { record_date: '2026-11-30', security_desc: 'Treasury Notes', avg_interest_rate_amt: '3.451', src_line_nbr: '2' },
        { record_date: '2026-11-30', security_desc: 'Treasury Bills', avg_interest_rate_amt: '4.101', src_line_nbr: '1' },
        { record_date: '2026-10-31', security_desc: 'Treasury Bonds', avg_interest_rate_amt: '3.6', src_line_nbr: '3' },
      ],
    });
    expect(rates).toEqual([
      { security: 'Treasury Bills', type: '', rate: 4.101, date: '2026-11-30' },
      { security: 'Treasury Notes', type: '', rate: 3.451, date: '2026-11-30' },
      { security: 'Total Interest-bearing Debt', type: '', rate: 3.4, date: '2026-11-30' },
    ]);
    expect(mapFiscalRates({ data: [] })).toEqual([]);
  });

  it('dedupes FEMA declarations by disaster number', () => {
    const rows = mapFema({
      DisasterDeclarationsSummaries: [
        { disasterNumber: 4900, declarationType: 'dr', declarationDate: '2026-12-20T00:00:00.000Z', state: 'ca', incidentType: 'Fire', declarationTitle: 'California Wildfires' },
        { disasterNumber: 4900, declarationType: 'DR', declarationDate: '2026-12-20T00:00:00.000Z', state: 'CA', incidentType: 'Fire', declarationTitle: 'California Wildfires' },
        { disasterNumber: 4901, declarationType: 'EM', declarationDate: '2026-12-27T00:00:00.000Z', state: 'tx', incidentType: 'Severe Storm', declarationTitle: 'Texas Storms' },
        { disasterNumber: 4902, declarationType: 'DR', declarationDate: 'not-a-date', state: 'FL', incidentType: 'Flood' },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'fema-4901',
      number: 4901,
      type: 'EM',
      state: 'TX',
      incident: 'Severe Storm',
      title: 'Texas Storms',
      url: 'https://www.fema.gov/disaster/4901',
    });
    expect(rows[1]).toMatchObject({ number: 4900, type: 'DR', state: 'CA' });
    expect(mapFema({})).toEqual([]);
  });

  it('maps NWS extreme alerts, newest first, and drops duplicates', () => {
    const alerts = mapNws({
      features: [
        {
          id: 'a1',
          properties: {
            id: 'urn:1',
            event: 'Extreme Wind Warning',
            severity: 'Extreme',
            areaDesc: 'Coastal County',
            sent: '2026-12-29T09:00:00Z',
            expires: '2026-12-29T13:00:00Z',
          },
        },
        {
          properties: {
            id: 'urn:1',
            event: 'Extreme Wind Warning',
            severity: 'Extreme',
            areaDesc: 'Coastal County',
            sent: '2026-12-29T09:00:00Z',
          },
        },
        {
          properties: {
            id: 'urn:2',
            event: 'Flash Flood Emergency',
            severity: 'Extreme',
            areaDesc: 'Valley',
            sent: '2026-12-29T11:00:00Z',
            headline: 'Flash Flood Emergency in Valley',
          },
        },
        { properties: { areaDesc: 'No event field' } },
      ],
    });
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toMatchObject({
      id: 'urn:2',
      event: 'Flash Flood Emergency',
      area: 'Valley',
      headline: 'Flash Flood Emergency in Valley',
      sent: Date.parse('2026-12-29T11:00:00Z'),
      expires: null,
    });
    expect(alerts[1]).toMatchObject({
      event: 'Extreme Wind Warning',
      headline: 'Extreme Wind Warning · Coastal County',
    });
    expect(mapNws({ features: 'bad' })).toEqual([]);
  });

  it('maps NVD critical CVEs and sorts newest first', () => {
    const rows = mapNvd({
      vulnerabilities: [
        {
          cve: {
            id: 'CVE-2026-0002',
            published: '2026-12-28T10:00:00.000Z',
            descriptions: [{ lang: 'es', value: 'Texto' }, { lang: 'en', value: 'Older critical issue' }],
            metrics: {
              cvssMetricV31: [
                { cvssData: { baseScore: 9.1, baseSeverity: 'CRITICAL', vectorString: 'CVSS:3.1/AV:N' } },
              ],
            },
          },
        },
        {
          cve: {
            id: 'CVE-2026-0001',
            published: '2026-12-29T08:00:00.000Z',
            descriptions: [{ lang: 'en', value: 'Newer critical issue' }],
            metrics: {
              cvssMetricV2: [{ cvssData: { baseScore: 7.5, baseSeverity: 'HIGH' } }],
            },
          },
        },
        { cve: { id: 'NOT-A-CVE', published: '2026-12-29T08:00:00.000Z' } },
        { cve: { id: 'CVE-2026-0003', published: 'bad-date' } },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'CVE-2026-0001',
      score: 7.5,
      severity: 'HIGH',
      description: 'Newer critical issue',
      url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-0001',
    });
    expect(rows[1]).toMatchObject({ id: 'CVE-2026-0002', score: 9.1, severity: 'CRITICAL' });
    expect(severityFromScore(9)).toBe('CRITICAL');
    expect(severityFromScore(8.9)).toBe('HIGH');
    expect(severityFromScore(4)).toBe('MEDIUM');
    expect(severityFromScore(0.1)).toBe('LOW');
    expect(severityFromScore(0)).toBe('NONE');
    expect(mapNvd({})).toEqual([]);
  });

  it('maps Hacker News, Wikimedia, ISS, launches and space news', () => {
    const stories = mapHn({
      hits: [
        {
          objectID: '101',
          title: 'Show HN: A terminal',
          url: 'https://www.example.com/terminal',
          points: 300,
          num_comments: 42,
          author: 'pg',
          created_at: '2026-12-29T09:00:00Z',
        },
        { objectID: '102', title: 'Ask HN: Text post', points: 10, num_comments: 5, created_at: '2026-12-29T08:00:00Z' },
        { objectID: '103', title: '', url: 'https://example.com' },
      ],
    });
    expect(stories).toHaveLength(2);
    expect(stories[0]).toMatchObject({
      rank: 1,
      title: 'Show HN: A terminal',
      url: 'https://www.example.com/terminal',
      hn_url: 'https://news.ycombinator.com/item?id=101',
      points: 300,
      comments: 42,
      domain: 'example.com',
      published_at: Date.parse('2026-12-29T09:00:00Z'),
    });
    expect(stories[1]).toMatchObject({
      rank: 2,
      url: 'https://news.ycombinator.com/item?id=102',
      hn_url: 'https://news.ycombinator.com/item?id=102',
      domain: '',
    });

    const articles = mapWikimedia(
      {
        items: [
          {
            year: '2026',
            month: '12',
            day: '27',
            articles: [
              { article: 'Main_Page', views: 9_000_000 },
              { article: 'Special:Search', views: 8000 },
              { article: 'Quantum_computing', views: 123456 },
              { article: 'ChatGPT', views: 90000 },
              { article: 'Third_page', views: 50000 },
            ],
          },
        ],
      },
      2,
    );
    expect(articles).toEqual([
      {
        rank: 1,
        title: 'Quantum computing',
        views: 123456,
        url: 'https://en.wikipedia.org/wiki/Quantum_computing',
        date: '2026-12-27',
      },
      {
        rank: 2,
        title: 'ChatGPT',
        views: 90000,
        url: 'https://en.wikipedia.org/wiki/ChatGPT',
        date: '2026-12-27',
      },
    ]);
    expect(mapWikimedia({ items: [] })).toEqual([]);

    const iss = mapIss({ latitude: '-12.5', longitude: '130.25', altitude: 420.5, velocity: 27580, visibility: 'daylight', timestamp: 1767000000 });
    expect(iss).toEqual({
      lat: -12.5,
      lon: 130.25,
      altitude_km: 420.5,
      velocity_kmh: 27580,
      visibility: 'daylight',
      observed_at: 1_767_000_000_000,
    });
    expect(mapIss({ latitude: 10 })).toBeNull();

    const launchNow = NOW;
    const launches = mapLaunches(
      {
        results: [
          { id: 'past', name: 'Past launch', window_start: new Date(launchNow - 20 * 60_000).toISOString(), status: { name: 'Go' } },
          { id: 'done', name: 'Already flew', window_start: new Date(launchNow + 60 * 60_000).toISOString(), status: { name: 'Launch Successful' } },
          {
            id: 'b',
            name: 'Second flight',
            window_start: new Date(launchNow + 2 * 3_600_000).toISOString(),
            status: { name: 'TBD' },
            launch_service_provider: { name: 'Rocket Lab' },
          },
          {
            id: 'a',
            name: 'First flight',
            net: new Date(launchNow + 3_600_000).toISOString(),
            status: { name: 'Go' },
            launch_service_provider: { name: 'SpaceX' },
            pad: { name: 'Pad 39A', location: { name: 'Kennedy Space Center' } },
            url: 'https://ll.thespacedevs.com/2.3.0/launches/a/',
          },
          { id: 'c', name: 'No date' },
        ],
      },
      launchNow,
      2,
    );
    expect(launches).toHaveLength(2);
    expect(launches[0]).toMatchObject({
      id: 'a',
      name: 'First flight',
      provider: 'SpaceX',
      status: 'Go',
      location: 'Kennedy Space Center',
      url: 'https://ll.thespacedevs.com/2.3.0/launches/a/',
    });
    expect(launches[1]).toMatchObject({ id: 'b', provider: 'Rocket Lab', status: 'TBD', location: '' });

    const news = mapSpaceNews({
      results: [
        {
          id: 7,
          title: 'Rocket news',
          url: 'https://spaceflightnow.com/rocket',
          news_site: 'Spaceflight Now',
          published_at: '2026-12-29T07:30:00Z',
          summary: '  Several   words  ',
        },
        { id: 8, title: 'Bad URL', url: 'javascript:alert(1)' },
        { id: 9, title: '', url: 'https://example.com' },
      ],
    });
    expect(news).toEqual([
      {
        id: '7',
        title: 'Rocket news',
        site: 'Spaceflight Now',
        url: 'https://spaceflightnow.com/rocket',
        published_at: Date.parse('2026-12-29T07:30:00Z'),
        summary: 'Several words',
      },
    ]);
  });

  it('maps UK carbon intensity, generation mix and history', () => {
    const grid = mapGrid(
      {
        data: [
          {
            from: '2026-12-29T12:00Z',
            to: '2026-12-29T12:30Z',
            intensity: { actual: null, forecast: 210, index: 'moderate' },
          },
        ],
      },
      {
        data: {
          generationmix: [
            { fuel: 'wind', perc: 30 },
            { fuel: 'gas', perc: 45 },
            { fuel: 'coal', perc: 5 },
          ],
        },
      },
      {
        data: [
          { from: '2026-12-29T11:30Z', intensity: { actual: 200, forecast: 205 } },
          { from: '2026-12-29T12:00Z', intensity: { actual: null, forecast: 210 } },
          { from: 'bad', intensity: { actual: 1, forecast: 1 } },
          { from: '2026-12-29T12:30Z', intensity: { actual: null, forecast: null } },
        ],
      },
    );
    expect(grid).not.toBeNull();
    expect(grid).toMatchObject({
      actual: null,
      forecast: 210,
      index: 'moderate',
      from: '2026-12-29T12:00Z',
      to: '2026-12-29T12:30Z',
    });
    expect(grid!.mix.map((fuel) => fuel.fuel)).toEqual(['gas', 'wind', 'coal']);
    expect(grid!.history).toEqual([
      { from: '2026-12-29T11:30Z', actual: 200, forecast: 205 },
      { from: '2026-12-29T12:00Z', actual: null, forecast: 210 },
    ]);
    expect(mapGrid({ data: [] }, {}, {})).toBeNull();
    expect(mapGrid({ data: [{ intensity: { actual: null, forecast: null } }] }, {}, {})).toBeNull();
  });
});

describe('terminal freshness labels', () => {
  const def = TERMINAL_SOURCE_DEFS.binance;

  it('reports pending and loading before the first result', () => {
    expect(terminalFreshness(undefined, def, NOW)).toMatchObject({ label: 'PENDING', tone: 'dim' });
    expect(terminalFreshness(undefined, def, NOW, true)).toMatchObject({ label: 'LOADING', tone: 'amber' });
  });

  it('separates errors, last-good rows and live data', () => {
    const failed: TerminalSourceResult<unknown> = {
      status: 'error',
      data: null,
      error: 'HTTP 503',
      fetched_at: null,
      observed_at: null,
      last_attempt_at: NOW,
    };
    expect(terminalFreshness(failed, def, NOW)).toMatchObject({ label: 'UNAVAILABLE', tone: 'red' });

    expect(terminalFreshness(ok([1]), def, NOW)).toMatchObject({ label: 'LIVE · T-30s', tone: 'green' });
    expect(terminalFreshness(ok([1]), def, NOW + 11 * 60_000).label).toMatch(/^STALE · /);
    expect(terminalFreshness(ok([1]), def, NOW + 11 * 60_000).tone).toBe('amber');

    const lastGood: TerminalSourceResult<unknown> = { ...ok([1]), error: 'HTTP 500', last_attempt_at: NOW };
    expect(terminalFreshness(lastGood, def, NOW)).toMatchObject({ label: 'LAST GOOD · T-30s', tone: 'amber' });
    expect(terminalFreshness(lastGood, def, NOW).title).toContain('refresh failed: HTTP 500');

    const partial: TerminalSourceResult<unknown> = {
      ...ok([1]),
      warning: 'Coinbase unavailable: HTTP 500',
    };
    const partialView = terminalFreshness(partial, def, NOW);
    expect(partialView).toMatchObject({ label: 'PARTIAL · T-30s', tone: 'amber' });
    expect(partialView.title).toContain('Coinbase unavailable');

    const cached: TerminalSourceResult<unknown> = { ...ok([1]), cached: true };
    const cachedView = terminalFreshness(cached, def, NOW);
    expect(cachedView).toMatchObject({ label: 'LAST GOOD · T-30s', tone: 'amber' });
    expect(cachedView.title).toContain('cached from an earlier visit');
  });
});

describe('terminal panel health', () => {
  it('marks all-live panels green and reports failed or partial sources', () => {
    const id = <T,>(data: T): TerminalSourceResult<T> => ({
      status: 'ok',
      data,
      error: null,
      fetched_at: NOW - 10_000,
      observed_at: null,
      last_attempt_at: NOW - 10_000,
    });
    const failing: TerminalSourceResult<unknown> = {
      status: 'ok',
      data: { price: 1 },
      error: 'HTTP 429',
      warning: null,
      fetched_at: NOW - 10_000,
      observed_at: null,
      last_attempt_at: NOW,
    };
    const results = {
      nvd: id([]),
      nws: id([]),
      fema: failing,
      grid: id({}),
    } as unknown as TerminalResults;
    expect(terminalPanelHealth(results, ['nvd'], NOW)).toMatchObject({ tone: 'green', label: 'ALL 1 LIVE', issues: [] });
    const emergency = terminalPanelHealth(results, ['nws', 'fema'], NOW);
    expect(emergency.tone).toBe('amber');
    expect(emergency.label).toBe('1 ISSUE · 1/2 LIVE');
    expect(emergency.issues[0]).toMatchObject({ key: 'fema', provider: 'FEMA', tone: 'amber', text: 'HTTP 429' });
    // Missing rows are loading, not live.
    expect(terminalPanelHealth(results, ['nws', 'binance'], NOW).label).toBe('LOADING');
    const none: TerminalSourceResult<unknown> = {
      status: 'error',
      data: null,
      error: 'HTTP 500',
      fetched_at: null,
      observed_at: null,
      last_attempt_at: NOW,
    };
    const down = terminalPanelHealth({ ...results, grid: none } as unknown as TerminalResults, ['grid'], NOW);
    expect(down.tone).toBe('red');
    expect(down.issues[0]).toMatchObject({ key: 'grid', tone: 'red' });
  });
});

describe('terminal time display and announcements', () => {
  it('formats a UTC clock and compact times, and marks local time clearly', () => {
    const ms = Date.parse('2026-12-29T23:05:09Z');
    expect(formatClockTime(ms, 'utc')).toBe('2026-12-29 23:05:09 UTC');
    expect(formatCompactTime(ms, 'utc')).toBe('29 DEC 23:05 UTC');
    const local = new Date(ms);
    const pad = (value: number) => String(value).padStart(2, '0');
    expect(formatClockTime(ms, 'local')).toBe(
      `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(
        local.getMinutes(),
      )}:${pad(local.getSeconds())} LOCAL`,
    );
    expect(formatCompactTime(ms, 'local')).toMatch(/^29 DEC \d{2}:\d{2} LOCAL$/);
    expect(formatClockTime(Number.NaN, 'utc')).toBe('—');
  });

  it('writes short screen-reader announcements for lookup results', () => {
    expect(lookupAnnouncementText({ status: 'idle' })).toBe('');
    expect(lookupAnnouncementText({ status: 'searching', query: 'BTC' })).toBe('Looking up BTC.');
    expect(lookupAnnouncementText({ status: 'error', query: 'BTC', error: 'HTTP 400' })).toBe('Lookup failed for BTC.');
    expect(lookupAnnouncementText({ status: 'done', outcome: { kind: 'help' } })).toBe('Command help is shown.');
    expect(
      lookupAnnouncementText({
        status: 'done',
        outcome: {
          kind: 'cve',
          data: {
            id: 'CVE-2024-3094',
            title: 'xz',
            description: 'xz',
            published_at: null,
            updated_at: null,
            assigner: 'mitre',
            score: 10,
            severity: 'CRITICAL',
            vector: null,
            url: 'https://www.cve.org/CVERecord?id=CVE-2024-3094',
            nvd_url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3094',
            kev: null,
            kev_error: null,
            kev_released_at: null,
            epss: null,
            epss_error: null,
            epss_score_date: null,
          },
        },
      }),
    ).toBe('CVE lookup ready for CVE-2024-3094. CRITICAL, CVSS 10.');
    expect(
      lookupAnnouncementText({
        status: 'done',
        outcome: { kind: 'search', query: 'xz', hits: [], loadingFeeds: false },
      }),
    ).toBe('Search for xz found 0 hits.');
    expect(
      lookupAnnouncementText({
        status: 'done',
        outcome: { kind: 'search', query: 'xz', hits: [], loadingFeeds: true },
      }),
    ).toBe('Feeds are still loading. Run the search again in a moment.');
  });

  it('maps Binance klines closes and rejects malformed series', () => {
    expect(
      mapKlines([
        [1, '1', '2', '0.5', '10.5'],
        [2, '1', '2', '0.5', '11.25'],
        [3, '1', '2', '0.5', 'bad'],
        [4, '1', '2', '0.5', '12'],
      ]),
    ).toEqual([10.5, 11.25, 12]);
    expect(mapKlines([[1, '1', '2', '0.5', '10']])).toBeNull();
    expect(mapKlines({})).toBeNull();
    const many = Array.from({ length: 30 }, (_, index) => [index, '1', '2', '0.5', String(index + 1)]);
    expect(mapKlines(many)).toHaveLength(25);
    expect(mapKlines(many)![0]).toBe(6);
  });
});

describe('terminal command parsing and lookups', () => {
  it('validates IPv4 and IPv6 inputs', () => {
    expect(isIpv4('8.8.8.8')).toBe(true);
    expect(isIpv4('0.0.0.0')).toBe(true);
    expect(isIpv4('255.255.255.255')).toBe(true);
    expect(isIpv4('256.1.1.1')).toBe(false);
    expect(isIpv4('01.2.3.4')).toBe(false);
    expect(isIpv4('1.2.3')).toBe(false);
    expect(isIpv4('a.b.c.d')).toBe(false);
    expect(isIpv6('2001:4860:4860::8888')).toBe(true);
    expect(isIpv6('::1')).toBe(true);
    expect(isIpv6('not:an:ip::zz')).toBe(false);
    expect(isIpv6('8.8.8.8')).toBe(false);
  });

  it('classifies commands, tickers, lookups and free-text searches', () => {
    expect(parseTerminalCommand('  help ')).toEqual({ kind: 'help' });
    expect(parseTerminalCommand('?')).toEqual({ kind: 'help' });
    expect(parseTerminalCommand('CLS')).toEqual({ kind: 'clear' });
    expect(parseTerminalCommand('clear')).toEqual({ kind: 'clear' });
    expect(parseTerminalCommand('reload')).toEqual({ kind: 'refresh' });
    expect(parseTerminalCommand('   ')).toBeNull();

    expect(parseTerminalCommand('cve-2024-3094')).toEqual({ kind: 'cve', value: 'CVE-2024-3094' });
    expect(parseTerminalCommand('CVE-2024-123')).toEqual({ kind: 'search', value: 'CVE-2024-123' });
    expect(parseTerminalCommand('8.8.8.8')).toEqual({ kind: 'ip', value: '8.8.8.8' });
    expect(parseTerminalCommand('2001:4860:4860::8888')).toEqual({ kind: 'ip', value: '2001:4860:4860::8888' });

    expect(parseTerminalCommand('BTC')).toEqual({ kind: 'ticker', value: 'BTC' });
    expect(parseTerminalCommand('PEPE')).toEqual({ kind: 'ticker', value: 'PEPE' });
    expect(parseTerminalCommand('BTCUSDT')).toEqual({ kind: 'ticker', value: 'BTCUSDT' });
    expect(parseTerminalCommand('GOLD')).toEqual({ kind: 'ticker', value: 'GOLD' });
    expect(parseTerminalCommand('$pepe')).toEqual({ kind: 'ticker', value: 'PEPE' });
    expect(parseTerminalCommand('$BTCUSDT')).toEqual({ kind: 'ticker', value: 'BTCUSDT' });
    expect(parseTerminalCommand('$pepe!')).toEqual({ kind: 'search', value: '$pepe!' });

    // Lowercase words stay searches so "link", "near" or "gold" can find text rows.
    expect(parseTerminalCommand('btc')).toEqual({ kind: 'search', value: 'btc' });
    expect(parseTerminalCommand('gold price')).toEqual({ kind: 'search', value: 'gold price' });
    expect(parseTerminalCommand('critical vulns')).toEqual({ kind: 'search', value: 'critical vulns' });
  });

  it('parses Shodan InternetDB and RIPEstat responses', () => {
    expect(
      mapShodan(
        { ip: '8.8.8.8', ports: [53, '443', 'bad'], hostnames: ['dns.google', 7], tags: ['cloud'], vulns: ['CVE-2022-0001'] },
        '1.1.1.1',
      ),
    ).toEqual({
      ip: '8.8.8.8',
      ports: [53, 443],
      hostnames: ['dns.google'],
      tags: ['cloud'],
      vulns: ['CVE-2022-0001'],
    });
    expect(mapShodan({ detail: 'No information available' }, '192.0.2.1')).toBeNull();
    expect(mapShodan({ ports: [] }, '192.0.2.1')).toEqual({
      ip: '192.0.2.1',
      ports: [],
      hostnames: [],
      tags: [],
      vulns: [],
    });

    expect(
      mapRipestat({
        data: {
          resource: '8.8.8.0/24',
          announced: true,
          asns: [{ asn: 15169, holder: 'GOOGLE' }, { asn: null, holder: '' }],
          block: { resource: 'NET-8-0-0-0-1', desc: 'Level 3 Parent' },
          related_prefixes: ['8.8.8.0/24', '8.8.4.0/24'],
        },
      }),
    ).toEqual({
      resource: '8.8.8.0/24',
      announced: true,
      asns: [{ asn: 15169, holder: 'GOOGLE' }],
      block: 'NET-8-0-0-0-1 · Level 3 Parent',
      related_prefixes: ['8.8.8.0/24', '8.8.4.0/24'],
    });
    expect(mapRipestat({ data: {} })).toBeNull();
  });

  it('parses a MITRE CVE 5 record and picks the highest published CVSS score', () => {
    const record = parseCveRecord({
      cveMetadata: {
        cveId: 'cve-2024-3094',
        datePublished: '2024-03-29T15:00:00Z',
        dateUpdated: '2024-04-01T12:00:00Z',
        assignerShortName: 'mitre',
      },
      containers: {
        cna: {
          title: 'Malicious code in xz',
          descriptions: [
            { lang: 'es', value: 'Descripcion' },
            { lang: 'en', value: 'Malicious code in xz libraries.' },
          ],
          metrics: [
            {
              cvssV3_1: {
                baseScore: 10,
                baseSeverity: 'CRITICAL',
                vectorString: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H',
              },
            },
          ],
        },
        adp: [
          {
            metrics: [
              { cvssV4_0: { baseScore: 9.3, baseSeverity: 'CRITICAL', vectorString: 'CVSS:4.0/AV:N' } },
            ],
          },
        ],
      },
    });
    expect(record).toEqual({
      id: 'CVE-2024-3094',
      title: 'Malicious code in xz',
      description: 'Malicious code in xz libraries.',
      published_at: Date.parse('2024-03-29T15:00:00Z'),
      updated_at: Date.parse('2024-04-01T12:00:00Z'),
      assigner: 'mitre',
      score: 10,
      severity: 'CRITICAL',
      vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H',
      url: 'https://www.cve.org/CVERecord?id=CVE-2024-3094',
      nvd_url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3094',
      kev: null,
      kev_error: null,
      kev_released_at: null,
      epss: null,
      epss_error: null,
      epss_score_date: null,
    });

    const bare = parseCveRecord({
      cveMetadata: { cveId: 'CVE-2026-9999' },
      containers: { cna: { descriptions: [{ lang: 'en', value: 'A long description without metrics.' }] } },
    });
    expect(bare).toMatchObject({
      id: 'CVE-2026-9999',
      title: 'A long description without metrics.',
      score: null,
      severity: 'UNKNOWN',
      vector: null,
      published_at: null,
    });
    expect(parseCveRecord({ cveMetadata: { cveId: 'invalid' } })).toBeNull();
  });
});

describe('terminal text search', () => {
  const results: TerminalResults = {
    binance: ok([
      {
        symbol: 'BTCUSDT',
        base: 'BTC',
        name: 'Bitcoin',
        last: 95000,
        change_24h_pct: 2.5,
        high: 96000,
        low: 93000,
        volume: 10,
        quote_volume: 1_000_000_000,
      },
    ]),
    metals: ok([{ symbol: 'XAU', name: 'Gold', price: 4300, currency: 'USD', updated_at: null }]),
    mempool: ok({ fastest: 12, half_hour: 8, hour: 6, economy: 2, minimum: 1 }),
    nvd: ok([
      {
        id: 'CVE-2026-0001',
        score: 9.8,
        severity: 'CRITICAL',
        description: 'Remote code execution in Example Server',
        published_at: NOW - 3_600_000,
        url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-0001',
      },
    ]),
    launches: ok([
      {
        id: 'l1',
        name: 'Falcon 9',
        provider: 'SpaceX',
        status: 'Go',
        start: NOW + 3_600_000,
        location: 'Kennedy Space Center',
        url: 'https://ll.thespacedevs.com/2.3.0/launches/l1/',
      },
    ]),
    grid: {
      status: 'error',
      data: null,
      error: 'HTTP 500',
      fetched_at: null,
      observed_at: null,
      last_attempt_at: NOW,
    },
  };

  it('finds rows across loaded sources and ignores failed ones', () => {
    const btc = searchTerminalResults(results, 'bitcoin');
    // ONCHAIN ranks first because "Bitcoin" is in its title; the CRYPTO hit matches in the detail.
    expect(btc.map((hit) => hit.panel)).toEqual(['ONCHAIN', 'CRYPTO']);
    const cryptoHit = btc.find((hit) => hit.panel === 'CRYPTO');
    expect(cryptoHit?.title).toContain('BTC');
    expect(cryptoHit?.url).toBeNull();

    const gold = searchTerminalResults(results, 'gold');
    expect(gold.map((hit) => hit.panel)).toEqual(['METALS']);

    const cve = searchTerminalResults(results, 'cve-2026-0001');
    expect(cve[0]).toMatchObject({
      panel: 'CYBER',
      url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-0001',
    });

    const execution = searchTerminalResults(results, 'execution');
    expect(execution.map((hit) => hit.panel)).toEqual(['CYBER']);

    const http = searchTerminalResults(results, 'http');
    expect(http).toEqual([]);

    expect(searchTerminalResults(results, '')).toEqual([]);
    expect(searchTerminalResults(results, '   ')).toEqual([]);
    expect(searchTerminalResults(results, 'zzzz-no-match')).toEqual([]);
  });

  it('requires every token and does not link raw launch API URLs', () => {
    const launch = searchTerminalResults(results, 'falcon spacex');
    expect(launch).toHaveLength(1);
    expect(launch[0]).toMatchObject({ panel: 'SPACE' });
    expect(launch[0].url).toBeNull();
    expect(searchTerminalResults(results, 'falcon gold')).toEqual([]);
    expect(searchTerminalResults(results, 'satoshi')).toEqual([]);
    expect(searchTerminalResults(results, 'fastest fee')).toHaveLength(1);
  });
});
