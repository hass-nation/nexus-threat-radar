import { describe, expect, it } from 'vitest';
import {
  latLonToVec3,
  mat4Identity,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  mat4TransformPoint,
  normalize3,
  raySphereIntersect,
  vec3ToLatLon,
  type Mat4,
} from '../math';
import { buildFlowInstances, buildMarkerInstances, sanitizeGeo } from '../overlays';
import { getBorderRings, getLandRings, getStaticLineSegments } from '../land';
import { orthographicToLatLon } from '../fallback2d';
import { buildHexOverlay } from '../hex';
import { latLngToCell } from 'h3-js';
import type { Flow, GeoDensity, Outage } from '../../lib/types';

function expectMatrixClose(actual: Mat4, expected: Mat4, digits = 4): void {
  for (let i = 0; i < 16; i++) expect(actual[i]).toBeCloseTo(expected[i], digits);
}

describe('geographic conversions', () => {
  it('round-trips latitude and longitude', () => {
    for (const [lat, lon] of [[0, 0], [51.5, -0.12], [-33.86, 151.2], [64.1, -21.9], [-70, 140]] as const) {
      const v = latLonToVec3(lat, lon, 1);
      expect(Math.hypot(v[0], v[1], v[2])).toBeCloseTo(1, 10);
      const back = vec3ToLatLon(v);
      expect(back.lat).toBeCloseTo(lat, 8);
      expect(back.lon).toBeCloseTo(lon, 8);
    }
  });

  it('uses x = cos(lat)sin(lon), y = sin(lat), z = cos(lat)cos(lon)', () => {
    expect(latLonToVec3(0, 0, 1)).toEqual([0, 0, 1]);
    const east = latLonToVec3(0, 90, 1);
    expect(east[0]).toBeCloseTo(1, 10);
    expect(east[1]).toBeCloseTo(0, 10);
    expect(east[2]).toBeCloseTo(0, 10);
    const north = latLonToVec3(90, 0, 1);
    expect(north[1]).toBeCloseTo(1, 10);
  });

  it('finds near and far ray-sphere intersections and misses', () => {
    const hit = raySphereIntersect([3, 0, 0], [-1, 0, 0], 1);
    expect(hit).not.toBeNull();
    expect(hit!).toBeCloseTo(2, 10);
    expect(raySphereIntersect([0, 3, 0], [0, -1, 0], 1)).toBeCloseTo(2, 10);
    expect(raySphereIntersect([3, 0, 0], [0, 1, 0], 1)).toBeNull();
    expect(raySphereIntersect([3, 0, 0], [1, 0, 0], 1)).toBeNull();
  });
});

describe('matrix pipeline', () => {
  it('inverts view-projection so NDC unprojects back to world points', () => {
    const eye: [number, number, number] = [1.4, 1.1, 2.2];
    const target: [number, number, number] = [0, 0, 0];
    const view = mat4LookAt(eye, target, [0, 1, 0]);
    const proj = mat4Perspective((38 * Math.PI) / 180, 16 / 9, 0.05, 100);
    const viewProj = mat4Multiply(proj, view);
    const inv = mat4Invert(viewProj);
    const p: [number, number, number] = [0.37, -0.22, 0.81];
    const clip = mat4TransformPoint(viewProj, p);
    const ndc: [number, number, number] = [clip[0] / clip[3], clip[1] / clip[3], clip[2] / clip[3]];
    const back = mat4TransformPoint(inv, ndc);
    expect(back[0] / back[3]).toBeCloseTo(p[0], 4);
    expect(back[1] / back[3]).toBeCloseTo(p[1], 4);
    expect(back[2] / back[3]).toBeCloseTo(p[2], 4);
  });

  it('maps a point in front of the camera into WebGPU clip depth [0,1]', () => {
    const eye: [number, number, number] = [0, 0, 3];
    const view = mat4LookAt(eye, [0, 0, 0], [0, 1, 0]);
    const proj = mat4Perspective((38 * Math.PI) / 180, 1, 0.05, 100);
    const vp = mat4Multiply(proj, view);
    const center = mat4TransformPoint(vp, [0, 0, 0]);
    expect(center[3]).toBeCloseTo(3, 5);
    const ndcZ = center[2] / center[3];
    expect(ndcZ).toBeGreaterThan(0);
    expect(ndcZ).toBeLessThan(1);
    expect(center[0] / center[3]).toBeCloseTo(0, 6);
    expect(center[1] / center[3]).toBeCloseTo(0, 6);
    const identity = mat4Invert(mat4Multiply(vp, mat4Invert(vp)));
    expectMatrixClose(identity, mat4Identity(), 4);
  });

  it('keeps direction vectors normalised under repeated inversion', () => {
    const m = mat4Multiply(
      mat4Perspective((38 * Math.PI) / 180, 1.6, 0.05, 100),
      mat4LookAt([0.2, 2.7, 0.4], [0, 0, 0], [0, 1, 0]),
    );
    expectMatrixClose(mat4Multiply(m, mat4Invert(m)), mat4Identity(), 4);
    const n = normalize3([3, 4, 12]);
    expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 12);
  });
});

describe('overlay instance builders', () => {
  const geoRows = [
    { cc: 'US', name: 'United States', layer: 'L7', direction: 'origin', value: 12.5, unit: '%', lat: 39.5385, lon: -97.4826, h3_r2: '82', h3_r3: '83', h3_r4: '84' },
    { cc: 'US', name: 'United States', layer: 'L3', direction: 'target', value: 6.0, unit: '%', lat: 39.5385, lon: -97.4826, h3_r2: '82', h3_r3: '83', h3_r4: '84' },
    { cc: 'FR', name: 'France', layer: 'L7', direction: 'target', value: 4.3, unit: '%', lat: 46.65, lon: 1.72, h3_r2: '82', h3_r3: '83', h3_r4: '84' },
  ] as GeoDensity[];

  it('filters invalid geo rows and preserves valid labels', () => {
    const rows = sanitizeGeo([
      ...geoRows,
      { cc: 'XX', layer: 'L7', direction: 'origin', value: 1, lat: 999, lon: 0 } as unknown as GeoDensity,
      { cc: 'YY', layer: 'L7', direction: 'origin', value: 'NaN', lat: 'NaN', lon: 0 } as unknown as GeoDensity,
    ]);
    expect(rows.map((r) => r.cc)).toEqual(['US', 'US', 'FR']);
    expect(rows[0].lat).toBeCloseTo(39.5385, 6);
  });

  it('normalises flow values and skips rows without coordinates', () => {
    const flows = [
      { layer: 'L7', origin_cc: 'US', origin_name: 'United States', target_cc: 'FR', target_name: 'France', value: 4.3, unit: '%', origin_lat: 39.5, origin_lon: -97.5, target_lat: 46.6, target_lon: 1.7 },
      { layer: 'L7', origin_cc: 'US', origin_name: 'United States', target_cc: 'GB', target_name: 'UK', value: 2.0, unit: '%', origin_lat: 39.5, origin_lon: -97.5, target_lat: 52.0, target_lon: -1.5 },
      { layer: 'L7', origin_cc: 'US', origin_name: 'United States', target_cc: 'ZZ', target_name: 'Missing', value: 9.0, unit: '%', origin_lat: 39.5, origin_lon: -97.5, target_lat: Number.NaN, target_lon: 0 },
    ] as unknown as Flow[];
    const built = buildFlowInstances(flows);
    expect(built.count).toBe(2);
    expect(built.maxValue).toBeCloseTo(4.3, 8);
    expect(built.data.length).toBe(16);
    expect(built.data[3]).toBeCloseTo(1, 6); // max flow -> 1.0
    expect(built.data[11]).toBeCloseTo(2.0 / 4.3, 6);
    const origin = normalize3([built.data[0], built.data[1], built.data[2]]);
    expect(origin[1]).toBeGreaterThan(0); // northern hemisphere label
  });

  it('deduplicates outage locations and assigns severity from end_date', () => {
    const outages = [
      { id: '1', event_type: 'OUTAGE', scope: 'x', description: null, locations: ['US', 'US', 'FR', 'ZZ'], asns: [], start_date: '2026-01-01T00:00:00Z', end_date: null, outage_cause: 'CABLE_CUT', outage_type: 'REGIONAL', data_source: 'ALL', linked_url: null },
      { id: '2', event_type: 'OUTAGE', scope: 'y', description: null, locations: ['FR'], asns: [], start_date: '2026-01-01T00:00:00Z', end_date: '2026-01-02T00:00:00Z', outage_cause: null, outage_type: null, data_source: 'ALL', linked_url: null },
    ] as unknown as Outage[];
    const markers = buildMarkerInstances(outages, sanitizeGeo(geoRows));
    // US and FR each get exactly one marker; ZZ has no label point and is skipped.
    expect(markers.count).toBe(2);
    expect(markers.data.length).toBe(16);
    expect(markers.data[3]).toBe(1); // first active outage is crimson
    expect(markers.data[11]).toBe(1); // FR is first seen in the active outage
  });
});

describe('Natural Earth geometry and H3 overlay build', () => {
  it('decodes world-atlas 1:50m polygons into coastline, border and graticule segments', () => {
    const rings = getLandRings();
    expect(rings.length).toBeGreaterThan(100);
    expect(rings.some((r) => r.length > 20)).toBe(true);
    const borders = getBorderRings();
    expect(borders.length).toBeGreaterThan(10);
    expect(borders.some((r) => r.length > 20)).toBe(true);
    const lines = getStaticLineSegments();
    expect(lines.coastCount).toBeGreaterThan(2000);
    expect(lines.borderCount).toBeGreaterThan(1000);
    expect(lines.graticuleCount).toBeGreaterThan(100);
    expect(lines.count).toBe(lines.coastCount + lines.borderCount + lines.graticuleCount);
    expect(lines.data.length).toBe(lines.count * 8);
    // Every segment endpoint lies slightly outside the unit sphere.
    for (let i = 0; i < Math.min(lines.count, 500); i++) {
      const o = i * 8;
      const ra = Math.hypot(lines.data[o], lines.data[o + 1], lines.data[o + 2]);
      const rb = Math.hypot(lines.data[o + 4], lines.data[o + 5], lines.data[o + 6]);
      expect(ra).toBeGreaterThan(1.0);
      expect(ra).toBeLessThan(1.02);
      expect(rb).toBeGreaterThan(1.0);
      expect(rb).toBeLessThan(1.02);
    }
  });

  it('inverts the fallback orthographic globe projection for click picking', () => {
    const rotation = 0.22;
    for (const [lat, lon] of [[51, 10.5], [-29.5, 25.5], [39.8, -98.5], [1.35, 30]] as const) {
      const latRad = (lat * Math.PI) / 180;
      const lonRad = (lon * Math.PI) / 180 + rotation;
      const nx = Math.cos(latRad) * Math.sin(lonRad);
      const ny = Math.sin(latRad);
      const back = orthographicToLatLon(nx, ny, rotation);
      expect(back, `${lat},${lon}`).not.toBeNull();
      expect(back!.lat).toBeCloseTo(lat, 8);
      expect(back!.lon).toBeCloseTo(lon, 8);
    }
    expect(orthographicToLatLon(1.2, 0, rotation)).toBeNull();
    expect(orthographicToLatLon(0, 0, Math.PI / 2)?.lon).toBeCloseTo(-90, 8);
  });

  it('builds real H3 cells, fan triangles and outline segments', () => {
    const usR3 = latLngToCell(39.5385, -97.4826, 3);
    const frR3 = latLngToCell(46.65, 1.72, 3);
    expect(usR3.length).toBe(15);
    const rows = [
      { cc: 'US', name: 'United States', layer: 'L7', direction: 'origin', value: 12.5, unit: '%', lat: 39.5385, lon: -97.4826, h3_r2: '', h3_r3: usR3, h3_r4: '' },
      { cc: 'US', name: 'United States', layer: 'L3', direction: 'target', value: 4.0, unit: '%', lat: 39.5385, lon: -97.4826, h3_r2: '', h3_r3: usR3, h3_r4: '' },
      { cc: 'FR', name: 'France', layer: 'L7', direction: 'target', value: 3.0, unit: '%', lat: 46.65, lon: 1.72, h3_r2: '', h3_r3: frR3, h3_r4: '' },
      { cc: 'ZZ', name: 'Broken', layer: 'L7', direction: 'origin', value: 99, unit: '%', lat: 0, lon: 0, h3_r2: '', h3_r3: 'not-an-h3-cell', h3_r4: '' },
    ] as GeoDensity[];
    const overlay = buildHexOverlay(rows);
    expect(overlay.resolutionField).toBe('h3_r3');
    // US and FR produce cells; the malformed index is skipped, not guessed.
    expect(overlay.hexCount).toBe(2);
    expect(overlay.vertexCount).toBeGreaterThan(0);
    expect(overlay.vertexCount % 3).toBe(0);
    expect(overlay.outlineCount).toBeGreaterThanOrEqual(12);
    expect(overlay.outlineData.length).toBe(overlay.outlineCount * 8);
    for (let i = 0; i < overlay.vertexCount; i++) {
      const o = i * 5;
      const r = Math.hypot(overlay.vertices[o], overlay.vertices[o + 1], overlay.vertices[o + 2]);
      expect(r).toBeGreaterThan(1.0);
      expect(overlay.vertices[o + 3]).toBeGreaterThanOrEqual(0);
      expect(overlay.vertices[o + 3]).toBeLessThanOrEqual(1);
      expect([0, 1]).toContain(overlay.vertices[o + 4]);
    }
    const maxDensity = Math.max(...Array.from({ length: overlay.vertexCount }, (_, i) => overlay.vertices[i * 5 + 3]));
    expect(maxDensity).toBeCloseTo(1, 5);
    expect(buildHexOverlay([]).hexCount).toBe(0);
  });
});
