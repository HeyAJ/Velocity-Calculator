/**
 * focus.js: the focus-sweep ("autofocus optometer") method. Pure functions with no DOM.
 *
 * The phone camera's focus mechanism works like a Badal optometer: lens travel
 * is linear in dioptres. A spectacle lens in front of the camera changes the
 * vergence of the light, so the focus setting that gives the sharpest image moves
 * by about the lens power. We sweep the focus ourselves (browsers do not expose
 * the autofocus position) and record image sharpness separately for each edge
 * orientation. Edges whose gradient points along direction n are sharpest when
 * the camera focus equals the curvital power nᵀ·D·n of the incoming light. Fitting
 * M + J0·cos2θ + J45·sin2θ to those peaks gives sphere, cylinder and axis.
 */
import * as O from './optics.js';

/**
 * Number of orientation bins. Each bin is a soft (triangular) average over
 * ±180°/FOCUS_BINS, which shrinks the measured cylinder by (sin h / h)², h = π/FOCUS_BINS:
 * 5.0 % for 8 bins, 1.3 % for 16. computeFocusRx divides that factor back out.
 */
export const FOCUS_BINS = 16;

/**
 * Gradient energy (Sobel) inside roi, split into nBins orientation bins.
 * Bin k is centred on gradient angle φ_k = k·180°/nBins in PIXEL coordinates
 * (y down). Energies are normalised by mean intensity², so auto-exposure changes
 * cancel out.
 */
export function orientationEnergy(gray, w, h, roi = { x: 0, y: 0, w, h }, nBins = FOCUS_BINS) {
  const bins = new Float64Array(nBins);
  let total = 0, sum = 0, cnt = 0;
  const x0 = Math.max(1, roi.x), x1 = Math.min(w - 1, roi.x + roi.w);
  const y0 = Math.max(1, roi.y), y1 = Math.min(h - 1, roi.y + roi.h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * w + x;
      const a = gray[i - w - 1], b = gray[i - w], c = gray[i - w + 1];
      const d = gray[i - 1], f = gray[i + 1];
      const g = gray[i + w - 1], hh = gray[i + w], k = gray[i + w + 1];
      const gx = (c + 2 * f + k) - (a + 2 * d + g);
      const gy = (g + 2 * hh + k) - (a + 2 * b + c);
      const e = gx * gx + gy * gy;
      sum += gray[i]; cnt++;
      if (e === 0) continue;
      let phi = Math.atan2(gy, gx);
      if (phi < 0) phi += Math.PI;
      if (phi >= Math.PI) phi -= Math.PI;
      const pos = (phi / Math.PI) * nBins;     // bin centres sit at integer positions
      const k0 = Math.floor(pos), frac = pos - k0;
      bins[k0 % nBins] += e * (1 - frac);
      bins[(k0 + 1) % nBins] += e * frac;
      total += e;
    }
  }
  const mean = sum / Math.max(1, cnt);
  const norm = 1 / (Math.max(mean, 1) ** 2 * Math.max(1, cnt));
  return { total: total * norm, bins: Array.from(bins, (v) => v * norm), mean };
}

/** Bin index -> meridian angle in the VIEW frame (y up), radians in [0, π). */
export function binToViewAngle(k, nBins) {
  const phi = (k * Math.PI) / nBins;
  return (Math.PI - phi) % Math.PI;
}

/**
 * Locate the peak of a sharpness curve. Smooth with [1 2 1], take the arg-max,
 * then fit a Gaussian (a parabola in log space) through the points around it.
 * Returns {x, ymax, edge, prominence}. edge = true means the peak lies at the
 * end of the sweep (out of range).
 */
export function findPeak(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const sm = ys.map((v, i) => (i === 0 || i === n - 1 ? v : (ys[i - 1] + 2 * v + ys[i + 1]) / 4));
  let im = 0;
  for (let i = 1; i < n; i++) if (sm[i] > sm[im]) im = i;
  const base = Math.min(...ys);
  const sorted = [...ys].sort((a, b) => a - b);
  const median = sorted[n >> 1];
  const edge = im === 0 || im === n - 1;
  // Points around the maximum that rise above half the peak height (at least ±1, at most ±3).
  const half = base + 0.5 * (sm[im] - base);
  let lo = im, hi = im;
  while (lo > 0 && im - lo < 3 && (sm[lo - 1] >= half || im - lo < 1)) lo--;
  while (hi < n - 1 && hi - im < 3 && (sm[hi + 1] >= half || hi - im < 1)) hi++;
  let x = xs[im];
  if (hi - lo >= 2) {
    // Weighted LSQ fit of log(y − 0.9·base) = a·t² + b·t + c, with t = x − xs[im].
    const S = [0, 0, 0, 0, 0, 0, 0, 0, 0], r = [0, 0, 0];
    for (let i = lo; i <= hi; i++) {
      const t = xs[i] - xs[im];
      const yv = Math.log(Math.max(ys[i] - 0.9 * base, 1e-12));
      const row = [t * t, t, 1];
      for (let a = 0; a < 3; a++) {
        r[a] += row[a] * yv;
        for (let b = 0; b < 3; b++) S[3 * a + b] += row[a] * row[b];
      }
    }
    try {
      const [qa, qb] = O.solve3(S, r);
      if (qa < 0) x = xs[im] - qb / (2 * qa);
      x = Math.min(xs[hi], Math.max(xs[lo], x));
    } catch { /* keep the arg-max */ }
  }
  return { x, ymax: ys[im], edge, prominence: ys[im] / Math.max(median, 1e-12) };
}

/** Coarse sweep plan in dioptres across the camera's focus range. */
export function planCoarse(dMin, dMax, step = 0.25) {
  const lo = Math.max(dMin, 0.05), hi = Math.min(dMax, 20);
  const out = [];
  for (let d = lo; d <= hi + 1e-9; d += step) out.push(+d.toFixed(4));
  return out;
}

/** Fine sweep plan that brackets all the coarse peaks. */
export function planFine(peaksD, dMin, dMax, margin = 0.6, step = 0.05, maxSteps = 60) {
  const lo = Math.max(Math.max(dMin, 0.05), Math.min(...peaksD) - margin);
  const hi = Math.min(dMax, Math.max(...peaksD) + margin);
  const span = Math.max(hi - lo, step * 4);
  const st = Math.max(step, span / maxSteps);
  const out = [];
  for (let d = lo; d <= hi + 1e-9; d += st) out.push(+d.toFixed(4));
  return out;
}

/**
 * Analyse one sweep. samples: [{ d, total, bins[] }] in sweep order.
 * Returns the overall peak plus one peak per orientation bin.
 */
export function analyzeSweep(samples) {
  const xs = samples.map((s) => s.d);
  const nBins = samples[0].bins.length;
  const overall = findPeak(xs, samples.map((s) => s.total));
  const perBin = [];
  for (let k = 0; k < nBins; k++) {
    const p = findPeak(xs, samples.map((s) => s.bins[k]));
    perBin.push({ k, thetaView: binToViewAngle(k, nBins), ...p });
  }
  return { overall, perBin, nBins };
}

/**
 * Calibrate the camera's focus scale from baseline sweeps (no glasses).
 * Model, in dioptres:  reported_k = a_k + b · true
 *  a_k: offset per edge orientation (calibration error plus the camera's own astigmatism)
 *  b:   one scale for the whole focus mechanism
 * One baseline fixes the offsets and assumes b = 1. That is right for a camera whose
 * focus distance is CALIBRATED (Android Camera2). APPROXIMATE or UNCALIBRATED cameras
 * can be off in scale too, and a scale error multiplies the measured power. Two
 * baselines at clearly different distances measure b.
 *  baselines: [{ an: analyzeSweep(...) result, D: camera -> target (m) }]
 * Returns { scale, scaleMeasured, scaleRejected, spanD, offsets[k] (null = unusable), offsetOverall, n }.
 */
export function focusCalibration(baselines, { minSpanD = 1, scaleLimits = [0.6, 1.6] } = {}) {
  const list = (baselines || []).filter((b) => b && b.an && b.D > 0);
  if (!list.length) return null;
  let scale = 1, scaleMeasured = false, scaleRejected = null, spanD = 0;
  if (list.length >= 2) {
    // Use the pair of baselines with the largest vergence span.
    let best = null;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const span = Math.abs(1 / list[i].D - 1 / list[j].D);
        if (!best || span > best.span) best = { A: list[i], B: list[j], span };
      }
    }
    if (best.span >= minSpanD && !best.A.an.overall.edge && !best.B.an.overall.edge) {
      const b = (best.A.an.overall.x - best.B.an.overall.x) / (1 / best.A.D - 1 / best.B.D);
      if (b >= scaleLimits[0] && b <= scaleLimits[1]) { scale = b; scaleMeasured = true; spanD = best.span; }
      else scaleRejected = b;
    }
  }
  const mean = (a) => a.reduce((p, q) => p + q, 0) / a.length;
  const offsets = list[0].an.perBin.map((_, k) => {
    const vals = list.filter((b) => !b.an.perBin[k].edge).map((b) => b.an.perBin[k].x - scale / b.D);
    return vals.length ? mean(vals) : null;
  });
  const good = list.filter((b) => !b.an.overall.edge);
  const offsetOverall = mean((good.length ? good : list).map((b) => b.an.overall.x - scale / b.D));
  return { scale, scaleMeasured, scaleRejected, spanD, offsets, offsetOverall, n: list.length };
}

/**
 * Combine the calibration and a lens sweep into a prescription.
 *  calib: focusCalibration(...) result. Or pass baseline (one analyzeSweep result
 *         taken at targetDistance), which is the same as a one-baseline calibration.
 *  targetDistance: camera -> target (m) during the LENS sweep, as entered by the user
 *  s: spectacle lens -> camera gap (m); the lens -> target distance is u = targetDistance − s
 *  viewpoint: 'wearer' when the camera looks through the BACK of the lens (like an eye)
 * The result depends on focus DIFFERENCES from the baseline, so calibration offsets
 * and the camera's own astigmatism cancel.
 */
export function computeFocusRx({ calib, baseline, lens, targetDistance, s, viewpoint = 'wearer' }) {
  const u = targetDistance - s;
  const cal = calib || (baseline ? focusCalibration([{ an: baseline, D: targetDistance }]) : null)
    || { scale: 1, scaleMeasured: false, offsets: lens.perBin.map(() => 0), offsetOverall: 0 };
  const samples = [];
  const perBin = lens.perBin.map((pb, k) => {
    const off = cal.offsets[k];
    const fd = off === null ? NaN : (pb.x - off) / cal.scale;
    const usable = off !== null && !pb.edge && pb.prominence > 1.05;
    const weight = usable ? Math.min(pb.prominence, 10) : 0;
    samples.push({ theta: pb.thetaView, value: fd, weight });
    return { thetaViewDeg: pb.thetaView / O.DEG, fdRaw: pb.x, offset: off, fd, weight, edge: pb.edge };
  });
  const used = samples.filter((q) => q.weight > 0).length;
  const fdOverall = (lens.overall.x - cal.offsetOverall) / cal.scale;
  const sphereEquivalentOnly = O.powerFromFocusDemand(fdOverall, s, u);
  const common = { perBin, sphereEquivalentOnly, cameraOffsetD: cal.offsetOverall, scale: cal.scale, scaleMeasured: cal.scaleMeasured };
  if (used < 3) {
    return { ok: false, reason: 'too few orientations had a clear focus peak', ...common };
  }
  const fit = O.fitPowerVector(samples);
  // Undo the soft-binning attenuation of the cos2θ / sin2θ terms (see FOCUS_BINS).
  const h = Math.PI / lens.perBin.length, att = (Math.sin(h) / h) ** 2;
  const Dcam = O.powerVectorToMatrix({ M: fit.M, J0: fit.J0 / att, J45: fit.J45 / att });
  const Pview = O.powerMatrixFromFocusDemandMatrix(Dcam, s, u);
  const P = O.viewToTabo(Pview, viewpoint);
  return {
    ok: true, P, rx: O.matrixToRx(P), fitRms: fit.rms, used, ...common,
    outOfRange: lens.overall.edge || lens.perBin.some((p) => p.edge),
  };
}
