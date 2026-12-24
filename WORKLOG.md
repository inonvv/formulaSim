# FormulaSim — Work Log

Summary of development on the simulator, grouped by date. Written 2026-07-26.

---

## 2026-07-21 — Venturi airflow, visible turns, the real corner

- **Venturi underfloor airflow**: 5 floor-gap streak lanes driven by Bernoulli
  (V/V∞ = √(1−Cp)) over a dedicated F1 channel profile — single throat suction
  peak (Cp −1.10 at the diffuser inlet → 1.45× freestream), no stagnation
  stutter. Streaks emerge ~3 m before the nose, dissolve past the diffuser,
  pinch into the throat, tint toward the suction palette, and carry a tight
  glow at speed. GT uses its own calibrated splitter/floor table.
- **Side-view haze budget**: fog-halo opacities re-tuned — all 7 ribbon lanes
  stack additively onto the same pixels from a low camera, and the old maxima
  summed to a white wall that hid the car from eye level. Discovered because
  the verify script's "low camera" was silently shooting top-down; fixed with
  a deterministic `window.__fsim` camera hook.
- **Visible turns**: turn yaw-rate cap 0.14 → 0.30 rad/s (R ≈ 259 m at
  280 km/h, ~7.7° of visible road bend instead of an imperceptible 3.6°),
  cinematic camera banking up to 6° into the turn, body roll cap 7°, nose-in
  yaw 4°. Merged to main as PR #1 and deployed to GitHub Pages.
- **REAL_CORNER**: the spec'd F1 medium-speed sweeper as fixed geometry —
  R 85 m, 180 m constant-radius hold (Δψ = 121.3°), 12 m clothoid ramps —
  emitted every 3rd turn. Real corners don't scale with speed: at 180 km/h
  the yaw rate is the spec 33.7°/s (3.0 g).
- **Grass apron + skyline**: 160 m-wide path-following grass ribbon replaces
  the bare sky-bright void beside the road; 360° horizon panorama (seamless
  sinusoid treeline/hills) plus a distant-grass floor disc. The horizon yaws
  with the world during turns but never translates.

## 2026-07-22 — Coherence fixes

- **Row window to the horizon**: track furniture only existed 41 m ahead, so
  the road and grass visibly ENDED at a border line in front of the car once
  the green floor replaced the white void. Window extended to 160 m.
- **Airflow follows the road**: ribbons had faked turn response with a
  rigid-rotation shear that could never match the drawn road. Now main.js
  samples the exact path each frame (`pathBendTable`) and every ribbon vertex
  bends along the same geometry the road is drawn from — air and track cannot
  diverge mid-corner. Verified against the analytic R 85 circle.
- **Visible steering**: legibility exaggeration ×3 → ×6 (cap 16°) — 14.6° of
  front-wheel steer in the R 85 corner instead of 7.3°.

## 2026-07-23 — Flow realism, rain, UI, turns control, education layer

- **Per-part flow shape** (phases 1–6): anchor-only seed heights,
  height-aware body cross-sections (halo/wing/sidepod engagement), per-part
  modifier gating, tire doublets and tire-anchored wakes, speed-coherent
  retrace, rain ↔ airflow coupling, Playwright part-flow verification.
- **CFD tire paint + occupancy scanline**: tire proxies painted in CFD mode
  with wake dimming; occupancy voxelization rewritten as row-scanline fill
  (byte-identical to the per-voxel reference, much faster).
- **TURNS control**: user-selectable turn frequency — AUTO / 5-per-30 s /
  10-per-30 s / ONLY (continuous alternating slalom); Reset restores AUTO.
- **Rain realism**: velocity-true streaks with drop-size distribution, ground
  splash pool, soft mist shader sprites for tire spray and rooster tails,
  deterministic gusts and density waves, procedural rain-on-visor post pass
  for the cockpit camera, rigid chassis-mounted helmet cam.
- **Fluent steering motion**: soft steer saturation + time smoothing.
- **UI polish + accessibility**: design tokens, unified button system, type
  scale, micro-interactions, aria-pressed wiring on all toggles, mobile
  clickability fixes.
- **Educational layer**: INFO toggle with part-hover cards (edu-content
  module), turn counter HUD, procedural cockpit steering wheel (F1 rect +
  GT torus) driven by the live steer angle, GT sidepod inlets from manifest
  anchors, mobile perf audit with `__fsim` perf hooks.

## 2026-07-24 — Engine sound and the return of F2/F3

- **Engine audio**: Web Audio RPM synth with per-car engine voices, gear
  blips, a rain layer, and a SOUND sub-row (mute + volume) in the panel;
  headless state-assertion verify script.
- **F2/F3 cars resurrected** (P1–P6): procedural builders brought back under
  the measure/baseY/anchor contract, car buttons + per-car vMax clamp +
  engine voices, dedicated CAR_AERO airflow profiles and rear-axle spray
  positions, full CFD identity (CP_TABLES, ROLE_CP, patches, blobs, vortex
  cores, underfloor lanes), stepped-flat-floor educational cards and
  steering-wheel offsets, and a 4-car headless verification sweep.

---

*Method throughout: test-driven (failing tests first, 472+ passing at each
merge), with headless Playwright screenshot verification for every visual
change, and physics derived on paper before implementation (Bernoulli,
Ackermann, banked-frame lateral g, circle-arc bend tables).*

---

## 2026-12-24 — Drive it yourself, real wind, tyre life

- **DRIVE mode**: the user has the pedals (W/S or arrows, touch pedals on a
  phone), automatic or manual gears (Q/E). The car steers itself; too much
  speed in a corner slides it wide, over the grass and into the tyre wall. A
  cue shows the next corner's speed and distance, and when to brake.
- **Wind**: a compass wind, 0–80 km/h. It becomes head, tail or side wind as
  the car turns, and changes drag, downforce, balance, grip, the ideal lap and
  the flow pictures.
- **Tyre life**: wear per wheel from load, grip use and distance. Worn tyres
  lose grip in the whole model. Tap a wheel for its card. Rates: OFF, REAL, ×10.
  Constants are representative estimates; there is no temperature model.
