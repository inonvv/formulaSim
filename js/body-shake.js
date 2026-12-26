/**
 * body-shake.js — what a gear shift does to the car (pure).
 *
 * While the gearbox changes gear the engine stops pushing for a moment: the
 * nose drops. Then the drive comes back with a knock and the car rocks on
 * its springs. How much depends on the gearbox (a seamless Formula 1 box
 * hardly interrupts, a 1970s dog box takes a quarter of a second), on the
 * push that is lost (power ÷ mass ÷ speed) and on the springs.
 *
 * The roll cage is a light frame that sways on its own, faster than the
 * body. Its real movement is about a millimetre; it is drawn larger so that
 * the eye can see it.
 */
import { G, getVehicleParams } from './vehicle-model.js';

/** cut = seconds without drive, knock = overshoot when it returns. Estimates. */
export const SHIFT = {
  F1: { cut: 0.03, knock: 0.35 }, F2: { cut: 0.05, knock: 0.45 }, F3: { cut: 0.05, knock: 0.45 },
  GT: { cut: 0.06, knock: 0.25 }, STRATOS: { cut: 0.26, knock: 0.8 }, EVO: { cut: 0.18, knock: 0.9 },
};
/** Largest excursion: angles [rad], head movement [m]. */
export const LIMITS = { pitch: 0.020, roll: 0.010, cage: 0.022, headZ: 0.035, headY: 0.015 };

const D2R = Math.PI / 180;
const KNOCK_S = 0.07;          // s the returning drive overshoots
const H = 1 / 240;             // s fixed step: the same at every frame rate
const PITCH_GAIN = 1.0;
const CAGE = { hz: 6.5, damp: 0.13, perG: 0.006, jolt: 0.007 };
const HEAD = { hz: 2.6, damp: 0.45, perG: 0.034 };
const clamp = (v, m) => Math.min(m, Math.max(-m, v));
/** Eases into the limit instead of hitting it. */
const soft = (x, m) => m * Math.tanh(x / m);
const osc = () => ({ x: 0, v: 0 });

export function createShake() {
  return { t: 9, dir: 0, push: 0, acc: 0, bump: 0, pitchO: osc(), cageO: osc(), headO: osc(), out: { pitch: 0, roll: 0, cage: 0, headZ: 0, headY: 0 } };
}

export function resetShake(sh) { Object.assign(sh, createShake()); }

/** Spring and damper pulled toward `target`; the hard stop is only a guard. */
function spring(o, target, hz, damp, lim) {
  const w = 2 * Math.PI * hz;
  o.v += (w * w * (target - o.x) - 2 * damp * w * o.v) * H;
  o.x += o.v * H;
  if (Math.abs(o.x) > 4 * lim) { o.x = clamp(o.x, 4 * lim); o.v = 0; }
}

/**
 * @param sh   createShake() state; the result is in sh.out
 * @param inp  {type, dt, v [m/s], throttle, ay [m/s²], bumpM [m], shifted −1|0|1}
 *   out.pitch + = nose up, out.cage + = the top leans right, out.headZ + = back
 */
export function stepShake(sh, { type, dt, v = 0, throttle = 0, ay = 0, bumpM = 0, shifted = 0 }) {
  if (!(dt > 0)) return sh;
  const p = getVehicleParams(type), box = SHIFT[type] ?? SHIFT.F1;
  if (shifted) {
    // Push that disappears [m/s²]: engine power at this speed, up to the grip.
    const drive = Math.min(0.9 * p.mu * G, p.powerKW * 1000 * p.driveEff / (p.mass * Math.max(v, 4)));
    sh.t = 0; sh.dir = shifted;
    sh.push = shifted > 0 ? drive * (0.25 + 0.75 * throttle) : 0.35 * drive;
  }
  const hz = Math.sqrt(2 * (p.wheelRate.front + p.wheelRate.rear) / p.mass) / (2 * Math.PI);   // body on its springs
  const longitudinal = type !== 'EVO' && type !== 'STRATOS';     // engine along the car: its torque rolls the body
  sh.bump += (bumpM - sh.bump) * Math.min(1, dt / 0.03);
  sh.acc = Math.min(sh.acc + dt, 0.1);
  while (sh.acc >= H) {
    sh.acc -= H;
    const lost = sh.t < box.cut ? -1 : sh.t < box.cut + KNOCK_S ? box.knock : 0;
    const a = sh.push * lost * (sh.dir > 0 ? 1 : 0.8);           // m/s², + = pushed forward
    sh.t += H;
    spring(sh.pitchO, a / G * p.pitchGradDeg * D2R * PITCH_GAIN, hz, 0.32, LIMITS.pitch);
    spring(sh.cageO, ay / G * CAGE.perG + a / G * CAGE.jolt * 2, CAGE.hz, CAGE.damp, LIMITS.cage);
    spring(sh.headO, a / G * HEAD.perG, HEAD.hz, HEAD.damp, LIMITS.headZ);
  }
  const o = sh.out;
  o.pitch = soft(sh.pitchO.x, LIMITS.pitch);
  o.roll  = longitudinal ? soft(sh.pitchO.x * 0.5, LIMITS.roll) : 0;
  o.cage  = soft(sh.cageO.x, LIMITS.cage);
  o.headZ = soft(sh.headO.x, LIMITS.headZ);
  o.headY = clamp(-0.6 * sh.bump, LIMITS.headY);
  return sh;
}
