import { For, Show } from 'solid-js';
import {
  fmtRelativeTime,
  fmtUtcCompact,
  formatNumber,
  isHttpUrl,
} from '../lib/format';
import {
  SWPC_ALERTS_PAGE_URL,
  kpScaleLabel,
  weatherCodeLabel,
  type CountryWeather,
  type HazardOverview,
  type SpaceWeather,
} from '../lib/environment';
import type { MarketSourceResult } from '../lib/marketLive';
import { sourceFreshnessView } from '../lib/marketView';

const HAZARD_LIST_LIMIT = 40;
const NATURAL_LIST_LIMIT = 40;

function Badge(props: { label: string; tone: string; title?: string }) {
  return (
    <span class={`mini-chip tone-${props.tone}`} title={props.title}>
      {props.label}
    </span>
  );
}

function compass(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return '';
  const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const index = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return points[index];
}

/* ------------------------------------------------------------------------ */
/* HAZARDS (GDACS alerts + NASA EONET natural events)                        */
/* ------------------------------------------------------------------------ */

export interface HazardPaneProps {
  hazards: HazardOverview | null;
  loading: boolean;
  nowMs: number;
  usingReplay: boolean;
  onRetry: () => void;
}

export function HazardsPane(props: HazardPaneProps) {
  const gdacsResult = () => props.hazards?.gdacs ?? null;
  const gdacs = () => (gdacsResult()?.status === 'ok' ? gdacsResult()!.data ?? [] : []);
  const gdacsView = () => sourceFreshnessView(gdacsResult(), props.nowMs, props.loading);
  const eonetResult = () => props.hazards?.eonet ?? null;
  const eonet = () => (eonetResult()?.status === 'ok' ? eonetResult()!.data ?? [] : []);
  const eonetView = () => sourceFreshnessView(eonetResult(), props.nowMs, props.loading);
  const redCount = () => gdacs().filter((alert) => alert.alert_level === 'red').length;
  const orangeCount = () => gdacs().filter((alert) => alert.alert_level === 'orange').length;

  return (
    <div class="tab-pane">
      <div class="pane-label-row">
        <span class="section-label">GLOBAL DISASTER ALERTS · GDACS</span>
        <Badge label={gdacsView().label} tone={gdacsView().tone} title={gdacsView().title} />
      </div>
      <p class="pane-note">
        Active GDACS alerts for earthquakes, tropical cyclones, floods, volcanoes, wildfires and
        droughts, with the alert level GDACS publishes. Red and orange diamonds mark the same alerts
        on the flat and tilted maps when the HAZARDS layer is on.
      </p>
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS CYBER TELEMETRY ONLY · HAZARD DATA STAYS AT THE LATEST FETCH
        </div>
      </Show>
      <Show when={gdacsResult()?.status === 'error'}>
        <div class="inline-error">
          GDACS FAILED: {gdacsResult()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show
        when={gdacs().length > 0}
        fallback={
          <Show when={!props.loading && gdacsResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO GDACS ALERTS</div>
              <div class="empty-note">GDACS returned no active alerts right now.</div>
            </div>
          </Show>
        }
      >
        <div class="env-stats" aria-label="GDACS alert summary">
          <div class="env-stat">
            <span class="env-stat-key">ALERTS</span>
            <span class="env-stat-val">{formatNumber(gdacs().length, 0)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">RED</span>
            <span class="env-stat-val tone-red">{formatNumber(redCount(), 0)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">ORANGE</span>
            <span class="env-stat-val tone-amber">{formatNumber(orangeCount(), 0)}</span>
          </div>
        </div>
        <ul class="mini-list hazard-list">
          <For each={gdacs().slice(0, HAZARD_LIST_LIMIT)}>
            {(alert) => (
              <li class={`mini-list-row hazard-row hazard-${alert.alert_level}`}>
                <span class={`cat-badge alert-${alert.alert_level}`}>
                  {alert.alert_level.toUpperCase()}
                </span>
                <span class="mini-list-text">
                  <Show when={isHttpUrl(alert.report_url)} fallback={<span>{alert.name}</span>}>
                    <a href={alert.report_url!} target="_blank" rel="noopener noreferrer">
                      {alert.name} ↗
                    </a>
                  </Show>
                  <span class="dim">
                    {' '}
                    · {alert.event_label}
                    {alert.country ? ` · ${alert.country}` : ''}
                    {alert.modified_at !== null
                      ? ` · ${fmtRelativeTime(alert.modified_at, props.nowMs)}`
                      : ' · TIME UNKNOWN'}
                  </span>
                </span>
              </li>
            )}
          </For>
        </ul>
        <Show when={gdacs().length > HAZARD_LIST_LIMIT}>
          <div class="pane-source">
            SHOWING {HAZARD_LIST_LIMIT} OF {gdacs().length} ALERTS · HIGHEST ALERT LEVEL FIRST
          </div>
        </Show>
      </Show>

      <div class="pane-divider" />

      <div class="pane-label-row">
        <span class="section-label">NATURAL EVENTS · NASA EONET</span>
        <Badge label={eonetView().label} tone={eonetView().tone} title={eonetView().title} />
      </div>
      <p class="pane-note">
        Open natural events from NASA EONET (wildfires, severe storms, volcanoes, ice and more).
        Each event uses its newest point geometry; events with only polygon areas are not shown.
      </p>
      <Show when={eonetResult()?.status === 'error'}>
        <div class="inline-error">
          NASA EONET FAILED: {eonetResult()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show
        when={eonet().length > 0}
        fallback={
          <Show when={!props.loading && eonetResult()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO NATURAL EVENTS</div>
              <div class="empty-note">NASA EONET returned no open events with a point position.</div>
            </div>
          </Show>
        }
      >
        <ul class="mini-list hazard-list">
          <For each={eonet().slice(0, NATURAL_LIST_LIMIT)}>
            {(event) => (
              <li class="mini-list-row hazard-row">
                <span class="cat-badge">{event.category_label.toUpperCase()}</span>
                <span class="mini-list-text">
                  <Show when={isHttpUrl(event.event_url)} fallback={<span>{event.title}</span>}>
                    <a href={event.event_url!} target="_blank" rel="noopener noreferrer">
                      {event.title} ↗
                    </a>
                  </Show>
                  <span class="dim">
                    {event.magnitude !== null
                      ? ` · ${formatNumber(event.magnitude, 1)}${event.magnitude_unit ? ` ${event.magnitude_unit}` : ''}`
                      : ''}
                    {event.observed_at !== null
                      ? ` · ${fmtRelativeTime(event.observed_at, props.nowMs)}`
                      : ' · TIME UNKNOWN'}
                    {event.source_name ? ` · ${event.source_name}` : ''}
                  </span>
                </span>
              </li>
            )}
          </For>
        </ul>
        <Show when={eonet().length > NATURAL_LIST_LIMIT}>
          <div class="pane-source">
            SHOWING {NATURAL_LIST_LIMIT} OF {eonet().length} EVENTS · NEWEST OBSERVATION FIRST
          </div>
        </Show>
      </Show>

      <div class="intel-footnote">
        GDACS ALERTS AND NASA EONET EVENTS AS PUBLISHED · ALERT LEVELS ARE GDACS VALUES · EONET
        EVENTS WITH ONLY POLYGON AREAS ARE NOT CONVERTED TO POINTS · NO SYNTHETIC DISASTERS
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* SPACE WEATHER (NOAA SWPC)                                                 */
/* ------------------------------------------------------------------------ */

export interface SpacePaneProps {
  space: MarketSourceResult<SpaceWeather> | null;
  loading: boolean;
  nowMs: number;
  usingReplay: boolean;
  onRetry: () => void;
}

export function SpacePane(props: SpacePaneProps) {
  const result = () => props.space ?? null;
  const data = () => (result()?.status === 'ok' ? result()!.data : null);
  const view = () => sourceFreshnessView(result(), props.nowMs, props.loading);
  const latestKp = () => data()?.latest_kp ?? null;
  const kpBars = () => (data()?.kp ?? []).slice(-24);
  const alerts = () => data()?.alerts ?? [];
  const storm = () => latestKp() !== null && latestKp()!.kp >= 5;

  return (
    <div class="tab-pane">
      <div class="pane-label-row">
        <span class="section-label">SPACE WEATHER · NOAA SWPC</span>
        <Badge label={view().label} tone={view().tone} title={view().title} />
      </div>
      <p class="pane-note">
        Planetary K index (3-hour samples), Kyoto Dst, solar wind speed and magnetic field, F10.7
        solar radio flux and SWPC alerts, fetched directly from NOAA Space Weather Prediction
        Center.
      </p>
      <Show when={props.usingReplay}>
        <div class="inline-warn">
          REPLAY REWINDS CYBER TELEMETRY ONLY · SPACE WEATHER STAYS AT THE LATEST FETCH
        </div>
      </Show>
      <Show when={result()?.status === 'error'}>
        <div class="inline-error">
          NOAA SWPC FAILED: {result()?.error ?? 'request failed'}{' '}
          <button type="button" class="mini-button" onClick={() => props.onRetry()}>
            RETRY
          </button>
        </div>
      </Show>
      <Show
        when={data()}
        fallback={
          <Show when={!props.loading && result()?.status !== 'error'}>
            <div class="empty-block compact">
              <div class="empty-title">NO SPACE WEATHER DATA</div>
              <div class="empty-note">NOAA SWPC returned no products right now.</div>
            </div>
          </Show>
        }
      >
        <div class="env-stats" aria-label="Space weather summary">
          <div class="env-stat">
            <span class="env-stat-key">KP INDEX · 3H</span>
            <span class="env-stat-val" classList={{ 'tone-red': storm(), 'tone-amber': !storm() && latestKp() !== null && latestKp()!.kp >= 4 }}>
              {latestKp() ? latestKp()!.kp.toFixed(2) : '—'}
            </span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">DST · NT</span>
            <span class="env-stat-val">
              {data()?.dst ? formatNumber(data()!.dst!.value, 0) : '—'}
            </span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">SOLAR WIND · KM/S</span>
            <span class="env-stat-val">
              {data()?.solar_wind.speed_km_s !== null && data()?.solar_wind.speed_km_s !== undefined
                ? formatNumber(data()!.solar_wind.speed_km_s!, 0)
                : '—'}
            </span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">MAG FIELD BT / BZ · NT</span>
            <span class="env-stat-val small">
              {data()?.solar_wind.bt_nt !== null && data()?.solar_wind.bt_nt !== undefined
                ? formatNumber(data()!.solar_wind.bt_nt!, 1)
                : '—'}{' '}
              /{' '}
              {data()?.solar_wind.bz_gsm_nt !== null && data()?.solar_wind.bz_gsm_nt !== undefined
                ? formatNumber(data()!.solar_wind.bz_gsm_nt!, 1)
                : '—'}
            </span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">F10.7 FLUX · SFU</span>
            <span class="env-stat-val">
              {data()?.flux ? formatNumber(data()!.flux!.sfu, 1) : '—'}
            </span>
          </div>
          <div class="env-stat wide">
            <span class="env-stat-key">GEOMAGNETIC SCALE</span>
            <span class="env-stat-val small" classList={{ 'tone-red': storm() }}>
              {kpScaleLabel(latestKp()?.kp ?? null)}
            </span>
          </div>
        </div>

        <Show when={kpBars().length > 0}>
          <div
            class="kp-bars"
            role="img"
            aria-label={`Planetary K index, ${kpBars().length} three-hour samples, latest ${latestKp()?.kp.toFixed(2)}`}
          >
            <For each={kpBars()}>
              {(sample) => (
                <span
                  class="kp-bar-wrap"
                  title={`${fmtUtcCompact(sample.at)} · Kp ${sample.kp.toFixed(2)}`}
                >
                  <span
                    class="kp-bar"
                    classList={{ storm: sample.kp >= 5 }}
                    style={{ height: `${Math.max(4, Math.min(100, (sample.kp / 9) * 100))}%` }}
                  />
                </span>
              )}
            </For>
          </div>
          <div class="pane-source">
            KP · {kpBars().length} THREE-HOUR SAMPLES · G1 STORM THRESHOLD = KP 5
            {latestKp() ? ` · LATEST ${fmtUtcCompact(latestKp()!.at)}` : ''}
          </div>
        </Show>

        <For each={data()?.warnings ?? []}>
          {(warning) => <div class="inline-warn">SWPC PARTIAL FAILURE · {warning.toUpperCase()}</div>}
        </For>

        <div class="pane-divider" />

        <div class="pane-label-row">
          <span class="section-label">SWPC ALERTS, WATCHES & WARNINGS</span>
          <span class="pane-source">{alerts().length} LOADED</span>
        </div>
        <Show
          when={alerts().length > 0}
          fallback={<div class="empty-inline">NO SWPC ALERTS IN THE FEED</div>}
        >
          <ul class="mini-list">
            <For each={alerts()}>
              {(alert) => (
                <li class="mini-list-row swpc-alert">
                  <span class="cat-badge tone-amber">{alert.product_id}</span>
                  <span class="mini-list-text">
                    <span>{alert.headline}</span>
                    <span class="dim">
                      {' '}
                      ·{' '}
                      {alert.issued_at !== null
                        ? `${fmtRelativeTime(alert.issued_at, props.nowMs)} · ${fmtUtcCompact(alert.issued_at)}`
                        : 'TIME UNKNOWN'}
                    </span>
                    <details class="swpc-detail">
                      <summary>FULL MESSAGE</summary>
                      <pre>{alert.detail}</pre>
                    </details>
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={isHttpUrl(SWPC_ALERTS_PAGE_URL)}>
          <div class="pane-source">
            SOURCE:{' '}
            <a href={SWPC_ALERTS_PAGE_URL} target="_blank" rel="noopener noreferrer">
              NOAA SWPC alerts ↗
            </a>
          </div>
        </Show>
      </Show>
      <div class="intel-footnote">
        SPACE WEATHER PRODUCTS FROM NOAA SWPC AS PUBLISHED · Kp IS A 3-HOUR PLANETARY INDEX · DST
        AND SOLAR WIND ARE HOURLY / MINUTE PRODUCTS · MISSING VALUES STAY “—”
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* COUNTRY WEATHER (Open-Meteo at the country label point)                   */
/* ------------------------------------------------------------------------ */

export interface CountryWeatherProps {
  weather: MarketSourceResult<CountryWeather> | null;
  loading: boolean;
  cc: string;
  nowMs: number;
}

export function CountryWeatherBlock(props: CountryWeatherProps) {
  const result = () => props.weather ?? null;
  const data = () => (result()?.status === 'ok' ? result()!.data : null);
  const weather = () => data()?.weather ?? null;
  const air = () => data()?.air ?? null;
  const view = () => sourceFreshnessView(result(), props.nowMs, props.loading);
  const observed = () => result()?.observed_at ?? null;
  const value = (n: number | null | undefined, digits: number, unit: string) =>
    n === null || n === undefined ? '—' : `${formatNumber(n, digits)}${unit ? ` ${unit}` : ''}`;

  return (
    <section class="country-weather" aria-label="Country weather and air quality">
      <div class="pane-label-row">
        <span class="section-label">LOCAL WEATHER · {props.cc} · OPEN-METEO</span>
        <Badge label={view().label} tone={view().tone} title={view().title} />
      </div>
      <p class="pane-note">
        Current weather and air quality at the {props.cc} country label point (not a national
        average). Fetched directly from Open-Meteo.
      </p>
      <Show when={result()?.status === 'error'}>
        <div class="inline-error">OPEN-METEO FAILED: {result()?.error ?? 'request failed'}</div>
      </Show>
      <Show when={weather() || air()}>
        <div class="env-stats" aria-label="Weather summary">
          <div class="env-stat">
            <span class="env-stat-key">TEMPERATURE</span>
            <span class="env-stat-val">{value(weather()?.temperature_c, 1, '°C')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">FEELS LIKE</span>
            <span class="env-stat-val">{value(weather()?.apparent_c, 1, '°C')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">HUMIDITY</span>
            <span class="env-stat-val">{value(weather()?.humidity_pct, 0, '%')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">WIND</span>
            <span class="env-stat-val small">
              {value(weather()?.wind_speed_kmh, 1, 'km/h')}
              {weather()?.wind_direction_deg !== null && weather()?.wind_direction_deg !== undefined
                ? ` ${compass(weather()!.wind_direction_deg!)} (${formatNumber(weather()!.wind_direction_deg!, 0)}°)`
                : ''}
            </span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">GUSTS</span>
            <span class="env-stat-val">{value(weather()?.wind_gusts_kmh, 1, 'km/h')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">PRECIPITATION</span>
            <span class="env-stat-val">{value(weather()?.precipitation_mm, 1, 'mm')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">CLOUD COVER</span>
            <span class="env-stat-val">{value(weather()?.cloud_cover_pct, 0, '%')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">CONDITION</span>
            <span class="env-stat-val small">{weatherCodeLabel(weather()?.weather_code ?? null)}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">AQI · EUROPEAN</span>
            <span class="env-stat-val">{value(air()?.european_aqi, 0, '')}</span>
          </div>
          <div class="env-stat">
            <span class="env-stat-key">PM2.5 / PM10 · µg/m³</span>
            <span class="env-stat-val small">
              {value(air()?.pm2_5, 1, '')} / {value(air()?.pm10, 1, '')}
            </span>
          </div>
        </div>
        <Show when={weather() === null}>
          <div class="inline-warn">
            WEATHER VALUES UNAVAILABLE{data()?.weather_error ? `: ${data()!.weather_error}` : ''} ·
            AIR QUALITY SHOWN
          </div>
        </Show>
        <Show when={air() === null}>
          <div class="inline-warn">
            AIR QUALITY UNAVAILABLE{data()?.air_error ? `: ${data()!.air_error}` : ''} · WEATHER
            SHOWN
          </div>
        </Show>
        <div class="pane-source">
          OPEN-METEO · POINT {props.cc} LABEL COORDINATES
          {observed() !== null ? ` · OBSERVED ${fmtUtcCompact(observed()!)}` : ''}
        </div>
      </Show>
      <Show when={!props.loading && result() === null}>
        <div class="empty-inline">NO WEATHER LOADED FOR THIS COUNTRY</div>
      </Show>
    </section>
  );
}
