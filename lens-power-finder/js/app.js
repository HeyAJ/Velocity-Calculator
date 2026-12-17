/**
 * app.js: UI and measurement workflow for Lens Power Finder.
 */
import * as O from './optics.js';
import { detectDots, findGrid, fitGridToGrid, averageGrids } from './grid.js';
import { orientationEnergy, planCoarse, planFine, analyzeSweep, computeFocusRx, focusCalibration } from './focus.js';
import { RealCamera, SimCamera, FrameGrabber, waitFrames, patternRoi, focusRoi } from './camera.js';

const $ = (id) => document.getElementById(id);
const video = $('video'), overlay = $('overlay'), hud = $('hud');
const grabber = new FrameGrabber();

const REF_FRAMES = 10, LOCK_FRAMES = 20, LIVE_FRAMES = 8, PROCESS_MS = 110;
const STORE_KEY = 'lens-power-finder.results.v1';

const state = {
  cam: null,
  tab: 'pattern',
  eye: 'R',
  pUTouched: false,
  pattern: { phase: 'idle', refFrames: [], ref: null, refSize: '', live: [], lock: [], result: null, grid: null, blobs: [], lastProc: 0, busy: false, fit: null },
  focus: { sweeping: false, baselines: [], calib: null, lens: null, result: null, lastSweep: null, lastAnalysis: null, energy: null, lastProc: 0 },
  results: loadResults(),
  demoGlasses: false,
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function loadResults() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; }
}
function saveResults() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state.results)); } catch { /* private mode */ }
}
const cm = (id) => parseFloat($(id).value) / 100;
const fmtAxis = (a) => (a === null || a === undefined ? '—' : `${Math.round(a)}°`);
function setHud(text, tone = '') { hud.textContent = text; hud.dataset.tone = tone; }

function showRx(prefix, rx, { live = false } = {}) {
  const r = O.roundRx(rx);
  $(prefix + 'Sph').textContent = O.fmtD(r.sph);
  $(prefix + 'Cyl').textContent = O.fmtD(r.cyl);
  $(prefix + 'Ax').textContent = r.axis === null ? '—' : `${r.axis}°`;
  $(prefix + 'Readout').classList.toggle('live', live);
}
function clearRx(prefix) {
  ['Sph', 'Cyl', 'Ax'].forEach((k) => { $(prefix + k).textContent = '—'; });
  $(prefix + 'Readout').classList.remove('live');
}

function patternGeometry() {
  const D = cm('pD'), u = cm('pU');
  const s = D - u;
  if (!(D > 0.1) || !(u > 0.03) || !(s > 0.03)) return { ok: false, D, u, s };
  return { ok: true, D, u, s };
}

/* ------------------------------------------------------------------ */
/* Camera                                                              */
/* ------------------------------------------------------------------ */

async function startCamera(kind) {
  stopCamera();
  const cam = kind === 'sim' ? new SimCamera() : new RealCamera();
  setHud(kind === 'sim' ? 'Starting virtual camera…' : 'Starting camera…');
  try {
    await cam.start(video);
  } catch (e) {
    setHud(`Camera error: ${e.message || e}`, 'bad');
    return;
  }
  state.cam = cam;
  $('camCta').hidden = true;
  $('demoPanel').hidden = kind !== 'sim';
  $('btnDemo').textContent = kind === 'sim' ? 'Use real camera' : 'Demo mode';
  resetPattern();
  resetFocusCalibration();
  syncDemoScene();
  updateFocusSupport();
  updateButtons();
  try { await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  setHud(`${cam.describe()}`, 'ok');
}

function stopCamera() {
  state.cam?.stop();
  state.cam = null;
  video.srcObject = null;
}

function syncDemoScene() {
  const cam = state.cam;
  if (!cam || cam.kind !== 'sim') return;
  const lensRx = { sph: parseFloat($('dSph').value) || 0, cyl: parseFloat($('dCyl').value) || 0, axis: parseFloat($('dAx').value) || 180 };
  if (state.tab === 'focus') {
    cam.setScene({ kind: 'star', lensRx, glassesIn: state.demoGlasses, D: cm('fD'), s: cm('fS') });
  } else {
    const g = patternGeometry();
    cam.setScene({ kind: 'dots', lensRx, glassesIn: state.demoGlasses, D: g.D, u: g.u });
  }
  $('btnDemoGlasses').textContent = state.demoGlasses ? 'Remove glasses' : 'Insert glasses';
}

/* ------------------------------------------------------------------ */
/* Pattern method                                                      */
/* ------------------------------------------------------------------ */

function resetPattern() {
  Object.assign(state.pattern, { phase: 'idle', refFrames: [], ref: null, refSize: '', live: [], lock: [], result: null, fit: null });
  clearRx('p');
  $('pSub').textContent = 'Capture a reference first (no glasses between phone and screen).';
  $('pQual').textContent = '';
  updatePatternRange();
  updateButtons();
}

function updatePatternRange() {
  const g = patternGeometry();
  if (!g.ok) { $('pRange').textContent = 'Check the distances: the glasses must sit between the phone and the screen.'; return; }
  const k = 1 / g.s + 1 / g.u;
  $('pRange').textContent = `Geometry: camera→glasses ${(g.s * 100).toFixed(1)} cm, glasses→screen ${(g.u * 100).toFixed(1)} cm. ` +
    `Sensitivity: a 1 % change in image size = ${(k / 100).toFixed(2)} D. Plus lenses up to about ${O.fmtD(O.patternMaxPlus(g.u))} D can be read here ` +
    `(for stronger plus, move the glasses closer to the screen).`;
}

function processPatternFrame() {
  const P = state.pattern;
  if (P.busy || !video.videoWidth) return;
  P.busy = true;
  try {
    const roi = patternRoi(video.videoWidth, video.videoHeight);
    const size = `${video.videoWidth}x${video.videoHeight}`;
    if (P.ref && P.refSize !== size) { resetPattern(); setHud('Camera resolution changed: reference reset.', 'warn'); }
    const fr = grabber.grab(video, roi);
    const blobs = detectDots(fr.gray, fr.w, fr.h);
    const grid = findGrid(blobs);
    P.grid = grid; P.blobs = blobs; P.roi = roi;

    if (!grid.ok) {
      setHud(`Looking for the dot grid… ${grid.reason}`, 'warn');
    } else {
      setHud(`Grid ✓ ${grid.count} dots${grid.hasMarker ? ' · centre marker ✓' : ''}`, 'ok');
    }

    if (P.phase === 'ref' && grid.ok) {
      P.refFrames.push(grid);
      $('pSub').textContent = `Capturing reference… ${P.refFrames.length}/${REF_FRAMES}`;
      if (P.refFrames.length >= REF_FRAMES) {
        P.ref = averageGrids(P.refFrames);
        P.refSize = size;
        P.phase = 'live';
        $('pSub').textContent = `Reference captured (${P.ref.cells.size} dots, jitter ${P.ref.jitterPx.toFixed(2)} px). ` +
          'With no glasses the reading should stay near 0.00. Now put the glasses in place and press Measure.';
        updateButtons();
      }
    } else if ((P.phase === 'live' || P.phase === 'lock' || P.phase === 'done') && grid.ok && P.ref) {
      const fit = fitGridToGrid(P.ref.cells, grid.cells);
      if (fit.n >= 8) {
        const g = patternGeometry();
        const M = O.pixelAffineToViewFrame(fit.A, P.ref.b1);
        const Pm = O.viewToTabo(O.powerFromMagnification(M, g.s, g.u), 'examiner');
        P.fit = { ...fit, rotDeg: (Math.atan2(M[2] - M[1], M[0] + M[3]) / O.DEG) };
        P.live.push(Pm);
        if (P.live.length > LIVE_FRAMES) P.live.shift();
        if (P.phase === 'lock') {
          P.lock.push(Pm);
          $('pSub').textContent = `Measuring… ${P.lock.length}/${LOCK_FRAMES} frames. Hold still.`;
          if (P.lock.length >= LOCK_FRAMES) finishPatternLock();
        }
        if (P.phase === 'live') {
          const sum = O.summarizePowerMatrices(P.live);
          showRx('p', O.matrixToRx(sum.P), { live: true });
          const rx = O.matrixToRx(sum.P);
          $('pSub').textContent = `Live: ${O.fmtD(rx.sph)} ${O.fmtD(rx.cyl)} × ${Math.round(rx.axis)}° (unrounded). Press Measure when the glasses are steady.`;
          $('pQual').textContent = qualityText(fit, P.fit.rotDeg);
        }
      }
    }
    drawPatternOverlay();
  } finally {
    P.busy = false;
  }
}

function qualityText(fit, rotDeg) {
  const parts = [`${fit.n} dots matched`, `fit residual ${fit.rms.toFixed(2)} px`];
  if (Math.abs(rotDeg) > 0.3) parts.push(`image rotated ${rotDeg.toFixed(1)}° (phone moved?)`);
  return parts.join(' · ');
}

function finishPatternLock() {
  const P = state.pattern;
  const sum = O.robustSummarize(P.lock);
  const rx = O.matrixToRx(sum.P);
  const se = sum.mean.M;
  P.result = { rx, sum, method: 'pattern', geometry: patternGeometry() };
  P.phase = 'done';
  showRx('p', rx);
  const sdSE = sum.sd.M, sdJ = Math.hypot(sum.sd.J0, sum.sd.J45);
  let msg = `Result: ${O.fmtD(rx.sph)} ${O.fmtD(rx.cyl)} × ${Math.round(rx.axis)}° (unrounded) · SE ${O.fmtD(se)} · ` +
    `repeatability ±${sdSE.toFixed(2)} D (sphere), ±${(2 * sdJ).toFixed(2)} D (cyl) over ${sum.n} frames`;
  if (sum.rejected) msg += ` · ${sum.rejected} shaky frames ignored`;
  if (Math.abs(se) < 0.12 && Math.abs(rx.cyl) < 0.12) msg += '. ⚠ Almost no power: is the lens really between the phone and the screen?';
  const g = patternGeometry();
  if (rx.sph > O.patternMaxPlus(g.u)) msg += '. ⚠ Beyond the plus range for this geometry: move the glasses closer to the screen.';
  $('pSub').textContent = msg;
  $('btnSaveP').disabled = false;
  $('btnSaveP').textContent = `Save to ${state.eye === 'R' ? 'Right' : 'Left'} lens`;
  updateButtons();
}

function drawPatternOverlay() {
  const ctx = prepOverlay();
  if (!ctx) return;
  const P = state.pattern;
  const roi = P.roi;
  const T = videoToOverlay();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.strokeRect(T.x(roi.x), T.y(roi.y), roi.w * T.s, roi.h * T.s);
  if (P.grid?.ok) {
    for (const [k, c] of P.grid.cells) {
      const marker = k === '0,0';
      ctx.beginPath();
      ctx.arc(T.x(roi.x + c.x), T.y(roi.y + c.y), marker ? 7 : 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = marker ? '#ffd166' : '#3ddc97';
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = 'rgba(255,90,90,0.8)';
    for (const b of P.blobs.slice(0, 400)) ctx.fillRect(T.x(roi.x + b.x) - 1.5, T.y(roi.y + b.y) - 1.5, 3, 3);
  }
}

/* ------------------------------------------------------------------ */
/* Focus method                                                        */
/* ------------------------------------------------------------------ */

function updateFocusSupport() {
  const el = $('fSupport');
  if (!state.cam) { el.textContent = 'Start the camera to check focus control.'; el.dataset.tone = ''; return; }
  const fs = state.cam.focusSupport();
  if (!fs.ok) { el.textContent = fs.reason; el.dataset.tone = 'bad'; updateButtons(); return; }
  const D = cm('fD'), s = cm('fS');
  const r = O.focusMeasurableRange({ dMin: fs.dMin, dMax: fs.dMax, s, u: D - s });
  el.dataset.tone = 'ok';
  el.textContent = `Manual focus ✓ ${fs.simulated ? '(simulated) ' : ''}· range ${fs.dMin.toFixed(2)}–${fs.dMax.toFixed(1)} D ` +
    `(${fs.dMin > 0 ? (100 / fs.dMin).toFixed(0) + ' cm' : '∞'} to ${(100 / fs.dMax).toFixed(0)} cm). ` +
    `With the target at ${(D * 100).toFixed(0)} cm this reads lenses from about ${O.fmtD(r.minF, 1)} to ${O.fmtD(r.maxF, 1)} D.`;
  $('fDHint').textContent = 'Tip: plus (reading) glasses → 25–33 cm; minus (myopia) glasses → 50–100 cm.';
  updateButtons();
}

async function runSweep(kind) {
  const cam = state.cam;
  const F = state.focus;
  if (!cam || F.sweeping) return;
  const fs = cam.focusSupport();
  if (!fs.ok) { updateFocusSupport(); return; }
  F.sweeping = true;
  updateButtons();
  const label = kind === 'baseline' ? 'Baseline' : 'Lens';
  try {
    const roi = focusRoi(video.videoWidth, video.videoHeight);
    const coarse = await sweepPlan(planCoarse(fs.dMin, fs.dMax, 0.25), roi, `${label}: coarse sweep`);
    const ca = analyzeSweep(coarse);
    const fine = await sweepPlan(planFine([...ca.perBin.map((p) => p.x), ca.overall.x], fs.dMin, fs.dMax), roi, `${label}: fine sweep`);
    const fa = analyzeSweep(fine);
    F.lastSweep = fine; F.lastAnalysis = fa;
    drawSweepPlot(fine, fa, label);
    if (kind === 'baseline') {
      const D = cm('fD');
      F.lens = null; F.result = null;
      clearRx('f');
      if (fa.overall.edge) {
        $('fSub').textContent = '⚠ Sharpest focus is at the end of the range, so this baseline was not used. Check the target distance and that the star fills the box.';
        $('fQual').textContent = '';
      } else {
        // A new baseline replaces one taken at about the same distance. Keep the two most recent.
        F.baselines = F.baselines.filter((b) => Math.abs(1 / b.D - 1 / D) >= 0.5).slice(-1);
        F.baselines.push({ an: fa, D });
        F.calib = focusCalibration(F.baselines);
        $('fSub').textContent = baselineText(fa, D, F.calib);
        $('fQual').textContent = `Meridian spread without lens: ${spreadText(fa)} (camera's own astigmatism, also removed).`;
      }
      renderCalib();
    } else {
      F.lens = fa;
      const res = computeFocusRx({ calib: F.calib, lens: fa, targetDistance: cm('fD'), s: cm('fS'), viewpoint: 'wearer' });
      F.result = res;
      if (res.ok) {
        showRx('f', res.rx);
        $('fSub').textContent = `Result: ${O.fmtD(res.rx.sph)} ${O.fmtD(res.rx.cyl)} × ${Math.round(res.rx.axis)}° (unrounded) · ` +
          `SE ${O.fmtD(O.sphericalEquivalent(res.rx))}` + (res.outOfRange ? ' · ⚠ some meridians hit the end of the focus range' : '');
        $('fQual').textContent = `${res.used}/${res.perBin.length} meridians used · fit RMS ${res.fitRms.toFixed(2)} D · ` +
          `focus offset ${O.fmtD(res.cameraOffsetD)} D · scale ×${res.scale.toFixed(2)}${res.scaleMeasured ? '' : ' (assumed)'}`;
        $('btnSaveF').disabled = false;
        $('btnSaveF').textContent = `Save to ${state.eye === 'R' ? 'Right' : 'Left'} lens`;
      } else {
        clearRx('f');
        $('fSub').textContent = `${res.reason}. Spherical-equivalent estimate only: ${O.fmtD(res.sphereEquivalentOnly)} D.`;
      }
    }
  } catch (e) {
    $('fSub').textContent = `Sweep failed: ${e.message || e}`;
  } finally {
    try { await cam.setContinuousFocus(); } catch { /* ignore */ }
    F.sweeping = false;
    updateButtons();
  }
}

const cmText = (m) => `${(m * 100).toFixed(0)} cm`;

function baselineText(fa, D, cal) {
  const head = `Baseline at ${cmText(D)}: sharpest at ${fa.overall.x.toFixed(2)} D; the target needs ${(1 / D).toFixed(2)} D. `;
  const next = 'Now put the glasses in front of the camera, set the distance box to where the phone is, and run the lens sweep.';
  if (cal.n < 2) {
    return head + `Offset ${O.fmtD(cal.offsetOverall)} D, removed automatically. Recommended: also run a baseline at a second distance ` +
      '(e.g. 33 cm and 100 cm) so the app measures the focus scale too. ' + next;
  }
  const [A, B] = state.focus.baselines;
  const both = `${cmText(A.D)} and ${cmText(B.D)}`;
  if (cal.scaleMeasured) {
    return head + `Calibrated at ${both}: focus scale ×${cal.scale.toFixed(2)} (×1.00 = exact), offset ${O.fmtD(cal.offsetOverall)} D. ` +
      'Both are removed automatically. ' + next;
  }
  if (cal.scaleRejected !== null) {
    return head + `⚠ The baselines at ${both} imply a focus scale of ×${cal.scaleRejected.toFixed(2)}, which is not plausible. ` +
      'Re-check both distances. Using ×1.00 for now.';
  }
  return head + `The baselines at ${both} are only ${Math.abs(1 / A.D - 1 / B.D).toFixed(2)} D apart, too close to measure the focus scale ` +
    '(use distances at least 1 D apart, e.g. 33 cm and 100 cm). Using ×1.00. ' + next;
}

function renderCalib() {
  const F = state.focus;
  $('btnResetCal').hidden = !F.calib;
  $('fCal').textContent = F.calib
    ? `Calibration: ${F.baselines.map((b) => cmText(b.D)).join(' + ')} · offset ${O.fmtD(F.calib.offsetOverall)} D · ` +
      `scale ×${F.calib.scale.toFixed(2)} ${F.calib.scaleMeasured ? '(measured)' : '(assumed)'}`
    : '';
}

function resetFocusCalibration() {
  Object.assign(state.focus, { baselines: [], calib: null, lens: null, result: null });
  clearRx('f');
  $('fSub').textContent = 'Run the baseline sweep first (no glasses).';
  $('fQual').textContent = '';
  renderCalib();
  updateButtons();
}

function spreadText(an) {
  const xs = an.perBin.map((p) => p.x);
  return `${(Math.max(...xs) - Math.min(...xs)).toFixed(2)} D`;
}

async function sweepPlan(plan, roi, label) {
  const out = [];
  for (let i = 0; i < plan.length; i++) {
    const dSet = await state.cam.setFocusDiopters(plan[i]);
    await waitFrames(video, i === 0 ? 12 : 5);
    const fr = grabber.grab(video, roi);
    const e = orientationEnergy(fr.gray, fr.w, fr.h, { x: 0, y: 0, w: fr.w, h: fr.h });
    out.push({ d: dSet, ...e });
    $('fSub').textContent = `${label}: ${i + 1}/${plan.length} · focus ${dSet.toFixed(2)} D (${(100 / dSet).toFixed(0)} cm)`;
    if (i % 4 === 3) drawSweepPlot(out, null, label);
  }
  return out;
}

function drawSweepPlot(samples, analysis, title) {
  const cv = $('fPlot');
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 320, H = cv.clientHeight || 160;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!samples.length) return;
  const pad = { l: 8, r: 8, t: 18, b: 22 };
  const xs = samples.map((s) => s.d);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const X = (d) => pad.l + ((d - x0) / Math.max(1e-6, x1 - x0)) * (W - pad.l - pad.r);
  const series = [{ ys: samples.map((s) => s.total), color: '#ffffff', w: 2 }];
  const nb = samples[0].bins.length, every = Math.max(1, Math.round(nb / 8));  // plot at most ~8 orientations
  for (let k = 0; k < nb; k += every) series.push({ ys: samples.map((s) => s.bins[k]), color: `hsl(${(k * 360) / nb},80%,62%)`, w: 1 });
  for (const s of series) {
    const mx = Math.max(...s.ys), mn = Math.min(...s.ys);
    const Y = (v) => H - pad.b - ((v - mn) / Math.max(1e-12, mx - mn)) * (H - pad.t - pad.b);
    ctx.beginPath();
    s.ys.forEach((v, i) => (i ? ctx.lineTo(X(xs[i]), Y(v)) : ctx.moveTo(X(xs[i]), Y(v))));
    ctx.strokeStyle = s.color; ctx.lineWidth = s.w; ctx.stroke();
  }
  ctx.fillStyle = '#9fb0c3'; ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(`${title} · sharpness vs focus (dioptres); colours = edge orientation`, pad.l, 12);
  const step = x1 - x0 > 4 ? 1 : x1 - x0 > 1.5 ? 0.5 : 0.25;
  for (let d = Math.ceil(x0 / step) * step; d <= x1 + 1e-9; d += step) ctx.fillText(d.toFixed(step < 1 ? 2 : 0), X(d) - 8, H - 6);
  if (analysis?.overall) {
    ctx.strokeStyle = '#ffd166'; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(X(analysis.overall.x), pad.t); ctx.lineTo(X(analysis.overall.x), H - pad.b); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function processFocusPreview() {
  const F = state.focus;
  if (F.sweeping || !video.videoWidth) return;
  const roi = focusRoi(video.videoWidth, video.videoHeight);
  const fr = grabber.grab(video, roi);
  F.energy = orientationEnergy(fr.gray, fr.w, fr.h, { x: 0, y: 0, w: fr.w, h: fr.h });
  const ctx = prepOverlay();
  if (!ctx) return;
  const T = videoToOverlay();
  ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1.5;
  ctx.strokeRect(T.x(roi.x), T.y(roi.y), roi.w * T.s, roi.h * T.s);
  setHud(`Focus box: put the star centre (and the lens centre) inside · contrast ${(Math.sqrt(F.energy.total) * 100).toFixed(1)}`, 'ok');
}

/* ------------------------------------------------------------------ */
/* Overlay geometry                                                    */
/* ------------------------------------------------------------------ */

function prepOverlay() {
  const dpr = window.devicePixelRatio || 1;
  const W = overlay.clientWidth, H = overlay.clientHeight;
  if (!W || !H) return null;
  if (overlay.width !== Math.round(W * dpr) || overlay.height !== Math.round(H * dpr)) {
    overlay.width = Math.round(W * dpr); overlay.height = Math.round(H * dpr);
  }
  const ctx = overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  return ctx;
}

/** Map video pixel coordinates to overlay CSS pixels (video uses object-fit: cover). */
function videoToOverlay() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = overlay.clientWidth, ch = overlay.clientHeight;
  const s = Math.max(cw / vw, ch / vh);
  const ox = (cw - vw * s) / 2, oy = (ch - vh * s) / 2;
  return { s, x: (x) => ox + x * s, y: (y) => oy + y * s };
}

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

function saveResult(source) {
  const res = source === 'pattern' ? state.pattern.result : state.focus.result;
  if (!res?.rx) return;
  state.results[state.eye] = {
    rx: res.rx, rounded: O.roundRx(res.rx), method: source,
    when: new Date().toISOString(),
    sd: source === 'pattern' ? { M: res.sum.sd.M, J: Math.hypot(res.sum.sd.J0, res.sum.sd.J45) } : null,
  };
  saveResults();
  renderResults();
  const btn = source === 'pattern' ? $('btnSaveP') : $('btnSaveF');
  btn.textContent = `Saved to ${state.eye === 'R' ? 'Right' : 'Left'} ✓`;
}

function renderResults() {
  const tb = $('rxTable').querySelector('tbody');
  tb.innerHTML = '';
  const plus = [];
  for (const [eye, name] of [['R', 'Right (OD)'], ['L', 'Left (OS)']]) {
    const r = state.results[eye];
    const tr = document.createElement('tr');
    if (!r) {
      tr.innerHTML = `<th>${name}</th><td colspan="4" class="muted">not measured</td>`;
    } else {
      const q = r.rounded;
      tr.innerHTML = `<th>${name}<small>${r.method} · ${new Date(r.when).toLocaleDateString()}</small></th>` +
        `<td>${O.fmtD(q.sph)}</td><td>${O.fmtD(q.cyl)}</td><td>${q.axis ?? '—'}</td>` +
        `<td>${fmtSE(O.sphericalEquivalent(r.rx))}</td>`;
      const t = O.roundRx(O.transposeRx(r.rx));
      plus.push(`${eye}: ${O.fmtD(t.sph)} ${O.fmtD(t.cyl)} × ${t.axis ?? '—'}`);
    }
    tb.appendChild(tr);
  }
  $('rxPlus').textContent = plus.length ? `Plus-cylinder form: ${plus.join(' · ')}` : '';
}

/** Spherical equivalent in 1/8 D steps: "−4.125", but "+2.75" rather than "+2.750". */
function fmtSE(x) {
  const q = Math.round(x * 8) / 8;
  return O.fmtD(q, Number.isInteger(q * 4) ? 2 : 3);
}

function resultsText() {
  const line = (eye, name) => {
    const r = state.results[eye];
    if (!r) return `${name}: not measured`;
    const q = r.rounded;
    return `${name}: SPH ${O.fmtD(q.sph)}  CYL ${O.fmtD(q.cyl)}  AXIS ${q.axis ?? '—'}  (raw ${O.fmtD(r.rx.sph, 2)} ${O.fmtD(r.rx.cyl, 2)} x ${r.rx.axis.toFixed(0)}, ${r.method})`;
  };
  return `Lens Power Finder (measured from glasses)\n${line('R', 'Right (OD)')}\n${line('L', 'Left (OS)')}`;
}

/* ------------------------------------------------------------------ */
/* UI state                                                            */
/* ------------------------------------------------------------------ */

function updateButtons() {
  const on = !!state.cam;
  const P = state.pattern, F = state.focus;
  $('btnRef').disabled = !on || P.phase === 'ref' || P.phase === 'lock';
  $('btnRef').textContent = P.ref ? '1 · Re-capture reference' : '1 · Capture reference (no glasses)';
  $('btnMeasure').disabled = !on || !P.ref || P.phase === 'lock' || P.phase === 'ref';
  $('btnSaveP').disabled = !(P.phase === 'done' && P.result);
  const fs = on ? state.cam.focusSupport() : { ok: false };
  $('btnBase').disabled = !fs.ok || F.sweeping;
  $('btnLens').disabled = !fs.ok || F.sweeping || !F.calib;
  $('btnResetCal').disabled = F.sweeping;
  $('btnSaveF').disabled = !(F.result?.ok) || F.sweeping;
}

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  for (const t of ['pattern', 'focus', 'results', 'how']) $(`tab-${t}`).hidden = t !== tab;
  $('eyeBar').hidden = !(tab === 'pattern' || tab === 'focus');
  if (tab === 'results') renderResults();
  if (tab === 'focus') updateFocusSupport();
  syncDemoScene();
  prepOverlay();
  if (state.cam && (tab === 'results' || tab === 'how')) setHud(state.cam.describe(), 'ok');
}

function loop(now) {
  if (state.cam && video.videoWidth) {
    if (state.tab === 'pattern' && now - state.pattern.lastProc > PROCESS_MS) {
      state.pattern.lastProc = now;
      processPatternFrame();
    } else if (state.tab === 'focus' && now - state.focus.lastProc > 250) {
      state.focus.lastProc = now;
      processFocusPreview();
    }
  }
  requestAnimationFrame(loop);
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

$('btnStartCam').addEventListener('click', () => startCamera('real'));
$('btnDemo').addEventListener('click', () => startCamera(state.cam?.kind === 'sim' ? 'real' : 'sim'));
document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
document.querySelectorAll('.seg [data-eye]').forEach((b) => b.addEventListener('click', () => {
  state.eye = b.dataset.eye;
  document.querySelectorAll('.seg [data-eye]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  const lbl = `Save to ${state.eye === 'R' ? 'Right' : 'Left'} lens`;
  $('btnSaveP').textContent = lbl; $('btnSaveF').textContent = lbl;
}));

$('btnRef').addEventListener('click', () => {
  const P = state.pattern;
  Object.assign(P, { phase: 'ref', refFrames: [], ref: null, live: [], lock: [], result: null });
  clearRx('p');
  $('pSub').textContent = 'Capturing reference… keep the glasses OUT of the view.';
  updateButtons();
});
$('btnMeasure').addEventListener('click', () => {
  const P = state.pattern;
  P.phase = 'lock'; P.lock = [];
  $('btnSaveP').disabled = true;
  updateButtons();
});
$('btnResetRef').addEventListener('click', resetPattern);
$('btnSaveP').addEventListener('click', () => saveResult('pattern'));
$('btnSaveF').addEventListener('click', () => saveResult('focus'));
$('btnBase').addEventListener('click', () => runSweep('baseline'));
$('btnLens').addEventListener('click', () => runSweep('lens'));
$('btnResetCal').addEventListener('click', resetFocusCalibration);
$('btnCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(resultsText()); $('btnCopy').textContent = 'Copied ✓'; } catch { $('btnCopy').textContent = 'Copy failed'; }
  setTimeout(() => { $('btnCopy').textContent = 'Copy as text'; }, 1500);
});
$('btnClear').addEventListener('click', () => { state.results = {}; saveResults(); renderResults(); });

$('pD').addEventListener('input', () => {
  if (!state.pUTouched) $('pU').value = (parseFloat($('pD').value) / 2).toFixed(1);
  updatePatternRange(); syncDemoScene();
});
$('pU').addEventListener('input', () => { state.pUTouched = true; updatePatternRange(); syncDemoScene(); });
['fD', 'fS'].forEach((id) => $(id).addEventListener('input', () => { updateFocusSupport(); syncDemoScene(); }));
['dSph', 'dCyl', 'dAx'].forEach((id) => $(id).addEventListener('change', syncDemoScene));
$('btnDemoGlasses').addEventListener('click', () => { state.demoGlasses = !state.demoGlasses; syncDemoScene(); });

// Show the full URL of the target page so it is easy to type on a laptop.
$('targetLink').textContent = new URL('target.html', location.href).href.replace(/^https?:\/\//, '');
if (new URLSearchParams(location.search).has('demo')) startCamera('sim');
updatePatternRange();
updateButtons();
renderResults();
requestAnimationFrame(loop);

// Expose state for debugging and automated end-to-end tests.
window.__lpf = { state, O };
