/* Transition audit — drives every car / env / camera / mode transition on a
 * headless build and records what the scene does in between. Read-only:
 * produces a JSON report in scripts/_shots/transition-audit.json plus a
 * console summary. Run against a private server: `npx vite --port 3111`.
 *
 * Headless SwiftShader is ~3 fps, so wall-clock numbers are inflated; frame
 * COUNTS and CPU stalls (voxelization, recolors) are meaningful.
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'fs';

const PORT = process.env.PORT || 3111;
const SHOT_DIR = new URL('./_shots/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(SHOT_DIR, { recursive: true });

const report = { pageErrors: [], consoleErrors: [], carSwitch: [], rapid: null, camera: [], resetArcade: null, arcadeSwitch: null, pausedSwitch: null, envToggle: [], leak: null };

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-vsync'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(180000);
page.on('pageerror', e => report.pageErrors.push(e.message));
page.on('console', m => { if (m.type() === 'error') report.consoleErrors.push(m.text().slice(0, 300)); });

await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await page.waitForSelector('canvas');
await page.waitForFunction(() => window.__fsim?.state?.carGroup?.parent);
await page.waitForTimeout(3000);
await page.mouse.click(400, 400);

/* Install a per-frame sampler + call counters. */
await page.evaluate(() => {
  const F = window.__fsim;
  F.scene = F.state.carGroup.parent;
  F.cnt = { airSetCarType: 0, cfdSetCarType: 0 };
  for (const [obj, key] of [[F.airflow, 'airSetCarType'], [F.cfd, 'cfdSetCarType']]) {
    const o = obj.setCarType.bind(obj);
    obj.setCarType = (...a) => { F.cnt[key]++; return o(...a); };
  }
  F.frames = [];
  F.sampling = false;
  let last = performance.now();
  const carsInScene = () => F.scene.children.filter(c => c.userData && 'measure' in c.userData).length;
  const tick = () => {
    const now = performance.now();
    if (F.sampling) {
      const s = F.state, cam = F.camera;
      const grp = s.carGroup;
      const dist = cam.position.distanceTo(F.orbit.target);
      F.frames.push({
        t: now, dt: now - last,
        hasCar: !!(grp && grp.parent === F.scene),
        carsInScene: carsInScene(),
        air: F.airflow.group?.visible ?? null,
        cfd: F.cfd.group?.visible ?? null,
        rain: F.rain.group?.visible ?? null,
        cam: [cam.position.x, cam.position.y, cam.position.z],
        orbitDist: dist,
        phase: F.game.phase,
        speed: s.speed,
      });
    }
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

const start = () => page.evaluate(() => { window.__fsim.frames = []; window.__fsim.sampling = true; });
const stop  = () => page.evaluate(() => { window.__fsim.sampling = false; return window.__fsim.frames; });
const info  = () => page.evaluate(() => {
  const F = window.__fsim, m = F.renderer.info.memory;
  return { geometries: m.geometries, textures: m.textures, sceneChildren: F.scene.children.length,
           carsInScene: F.scene.children.filter(c => c.userData && 'measure' in c.userData).length,
           carType: F.state.carType, badge: document.getElementById('car-badge-type').textContent };
});
const waitFrames = n => page.evaluate(n => new Promise(r => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

async function switchCar(type) {
  const prevId = await page.evaluate(() => window.__fsim.state.carGroup?.uuid);
  const before = await info();
  const cnt0 = await page.evaluate(() => ({ ...window.__fsim.cnt }));
  await start();
  const t0 = Date.now();
  await page.click(`.car-btn[data-car="${type}"]`);
  await page.waitForFunction(id => { const g = window.__fsim.state.carGroup; return g && g.uuid !== id && g.parent === window.__fsim.scene; }, prevId);
  const landed = Date.now() - t0;
  await waitFrames(6);   // occupancy rAF + retrace
  const frames = await stop();
  const cnt1 = await page.evaluate(() => ({ ...window.__fsim.cnt }));
  const after = await info();
  const gap = frames.filter(f => !f.hasCar);
  const effectsShownWithoutCar = gap.some(f => f.air || f.cfd || f.rain);
  const maxDt = Math.max(...frames.map(f => f.dt));
  const maxDtAfterLand = Math.max(0, ...frames.filter(f => f.hasCar).map(f => f.dt));
  return { to: type, landedMs: landed, gapFrames: gap.length, gapMs: gap.length ? gap[gap.length - 1].t - gap[0].t + gap[0].dt : 0,
           effectsShownWithoutCar, maxFrameMs: Math.round(maxDt), maxFrameMsAfterLand: Math.round(maxDtAfterLand),
           airSetCarTypeCalls: cnt1.airSetCarType - cnt0.airSetCarType, cfdSetCarTypeCalls: cnt1.cfdSetCarType - cnt0.cfdSetCarType,
           before, after };
}

/* ── 1. Car switches with all three envs ON at 250 km/h ─────────── */
for (const env of ['airflow', 'rain', 'cfd']) await page.click(`.env-btn[data-env="${env}"]`);
await page.click('#speed-presets .preset-btn[data-speed="250"]').catch(() => {});
await page.evaluate(() => { const s = window.__fsim.state; s.speed = 250; s.targetSpeed = 250; });
await waitFrames(3);
for (const t of ['GT', 'F2', 'F3', 'F1', 'GT', 'F1']) report.carSwitch.push(await switchCar(t));

/* ── 2. Leak: 4 more F1<->GT cycles, geometry count trend ────────── */
const leakStart = await info();
for (const t of ['GT', 'F1', 'GT', 'F1']) await switchCar(t);
report.leak = { start: leakStart, end: await info() };

/* ── 3. Rapid double click GT then F2 ──────────────────────────── */
{
  await start();
  await page.click('.car-btn[data-car="GT"]');
  await page.waitForTimeout(60);
  await page.click('.car-btn[data-car="F2"]');
  await page.waitForFunction(() => window.__fsim.state.carType === 'F2' && window.__fsim.state.carGroup?.parent && document.getElementById('car-badge-type').textContent === 'F2');
  await page.waitForTimeout(8000);   // let any stale GT load finish
  await stop();
  report.rapid = await info();
}

/* ── 4. Camera transitions (12 ordered pairs), sampled 25 frames ── */
for (const env of ['airflow', 'rain', 'cfd']) await page.click(`.env-btn[data-env="${env}"]`);   // envs off
const CAMS = ['orbit', 'trackside', 'cockpit', 'drone'];
for (const from of CAMS) for (const to of CAMS) {
  if (from === to) continue;
  await page.click(`.cam-btn[data-cam="${from}"]`);
  await waitFrames(40);   // settle in `from`
  await start();
  await page.click(`.cam-btn[data-cam="${to}"]`);
  await waitFrames(25);
  const frames = await stop();
  const insideCar = await page.evaluate(frames => {
    const F = window.__fsim; const grp = F.state.carGroup;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    grp.traverse(o => { if (o.isMesh && o.geometry) { o.geometry.computeBoundingBox?.(); const bb = o.geometry.boundingBox; if (!bb) return;
      const c = [[bb.min.x, bb.min.y, bb.min.z], [bb.max.x, bb.max.y, bb.max.z]];
      for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) {
        const p = { x: c[i][0], y: c[j][1], z: c[k][2] }; const v = o.localToWorld(Object.assign(new F.camera.position.constructor(), p));
        min[0] = Math.min(min[0], v.x); min[1] = Math.min(min[1], v.y); min[2] = Math.min(min[2], v.z);
        max[0] = Math.max(max[0], v.x); max[1] = Math.max(max[1], v.y); max[2] = Math.max(max[2], v.z); } } });
    return frames.filter(f => f.cam[0] > min[0] && f.cam[0] < max[0] && f.cam[1] > min[1] && f.cam[1] < max[1] && f.cam[2] > min[2] && f.cam[2] < max[2]).length;
  }, frames);
  const first = frames[0], lastF = frames[frames.length - 1];
  const jump = first ? Math.hypot(...first.cam.map((v, i) => v - (frames[1]?.cam[i] ?? v))) : 0;
  report.camera.push({ from, to, framesInsideCarBody: insideCar, orbitDistFirst: +first.orbitDist.toFixed(2), orbitDistLast: +lastF.orbitDist.toFixed(2),
                       maxStep: +Math.max(...frames.slice(1).map((f, i) => Math.hypot(...f.cam.map((v, k) => v - frames[i].cam[k])))).toFixed(2) });
}
await page.click('.cam-btn[data-cam="orbit"]');

/* ── 5. Reset while in arcade with a strafe offset ─────────────── */
{
  await page.click('.mode-btn[data-mode="arcade"]');
  await page.click('.cam-btn[data-cam="trackside"]');
  await page.evaluate(() => { const F = window.__fsim; for (let i = 0; i < 80; i++) F.game.tick(0.05); F.game.lateral.playerX = 4; F.game.lateral.vx = 0; });
  await waitFrames(30);
  const beforeReset = await page.evaluate(() => ({ phase: window.__fsim.game.phase, juice: window.__fsim.state.camJuice, applied: window.__fsim.state._camJuiceApplied }));
  await page.click('#reset-btn');
  const afterClick = await page.evaluate(() => [...window.__fsim.camera.position.toArray()]);
  await waitFrames(1);
  const afterFrame = await page.evaluate(() => [...window.__fsim.camera.position.toArray()]);
  report.resetArcade = { beforeReset, camAfterClick: afterClick.map(v => +v.toFixed(3)), camAfterFrame: afterFrame.map(v => +v.toFixed(3)), fog: await page.evaluate(() => !!window.__fsim.scene.fog) };
}

/* ── 6. Car switch while an arcade run is in progress ───────────── */
{
  await page.click('.mode-btn[data-mode="arcade"]');
  await page.evaluate(() => { const F = window.__fsim; for (let i = 0; i < 80; i++) F.game.tick(0.05); });
  await page.evaluate(() => { const s = window.__fsim.state; s.speed = 250; s.targetSpeed = 250; });
  await waitFrames(2);
  const r = await switchCar('GT');
  const phases = await page.evaluate(() => window.__fsim.frames.map(f => f.phase + (f.hasCar ? '' : '(noCar)')));
  report.arcadeSwitch = { ...r, before: undefined, after: undefined, phaseDuringGap: [...new Set(phases.filter(p => p.endsWith('(noCar)')))] };
  await page.click('.mode-btn[data-mode="sim"]');
}

/* ── 7. Car switch while paused ─────────────────────────────────── */
{
  await page.click('#play-pause-btn');
  const r = await switchCar('F1');
  const pose = await page.evaluate(() => { const g = window.__fsim.state.carGroup; return { y: +g.position.y.toFixed(3), baseY: g.userData.baseY, rotZ: g.rotation.z, scaleY: g.scale.y }; });
  report.pausedSwitch = { ...r, before: undefined, after: undefined, pose };
  await page.click('#play-pause-btn');
}

/* ── 8. Env toggle on: first-frame cost with a GLB car (CFD paint) ─ */
await switchCar('GT');
for (const env of ['cfd', 'airflow', 'rain']) {
  await start();
  await page.click(`.env-btn[data-env="${env}"]`);
  await waitFrames(4);
  const frames = await stop();
  report.envToggle.push({ env, on: true, maxFrameMs: Math.round(Math.max(...frames.map(f => f.dt))) });
  await page.click(`.env-btn[data-env="${env}"]`);
  await waitFrames(2);
}

writeFileSync(SHOT_DIR + 'transition-audit.json', JSON.stringify(report, null, 2));
await browser.close();

/* ── Summary ─────────────────────────────────────────────────────── */
const line = (...a) => console.log(...a);
line('\n=== CAR SWITCH (envs on, 250 km/h) ===');
line('to    landMs  gapFrames  gapMs  fxNoCar  maxFrameMs(land)  airRebuilds cfdRebuilds  geoms(before→after) cars');
for (const c of report.carSwitch) line(`${c.to.padEnd(4)} ${String(c.landedMs).padStart(6)} ${String(c.gapFrames).padStart(9)} ${String(Math.round(c.gapMs)).padStart(6)}  ${String(c.effectsShownWithoutCar).padEnd(7)} ${String(c.maxFrameMsAfterLand).padStart(10)}       ${c.airSetCarTypeCalls}           ${c.cfdSetCarTypeCalls}        ${c.before.geometries}→${c.after.geometries}   ${c.after.carsInScene}`);
line('\n=== LEAK (4 extra F1<->GT cycles) ===', report.leak.start.geometries, '→', report.leak.end.geometries, 'geometries; textures', report.leak.start.textures, '→', report.leak.end.textures, '; scene children', report.leak.start.sceneChildren, '→', report.leak.end.sceneChildren);
line('\n=== RAPID GT→F2 ===', JSON.stringify(report.rapid));
line('\n=== CAMERA ===');
for (const c of report.camera) line(`${c.from.padEnd(9)} → ${c.to.padEnd(9)} insideCarFrames=${String(c.framesInsideCarBody).padStart(2)}  orbitDist ${c.orbitDistFirst}→${c.orbitDistLast}  maxStep ${c.maxStep}`);
line('\n=== RESET FROM ARCADE ===', JSON.stringify(report.resetArcade));
line('\n=== ARCADE + CAR SWITCH ===', JSON.stringify(report.arcadeSwitch));
line('\n=== PAUSED + CAR SWITCH ===', JSON.stringify(report.pausedSwitch));
line('\n=== ENV TOGGLE ON (GT) ===', JSON.stringify(report.envToggle));
line('\n=== ERRORS === page:', report.pageErrors.length, 'console:', report.consoleErrors.length);
for (const e of [...report.pageErrors, ...report.consoleErrors].slice(0, 10)) line('  ', e);
