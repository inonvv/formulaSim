/**
 * drive-mode.js — DRIVE mode: the user has the pedals (pure, no THREE / DOM).
 *
 * The car steers itself along the driven line. The driver owns the speed:
 * arrive too fast and the tyres cannot hold the curve, so the car slides to
 * the outside, across the kerb and onto the grass, until it is slow enough
 * to come back. The forces themselves live in vehicle-model.js.
 *
 * Sign convention (as game-mode.js): x > 0 = car to the RIGHT of its line;
 * κ > 0 = left turn, so running wide in a left turn grows x.
 */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** e.key (lower case) → pedal. */
export const PEDAL_KEYS = { w: 'throttle', arrowup: 'throttle', s: 'brake', arrowdown: 'brake' };

const PRESS_S   = 0.25;   // s for a held key to reach full pedal
const RELEASE_S = 0.12;   // s to let go
const SLIDE_MAX = 15;     // m/s² cap on the outward slide — keeps it readable
const RETURN_V  = 2.5;    // m/s fastest steer back to the line
const BRAKE_LEAD_S = 0.15;

/** What the tyres stand on: grip multiplier + extra rolling drag [m/s²]. */
export const SURFACE = {
  road:  { grip: 1,    drag: 0 },
  grass: { grip: 0.45, drag: 4 },
};

/** Lateral limits per track type, metres from the road centre to the car's centre. */
export const ROAD_LIMITS = {
  test:    { edge: 5.3, wall: 5.3 },    // barriers stand right at the edge
  circuit: { edge: 5.5, wall: 10 },     // grass and gravel, then the tyre wall (11.7)
};

export function createDriveState() {
  return { throttle: 0, brake: 0, x: 0, vx: 0, surface: 'road', onWall: false, hitWall: false };
}

/** Ramp the pedals toward the held keys / touch pads. Brake overrides throttle. */
export function stepPedals(d, held, dt) {
  if (!(dt > 0)) return d;
  const ramp = (cur, on) => clamp(cur + (on ? dt / PRESS_S : -dt / RELEASE_S), 0, 1);
  d.brake = ramp(d.brake, !!held.brake);
  d.throttle = ramp(d.throttle, !!held.throttle && !held.brake);
  return d;
}

/** 'road' | 'grass' for a car at x, with the road centre `center` m right of the line. */
export function surfaceAt(x, center, road) {
  return Math.abs(x - center) > road.edge ? 'grass' : 'road';
}

/**
 * Advance the sideways slide one frame.
 * @param {object} inp v [m/s], kappa [1/m], ayMax [m/s²], center [m], road, dt
 */
export function stepRunWide(d, { v, kappa, ayMax, center = 0, road, dt }) {
  d.hitWall = false;
  if (!(dt > 0) || !(v > 0.1)) { d.vx = 0; return d; }
  const demand = v * v * kappa;
  const excess = clamp(demand - clamp(demand, -ayMax, ayMax), -SLIDE_MAX, SLIDE_MAX);
  if (excess !== 0) {
    d.vx += excess * dt;
  } else {
    const back = clamp(-0.9 * d.x, -RETURN_V, RETURN_V) * Math.min(1, v / 15);
    d.vx += (back - d.vx) * (1 - Math.exp(-dt / 0.35));
  }
  d.x += d.vx * dt;
  const lat = d.x - center;
  if (Math.abs(lat) >= road.wall) {
    d.x = center + Math.sign(lat) * road.wall;
    d.vx = 0;
    d.hitWall = !d.onWall;
    d.onWall = true;
  } else if (Math.abs(lat) < road.wall - 0.3) {
    d.onWall = false;
  }
  if (Math.abs(d.x) < 1e-3 && Math.abs(d.vx) < 1e-3) { d.x = 0; d.vx = 0; }
  d.surface = surfaceAt(d.x, center, road);
  return d;
}

/** Extra slowing from the surface and from a slide [m/s²]. Fades out at walking
 *  pace so a car on wet grass can still drive off. */
export function surfaceDrag(d, v, overLimit) {
  return (SURFACE[d.surface].drag + (overLimit ? 3 : 0)) * Math.min(1, v / 15);
}

/** Outside DRIVE mode: glide the leftover offset back to the line. */
export function easeBack(d, dt) {
  d.vx = 0;
  d.surface = 'road';
  d.x *= Math.exp(-dt / 0.5);
  if (Math.abs(d.x) < 1e-3) d.x = 0;
  return d;
}

/**
 * The next corner to brake for: { v, dist } — the lowest planned speed after
 * a clear drop, and the metres to it. null when none lies within `reach`.
 */
export function nextCorner(plan, s, reach = 600) {
  if (!plan) return null;
  let top = plan.vAt(s), low = top, lowAt = 0;
  for (let ds = 5; ds <= reach; ds += 5) {
    const v = plan.vAt(s + ds);
    if (v < low) { low = v; lowAt = ds; }
    else if (v > low + 0.5) {
      if (low < top * 0.9) return { v: low, dist: lowAt };
      top = Math.max(top, v); low = v; lowAt = ds;
    }
  }
  return low < top * 0.9 ? { v: low, dist: lowAt } : null;
}

/** True when the car is above the planned speed a beat ahead: brake now. */
export function shouldBrake(plan, s, v) {
  return !!plan && v > plan.vAt(s + v * BRAKE_LEAD_S) + 1.5;
}
