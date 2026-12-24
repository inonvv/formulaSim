# Rally: Lancia Stratos + Mitsubishi Lancer Evo IV at Höljes

Status: PLAN ONLY (2026-12-24). No code written. Cars and track chosen by the user.
Base branch: `drive-wind-tyres` (local, on top of `render-quality`). Work on a new branch `rally`.
Tests first for every step. Read CLAUDE.md "Lessons Learned" before ground or sound work.

## CONFIRMED TRACK: Höljes (Sweden), a closed lap
Rallycross circuit, mixed asphalt and gravel, in a forest, with a famous jump.
- Road shape: OpenStreetMap, saved in `data/holjes-osm.json` ("© OpenStreetMap contributors", ODbL).
  Every piece is tagged asphalt or gravel. `data/osm-loop.py` joins them into closed laps:
  main lap 1204 m (published: 1.21 km), 33 % gravel (published: 40 %); with the joker lap 1228 m.
- Published: 6 left and 5 right turns, jump up to 38 m, banked asphalt hairpin "Velodrome".
- Not found: road width and heights. OSM has only 86 points: smooth them before use.
- Second choice: Lohéac (France), 1080 m, 61 % dirt in OSM, no forest feel checked.

What this changes in the steps below (they were written for Ouninpohja):
- **Step 2 (open stage) is not needed.** The closed-lap code stays as it is. The O(N²) risk is gone.
- Step 3: use the saved shape. Heights are an estimate; say so in the data file.
- Step 4: the surface changes ALONG the lap. `surfaceAt(s)` must set grip, texture, dust and sound,
  and `lap-sim.js` needs the grip per point (as it now does for wind sectors).
- Step 7: one main jump, so one place to tune and test.
- New, optional: the joker lap as a second route. Leave it out of the first version.
- The lap folds inside 286 x 414 m: use `sideRoomAt` / `clearanceAt` for all trees and banks.
- Decision 1 below (stage length) is void.

## Conditions: what the user can change and meet (user request, 2026-12-24)
User words: more or less mud, more or less gravel, more variation of what a rally track can offer.

### Controls: a RALLY SURFACE group, shown only on a rally track
| Control | Range | Meaning |
|---|---|---|
| GRAVEL | 0 to 100 % | loose stones on the road: hard and swept, up to deep and loose |
| MUD | 0 to 100 % | dry, damp, sticky, deep with ruts |
| ROAD MIX | REAL / ALL GRAVEL | the real asphalt and gravel pieces, or the whole lap loose |
| SEASON | SUMMER / WINTER | winter = snow and ice patches, white forest |
| ROUGHNESS | 0 to 100 % | bumps, ruts and washboard |
| Quick picks | DRY, WET, MUD BATH, WINTER | set all of the above in one tap |
Rain stays the separate weather control. Rain on gravel gives less dust and slowly more mud (up to a
limit the slider still shows). ALL GRAVEL is not the real track: label it.

### One surface model (new pure module `js/rally-surface.js`)
`surfaceAt(s, lateral, conditions)` returns `{ kind, grip, drag, rough, spray, wear }`. Physics, lap solver,
picture, dust, sound and HUD all read this one result, so the scene cannot differ from the controls.
Start values, ESTIMATES to tune by driving:
| Surface | Grip x dry asphalt | Extra drag m/s² | Thrown up | Tyre wear |
|---|---|---|---|---|
| Asphalt, clean | 1.00 | 0 | none | 1.0 |
| Asphalt, stones on it | 0.80 | 0.1 | few stones | 1.1 |
| Gravel, hard | 0.70 | 0.2 | dust | 1.3 |
| Gravel, deep and loose | 0.52 | 0.9 | dust, stones | 1.6 |
| Mud, damp | 0.50 | 0.6 | small clods | 0.6 |
| Mud, deep | 0.35 | 1.8 | clods, brown spray | 0.5 |
| Snow, packed | 0.35 | 0.4 | snow powder | 0.3 |
| Ice patch | 0.15 | 0 | none | 0.1 |
Rules to test: grip never rises with more mud; every car can pull away at every setting, in rain too
(rear-drive on deep mud is the hard case); neutral conditions leave Spa and the test track bit-identical.

### Things to meet on a lap (fixed places, same every lap, so they can be learned)
- Puddles in the low spots: splash, a tug to one side, short grip loss. Grow with rain and mud.
- Ruts in the slow gravel turns; washboard before the braking points; a stone patch on the asphalt exit.
- Mud carried onto the asphalt after each gravel piece: grip returns over the next 30 to 50 m.
- A swept line: each lap clears stones from the driven line, so running wide costs more. Reset clears it.
- The jump, the crest before turn 1, the banked Velodrome turn.
- Ice patches in the shade (winter only). Each place appears in the corner cue, such as "Mud in 80 m".
Later, if wanted: tyre choice (asphalt, gravel, mud, studs), night with lamps, fog, a dirty car body,
other cars' dust, the joker lap.

### Build order for this part (goes between steps 4 and 9 of the list below)
A. `rally-surface.js` with tests (M). B. Grip and drag per metre in `vehicle-model` input, `solveLap` and the
   drive cue (M). C. GRAVEL and MUD sliders, road colour and texture blend (M). D. Dust, stones, clods from
   the existing particle pools, with a size limit for phones (M). E. Puddles, ruts, carried mud, swept line (L).
F. ROUGHNESS: wheel and body shake, light load changes (M). G. WINTER (M). H. Quick picks and phone layout (S).
First release: A to D. Then E and F. Then G and H.

### Risks
- A slider drag must not re-solve the lap every frame: use the existing delay (`_lapPlanDueAt`).
- The ground is bright by design: mud and wet gravel need much darker colours. Judge by screenshot.
- Dust can hide the car (seen before with the airflow haze). Test from the side and chase cameras.
- F1 has 35 mm ride height: ruts and stones must bottom it out, not break the model.

## Open decisions (ask the user once, before step 1)
1. VOID with Höljes. Stage length: the real stage is about 24 km (two runs in 2025). Recommended first
   version: one 5 to 6 km section with the famous jumps, full stage later.
2. May the rally cars run on Spa, and the F1 cars on gravel? Recommended: allow all.
   F1 on gravel is slow and bottoms out, which teaches something.
3. Car bodies: procedural (as F2/F3, recommended, no licence problem) or a GLB the user supplies.
4. Evo IV and Stratos sound: render WAV variants, user picks by ear (project rule).

## Facts found
Snippets of search results only; the pages were not opened. Check before use.
| | Stratos Gr.4 | Evo IV Gr.A |
|---|---|---|
| Layout | mid engine, rear drive | front engine, 4WD, active yaw control |
| Engine | 2.4 V6, 265 to 280 hp (12 valves), 320 (24 valves) | 2.0 turbo 4 cyl (4G63), about 300 hp |
| Mass | 790 / 880 / 960 kg: sources disagree | 1280 to 1360 kg listed, road or rally unclear |
| Wheelbase | 2.18 m | about 2.51 m (road car, 98.8 in) |
| L x W x H | 3.71 x 1.75 x 1.11 m | about 4.35 x 1.77 m (road car); height not found |
| Gears | 5: 3.143 2.24 1.762 1.417 1.154, final 3.824 (one source) | 5-speed; ratios not found |
Sources: en.wikipedia.org/wiki/Lancia_Stratos, supercars.net (Stratos Group 4; Evo IV Group A),
juwra.com/lancia_stratos.html, juwra.com/mitsubishi_lancer_evo4.html, wrc.com (Rally Finland 2025).
Not found: aero coefficients (estimate and label as such), Ouninpohja centreline, elevation, width.
Road data to try first: OpenStreetMap (licence ODbL, needs attribution). Elevation to try first:
National Land Survey of Finland height model (licence to be checked). If only a bad source is
found, tell the user; do not invent a layout and call it Ouninpohja.

## What the code assumes today
- **Every circuit is a closed lap.** `circuit.js` wraps in about 18 lines, `lap-sim.js` solves a
  periodic lap, `track-path.js` has `wrap`, `lapCount`, `trackSOfLap`, `track-layout.js` and
  `track.js` place scenery by wrapped lap distance, `nextCorner` looks past the finish.
- **buildCircuit is O(N²)** (side-room search). 24 km at 5 m = 4800 points against 1401 for Spa:
  about 12 times the work. Limit the search by a grid before using the full stage.
- **Elevation is a few cosine control points.** Crests need a table every 5 m.
- **The wheels are always on the road.** No vertical motion, so no jumps.
- **Drive goes to the rear axle only** (`longAccel`, `tireUsage`).
- **The surface is asphalt** (texture, kerbs, white lines, `mu`); rain only scales grip.
- **Unknown car types fall back to F1** (`|| X.F1`), so a missing table entry fails silently.

## Per-car entries (each new car needs all of these)
`cars.js` CAR_META, builder, frame/anchors, steering wheel, livery · `vehicle-model.js` VEHICLE_PARAMS ·
`powertrain.js` POWERTRAIN · `engine-audio.js` VOICES · `tire-life.js` WEAR_PER_M ·
`effects.js` profile + rain spray positions + underfloor table · `cfd-effect.js` CP_TABLES, ROLE_CP, patches,
blobs, vortex cores, lanes (6 tables) · `edu-content.js` texts · `main.js` spawnCar steering-wheel
offsets · `telemetry-hud.js` load scale (`type === 'GT'` test) · `index.html` car button.
Closed bodies: start from the GT entries, not from F1.

## Steps, in order
1. **Guard test (S).** For every `.car-btn` type, assert an entry in every table above.
   It must fail for a fake type. This catches the silent F1 fallback.
2. **Open stage (L).** `open: true` in the track definition: clamp in place of wrap; standing start,
   finish line, stage time, stop after the finish, restart. `lap-sim` solves one pass from v = 0.
   HUD words "stage" / "km left" for "lap" / "laps left". Spa results must stay identical.
3. **Track data (M).** `js/circuits/ouninpohja-data.js` + scenery file + attribution. Road width, 5 m
   elevation table, named places. Record what is survey data and what is estimated.
4. **Gravel surface (M).** `surface: 'gravel'` per track: lower `mu`, no kerbs or white lines, brown road
   texture, ditches and close trees, no pit or grandstands. Darker base colours than look right in code.
5. **Four-wheel drive + loose grip (M).** `driveFront` share (0 for current cars, so numbers do not move),
   used in `longAccel` and `tireUsage`. On gravel let the visible slip angle grow: the car drifts.
6. **Stratos and Evo IV (L).** Builders with `loft()` as in F2/F3, wheels, lights, livery without real
   sponsor logos, then all entries of the list above. No DRS (`hasDRS: false`).
7. **Jumps (L, highest risk).** Take-off when v² × crest curvature > g; ballistic height; no grip, no
   steering and no drive in the air; landing compresses the springs. The car stays at the origin: apply
   height to the world transform, check cockpit and chase cameras. Wheels hang, revs rise.
8. **Dust (M).** Re-use the spray and rooster particle pools with a dust colour: on in gravel and dry,
   off when wet. Do not add a second particle system.
9. **Sound (M).** V6 at high revs, turbo four with crackle; gravel noise. User picks by ear.
10. **Verify (M).** Unit tests, `verify-lap-sweep` adapted to an open stage, screenshots from all cameras
    along the stage and at every jump, phone layout with six car buttons, 60 fps against today's build.

Smallest useful release: steps 1 and 3 to 6 at Höljes, plus parts A to D of the conditions. The jump follows.

## Risks
- Crests hide the road: the 160 m row window and the far-ground drop must hold on real crests.
- Close trees and ditches on a sloping road: the ground faults seen at Spa can return.
- If step 7 fails, the stage still works with the car held on the road; say so, do not hide it.
