import { describe, expect, it } from 'vitest';
import {
  baseMapView,
  clampMapView,
  getMapCountries,
  getMapGraticule,
  MAP_HEIGHT,
  MAP_MAX_ZOOM,
  MAP_WIDTH,
  NUMERIC_TO_ALPHA2,
  projectLonLat,
  shareFill,
  zoomMapView,
} from '../src/lib/worldMap';

describe('flat world map', () => {
  it('projects longitude and latitude into the equirectangular view box', () => {
    expect(projectLonLat(0, 0)).toEqual([MAP_WIDTH / 2, MAP_HEIGHT / 2]);
    expect(projectLonLat(-180, 90)).toEqual([0, 0]);
    expect(projectLonLat(180, -90)).toEqual([MAP_WIDTH, MAP_HEIGHT]);
    expect(projectLonLat(-500, 200)).toEqual([0, 0]);
  });

  it('decodes Natural Earth country polygons and maps numeric ids to alpha-2', () => {
    const countries = getMapCountries();
    expect(countries.length).toBeGreaterThan(150);
    const byCc = new Map(countries.map((country) => [country.cc, country]));
    for (const cc of ['US', 'NL', 'BG', 'RU', 'BR', 'IN', 'CN']) {
      const country = byCc.get(cc);
      expect(country, `country ${cc}`).toBeTruthy();
      expect(country!.path.startsWith('M')).toBe(true);
      expect(country!.path.includes('NaN')).toBe(false);
    }
    expect(NUMERIC_TO_ALPHA2['840']).toBe('US');
    expect(NUMERIC_TO_ALPHA2['528']).toBe('NL');
    expect(NUMERIC_TO_ALPHA2['100']).toBe('BG');
  });

  it('maps every numeric world-atlas feature and leaves only code-less features unmapped', () => {
    const missing = getMapCountries()
      .filter((country) => country.cc === null)
      .map((country) => country.name)
      .sort();
    expect(missing).toEqual(['N. Cyprus', 'Somaliland']);
  });

  it('builds a graticule and a bounded colour scale', () => {
    const lines = getMapGraticule();
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.some((line) => line.equator)).toBe(true);
    expect(shareFill(undefined, 10)).toBe(shareFill(0, 10));
    expect(shareFill(Number.NaN, 10)).toBe(shareFill(undefined, 10));
    expect(shareFill(10, 10)).not.toBe(shareFill(1, 10));
  });

  it('zooms around the cursor and clamps panning to the map bounds', () => {
    const base = baseMapView();
    const zoomed = zoomMapView(base, 0.5, 500, 250);
    expect(zoomed.w).toBeCloseTo(500);
    expect(zoomed.h).toBeCloseTo(250);
    expect(zoomed.x + zoomed.w / 2).toBeCloseTo(500);
    expect(zoomed.y + zoomed.h / 2).toBeCloseTo(250);

    const deepest = zoomMapView(base, 0.0001, 0, 0);
    expect(deepest.w).toBeCloseTo(MAP_WIDTH / MAP_MAX_ZOOM);
    expect(deepest.h).toBeCloseTo(MAP_HEIGHT / MAP_MAX_ZOOM);
    expect(deepest.x).toBe(0);
    expect(deepest.y).toBe(0);

    const back = zoomMapView(zoomed, 2, 500, 250);
    expect(back.w).toBeCloseTo(MAP_WIDTH);
    expect(back.x).toBeCloseTo(0);
    expect(back.y).toBeCloseTo(0);

    expect(clampMapView({ x: -100, y: 999, w: 500, h: 250 })).toEqual({
      x: 0,
      y: 250,
      w: 500,
      h: 250,
    });
  });
});
