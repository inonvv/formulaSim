import { describe, it, expect } from 'vitest';
import {
  createTireLife, stepTireLife, wearGrip, tireGrips, gripKey, tireCard, freshTires, WHEELS,
} from '../tire-life.js';
import {
  createVehicleState, stepVehicle, defaultSetup, maxLateralAccel, tireUsage, wheelLoads, solveAero,
} from '../vehicle-model.js';
import { buildCircuit } from '../circuit.js';
import { solveLap } from '../lap-sim.js';
import { SPA } from '../circuits/spa-data.js';
import { telemetryView } from '../telemetry-hud.js';

const spa = buildCircuit(SPA);

/** Wear after one ideal lap of Spa. */
function lapWear(type, { wet = false, rate = 1 } = {}) {
  const setup = defaultSetup(type);
  const lap = solveLap(spa, type, setup, wet);
  const t = createTireLife();
  const vs = createVehicleState();
  vs.v = lap.vAt(0);
  for (let s = 0; s < spa.length;) {
    const v = lap.vAt(s), dt = 1 / 30;
    stepVehicle(vs, { type, setup, wet, dt, targetV: v, forcedV: v, kappa: spa.kappaAt(s) });
    stepTireLife(t, { type, vs, dt, wet, rate });
    s += v * dt;
  }
  return t;
}

describe('grip against wear', () => {
  it('is full when new, falls slowly, then falls off a cliff', () => {
    expect(wearGrip(0)).toBe(1);
    const early = wearGrip(0) - wearGrip(0.3);
    const late = wearGrip(0.7) - wearGrip(1);
    expect(early).toBeLessThan(0.06);
    expect(late).toBeGreaterThan(early * 3);
    for (let w = 0; w < 1; w += 0.05) expect(wearGrip(w + 0.05)).toBeLessThanOrEqual(wearGrip(w));
    expect(wearGrip(5)).toBe(wearGrip(1));
  });
});

describe('wear on a lap of Spa', () => {
  it('a set lasts a believable stint: hardest-worked tyre wears out in 12–40 laps', () => {
    for (const type of ['F1', 'F2', 'F3', 'GT']) {
      const t = lapWear(type);
      const worst = Math.max(...WHEELS.map(k => t.wear[k]));
      expect(1 / worst, type).toBeGreaterThan(12);
      expect(1 / worst, type).toBeLessThan(40);
    }
  });
  it('the four tyres wear differently, ×10 is ten times faster, rain is gentler', () => {
    const t = lapWear('F1');
    const w = WHEELS.map(k => t.wear[k]);
    expect(Math.max(...w) / Math.min(...w)).toBeGreaterThan(1.05);
    expect(lapWear('F1', { rate: 10 }).wear.FL / t.wear.FL).toBeCloseTo(10, 3);
    expect(lapWear('F1', { wet: 0.5 }).wear.FL).toBeLessThan(t.wear.FL);
  });
  it('rate 0 or a stopped car wears nothing; wear never passes 1', () => {
    expect(lapWear('GT', { rate: 0 }).wear.RL).toBe(0);
    const t = createTireLife();
    const vs = createVehicleState();
    stepVehicle(vs, { type: 'F1', setup: defaultSetup('F1'), dt: 1 / 60, targetV: 0, kappa: 0 });
    stepTireLife(t, { type: 'F1', vs, dt: 1, rate: 10 });
    expect(t.wear.FL).toBe(0);
    vs.v = 80; vs.usage = { FL: 1, FR: 1, RL: 1, RR: 1 };
    for (let i = 0; i < 5000; i++) stepTireLife(t, { type: 'F1', vs, dt: 1, rate: 10 });
    expect(t.wear.FL).toBe(1);
  });
  it('sliding over the limit wears the tyre faster', () => {
    const go = (overLimit) => {
      const t = createTireLife();
      const vs = createVehicleState();
      stepVehicle(vs, { type: 'F1', setup: defaultSetup('F1'), dt: 0, targetV: 60, forcedV: 60, kappa: 0.008 });
      vs.overLimit = overLimit;
      stepTireLife(t, { type: 'F1', vs, dt: 1, rate: 1 });
      return t.wear.FR;
    };
    expect(go(true)).toBeGreaterThan(go(false) * 2);
  });
});

describe('worn tyres in the vehicle model', () => {
  const s = defaultSetup('F1');
  const worn = { FL: 0.8, FR: 0.8, RL: 0.8, RR: 0.8 };
  it('less grip gives less cornering and a slower lap', () => {
    expect(maxLateralAccel('F1', { ...s, tireGrip: worn }, 60)).toBeLessThan(maxLateralAccel('F1', s, 60) * 0.85);
    expect(solveLap(spa, 'F1', { ...s, tireGrip: worn }).lapTime).toBeGreaterThan(solveLap(spa, 'F1', s).lapTime + 2);
  });
  it('one worn tyre shows a higher grip use on that wheel only', () => {
    const loads = wheelLoads('F1', solveAero('F1', s, 60), 0, 20);
    const a = tireUsage('F1', loads, 0, 20, false);
    const b = tireUsage('F1', loads, 0, 20, false, { FL: 0.7, FR: 1, RL: 1, RR: 1 });
    expect(b.FL).toBeCloseTo(a.FL / 0.7, 6);
    expect(b.RR).toBeCloseTo(a.RR, 9);
  });
  it('grips and the solver key follow wear in steps', () => {
    const t = createTireLife();
    expect(tireGrips(t)).toEqual({ FL: 1, FR: 1, RL: 1, RR: 1 });
    const k0 = gripKey(t);
    t.wear.FL = 0.001;
    expect(gripKey(t)).toBe(k0);
    t.wear.FL = 0.9;
    expect(gripKey(t)).not.toBe(k0);
    freshTires(t);
    expect(gripKey(t)).toBe(k0);
  });
});

describe('tyre card', () => {
  it('shows life, grip and the distance left', () => {
    const t = createTireLife();
    t.wear.FL = 0.25; t.dist = 7004 * 5;
    const c = tireCard(t, 'FL', { lapLength: 7004 });
    expect(c.title).toMatch(/front left/i);
    expect(c.life).toBe(75);
    expect(c.left).toBe('≈ 15 laps left');
    expect(tireCard(t, 'FL', {}).left).toBe('≈ 105 km left');
    expect(tireCard(t, 'RR', { lapLength: 7004 }).left).toBe('');       // no wear yet: no guess
  });
  it('says when to change the tyre', () => {
    const t = createTireLife();
    t.wear.RL = 1; t.dist = 1000;
    expect(tireCard(t, 'RL', {}).left).toMatch(/worn out/i);
  });
});

describe('telemetry shows tyre life', () => {
  it('per wheel, and 100 % without a tyre state', () => {
    const t = createTireLife();
    t.wear.FL = 0.4;
    const s = defaultSetup('F1');
    expect(telemetryView(createVehicleState(), 'F1', s, t).wheels.FL.life).toBe('60%');
    expect(telemetryView(createVehicleState(), 'F1', s).wheels.FL.life).toBe('100%');
  });
});
