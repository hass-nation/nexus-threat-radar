// Real H3 hexagonal density overlay. Country-level aggregate percentages are
// indexed by the H3 cells the Rust processor computed for each country label
// point. We aggregate by country (max share across L3/L7 origin/target) and
// render the H3 boundary at resolution 3 (falling back to r2/r4 if needed).
// The H3 cells are a hierarchical display index, not finer attack geolocation.

import { cellToBoundary, cellToLatLng, isValidCell } from 'h3-js';
import type { GeoDensity } from '../lib/types';
import { LINE_KIND_HEX, SegmentWriter } from './land';
import { latLonToVec3, normalize3, type Vec3 } from './math';

export interface HexOverlay {
  /** 5 floats per vertex: px, py, pz, density, edge (0 centre, 1 rim). */
  vertices: Float32Array;
  vertexCount: number;
  hexCount: number;
  /** Outline segments for the generic line pipeline (8 floats/segment). */
  outlineData: Float32Array;
  outlineCount: number;
  resolutionField: 'h3_r2' | 'h3_r3' | 'h3_r4' | null;
}

interface AggregatedCell {
  cc: string;
  name: string;
  value: number;
  cell: string;
  lat: number;
  lon: number;
}

const HEX_RADIUS_RIM = 1.0072;
const HEX_RADIUS_CENTRE = 1.008;
const HEX_OUTLINE_RADIUS = 1.0078;
const HEX_OUTLINE_WIDTH_PX = 1.05;
const MAX_RAMP_VALUE = 25; // shares above 25% already saturate the crimson band

function finiteNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function pickResolutionField(rows: GeoDensity[]): 'h3_r2' | 'h3_r3' | 'h3_r4' | null {
  const fields: Array<'h3_r3' | 'h3_r2' | 'h3_r4'> = ['h3_r3', 'h3_r2', 'h3_r4'];
  for (const field of fields) {
    if (rows.some((row) => typeof (row as unknown as Record<string, unknown>)[field] === 'string' && String((row as unknown as Record<string, unknown>)[field]).length > 0)) {
      return field;
    }
  }
  return null;
}

function cellFieldFor(row: GeoDensity, preferred: 'h3_r2' | 'h3_r3' | 'h3_r4'): string | null {
  const record = row as unknown as Record<string, unknown>;
  const candidates: Array<'h3_r2' | 'h3_r3' | 'h3_r4'> = [preferred, 'h3_r3', 'h3_r2', 'h3_r4'];
  for (const field of candidates) {
    const value = record[field];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

export function buildHexOverlay(rows: GeoDensity[]): HexOverlay {
  const empty: HexOverlay = {
    vertices: new Float32Array(0),
    vertexCount: 0,
    hexCount: 0,
    outlineData: new Float32Array(0),
    outlineCount: 0,
    resolutionField: null,
  };
  if (!Array.isArray(rows) || rows.length === 0) return empty;

  const resolutionField = pickResolutionField(rows);
  if (!resolutionField) return empty;

  // Aggregate per country: use the largest aggregate share reported across
  // layer/direction rows. Coordinates are the Natural Earth label point that
  // the processor attached to every GeoDensity row.
  const byCc = new Map<string, AggregatedCell>();
  for (const row of rows) {
    const cc = String(row.cc ?? '').toUpperCase();
    const value = finiteNumber(row.value);
    const lat = finiteNumber(row.lat);
    const lon = finiteNumber(row.lon);
    if (cc.length !== 2 || value === null || value < 0 || lat === null || lon === null) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const cell = cellFieldFor(row, resolutionField);
    if (!cell || !isValidCell(cell)) continue;
    const existing = byCc.get(cc);
    if (!existing || value > existing.value) {
      byCc.set(cc, {
        cc,
        name: String(row.name ?? cc),
        value,
        cell,
        lat,
        lon,
      });
    }
  }
  if (byCc.size === 0) return empty;

  const maxValue = Math.max(...[...byCc.values()].map((c) => c.value), 1e-9);
  const writer = new SegmentWriter();
  const vertexValues: number[] = [];
  let hexCount = 0;
  let outlineCount = 0;

  for (const agg of byCc.values()) {
    if (!isValidCell(agg.cell)) continue;
    let boundary: Array<[number, number]>;
    let centerLat = agg.lat;
    let centerLon = agg.lon;
    try {
      boundary = cellToBoundary(agg.cell, false) as Array<[number, number]>;
      const center = cellToLatLng(agg.cell) as [number, number];
      centerLat = Number(center[0]);
      centerLon = Number(center[1]);
    } catch {
      // Unknown or malformed H3 index: skip this country rather than guess.
      continue;
    }
    if (!Array.isArray(boundary) || boundary.length < 3) continue;
    if (!Number.isFinite(centerLat) || !Number.isFinite(centerLon)) continue;

    const density = Math.min(1, Math.max(agg.value / Math.max(maxValue, 1e-9), (agg.value / MAX_RAMP_VALUE) * 0.12));
    const centreVec = latLonToVec3(centerLat, centerLon, HEX_RADIUS_CENTRE);
    const rimVecs: Vec3[] = [];
    let valid = true;
    for (const [lat, lng] of boundary) {
      const la = Number(lat);
      const lo = Number(lng);
      if (!Number.isFinite(la) || !Number.isFinite(lo)) {
        valid = false;
        break;
      }
      rimVecs.push(latLonToVec3(la, lo, HEX_RADIUS_RIM));
    }
    if (!valid) continue;

    // Triangle fan: centre -> boundary[i] -> boundary[i+1]. Edge attribute is
    // 0 at the centre and 1 on the H3 rim for a soft radial fill.
    for (let i = 0; i < rimVecs.length; i++) {
      const a = rimVecs[i];
      const b = rimVecs[(i + 1) % rimVecs.length];
      vertexValues.push(
        centreVec[0], centreVec[1], centreVec[2], density, 0,
        a[0], a[1], a[2], density, 1,
        b[0], b[1], b[2], density, 1,
      );
    }
    hexCount++;

    // Crisp H3 boundary outline drawn through the thick-line pipeline.
    for (let i = 0; i < boundary.length; i++) {
      const p0 = latLonToVec3(Number(boundary[i][0]), Number(boundary[i][1]), HEX_OUTLINE_RADIUS);
      const p1 = latLonToVec3(Number(boundary[(i + 1) % boundary.length][0]), Number(boundary[(i + 1) % boundary.length][1]), HEX_OUTLINE_RADIUS);
      writer.push(normalize3(p0), normalize3(p1), LINE_KIND_HEX, HEX_OUTLINE_WIDTH_PX);
      outlineCount++;
    }
  }

  const outline = writer.finish();
  return {
    vertices: new Float32Array(vertexValues),
    vertexCount: vertexValues.length / 5,
    hexCount,
    outlineData: outline.data,
    outlineCount,
    resolutionField,
  };
}
