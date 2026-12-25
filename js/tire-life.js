/**
 * tire-life.js — how the four tyres wear (pure, no THREE / DOM).
 *
 * Wear follows the work done at the contact patch: the metres driven, the
 * load on the tyre and how much of its grip is in use. So the outside tyres
 * of the long corners go first, a driven rear axle suffers on exits, and a
 * slide costs far more than a clean corner.
 *
 * The rate constants are set so a set lasts about one race stint of Spa.
 * They are representative for each class, not tyre-maker data. There is no
 * temperature model.
 */
import { G, getVehicleParams, wetLevel } from './vehicle-model.js';

export const WHEELS = ['FL', 'FR', 'RL', 'RR'];
export const WEAR_RATES = { off: 0, real: 1, fast: 10 };

/** Wear per metre at full grip use and static load. */
export const WEAR_PER_M = { F1: 0.85e-5, F2: 1.12e-5, F3: 1.3e-5, GT: 1.08e-5, STRATOS: 1.4e-5, EVO: 1.4e-5 };
const SLIDE_FACTOR = 4;    // over the grip limit the tread is torn, not rolled

const CLIFF = 0.7;         // wear at which grip starts to fall quickly

/** Grip multiplier: −8 % by the cliff, then down to 0.65 when worn out. */
export function wearGrip(wear) {
  const w = Math.min(1, Math.max(0, wear));
  return w <= CLIFF ? 1 - 0.08 * (w / CLIFF) : 0.92 - 0.27 * ((w - CLIFF) / (1 - CLIFF));
}

const zero = () => ({ FL: 0, FR: 0, RL: 0, RR: 0 });

export function createTireLife() {
  // base + dist: wear and metres since the rate last changed (for "laps left").
  return { wear: zero(), base: zero(), dist: 0 };
}

export function freshTires(t) {
  return Object.assign(t, createTireLife());
}

/** Restart the "distance left" estimate, e.g. after the wear rate changes. */
export function rebaseEstimate(t) {
  t.base = { ...t.wear };
  t.dist = 0;
  return t;
}

/** Add one frame of wear. `vs` is the stepped vehicle state. */
export function stepTireLife(t, { type, vs, dt, wet = false, rate = 1 }) {
  if (!(dt > 0) || !(vs.v > 0.1) || !vs.usage || !vs.loads) return t;
  const ds = vs.v * dt;
  t.dist += ds;
  const fz0 = getVehicleParams(type).mass * G / 4;
  const k = (WEAR_PER_M[type] ?? WEAR_PER_M.F1) * rate * ds
    * (vs.overLimit ? SLIDE_FACTOR : 1) * (1 - 0.5 * wetLevel(wet));
  for (const w of WHEELS) {
    const u = Math.min(1.2, vs.usage[w]);
    t.wear[w] = Math.min(1, t.wear[w] + k * (0.03 + u * u) * (vs.loads[w] / fz0));
  }
  return t;
}

/** Per-wheel grip multipliers for vehicle-model.js (setup.tireGrip). */
export function tireGrips(t) {
  const out = {};
  for (const w of WHEELS) out[w] = wearGrip(t.wear[w]);
  return out;
}

/** Changes only when some tyre lost another 2 % of grip: when to re-solve a lap. */
export function gripKey(t) {
  return WHEELS.map(w => Math.ceil(wearGrip(t.wear[w]) * 50 - 1e-9)).join('/');
}

const NAMES = { FL: 'Front left', FR: 'Front right', RL: 'Rear left', RR: 'Rear right' };

/** Green (new) → red (worn out). */
export function lifeColor(wear) {
  return `hsl(${Math.round(130 * (1 - Math.min(1, Math.max(0, wear))))}, 85%, 50%)`;
}

/** Everything the tyre card shows. `left` is empty until there is wear to judge by. */
export function tireCard(t, wheel, { lapLength = 0 } = {}) {
  const wear = t.wear[wheel];
  const used = wear - t.base[wheel];
  let left = '';
  if (wear >= 1) left = 'worn out: fit new tyres';
  else if (used > 1e-4 && t.dist > 200) {
    const m = (1 - wear) * t.dist / used;
    left = lapLength > 0 ? `≈ ${Math.round(m / lapLength)} laps left` : `≈ ${Math.round(m / 1000)} km left`;
  }
  return {
    title: `${NAMES[wheel]} tyre`,
    life: Math.round((1 - wear) * 100),
    grip: Math.round(wearGrip(wear) * 100),
    color: lifeColor(wear),
    left,
  };
}
