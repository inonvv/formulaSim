/**
 * holjes-data.js — Höljes, the Swedish rallycross circuit (closed lap).
 *
 * ROAD SHAPE and SURFACES: (c) OpenStreetMap contributors, ODbL 1.0, joined
 * and smoothed by scripts/build-holjes.py (main lap, without the joker lane).
 * HEIGHTS: EU-DEM v1.1 (Copernicus Land Monitoring Service), a 25 m grid read
 * along the road. That grid is too coarse for the famous jump: the jump is
 * NOT in this data.
 * ROAD WIDTH, start line and section places are estimates.
 */
import { HOLJES_CENTERLINE, HOLJES_SURFACES } from './holjes-road.js';

/** Height [m] relative to the start line, evenly spaced round the lap. */
export const HOLJES_HEIGHTS = [
  0.0, 0.5, 1.2, 2.0, 3.0, 3.9, 4.8, 5.5, 5.4, 5.0, 4.6, 4.3, 4.1, 3.8, 3.4, 2.9, 2.1, 1.4, 0.8, 0.8,
  0.9, 1.2, 1.6, 1.8, 1.5, 0.7, 0.1, -0.3, -0.7, -1.0, -1.2, -1.2, -1.1, -0.9, -0.7, -0.6, -0.5, -0.4, -0.2, 0.0,
  0.3, 0.4, 0.4, 0.2, -0.3, -0.9, -1.5, -2.0, -2.6, -3.0, -3.5, -3.7, -3.7, -3.5, -3.2, -2.8, -2.3, -1.8, -1.3, -0.7,
];

export const HOLJES = {
  id: 'holjes',
  name: 'Höljes',
  rally: true,
  points: HOLJES_CENTERLINE,
  surfaces: HOLJES_SURFACES,
  heights: HOLJES_HEIGHTS,
  corners: [
    { name: 'Velodrome', from: 985, to: 1090 },
  ],
  widthM: 11,
};

/** Generic set dressing, not models of the real buildings. */
export const HOLJES_SCENERY = [
  { type: 'gantry', s: 0 },
  { type: 'grandstand', from: 60, to: 108, side: 1, lateral: 17 },
  { type: 'hoarding', from: 110, to: 150, side: 1 },
  { type: 'grandstand', from: 640, to: 736, side: 1, lateral: 18 },
  { type: 'hoarding', from: 1000, to: 1080, side: 1 },
];
