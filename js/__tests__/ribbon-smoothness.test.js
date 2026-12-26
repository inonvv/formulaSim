/**
 * ribbon-smoothness.test.js — wind-tunnel smoke does not zigzag.
 *
 * Real three and real flow math (nothing mocked). The car measurements in
 * fixtures/car-measures.json were read from the running app.
 *
 * Seen on the live site before this test existed:
 *   - Stratos: 302 vertices bent more than 30 degrees, Evo: 199. Ribbons
 *     stalled at a stagnation point and repeated one vertex 149 times,
 *     spiralled into vent sinks, and ran BACKWARDS inside the tyre doublets.
 *   - F1: the body-collision nudge moved single vertices 12 cm, folding a
 *     ribbon by 155 degrees.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import fixtures from './fixtures/car-measures.json';

if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {}, set fillStyle(_v) {},
      }),
    }),
  };
}

const { AirflowEffect, VORTEX_TURNS } = await import('../effects.js');

const CARS = ['F1', 'GT', 'STRATOS', 'EVO'];
const SPEEDS = [60, 150, 250, 350];
const MAX_TRACE_TURN_DEG = 60;   // the tracer's own per-step limit
const MAX_TURN_DEG = 55;         // what reaches the screen (was 67 to 180)

function build(type, kmh, occupancy = null) {
  const fx = fixtures[type];
  const a = new AirflowEffect(new THREE.Scene());
  a.setCarType(type, fx.measure, occupancy);
  a.setBaseY(fx.baseY);
  a.setVisible(true);
  a.setSpeed(kmh);
  a.update(0.016, 1);
  return a;
}

/** Polylines as arrays of [x, y, z] in metres, one per above-floor ribbon. */
function tracedPolylines(a) {
  return a._paths
    .map((p, s) => ({ seed: a._seeds[s], pts: p.map(q => [q.xi * a._halfW, 0, q.eta * a._halfL]) }))
    .filter(r => r.seed.group !== 'underfloor');
}
function renderedPolylines(a) {
  return a._ribbonLines
    .filter(R => a._seeds[R.seedIdx].group !== 'underfloor')
    .map(R => {
      const pts = [];
      for (let i = 0; i < R.positions.length; i += 3) pts.push([R.positions[i], R.positions[i + 1], R.positions[i + 2]]);
      return { seed: a._seeds[R.seedIdx], pts };
    });
}

function defects(lines) {
  let worst = 0, stalled = 0, upstream = 0;
  for (const { pts } of lines) {
    for (let i = 1; i < pts.length; i++) {
      const d = [0, 1, 2].map(k => pts[i][k] - pts[i - 1][k]);
      const len = Math.hypot(...d);
      if (len < 0.01) { stalled++; continue; }
      if (d[2] < -0.01) upstream++;
      if (i < 2) continue;
      const e = [0, 1, 2].map(k => pts[i - 1][k] - pts[i - 2][k]);
      const le = Math.hypot(...e);
      if (le < 0.01) continue;
      const cos = (d[0] * e[0] + d[1] * e[1] + d[2] * e[2]) / (len * le);
      worst = Math.max(worst, Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI);
    }
  }
  return { worst, stalled, upstream };
}

describe('traced ribbon paths are smooth', () => {
  for (const type of CARS) for (const kmh of SPEEDS) {
    it(`${type} at ${kmh} km/h: no stall, no backward travel, no sharp fold`, () => {
      const d = defects(tracedPolylines(build(type, kmh)));
      expect(d.stalled, 'vertices piled on one spot').toBe(0);
      expect(d.upstream, 'segments running against the flow').toBe(0);
      expect(d.worst, 'sharpest bend [deg]').toBeLessThanOrEqual(MAX_TRACE_TURN_DEG + 0.5);
    });
  }
});

describe('rendered ribbons stay smooth where they meet the body', () => {
  // A box standing in for the GLB voxel field: same sample/gradient contract.
  const box = { hx: 0.45, y0: -0.4, y1: 0.75, hz: 1.9 };
  const sdf = (x, y, z) => Math.max(Math.abs(x) - box.hx, Math.abs(z) - box.hz, box.y0 - y, y - box.y1);
  const occupancy = {
    sample: (x, y, z) => (sdf(x, y, z) < 0 ? 1 : 0),
    gradient: (x, y, z) => {
      const h = 0.02;
      return {
        x: sdf(x + h, y, z) - sdf(x - h, y, z),
        y: sdf(x, y + h, z) - sdf(x, y - h, z),
        z: sdf(x, y, z + h) - sdf(x, y, z - h),
      };
    },
  };

  for (const type of ['F1', 'GT']) {
    it(`${type}: no vertex jumps out of line at the body surface`, () => {
      const d = defects(renderedPolylines(build(type, 250, occupancy)));
      expect(d.stalled).toBe(0);
      expect(d.upstream).toBe(0);
      expect(d.worst).toBeLessThanOrEqual(MAX_TURN_DEG);
    });
  }

  for (const type of CARS) {
    it(`${type}: rendered ribbons without a voxel field are smooth too`, () => {
      const d = defects(renderedPolylines(build(type, 250)));
      expect(d.worst).toBeLessThanOrEqual(MAX_TURN_DEG);
    });
  }
});

describe('wing-tip vortex lines are round corkscrews above the road', () => {
  // Before: x swung by the full radius while y swung by a quarter of it at
  // half the rate (a flat squiggle seen from above), and the core sank
  // 0.55 m, which put the front-wing vortices under the tarmac.
  for (const type of CARS) {
    it(`${type}: circular cross-section, never below the road`, () => {
      const a = build(type, 350);
      expect(a._vortexLines.length).toBeGreaterThan(0);
      for (const { positions, def } of a._vortexLines) {
        const n = positions.length / 3;
        let minY = Infinity, spanX = 0, spanY = 0;
        // Core line = running mean over one full turn; swing = offset from it.
        const turn = Math.round(n / VORTEX_TURNS);
        for (let i = 0; i < n; i++) minY = Math.min(minY, positions[i * 3 + 1]);
        for (let i = turn; i < n - turn; i++) {
          let my = 0;
          for (let k = i - turn / 2; k < i + turn / 2; k++) my += positions[Math.round(k) * 3 + 1];
          my /= turn;
          spanX = Math.max(spanX, Math.abs(positions[i * 3] - def.wx));
          spanY = Math.max(spanY, Math.abs(positions[i * 3 + 1] - my));
        }
        expect(minY, 'lowest point vs road').toBeGreaterThanOrEqual(a._groundY);
        expect(spanY / spanX, 'vertical swing / lateral swing').toBeGreaterThan(0.8);
        expect(spanY / spanX).toBeLessThan(1.25);
      }
    });
  }
});
