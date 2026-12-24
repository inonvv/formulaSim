/**
 * wind.js — a steady wind over the whole track (pure, no THREE / DOM).
 *
 * The wind blows from a fixed COMPASS direction. The car turns through it, so
 * the same wind is a headwind on one straight and a tailwind on the next.
 * Bearings are clockwise from north [rad]; car frame: x right, nose at −z.
 */
const TAU = 2 * Math.PI;

export const NO_WIND = { speedKmh: 0, fromDeg: 0 };

/** Heading sectors used where a solver needs a finite set of directions. */
export const BUCKETS = 16;
export function headingBucket(bearing) {
  return ((Math.round(bearing / TAU * BUCKETS) % BUCKETS) + BUCKETS) % BUCKETS;
}

/**
 * Wind in the car's frame, m/s.
 *   head  — + = headwind (adds to the air speed)
 *   cross — + = the air moves toward +x (it comes from the LEFT)
 */
export function relativeWind(wind, bearing) {
  if (!(wind?.speedKmh > 0)) return { head: 0, cross: 0 };
  const w = wind.speedKmh / 3.6;
  const rel = wind.fromDeg * Math.PI / 180 - bearing;
  return { head: w * Math.cos(rel), cross: -w * Math.sin(rel) };
}

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export function compassLabel(deg) {
  return POINTS[((Math.round(deg / 45) % 8) + 8) % 8];
}

/** HUD view: text plus the arrow angle (CSS degrees, 0 = air moving up the screen). */
export function windView(wind, bearing) {
  if (!(wind?.speedKmh > 0)) return null;
  const { head, cross } = relativeWind(wind, bearing);
  const kmh = (v) => Math.round(Math.abs(v) * 3.6);
  const parts = [];
  if (kmh(head) > 0) parts.push(`${head > 0 ? 'headwind' : 'tailwind'} ${kmh(head)}`);
  if (kmh(cross) > 0) parts.push(`from ${cross > 0 ? 'left' : 'right'} ${kmh(cross)}`);
  return {
    text: `${Math.round(wind.speedKmh)} km/h: ${parts.join(', ')}`,
    arrowDeg: Math.atan2(cross, -head) * 180 / Math.PI,
  };
}
