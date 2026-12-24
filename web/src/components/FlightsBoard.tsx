import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { fmtUtcCompact, formatNumber } from '../lib/format';
import {
  FLIGHT_BAND_COLORS,
  FLIGHT_BAND_LABELS,
  FLIGHT_SOURCE_NOTE,
  altitudeBand,
  countFlights,
  flightFreshness,
  formatFlightAltitude,
  formatFlightSpeed,
  formatFlightTrack,
  formatFlightVerticalRate,
  searchFlights,
  visibleFlights,
  type FlightAircraft,
  type FlightFilter,
  type FlightSnapshot,
} from '../lib/flights';
import { getFlightMapGeometry, pickNearestFlight, projectFlightLonLat } from '../lib/flightMap';
import type { MarketSourceResult } from '../lib/marketLive';
import { baseMapView, clampMapView, MAP_HEIGHT, MAP_WIDTH, zoomMapView, type MapView } from '../lib/worldMap';

export interface FlightsBoardProps {
  result: MarketSourceResult<FlightSnapshot> | null;
  loading: boolean;
  nowMs: number;
  onRetry: () => void;
}

interface Hit {
  hex: string;
  x: number;
  y: number;
}

interface HoverCard {
  aircraft: FlightAircraft;
  x: number;
  y: number;
}

/** Base-map stroke widths in CSS pixels: they stay hairlines at every zoom. */
const BORDER_PX = 0.75;
const GRATICULE_PX = 0.6;

function drawPlane(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  angleRad: number,
  color: string,
  onGround: boolean,
  dpr: number,
): void {
  g.save();
  g.translate(x * dpr, y * dpr);
  g.scale(dpr * size, dpr * size);
  g.fillStyle = color;
  if (onGround) {
    g.fillRect(-0.45, -0.45, 0.9, 0.9);
    g.restore();
    return;
  }
  g.rotate(angleRad);
  g.beginPath();
  g.moveTo(0, -1.05);
  g.lineTo(0.16, -0.36);
  g.lineTo(0.95, 0.14);
  g.lineTo(0.95, 0.34);
  g.lineTo(0.2, 0.14);
  g.lineTo(0.16, 0.62);
  g.lineTo(0.4, 0.88);
  g.lineTo(0.4, 1.02);
  g.lineTo(0, 0.86);
  g.lineTo(-0.4, 1.02);
  g.lineTo(-0.4, 0.88);
  g.lineTo(-0.16, 0.62);
  g.lineTo(-0.2, 0.14);
  g.lineTo(-0.95, 0.34);
  g.lineTo(-0.95, 0.14);
  g.lineTo(-0.16, -0.36);
  g.closePath();
  g.fill();
  g.restore();
}

/**
 * FLIGHTS board: a canvas map with the Mollweide projection (elliptical world,
 * distinct from the flat and tilted atlas maps). It draws every aircraft in
 * the OpenSky Network snapshot as a heading-aligned glyph coloured by altitude
 * band, with pan/zoom, hover and click details.
 */
export function FlightsBoard(props: FlightsBoardProps) {
  let host!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null = null;
  // The base map is re-rendered from vectors for each view (so zooming stays
  // sharp) and cached per view/size, so aircraft-only redraws reuse it.
  let baseCache: HTMLCanvasElement | null = null;
  let baseKey = '';
  let basePaths: { land: Path2D; graticule: Path2D; equator: Path2D } | null = null;
  let hits: Hit[] = [];
  let rafId = 0;
  const [view, setView] = createSignal<MapView>(baseMapView());
  const [filter, setFilter] = createSignal<FlightFilter>('all');
  const [query, setQuery] = createSignal('');
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [selectedHex, setSelectedHex] = createSignal<string | null>(null);
  const [hover, setHover] = createSignal<HoverCard | null>(null);
  const [panning, setPanning] = createSignal(false);

  const pointers = new Map<number, { x: number; y: number }>();
  let drag: {
    clientX: number;
    clientY: number;
    view: MapView;
    scale: number;
    pointerId: number;
    captured: boolean;
    moved: boolean;
  } | null = null;
  let pinch: { dist: number; cx: number; cy: number; view: MapView; scale: number } | null = null;
  let suppressClick = false;

  const snapshot = createMemo(() => {
    const result = props.result;
    return result?.status === 'ok' && result.data ? result.data : null;
  });
  const aircraft = createMemo<FlightAircraft[]>(() => snapshot()?.aircraft ?? []);
  const counts = createMemo(() => countFlights(aircraft()));
  const visible = createMemo(() => visibleFlights(aircraft(), filter(), query()));
  const matches = createMemo(() => searchFlights(aircraft(), query(), 6));
  const freshness = createMemo(() => (snapshot() ? flightFreshness(snapshot()!, props.nowMs) : null));
  const selected = createMemo(() => {
    const hex = selectedHex();
    return hex ? aircraft().find((item) => item.hex === hex) ?? null : null;
  });

  const statusLabel = () => {
    if (props.result?.status === 'missing') return 'OPENSKY SNAPSHOT · NOT PUBLISHED';
    if (props.result?.status === 'error') return 'OPENSKY SNAPSHOT · UNAVAILABLE';
    const fresh = freshness();
    if (!fresh) return props.loading ? 'OPENSKY SNAPSHOT · LOADING' : 'OPENSKY SNAPSHOT · NO DATA';
    return `OPENSKY SNAPSHOT · ${fresh.label}`;
  };
  const statusTone = () => {
    if (props.result?.status === 'error') return 'red';
    if (props.result?.status === 'missing') return 'amber';
    const fresh = freshness();
    if (!fresh) return 'amber';
    return fresh.state === 'live' ? 'green' : fresh.state === 'stale' ? 'amber' : 'dim';
  };

  const emptyState = createMemo<{ title: string; note: string; retry: boolean } | null>(() => {
    const result = props.result;
    if (!result) {
      return props.loading
        ? { title: 'LOADING OPENSKY SNAPSHOT', note: 'Fetching the latest global aircraft state vector file.', retry: false }
        : { title: 'NO FLIGHT SNAPSHOT YET', note: 'Press RETRY to fetch the OpenSky snapshot.', retry: true };
    }
    if (result.status === 'missing') {
      return {
        title: 'FLIGHT SNAPSHOT NOT PUBLISHED YET',
        note: 'The flight-data branch is created by the first scheduled OpenSky snapshot run (every 20 minutes).',
        retry: true,
      };
    }
    if (result.status === 'error') {
      return {
        title: 'FLIGHT SNAPSHOT UNAVAILABLE',
        note: result.error ?? `${result.source_name} request failed`,
        retry: true,
      };
    }
    if ((result.data?.aircraft.length ?? 0) === 0) {
      return {
        title: 'NO AIRCRAFT IN SNAPSHOT',
        note: 'The latest OpenSky snapshot has no valid aircraft rows.',
        retry: true,
      };
    }
    return null;
  });

  function paths(): { land: Path2D; graticule: Path2D; equator: Path2D } {
    if (basePaths) return basePaths;
    const geometry = getFlightMapGeometry();
    const land = new Path2D();
    for (const d of geometry.land) land.addPath(new Path2D(d));
    const graticule = new Path2D();
    const equator = new Path2D();
    for (const line of geometry.graticule) (line.equator ? equator : graticule).addPath(new Path2D(line.d));
    basePaths = { land, graticule, equator };
    return basePaths;
  }

  /** Base map for the current view, drawn as vectors at device resolution. */
  function renderBase(width: number, height: number, dpr: number, v: MapView, scale: number, ox: number, oy: number): HTMLCanvasElement {
    const key = `${width}x${height}@${dpr}:${v.x},${v.y},${v.w},${v.h}`;
    if (baseCache && baseKey === key) return baseCache;
    const cache = baseCache ?? document.createElement('canvas');
    if (cache.width !== width || cache.height !== height) {
      cache.width = width;
      cache.height = height;
    } else {
      cache.getContext('2d')?.clearRect(0, 0, width, height);
    }
    const g = cache.getContext('2d');
    if (g) {
      const k = scale * dpr;
      g.setTransform(k, 0, 0, k, (ox - v.x * scale) * dpr, (oy - v.y * scale) * dpr);
      g.lineJoin = 'round';
      const p = paths();
      g.lineWidth = GRATICULE_PX / scale;
      g.strokeStyle = 'rgba(56, 189, 248, 0.08)';
      g.stroke(p.graticule);
      g.strokeStyle = 'rgba(56, 189, 248, 0.22)';
      g.stroke(p.equator);
      g.fillStyle = '#0d1b2e';
      g.fill(p.land);
      g.lineWidth = BORDER_PX / scale;
      g.strokeStyle = 'rgba(125, 170, 214, 0.55)';
      g.stroke(p.land);
      g.setTransform(1, 0, 0, 1, 0, 0);
    }
    baseCache = cache;
    baseKey = key;
    return cache;
  }

  function draw(): void {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    if (!ctx) ctx = canvas.getContext('2d');
    if (!ctx) return;
    const g = ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);

    const background = g.createLinearGradient(0, 0, 0, height);
    background.addColorStop(0, '#061022');
    background.addColorStop(0.6, '#030912');
    background.addColorStop(1, '#010308');
    g.fillStyle = background;
    g.fillRect(0, 0, width, height);

    const v = view();
    const scale = Math.min(rect.width / v.w, rect.height / v.h) || 1;
    const ox = (rect.width - v.w * scale) / 2;
    const oy = (rect.height - v.h * scale) / 2;

    g.drawImage(renderBase(width, height, dpr, v, scale, ox, oy), 0, 0);

    const glyph = Math.max(2.6, Math.min(6.4, 3.1 * Math.pow(1000 / v.w, 0.32)));
    const nextHits: Hit[] = [];
    const selectedCode = selectedHex();
    const pad = 14;
    for (const item of visible()) {
      const [mx, my] = projectFlightLonLat(item.lon, item.lat);
      const sx = ox + (mx - v.x) * scale;
      const sy = oy + (my - v.y) * scale;
      if (sx < -pad || sx > rect.width + pad || sy < -pad || sy > rect.height + pad) continue;
      nextHits.push({ hex: item.hex, x: sx, y: sy });
      const band = altitudeBand(item.alt_m, item.on_ground);
      const isSelected = item.hex === selectedCode;
      const color = isSelected ? '#ffffff' : FLIGHT_BAND_COLORS[band];
      const size = isSelected ? glyph * 1.5 : glyph;
      drawPlane(g, sx, sy, size, ((item.track_deg ?? 0) * Math.PI) / 180, color, item.on_ground, dpr);
      if (isSelected) {
        g.beginPath();
        g.arc(sx * dpr, sy * dpr, (glyph + 4.5) * dpr, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        g.lineWidth = 1.2 * dpr;
        g.stroke();
        const label = item.callsign || item.hex.toUpperCase();
        g.font = `600 ${Math.round(9 * dpr)}px "IBM Plex Mono", monospace`;
        g.textBaseline = 'bottom';
        g.lineWidth = 3 * dpr;
        g.strokeStyle = 'rgba(2, 6, 12, 0.92)';
        g.strokeText(label, (sx + glyph + 7) * dpr, (sy - 2) * dpr);
        g.fillStyle = '#ffffff';
        g.fillText(label, (sx + glyph + 7) * dpr, (sy - 2) * dpr);
      }
    }
    hits = nextHits;
  }

  function scheduleDraw(): void {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      draw();
    });
  }

  function metrics(): { rect: DOMRect; v: MapView; scale: number; ox: number; oy: number } {
    const rect = canvas.getBoundingClientRect();
    const v = view();
    const scale = Math.min(rect.width / v.w, rect.height / v.h) || 1;
    return {
      rect,
      v,
      scale,
      ox: (rect.width - v.w * scale) / 2,
      oy: (rect.height - v.h * scale) / 2,
    };
  }

  function toView(clientX: number, clientY: number): { vx: number; vy: number } {
    const m = metrics();
    return {
      vx: m.v.x + (clientX - m.rect.left - m.ox) / m.scale,
      vy: m.v.y + (clientY - m.rect.top - m.oy) / m.scale,
    };
  }

  function pickAt(clientX: number, clientY: number): FlightAircraft | null {
    const rect = canvas.getBoundingClientRect();
    const index = pickNearestFlight(hits, clientX - rect.left, clientY - rect.top, 12);
    if (index < 0) return null;
    const hex = hits[index].hex;
    return aircraft().find((item) => item.hex === hex) ?? null;
  }

  function zoomBy(factor: number): void {
    const current = view();
    setView(zoomMapView(current, factor, current.x + current.w / 2, current.y + current.h / 2));
  }

  function resetView(): void {
    setView(baseMapView());
  }

  function focusAircraft(item: FlightAircraft): void {
    const [mx, my] = projectFlightLonLat(item.lon, item.lat);
    const w = 280;
    setView(clampMapView({ x: mx - w / 2, y: my - w / 4, w, h: w / 2 }));
  }

  function selectAircraft(item: FlightAircraft, focus = false): void {
    setSelectedHex(item.hex);
    if (focus) focusAircraft(item);
  }

  function onPointerDown(ev: PointerEvent): void {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    setSearchOpen(false);
    if (pointers.size === 2) {
      const pair = [...pointers.values()];
      pinch = {
        dist: Math.max(1, Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y)),
        cx: (pair[0].x + pair[1].x) / 2,
        cy: (pair[0].y + pair[1].y) / 2,
        view: view(),
        scale: metrics().scale,
      };
      drag = null;
      setPanning(false);
      setHover(null);
      return;
    }
    if (pointers.size > 2) return;
    drag = {
      clientX: ev.clientX,
      clientY: ev.clientY,
      view: view(),
      scale: metrics().scale,
      pointerId: ev.pointerId,
      captured: false,
      moved: false,
    };
    suppressClick = false;
  }

  function onPointerMove(ev: PointerEvent): void {
    if (pointers.has(ev.pointerId)) {
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    }
    if (pinch && pointers.size >= 2) {
      const pair = [...pointers.values()];
      const dist = Math.max(1, Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y));
      const cx = (pair[0].x + pair[1].x) / 2;
      const cy = (pair[0].y + pair[1].y) / 2;
      const current = view();
      const factor = pinch.dist / dist;
      const zoomed = zoomMapView(current, factor, current.x + current.w / 2, current.y + current.h / 2);
      const scale = pinch.scale * (current.w / pinch.view.w || 1);
      const dx = (cx - pinch.cx) / (scale || 1);
      const dy = (cy - pinch.cy) / (scale || 1);
      setPanning(true);
      setHover(null);
      setView(clampMapView({ x: zoomed.x - dx, y: zoomed.y - dy, w: zoomed.w, h: zoomed.h }));
      return;
    }
    if (drag) {
      const dx = ev.clientX - drag.clientX;
      const dy = ev.clientY - drag.clientY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        try {
          canvas.setPointerCapture(drag.pointerId);
          drag.captured = true;
        } catch {
          // Pointer capture is best-effort.
        }
      }
      setPanning(true);
      setHover(null);
      setView(
        clampMapView({
          x: drag.view.x - dx / drag.scale,
          y: drag.view.y - dy / drag.scale,
          w: drag.view.w,
          h: drag.view.h,
        }),
      );
      return;
    }
    const found = pickAt(ev.clientX, ev.clientY);
    if (!found) {
      if (hover()) setHover(null);
      return;
    }
    const rect = host.getBoundingClientRect();
    const x = Math.min(Math.max(ev.clientX - rect.left, 100), Math.max(100, rect.width - 110));
    const y = Math.max(ev.clientY - rect.top, 70);
    const current = hover();
    if (!current || current.aircraft.hex !== found.hex) setHover({ aircraft: found, x, y });
  }

  function onPointerUp(ev: PointerEvent): void {
    pointers.delete(ev.pointerId);
    if (pinch) {
      if (pointers.size < 2) {
        pinch = null;
        setPanning(false);
        suppressClick = true;
        window.setTimeout(() => {
          suppressClick = false;
        }, 60);
      }
      return;
    }
    if (!drag) return;
    const wasCaptured = drag.captured;
    const moved = drag.moved;
    drag = null;
    setPanning(false);
    if (wasCaptured) {
      try {
        canvas.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore release failures.
      }
    }
    if (moved) {
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 0);
    }
  }

  function onClick(ev: MouseEvent): void {
    if (suppressClick) return;
    setSearchOpen(false);
    const found = pickAt(ev.clientX, ev.clientY);
    setSelectedHex(found ? found.hex : null);
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const current = view();
    const step = current.w * 0.1;
    switch (ev.key) {
      case 'ArrowLeft':
        ev.preventDefault();
        setView(clampMapView({ ...current, x: current.x - step }));
        break;
      case 'ArrowRight':
        ev.preventDefault();
        setView(clampMapView({ ...current, x: current.x + step }));
        break;
      case 'ArrowUp':
        ev.preventDefault();
        setView(clampMapView({ ...current, y: current.y - step / 2 }));
        break;
      case 'ArrowDown':
        ev.preventDefault();
        setView(clampMapView({ ...current, y: current.y + step / 2 }));
        break;
      case '+':
      case '=':
        ev.preventDefault();
        zoomBy(1 / 1.4);
        break;
      case '-':
      case '_':
        ev.preventDefault();
        zoomBy(1.4);
        break;
      case '0':
      case 'Home':
        ev.preventDefault();
        resetView();
        break;
      case 'Escape':
        setSelectedHex(null);
        break;
      default:
        break;
    }
  }

  function onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const p = toView(ev.clientX, ev.clientY);
    const factor = Math.exp(ev.deltaY * 0.0016);
    setView((previous) => zoomMapView(previous, factor, p.vx, p.vy));
  }

  onMount(() => {
    canvas.addEventListener('wheel', onWheel, { passive: false });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => scheduleDraw());
      observer.observe(host);
    }
    window.addEventListener('resize', scheduleDraw);
    onCleanup(() => {
      canvas.removeEventListener('wheel', onWheel);
      observer?.disconnect();
      window.removeEventListener('resize', scheduleDraw);
      if (rafId) cancelAnimationFrame(rafId);
    });
    scheduleDraw();
  });

  createEffect(() => {
    visible();
    selectedHex();
    view();
    scheduleDraw();
  });

  return (
    <div class="flights-board" ref={host} classList={{ 'is-panning': panning() }}>
      <canvas
        ref={canvas}
        class="flights-canvas"
        tabindex="0"
        role="application"
        aria-label={`Flight board: Mollweide projection world map with ${formatNumber(counts().all, 0)} aircraft from the OpenSky Network snapshot. Drag to pan, wheel or plus and minus to zoom, arrow keys pan, 0 resets, click an aircraft to see details.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => setHover(null)}
        onClick={onClick}
        onKeyDown={onKeyDown}
      />

      <div class="flights-top">
        <div class="flights-status">
          <span class={`flights-chip tone-${statusTone()}`}>{statusLabel()}</span>
          <span class="flights-counts">
            {formatNumber(counts().all, 0)} AIRCRAFT · {formatNumber(counts().airborne, 0)} AIRBORNE ·{' '}
            {formatNumber(counts().ground, 0)} ON GROUND
          </span>
          <Show when={query().trim().length > 0}>
            <span class="flights-counts">SHOWING {formatNumber(visible().length, 0)}</span>
          </Show>
        </div>
        <div class="flights-search-row">
          <input
            type="search"
            class="flights-search"
            placeholder="SEARCH CALLSIGN / HEX / COUNTRY"
            aria-label="Search aircraft by callsign, ICAO hex or country"
            value={query()}
            onInput={(ev) => {
              setQuery(ev.currentTarget.value);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={(ev) => {
              if (ev.key === 'Escape') {
                setSearchOpen(false);
                ev.currentTarget.blur();
              }
              if (ev.key === 'Enter' && matches().length > 0) {
                selectAircraft(matches()[0], true);
                setSearchOpen(false);
              }
            }}
          />
          <div class="flights-filters" role="group" aria-label="Aircraft filter">
            <For each={['all', 'airborne', 'ground'] as FlightFilter[]}>
              {(value) => (
                <button
                  type="button"
                  class="flights-filter-button"
                  classList={{ active: filter() === value }}
                  aria-pressed={filter() === value}
                  onClick={() => setFilter(value)}
                >
                  {value.toUpperCase()}
                </button>
              )}
            </For>
          </div>
        </div>
        <Show when={searchOpen() && matches().length > 0}>
          <div class="flights-matches" role="listbox" aria-label="Aircraft search matches">
            <For each={matches()}>
              {(item) => (
                <button
                  type="button"
                  class="flights-match"
                  role="option"
                  aria-selected={selectedHex() === item.hex}
                  onClick={() => {
                    selectAircraft(item, true);
                    setSearchOpen(false);
                  }}
                >
                  <span class="flights-match-main">{item.callsign || item.hex.toUpperCase()}</span>
                  <span class="flights-match-sub">
                    {item.country || 'UNKNOWN'} · {item.on_ground ? 'ON GROUND' : formatFlightAltitude(item.alt_m)}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>

      <Show when={selected()}>
        {(item) => (
          <aside class="flights-card" aria-label="Selected aircraft">
            <div class="flights-card-head">
              <div>
                <div class="flights-card-title">{item().callsign || item().hex.toUpperCase()}</div>
                <div class="flights-card-sub">
                  {item().country || 'UNKNOWN COUNTRY'} · ICAO {item().hex.toUpperCase()}
                </div>
              </div>
              <button
                type="button"
                class="flights-card-close"
                aria-label="Clear aircraft selection"
                onClick={() => setSelectedHex(null)}
              >
                ✕
              </button>
            </div>
            <dl class="flights-card-grid">
              <div>
                <dt>STATUS</dt>
                <dd>{item().on_ground ? 'ON GROUND' : 'AIRBORNE'}</dd>
              </div>
              <div>
                <dt>ALTITUDE</dt>
                <dd>{formatFlightAltitude(item().alt_m, item().on_ground)}</dd>
              </div>
              <div>
                <dt>SPEED</dt>
                <dd>{formatFlightSpeed(item().speed_ms)}</dd>
              </div>
              <div>
                <dt>TRACK</dt>
                <dd>{formatFlightTrack(item().track_deg)}</dd>
              </div>
              <div>
                <dt>VERTICAL RATE</dt>
                <dd>{formatFlightVerticalRate(item().vertical_rate_ms)}</dd>
              </div>
              <div>
                <dt>SQUAWK</dt>
                <dd>{item().squawk ?? '—'}</dd>
              </div>
            </dl>
            <div class="flights-card-note">
              OPENSKY NETWORK SNAPSHOT · OBSERVED {fmtUtcCompact(snapshot()?.observed_at ?? 0)} ·{' '}
              <a
                href={snapshot()?.source_url ?? 'https://opensky-network.org/'}
                target="_blank"
                rel="noopener noreferrer"
                title={snapshot()?.notice || FLIGHT_SOURCE_NOTE}
              >
                SOURCE ↗
              </a>
            </div>
          </aside>
        )}
      </Show>

      <div class="flights-legend" title={snapshot()?.notice || FLIGHT_SOURCE_NOTE}>
        <span class="flights-legend-title">AIRCRAFT BY ALTITUDE</span>
        <For each={['ground', 'low', 'mid', 'high'] as const}>
          {(band) => (
            <span class="flights-legend-item">
              <span class="flights-swatch" style={{ background: FLIGHT_BAND_COLORS[band] }} />
              {FLIGHT_BAND_LABELS[band]}
            </span>
          )}
        </For>
        <span class="flights-legend-note">
          MOLLWEIDE MAP · OPENSKY SNAPSHOT EVERY 20 MIN · NOT REAL-TIME · COVERAGE = AIRCRAFT OPENSKY RECEIVERS REPORT
        </span>
      </div>

      <div class="flights-zoom" role="group" aria-label="Flight board zoom">
        <button type="button" onClick={() => zoomBy(1 / 1.5)} title="Zoom in" aria-label="Zoom in">
          +
        </button>
        <span class="flights-zoom-level">{(MAP_WIDTH / view().w).toFixed(1)}×</span>
        <button type="button" onClick={() => zoomBy(1.5)} title="Zoom out" aria-label="Zoom out">
          −
        </button>
        <button type="button" onClick={resetView} title="Reset flight map zoom" aria-label="Reset flight map zoom">
          RESET
        </button>
      </div>
      <Show when={hover()}>
        {(card) => (
          <div
            class="map-tooltip"
            role="status"
            style={{ left: `${card().x}px`, top: `${card().y}px` }}
          >
            <div class="map-tooltip-title">
              {card().aircraft.callsign || card().aircraft.hex.toUpperCase()}
            </div>
            <div class="map-tooltip-line">{card().aircraft.country || 'Unknown country'}</div>
            <div class="map-tooltip-line">
              {card().aircraft.on_ground
                ? 'ON GROUND'
                : `ALT ${formatFlightAltitude(card().aircraft.alt_m)}`}
            </div>
            <div class="map-tooltip-line">
              {`SPD ${formatFlightSpeed(card().aircraft.speed_ms)} · TRK ${formatFlightTrack(card().aircraft.track_deg)}`}
            </div>
          </div>
        )}
      </Show>

      <Show when={emptyState()}>
        {(state) => (
          <div class="flights-message" role="status">
            <div class="flights-message-title">{state().title}</div>
            <div class="flights-message-note">{state().note}</div>
            <Show when={state().retry}>
              <button type="button" class="mini-button" onClick={() => props.onRetry()}>
                RETRY
              </button>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
