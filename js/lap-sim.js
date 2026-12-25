/**
 * lap-sim.js — quasi-steady-state lap-time simulation (pure).
 *
 * The classic three-pass method used for first-order lap simulation:
 *   1. corner limit   v_lim(s): the fastest the tyres + downforce can hold
 *                     the local curvature;
 *   2. forward pass   accelerate from each point as hard as power, traction
 *                     and what is left of the friction circle allow;
 *   3. backward pass  brake as late as the tyres allow into each limit.
 * The lap is periodic, so the passes run twice around to converge the
 * start/finish speed. Gradient adds −g·grade to the longitudinal balance.
 */
import { withSurface } from './rally-surface.js';
import { BUCKETS, headingBucket, relativeWind } from './wind.js';
import {
  G, cornerSpeedLimit, longAccel, maxLateralAccel, topSpeed,
} from './vehicle-model.js';

const V_MIN = 8;   // m/s floor — keeps Σds/v finite through a hairpin apex

/**
 * @returns {{v:Float64Array, vLim:Float64Array, step:number, length:number,
 *            lapTime:number, vMax:number, vMin:number, vAt:(s:number)=>number}}
 */
export function solveLap(circuit, type, setup, wet = false, wind = null, surface = null) {
  const N = circuit.count;
  const ds = circuit.step;
  // Wind: the lap is cut into heading sectors, each with its own air speed
  // and yaw. Without wind there is one sector and nothing else changes.
  const vFloor = surface ? 1.5 : V_MIN;   // deep mud is slower than any asphalt hairpin
  const windy = wind?.speedKmh > 0;
  // Surface: every wind sector exists once per road surface (rally tracks).
  const nS = surface ? surface.states.length : 1;
  const sector = new Uint16Array(N);
  if (windy) for (let i = 0; i < N; i++) sector[i] = headingBucket(circuit.bearingAt(i * ds));
  if (surface) for (let i = 0; i < N; i++) sector[i] = sector[i] * nS + surface.index[i];
  const windSetups = windy
    ? Array.from({ length: BUCKETS }, (_, b) => ({ ...setup, ...relativeWind(wind, b * 2 * Math.PI / BUCKETS) }))
    : [setup];
  const setups = surface ? windSetups.flatMap(w => surface.states.map(st => withSurface(w, st))) : windSetups;
  const vCeil = setups.map(s => Math.min(110, topSpeed(type, s)));
  const SECT = 1e6;   // memo-key stride between sectors

  // 1 — corner limits (memoised on bucketed |κ|: thousands of points share
  //     a few hundred distinct radii).
  const memo = new Map();
  const vLim = new Float64Array(N);
  const grade = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const k = Math.abs(circuit.kappa[i]);
    const key = Math.round(k * 4000), b = sector[i];
    let vl = memo.get(key + b * SECT);
    if (vl === undefined) {
      vl = key === 0 ? vCeil[b] : Math.min(vCeil[b], cornerSpeedLimit(type, setups[b], key / 4000, wet));
      memo.set(key + b * SECT, vl);
    }
    vLim[i] = Math.max(vFloor, vl);
    grade[i] = circuit.gradeAt(i * ds);
  }

  // Friction-circle share left for longitudinal force at speed v on κ.
  const ayMemo = new Map();
  const ayMax = (v, b) => {
    const key = Math.round(v);
    let a = ayMemo.get(key + b * SECT);
    if (a === undefined) { a = maxLateralAccel(type, setups[b], key, wet); ayMemo.set(key + b * SECT, a); }
    return a;
  };
  const longShare = (v, i) => {
    const u = Math.min(1, (v * v * Math.abs(circuit.kappa[i])) / Math.max(ayMax(v, sector[i]), 1e-6));
    return Math.sqrt(Math.max(0, 1 - u * u));
  };
  const accMemo = new Map(), brkMemo = new Map();
  const accel = (v, b) => {
    const key = Math.round(v * 2);
    let a = accMemo.get(key + b * SECT);
    if (a === undefined) { a = longAccel(type, setups[b], key / 2, 1, 0, wet); accMemo.set(key + b * SECT, a); }
    return a;
  };
  const brake = (v, b) => {
    const key = Math.round(v * 2);
    let a = brkMemo.get(key + b * SECT);
    if (a === undefined) { a = -longAccel(type, setups[b], key / 2, 0, 1, wet); brkMemo.set(key + b * SECT, a); }
    return a;
  };

  const v = Float64Array.from(vLim);
  for (let pass = 0; pass < 2; pass++) {
    // 2 — forward (acceleration)
    for (let j = 0; j < N; j++) {
      const i = j, nx = (j + 1) % N;
      const a = accel(v[i], sector[i]) * longShare(v[i], i) - G * grade[i];
      const vn = Math.sqrt(Math.max(vFloor * vFloor, v[i] * v[i] + 2 * a * ds));
      if (vn < v[nx]) v[nx] = Math.max(vFloor, vn);
    }
    // 3 — backward (braking)
    for (let j = N - 1; j >= 0; j--) {
      const i = j, nx = (j + 1) % N;
      const a = brake(v[nx], sector[nx]) * longShare(v[nx], nx) + G * grade[i];
      const vp = Math.sqrt(Math.max(vFloor * vFloor, v[nx] * v[nx] + 2 * Math.max(a, 0.5) * ds));
      if (vp < v[i]) v[i] = vp;
    }
  }

  let lapTime = 0, vMax = 0, vMin = Infinity;
  for (let i = 0; i < N; i++) {
    const a = v[i], b = v[(i + 1) % N];
    lapTime += ds / (0.5 * (a + b));
    if (a > vMax) vMax = a;
    if (a < vMin) vMin = a;
  }

  const length = circuit.length;
  return {
    v, vLim, step: ds, length, lapTime, vMax, vMin,
    vAt(sIn) {
      const f = (((sIn % length) + length) % length) / ds;
      const i = Math.floor(f), t = f - i;
      return v[i % N] * (1 - t) + v[(i + 1) % N] * t;
    },
  };
}

/** 106.3 → "1:46.300" */
export function formatLapTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '–:––.–––';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
