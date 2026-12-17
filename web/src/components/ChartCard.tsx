import { createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import {
  computeDeltaPct,
  fmtAge,
  fmtUtcCompact,
  fmtUtcHourMinute,
  formatAxisValue,
  formatDeltaPct,
  formatValue,
} from '../lib/format';
import { LIVE_SERIES_META, SERIES_META, type Anomaly, type SeriesSnapshot, type TimePoint } from '../lib/types';

export interface ChartCardProps {
  index: number;
  seriesKey: string;
  accent: 'green' | 'amber' | 'cyan';
  series?: SeriesSnapshot;
  anomalies: Anomaly[];
  nowMs: number;
  replay: boolean;
}

const W = 320;
const H = 140;
const PLOT = { left: 46, right: 8, top: 8, bottom: 21 };
const PLOT_W = W - PLOT.left - PLOT.right;
const PLOT_H = H - PLOT.top - PLOT.bottom;
const BOTTOM = PLOT.top + PLOT_H;

const ACCENT_COLOR: Record<'green' | 'amber' | 'cyan', string> = {
  green: '#7dff9a',
  amber: '#ffb84a',
  cyan: '#5cf2d6',
};

interface ChartGeometry {
  points: TimePoint[];
  positions: Array<{ x: number; y: number }>;
  linePath: string;
  areaPath: string;
  yTicks: Array<{ value: number; y: number }>;
  xTicks: Array<{ x: number; label: string }>;
  yMin: number;
  yMax: number;
}

function buildGeometry(points: TimePoint[]): ChartGeometry | null {
  const valid = points.filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.value));
  if (valid.length === 0) return null;
  let yMin = Math.min(...valid.map((p) => p.value));
  let yMax = Math.max(...valid.map((p) => p.value));
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return null;
  if (yMin === yMax) {
    const pad = Math.max(Math.abs(yMin) * 0.08, 1);
    yMin -= pad;
    yMax += pad;
  } else {
    const pad = (yMax - yMin) * 0.12;
    yMin = yMin - pad;
    yMax = yMax + pad;
  }
  const allNonNegative = valid.every((p) => p.value >= 0);
  if (allNonNegative && yMin < 0) yMin = 0;
  if (yMax <= yMin) yMax = yMin + 1;

  const xMin = valid[0].ts;
  const xMax = valid[valid.length - 1].ts;
  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;
  const xScale = (ts: number) => (xSpan <= 0 ? PLOT.left + PLOT_W / 2 : PLOT.left + ((ts - xMin) / xSpan) * PLOT_W);
  const yScale = (value: number) => PLOT.top + (1 - (value - yMin) / ySpan) * PLOT_H;
  const positions = valid.map((p) => ({ x: xScale(p.ts), y: yScale(p.value) }));

  let linePath = '';
  valid.forEach((_p, index) => {
    const { x, y } = positions[index];
    linePath += `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
    if (index < valid.length - 1) linePath += ' ';
  });
  const first = positions[0];
  const last = positions[positions.length - 1];
  const areaPath =
    valid.length >= 2
      ? `${linePath} L${last.x.toFixed(2)} ${BOTTOM} L${first.x.toFixed(2)} ${BOTTOM} Z`
      : '';

  const yTicks = [0, 1, 2, 3].map((i) => {
    const value = yMin + (ySpan * i) / 3;
    return { value, y: yScale(value) };
  });
  // Ensure tick list is ordered top -> bottom for drawing usefulness.
  yTicks.sort((a, b) => a.y - b.y);

  const labelIndexes = new Set<number>();
  if (valid.length <= 4) {
    valid.forEach((_p, idx) => labelIndexes.add(idx));
  } else {
    labelIndexes.add(0);
    labelIndexes.add(Math.round((valid.length - 1) / 3));
    labelIndexes.add(Math.round(((valid.length - 1) * 2) / 3));
    labelIndexes.add(valid.length - 1);
  }
  const xTicks = [...labelIndexes].map((idx) => ({
    x: positions[idx].x,
    label: fmtUtcHourMinute(valid[idx].ts),
  }));

  return { points: valid, positions, linePath, areaPath, yTicks, xTicks, yMin, yMax };
}

export function ChartCard(props: ChartCardProps) {
  const gradientId = `nexus-chart-grad-${createUniqueId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [hoverIndex, setHoverIndex] = createSignal<number | null>(null);

  const meta = () =>
    SERIES_META[props.seriesKey] ??
    LIVE_SERIES_META[props.seriesKey] ?? { label: props.seriesKey, short: props.seriesKey, accent: props.accent };
  const color = () => ACCENT_COLOR[props.accent] ?? ACCENT_COLOR.green;
  const points = () => props.series?.points ?? [];
  const geometry = createMemo(() => buildGeometry(points()));
  const unit = () => props.series?.unit ?? '';
  const hasData = () => points().length > 0 && geometry() !== null;

  const current = () => {
    const pts = points();
    return pts.length ? pts[pts.length - 1] : null;
  };
  const delta = () => {
    const pts = points();
    if (pts.length < 2) return { text: 'Δ —', direction: 'none' as const };
    return formatDeltaPct(pts[pts.length - 1].value, pts[pts.length - 2].value);
  };
  const deltaTone = () => {
    const pct = (() => {
      const pts = points();
      return pts.length < 2 ? null : computeDeltaPct(pts[pts.length - 1].value, pts[pts.length - 2].value);
    })();
    if (pct === null || !Number.isFinite(pct) || Math.abs(pct) < 0.005) return 'flat';
    // For these series, an increase is the "hotter" direction.
    return pct > 0 ? 'up' : 'down';
  };

  const anomalyMarkers = createMemo(() => {
    const g = geometry();
    if (!g || !g.points.length) return [] as Array<{ x: number; id: string; severity: string }>;
    const xMin = g.points[0].ts;
    const xMax = g.points[g.points.length - 1].ts;
    return props.anomalies
      .filter((a) => a.series_key === props.seriesKey && a.ts >= xMin && a.ts <= xMax)
      .map((a) => {
        const span = xMax - xMin;
        const ratio = span <= 0 ? 0.5 : (a.ts - xMin) / span;
        return {
          x: PLOT.left + ratio * PLOT_W,
          id: a.id,
          severity: a.severity,
        };
      });
  });

  const hoverPoint = createMemo(() => {
    const idx = hoverIndex();
    const g = geometry();
    if (idx === null || !g) return null;
    const position = g.positions[idx];
    const point = g.points[idx];
    if (!position || !point) return null;
    return { ...position, point };
  });

  const toSvgX = (event: PointerEvent & { currentTarget: SVGSVGElement }): number => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return 0;
    return ((event.clientX - rect.left) / rect.width) * W;
  };

  const onPointerMove = (event: PointerEvent & { currentTarget: SVGSVGElement }) => {
    const g = geometry();
    if (!g || g.points.length === 0) return;
    const svgX = toSvgX(event);
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < g.positions.length; i += 1) {
      const dist = Math.abs(g.positions[i].x - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    setHoverIndex(best);
  };

  const tooltipBox = () => {
    const hp = hoverPoint();
    if (!hp) return null;
    const boxW = 142;
    const boxH = 31;
    const left = hp.x + boxW + 12 > W - 4 ? Math.max(4, hp.x - boxW - 8) : hp.x + 8;
    const top = Math.min(H - boxH - 4, Math.max(2, hp.y - boxH - 6));
    return { left, top, boxW, boxH };
  };

  return (
    <section class={`chart-card accent-${props.accent}`} aria-label={`${meta().short} time series`}>
      <header class="chart-head">
        <div class="chart-head-left">
          <span class="chart-index">CH-0{props.index + 1}</span>
          <span class="chart-swatch" aria-hidden="true" />
          <div class="chart-titles">
            <div class="chart-title">{meta().short}</div>
            <div class="chart-sub" title={props.series?.label ?? meta().label}>
              {props.series?.label ?? meta().label}
            </div>
          </div>
        </div>
        <div class="chart-values">
          <div class="chart-now" title={current() ? formatValue(current()!.value, unit(), 4) : undefined}>
            {current() ? formatValue(current()!.value, unit(), 2) : '—'}
          </div>
          <div class={`chart-delta delta-${deltaTone()}`} classList={{ pending: !hasData() }}>
            {hasData() ? delta().text : 'NO FEED'}
          </div>
        </div>
      </header>

      <div class="chart-body">
        <svg
          class="chart-svg"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={
            hasData()
              ? `${meta().short}: ${points().length} points, latest ${current() ? formatValue(current()!.value, unit()) : 'unknown'}.`
              : `${meta().short}: no telemetry received.`
          }
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHoverIndex(null)}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={color()} stop-opacity="0.34" />
              <stop offset="100%" stop-color={color()} stop-opacity="0" />
            </linearGradient>
          </defs>

          {/* Horizontal grid + y-axis labels */}
          <For each={[0, 1, 2, 3]}>
            {(i) => {
              const y = () => PLOT.top + (PLOT_H * i) / 3;
              return (
                <>
                  <line class="chart-grid" x1={PLOT.left} y1={y()} x2={W - PLOT.right} y2={y()} />
                  <line class="chart-tick" x1={PLOT.left - 3} y1={y()} x2={PLOT.left} y2={y()} />
                </>
              );
            }}
          </For>
          <For each={geometry()?.yTicks ?? []}>
            {(tick) => (
              <text class="chart-axis-label" x={PLOT.left - 6} y={tick.y + 2.6} text-anchor="end">
                {formatAxisValue(tick.value, unit())}
              </text>
            )}
          </For>

          {/* Vertical density grid */}
          <For each={[0, 1, 2, 3, 4]}>
            {(i) => {
              const x = () => PLOT.left + (PLOT_W * i) / 4;
              return <line class="chart-grid vertical" x1={x()} y1={PLOT.top} x2={x()} y2={BOTTOM} />;
            }}
          </For>
          <line class="chart-frame" x1={PLOT.left} y1={BOTTOM} x2={W - PLOT.right} y2={BOTTOM} />

          <Show when={hasData() && geometry()}>
            {(g) => (
              <>
                <Show when={g().areaPath}>
                  <path d={g().areaPath} fill={`url(#${gradientId})`} />
                </Show>
                <path class="chart-line" d={g().linePath} stroke={color()} />
                <Show when={g().points.length === 1}>
                  <circle cx={g().positions[0].x} cy={g().positions[0].y} r="3" fill={color()} />
                </Show>
                <circle
                  class="chart-last-dot"
                  cx={g().positions[g().positions.length - 1].x}
                  cy={g().positions[g().positions.length - 1].y}
                  r="2.4"
                  fill={color()}
                />
              </>
            )}
          </Show>

          {/* Source anomaly markers */}
          <For each={anomalyMarkers()}>
            {(marker) => (
              <g class={`chart-anomaly sev-${marker.severity}`}>
                <line x1={marker.x} y1={PLOT.top} x2={marker.x} y2={BOTTOM} stroke-dasharray="2 3" />
                <path d={`M${marker.x - 3.2} ${BOTTOM + 3} L${marker.x + 3.2} ${BOTTOM + 3} L${marker.x} ${BOTTOM + 9} Z`} />
              </g>
            )}
          </For>

          {/* X-axis time labels */}
          <For each={geometry()?.xTicks ?? []}>
            {(tick, idx) => {
              const ticks = geometry()?.xTicks ?? [];
              const anchor = () => (idx() === 0 ? 'start' : idx() === ticks.length - 1 ? 'end' : 'middle');
              return (
                <text class="chart-axis-label" x={tick.x} y={H - 5} text-anchor={anchor()}>
                  {tick.label}
                </text>
              );
            }}
          </For>

          <Show when={!hasData()}>
            <text class="chart-empty-title" x={PLOT.left + PLOT_W / 2} y={PLOT.top + PLOT_H / 2 - 4} text-anchor="middle">
              NO FEED
            </text>
            <text class="chart-empty-note" x={PLOT.left + PLOT_W / 2} y={PLOT.top + PLOT_H / 2 + 10} text-anchor="middle">
              AWAITING VALIDATED OBSERVATIONS
            </text>
          </Show>

          <Show when={hoverPoint() && tooltipBox()}>
            {(() => {
              const hp = hoverPoint()!;
              const box = tooltipBox()!;
              return (
                <g pointer-events="none">
                  <line class="chart-crosshair" x1={hp.x} y1={PLOT.top} x2={hp.x} y2={BOTTOM} />
                  <circle cx={hp.x} cy={hp.y} r="3.4" fill="#020504" stroke={color()} stroke-width="1.4" />
                  <rect class="chart-tooltip-bg" x={box.left} y={box.top} width={box.boxW} height={box.boxH} rx="1" />
                  <text class="chart-tooltip-time" x={box.left + 5} y={box.top + 11}>
                    {fmtUtcCompact(hp.point.ts)}
                  </text>
                  <text class="chart-tooltip-value" x={box.left + 5} y={box.top + 24} fill={color()}>
                    {formatValue(hp.point.value, unit(), 3)}
                  </text>
                </g>
              );
            })()}
          </Show>
        </svg>
      </div>

      <footer class="chart-foot">
        <span>
          AGG {props.series?.agg_interval || '—'} · NORM {props.series?.normalization || '—'} · CONF{' '}
          {props.series ? props.series.confidence : '—'}
        </span>
        <span class="chart-source" title={props.series?.source_url || undefined}>
          {props.series ? `${props.series.source.replace(/_/g, ' ').toUpperCase()} · ${fmtAge(props.series.fetched_at, props.nowMs)}` : 'LIVE FEEDS · —'}
        </span>
      </footer>
      <Show when={props.replay && props.series}>
        <span class="chart-replay-flag">REPLAY</span>
      </Show>
    </section>
  );
}
