/* Airflow fog from four cameras at speed on Spa (real GPU, headed Chromium).
 * The fog once hid the car when seen from behind: additive halos stack along
 * the flow axis. Shots: rear, side, front, top. Reports how much of the centre
 * of each frame is blown out to near-white.
 *   PORT=3000 node scripts/verify-airflow-view.mjs <label> [outDir] */
import { chromium } from 'playwright';
import { mkdirSync } from 'fs';

const PORT  = process.env.PORT || 3000;
const LABEL = process.argv[2] || 'run';
const OUT   = process.argv[3] || 'scripts/_shots';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: false, args: ['--window-size=1280,800', '--window-position=0,0'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(120000);
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__fsim?.state?.carGroup?.parent);
await page.waitForTimeout(3000);

await page.evaluate(() => window.__fsim.setTrack('spa'));
await page.waitForTimeout(3000);
await page.evaluate(() => {
  const f = window.__fsim;
  f.trackPath.setCircuit(f.trackPath.circuit, 1500);          // start of the Kemmel straight
  const sl = document.getElementById('speed-slider'); sl.value = 300; sl.dispatchEvent(new Event('input'));
});
await page.click('.env-btn[data-env="airflow"]');
await page.waitForTimeout(9000);

const CAMS = {
  rear:  [[0, 1.6, 7.5],  [0, 0.6, -8]],
  side:  [[8, 1.2, 0],    [0, 0.5, 0]],
  front: [[0, 1.4, -8],   [0, 0.5, 0]],
  top:   [[0.01, 12, 0],  [0, 0, 0]],
};
const report = { label: LABEL };
for (const [name, [pos, target]] of Object.entries(CAMS)) {
  await page.evaluate(([p, t]) => {
    const { camera, orbit } = window.__fsim;
    camera.position.set(...p); orbit.target.set(...t); orbit.update();
  }, [pos, target]);
  await page.waitForTimeout(700);
  const file = `${OUT}/${LABEL}-airflow-${name}.png`;
  const png = await page.screenshot({ path: file, clip: { x: 340, y: 180, width: 600, height: 360 } });
  await page.screenshot({ path: `${OUT}/${LABEL}-airflow-${name}-full.png` });
  // Share of near-white pixels in the centre crop.
  report[name] = await page.evaluate(async b64 => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let white = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) white++;
    return { whitePct: +(white * 400 / d.length).toFixed(1), kmh: Math.round(window.__fsim.state.speed) };
  }, png.toString('base64'));
}
console.log(JSON.stringify(report, null, 2));
await browser.close();
