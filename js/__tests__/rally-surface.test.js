import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { VEHICLE_PARAMS, defaultSetup, longAccel, maxLateralAccel, solveAero, topSpeed, stepVehicle, createVehicleState, tireUsage, wheelLoads } from '../vehicle-model.js';
import { surfaceState, buildSurfaceMap, withSurface, TYRE_GRIP } from '../rally-surface.js';
import { buildCircuit } from '../circuit.js';
import { solveLap } from '../lap-sim.js';
import { HOLJES } from '../circuits/holjes-data.js';
import { SPA } from '../circuits/spa-data.js';
import { POWERTRAIN } from '../powertrain.js';
import { VOICES } from '../engine-audio.js';
import { WEAR_PER_M } from '../tire-life.js';

const CARS = ['F1', 'F2', 'F3', 'GT', 'STRATOS', 'EVO'];
const holjes = buildCircuit(HOLJES, 4);
const lap = (type, cond, wet = false) => {
  const setup = defaultSetup(type);
  return solveLap(holjes, type, setup, wet, null, buildSurfaceMap(holjes, cond, type, wet));
};
const DEF = { gravel: 0.4, mud: 0, mix: 'real' };

describe('every selectable car has its own entry (no silent F1 fallback)', () => {
  const html = readFileSync('index.html', 'utf8');
  const types = [...html.matchAll(/class="car-btn[^"]*" data-car="(\w+)"/g)].map(m => m[1]);
  const src = (f) => readFileSync(`js/${f}`, 'utf8');
  it('the buttons are the six cars', () => expect(types).toEqual(CARS));
  it.each(CARS)('%s', (t) => {
    for (const table of [VEHICLE_PARAMS, POWERTRAIN, VOICES, WEAR_PER_M]) expect(table[t]).toBeTruthy();
    expect(TYRE_GRIP[VEHICLE_PARAMS[t].tyre]).toBeTruthy();
    expect(src('cars.js')).toMatch(new RegExp(`\\b${t}: \\{ label:`));
    if (t !== 'F1' && t !== 'GT') for (const f of ['effects.js', 'cfd-effect.js']) expect(src(f)).toMatch(new RegExp(`\\b${t}\\b`));
  });
});

describe('surface rules', () => {
  const loose = (type, g, m, wet) => surfaceState('gravel', { gravel: g, mud: m }, type, wet);
  it.each(CARS)('%s: more mud or more loose gravel never adds grip', (t) => {
    for (let g = 0; g <= 1; g += 0.25) for (let m = 0; m < 1; m += 0.1) {
      expect(loose(t, g, m + 0.1).grip).toBeLessThanOrEqual(loose(t, g, m).grip + 1e-9);
      expect(loose(t, Math.min(1, g + 0.25), m).grip).toBeLessThanOrEqual(loose(t, g, m).grip + 1e-9);
    }
  });
  it('slicks keep far less of their grip on gravel than rally tyres', () => {
    expect(loose('F1', 0.4, 0).grip).toBeLessThan(0.5 * loose('EVO', 0.4, 0).grip);
  });
  it('clean asphalt changes nothing', () => {
    const s = surfaceState('asphalt', { gravel: 1, mud: 1 }, 'F1');
    expect(s).toMatchObject({ grip: 1, roll: 0, roughMm: 0 });
    const setup = defaultSetup('F1');
    expect(maxLateralAccel('F1', withSurface(setup, s), 50)).toBe(maxLateralAccel('F1', setup, 50));
    expect(longAccel('F1', withSurface(setup, s), 50, 1, 0)).toBe(longAccel('F1', setup, 50, 1, 0));
  });
  it('asphalt just after gravel is dirty and cleans itself within 50 m', () => {
    const map = buildSurfaceMap(holjes, DEF, 'F1');
    const [end] = HOLJES.surfaces.find(([, k], i) => k === 'asphalt' && i > 0);
    expect(map.at(end + 4).grip).toBeLessThan(0.9);
    expect(map.at(end + 4).kind).toBe('asphalt');
    const clean = Math.max(...map.states.map(s => s.grip));
    expect(clean).toBe(1);
  });
  it('ALL GRAVEL leaves no asphalt', () => {
    expect(buildSurfaceMap(holjes, { ...DEF, mix: 'all' }, 'GT').states.every(s => s.kind !== 'asphalt')).toBe(true);
  });
  it.each(CARS)('%s pulls away on the steepest hill, in the deepest mud, in a storm', (t) => {
    const setup = withSurface(defaultSetup(t), loose(t, 1, 1, 1));
    let steep = 0;
    for (let s = 0; s < holjes.length; s += 4) steep = Math.max(steep, holjes.gradeAt(s));
    const vs = createVehicleState();
    for (let i = 0; i < 200; i++) stepVehicle(vs, { type: t, setup, dt: 0.05, wet: 1, targetV: 0, kappa: 0, grade: steep, pedals: { throttle: 1, brake: 0 } });
    expect(vs.v).toBeGreaterThan(0.4);      // slicks only crawl, but nobody is stuck
  });
});

describe('a Formula 1 car on a rally road', () => {
  const st = (g, m) => surfaceState('gravel', { gravel: g, mud: m }, 'F1');
  it('spins its rear wheels: gravel traction is a fraction of asphalt', () => {
    const s = defaultSetup('F1');
    expect(longAccel('F1', withSurface(s, st(0.4, 0)), 15, 1, 0)).toBeLessThan(0.4 * longAccel('F1', s, 15, 1, 0));
  });
  it('the 35 mm floor hits deep ruts; a raised floor hits less', () => {
    const low = withSurface(defaultSetup('F1'), st(1, 1));
    const high = withSurface({ ...defaultSetup('F1'), rideHeightMm: 70 }, st(1, 1));
    expect(solveAero('F1', low, 25).strike).toBeGreaterThan(0.15);
    expect(solveAero('F1', high, 25).strike).toBeLessThan(solveAero('F1', low, 25).strike);
  });
  it('hits cost downforce', () => {
    const s = defaultSetup('F1');
    expect(solveAero('F1', withSurface(s, st(1, 1)), 40).downforce).toBeLessThan(0.95 * solveAero('F1', s, 40).downforce);
  });
  it('the rally cars never hit their floor on gravel', () => {
    for (const t of ['STRATOS', 'EVO']) {
      expect(solveAero(t, withSurface(defaultSetup(t), surfaceState('gravel', { gravel: 1, mud: 0.5 }, t)), 40).strike).toBe(0);
    }
  });
  it('stiff springs lose more tyre contact on bumps than soft ones', () => {
    const loss = (t) => {
      const s = defaultSetup(t);
      return maxLateralAccel(t, { ...s, roughMm: 11 }, 20) / maxLateralAccel(t, s, 20);
    };
    expect(loss('F1')).toBeLessThan(loss('EVO') - 0.05);
  });
});

describe('four-wheel drive', () => {
  it('the Evo IV drives all four tyres, the others only the rear', () => {
    const loads = wheelLoads('EVO', null, 0, 0);
    expect(tireUsage('EVO', loads, 3, 0).FL).toBeGreaterThan(0);
    expect(tireUsage('STRATOS', wheelLoads('STRATOS', null, 0, 0), 3, 0).FL).toBe(0);
  });
  it('leaves a gravel corner harder than the rear-drive Stratos', () => {
    const a = (t) => longAccel(t, withSurface(defaultSetup(t), surfaceState('gravel', { gravel: 0.8, mud: 0 }, t)), 8, 1, 0);
    expect(a('EVO')).toBeGreaterThan(1.2 * a('STRATOS'));
  });
  it('short rally gears limit the top speed', () => {
    for (const t of ['STRATOS', 'EVO']) expect(topSpeed(t, defaultSetup(t)) * 3.6).toBeLessThan(230);
  });
});

describe('Höljes lap', () => {
  it('has the published size and the mapped surfaces', () => {
    expect(holjes.length).toBeGreaterThan(1170);
    expect(holjes.length).toBeLessThan(1230);
    let loose = 0, n = 0, lo = Infinity, hi = -Infinity;
    for (let s = 0; s < holjes.length; s += 2) {
      n++; if (holjes.surfaceAt(s) === 'gravel') loose++;
      lo = Math.min(lo, holjes.elevationAt(s)); hi = Math.max(hi, holjes.elevationAt(s));
      expect(Math.abs(holjes.gradeAt(s))).toBeLessThan(0.12);
    }
    expect(loose / n).toBeGreaterThan(0.28);
    expect(loose / n).toBeLessThan(0.42);
    expect(hi - lo).toBeGreaterThan(7);
  });
  it('more mud makes every car slower', () => {
    for (const t of CARS) expect(lap(t, { ...DEF, mud: 1 }).lapTime).toBeGreaterThan(lap(t, DEF).lapTime);
  });
  it('the surface map does not touch a lap without loose road', () => {
    const spa = buildCircuit({ ...SPA, racingLine: false }, 20), s = defaultSetup('GT');
    expect(buildSurfaceMap(spa, DEF, 'GT')).toBe(null);
    expect(solveLap(spa, 'GT', s, false, null, null).lapTime).toBe(solveLap(spa, 'GT', s).lapTime);
  });
});
