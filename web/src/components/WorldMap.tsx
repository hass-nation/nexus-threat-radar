import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { clusterMapPoints, pinchMapView, screenToMap, viewportTransform } from '../lib/mapInteraction';
import { formatNumber, formatValue, fmtUtcCompact } from '../lib/format';
import type { DisasterAlert, NaturalEvent } from '../lib/environment';
import { MAX_VESSELS } from '../lib/marketLive';
import type { ChokepointTransit, EarthquakeEvent, VesselPosition } from '../lib/marketLive';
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
  type MapProjection,
  type MapView,
} from '../lib/worldMap';

export interface WorldMapProps {
  overview: Overview | null;
  /** Projection drawn in the shared map box; defaults to the flat atlas. */
  projection?: MapProjection;
  selectedCountry: string | null;
  onSelectCountry: (cc: string | null) => void;
  chokepoints: ChokepointTransit[];
  quakes?: EarthquakeEvent[];
  localNewsCounts?: ReadonlyMap<string, number>;
  showChokepoints: boolean;
  quakesLayer?: boolean;
  selectedChokepoint: string | null;
  onSelectChokepoint: (portid: string | null) => void;
  onSelectQuake?: (id: string) => void;
  /** Live AIS vessel positions (all classes, Digitraffic, Finnish waterways) for the VESSELS layer. */
  vessels?: VesselPosition[];
  showVessels?: boolean;
  selectedVessel?: string | null;
  onSelectVessel?: (mmsi: string | null) => void;
  /** GDACS disaster alerts and NASA EONET natural events for the HAZARDS layer. */
  hazards?: DisasterAlert[];
  naturalEvents?: NaturalEvent[];
  showHazards?: boolean;
  /** Restored share link map box; ignored when absent. */
  initialView?: MapView | null;
  /** Called (debounced) when the map box changes so the URL can follow. */
  onViewChange?: (view: MapView) => void;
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

interface QuakeMarker {
  id: string;
  magnitude: number;
  place: string;
  time: number;
  lat: number;
  lon: number;
  depth_km: number | null;
  tsunami: boolean;
  url: string | null;
  radius: number;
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

const MAX_HAZARD_MARKERS = 150;
const MAX_NATURAL_MARKERS = 150;

/** Large countries labelled at every zoom level to keep the map readable. */
const MAJOR_LABEL_CODES = new Set([
  'US', 'CA', 'BR', 'RU', 'CN', 'IN', 'AU', 'ZA', 'DZ', 'CD', 'GL', 'MX', 'AR', 'KZ', 'SA', 'ID',
]);

const SHORT_COUNTRY_LABELS: Record<string, string> = {
  US: 'United States',
  CN: 'China',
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

/** Maximum earthquake markers drawn on the map (newest first). */
const MAX_QUAKE_MARKERS = 80;

export function WorldMap(props: WorldMapProps) {
  let host!: HTMLDivElement;
  let svgEl!: SVGSVGElement;
  const projection = () => props.projection ?? 'atlas';
  const countries = createMemo(() => getMapCountries(projection()));
  const graticule = createMemo(() => getMapGraticule(projection()));
  const [centroids, setCentroids] = createSignal<Map<string, Centroid>>(new Map());
  const [hover, setHover] = createSignal<HoverCard | null>(null);
  const [view, setView] = createSignal<MapView>(
    props.initialView ? clampMapView(props.initialView) : baseMapView(),
  );
  const [panning, setPanning] = createSignal(false);
  let reportTimer: ReturnType<typeof setTimeout> | undefined;
  const [viewport, setViewport] = createSignal({ left: 0, top: 0, width: MAP_WIDTH, height: MAP_HEIGHT });
  const pixelsToMap = () => 1 / viewportTransform(view(), viewport()).scale;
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
  /* Active touch / pen pointers for pinch-zoom. */
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: {
    dist: number;
    cx: number;
    cy: number;
    view: MapView;
    rect: { left: number; top: number; width: number; height: number };
  } | null = null;

  function svgScale(): number {
    const rect = svgEl.getBoundingClientRect();
    return viewportTransform(view(), rect).scale;
  }

  function svgToHost(x: number, y: number): { x: number; y: number } {
    try {
      const matrix = svgEl.getScreenCTM();
      if (matrix) {
        const point = svgEl.createSVGPoint();
        point.x = x;
        point.y = y;
        const screen = point.matrixTransform(matrix);
        const rect = host.getBoundingClientRect();
        return {
          x: Math.min(Math.max(screen.x - rect.left, 90), Math.max(90, rect.width - 90)),
          y: Math.max(screen.y - rect.top, 64),
        };
      }
    } catch {
      // Fall through to the host centre.
    }
    const rect = host.getBoundingClientRect();
    return { x: rect.width / 2, y: rect.height / 2 };
  }

  onMount(() => {
    const updateViewport = () => {
      const { left, top, width, height } = svgEl.getBoundingClientRect();
      if (width > 0 && height > 0) setViewport({ left, top, width, height });
    };
    updateViewport();
    const observer = new ResizeObserver(updateViewport);
    observer.observe(svgEl);
    onCleanup(() => observer.disconnect());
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
      pointers.delete(ev.pointerId);
      if (pointers.size < 2) pinch = null;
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
      if (reportTimer !== undefined) clearTimeout(reportTimer);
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

  // Report the map box to the shell (debounced) so the URL stays shareable.
  createEffect(
    on(
      view,
      (current) => {
        if (!props.onViewChange) return;
        if (reportTimer !== undefined) clearTimeout(reportTimer);
        reportTimer = setTimeout(() => {
          reportTimer = undefined;
          props.onViewChange?.({ ...current });
        }, 220);
      },
      { defer: true },
    ),
  );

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
      const [x1, y1] = projectLonLat(oLon, oLat, projection());
      const [x2, y2] = projectLonLat(tLon, tLat, projection());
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

  const quakeMarkers = createMemo<QuakeMarker[]>(() => {
    if (props.quakesLayer === false) return [];
    const rows = [...(props.quakes ?? [])]
      .filter(
        (row) =>
          Number.isFinite(row.lat) &&
          Number.isFinite(row.lon) &&
          Number.isFinite(row.magnitude) &&
          row.lat >= -90 &&
          row.lat <= 90 &&
          row.lon >= -180 &&
          row.lon <= 180,
      )
      .sort((a, b) => b.time - a.time)
      .slice(0, MAX_QUAKE_MARKERS);
    return rows.map((row) => ({
      ...row,
      // Magnitude scale: M4.5 ≈ 2.4 px, M7.5 ≈ 8.4 px (plus tremor ring).
      radius: 2.4 + Math.max(0, Math.min(6, (row.magnitude - 4.5) * 2)),
    }));
  });

  const vesselMarkers = createMemo(() => {
    if (props.showVessels === false) return [];
    const rows = (props.vessels ?? []).filter(
      (row) =>
        Number.isFinite(row.lat) &&
        Number.isFinite(row.lon) &&
        row.lat >= -90 &&
        row.lat <= 90 &&
        row.lon >= -180 &&
        row.lon <= 180,
    );
    return rows.slice(0, MAX_VESSELS);
  });

  const projectedVessels = createMemo(() => clusterMapPoints(vesselMarkers(),
    marker => { const [x, y] = projectLonLat(marker.lon, marker.lat, projection()); return { x, y }; },
    marker => marker.mmsi, viewportTransform(view(), viewport()).scale, view().w <= MAP_WIDTH / 8 ? 0.01 : 26, props.selectedVessel));
  const countryOptions = createMemo(() => [...new Map(countries().filter(c => c.cc && c.center)
    .map(c => [c.cc!, c] as const)).values()].sort((a,b) => a.name.localeCompare(b.name)));
  function focusCountry(code: string): void {
    const country = countryOptions().find(c => c.cc === code);
    if (!country?.center) return;
    const [x,y] = projectLonLat(country.center[0], country.center[1], projection());
    const w = Math.min(view().w, MAP_WIDTH / 3);
    setView(clampMapView({x:x-w/2,y:y-w/4,w,h:w/2}));
    setHover(null);
    props.onSelectCountry(code);
  }

  const hazardMarkers = createMemo(() => {
    if (props.showHazards === false) return [];
    return (props.hazards ?? [])
      .filter(
        (row) =>
          Number.isFinite(row.lat) &&
          Number.isFinite(row.lon) &&
          row.lat >= -90 &&
          row.lat <= 90 &&
          row.lon >= -180 &&
          row.lon <= 180,
      )
      .slice(0, MAX_HAZARD_MARKERS);
  });

  const naturalMarkers = createMemo(() => {
    if (props.showHazards === false) return [];
    return (props.naturalEvents ?? [])
      .filter(
        (row) =>
          Number.isFinite(row.lat) &&
          Number.isFinite(row.lon) &&
          row.lat >= -90 &&
          row.lat <= 90 &&
          row.lon >= -180 &&
          row.lon <= 180,
      )
      .slice(0, MAX_NATURAL_MARKERS);
  });

  const labelSize = () => 10 * pixelsToMap();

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
      const [x, y] = projectLonLat(lon, lat, projection());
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
    for (const country of countries()) {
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
    const point = screenToMap(view(), rect, clientX, clientY);
    return { vx: point.x, vy: point.y };
  }

  function zoomBy(factor: number): void {
    const current = view();
    setView(zoomMapView(current, factor, current.x + current.w / 2, current.y + current.h / 2));
  }

  function resetZoom(): void {
    setView(baseMapView());
  }

  function panBy(dxView: number, dyView: number): void {
    const current = view();
    setView(clampMapView({ ...current, x: current.x + dxView, y: current.y + dyView }));
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const current = view();
    const step = current.w * 0.1;
    switch (ev.key) {
      case 'ArrowLeft':
        ev.preventDefault();
        panBy(-step, 0);
        break;
      case 'ArrowRight':
        ev.preventDefault();
        panBy(step, 0);
        break;
      case 'ArrowUp':
        ev.preventDefault();
        panBy(0, -step / 2);
        break;
      case 'ArrowDown':
        ev.preventDefault();
        panBy(0, step / 2);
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
        resetZoom();
        break;
      default:
        break;
    }
  }

  function onPointerDown(ev: PointerEvent): void {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 2) {
      // Two fingers: pinch-zoom around the midpoint; stop any pan drag.
      const pair = [...pointers.values()];
      const rect = svgEl.getBoundingClientRect();
      pinch = {
        dist: Math.max(1, Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y)),
        cx: (pair[0].x + pair[1].x) / 2,
        cy: (pair[0].y + pair[1].y) / 2,
        view: view(),
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      };
      drag = null;
      dragMoved = false;
      setPanning(false);
      setHover(null);
      return;
    }
    if (pointers.size > 2) return;
    drag = {
      clientX: ev.clientX,
      clientY: ev.clientY,
      view: view(),
      scale: svgScale(),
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
    if (pointers.has(ev.pointerId)) {
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    }
    if (pinch && pointers.size >= 2) {
      const pair = [...pointers.values()];
      const dist = Math.max(1, Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y));
      const cx = (pair[0].x + pair[1].x) / 2;
      const cy = (pair[0].y + pair[1].y) / 2;
      const factor = pinch.dist / dist;
      setPanning(true);
      setHover(null);
      setView(clampMapView(pinchMapView(pinch.view, pinch.rect,
        { x: pinch.cx, y: pinch.cy }, { x: cx, y: cy }, factor, MAP_WIDTH / 8, MAP_WIDTH)));
      dragMoved = true;
      return;
    }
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

  function quakeLines(marker: QuakeMarker): string[] {
    const lines = [
      `M${marker.magnitude.toFixed(1)} earthquake · USGS`,
      marker.place,
      `${marker.depth_km !== null ? `DEPTH ${formatNumber(marker.depth_km, 1)} KM · ` : ''}${fmtUtcCompact(marker.time)}`,
    ];
    if (marker.tsunami) lines.push('TSUNAMI FLAG SET BY USGS');
    return lines;
  }

  function hoverQuake(ev: MouseEvent, marker: QuakeMarker): void {
    if (drag) return;
    setHover({ title: `M${marker.magnitude.toFixed(1)} · EARTHQUAKE`, lines: quakeLines(marker), ...cardPosition(ev) });
  }

  function hoverVessel(ev: MouseEvent, marker: VesselPosition): void {
    if (drag) return;
    const lines = [
      `${marker.class_label} · ${marker.type_label} · MMSI ${marker.mmsi}`,
      marker.speed_kn !== null
        ? `${formatNumber(marker.speed_kn, 1)} kn${marker.course_deg !== null ? ` · course ${Math.round(marker.course_deg)}°` : ''}${marker.heading_deg !== null ? ` · heading ${Math.round(marker.heading_deg)}°` : ''}`
        : 'Speed not reported',
    ];
    if (marker.nav_status_label) lines.push(`STATUS ${marker.nav_status_label.toUpperCase()}`);
    if (marker.destination) lines.push(`DEST ${marker.destination}`);
    if (marker.draught_m !== null) lines.push(`DRAUGHT ${formatNumber(marker.draught_m, 1)} M`);
    lines.push('Digitraffic AIS · Finnish waterways (Baltic Sea)');
    setHover({ title: marker.name, lines, ...cardPosition(ev) });
  }

  function hoverHazard(ev: MouseEvent, marker: DisasterAlert): void {
    if (drag) return;
    const lines = [
      `${marker.event_label} · ${marker.alert_level.toUpperCase()} ALERT · GDACS`,
      marker.country ?? 'Country not stated',
      marker.modified_at !== null ? `UPDATED ${fmtUtcCompact(marker.modified_at)}` : 'TIME UNKNOWN',
    ];
    setHover({ title: marker.name, lines, ...cardPosition(ev) });
  }

  function hoverNatural(ev: MouseEvent, marker: NaturalEvent): void {
    if (drag) return;
    const lines = [
      `${marker.category_label} · NASA EONET`,
      marker.observed_at !== null ? `OBSERVED ${fmtUtcCompact(marker.observed_at)}` : 'TIME UNKNOWN',
    ];
    if (marker.magnitude !== null) {
      lines.push(
        `MAGNITUDE ${formatNumber(marker.magnitude, 1)}${marker.magnitude_unit ? ` ${marker.magnitude_unit}` : ''}`,
      );
    }
    if (marker.source_name) lines.push(`SOURCE ${marker.source_name}`);
    setHover({ title: marker.title, lines, ...cardPosition(ev) });
  }

  function focusQuake(marker: QuakeMarker): void {
    const [x, y] = projectLonLat(marker.lon, marker.lat, projection());
    setHover({
      title: `M${marker.magnitude.toFixed(1)} · EARTHQUAKE`,
      lines: quakeLines(marker),
      ...svgToHost(x, y),
    });
  }

  return (
    <div class="world-map" ref={host}>
      <svg
        ref={svgEl}
        class="world-map-svg"
        classList={{ 'is-panning': panning(), 'projection-tilt': projection() === 'tilt' }}
        viewBox={`${view().x.toFixed(2)} ${view().y.toFixed(2)} ${view().w.toFixed(2)} ${view().h.toFixed(2)}`}
        preserveAspectRatio="xMidYMid meet"
        role="application"
        tabindex="0"
        aria-label={`${projection() === 'tilt' ? 'Tilted perspective world map' : 'Flat world map'} (Natural Earth 1:50m) with country name labels, countries shaded by live country share, rings at reported outage locations, cyan markers sized by daily tanker transits at chokepoints, amber markers sized by USGS earthquake magnitude, class-coloured glyphs for live AIS vessels, diamonds for GDACS disaster alerts and dots for NASA EONET natural events. Hover a country to see its local headline count. Drag to pan, pinch or use the wheel or + and - keys to zoom, arrow keys pan, and click a country to open its profile and local news; in NEWS and MARKETS the click keeps the tab open and loads local headlines or country economic context.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onClick={() => {
          if (suppressClick) return;
          props.onSelectCountry(null);
          props.onSelectChokepoint(null);
        }}
      >
        <For each={graticule()}>
          {(line) => (
            <path class="map-graticule" classList={{ equator: line.equator }} d={line.d} />
          )}
        </For>

        <g>
          <For each={countries()}>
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
              const [x, y] = projectLonLat(marker.lon, marker.lat, projection());
              // Keep markers the same screen size while the view box zooms.
              const markerScale = pixelsToMap();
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
                const [x, y] = projectLonLat(marker.lon, marker.lat, projection());
                const markerScale = pixelsToMap();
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

        <Show when={quakeMarkers().length > 0}>
          <g class="map-quakes" aria-label="USGS earthquakes">
            <For each={quakeMarkers()}>
              {(marker) => {
                const [x, y] = projectLonLat(marker.lon, marker.lat, projection());
                const markerScale = pixelsToMap();
                const open = () => {
                  focusQuake(marker);
                  props.onSelectQuake?.(marker.id);
                };
                return (
                  <g>
                    <circle
                      class="map-quake-ring"
                      classList={{ tsunami: marker.tsunami }}
                      cx={x}
                      cy={y}
                      r={(marker.radius + 2.2) * markerScale}
                    />
                    <circle
                      class="map-quake"
                      classList={{ tsunami: marker.tsunami }}
                      cx={x}
                      cy={y}
                      r={marker.radius * markerScale}
                      tabindex="0"
                      role="button"
                      aria-label={`Magnitude ${marker.magnitude.toFixed(1)} earthquake, ${marker.place}, ${fmtUtcCompact(marker.time)} UTC`}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (suppressClick) return;
                        open();
                      }}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                          ev.preventDefault();
                          ev.stopPropagation();
                          open();
                        }
                      }}
                      onFocus={() => focusQuake(marker)}
                      onBlur={() => setHover(null)}
                      onPointerMove={(ev) => hoverQuake(ev, marker)}
                      onPointerLeave={() => setHover(null)}
                    />
                  </g>
                );
              }}
            </For>
          </g>
        </Show>

        <Show when={naturalMarkers().length > 0}>
          <g class="map-natural-events" aria-label="NASA EONET natural events">
            <For each={naturalMarkers()}>
              {(marker) => {
                const [x, y] = projectLonLat(marker.lon, marker.lat, projection());
                const markerScale = pixelsToMap();
                return (
                  <g>
                    <circle
                      class="map-natural-hit"
                      cx={x}
                      cy={y}
                      r={6 * markerScale}
                      onPointerMove={(ev) => hoverNatural(ev, marker)}
                      onPointerLeave={() => setHover(null)}
                    />
                    <circle
                      class="map-natural"
                      cx={x}
                      cy={y}
                      r={2.6 * markerScale}
                      pointer-events="none"
                    />
                  </g>
                );
              }}
            </For>
          </g>
        </Show>

        <Show when={hazardMarkers().length > 0}>
          <g class="map-disasters" aria-label="GDACS disaster alerts">
            <For each={hazardMarkers()}>
              {(marker) => {
                const [x, y] = projectLonLat(marker.lon, marker.lat, projection());
                const markerScale = pixelsToMap();
                const half = 3.1 * markerScale;
                return (
                  <g>
                    <circle
                      class="map-disaster-hit"
                      cx={x}
                      cy={y}
                      r={7 * markerScale}
                      onPointerMove={(ev) => hoverHazard(ev, marker)}
                      onPointerLeave={() => setHover(null)}
                    />
                    <rect
                      class={`map-disaster alert-${marker.alert_level}`}
                      x={x - half}
                      y={y - half}
                      width={half * 2}
                      height={half * 2}
                      transform={`rotate(45 ${x.toFixed(1)} ${y.toFixed(1)})`}
                      pointer-events="none"
                    />
                  </g>
                );
              }}
            </For>
          </g>
        </Show>

        <Show when={vesselMarkers().length > 0}>
          <g class="map-vessels" aria-label="Live AIS vessels">
            <For each={projectedVessels()}>
              {(cluster) => {
                const { x, y, members } = cluster;
                const marker = members[0];
                const markerScale = pixelsToMap();
                const heading = marker.heading_deg ?? marker.course_deg ?? 0;
                const count = members.length;
                const showCluster = (ev: MouseEvent) => setHover({ title: `${count} AIS vessels in map grid cell`, lines: ['Visual aggregate · not a vessel position', 'Click to zoom into this cell', 'Digitraffic · Finnish waterways'], ...cardPosition(ev) });
                const zoomCluster = () => setView(zoomMapView(view(), 0.5, x, y));
                return (
                  <Show when={count === 1} fallback={<g class="map-vessel-cluster" role="button" tabindex="0" aria-label={`${count} AIS vessels grouped in this map cell`} onClick={ev => { ev.stopPropagation(); if (!suppressClick) zoomCluster(); }} onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); zoomCluster(); } }} onPointerMove={showCluster} onPointerLeave={() => setHover(null)}>
                    <circle cx={x} cy={y} r={(count > 99 ? 16 : 13) * markerScale} />
                    <text x={x} y={y} font-size={(11 * markerScale).toFixed(2)} text-anchor="middle" dominant-baseline="central">{count}</text>
                  </g>}>
                  <g>
                    <circle
                      class="map-vessel-hit"
                      cx={x}
                      cy={y}
                      r={6.5 * markerScale}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (suppressClick) return;
                        props.onSelectVessel?.(marker.mmsi);
                      }}
                      onPointerMove={(ev) => hoverVessel(ev, marker)}
                      onPointerLeave={() => setHover(null)}
                    />
                    <path
                      class={`map-vessel cat-${marker.vessel_class}`}
                      classList={{ selected: props.selectedVessel === marker.mmsi }}
                      d="M0 -1.12 L0.42 -0.34 L0.4 0.76 L0 1.05 L-0.4 0.76 L-0.42 -0.34 Z"
                      transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${heading.toFixed(0)}) scale(${(markerScale * 5.6).toFixed(2)})`}
                      pointer-events="none"
                    />
                  </g>
                  </Show>
                );
              }}
            </For>
          </g>
        </Show>
      </svg>

      <div class="map-focus-controls">
        <select aria-label="Focus map on country" value={props.selectedCountry ?? ''} onChange={ev => focusCountry(ev.currentTarget.value)}>
          <option value="" disabled>FIND COUNTRY…</option>
          <For each={countryOptions()}>{country => <option value={country.cc!}>{country.name}</option>}</For>
        </select>
        <button type="button" disabled={!props.selectedCountry} onClick={() => { const code = props.selectedCountry; if (code) focusCountry(code); }} title="Centre the selected country">FOCUS</button>
      </div>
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
          <div class="map-tooltip" role="status" style={{ left: `${card().x}px`, top: `${card().y}px` }}>
            <div class="map-tooltip-title">{card().title}</div>
            <For each={card().lines}>{(line) => <div class="map-tooltip-line">{line}</div>}</For>
          </div>
        )}
      </Show>
    </div>
  );
}
