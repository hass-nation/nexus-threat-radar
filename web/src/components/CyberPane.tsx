import { For, Show, createMemo, createSignal } from 'solid-js';
import { fmtRelativeTime, fmtUtcCompact, formatBytes, formatNumber, isHttpUrl } from '../lib/format';
import {
  EPSS_SOURCE_URL,
  KEV_MIRROR_URL,
  countryNameFor,
  kevAddedWithin,
  type Advisory,
  type CyberOverview,
  type EpssScore,
  type KevEntry,
} from '../lib/cyber';
import { sourceFreshnessView } from '../lib/marketView';

const KEV_LIST_LIMIT = 40;
const ADVISORY_LIST_LIMIT = 30;
const TOR_LIST_LIMIT = 15;

type KevSort = 'newest' | 'epss';

function Badge(props: { label: string; tone: string; title?: string }) {
  return (
    <span class={`mini-chip tone-${props.tone}`} title={props.title}>
      {props.label}
    </span>
  );
}

/** `2026-12-23` (UTC) for day-resolution dates such as KEV due dates. */
function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function pct(value: number, digits = 1): string {
  return `${formatNumber(value * 100, digits)}%`;
}

function epssTone(score: EpssScore): string {
  if (score.epss >= 0.5) return 'red';
  if (score.epss >= 0.1) return 'amber';
  return 'dim';
}

const SEVERITY_TONE: Record<Advisory['severity'], string> = {
  critical: 'red',
  high: 'amber',
  medium: 'cyan',
  low: 'dim',
  unknown: 'dim',
};

export interface CyberPaneProps {
  cyber: CyberOverview | null;
  loading: boolean;
  nowMs: number;
  usingReplay: boolean;
  selectedCountry: string | null;
  onLocateCountry: (cc: string) => void;
  onRetry: () => void;
}

export function CyberPane(props: CyberPaneProps) {
  /* ---- KEV + EPSS ---- */
  const kevResult = () => props.cyber?.kev ?? null;
  const kevView = () => sourceFreshnessView(kevResult(), props.nowMs, props.loading);
  const kevEntries = () => (kevResult()?.status === 'ok' ? kevResult()!.data?.entries ?? [] : []);
  const epssResult = () => props.cyber?.epss ?? null;
  const epssView = () => sourceFreshnessView(epssResult(), props.nowMs, props.loading);
  const epssScores = () => (epssResult()?.status === 'ok' ? epssResult()!.data?.scores ?? null : null);

  const [kevQuery, setKevQuery] = createSignal('');
  const [ransomwareOnly, setRansomwareOnly] = createSignal(false);
  const [kevSort, setKevSort] = createSignal<KevSort>('newest');

  const addedWeek = createMemo(() => kevAddedWithin(kevEntries(), 7, props.nowMs).length);
  const addedMonth = createMemo(() => kevAddedWithin(kevEntries(), 30, props.nowMs).length);
  const ransomwareCount = createMemo(() => kevEntries().filter((entry) => entry.ransomware).length);

  const kevRows = createMemo<KevEntry[]>(() => {
    const query = kevQuery().trim().toLowerCase();
    let rows = kevEntries();
    if (ransomwareOnly()) rows = rows.filter((entry) => entry.ransomware);
    if (query) {
      rows = rows.filter((entry) =>
        `${entry.cve} ${entry.vendor} ${entry.product} ${entry.name}`.toLowerCase().includes(query),
      );
    }
    const scores = epssScores();
    if (kevSort() === 'epss' && scores) {
      // Unscored CVEs sort last; they are unknown, not zero.
      rows = [...rows].sort(
        (a, b) => (scores.get(b.cve)?.epss ?? -1) - (scores.get(a.cve)?.epss ?? -1),
      );
    }
    return rows;
  });

  /* ---- GitHub advisories ---- */
  const advResult = () => props.cyber?.advisories ?? null;
  const advView = () => sourceFreshnessView(advResult(), props.nowMs, props.loading);
  const advisories = () => (advResult()?.status === 'ok' ? advResult()!.data ?? [] : []);
  const advCount = (severity: Advisory['severity']) =>
    advisories().filter((advisory) => advisory.severity === severity).length;

  /* ---- Tor ---- */
  const torResult = () => props.cyber?.tor ?? null;
  const torView = () => sourceFreshnessView(torResult(), props.nowMs, props.loading);
  const tor = () => (torResult()?.status === 'ok' ? torResult()!.data : null);
  const torMax = () => tor()?.countries[0]?.relays ?? 1;

  return (
    <div class="tab-pane cyber-pane">
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS GATEWAY TELEMETRY ONLY · CYBER FEEDS STAY AT THE LATEST FETCH
        </div>
      </Show>

      {/* ------------------------------------------------------------ KEV */}
      <div class="pane-label-row">
        <span class="section-label">EXPLOITED VULNERABILITIES · CISA KEV</span>
        <Badge label={kevView().label} tone={kevView().tone} title={kevView().title} />
      </div>
      <p class="pane-note">
        Vulnerabilities CISA has evidence are being exploited in the wild, read from CISA's official{' '}
        <a href={KEV_MIRROR_URL} target="_blank" rel="noopener noreferrer">
          GitHub mirror ↗
        </a>
        . "Ransomware" means CISA lists known use in ransomware campaigns. EPSS is{' '}
        <a href={EPSS_SOURCE_URL} target="_blank" rel="noopener noreferrer">
          FIRST's ↗
        </a>{' '}
        estimated probability of exploitation in the next 30 days, from a daily snapshot.
      </p>
      <Show when={kevResult()?.status === 'error'}>
        <div class="inline-error">
          CISA KEV FAILED: {kevResult()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show
        when={kevEntries().length > 0}
        fallback={
          <Show when={!props.loading && kevResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO KEV ENTRIES</div>
              <div class="empty-note">The catalog has not loaded yet.</div>
            </div>
          </Show>
        }
      >
        <div class="env-stats" aria-label="KEV catalog summary">
          <div class="env-stat">
            <span class="env-stat-key">CATALOG</span>
            <span class="env-stat-val">{formatNumber(kevEntries().length, 0)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">ADDED 7D</span>
            <span class="env-stat-val tone-amber">{formatNumber(addedWeek(), 0)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">ADDED 30D</span>
            <span class="env-stat-val">{formatNumber(addedMonth(), 0)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">RANSOMWARE</span>
            <span class="env-stat-val tone-red">{formatNumber(ransomwareCount(), 0)}</span>
          </div>
        </div>

        <div class="cyber-controls">
          <input
            type="search"
            class="news-filter-input"
            placeholder="Filter by CVE, vendor or product…"
            aria-label="Filter exploited vulnerabilities"
            value={kevQuery()}
            onInput={(event) => setKevQuery(event.currentTarget.value)}
          />
          <div class="segmented" role="group" aria-label="Sort exploited vulnerabilities">
            <button
              type="button"
              class="seg-button"
              classList={{ active: kevSort() === 'newest' }}
              aria-pressed={kevSort() === 'newest'}
              onClick={() => setKevSort('newest')}
            >
              NEWEST
            </button>
            <button
              type="button"
              class="seg-button"
              classList={{ active: kevSort() === 'epss' }}
              aria-pressed={kevSort() === 'epss'}
              disabled={!epssScores()}
              title={epssScores() ? 'Highest EPSS first' : 'EPSS snapshot not available'}
              onClick={() => setKevSort('epss')}
            >
              EPSS
            </button>
          </div>
          <button
            type="button"
            class="seg-button cyber-toggle"
            classList={{ active: ransomwareOnly() }}
            aria-pressed={ransomwareOnly()}
            onClick={() => setRansomwareOnly(!ransomwareOnly())}
          >
            RANSOMWARE ONLY
          </button>
        </div>
        <div class="cyber-subsource">
          <span>EPSS</span>
          <Badge label={epssView().label} tone={epssView().tone} title={epssView().title} />
          <Show when={epssResult()?.status === 'ok' && epssResult()!.data}>
            {(data) => (
              <span class="dim">
                {formatNumber(data().scores.size, 0)} CVEs scored
                {data().score_date !== null ? ` · scores for ${isoDate(data().score_date!)}` : ''}
              </span>
            )}
          </Show>
          <Show when={epssResult()?.status === 'missing'}>
            <span class="dim">snapshot not published yet; EPSS columns stay empty</span>
          </Show>
        </div>

        <Show
          when={kevRows().length > 0}
          fallback={
            <div class="empty-block compact">
              <div class="empty-title">NO MATCHES</div>
              <div class="empty-note">No KEV entry matches this filter.</div>
            </div>
          }
        >
          <ul class="mini-list cyber-list">
            <For each={kevRows().slice(0, KEV_LIST_LIMIT)}>
              {(entry) => {
                const score = () => epssScores()?.get(entry.cve) ?? null;
                return (
                  <li class="mini-list-row cyber-row">
                    <div class="cyber-row-head">
                      <a class="cyber-id" href={entry.nvd_url} target="_blank" rel="noopener noreferrer">
                        {entry.cve} ↗
                      </a>
                      <Show when={entry.ransomware}>
                        <span class="cat-badge alert-red">RANSOMWARE</span>
                      </Show>
                      <Show when={score()}>
                        {(s) => (
                          <span
                            class={`mini-chip tone-${epssTone(s())}`}
                            title={`EPSS ${pct(s().epss, 2)} · percentile ${pct(s().percentile, 1)}`}
                          >
                            EPSS {pct(s().epss)}
                          </span>
                        )}
                      </Show>
                      <span class="cyber-time dim" title="Date CISA added the entry (day resolution)">
                        added {isoDate(entry.date_added)}
                      </span>
                    </div>
                    <div class="cyber-row-title">
                      {entry.vendor} {entry.product}
                    </div>
                    <div class="cyber-row-sub dim">
                      {entry.name}
                      <Show when={entry.due_date !== null}>
                        {' '}
                        · fix due {isoDate(entry.due_date!)}
                      </Show>
                      <Show when={isHttpUrl(entry.reference_url)}>
                        {' '}
                        ·{' '}
                        <a href={entry.reference_url!} target="_blank" rel="noopener noreferrer">
                          advisory ↗
                        </a>
                      </Show>
                    </div>
                  </li>
                );
              }}
            </For>
          </ul>
          <div class="pane-source">
            SHOWING {Math.min(KEV_LIST_LIMIT, kevRows().length)} OF {formatNumber(kevRows().length, 0)}
            {kevSort() === 'epss' ? ' · HIGHEST EPSS FIRST, UNSCORED LAST' : ' · NEWEST ADDITIONS FIRST'}
            <Show when={kevResult()?.data?.version}> · CATALOG {kevResult()!.data!.version}</Show>
          </div>
        </Show>
      </Show>

      <div class="pane-divider" />

      {/* ------------------------------------------------------ Advisories */}
      <div class="pane-label-row">
        <span class="section-label">OPEN-SOURCE ADVISORIES · GITHUB</span>
        <Badge label={advView().label} tone={advView().tone} title={advView().title} />
      </div>
      <p class="pane-note">
        The 50 most recently published advisories GitHub has reviewed, across npm, PyPI, Maven, Go,
        crates.io and other ecosystems. GitHub allows 60 unauthenticated requests per hour per visitor.
      </p>
      <Show when={advResult()?.status === 'error'}>
        <div class="inline-error">
          GITHUB ADVISORIES FAILED: {advResult()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show
        when={advisories().length > 0}
        fallback={
          <Show when={!props.loading && advResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO ADVISORIES</div>
              <div class="empty-note">GitHub returned no reviewed advisories.</div>
            </div>
          </Show>
        }
      >
        <div class="env-stats" aria-label="Advisory severity summary">
          <div class="env-stat">
            <span class="env-stat-key">CRITICAL</span>
            <span class="env-stat-val tone-red">{advCount('critical')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">HIGH</span>
            <span class="env-stat-val tone-amber">{advCount('high')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">MEDIUM</span>
            <span class="env-stat-val">{advCount('medium')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">LOW</span>
            <span class="env-stat-val">{advCount('low')}</span>
          </div>
        </div>
        <ul class="mini-list cyber-list">
          <For each={advisories().slice(0, ADVISORY_LIST_LIMIT)}>
            {(advisory) => (
              <li class="mini-list-row cyber-row">
                <div class="cyber-row-head">
                  <span class={`mini-chip tone-${SEVERITY_TONE[advisory.severity]}`}>
                    {advisory.severity.toUpperCase()}
                  </span>
                  <a class="cyber-id" href={advisory.url} target="_blank" rel="noopener noreferrer">
                    {advisory.cve ?? advisory.id} ↗
                  </a>
                  <Show when={advisory.cvss !== null}>
                    <span class="mini-chip">CVSS {formatNumber(advisory.cvss!, 1)}</span>
                  </Show>
                  <span class="cyber-time dim">{fmtRelativeTime(advisory.published_at, props.nowMs)}</span>
                </div>
                <div class="cyber-row-title">{advisory.summary || advisory.id}</div>
                <Show when={advisory.packages.length > 0}>
                  <div class="cyber-row-sub dim">
                    {advisory.ecosystems.join(', ')} · {advisory.packages.slice(0, 3).join(', ')}
                    {advisory.packages.length > 3 ? ` +${advisory.packages.length - 3}` : ''}
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <div class="pane-divider" />

      {/* ------------------------------------------------------------- Tor */}
      <div class="pane-label-row">
        <span class="section-label">TOR RELAYS BY COUNTRY · ONIONOO</span>
        <Badge label={torView().label} tone={torView().tone} title={torView().title} />
      </div>
      <p class="pane-note">
        Running Tor relays grouped by the country Tor's GeoIP data places them in, with exit relays and
        observed bandwidth. Relay location shows where the network's capacity is hosted, not where its
        users are.
      </p>
      <Show when={torResult()?.status === 'error'}>
        <div class="inline-error">
          TOR ONIONOO FAILED: {torResult()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show when={tor()}>
        {(summary) => (
          <>
            <div class="env-stats" aria-label="Tor network summary">
              <div class="env-stat">
                <span class="env-stat-key">RELAYS</span>
                <span class="env-stat-val">{formatNumber(summary().relays, 0)}</span>
              </div>
              <div class="env-stat">
                <span class="env-stat-key">EXITS</span>
                <span class="env-stat-val">{formatNumber(summary().exits, 0)}</span>
              </div>
              <div class="env-stat">
                <span class="env-stat-key">BANDWIDTH</span>
                <span class="env-stat-val">{formatBytes(summary().bandwidth, 1)}/s</span>
              </div>
              <div class="env-stat">
                <span class="env-stat-key">COUNTRIES</span>
                <span class="env-stat-val">{summary().countries.length}</span>
              </div>
            </div>
            <ol class="rank-list">
              <For each={summary().countries.slice(0, TOR_LIST_LIMIT)}>
                {(row, index) => (
                  <li>
                    <button
                      type="button"
                      class="rank-row"
                      classList={{ selected: props.selectedCountry === row.cc }}
                      onClick={() => props.onLocateCountry(row.cc)}
                      title={`Locate ${countryNameFor(row.cc)} on the map`}
                    >
                      <span class="rank-num">{String(index() + 1).padStart(2, '0')}</span>
                      <span class="cc-tag">{row.cc}</span>
                      <span class="rank-main">
                        <span class="rank-top">
                          <span class="rank-name">{countryNameFor(row.cc)}</span>
                          <span class="rank-value">
                            {formatNumber(row.relays, 0)} · {formatNumber(row.exits, 0)} exit ·{' '}
                            {formatBytes(row.bandwidth, 1)}/s
                          </span>
                        </span>
                        <span class="rank-bar" aria-hidden="true">
                          <span style={{ width: `${Math.max(2, Math.min(100, (row.relays / torMax()) * 100))}%` }} />
                        </span>
                      </span>
                    </button>
                  </li>
                )}
              </For>
            </ol>
            <div class="pane-source">
              TOP {Math.min(TOR_LIST_LIMIT, summary().countries.length)} OF {summary().countries.length} COUNTRIES BY
              RELAY COUNT
              <Show when={summary().unknown_country > 0}>
                {' '}· {formatNumber(summary().unknown_country, 0)} RELAYS WITHOUT A KNOWN COUNTRY
              </Show>
              <Show when={summary().published_at !== null}>
                {' '}· CONSENSUS {fmtUtcCompact(summary().published_at!)}
              </Show>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
