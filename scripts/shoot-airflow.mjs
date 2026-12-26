/* Airflow ribbons from five cameras, on a straight and in a corner, per car.
 * Screenshots only: look at them. Needs the dev server.
 *   PORT=3000 node scripts/shoot-airflow.mjs <label> [outDir] [cars] [kmh]
 *   cars: comma list, default F1,GT */
import { chromium } from 'playwright';
import { mkdirSync } from 'fs';

const PORT  = process.env.PORT || 3000;
const LABEL = process.argv[2] || 'run';
const OUT   = process.argv[3] || 'scripts/_shots';
const CARS  = (process.argv[4] || 'F1,GT').split(',');
const KMH   = +(process.argv[5] || 250);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  headless: !process.env.HEADED,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,800'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(180000);
page.on('pageerror', e => console.log('PAGEERROR', e.message));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__fsim?.state?.carGroup?.parent);
await page.waitForTimeout(3000);

const fps = await page.evaluate(() => new Promise(r => {
  let n = 0; const t0 = performance.now();
  const tick = () => { n++; performance.now() - t0 < 2000 ? requestAnimationFrame(tick) : r(n / 2); };
  requestAnimationFrame(tick);
}));
console.log('fps', fps);
const settle = fps > 20 ? 6000 : 20000;

const CAMS = {
  quarter: [[5.5, 2.4, -6.5], [0, 0.5, 0]],
  rear:    [[0, 1.6, 7.5],    [0, 0.6, -8]],
  side:    [[8, 1.2, 0],      [0, 0.5, 0]],
  front:   [[0, 1.4, -8],     [0, 0.5, 0]],
  top:     [[0.01, 12, 0],    [0, 0, 0]],
};

await page.click('.env-btn[data-env="airflow"]');
for (const car of CARS) {
  await page.click(`.car-btn[data-car="${car}"]`);
  await page.waitForTimeout(settle);
  for (const where of ['straight', 'corner']) {
    await page.evaluate(() => window.__fsim.setTrack('spa'));
    await page.waitForTimeout(2500);
    const info = await page.evaluate(([where, kmh]) => {
      const f = window.__fsim, tp = f.trackPath, c = tp.circuit;
      let s = 1500;
      if (where === 'corner') {
        let best = 0;
        for (let x = 0; x < c.length; x += 10) {
          tp.setCircuit(c, x);
          const w = Math.abs(tp.yawRate(40));
          if (w > best) { best = w; s = x; }
        }
      }
      tp.setCircuit(c, s);
      const sl = document.getElementById('speed-slider'); sl.value = kmh; sl.dispatchEvent(new Event('input'));
      return { s, len: c.length };
    }, [where, KMH]);
    await page.waitForTimeout(settle);
    // Hold the station: the car drives on while we shoot.
    for (const [name, [pos, target]] of Object.entries(CAMS)) {
      const st = await page.evaluate(([p, t, s, where]) => {
        const f = window.__fsim;
        if (where === 'corner') f.trackPath.setCircuit(f.trackPath.circuit, s);
        f.camera.position.set(...p); f.orbit.target.set(...t); f.orbit.update();
        return { kmh: Math.round(f.state.speed), yaw: +f.trackPath.yawRate(f.state.speed / 3.6).toFixed(3) };
      }, [pos, target, info.s, where]);
      await page.waitForTimeout(fps > 20 ? 500 : 2500);
      await page.screenshot({ path: `${OUT}/${LABEL}-${car}-${where}-${name}.png` });
      console.log(car, where, name, JSON.stringify(info), JSON.stringify(st));
    }
  }
}
await browser.close();
