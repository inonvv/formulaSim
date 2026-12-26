/**
 * effects.js — Visual effects system
 * Manages: Airflow, Rain, Optimal Weather
 */

import * as THREE from 'three';
import {
  traceStreamlinePath, topViewVelocity,
  vortexVelocity, sideViewVelocity,
  venturiSpeedRatio, cpToColor, sumVelocity,
} from './airflow-core.js';
import { lerpCpProfile } from './cfd-effect.js';
import { bendLookup, rainLateralAccel } from './track-path.js';

/* ── Phase C modifier strengths (VISUAL approximations, not CFD-calibrated) ── *
 * Each vent/wing in AirflowEffect._buildModifiers emits an entry into the
 * modifier table consumed by sumVelocity. Numeric values match the table in
 * docs/plans/calm-petting-willow.md §Phase C3.
 * -------------------------------------------------------------------------- */
const MOD_STR = Object.freeze({
  SIDEPOD_INLET:    { strength: 0.25, rc: 0.12 },
  SIDEPOD_EXHAUST:  { strength: 0.20, rc: 0.12 },
  AIRBOX_INTAKE:    { strength: 0.15, rc: 0.10 },
  EXHAUST_PIPE:     { strength: 0.30, rc: 0.12 },
  BRAKE_DUCT:       { strength: 0.15, rc: 0.10 },
  FRONT_WING_VORT:  { gamma:    0.6,  rc: 0.12 },
  REAR_WING_VORT:   { gamma:    1.0,  rc: 0.12 },
});

/* Trace-time sink cap (plan vents-speed-and-ingestion). A 2D sink in unit
 * freestream captures a streamtube of width 2π·strength — SIDEPOD_INLET's
 * 0.25 swallows ≈3.5 of the 0.45-spaced ribbon lanes, which reads as lines
 * vanishing into the pod. 0.07 keeps capture (0.44) ≤ one lane spacing, so
 * at most the inlet-aligned lane dips in; pull at one-lane distance is still
 * ≈0.16 — a visible bend. Applies ONLY at trace time; the base table
 * (getModifiers) keeps the uncapped CFD-facing strengths. */
const SINK_CAPTURE_CAP = 0.07;

/* Fallback (xi, eta) scaling when a profile lacks halfW/halfL. Matches the
 * default basis used by traceStreamlinePath and CAR_AERO.F1. */
const DEFAULT_HALF_L = 2.4;
const DEFAULT_HALF_W = 0.9;

/* ── Utility ───────────────────────────────────────────────────── */
function rnd(min, max) { return min + Math.random() * (max - min); }

/* ── Rain gusts + density waves (P4) ─────────────────────────────── *
 * Deterministic beating sinusoids — two incommensurate frequencies per
 * axis give a slow, non-repeating sway with near-zero mean. No RNG in
 * the update loop; both are pure in t (seconds). Units: m/s.           */
export function gustVector(t) {
  return {
    gx: 2.2 * Math.sin(0.31 * t) * Math.sin(0.113 * t + 1.7),
    gz: 1.4 * Math.sin(0.23 * t + 0.9) * Math.sin(0.077 * t),
  };
}

/* Slow rain-density wave, ±15% around the baseline — scales streak
 * opacity so downpour intensity breathes instead of holding constant. */
export function rainDensity(t) {
  return 1 + 0.15 * Math.sin(0.09 * t + 2.1) * Math.sin(0.19 * t);
}

/* ── Soft radial puff for ribbon fog haloes (shared singleton) ── */
let _puffTex = null;
function _makePuffTexture() {
  if (_puffTex) return _puffTex;
  if (typeof document === 'undefined' || !document.createElement) {
    _puffTex = new THREE.CanvasTexture({});
    return _puffTex;
  }
  const size   = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grd = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  // Softer, fluffier falloff — lower peak + broader mid-band so stacked
  // puffs blur into each other as diffuse haze instead of bright dots.
  grd.addColorStop(0.00, 'rgba(255,255,255,0.38)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.26)');
  grd.addColorStop(0.55, 'rgba(255,255,255,0.12)');
  grd.addColorStop(0.85, 'rgba(255,255,255,0.03)');
  grd.addColorStop(1.00, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, size, size);
  _puffTex = new THREE.CanvasTexture(canvas);
  _puffTex.needsUpdate = true;
  return _puffTex;
}

/* ── Elliptical alpha-mask for wet-ground soft edges ────────────── */
let _wetMaskTex = null;
function _makeWetMaskTexture() {
  const size   = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grd = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0.00, 'rgba(255,255,255,1.0)');
  grd.addColorStop(0.55, 'rgba(255,255,255,0.80)');
  grd.addColorStop(0.85, 'rgba(255,255,255,0.20)');
  grd.addColorStop(1.00, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/* ════════════════════════════════════════════════════════════════ */
/*  AIRFLOW EFFECT — potential-flow based, 3-D corrected            */
/* ════════════════════════════════════════════════════════════════ */

const STEPS     = 200;
const STEP_SIZE = 0.14;
const VORTEX_PTS = 100;
/* Wing-tip vortex line: a round corkscrew trailing from the tip. Three
 * turns over 3 m bend gently enough to read as a spiral from any side. */
export const VORTEX_TURNS = 3;
const VORTEX_LENGTH = 3.0;
const VORTEX_SINK   = 0.55;   // core drop over the length [m]

/* Early-terminated ribbon tails (stagnation lines / vent-captured lanes)
 * dissolve over their last verts instead of hard-stopping mid-air —
 * same smoothstep pattern as the underfloor end fades. A path counts as
 * early-terminated when its RAW traced length is < 95% of STEPS. */
const RIBBON_TAIL_FADE_VERTS = 6;
const RIBBON_FULL_FRAC       = 0.95;
const RIBBON_SMOOTH_PASSES     = 3;

/* ── Venturi underfloor channel ──────────────────────────────────── *
 * Dedicated 'underfloor' ribbon group: floor flow does NOT divert
 * around the cylinder body like the top-view potential flow — it runs
 * straight through the floor gap, accelerating via Bernoulli:
 *   V/V∞ = √(1 − Cp)   (venturiSpeedRatio in airflow-core.js)
 * F1 uses a dedicated channel profile (single throat peak Cp −1.10 at
 * the diffuser inlet → 1.45× freestream) — the CFD body table's
 * front-wing stagnation spike (+0.90/−2.20 within 20 cm) is physical
 * for the WING but made the channel pulse stall-then-whip at the nose.
 * GT keeps its calibrated under table (splitter suction is real aero).
 * ------------------------------------------------------------------ */
const UNDERFLOOR_LANES = [-0.7, -0.35, 0, 0.35, 0.7];
const UF_RAMP_START_Z  = 1.4;   // venturi throat = diffuser inlet (car-frame m)
const UF_RAMP_END_Z    = 2.6;   // full expansion past the rear bumper
const UF_RAMP_RISE     = 0.30;  // diffuser upwash height (m)
const UF_SEED_ETA      = -2.2;  // ≈1.2 half-lengths ahead of the nose — no 20 m rails
const UF_PATH_END_ETA  = 2.8;   // ≈4.4 m downstream of the rear bumper
const UF_PATH_VERTS    = 64;    // z-spacing ≈ 0.19 m at halfL 2.45 (matches fog ribbons)
const UF_FADE_IN_VERTS  = 6;    // ≈1.2 m brightness ramp at the streak entry
const UF_FADE_OUT_VERTS = 10;   // ≈1.9 m dissolve at the tail

// F1 venturi channel Cp — textbook shape: smooth acceleration from the
// floor leading edge to a single throat suction peak, then diffuser
// pressure recovery. Airflow-ribbon-only; CFD surface painting keeps
// the regression-locked CP_TABLES in cfd-effect.js.
const F1_CHANNEL_TABLE = [
  [-3.00,  0.05],   // gentle entry, near freestream
  [-2.45, -0.35],   // floor leading edge — flow already drawn in
  [-1.50, -0.55],   // forward floor
  [ 0.00, -0.70],   // mid floor, channel converging
  [ 1.40, -1.10],   // throat / diffuser inlet — the single suction peak
  [ 2.20, -0.35],   // diffuser pressure recovery
  [ 2.60,  0.02],   // exit, back to ~freestream
];

function lerpTable(table, z) {
  if (z <= table[0][0]) return table[0][1];
  if (z >= table[table.length - 1][0]) return table[table.length - 1][1];
  for (let i = 0; i < table.length - 1; i++) {
    const [z0, c0] = table[i];
    const [z1, c1] = table[i + 1];
    if (z >= z0 && z <= z1) return c0 + ((z - z0) / (z1 - z0)) * (c1 - c0);
  }
  return 0;
}

/**
 * Channel-flow Cp at a car-frame z — what the air INSIDE the floor gap
 * experiences, as opposed to the body-surface Cp painted by CFD mode.
 */
export function underfloorChannelCp(zCar, type) {
  if (type === 'F1') return lerpTable(F1_CHANNEL_TABLE, zCar);
  return lerpCpProfile(zCar, type, 'under');
}

/**
 * Lateral channel shape: streamlines converge slightly into the throat
 * (continuity — the floor gap narrows) and expand out of the diffuser.
 * Returns a multiplier on the seed xi.
 */
export function underfloorWidthScale(zCar) {
  const ease = t => t * t * (3 - 2 * t);
  if (zCar <= -2.6) return 1.0;
  if (zCar <= UF_RAMP_START_Z) {
    const t = (zCar + 2.6) / (UF_RAMP_START_Z + 2.6);
    return 1.0 - 0.08 * ease(t);            // 1.00 → 0.92 into the throat
  }
  if (zCar <= UF_RAMP_END_Z) {
    const t = (zCar - UF_RAMP_START_Z) / (UF_RAMP_END_Z - UF_RAMP_START_Z);
    return 0.92 + 0.23 * ease(t);           // 0.92 → 1.15 out of the diffuser
  }
  return 1.15;
}

/**
 * Suction-tint mix weight — eases toward the CFD palette with |Cp| but
 * hard-caps below full saturation so the streak keeps its white smoke
 * identity instead of snapping to a neon rod.
 */
export function underfloorTintMix(cpEff) {
  if (!cpEff) return 0;
  return 0.85 * Math.min(1, Math.abs(cpEff) / 1.6);
}

/**
 * Underfloor ribbon height: flat in the floor gap, then an eased rise
 * through the diffuser ramp (upwash).
 *
 * @param {number} zCar - car-frame longitudinal position (m)
 * @param {number} y0   - floor-gap ribbon height (m)
 */
export function underfloorY(zCar, y0) {
  if (zCar <= UF_RAMP_START_Z) return y0;
  const t = Math.min(1, (zCar - UF_RAMP_START_Z) / (UF_RAMP_END_Z - UF_RAMP_START_Z));
  return y0 + UF_RAMP_RISE * t * t;
}

/**
 * Effective underfloor Cp at a car-frame z: the calibrated per-car
 * profile, windowed to the car footprint (fades to freestream beyond
 * 1.25–1.9 half-lengths) and scaled by speedFactor² like the CFD
 * ground effect (downforce ∝ V²).
 */
export function underfloorCp(zCar, type, halfL, speedFactor) {
  if (!speedFactor) return 0;
  const zAbs = Math.abs(zCar);
  const full = halfL * 1.25, zero = halfL * 1.9;
  if (zAbs >= zero) return 0;
  const w = zAbs <= full ? 1 : 1 - (zAbs - full) / (zero - full);
  return underfloorChannelCp(zCar, type) * w * speedFactor * speedFactor;
}

/**
 * Fog development envelope along the flow direction (eta, car half-length
 * units; nose ≈ −1). Wind-tunnel smoke is laminar and crisp BEFORE the car
 * and only diffuses around the body and wake — so halo fog is nearly off
 * upstream (0.12) and smoothsteps to full over the nose → cockpit span.
 * This also stops the additive halos of all converging ribbons from
 * blowing out into a white blob at the nose.
 */
export function fogEnvelope(eta) {
  const t = Math.max(0, Math.min(1, (eta + 1.1) / 1.2));
  const s = t * t * (3 - 2 * t);
  return 0.05 + 0.95 * s;
}

/**
 * Fog halo opacity scale by view direction. `align` = |camera forward · flow
 * axis| (0 side/top view, 1 straight behind or in front). The halo opacities
 * are budgeted for side views, where the 7 lanes overlap; looking ALONG the
 * flow every vertex of a ribbon lands on the same pixels as well, and the
 * additive stack washed the car out to white. Full strength up to 60° off
 * the axis, smoothstep down to 0.25 on it.
 */
export function haloViewScale(align) {
  const t = Math.max(0, Math.min(1, (Math.abs(align) - 0.5) / 0.5));
  return 1 - 0.75 * t * t * (3 - 2 * t);
}

/**
 * In-place 1-2-1 low-pass along a polyline of xyz triples; the two ends stay
 * put. The per-vertex nudges in update() (body collision, vortex cores) act
 * on single vertices and the tracer turns up to 60 degrees a step; unfiltered
 * that draws saw teeth where real smoke bends in an arc.
 */
export function smoothPolyline(p, n, passes = RIBBON_SMOOTH_PASSES) {
  for (let k = 0; k < passes; k++) {
    let px = p[0], py = p[1], pz = p[2];
    for (let i = 1; i < n - 1; i++) {
      const j = i * 3;
      const cx = p[j], cy = p[j + 1], cz = p[j + 2];
      p[j]     = 0.25 * px + 0.5 * cx + 0.25 * p[j + 3];
      p[j + 1] = 0.25 * py + 0.5 * cy + 0.25 * p[j + 4];
      p[j + 2] = 0.25 * pz + 0.5 * cz + 0.25 * p[j + 5];
      px = cx; py = cy; pz = cz;
    }
  }
}

/**
 * Uniformly resample a traced path to exactly `n` vertices (linear interp).
 * Used on speed-bucket retrace so the new shape fits the ribbon's existing
 * Float32 buffers (allocated once per build).
 */
function _resamplePath(path, n) {
  if (path.length === n || path.length === 0 || n <= 0) return path;
  if (path.length === 1) return new Array(n).fill(path[0]);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const t  = (path.length - 1) * (n === 1 ? 0 : i / (n - 1));
    const i0 = Math.floor(t);
    const i1 = Math.min(path.length - 1, i0 + 1);
    const f  = t - i0;
    const a = path[i0], b = path[i1];
    out[i] = {
      xi:   a.xi   + (b.xi   - a.xi)   * f,
      eta:  a.eta  + (b.eta  - a.eta)  * f,
      vxi:  a.vxi  + (b.vxi  - a.vxi)  * f,
      veta: a.veta + (b.veta - a.veta) * f,
    };
  }
  return out;
}

/**
 * Straight-through channel path for an underfloor seed — constant xi
 * (venturi tunnels are longitudinal), uniform eta sampling. Speed and
 * pressure are expressed per-vertex in the update loop (puff advection
 * rate + Cp tint), not in the path shape.
 */
function _traceUnderfloorPath(seedXi, seedEta, halfL) {
  const path = [];
  const dEta = (UF_PATH_END_ETA - seedEta) / (UF_PATH_VERTS - 1);
  for (let i = 0; i < UF_PATH_VERTS; i++) {
    const eta = seedEta + i * dEta;
    const xi  = seedXi * underfloorWidthScale(eta * halfL);
    path.push({ xi, eta, vxi: 0, veta: 1 });
  }
  return path;
}

/* ── Per-car aerodynamic profiles ── *
 * Seed lists are no longer authored here — `_buildSeedList` synthesises the
 * full streamline set from `measure.anchors` (front wing, sidepod, halo,
 * rear wing, floor) + `measure.rearAxleX/Z`. The previous generic sweeps
 * (`top`, `side`, `under`, `fw`, `body`, `spine`, `far`) painted the whole
 * airspace regardless of car shape and drowned the anchor-driven streams.
 * --------------------------------------------------------------------- */
const CAR_AERO = {
  F1: {
    halfW: 0.90, halfL: 2.45, halfH: 0.55,
    pressureBlobs: [
      { color:0xff2200, r:0.40, intensity:1.00, pos:[0, 0.12,-2.50] },
      { color:0x2266ff, r:0.50, intensity:0.90, pos:[0, 0.02,-2.60] },
      { color:0xff2200, r:0.36, intensity:0.70, pos:[0, 0.88, 1.85] },
      { color:0x2266ff, r:0.55, intensity:0.95, pos:[0, 0.75, 1.85] },
      { color:0x00ddff, r:0.80, intensity:0.90, pos:[0,-0.05, 0.00] },
      { color:0xff4400, r:0.30, intensity:0.70, pos:[ 0.85, 0.04,-1.60] },
      { color:0xff4400, r:0.30, intensity:0.70, pos:[-0.85, 0.04,-1.60] },
      { color:0x0066ff, r:0.18, intensity:0.50, phase:1.5, pos:[0, 0.10,-2.72] },
      { color:0xff6600, r:0.28, intensity:0.75, phase:0.8, pos:[0, 0.52,-0.45] },
    ],
    vortexDefs: [
      {role:'frontWing', wx:-0.82,wy:0.02,wz:-2.60,sign: 1, gamma:0.6, rc:0.12},
      {role:'frontWing', wx: 0.82,wy:0.02,wz:-2.60,sign:-1, gamma:0.6, rc:0.12},
      {role:'rearWing',  wx:-0.90,wy:0.85,wz: 1.85,sign:-1, gamma:1.0, rc:0.18},
      {role:'rearWing',  wx: 0.90,wy:0.85,wz: 1.85,sign: 1, gamma:1.0, rc:0.18},
      // under-car ground vortices (floor edge)
      {role:'floor',     wx:-0.88,wy:-0.05,wz: 0.50,sign: 1, gamma:0.4, rc:0.10},
      {role:'floor',     wx: 0.88,wy:-0.05,wz: 0.50,sign:-1, gamma:0.4, rc:0.10},
    ],
    // Reduced from 0.40 — the 0.40 spiral overlapped the front-left wheel
    // when wz snapped to measure.anchors.frontWing.z, reading as a rainbow
    // bullseye on the tyre. 0.22 keeps the core visible without tyre clash.
    vortexMaxRadius:0.22, wakeWidthX:1.0,
    wakeHeightRange:[-0.10,1.20], wakeCount:220,
    strouhal: 0.21,  // Strouhal number for vortex shedding frequency
  },
  F2: {
    // Dallara F2/18 — conventional aero: flat stepped floor + strong
    // diffuser, big wings, NO venturi tunnels. ~93% of F1 width.
    halfW: 0.84, halfL: 2.30, halfH: 0.48,
    pressureBlobs: [
      { color:0xff2200, r:0.38, intensity:1.00, pos:[0, 0.10,-2.26] },
      { color:0x2266ff, r:0.47, intensity:0.90, pos:[0, 0.02,-2.36] },
      { color:0xff2200, r:0.34, intensity:0.70, pos:[0, 0.80, 1.70] },
      { color:0x2266ff, r:0.51, intensity:0.95, pos:[0, 0.67, 1.70] },
      { color:0x00ddff, r:0.75, intensity:0.85, pos:[0,-0.05, 0.00] },
      { color:0xff4400, r:0.28, intensity:0.70, pos:[ 0.79, 0.04,-1.48] },
      { color:0xff4400, r:0.28, intensity:0.70, pos:[-0.79, 0.04,-1.48] },
      { color:0x0066ff, r:0.17, intensity:0.50, phase:1.5, pos:[0, 0.10,-2.48] },
      { color:0xff6600, r:0.26, intensity:0.75, phase:0.8, pos:[0, 0.45,-0.42] },
    ],
    vortexDefs: [
      {role:'frontWing', wx:-0.78,wy: 0.02,wz:-2.36,sign: 1, gamma:0.50, rc:0.12},
      {role:'frontWing', wx: 0.78,wy: 0.02,wz:-2.36,sign:-1, gamma:0.50, rc:0.12},
      {role:'rearWing',  wx:-0.85,wy: 0.78,wz: 1.80,sign:-1, gamma:0.85, rc:0.16},
      {role:'rearWing',  wx: 0.85,wy: 0.78,wz: 1.80,sign: 1, gamma:0.85, rc:0.16},
      {role:'floor',     wx:-0.80,wy:-0.05,wz: 0.90,sign: 1, gamma:0.35, rc:0.10},
      {role:'floor',     wx: 0.80,wy:-0.05,wz: 0.90,sign:-1, gamma:0.35, rc:0.10},
    ],
    vortexMaxRadius:0.20, wakeWidthX:0.93,
    wakeHeightRange:[-0.10,1.04], wakeCount:200,
    strouhal: 0.21,
  },
  F3: {
    // Dallara F3/19 — flat floor, modest diffuser, proportionally the most
    // wing-dependent car of the ladder (and the draggiest).
    halfW: 0.76, halfL: 2.10, halfH: 0.46,
    pressureBlobs: [
      { color:0xff2200, r:0.35, intensity:1.00, pos:[0, 0.10,-2.02] },
      { color:0x2266ff, r:0.43, intensity:0.90, pos:[0, 0.02,-2.12] },
      { color:0xff2200, r:0.31, intensity:0.70, pos:[0, 0.72, 1.58] },
      { color:0x2266ff, r:0.47, intensity:0.95, pos:[0, 0.59, 1.58] },
      { color:0x00ddff, r:0.68, intensity:0.80, pos:[0,-0.05, 0.00] },
      { color:0xff4400, r:0.26, intensity:0.70, pos:[ 0.71, 0.04,-1.35] },
      { color:0xff4400, r:0.26, intensity:0.70, pos:[-0.71, 0.04,-1.35] },
      { color:0x0066ff, r:0.15, intensity:0.50, phase:1.5, pos:[0, 0.10,-2.24] },
      { color:0xff6600, r:0.24, intensity:0.75, phase:0.8, pos:[0, 0.42,-0.39] },
    ],
    vortexDefs: [
      {role:'frontWing', wx:-0.71,wy: 0.02,wz:-2.12,sign: 1, gamma:0.45, rc:0.11},
      {role:'frontWing', wx: 0.71,wy: 0.02,wz:-2.12,sign:-1, gamma:0.45, rc:0.11},
      {role:'rearWing',  wx:-0.76,wy: 0.71,wz: 1.68,sign:-1, gamma:0.75, rc:0.15},
      {role:'rearWing',  wx: 0.76,wy: 0.71,wz: 1.68,sign: 1, gamma:0.75, rc:0.15},
      {role:'floor',     wx:-0.72,wy:-0.05,wz: 0.80,sign: 1, gamma:0.28, rc:0.09},
      {role:'floor',     wx: 0.72,wy:-0.05,wz: 0.80,sign:-1, gamma:0.28, rc:0.09},
    ],
    vortexMaxRadius:0.18, wakeWidthX:0.84,
    wakeHeightRange:[-0.10,1.00], wakeCount:180,
    strouhal: 0.20,
  },
  GT: {
    halfW: 1.05, halfL: 2.40, halfH: 0.65,
    pressureBlobs: [
      { color:0xff2200, r:0.55, intensity:0.85, pos:[ 0.00, 0.25,-2.26] },
      { color:0x2266ff, r:0.45, intensity:0.55, pos:[ 0.00, 0.10,-2.30] },
      { color:0xff2200, r:0.40, intensity:0.60, pos:[ 0.00, 0.75, 1.80] },
      { color:0x2266ff, r:0.50, intensity:0.65, pos:[ 0.00, 0.60, 1.80] },
      { color:0x4488ff, r:0.50, intensity:0.55, pos:[ 0.85, 0.28, 0.00] },
      { color:0x4488ff, r:0.50, intensity:0.55, pos:[-0.85, 0.28, 0.00] },
      { color:0xff6600, r:0.28, intensity:0.75, phase:1.1, pos:[0, 0.68,-0.50] },
    ],
    vortexDefs: [
      {role:'rearWing', wx:-0.86,wy:0.72,wz: 1.80,sign:-1, gamma:0.8, rc:0.14},
      {role:'rearWing', wx: 0.86,wy:0.72,wz: 1.80,sign: 1, gamma:0.8, rc:0.14},
      {role:'rearWing', wx:-0.93,wy:0.12,wz: 1.60,sign: 1, gamma:0.5, rc:0.10},
      {role:'rearWing', wx: 0.93,wy:0.12,wz: 1.60,sign:-1, gamma:0.5, rc:0.10},
    ],
    vortexMaxRadius:0.28, wakeWidthX:1.50,
    wakeHeightRange:[-0.08,1.00], wakeCount:250,
    strouhal: 0.22,
  },
};

// Rally cars: closed bodies, so they start from the GT picture at their own size.
CAR_AERO.STRATOS = { ...CAR_AERO.GT, halfW: 0.88, halfL: 1.86, halfH: 0.56 };
CAR_AERO.EVO     = { ...CAR_AERO.GT, halfW: 0.89, halfL: 2.17, halfH: 0.71 };

function getProfile(type) { return CAR_AERO[type] || CAR_AERO.F1; }

/**
 * When no measure is supplied (unit-test path, or pre-setCarType bootstrap),
 * synthesise a minimal anchor set from `profile.halfW/halfL/halfH`. The
 * ratios match the PROCEDURAL_ANCHORS table in `cars.js` so the same
 * streamlines render whether the car builder published a measure or not.
 */
function _fallbackAnchors(p) {
  return {
    frontWing:  { x: 0, y: 0.04,             z: -p.halfL * 1.06 },
    rearWing:   { x: 0, y: p.halfH * 1.79,   z:  p.halfL * 0.80 },
    halo:       { x: 0, y: p.halfH * 1.93,   z:  0.00           },
    sidepodTop: { x: 0, y: p.halfH * 0.84,   z:  0.10           },
    floor:      { x: 0, y: 0.04,             z:  0.00           },
  };
}

/**
 * Deterministic 1-D hash → small ±range jitter so each seed's `seedEta`
 * starts at a slightly different advection phase. Keeps the streams from
 * arriving synchronously without breaking test determinism (identical seed
 * indices always produce identical jitter).
 */
function _seedEtaJitter(seedIdx, range = 0.3) {
  // Cheap bit-mix hash (Mulberry32 step) → [0,1) → (-range, +range).
  let h = (seedIdx * 0x9e3779b1) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13;
  h  = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return ((h / 0xffffffff) * 2 - 1) * range;
}

/**
 * Resolve the car-local ground plane Y. GLB frames are body-centered
 * (McLaren ground contact at −0.6187), procedural frames are ground-based
 * (ground at 0) — every seed height must be derived against THIS value,
 * never against hardcoded ground-frame constants.
 */
function _groundYOf(measure) {
  if (Number.isFinite(measure?.groundContactY)) return measure.groundContactY;
  const bsBB = measure?.anchors?.bodyShell?.bbox;
  if (bsBB && Number.isFinite(bsBB.minY)) return bsBB.minY - 0.15;
  return 0;
}

/**
 * Band-tagged seed heights, ALL derived from anchors / bboxes / measured
 * axle geometry (plan airflow-part-precision Phase 1):
 *   wing  ×2 — inside [frontWing.bbox.minY+0.05, maxY+0.03] (fallback fwY±0.05)
 *   axle  ×1 — groundContactY + wheelRadius (fallback fwY+0.15)
 *   pod   ×2 — bodyShell minY + 0.30h / 0.55h (fallback ground-frame 0.18/0.30)
 *   halo  ×2 — haloY − 0.08 / + 0.02          (unchanged)
 *   upper ×2 — haloY + 0.15 / + 0.30          (unchanged)
 *   free  ×1 — haloY + 0.50                   (unchanged)
 * Total 10 heights — within the side-view haze budget (per-line opacity
 * caps unchanged). Band tags drive per-height cross-sections + modifier
 * y-gating in later phases.
 */
function _seedHeightDefs(p, measure) {
  const anchors = measure?.anchors ?? _fallbackAnchors(p);
  const haloY = Number.isFinite(anchors.halo?.y)      ? anchors.halo.y      : p.halfH * 1.93;
  const fwY   = Number.isFinite(anchors.frontWing?.y) ? anchors.frontWing.y : 0.04;
  const fwBB  = anchors.frontWing?.bbox;
  const bsBB  = anchors.bodyShell?.bbox;
  const groundY = _groundYOf({ ...measure, anchors });

  // Wing band — two heights inside the measured wing envelope.
  let wingLo, wingHi;
  if (fwBB && Number.isFinite(fwBB.minY) && Number.isFinite(fwBB.maxY)) {
    wingLo = fwBB.minY + 0.05;
    wingHi = fwBB.maxY + 0.03;
  } else {
    wingLo = Math.max(fwY - 0.05, groundY + 0.03);
    wingHi = fwY + 0.05;
  }
  const wingSpan = Math.max(0, wingHi - wingLo);

  // Tire/axle band — one height at the wheel axle.
  const axleY = Number.isFinite(measure?.frontAxleY)
    ? measure.frontAxleY
    : (Number.isFinite(measure?.groundContactY) && Number.isFinite(measure?.wheelRadius))
      ? measure.groundContactY + measure.wheelRadius
      : fwY + 0.15;

  // Sidepod flank band — two heights on the measured body shell flank.
  let pod0, pod1;
  if (bsBB && Number.isFinite(bsBB.minY) && Number.isFinite(bsBB.maxY)) {
    const h = bsBB.maxY - bsBB.minY;
    pod0 = bsBB.minY + 0.30 * h;
    pod1 = bsBB.minY + 0.55 * h;
  } else {
    pod0 = 0.18;   // ground-frame fallback ONLY when no bodyShell bbox
    pod1 = 0.30;
  }

  return [
    { y: wingLo + wingSpan / 3,     band: 'wing'  },
    { y: wingLo + wingSpan * 2 / 3, band: 'wing'  },
    { y: axleY,                     band: 'axle'  },
    { y: pod0,                      band: 'pod'   },
    { y: pod1,                      band: 'pod'   },
    { y: haloY - 0.08,              band: 'halo'  },   // halo underside
    { y: haloY + 0.02,              band: 'halo'  },   // halo top
    { y: haloY + 0.15,              band: 'upper' },   // airbox
    { y: haloY + 0.30,              band: 'upper' },   // engine cover
    { y: haloY + 0.50,              band: 'free'  },   // freestream reference
  ].sort((a, b) => a.y - b.y);
}

/**
 * Build the streamline seed list as a wind-tunnel-style parallel ribbon
 * grid: 10 band-tagged heights (wing band → above halo) × 7 lateral
 * positions, all seeded far upstream at `seedEta ≈ -8`. Every seed produces
 * one continuous line from upstream entry, around the car body, out behind.
 *
 * Heights are anchor-derived per-band (see _seedHeightDefs) so GLB
 * body-centered frames and procedural ground frames both get ribbons ON
 * the wing / sidepod flank / axle line instead of floating at ground-frame
 * constants. Flow bending at features (sidepod sinks, wing vortices) is
 * handled by `_buildModifiers`, not by the seed list.
 */
function _buildSeedList(p, measure) {
  const anchors = measure?.anchors ?? _fallbackAnchors(p);

  // Anchor-aware vertical extent: bottom = floor.y (underfloor group).
  const floorY = Number.isFinite(anchors.floor?.y) ? anchors.floor.y : 0.02;

  const heightDefs = _seedHeightDefs(p, measure);

  // 7 lateral positions — tighter spacing than before (min gap 0.45) so
  // the layered ribbons blur into a cloud front rather than reading as
  // five discrete lanes.
  const xiLanes = [-1.4, -0.9, -0.45, 0, 0.45, 0.9, 1.4];

  const seeds = [];
  for (const def of heightDefs) {
    for (const xi of xiLanes) {
      // Tiny deterministic jitter (±0.05) so ribbons don't advect in
      // perfect lockstep — keeps the flow from reading as a rigid grid.
      const etaJ = _seedEtaJitter(seeds.length, 0.05);
      seeds.push({
        seedXi: xi,
        seedEta: -8 + etaJ,
        y: def.y,
        band: def.band,
        group: 'ribbon',
        halfH: p.halfH,
      });
    }
  }

  // Venturi underfloor lanes — seeded in the floor gap, traced as a
  // straight channel (see _traceUnderfloorPath) instead of around the
  // cylinder body. floorY is the body underside (+10% shell height on
  // GLB cars), so step slightly below it, clamped above the track.
  const yUnder = Math.max(0.015, floorY - 0.02);
  for (const xi of UNDERFLOOR_LANES) {
    const etaJ = _seedEtaJitter(seeds.length, 0.05);
    seeds.push({
      seedXi: xi,
      seedEta: UF_SEED_ETA + etaJ,
      y: yUnder,
      group: 'underfloor',
      halfH: p.halfH,
    });
  }
  return seeds;
}

export class AirflowEffect {
  constructor(scene) {
    this.scene   = scene;
    this.group   = new THREE.Group();
    this.group.name = 'airflow';
    scene.add(this.group);

    this._speed        = 0;
    this._visible      = false;
    this._type         = 'F1';
    this._time         = 0;
    this._baseY        = 0;
    this._measure      = null;
    this._turnOmega    = 0;    // car yaw rate (rad/s) while turning
    this._pathBend     = null; // pathBendTable sample — the road's own curve
    this._crosswind    = 0;    // arcade strafe apparent wind, m/s (setCrosswind)
    this._aeroGains    = { frontWing: 1, rearWing: 1, floor: 1 };   // setAeroSetup

    this._build(getProfile('F1'), null);
    this.group.visible = false;
  }

  /**
   * Lift the airflow group so its car-local y coordinates align with the
   * actual on-track car (which sits at y = TRACK.SURFACE_Y - groundContactY).
   * Called from main.js after each spawnCar so blobs/streamlines/vortices
   * follow the variant's true ride height instead of floating at y=0.
   */
  setBaseY(y) {
    const next = y || 0;
    const changed = next !== this._baseY;
    this._baseY = next;
    this.group.position.y = this._baseY;
    // Frame hardening (plan occupancy-frame-offset O3): the occupancy SDF is
    // world-voxelized, so traced slides baked with a stale baseY would be
    // wrong. Current main.js call order sets baseY before occupancy arrives
    // (never hit in practice) — rebuild mirrors the occupancy-arrival path
    // in setCarType.
    if (changed && this._occupancy) {
      this._disposeAll();
      this._build(getProfile(this._type), this._measure);
      this.group.visible = this._visible;
      this.group.position.y = this._baseY;
    }
  }

  setCarType(type, measure, bodyOccupancy) {
    // Detect whether we need to rebuild: either a type change, or the same
    // type with a new measure (e.g. a GLB-derived measure replacing the
    // procedural fallback used by the constructor's initial _build), or a
    // new body-occupancy field arriving after the GLB loaded.
    const measureChanged = (measure || null) !== (this._measure || null);
    const typeChanged    = this._type !== type;
    const occChanged     = (bodyOccupancy || null) !== (this._occupancy || null);
    this._measure    = measure       || null;
    this._occupancy  = bodyOccupancy || null;
    if (!typeChanged && !measureChanged && !occChanged) return;
    this._type = type;
    this._disposeAll();
    this._build(getProfile(type), this._measure);
    this.group.visible = this._visible;
    this.group.position.y = this._baseY;
  }

  _disposeAll() {
    for (const child of [...this.group.children]) {
      child.geometry?.dispose();
      if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
      else child.material?.dispose();
      this.group.remove(child);
    }
  }

  _build(profile, measure) {
    this._profile         = profile;
    this._measure         = measure || this._measure || null;
    // Flow-plane dimensions: MEASURED geometry wins over the authored
    // profile so ξ/η normalization (seeds, modifiers, vortex coupling, and
    // the occupancy toWorld lookup) hugs the real GLB body, not a template.
    //   halfW — bodyShell bbox half-width (measureAnchors carries X extents)
    //   halfL — furthest measured wing |z| (full car envelope)
    //   halfH — halo/roof peak over the standard 1.93 height ratio
    const a = this._measure?.anchors;
    const bs = a?.bodyShell?.bbox;
    this._halfW = (bs && Number.isFinite(bs.minX) && Number.isFinite(bs.maxX))
      ? (bs.maxX - bs.minX) / 2
      : profile.halfW;
    this._halfL = (Number.isFinite(a?.frontWing?.z) && Number.isFinite(a?.rearWing?.z))
      ? Math.max(Math.abs(a.frontWing.z), Math.abs(a.rearWing.z))
      : profile.halfL;
    // halfH must be GROUND-referenced: on the body-centered GLB F1 frame
    // halo.y/1.93 read 0.373/1.93 = 0.193 (2.7× too small) — the intended
    // height is halo-peak-over-ground. groundY resolves per-frame (measured
    // contact patch → bodyShell floor − 0.15 → 0 for procedural frames).
    this._groundY = this._measure ? _groundYOf(this._measure) : 0;
    this._haloY   = Number.isFinite(a?.halo?.y) ? a.halo.y : profile.halfH * 1.93;
    this._halfH = Number.isFinite(a?.halo?.y)
      ? (a.halo.y - this._groundY) / 1.93
      : profile.halfH;
    this._vortexMaxRadius = profile.vortexMaxRadius;
    this._wakeWidthX      = profile.wakeWidthX;
    this._wakeHeightRange = profile.wakeHeightRange;
    this._strouhal        = profile.strouhal || 0.20;
    this._seeds           = _buildSeedList(profile, this._measure);
    // Phase 2 (part-precision): per-band body cross-sections — the halo
    // band pinches to the cockpit, the wing band to the wing planform,
    // rows above the bodywork see no body at all.
    this._sections        = this._buildCrossSections();
    // Surface the ribbon count on rebuild so a stale browser cache is easy to
    // detect in DevTools — expected output is `{ ribbon: 40 } (total 40)`.
    if (typeof console !== 'undefined' && console.info) {
      const countByGroup = {};
      for (const s of this._seeds) countByGroup[s.group] = (countByGroup[s.group] || 0) + 1;
      console.info('[airflow] seeds by group:', countByGroup, '(total ' + this._seeds.length + ')');
    }
    // Phase C: derive analytical flow modifiers from role-tagged anchors.
    // Procedural fallbacks (no measure.anchors) get an empty list ⇒ the
    // potential-flow baseline is preserved.
    this._modifiers       = this._buildModifiers(profile, this._measure);
    // Phase 4 (part-precision): halo shed-vortex pair — speed-proportional
    // action at the halo, trace-time only (never exposed to CFD).
    this._shedVortices    = this._buildShedVortices();
    // Trace at the CURRENT quantized speed bucket; setSpeed retraces when
    // the bucket changes (≤ 6 shapes, deterministic within a bucket).
    this._tracedBucket    = this._sfBucket();
    this._activeModifiers = this._traceModifiersFor(this._tracedBucket);
    const traced = this._seeds.map(s => this._traceSeedPath(s, this._activeModifiers));
    // Raw traced length flags early termination (before resampling
    // stretches short paths onto their fixed buffers). Underfloor streaks
    // are short by construction and carry their own end fades.
    this._pathEarly = traced.map((p, i) =>
      this._seeds[i].group !== 'underfloor' && p.length < STEPS * RIBBON_FULL_FRAC);
    // Every ribbon gets the full vertex count. A ribbon that stops at the
    // nose at this speed can run the whole length at another one, and a
    // long path squeezed onto a short buffer turned into a coarse polygon.
    this._paths = traced.map((p, i) =>
      this._seeds[i].group === 'underfloor' || p.length < 2 ? p : _resamplePath(p, STEPS));
    this._traceCount      = (this._traceCount || 0) + 1;
    this._vortexDefs      = this._resolveVortexDefs(profile, this._measure);
    this._buildRibbonLines();
    this._buildVortexSpirals(this._vortexDefs);
    // Tire-anchored wake emitters (Phase 3) — must exist before the wake
    // particle pool spawns from them.
    this._wakeEmitters    = this._buildWakeEmitters();
    this._buildWakeParticles(profile.wakeCount);
  }

  /**
   * Phase 3 (part-precision): wake emitter anchors — the 4 measured wheel
   * contact regions + the rear body centre. Null when the measure carries
   * no axle data (procedural fallback keeps the legacy authored wake).
   */
  _buildWakeEmitters() {
    const m = this._measure;
    if (!m
        || !Number.isFinite(m.frontAxleX) || !Number.isFinite(m.frontAxleZ)
        || !Number.isFinite(m.rearAxleX)  || !Number.isFinite(m.rearAxleZ)) return null;
    const axleY = (Number.isFinite(m.groundContactY) && Number.isFinite(m.wheelRadius))
      ? m.groundContactY + m.wheelRadius
      : 0.25;
    return [
      { x: -m.frontAxleX, y: axleY, z: m.frontAxleZ },
      { x:  m.frontAxleX, y: axleY, z: m.frontAxleZ },
      { x: -m.rearAxleX,  y: axleY, z: m.rearAxleZ },
      { x:  m.rearAxleX,  y: axleY, z: m.rearAxleZ },
      { x: 0, y: axleY + 0.45, z: this._halfL * 0.9 },   // rear body wake
    ];
  }

  /** Lateral wake spawn spread (m) — scales with speed. */
  _wakeSpread(speedFactor) { return 0.10 + 0.25 * speedFactor; }

  /** Downstream wake extent behind each emitter (m) — scales with speed. */
  _wakeLength(speedFactor) { return 4 + 3 * speedFactor; }

  /**
   * Resolve vortex wz from measure anchors by role. Returns a NEW array —
   * never mutates `profile.vortexDefs`. Roles:
   *   - 'frontWing' → snap wz to `measure.anchors.frontWing.z` if finite.
   *   - 'rearWing'  → snap wz to `measure.anchors.rearWing.z`  if finite.
   *   - 'floor'     → authored wz kept (ground vortices are floor-edge, not wing-tip).
   */
  _resolveVortexDefs(profile, measure) {
    const fwZ = measure?.anchors?.frontWing?.z;
    const rwZ = measure?.anchors?.rearWing?.z;
    const hasFw = Number.isFinite(fwZ);
    const hasRw = Number.isFinite(rwZ);
    return profile.vortexDefs.map(def => {
      if (def.role === 'frontWing' && hasFw) return { ...def, wz: fwZ };
      if (def.role === 'rearWing'  && hasRw) return { ...def, wz: rwZ };
      return { ...def };
    });
  }

  /**
   * Phase C: build the analytical-modifier table from role-tagged anchors.
   * Returns a NEW array of `{type, x, e, ...}` entries in the dimensionless
   * (xi, eta) plane used by `sumVelocity`:
   *   - xi  = car-local X / halfW   (lateral)
   *   - eta = car-local Z / halfL   (longitudinal, front→back)
   *
   * Source of truth: `measure.anchors`. Each entry with `role: 'inlet'` or
   * `'outlet'` is converted to a sink/source; the wing anchors `frontWing`
   * and `rearWing` become vortex (dipole-surrogate) entries when present.
   *
   * All strengths are VISUAL approximations (see MOD_STR). Empty list when
   * no anchors are supplied — procedural cars fall through to the baseline
   * potential flow.
   */
  _buildModifiers(profile, measure) {
    const out = [];
    if (!measure?.anchors) return out;
    // Normalize by the SAME flow-plane dims the renderer uses (_build sets
    // this._halfW/_halfL from measured geometry when available) — modifiers
    // and ribbons must agree on the ξ/η mapping or sinks drift off their
    // vents.
    const halfL = this._halfL || profile.halfL || DEFAULT_HALF_L;
    const halfW = this._halfW || profile.halfW || DEFAULT_HALF_W;
    const anchors = measure.anchors;

    // Phase 3 (part-precision): per-part locality. Every modifier carries a
    // yBand [lo, hi] in car-local metres; sumVelocity skips it for seeds
    // outside the band, so sidepod sinks stop tugging the freestream
    // reference row. Brake ducts bind to the MEASURED axle height (their
    // authored anchors ride wing offsets); wing vortices to their bbox.
    const axleY = (Number.isFinite(measure.groundContactY) && Number.isFinite(measure.wheelRadius))
      ? measure.groundContactY + measure.wheelRadius
      : null;

    const add = (anchor, type, cfg, yBand, wing) => {
      if (!anchor) return;
      const entry = {
        type,
        x: anchor.x / halfW,
        e: anchor.z / halfL,
        rc: cfg.rc,
      };
      if (type === 'vortex') entry.gamma    = cfg.gamma;
      else                    entry.strength = cfg.strength;
      if (wing) entry.wing = wing;   // 'front' | 'rear' — scaled by setAeroSetup
      if (yBand) entry.yBand = yBand;
      else if (Number.isFinite(anchor.y)) entry.yBand = [anchor.y - 0.25, anchor.y + 0.18];
      out.push(entry);
    };

    // Iterate role-tagged vent anchors. Keyed lookup by known anchor names
    // keeps the mapping explicit (no fuzzy name-matching). `axleBand: true`
    // rows are re-banded onto the measured axle height when available.
    const ventTable = [
      ['sidepodInletL',   'sink',   MOD_STR.SIDEPOD_INLET,   'inlet',  false],
      ['sidepodInletR',   'sink',   MOD_STR.SIDEPOD_INLET,   'inlet',  false],
      ['sidepodExhaustL', 'source', MOD_STR.SIDEPOD_EXHAUST, 'outlet', false],
      ['sidepodExhaustR', 'source', MOD_STR.SIDEPOD_EXHAUST, 'outlet', false],
      ['airboxIntake',    'sink',   MOD_STR.AIRBOX_INTAKE,   'inlet',  false],
      ['exhaustPipe',     'source', MOD_STR.EXHAUST_PIPE,    'outlet', false],
      ['frontBrakeDuctL', 'sink',   MOD_STR.BRAKE_DUCT,      'inlet',  true ],
      ['frontBrakeDuctR', 'sink',   MOD_STR.BRAKE_DUCT,      'inlet',  true ],
      ['rearBrakeDuctL',  'sink',   MOD_STR.BRAKE_DUCT,      'inlet',  true ],
      ['rearBrakeDuctR',  'sink',   MOD_STR.BRAKE_DUCT,      'inlet',  true ],
      // GT (992 GT3 RS) vent layout — measured via manifest anchorSources.
      ['frontIntake',     'sink',   MOD_STR.SIDEPOD_INLET,   'inlet',  false],
      ['engineIntake',    'sink',   MOD_STR.AIRBOX_INTAKE,   'inlet',  false],
      ['fenderVentL',     'source', MOD_STR.SIDEPOD_EXHAUST, 'outlet', false],
      ['fenderVentR',     'source', MOD_STR.SIDEPOD_EXHAUST, 'outlet', false],
    ];
    for (const [key, type, cfg, expectedRole, axleBand] of ventTable) {
      const a = anchors[key];
      if (!a) continue;
      // Honour anchor role if present (safety net against manifest drift);
      // unrolled anchors without `.role` still resolve to the table's intent.
      if (a.role && a.role !== expectedRole) continue;
      const band = (axleBand && axleY !== null) ? [axleY - 0.25, axleY + 0.25] : null;
      add(a, type, cfg, band);
    }

    // Wing dipole surrogates — placed slightly under each wing (anchor's xi/
    // eta read directly; the gamma sign follows the downforce convention used
    // by profile.vortexDefs so a clockwise vortex under the wing pulls the
    // underside into suction). Banded to the wing bbox ± 0.1 when measured.
    const wingBand = (a) => (a?.bbox && Number.isFinite(a.bbox.minY) && Number.isFinite(a.bbox.maxY))
      ? [a.bbox.minY - 0.1, a.bbox.maxY + 0.1]
      : (Number.isFinite(a?.y) ? [a.y - 0.15, a.y + 0.15] : null);
    if (anchors.frontWing) add(anchors.frontWing, 'vortex', MOD_STR.FRONT_WING_VORT, wingBand(anchors.frontWing), 'front');
    if (anchors.rearWing)  add(anchors.rearWing,  'vortex', MOD_STR.REAR_WING_VORT,  wingBand(anchors.rearWing), 'rear');

    // Tire bluff bodies — ideal-cylinder doublets in PHYSICAL car-local xz
    // (wheels must stay circular under the anisotropic ξ/η mapping), gated
    // to y ≤ tire top. Evaluated by sumVelocity only when the caller passes
    // halfW/halfL — CFD's opts-less path skips them entirely.
    const tireBand = (Number.isFinite(measure.groundContactY) && Number.isFinite(measure.wheelRadius))
      ? [measure.groundContactY, measure.groundContactY + 2 * measure.wheelRadius]
      : null;
    const addTires = (ax, az) => {
      if (!Number.isFinite(ax) || !Number.isFinite(az)) return;
      for (const side of [-1, 1]) {
        const entry = { type: 'doublet', x: side * ax / halfW, e: az / halfL, R: 0.28, rc: 0.08 };
        if (tireBand) entry.yBand = tireBand;
        out.push(entry);
      }
    };
    addTires(measure.frontAxleX, measure.frontAxleZ);
    addTires(measure.rearAxleX,  measure.rearAxleZ);

    return out;
  }

  /**
   * Read-accessor for Phase-C analytical modifiers. Used by CfdEffect (via
   * main.js wiring) so the CFD Cp recompute uses the same feature-aware
   * velocity field as the airflow streamlines.
   */
  getModifiers() {
    return this._modifiers || [];
  }

  /**
   * Phase 2 (part-precision): per-band body cross-sections `{rw, rl, etaC}`
   * consumed by `topViewVelocity(xi, eta, body)`.
   *
   * Primary source: occupancy slice scan at the band's mean height (one-time
   * per build; occupancy arrival already triggers a rebuild). Fallback:
   * piecewise anchor bboxes — wing band → frontWing bbox, axle/pod bands →
   * bodyShell bbox, halo band → halo bbox, upper/free bands → EMPTY section
   * (no body above the halo). When the measure carries no bboxes at all
   * (procedural cars) every band maps to null ⇒ the default whole-car
   * cylinder, exactly the pre-plan behavior.
   */
  _buildCrossSections() {
    const a = this._measure?.anchors;
    const halfW = this._halfW, halfL = this._halfL;

    // +0.05 m lateral inflation so ribbons skim the surface, not clip it.
    const bboxSection = (bb) => {
      if (!bb
          || !Number.isFinite(bb.minX) || !Number.isFinite(bb.maxX)
          || !Number.isFinite(bb.minZ) || !Number.isFinite(bb.maxZ)) return null;
      return {
        rw:   Math.min(1.4, ((bb.maxX - bb.minX) / 2 + 0.05) / halfW),
        rl:   Math.max(0.05, Math.min(1.2, (bb.maxZ - bb.minZ) / 2 / halfL)),
        etaC: ((bb.minZ + bb.maxZ) / 2) / halfL,
      };
    };

    const fwSec   = bboxSection(a?.frontWing?.bbox);
    const bodySec = bboxSection(a?.bodyShell?.bbox);
    const haloSec = bboxSection(a?.halo?.bbox);
    const anyBbox = !!(fwSec || bodySec || haloSec);
    const NONE = { rw: 0, rl: 0, etaC: 0 };

    const fallbackFor = (band) => {
      switch (band) {
        case 'wing':  return fwSec || bodySec || null;
        case 'axle':
        case 'pod':   return bodySec || null;
        case 'halo':  return haloSec || (anyBbox ? bodySec : null);
        case 'upper':
        case 'free':  return anyBbox ? NONE : null;
        default:      return null;
      }
    };

    // Mean height per band from the seed list.
    const bandYs = {};
    for (const s of this._seeds) {
      if (s.group !== 'ribbon' || !s.band) continue;
      (bandYs[s.band] ||= []).push(s.y);
    }

    const sections = {};
    for (const [band, ys] of Object.entries(bandYs)) {
      const y = ys.reduce((sum, v) => sum + v, 0) / ys.length;
      sections[band] = this._occupancySection(y) ?? fallbackFor(band);
    }
    return sections;
  }

  /**
   * Scan one horizontal occupancy slice (32 × 48 xz samples over the flow
   * plane) and fit a cross-section cylinder to the occupied extent.
   * Returns null when the slice is (near-)empty — caller falls back to the
   * anchor-bbox table. The occupancy field is built in WORLD space (the car
   * group is lifted by baseY before voxelization), so the car-local slice
   * height is shifted by +baseY for the lookup.
   */
  _occupancySection(y) {
    const occ = this._occupancy;
    if (!occ || typeof occ.sample !== 'function') return null;
    const halfW = this._halfW, halfL = this._halfL;
    const yW = y + (this._baseY || 0);
    const NX = 32, NZ = 48;
    let maxAbsX = 0, minZ = Infinity, maxZ = -Infinity, hits = 0;
    for (let iz = 0; iz < NZ; iz++) {
      const z = -halfL + (2 * halfL * iz) / (NZ - 1);
      for (let ix = 0; ix < NX; ix++) {
        const x = -halfW * 1.3 + (2.6 * halfW * ix) / (NX - 1);
        if (occ.sample(x, yW, z) > 0.5) {
          hits++;
          const ax = Math.abs(x);
          if (ax > maxAbsX) maxAbsX = ax;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    if (hits < 4 || maxZ <= minZ) return null;
    return {
      rw:   Math.min(1.4, (maxAbsX + 0.05) / halfW),
      rl:   Math.max(0.05, Math.min(1.2, (maxZ - minZ) / 2 / halfL)),
      etaC: ((minZ + maxZ) / 2) / halfL,
    };
  }

  /** Cross-section for a seed band. null ⇒ default whole-car cylinder. */
  _bodyForBand(band) {
    if (!band || !this._sections) return null;
    return this._sections[band] ?? null;
  }

  /** Cross-section for an arbitrary height: nearest band by mean seed y. */
  _bodyForY(y) {
    if (!this._sections || !this._seeds) return null;
    let bestBand = null, bestD = Infinity;
    const seen = new Set();
    for (const s of this._seeds) {
      if (s.group !== 'ribbon' || !s.band || seen.has(s.band + s.y)) continue;
      seen.add(s.band + s.y);
      const d = Math.abs(s.y - y);
      if (d < bestD) { bestD = d; bestBand = s.band; }
    }
    return this._bodyForBand(bestBand);
  }

  /**
   * Phase 5 (part-precision): analytic car-local flow velocity (m/s) at a
   * point — freestream (car speed) + the SAME y-gated, height-aware,
   * speed-scaled perturbation field the ribbons are traced through. Pure
   * function of existing state; consumed by RainEffect for drop coupling.
   */
  sampleFlowAt(x, y, z) {
    const V = (this._speed || 0) / 3.6;
    if (V <= 0) return { vx: 0, vy: 0, vz: 0 };
    const halfW = this._halfW || DEFAULT_HALF_W;
    const halfL = this._halfL || DEFAULT_HALF_L;
    const xi = x / halfW, eta = z / halfL;
    const body = this._bodyForY(y);
    const opts = { y, halfW, halfL };
    if (body) opts.body = body;
    const { vxi, veta } = sumVelocity(xi, eta, topViewVelocity, this._activeModifiers || [], opts);
    // Physical mapping: veta = 1 is the freestream (V); lateral picks up
    // the halfW/halfL aspect (same convention as the doublet conversion).
    // Vertical: side-view potential-flow rise over the nose, mild weight.
    const yN = (y - (this._groundY || 0)) / Math.max(this._halfH, 0.1);
    const sv = sideViewVelocity(eta, yN);
    return {
      vx: vxi * (halfW / halfL) * V,
      vy: sv.vy * V * 0.4,
      vz: veta * V,
    };
  }

  /** Envelope for rain coupling (car-local): flow-plane dims + halo top. */
  getFlowEnvelope() {
    return {
      halfW: this._halfW,
      halfL: this._halfL,
      topY: (this._haloY ?? (this._halfH * 1.93)) + 0.6,
    };
  }

  /** Quantized speedFactor bucket (0.2 steps ⇒ ≤ 6 flow shapes). */
  _sfBucket() {
    const sf = Math.min((this._speed || 0) / 350, 1);
    return Math.min(1, Math.round(sf * 5) / 5);
  }

  /**
   * Phase 4 (part-precision): halo shed-vortex defs — a counter-rotating
   * pair just behind the cockpit, banded to the halo/engine-cover rows.
   * gamma ∝ speedFactor bucket (0 at rest), applied at trace time only.
   */
  _buildShedVortices() {
    const halo = this._measure?.anchors?.halo;
    if (!halo || !Number.isFinite(halo.y) || !Number.isFinite(halo.z)) return null;
    const e = (halo.z + 0.85) / this._halfL;
    const yBand = [halo.y - 0.15, halo.y + 0.45];
    return [
      { type: 'vortex', x: -0.28 / this._halfW, e, rc: 0.12, yBand, gammaBase: 0.5, sign:  1 },
      { type: 'vortex', x:  0.28 / this._halfW, e, rc: 0.12, yBand, gammaBase: 0.5, sign: -1 },
    ];
  }

  /**
   * Concrete modifier list for a speed bucket: sink/source strengths and
   * wing-vortex gammas scale with (0.35 + 0.65·sf) — the flow picture
   * strengthens with speed; tire doublets stay geometric (bluff bodies).
   * The halo shed pair joins with gamma ∝ sf. The BASE table
   * (this._modifiers / getModifiers) is never mutated — CFD keeps its
   * regression-locked inputs.
   */
  _traceModifiersFor(bucket) {
    const scale = 0.35 + 0.65 * bucket;
    const out = (this._modifiers || []).map(m => {
      // Sinks are capped so no vent swallows more than its aligned lane
      // (see SINK_CAPTURE_CAP); sources/vortices/doublets are untouched.
      if (m.type === 'sink')   return { ...m, strength: Math.min(m.strength * scale, SINK_CAPTURE_CAP) };
      if (m.type === 'source') return { ...m, strength: m.strength * scale };
      if (m.type === 'vortex') {
        // Wing circulation follows the wing's loading (wing level / DRS).
        const g = m.wing === 'front' ? this._aeroGains.frontWing
                : m.wing === 'rear'  ? this._aeroGains.rearWing : 1;
        return { ...m, gamma: m.gamma * scale * g };
      }
      return m;
    });
    if (bucket > 0 && this._shedVortices) {
      for (const sv of this._shedVortices) {
        out.push({ ...sv, gamma: sv.gammaBase * bucket * sv.sign });
      }
    }
    return out;
  }

  /** Trace one seed's path with the given (speed-scaled) modifier list. */
  _traceSeedPath(s, mods) {
    const halfW = this._halfW, halfL = this._halfL;
    // Underfloor seeds run straight through the floor gap — the cylinder
    // potential flow would stagnate/divert them at the nose (r² ≤ 1).
    if (s.group === 'underfloor') return _traceUnderfloorPath(s.seedXi, s.seedEta, halfL);
    const opts = {};
    if (this._occupancy) {
      // toWorld closure lifts the seed's Y into the lookup (xi→X, eta→Z).
      // FRAME: the occupancy SDF is voxelized in WORLD space (main.js lifts
      // the car by baseY before sampling), while seed y is CAR-LOCAL — so
      // the lookup adds _baseY. Safe because setBaseY() rebuilds when the
      // value changes with occupancy present. The slice scan in
      // _occupancySection applies the SAME +baseY — never offset twice.
      opts.occupancy = this._occupancy;
      const baseYOff = this._baseY || 0;
      opts.toWorld = (xi, eta) => ({ x: xi * halfW, y: s.y + baseYOff, z: eta * halfL });
    }
    if (mods && mods.length > 0) {
      opts.modifiers = mods;
      // Per-part locality (Phase 3): the seed height gates yBand-tagged
      // modifiers; physical dims let tire doublets evaluate in real xz.
      opts.seedY = s.y;
      opts.halfW = halfW;
      opts.halfL = halfL;
    }
    // Height-aware body: null section ⇒ default whole-car cylinder
    // (procedural fallback), {rw:0} ⇒ no body at this height.
    const body = this._bodyForBand(s.band);
    if (body) opts.body = body;
    return traceStreamlinePath(s.seedXi, s.seedEta, STEPS, STEP_SIZE, opts);
  }

  /**
   * Retrace all ribbon paths for the current bucket, resampled onto each
   * ribbon's existing vertex count (buffers are allocated once). Underfloor
   * paths are speed-independent by construction and are left untouched.
   */
  _retracePaths() {
    this._activeModifiers = this._traceModifiersFor(this._tracedBucket);
    for (let i = 0; i < this._seeds.length; i++) {
      const s = this._seeds[i];
      if (s.group === 'underfloor') continue;
      const traced = this._traceSeedPath(s, this._activeModifiers);
      // Flag from the RAW traced length — resampling onto the fixed buffer
      // erases it (a short buffer can hold a full-length resampled path).
      this._pathEarly[i] = traced.length < STEPS * RIBBON_FULL_FRAC;
      this._paths[i] = _resamplePath(traced, this._paths[i].length);
    }
    this._traceCount = (this._traceCount || 0) + 1;
  }

  /* ── Convert potential-flow (xi, eta) + y → world XYZ ── */
  _toWorld(xi, eta, y) {
    return new THREE.Vector3(xi * this._halfW, y, eta * this._halfL);
  }

  /* ── Compute 3-D vertical displacement from side-view potential flow ── */
  _verticalDelta(eta, y, scale = 0.10) {
    // Normalise to unit circle
    const etaN = eta / Math.max(this._halfL, 0.1);
    const yN   = y   / Math.max(this._halfH, 0.1);
    const { vy } = sideViewVelocity(etaN, yN);
    return vy * scale;
  }

  /**
   * Wind-tunnel streamline ribbons — one THREE.Line per seed.
   *
   * Each seed's traced path (in (xi, eta) dimensionless flow-plane coordinates)
   * is converted to world XYZ and written into a fixed-size Float32 position
   * buffer. The line itself is STABLE — its shape is defined by the flow field
   * around the car, not by stochastic per-particle life cycles — so it reads
   * as a continuous smoke ribbon front-to-back, matching fog.png.
   *
   * Flow animation is done via per-vertex brightness: a bright "puff" band
   * slides along the line each frame (advanced in `_updateRibbonLines`), giving
   * a visible sense of flow direction without breaking line continuity.
   */
  _buildRibbonLines() {
    const puffTex = _makePuffTexture();
    const lines = [];
    for (let s = 0; s < this._seeds.length; s++) {
      const path     = this._paths[s];
      const nVerts   = path.length;
      // Shared position & color buffers — the crisp line and the soft fog
      // halo read from the same Float32Arrays. One write per vertex per
      // frame; both geometries' needsUpdate flags get flipped.
      const positions = new Float32Array(nVerts * 3);
      const colors    = new Float32Array(nVerts * 3);

      // Line (crisp core)
      const lineGeo  = new THREE.BufferGeometry();
      const linePos  = new THREE.BufferAttribute(positions, 3);
      const lineCol  = new THREE.BufferAttribute(colors,    3);
      lineGeo.setAttribute('position', linePos);
      lineGeo.setAttribute('color',    lineCol);
      const lineMat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      this.group.add(line);

      // Underfloor venturi streaks stay crisp: the fog halos would blob the
      // tightly-spaced floor-gap lanes into haze and wash out the Cp tint.
      // Instead they get a TIGHT glow — same tinted color buffer, small
      // sprite — for thickness that punches through without reading as fog.
      if (this._seeds[s].group === 'underfloor') {
        const glowGeo = new THREE.BufferGeometry();
        const glowPos = new THREE.BufferAttribute(positions, 3);  // shared arrays
        const glowCol = new THREE.BufferAttribute(colors,    3);
        glowGeo.setAttribute('position', glowPos);
        glowGeo.setAttribute('color',    glowCol);
        const glowMat = new THREE.PointsMaterial({
          size: 0.10,
          map: puffTex,
          vertexColors: true,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          sizeAttenuation: true,
        });
        const glow = new THREE.Points(glowGeo, glowMat);
        this.group.add(glow);
        lines.push({
          line, lineMat, lineGeo, linePos, lineCol,
          halo: null, haloMat: null, haloGeo: null, haloPos: null, haloCol: null,
          outerHalo: null, outerHaloMat: null, outerHaloGeo: null,
          outerHaloPos: null, outerHaloCol: null,
          glow, glowMat, glowGeo, glowPos, glowCol,
          positions, colors, haloColors: null,
          seedIdx: s,
          phase: Math.random(),
        });
        continue;
      }

      // Inner halo (mid-sized fog puffs) — samples the SAME path vertices
      // with a radial-gradient puff texture. Additive blending over the
      // crisp line yields the aura/thickness of the ribbon. Halo colors get
      // their OWN buffer: line colors × fogEnvelope(eta), so the entry
      // upstream stays a crisp line and fog develops over the body.
      const haloColors = new Float32Array(nVerts * 3);
      const haloGeo = new THREE.BufferGeometry();
      const haloPos = new THREE.BufferAttribute(positions,  3);  // shared array
      const haloCol = new THREE.BufferAttribute(haloColors, 3);
      haloGeo.setAttribute('position', haloPos);
      haloGeo.setAttribute('color',    haloCol);
      const haloMat = new THREE.PointsMaterial({
        size: 0.55,
        map: puffTex,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      });
      const halo = new THREE.Points(haloGeo, haloMat);
      this.group.add(halo);

      // Outer halo (large diffuse fog) — same buffer, bigger sprite, low
      // opacity. Stacks with the inner halo to read as volumetric haze.
      const outerHaloGeo = new THREE.BufferGeometry();
      const outerHaloPos = new THREE.BufferAttribute(positions,  3);
      const outerHaloCol = new THREE.BufferAttribute(haloColors, 3);
      outerHaloGeo.setAttribute('position', outerHaloPos);
      outerHaloGeo.setAttribute('color',    outerHaloCol);
      const outerHaloMat = new THREE.PointsMaterial({
        size: 1.10,
        map: puffTex,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      });
      const outerHalo = new THREE.Points(outerHaloGeo, outerHaloMat);
      this.group.add(outerHalo);

      lines.push({
        line, lineMat, lineGeo, linePos, lineCol,
        halo, haloMat, haloGeo, haloPos, haloCol,
        outerHalo, outerHaloMat, outerHaloGeo, outerHaloPos, outerHaloCol,
        glow: null, glowMat: null, glowGeo: null, glowPos: null, glowCol: null,
        positions, colors, haloColors,
        seedIdx: s,
        phase: Math.random(),
      });
    }
    this._ribbonLines = lines;
  }

  /* ── Wing-tip vortex spirals — physics-based trajectories ── */
  _buildVortexSpirals(vortexDefs) {
    this._vortexLines = vortexDefs.map(def => {
      const positions = new Float32Array(VORTEX_PTS * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      // Additive line: brightness is opacity. Fade both ends so the
      // corkscrew grows out of the wing tip and dissolves downstream.
      const fade = new Float32Array(VORTEX_PTS * 3);
      for (let i = 0; i < VORTEX_PTS; i++) {
        const t = i / (VORTEX_PTS - 1);
        const f = Math.min(1, t / 0.1) * Math.min(1, (1 - t) / 0.4);
        fade[i * 3] = fade[i * 3 + 1] = fade[i * 3 + 2] = f * f * (3 - 2 * f);
      }
      geo.setAttribute('color', new THREE.BufferAttribute(fade, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xddeeff,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const line = new THREE.Line(geo, mat);
      this.group.add(line);
      return { line, mat, positions, def };
    });
  }

  /* ── Wake particles — turbulent Kármán-like vortex street ── */
  _buildWakeParticles(count) {
    const positions  = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 4); // vx vy vz vortexPhase
    const [hMin, hMax] = this._wakeHeightRange;
    const emitters   = this._wakeEmitters;
    const emitterIdx = new Uint8Array(count);

    for (let i = 0; i < count; i++) {
      if (emitters) {
        // Tire-anchored: each particle belongs to one of the 4 wheel
        // emitters + rear body, trailing downstream of it.
        const ei = i % emitters.length;
        emitterIdx[i] = ei;
        const em = emitters[ei];
        const spread = this._wakeSpread(0.5);
        positions[i * 3]     = em.x + rnd(-spread, spread);
        positions[i * 3 + 1] = em.y + rnd(-spread * 0.5, spread);
        positions[i * 3 + 2] = em.z + rnd(0.05, this._wakeLength(0.5));
      } else {
        // Legacy authored wake: spread in Z from 2 to 8 behind car.
        positions[i * 3]     = rnd(-this._wakeWidthX, this._wakeWidthX);
        positions[i * 3 + 1] = rnd(hMin, hMax);
        positions[i * 3 + 2] = rnd(2.2, 8.0);
      }
      // Lateral velocity with vortex phase offset (Kármán pattern)
      const side = i % 2 === 0 ? 1 : -1;
      velocities[i * 4]     = side * rnd(0.2, 0.9);       // vx — lateral drift
      velocities[i * 4 + 1] = rnd(-0.15, 0.20);           // vy — small vertical
      velocities[i * 4 + 2] = rnd(0.6, 2.8);              // vz — downstream
      velocities[i * 4 + 3] = rnd(0, Math.PI * 2);        // phase
    }
    this._wakeEmitterIdx = emitterIdx;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const mat = new THREE.PointsMaterial({
      color: 0xe8f4ff,
      size: 0.075,
      map: _makePuffTexture(),   // soft sprite — without it each point is a hard square
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this._wakePoints = new THREE.Points(geo, mat);
    this._wakeMat    = mat;
    this._wakePos    = positions;
    this._wakeVels   = velocities;
    this._wakeCount  = count;
    this.group.add(this._wakePoints);
  }

  /**
   * Store speed and retrace the flow shape when the QUANTIZED speedFactor
   * bucket changes (Phase 4). Within a bucket this is a plain setter —
   * zero per-frame cost.
   */
  setSpeed(speed) {
    this._speed = speed;
    const b = this._sfBucket();
    if (this._paths && b !== this._tracedBucket) {
      this._tracedBucket = b;
      this._retracePaths();
    }
  }

  /* Turn coupling — ribbons sweep with the apparent rotation of the air mass
   * around the turning car frame. ω is stored for future cues; the ribbon
   * bend itself comes from setPathBend so air and road can never diverge. */
  setTurnState(omega, _v) { this._turnOmega = omega; }

  /* Exact car-frame road bend (pathBendTable in track-path.js), refreshed
     per frame by main.js. Ribbons offset by bendLookup(table, z). */
  setPathBend(table) { this._pathBend = table; }

  /* |camera forward · flow axis| from main.js, per frame (see haloViewScale). */
  setViewAlignment(a) { this._viewAlign = a || 0; }

  /* ARCADE crosswind (game plan Phase C) — apparent lateral wind from the
   * strafe. main.js passes −vx (strafe right, vx > 0 ⇒ air sweeps −x in
   * the car frame). Ribbons shear by Δx = c·z/airV — the lateral drift a
   * parcel accumulates over its transit time to station z — applied at
   * the same point as the road bend so air and road never diverge. */
  setCrosswind(c) { this._crosswind = c || 0; }

  /* Aero-setup gains from the vehicle model ({frontWing, rearWing, floor},
   * ×1 at the reference setup). A loaded wing turns the air harder: its
   * bound circulation (trace-time vortex gamma) and the upwash it leaves in
   * its wake both scale with the gain. Quantised to 0.05 — a change retraces
   * the ribbons once, exactly like a speed-bucket change. */
  setAeroSetup(gains) {
    const q = (v) => Math.round((Number.isFinite(v) ? v : 1) / 0.05) * 0.05;
    const next = { frontWing: q(gains?.frontWing), rearWing: q(gains?.rearWing), floor: q(gains?.floor) };
    const cur = this._aeroGains;
    const wingChanged = cur.frontWing !== next.frontWing || cur.rearWing !== next.rearWing;
    this._aeroGains = next;
    if (wingChanged && this._paths) this._retracePaths();
  }

  /** Extra ribbon height [m] from wing upwash at car-local (z, seed y).
   *  Zero at the reference setup, so the default picture is unchanged. */
  _wingUpwash(zCar, seedY, speedFactor) {
    const g = this._aeroGains;
    const a = this._measure?.anchors;
    let dy = 0;
    const one = (anchor, gain, amp, fallbackY, fallbackZ) => {
      if (gain === 1) return;
      const wz = Number.isFinite(anchor?.z) ? anchor.z : fallbackZ;
      const wy = Number.isFinite(anchor?.y) ? anchor.y : fallbackY;
      const dz = zCar - wz;
      if (dz < -0.4) return;
      const hBand = Math.exp(-(((seedY - wy) / 0.45) ** 2));
      dy += (gain - 1) * amp * hBand * (1 - Math.exp(-(dz + 0.4) / 1.1));
    };
    one(a?.rearWing,  g.rearWing,  0.42, 0.85,  this._halfL * 0.75);
    one(a?.frontWing, g.frontWing, 0.20, 0.10, -this._halfL * 0.95);
    return dy * (0.35 + 0.65 * speedFactor);
  }

  setVisible(v) {
    this._visible = v;
    this.group.visible = v;
  }

  update(dt, t) {
    if (!this._visible) return;
    this._time += dt;

    const speedFactor = Math.min(this._speed / 350, 1);

    /* ── Ribbon streamlines — one THREE.Line per seed ── *
     * Lines are stable polylines: every vertex is written from the pre-traced
     * path in world space, with a small vortex-coupled nudge per frame. A
     * bright "puff" band slides along each line (vertex brightness wave) to
     * show flow direction without breaking line continuity.
     * ---------------------------------------------------------------------- */
    // Line is the crisp core — kept dim so the two halo layers dominate
    // visually (the user wants fog-like, not pinstripe ribbons).
    const ribbonOpacity   = Math.min(0.70, 0.30 + speedFactor * 0.40);
    // Puff-wave travel speed along the line, in vertex-indices per second.
    const PUFF_ADV_RATE   = 12 + speedFactor * 40;
    // Puff half-width (in vertex indices). Narrower at low speed (subtle),
    // wider at high speed (a visible pulse sweeping past).
    const PUFF_HALF_WIDTH = 4 + speedFactor * 8;

    if (this._ribbonLines) for (const R of this._ribbonLines) {
      const s    = R.seedIdx;
      const path = this._paths[s];
      if (!path || path.length < 2) continue;
      const seed = this._seeds[s];
      const isUnderfloor = seed.group === 'underfloor';

      // Venturi advection — the pulse IS the local flow speed. Underfloor
      // pulses accelerate through the throat / diffuser inlet by the
      // Bernoulli ratio √(1 − Cp) at the pulse's current position.
      let phaseRate = PUFF_ADV_RATE;
      if (isUnderfloor) {
        const pIdx   = Math.min(path.length - 1, Math.max(0, Math.floor(R.phase)));
        const zPulse = path[pIdx].eta * this._halfL;
        phaseRate *= venturiSpeedRatio(underfloorCp(zPulse, this._type, this._halfL, speedFactor));
      }
      R.phase += dt * phaseRate;
      while (R.phase >= path.length) R.phase -= path.length;

      const positions = R.positions;
      const colors    = R.colors;

      for (let i = 0; i < path.length; i++) {
        const pt  = path[i];
        const xi  = pt.xi;
        const eta = pt.eta;
        const zCar = eta * this._halfL;
        let y;
        if (isUnderfloor) {
          // Floor gap, then eased diffuser-ramp upwash — not the side-view
          // cylinder flow, which would lift the ribbon over the nose.
          y = underfloorY(zCar, seed.y);
        } else {
          // Per-vertex vertical delta from side-view potential flow — same as
          // the old smoke system so ribbons still rise over the nose & halo.
          const dy = this._verticalDelta(eta, seed.y);
          y = seed.y + dy * Math.max(0, Math.min(1, (eta + 1) / 2))
            + this._wingUpwash(zCar, seed.y, speedFactor);
        }

        const w = this._toWorld(xi, eta, y);
        let wx = w.x, wy = w.y, wz = w.z;

        // Vortex-coupled drift — bend the ribbon near wing-tip vortex cores.
        if (this._vortexDefs) {
          for (const def of this._vortexDefs) {
            const vxiC = def.wx / this._halfW;
            const vetaC = def.wz / this._halfL;
            const dx = xi - vxiC, de = eta - vetaC;
            const rcN = def.rc / Math.min(this._halfW, this._halfL);
            if (dx * dx + de * de < (rcN * 3) ** 2) {
              const vv = vortexVelocity(xi, eta, vxiC, vetaC, def.gamma, rcN);
              wx += vv.vxi  * this._halfW * speedFactor * 0.08;
              wz += vv.veta * this._halfL * speedFactor * 0.08;
            }
          }
        }

        // Body-occupancy deflection — if the line would pass through the
        // car body, lift it along the gradient so the ribbon hugs the shell
        // instead of cutting through it. Underfloor ribbons skip this: they
        // sit below the underside by construction, and voxel blur at the
        // floor plane would wrongly eject them upward through the body.
        // FRAME: the SDF is world-voxelized; wy is car-local (group lifted
        // by baseY), so sample/gradient look up at wy + _baseY. The nudge
        // itself stays in car-local wy — gradient direction is
        // frame-independent.
        const wyWorld = wy + (this._baseY || 0);
        if (this._occupancy && !isUnderfloor && this._occupancy.sample(wx, wyWorld, wz) > 0.5) {
          const g = this._occupancy.gradient
            ? this._occupancy.gradient(wx, wyWorld, wz)
            : { x: 0, y: 1, z: 0 };
          const mag = Math.hypot(g.x, g.y, g.z) || 1;
          const lift = 0.12;
          wx += (g.x / mag) * lift;
          wy += (g.y / mag) * lift;
          wz += (g.z / mag) * lift;
        }

        positions[i * 3]     = wx;
        positions[i * 3 + 1] = wy;
        positions[i * 3 + 2] = wz;

        // Per-vertex brightness wave — a Gaussian pulse centred on R.phase,
        // travelling along the line. Keeps a visible baseline so the line
        // reads even where the pulse isn't currently sitting.
        let d = Math.abs(i - R.phase);
        if (d > path.length / 2) d = path.length - d;
        const pulse    = Math.exp(-(d * d) / (2 * PUFF_HALF_WIDTH * PUFF_HALF_WIDTH));
        // Underfloor streaks have no fog halos, so the line itself carries
        // the visual weight — higher resting brightness, pulse rides on top.
        const baseline = isUnderfloor ? 0.70 : 0.35;
        let bright     = baseline + pulse * (isUnderfloor ? 0.30 : 0.65);
        // Base near-white smoke; underfloor vertices blend toward the CFD
        // Cp palette where the ground effect is active (suction → cyan,
        // fading with speedFactor² so the ribbon is white at rest).
        let cr = 0.92, cg = 0.95, cb = 1.00;
        if (isUnderfloor) {
          // Streaks emerge from nothing and dissolve — end fades keep them
          // reading as smoke filaments, not stripes painted on the tarmac.
          const fIn  = Math.min(1, i / UF_FADE_IN_VERTS);
          const fOut = Math.min(1, (path.length - 1 - i) / UF_FADE_OUT_VERTS);
          bright *= fIn * fIn * (3 - 2 * fIn) * fOut * fOut * (3 - 2 * fOut);
          const cpEff = underfloorCp(zCar, this._type, this._halfL, speedFactor);
          if (cpEff !== 0) {
            const c    = cpToColor(cpEff);
            const mixW = underfloorTintMix(cpEff);
            cr += (c.r - cr) * mixW;
            cg += (c.g - cg) * mixW;
            cb += (c.b - cb) * mixW;
          }
        } else if (this._pathEarly && this._pathEarly[s]) {
          // Early-terminated ribbon (stagnation line or vent-captured lane):
          // dissolve the tail instead of hard-stopping mid-air.
          const fT = Math.min(1, (path.length - 1 - i) / RIBBON_TAIL_FADE_VERTS);
          bright *= fT * fT * (3 - 2 * fT);
        }
        colors[i * 3]     = cr * bright;
        colors[i * 3 + 1] = cg * bright;
        colors[i * 3 + 2] = cb * bright;

        // Fog halos fade in along the flow — crisp laminar entry, fog
        // developing over the body/wake (see fogEnvelope).
        if (R.haloColors) {
          const env = fogEnvelope(eta);
          R.haloColors[i * 3]     = colors[i * 3]     * env;
          R.haloColors[i * 3 + 1] = colors[i * 3 + 1] * env;
          R.haloColors[i * 3 + 2] = colors[i * 3 + 2] * env;
        }
      }

      // Underfloor streaks are straight by construction and keep their
      // exact channel heights.
      if (!isUnderfloor) smoothPolyline(positions, path.length);

      // Applied after the smoothing so every vertex sits exactly on the
      // road curve.
      // Turn coupling — bend the ribbon along the ACTUAL road curve
      // (pathBendTable), so streamlines and track stay coherent
      // mid-corner instead of shearing by a rigid-rotation heuristic.
      // ARCADE crosswind — uniform shear growing downstream (Phase C).
      // Same application point as the road bend. airV floored at 8 m/s
      // (transit time undefined at rest). setCrosswind(−vx): strafe
      // right ⇒ streamlines drift −x (sign chain in effects.test.js).
      if (this._pathBend || this._crosswind) {
        const shear = (this._crosswind || 0) / Math.max(this._speed / 3.6, 8);
        for (let i = 0; i < path.length; i++) {
          const wz = positions[i * 3 + 2];
          positions[i * 3] += (this._pathBend ? bendLookup(this._pathBend, wz) : 0) + shear * wz;
        }
      }

      // All geometries share the same Float32Array but each BufferAttribute
      // carries its own needsUpdate flag — flip all of them.
      R.linePos.needsUpdate = true;
      R.lineCol.needsUpdate = true;
      if (isUnderfloor) {
        // No halos — the crisp bright line IS the venturi streak; the tight
        // glow rides the same buffers for thickness at speed.
        R.lineMat.opacity = Math.min(0.95, 0.55 + speedFactor * 0.40);
        R.glowPos.needsUpdate = true;
        R.glowCol.needsUpdate = true;
        R.glowMat.opacity = 0.30 + speedFactor * 0.45;
        R.glowMat.size    = 0.10 + speedFactor * 0.06;
      } else {
        R.haloPos.needsUpdate      = true;
        R.haloCol.needsUpdate      = true;
        R.outerHaloPos.needsUpdate = true;
        R.outerHaloCol.needsUpdate = true;
        // Crisp line stays dim; two halo layers stack to read as fog. Inner
        // halo is mid-sized / denser; outer halo is big / low-opacity haze.
        // Opacities are budgeted for SIDE views: all 7 xi-lanes project onto
        // the same pixels from a low angle, so additive halos stack ×7 — the
        // old 0.65/0.30 maxima summed to a white wall that hid the car.
        // Looking along the flow stacks deeper still — haloViewScale thins it.
        const viewScale = haloViewScale(this._viewAlign || 0);
        R.lineMat.opacity      = ribbonOpacity;
        R.haloMat.opacity      = (0.18 + speedFactor * 0.12) * viewScale;
        R.haloMat.size         = 0.55 + speedFactor * 0.10;
        R.outerHaloMat.opacity = (0.05 + speedFactor * 0.07) * viewScale;
        R.outerHaloMat.size    = 1.10 + speedFactor * 0.20;
      }
    }

    /* ── Vortex spirals — physics-based with vortexVelocity ── */
    const vortexRadius  = speedFactor * speedFactor * this._vortexMaxRadius;
    const vortexVisible = this._speed > 30;
    // Strouhal shedding oscillation
    const sheddingFreq  = this._strouhal * (this._speed / 3.6) / (this._halfW * 2);
    const sheddingPhase = this._time * sheddingFreq * Math.PI * 2;

    const groundY = this._groundY || 0;
    for (const { mat, positions: vPos, def } of this._vortexLines) {
      mat.opacity = vortexVisible ? speedFactor * 0.80 : 0;

      // Initialise vortex centre and trace it downstream using vortexVelocity
      let vxi = def.wx / this._halfW;
      let veta = def.wz / this._halfL;
      let vy  = def.wy;

      for (let i = 0; i < VORTEX_PTS; i++) {
        const decay = i / VORTEX_PTS;
        // Spiral angle grows with downstream travel
        const angle = decay * Math.PI * 2 * VORTEX_TURNS * def.sign + sheddingPhase * def.sign;
        const r     = vortexRadius * (1 - decay * 0.6);

        // Same radius sideways and up: a round corkscrew, not a flat wave.
        // The core sinks downstream but stays a radius clear of the road.
        const coreY  = Math.max(def.wy - decay * VORTEX_SINK, groundY + r + 0.03);
        const worldX = def.wx + Math.cos(angle) * r;
        const worldY = coreY + Math.sin(angle) * r;
        const worldZ = def.wz + decay * VORTEX_LENGTH;

        vPos[i * 3]     = worldX;
        vPos[i * 3 + 1] = worldY;
        vPos[i * 3 + 2] = worldZ;
      }
    }
    for (const vl of this._vortexLines) {
      vl.line.geometry.attributes.position.needsUpdate = true;
    }

    /* ── Wake particles — Kármán vortex street ── */
    const wakeOp = speedFactor * 0.70;
    this._wakeMat.opacity = wakeOp;
    const wp = this._wakePos;
    const wv = this._wakeVels;
    const [hMin, hMax] = this._wakeHeightRange;
    const kStrouhal    = this._strouhal * Math.PI * 2 * speedFactor * 4;

    for (let i = 0; i < this._wakeCount; i++) {
      const phase = wv[i * 4 + 3];
      // Kármán lateral oscillation modulates vx by shedding frequency
      const karmanLateral = Math.sin(kStrouhal * t + phase) * speedFactor * 0.6;

      wp[i * 3]     += (wv[i * 4]     * speedFactor + karmanLateral) * dt;
      wp[i * 3 + 1] += wv[i * 4 + 1] * dt * speedFactor;
      wp[i * 3 + 2] += wv[i * 4 + 2] * dt * speedFactor;

      if (this._wakeEmitters) {
        // Tire-anchored recycle: respawn AT the particle's emitter once it
        // drifts past the speed-scaled wake length. Spread widens with sf.
        const em = this._wakeEmitters[this._wakeEmitterIdx[i]];
        if (wp[i * 3 + 2] > em.z + this._wakeLength(speedFactor)) {
          const spread = this._wakeSpread(speedFactor);
          wp[i * 3]     = em.x + rnd(-spread, spread);
          wp[i * 3 + 1] = em.y + rnd(-spread * 0.5, spread);
          wp[i * 3 + 2] = em.z + rnd(0.05, 0.5);
        }
      } else if (wp[i * 3 + 2] > 9.0 || wp[i * 3 + 2] < 2.0) {
        const side = i % 2 === 0 ? 1 : -1;
        wp[i * 3]     = side * rnd(0.1, this._wakeWidthX * 0.7);
        wp[i * 3 + 1] = rnd(hMin, hMax);
        wp[i * 3 + 2] = rnd(2.2, 4.0);
      }
    }
    this._wakePoints.geometry.attributes.position.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.group);
  }
}

/* ════════════════════════════════════════════════════════════════ */
/*  RAIN EFFECT                                                     */
/* ════════════════════════════════════════════════════════════════ */

/* Per-car wheel/spray spawn positions */
const RAIN_POS = {
  F1: { sprayX: 0.73, sprayZ: 1.52, roosterX: 0.80, roosterZ: 1.65 },
  F2: { sprayX: 0.74, sprayZ: 1.48, roosterX: 0.81, roosterZ: 1.63 },
  F3: { sprayX: 0.66, sprayZ: 1.35, roosterX: 0.73, roosterZ: 1.50 },
  GT: { sprayX: 0.85, sprayZ: 1.55, roosterX: 0.93, roosterZ: 1.72 },
  STRATOS: { sprayX: 0.79, sprayZ: 1.08, roosterX: 0.86, roosterZ: 1.24 },
  EVO:     { sprayX: 0.79, sprayZ: 1.24, roosterX: 0.86, roosterZ: 1.40 },
};

/* Ground-splash lifetime (s) — a drop hitting the road kicks up a short
 * crown of secondary droplets. */
const SPLASH_LIFE = 0.25;

/* Shared soft-sprite mist material — round feathered points with per-particle
 * aSize/aFade attributes (PointsMaterial size/opacity are global). Used by the
 * splash pool, tire spray and rooster tails so all three read as the same
 * water. `uOpacity` is a global multiplier (driven per-frame by speedFactor
 * for spray/rooster; fixed 1.0 for splashes whose fade bakes in 0.5). */
export function _makeMistMaterial(colorHex, baseOpacity) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor:   { value: new THREE.Color(colorHex) },
      uOpacity: { value: baseOpacity },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aFade;
      varying float vFade;
      void main() {
        vFade = aFade;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (300.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vFade;
      void main() {
        vec2 d = gl_PointCoord - vec2(0.5);
        float r = length(d);
        if (r > 0.5) discard;
        float soft = smoothstep(0.5, 0.15, r);
        gl_FragColor = vec4(uColor, uOpacity * vFade * soft);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/* Drop palette is 0xbfd8e8; spray/rooster mist sits slightly desaturated. */
const MIST_TINT = 0xc4d8e6;

export class RainEffect {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'rain';
    scene.add(this.group);

    this._speed    = 0;
    this._visible  = false;
    this._rainPos  = RAIN_POS.F1;
    this._turnALat = 0;   // centrifugal accel v·ω while turning (m/s²)
    this._crosswind = 0;  // arcade strafe apparent wind, m/s (setCrosswind)
    this._flowCoupling = null;   // Phase 5: airflow sampler wiring (main.js)

    this._buildDroplets();
    this._buildSpray();
    this._buildWetGround();
    this._buildRoosterTails();
    this._buildSplashes();
    this.group.visible = false;
  }

  _buildSplashes() {
    const COUNT = 256;
    const positions = new Float32Array(COUNT * 3);
    const sizes     = new Float32Array(COUNT);
    const fades     = new Float32Array(COUNT);
    const life      = new Float32Array(COUNT).fill(SPLASH_LIFE);  // start expired
    const vy        = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) positions[i * 3 + 1] = -999;  // parked off-scene

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aFade', new THREE.BufferAttribute(fades, 1));

    // Per-particle size/opacity needs a shader — PointsMaterial is global.
    // uOpacity 1.0 ⇒ output identical to the pre-helper splash shader.
    const mat = _makeMistMaterial(0xbfd8e8, 1.0);

    this._splashPoints = new THREE.Points(geo, mat);
    this.group.add(this._splashPoints);

    this._splashPos   = positions;
    this._splashSize  = sizes;
    this._splashFade  = fades;
    this._splashLife  = life;
    this._splashVy    = vy;
    this._splashCount = COUNT;
    this._splashNext  = 0;   // ring-buffer cursor — oldest slot is recycled
  }

  /** Activate the next ring-buffer slot at a ground-impact point. */
  _spawnSplash(x, z) {
    const i = this._splashNext;
    this._splashNext = (i + 1) % this._splashCount;
    this._splashPos[i * 3]     = x;
    this._splashPos[i * 3 + 1] = -0.34;
    this._splashPos[i * 3 + 2] = z;
    this._splashLife[i] = 0;
    this._splashVy[i]   = rnd(0.3, 1.0);
    this._splashSize[i] = 0.05;
    this._splashFade[i] = 0.5;
  }

  _buildDroplets() {
    const COUNT = 1200;
    // Buffer stores tail + head per droplet (2 vertices × 3 floats = 6 per droplet)
    const positions = new Float32Array(COUNT * 2 * 3);
    const colors    = new Float32Array(COUNT * 2 * 3);
    const vels      = new Float32Array(COUNT);
    const sizes     = new Float32Array(COUNT);

    for (let i = 0; i < COUNT; i++) {
      const x = rnd(-5, 5), y = rnd(0.5, 8), z = rnd(-6, 6);
      positions.set([x, y, z, x, y, z], i * 6);
      // Drop-size distribution: rnd² skews small (drizzle dominates real
      // rain). Terminal velocity 4–9 m/s and brightness both follow size.
      const s = 0.25 + 0.75 * Math.pow(rnd(0, 1), 2);
      sizes[i] = s;
      vels[i]  = 4 + 5 * s;
      const b  = 0.45 + 0.55 * s;
      // Vertex order per droplet: [tail, head]. Tail = oldest position of
      // the motion-blur streak ⇒ dimmest (0.35× head).
      colors.set([b * 0.35, b * 0.35, b * 0.35, b, b, b], i * 6);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.LineBasicMaterial({
      color: 0xbfd8e8,
      transparent: true,
      opacity: 0.55,
      vertexColors: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.droplets = new THREE.LineSegments(geo, mat);
    this.group.add(this.droplets);

    this._dPos   = positions;
    this._dVels  = vels;
    this._dSizes = sizes;
    this._dCount = COUNT;
    this._dMat   = mat;
    // Phase 5: per-droplet coupled velocities — written ONLY while airflow
    // coupling is active, so the uncoupled update path stays byte-identical.
    this._dVelX  = new Float32Array(COUNT);
    this._dVelZ  = new Float32Array(COUNT);
  }

  _buildSpray() {
    const COUNT = 300;
    const positions = new Float32Array(COUNT * 3);
    const vels      = new Float32Array(COUNT * 3);

    const spawnSpray = (i) => {
      const sx   = this._rainPos.sprayX;
      const side = i % 2 === 0 ? -sx : sx;
      positions[i * 3]     = side + rnd(-0.1, 0.1);
      positions[i * 3 + 1] = 0.25;
      positions[i * 3 + 2] = this._rainPos.sprayZ + rnd(-0.1, 0.1);
      vels[i * 3]     = (side < 0 ? -1 : 1) * rnd(0.2, 0.8);
      vels[i * 3 + 1] = rnd(1.0, 3.0);
      vels[i * 3 + 2] = rnd(1.0, rnd(1.5, 4.5));
      // Phase 5: bias the launch by the airflow at the emitter (gated like
      // droplet coupling so behavior is unchanged with airflow off).
      const cpl = this._flowCoupling;
      if (cpl && Math.min(this._speed / 350, 1) >= 0.15) {
        const f = cpl.sampler(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        vels[i * 3]     += f.vx * 0.15;
        vels[i * 3 + 1] += f.vy * 0.15;
        vels[i * 3 + 2] += f.vz * 0.15;
      }
    };

    for (let i = 0; i < COUNT; i++) spawnSpray(i);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    // Presentation-only life-driven mist: aSize 0.035 → 0.10 (expanding
    // cloud), aFade 1 → 0. update() rewrites both every frame from
    // _sprayLife; the fills below just make the first frame coherent.
    const life  = new Float32Array(COUNT).fill(0).map(() => rnd(0, 1));
    const sizes = new Float32Array(COUNT);
    const fades = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      sizes[i] = 0.035 + 0.065 * life[i];
      fades[i] = 1 - life[i];
    }
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aFade', new THREE.BufferAttribute(fades, 1));

    const mat = _makeMistMaterial(MIST_TINT, 0);

    this.spray = new THREE.Points(geo, mat);
    this.group.add(this.spray);

    this._sPos   = positions;
    this._sVels  = vels;
    this._sCount = COUNT;
    this._sMat   = mat;
    this._spawnSpray = spawnSpray;
    this._sprayLife  = life;
    this._sSize = sizes;
    this._sFade = fades;
  }

  _buildRoosterTails() {
    const COUNT = 300; // 150 per rear wheel
    const positions = new Float32Array(COUNT * 3);
    const vels      = new Float32Array(COUNT * 3);

    for (let i = 0; i < COUNT; i++) {
      const side = i < COUNT / 2 ? -1 : 1;
      positions[i * 3]     = side * this._rainPos.roosterX + rnd(-0.1, 0.1);
      positions[i * 3 + 1] = rnd(0, 0.5);
      positions[i * 3 + 2] = this._rainPos.roosterZ + rnd(-0.1, 0.1);
      vels[i * 3]     = side * rnd(0.5, 2);   // lateral fan
      vels[i * 3 + 1] = rnd(0, 4);            // upward
      vels[i * 3 + 2] = rnd(2, 5);            // rearward
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    // Presentation-only plume life (ages at 1.4/s ≈ typical flight time):
    // aSize 0.04 → 0.15 growth, aFade 1 → 0. Recycle stays authoritative on
    // the y/z bounds — life only caps the fade (invisible until recycled).
    const life  = new Float32Array(COUNT).fill(0).map(() => rnd(0, 1));
    const sizes = new Float32Array(COUNT);
    const fades = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      sizes[i] = 0.04 + 0.11 * life[i];
      fades[i] = 1 - life[i];
    }
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aFade', new THREE.BufferAttribute(fades, 1));

    const mat = _makeMistMaterial(MIST_TINT, 0);

    this._roosterPoints = new THREE.Points(geo, mat);
    this.group.add(this._roosterPoints);
    this._roosterPos   = positions;
    this._roosterVels  = vels;
    this._roosterCount = COUNT;
    this._roosterMat   = mat;
    this._roosterLife  = life;
    this._roosterSize  = sizes;
    this._roosterFade  = fades;
  }

  _buildWetGround() {
    const geo = new THREE.PlaneGeometry(4.5, 9.0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x2a4a6a,
      roughness: 0.08,
      metalness: 0.75,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      alphaMap: (_wetMaskTex ||= _makeWetMaskTexture()),
    });
    const plane = new THREE.Mesh(geo, mat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = -0.329;
    this.group.add(plane);
    this._wetMat = mat;
  }

  setSpeed(speed) { this._speed = speed; }

  /**
   * Rain intensity 0 (drizzle) … 1 (downpour). Scales how many streaks
   * fall, how opaque they are, and how thick the spray, rooster tails and
   * standing-water sheen are. 1 (the default) is the original look.
   */
  setIntensity(i) {
    this._intensity = Math.min(1, Math.max(0, Number.isFinite(i) ? i : 1));
    const frac = 0.2 + 0.8 * this._intensity;
    this.droplets?.geometry?.setDrawRange?.(0, Math.max(2, Math.floor(this._dCount * frac)) * 2);
  }

  /** 1 at full intensity, 0.35 in a drizzle. */
  _wetScale() { return 0.35 + 0.65 * (this._intensity ?? 1); }

  /* Turn coupling — store the REAL centrifugal pseudo-accel a_lat = v·ω.
   * Free water (spray, rooster tails) accumulates it; falling streaks lean. */
  setTurnState(omega, v) { this._turnALat = rainLateralAccel(v, omega); }

  /* ARCADE crosswind (game plan Phase C) — additive lateral VELOCITY on the
   * falling streaks (distinct from the ω-based rainLateralAccel term).
   * main.js passes −vx: strafe right ⇒ rain sweeps −x past the car. */
  setCrosswind(c) { this._crosswind = c || 0; }

  /**
   * Phase 5 (part-precision): attach the airflow field. `sampler(x,y,z)`
   * returns car-frame flow velocity (m/s); `occupancy` (optional) triggers
   * body-splash respawns; `env` bounds the coupling region
   * (|x| ≤ 1.6·halfW, |z| ≤ 1.5·halfL, y ≤ topY). Passing null disarms the
   * coupling entirely — rain behavior reverts to the uncoupled baseline.
   */
  setFlowCoupling(sampler, occupancy, env) {
    if (typeof sampler !== 'function') {
      this._flowCoupling = null;
      this._dVelX?.fill(0);
      this._dVelZ?.fill(0);
      return;
    }
    this._flowCoupling = {
      sampler,
      occupancy: occupancy || null,
      env: env || { halfW: 0.9, halfL: 2.4, topY: 1.6 },
    };
  }

  setCarType(type, measure) {
    // Prefer measured rear-axle position when the car builder exposed it.
    // Falls back to the per-type RAIN_POS table for procedural cars that
    // didn't publish a measure, or when measure.rearAxleZ is absent.
    const base = RAIN_POS[type] || RAIN_POS.F1;
    if (measure && typeof measure.rearAxleZ === 'number') {
      // Spray originates from the wheel contact patch (just outboard of
      // the tyre) and the rooster tail sweeps slightly further back and
      // wider — nudges preserved from the authored RAIN_POS deltas.
      const axleX = (typeof measure.rearAxleX === 'number')
        ? measure.rearAxleX
        : base.sprayX;
      const axleZ = measure.rearAxleZ;
      const sprayDx   = base.roosterX - base.sprayX;     // rooster sits ~0.07-0.08 outboard
      const sprayDz   = base.roosterZ - base.sprayZ;     // rooster trails ~0.13-0.17 aft
      this._rainPos = {
        sprayX:   axleX,
        sprayZ:   axleZ,
        roosterX: axleX + sprayDx,
        roosterZ: axleZ + sprayDz,
      };
    } else {
      this._rainPos = base;
    }
    // Re-place rooster tail particles at the new car's rear wheel positions
    for (let i = 0; i < this._roosterCount; i++) {
      const side = i < this._roosterCount / 2 ? -1 : 1;
      this._roosterPos[i * 3]     = side * this._rainPos.roosterX + rnd(-0.1, 0.1);
      this._roosterPos[i * 3 + 1] = rnd(0, 0.5);
      this._roosterPos[i * 3 + 2] = this._rainPos.roosterZ + rnd(-0.1, 0.1);
      this._roosterVels[i * 3]     = side * rnd(0.5, 2);
      this._roosterVels[i * 3 + 1] = rnd(1.0, 3.0);
      this._roosterVels[i * 3 + 2] = rnd(2, 5);
    }
    // Re-place spray particles
    for (let i = 0; i < this._sCount; i++) {
      this._spawnSpray(i);
      this._sprayLife[i] = rnd(0, 1);
    }
  }

  setVisible(v) {
    this._visible = v;
    this.group.visible = v;
  }

  /** Upstream-biased respawn — with the real rearward sweep the spawn box
   *  would otherwise empty past the car. */
  _respawnDrop(i) {
    const dp = this._dPos;
    dp[i * 6]     = rnd(-6, 6);
    dp[i * 6 + 1] = rnd(4, 9);
    dp[i * 6 + 2] = rnd(-8, 2);
  }

  update(dt, _t) {
    if (!this._visible) return;

    const speedFactor = Math.min(this._speed / 350, 1);
    // Apparent headwind sweeping drops rearward. Physical value at 350 km/h
    // is ~97 m/s; capped at 30 m/s (≈⅓) for legibility — at 80 km/h ≈ 6.9,
    // still subtle.
    const windRear = speedFactor * 30;

    // P4: deterministic wind gusts sway BOTH the drift and the streak
    // orientation; the density wave breathes the streak opacity. Part of
    // the baseline on coupled AND uncoupled paths (t defaults to 0 for
    // callers that omit it — gust(0) is exactly zero).
    const t = _t || 0;
    const gust = gustVector(t);
    this._dMat.opacity = 0.55 * rainDensity(t) * this._wetScale();

    // Streak rendering — update tail position then compute head
    const dp = this._dPos;
    // Turn coupling: falling drops pick up lateral speed ≈ a_lat × mean fall
    // time (~0.4 s); the streak leans outward because vel.x ≠ 0.
    const aLat = this._turnALat;
    const turnDrift = aLat * 0.4;
    // Arcade crosswind rides the same shared lateral term — position drift
    // AND streak orientation lean together (zero in sim: byte-identical).
    const driftX = turnDrift + gust.gx + this._crosswind;
    const sweepZ = windRear + gust.gz;
    // Phase 5: airflow coupling — only above the sf gate, and only inside
    // the envelope. With coupling off this loop is byte-identical to the
    // uncoupled baseline (the coupled-velocity arrays are never touched).
    const cpl = this._flowCoupling;
    const coupleOn = !!(cpl && speedFactor >= 0.15);
    const K_COUPLE = 0.6;
    for (let i = 0; i < this._dCount; i++) {
      // Splash pool piggybacks on the first 256 iterations (no extra pass).
      // Aging runs BEFORE this drop's ground check so a splash spawned this
      // frame keeps life 0 until the next frame.
      if (i < this._splashCount && this._splashLife[i] < SPLASH_LIFE) {
        this._splashLife[i] += dt;
        if (this._splashLife[i] >= SPLASH_LIFE) {
          this._splashPos[i * 3 + 1] = -999;   // expired — park off-scene
          this._splashFade[i] = 0;
        } else {
          this._splashVy[i]          -= 9.8 * dt;
          this._splashPos[i * 3 + 1] += this._splashVy[i] * dt;
          const u = this._splashLife[i] / SPLASH_LIFE;
          this._splashSize[i] = 0.05 - 0.03 * u;    // 0.05 → 0.02 shrink
          this._splashFade[i] = (1 - u) * 0.5;
        }
      }
      dp[i * 6]     += dt * driftX;
      dp[i * 6 + 1] -= dt * this._dVels[i];
      dp[i * 6 + 2] += dt * sweepZ;
      if (coupleOn) {
        const x = dp[i * 6], y = dp[i * 6 + 1], z = dp[i * 6 + 2];
        const env = cpl.env;
        if (Math.abs(x) <= 1.6 * env.halfW && Math.abs(z) <= 1.5 * env.halfL && y <= env.topY) {
          const f = cpl.sampler(x, y, z);
          this._dVelX[i] += f.vx * K_COUPLE * dt;
          this._dVelZ[i] += f.vz * K_COUPLE * dt;
        }
        dp[i * 6]     += this._dVelX[i] * dt;
        dp[i * 6 + 2] += this._dVelZ[i] * dt;
        // Body splash — a drop that reaches the body respawns from the sky.
        if (cpl.occupancy && cpl.occupancy.sample(dp[i * 6], dp[i * 6 + 1], dp[i * 6 + 2]) > 0.5) {
          this._respawnDrop(i);
          this._dVelX[i] = 0;
          this._dVelZ[i] = 0;
        }
      }
      if (dp[i * 6 + 1] < -0.35) {
        // Ground hit — kick up a splash at the impact point.
        this._spawnSplash(dp[i * 6], dp[i * 6 + 2]);
        this._respawnDrop(i);
        if (coupleOn) { this._dVelX[i] = 0; this._dVelZ[i] = 0; }
      } else if (dp[i * 6 + 2] > 7) {
        // Swept past the car — wrap upstream at the SAME height. A sky
        // respawn here would empty the box at car height (fall 4–9 m/s vs
        // sweep 30 m/s ⇒ drops re-entering at y 4–9 stay above the car all
        // the way across); the z-wrap keeps density uniform.
        dp[i * 6 + 2] -= 15;
        if (coupleOn) { this._dVelX[i] = 0; this._dVelZ[i] = 0; }
      }
      // Velocity-aligned streak: head = tail + v̂·L (≈12 ms exposure).
      // Coupled velocities are always zero while coupling is off, so the
      // uncoupled streak is exactly (turnDrift + gx, −vFall, windRear + gz).
      const vx = driftX + this._dVelX[i];
      const vy = -this._dVels[i];
      const vz = sweepZ + this._dVelZ[i];
      const vm = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const L  = Math.min(Math.max(vm * 0.012, 0.05), 0.9);
      const k  = L / vm;
      dp[i * 6 + 3] = dp[i * 6]     + vx * k;
      dp[i * 6 + 4] = dp[i * 6 + 1] + vy * k;
      dp[i * 6 + 5] = dp[i * 6 + 2] + vz * k;
    }
    this.droplets.geometry.attributes.position.needsUpdate = true;
    {
      const sa = this._splashPoints.geometry.attributes;
      sa.position.needsUpdate = true;
      sa.aSize.needsUpdate    = true;
      sa.aFade.needsUpdate    = true;
    }

    // Change 4: proper gravity accumulation (9.8 m/s²) for spray
    const sp = this._sPos, sv = this._sVels;
    for (let i = 0; i < this._sCount; i++) {
      this._sprayLife[i] += dt * 2.0;
      sv[i * 3]     += aLat * dt;           // centrifugal drift while turning
      sv[i * 3 + 1] -= 9.8 * dt;            // accumulate gravity into vy
      sp[i * 3]     += sv[i * 3]     * dt;
      sp[i * 3 + 1] += sv[i * 3 + 1] * dt;
      sp[i * 3 + 2] += sv[i * 3 + 2] * dt * (1 + speedFactor);

      if (this._sprayLife[i] > 1 || sp[i * 3 + 1] < -0.3) {
        this._sprayLife[i] = 0;
        this._spawnSpray(i);
      }
      // Presentation: mist expands and thins as it lives.
      const sprayLife = Math.min(this._sprayLife[i], 1);
      this._sSize[i] = 0.035 + 0.065 * sprayLife;
      this._sFade[i] = 1 - sprayLife;
    }
    {
      const sa = this.spray.geometry.attributes;
      sa.position.needsUpdate = true;
      sa.aSize.needsUpdate    = true;
      sa.aFade.needsUpdate    = true;
    }
    this._sMat.uniforms.uOpacity.value = speedFactor * 0.65 * this._wetScale();

    this._wetMat.opacity = speedFactor * 0.40 * this._wetScale();

    this._updateRoosterTails(dt, speedFactor);
  }

  _updateRoosterTails(dt, speedFactor) {
    if (this._speed <= 20) {
      this._roosterMat.uniforms.uOpacity.value = 0;
      return;
    }
    const rp = this._roosterPos;
    const rv = this._roosterVels;

    for (let i = 0; i < this._roosterCount; i++) {
      // Presentation life — capped at 1 (fully faded until bounds recycle).
      this._roosterLife[i] = Math.min(1, this._roosterLife[i] + dt * 1.4);
      rv[i * 3]     += this._turnALat * dt;  // centrifugal drift while turning
      rv[i * 3 + 1] -= 9.8 * dt;             // gravity
      rp[i * 3]     += rv[i * 3]     * dt;
      rp[i * 3 + 1] += rv[i * 3 + 1] * dt;
      rp[i * 3 + 2] += rv[i * 3 + 2] * dt;

      if (rp[i * 3 + 1] < -0.1 || rp[i * 3 + 2] > 4.0) {
        const side = i < this._roosterCount / 2 ? -1 : 1;
        rp[i * 3]     = side * this._rainPos.roosterX + rnd(-0.1, 0.1);
        rp[i * 3 + 1] = rnd(0, 0.2);
        rp[i * 3 + 2] = this._rainPos.roosterZ + rnd(-0.1, 0.1);
        rv[i * 3]     = side * rnd(0.5, 2);
        rv[i * 3 + 1] = rnd(1.0, 3.0);  // reset vy so gravity accumulation restarts
        rv[i * 3 + 2] = rnd(2, 5);
        // Phase 5: bias the relaunch by the airflow at the emitter.
        const cpl = this._flowCoupling;
        if (cpl && speedFactor >= 0.15) {
          const f = cpl.sampler(rp[i * 3], rp[i * 3 + 1], rp[i * 3 + 2]);
          rv[i * 3]     += f.vx * 0.15;
          rv[i * 3 + 1] += f.vy * 0.15;
          rv[i * 3 + 2] += f.vz * 0.15;
        }
        this._roosterLife[i] = 0;   // fresh plume at the contact patch
      }
      // Presentation: plume grows 0.04 → 0.15 and fades over its life.
      const life = this._roosterLife[i];
      this._roosterSize[i] = 0.04 + 0.11 * life;
      this._roosterFade[i] = 1 - life;
    }

    {
      const ra = this._roosterPoints.geometry.attributes;
      ra.position.needsUpdate = true;
      ra.aSize.needsUpdate    = true;
      ra.aFade.needsUpdate    = true;
    }
    this._roosterMat.uniforms.uOpacity.value = speedFactor * 0.75 * this._wetScale();
  }

  dispose() {
    this.scene.remove(this.group);
  }
}

