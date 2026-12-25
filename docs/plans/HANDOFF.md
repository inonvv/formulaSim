# Handoff: the rally build

Updated 2026-12-25. If contact is lost, a new session starts here. Full plan: `docs/plans/rally.md`.
Reply style: `/asd-ste100` is on (short, plain bullets) until the user says "stop ste".

## State
- `main` and the live site: DRIVE mode, wind, tyre life, page icon (6bda5e5).
- Branch `rally` (local, NOT pushed, NOT live): the new light, plus the first rally release.
- The user asked: light first, then the rally. If contact is lost, go on and check that everything works.
- Merge to `main` only when the user says so: it deploys the live site.

## Done on `rally`
- Light: clear sky, darker road, grey sky in rain (`scene-config.js`, `buildSky`, texture colour space).
- Track Höljes: OSM shape and surfaces (`scripts/build-holjes.py`), EU-DEM heights.
- Cars `STRATOS` and `EVO`: bodies, physics, gears, four-wheel drive, cabin camera. All cars, all tracks.
- `js/rally-surface.js`: one surface model for physics, lap solver, picture, dust and HUD.
  Grip per tyre type (slick, semi, rally), bumps against spring stiffness, floor hits, mud drag.
- Controls: LOOSE GRAVEL, MUD, REAL MIX / ALL GRAVEL. Dust, stones and mud: `js/dust-effect.js`.

## Next, in this order
1. Sound: STRATOS and EVO voices are guesses nobody has heard. Render 2 or 3 WAV variants each
   (OfflineAudioContext, blank page); the user picks by ear. Then a gravel noise.
2. The jump (not in the 25 m height grid), puddles, wheel tracks, ROUGHNESS control.
3. Winter, quick picks (DRY, WET, MUD BATH, WINTER).
4. Old visual faults: airflow fog from trackside, CFD colours, dirty air, F1 cockpit glare,
   F2/F3 floating CFD patches and flat steering wheel, phone on its side.

## How to check
- `npx vitest run`, `npx vite build`.
- `FSIM_TRACK=holjes node scripts/verify-lap-sweep.mjs 80` and the same with `spa` (needs `npm start`).
- Look at screenshots of every changed view. Use Edge with `--use-angle=d3d11` for real frame rates.

## Known limits (tell the user)
- Grip on gravel and mud, car aero, springs, road width and start line are estimates.
- The height grid is too coarse for the famous jump. All gravel is not the real Höljes.
- F1 at 100 % mud on ALL GRAVEL only crawls: that is the model's result, not a fault.
