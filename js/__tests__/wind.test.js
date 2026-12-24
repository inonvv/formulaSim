import { describe, it, expect } from 'vitest';
import { relativeWind, compassLabel, windView, NO_WIND, headingBucket, BUCKETS } from '../wind.js';
import {
  solveAero, defaultSetup, normalizeSetup, topSpeed, maxLateralAccel, longAccel, createVehicleState, stepVehicle,
} from '../vehicle-model.js';
import { TrackPath } from '../track-path.js';
import { buildCircuit } from '../circuit.js';
import { solveLap } from '../lap-sim.js';
import { SPA } from '../circuits/spa-data.js';

const D = Math.PI / 180;
const w40 = (fromDeg) => ({ speedKmh: 36, fromDeg });    // 10 m/s

describe('relativeWind', () => {
  it('a north wind is a headwind going north and a tailwind going south', () => {
    expect(relativeWind(w40(0), 0).head).toBeCloseTo(10, 9);
    expect(relativeWind(w40(0), 180 * D).head).toBeCloseTo(-10, 9);
  });
  it('wind from the right pushes the air to the left (−x), and mirrored', () => {
    expect(relativeWind(w40(90), 0).cross).toBeCloseTo(-10, 9);
    expect(relativeWind(w40(270), 0).cross).toBeCloseTo(10, 9);
  });
  it('strength never depends on heading; zero wind is exactly zero', () => {
    for (let b = 0; b < 360; b += 17) {
      const r = relativeWind(w40(33), b * D);
      expect(Math.hypot(r.head, r.cross)).toBeCloseTo(10, 9);
    }
    expect(relativeWind(NO_WIND, 1)).toEqual({ head: 0, cross: 0 });
  });
  it('labels', () => {
    expect(compassLabel(0)).toBe('N');
    expect(compassLabel(350)).toBe('N');
    expect(compassLabel(225)).toBe('SW');
    const v = windView(w40(90), 0);
    expect(v.text).toMatch(/36 km\/h/);
    expect(v.text).toMatch(/right/i);
    expect(windView(w40(0), 0).text).toMatch(/headwind/i);
    expect(windView(w40(180), 0).text).toMatch(/tailwind/i);
    expect(windView(NO_WIND, 0)).toBe(null);
  });
  it('heading buckets wrap', () => {
    expect(headingBucket(0)).toBe(0);
    expect(headingBucket(2 * Math.PI)).toBe(0);
    expect(headingBucket(-0.0001)).toBe(0);
    expect(headingBucket(Math.PI)).toBe(BUCKETS / 2);
  });
});

describe('wind in the vehicle model', () => {
  const s = defaultSetup('F1');
  const at = (head, cross = 0) => solveAero('F1', { ...s, head, cross }, 60);
  it('no wind fields = identical numbers', () => {
    expect(at(0, 0)).toEqual(solveAero('F1', s, 60));
    expect(normalizeSetup('F1', s)).toEqual(s);
  });
  it('a headwind adds drag and downforce; a tailwind removes both', () => {
    expect(at(10).downforce).toBeGreaterThan(at(0).downforce * 1.25);
    expect(at(10).drag).toBeGreaterThan(at(0).drag * 1.25);
    expect(at(-10).downforce).toBeLessThan(at(0).downforce * 0.8);
    expect(at(-10).drag).toBeLessThan(at(0).drag * 0.8);
  });
  it('a crosswind makes side force toward the lee side and moves the balance forward', () => {
    expect(at(0, 12).sideForce).toBeGreaterThan(0);
    expect(at(0, -12).sideForce).toBeCloseTo(-at(0, 12).sideForce, 6);
    expect(at(0, 12).balance).toBeGreaterThan(at(0).balance + 0.003);
    expect(at(0, 12).downforce).toBeLessThan(at(0).downforce);
  });
  it('top speed: headwind < still < tailwind', () => {
    const t = (head) => topSpeed('F1', { ...s, head, cross: 0 });
    expect(t(10)).toBeLessThan(t(0) - 3);
    expect(t(-10)).toBeGreaterThan(t(0) + 3);
    expect(t(1e-9)).toBeCloseTo(t(0), 1);
  });
  it('at top speed the long acceleration is zero, in any wind', () => {
    for (const head of [-15, 0.001, 15]) {
      const ss = { ...s, head, cross: 5 };
      expect(longAccel('F1', ss, topSpeed('F1', ss), 1, 0)).toBeCloseTo(0, 1);
    }
  });
  it('a headwind helps the corner grip, a crosswind costs grip', () => {
    const g = (head, cross) => maxLateralAccel('F1', { ...s, head, cross }, 60);
    expect(g(10, 0)).toBeGreaterThan(g(0, 0));
    expect(g(0, 12)).toBeLessThan(g(0, 0));
  });
  it('a strong tailwind on a standing car gives finite numbers and no movement', () => {
    const vs = createVehicleState();
    stepVehicle(vs, { type: 'F1', setup: { ...s, head: -20, cross: 8 }, dt: 1 / 60, targetV: 0, kappa: 0 });
    expect(vs.v).toBe(0);
    for (const k of ['downforce', 'drag', 'balance', 'rideMm']) expect(Number.isFinite(vs.aero[k])).toBe(true);
    expect(vs.aero.downforce).toBe(0);
  });
});

describe('heading of the car', () => {
  it('test track starts north and keeps its heading through a floating-origin rebase', () => {
    const tp = new TrackPath(() => 0.5);
    expect(tp.bearing).toBeCloseTo(0, 9);
    tp._emitTurn({ s0: 10, L: 100, dir: 1, vEmit: 30 });      // left ⇒ bearing falls
    for (let i = 0; i < 400; i++) tp.update(1 / 60, 30);
    const before = tp.bearing;
    expect(before).toBeLessThan(-0.1);
    tp.rebase();
    expect(tp.bearing).toBeCloseTo(before, 9);
  });
  it('a circuit gives the true compass bearing of the road', () => {
    const spa = buildCircuit(SPA);
    const tp = new TrackPath();
    tp.setCircuit(spa, 1900);
    const a = spa.xyAt(1895), b = spa.xyAt(1905);
    expect(tp.bearing).toBeCloseTo(Math.atan2(b.x - a.x, b.y - a.y), 1);
  });
});

describe('solveLap with wind', () => {
  const spa = buildCircuit(SPA);
  const s = defaultSetup('F1');
  it('zero wind changes nothing', () => {
    expect(solveLap(spa, 'F1', s, false, NO_WIND).lapTime).toBe(solveLap(spa, 'F1', s).lapTime);
  });
  it('wind direction moves speed around the lap: Kemmel is faster with a tailwind', () => {
    const br = spa.bearingAt(1900) / D;
    const head = solveLap(spa, 'F1', s, false, w40(br));
    const tail = solveLap(spa, 'F1', s, false, w40(br + 180));
    expect(tail.vAt(2200)).toBeGreaterThan(head.vAt(2200) + 3);
  });
});
