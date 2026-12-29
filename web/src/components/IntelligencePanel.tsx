import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import {
  fmtAge,
  fmtDurationSeconds,
  fmtRelativeTime,
  fmtUtcCompact,
  formatNumber,
  humanToken,
  isHttpUrl,
  parseTimeMs,
  shortHash,
  summarizeBgpEvent,
} from '../lib/format';
import { LIVE_PUBLIC } from '../lib/api';
import {
  briefFilename,
  buildCountryBrief,
  formatCountryBriefHtml,
  formatCountryBriefText,
  localNewsCountryName,
  type CountryBrief,
} from '../lib/countryBrief';
import { getCountryCenter } from '../lib/countryGeometry';
import type { MarketHistory } from '../lib/history';
import type {
  CountryWeather,
  HazardOverview,
  SpaceWeather,
} from '../lib/environment';
import type { ChokepointTransit, EarthquakeEvent, MarketOverview, MarketSourceResult } from '../lib/marketLive';
import { animateTabPane } from '../lib/motion';
import { searchableCountries } from '../lib/search';
import { countNewLocalForCountry } from '../lib/watchlist';
import type { BgpEvent, Flow, GeoDensity, Outage, Overview, Provenance } from '../lib/types';
import { CountryWeatherBlock, HazardsPane, SpacePane } from './EnvironmentPanes';
import { CountryLocalNews, MaritimePane, MarketsPane, NewsPane, VesselsPane } from './MarketPanes';
import { SituationPane } from './SituationPanes';
import { IntelligenceGraphPane } from './IntelligenceGraphPane';
import { IntelligenceMonitorPane } from './IntelligenceMonitorPane';
import type { IntelligenceMonitor } from '../lib/createIntelligenceMonitor';
import { CountryArchivePane } from './CountryArchivePane';
import { CyberPane } from './CyberPane';
import { TerminalPane } from './TerminalPane';
import { kevAddedWithin, type CyberOverview } from '../lib/cyber';
import type { TerminalDesk } from '../lib/createTerminalDesk';
import { TERMINAL_SOURCE_KEYS } from '../lib/terminal';

export type RightTab =
  | 'ddos'
  | 'outages'
  | 'bgp'
  | 'country'
  | 'timeline'
  | 'graph'
  | 'alerts'
  | 'provenance'
  | 'news'
  | 'maritime'
  | 'vessels'
  | 'hazards'
  | 'space'
  | 'markets'
  | 'cyber'
  | 'terminal';
export type DdosDirection = 'origin' | 'target';
export type DdosLayer = 'L3' | 'L7';

export interface IntelligencePanelProps {
  tab: RightTab;
  monitor: IntelligenceMonitor;
  onTab: (tab: RightTab) => void;
  overview: Overview | null;
  nowMs: number;
  usingReplay: boolean;
  selectedCountry: string | null;
  onSelectCountry: (cc: string | null) => void;
  onLocateCountry: (cc: string) => void;
  ddosLayer: DdosLayer;
  onDdosLayer: (layer: DdosLayer) => void;
  ddosDirection: DdosDirection;
  onDdosDirection: (direction: DdosDirection) => void;
  market: MarketOverview | null;
  marketLoading: boolean;
  marketError: string | null;
  onMarketRetry: () => void;
  selectedChokepoint: string | null;
  onSelectChokepoint: (portid: string | null) => void;
  selectedVessel: string | null;
  onSelectVessel: (mmsi: string | null) => void;
  /** Hazard feeds (GDACS alerts + NASA EONET events). */
  hazards: HazardOverview | null;
  hazardsLoading: boolean;
  onHazardsRetry: () => void;
  /** Cyber feeds: CISA KEV, FIRST EPSS snapshot, GitHub advisories, Tor relays. */
  cyber: CyberOverview | null;
  cyberLoading: boolean;
  onCyberRetry: () => void;
  /** NOAA SWPC space weather products. */
  space: MarketSourceResult<SpaceWeather> | null;
  spaceLoading: boolean;
  onSpaceRetry: () => void;
  /** Open-Meteo weather at the selected country label point. */
  countryWeather: MarketSourceResult<CountryWeather> | null;
  countryWeatherLoading: boolean;
  /** Local watchlist and previous-visit time (NEW markers). */
  watchlist: string[];
  onToggleWatch: (cc: string) => void;
  lastVisit: number | null;
  /** Side-by-side compare country (URL `compare`). */
  compareCountry: string | null;
  onCompareCountry: (cc: string | null) => void;
  /** News text/source filter, owned by the shell so it is shareable. */
  newsQuery: string;
  onNewsQuery: (value: string) => void;
  newsSource: string;
  onNewsSource: (value: string) => void;
  /** Daily history layer from the snapshot job (markets trend lines). */
  history: MarketSourceResult<MarketHistory> | null;
  historyLoading: boolean;
  onHistoryRetry: () => void;
  /** Multi-API terminal desk (lazy; polls only while visible). */
  terminal: TerminalDesk;
  onOpenTerminal: () => void;
  /** Wall-clock time for the terminal (not the replay cursor). */
  clockMs: number;
}

interface TabDef {
  id: RightTab;
  label: string;
  count?: number;
  accent?: string;
}

interface CountryProfile {
  cc: string;
  name: string;
  geos: GeoDensity[];
  outgoing: Flow[];
  incoming: Flow[];
  outages: Outage[];
  h3?: GeoDensity;
  anomalies: Overview['anomalies'];
  hasData: boolean;
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function eventTimestamp(event: BgpEvent): number {
  const e = event as Record<string, unknown>;
  for (const key of ['detected_ts', 'min_ts', 'started_ts', 'time', 'max_ts']) {
    const ms = parseTimeMs(e[key]);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

function shareFor(geos: GeoDensity[], layer: DdosLayer, direction: DdosDirection): number | null {
  const found = geos.find((g) => g.layer.toUpperCase() === layer && g.direction.toLowerCase() === direction);
  return found ? found.value : null;
}

export function IntelligencePanel(props: IntelligencePanelProps) {
  const geoRows = createMemo(() => {
    const layer = props.ddosLayer.toUpperCase();
    const direction = props.ddosDirection;
    return (props.overview?.geo ?? [])
      .filter((g) => g.layer.toUpperCase() === layer && g.direction.toLowerCase() === direction)
      .sort((a, b) => b.value - a.value);
  });
  const maxGeo = () => geoRows().reduce((max, g) => Math.max(max, g.value), 0) || 1;

  const flowRows = createMemo(() => [...(props.overview?.flows ?? [])].sort((a, b) => b.value - a.value));
  const maxFlow = () => flowRows().reduce((max, f) => Math.max(max, f.value), 0) || 1;

  const outages = () => props.overview?.outages ?? [];
  const bgpEvents = () => props.overview?.bgp_events ?? [];
  const provenance = (): Provenance[] => props.overview?.provenance ?? [];

  const marketSnapshot = () =>
    props.market?.snapshot.status === 'ok' ? props.market.snapshot.data ?? null : null;

  const profile = createMemo<CountryProfile | null>(() => {
    const code = (props.selectedCountry ?? '').trim().toUpperCase();
    if (!code) return null;
    const ov = props.overview;
    const geos = (ov?.geo ?? []).filter((g) => g.cc === code);
    const allFlows = ov?.flows ?? [];
    const outgoing = allFlows.filter((f) => f.origin_cc === code).sort((a, b) => b.value - a.value);
    const incoming = allFlows.filter((f) => f.target_cc === code).sort((a, b) => b.value - a.value);
    const touching = (ov?.outages ?? []).filter((o) => o.locations.some((loc) => loc.toUpperCase() === code));
    const name =
      geos[0]?.name ||
      outgoing[0]?.origin_name ||
      incoming[0]?.target_name ||
      localNewsCountryName(marketSnapshot(), code) ||
      code;
    return {
      cc: code,
      name,
      geos,
      outgoing,
      incoming,
      outages: touching,
      h3: geos.find((g) => g.h3_r3) ?? geos[0],
      anomalies: ov?.anomalies ?? [],
      hasData: geos.length > 0 || outgoing.length > 0 || incoming.length > 0 || touching.length > 0,
    };
  });

  const select = (cc: string | null) => props.onSelectCountry(cc);

  const [briefStatus, setBriefStatus] = createSignal('');
  let briefTimer: ReturnType<typeof setTimeout> | undefined;

  function flashBriefStatus(message: string): void {
    setBriefStatus(message);
    if (briefTimer !== undefined) clearTimeout(briefTimer);
    briefTimer = setTimeout(() => {
      briefTimer = undefined;
      setBriefStatus('');
    }, 3000);
  }

  createEffect(() => {
    props.selectedCountry;
    setBriefStatus('');
  });

  onCleanup(() => {
    if (briefTimer !== undefined) clearTimeout(briefTimer);
  });

  const marketQuakes = (): EarthquakeEvent[] =>
    props.market?.usgs.status === 'ok' ? props.market.usgs.data ?? [] : [];
  const marketChokepoints = (): ChokepointTransit[] =>
    props.market?.portwatch.status === 'ok' ? props.market.portwatch.data ?? [] : [];

  function briefFor(cc: string): CountryBrief | null {
    const code = cc.trim().toUpperCase();
    if (code.length !== 2) return null;
    return buildCountryBrief({
      cc: code,
      overview: props.overview,
      snapshot: marketSnapshot(),
      quakes: marketQuakes(),
      chokepoints: marketChokepoints(),
      center: getCountryCenter(code),
      generatedAt: Date.now(),
    });
  }

  const currentBrief = createMemo<CountryBrief | null>(() => briefFor(props.selectedCountry ?? ''));

  function currentCountryBrief(): CountryBrief | null {
    return currentBrief();
  }

  const compareBrief = createMemo<CountryBrief | null>(() => {
    if (!props.selectedCountry || !props.compareCountry) return null;
    const other = props.compareCountry.trim().toUpperCase();
    if (other === props.selectedCountry.trim().toUpperCase()) return null;
    return briefFor(other);
  });

  function shareValue(brief: CountryBrief, layer: string, direction: string): string {
    const row = brief.geo.find((g) => g.layer.toUpperCase() === layer && g.direction.toLowerCase() === direction);
    return row ? `${formatNumber(row.value, 2)}%` : '—';
  }

  function nearestChokepointName(brief: CountryBrief): string {
    const port = brief.chokepoints[0];
    return port ? `${port.portname} (${port.distance_km} km)` : '—';
  }

  function printCountryBrief(): void {
    const brief = currentCountryBrief();
    if (!brief) return;
    try {
      const frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      frame.style.position = 'fixed';
      frame.style.right = '0';
      frame.style.bottom = '0';
      frame.style.width = '0';
      frame.style.height = '0';
      frame.style.border = '0';
      frame.srcdoc = formatCountryBriefHtml(brief);
      frame.onload = () => {
        try {
          const win = frame.contentWindow;
          if (!win) throw new Error('print frame unavailable');
          win.focus();
          win.print();
        } catch (error) {
          flashBriefStatus(`PRINT FAILED: ${error instanceof Error ? error.message : String(error)}`);
        }
        window.setTimeout(() => frame.remove(), 60_000);
      };
      document.body.appendChild(frame);
      flashBriefStatus('PRINT VIEW READY — CHOOSE “SAVE AS PDF” TO EXPORT');
    } catch (error) {
      flashBriefStatus(`PRINT FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function copyCountryBrief(): Promise<void> {
    const brief = currentCountryBrief();
    if (!brief) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard API unavailable');
      await navigator.clipboard.writeText(formatCountryBriefText(brief));
      flashBriefStatus('COPIED');
    } catch (error) {
      flashBriefStatus(`COPY FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function downloadCountryBrief(): void {
    const brief = currentCountryBrief();
    if (!brief) return;
    try {
      const blob = new Blob([JSON.stringify(brief, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = briefFilename(brief.cc, brief.generated_at);
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      flashBriefStatus('JSON DOWNLOADED');
    } catch (error) {
      flashBriefStatus(`DOWNLOAD FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const newsCount = () =>
    props.market?.snapshot.status === 'ok' ? props.market.snapshot.data?.news.length ?? 0 : 0;
  const chokepointCount = () =>
    props.market?.portwatch.status === 'ok' ? props.market.portwatch.data?.length ?? 0 : 0;
  const vesselCount = () =>
    props.market?.vessels.status === 'ok' ? props.market.vessels.data?.length ?? 0 : 0;
  const hazardCount = () => {
    const gdacs = props.hazards?.gdacs.status === 'ok' ? props.hazards.gdacs.data?.length ?? 0 : 0;
    const eonet = props.hazards?.eonet.status === 'ok' ? props.hazards.eonet.data?.length ?? 0 : 0;
    return gdacs + eonet;
  };
  /** KEV entries added in the last 7 days. */
  const cyberCount = () => {
    const kev = props.cyber?.kev;
    return kev?.status === 'ok' ? kevAddedWithin(kev.data?.entries ?? [], 7, props.nowMs).length : 0;
  };
  const spaceAlertCount = () =>
    props.space?.status === 'ok' ? props.space.data?.alerts.length ?? 0 : 0;
  const marketQuoteCount = () =>
    props.market?.snapshot.status === 'ok' ? props.market.snapshot.data?.quotes.length ?? 0 : 0;

  const tabs = createMemo<TabDef[]>(() => [
    { id: 'ddos', label: 'DDOS/GEO' },
    { id: 'outages', label: 'OUTAGES', count: outages().length },
    { id: 'bgp', label: 'BGP', count: bgpEvents().length },
    { id: 'country', label: 'COUNTRY', accent: props.selectedCountry ?? undefined },
    { id: 'timeline', label: 'TIMELINE' },
    { id: 'graph', label: 'GRAPH', accent: props.selectedCountry ?? undefined },
    { id: 'alerts', label: 'ALERTS', count: props.monitor.unread() },
    { id: 'provenance', label: 'SOURCE', count: provenance().length },
    { id: 'news', label: 'NEWS', count: newsCount() },
    { id: 'maritime', label: 'MARITIME', count: chokepointCount() },
    { id: 'vessels', label: 'VESSELS', count: vesselCount() },
    { id: 'hazards', label: 'HAZARDS', count: hazardCount() },
    { id: 'space', label: 'SPACE', count: spaceAlertCount() },
    { id: 'markets', label: 'MARKETS', count: marketQuoteCount() },
    { id: 'cyber', label: 'CYBER', count: cyberCount() },
    { id: 'terminal', label: 'TERMINAL' },
  ]);

  const isMarketTab = () =>
    props.tab === 'news' ||
    props.tab === 'maritime' ||
    props.tab === 'vessels' ||
    props.tab === 'markets' ||
    props.tab === 'timeline';
  const isPublicApiTab = () =>
    isMarketTab() || props.tab === 'hazards' || props.tab === 'space' || props.tab === 'cyber';
  const headerChip = () => {
    if (props.tab === 'graph') return { label: 'OBSERVED LINKS', tone: 'cyan' };
    if (props.tab === 'alerts') return { label: props.monitor.paused() ? 'MONITOR PAUSED' : 'LOCAL MONITOR', tone: props.monitor.paused() ? 'amber' : 'cyan' };
    if (props.tab === 'terminal') {
      const ok = props.terminal.okCount();
      if (ok > 0) {
        return {
          label: `PUBLIC APIS · ${ok}/${props.terminal.totalCount}`,
          tone: ok === props.terminal.totalCount ? 'green' : 'amber',
        };
      }
      if (TERMINAL_SOURCE_KEYS.some((key) => props.terminal.loading(key))) {
        return { label: 'PUBLIC APIS · LOADING', tone: 'amber' };
      }
      if (TERMINAL_SOURCE_KEYS.some((key) => Boolean(props.terminal.results()[key]))) {
        return { label: 'PUBLIC APIS · OFFLINE', tone: 'red' };
      }
      return { label: 'PUBLIC APIS · ON DEMAND', tone: 'cyan' };
    }
    if (isPublicApiTab()) {
      const loaded =
        props.tab === 'hazards'
          ? Boolean(props.hazards)
          : props.tab === 'cyber'
            ? Boolean(props.cyber)
          : props.tab === 'space'
            ? Boolean(props.space)
            : props.tab === 'timeline'
              ? Boolean(props.market || props.hazards || props.space || props.overview)
              : Boolean(props.market);
      const loading =
        props.tab === 'hazards'
          ? props.hazardsLoading
          : props.tab === 'cyber'
            ? props.cyberLoading
          : props.tab === 'space'
            ? props.spaceLoading
            : props.tab === 'timeline'
              ? props.marketLoading || props.hazardsLoading || props.spaceLoading
              : props.marketLoading;
      if (loaded) return { label: 'PUBLIC APIS · LIVE', tone: 'green' };
      if (loading) return { label: 'PUBLIC APIS · LOADING', tone: 'amber' };
      return { label: 'PUBLIC APIS · OFFLINE', tone: 'red' };
    }
    return props.usingReplay
      ? { label: 'REPLAY BUFFER', tone: 'amber' }
      : { label: 'GATEWAY BUFFER', tone: 'green' };
  };

  function onTabKeyDown(event: KeyboardEvent, index: number): void {
    const list = tabs();
    let next = -1;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % list.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + list.length) % list.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = list.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = list[next];
    props.onTab(target.id);
    queueMicrotask(() => document.getElementById(`intel-tab-${target.id}`)?.focus());
  }

  let paneHost: HTMLDivElement | undefined;
  let firstPane = true;
  createEffect(() => {
    props.tab;
    if (firstPane) {
      firstPane = false;
      return;
    }
    queueMicrotask(() => animateTabPane(paneHost?.querySelector('.tab-pane')));
  });

  return (
    <section class="intel-panel" aria-label="Intelligence feeds">
      <header class="intel-head">
        <div>
          <div class="panel-kicker">OBSERVATORY FEEDS</div>
          <h2 class="panel-title">INTELLIGENCE</h2>
        </div>
        <span class={`mini-chip tone-${headerChip().tone}`}>{headerChip().label}</span>
      </header>

      <nav class="tab-bar" role="tablist" aria-label="Intelligence tabs">
        <For each={tabs()}>
          {(tab, index) => (
            <button
              id={`intel-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={props.tab === tab.id}
              aria-controls="intel-tabpanel"
              aria-label={`${tab.label}${tab.count !== undefined ? `, ${tab.count} items` : ''}${tab.accent ? `, ${tab.accent} selected` : ''}`}
              tabindex={props.tab === tab.id ? 0 : -1}
              class="tab-button"
              classList={{ active: props.tab === tab.id }}
              onClick={() => props.onTab(tab.id)}
              onKeyDown={(event) => onTabKeyDown(event, index())}
            >
              {tab.label}
              <Show when={tab.count !== undefined}>
                <span class="tab-count" aria-hidden="true">
                  {tab.count}
                </span>
              </Show>
              <Show when={tab.accent}>
                <span class="tab-count accent" aria-hidden="true">
                  {tab.accent}
                </span>
              </Show>
            </button>
          )}
        </For>
      </nav>

      <div
        id="intel-tabpanel"
        class="tab-content"
        role="tabpanel"
        aria-labelledby={`intel-tab-${props.tab}`}
        tabindex="0"
        ref={(el) => {
          paneHost = el;
        }}
      >
        <Show when={props.tab === 'ddos'}>
          <div class="tab-pane">
            <div class="pane-label-row">
              <span class="section-label">GEOGRAPHIC CONCENTRATION</span>
              <span class="pane-source">{LIVE_PUBLIC ? 'IODA · OUTAGE EVENTS (24H)' : 'LIVE FEEDS · TOP COUNTRIES'}</span>
            </div>
            <div class="segmented-row">
              <div class="segmented" role="group" aria-label="Attack layer">
                <For each={['L3', 'L7'] as DdosLayer[]}>
                  {(layer) => (
                    <button
                      type="button"
                      class="seg-button"
                      classList={{ active: props.ddosLayer === layer }}
                      aria-pressed={props.ddosLayer === layer}
                      onClick={() => props.onDdosLayer(layer)}
                    >
                      {layer}
                    </button>
                  )}
                </For>
              </div>
              <div class="segmented" role="group" aria-label="Location direction">
                <For each={['origin', 'target'] as DdosDirection[]}>
                  {(direction) => (
                    <button
                      type="button"
                      class="seg-button"
                      classList={{ active: props.ddosDirection === direction }}
                      aria-pressed={props.ddosDirection === direction}
                      onClick={() => props.onDdosDirection(direction)}
                    >
                      {direction.toUpperCase()}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <p class="pane-note">
              {LIVE_PUBLIC
                ? 'Share of summed IODA outage-event scores by country (last 24h, top 15). Selecting a country opens its aggregate profile.'
                : 'L3 ORIGIN shows the country share of resolved top SANS ISC DShield attack-source IPs (geolocated by api.country.is). H3 cells index Natural Earth country label points. L7 and target views stay empty unless a live source supplies them.'}
            </p>

            <Show
              when={geoRows().length > 0}
              fallback={
                <div class="empty-block compact">
                  <div class="empty-title">NO GEOGRAPHIC TELEMETRY</div>
                  <div class="empty-note">
                    No {props.ddosLayer} {props.ddosDirection} country shares have been received for this buffer.
                  </div>
                </div>
              }
            >
              <ol class="rank-list">
                <For each={geoRows()}>
                  {(row, index) => (
                    <li>
                      <button
                        type="button"
                        class="rank-row"
                        classList={{ selected: props.selectedCountry === row.cc }}
                        onClick={() => select(row.cc)}
                        title={`Open ${row.name} profile`}
                      >
                        <span class="rank-num">{String(index() + 1).padStart(2, '0')}</span>
                        <span class="cc-tag">{row.cc}</span>
                        <span class="rank-main">
                          <span class="rank-top">
                            <span class="rank-name">{row.name}</span>
                            <span class="rank-value">{formatNumber(row.value, 2)}%</span>
                          </span>
                          <span class="rank-bar" aria-hidden="true">
                            <span style={{ width: `${Math.max(2, Math.min(100, (row.value / maxGeo()) * 100))}%` }} />
                          </span>
                        </span>
                      </button>
                    </li>
                  )}
                </For>
              </ol>
            </Show>

            <div class="pane-divider" />

            <div class="pane-label-row">
              <span class="section-label">AGGREGATE FLOWS</span>
              <span class="pane-source">ORIGIN → TARGET</span>
            </div>
            <p class="pane-note">
              {LIVE_PUBLIC
                ? 'Live public mode has no origin→target flow product; IODA and RIS Live do not publish Cloudflare-style L7 flow pairs.'
                : 'No origin→target flow-pair feed is configured in live public-feed mode. Rows appear only when a live source supplies them; nothing is estimated or invented.'}
            </p>
            <Show
              when={flowRows().length > 0}
              fallback={
                <div class="empty-block compact">
                  <div class="empty-title">NO AGGREGATE FLOW PAIRS</div>
                  <div class="empty-note">
                    {LIVE_PUBLIC ? 'No flow pairs exist in live public mode.' : 'No live origin→target pairs have been received.'}
                  </div>
                </div>
              }
            >
              <ol class="rank-list flow-list">
                <For each={flowRows()}>
                  {(flow, index) => (
                    <li>
                      <div class="flow-row">
                        <span class="rank-num">{String(index() + 1).padStart(2, '0')}</span>
                        <span class="flow-main">
                          <span class="flow-pair">
                            <button
                              type="button"
                              class="cc-button"
                              classList={{ selected: props.selectedCountry === flow.origin_cc }}
                              title={flow.origin_name}
                              onClick={() => select(flow.origin_cc)}
                            >
                              {flow.origin_cc}
                            </button>
                            <span class="flow-arrow" aria-hidden="true">
                              ⟶
                            </span>
                            <button
                              type="button"
                              class="cc-button"
                              classList={{ selected: props.selectedCountry === flow.target_cc }}
                              title={flow.target_name}
                              onClick={() => select(flow.target_cc)}
                            >
                              {flow.target_cc}
                            </button>
                          </span>
                          <span class="flow-names">
                            {flow.origin_name} → {flow.target_name}
                          </span>
                          <span class="rank-bar amber" aria-hidden="true">
                            <span style={{ width: `${Math.max(2, Math.min(100, (flow.value / maxFlow()) * 100))}%` }} />
                          </span>
                        </span>
                        <span class="flow-value">{formatNumber(flow.value, 2)}%</span>
                      </div>
                    </li>
                  )}
                </For>
              </ol>
            </Show>
            <div class="intel-footnote">
              H3 R2–R4 CELLS INDEX COUNTRY LABEL POINTS · OVERLAYS ARE COUNTRY-SCALE, NOT EVENT LOCATIONS
            </div>
          </div>
        </Show>

        <Show when={props.tab === 'outages'}>
          <div class="tab-pane">
            <div class="pane-label-row">
              <span class="section-label">INTERNET OUTAGE ANNOTATIONS</span>
              <span class="pane-source">{LIVE_PUBLIC ? 'IODA · 24H WINDOW' : 'IODA · 7D WINDOW'}</span>
            </div>
            <p class="pane-note">
              {LIVE_PUBLIC
                ? 'Live IODA outage events (BGP / ping-slash24 / telescope signals, Georgia Tech). Scores and causes are as published by IODA; they are not independently verified here.'
                : 'Source-reported IODA outage alerts (last 7 days). The card shows the reported alert level and datasource; they are not independently verified here.'}
            </p>
            <Show
              when={outages().length > 0}
              fallback={
                <div class="empty-block">
                  <div class="empty-title">NO OUTAGE ANNOTATIONS</div>
                  <div class="empty-note">
                    {LIVE_PUBLIC ? 'No IODA outage events in the last 24h window.' : 'No IODA outage alerts are present in the received signal window.'}
                  </div>
                </div>
              }
            >
              <For each={outages().slice(0, 14)}>
                {(outage) => {
                  const startMs = parseTimeMs(outage.start_date);
                  return (
                    <article class="intel-card outage-card">
                      <div class="card-line">
                        <span class="cat-badge tone-amber">{outage.event_type}</span>
                        <span class="card-time">{fmtAge(startMs, props.nowMs)}</span>
                      </div>
                      <div class="card-title">
                        {humanToken(outage.outage_cause) || 'Cause not stated'}
                        <span class="dim"> · </span>
                        {humanToken(outage.outage_type) || 'Type not stated'}
                      </div>
                      <div class="chip-row">
                        <Show when={outage.locations.length > 0} fallback={<span class="loc-chip muted">LOCATION NOT STATED</span>}>
                          <For each={outage.locations}>{(loc) => <span class="loc-chip">{loc}</span>}</For>
                        </Show>
                        <Show when={outage.asns.length > 0}>
                          <span class="loc-chip subtle">AS{outage.asns.slice(0, 4).join('/')}</span>
                        </Show>
                      </div>
                      <Show when={outage.description || outage.scope}>
                        <div class="card-note">{outage.description || outage.scope}</div>
                      </Show>
                      <div class="card-meta-row">
                        <span>START {Number.isFinite(startMs) ? fmtUtcCompact(startMs) : 'UNKNOWN'}</span>
                        <span>
                          {outage.end_date
                            ? `END ${fmtUtcCompact(parseTimeMs(outage.end_date))}`
                            : 'END NOT STATED / ONGOING'}
                        </span>
                      </div>
                      <div class="card-foot">
                        <span class="dim">
                          {LIVE_PUBLIC ? 'IODA OUTAGE SIGNAL' : 'SOURCE ALERT'} · SRC {outage.data_source || '—'} · ID {shortHash(outage.id, 12)}
                        </span>
                        <Show when={isHttpUrl(outage.linked_url)}>
                          <a class="source-link" href={outage.linked_url!} target="_blank" rel="noopener noreferrer">
                            REFERENCE ↗
                          </a>
                        </Show>
                      </div>
                    </article>
                  );
                }}
              </For>
              <Show when={outages().length > 14}>
                <div class="dim small">+{outages().length - 14} more annotations present in the stored snapshot</div>
              </Show>
            </Show>
          </div>
        </Show>

        <Show when={props.tab === 'bgp'}>
          <div class="tab-pane">
            <div class="pane-label-row">
              <span class="section-label">BGP ROUTING EVENTS</span>
              <span class="pane-source">{LIVE_PUBLIC ? 'RIS LIVE · RRC21' : 'RIPE RIS · LIVE ACTIVITY'}</span>
            </div>
            <p class="pane-note">
              {LIVE_PUBLIC
                ? 'Live BGP UPDATE announcements from the RIPE RIS route collector RRC21, streamed in your browser. Fields are preserved from the RIS message; NEXUS adds no local verdict (an announcement is not proof of a hijack).'
                : 'No BGP hijack/leak event feed is configured in live public-feed mode. The BGP chart shows RIPEstat update activity for AS13335; NEXUS adds no local verdict.'}
            </p>
            <Show
              when={bgpEvents().length > 0}
              fallback={
                <div class="empty-block">
                  <div class="empty-title">NO BGP EVENTS</div>
                  <div class="empty-note">
                    {LIVE_PUBLIC
                      ? 'No RIS Live announcements received yet — the stream connects in your browser and events appear here as they arrive.'
                      : 'No BGP routing events are present in the received signal window.'}
                  </div>
                </div>
              }
            >
              <For each={bgpEvents().slice(0, 12)}>
                {(event) => {
                  const summary = () => summarizeBgpEvent(event);
                  const category = () => summary().category.toLowerCase();
                  const ts = eventTimestamp(event);
                  const badgeClass = () =>
                    category() === 'hijack' ? 'tone-red' : category() === 'leak' ? 'tone-amber' : 'tone-green';
                  return (
                    <article class={`intel-card bgp-card cat-${category().replace(/[^a-z]/g, '')}`}>
                      <div class="card-line">
                        <span class={`cat-badge ${badgeClass()}`}>{summary().category.toUpperCase()}</span>
                        <span class="card-time">{Number.isFinite(ts) ? fmtAge(ts, props.nowMs) : 'TIME FIELD ABSENT'}</span>
                      </div>
                      <div class="card-title mono-title">{summary().title}</div>
                      <Show when={summary().lines.length > 0}>
                        <dl class="bgp-lines">
                          <For each={summary().lines.slice(0, 6)}>
                            {(line) => (
                              <>
                                <dt>{line.label}</dt>
                                <dd>{line.value}</dd>
                              </>
                            )}
                          </For>
                        </dl>
                      </Show>
                      <Show when={Number.isFinite(ts)}>
                        <div class="card-meta-row">
                          <span>EVENT TIME {fmtUtcCompact(ts)}</span>
                        </div>
                      </Show>
                      <details class="raw-details">
                        <summary>RAW EVENT JSON</summary>
                        <pre>{prettyJson(event)}</pre>
                      </details>
                    </article>
                  );
                }}
              </For>
              <Show when={bgpEvents().length > 12}>
                <div class="dim small">+{bgpEvents().length - 12} more BGP events present in the stored snapshot</div>
              </Show>
            </Show>
          </div>
        </Show>

        <Show when={props.tab === 'country'}>
          <div class="tab-pane">
            <Show
              when={profile()}
              fallback={
                <div class="empty-block tall">
                  <div class="empty-title">NO COUNTRY SELECTED</div>
                  <div class="empty-note">
                    Pick a country from the DDOS/GEO rankings, a flow endpoint, or click a country on the globe. The profile combines
                    only received aggregate rows.
                  </div>
                </div>
              }
            >
              {(p) => (
                <>
                  <div class="country-head">
                    <div class="country-code">{p().cc}</div>
                    <div class="country-head-text">
                      <div class="country-name">{p().name}</div>
                      <div class="dim small">
                        COUNTRY DOSSIER · AGGREGATE PROFILE
                        <Show when={props.watchlist.includes(p().cc)}>
                          {' '}
                          · ★ WATCHED
                          <Show when={countNewLocalForCountry(marketSnapshot(), p().cc, props.lastVisit) > 0}>
                            {' '}
                            · NEW {countNewLocalForCountry(marketSnapshot(), p().cc, props.lastVisit)}
                          </Show>
                        </Show>
                      </div>
                    </div>
                    <button
                      type="button"
                      class="icon-button watch-star"
                      classList={{ active: props.watchlist.includes(p().cc) }}
                      onClick={() => props.onToggleWatch(p().cc)}
                      title={props.watchlist.includes(p().cc) ? 'Remove from watchlist' : 'Add to watchlist'}
                      aria-pressed={props.watchlist.includes(p().cc)}
                      aria-label={props.watchlist.includes(p().cc) ? `Remove ${p().name} from watchlist` : `Add ${p().name} to watchlist`}
                    >
                      {props.watchlist.includes(p().cc) ? '★' : '☆'}
                    </button>
                    <button type="button" class="icon-button" onClick={() => select(null)} title="Clear country selection" aria-label="Clear country selection">
                      ✕
                    </button>
                  </div>

                  <div class="local-picker-row">
                    <button
                      type="button"
                      class="news-locate"
                      title="Copy a plain-text brief for this country"
                      onClick={() => void copyCountryBrief()}
                    >
                      COPY BRIEF
                    </button>
                    <button
                      type="button"
                      class="news-locate"
                      title="Download this country brief as JSON"
                      onClick={downloadCountryBrief}
                    >
                      DOWNLOAD JSON
                    </button>
                    <button
                      type="button"
                      class="news-locate"
                      title="Open a printable dossier (choose Save as PDF in the print dialog)"
                      onClick={printCountryBrief}
                    >
                      PRINT / PDF
                    </button>
                    <Show when={briefStatus()}>
                      <span class="pane-source" role="status">
                        {briefStatus()}
                      </span>
                    </Show>
                  </div>

                  <SituationPane
                    mode="country"
                    overview={props.overview}
                    market={props.market}
                    hazards={props.hazards}
                    space={props.space}
                    countryWeather={props.countryWeather}
                    selectedCountry={p().cc}
                    nowMs={props.nowMs}
                    usingReplay={props.usingReplay}
                    loading={
                      props.marketLoading ||
                      props.hazardsLoading ||
                      props.spaceLoading ||
                      props.countryWeatherLoading
                    }
                    onSelectCountry={(cc) => props.onSelectCountry(cc)}
                    onOpenTab={(tab) => props.onTab(tab)}
                  />

                  <Show
                    when={p().hasData}
                    fallback={
                      <div class="empty-block">
                        <div class="empty-title">NO TELEMETRY FOR {p().cc}</div>
                        <div class="empty-note">
                          The current buffer has no country shares, flow pairs, or outage annotations involving this code. No values
                          are estimated.
                        </div>
                      </div>
                    }
                  >
                    <div class="country-metric-grid">
                      <For
                        each={[
                          { label: 'L3 ORIGIN SHARE', layer: 'L3' as DdosLayer, dir: 'origin' as DdosDirection },
                          { label: 'L3 TARGET SHARE', layer: 'L3' as DdosLayer, dir: 'target' as DdosDirection },
                          { label: 'L7 ORIGIN SHARE', layer: 'L7' as DdosLayer, dir: 'origin' as DdosDirection },
                          { label: 'L7 TARGET SHARE', layer: 'L7' as DdosLayer, dir: 'target' as DdosDirection },
                        ]}
                      >
                        {(metric) => {
                          const value = () => shareFor(p().geos, metric.layer, metric.dir);
                          return (
                            <div class="country-metric">
                              <div class="metric-label">{metric.label}</div>
                              <div class="metric-value" classList={{ muted: value() === null }}>
                                {value() === null ? '—' : `${formatNumber(value()!, 2)}%`}
                              </div>
                            </div>
                          );
                        }}
                      </For>
                    </div>

                    <div class="section-label spaced">H3 HIERARCHY · COUNTRY LABEL POINT</div>
                    <div class="h3-grid">
                      <div>
                        <span class="h3-key">R2</span>
                        <code>{p().h3?.h3_r2 || '—'}</code>
                      </div>
                      <div>
                        <span class="h3-key">R3</span>
                        <code>{p().h3?.h3_r3 || '—'}</code>
                      </div>
                      <div>
                        <span class="h3-key">R4</span>
                        <code>{p().h3?.h3_r4 || '—'}</code>
                      </div>
                    </div>

                    <div class="section-label spaced">TOP OUTGOING L7 FLOWS</div>
                    <Show when={p().outgoing.length > 0} fallback={<div class="empty-inline">NO OUTGOING FLOW PAIRS IN BUFFER</div>}>
                      <ul class="mini-list">
                        <For each={p().outgoing.slice(0, 5)}>
                          {(flow) => (
                            <li>
                              <button type="button" class="mini-list-button" onClick={() => select(flow.target_cc)}>
                                <span>
                                  {flow.origin_cc} <span class="dim">→</span> {flow.target_cc}
                                </span>
                                <span class="dim">{flow.target_name}</span>
                                <b>{formatNumber(flow.value, 2)}%</b>
                              </button>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>

                    <div class="section-label spaced">TOP INCOMING L7 FLOWS</div>
                    <Show when={p().incoming.length > 0} fallback={<div class="empty-inline">NO INCOMING FLOW PAIRS IN BUFFER</div>}>
                      <ul class="mini-list">
                        <For each={p().incoming.slice(0, 5)}>
                          {(flow) => (
                            <li>
                              <button type="button" class="mini-list-button" onClick={() => select(flow.origin_cc)}>
                                <span>
                                  {flow.origin_cc} <span class="dim">→</span> {flow.target_cc}
                                </span>
                                <span class="dim">{flow.origin_name}</span>
                                <b>{formatNumber(flow.value, 2)}%</b>
                              </button>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>

                    <div class="section-label spaced">OUTAGE ANNOTATIONS TOUCHING {p().cc}</div>
                    <Show when={p().outages.length > 0} fallback={<div class="empty-inline">NO OUTAGE ANNOTATIONS FOR THIS COUNTRY</div>}>
                      <ul class="mini-list">
                        <For each={p().outages.slice(0, 4)}>
                          {(outage) => (
                            <li class="mini-list-row">
                              <span class="cat-badge tone-amber">{outage.event_type}</span>
                              <span class="mini-list-text">
                                {humanToken(outage.outage_cause) || 'Cause not stated'} ·{' '}
                                {humanToken(outage.outage_type) || 'Type not stated'}
                              </span>
                              <span class="dim">{fmtRelativeTime(outage.start_date, props.nowMs)}</span>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>

                    <div class="section-label spaced">SERIES ANOMALIES · GLOBAL CONTEXT</div>
                    <Show when={p().anomalies.length > 0} fallback={<div class="empty-inline">NO SERIES ANOMALIES IN CURRENT BUFFER</div>}>
                      <ul class="mini-list">
                        <For each={p().anomalies.slice(0, 3)}>
                          {(anomaly) => (
                            <li class="mini-list-row">
                              <span class={`cat-badge ${anomaly.severity === 'critical' ? 'tone-red' : 'tone-amber'}`}>
                                {String(anomaly.severity).toUpperCase()}
                              </span>
                              <span class="mini-list-text">
                                {anomaly.series_key.split('.')[1]?.toUpperCase() ?? anomaly.series_key} · z{' '}
                                {Number.isFinite(anomaly.modified_z) ? anomaly.modified_z.toFixed(2) : '—'}
                              </span>
                              <span class="dim">{fmtRelativeTime(anomaly.ts, props.nowMs)}</span>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                    <div class="intel-footnote">
                      COUNTRY-SCALE AGGREGATES ONLY · COORDINATES ARE NATURAL EARTH LABEL POINTS, NOT EVENT POSITIONS
                    </div>
                  </Show>
                    <div class="section-label spaced">NEARBY EARTHQUAKES · USGS M≥4.5 (1000 KM OF LABEL POINT)</div>
                    <Show
                      when={currentCountryBrief()?.quakes.length}
                      fallback={
                        <div class="empty-inline">
                          {currentCountryBrief()?.center
                            ? 'NO M≥4.5 USGS EARTHQUAKES WITHIN 1000 KM OF THE LABEL POINT IN THE LOADED FEED'
                            : 'NO COUNTRY LABEL POINT — NEARBY DISTANCE NOT COMPUTED'}
                        </div>
                      }
                    >
                      <ul class="mini-list">
                        <For each={currentCountryBrief()?.quakes ?? []}>
                          {(quake) => (
                            <li class="mini-list-row">
                              <span class="cat-badge tone-amber">M{quake.magnitude.toFixed(1)}</span>
                              <span class="mini-list-text">
                                <Show when={isHttpUrl(quake.url)} fallback={<span>{quake.place}</span>}>
                                  <a href={quake.url!} target="_blank" rel="noopener noreferrer">
                                    {quake.place} ↗
                                  </a>
                                </Show>
                                <span class="dim"> · {quake.distance_km} km · {fmtRelativeTime(quake.time, props.nowMs)}</span>
                              </span>
                              <Show when={quake.tsunami}>
                                <span class="cat-badge tone-red">TSUNAMI</span>
                              </Show>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>

                    <div class="section-label spaced">NEAREST CHOKEPOINTS · IMF PORTWATCH (2500 KM OF LABEL POINT)</div>
                    <Show
                      when={currentCountryBrief()?.chokepoints.length}
                      fallback={<div class="empty-inline">NO CHOKEPOINT WITH A REFERENCE POINT WITHIN 2500 KM OF THE LABEL POINT</div>}
                    >
                      <ul class="mini-list">
                        <For each={currentCountryBrief()?.chokepoints ?? []}>
                          {(port) => (
                            <li>
                              <button
                                type="button"
                                class="mini-list-button"
                                onClick={() => props.onSelectChokepoint(port.portid)}
                                title="Open this chokepoint in the MARITIME tab"
                              >
                                <span>{port.portname}</span>
                                <span class="dim">{port.distance_km} km</span>
                                <b>{formatNumber(port.tanker_transits, 0)} tankers</b>
                              </button>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>

                    <div class="section-label spaced">COMPARE WITH ANOTHER COUNTRY</div>
                    <div class="local-picker-row">
                      <label class="local-picker">
                        <span>COMPARE</span>
                        <select
                          aria-label="Select a country to compare side by side"
                          value={props.compareCountry ?? ''}
                          onChange={(event) => props.onCompareCountry(event.currentTarget.value || null)}
                        >
                          <option value="">NONE</option>
                          <For each={searchableCountries().filter((country) => country.cc !== p().cc)}>
                            {(country) => <option value={country.cc}>{country.name}</option>}
                          </For>
                        </select>
                      </label>
                    </div>
                    <Show when={compareBrief()}>
                      {(other) => (
                        <div class="compare-table-wrap">
                          <table class="compare-table">
                            <thead>
                              <tr>
                                <th scope="col">METRIC</th>
                                <th scope="col">{p().cc} · {p().name}</th>
                                <th scope="col">{other().cc} · {other().name}</th>
                              </tr>
                            </thead>
                            <tbody>
                              <tr>
                                <th scope="row">L3 ORIGIN SHARE</th>
                                <td>{shareValue(currentCountryBrief()!, 'L3', 'origin')}</td>
                                <td>{shareValue(other(), 'L3', 'origin')}</td>
                              </tr>
                              <tr>
                                <th scope="row">L3 TARGET SHARE</th>
                                <td>{shareValue(currentCountryBrief()!, 'L3', 'target')}</td>
                                <td>{shareValue(other(), 'L3', 'target')}</td>
                              </tr>
                              <tr>
                                <th scope="row">L7 ORIGIN SHARE</th>
                                <td>{shareValue(currentCountryBrief()!, 'L7', 'origin')}</td>
                                <td>{shareValue(other(), 'L7', 'origin')}</td>
                              </tr>
                              <tr>
                                <th scope="row">OUTAGE ANNOTATIONS</th>
                                <td>{currentCountryBrief()!.outages.length}</td>
                                <td>{other().outages.length}</td>
                              </tr>
                              <tr>
                                <th scope="row">LOCAL HEADLINES</th>
                                <td>{currentCountryBrief()!.local_news.length}</td>
                                <td>{other().local_news.length}</td>
                              </tr>
                              <tr>
                                <th scope="row">NEARBY QUAKES (1000 KM)</th>
                                <td>{currentCountryBrief()!.quakes.length}</td>
                                <td>{other().quakes.length}</td>
                              </tr>
                              <tr>
                                <th scope="row">NEAREST CHOKEPOINT</th>
                                <td>{nearestChokepointName(currentCountryBrief()!)}</td>
                                <td>{nearestChokepointName(other())}</td>
                              </tr>
                            </tbody>
                          </table>
                          <div class="pane-source">
                            SIDE-BY-SIDE · SAME LOADED DATA AS THE DOSSIER · DISTANCES FROM COUNTRY LABEL POINTS
                          </div>
                        </div>
                      )}
                    </Show>
                  <CountryLocalNews
                    market={props.market}
                    cc={p().cc}
                    nowMs={props.nowMs}
                    onLocate={props.onLocateCountry}
                    lastVisit={props.lastVisit}
                  />
                  <CountryWeatherBlock
                    weather={props.countryWeather}
                    loading={props.countryWeatherLoading}
                    cc={p().cc}
                    nowMs={props.nowMs}
                  />
                </>
              )}
            </Show>
          </div>
        </Show>

        <Show when={props.tab === 'provenance'}>
          <div class="tab-pane">
            <div class="pane-label-row">
              <span class="section-label">DATA PROVENANCE & FRESHNESS</span>
              <span class="pane-source">{props.usingReplay ? 'REPLAY' : 'LATEST'}</span>
            </div>
            <p class="pane-note">
              Each entry names the upstream source, fetch/observation time, confidence level where the API supplies it, and current
              age.{' '}
              {LIVE_PUBLIC
                ? 'Live public-API data (IODA / RIPE RIS) is not Cloudflare Radar telemetry and not a record of individually observed attacks.'
                : 'Live aggregate public telemetry is not a record of individually observed attacks.'}
            </p>
            <Show
              when={provenance().length > 0}
              fallback={
                <div class="empty-block tall">
                  <div class="empty-title">NO PROVENANCE YET</div>
                  <div class="empty-note">
                    Provenance appears only after validated telemetry is ingested. Live feeds: SANS ISC DShield, RIPEstat, IODA and
                    api.country.is.
                  </div>
                </div>
              }
            >
              <div class="prov-list">
                <For each={provenance()}>
                  {(entry) => {
                    const fetched = entry.fetched_at ?? null;
                    const ageMs = fetched !== null ? props.nowMs - fetched : entry.age_ms ?? null;
                    const stale = entry.stale === true || (ageMs !== null && ageMs > 3_600_000);
                    return (
                      <article class="prov-card">
                        <div class="prov-head">
                          <span class="prov-kind">{entry.kind.toUpperCase()}</span>
                          <span class="prov-key">{entry.series_key || 'GLOBAL SNAPSHOT'}</span>
                          <span class="cat-badge" classList={{ 'tone-red': stale, 'tone-green': !stale }}>
                            {stale ? 'STALE' : 'FRESH'}
                          </span>
                        </div>
                        <div class="prov-grid">
                          <span>
                            <em>SOURCE</em>
                            {entry.source.replace('_', ' ').toUpperCase()}
                          </span>
                          <span>
                            <em>CONFIDENCE</em>
                            {entry.confidence === null || entry.confidence === undefined ? 'n/a' : String(entry.confidence)}
                          </span>
                          <span>
                            <em>FETCHED</em>
                            {fetched !== null ? fmtUtcCompact(fetched) : '—'}
                          </span>
                          <span>
                            <em>AGE</em>
                            {ageMs !== null ? fmtDurationSeconds(Math.max(0, Math.floor(ageMs / 1000))) : '—'}
                          </span>
                        </div>
                        <Show when={isHttpUrl(entry.source_url)}>
                          <a class="prov-url" href={entry.source_url!} target="_blank" rel="noopener noreferrer" title={entry.source_url!}>
                            {entry.source_url} ↗
                          </a>
                        </Show>
                      </article>
                    );
                  }}
                </For>
              </div>
            </Show>
            <div class="truth-box">
              <div class="truth-title">TELEMETRY TRUTH CONSTRAINT</div>
              <p>
                {LIVE_PUBLIC
                  ? 'Source data is live public APIs fetched by your browser: IODA outage events/signals (Georgia Tech, 24h window; geography is share of summed event scores by country) and RIPE RIS Live BGP announcements (RRC21). Series are measured connectivity/visibility signals, outages are detector events, and BGP rows are route announcements — none of these are observed attacks. No individual attack or packet is implied.'
                  : 'Source data comes from free live public feeds: SANS ISC DShield daily attack summaries and top source IPs (geolocated by api.country.is), RIPEstat BGP update activity for AS13335 and IODA outage alerts. Series are daily DShield records/sources and RIPEstat update counts; L3 origin geography is the share of resolved top DShield source IPs by country. No individual attack or packet is implied. ClickHouse rows keep their exact per-source provenance.'}
              </p>
            </div>
          </div>
        </Show>

        <Show when={props.tab === 'news'}>
          <NewsPane
            market={props.market}
            loading={props.marketLoading}
            error={props.marketError}
            nowMs={props.nowMs}
            usingReplay={props.usingReplay}
            onRetry={props.onMarketRetry}
            selectedChokepoint={props.selectedChokepoint}
            onSelectChokepoint={props.onSelectChokepoint}
            selectedCountry={props.selectedCountry}
            onSelectCountry={props.onLocateCountry}
            lastVisit={props.lastVisit}
            query={props.newsQuery}
            onQueryChange={props.onNewsQuery}
            sourceFilter={props.newsSource}
            onSourceFilterChange={props.onNewsSource}
          />
        </Show>

        <Show when={props.tab === 'maritime'}>
          <MaritimePane
            market={props.market}
            loading={props.marketLoading}
            error={props.marketError}
            nowMs={props.nowMs}
            usingReplay={props.usingReplay}
            onRetry={props.onMarketRetry}
            selectedChokepoint={props.selectedChokepoint}
            onSelectChokepoint={props.onSelectChokepoint}
            selectedCountry={props.selectedCountry}
            onSelectCountry={props.onLocateCountry}
            lastVisit={props.lastVisit}
          />
        </Show>

        <Show when={props.tab === 'vessels'}>
          <VesselsPane
            market={props.market}
            loading={props.marketLoading}
            error={props.marketError}
            nowMs={props.nowMs}
            usingReplay={props.usingReplay}
            onRetry={props.onMarketRetry}
            selectedChokepoint={props.selectedChokepoint}
            onSelectChokepoint={props.onSelectChokepoint}
            selectedCountry={props.selectedCountry}
            onSelectCountry={props.onLocateCountry}
            lastVisit={props.lastVisit}
            selectedVessel={props.selectedVessel}
            onSelectVessel={props.onSelectVessel}
          />
        </Show>

        <Show when={props.tab === 'hazards'}>
          <HazardsPane
            hazards={props.hazards}
            loading={props.hazardsLoading}
            nowMs={props.nowMs}
            usingReplay={props.usingReplay}
            onRetry={props.onHazardsRetry}
          />
        </Show>

        <Show when={props.tab === 'cyber'}>
          <CyberPane
            cyber={props.cyber}
            loading={props.cyberLoading}
            nowMs={props.nowMs}
            usingReplay={props.usingReplay}
            selectedCountry={props.selectedCountry}
            onLocateCountry={props.onLocateCountry}
            onRetry={props.onCyberRetry}
          />
        </Show>

        <Show when={props.tab === 'space'}>
          <SpacePane
            space={props.space}
            loading={props.spaceLoading}
            nowMs={props.nowMs}
            usingReplay={props.usingReplay}
            onRetry={props.onSpaceRetry}
          />
        </Show>

        <Show when={props.tab === 'alerts'}>
          <IntelligenceMonitorPane monitor={props.monitor} watchlist={props.watchlist} selectedCountry={props.selectedCountry}
            onLocateCountry={props.onLocateCountry} />
        </Show>

        <Show when={props.tab === 'graph'}>
          <IntelligenceGraphPane overview={props.overview} market={props.market} hazards={props.hazards}
            space={props.space} countryWeather={props.countryWeather} selectedCountry={props.selectedCountry}
            nowMs={props.nowMs} usingReplay={props.usingReplay} onLocateCountry={props.onLocateCountry} />
        </Show>

        <Show when={props.tab === 'timeline'}>
          <div class="tab-pane">
            <CountryArchivePane selectedCountry={props.selectedCountry} compareCountry={props.compareCountry} />
            <div class="pane-divider" />
            <SituationPane
              mode="global"
              overview={props.overview}
              market={props.market}
              hazards={props.hazards}
              space={props.space}
              countryWeather={props.countryWeather}
              selectedCountry={props.selectedCountry}
              nowMs={props.nowMs}
              usingReplay={props.usingReplay}
              loading={
                props.marketLoading ||
                props.hazardsLoading ||
                props.spaceLoading ||
                props.countryWeatherLoading
              }
              onSelectCountry={(cc) => props.onSelectCountry(cc)}
              onOpenTab={(tab) => props.onTab(tab)}
            />
          </div>
        </Show>

        <Show when={props.tab === 'markets'}>
          <MarketsPane
            market={props.market}
            loading={props.marketLoading}
            error={props.marketError}
            nowMs={props.nowMs}
            usingReplay={props.usingReplay}
            onRetry={props.onMarketRetry}
            selectedChokepoint={props.selectedChokepoint}
            onSelectChokepoint={props.onSelectChokepoint}
            selectedCountry={props.selectedCountry}
            onSelectCountry={props.onLocateCountry}
            lastVisit={props.lastVisit}
            history={props.history}
            historyLoading={props.historyLoading}
            onHistoryRetry={props.onHistoryRetry}
          />
        </Show>

        <Show when={props.tab === 'terminal'}>
          <TerminalPane
            desk={props.terminal}
            market={props.market}
            nowMs={props.clockMs}
            onOpenOverlay={props.onOpenTerminal}
          />
        </Show>
      </div>
    </section>
  );
}
