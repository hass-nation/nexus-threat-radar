import { describe, expect, it } from 'vitest';
import {
  baseMapView,
  clampMapView,
  getCountryCenter,
  getMapCountries,
  getMapGraticule,
  MAP_HEIGHT,
  MAP_MAX_ZOOM,
  MAP_WIDTH,
  NUMERIC_TO_ALPHA2,
  pickCountryAt,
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

  it('decodes Natural Earth 1:50m country polygons and maps numeric ids to alpha-2', () => {
    const countries = getMapCountries();
    expect(countries.length).toBeGreaterThan(230);
    const byCc = new Map(countries.map((country) => [country.cc, country]));
    for (const cc of ['US', 'NL', 'BG', 'RU', 'BR', 'IN', 'CN', 'SG', 'MT', 'VA', 'MC', 'CV', 'AX']) {
      const country = byCc.get(cc);
      expect(country, `country ${cc}`).toBeTruthy();
      expect(country!.path.startsWith('M')).toBe(true);
      expect(country!.path.includes('NaN')).toBe(false);
      expect(country!.center, `centre ${cc}`).toBeTruthy();
    }
    expect(NUMERIC_TO_ALPHA2['840']).toBe('US');
    expect(NUMERIC_TO_ALPHA2['528']).toBe('NL');
    expect(NUMERIC_TO_ALPHA2['100']).toBe('BG');
    expect(NUMERIC_TO_ALPHA2['702']).toBe('SG');
    expect(NUMERIC_TO_ALPHA2['470']).toBe('MT');
    expect(NUMERIC_TO_ALPHA2['336']).toBe('VA');
    expect(NUMERIC_TO_ALPHA2['492']).toBe('MC');
    expect(NUMERIC_TO_ALPHA2['132']).toBe('CV');
  });

  it('maps every numeric world-atlas feature and leaves only code-less features unmapped', () => {
    const missing = getMapCountries()
      .filter((country) => country.cc === null)
      .map((country) => country.name)
      .sort();
    expect(missing).toEqual(['Indian Ocean Ter.', 'N. Cyprus', 'Siachen Glacier', 'Somaliland']);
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

describe('tilted perspective projection', () => {
  it('keeps the equator centred and fits the whole world inside the view box', () => {
    const [cx, cy] = projectLonLat(0, 0, 'tilt');
    expect(cx).toBeCloseTo(MAP_WIDTH / 2, 6);
    expect(cy).toBeLessThan(MAP_HEIGHT / 2);
    const corners: Array<[number, number]> = [
      [-180, 90],
      [180, 90],
      [-180, -90],
      [180, -90],
      [-500, 200],
      [500, -200],
      [0, 90],
      [0, -90],
    ];
    for (const [lon, lat] of corners) {
      const [x, y] = projectLonLat(lon, lat, 'tilt');
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(MAP_WIDTH);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(MAP_HEIGHT);
    }
  });

  it('compresses the far northern edge and widens the near southern edge', () => {
    const [northWest] = projectLonLat(-90, 90, 'tilt');
    const [northEast] = projectLonLat(90, 90, 'tilt');
    const [southWest] = projectLonLat(-90, -90, 'tilt');
    const [southEast] = projectLonLat(90, -90, 'tilt');
    expect(northEast - northWest).toBeLessThan(southEast - southWest);
    expect(southWest - northWest).toBeLessThan(southEast - northEast);
    expect((northWest + northEast) / 2).toBeCloseTo(MAP_WIDTH / 2, 6);
    expect((southWest + southEast) / 2).toBeCloseTo(MAP_WIDTH / 2, 6);
  });

  it('builds tilt country paths and a graticule in the same view box', () => {
    const atlas = getMapCountries();
    const tilt = getMapCountries('tilt');
    expect(tilt.length).toBe(atlas.length);
    expect(tilt).toBe(getMapCountries('tilt'));
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const country of tilt) {
      expect(country.path.startsWith('M')).toBe(true);
      expect(country.path.includes('NaN')).toBe(false);
      const values = country.path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
      expect(values.length % 2).toBe(0);
      for (let i = 0; i < values.length; i += 2) {
        minX = Math.min(minX, values[i]);
        maxX = Math.max(maxX, values[i]);
        minY = Math.min(minY, values[i + 1]);
        maxY = Math.max(maxY, values[i + 1]);
      }
    }
    expect(minX).toBeGreaterThanOrEqual(0);
    expect(maxX).toBeLessThanOrEqual(MAP_WIDTH);
    expect(minY).toBeGreaterThanOrEqual(0);
    expect(maxY).toBeLessThanOrEqual(MAP_HEIGHT);
    const atlasLines = getMapGraticule();
    const tiltLines = getMapGraticule('tilt');
    expect(tiltLines.length).toBe(atlasLines.length);
    expect(tiltLines.some((line) => line.equator)).toBe(true);
    expect(tiltLines.map((line) => line.d)).not.toEqual(atlasLines.map((line) => line.d));
  });
});

describe('country picking for the flat map and 3D globe', () => {
  it('resolves clicks on land to the country alpha-2 code', () => {
    const cases: Array<[number, number, string]> = [
      [51.0, 10.5, 'DE'],
      [39.8, -98.5, 'US'],
      [-10.0, -52.0, 'BR'],
      [-25.0, 134.0, 'AU'],
      [36.2, 138.2, 'JP'],
      [48.85, 2.35, 'FR'],
      [1.35, 103.82, 'SG'],
      [35.9, 14.45, 'MT'],
      [41.902, 12.435, 'VA'],
      [43.75, 7.41, 'MC'],
      [64.1, -21.9, 'IS'],
      [28.6, 77.2, 'IN'],
      [0.5, 166.93, 'NR'],
      [55.75, 37.6, 'RU'],
      [-17.8, 178.0, 'FJ'],
      [-41.3, 174.8, 'NZ'],
      [64.2, -149.5, 'US'],
      [72.0, -40.0, 'GL'],
      [-24.65, 25.9, 'BW'],
      [-80.0, 0.0, 'AQ'],
    ];
    for (const [lat, lon, cc] of cases) {
      expect(pickCountryAt(lat, lon), `${lat},${lon}`).toBe(cc);
    }
  });

  it('returns null for open ocean and invalid input', () => {
    expect(pickCountryAt(0, -30)).toBeNull();
    expect(pickCountryAt(-40, 120)).toBeNull();
    expect(pickCountryAt(Number.NaN, 10)).toBeNull();
    expect(pickCountryAt(10, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('prefers enclaves over the surrounding country', () => {
    expect(pickCountryAt(-29.55, 28.25)).toBe('LS');
    expect(pickCountryAt(-29.1, 26.2)).toBe('ZA');
  });

  it('accepts wrapped longitudes', () => {
    expect(pickCountryAt(48.85, 2.35 + 360)).toBe('FR');
    expect(pickCountryAt(48.85, 2.35 - 360)).toBe('FR');
  });

  it('snaps near-shore open water to a very small nearby country', () => {
    expect(pickCountryAt(1.35, 103.82)).toBe('SG');
    expect(pickCountryAt(1.35, 105.0)).toBe('SG');
  });

  it('finds a representative centre for camera focus', () => {
    const fr = getCountryCenter('fr');
    expect(fr).not.toBeNull();
    expect(fr!.lat).toBeGreaterThan(42);
    expect(fr!.lat).toBeLessThan(51);
    expect(fr!.lon).toBeGreaterThan(-5);
    expect(fr!.lon).toBeLessThan(8);
    expect(getCountryCenter('ZZ')).toBeNull();
    expect(getCountryCenter('')).toBeNull();
  });
});
