import { createEffect, onCleanup, Show } from 'solid-js';
import { installFocusTrap } from '../lib/focusTrap';
import { animateOverlayPanel } from '../lib/motion';

export interface HelpOverlayProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: 'Ctrl/⌘ + K  ·  :', action: 'Open command palette' },
  { keys: 'Y', action: 'Open the NEXUS multi-API terminal screen (BACK or Esc returns to the dashboard)' },
  { keys: 'G', action: 'Focus globe viewport (then drag / wheel / click; arrows orbit, + / − zoom, 0 reset)' },
  { keys: 'Map arrows', action: 'In the flat or tilted map: arrows pan, + / − zoom, 0 reset, pinch on touch' },
  { keys: 'Flights board', action: 'In the FLIGHTS view: drag pan, wheel or + / − zoom, arrows pan, 0 reset, click a marker for details, search callsign / hex / country' },
  { keys: '1', action: 'Open DDoS & geographic concentration feed' },
  { keys: '2', action: 'Open IODA outage alerts feed' },
  { keys: '3', action: 'Open BGP routing events feed' },
  { keys: '4', action: 'Open DuckDB-Wasm SQL console' },
  { keys: '5', action: 'Open news headlines (scheduled snapshot)' },
  { keys: '6', action: 'Open maritime chokepoints & USGS earthquakes' },
  { keys: '7', action: 'Open markets, crypto & FX' },
  { keys: '8', action: 'Open live AIS vessels of all classes (Digitraffic, Baltic Sea)' },
  { keys: 'H', action: 'Open global disaster alerts and natural events (GDACS, NASA EONET)' },
  { keys: 'C', action: 'Open cyber feeds (CISA KEV, EPSS, GitHub advisories, Tor relays)' },
  { keys: 'K', action: 'Open space weather (NOAA SWPC: Kp, solar wind, alerts)' },
  { keys: 'T', action: 'Open global event timeline (all feeds merged, newest first)' },
  { keys: '9', action: 'Open the flights board (OpenSky snapshot on a Mollweide map)' },
  { keys: 'R', action: 'Load or exit historical replay' },
  { keys: '[  /  ]', action: 'Step replay backward / forward' },
  { keys: 'Space', action: 'Play or pause replay while active' },
  { keys: 'F', action: 'Toggle fullscreen operations mode' },
  { keys: 'B', action: 'Toggle synthetic benchmark overlay (not telemetry)' },
  { keys: '?', action: 'Show this help' },
  { keys: 'Esc', action: 'Close overlay or terminal screen / clear country selection' },
];

export function HelpOverlay(props: HelpOverlayProps) {
  let panelRef: HTMLDivElement | undefined;
  let trap: (() => void) | undefined;

  createEffect(() => {
    if (!props.open) {
      trap?.();
      trap = undefined;
      return;
    }
    queueMicrotask(() => {
      if (props.open) trap = installFocusTrap(panelRef);
    });
  });
  onCleanup(() => {
    trap?.();
    trap = undefined;
  });

  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={() => props.onClose()}>
        <div
          ref={(el) => {
            panelRef = el;
            queueMicrotask(() => animateOverlayPanel(el));
          }}
          tabindex="-1"
          class="help-panel"
          role="dialog"
          aria-modal="true"
          aria-label="Help and data notes"
          onClick={(event) => event.stopPropagation()}
        >
          <header class="help-head">
            <div>
              <div class="panel-kicker">OPERATOR MANUAL // REV 0.1</div>
              <h2 class="panel-title">NEXUS KEYBOARD & DATA NOTES</h2>
            </div>
            <button type="button" class="icon-button" onClick={() => props.onClose()} aria-label="Close help">
              ✕
            </button>
          </header>

          <div class="help-columns">
            <section>
              <div class="section-label">KEYBOARD NAVIGATION</div>
              <dl class="help-shortcuts">
                {SHORTCUTS.map((s) => (
                  <>
                    <dt><kbd>{s.keys}</kbd></dt>
                    <dd>{s.action}</dd>
                  </>
                ))}
              </dl>
            </section>
            <section class="help-notes">
              <div class="section-label">DATA TRUTH & OPERATION</div>
              <p>
                NEXUS visualises <b>aggregate live public threat telemetry</b> from free APIs: SANS ISC DShield (daily attack
                summaries and top attack-source IPs), api.country.is (country lookup), RIPEstat (BGP update activity for AS13335)
                and IODA (outage alerts). It never fabricates attack events and never implies that aggregate statistics are
                individually observed attacks. Set <code>CLOUDFLARE_API_TOKEN</code> to use the documented Cloudflare Radar API
                instead.
              </p>
              <ul>
                <li>
                  <b>NEXUS terminal screen (Y, ?screen=terminal):</b> a separate screen that replaces the dashboard; BACK or Esc returns to the dashboard where you left it. It is a dense multi-API desk fetched directly by your browser from key-free public APIs:
                  Binance spot, CoinPaprika, Alternative.me Fear &amp; Greed, DefiLlama, mempool.space, Coinbase and Kraken BTC spot,
                  Polymarket markets, U.S. Treasury FiscalData debt and average interest rates, Gold API metals, NVD critical CVEs
                  (last 48 hours), U.S. NWS extreme alerts, OpenFEMA declarations, Where-The-ISS, Launch Library 2, Spaceflight News,
                  Hacker News, Wikimedia pageviews and National Grid ESO carbon intensity. The QUERY DESK command bar runs on-demand
                  lookups against Shodan InternetDB, RIPEstat, MITRE CVE Services, Binance and Gold API for an IP, CVE ID or ticker;
                  any other text searches rows already loaded in the browser. Each panel shows its source and fetch age. Feeds load only while the screen is open. A failed
                  refresh keeps the last good rows and shows LAST GOOD with the failed refresh noted inline. If one Bitcoin venue or one metal fails,
                  the panel keeps the other rows and shows PARTIAL. Values are as reported, not verified by NEXUS;
                  informational only, not investment advice. Keyboard keys are ignored while typing in the command bar.
                </li>
                <li>
                  <b>No feed:</b> if ingestion has not stored data, telemetry panels stay empty and the terminal says so. The globe
                  still shows procedural geometry and stars only.
                </li>
                <li>
                  <b>Geography:</b> L3 origin shows the country share of resolved top DShield attack-source IPs. H3 cells index
                  Natural Earth country label points (resolutions 2–4); they are country-scale indicators, not attack coordinates.
                </li>
                <li>
                  <b>Flows:</b> no free origin→target flow-pair feed is configured in live public-feed mode; the panel stays empty
                  until a live source supplies rows.
                </li>
                <li>
                  <b>Outages & BGP:</b> IODA outage alerts are shown as published. BGP series uses RIPEstat update activity; no free
                  BGP hijack/leak event feed is configured. NEXUS does not independently verify source reports.
                </li>
                <li>
                  <b>Markets, maritime, hazards & space weather:</b> IMF PortWatch chokepoint transits, live AIS vessel positions
                  of all ship types from Digitraffic (Fintraffic; Finnish waterways / Baltic Sea only), Frankfurter (ECB) rates,
                  CoinGecko crypto and USGS M≥4.5 earthquakes are fetched directly by your browser. AIS ship types map to vessel
                  classes (tanker, cargo, passenger, tug, service, fishing, pleasure, other) and appear as class-coloured glyphs
                  when the VESSELS layer is on; the VESSELS tab filters by class. GDACS disaster alerts and NASA EONET natural
                  events are fetched directly and appear as diamonds and dots when the HAZARDS layer is on. NOAA SWPC space
                  weather (Kp, Dst, solar wind, F10.7 flux, alerts) is fetched directly in the SPACE tab. Open-Meteo current
                  weather and air quality are fetched for the selected country label point in the COUNTRY tab. The FLIGHTS view is
                  a separate Mollweide-projection board that draws every aircraft in the OpenSky Network global snapshot; a GitHub
                  Actions job writes that snapshot every 20 minutes because OpenSky blocks direct browser requests. It is a
                  periodic snapshot, not real-time tracking, and it covers only aircraft OpenSky reports. Fed, ECB and U.S. EIA
                  RSS, BBC News, The Guardian, Al Jazeera, UN News, CNBC, GDELT and Google News country headlines, EIA oil spot,
                  U.S. Treasury yields and Cboe VIX come from a static snapshot refreshed every 30 minutes by GitHub Actions.
                  Local news covers the 174 countries in the Natural Earth label-point list: a Google News local edition where
                  one exists, otherwise a Google News search for the country name. Countries without snapshot rows show NO LOCAL
                  NEWS. News and the map are linked both ways: the country picker highlights the country on the map, clicking a
                  country on the flat map, the tilted map or the 3D globe shows its local headlines (in the NEWS tab the tab stays
                  open; in MARKETS it updates the country economy without switching tabs), and every headline with a known country has a MAP button. The flat map uses Natural Earth 1:50m polygons
                  with borders and country labels (237 countries with an ISO code); the tilted map shows the same polygons in a
                  pitched perspective with the same layers, picking, pan and zoom; the 3D globe uses the same 1:50m coastlines and
                  borders. The NEWS tab can filter headlines by text and source. The COUNTRY tab shows nearby earthquakes and
                  chokepoints, a side-by-side compare and a printable dossier; it can copy or download a brief of the selected
                  country. The COUNTRY tab also merges loaded quakes, GDACS alerts, EONET events, outages, BGP events, news, weather, space weather, nearby chokepoints and vessels into one time-ordered situation list. The TIMELINE tab shows the global merge, newest first, with source filter chips: world headlines, all quakes, GDACS alerts, EONET events and outages, recent BGP events, NOAA SWPC rows, all chokepoints, one AIS snapshot row and the selected country's weather. Rows keep their real source and time, per-source caps are listed, and no risk score is computed. A SIMILAR button on text rows runs an opt-in local embedding model (all-MiniLM-L6-v2, Apache-2.0) in a Web Worker after the first click; the model file comes from Hugging Face and the ONNX runtime is served from this site; the browser caches the model. Headline titles stay in this tab, original rows are unchanged, and the resulting MATCH value is cosine text similarity, not a risk score. The whole view (country, tab, map, tilt, globe or flights, layers, map box, globe camera, compare,
                  alert rules, news text and source filter) is kept in the URL so a view can be shared with “Copy link to this
                  view” in the command palette; defaults are omitted. A production build also registers a service worker that
                  keeps the last view available offline; live cross-origin feeds are never cached. A failed source keeps its last
                  good rows and is marked ERROR. Dated daily prints show their quote date. Informational only — not investment
                  advice.
                </li>
                <li>
                  <b>Anomalies:</b> the Rust processor and local baseline rules use a modified z-score (median/MAD). Zero-MAD
                  baselines are skipped rather than guessed.
                </li>
                <li>
                  <b>Alerts:</b> defensive rules run locally in this browser; no external notifications or actions are performed.
                </li>
                <li>
                  <b>Synthetic benchmark:</b> explicitly labelled “NOT TELEMETRY”, generated only inside the GPU, never sent to the
                  gateway, ClickHouse, NATS or DuckDB tables.
                </li>
                <li>
                  <b>Replay & SQL:</b> replay reconstructs stored gateway snapshots only; DuckDB-Wasm queries run locally over rows
                  already received.
                </li>
              </ul>
              <p class="help-source">
                Source documentation:{' '}
                <a href="https://github.com/hass-nation/nexus-threat-radar/blob/main/docs/data-provenance.md" target="_blank" rel="noopener noreferrer">
                  NEXUS data provenance ↗
                </a>
              </p>
            </section>
          </div>

          <footer class="help-foot">
            <span class="dim">LOCAL MONITORING RULES — NO EXTERNAL ACTIONS</span>
            <button type="button" class="mini-button active" onClick={() => props.onClose()}>
              CLOSE [ESC]
            </button>
          </footer>
        </div>
      </div>
    </Show>
  );
}
