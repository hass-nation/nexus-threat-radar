import { describe, it, expect } from 'vitest';
import { viewportTransform, screenToMap, pinchMapView, clusterMapPoints } from '../src/lib/mapInteraction';
describe('SVG map gestures', () => {
  const rect = { left: 50, top: 20, width: 600, height: 400 };
  const view = { x: 200, y: 100, w: 500, h: 250 };
  it('accounts for zoom and vertical letterboxing', () => {
    expect(viewportTransform(view, rect)).toEqual({ scale: 1.2, left: 50, top: 70 });
    expect(screenToMap(view, rect, 350, 220)).toEqual({ x: 450, y: 225 });
  });
  it('keeps the original pinch anchor beneath the moving midpoint', () => {
    const initial = { x: 250, y: 200 }, current = { x: 330, y: 210 };
    const result = pinchMapView(view, rect, initial, current, .5, 125, 1000);
    const anchor = screenToMap(view, rect, initial.x, initial.y);
    const actual = screenToMap(result, rect, current.x, current.y);
    expect(result.w).toBe(250);
    expect(actual.x).toBeCloseTo(anchor.x);
    expect(actual.y).toBeCloseTo(anchor.y);
    expect(pinchMapView(view, rect, initial, current, .5, 125, 1000)).toEqual(result);
  });
  it('clamps pinch width before calculating anchor', () => {
    expect(pinchMapView(view, rect, {x:250,y:200}, {x:250,y:200}, .01, 125, 1000).w).toBe(125);
  });
});
describe('AIS display clustering', () => {
  const points = [{id:'a',x:3,y:3},{id:'b',x:4,y:4},{id:'c',x:100,y:100},{id:'a',x:4,y:4},{id:'bad',x:NaN,y:1}];
  const groups = (scale: number, pin?: string) => clusterMapPoints(points,p=>p,p=>p.id,scale,25,pin);
  it('deduplicates invalid/repeated positions and returns actual counts', () => {
    expect(groups(1).map(g=>g.members.length)).toEqual([2,1]);
    expect(groups(1)[0].x).toBe(3.5);
  });
  it('pins selected vessels and separates nearby points at increased zoom', () => {
    expect(groups(1,'a').map(g=>g.members.length)).toEqual([1,1,1]);
    expect(groups(30).map(g=>g.members.length)).toEqual([1,1,1]);
  });
});
