/**
 * rally-surface.js — what the road is made of, metre by metre (pure).
 *
 * One answer for everybody: physics, lap solver, picture, dust and HUD all
 * read surfaceState(), so the scene cannot differ from the controls.
 *
 * conditions = { gravel: 0..1 hard and swept → deep and loose,
 *                mud:    0..1 dry → deep,
 *                mix:    'real' | 'all' (whole lap loose, not the real track) }
 *
 * The numbers are ESTIMATES, tuned for a believable order between cars.
 * There is no published grip figure for a Formula 1 slick on gravel.
 */
import { getVehicleParams, wetGripFactor, wetLevel } from './vehicle-model.js';

/** Share of its dry-asphalt grip a tyre keeps. A slick has no edges to dig
 *  with: it floats on the stones. A gravel tyre cuts down to the hard base. */
export const TYRE_GRIP = {
  slick: { hard: 0.30, loose: 0.22, damp: 0.20, deep: 0.13, dirt: 0.35 },
  semi:  { hard: 0.42, loose: 0.33, damp: 0.26, deep: 0.16, dirt: 0.25 },
  rally: { hard: 0.70, loose: 0.60, damp: 0.50, deep: 0.35, dirt: 0.15 },
};
/** Slide angle [deg] each tyre works at on loose ground (what the eye sees). */
export const SLIDE_DEG = { slick: 5, semi: 8, rally: 17 };

const CARRY_M = 45;        // m of asphalt that stay dirty after a loose stretch
const CARRY_STEPS = 6;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * @param {'asphalt'|'gravel'} base  what the map says
 * @param {number} carry  0..1 dirt carried onto asphalt by the cars
 * @returns {{kind, grip, roll, roughMm, dust, mud}} grip = multiplier on dry
 *   asphalt; roll = extra rolling drag [m/s²]; roughMm = rms road roughness;
 *   dust / mud = 0..1, how much of each the tyres throw up
 */
export function surfaceState(base, cond, type, wet = false, carry = 0) {
  const k = TYRE_GRIP[getVehicleParams(type).tyre] ?? TYRE_GRIP.slick;
  const g = clamp01(cond.gravel), w = wetLevel(wet);
  if (base !== 'gravel') {
    const c = carry * Math.max(0.3, g, cond.mud);
    return { kind: 'asphalt', grip: 1 - k.dirt * c, roll: 0.1 * c, roughMm: 0, dust: 0.25 * c * (1 - cond.mud) * (1 - w), mud: 0.3 * c * cond.mud };
  }
  const m = clamp01(cond.mud + 0.3 * w);                       // rain turns the surface to mud
  const dry = lerp(k.hard, k.loose, g);
  const grip = m <= 0.4 ? lerp(dry, k.damp, m / 0.4) : lerp(k.damp, k.deep, (m - 0.4) / 0.6);
  // The vehicle model also applies its wet-ASPHALT factor. Water costs loose
  // ground much less (its effect is the mud above), so take most of it back.
  const wetBack = wetGripFactor(0.3 * w) / wetGripFactor(w);
  return {
    kind: m > 0.35 ? 'mud' : 'gravel',
    grip: grip * wetBack,
    roll: lerp(lerp(0.2, 0.9, g), 1.8, m),
    roughMm: 6 + 5 * g + 8 * m,
    dust: clamp01((0.35 + 0.65 * g) * (1 - 2.5 * m)),
    mud: m,
  };
}

/** A setup as it runs on this surface (vehicle-model.js reads the fields). */
export function withSurface(setup, st) {
  if (!st) return setup;
  const t = setup.tireGrip, tireGrip = {};
  for (const k of ['FL', 'FR', 'RL', 'RR']) tireGrip[k] = (t?.[k] ?? 1) * st.grip;
  return { ...setup, tireGrip, roll: st.roll, roughMm: st.roughMm };
}

/**
 * The surface along a circuit: a few distinct states plus an index per
 * sample, so the lap solver can memoise. null when the circuit has no loose
 * road (nothing changes there).
 */
export function buildSurfaceMap(circuit, cond, type, wet = false) {
  if (!circuit?.surfaces) return null;
  const N = circuit.count, L = circuit.length;
  const index = new Uint8Array(N);
  if (cond.mix === 'all') {
    const only = surfaceState('gravel', cond, type, wet);
    return { states: [only], index, at: () => only, looseAt: () => true };
  }
  const states = [surfaceState('asphalt', cond, type, wet), surfaceState('gravel', cond, type, wet)];
  for (let i = 1; i <= CARRY_STEPS; i++) states.push(surfaceState('asphalt', cond, type, wet, i / CARRY_STEPS));
  const idxAt = (s) => {
    if (circuit.surfaceAt(s) === 'gravel') return 1;
    for (let d = 0; d < CARRY_M; d += 3) {
      if (circuit.surfaceAt(s - d) === 'gravel') return 1 + Math.ceil((1 - d / CARRY_M) * CARRY_STEPS);
    }
    return 0;
  };
  for (let i = 0; i < N; i++) index[i] = idxAt(i * circuit.step);
  return { states, index, at: (s) => states[index[Math.floor(circuit.wrap(s) / L * N) % N]], looseAt: (s) => circuit.surfaceAt(s) === 'gravel' };
}

const NAME = { asphalt: 'Asphalt', gravel: 'Gravel', mud: 'Mud' };
/** "Gravel" now, or "Mud in 80 m" when the road is about to change. */
export function surfaceCue(map, s, reach = 120) {
  if (!map) return '';
  const now = map.at(s).kind;
  for (let d = 5; d <= reach; d += 5) {
    const k = map.at(s + d).kind;
    if (k !== now) return `${NAME[k]} in ${Math.max(10, Math.round(d / 10) * 10)} m`;
  }
  return NAME[now];
}
