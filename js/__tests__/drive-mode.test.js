import { describe, it, expect } from 'vitest';
import {
  createDriveState, stepPedals, stepRunWide, surfaceAt, surfaceDrag, SURFACE, nextCorner, easeBack, PEDAL_KEYS,
} from '../drive-mode.js';
import {
  createPowertrainState, stepPowertrain, requestShift, manualPower, getPowertrain, rpmInGearAt,
} from '../powertrain.js';
import { createVehicleState, stepVehicle, defaultSetup, longAccel, topSpeed } from '../vehicle-model.js';

const DT = 1 / 60;

describe('pedals', () => {
  it('ramp up under a held key and release faster than they press', () => {
    const d = createDriveState();
    stepPedals(d, { throttle: true, brake: false }, DT);
    expect(d.throttle).toBeGreaterThan(0);
    expect(d.throttle).toBeLessThan(0.3);
    for (let i = 0; i < 60; i++) stepPedals(d, { throttle: true, brake: false }, DT);
    expect(d.throttle).toBe(1);
    for (let i = 0; i < 12; i++) stepPedals(d, { throttle: false, brake: false }, DT);
    expect(d.throttle).toBe(0);
  });
  it('the brake wins when both are held', () => {
    const d = createDriveState();
    for (let i = 0; i < 60; i++) stepPedals(d, { throttle: true, brake: true }, DT);
    expect(d.throttle).toBe(0);
    expect(d.brake).toBe(1);
  });
  it('a zero dt changes nothing', () => {
    const d = createDriveState();
    stepPedals(d, { throttle: true }, 0);
    expect(d.throttle).toBe(0);
  });
  it('key map covers WASD-style keys and arrows', () => {
    expect(PEDAL_KEYS.w).toBe('throttle');
    expect(PEDAL_KEYS.arrowup).toBe('throttle');
    expect(PEDAL_KEYS.s).toBe('brake');
    expect(PEDAL_KEYS.arrowdown).toBe('brake');
  });
});

describe('stepVehicle with driver pedals', () => {
  const base = { type: 'F1', setup: defaultSetup('F1'), dt: DT, targetV: 0, kappa: 0 };
  it('full throttle accelerates to near top speed and ignores the speed target', () => {
    const vs = createVehicleState();
    for (let i = 0; i < 60 * 60; i++) stepVehicle(vs, { ...base, pedals: { throttle: 1, brake: 0 } });
    const top = topSpeed('F1', base.setup);
    expect(vs.v).toBeGreaterThan(top * 0.95);
    expect(vs.v).toBeLessThanOrEqual(top * 1.001);
    expect(vs.throttle).toBe(1);
  });
  it('the brake stops the car and never drives it backwards', () => {
    const vs = createVehicleState(); vs.v = 80;
    for (let i = 0; i < 60 * 8; i++) stepVehicle(vs, { ...base, pedals: { throttle: 0, brake: 1 } });
    expect(vs.v).toBe(0);
  });
  it('coasting rolls to a stop', () => {
    const vs = createVehicleState(); vs.v = 10;
    for (let i = 0; i < 60 * 20; i++) stepVehicle(vs, { ...base, pedals: { throttle: 0, brake: 0 } });
    expect(vs.v).toBe(0);
  });
  it('a corner that uses the grip leaves less for the brakes', () => {
    const run = (kappa) => {
      const vs = createVehicleState(); vs.v = 50;
      stepVehicle(vs, { ...base, kappa, pedals: { throttle: 0, brake: 1 } });
      return -vs.ax;
    };
    expect(run(1 / 110)).toBeLessThan(run(0) * 0.85);
  });
  it('flags the car over the limit when it arrives too fast', () => {
    const vs = createVehicleState(); vs.v = 80;
    stepVehicle(vs, { ...base, kappa: 1 / 40, pedals: { throttle: 1, brake: 0 } });
    expect(vs.overLimit).toBe(true);
  });
  it('extraDecel (grass, wall) slows the car', () => {
    const go = (extraDecel) => {
      const vs = createVehicleState(); vs.v = 40;
      stepVehicle(vs, { ...base, extraDecel, pedals: { throttle: 0, brake: 0 } });
      return vs.v;
    };
    expect(go(6)).toBeLessThan(go(0) - 0.05);
  });
  it('gripShare scales brakes, not drag', () => {
    const s = base.setup;
    const full = longAccel('F1', s, 60, 0, 1);
    const half = longAccel('F1', s, 60, 0, 1, false, 0.5);
    const drag = longAccel('F1', s, 60, 0, 0);
    expect(half - drag).toBeCloseTo((full - drag) / 2, 6);
  });
});

describe('running wide', () => {
  const road = { edge: 5.5, wall: 11.2 };
  const run = (st, inp, secs) => { for (let i = 0; i < secs * 60; i++) stepRunWide(st, { road, center: 0, dt: DT, ...inp }); return st; };
  it('stays on line under the limit', () => {
    const st = run(createDriveState(), { v: 50, kappa: 0.005, ayMax: 40 }, 3);
    expect(st.x).toBe(0);
  });
  it('too fast in a LEFT turn slides to the RIGHT (outside), and mirrored', () => {
    const l = run(createDriveState(), { v: 60, kappa: 0.015, ayMax: 40 }, 0.6);
    const r = run(createDriveState(), { v: 60, kappa: -0.015, ayMax: 40 }, 0.6);
    expect(l.x).toBeGreaterThan(0.5);
    expect(r.x).toBeCloseTo(-l.x, 9);
  });
  it('comes back to the line, without overshoot, once the speed is right', () => {
    const st = run(createDriveState(), { v: 60, kappa: 0.015, ayMax: 40 }, 0.6);
    let min = Infinity;
    for (let i = 0; i < 60 * 8; i++) {
      stepRunWide(st, { road, center: 0, dt: DT, v: 40, kappa: 0, ayMax: 40 });
      min = Math.min(min, st.x);
    }
    expect(Math.abs(st.x)).toBeLessThan(0.05);
    expect(min).toBeGreaterThan(-0.3);
  });
  it('the wall stops the slide and costs speed once per hit', () => {
    const st = createDriveState();
    let hits = 0;
    for (let i = 0; i < 180; i++) {
      stepRunWide(st, { road, center: 0, dt: DT, v: 80, kappa: 0.02, ayMax: 30 });
      if (st.hitWall) hits++;
    }
    expect(st.x).toBeLessThanOrEqual(11.2);
    expect(hits).toBe(1);
  });
  it('a stationary car does not move sideways', () => {
    const st = createDriveState(); st.x = 3;
    stepRunWide(st, { road, center: 0, dt: DT, v: 0, kappa: 0, ayMax: 20 });
    expect(st.x).toBe(3);
  });
  it('surface is judged from the ROAD CENTRE, not from the racing line', () => {
    expect(surfaceAt(0, 0, road)).toBe('road');
    expect(surfaceAt(4, 0, road)).toBe('road');
    expect(surfaceAt(4, -3, road)).toBe('grass');     // centre is 3 m to the left
    expect(surfaceAt(6, 3, road)).toBe('road');
    expect(SURFACE.grass.grip).toBeLessThan(SURFACE.road.grip);
    expect(SURFACE.grass.drag).toBeGreaterThan(SURFACE.road.drag);
  });
  it('easeBack removes the offset when drive mode ends', () => {
    const st = createDriveState(); st.x = 5; st.vx = 2;
    for (let i = 0; i < 60 * 6; i++) easeBack(st, DT);
    expect(st.x).toBe(0);
    expect(st.vx).toBe(0);
  });
});

describe('nextCorner', () => {
  const plan = { length: 1000, vAt: (s) => { const m = ((s % 1000) + 1000) % 1000; return m > 300 && m < 340 ? 20 : 80; } };
  it('finds the apex speed and the distance to it', () => {
    const c = nextCorner(plan, 100);
    expect(c.v).toBe(20);
    expect(c.dist).toBeGreaterThanOrEqual(200);
    expect(c.dist).toBeLessThanOrEqual(220);
  });
  it('is null on an open straight, and works over the start line', () => {
    expect(nextCorner(plan, 400, 300)).toBe(null);
    expect(nextCorner(plan, 900, 600).dist).toBeGreaterThanOrEqual(400);
    expect(nextCorner(null, 0)).toBe(null);
  });
});

describe('manual gearbox', () => {
  it('holds the gear the driver picked, where the automatic would change it', () => {
    const st = createPowertrainState();
    st.manual = true; st.gear = 2;
    stepPowertrain(st, 'F1', 200, 1);
    expect(st.gear).toBe(2);
    expect(st.rpm).toBe(getPowertrain('F1').limit);
    st.manual = false;
    stepPowertrain(st, 'F1', 200, 1);
    expect(st.gear).toBeGreaterThan(2);
  });
  it('a shift is one step, reports the shift once, and refuses to over-rev', () => {
    const st = createPowertrainState();
    st.manual = true; st.gear = 4;
    expect(requestShift(st, 'F1', 1, 200)).toBe(true);
    stepPowertrain(st, 'F1', 200, 1);
    expect(st.gear).toBe(5);
    expect(st.shifted).toBe(1);
    stepPowertrain(st, 'F1', 200, 1);
    expect(st.shifted).toBe(0);
    st.gear = 3;
    expect(requestShift(st, 'F1', -1, 175)).toBe(false);
    expect(st.gear).toBe(3);
    expect(requestShift(st, 'F1', -1, 100)).toBe(true);
    st.gear = 8;
    expect(requestShift(st, 'F1', 1, 300)).toBe(false);
  });
  it('neutral pulls away in first', () => {
    const st = createPowertrainState();
    st.manual = true;
    stepPowertrain(st, 'F1', 0, 1);
    expect(st.gear).toBe(1);
  });
  it('power is full near the shift point, weak at low revs, cut on the limiter', () => {
    const at = (r) => manualPower('F1', 5, r * getPowertrain('F1').vGear[4]);
    expect(at(1)).toBeCloseTo(1, 2);
    expect(at(0.5)).toBeLessThan(0.8);
    expect(at(0.3)).toBeLessThan(at(0.5));
    const over = getPowertrain('F1').limit / getPowertrain('F1').shift + 0.01;
    expect(rpmInGearAt('F1', 5, over * getPowertrain('F1').vGear[4])).toBeGreaterThan(getPowertrain('F1').limit);
    expect(at(over)).toBe(0);
  });
});

describe('getting off the grass', () => {
  it('full throttle always pulls every car back out, even in a storm', () => {
    for (const type of ['F1', 'F2', 'F3', 'GT']) {
      const vs = createVehicleState();
      const g = SURFACE.grass.grip;
      const setup = { ...defaultSetup(type), tireGrip: { FL: g, FR: g, RL: g, RR: g } };
      const d = { ...createDriveState(), surface: 'grass' };
      for (let i = 0; i < 60 * 10; i++) {
        stepVehicle(vs, { type, setup, wet: 1, dt: DT, targetV: 0, kappa: 0, pedals: { throttle: 1, brake: 0 }, extraDecel: surfaceDrag(d, vs.v, false) });
      }
      expect(vs.v, type).toBeGreaterThan(5);
    }
  });
});
