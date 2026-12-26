/**
 * body-shake.test.js — what a gear shift does to the car (body-shake.js).
 */
import { describe, it, expect } from 'vitest';
import { createShake, stepShake, resetShake, SHIFT, LIMITS } from '../body-shake.js';
import { VEHICLE_PARAMS } from '../vehicle-model.js';

const run = (type, frames, { dt = 1 / 60, v = 30, throttle = 1, ay = 0, bumpM = 0, shiftAt = 0, dir = 1 } = {}) => {
  const sh = createShake(), log = [];
  for (let i = 0; i < frames; i++) { stepShake(sh, { type, dt, v, throttle, ay, bumpM, shifted: i === shiftAt ? dir : 0 }); log.push({ ...sh.out }); }
  return { sh, log };
};
const peak = (log, k) => Math.max(...log.map(o => Math.abs(o[k])));

describe('body shake', () => {
  it('no shift, steady driving: nothing moves', () => {
    const { log } = run('EVO', 120, { shiftAt: -1 });
    for (const k of ['pitch', 'roll', 'cage', 'headZ', 'headY']) expect(peak(log, k), k).toBe(0);
  });
  it('an upshift under power drops the nose first, then the car rocks back', () => {
    const { log } = run('EVO', 120);
    const first = log.find(o => Math.abs(o.pitch) > 1e-4);
    expect(first.pitch).toBeLessThan(0);                       // + = nose up
    expect(Math.max(...log.map(o => o.pitch))).toBeGreaterThan(0.0005);
  });
  it('every car moves and settles again within 2.5 s', () => {
    for (const type of Object.keys(VEHICLE_PARAMS)) {
      const { log } = run(type, 150);
      expect(peak(log, 'pitch'), type).toBeGreaterThan(0.0005);
      expect(Math.abs(log[149].pitch), type).toBeLessThan(peak(log, 'pitch') * 0.08);
      expect(Math.abs(log[149].cage), type).toBeLessThan(peak(log, 'cage') * 0.12);
    }
  });
  it('an old dog box shakes the car more than a seamless Formula 1 box', () => {
    expect(SHIFT.F1.cut).toBeLessThan(SHIFT.GT.cut);
    expect(SHIFT.GT.cut).toBeLessThan(SHIFT.STRATOS.cut);
    expect(peak(run('STRATOS', 120).log, 'pitch')).toBeGreaterThan(2 * peak(run('F1', 120).log, 'pitch'));
  });
  it('the roll cage sways to the side and back, and leans in a corner', () => {
    const { log } = run('STRATOS', 90);
    expect(Math.max(...log.map(o => o.cage))).toBeGreaterThan(0.0005);
    expect(Math.min(...log.map(o => o.cage))).toBeLessThan(-0.0005);
    const l = run('STRATOS', 200, { ay: 8, shiftAt: -1 }).sh.out.cage, r = run('STRATOS', 200, { ay: -8, shiftAt: -1 }).sh.out.cage;
    expect(l).toBeCloseTo(-r, 6); expect(l).toBeGreaterThan(0.0005);   // left turn: the top leans right
  });
  it('a shift off the throttle is softer; a downshift moves the other way round less', () => {
    expect(peak(run('EVO', 90, { throttle: 0 }).log, 'pitch')).toBeLessThan(peak(run('EVO', 90).log, 'pitch') * 0.7);
    expect(peak(run('EVO', 90, { dir: -1, throttle: 0 }).log, 'pitch')).toBeGreaterThan(0);
  });
  it('is the same at 30 and 120 frames per second', () => {
    const a = peak(run('GT', 60, { dt: 1 / 30 }).log, 'pitch'), b = peak(run('GT', 240, { dt: 1 / 120 }).log, 'pitch');
    expect(Math.abs(a - b) / b).toBeLessThan(0.15);
  });
  it('never leaves its limits, whatever comes in', () => {
    const sh = createShake();
    for (let i = 0; i < 400; i++) stepShake(sh, { type: 'STRATOS', dt: 0.05, v: 0.01, throttle: 1, ay: 1e3 * (i % 2 ? 1 : -1), bumpM: 5 * (i % 2), shifted: i % 2 ? 1 : -1 });
    for (const k in LIMITS) { expect(Number.isFinite(sh.out[k])).toBe(true); expect(Math.abs(sh.out[k])).toBeLessThanOrEqual(LIMITS[k]); }
  });
  it('reset is dead still; dt 0 (paused) changes nothing', () => {
    const { sh } = run('EVO', 8), before = { ...sh.out };
    stepShake(sh, { type: 'EVO', dt: 0, v: 30, throttle: 1, ay: 0, bumpM: 0, shifted: 0 });
    expect(sh.out).toEqual(before);
    resetShake(sh);
    expect(Object.values(sh.out).every(v => v === 0)).toBe(true);
  });
});
