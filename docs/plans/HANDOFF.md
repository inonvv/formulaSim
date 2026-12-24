# Handoff: next session = the rally build

Written 2026-12-24. Full technical plan: `docs/plans/rally.md`. Read it before any code.

## State
- Branch `drive-wind-tyres`, local only, nothing pushed (GitHub login expired). It holds DRIVE mode, wind,
  tyre life (user tested them: "features look nice") and the rally plan. 1065 tests passed.
- No rally code exists. Start on a new branch `rally` from `drive-wind-tyres`.
- Confirmed by the user: cars Lancia Stratos and Mitsubishi Lancer Evo IV; track Höljes (closed lap).
- Road shape saved: `docs/plans/data/holjes-osm.json` (OpenStreetMap, credit needed).
- The user turned on the reply style `/asd-ste100` in this session (short, plain bullets).

## What the user was told (last reply, saved at the user's request)
**What you can change**
- **Gravel:** from hard and clean to deep and loose.
- **Mud:** from dry to deep mud.
- **Road mix:** the real mix, or gravel on the full lap.
- **Season:** summer, or winter with snow and ice.
- **Roughness:** from smooth to very bumpy.
- **Quick picks:** Dry, Wet, Mud Bath, and Winter.
- Rain stays separate. Rain makes less dust and more mud.

**What you meet on a lap**
- Water puddles that splash and pull the car.
- Deep wheel tracks in the slow gravel turns.
- Mud on the asphalt after each gravel part.
- Loose stones where the car leaves a turn.
- A clean driving line that gets better each lap.
- The big jump and the steep-sided turn.
- Ice in the shade, only in winter.
- The screen warns you, for example: "Mud in 80 m".

**Build order**
1. The track, the two cars, and four-wheel drive.
2. Gravel and mud controls, with dust and flying dirt.
3. The jump, puddles, wheel tracks, and bumps.
4. Winter and the quick picks.

**What you must know**
- The grip values are estimates. We must tune them by driving.
- Full gravel is not the real Höljes. The screen will say so.

## Waiting for the user
- Can all cars use all tracks? Recommended: yes. If there is no answer, use yes and say so.
- GitHub login: `gh auth login -h github.com`. Then push the branch; merge to `main` only when the user says so,
  because it deploys the live site.
- `start the rally build` means: begin with step 1 of `docs/plans/rally.md` (the guard test), then build order 1.
