import { For, Show } from 'solid-js';
import type { MarketOverview } from '../lib/marketLive';
import type { Overview } from '../lib/types';
import { countNewLocalForCodes } from '../lib/watchlist';

export interface NowStripProps {
  overview: Overview | null;
  market: MarketOverview | null;
  watchlist: string[];
  lastVisit: number | null;
}

interface PulseCell {
  key: string;
  value: string;
  sub: string;
  tone: 'green' | 'amber' | 'red' | 'dim' | 'cyan';
  title: string;
}

function num(value: number): string {
  return value.toLocaleString('en-US');
}

/**
 * "Now" pulse strip: raw counts only, each with its real source and state.
 * No rate, share or index is computed here. Missing data shows a dash.
 */
export function NowStrip(props: NowStripProps) {
  const snapshot = () => {
    const result = props.market?.snapshot;
    return result?.status === 'ok' ? result.data : null;
  };
  const cells = (): PulseCell[] => {
    const ov = props.overview;
    const market = props.market;
    const snap = snapshot();
    const usgs = market?.usgs;
    const portwatch = market?.portwatch;
    const tankers = market?.tankers;
    const tankersOk = tankers?.status === 'ok' && tankers.data !== null;
    const quakesOk = usgs?.status === 'ok' && usgs.data !== null;
    const portOk = portwatch?.status === 'ok' && portwatch.data !== null;
    const watchedNew = countNewLocalForCodes(snap, props.watchlist, props.lastVisit);
    const localCountries = snap ? new Set(snap.local_news.map((item) => item.country_code)).size : 0;
    return [
      {
        key: 'OUTAGES',
        value: ov ? num(ov.outages.length) : '—',
        sub: 'IODA / GATEWAY',
        tone: ov ? 'amber' : 'dim',
        title: 'Outage annotations in the current buffer (raw count)',
      },
      {
        key: 'BGP EVENTS',
        value: ov ? num(ov.bgp_events.length) : '—',
        sub: 'RIS LIVE / GATEWAY',
        tone: ov ? 'green' : 'dim',
        title: 'Route announcements or BGP events in the current buffer (raw count)',
      },
      {
        key: 'SERIES',
        value: ov ? num(ov.series.length) : '—',
        sub: 'MEASURED SIGNALS',
        tone: ov ? 'green' : 'dim',
        title: 'Signal series in the current buffer (raw count)',
      },
      {
        key: 'QUAKES M≥4.5',
        value: quakesOk ? num(usgs!.data!.length) : '—',
        sub: quakesOk ? `USGS · ${usgs!.freshness.state.toUpperCase()}` : usgs?.status === 'error' ? 'USGS · ERROR' : 'USGS · NO DATA',
        tone: quakesOk ? 'amber' : usgs?.status === 'error' ? 'red' : 'dim',
        title: 'USGS all-day M≥4.5 earthquakes in the loaded feed (raw count)',
      },
      {
        key: 'CHOKEPOINTS',
        value: portOk ? num(portwatch!.data!.length) : '—',
        sub: portOk ? `PORTWATCH · ${portwatch!.freshness.state.toUpperCase()}` : portwatch?.status === 'error' ? 'PORTWATCH · ERROR' : 'PORTWATCH · NO DATA',
        tone: portOk ? 'cyan' : portwatch?.status === 'error' ? 'red' : 'dim',
        title: 'IMF PortWatch chokepoint rows in the loaded feed (raw count)',
      },
      {
        key: 'AIS TANKERS',
        value: tankersOk ? num(tankers!.data!.length) : '—',
        sub: tankersOk
          ? `DIGITRAFFIC · ${tankers!.freshness.state.toUpperCase()}`
          : tankers?.status === 'error'
            ? 'DIGITRAFFIC · ERROR'
            : 'DIGITRAFFIC · NO DATA',
        tone: tankersOk ? 'cyan' : tankers?.status === 'error' ? 'red' : 'dim',
        title: 'Live tanker-class vessels (AIS ship type 80–89) in Digitraffic Finnish waterway coverage (raw count)',
      },
      {
        key: 'NEWS',
        value: snap ? num(snap.news.length) : '—',
        sub: snap ? 'SNAPSHOT · HEADLINES' : 'SNAPSHOT · NO DATA',
        tone: snap ? 'green' : 'dim',
        title: 'World headlines in the static snapshot (raw count)',
      },
      {
        key: 'LOCAL NEWS',
        value: snap ? num(snap.local_news.length) : '—',
        sub: snap ? `SNAPSHOT · ${localCountries} COUNTRIES` : 'SNAPSHOT · NO DATA',
        tone: snap ? 'green' : 'dim',
        title: 'Local headlines in the static snapshot and how many countries have at least one',
      },
      {
        key: 'WATCHED NEW',
        value: props.lastVisit ? num(watchedNew) : '—',
        sub: props.watchlist.length === 0 ? 'NO WATCHED COUNTRIES' : props.lastVisit ? `SINCE LAST VISIT · ${props.watchlist.length} WATCHED` : 'FIRST VISIT',
        tone: watchedNew > 0 ? 'amber' : 'dim',
        title: 'Local headlines for watched countries published after your previous visit',
      },
    ];
  };

  return (
    <section class="now-strip" aria-label="Now pulse: raw counts from loaded sources">
      <div class="now-strip-head">
        <span class="section-label">NOW · RAW COUNTS</span>
        <span class="pane-source">NO NORMALIZATION · SOURCE SHOWN PER CELL</span>
      </div>
      <div class="now-strip-grid">
        <For each={cells()}>
          {(cell) => (
            <div class={`now-cell tone-${cell.tone}`} title={cell.title}>
              <span class="now-key">{cell.key}</span>
              <span class="now-value">{cell.value}</span>
              <span class="now-sub">{cell.sub}</span>
            </div>
          )}
        </For>
      </div>
      <Show when={!props.overview && !props.market}>
        <div class="now-strip-empty">No source has returned data yet — nothing is estimated.</div>
      </Show>
    </section>
  );
}
