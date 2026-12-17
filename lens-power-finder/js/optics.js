/**
 * optics.js: paraxial optics for measuring spectacle lenses with a phone camera.
 * Pure functions with no DOM, usable in the browser and in Node.
 *
 * CONVENTIONS (read these before changing anything)
 *  - Distances are in metres. Powers and vergences are in dioptres (D = 1/m).
 *  - 2x2 matrices are row-major arrays [m00, m01, m10, m11].
 *  - "View frame": x points right and y points UP, as seen by the camera.
 *  - Dioptric power matrix (Long 1976, Harris 1997):
 *        P = [[S + C sin²α,  −C sinα cosα],
 *             [−C sinα cosα,  S + C cos²α ]]
 *    The equivalent Thibos power vector (M, J0, J45) gives
 *        P = [[M + J0, J45], [J45, M − J0]]
 *    with M = S + C/2, J0 = −(C/2)cos2α and J45 = −(C/2)sin2α.
 *  - A ray that crosses a thin lens at position r (metres) is deviated by −P·r
 *    (ray slopes). This is Prentice's rule in matrix form: 1 cm off-centre in a
 *    1 D lens gives 1 prism dioptre.
 *  - Axis output uses TABO notation: degrees counter-clockwise from 3 o'clock as
 *    seen by an examiner FACING the wearer (looking at the front of the glasses).
 *    That is also how a lensmeter operator sees the glasses.
 */

export const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ */
/* 2x2 matrix helpers                                                  */
/* ------------------------------------------------------------------ */

export const I2 = Object.freeze([1, 0, 0, 1]);

export function mul(A, B) {
  return [
    A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3],
    A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3],
  ];
}
export const add = (A, B) => [A[0] + B[0], A[1] + B[1], A[2] + B[2], A[3] + B[3]];
export const sub = (A, B) => [A[0] - B[0], A[1] - B[1], A[2] - B[2], A[3] - B[3]];
export const scale = (A, k) => [A[0] * k, A[1] * k, A[2] * k, A[3] * k];
export const det = (A) => A[0] * A[3] - A[1] * A[2];
export const transpose = (A) => [A[0], A[2], A[1], A[3]];
/** Symmetric part (A + Aᵀ)/2. */
export const sym = (A) => { const b = (A[1] + A[2]) / 2; return [A[0], b, b, A[3]]; };
/** Antisymmetric magnitude |A01 − A10|/2. A real lens has none; noise or motion adds some. */
export const antisym = (A) => Math.abs(A[1] - A[2]) / 2;

export function inv(A) {
  const d = det(A);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-15) throw new Error('singular matrix');
  return [A[3] / d, -A[1] / d, -A[2] / d, A[0] / d];
}
/** Counter-clockwise rotation by theta (radians). */
export function rot(theta) {
  const c = Math.cos(theta), s = Math.sin(theta);
  return [c, -s, s, c];
}
export const apply = (A, v) => [A[0] * v[0] + A[1] * v[1], A[2] * v[0] + A[3] * v[1]];

/* ------------------------------------------------------------------ */
/* Prescription <-> power matrix <-> power vector                      */
/* ------------------------------------------------------------------ */

/** Map any angle in degrees into the prescription range (0, 180]. */
export function normalizeAxis(deg) {
  let a = deg % 180;
  if (a <= 1e-9) a += 180;
  return a;
}

/** {sph, cyl, axis} (axis in degrees, either cylinder sign) -> power matrix. */
export function rxToMatrix({ sph, cyl, axis }) {
  const a = axis * DEG, s = Math.sin(a), c = Math.cos(a);
  return [sph + cyl * s * s, -cyl * s * c, -cyl * s * c, sph + cyl * c * c];
}

/**
 * Power matrix -> {sph, cyl, axis}. form = 'minus' (minus-cylinder) or 'plus'.
 * The matrix is symmetrised first. The axis is in (0, 180] and is 180 for a pure sphere.
 */
export function matrixToRx(P, form = 'minus') {
  const a = P[0], d = P[3], b = (P[1] + P[2]) / 2;
  const mean = (a + d) / 2;
  const r = Math.hypot((a - d) / 2, b);
  const hi = mean + r, lo = mean - r;
  // Direction of the eigenvector with the largest eigenvalue: tan 2θ = 2b / (a − d).
  const thetaHi = r < 1e-12 ? Math.PI : 0.5 * Math.atan2(2 * b, a - d);
  const axisHi = normalizeAxis(thetaHi / DEG);
  if (form === 'plus') return { sph: lo, cyl: hi - lo, axis: normalizeAxis(axisHi + 90) };
  return { sph: hi, cyl: lo - hi, axis: axisHi };
}

export function matrixToPowerVector(P) {
  const b = (P[1] + P[2]) / 2;
  return { M: (P[0] + P[3]) / 2, J0: (P[0] - P[3]) / 2, J45: b };
}
export function powerVectorToMatrix({ M, J0, J45 }) {
  return [M + J0, J45, J45, M - J0];
}
export const rxToPowerVector = (rx) => matrixToPowerVector(rxToMatrix(rx));
export const powerVectorToRx = (pv, form = 'minus') => matrixToRx(powerVectorToMatrix(pv), form);

/** Switch between minus-cylinder and plus-cylinder notation. */
export function transposeRx({ sph, cyl, axis }) {
  return { sph: sph + cyl, cyl: -cyl, axis: normalizeAxis(axis + 90) };
}
export const sphericalEquivalent = ({ sph, cyl }) => sph + cyl / 2;

/**
 * Round to optical-shop steps: 0.25 D for sphere and cylinder, 1 degree for axis.
 * Sphere and cylinder are rounded independently, as auto-lensmeters do.
 * A zero cylinder gets axis null.
 */
export function roundRx({ sph, cyl, axis }, step = 0.25) {
  const q = (x) => Math.round(x / step) * step + 0; // the "+ 0" turns −0 into 0
  const c = q(cyl);
  const s = q(sph);
  let ax = Math.round(normalizeAxis(axis));
  if (ax === 0) ax = 180;
  return { sph: s, cyl: c, axis: c === 0 ? null : ax };
}

/** Format a dioptre value like an optician writes it: "+1.25", "−3.50", "0.00". */
export function fmtD(x, digits = 2) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  const v = Math.abs(x) < 0.5 * 10 ** -digits ? 0 : x;
  const s = Math.abs(v).toFixed(digits);
  if (v > 0) return '+' + s;
  if (v < 0) return '\u2212' + s;
  return s;
}

/* ------------------------------------------------------------------ */
/* METHOD A: pattern magnification / distortion (lens between camera    */
/* and a flat target)                                                   */
/* ------------------------------------------------------------------ */
/*
 * Geometry: camera (pinhole) --- s --- lens (power matrix P) --- u --- target.
 * A ray leaving the camera with slope α hits the lens at r = s·α, is deviated
 * by −P·r, and lands on the target at
 *      r_t = (s + u)·α − s·u·P·α  =  [(s + u)·I − s·u·P] · α
 * Without the lens the same target point is seen at slope α0 = r_t / (s + u).
 * The image through the lens is therefore a linear map of the reference image:
 *      α = M · α0,   M = (s + u) · [(s + u)·I − s·u·P]⁻¹
 * Inverting:
 *      P = (1/s + 1/u) · (I − M⁻¹)
 * For a sphere this reduces to F = (1/s + 1/u)(1 − 1/m). Because the camera
 * maps ray slopes to pixels linearly (x_px = c + f·tanα), the same M holds for
 * pixel coordinates. No camera calibration is needed.
 */

/** Forward model: power matrix -> image magnification matrix (view frame). */
export function magnificationFromPower(P, s, u) {
  const D = s + u;
  return scale(inv(sub(scale(I2, D), scale(P, s * u))), D);
}

/** Inverse model: magnification matrix (view frame) -> power matrix, symmetrised. */
export function powerFromMagnification(M, s, u) {
  if (!(s > 0 && u > 0)) throw new Error('distances must be positive');
  const k = 1 / s + 1 / u;
  return sym(scale(sub(I2, inv(M)), k));
}

/** Scalar version, handy for explanations and quick checks. */
export const sphereFromMagnification = (m, s, u) => (1 / s + 1 / u) * (1 - 1 / m);

/**
 * Convert an affine matrix fitted in PIXEL coordinates (x right, y DOWN) into the
 * view frame (y UP), rotated so that the reference pattern's rows (refRowVecPx,
 * the pixel displacement from one dot to the next along a row) are horizontal.
 * This cancels any roll of the phone relative to the target screen.
 */
export function pixelAffineToViewFrame(Apx, refRowVecPx) {
  const F = [1, 0, 0, -1];
  const Aup = mul(F, mul(Apx, F));
  const phi = Math.atan2(-refRowVecPx[1], refRowVecPx[0]);
  return mul(rot(-phi), mul(Aup, rot(phi)));
}

/**
 * Map a power matrix measured in the camera's view frame to TABO.
 *  'examiner': the camera looks at the FRONT of the glasses (temples point away
 *              from the phone). This is the lensmeter and examiner view, so no change.
 *  'wearer':   the camera looks through the BACK surface (camera at the eye),
 *              which is a left-right mirror: axis -> 180 − axis.
 */
export function viewToTabo(P, viewpoint) {
  if (viewpoint === 'wearer') return [P[0], -P[1], -P[2], P[3]];
  return P.slice();
}

/**
 * Highest plus power whose image the camera can still focus (the image must stay
 * virtual, i.e. light reaching the camera must still be diverging): F < 1/u.
 * A small margin keeps the camera away from "beyond infinity" focus.
 */
export function patternMaxPlus(u, marginD = 0.25) {
  return 1 / u - marginD;
}

/* ------------------------------------------------------------------ */
/* METHOD B: focus shift. The phone's autofocus acts as a Badal         */
/* optometer.                                                           */
/* ------------------------------------------------------------------ */
/*
 * Geometry: target --- u --- spectacle lens --- s --- camera.
 * Vergence arriving at the lens:     L  = −1/u
 * Leaving the lens:                  L' = L + F
 * Arriving at the camera (gap s):    Lc = L' / (1 − s·L')
 * The camera reports the focus "distance" in dioptres, FD = −Lc, the reciprocal
 * of the object distance it is focused on. A phone lens moves by Δv ≈ f²·FD
 * (Newton's equation), which is LINEAR in dioptres. That is the Badal principle
 * a lensmeter uses, and it is why Android reports focus distance in dioptres.
 */

export function focusDemand(F, s, u) {
  const L = Number.isFinite(u) ? -1 / u : 0;
  const Lp = L + F;
  const Lc = Lp / (1 - s * Lp);
  return -Lc;
}

export function powerFromFocusDemand(FD, s, u) {
  const Lc = -FD;
  const Lp = Lc / (1 + s * Lc);
  return Lp + (Number.isFinite(u) ? 1 / u : 0);
}

/** Matrix (astigmatic) version of focusDemand, exact for any meridian. */
export function focusDemandMatrix(P, s, u) {
  const L = Number.isFinite(u) ? -1 / u : 0;
  const Lp = add(P, scale(I2, L));
  const Lc = mul(Lp, inv(sub(I2, scale(Lp, s))));
  return sym(scale(Lc, -1));
}

/** Matrix version of powerFromFocusDemand: focus-demand matrix -> lens power matrix. */
export function powerMatrixFromFocusDemandMatrix(Dcam, s, u) {
  const Lc = scale(Dcam, -1);
  const Lp = mul(Lc, inv(add(I2, scale(Lc, s))));
  return sym(add(Lp, scale(I2, Number.isFinite(u) ? 1 / u : 0)));
}

/**
 * Range of lens powers the focus method can measure, given the camera's focus
 * range [dMin, dMax] in dioptres (dMin is about 1/hyperfocal and dMax is
 * 1/minimum-focus-distance). FD falls as F rises, so the plus limit comes from dMin.
 */
export function focusMeasurableRange({ dMin, dMax, s, u, marginD = 0.3 }) {
  return {
    minF: powerFromFocusDemand(dMax - marginD, s, u),
    maxF: powerFromFocusDemand(Math.max(dMin + marginD, 0), s, u),
  };
}

/**
 * Least-squares fit of meridional data value(θ) = M + J0·cos2θ + J45·sin2θ.
 * samples: [{ theta (radians, view frame), value, weight? }]
 * Returns the power vector, the RMS residual and the number of samples used.
 */
export function fitPowerVector(samples) {
  // Weighted normal equations for the parameters [M, J0, J45].
  const N = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const r = [0, 0, 0];
  let n = 0;
  for (const smp of samples) {
    const w = smp.weight ?? 1;
    if (!(w > 0) || !Number.isFinite(smp.value)) continue;
    const row = [1, Math.cos(2 * smp.theta), Math.sin(2 * smp.theta)];
    for (let i = 0; i < 3; i++) {
      r[i] += w * row[i] * smp.value;
      for (let j = 0; j < 3; j++) N[3 * i + j] += w * row[i] * row[j];
    }
    n++;
  }
  if (n < 3) throw new Error('need at least 3 meridians');
  const x = solve3(N, r);
  const pv = { M: x[0], J0: x[1], J45: x[2] };
  let ss = 0, ws = 0;
  for (const smp of samples) {
    const w = smp.weight ?? 1;
    if (!(w > 0) || !Number.isFinite(smp.value)) continue;
    const pred = pv.M + pv.J0 * Math.cos(2 * smp.theta) + pv.J45 * Math.sin(2 * smp.theta);
    ss += w * (smp.value - pred) ** 2;
    ws += w;
  }
  return { ...pv, rms: Math.sqrt(ss / ws), n };
}

/** Solve a 3x3 linear system (row-major A) by Gaussian elimination with partial pivoting. */
export function solve3(A, b) {
  const m = [
    [A[0], A[1], A[2], b[0]],
    [A[3], A[4], A[5], b[1]],
    [A[6], A[7], A[8], b[2]],
  ];
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r2 = c + 1; r2 < 3; r2++) if (Math.abs(m[r2][c]) > Math.abs(m[p][c])) p = r2;
    if (Math.abs(m[p][c]) < 1e-12) throw new Error('singular system');
    [m[c], m[p]] = [m[p], m[c]];
    for (let r2 = 0; r2 < 3; r2++) {
      if (r2 === c) continue;
      const f = m[r2][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r2][k] -= f * m[c][k];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

/* ------------------------------------------------------------------ */
/* Statistics over repeated measurements                               */
/* ------------------------------------------------------------------ */

/**
 * Average power matrices. Prescriptions must be averaged as power vectors or
 * matrices (Thibos 1997), never as separate sph/cyl/axis numbers.
 */
export function summarizePowerMatrices(list) {
  const n = list.length;
  if (!n) return null;
  const pvs = list.map(matrixToPowerVector);
  const mean = { M: 0, J0: 0, J45: 0 };
  for (const p of pvs) { mean.M += p.M / n; mean.J0 += p.J0 / n; mean.J45 += p.J45 / n; }
  const sd = { M: 0, J0: 0, J45: 0 };
  if (n > 1) {
    for (const p of pvs) {
      sd.M += (p.M - mean.M) ** 2;
      sd.J0 += (p.J0 - mean.J0) ** 2;
      sd.J45 += (p.J45 - mean.J45) ** 2;
    }
    sd.M = Math.sqrt(sd.M / (n - 1));
    sd.J0 = Math.sqrt(sd.J0 / (n - 1));
    sd.J45 = Math.sqrt(sd.J45 / (n - 1));
  }
  return { n, mean, sd, P: powerVectorToMatrix(mean) };
}

/**
 * Robust version: drop samples whose spherical equivalent is more than
 * k·MAD from the median (people's hands shake), then average the rest.
 */
export function robustSummarize(list, k = 3) {
  if (list.length < 4) return summarizePowerMatrices(list);
  const pv = list.map(matrixToPowerVector);
  const med = (arr) => { const a = [...arr].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  const keep = new Array(list.length).fill(true);
  for (const key of ['M', 'J0', 'J45']) {
    const vals = pv.map((p) => p[key]);
    const m = med(vals);
    const mad = med(vals.map((v) => Math.abs(v - m))) * 1.4826 || 1e-6;
    vals.forEach((v, i) => { if (Math.abs(v - m) > k * Math.max(mad, 0.02)) keep[i] = false; });
  }
  const kept = list.filter((_, i) => keep[i]);
  const res = summarizePowerMatrices(kept.length >= 3 ? kept : list);
  res.rejected = list.length - res.n;
  return res;
}
