/**
 * render-quality.js — render-quality constants + adaptive quality control.
 * No browser / Three.js dependency so vitest can import and assert it.
 */

/* MSAA samples for the EffectComposer targets. The renderer's own
 * `antialias` flag only covers the default framebuffer, which the
 * composer never draws geometry into. */
export const MSAA_SAMPLES = 4;

/* Frame-time multiplier of MSAA_SAMPLES vs none. Measured on Intel Iris Xe
 * on the Spa circuit: 1.35× at ratio 1.5, 1.6× at ratio 2. */
export const MSAA_COST = 1.45;

/* ── Adaptive quality ─────────────────────────────────────────── */
export const DPR_CFG = {
  min:           1,       // floor — never render below one pixel per CSS pixel (visual quality first)
  step:          0.25,
  windowMs:      1000,    // frame times are averaged over this span
  slowMs:        34,      // avg above this (< ~30 fps) → step down
  cooldownMs:    5000,    // continuous headroom needed before stepping up
  maxCooldownMs: 120000,  // back-off ceiling
  probationMs:   3000,    // a step down this soon after a step up = failed step up
  minGain:       0.92,    // a step down must cut frame time by >= 8 % or it is undone
  downLockMs:    60000,   // after an undone step down, hold quality this long
  ignoreMs:      250,     // hitches (tab switch, car-switch voxelization) are dropped
};

/**
 * The quality ladder, best first: full resolution with MSAA, then lower
 * pixel ratios (still MSAA), and as the last rung the floor ratio WITHOUT
 * MSAA. On a display whose pixel ratio is already at the floor (a 100 %-
 * scaled monitor) MSAA is the only thing there is to give up.
 */
export function qualityLevels(max, cfg = DPR_CFG) {
  const floor = Math.min(max, cfg.min);
  const levels = [];
  for (let r = max; r > floor + 1e-9; r -= cfg.step) levels.push({ ratio: r, samples: MSAA_SAMPLES });
  levels.push({ ratio: floor, samples: MSAA_SAMPLES });
  levels.push({ ratio: floor, samples: 0 });
  return levels;
}

const cost = l => l.ratio * l.ratio * (l.samples ? MSAA_COST : 1);

/**
 * Frame-time driven quality controller.
 *   const ctl = createAdaptiveDpr(Math.min(devicePixelRatio, 2));
 *   const q = ctl.sample(frameMs);   // { ratio, samples } when it changed, else null
 * Steps down one rung a window after frames turn slow. Steps up only after
 * `cooldownMs` of continuous headroom, where headroom means the frame time
 * PREDICTED on the next rung (cost ∝ ratio² × MSAA) still fits the slowMs
 * budget — so 50 fps is allowed to climb, it does not have to hit a
 * vsync-perfect 60 first. A step up that immediately has to be undone
 * doubles the cooldown, so a GPU sitting between two rungs settles instead
 * of oscillating.
 *
 * A step down that does not make frames noticeably faster means the scene
 * is not pixel-bound (CPU or geometry is the limit). It is undone at the
 * next window and quality is held for `downLockMs`: sharpness is never
 * traded for nothing.
 */
export function createAdaptiveDpr(max, cfg = DPR_CFG) {
  const levels = qualityLevels(max, cfg);
  let i = 0;                        // current rung (0 = best)
  let sum = 0, n = 0;
  let headroom = 0;                 // ms of consecutive windows with room to climb
  let sinceUp  = Infinity;          // ms since the last step up
  let cooldown = cfg.cooldownMs;
  let pendingDown = null;           // avg frame ms before the last step down
  let downLock = 0;                 // ms left during which step downs are held

  const ctl = {
    get ratio()   { return levels[i].ratio; },
    get samples() { return levels[i].samples; },
    sample(frameMs) {
      if (!(frameMs > 0) || frameMs > cfg.ignoreMs) return null;
      sum += frameMs; n++;
      if (sum < cfg.windowMs) return null;

      const avg = sum / n, span = sum;
      sum = 0; n = 0;
      sinceUp += span;
      if (downLock > 0) downLock -= span;

      if (pendingDown !== null) {
        const before = pendingDown;
        pendingDown = null;
        if (avg > before * cfg.minGain) {             // the step down bought nothing
          headroom = 0;
          downLock = cfg.downLockMs;
          i--;
          return levels[i];
        }
      }

      if (avg > cfg.slowMs) {
        headroom = 0;
        if (i >= levels.length - 1 || downLock > 0) return null;
        pendingDown = avg;
        cooldown = sinceUp <= cfg.probationMs
          ? Math.min(cooldown * 2, cfg.maxCooldownMs)   // the step up was too expensive
          : cfg.cooldownMs;
        sinceUp = Infinity;
        i++;
        return levels[i];
      }
      if (i === 0) return null;
      const predicted = avg * cost(levels[i - 1]) / cost(levels[i]);
      if (predicted >= cfg.slowMs) { headroom = 0; return null; }

      headroom += span;
      if (headroom < cooldown) return null;
      headroom = 0;
      sinceUp  = 0;
      i--;
      return levels[i];
    },
  };
  return ctl;
}
