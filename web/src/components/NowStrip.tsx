import { For, Show } from 'solid-js';
import type { HazardOverview, SpaceWeather } from '../lib/environment';
import type { MarketOverview, MarketSourceResult } from '../lib/marketLive';
import type { Overview } from '../lib/types';
import { countNewLocalForCodes } from '../lib/watchlist';

export interface NowStripProps {
  overview: Overview | null;
  market: MarketOverview | null;
  hazards: HazardOverview | null;
  space: MarketSourceResult<SpaceWeather> | null;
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
    const vessels = market?.vessels;
    const vesselsOk = vessels?.status === 'ok' && vessels.data !== null;
    const quakesOk = usgs?.status === 'ok' && usgs.data !== null;
    const portOk = portwatch?.status === 'ok' && portwatch.data !== null;
    const gdacs = props.hazards?.gdacs;
    const gdacsOk = gdacs?.status === 'ok' && gdacs.data !== null;
    const gdacsRed = gdacsOk ? gdacs!.data!.filter((alert) => alert.alert_level === 'red').length : 0;
    const eonet = props.hazards?.eonet;
    const eonetOk = eonet?.status === 'ok' && eonet.data !== null;
    const space = props.space;
    const spaceOk = space?.status === 'ok' && space.data !== null && space.data!.latest_kp !== null;
    const kp = spaceOk ? space!.data!.latest_kp!.kp : null;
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
        key: 'AIS VESSELS',
        value: vesselsOk ? num(vessels!.data!.length) : '—',
        sub: vesselsOk
          ? `DIGITRAFFIC · ${vessels!.freshness.state.toUpperCase()}`
          : vessels?.status === 'error'
            ? 'DIGITRAFFIC · ERROR'
            : 'DIGITRAFFIC · NO DATA',
        tone: vesselsOk ? 'cyan' : vessels?.status === 'error' ? 'red' : 'dim',
        title: 'Live AIS vessels of every ship type in Digitraffic Finnish waterway coverage (raw count)',
      },
      {
        key: 'DISASTERS',
        value: gdacsOk ? num(gdacs!.data!.length) : '—',
        sub: gdacsOk
          ? `GDACS · ${gdacs!.freshness.state.toUpperCase()}${gdacsRed > 0 ? ` · ${gdacsRed} RED` : ''}`
          : gdacs?.status === 'error'
            ? 'GDACS · ERROR'
            : 'GDACS · NO DATA',
        tone: gdacsOk ? (gdacsRed > 0 ? 'red' : 'amber') : gdacs?.status === 'error' ? 'red' : 'dim',
        title: 'GDACS global disaster alerts in the loaded feed (raw count)',
      },
      {
        key: 'NATURAL EVENTS',
        value: eonetOk ? num(eonet!.data!.length) : '—',
        sub: eonetOk
          ? `EONET · ${eonet!.freshness.state.toUpperCase()}`
          : eonet?.status === 'error'
            ? 'EONET · ERROR'
            : 'EONET · NO DATA',
        tone: eonetOk ? 'green' : eonet?.status === 'error' ? 'red' : 'dim',
        title: 'NASA EONET open natural events with a point position in the loaded feed (raw count)',
      },
      {
        key: 'KP INDEX',
        value: kp !== null ? kp.toFixed(2) : '—',
        sub: spaceOk
          ? `SWPC · ${space!.freshness.state.toUpperCase()}`
          : space?.status === 'error'
            ? 'SWPC · ERROR'
            : 'SWPC · NO DATA',
        tone: kp === null ? (space?.status === 'error' ? 'red' : 'dim') : kp >= 5 ? 'red' : kp >= 4 ? 'amber' : 'green',
        title: 'Latest 3-hour planetary K index from NOAA SWPC (raw value)',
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
