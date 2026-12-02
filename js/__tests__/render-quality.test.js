/**
 * render-quality.test.js
 *
 * Spec for the render-quality layer:
 *   1. MSAA on the post-processing targets (the renderer's own `antialias`
 *      flag is bypassed once everything draws through EffectComposer).
 *   2. Adaptive quality: a ladder of (pixel ratio, MSAA) rungs. Quality
 *      drops when frames are slow AND the drop actually helps, climbs back
 *      when there is headroom, and never oscillates. Visual quality first:
 *      never below ratio 1, 30 fps is tolerated, MSAA is the last to go.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { MSAA_SAMPLES, MSAA_COST, DPR_CFG, qualityLevels, createAdaptiveDpr } from '../render-quality.js';

const mainSrc = readFileSync(fileURLToPath(new URL('../main.js', import.meta.url)), 'utf8');

/**
 * Drive the controller for `seconds`. `model` is a constant frame time in ms
 * or a function (ctl) → ms. Returns every change as [ratio, samples].
 */
function run(ctl, model, seconds) {
  const changes = [];
  for (let t = 0; t < seconds * 1000;) {
    const ms = typeof model === 'function' ? model(ctl) : model;
    const q = ctl.sample(ms);
    if (q !== null) changes.push([q.ratio, q.samples]);
    t += ms;
  }
  return changes;
}
/** Pixel-bound GPU: frame ms = k · ratio² · (MSAA cost). */
const pixelBound = k => c => k * c.ratio * c.ratio * (c.samples ? MSAA_COST : 1);
/** A controller already driven to the last rung by a slow pixel-bound GPU. */
function atFloor() {
  const ctl = createAdaptiveDpr(2);
  run(ctl, pixelBound(36), 30);              // 36 ms even at ratio 1 without MSAA
  expect([ctl.ratio, ctl.samples]).toEqual([1, 0]);
  return ctl;
}

describe('MSAA on the composer', () => {
  it('uses 4 samples', () => {
    expect(MSAA_SAMPLES).toBe(4);
  });
  it('main.js applies MSAA_SAMPLES to both composer targets', () => {
    expect(mainSrc).toMatch(/renderTarget1\.samples\s*=\s*MSAA_SAMPLES/);
    expect(mainSrc).toMatch(/renderTarget2\.samples\s*=\s*MSAA_SAMPLES/);
  });
});

describe('Quality ladder', () => {
  it('goes resolution first, MSAA last', () => {
    expect(qualityLevels(2)).toEqual([
      { ratio: 2, samples: 4 }, { ratio: 1.75, samples: 4 }, { ratio: 1.5, samples: 4 },
      { ratio: 1.25, samples: 4 }, { ratio: 1, samples: 4 }, { ratio: 1, samples: 0 },
    ]);
  });
  it('a 100 %-scaled display (pixel ratio 1) can only give up MSAA', () => {
    expect(qualityLevels(1)).toEqual([{ ratio: 1, samples: 4 }, { ratio: 1, samples: 0 }]);
  });
  it('never renders below one pixel per CSS pixel, nor above the device', () => {
    for (const max of [2, 1.5, 1.25, 1]) {
      const ratios = qualityLevels(max).map(l => l.ratio);
      expect(Math.min(...ratios)).toBe(1);
      expect(Math.max(...ratios)).toBe(max);
    }
    expect(qualityLevels(0.8).map(l => l.ratio)).toEqual([0.8, 0.8]);   // zoomed-out browser
  });
});

describe('Adaptive quality', () => {
  it('starts at the best rung', () => {
    const ctl = createAdaptiveDpr(2);
    expect([ctl.ratio, ctl.samples]).toEqual([2, 4]);
  });

  it('holds steady at 60 fps', () => {
    const ctl = createAdaptiveDpr(2);
    expect(run(ctl, 16.7, 20)).toEqual([]);
  });

  it('tolerates 30+ fps without giving anything up', () => {
    const ctl = createAdaptiveDpr(2);
    expect(run(ctl, 30, 20)).toEqual([]);
  });

  it('steps down one rung per window on a pixel-bound GPU, MSAA last', () => {
    const ctl = createAdaptiveDpr(2);
    expect(run(ctl, pixelBound(36), 30)).toEqual([[1.75, 4], [1.5, 4], [1.25, 4], [1, 4], [1, 0]]);
  });

  it('settles at the highest rung that fits the budget', () => {
    // Measured on Iris Xe (test track, idle): 16 / 28 / 38 / 52 fps at ratio 2 / 1.5 / 1.25 / 1.
    const xe = c => ({ 2: 61, 1.75: 46, 1.5: 35.7, 1.25: 26.2, 1: 19.3 })[c.ratio];
    const ctl = createAdaptiveDpr(2);
    run(ctl, xe, 120);
    expect([ctl.ratio, ctl.samples]).toEqual([1.25, 4]);
  });

  describe('pixel-ratio-1 display, Spa circuit (measured on Iris Xe)', () => {
    it('keeps MSAA while driving (36 fps with it)', () => {
      const ctl = createAdaptiveDpr(1);
      expect(run(ctl, c => (c.samples ? 28 : 16.7), 60)).toEqual([]);
      expect(ctl.samples).toBe(4);
    });
    it('drops MSAA when airflow pushes it to 22 fps, and does not flap', () => {
      const ctl = createAdaptiveDpr(1);
      const changes = run(ctl, c => (c.samples ? 45 : 27.9), 120);
      expect(changes).toEqual([[1, 0]]);         // 27.9 · 1.45 = 40 ms predicted → stays off
    });
    it('restores MSAA once the load is gone', () => {
      const ctl = createAdaptiveDpr(1);
      run(ctl, c => (c.samples ? 45 : 27.9), 10);
      expect(ctl.samples).toBe(0);
      run(ctl, c => (c.samples ? 28 : 16.7), 10);
      expect(ctl.samples).toBe(4);
    });
  });

  it('undoes a step down that buys no frame rate (CPU-bound scene)', () => {
    const ctl = createAdaptiveDpr(2);
    let atBest = 0, total = 0, downs = 0;
    for (let t = 0; t < 300000; t += 40) {         // 25 fps whatever the quality
      const before = ctl.ratio;
      const q = ctl.sample(40);
      if (q !== null && q.ratio < before) downs++;
      total++; if (ctl.ratio === 2 && ctl.samples === 4) atBest++;
    }
    expect([ctl.ratio, ctl.samples]).toEqual([2, 4]);
    expect(downs).toBeLessThanOrEqual(6);          // one probe per downLockMs
    expect(atBest / total).toBeGreaterThan(0.95);  // sharp almost all the time
  });

  it('does not react to a single hitch (car-switch voxelization, tab switch)', () => {
    const ctl = createAdaptiveDpr(2);
    run(ctl, 16.7, 0.5);
    expect(ctl.sample(300)).toBeNull();            // over ignoreMs — dropped entirely
    expect(ctl.sample(5000)).toBeNull();
    expect(run(ctl, 16.7, 3)).toEqual([]);
  });

  it('climbs back when there is headroom, but only after the cooldown', () => {
    const ctl = atFloor();
    expect(run(ctl, 16.7, DPR_CFG.cooldownMs / 1000 - 1.5)).toEqual([]);
    const changes = run(ctl, 16.7, 60);
    expect(changes[0]).toEqual([1, 4]);            // MSAA comes back first
    expect([ctl.ratio, ctl.samples]).toEqual([2, 4]);
  });

  it('climbs from a sub-60 frame rate when the next rung is predicted to fit', () => {
    // Ratio 1 with MSAA at ~52 fps (19.3 ms): predicted at 1.25 = 19.3 · 1.5625 = 30 ms < slowMs.
    const ctl = createAdaptiveDpr(2);
    run(ctl, c => ({ 2: 61, 1.75: 46, 1.5: 40, 1.25: 36, 1: 19.3 })[c.ratio], 6);
    expect([ctl.ratio, ctl.samples]).toEqual([1, 4]);
    expect(run(ctl, 19.3, 6)).toEqual([[1.25, 4]]);
  });

  it('stays put when the next rung is predicted to blow the budget', () => {
    const ctl = atFloor();
    expect(run(ctl, 28, 60)).toEqual([]);          // 28 · 1.45 = 41 ms > slowMs
  });

  it('backs off instead of oscillating when a step up is too expensive', () => {
    // vsync-capped below ratio 1.5 (the prediction is optimistic), pixel-bound above.
    const gpu = c => (c.ratio > 1.5 ? 12 * c.ratio * c.ratio : 16.7);
    const ctl = createAdaptiveDpr(2);
    let ups = 0;
    for (let t = 0; t < 300000;) {                 // 5 simulated minutes
      const ms = gpu(ctl);
      const before = ctl.ratio;
      const q = ctl.sample(ms);
      if (q !== null && q.ratio > before) ups++;
      t += ms;
    }
    // A fixed 5 s cooldown would retry ~50 times; doubling it allows only a few.
    expect(ups).toBeLessThanOrEqual(7);
    expect(ctl.ratio).toBeLessThanOrEqual(1.75);
  });

  it('main.js feeds raw frame time and applies ratio + samples to renderer and composer', () => {
    expect(mainSrc).toMatch(/adaptiveDpr\.sample\(/);
    expect(mainSrc).toMatch(/renderer\.setPixelRatio\(/);
    expect(mainSrc).toMatch(/composer\.setPixelRatio\(/);
    expect(mainSrc).toMatch(/\.samples\s*=\s*q\.samples/);
  });
});
