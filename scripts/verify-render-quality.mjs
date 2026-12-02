/* Render-quality check on a REAL GPU (headed Chromium, DPR 2).
 * Shoots the car from fixed cameras (full frame + 4x edge crop for AA),
 * measures FPS, and reports the live pixel ratio / MSAA / environment.
 *   PORT=3111 node scripts/verify-render-quality.mjs <label> [outDir]
 *   FSIM_DPR=1           → device pixel ratio of the test page (default 2)
 *   FSIM_TRACK=spa ...   → shoots named Spa corners from three angles instead
 *                          (chase, front three-quarter, high), then FPS at speed.
 * Run once before and once after a change and compare the shots. */
import { chromium } from 'playwright';
import { mkdirSync } from 'fs';

const PORT  = process.env.PORT || 3111;
const LABEL = process.argv[2] || 'run';
const OUT   = process.argv[3] || 'scripts/_shots';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: false, args: ['--window-size=1280,800', '--window-position=0,0'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: Number(process.env.FSIM_DPR || 2) });
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });

await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__fsim?.state?.carGroup?.parent);
await page.waitForTimeout(3000);

const setCam = (pos, target) => page.evaluate(([p, t]) => {
  const { camera, orbit } = window.__fsim;
  camera.position.set(...p); orbit.target.set(...t); orbit.update();
}, [pos, target]);
const fps = (ms = 3000) => page.evaluate(ms => new Promise(r => {
  let n = 0; const t0 = performance.now();
  (function f() { n++; const e = performance.now() - t0; e < ms ? requestAnimationFrame(f) : r(+(n * 1000 / e).toFixed(1)); })();
}), ms);
const info = () => page.evaluate(() => {
  const F = window.__fsim, r = F.renderer, scene = F.state.carGroup.parent;
  return {
    pixelRatio: r.getPixelRatio(),
    msaaSamples: F.composer ? F.composer.renderTarget1.samples : 'n/a (no hook)',
    envTexture: scene.environment?.name || scene.environment?.uuid?.slice(0, 8),
    envIntensity: scene.environmentIntensity,
    calls: r.info.render.calls, tris: r.info.render.triangles,
  };
});
const shoot = async name => {
  await page.screenshot({ path: `${OUT}/${LABEL}-${name}.png` });
  // 4x-zoom crop around the nose / front wing — where edge aliasing shows.
  await page.screenshot({ path: `${OUT}/${LABEL}-${name}-crop.png`, clip: { x: 480, y: 300, width: 320, height: 180 } });
};

const report = { label: LABEL };
const TRACK = process.env.FSIM_TRACK;
if (TRACK) {
  // Circuit run. Stations are lap distances inside named sections of spa-data.js.
  const STATIONS = { LaSource: 400, EauRouge: 1060, Raidillon: 1200, Kemmel: 1900, Bruxelles: 3080, Pouhon: 3950, Blanchimont: 6000, BusStop: 6790 };
  await page.evaluate(t => window.__fsim.setTrack(t), TRACK);
  await page.waitForTimeout(3000);
  report.track = await page.evaluate(() => window.__fsim.trackPath.circuit?.name);
  for (const [name, lapS] of Object.entries(STATIONS)) {
    await page.evaluate(s => {
      const f = window.__fsim;
      f.trackPath.setCircuit(f.trackPath.circuit, s);
      const sl = document.getElementById('speed-slider'); sl.value = 5; sl.dispatchEvent(new Event('input'));
    }, lapS);
    await page.waitForTimeout(2500);
    report[name] = await page.evaluate(() => window.__fsim.trackPath.circuit.cornerAt(window.__fsim.trackPath.lapS));
    await setCam([0, 1.6, 7.5], [0, 0.6, -8]);    await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${LABEL}-spa-${name}-chase.png` });
    await setCam([3.6, 1.3, -4.2], [0, 0.35, 0]); await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${LABEL}-spa-${name}-front34.png` });
    await setCam([7, 9, 11], [0, 0.3, -2]);       await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${LABEL}-spa-${name}-high.png` });
  }
  // Driving the lap at speed, chase camera: frame rate and settled resolution.
  await setCam([0, 1.6, 7.5], [0, 0.6, -8]);
  await page.evaluate(() => { const sl = document.getElementById('speed-slider'); sl.value = 300; sl.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(15000);
  report.spa_driving_fps   = await fps(4000);
  report.spa_driving_ratio = await page.evaluate(() => window.__fsim.renderer.getPixelRatio());
  await page.click('.env-btn[data-env="airflow"]');
  await page.waitForTimeout(8000);
  report.spa_airflow_fps   = await fps(4000);
  report.spa_airflow_ratio = await page.evaluate(() => window.__fsim.renderer.getPixelRatio());
  await page.screenshot({ path: `${OUT}/${LABEL}-spa-driving-airflow.png` });
  report.info = await info();
  report.errors = errors;
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  process.exit(0);
}
for (const car of ['F1', 'GT']) {
  await page.click(`.car-btn[data-car="${car}"]`);
  await setCam([3.6, 1.3, -4.2], [0, 0.35, 0]);        // front three-quarter
  await page.waitForTimeout(14000);                    // car load + adaptive resolution settle (5 s per step up)
  await shoot(`${car}-front34`);
  await setCam([4.8, 0.7, 0.4], [0, 0.4, 0]);          // low side — paint reflections
  await page.waitForTimeout(800);
  await shoot(`${car}-side`);
  report[`${car}_idle_fps`] = await fps();
  report[`${car}_idle_ratio`] = await page.evaluate(() => window.__fsim.renderer.getPixelRatio());
}
// Loaded case: everything on, at speed.
for (const env of ['airflow', 'rain', 'cfd']) await page.click(`.env-btn[data-env="${env}"]`);
await page.evaluate(() => { const s = window.__fsim.state; s.speed = 250; s.targetSpeed = 250; });
await page.waitForTimeout(6000);                       // lets adaptive resolution settle
report.GT_loaded_fps = await fps(4000);
await shoot('GT-loaded');
report.info = await info();
report.errors = errors;
console.log(JSON.stringify(report, null, 2));
await browser.close();
