// SVG preserveAspectRatio="xMidYMid meet" coordinate math, independent of DOM.
export interface ViewBox { x: number; y: number; w: number; h: number }
export interface ViewportRect { left: number; top: number; width: number; height: number }
export interface ProjectedPoint { x: number; y: number }

export function viewportTransform(view: ViewBox, rect: ViewportRect) {
  const scale = Math.min(rect.width / view.w, rect.height / view.h);
  const safe = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return { scale: safe, left: rect.left + (rect.width - view.w * safe) / 2,
    top: rect.top + (rect.height - view.h * safe) / 2 };
}

export function screenToMap(view: ViewBox, rect: ViewportRect, x: number, y: number): ProjectedPoint {
  const t = viewportTransform(view, rect);
  return { x: view.x + (x - t.left) / t.scale, y: view.y + (y - t.top) / t.scale };
}

/** Original gesture midpoint remains under the moving midpoint, even after
 * width is clamped. Always relative to the gesture start, not the last frame. */
export function pinchMapView(start: ViewBox, rect: ViewportRect, initial: ProjectedPoint,
  current: ProjectedPoint, ratio: number, minWidth: number, maxWidth: number): ViewBox {
  const anchor = screenToMap(start, rect, initial.x, initial.y);
  const w = Math.min(maxWidth, Math.max(minWidth, start.w * ratio));
  const h = w * start.h / start.w;
  const offset = screenToMap({ x: 0, y: 0, w, h }, rect, current.x, current.y);
  return { x: anchor.x - offset.x, y: anchor.y - offset.y, w, h };
}

export interface MapCluster<T> { key: string; x: number; y: number; members: T[] }

/** World-anchored pixel grid; groups are visual aggregates, not ship positions.
 * Selected items are always individual and groups are independent of pan. */
export function clusterMapPoints<T>(items: readonly T[], location: (item: T) => ProjectedPoint,
  keyOf: (item: T) => string, scale: number, cellPixels = 25, pinned?: string | null): MapCluster<T>[] {
  if (!(scale > 0) || !Number.isFinite(scale) || !(cellPixels > 0)) return [];
  const cell = cellPixels / scale;
  const grouped = new Map<string, { x: number; y: number; members: T[] }>();
  const seen = new Set<string>();
  for (const item of items) {
    const id = keyOf(item);
    if (seen.has(id)) continue;
    const p = location(item);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    seen.add(id);
    const key = id === pinned ? `pinned:${id}` : `cell:${Math.floor(p.x / cell)}:${Math.floor(p.y / cell)}`;
    const cluster = grouped.get(key);
    if (cluster) { cluster.x += p.x; cluster.y += p.y; cluster.members.push(item); }
    else grouped.set(key, { x: p.x, y: p.y, members: [item] });
  }
  return [...grouped].map(([key, g]) => ({ key, x: g.x / g.members.length, y: g.y / g.members.length, members: g.members }));
}
