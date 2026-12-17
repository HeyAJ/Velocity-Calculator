/**
 * End-to-end browser test. Run with `npm run e2e` (needs Playwright + Chromium).
 *
 * 1. Demo mode: a virtual phone camera renders the target through a virtual lens.
 *    The test clicks through the real UI (reference -> insert glasses -> measure)
 *    for several prescriptions, for both the Pattern and the Focus-sweep method,
 *    and checks the prescription the app displays.
 * 2. Real-camera path: Chromium's fake camera device. It checks that the camera
 *    starts and that the focus method degrades gracefully when the browser has
 *    no manual-focus control.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.env.E2E_OUT || path.join(ROOT, 'tests', 'e2e', 'out');
fs.mkdirSync(OUT, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.md': 'text/plain', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const file = path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const axisDiff = (a, b) => { const d = Math.abs(((a - b) % 180 + 180) % 180); return Math.min(d, 180 - d); };
let failures = 0;
function check(name, got, exp, tolD, tolAx) {
  const ok = Math.abs(got.sph - exp.sph) <= tolD && Math.abs(got.cyl - exp.cyl) <= tolD &&
    (Math.abs(exp.cyl) < 0.5 || axisDiff(got.axis, exp.axis) <= tolAx);
  const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: true ${f(exp.sph)} ${f(exp.cyl)} x${exp.axis}  ->  measured ${f(got.sph)} ${f(got.cyl)} x${got.axis.toFixed(1)}`);
  if (!ok) failures++;
}

async function setDemoLens(page, rx) {
  for (const [id, v] of [['#dSph', rx.sph], ['#dCyl', rx.cyl], ['#dAx', rx.axis]]) {
    await page.fill(id, String(v));
    await page.dispatchEvent(id, 'change');
  }
}
async function setGlasses(page, wantIn) {
  const label = (await page.textContent('#btnDemoGlasses')).trim();
  const isIn = label.startsWith('Remove');
  if (isIn !== wantIn) await page.click('#btnDemoGlasses');
}
const phase = (page) => page.evaluate(() => window.__lpf.state.pattern.phase);

const browser = await chromium.launch();
try {
  /* ---------------- Demo: pattern method ---------------- */
  const page = await browser.newPage({ viewport: { width: 420, height: 1000 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/index.html?demo=1`);
  await page.waitForFunction(() => window.__lpf?.state.cam?.kind === 'sim');
  const patternCases = [
    { sph: -2.25, cyl: -0.75, axis: 80 },
    { sph: 1.5, cyl: -1.25, axis: 25 },
    { sph: -5.0, cyl: 0, axis: 180 },
    { sph: 3.0, cyl: -0.5, axis: 150 },
  ];
  for (const rx of patternCases) {
    await setGlasses(page, false);
    await setDemoLens(page, rx);
    await page.waitForTimeout(400);
    await page.click('#btnRef');
    await page.waitForFunction(() => window.__lpf.state.pattern.phase === 'live', null, { timeout: 30000 });
    await setGlasses(page, true);
    await page.waitForTimeout(1500);
    await page.click('#btnMeasure');
    await page.waitForFunction(() => window.__lpf.state.pattern.phase === 'done', null, { timeout: 60000 });
    const got = await page.evaluate(() => window.__lpf.state.pattern.result.rx);
    const shown = await page.evaluate(() => ['pSph', 'pCyl', 'pAx'].map((id) => document.getElementById(id).textContent).join(' '));
    check(`pattern (shown "${shown}")`, got, rx, 0.1, 3);
  }
  await page.click('[data-eye="R"]');
  await page.click('#btnSaveP');
  await page.screenshot({ path: path.join(OUT, 'pattern-result.png'), fullPage: false });

  /* ---------------- Demo: focus-sweep method ---------------- */
  await page.click('[data-tab="focus"]');
  const focusRx = { sph: -3.5, cyl: -1.25, axis: 60 };
  await setGlasses(page, false);
  await setDemoLens(page, focusRx);
  await page.waitForTimeout(500);
  await page.click('#btnBase');
  await page.waitForFunction(() => window.__lpf.state.focus.calib && !window.__lpf.state.focus.sweeping, null, { timeout: 240000 });
  await setGlasses(page, true);
  await page.waitForTimeout(500);
  await page.click('#btnLens');
  await page.waitForFunction(() => window.__lpf.state.focus.result && !window.__lpf.state.focus.sweeping, null, { timeout: 240000 });
  const fres = await page.evaluate(() => window.__lpf.state.focus.result);
  if (!fres.ok) { console.log('FAIL  focus sweep:', fres.reason); failures++; } else check('focus sweep', fres.rx, focusRx, 0.2, 6);
  await page.click('[data-eye="L"]');
  await page.click('#btnSaveF');
  await page.screenshot({ path: path.join(OUT, 'focus-result.png') });

  /* Focus sweep on a camera whose focus scale is 12 % off (an "uncalibrated" Android
     camera). One baseline cannot see that; baselines at two distances measure it. */
  await page.evaluate(() => { const c = window.__lpf.state.cam; c.scaleD = 1.12; c.render(); });
  const scaleRx = { sph: -5.0, cyl: -0.75, axis: 120 };
  await setGlasses(page, false);
  await setDemoLens(page, scaleRx);
  await page.click('#btnResetCal');
  for (const d of ['33', '100']) {
    await page.fill('#fD', d);                 // fires 'input', which also moves the virtual target
    await page.waitForTimeout(300);
    const n0 = await page.evaluate(() => window.__lpf.state.focus.baselines.length);
    await page.click('#btnBase');
    await page.waitForFunction((n) => window.__lpf.state.focus.baselines.length === n + 1 && !window.__lpf.state.focus.sweeping, n0, { timeout: 240000 });
  }
  const cal = await page.evaluate(() => window.__lpf.state.focus.calib);
  const calOk = cal.scaleMeasured && Math.abs(cal.scale - 1.12) < 0.04;
  console.log(`${calOk ? 'PASS' : 'FAIL'}  two-distance calibration: scale ${cal.scale.toFixed(3)} (true 1.120) · "${await page.textContent('#fCal')}"`);
  if (!calOk) failures++;
  await page.fill('#fD', '50');
  await setGlasses(page, true);
  await page.waitForTimeout(500);
  await page.click('#btnLens');
  await page.waitForFunction(() => window.__lpf.state.focus.result && !window.__lpf.state.focus.sweeping, null, { timeout: 240000 });
  const sres = await page.evaluate(() => window.__lpf.state.focus.result);
  if (!sres.ok) { console.log('FAIL  focus sweep (scale 1.12):', sres.reason); failures++; } else check('focus sweep, focus scale ×1.12', sres.rx, scaleRx, 0.2, 6);
  await page.screenshot({ path: path.join(OUT, 'focus-calibrated.png') });
  await page.click('[data-tab="results"]');
  await page.screenshot({ path: path.join(OUT, 'results.png') });
  if (errors.length) { console.log('FAIL  page errors:', errors); failures++; }
  await page.close();

  /* ---------------- Real camera path (Chromium fake device) ---------------- */
  const b2 = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const p2 = await b2.newPage({ viewport: { width: 420, height: 900 } });
  const err2 = [];
  p2.on('pageerror', (e) => err2.push(e.message));
  await p2.goto(`${BASE}/index.html`);
  await p2.click('#btnStartCam');
  await p2.waitForFunction(() => window.__lpf.state.cam?.kind === 'real', null, { timeout: 15000 });
  await p2.click('[data-tab="focus"]');
  const support = await p2.textContent('#fSupport');
  // Chromium's fake device advertises a placeholder 10–100 m focus range, which the
  // app must reject rather than try to sweep.
  const graceful = /does not expose manual focus|too small for a focus sweep/.test(support) && await p2.isDisabled('#btnBase');
  console.log(`${graceful ? 'PASS' : 'FAIL'}  real-camera path: "${support.slice(0, 90)}…"`);
  if (!graceful || err2.length) failures++;
  await b2.close();
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL E2E CHECKS PASSED');
process.exit(failures ? 1 : 0);
