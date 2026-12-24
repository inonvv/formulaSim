/* GPU (headed) subset of audit-transitions.mjs — real frame timings for car
 * switches, env toggles, camera lerps and the arcade reset. PORT=3111. */
import { chromium } from 'playwright';
const PORT = process.env.PORT || 3111;
const browser = await chromium.launch({ headless: false, args: ['--window-size=1280,800', '--window-position=0,0'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__fsim?.state?.carGroup?.parent);
await page.waitForTimeout(2500);
await page.mouse.click(400, 400);
await page.evaluate(() => {
  const F = window.__fsim; F.scene = F.state.carGroup.parent; F.frames = []; F.sampling = false; let last = performance.now();
  F.cnt = 0; const o = F.airflow.setCarType.bind(F.airflow); F.airflow.setCarType = (...a) => { F.cnt++; return o(...a); };
  (function tick(){ const now = performance.now(); if (F.sampling) { const c = F.camera.position; F.frames.push({ dt: now-last, hasCar: !!(F.state.carGroup && F.state.carGroup.parent===F.scene), air: F.airflow.group.visible, cam: [c.x,c.y,c.z], orbitDist: c.distanceTo(F.orbit.target) }); } last = now; requestAnimationFrame(tick); })();
});
const fps = await page.evaluate(() => new Promise(r => { let n = 0; const t0 = performance.now(); (function f(){ n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else r(n); })(); }));
const start = () => page.evaluate(() => { window.__fsim.frames = []; window.__fsim.sampling = true; });
const stop  = () => page.evaluate(() => { window.__fsim.sampling = false; return window.__fsim.frames; });
const waitFrames = n => page.evaluate(n => new Promise(r => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const mem = () => page.evaluate(() => ({ g: window.__fsim.renderer.info.memory.geometries, t: window.__fsim.renderer.info.memory.textures }));
async function sw(type) {
  const prev = await page.evaluate(() => window.__fsim.state.carGroup.uuid);
  const m0 = await mem(); const c0 = await page.evaluate(() => window.__fsim.cnt);
  await start(); const t0 = Date.now();
  await page.click(`.car-btn[data-car="${type}"]`);
  await page.waitForFunction(id => { const g = window.__fsim.state.carGroup; return g && g.uuid !== id && g.parent === window.__fsim.scene; }, prev);
  const land = Date.now() - t0;
  await waitFrames(10);
  const fr = await stop(); const m1 = await mem(); const c1 = await page.evaluate(() => window.__fsim.cnt);
  const gap = fr.filter(f => !f.hasCar);
  const longest = fr.map(f => Math.round(f.dt)).sort((a, b) => b - a).slice(0, 3);
  return { to: type, landMs: land, gapFrames: gap.length, gapMs: Math.round(gap.reduce((s, f) => s + f.dt, 0)), fxNoCar: gap.some(f => f.air), longestFramesMs: longest, airRebuilds: c1 - c0, geoms: `${m0.g}->${m1.g}`, tex: `${m0.t}->${m1.t}` };
}
for (const env of ['airflow', 'rain', 'cfd']) await page.click(`.env-btn[data-env="${env}"]`);
await page.evaluate(() => { const s = window.__fsim.state; s.speed = 250; s.targetSpeed = 250; });
await waitFrames(5);
console.log('fps', fps);
console.log('=== CAR SWITCH (GPU, envs on, 250 km/h) ===');
for (const t of ['GT', 'F2', 'F3', 'F1', 'GT', 'F1', 'GT', 'F1']) console.log(JSON.stringify(await sw(t)));
for (const env of ['airflow', 'rain', 'cfd']) await page.click(`.env-btn[data-env="${env}"]`);
await sw('GT');
console.log('=== ENV TOGGLE ON (GT) ===');
for (const env of ['cfd', 'airflow', 'rain']) {
  await start(); await page.click(`.env-btn[data-env="${env}"]`); await waitFrames(6); const fr = await stop();
  console.log(env, 'longest frames ms', fr.map(f => Math.round(f.dt)).sort((a, b) => b - a).slice(0, 3));
  await page.click(`.env-btn[data-env="${env}"]`); await waitFrames(3);
}
await sw('F1');
console.log('=== CAMERA (GPU) ===');
const CAMS = ['orbit', 'trackside', 'cockpit', 'drone'];
for (const [from, to] of [['cockpit','trackside'], ['cockpit','drone'], ['cockpit','orbit'], ['orbit','trackside'], ['orbit','drone'], ['drone','trackside']]) {
  await page.click(`.cam-btn[data-cam="${from}"]`); await waitFrames(120);
  await start(); await page.click(`.cam-btn[data-cam="${to}"]`); await waitFrames(150); const fr = await stop();
  const inside = await page.evaluate(fr => { const F = window.__fsim; const T = F.camera.position.constructor; const box = { min: [Infinity,Infinity,Infinity], max: [-Infinity,-Infinity,-Infinity] };
    F.state.carGroup.traverse(o => { if (!o.isMesh || !o.geometry) return; o.geometry.computeBoundingBox?.(); const bb = o.geometry.boundingBox; if (!bb) return;
      for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) { const v = o.localToWorld(new T(x, y, z)); box.min = box.min.map((m, i) => Math.min(m, v.getComponent(i))); box.max = box.max.map((m, i) => Math.max(m, v.getComponent(i))); } });
    return fr.filter(f => f.cam.every((c, i) => c > box.min[i] && c < box.max[i])).length; }, fr);
  const steps = fr.slice(1).map((f, i) => Math.hypot(...f.cam.map((v, k) => v - fr[i].cam[k])));
  const settleIdx = steps.findIndex((s, i) => steps.slice(i, i + 10).every(x => x < 0.01));
  console.log(`${from} -> ${to}: framesInsideCar=${inside} maxStep=${Math.max(...steps).toFixed(2)} settleFrames=${settleIdx} (${(settleIdx / fps).toFixed(1)} s @ ${fps} fps)`);
}
await page.click('.cam-btn[data-cam="orbit"]');
console.log('=== RESET FROM ARCADE (GPU) ===');
await page.click('.mode-btn[data-mode="arcade"]'); await page.click('.cam-btn[data-cam="trackside"]');
await page.evaluate(() => { const F = window.__fsim; for (let i = 0; i < 80; i++) F.game.tick(0.05); F.game.lateral.playerX = 4; F.game.lateral.vx = 0; });
await waitFrames(90);
await page.click('#reset-btn');
const c0 = await page.evaluate(() => window.__fsim.camera.position.toArray().map(v => +v.toFixed(3)));
await waitFrames(1);
const c1 = await page.evaluate(() => window.__fsim.camera.position.toArray().map(v => +v.toFixed(3)));
console.log('cam after click', c0, 'next frame', c1);
console.log('=== ERRORS ===', errors.length, errors.slice(0, 5));
await browser.close();
