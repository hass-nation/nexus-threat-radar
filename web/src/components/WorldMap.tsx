import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { formatNumber, formatValue } from '../lib/format';
import type { ChokepointTransit } from '../lib/marketLive';
import type { Overview } from '../lib/types';
import {
  baseMapView,
  clampMapView,
  getMapCountries,
  getMapGraticule,
  MAP_HEIGHT,
  MAP_WIDTH,
  projectLonLat,
  shareFill,
  zoomMapView,
  type MapCountry,
  type MapView,
} from '../lib/worldMap';

export interface WorldMapProps {
  overview: Overview | null;
  selectedCountry: string | null;
  onSelectCountry: (cc: string | null) => void;
  chokepoints: ChokepointTransit[];
  localNewsCounts?: ReadonlyMap<string, number>;
  showChokepoints: boolean;
  selectedChokepoint: string | null;
  onSelectChokepoint: (portid: string | null) => void;
}

interface CountryShare {
  cc: string;
  name: string;
  value: number;
  unit: string;
  layer: string;
  direction: string;
}

interface Centroid {
  cc: string;
  name: string;
  lat: number;
  lon: number;
}

interface OutageMarker {
  cc: string;
  name: string;
  lat: number;
  lon: number;
  active: boolean;
  count: number;
}

interface HoverCard {
  title: string;
  lines: string[];
  x: number;
  y: number;
}

interface MapLabel {
  cc: string;
  label: string;
  x: number;
  y: number;
  selected: boolean;
}

/** Large countries labelled at every zoom level to keep the map readable. */
const MAJOR_LABEL_CODES = new Set([
  'US', 'CA', 'BR', 'RU', 'CN', 'IN', 'AU', 'ZA', 'DZ', 'CD', 'GL', 'MX', 'AR', 'KZ', 'SA', 'ID',
]);

const SHORT_COUNTRY_LABELS: Record<string, string> = {
  US: 'United States',
  CD: 'DR Congo',
  CG: 'Congo',
  CF: 'Central African Rep.',
  GB: 'United Kingdom',
  BA: 'Bosnia & Herzegovina',
  TT: 'Trinidad & Tobago',
  PG: 'Papua New Guinea',
  DO: 'Dominican Rep.',
  GQ: 'Equatorial Guinea',
  SS: 'South Sudan',
  TF: 'French Southern Lands',
  AE: 'United Arab Emirates',
  KR: 'South Korea',
  KP: 'North Korea',
};

export function WorldMap(props: WorldMapProps) {
  let host!: HTMLDivElement;
  let svgEl!: SVGSVGElement;
  const countries = getMapCountries();
  const graticule = getMapGraticule();
  const [centroids, setCentroids] = createSignal<Map<string, Centroid>>(new Map());
  const [hover, setHover] = createSignal<HoverCard | null>(null);
  const [view, setView] = createSignal<MapView>(baseMapView());
  const [panning, setPanning] = createSignal(false);
  let drag: {
    clientX: number;
    clientY: number;
    view: MapView;
    scale: number;
    pointerId: number;
    captured: boolean;
  } | null = null;
  let dragMoved = false;
  let suppressClick = false;

  onMount(() => {
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const anchor = screenToView(ev.clientX, ev.clientY);
      const factor = Math.exp(ev.deltaY * 0.0016);
      setView((previous) => zoomMapView(previous, factor, anchor.vx, anchor.vy));
    };
    svgEl.addEventListener('wheel', onWheel, { passive: false });

    // A press that never moves far enough to capture the pointer can end
    // outside the svg. Clear that stale drag at window level so hover and
    // panning do not stay stuck.
    const onGlobalPointerEnd = (ev: PointerEvent) => {
      if (!drag) return;
      if (drag.captured) {
        try {
          svgEl.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore release failures.
        }
      }
      drag = null;
      dragMoved = false;
      setPanning(false);
    };
    window.addEventListener('pointerup', onGlobalPointerEnd);
    window.addEventListener('pointercancel', onGlobalPointerEnd);
    onCleanup(() => {
      svgEl.removeEventListener('wheel', onWheel);
      window.removeEventListener('pointerup', onGlobalPointerEnd);
      window.removeEventListener('pointercancel', onGlobalPointerEnd);
    });

    // Natural Earth label points. Used only to place markers for outage
    // locations that are not in the current geo rows. Optional: a failed
    // fetch leaves markers limited to geo rows that carry coordinates.
    void (async () => {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}data/country_centroids.json`, {
          cache: 'force-cache',
        });
        if (!response.ok) return;
        const raw: unknown = await response.json();
        const list =
          raw && typeof raw === 'object' ? (raw as { countries?: unknown }).countries : null;
        if (!Array.isArray(list)) return;
        const next = new Map<string, Centroid>();
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const row = item as Record<string, unknown>;
          const cc = String(row.cc ?? '').toUpperCase();
          const lat = Number(row.lat);
          const lon = Number(row.lon);
          if (cc.length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          next.set(cc, { cc, name: String(row.name ?? cc), lat, lon });
        }
        setCentroids(next);
      } catch {
        // Coordinates stay limited to geo rows; the map still draws borders.
      }
    })();
  });

  const shares = createMemo(() => {
    const map = new Map<string, CountryShare>();
    for (const g of props.overview?.geo ?? []) {
      const cc = String(g.cc ?? '').toUpperCase();
      if (cc.length !== 2) continue;
      const value = Number.isFinite(Number(g.value)) ? Number(g.value) : 0;
      const previous = map.get(cc);
      if (!previous || value > previous.value) {
        map.set(cc, {
          cc,
          name: g.name || cc,
          value,
          unit: g.unit || '%',
          layer: g.layer || '',
          direction: g.direction || '',
        });
      }
    }
    return map;
  });

  const maxShare = createMemo(() => {
    let max = 0;
    for (const share of shares().values()) if (share.value > max) max = share.value;
    return max;
  });

  const markers = createMemo<OutageMarker[]>(() => {
    const coords = new Map<string, Centroid>();
    for (const [cc, centroid] of centroids()) coords.set(cc, centroid);
    for (const g of props.overview?.geo ?? []) {
      const cc = String(g.cc ?? '').toUpperCase();
      if (cc.length !== 2) continue;
      const lat = Number(g.lat);
      const lon = Number(g.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon) && !coords.has(cc)) {
        coords.set(cc, { cc, name: g.name || cc, lat, lon });
      }
    }
    const grouped = new Map<string, { active: boolean; count: number }>();
    for (const outage of props.overview?.outages ?? []) {
      const active = outage.end_date === null || outage.end_date === undefined || outage.end_date === '';
      for (const raw of outage.locations ?? []) {
        const cc = String(raw ?? '').toUpperCase();
        if (cc.length !== 2) continue;
        const previous = grouped.get(cc);
        grouped.set(cc, {
          active: (previous?.active ?? false) || active,
          count: (previous?.count ?? 0) + 1,
        });
      }
    }
    const out: OutageMarker[] = [];
    for (const [cc, info] of grouped) {
      const centroid = coords.get(cc);
      if (!centroid) continue;
      out.push({
        cc,
        name: centroid.name,
        lat: centroid.lat,
        lon: centroid.lon,
        active: info.active,
        count: info.count,
      });
    }
    return out;
  });

  const flowPaths = createMemo(() => {
    const flows = props.overview?.flows ?? [];
    const out: Array<{ d: string }> = [];
    for (const flow of flows.slice(0, 80)) {
      const oLat = Number(flow.origin_lat);
      const oLon = Number(flow.origin_lon);
      const tLat = Number(flow.target_lat);
      const tLon = Number(flow.target_lon);
      if (![oLat, oLon, tLat, tLon].every(Number.isFinite)) continue;
      // A pair that crosses the antimeridian would draw a false straight arc
      // across the map; skip it instead of guessing a wrapped path.
      if (Math.abs(oLon - tLon) > 180) continue;
      const [x1, y1] = projectLonLat(oLon, oLat);
      const [x2, y2] = projectLonLat(tLon, tLat);
      const midX = (x1 + x2) / 2;
      const lift = Math.min(120, Math.abs(x2 - x1) * 0.18 + Math.abs(y2 - y1) * 0.12 + 10);
      const midY = Math.min(y1, y2) - lift;
      out.push({
        d: `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${midX.toFixed(1)} ${midY.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
      });
    }
    return out;
  });

  const chokepointMarkers = createMemo(() => {
    if (!props.showChokepoints) return [];
    const rows = props.chokepoints.filter(
      (row): row is ChokepointTransit & { lat: number; lon: number } =>
        row.lat !== null && row.lon !== null,
    );
    const max = rows.reduce((value, row) => Math.max(value, row.tanker_transits), 0);
    return rows.map((row) => ({
      ...row,
      // Screen-size radius (px at zoom 1): square-root scale from 3 to 9 px.
      radius: 3 + (max > 0 ? Math.sqrt(Math.max(0, row.tanker_transits) / max) : 0) * 6,
    }));
  });

  const labelSize = () => (9.5 * view().w) / 760;

  // Country name labels: Natural Earth label points where available, polygon
  // centres otherwise. Large countries show at every zoom; all countries show
  // at 2x or deeper. Overlapping labels are skipped, the selected one wins.
  const visibleLabels = createMemo<MapLabel[]>(() => {
    const bounds = view();
    const zoomedIn = bounds.w <= MAP_WIDTH / 2;
    const selected = (props.selectedCountry ?? '').toUpperCase();
    const size = labelSize();
    const pad = size * 2.5;
    const seen = new Set<string>();
    const candidates: MapLabel[] = [];
    const add = (cc: string, name: string, lat: number, lon: number) => {
      const code = cc.toUpperCase();
      if (!/^[A-Z]{2}$/.test(code) || seen.has(code)) return;
      const isSelected = code === selected;
      if (!isSelected && !zoomedIn && !MAJOR_LABEL_CODES.has(code)) return;
      const [x, y] = projectLonLat(lon, lat);
      if (
        x < bounds.x - pad ||
        x > bounds.x + bounds.w + pad ||
        y < bounds.y - pad ||
        y > bounds.y + bounds.h + pad
      ) {
        return;
      }
      seen.add(code);
      const label = (SHORT_COUNTRY_LABELS[code] ?? name).toUpperCase();
      candidates.push({ cc: code, label, x, y, selected: isSelected });
    };
    for (const centroid of centroids().values()) {
      add(centroid.cc, centroid.name, centroid.lat, centroid.lon);
    }
    for (const country of countries) {
      if (country.cc && country.center) {
        add(country.cc, country.name, country.center[1], country.center[0]);
      }
    }
    candidates.sort((a, b) => Number(b.selected) - Number(a.selected));
    const placed: Array<[number, number, number, number]> = [];
    const out: MapLabel[] = [];
    for (const candidate of candidates) {
      const halfWidth = (candidate.label.length * size * 0.62) / 2 + size * 0.35;
      const halfHeight = size * 0.7;
      const rect: [number, number, number, number] = [
        candidate.x - halfWidth,
        candidate.y - halfHeight,
        candidate.x + halfWidth,
        candidate.y + halfHeight,
      ];
      if (!candidate.selected) {
        const overlaps = placed.some(
          (other) =>
            rect[0] < other[2] && rect[2] > other[0] && rect[1] < other[3] && rect[3] > other[1],
        );
        if (overlaps) continue;
      }
      placed.push(rect);
      out.push(candidate);
    }
    return out;
  });

  function screenToView(clientX: number, clientY: number): { vx: number; vy: number } {
    const rect = svgEl.getBoundingClientRect();
    const scale = Math.min(rect.width / MAP_WIDTH, rect.height / MAP_HEIGHT) || 1;
    const offsetX = rect.left + (rect.width - MAP_WIDTH * scale) / 2;
    const offsetY = rect.top + (rect.height - MAP_HEIGHT * scale) / 2;
    const current = view();
    return {
      vx: current.x + (clientX - offsetX) / scale,
      vy: current.y + (clientY - offsetY) / scale,
    };
  }

  function zoomBy(factor: number): void {
    const current = view();
    setView(zoomMapView(current, factor, current.x + current.w / 2, current.y + current.h / 2));
  }

  function resetZoom(): void {
    setView(baseMapView());
  }

  function onPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    const rect = svgEl.getBoundingClientRect();
    const scale = Math.min(rect.width / MAP_WIDTH, rect.height / MAP_HEIGHT) || 1;
    drag = {
      clientX: ev.clientX,
      clientY: ev.clientY,
      view: view(),
      scale,
      pointerId: ev.pointerId,
      captured: false,
    };
    dragMoved = false;
    suppressClick = false;
    // Capture only once a drag actually starts. Capturing on pointerdown would
    // retarget pointerup and the following click to the <svg>, so country and
    // marker clicks would never reach their own handlers.
  }

  function onPointerMove(ev: PointerEvent): void {
    if (!drag) return;
    const dx = ev.clientX - drag.clientX;
    const dy = ev.clientY - drag.clientY;
    if (!dragMoved && Math.hypot(dx, dy) < 4) return;
    if (!dragMoved) {
      dragMoved = true;
      try {
        svgEl.setPointerCapture(drag.pointerId);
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
  }

  function onPointerUp(ev: PointerEvent): void {
    if (!drag) return;
    const wasCaptured = drag.captured;
    drag = null;
    setPanning(false);
    if (wasCaptured) {
      try {
        svgEl.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore release failures.
      }
    }
    if (dragMoved) {
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 0);
    }
  }

  function cardPosition(ev: MouseEvent): { x: number; y: number } {
    const rect = host.getBoundingClientRect();
    const x = Math.min(Math.max(ev.clientX - rect.left, 90), Math.max(90, rect.width - 90));
    const y = Math.max(ev.clientY - rect.top, 64);
    return { x, y };
  }

  function hoverCountry(ev: MouseEvent, country: MapCountry): void {
    if (drag) return;
    const share = country.cc ? shares().get(country.cc) : undefined;
    const lines: string[] = [];
    if (share) {
      lines.push(`${formatValue(share.value, share.unit, 1)} share`);
      const bucket = [share.layer, share.direction].filter(Boolean).join(' · ');
      if (bucket) lines.push(bucket);
    } else {
      lines.push('No live country share');
    }
    const marker = country.cc ? markers().find((item) => item.cc === country.cc) : undefined;
    if (marker) {
      lines.push(`${marker.count} reported outage alert${marker.count === 1 ? '' : 's'}`);
    }
    const news = country.cc ? props.localNewsCounts?.get(country.cc) ?? 0 : 0;
    if (news > 0) {
      lines.push(`${news} local headline${news === 1 ? '' : 's'} in the snapshot · click to show local news`);
    } else if (country.cc) {
      lines.push('No local headlines in the snapshot');
    }
    setHover({ title: share?.name || country.name, lines, ...cardPosition(ev) });
  }

  function hoverMarker(ev: MouseEvent, marker: OutageMarker): void {
    if (drag) return;
    setHover({
      title: marker.name,
      lines: [
        `${marker.count} reported outage alert${marker.count === 1 ? '' : 's'} list this country`,
        marker.active ? 'At least one alert has no end time' : 'All listed alerts show an end time',
      ],
      ...cardPosition(ev),
    });
  }

  function hoverChokepoint(ev: MouseEvent, marker: ChokepointTransit): void {
    if (drag) return;
    setHover({
      title: marker.portname,
      lines: [
        `${formatNumber(marker.tanker_transits, 0)} tanker transits (daily)`,
        `${formatNumber(marker.total_transits, 0)} total transits${
          marker.cargo_transits !== null
            ? ` · ${formatNumber(marker.cargo_transits, 0)} cargo`
            : ''
        }`,
        `DATE ${marker.date} · IMF PortWatch`,
      ],
      ...cardPosition(ev),
    });
  }

  return (
    <div class="world-map" ref={host}>
      <svg
        ref={svgEl}
        class="world-map-svg"
        classList={{ 'is-panning': panning() }}
        viewBox={`${view().x.toFixed(2)} ${view().y.toFixed(2)} ${view().w.toFixed(2)} ${view().h.toFixed(2)}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Flat world map (Natural Earth 1:50m) with country name labels, countries shaded by live country share, rings at reported outage locations, and optional cyan markers sized by daily tanker transits at chokepoints. Hover a country to see its local headline count. Drag to pan, use the wheel or buttons to zoom, and click a country to open its profile and local news; in the NEWS tab the click keeps the tab open and loads that country's local headlines."
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={() => {
          if (suppressClick) return;
          props.onSelectCountry(null);
          props.onSelectChokepoint(null);
        }}
      >
        <For each={graticule}>
          {(line) => (
            <path class="map-graticule" classList={{ equator: line.equator }} d={line.d} />
          )}
        </For>

        <g>
          <For each={countries}>
            {(country) => {
              const share = () => (country.cc ? shares().get(country.cc) : undefined);
              return (
                <path
                  class="map-country"
                  classList={{
                    'has-data': Boolean(share()),
                    'is-selected': Boolean(country.cc) && country.cc === props.selectedCountry,
                  }}
                  d={country.path}
                  fill={shareFill(share()?.value, maxShare())}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (suppressClick) return;
                    if (country.cc) props.onSelectCountry(country.cc);
                  }}
                  onPointerMove={(ev) => hoverCountry(ev, country)}
                  onPointerLeave={() => setHover(null)}
                />
              );
            }}
          </For>
        </g>

        <Show when={visibleLabels().length > 0}>
          <g class="map-labels" aria-hidden="true">
            <For each={visibleLabels()}>
              {(label) => (
                <text
                  class="map-label"
                  classList={{ 'is-selected': label.selected }}
                  x={label.x.toFixed(1)}
                  y={label.y.toFixed(1)}
                  font-size={((label.selected ? 1.12 : 1) * labelSize()).toFixed(2)}
                  stroke-width={(labelSize() * 0.24).toFixed(2)}
                  text-anchor="middle"
                  dominant-baseline="central"
                >
                  {label.label}
                </text>
              )}
            </For>
          </g>
        </Show>

        <Show when={flowPaths().length > 0}>
          <g>
            <For each={flowPaths()}>{(flow) => <path class="map-flow" d={flow.d} />}</For>
          </g>
        </Show>

        <g>
          <For each={markers()}>
            {(marker) => {
              const [x, y] = projectLonLat(marker.lon, marker.lat);
              // Keep markers the same screen size while the view box zooms.
              const markerScale = view().w / MAP_WIDTH;
              return (
                <g>
                  <circle
                    class="map-marker-ring"
                    classList={{ active: marker.active }}
                    cx={x}
                    cy={y}
                    r={9 * markerScale}
                  />
                  <circle
                    class="map-marker"
                    classList={{ active: marker.active }}
                    cx={x}
                    cy={y}
                    r={4.5 * markerScale}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (suppressClick) return;
                      props.onSelectCountry(marker.cc);
                    }}
                    onPointerMove={(ev) => hoverMarker(ev, marker)}
                    onPointerLeave={() => setHover(null)}
                  />
                </g>
              );
            }}
          </For>
        </g>

        <Show when={chokepointMarkers().length > 0}>
          <g class="map-chokepoints">
            <For each={chokepointMarkers()}>
              {(marker) => {
                const [x, y] = projectLonLat(marker.lon, marker.lat);
                const markerScale = view().w / MAP_WIDTH;
                return (
                  <circle
                    class="map-chokepoint"
                    classList={{
                      selected: props.selectedChokepoint === marker.portid,
                      zero: marker.tanker_transits <= 0,
                    }}
                    cx={x}
                    cy={y}
                    r={marker.radius * markerScale}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (suppressClick) return;
                      props.onSelectChokepoint(marker.portid);
                    }}
                    onPointerMove={(ev) => hoverChokepoint(ev, marker)}
                    onPointerLeave={() => setHover(null)}
                  />
                );
              }}
            </For>
          </g>
        </Show>
      </svg>

      <div class="map-zoom-controls" role="group" aria-label="Map zoom">
        <button type="button" onClick={() => zoomBy(1 / 1.5)} title="Zoom in" aria-label="Zoom in">
          +
        </button>
        <span class="map-zoom-level">{(MAP_WIDTH / view().w).toFixed(1)}×</span>
        <button type="button" onClick={() => zoomBy(1.5)} title="Zoom out" aria-label="Zoom out">
          −
        </button>
        <button type="button" onClick={resetZoom} title="Reset map zoom" aria-label="Reset map zoom">
          RESET
        </button>
      </div>

      <Show when={hover()}>
        {(card) => (
          <div class="map-tooltip" style={{ left: `${card().x}px`, top: `${card().y}px` }}>
            <div class="map-tooltip-title">{card().title}</div>
            <For each={card().lines}>{(line) => <div class="map-tooltip-line">{line}</div>}</For>
          </div>
        )}
      </Show>
    </div>
  );
}
