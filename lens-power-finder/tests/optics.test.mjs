import test from 'node:test';
import assert from 'node:assert/strict';
import * as O from '../js/optics.js';
import { makeCamera, dotGrid, dotPixels, mulberry32 } from './synth.mjs';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b}, got ${a} (tol ${tol})`);
const axisDiff = (a, b) => { const d = Math.abs(((a - b) % 180 + 180) % 180); return Math.min(d, 180 - d); };

function assertRxEqual(got, exp, tolD = 1e-6, tolAxis = 1e-4) {
  close(got.sph, exp.sph, tolD, 'sph');
  close(got.cyl, exp.cyl, tolD, 'cyl');
  if (Math.abs(exp.cyl) > 0.05) assert.ok(axisDiff(got.axis, exp.axis) <= tolAxis, `axis expected ${exp.axis}, got ${got.axis}`);
}

/* Fit a 2x3 affine (dst = A·src + t) by least squares. Kept local so these tests do not depend on grid.js. */
function fitAffineLocal(src, dst) {
  const n = src.length;
  let mx = 0, my = 0, nx = 0, ny = 0;
  for (let i = 0; i < n; i++) { mx += src[i][0] / n; my += src[i][1] / n; nx += dst[i][0] / n; ny += dst[i][1] / n; }
  let sxx = 0, sxy = 0, syy = 0, ax = 0, bx = 0, ay = 0, by = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx, y = src[i][1] - my, X = dst[i][0] - nx, Y = dst[i][1] - ny;
    sxx += x * x; sxy += x * y; syy += y * y; ax += x * X; bx += y * X; ay += x * Y; by += y * Y;
  }
  const d = sxx * syy - sxy * sxy;
  const a = (ax * syy - bx * sxy) / d, b = (bx * sxx - ax * sxy) / d;
  const c = (ay * syy - by * sxy) / d, e = (by * sxx - ay * sxy) / d;
  return [a, b, c, e];
}

test('Rx <-> power matrix round trip (minus and plus cylinder forms)', () => {
  const rnd = mulberry32(42);
  for (let k = 0; k < 500; k++) {
    const rx = { sph: -10 + 16 * rnd(), cyl: -4 * rnd() - 0.1, axis: 1 + 179 * rnd() };
    const P = O.rxToMatrix(rx);
    assertRxEqual(O.matrixToRx(P, 'minus'), rx, 1e-9, 1e-6);
    const plus = O.matrixToRx(P, 'plus');
    assertRxEqual(plus, O.transposeRx(rx), 1e-9, 1e-6);
    assert.ok(plus.cyl >= 0 && plus.axis > 0 && plus.axis <= 180);
  }
});

test('known power-matrix and power-vector values', () => {
  // −2.00 −1.00 × 90: vertical axis, so the extra −1 D acts in the horizontal meridian.
  const P = O.rxToMatrix({ sph: -2, cyl: -1, axis: 90 });
  close(P[0], -3, 1e-12); close(P[3], -2, 1e-12); close(P[1], 0, 1e-12);
  const pv = O.matrixToPowerVector(P);
  close(pv.M, -2.5, 1e-12); close(pv.J0, -0.5, 1e-12); close(pv.J45, 0, 1e-12);
  // Thibos: J0 = −(C/2)cos2α, J45 = −(C/2)sin2α
  const pv2 = O.rxToPowerVector({ sph: 1, cyl: -2, axis: 30 });
  close(pv2.M, 0, 1e-12); close(pv2.J0, Math.cos(60 * O.DEG), 1e-12); close(pv2.J45, Math.sin(60 * O.DEG), 1e-12);
  // Transposition example: −2.00 −1.00 × 90  ==  −3.00 +1.00 × 180
  assertRxEqual(O.transposeRx({ sph: -2, cyl: -1, axis: 90 }), { sph: -3, cyl: 1, axis: 180 });
  // A pure sphere reports axis 180 and cyl 0.
  const s = O.matrixToRx([2, 0, 0, 2]);
  assert.equal(s.cyl, 0); assert.equal(s.axis, 180); close(s.sph, 2, 1e-12);
});

test('axis normalisation, rounding and formatting', () => {
  assert.equal(O.normalizeAxis(0), 180);
  assert.equal(O.normalizeAxis(180), 180);
  assert.equal(O.normalizeAxis(-10), 170);
  close(O.normalizeAxis(360.5), 0.5, 1e-9);
  assert.deepEqual(O.roundRx({ sph: -2.13, cyl: -0.37, axis: 179.6 }), { sph: -2.25, cyl: -0.25, axis: 180 });
  assert.deepEqual(O.roundRx({ sph: 0.1, cyl: -0.1, axis: 45 }), { sph: 0, cyl: 0, axis: null });
  assert.equal(O.fmtD(1.25), '+1.25');
  assert.equal(O.fmtD(-3.5), '\u22123.50');
  assert.equal(O.fmtD(-0.0001), '0.00');
});

test('pattern method: magnification model round trip', () => {
  const rnd = mulberry32(7);
  for (let k = 0; k < 300; k++) {
    const rx = { sph: -9 + 12 * rnd(), cyl: -3 * rnd(), axis: 1 + 179 * rnd() };
    const s = 0.1 + 0.3 * rnd(), u = 0.1 + 0.3 * rnd();
    if (O.rxToMatrix(rx).some(() => false)) continue;
    const P = O.rxToMatrix(rx);
    // Stay in the virtual-image regime (as a real measurement must).
    const maxEig = O.matrixToRx(P).sph;
    if (maxEig > 1 / u - 0.3) continue;
    const M = O.magnificationFromPower(P, s, u);
    assertRxEqual(O.matrixToRx(O.powerFromMagnification(M, s, u)), O.matrixToRx(P), 1e-9, 1e-6);
  }
});

test('pattern method: scalar formula matches classical Gaussian image formation', () => {
  // Independent derivation: the lens forms a virtual image of the target. Compare
  // the angular size of that image from the camera with the angular size of the bare target.
  for (const F of [-8, -4, -1.25, 0.5, 2, 3.75]) {
    const s = 0.2, u = 0.2, h = 0.01;
    const L = -1 / u, Lp = L + F;       // vergences at the lens
    const lp = 1 / Lp;                  // image distance from the lens (negative = virtual, on the target side)
    const m = L / Lp;                   // lateral magnification
    const thetaLens = (m * h) / (s - lp);
    const thetaBare = h / (s + u);
    const mag = thetaLens / thetaBare;
    close(O.sphereFromMagnification(mag, s, u), F, 1e-9, `F=${F}`);
    close(O.magnificationFromPower([F, 0, 0, F], s, u)[0], mag, 1e-12);
  }
});

test('pattern method end-to-end with pixel geometry: roll, decentration and y-down pixels', () => {
  // A camera rolled by 4°, lens decentred by 3 mm (adds prism), target 40 cm away, lens halfway.
  const cases = [
    { sph: -2.0, cyl: 0, axis: 180 },
    { sph: 2.5, cyl: 0, axis: 180 },
    { sph: -3.25, cyl: -1.5, axis: 30 },
    { sph: 1.0, cyl: -2.0, axis: 135 },
    { sph: -6.0, cyl: -0.75, axis: 90 },
    { sph: 0.5, cyl: -1.25, axis: 12 },
  ];
  for (const rx of cases) {
    for (const roll of [0, 4 * O.DEG, -7 * O.DEG]) {
      const cam = makeCamera({ fpx: 1450, roll });
      const s = 0.2, u = 0.2;
      const dots = dotGrid({ n: 7, spacing: 0.007 });
      const ref = dotPixels({ dots, lens: null, s, u, cam });
      const meas = dotPixels({ dots, lens: { P: O.rxToMatrix(rx), c: [0.003, -0.002] }, s, u, cam });
      const keys = [...dots.keys()];
      const Apx = fitAffineLocal(keys.map((k) => ref.get(k)), keys.map((k) => meas.get(k)));
      // Row vector of the reference lattice: dot (1,0) minus dot (0,0)
      const r0 = ref.get('0,0'), r1 = ref.get('1,0');
      const M = O.pixelAffineToViewFrame(Apx, [r1[0] - r0[0], r1[1] - r0[1]]);
      const got = O.matrixToRx(O.viewToTabo(O.powerFromMagnification(M, s, u), 'examiner'));
      assertRxEqual(got, rx, 1e-6, 1e-3);
    }
  }
});

test('viewToTabo mirrors the axis for the wearer viewpoint', () => {
  const P = O.rxToMatrix({ sph: -1, cyl: -1, axis: 30 });
  const got = O.matrixToRx(O.viewToTabo(P, 'wearer'));
  close(got.axis, 150, 1e-9);
  close(O.matrixToRx(O.viewToTabo(P, 'examiner')).axis, 30, 1e-9);
});

test('focus method: scalar inverse and independent image-distance check', () => {
  for (const F of [-8, -5, -2.25, 0, 1.5, 3]) {
    for (const s of [0, 0.008, 0.015]) {
      for (const u of [0.3, 0.5, 1.0, Infinity]) {
        const FD = O.focusDemand(F, s, u);
        close(O.powerFromFocusDemand(FD, s, u), F, 1e-9);
        // Independent check: the lens images the target at distance l' (from the lens);
        // the camera must focus at (s − l') in front of it.
        if (Number.isFinite(u)) {
          const Lp = -1 / u + F;
          if (Math.abs(Lp) > 1e-9) {
            const lp = 1 / Lp;
            const camDist = s - lp;     // positive = in front of the camera
            if (camDist > 0) close(FD, 1 / camDist, 1e-9);
          }
        }
      }
    }
  }
  // With the lens touching the camera (s = 0) the power is just the change in focus reading.
  close(O.powerFromFocusDemand(2 + 3, 0, 0.5), -3, 1e-12);
});

test('focus method: matrix version agrees with the scalar one along principal meridians', () => {
  const rx = { sph: -2, cyl: -1.5, axis: 20 };
  const P = O.rxToMatrix(rx);
  const s = 0.012, u = 0.5;
  const Dcam = O.focusDemandMatrix(P, s, u);
  const back = O.powerMatrixFromFocusDemandMatrix(Dcam, s, u);
  assertRxEqual(O.matrixToRx(back), rx, 1e-9, 1e-6);
  // Principal meridians: the axis meridian carries S, the perpendicular one S + C.
  const ax = rx.axis * O.DEG;
  const n1 = [Math.cos(ax), Math.sin(ax)], n2 = [-Math.sin(ax), Math.cos(ax)];
  const q = (A, n) => n[0] * (A[0] * n[0] + A[1] * n[1]) + n[1] * (A[2] * n[0] + A[3] * n[1]);
  close(q(Dcam, n1), O.focusDemand(rx.sph, s, u), 1e-9);
  close(q(Dcam, n2), O.focusDemand(rx.sph + rx.cyl, s, u), 1e-9);
});

test('fitPowerVector recovers meridional power profile', () => {
  const pv = O.rxToPowerVector({ sph: -1.75, cyl: -1.25, axis: 70 });
  const samples = [];
  for (let k = 0; k < 8; k++) {
    const th = (k * Math.PI) / 8;
    samples.push({ theta: th, value: pv.M + pv.J0 * Math.cos(2 * th) + pv.J45 * Math.sin(2 * th) });
  }
  const fit = O.fitPowerVector(samples);
  close(fit.M, pv.M, 1e-9); close(fit.J0, pv.J0, 1e-9); close(fit.J45, pv.J45, 1e-9);
  assert.ok(fit.rms < 1e-9);
  // The curvital power in direction θ is S + C·sin²(θ − α): check one value.
  const th = 10 * O.DEG;
  const curv = -1.75 + -1.25 * Math.sin(th - 70 * O.DEG) ** 2;
  close(pv.M + pv.J0 * Math.cos(2 * th) + pv.J45 * Math.sin(2 * th), curv, 1e-12);
});

test('measurable ranges', () => {
  // Typical phone: focus from 0.2 D (5 m) to 10 D (10 cm); target 50 cm; lens 1 cm from camera.
  const r = O.focusMeasurableRange({ dMin: 0.2, dMax: 10, s: 0.01, u: 0.49 });
  assert.ok(r.minF < -7 && r.minF > -9, `minF ${r.minF}`);
  assert.ok(r.maxF > 1.3 && r.maxF < 1.9, `maxF ${r.maxF}`);
  close(O.patternMaxPlus(0.2), 4.75, 1e-12);
});

test('robust summary rejects an outlier frame', () => {
  const base = O.rxToMatrix({ sph: -2, cyl: -0.5, axis: 90 });
  const list = Array.from({ length: 12 }, (_, i) => O.add(base, [0.01 * Math.sin(i), 0, 0, 0.01 * Math.cos(i)]));
  list.push(O.rxToMatrix({ sph: 1, cyl: 0, axis: 180 }));
  const sum = O.robustSummarize(list);
  assert.equal(sum.rejected, 1);
  assertRxEqual(O.matrixToRx(sum.P), { sph: -2, cyl: -0.5, axis: 90 }, 0.02, 2);
});
