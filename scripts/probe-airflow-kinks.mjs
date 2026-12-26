/* Measures ribbon smoothness in the live page: the sharpest bend between
 * consecutive segments of every airflow ribbon, and how far any vertex goes
 * below the road. Smoke in a wind tunnel does not zigzag.
 *   PORT=3000 node scripts/probe-airflow-kinks.mjs [cars] [kmh] */
import { chromium } from 'playwright';

const PORT = process.env.PORT || 3000;
const CARS = (process.argv[2] || 'F1,GT,STRATOS,EVO').split(',');
const KMH  = +(process.argv[3] || 250);

const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(180000);
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__fsim?.state?.carGroup?.parent);
await page.waitForTimeout(3000);
await page.click('.env-btn[data-env="airflow"]');

for (const car of CARS) {
  await page.click(`.car-btn[data-car="${car}"]`);
  await page.waitForTimeout(6000);
  await page.evaluate(kmh => {
    const sl = document.getElementById('speed-slider'); sl.value = kmh; sl.dispatchEvent(new Event('input'));
  }, KMH);
  await page.waitForTimeout(9000);
  const r = await page.evaluate(() => {
    const a = window.__fsim.airflow;
    const measure = () => {
      let worst = 0, kinks = 0, low = 0, at = null, verts = 0;
      const perGroup = {};
      for (const R of a._ribbonLines) {
        const p = R.positions, n = p.length / 3, seed = a._seeds[R.seedIdx];
        for (let i = 1; i < n - 1; i++) {
          const ax = p[i*3]-p[i*3-3], ay = p[i*3+1]-p[i*3-2], az = p[i*3+2]-p[i*3-1];
          const bx = p[i*3+3]-p[i*3], by = p[i*3+4]-p[i*3+1], bz = p[i*3+5]-p[i*3+2];
          const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
          if (la < 1e-5 || lb < 1e-5) continue;
          const deg = Math.acos(Math.max(-1, Math.min(1, (ax*bx+ay*by+az*bz)/(la*lb)))) * 180 / Math.PI;
          verts++;
          if (deg > 30) { kinks++; perGroup[seed.group] = (perGroup[seed.group] || 0) + 1; }
          if (deg > worst) { worst = deg; at = { group: seed.group, y: +seed.y.toFixed(2), i, x: +p[i*3].toFixed(2), yy: +p[i*3+1].toFixed(2), z: +p[i*3+2].toFixed(2) }; }
        }
        for (let i = 0; i < n; i++) low = Math.min(low, p[i*3+1]);
      }
      return { worstDeg: +worst.toFixed(1), kinksOver30: kinks, verts, perGroup, lowestY: +low.toFixed(3), at };
    };
    const step = () => a.update(0, 0);
    const out = { baseY: a._baseY, groupY: a.group.position.y, all: (step(), measure()) };
    const occ = a._occupancy, vd = a._vortexDefs, pb = a._pathBend;
    a._occupancy = null; step(); out.noOccNudge = measure(); a._occupancy = occ;
    a._vortexDefs = null; step(); out.noVortexDrift = measure(); a._vortexDefs = vd;
    a._occupancy = null; a._vortexDefs = null; a._pathBend = null; step(); out.pathOnly = measure();
    a._occupancy = occ; a._vortexDefs = vd; a._pathBend = pb;
    return out;
  });
  console.log(car, JSON.stringify(r, null, 1));
}
await browser.close();
