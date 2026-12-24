import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADVISORIES_URL,
  CYBER_STALE_AFTER_MS,
  countryNameFor,
  fetchAdvisories,
  fetchCyberOverview,
  fetchEpssSnapshot,
  fetchKevCatalog,
  kevAddedWithin,
  mapAdvisories,
  mapEpssSnapshot,
  mapKevCatalog,
  mapTorRelays,
  parseUtc,
} from '../src/lib/cyber';

const DAY = 86_400_000;

// Shape copied from the real cisagov/kev-data file (fields trimmed).
const KEV_RAW = {
  title: 'CISA Catalog of Known Exploited Vulnerabilities',
  catalogVersion: '2026.12.23',
  dateReleased: '2026-12-23T17:48:01.4745Z',
  count: 4,
  vulnerabilities: [
    {
      cveID: 'CVE-2021-44228',
      vendorProject: 'Apache',
      product: 'Log4j2',
      vulnerabilityName: 'Apache Log4j2 Remote Code Execution Vulnerability',
      dateAdded: '2021-12-10',
      shortDescription: 'JNDI features do not protect against attacker-controlled endpoints.',
      requiredAction: 'Apply updates per vendor instructions.',
      dueDate: '2021-12-24',
      knownRansomwareCampaignUse: 'Known',
      notes: 'https://logging.apache.org/log4j/2.x/security.html ; https://nvd.nist.gov/vuln/detail/CVE-2021-44228',
      cwes: ['CWE-20', 'CWE-400', 'CWE-502'],
    },
    {
      cveID: 'CVE-2026-144980',
      vendorProject: 'Six Apart',
      product: 'Movable Type',
      vulnerabilityName: 'Six Apart Movable Type Observable Discrepancy Vulnerability',
      dateAdded: '2026-12-23',
      shortDescription: 'Observable discrepancy in its Data API.',
      dueDate: '2026-12-26',
      knownRansomwareCampaignUse: 'Unknown',
      notes: 'https://www.sixapart.jp/movabletype/news/2026/12/22-1100.html ; BOD 26-04: https://www.cisa.gov/x',
      cwes: ['CWE-203'],
    },
    { cveID: 'not-a-cve', dateAdded: '2026-12-01' },
    { cveID: 'CVE-2026-0001', dateAdded: 'garbage' },
  ],
};

describe('timestamp parsing', () => {
  it('treats bare dates, zone-less ISO and Onionoo times as UTC', () => {
    expect(parseUtc('2026-12-23')).toBe(Date.UTC(2026, 11, 23));
    expect(parseUtc('2026-12-24 15:00:00')).toBe(Date.UTC(2026, 11, 24, 15));
    expect(parseUtc('2026-12-23T17:48:01Z')).toBe(Date.UTC(2026, 11, 23, 17, 48, 1));
    expect(parseUtc('')).toBeNull();
    expect(parseUtc(42)).toBeNull();
  });
});

describe('CISA KEV mapping', () => {
  it('keeps valid rows newest first and reads CISA fields faithfully', () => {
    const catalog = mapKevCatalog(KEV_RAW);
    expect(catalog.version).toBe('2026.12.23');
    expect(catalog.released_at).toBe(Date.parse('2026-12-23T17:48:01.4745Z'));
    expect(catalog.entries.map((e) => e.cve)).toEqual(['CVE-2026-144980', 'CVE-2021-44228']);
    const log4j = catalog.entries[1];
    expect(log4j.ransomware).toBe(true);
    expect(log4j.due_date).toBe(Date.UTC(2021, 11, 24));
    expect(log4j.reference_url).toBe('https://logging.apache.org/log4j/2.x/security.html');
    expect(log4j.nvd_url).toBe('https://nvd.nist.gov/vuln/detail/CVE-2021-44228');
    expect(log4j.cwes).toEqual(['CWE-20', 'CWE-400', 'CWE-502']);
    expect(catalog.entries[0].ransomware).toBe(false);
  });

  it('counts entries added in a recent window', () => {
    const { entries } = mapKevCatalog(KEV_RAW);
    const now = Date.UTC(2026, 11, 24, 12);
    expect(kevAddedWithin(entries, 7, now).map((e) => e.cve)).toEqual(['CVE-2026-144980']);
    expect(kevAddedWithin(entries, 365 * 10, now)).toHaveLength(2);
  });

  it('returns an empty catalog for malformed input', () => {
    expect(mapKevCatalog(null).entries).toEqual([]);
    expect(mapKevCatalog({ vulnerabilities: 'x' }).entries).toEqual([]);
  });
});

describe('GitHub advisory mapping', () => {
  const raw = [
    {
      ghsa_id: 'GHSA-aaaa-bbbb-cccc',
      cve_id: 'CVE-2026-1111',
      html_url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
      summary: 'Prototype pollution in example-lib',
      severity: 'critical',
      published_at: '2026-12-24T08:00:00Z',
      vulnerabilities: [
        { package: { ecosystem: 'npm', name: 'example-lib' } },
        { package: { ecosystem: 'npm', name: 'example-lib' } },
      ],
      cvss: { score: 9.8 },
      epss: [{ percentage: 0.0123, percentile: 0.8 }],
    },
    {
      ghsa_id: 'GHSA-dddd-eeee-ffff',
      cve_id: null,
      html_url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff',
      summary: 'Path traversal',
      severity: 'weird',
      published_at: '2026-12-24T10:00:00Z',
      vulnerabilities: [{ package: { ecosystem: 'pip', name: 'other' } }],
      cvss: { score: null },
    },
    { ghsa_id: 'GHSA-bad', html_url: 'https://evil.example/x', published_at: '2026-12-24T10:00:00Z' },
  ];

  it('maps severity, packages, CVSS and EPSS, newest first, and drops unsafe links', () => {
    const list = mapAdvisories(raw);
    expect(list.map((a) => a.id)).toEqual(['GHSA-dddd-eeee-ffff', 'GHSA-aaaa-bbbb-cccc']);
    expect(list[0].severity).toBe('unknown');
    expect(list[0].cve).toBeNull();
    expect(list[0].cvss).toBeNull();
    expect(list[1]).toMatchObject({
      cve: 'CVE-2026-1111',
      severity: 'critical',
      ecosystems: ['npm'],
      packages: ['example-lib'],
      cvss: 9.8,
      epss: 0.0123,
    });
  });

  it('uses only the unauthenticated reviewed-advisories endpoint', () => {
    expect(ADVISORIES_URL).toContain('api.github.com/advisories?type=reviewed');
  });

  it('labels rate limiting clearly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })));
    const result = await fetchAdvisories(Date.UTC(2026, 11, 24));
    expect(result.status).toBe('error');
    expect(result.error).toContain('rate limited');
  });
});

describe('Tor relay aggregation', () => {
  const raw = {
    relays_published: '2026-12-24 15:00:00',
    relays: [
      { country: 'de', observed_bandwidth: 1000, flags: ['Running', 'Exit'] },
      { country: 'de', observed_bandwidth: 500, flags: ['Running'] },
      { country: 'us', observed_bandwidth: 4000, flags: ['Running', 'Exit'] },
      { country: 'xz', observed_bandwidth: 10 },
      { observed_bandwidth: 20 },
    ],
  };

  it('aggregates relays, exits and bandwidth per country and keeps unknown separate', () => {
    const summary = mapTorRelays(raw);
    expect(summary.published_at).toBe(Date.UTC(2026, 11, 24, 15));
    expect(summary).toMatchObject({ relays: 5, exits: 2, bandwidth: 5530, unknown_country: 2 });
    expect(summary.countries).toEqual([
      { cc: 'DE', relays: 2, exits: 1, bandwidth: 1500 },
      { cc: 'US', relays: 1, exits: 1, bandwidth: 4000 },
    ]);
  });

  it('resolves country names with a code fallback', () => {
    expect(countryNameFor('DE')).toBe('Germany');
    expect(countryNameFor('??')).toBe('??');
  });
});

describe('EPSS snapshot', () => {
  it('keeps only valid CVE scores in range', () => {
    const snap = mapEpssSnapshot({
      generated_at: '2026-12-24T06:10:00Z',
      score_date: '2026-12-23',
      model_version: 'v2025.03.14',
      scores: {
        'CVE-2021-44228': [0.94358, 0.99961],
        'CVE-2026-1': [0.1, 0.2],
        'CVE-2026-0002': [1.5, 0.2],
        'CVE-2026-0003': ['0.25', '0.5'],
      },
    });
    expect(snap.score_date).toBe(Date.UTC(2026, 11, 23));
    expect([...snap.scores.keys()]).toEqual(['CVE-2021-44228', 'CVE-2026-0003']);
    expect(snap.scores.get('CVE-2026-0003')).toEqual({ epss: 0.25, percentile: 0.5 });
  });

  it('reports a missing snapshot as MISSING, not an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    const result = await fetchEpssSnapshot();
    expect(result.status).toBe('missing');
  });
});

describe('combined fetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps other feeds when one fails and labels freshness from the catalog release', async () => {
    const now = Date.parse('2026-12-24T12:00:00Z');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes('kev-data')) return new Response(JSON.stringify(KEV_RAW));
        if (url.includes('onionoo')) throw new TypeError('Failed to fetch');
        if (url.includes('api.github.com')) return new Response('[]');
        return new Response('missing', { status: 404 });
      }),
    );
    const overview = await fetchCyberOverview(now);
    expect(overview.kev.status).toBe('ok');
    expect(overview.kev.freshness.state).toBe('live');
    expect(overview.kev.data?.entries).toHaveLength(2);
    expect(overview.tor.status).toBe('error');
    expect(overview.tor.error).toContain('fetch failed');
    expect(overview.advisories.status).toBe('ok');
    expect(overview.advisories.freshness.state).toBe('empty');
    expect(overview.epss.status).toBe('missing');
  });

  it('marks an old catalog STALE', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(KEV_RAW))));
    const later = Date.parse('2026-12-23T17:48:01Z') + CYBER_STALE_AFTER_MS.kev + DAY;
    const result = await fetchKevCatalog(later);
    expect(result.freshness.state).toBe('stale');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
