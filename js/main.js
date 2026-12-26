/**
 * main.js — FormulaSim core
 * Three.js scene, render loop, camera modes, speed animation, UI wiring
 */

import * as THREE from 'three';
import { OrbitControls }   from 'three/addons/controls/OrbitControls.js';
import { Sky }             from 'three/addons/objects/Sky.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer }  from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }      from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass }      from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass }      from 'three/addons/postprocessing/OutputPass.js';
import { buildCar, getCarMeta, clampToVMax, WHEEL_NAMES, buildSteeringWheel, CLOSED_CARS } from './cars.js';
import { CAR_MANIFEST } from './car-manifest.js';
import { createDebugOverlay } from './debug-overlay.js';
import { buildTrack, buildSkyline, SKYLINE_NEAR_R } from './track.js';
import { TrackPath, TURN_CFG, rowPose, steerAngleRad, smoothAngle, cameraBankRad, pathBendTable, turnEdgeCounter } from './track-path.js';
import { AirflowEffect, RainEffect } from './effects.js';
import { RainLensShader, rainLensIntensity, lensActive } from './rain-lens.js';
import { CfdEffect, syncCfdLegend } from './cfd-effect.js';
import { VentEmitterSystem } from './vent-emitters.js';
import { buildOccupancy } from './body-sdf.js';
import { collectOccupancyMeshes } from './car-loader.js';
import { createSwapGuard } from './swap-guard.js';
import { EffectStub } from './effect-stub.js';
import { wheelRotationRate, lerpSpeed } from './physics.js';
import {
  createVehicleState, stepVehicle, lookAheadCap, defaultSetup, normalizeSetup, getVehicleParams,
} from './vehicle-model.js';
import { createTelemetryHud, telemetryView, vmaxLabel } from './telemetry-hud.js';
import { createPowertrainState, stepPowertrain, requestShift, manualPower } from './powertrain.js';
import {
  createDriveState, stepPedals, stepRunWide, surfaceDrag, easeBack, nextCorner, shouldBrake,
  SURFACE, ROAD_LIMITS, PEDAL_KEYS,
} from './drive-mode.js';
import { relativeWind, windView, compassLabel } from './wind.js';
import {
  createTireLife, stepTireLife, freshTires, rebaseEstimate, tireGrips, gripKey, tireCard, WEAR_RATES,
} from './tire-life.js';
import { blendWeather, rainLightMix, createLightning } from './weather.js';
import { WakeEffect } from './wake-effect.js';
import { turnFlow } from './flow-asymmetry.js';
import { buildCircuit } from './circuit.js';
import { solveLap } from './lap-sim.js';
import { createCircuitHud } from './circuit-hud.js';
import { SPA } from './circuits/spa-data.js';
import { HOLJES, HOLJES_SCENERY } from './circuits/holjes-data.js';
import { SLIDE_DEG, buildSurfaceMap, surfaceCue, withSurface } from './rally-surface.js';
import { DustEffect } from './dust-effect.js';
import { SPA_SCENERY } from './circuits/spa-scenery.js';
import {
  createGame, lateralStep, tiltStep, worldOffsetX,
  fovStep, FOV_CFG, cameraShake, nearParallaxStep,
} from './game-mode.js';
import { createCoinField, createScoring } from './coins.js';
import { buildCoinVisuals } from './coin-visuals.js';
import { EngineAudio, loadAudioSettings, saveAudioSettings } from './engine-audio.js';
import { RoadSounds, roadLoadG } from './road-sounds.js';
import { createShake, resetShake, stepShake } from './body-shake.js';
import { partForHit, eduEntryFor, splitCopy } from './edu-content.js';
import {
  BACKGROUND_COLOR, AMBIENT_COLOR, AMBIENT_INTENSITY,
  SUN_COLOR, SUN_INTENSITY, FILL_COLOR, FILL_INTENSITY,
  RIM_COLOR, RIM_INTENSITY, EXPOSURE, SKY, OVERCAST_RGB, BLOOM, WEATHER, ARCADE_FOG,
} from './scene-config.js';
import { disposeTree } from './dispose.js';
import { MSAA_SAMPLES, createAdaptiveDpr } from './render-quality.js';

/* ══════════════════════════════════════════════════════════════════
   SCENE SETUP
══════════════════════════════════════════════════════════════════ */
const canvas   = document.getElementById('canvas');
// antialias stays off here: every frame draws through the EffectComposer,
// whose targets carry the MSAA (MSAA_SAMPLES) — the default framebuffer only
// ever receives the final fullscreen quad.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
// Resolution and MSAA adapt to measured frame time (see animate()); start at the best.
const adaptiveDpr = createAdaptiveDpr(Math.min(window.devicePixelRatio, 2));
renderer.setPixelRatio(adaptiveDpr.ratio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type    = THREE.PCFSoftShadowMap;
renderer.toneMapping         = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = EXPOSURE;
renderer.setClearColor(BACKGROUND_COLOR, 1);   // canvas never clears to black

const pmremGenerator = new THREE.PMREMGenerator(renderer);

const scene = new THREE.Scene();
scene.background = new THREE.Color(BACKGROUND_COLOR);   // bright sky-blue fallback
scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 1.0;
pmremGenerator.dispose();

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 100000);
camera.position.set(4.5, 2.5, 6);
camera.lookAt(0, 0.3, 0);

/* ── Orbit controls (active only in orbit mode) ───────────────── */
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(0, 0.4, 0);
orbit.enableDamping = true;
orbit.dampingFactor = 0.06;
orbit.minDistance   = 2.5;
orbit.maxDistance   = 18;
orbit.maxPolarAngle = Math.PI * 0.52;

// Debug hook for headless verify scripts (scripts/verify-*.mjs): lets
// Playwright place the camera deterministically instead of faking drags.
// trackPath is attached after construction (declared further down).
window.__fsim = { camera, orbit };

/* ── Lights ───────────────────────────────────────────────────── */
const ambientLight = new THREE.AmbientLight(AMBIENT_COLOR, AMBIENT_INTENSITY);
scene.add(ambientLight);

const sunLight = new THREE.DirectionalLight(SUN_COLOR, SUN_INTENSITY);
sunLight.position.set(6, 14, -4);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near = 0.5;
sunLight.shadow.camera.far  = 50;
sunLight.shadow.camera.left = sunLight.shadow.camera.bottom = -8;
sunLight.shadow.camera.right = sunLight.shadow.camera.top  =  8;
sunLight.shadow.bias = -0.0003;
scene.add(sunLight);

const fillLight = new THREE.DirectionalLight(FILL_COLOR, FILL_INTENSITY);
fillLight.position.set(-4, 5, 6);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(RIM_COLOR, RIM_INTENSITY);
rimLight.position.set(0, 2, -8);
scene.add(rimLight);

/* ── Track ────────────────────────────────────────────────────── */
const track = buildTrack();
const trackGroup = track.group;
scene.add(trackGroup);

// Horizon panorama: yaws with the world during turns, never translates.
const skyline = buildSkyline();
scene.add(skyline.group);

/* Virtual driving path — the car is fixed, the track gets the inverse pose. */
const trackPath = new TrackPath();
window.__fsim.trackPath = trackPath;
track.update(trackPath); // initial furniture placement

/* ── Sky — clear bright midday ────────────────────────────────── */
function buildSky() {
  const sky = new Sky();
  sky.scale.setScalar(SKY.scale);
  // Bring the addon's radiance into display range and keep its blue.
  sky.material.fragmentShader = sky.material.fragmentShader.replace(
    'gl_FragColor = vec4( retColor, 1.0 );',
    `float skyL = dot( retColor, vec3( 0.2126, 0.7152, 0.0722 ) );
    vec3 skyC = max( mix( vec3( skyL ), retColor, ${SKY.saturation.toFixed(2)} ), 0.0 ) * ${SKY.gain.toFixed(2)};
    gl_FragColor = vec4( mix( skyC, vec3( ${OVERCAST_RGB.join(', ')} ), overcast ), 1.0 );`)
    .replace('void main()', 'uniform float overcast;\nvoid main()');
  sky.material.uniforms.overcast = { value: 0 };   // 0 clear … 1 rain cloud (applyWeatherLight)
  scene.add(sky);
  const u = sky.material.uniforms;
  u['turbidity'].value       = SKY.turbidity;
  u['rayleigh'].value        = SKY.rayleigh;
  u['mieCoefficient'].value  = SKY.mieCoefficient;
  u['mieDirectionalG'].value = SKY.mieDirectionalG;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(
    1,
    THREE.MathUtils.degToRad(SKY.sunElevationDeg),
    THREE.MathUtils.degToRad(SKY.sunAzimuthDeg)
  );
  u['sunPosition'].value.copy(sunDir);
  sunLight.position.copy(sunDir).multiplyScalar(50);
  return sky;
}
const sky = buildSky();

/* ── Post-processing ──────────────────────────────────────────── */
// BLOOM is SELECTIVE: threshold 0.85 means only genuinely emissive surfaces
// (brake discs, headlights, cockpit glow) bloom — the sky (~0.53 luminance)
// stays crisp and does NOT spread into a haze.
const composer = new EffectComposer(renderer);
// MSAA on both ping-pong targets (the rain-lens pass swaps them).
composer.renderTarget1.samples = MSAA_SAMPLES;
composer.renderTarget2.samples = MSAA_SAMPLES;
window.__fsim.composer = composer;   // scripts/verify-render-quality.mjs
window.__fsim.adaptiveDpr = adaptiveDpr;
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  BLOOM.strength,   // 0.28 — subtle
  BLOOM.radius,     // 0.08 — tight spread
  BLOOM.threshold   // 0.85 — only emissives
);
composer.addPass(bloomPass);
// Rain-on-visor lens pass — cockpit + rain only. Disabled by default so the
// fullscreen fragment costs nothing outside that combination; the render
// loop ramps uIntensity (tau 0.4 s) and flips `enabled` from lensActive().
const rainLensPass = new ShaderPass(RainLensShader);
rainLensPass.enabled = false;
rainLensPass.uniforms.uAspect.value = window.innerWidth / window.innerHeight;
composer.addPass(rainLensPass);
composer.addPass(new OutputPass());
window.__fsim.rainLens = rainLensPass;   // verify-script uniform inspection

/* ── Debug overlay (no-op unless ?debug=1 is in the URL) ────────── */
const debugOverlay = createDebugOverlay(scene);

/* ══════════════════════════════════════════════════════════════════
   STATE
══════════════════════════════════════════════════════════════════ */
const state = {
  mode:       'sim',      // 'sim' | 'drive' | 'arcade' — top-level app mode
  carType:    'F1',
  speed:      0,          // km/h
  targetSpeed: 0,
  paused:     false,
  camMode:    'orbit',    // orbit | trackside | cockpit | drone
  activeEnvs: new Set(),  // 'airflow' | 'rain' | 'cfd'
  turnMode:   'auto',     // 'auto' | 't5' | 't10' | 'only' (TURN_MODES)
  steerVis:   0,          // time-smoothed visual pose (smoothAngle targets)
  rollVis:    0,
  yawVis:     0,
  time:       0,
  carGroup:   null,
  carMeasure: null,       // group.userData.measure snapshot — consumed by effects / overlay
  bodyOccupancy: null,    // Phase B: binary SDF of GLB body meshes for streamline collision
  wheels:     {},
  brakes:     {},
  camT:       0,          // camera path parameter for trackside/drone
  camBank:    0,          // smoothed cinematic camera roll (rad)
  turnCount:  0,          // completed-turn tally shown in the HUD
  _turnEdge:  null,       // turnEdgeCounter state {inTurn, count}
  steeringWheel: null,    // cockpit wheel group (buildSteeringWheel), steered by steerVis
  arcadeTilt: { roll: 0, yaw: 0, steer: 0 },  // smoothed strafe pose (arcade only)
  camJuice:   0,          // smoothed arcade camera x-offset (0.25·playerX target)
  _camJuiceApplied: 0,    // what was actually added to camera.position.x last frame
  fovVis:     FOV_CFG.BASE,           // smoothed arcade FOV (fovStep, tau 0.45 s)
  _nearDrift: 0,          // near parallax ring forward-drift accumulator (rad)
  _shakeApplied: new THREE.Vector3(), // last frame's camera-shake offset (undone each frame)
  // Computed vehicle model (vehicle-model.js): forces, wheel loads, attitude.
  // aeroSetups is keyed by car type so each car remembers its own setup.
  vehicle:    createVehicleState(),
  aeroSetups: {},         // { [carType]: {wing, rideHeightMm, drs, yawDeg} }
  powertrain: createPowertrainState(),   // gear + engine rpm (powertrain.js)
  drive:      createDriveState(),        // DRIVE pedals + sideways slide (drive-mode.js)
  wind:       { speedKmh: 0, fromDeg: 270 },   // compass wind over the whole track (wind.js)
  tires:      createTireLife(),          // wear per wheel (tire-life.js)
  wearMode:   'real',     // 'off' | 'real' | 'fast' (WEAR_RATES)
  tireSel:    null,       // wheel shown in the tyre card: 'FL' | 'FR' | 'RL' | 'RR'
  rainIntensity: 0.7,     // 0..1 — how hard it rains while the rain env is on
  brakeHeat:  0,          // 0..1 disc temperature proxy driving the brake glow
  // Circuit mode: 'test' = the random-turn test track, 'spa' = a real lap.
  trackId:    'test',
  // Rally road: how loose, how muddy, and the real mix or gravel everywhere.
  rally:      { gravel: 0.4, mud: 0, mix: 'real' },
  surfaceMap: null,       // buildSurfaceMap() for the active circuit/car/conditions (null = all asphalt)
  shake:      createShake(),             // gear shift: body rock, roll cage sway, head movement
  slideVis:   0,          // smoothed slide angle on loose ground (rad)
  lapPlan:    null,       // solveLap() result for the active car/setup/grip
  lap:        { time: 0, last: 0, count: 0 },   // running lap clock
  gradeVis:   0,          // smoothed road pitch (rad) applied to the world
  infoMode:   false,      // P6 educational layer — part cards on hover
  _infoTargets: [],       // cached raycast subset: occupancy meshes + wheel groups
  // Engine-sound settings — persisted to localStorage('fsim-audio'), restored
  // on load, and deliberately NOT touched by the RESET button (user pref,
  // not scene state).
  audio: loadAudioSettings(window.localStorage),
};

// Verify-script hook: headless scripts read sim state (turn count, steering
// wheel pose, measured anchors) without faking DOM interactions.
window.__fsim.state = state;

// Telemetry readout — created before animate() first runs (it updates per frame).
const telemetryHud = createTelemetryHud(document);
// Phones: start collapsed (header + flags only) so the car stays visible.
if (window.innerWidth <= 640) {
  document.getElementById('telemetry').classList.add('collapsed');
  document.getElementById('telemetry-head').setAttribute('aria-expanded', 'false');
}

/** Road wetness for the vehicle model: false when dry, else the rain intensity. */
function wetNow() {
  return state.activeEnvs.has('rain') ? state.rainIntensity : false;
}
const lightning = createLightning();
window.__fsim.lightning = lightning;   // verify-script hook

/** The active car's aero setup (lazily seeded with the car's reference). */
function currentSetup() {
  return state.aeroSetups[state.carType]
    || (state.aeroSetups[state.carType] = defaultSetup(state.carType));
}

/** Wind in the car's frame now. ARCADE has no wind: its strafe owns that channel. */
function carWind() {
  return state.mode === 'arcade' ? { head: 0, cross: 0 } : relativeWind(state.wind, trackPath.bearing);
}

/** Air speed along the car [km/h] — what the flow pictures are drawn for. */
function airKmh() {
  return Math.max(0, state.speed + carWind().head * 3.6);
}

/** What the road is made of under the car: a rally-surface state, or null on plain asphalt tracks. */
function surfaceNow() {
  return state.surfaceMap && state.mode !== 'arcade' ? state.surfaceMap.at(trackPath.lapS) : null;
}

/** Aero setup plus the running conditions: wind, tyre wear and the surface. */
function runSetup() {
  if (state.mode === 'arcade') return currentSetup();
  const grips = tireGrips(state.tires);
  if (state.mode === 'drive') for (const k in grips) grips[k] *= SURFACE[state.drive.surface].grip;
  return withSurface({ ...currentSetup(), ...carWind(), tireGrip: grips }, surfaceNow());
}

/* Circuits are built on first use (the racing-line solve costs ~50 ms). */
const CIRCUIT_DEFS = { spa: SPA, holjes: HOLJES };
const CIRCUIT_SCENERY = { spa: SPA_SCENERY, holjes: HOLJES_SCENERY };
const _circuits = {};
function getCircuit(id) {
  if (!CIRCUIT_DEFS[id]) return null;
  return _circuits[id] || (_circuits[id] = buildCircuit(CIRCUIT_DEFS[id]));
}
const circuitHud = createCircuitHud(document);
let _lapPlanDueAt = 0;    // performance.now() after which a stale lap plan is re-solved

/** Rebuild the surface map when the track, car, rain or RALLY SURFACE controls change. */
let _surfKey = '';
function syncSurface(type, wet) {
  const c = trackPath.circuit, r = state.rally;
  const key = c?.surfaces ? `${c.id}|${type}|${wet}|${r.gravel}|${r.mud}|${r.mix}` : '';
  if (key === _surfKey) return;
  _surfKey = key;
  const map = state.surfaceMap = key ? buildSurfaceMap(c, r, type, wet) : null;
  const loose = map?.states.find(s => s.kind !== 'asphalt');
  track.setSurface(map ? (r.mix === 'all' ? LOOSE_ALL : LOOSE_REAL) : null, r, loose?.mud ?? 0);
}
const LOOSE_ALL = () => true;
const LOOSE_REAL = (lap) => trackPath.circuit?.surfaceAt(lap) === 'gravel';

/* Corner-limit memo for the look-ahead driver — valid for one
   (car, setup, grip) combination; cleared whenever any of them changes. */
const _capCache = new Map();
let _capKey = '';
let _gripKey = '';
let _planStale = false;   // tyres wore on: re-solve, but keep the old plan until then

/**
 * Advance the vehicle model one frame and publish state.speed from it.
 * SIM: a driver model chases the selected target speed with real power /
 * traction / drag limits and brakes for the corners it can see ahead.
 * DRIVE: the user's pedals drive the same model; too much speed in a corner
 * pushes the car wide.
 * ARCADE: speed keeps its game-tuned lerp; the model only observes it.
 */
function stepVehicleModel(dt) {
  const type  = state.carType;
  const wet   = wetNow();
  syncSurface(type, wet);
  const setup = runSetup();
  const vs    = state.vehicle;
  const s0    = trackPath.pose.s;
  const kappa = trackPath.curvatureAt(s0);
  if (state.mode === 'arcade') {
    state.speed = lerpSpeed(state.speed, state.targetSpeed, 60, 90, dt);
    stepVehicle(vs, { type, setup, wet, dt, targetV: state.targetSpeed / 3.6, kappa: 0, forcedV: state.speed / 3.6 });
    return;
  }
  const wind = state.wind;
  const planSetup = { ...currentSetup(), tireGrip: tireGrips(state.tires) };
  // The test track has no fixed layout to plan for: drive its corners for the
  // worst case, the wind from behind (least downforce).
  const capSetup = wind.speedKmh > 0 ? { ...planSetup, head: -wind.speedKmh / 3.6, cross: 0 } : planSetup;
  const key = `${type}|${setup.wing}|${setup.rideHeightMm}|${setup.drs}|${setup.yawDeg}|${wet}|${wind.speedKmh}|${wind.speedKmh > 0 ? wind.fromDeg : 0}|${_surfKey}`;
  const gk = gripKey(state.tires);
  if (gk !== _gripKey) { _gripKey = gk; _capCache.clear(); _planStale = true; }
  if (key !== _capKey) {
    _capCache.clear();
    _capKey = key;
    // The ideal lap depends on the same inputs — re-solve once they settle
    // (a slider drag changes the key every frame).
    state.lapPlan = null;
    _lapPlanDueAt = performance.now() + 150;
    circuitHud.setLap(null);
  }
  const circuit = trackPath.circuit;
  let capV, grade = 0;
  if (circuit) {
    if ((!state.lapPlan || _planStale) && performance.now() >= _lapPlanDueAt) {
      _planStale = false;
      state.lapPlan = solveLap(circuit, type, planSetup, wet, wind, state.surfaceMap);
      circuitHud.setLap(state.lapPlan);
    }
    const lapS = trackPath.lapS;
    grade = circuit.gradeAt(lapS);
    // Follow the solved speed profile, looking a beat ahead so the brakes
    // come on before the braking point rather than after it.
    capV = state.lapPlan
      ? Math.min(state.lapPlan.vAt(lapS), state.lapPlan.vAt(lapS + vs.v * 0.15))
      : lookAheadCap(type, capSetup, vs.v, ds => trackPath.curvatureAt(s0 + ds), wet, _capCache);
  } else {
    capV = lookAheadCap(type, capSetup, vs.v, ds => trackPath.curvatureAt(s0 + ds), wet, _capCache);
  }
  if (state.mode === 'drive') {
    stepDrive(state.paused ? 0 : dt, { type, setup, wet, kappa, capV, grade, s0 });
  } else {
    stepVehicle(vs, { type, setup, wet, dt, targetV: state.targetSpeed / 3.6, kappa, capV, grade });
    if (!state.paused) easeBack(state.drive, dt);
  }
  state.speed = vs.v * 3.6;
  if (!state.paused) stepTireLife(state.tires, { type, vs, dt, wet, rate: WEAR_RATES[state.wearMode] });
}

/** One frame of DRIVE mode: pedals → forces → slide off the line. */
const heldKeys = { throttle: false, brake: false };
const heldPads = { throttle: false, brake: false };
function stepDrive(dt, { type, setup, wet, kappa, capV, grade, s0 }) {
  const d = state.drive, vs = state.vehicle, pt = state.powertrain;
  stepPedals(d, { throttle: heldKeys.throttle || heldPads.throttle, brake: heldKeys.brake || heldPads.brake }, dt);
  stepVehicle(vs, {
    type, setup, wet, dt, kappa, grade, targetV: vs.v,
    pedals: d,
    powerFactor: pt.manual ? manualPower(type, Math.max(pt.gear, 1), vs.v * 3.6) : 1,
    extraDecel: surfaceDrag(d, vs.v, vs.overLimit),
  });
  if (dt > 0) {
    stepRunWide(d, {
      v: vs.v, kappa, ayMax: vs.ayMax, dt,
      center: trackPath.centerOffsetAt(s0),
      road: ROAD_LIMITS[trackPath.circuit ? 'circuit' : 'test'],
    });
    if (d.hitWall) { vs.v *= 0.5; _wallMsgT = 1; }
    _wallMsgT = Math.max(0, _wallMsgT - dt);
  }
  updateDriveCue(vs, capV);
}

/* Corner cue: what to do now, and the next corner's planned speed. */
let _wallMsgT = 0;
const _cue = { el: document.getElementById('drive-cue'), main: document.getElementById('dc-main'), sub: document.getElementById('dc-sub'), last: '' };
function updateDriveCue(vs, capV) {
  const d = state.drive, circuit = trackPath.circuit;
  const next = circuit ? nextCorner(state.lapPlan, trackPath.lapS) : null;
  const brake = circuit ? shouldBrake(state.lapPlan, trackPath.lapS, vs.v) : vs.v > capV + 1;
  let kind = 'ok', main = '', sub = '';
  if (_wallMsgT > 0)               { kind = 'bad';  main = 'BARRIER'; }
  else if (d.surface === 'grass')  { kind = 'bad';  main = 'OFF TRACK'; }
  else if (vs.overLimit)           { kind = 'bad';  main = 'TOO FAST'; }
  else if (brake)                  { kind = 'warn'; main = 'BRAKE'; }
  else if (vs.v < 1 && !d.throttle) main = window.matchMedia('(pointer: coarse)').matches ? 'HOLD GAS TO GO' : 'HOLD W TO GO';
  if (next) {
    const name = circuit.cornerAt(trackPath.lapS + next.dist);
    sub = `${name ? `${name} ` : 'Next corner '}${Math.round(next.v * 3.6)} km/h in ${Math.round(next.dist / 10) * 10} m`;
  }
  const cue = surfaceCue(state.surfaceMap, trackPath.lapS);
  if (cue) sub = sub ? `${sub} · ${cue}` : cue;
  const key = `${kind}|${main}|${sub}`;
  if (key === _cue.last) return;
  _cue.last = key;
  _cue.el.dataset.kind = kind;
  _cue.el.classList.toggle('show', !!(main || sub));
  _cue.main.textContent = main;
  _cue.sub.textContent = sub;
}

/* ── ARCADE game (pure state machine — main.js only wires it) ───── */
const game = createGame();
window.__fsim.game = game;

/* ── ARCADE coins (Phase B) — pure field/scoring + thin THREE pool.
   Coins live in trackGroup: coin-visuals places them via rowPose, so the
   inverse car pose AND the −playerX strafe offset are inherited from the
   group transform (plan decision 2). */
const coinField = createCoinField();
const scoring   = createScoring();
const coinVis   = buildCoinVisuals(trackGroup);
window.__fsim.coins = { field: coinField, scoring, visuals: coinVis };

/* ══════════════════════════════════════════════════════════════════
   CAR MANAGEMENT
══════════════════════════════════════════════════════════════════ */

/**
 * Phase B — Build a binary body-occupancy field from the GLB body meshes
 * of the given car group, for EVERY GLB car (F1 McLaren and GT 992 GT3 RS).
 * Returns null for procedural fallbacks (no manifest collision meshes
 * found) so AirflowEffect treats them as before.
 *
 * Mesh selection is manifest-driven (collectOccupancyMeshes: anchorSources
 * body roles + occupancyMeshes extras, GLTFLoader-sanitization aware).
 * Bounds are MEASURED from the collected meshes' world bbox + margin, so
 * the voxel grid hugs each car's real envelope instead of a hardcoded box —
 * the GT roof (y ≈ 1.32) was clipped by the old fixed y-max of 1.1.
 */
function buildBodyOccupancyFor(grp, carKey) {
  const manifest = CAR_MANIFEST[carKey];
  if (!manifest) return null;

  const meshes = collectOccupancyMeshes(grp, manifest);
  if (meshes.length === 0) return null;  // GLB didn't load (procedural fallback)

  // Ensure world matrices are up-to-date so extracted triangles are in
  // world space — the car group was just added to the scene.
  grp.updateMatrixWorld(true);

  const bbox = new THREE.Box3();
  for (const m of meshes) bbox.union(new THREE.Box3().setFromObject(m));
  const M = 0.15;   // margin so gradients have room to push streamlines out
  const bounds = {
    min: [bbox.min.x - M, bbox.min.y - M, bbox.min.z - M],
    max: [bbox.max.x + M, bbox.max.y + M, bbox.max.z + M],
  };

  const resolution = { x: 96, y: 40, z: 56 };
  const t0 = performance.now();
  const occ = buildOccupancy(meshes, { resolution, bounds });
  const ms = Math.round(performance.now() - t0);
  console.log(`[body-sdf] ${carKey}: ${resolution.x}x${resolution.y}x${resolution.z} voxels in ${ms}ms (${meshes.length} meshes, y ${bounds.min[1].toFixed(2)}..${bounds.max[1].toFixed(2)})`);
  return occ;
}

const carSpawnGuard = createSwapGuard();

async function spawnCar(type) {
  const myToken = carSpawnGuard.begin();
  if (state.carGroup) {
    debugOverlay.detach();
    scene.remove(state.carGroup);
  }
  const grp = await buildCar(type);
  // If another spawnCar started after us, drop this load — it's already stale.
  // Without this guard a slow initial F1 finishing after a user-clicked GT
  // would clobber state.carGroup and leave both bodies in the scene.
  if (!carSpawnGuard.isCurrent(myToken)) { disposeTree(grp); return; }
  const oldCar = state.carGroup;
  state.carGroup   = grp;
  state.carMeasure = grp.userData.measure ?? null;
  state.wheels   = {};
  state.brakes   = {};
  // GLB-wheel path exposes corner groups via grp.userData.wheels = { FL, FR, RL, RR }.
  // Procedural path exposes wFL/wFR/wRL/wRR meshes by name. Populate state.wheels
  // from whichever is present — animateCar treats both uniformly.
  if (grp.userData?.wheels) {
    Object.assign(state.wheels, grp.userData.wheels);
  } else {
    grp.traverse(obj => {
      if (WHEEL_NAMES.includes(obj.name)) state.wheels[obj.name] = obj;
    });
  }
  grp.traverse(obj => {
    if (obj.name?.startsWith('brake_')) state.brakes[obj.name] = obj;
  });

  // P5: cockpit steering wheel — placed off the measured cockpit anchor,
  // column-tilted about X; animateCar counter-rotates it with steerVis.
  // Offsets calibrated so the wheel top sits in the helmet-cam's lower
  // frame without covering the road.
  const cockpitA = grp.userData.measure?.anchors?.cockpit;
  const sw = buildSteeringWheel(type);
  if (type !== 'GT' && CLOSED_CARS.has(type)) {
    const eye = grp.userData.measure.anchors.eye;
    sw.position.set(eye.x, eye.y - 0.27, eye.z - 0.46);
    sw.rotation.x = -0.4;
  } else if (type === 'GT') {
    // LHD: driver's side, deeper dash, steeper column rake.
    sw.position.set((cockpitA?.x ?? 0) - 0.37, (cockpitA?.y ?? 0.60) - 0.28, (cockpitA?.z ?? 0) - 0.55);
    sw.rotation.x = -0.5;
  } else if (type === 'F2') {
    // Offsets derived like F1's (−0.10/−0.45 off the cockpit anchor), scaled
    // by the smaller tub: cockpit-height ratio 0.50/0.55, halfL 2.30/2.45.
    sw.position.set(cockpitA?.x ?? 0, (cockpitA?.y ?? 0.50) - 0.09, (cockpitA?.z ?? 0.30) - 0.42);
    sw.rotation.x = -0.35;
  } else if (type === 'F3') {
    // Cockpit-height ratio 0.46/0.55, halfL 2.10/2.45.
    sw.position.set(cockpitA?.x ?? 0, (cockpitA?.y ?? 0.46) - 0.08, (cockpitA?.z ?? 0.38) - 0.39);
    sw.rotation.x = -0.35;
  } else {
    sw.position.set(cockpitA?.x ?? 0, (cockpitA?.y ?? 0.55) - 0.10, (cockpitA?.z ?? 0.30) - 0.45);
    sw.rotation.x = -0.35;
  }
  grp.add(sw);
  state.steeringWheel = sw;

  scene.add(grp);
  const carKey = String(type).toLowerCase();
  debugOverlay.attach(grp, CAR_MANIFEST[carKey] ?? null, state.carMeasure);

  // Phase B: binary body-occupancy SDF for streamline / smoke collision —
  // built for every GLB car (F1 + GT) from manifest-listed collision meshes;
  // procedural fallbacks return null so AirflowEffect behaves as before.
  // Deferred one frame: voxelizing the GT mega-mesh costs seconds of CPU,
  // so the car paints immediately and the ribbons gain body collision as
  // soon as the field lands (airflow.setCarType rebuilds on occ change).
  state.bodyOccupancy = null;
  requestAnimationFrame(() => {
    if (!carSpawnGuard.isCurrent(myToken)) return;
    state.bodyOccupancy = buildBodyOccupancyFor(grp, carKey);
    if (state.bodyOccupancy) {
      airflow.setCarType(type, state.carMeasure, state.bodyOccupancy);
      // CFD upstream shadowing: world-frame SDF sampled at car-local y +
      // baseY (occupancy frame convention). Forces an overlay recolor.
      cfd.setOccupancy?.(state.bodyOccupancy, grp.userData?.baseY ?? 0);
    }
    wireRainCoupling();   // rain body-splash gains the occupancy once it lands
  });

  airflow.setCarType(type, state.carMeasure, state.bodyOccupancy);
  // CFD body-surface overlay: pressure is painted on the REAL body meshes
  // (collectOccupancyMeshes — same manifest-driven list as the SDF); the
  // rectangle patches only render for procedural fallbacks.
  grp.updateMatrixWorld(true);
  let occMeshes = collectOccupancyMeshes(grp, CAR_MANIFEST[carKey] ?? null);
  if (type === 'STRATOS' || type === 'EVO') {       // procedural, but one closed skin: paint that
    occMeshes = [];
    grp.traverse(o => { if (o.isMesh && o.name?.startsWith('body_')) occMeshes.push(o); });
  }
  cfd.setBodySurface(occMeshes, grp);
  // P6: cached raycast targets for INFO-mode part hover. F1: the whole car
  // group — its GLB is many small meshes, so full coverage is cheap and the
  // occupancy subset left visible parts (engine cover, livery) card-less.
  // GT: keep the occupancy subset — its 224k-vert mega-mesh costs 37-65 ms
  // per cast (docs/perf-audit.md R4), too slow for the 10 Hz hover.
  state._infoTargets = carKey === 'gt'
    ? [...occMeshes, ...Object.values(state.wheels).filter(Boolean)]
    : [grp];
  cfd.setCarType(type, state.carMeasure);
  disposeTree(oldCar);   // nothing references the replaced car any more
  // Phase C: pipe the same feature-aware modifier list into CFD so the
  // pressure map sinks under inlets / low-pressure under the rear wing
  // match the airflow streamlines.
  cfd.setModifiers(airflow.getModifiers());
  rain.setCarType(type, state.carMeasure);
  vents.setCarType(type, state.carMeasure);
  wake.setCarType(type, state.carMeasure);
  dust.setCar(state.carMeasure, !!getVehicleParams(type).awd);

  // Propagate ground-lift: all effect groups author coords in car-local
  // space (y=0 at ground-contact plane). Shift them onto the world surface
  // so blobs/streamlines/rain-spray follow the car's actual ride height.
  const baseY = grp.userData?.baseY ?? 0;
  airflow.setBaseY(baseY);
  cfd.setBaseY(baseY);
  vents.setBaseY(baseY);
  wake.setBaseY(baseY);

  // Refresh orbit target to the current car's cockpit anchor so the
  // camera pivots around the actual car, not a hardcoded y=0.4.
  applyOrbitTarget();

  // Update badge
  const meta = getCarMeta(type);
  document.getElementById('car-badge-type').textContent = type;
  document.getElementById('car-badge-name').textContent = meta.label;

  // Engine voice follows the car: F1 screaming in-gear ladder vs GT growl.
  engineAudio.setCarType(type);
  resetShake(state.shake);
  state.rollCage = state.carGroup.getObjectByName('roll_cage') ?? null;
}

/* ══════════════════════════════════════════════════════════════════
   EFFECTS
══════════════════════════════════════════════════════════════════ */
// Stub used if an effect fails to construct, so animate() always runs.
// Lives in effect-stub.js (node-testable — main.js can't load outside the
// browser); effect-stub.test.js source-scans this file to keep it complete.

let airflow, rain, cfd, vents, wake;
try { airflow = new AirflowEffect(scene); }
catch (e) { console.error('[AirflowEffect] constructor failed:', e); airflow = new EffectStub(); }
try { rain = new RainEffect(scene); }
catch (e) { console.error('[RainEffect] constructor failed:', e); rain = new EffectStub(); }
try { cfd = new CfdEffect(scene); }
catch (e) { console.error('[CfdEffect] constructor failed:', e); cfd = new EffectStub(); }
try { vents = new VentEmitterSystem(scene); }
catch (e) { console.error('[VentEmitterSystem] constructor failed:', e); vents = new EffectStub(); }
// Dirty air: the car's wake, from the front tyres to the plume behind it.
try { wake = new WakeEffect(scene); }
catch (e) { console.error('[WakeEffect] constructor failed:', e); wake = new EffectStub(); }
window.__fsim.wake = wake;
// Rally dust, stones and mud: not a toggle, it follows the road surface.
const dust = new DustEffect(scene);
window.__fsim.dust = dust;

/* ── Engine sound (Web Audio synth — engine-audio.js) ───────────────
   NOT an effect: no scene nodes, so no EffectStub fallback. The graph is
   built lazily on the first user gesture (autoplay policy); every setter
   is safe before that. Restored mute/volume apply before the graph exists
   and are picked up at build time. */
const engineAudio = new EngineAudio();
const roadSounds  = new RoadSounds(engineAudio);   // tyres, suspension, stones, mud, hot air
engineAudio.setMuted(state.audio.muted);
engineAudio.setVolume(state.audio.volume);
engineAudio.setCarType(state.carType);
// One-shot gesture unlock — first pointerdown anywhere starts the context.
window.addEventListener('pointerdown', () => engineAudio.resume(), { once: true });

// Initial F1 spawn — surface the error to the console if it fails so a blank
// scene doesn't go unexplained. The swap-token guard inside spawnCar keeps
// this safe against an early user click on a different car-btn.
spawnCar('F1').catch(e => console.error('[init] spawnCar failed:', e));

// Verify-script hook (scripts/verify-cfd-emphasis.mjs): lets Playwright
// inspect the CFD overlay state (mesh counts, colour buffers) headlessly.
window.__fsim.cfd = cfd;
// P7 hooks (scripts/verify-edu-backlog.mjs): rain streak buffers (gust
// sway), vent emitter counts (GT sidepod inlets), renderer.info (perf audit).
window.__fsim.rain     = rain;
window.__fsim.vents    = vents;
window.__fsim.renderer = renderer;
// Engine-sound hook (scripts/verify-engine-sound.mjs): Playwright can't hear —
// it reads ctx.state / masterGain / fundamental via engineAudio.debugState().
window.__fsim.engineAudio = engineAudio;
window.__fsim.roadSounds = roadSounds;
// F2/F3 hook (scripts/verify-f2-f3.mjs): ribbon lane extremes vs per-car halfW.
window.__fsim.airflow = airflow;

/**
 * Phase 5 (part-precision): wire rain to the airflow field when BOTH envs
 * are active. The sampler translates rain's world-frame coords into
 * airflow's car-local frame (− baseY); occupancy is world-frame already.
 */
function wireRainCoupling() {
  const both = state.activeEnvs.has('airflow') && state.activeEnvs.has('rain');
  // getFlowEnvelope() is null on a stubbed airflow (EffectStub) — no field to couple.
  const env = both && typeof airflow.getFlowEnvelope === 'function' ? airflow.getFlowEnvelope() : null;
  if (env && typeof airflow.sampleFlowAt === 'function' && typeof rain.setFlowCoupling === 'function') {
    const baseY = state.carGroup?.userData?.baseY ?? 0;
    rain.setFlowCoupling(
      (x, y, z) => airflow.sampleFlowAt(x, y - baseY, z),
      state.bodyOccupancy || null,
      { ...env, topY: env.topY + baseY }
    );
  } else {
    rain.setFlowCoupling?.(null, null, null);
  }
}

function syncEffects() {
  const air = airKmh();
  airflow.setSpeed(air);
  rain.setSpeed(state.speed);
  cfd.setSpeed(air);
  vents.setSpeed(air);
  wake.setSpeed(air);
  wake.setVisible(state.activeEnvs.has('wake'));
  airflow.setVisible(state.activeEnvs.has('airflow'));
  rain.setVisible(state.activeEnvs.has('rain'));
  cfd.setVisible(state.activeEnvs.has('cfd'));
  // CFD legend follows the env toggle; the probe tooltip never outlives it.
  syncCfdLegend(document.getElementById('cfd-legend'), state.activeEnvs.has('cfd'));
  document.getElementById('wake-legend').classList.toggle('show', state.activeEnvs.has('wake') && state.mode !== 'arcade');
  if (!state.activeEnvs.has('cfd')) {
    document.getElementById('cfd-probe-tip')?.classList.remove('show');
  }
  wireRainCoupling();
  // Vents are visible whenever the user is viewing the airflow or CFD picture —
  // the vent stream is part of the flow visualisation, not a standalone env.
  vents.setVisible(state.activeEnvs.has('airflow') || state.activeEnvs.has('cfd'));

  rain.setIntensity?.(state.rainIntensity);
  applyWeatherLight(0);
}

/**
 * Lighting for the current weather — values from scene-config.js, blended
 * toward the overcast table by how hard it is raining, plus a lightning
 * flash on top. Called on every UI change and every frame of a storm.
 */
function applyWeatherLight(flash) {
  const raining = state.activeEnvs.has('rain');
  const w = raining
    ? blendWeather(WEATHER.default, WEATHER.rain, rainLightMix(state.rainIntensity))
    : WEATHER.default;
  const overcast = raining ? rainLightMix(state.rainIntensity) : 0;
  sky.material.uniforms.overcast.value = overcast;
  skyline.setOvercast(overcast);
  ambientLight.color.set(w.ambientColor);
  ambientLight.intensity           = w.ambientIntensity + 5 * flash;
  sunLight.intensity               = w.sunIntensity;
  renderer.toneMappingExposure     = w.exposure * (1 + 0.6 * flash);
}

/* ── Hover raycasts (shared 10 Hz listener) ──────────────────────
   CFD probe (Cp tooltip) + P6 INFO part cards share one throttled
   pointermove raycast. When BOTH CFD and INFO are active, the info card
   takes precedence and the probe stays hidden. */
const probeTip  = document.getElementById('cfd-probe-tip');
const infoCard  = document.getElementById('info-card');
const infoTitle = document.getElementById('info-card-title');
const infoBody  = document.getElementById('info-card-body');
const probeRaycaster = new THREE.Raycaster();
const probeNdc = new THREE.Vector2();
let probeLastT = 0;

/** Part id for a raycast hit: wheel corner groups → 'wheels'; body hits →
 *  nearest-anchor lookup on the car-local point (subtract baseY). */
function partForHitObject(hit) {
  const wheelSet = new Set(Object.values(state.wheels).filter(Boolean));
  for (let o = hit.object; o; o = o.parent) {
    if (wheelSet.has(o)) return 'wheels';
  }
  const baseY = state.carGroup?.userData?.baseY ?? 0;
  const p = { x: hit.point.x, y: hit.point.y - baseY, z: hit.point.z };
  return partForHit(p, state.carMeasure?.anchors ?? null, state.carType);
}

function runProbe(e, force = false) {
  const infoOn = state.infoMode;
  const cfdOn  = state.activeEnvs.has('cfd');
  if (!infoOn && !cfdOn) return;
  const now = performance.now();
  if (!force && now - probeLastT < 100) return;      // throttle to 10 Hz
  probeLastT = now;

  probeNdc.set(
    (e.clientX / window.innerWidth)  *  2 - 1,
    (e.clientY / window.innerHeight) * -2 + 1,
  );
  probeRaycaster.setFromCamera(probeNdc, camera);

  if (infoOn && infoCard) {
    probeTip?.classList.remove('show');              // card takes precedence
    const hit = probeRaycaster.intersectObjects(state._infoTargets, true)[0];
    const part  = hit ? partForHitObject(hit) : null;
    const entry = part ? eduEntryFor(part, state.carType) : null;
    if (entry) {
      const { title, body } = splitCopy(entry);
      infoTitle.textContent = title;
      infoBody.textContent  = body;
      infoCard.style.left = `${Math.min(e.clientX + 16, window.innerWidth - 260)}px`;
      infoCard.style.top  = `${Math.min(e.clientY - 12, window.innerHeight - 150)}px`;
      infoCard.classList.add('show');
    } else {
      infoCard.classList.remove('show');
    }
    return;
  }

  if (!probeTip) return;
  const res = cfd.raycastCp?.(probeRaycaster);
  if (res) {
    probeTip.textContent = `Cp ≈ ${res.cp.toFixed(2)}`;
    probeTip.style.left = `${e.clientX + 14}px`;
    probeTip.style.top  = `${e.clientY - 10}px`;
    probeTip.classList.add('show');
  } else {
    probeTip.classList.remove('show');
  }
}

renderer.domElement.addEventListener('pointermove', runProbe);
// Touch has no hover: a tap raycasts immediately (bypasses the throttle) so
// INFO cards work on mobile. Misses hide the card via the same path.
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (state.infoMode) runProbe(e, true);
});

/* ── Tyre card: tap a wheel ──────────────────────────────────────
   A tap (not an orbit drag) on a wheel opens the card and puts a ring on
   that tyre, both coloured by its life. A tap elsewhere closes it. */
const tireEls = Object.fromEntries(['card', 'title', 'fill', 'text', 'left']
  .map(k => [k, document.getElementById(k === 'card' ? 'tire-card' : `tc-${k}`)]));
const tireRing = new THREE.Mesh(
  new THREE.TorusGeometry(1, 0.045, 8, 48),
  new THREE.MeshBasicMaterial({ color: 0x00ff00, depthTest: false, transparent: true, opacity: 0.9 }));
tireRing.renderOrder = 10;
tireRing.visible = false;
scene.add(tireRing);
const _wheelPos = new THREE.Vector3();

function wheelObject(k) { return state.wheels[k] || state.wheels[`w${k}`] || null; }

/** World centre of a wheel. GLB wheel groups can have their origin on the car's
 *  centreline, so the centre is measured once from the geometry. */
const _wheelBox = new THREE.Box3();
function wheelCenter(k, out) {
  const w = wheelObject(k);
  if (!w.userData._center) {
    w.updateWorldMatrix(true, true);
    w.userData._center = w.worldToLocal(_wheelBox.setFromObject(w).getCenter(new THREE.Vector3()));
  }
  return w.localToWorld(out.copy(w.userData._center));
}
window.__fsim.wheelCenter = (k) => wheelCenter(k, new THREE.Vector3());   // verify-script hook
function wheelR() { return state.carMeasure?.wheelRadius ?? 0.33; }

function selectTire(k) {
  state.tireSel = k && k !== state.tireSel ? k : null;
  updateTireCard();
}

function updateTireCard() {
  const k = state.tireSel;
  const obj = k && state.mode !== 'arcade' ? wheelObject(k) : null;
  tireRing.visible = !!obj;
  tireEls.card.classList.toggle('show', !!obj);
  if (!obj) return;
  const c = tireCard(state.tires, k, { lapLength: trackPath.circuit?.length ?? 0 });
  const use = Math.round((state.vehicle.usage?.[k] ?? 0) * 100);
  const put = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  put(tireEls.title, c.title);
  put(tireEls.text, `Life ${c.life}%  ·  Grip ${c.grip}%  ·  In use ${use}%`);
  put(tireEls.left, c.left || (state.wearMode === 'off' ? 'wear is off' : 'drive to see the distance left'));
  tireEls.fill.style.width = `${c.life}%`;
  tireEls.fill.style.background = c.color;
  wheelCenter(k, _wheelPos);
  tireRing.position.copy(_wheelPos);
  tireRing.position.x += Math.sign(_wheelPos.x) * 0.18;   // outer face of the tyre
  tireRing.rotation.set(0, Math.PI / 2 + state.steerVis * (k[0] === 'F' ? 1 : 0), 0);
  tireRing.scale.setScalar(wheelR() * 1.08);
  tireRing.material.color.setStyle(c.color);
  // The card sits beside the wheel, clamped inside the window.
  _wheelPos.project(camera);
  const w = tireEls.card.offsetWidth, h = tireEls.card.offsetHeight;
  const x = (_wheelPos.x * 0.5 + 0.5) * window.innerWidth + 24;
  const y = (-_wheelPos.y * 0.5 + 0.5) * window.innerHeight - h - 24;
  const panelEl = document.getElementById('panel');
  const right = window.innerWidth > 640 ? panelEl.getBoundingClientRect().left : window.innerWidth;
  tireEls.card.style.left = `${Math.max(8, Math.min(x, right - w - 8))}px`;
  tireEls.card.style.top  = `${Math.max(8, Math.min(y, window.innerHeight - h - 76))}px`;
}

let _tapDown = null;
const _wheelSphere = new THREE.Sphere();
const _wheelHit = new THREE.Vector3();
renderer.domElement.addEventListener('pointerdown', (e) => {
  _tapDown = { x: e.clientX, y: e.clientY, t: performance.now() };
});
renderer.domElement.addEventListener('pointerup', (e) => {
  const d = _tapDown;
  _tapDown = null;
  if (!d || state.infoMode || state.mode === 'arcade') return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 500) return;
  probeNdc.set((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * -2 + 1);
  probeRaycaster.setFromCamera(probeNdc, camera);
  // A tap through the spokes still counts: test each wheel as a sphere, and
  // drop it when bodywork stands in front of it.
  const bodyAt = probeRaycaster.intersectObjects(state._infoTargets, true)[0]?.distance ?? Infinity;
  let found = null, best = bodyAt + 0.02;
  for (const k of ['FL', 'FR', 'RL', 'RR']) {
    if (!wheelObject(k)) continue;
    _wheelSphere.set(wheelCenter(k, _wheelPos), wheelR());
    if (!probeRaycaster.ray.intersectSphere(_wheelSphere, _wheelHit)) continue;
    const t = _wheelHit.distanceTo(probeRaycaster.ray.origin);
    if (t < best) { best = t; found = k; }
  }
  if (found) selectTire(found);
  else if (state.tireSel) selectTire(null);
});
document.querySelectorAll('.tm-wheel').forEach(b => {
  b.addEventListener('click', () => selectTire(b.dataset.wheel));
});

/* ══════════════════════════════════════════════════════════════════
   CAMERA MODES
══════════════════════════════════════════════════════════════════ */

/**
 * Return a world-space look/pivot point for a named anchor. The measure's
 * anchors live in car-local space (pre-lift), so we add baseY here to land
 * on the surface the car actually sits at. Fallback coords match the old
 * hardcoded values so a fresh (unspawned) camera still frames roughly
 * where the car will appear.
 */
function anchorWorld(name, fallback) {
  const m = state.carMeasure;
  const a = m?.anchors?.[name];
  if (!a) return fallback.clone();
  const baseY = state.carGroup?.userData?.baseY ?? 0;
  return new THREE.Vector3(a.x, a.y + baseY, a.z);
}

function applyOrbitTarget() {
  // Orbit pivots around the cockpit so the user's attention stays on the driver area.
  const t = anchorWorld('cockpit', new THREE.Vector3(0, 0.4, 0));
  orbit.target.copy(t);
}

// Cockpit helmet-cam downward pitch (~7°): frames the nose + front wheels.
const _cockpitPitch = new THREE.Quaternion()
  .setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.12);

const CAM_CONFIGS = {
  orbit: {
    label: 'ORBIT',
    enter() {
      orbit.enabled = true;
      applyOrbitTarget();
    },
    update(_dt) { /* OrbitControls handles it */ },
  },

  trackside: {
    label: 'TRACKSIDE',
    enter() {
      orbit.enabled = false;
      state.camT = 0;
    },
    update(dt) {
      const speed   = state.speed;
      const tSpeed  = 0.08 + (speed / 350) * 0.3; // pan speed
      state.camT   += dt * (state.paused ? 0 : tSpeed) * 0.4;

      // Trackside — fixed low angle, oscillating Z, looks at cockpit height.
      const t = state.camT;
      const swing = Math.sin(t * 0.6) * 3.5;
      const targetPos = new THREE.Vector3(5.5, 0.6, swing);
      camera.position.lerp(targetPos, 0.02);
      const look = anchorWorld('cockpit', new THREE.Vector3(0, 0.5, 0));
      camera.lookAt(look);
    },
  },

  cockpit: {
    label: 'COCKPIT',
    enter() { orbit.enabled = false; },
    update(_dt) {
      if (!state.carGroup) return;
      // Helmet-cam: RIGIDLY attached to the chassis. The camera inherits the
      // car's FULL orientation (yaw + roll + pitch), so in a turn the body
      // stays fixed in frame and the horizon banks — real onboard feel. The
      // old lookAt() kept camera-up world-vertical, so the ±7° body roll
      // rocked the car around a level camera ("tilting like a boat").
      const a = state.carMeasure?.anchors?.cockpit;
      const eye = state.carMeasure?.anchors?.eye;          // closed rally cars: inside the cabin
      const cockpitLocal = eye ? new THREE.Vector3(eye.x, eye.y, eye.z) : a
        ? new THREE.Vector3(a.x, a.y + 0.14, a.z - 0.10)   // eye above headrest, nudged forward
        : new THREE.Vector3(0, 0.69, 0.20);
      // The driver's head lags behind the car on every shift and bump.
      cockpitLocal.z += state.shake.out.headZ;
      cockpitLocal.y += state.shake.out.headY;
      const worldPos = cockpitLocal.applyMatrix4(state.carGroup.matrixWorld);
      camera.position.copy(worldPos);
      // Car forward is -Z = camera default view axis: copy the quaternion,
      // then pitch down ~7° in the CAR frame so the nose and both steering
      // front wheels sit in the lower third of the frame.
      camera.quaternion.copy(state.carGroup.quaternion);
      camera.quaternion.multiply(_cockpitPitch);
    },
  },

  drone: {
    label: 'DRONE',
    enter() {
      orbit.enabled = false;
      state.camT = 0;
    },
    update(dt) {
      state.camT += dt * (state.paused ? 0 : 0.25);
      const t    = state.camT;
      const r    = 7 + Math.sin(t * 0.5) * 1.5;
      const x    = Math.sin(t * 0.4) * r;
      const z    = Math.cos(t * 0.4) * r;
      const y    = 3.5 + Math.sin(t * 0.28) * 1.2;
      const target = new THREE.Vector3(x, y, z);
      camera.position.lerp(target, 0.025);
      const look = anchorWorld('halo', new THREE.Vector3(0, 0.6, 0));
      camera.lookAt(look);
    },
  },
};

function switchCamera(mode) {
  state.camMode = mode;
  CAM_CONFIGS[mode].enter();
  document.getElementById('camera-label').textContent = CAM_CONFIGS[mode].label;

  document.querySelectorAll('.cam-btn').forEach(b => {
    const on = b.dataset.cam === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

/* ══════════════════════════════════════════════════════════════════
   HUD UPDATE
══════════════════════════════════════════════════════════════════ */
const GEARS = ['N', '1', '2', '3', '4', '5', '6', '7', '8'];

function updateHUD(speed) {
  document.getElementById('speed-value').textContent = Math.round(speed);

  // Gear and revs come from the gearbox model — the same state the engine
  // sound is synthesised from, so what you see is what you hear.
  const pt = state.powertrain;
  document.getElementById('gear-display').textContent = GEARS[pt.gear] ?? String(pt.gear);

  const rpmVal = pt.rpm01;
  const fill = document.getElementById('rpm-fill');
  fill.style.width  = `${rpmVal * 100}%`;
  fill.classList.toggle('redline', rpmVal > 0.88);
}

/** Wind relative to the car: the arrow turns as the car turns. */
const windRow = document.getElementById('wind-row');
const windArrow = document.getElementById('wind-arrow');
const windText = document.getElementById('wind-text');
function updateWindRow() {
  const v = state.mode === 'arcade' ? null : windView(state.wind, trackPath.bearing);
  if (windRow.hidden !== !v) windRow.hidden = !v;
  if (!v) return;
  windArrow.style.transform = `rotate(${Math.round(v.arrowDeg)}deg)`;
  if (windText.textContent !== v.text) windText.textContent = v.text;
}

/* ══════════════════════════════════════════════════════════════════
   ARCADE HUD + OVERLAYS (game plan Phase B)
══════════════════════════════════════════════════════════════════ */
const arcadeHudEl   = document.getElementById('arcade-hud');
const arcadeCoinsEl = document.getElementById('arcade-coins-wrap');
const arcScoreEl    = document.getElementById('arcade-score');
const arcTimerEl    = document.getElementById('arcade-timer');
const arcCoinCntEl  = document.getElementById('arcade-coin-count');
const arcComboEl    = document.getElementById('arcade-combo');
const cdOverlay     = document.getElementById('countdown-overlay');
const cdNum         = document.getElementById('countdown-num');
const goOverlay     = document.getElementById('gameover-overlay');
const goScoreEl     = document.getElementById('gameover-score');
const goStatsEl     = document.getElementById('gameover-stats');

const hudVis = {
  scoreShown:    0,      // rolling counter (tau 0.3 s toward scoring.score)
  lastCountdown: null,   // last digit rendered (re-triggers the pop anim)
  lastPhase:     null,
  goCount:       0,      // gameover count-up clock (0.8 s to full score)
  lastScoreTxt:  null,   // last textContent written (skip no-op DOM writes)
  lastTimerTxt:  null,
  lastCoinsTxt:  null,
};

/** Per-frame HUD mirror of game + scoring state (scene must mirror state). */
function updateArcadeHud(dt) {
  const on = state.mode === 'arcade';
  const hudOn = on && game.phase !== 'menu';
  arcadeHudEl.classList.toggle('show', hudOn);
  arcadeCoinsEl.classList.toggle('show', hudOn);
  if (!on) {
    cdOverlay.classList.remove('show');
    goOverlay.classList.remove('show');
    hudVis.lastCountdown = null;
    hudVis.lastPhase = null;
    return;
  }

  // Rolling score counter — one-pole toward the live score, tau 0.3 s.
  const target = scoring.score;
  if (dt > 0) hudVis.scoreShown += (target - hudVis.scoreShown) * (1 - Math.exp(-dt / 0.3));
  if (Math.abs(target - hudVis.scoreShown) < 0.5) hudVis.scoreShown = target;
  // Change-guarded textContent writes — the floats tick every frame but the
  // DISPLAY values only change a few times a second.
  const scoreTxt = String(Math.round(hudVis.scoreShown));
  if (scoreTxt !== hudVis.lastScoreTxt) { hudVis.lastScoreTxt = scoreTxt; arcScoreEl.textContent = scoreTxt; }
  const timerTxt = String(Math.ceil(game.timeLeft));
  if (timerTxt !== hudVis.lastTimerTxt) { hudVis.lastTimerTxt = timerTxt; arcTimerEl.textContent = timerTxt; }
  arcTimerEl.classList.toggle('low', game.phase === 'running' && game.timeLeft <= 10);
  const coinsTxt = String(game.coins);
  if (coinsTxt !== hudVis.lastCoinsTxt) { hudVis.lastCoinsTxt = coinsTxt; arcCoinCntEl.textContent = coinsTxt; }
  arcComboEl.classList.toggle('show', scoring.mult > 1);

  // Countdown overlay — re-trigger the pop animation + tick blip per digit.
  if (game.phase === 'countdown') {
    cdOverlay.classList.add('show');
    if (game.countdown !== hudVis.lastCountdown) {
      hudVis.lastCountdown = game.countdown;
      cdNum.textContent = game.countdown === 0 ? 'GO' : String(game.countdown);
      cdNum.classList.remove('pop');
      void cdNum.offsetWidth;              // reflow — restart the CSS animation
      cdNum.classList.add('pop');
      engineAudio.countdownBlip(game.countdown);
    }
  } else {
    cdOverlay.classList.remove('show');
    hudVis.lastCountdown = null;
  }

  // Gameover overlay — final score counts up over 0.8 s, RESTART below.
  if (game.phase === 'gameover') {
    if (hudVis.lastPhase !== 'gameover') {
      goOverlay.classList.add('show');
      hudVis.goCount = 0;
      goStatsEl.textContent =
        `${game.coins} COINS · ${Math.floor(scoring.distance)} M`;
    }
    hudVis.goCount = Math.min(0.8, hudVis.goCount + dt);
    goScoreEl.textContent = String(Math.round(scoring.score * (hudVis.goCount / 0.8)));
  } else if (hudVis.lastPhase === 'gameover') {
    goOverlay.classList.remove('show');
  }
  hudVis.lastPhase = game.phase;
}

/** Floating "+N" at the collected coin's screen position (HUD layer). */
const _floatV = new THREE.Vector3();
function spawnScoreFloat(coin, points) {
  // Track space → world with THIS frame's group transform (matrixWorld is
  // one frame stale here): world = R_y(rotY)·p + groupPos.
  const rp = rowPose(trackPath, coin.s, coin.lat);
  const cy = Math.cos(trackGroup.rotation.y), sy = Math.sin(trackGroup.rotation.y);
  _floatV.set(
    cy * rp.x + sy * rp.z + trackGroup.position.x,
    0.9,
    -sy * rp.x + cy * rp.z + trackGroup.position.z,
  );
  _floatV.project(camera);
  if (_floatV.z > 1) return;               // behind the camera — skip
  const el = document.createElement('div');
  el.className = 'score-float';
  el.textContent = `+${points}`;
  el.style.left = `${(_floatV.x * 0.5 + 0.5) * window.innerWidth}px`;
  el.style.top  = `${(-_floatV.y * 0.5 + 0.5) * window.innerHeight}px`;
  document.body.appendChild(el);
  el.addEventListener('animationend', () => el.remove());
}

/* ══════════════════════════════════════════════════════════════════
   EFFECTS CHIPS
══════════════════════════════════════════════════════════════════ */
const TURN_CHIP_LABELS = { t5: '↩ TURNS 5/30s', t10: '↩ TURNS 10/30s', only: '↩ TURNS ONLY' };

function updateChips() {
  const container = document.getElementById('effects-chips');
  container.innerHTML = '';
  const labels = { airflow: '🌬 AIRFLOW', rain: `🌧 RAIN ${Math.round(state.rainIntensity * 100)}%`, cfd: '🔬 CFD', wake: '🌀 DIRTY AIR' };
  state.activeEnvs.forEach(env => {
    const chip = document.createElement('div');
    chip.className = `chip chip-${env}`;
    chip.textContent = labels[env];
    container.appendChild(chip);
  });
  if (state.trackId !== 'test') {
    const chip = document.createElement('div');
    chip.className = 'chip chip-track';
    chip.textContent = `🏁 ${(CIRCUIT_DEFS[state.trackId]?.name ?? state.trackId).toUpperCase()}`;
    container.appendChild(chip);
  }
  if (currentSetup().drs) {
    const chip = document.createElement('div');
    chip.className = 'chip chip-drs';
    chip.textContent = 'DRS OPEN';
    container.appendChild(chip);
  }
  if (state.wind.speedKmh > 0) {
    const chip = document.createElement('div');
    chip.className = 'chip chip-wind';
    chip.textContent = `💨 WIND ${state.wind.speedKmh} FROM ${compassLabel(state.wind.fromDeg)}`;
    container.appendChild(chip);
  }
  if (state.wearMode === 'fast') {
    const chip = document.createElement('div');
    chip.className = 'chip chip-turns';
    chip.textContent = 'TYRE WEAR ×10';
    container.appendChild(chip);
  }
  if (state.turnMode !== 'auto') {           // scene must mirror the selection
    const chip = document.createElement('div');
    chip.className = 'chip chip-turns';
    chip.textContent = TURN_CHIP_LABELS[state.turnMode];
    container.appendChild(chip);
  }
}

/* ══════════════════════════════════════════════════════════════════
   ANIMATION / PHYSICS
══════════════════════════════════════════════════════════════════ */
function animateCar(dt) {
  if (!state.carGroup) return;

  const speed = state.speed;
  const t     = state.time;

  // ─ Wheel rotation (proportional to speed). Circumference uses the car's
  //   measured wheelRadius when available (GLB path) so rotation rate matches
  //   the real tyre, not a hard-coded value.
  const wR = state.carMeasure?.wheelRadius ?? 0.3325;   // 2π·0.3325 ≈ 2.09
  const rotPerSec = wheelRotationRate(speed, 2 * Math.PI * wR);
  const dRot      = rotPerSec * dt * Math.PI * 2;

  // Rotate whatever wheel objects spawnCar populated — procedural (wFL/wFR/...)
  // or GLB corner groups (FL/FR/RL/RR). Each spins independently around local X.
  Object.values(state.wheels).forEach(w => {
    if (w) w.rotation.x += dRot;
  });

  // ─ Brake glow — discs heat with braking POWER (pedal × speed) and cool
  //   slowly, so they light up into a braking zone and fade down the straight.
  const vs = state.vehicle;
  const heatIn = vs.brake * Math.min(speed / 250, 1);
  const tauHeat = heatIn > state.brakeHeat ? 0.35 : 2.5;
  state.brakeHeat += (heatIn - state.brakeHeat) * Math.min(1, dt / tauHeat);
  const brakeGlow = Math.min(1, state.brakeHeat * 1.3);
  Object.values(state.brakes).forEach(b => {
    // Guard: a future GLB extraction could surface a brake_* parent Group
    // without an immediate .material. Skip it rather than throw every frame.
    if (b?.material) b.material.emissiveIntensity = brakeGlow * 1.6;
  });

  // ─ Idle vibration — OFFSET from userData.baseY so we preserve ground contact.
  //   Overwriting position.y (old bug) dropped the car onto Y=0 and floated/sunk it.
  const baseY = state.carGroup.userData.baseY ?? state.carGroup.position.y;
  // ─ Aero heave — downforce compresses the springs: the BODY sinks by the
  //   model's dynamic ride-height loss while the tyres stay on the road
  //   (wheels get the opposite offset in their parent's frame).
  const surf  = surfaceNow();
  // Rough road: stiff springs hand the bumps to the body, soft ones absorb them.
  // The wheels follow the road (opposite offset below).
  let bump = 0, bumpPitch = 0;
  if (surf?.roughMm && !state.paused) {
    const stiff = Math.min(1, getVehicleParams(state.carType).wheelRate.front / 300e3);
    const amp = surf.roughMm / 1000 * (0.12 + 0.38 * stiff) * Math.min(1, speed / 60);
    const s = trackPath.lapS;
    bump = amp * (Math.sin(s * 1.9) + 0.7 * Math.sin(s * 3.7 + 1) + 0.4 * Math.sin(s * 7.3 + 2));
    bumpPitch = amp * 0.35 * (Math.sin(s * 1.9 + 1.2) + 0.6 * Math.sin(s * 4.3));
  }
  state.bumpM = bump;                    // the suspension sound follows the same bump
  const heave = (vs.heaveM || 0) + bump;
  const idle  = speed < 5 ? Math.sin(t * 28) * 0.003 : 0;
  state.carGroup.position.y = baseY + idle - heave;
  for (const w of Object.values(state.wheels)) {
    if (!w) continue;
    if (w.userData._restY === undefined) {
      w.userData._restY = w.position.y;
      // Local metres per world metre in the wheel's parent frame (GLB nodes
      // can carry a scale) — measured once per wheel.
      const ps = w.parent ? w.parent.getWorldScale(_tmpScale).y : 1;
      w.userData._heaveK = ps > 1e-6 ? 1 / ps : 1;
    }
    w.position.y = w.userData._restY + heave * w.userData._heaveK;
  }

  // ─ Pitch from the model: squat under power, dive under braking, plus the
  //   aero rake change (front and rear springs compress by different amounts).
  //   A gear shift rocks it on top (body-shake.js); the roll cage sways by itself.
  const shake = state.shake.out;
  state.carGroup.rotation.x = (vs.pitchRad || 0) + bumpPitch + shake.pitch;
  if (state.rollCage) state.rollCage.rotation.z = -shake.cage;

  // ─ Turn pose — driven by the path curvature under the car.
  //   Steer the front wheels (YXZ so the spin axle tilts with the steer),
  //   roll the body outward (real lateral g, capped 4°), nose-in yaw ≤2°.
  const mps   = speed / 3.6;
  const kappa = trackPath.curvatureAt(trackPath.pose.s);
  const omega = mps * kappa;
  // Time-smooth the visual pose targets (steer/roll/yaw share the same
  // curvature trapezoid — smoothing all three keeps the whole car fluid).
  const steer = steerAngleRad(kappa, state.carMeasure?.wheelbase ?? 3.6);
  // Loose ground: the tyres work at a slide angle, so the nose points into the
  // corner and the front wheels steer against it.
  const slideMax = surf && surf.kind !== 'asphalt' ? SLIDE_DEG[getVehicleParams(state.carType).tyre] * Math.PI / 180 : 0;
  const latUse = vs.ayMax > 0 ? Math.max(-1, Math.min(1, vs.ay / vs.ayMax)) : 0;
  state.slideVis = smoothAngle(state.slideVis, slideMax * latUse * Math.abs(latUse) * Math.min(1, mps / 8), dt, 0.3);
  if (Math.abs(state.slideVis) < 1e-5) state.slideVis = 0;
  state.steerVis = smoothAngle(state.steerVis, steer - 1.3 * state.slideVis, dt);
  for (const key of ['FL', 'FR', 'wFL', 'wFR']) {
    const w = state.wheels[key];
    if (w) { w.rotation.order = 'YXZ'; w.rotation.y = state.steerVis; }
  }
  // Steering wheel counter-motion (×2.5 the front-wheel steer). Positive
  // rotation.z moves the wheel top toward −X, which is frame-LEFT for the
  // driver looking down −Z — so a left road turn (steerVis > 0) turns the
  // wheel top left, matching the front wheels. (The plan's authored −2.5
  // sign fails that check; verified in the P7 cockpit shot.)
  if (state.steeringWheel) state.steeringWheel.rotation.z = state.steerVis * 2.5;
  // Body roll from the model's lateral g × the car's roll gradient (a stiff
  // F1 barely leans; the GT visibly does). Left turn ⇒ right side down (−z).
  state.rollVis = smoothAngle(state.rollVis, -(vs.rollRad || 0), dt);
  state.carGroup.rotation.z = state.rollVis + shake.roll;
  // Nose-in yaw ≤4° — clamp the ratio: the REAL_CORNER's fixed R 85 geometry
  // can push ω to ~3× MAX_YAW_RATE at top speed.
  const yawRatio = Math.max(-1, Math.min(1, omega / TURN_CFG.MAX_YAW_RATE));
  state.yawVis = smoothAngle(state.yawVis, yawRatio * 0.07, dt);
  state.carGroup.rotation.y = state.yawVis + state.slideVis;

  // ─ ARCADE strafe tilt — additive on top of the turn pose, own tau 0.12 s
  //   (tiltStep). Sim mode: targets zero and the sums equal the pure turn
  //   pose above, so sim rendering is bit-identical once the pose decays.
  state.arcadeTilt = tiltStep(
    state.arcadeTilt, state.mode === 'arcade' ? game.lateral.vx : 0, mps, dt);
  const at = state.arcadeTilt;
  if (state.mode === 'arcade' || at.roll !== 0 || at.yaw !== 0 || at.steer !== 0) {
    state.carGroup.rotation.z = state.rollVis + at.roll;
    state.carGroup.rotation.y = state.yawVis + state.slideVis + at.yaw;
    for (const key of ['FL', 'FR', 'wFL', 'wFR']) {
      const w = state.wheels[key];
      if (w) { w.rotation.order = 'YXZ'; w.rotation.y = state.steerVis + at.steer; }
    }
    if (state.steeringWheel) state.steeringWheel.rotation.z = (state.steerVis + at.steer) * 2.5;
  }
}

/* ══════════════════════════════════════════════════════════════════
   TRACK MOTION
══════════════════════════════════════════════════════════════════ */
function updateTrack(dt) {
  if (state.paused) return;
  const mps = state.speed / 3.6;

  // Advance the virtual car along the path (schedules random turns) and
  // apply the INVERSE car pose to the whole track group — the car stays
  // at the origin while the world curves around it.
  trackPath.update(dt, mps);
  // Floating origin every 1 km. rebase() re-roots track space at the car
  // (s → 0), so the coin field must shift every stored s by the car's
  // pre-rebase s — coin WORLD positions stay invariant (plan decision 2).
  const sPreRebase = trackPath.pose.s;
  if (trackPath.rebaseIfNeeded()) coinField.rebase(sPreRebase);
  const w = trackPath.worldTransform();
  trackGroup.rotation.y = w.rotY;
  // Circuit elevation. Every row of track carries its REAL height
  // (track.js reads trackPath.heightAt), so crests and dips are true
  // geometry. The car never moves or tilts: the whole world — track AND
  // horizon — is lowered by the car's height and pitched by −slope about
  // the car, so the road under the wheels is level and everything else
  // sits where the terrain puts it. Euler XYZ applies the yaw first, then
  // this pitch; the translation is pitched with it.
  const circuitNow = trackPath.circuit;
  const pitchTarget = circuitNow ? Math.atan(circuitNow.gradeAt(trackPath.lapS)) : 0;
  state.gradeVis += (pitchTarget - state.gradeVis) * Math.min(1, dt / 0.25);
  if (Math.abs(state.gradeVis) < 1e-5 && pitchTarget === 0) state.gradeVis = 0;
  const phi = -state.gradeVis;
  const hCar = trackPath.heightAt(trackPath.pose.s);
  const cPhi = Math.cos(phi), sPhi = Math.sin(phi);
  trackGroup.rotation.x = phi;
  trackGroup.position.set(w.x, -hCar * cPhi - w.z * sPhi, -hCar * sPhi + w.z * cPhi);
  skyline.group.rotation.x = phi;
  // Lap clock + circuit HUD.
  if (circuitNow) {
    state.lap.time += dt;
    if (trackPath.lapCount > state.lap.count) {
      state.lap.count = trackPath.lapCount;
      state.lap.last = state.lap.time;
      state.lap.time = 0;
    }
  }
  // ARCADE strafe: move the WORLD, not the car (plan decision 1). The sign
  // chain is pinned in game-mode.test.js: strafe right ⇒ world −x ⇒
  // apparent wind hits the +x side. Skyline stays put (infinite parallax).
  // DRIVE uses the same offset when the car runs wide of its line.
  trackGroup.position.x += worldOffsetX(state.mode === 'arcade' ? game.lateral.playerX : state.drive.x);
  skyline.group.rotation.y = w.rotY;   // horizon yaws with the turn, stays centred
  // Phase C: the near parallax ring adds a forward drift v·dt/(2π·200) on
  // top of the group rotY (its local rotation). The far ring keeps rotY
  // only — the differential is the depth cue. Arcade only.
  if (state.mode === 'arcade') {
    state._nearDrift = nearParallaxStep(state._nearDrift, mps, dt, SKYLINE_NEAR_R);
    skyline.near.rotation.y = state._nearDrift;
  }

  // Recycle furniture rows through the sliding window.
  track.update(trackPath);

  // ARCADE coins — the field advances (spawn / magnet / swept-collect /
  // cull) only while RUNNING; the visual pool tracks the field every
  // unpaused frame and hides outside arcade. Collection fans out to the
  // game tally, scoring/combo, pop burst, pickup blip and "+N" float.
  if (state.mode === 'arcade' && game.phase === 'running') {
    scoring.step(dt, mps);
    const got = coinField.update({
      sCar: trackPath.pose.s,
      playerX: game.lateral.playerX,
      dt,
    });
    for (const c of got) {
      if (!game.collect()) break;          // phase flipped mid-frame — stop
      const p = scoring.pickup();
      coinVis.pop(c, trackPath);
      engineAudio.coinPickup(p.streak);
      spawnScoreFloat(c, p.points);
    }
  }
  coinVis.update(coinField, trackPath, state.time, dt,
    state.mode === 'arcade' && game.phase !== 'menu');

  // Turn counter: rising edge of |κ| under the car, with hysteresis so one
  // corner's curvature ramp can't double-count (pure helper, unit-tested).
  state._turnEdge = turnEdgeCounter(state._turnEdge, trackPath.curvatureAt(trackPath.pose.s));
  if (state._turnEdge.count !== state.turnCount) {
    state.turnCount = state._turnEdge.count;
    document.getElementById('turn-counter').textContent = state.turnCount;
  }
}

/* ══════════════════════════════════════════════════════════════════
   RENDER LOOP
══════════════════════════════════════════════════════════════════ */
const clock = new THREE.Clock();
const _viewDir = new THREE.Vector3();   // scratch for airflow.setViewAlignment
const _shakeRight = new THREE.Vector3();   // camera-local shake basis temps
const _shakeUp    = new THREE.Vector3();
const _tmpScale   = new THREE.Vector3();   // wheel parent world-scale probe

function animate() {
  requestAnimationFrame(animate);

  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);

  // Adaptive quality — fed the UNCLAMPED frame time so slow frames count.
  // dispose() makes the targets re-allocate with the new sample count even
  // when the pixel ratio (and so their size) did not change.
  const q = adaptiveDpr.sample(rawDt * 1000);
  if (q !== null) {
    for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
      rt.samples = q.samples;
      rt.dispose();
    }
    renderer.setPixelRatio(q.ratio);
    composer.setPixelRatio(q.ratio);
  }
  if (!state.paused) state.time += dt;

  // Vehicle model — integrates speed from real force limits (sim) and
  // refreshes forces / wheel loads / attitude for everything below.
  stepVehicleModel(dt);

  // ARCADE: advance the game clock, then integrate the strafe BEFORE
  // updateTrack so the world offset uses this frame's playerX.
  if (state.mode === 'arcade' && !state.paused) {
    game.tick(dt);
    if (game.phase === 'running') {
      Object.assign(game.lateral,
        lateralStep(game.lateral, arcadeInputValue(), state.speed / 3.6, dt));
    }
  }

  // Camera — undo last frame's arcade juice + shake first: trackside/drone
  // lerp from the CURRENT position, so a persistent additive offset would
  // feed back into their targets (~50× amplification at lerp 0.02).
  camera.position.x -= state._camJuiceApplied;
  state._camJuiceApplied = 0;
  camera.position.sub(state._shakeApplied);
  state._shakeApplied.set(0, 0, 0);
  CAM_CONFIGS[state.camMode].update(dt);
  if (state.camMode === 'orbit') orbit.update();

  // Cinematic bank — roll into the turn AFTER lookAt/orbit set the
  // orientation (they reset roll every frame). Smoothed ~0.35 s so the
  // horizon eases over rather than snapping with the curvature profile.
  // Cockpit is rigidly chassis-mounted — its roll comes from the car body
  // itself; stacking the cinematic bank on top fought the (opposite-signed)
  // outward body roll and read as a drunken wobble.
  const bankTarget = (state.paused || state.camMode === 'cockpit')
    ? 0 : cameraBankRad(trackPath.yawRate(state.speed / 3.6));
  state.camBank += (bankTarget - state.camBank) * Math.min(1, dt / 0.35);
  if (state.camBank !== 0 && state.camMode !== 'cockpit') camera.rotateZ(state.camBank);

  // ARCADE camera juice — lean 0.25·playerX toward the strafe, tau 0.3 s,
  // applied AFTER the per-mode camera logic; orbit excluded (owns its own
  // transform). Undone at the top of the next frame (see above).
  const juiceTarget = (state.mode === 'arcade' && state.camMode !== 'orbit')
    ? 0.25 * game.lateral.playerX : 0;
  if (dt > 0) state.camJuice += (juiceTarget - state.camJuice) * (1 - Math.exp(-dt / 0.3));
  if (state.camJuice !== 0) {
    camera.position.x += state.camJuice;
    state._camJuiceApplied = state.camJuice;
  }

  // ARCADE dynamic FOV — 50° → 60° by sf², tau 0.45 s. The projection
  // matrix only refreshes past the 0.05° epsilon (fovStep / FOV_CFG).
  // setMode('sim') snaps back to base, so sim never touches this.
  if (state.mode === 'arcade' && !state.paused) {
    state.fovVis = fovStep(state.fovVis, Math.min(state.speed / 350, 1), dt);
    if (Math.abs(camera.fov - state.fovVis) > FOV_CFG.EPS) {
      camera.fov = state.fovVis;
      camera.updateProjectionMatrix();
    }
  }

  // ARCADE camera shake — accumulated sim time (state.time), camera-local
  // x/y, sf² gain above sf 0.7 plus the soft-zone edge rumble. Applied
  // last and undone at the top of the next frame (same rule as camJuice).
  if (state.mode === 'arcade' && !state.paused) {
    const sh = cameraShake(state.time, Math.min(state.speed / 350, 1), game.lateral.edgeRumble);
    if (sh.x !== 0 || sh.y !== 0) {
      _shakeRight.set(1, 0, 0).applyQuaternion(camera.quaternion).multiplyScalar(sh.x);
      _shakeUp.set(0, 1, 0).applyQuaternion(camera.quaternion).multiplyScalar(sh.y);
      state._shakeApplied.copy(_shakeRight).add(_shakeUp);
      camera.position.add(state._shakeApplied);
    }
  }

  // Car animation + track motion
  if (!state.paused) animateCar(dt);
  updateTrack(dt);

  // Effects
  if (!state.paused) {
    // Turn coupling. Ribbons bend along the EXACT road geometry (sampled
    // fresh each frame), so airflow and track cannot diverge mid-corner.
    // Rain keeps the ω-based centrifugal accel, clamped ±0.6 rad/s — its
    // gains were tuned near MAX_YAW_RATE and the REAL_CORNER reaches ~0.9.
    const turnOmega = Math.max(-0.6, Math.min(0.6, trackPath.yawRate(state.speed / 3.6)));
    // Per-frame speed propagation: state.speed lerps toward the target every
    // frame, but syncEffects only fires on UI events — without this the flow
    // picture (and the Phase-4 speed-bucket retrace) would freeze at the
    // speed captured when the user last clicked.
    // Wind: the flow pictures follow the AIR speed, wheels and spray the road.
    const air = airKmh();
    airflow.setSpeed(air);
    rain.setSpeed(state.speed);
    // CFD too — its overlay opacity and recolor threshold read _speed; the
    // >5 km/h rebake trigger keeps the per-frame call amortized. Without
    // this, a single preset click left the overlay at the click-instant
    // speed (≈0) forever — CFD invisible in any deterministic session.
    cfd.setSpeed(air);
    // Vents too — inlet phase advance and outlet jet speed read _speed in
    // update(); without this the vent streams freeze at the last-clicked
    // speed while state.speed lerps toward its target.
    vents.setSpeed(air);
    wake.setSpeed(air);
    const bendTable = pathBendTable(trackPath);
    wake.setPathBend?.(bendTable);
    airflow.setPathBend?.(bendTable);
    airflow.setTurnState?.(turnOmega, state.speed / 3.6);
    rain.setTurnState?.(turnOmega, state.speed / 3.6);
    // ARCADE crosswind (Phase C) — the strafe's apparent wind, one sign
    // chain for all three effects: strafe right (vx > 0) ⇒ world −x ⇒
    // air sweeps −x past the car. Airflow shears ribbons downstream, rain
    // streaks gain a −vx lateral velocity, CFD rotates its Newtonian flow
    // dir by β = atan2(−vx, vFwd) (gated at 5° inside setSideslip). Sim:
    // strafeVx is 0 ⇒ every call is the identity.
    const strafeVx = state.mode === 'arcade' ? game.lateral.vx : 0;
    // Wind-tunnel yaw (AERO SETUP): the model is turned ψ to the stream, so
    // the air gains a lateral component v·tanψ — same channel as the strafe.
    const vFwd  = state.speed / 3.6;
    // Real wind (wind.js) adds its own cross component, which changes with
    // the car's heading.
    const xWind = -strafeVx + vFwd * Math.tan(currentSetup().yawDeg * Math.PI / 180) + carWind().cross;
    airflow.setCrosswind?.(xWind);
    rain.setCrosswind?.(xWind);
    cfd.setSideslip?.(Math.atan2(xWind, Math.max(air / 3.6, 1)));
    // Aero setup → flow picture: wing level / DRS / dynamic ride height
    // scale the wing circulation, wake upwash and the Cp paint.
    const gains = state.vehicle.aero?.gains;
    if (gains) {
      airflow.setAeroSetup?.(gains);
      cfd.setAeroSetup?.(gains);
      wake.setAeroSetup?.(gains);
    }
    wake.setCrosswind?.(xWind);
    // Adaptive airflow: in a corner the air arrives on a curve — the
    // outside of the car meets faster air and the flow yaw changes along
    // its length (flow-asymmetry.js). The pressure paint shows the left /
    // right difference; the wake turns with the steered, loaded tyres.
    {
      const vs = state.vehicle;
      const kappaNow = state.mode !== 'arcade' ? trackPath.curvatureAt(trackPath.pose.s) : 0;
      cfd.setTurnFlow?.(turnFlow(kappaNow, vs.ay, vs.ayMax, state.carMeasure?.rearAxleZ));
      // True steer angle (wheelbase × curvature) — the on-screen wheels turn
      // further than that for legibility. Tyre loads are taken relative to
      // the front-axle mean, so downforce does not hide the left/right split.
      const meanF = vs.loads ? Math.max(1, (vs.loads.FL + vs.loads.FR) / 2) : 1;
      wake.setTurnFlow?.({
        steer: Math.atan((getVehicleParams(state.carType).wheelbase) * kappaNow),
        loadL: vs.loads ? vs.loads.FL / meanF : 1,
        loadR: vs.loads ? vs.loads.FR / meanF : 1,
      });
    }
    // Flow runs along car z; fog halos thin out when the camera looks along it.
    airflow.setViewAlignment?.(camera.getWorldDirection(_viewDir).z);
    try { airflow.update(dt, state.time); } catch (e) { console.error('[airflow.update]', e); }
    try { rain.update(dt, state.time); }    catch (e) { console.error('[rain.update]', e); }
    try { cfd.update(dt, state.time); }     catch (e) { console.error('[cfd.update]', e); }
    try { vents.update(dt); }               catch (e) { console.error('[vents.update]', e); }
    {
      const vs = state.vehicle, u = vs.usage;
      const slip = u ? Math.min(1, Math.max(u.RL, u.RR)) : 0;
      dust.update(dt, surfaceNow(), vs.v, slip, -vs.v * vs.v * vs.kappa);
    }
    try { wake.update(dt, state.time); }    catch (e) { console.error('[wake.update]', e); }
  }

  // Storm: lightning flashes the whole scene, thunder follows the light.
  if (state.activeEnvs.has('rain') && !state.paused) {
    lightning.step(dt, state.rainIntensity);
    if (lightning.takeThunder()) engineAudio.thunder(lightning.state.distance);
    if (lightning.state.flash > 0 || state._flashOn) {
      applyWeatherLight(lightning.state.flash);
      state._flashOn = lightning.state.flash > 0;
    }
  }

  // Rain-on-visor lens: ramp toward on/off (tau 0.4 s — no pop when the
  // user switches camera or toggles rain) and only pay for the fullscreen
  // pass while it is actually visible.
  const lensOn = lensActive(state.camMode, state.activeEnvs);
  const lensI  = rainLensIntensity(rainLensPass.uniforms.uIntensity.value, lensOn, dt);
  rainLensPass.uniforms.uIntensity.value = lensI;
  rainLensPass.uniforms.uSpeed.value     = state.speed / 350;
  if (!state.paused) rainLensPass.uniforms.uTime.value += dt;
  rainLensPass.enabled = lensI > 0.01;

  // Engine sound — mirrors the sim every frame: pitch from speed (gear
  // changes blip inside setSpeed), rain layer from the env toggle, paused
  // drops to idle. All no-ops until the pointerdown gesture unlock.
  // Gearbox + load drive the synth: real rpm, throttle, tyre scrub, wind.
  {
    const vs = state.vehicle;
    const pt = stepPowertrain(state.powertrain, state.carType, state.speed, state.paused ? 0 : vs.throttle);
    if (state.mode === 'arcade') resetShake(state.shake);
    else stepShake(state.shake, { type: state.carType, dt: state.paused ? 0 : dt, v: vs.v, throttle: vs.throttle, ay: vs.ay, bumpM: state.bumpM, shifted: pt.shifted });
    const u = vs.usage;
    engineAudio.setDrive({
      throttle: vs.throttle, rpm: pt.rpm, rpm01: pt.rpm01, gear: pt.gear, shifted: pt.shifted,
      speedMps: vs.v, usage: u ? Math.max(u.FL, u.FR, u.RL, u.RR) : 0,
      wet: state.activeEnvs.has('rain'),
    });
  }
  engineAudio.setRainIntensity(state.rainIntensity);
  engineAudio.setSpeed(state.speed);
  engineAudio.setRain(state.activeEnvs.has('rain'));
  engineAudio.setPaused(state.paused);
  engineAudio.update(dt);
  {
    const vs = state.vehicle, pt = state.powertrain, u = vs.usage, surf = surfaceNow();
    roadSounds.update(dt, state.paused ? null : {
      speedMps: vs.v, usage: u ? Math.max(u.FL, u.FR, u.RL, u.RR) : 0,
      kind: surf?.kind ?? 'asphalt', dust: surf?.dust, mud: surf?.mud, roughMm: surf?.roughMm,
      loadG: state.mode !== 'arcade' ? roadLoadG(trackPath.circuit, trackPath.lapS, vs.v) : 1,
      strike: vs.strike, bottoming: !!vs.aero?.bottoming, wet: state.activeEnvs.has('rain'),
      tyre: getVehicleParams(state.carType).tyre, load: vs.throttle, rpm01: pt.rpm01, bumpM: state.bumpM,
    });
  }

  // HUD
  updateHUD(state.speed);
  telemetryHud.update(telemetryView(state.vehicle, state.carType, currentSetup(), state.tires), dt);
  updateTireCard();
  updateWindRow();
  if (trackPath.circuit) {
    circuitHud.update({
      lapS: trackPath.lapS,
      lapTime: state.lap.time,
      lastLap: state.lap.last,
      corner: surfaceCue(state.surfaceMap, trackPath.lapS) || trackPath.circuit.cornerAt(trackPath.lapS),
      lapNumber: state.lap.count + 1,
    }, dt);
  }
  updateArcadeHud(dt);

  composer.render();
}

animate();

/* ══════════════════════════════════════════════════════════════════
   UI WIRING
══════════════════════════════════════════════════════════════════ */

/* ── Car selection ──────────────────────────────────────────────── */
document.querySelectorAll('.car-btn').forEach(btn => {
  btn.addEventListener('click', async () => {
    const type = btn.dataset.car;
    if (type === state.carType) return;
    const prevType = state.carType;
    state.carType = type;

    document.querySelectorAll('.car-btn').forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-pressed', 'true');

    try {
      await spawnCar(type);
    } catch (e) {
      // Failed build: the scene still shows the previous car — roll carType
      // and the pressed-button UI back so state keeps mirroring the scene.
      console.error('[car-select] spawnCar failed, reverting to', prevType, e);
      state.carType = prevType;
      document.querySelectorAll('.car-btn').forEach(b => {
        const on = b.dataset.car === prevType;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      syncAeroUI();
      return;
    }
    freshTires(state.tires);       // a new car comes on new tyres
    selectTire(null);
    // Aero controls follow the new car (its own remembered setup + ranges).
    syncAeroUI();
    // Re-clamp the speed target to the NEW car's vMax (e.g. 350 → 310 on GT).
    // setSpeed calls syncEffects itself.
    setSpeed(state.targetSpeed);
  });
});

/* ── DRIVE mode: enter / leave, gearbox, pedals ─────────────────── */
function setGearbox(kind) {
  state.powertrain.manual = kind === 'manual';
  document.querySelectorAll('.gear-btn').forEach(b => {
    const on = b.dataset.gearbox === kind;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  document.body.classList.toggle('manual-gears', state.powertrain.manual);
}
document.querySelectorAll('.gear-btn').forEach(b => b.addEventListener('click', () => setGearbox(b.dataset.gearbox)));

function driveShift(dir) {
  if (state.mode !== 'drive' || state.paused) return;
  if (!state.powertrain.manual) setGearbox('manual');   // the first shift takes over the box
  requestShift(state.powertrain, state.carType, dir, state.speed);
}

function releasePedals() {
  heldKeys.throttle = heldKeys.brake = heldPads.throttle = heldPads.brake = false;
}
window.addEventListener('blur', releasePedals);

for (const [id, pedal] of [['pad-gas', 'throttle'], ['pad-brake', 'brake']]) {
  const pad = document.getElementById(id);
  const hold = (on) => (e) => {
    e.preventDefault();
    heldPads[pedal] = on;
    pad.classList.toggle('held', on);
    // Keep the pedal down when the thumb drifts off the pad.
    if (on) try { pad.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  };
  pad.addEventListener('pointerdown', hold(true));
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) pad.addEventListener(ev, hold(false));
  pad.addEventListener('contextmenu', e => e.preventDefault());
}
document.getElementById('pad-up').addEventListener('click', () => driveShift(1));
document.getElementById('pad-down').addEventListener('click', () => driveShift(-1));

function enterDrive() {
  state.drive = createDriveState();
  releasePedals();
  // Random corners must appear early enough to brake for them.
  trackPath.lookahead = 300;
  // Chase view. The user can still orbit or pick another camera.
  switchCamera('orbit');
  camera.position.set(0, 2.5, 8.5);
  orbit.target.set(0, 0.6, -3);
}

function leaveDrive() {
  releasePedals();
  setGearbox('auto');
  trackPath.lookahead = TURN_CFG.LOOKAHEAD;
  _cue.last = '';
  _cue.el.classList.remove('show');
  setSpeed(Math.round(state.speed / 5) * 5);    // the autopilot takes over at this speed
}

/* ── Mode toggle (SIMULATE | DRIVE | ARCADE) ────────────────────── */
function setMode(mode) {
  if (state.mode === mode) return;
  const prev = state.mode;
  state.mode = mode;
  document.body.classList.toggle('mode-drive', mode === 'drive');
  document.getElementById('drive-ctrl').hidden = mode !== 'drive';
  if (prev === 'drive') leaveDrive();
  if (mode === 'drive') enterDrive();
  document.querySelectorAll('.mode-btn').forEach(b => {
    const on = b.dataset.mode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  // Arcade COLLAPSES (not destroys) the env/CFD controls — effect state is
  // preserved and the scene keeps mirroring it (core principle).
  document.getElementById('section-env').classList.toggle('collapsed-arcade', mode === 'arcade');
  // Aero setup + telemetry are sim tools — hidden (state preserved) in arcade.
  document.getElementById('section-aero').classList.toggle('collapsed-arcade', mode === 'arcade');
  document.getElementById('telemetry').classList.toggle('hidden-arcade', mode === 'arcade');
  // Arcade runs on the endless test track (coins need its scheduler).
  document.getElementById('section-track').classList.toggle('collapsed-arcade', mode === 'arcade');
  if (mode === 'arcade') setTrack('test');
  if (mode === 'arcade') {
    state.drive.x = 0;
    // Fresh run: zero the coin field / scoring / rolling counter, then
    // straight into the countdown (its overlay + ticks land next frame).
    coinField.reset();
    scoring.reset();
    hudVis.scoreShown = 0;
    game.start();      // menu → countdown → running
    // Phase C immersion — ALL arcade-only: horizon-matched fog, the near
    // parallax ring, roadside rhythm posts + lane paint.
    scene.fog = new THREE.Fog(ARCADE_FOG.color, ARCADE_FOG.near, ARCADE_FOG.far);
    skyline.near.visible = true;
    track.setArcadeProps(true);
  } else if (prev === 'arcade') {
    game.reset();
    coinField.reset();
    scoring.reset();
    hudVis.scoreShown = 0;
    // Hide the coin pool immediately — updateTrack skips while paused.
    coinVis.update(coinField, trackPath, state.time, 0, false);
    state.arcadeTilt = { roll: 0, yaw: 0, steer: 0 };
    state.camJuice = 0;
    arcadeKeys.left = arcadeKeys.right = false;
    arcadePointer = 0; arcadeDrag = false;
    // Clear the strafe world-offset immediately (updateTrack would skip the
    // re-set while paused and leave the road shifted).
    const w = trackPath.worldTransform();
    trackGroup.position.set(w.x, 0, w.z);
    // Phase C teardown — sim is fog-free (scene-config rule), FOV snaps to
    // base, parallax ring hides and its drift zeroes with the mode.
    scene.fog = null;
    skyline.near.visible = false;
    skyline.near.rotation.y = 0;
    state._nearDrift = 0;
    track.setArcadeProps(false);
    state.fovVis = FOV_CFG.BASE;
    if (camera.fov !== FOV_CFG.BASE) {
      camera.fov = FOV_CFG.BASE;
      camera.updateProjectionMatrix();
    }
  }
}

/* ── ARCADE restart (gameover overlay button) ───────────────────── */
document.getElementById('restart-btn').addEventListener('click', () => {
  if (state.mode !== 'arcade') return;
  coinField.reset();
  scoring.reset();
  hudVis.scoreShown = 0;
  game.start();      // gameover → countdown; overlay hides on the next frame
});

document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

/* ── ARCADE input — keys (hold = strafe) + pointer drag on canvas ── */
const arcadeKeys = { left: false, right: false };
let arcadePointer = 0;      // −1..1 from drag
let arcadeDrag = false;
let arcadeDragX = 0;

function arcadeInputValue() {
  const k = (arcadeKeys.right ? 1 : 0) - (arcadeKeys.left ? 1 : 0);
  return Math.max(-1, Math.min(1, k + arcadePointer));
}

function arcadeRunning() {
  return state.mode === 'arcade' && game.phase === 'running';
}

canvas.addEventListener('pointerdown', e => {
  if (!arcadeRunning()) return;
  arcadeDrag  = true;
  arcadeDragX = e.clientX;
});
window.addEventListener('pointermove', e => {
  if (!arcadeDrag) return;
  arcadePointer = Math.max(-1, Math.min(1, (e.clientX - arcadeDragX) / 120));
});
window.addEventListener('pointerup', () => {
  arcadeDrag = false;
  arcadePointer = 0;
});

/* ── Speed slider ───────────────────────────────────────────────── */
const speedSlider = document.getElementById('speed-slider');
const speedLabel  = document.getElementById('speed-label-val');

function setSpeed(v) {
  // Per-car top-speed clamp: the slider max stays 350 globally, but the
  // attainable target is the active car's vMax (F1 350 / F2 335 / F3 300 /
  // GT 310). The HUD readout shows the real cap.
  const clamped = clampToVMax(state.carType, v);
  state.targetSpeed = clamped;
  speedSlider.value = clamped;
  speedLabel.textContent = clamped;
  syncEffects();
}

speedSlider.addEventListener('input', () => setSpeed(Number(speedSlider.value)));

// Scoped to the speed section — `.turn-btn` also carries `.preset-btn` (style only).
document.querySelectorAll('#speed-presets .preset-btn').forEach(btn => {
  btn.addEventListener('click', () => setSpeed(Number(btn.dataset.speed)));
});

/* ── AERO SETUP (wing / ride height / yaw / DRS) ─────────────────── */
const wingSlider = document.getElementById('wing-slider');
const rideSlider = document.getElementById('ride-slider');
const yawSlider  = document.getElementById('yaw-slider');
const drsBtn     = document.getElementById('drs-btn');

/** Mirror the active car's setup into every aero control + readout. */
function syncAeroUI() {
  const p = getVehicleParams(state.carType);
  const s = currentSetup();
  wingSlider.value = Math.round(s.wing * 100);
  document.getElementById('wing-label-val').textContent = Math.round(s.wing * 100);
  rideSlider.min = p.ride.min;
  rideSlider.max = p.ride.max;
  rideSlider.value = s.rideHeightMm;
  document.getElementById('ride-label-val').textContent = Math.round(s.rideHeightMm);
  yawSlider.value = s.yawDeg;
  document.getElementById('yaw-label-val').textContent = s.yawDeg;
  drsBtn.disabled = !p.hasDRS;
  drsBtn.classList.toggle('active', s.drs);
  drsBtn.setAttribute('aria-pressed', String(s.drs));
  drsBtn.textContent = s.drs ? 'DRS OPEN' : 'DRS CLOSED';
  telemetryHud.setVmax(vmaxLabel(state.carType, s));
  updateChips();
}

function setAero(patch) {
  state.aeroSetups[state.carType] = normalizeSetup(state.carType, { ...currentSetup(), ...patch });
  syncAeroUI();
}

wingSlider.addEventListener('input', () => setAero({ wing: Number(wingSlider.value) / 100 }));
rideSlider.addEventListener('input', () => setAero({ rideHeightMm: Number(rideSlider.value) }));
yawSlider.addEventListener('input',  () => setAero({ yawDeg: Number(yawSlider.value) }));
drsBtn.addEventListener('click',     () => setAero({ drs: !currentSetup().drs }));
document.getElementById('aero-reset-btn').addEventListener('click', () => setAero(defaultSetup(state.carType)));
syncAeroUI();
window.__fsim.setAero = setAero;   // verify-script hook
window.__fsim.setMode = setMode;

/* ── TYRE WEAR ───────────────────────────────────────────────────── */
function setWearMode(mode) {
  state.wearMode = mode;
  rebaseEstimate(state.tires);
  document.querySelectorAll('.wear-btn').forEach(b => {
    const on = b.dataset.wear === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  updateChips();
}
document.querySelectorAll('.wear-btn').forEach(b => b.addEventListener('click', () => setWearMode(b.dataset.wear)));
document.getElementById('new-tires-btn').addEventListener('click', () => freshTires(state.tires));

/* ── WIND ────────────────────────────────────────────────────────── */
const windSlider    = document.getElementById('wind-slider');
const windDirSlider = document.getElementById('wind-dir-slider');
function setWind(patch) {
  Object.assign(state.wind, patch);
  const { speedKmh, fromDeg } = state.wind;
  windSlider.value = speedKmh;
  windDirSlider.value = fromDeg;
  document.getElementById('wind-label-val').textContent = speedKmh > 0 ? `${speedKmh} km/h` : 'OFF';
  document.getElementById('wind-dir-val').textContent = `${compassLabel(fromDeg)} (${fromDeg}°)`;
  document.getElementById('wind-dir-row').hidden = !(speedKmh > 0);
  updateChips();
  syncEffects();
}
windSlider.addEventListener('input', () => setWind({ speedKmh: Number(windSlider.value) }));
windDirSlider.addEventListener('input', () => setWind({ fromDeg: Number(windDirSlider.value) }));
window.__fsim.setWind = setWind;


/* ── TRACK (test track | real circuit) ───────────────────────────── */
function setTrack(id) {
  if (!CIRCUIT_DEFS[id]) id = 'test';
  if (state.trackId === id) return;
  state.trackId = id;
  const circuit = getCircuit(id);
  trackPath.setCircuit(circuit);       // re-roots track space, bumps epoch
  // Roadside follows the track type: narrow road, verges, gravel, forest
  // and the circuit's own scenery — or the wide test-track apron.
  track.setLayout(circuit ? (circuit.rally ? 'rally' : 'circuit') : 'test', circuit, CIRCUIT_SCENERY[id] ?? null);
  track.update(trackPath);
  freshTires(state.tires);
  state.drive.x = state.drive.vx = 0;
  // A circuit starts from the grid: standing start, fresh lap clock.
  state.vehicle.v = 0;
  state.speed = 0;
  state.lap = { time: 0, last: 0, count: 0 };
  state.lapPlan = null;
  _lapPlanDueAt = 0;
  _capKey = '';                         // forces the plan / memo to refresh
  state.turnCount = 0;
  state._turnEdge = null;
  document.getElementById('turn-counter').textContent = '0';
  circuitHud.setCircuit(circuit);
  // The world jumps to the new track, so the slope it was pitched to is
  // void — level it now rather than easing out of a hill that is gone.
  state.gradeVis = 0;
  trackGroup.rotation.x = 0;
  skyline.group.rotation.x = 0;
  // Far ground drops below the lowest road that can be in view on a
  // circuit (≈18 % × 160 m ahead), so a descent is never hidden under it.
  skyline.setGroundDrop(circuit ? 45 : 0);
  document.body.classList.toggle('on-circuit', !!circuit);
  _surfKey = null;                      // setLayout cleared the road surface: apply it again
  document.getElementById('section-rally').hidden = !circuit?.surfaces;
  syncSurface(state.carType, wetNow());
  track.update(trackPath);
  document.querySelectorAll('.track-btn').forEach(b => {
    const on = b.dataset.track === id;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  // The random-turn scheduler does not run on a circuit — its control is inert.
  document.querySelectorAll('.turn-btn').forEach(b => { b.disabled = !!circuit; });
  updateChips();
}
document.querySelectorAll('.track-btn').forEach(btn => {
  btn.addEventListener('click', () => setTrack(btn.dataset.track));
});
window.__fsim.setTrack = setTrack;   // verify-script hook

/* ── RALLY SURFACE (rally tracks only) ──────────────────────────── */
function setRally(patch) {
  Object.assign(state.rally, patch);
  const r = state.rally;
  for (const k of ['gravel', 'mud']) {
    const pct = Math.round(r[k] * 100);
    document.getElementById(`${k}-slider`).value = pct;
    document.getElementById(`${k}-label-val`).textContent = pct;
  }
  document.querySelectorAll('.mix-btn').forEach(b => {
    const on = b.dataset.mix === r.mix;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  document.getElementById('mix-note').hidden = r.mix !== 'all';
}
for (const k of ['gravel', 'mud']) {
  document.getElementById(`${k}-slider`).addEventListener('input', e => setRally({ [k]: Number(e.target.value) / 100 }));
}
document.querySelectorAll('.mix-btn').forEach(b => b.addEventListener('click', () => setRally({ mix: b.dataset.mix })));
window.__fsim.setRally = setRally;

/* ── TURNS frequency ────────────────────────────────────────────── */
function applyTurnMode(mode) {
  state.turnMode = mode;
  trackPath.setTurnMode(mode);
  document.querySelectorAll('.turn-btn').forEach(b => {
    const on = b.dataset.turnMode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  updateChips();
}

document.querySelectorAll('.turn-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.turnMode;
    if (mode === state.turnMode) return;
    applyTurnMode(mode);
  });
});

/* ── SOUND (mute + volume, ENVIRONMENT section) ─────────────────── */
const muteBtn      = document.getElementById('mute-btn');
const volumeSlider = document.getElementById('volume-slider');

function syncSoundUI() {
  const { muted, volume } = state.audio;
  muteBtn.textContent = muted ? '🔇' : '🔊';
  muteBtn.classList.toggle('muted', muted);
  muteBtn.setAttribute('aria-pressed', String(muted));
  muteBtn.setAttribute('aria-label', muted ? 'Unmute engine sound' : 'Mute engine sound');
  volumeSlider.value = Math.round(volume * 100);
}

muteBtn.addEventListener('click', () => {
  state.audio.muted = !state.audio.muted;
  engineAudio.setMuted(state.audio.muted);
  engineAudio.resume();          // sound-row interaction is a gesture too
  saveAudioSettings(window.localStorage, state.audio);
  syncSoundUI();
});

volumeSlider.addEventListener('input', () => {
  state.audio.volume = Number(volumeSlider.value) / 100;
  engineAudio.setVolume(state.audio.volume);
  engineAudio.resume();
  saveAudioSettings(window.localStorage, state.audio);
});

// Reflect restored localStorage settings in the DOM on load.
syncSoundUI();

/* ── Environment toggles ────────────────────────────────────────── */
document.querySelectorAll('.env-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const env = btn.dataset.env;
    if (state.activeEnvs.has(env)) {
      state.activeEnvs.delete(env);
      btn.classList.remove('active');
      btn.setAttribute('aria-pressed', 'false');
    } else {
      state.activeEnvs.add(env);
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
    }
    updateChips();
    syncEffects();
    syncRainUI();
  });
});

/* ── Rain intensity (shown while the rain env is on) ────────────── */
const rainSlider = document.getElementById('rain-slider');
function syncRainUI() {
  document.getElementById('rain-intensity-row').hidden = !state.activeEnvs.has('rain');
  rainSlider.value = Math.round(state.rainIntensity * 100);
  document.getElementById('rain-label-val').textContent = Math.round(state.rainIntensity * 100);
}
rainSlider.addEventListener('input', () => {
  state.rainIntensity = Number(rainSlider.value) / 100;
  syncRainUI();
  updateChips();
  syncEffects();
});
window.__fsim.setRainIntensity = (i) => { rainSlider.value = Math.round(i * 100); rainSlider.dispatchEvent(new Event('input')); };

/* ── Camera buttons ─────────────────────────────────────────────── */
document.querySelectorAll('.cam-btn').forEach(btn => {
  btn.addEventListener('click', () => switchCamera(btn.dataset.cam));
});

/* ── Play / Pause ───────────────────────────────────────────────── */
const playBtn = document.getElementById('play-pause-btn');
playBtn.addEventListener('click', () => {
  state.paused = !state.paused;
  if (state.paused) {
    playBtn.innerHTML = '&#9654; PLAY';
    playBtn.classList.remove('playing');
    playBtn.setAttribute('aria-pressed', 'false');
  } else {
    playBtn.innerHTML = '&#9646;&#9646; PAUSE';
    playBtn.classList.add('playing');
    playBtn.setAttribute('aria-pressed', 'true');
  }
});
playBtn.classList.add('playing');
playBtn.setAttribute('aria-pressed', 'true');

/* ── Reset ──────────────────────────────────────────────────────── */
document.getElementById('reset-btn').addEventListener('click', () => {
  setRally({ gravel: 0.4, mud: 0, mix: 'real' });
  setMode('sim');          // Reset returns to sim-mode defaults (plan Phase A)
  setSpeed(0);
  state.paused = false;
  playBtn.innerHTML = '&#9646;&#9646; PAUSE';
  playBtn.classList.add('playing');
  playBtn.setAttribute('aria-pressed', 'true');

  // Reset camera
  switchCamera('orbit');
  applyOrbitTarget();
  camera.position.set(4.5, 2.5, 6);

  // Deactivate all envs
  state.activeEnvs.clear();
  document.querySelectorAll('.env-btn').forEach(b => {
    b.classList.remove('active');
    b.setAttribute('aria-pressed', 'false');
  });
  setTrack('test');
  state.rainIntensity = 0.7;
  syncRainUI();
  // Aero setups back to each car's reference.
  state.aeroSetups = {};
  syncAeroUI();
  setWind({ speedKmh: 0, fromDeg: 270 });
  freshTires(state.tires);
  setWearMode('real');
  selectTire(null);
  state.drive = createDriveState();
  // Back to the default turn schedule — reset means the full selection resets
  applyTurnMode('auto');
  // Zero the turn tally with the rest of the session state.
  state.turnCount = 0;
  state._turnEdge = null;
  document.getElementById('turn-counter').textContent = '0';
  updateChips();
  syncEffects();
});

/* ── INFO mode toggle (P6 educational layer) ────────────────────── */
const infoBtn = document.getElementById('info-btn');
infoBtn?.addEventListener('click', (e) => {
  e.stopPropagation();          // header click collapses the panel — keep it out
  state.infoMode = !state.infoMode;
  infoBtn.classList.toggle('active', state.infoMode);
  infoBtn.setAttribute('aria-pressed', String(state.infoMode));
  if (!state.infoMode) infoCard?.classList.remove('show');
});

/* ── Panel collapse (desktop only) ─────────────────────────────── */
const panel       = document.getElementById('panel');
const panelToggle = document.getElementById('panel-toggle');
const camLabel    = document.getElementById('camera-label');

if (window.innerWidth > 640) {
  const panelHeader = document.getElementById('panel-header');
  panelHeader.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    panelToggle.title = collapsed ? 'Expand' : 'Collapse';
    camLabel.style.right = collapsed ? '32px' : 'calc(var(--panel-w) + 32px)';
  });
}

/* ── Mobile tab bar ─────────────────────────────────────────────── */
if (window.innerWidth <= 640) {
  const panelBody        = document.getElementById('panel-body');
  const mobileMenuToggle = document.getElementById('mobile-menu-toggle');
  const tabBtns          = document.querySelectorAll('.tab-btn');
  const sections         = document.querySelectorAll('#panel-body .ctrl-group');
  let activeSection      = null;

  function openSection(sectionId) {
    sections.forEach(s => s.classList.remove('active'));
    tabBtns.forEach(b => b.classList.remove('active'));
    const target = document.getElementById(sectionId);
    if (target) target.classList.add('active');
    panelBody.classList.add('open');
    mobileMenuToggle.classList.add('open');
    activeSection = sectionId;
    const btn = document.querySelector(`.tab-btn[data-section="${sectionId}"]`);
    if (btn) btn.classList.add('active');
  }

  function closePanel() {
    panelBody.classList.remove('open');
    mobileMenuToggle.classList.remove('open');
    tabBtns.forEach(b => b.classList.remove('active'));
    activeSection = null;
  }

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const sid = btn.dataset.section;
      if (panelBody.classList.contains('open') && activeSection === sid) {
        closePanel();
      } else {
        openSection(sid);
      }
    });
  });

  mobileMenuToggle.addEventListener('click', () => {
    if (panelBody.classList.contains('open')) {
      closePanel();
    } else {
      openSection(activeSection || 'section-car');
    }
  });
}

/* ── Orbit hint ─────────────────────────────────────────────────── */
const hintEl = document.createElement('div');
hintEl.id = 'orbit-hint';
hintEl.textContent = 'DRAG TO ORBIT  ·  SCROLL TO ZOOM';
document.body.appendChild(hintEl);
setTimeout(() => hintEl.classList.add('hidden'), 4000);

/* ── Window resize ─────────────────────────────────────────────── */
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  rainLensPass.uniforms.uAspect.value = window.innerWidth / window.innerHeight;
});

/* ── Keyboard shortcuts ─────────────────────────────────────────── */
window.addEventListener('keydown', e => {
  if (state.mode === 'drive' && !e.ctrlKey && !e.metaKey) {
    const k = e.key.toLowerCase();
    if (PEDAL_KEYS[k]) { e.preventDefault(); heldKeys[PEDAL_KEYS[k]] = true; return; }
    if ((k === 'q' || k === 'e') && !e.repeat) { driveShift(k === 'e' ? 1 : -1); return; }
  }
  switch (e.key) {
    case ' ':
      e.preventDefault();
      document.getElementById('play-pause-btn').click();
      break;
    case '1': switchCamera('orbit');     break;
    case '2': switchCamera('trackside'); break;
    case '3': switchCamera('cockpit');   break;
    case '4': switchCamera('drone');     break;
    case 'ArrowUp':
      e.preventDefault();
      setSpeed(Math.min(350, state.targetSpeed + 20));
      break;
    case 'ArrowDown':
      e.preventDefault();
      setSpeed(Math.max(0, state.targetSpeed - 20));
      break;
    case 'r': case 'R':
      document.getElementById('reset-btn').click();
      break;
    case 'ArrowLeft': case 'a': case 'A':
      if (state.mode === 'arcade') { e.preventDefault(); arcadeKeys.left = true; }
      break;
    case 'ArrowRight': case 'd': case 'D':
      if (state.mode === 'arcade') { e.preventDefault(); arcadeKeys.right = true; }
      break;
  }
});

// Release strafe keys unconditionally — a mode switch mid-hold must not
// leave a phantom key latched.
window.addEventListener('keyup', e => {
  const pedal = PEDAL_KEYS[e.key.toLowerCase()];
  if (pedal) heldKeys[pedal] = false;
  if (e.key === 'ArrowLeft'  || e.key === 'a' || e.key === 'A') arcadeKeys.left  = false;
  if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') arcadeKeys.right = false;
});
