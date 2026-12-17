import test from 'node:test';
import assert from 'node:assert/strict';
import * as O from '../js/optics.js';
import { orientationEnergy, findPeak, planCoarse, planFine, analyzeSweep, computeFocusRx, focusCalibration, binToViewAngle } from '../js/focus.js';
import { renderSiemensStar, defocusCovariancePx, blurAnisotropic, mulberry32, gaussian } from '../js/sim.js';

const axisDiff = (a, b) => { const d = Math.abs(((a - b) % 180 + 180) % 180); return Math.min(d, 180 - d); };

// Virtual phone camera: f ≈ 1500 px, pupil 3 mm. Calibration offset +0.15 D, plus a
// little astigmatism of its own (J0 = 0.06 D). The baseline sweep must cancel both.
const W = 136, H = 136, ROI = { x: 4, y: 4, w: 128, h: 128 };
const STAR = renderSiemensStar({ width: W, height: H, radiusPx: 66, spokes: 24 });
const CAM = { fpx: 1500, aperture: 0.003, offsetD: 0.15, scaleD: 1, ownAstig: [0.06, 0, 0, -0.06] };

function sweep(DcamView, plan, seed, cam = CAM) {
  const rnd = mulberry32(seed);
  return plan.map((d) => {
    // The camera reports d but is really focused at (d − offset) / scale.
    const trueFocus = (d - cam.offsetD) / cam.scaleD;
    const Sigma = defocusCovariancePx(O.add(DcamView, cam.ownAstig), trueFocus, cam.aperture, cam.fpx);
    const img = blurAnisotropic(STAR, W, H, Sigma, ROI);
    const g = new Uint8ClampedArray(W * H);
    for (let i = 0; i < W * H; i++) g[i] = img[i] + 1.5 * gaussian(rnd);
    return { d, ...orientationEnergy(g, W, H, ROI) };
  });
}

function fullMeasurement(DcamView, seed, cam = CAM) {
  const coarse = analyzeSweep(sweep(DcamView, planCoarse(0.2, 10, 0.25), seed, cam));
  const fine = planFine(coarse.perBin.map((p) => p.x), 0.2, 10);
  return analyzeSweep(sweep(DcamView, fine, seed + 100, cam));
}

test('bin angles map to view-frame meridians (y up)', () => {
  assert.equal(binToViewAngle(0, 8), 0);
  assert.ok(Math.abs(binToViewAngle(2, 8) - (135 * Math.PI) / 180) < 1e-12); // pixel 45° (down-right) = view 135°
  assert.ok(Math.abs(binToViewAngle(4, 8) - Math.PI / 2) < 1e-12);
});

test('findPeak locates a sampled Gaussian peak with sub-step accuracy', () => {
  const xs = planCoarse(0.2, 10, 0.25);
  for (const mu of [1.37, 4.02, 7.91]) {
    const ys = xs.map((x) => 0.2 + Math.exp(-((x - mu) ** 2) / (2 * 0.35 ** 2)));
    const p = findPeak(xs, ys);
    assert.ok(Math.abs(p.x - mu) < 0.03, `peak ${p.x} vs ${mu}`);
    assert.equal(p.edge, false);
  }
  const ys = xs.map((x) => x);           // monotonic, so the "peak" sits at the edge
  assert.equal(findPeak(xs, ys).edge, true);
});

const cases = [
  { rx: { sph: -2.5, cyl: 0, axis: 180 } },
  { rx: { sph: -4.0, cyl: -1.5, axis: 30 } },
  { rx: { sph: 1.0, cyl: -1.25, axis: 100 }, target: 0.33 },
];

for (const cse of cases) {
  test(`focus sweep with blur simulation recovers ${O.fmtD(cse.rx.sph)} ${O.fmtD(cse.rx.cyl)} x ${cse.rx.axis}`, () => {
    const targetDistance = cse.target ?? 0.5, s = 0.012, u = targetDistance - s;
    // The camera sits where the eye would be and looks through the BACK of the lens
    // (wearer view), which mirrors TABO left-right.
    const Ptabo = O.rxToMatrix(cse.rx);
    const Pview = O.viewToTabo(Ptabo, 'wearer');
    const baseline = fullMeasurement(O.scale(O.I2, 1 / targetDistance), 1);
    const lens = fullMeasurement(O.focusDemandMatrix(Pview, s, u), 2);
    const res = computeFocusRx({ baseline, lens, targetDistance, s, viewpoint: 'wearer' });
    assert.ok(res.ok, res.reason);
    close(res.cameraOffsetD, CAM.offsetD, 0.08, 'detected camera offset');
    close(res.rx.sph, cse.rx.sph, 0.12, 'sph');
    close(res.rx.cyl, cse.rx.cyl, 0.12, 'cyl');
    if (Math.abs(cse.rx.cyl) >= 1) assert.ok(axisDiff(res.rx.axis, cse.rx.axis) < 5, `axis ${res.rx.axis} vs ${cse.rx.axis}`);
  });
}

test('two baselines measure an uncalibrated focus scale (camera reports 1.15 × true dioptres)', () => {
  const cam = { ...CAM, scaleD: 1.15 };
  const rx = { sph: -4.0, cyl: -1.0, axis: 150 };
  const D = 0.5, s = 0.012;
  const Pview = O.viewToTabo(O.rxToMatrix(rx), 'wearer');
  const lens = fullMeasurement(O.focusDemandMatrix(Pview, s, D - s), 7, cam);
  const base = (dist, seed) => ({ an: fullMeasurement(O.scale(O.I2, 1 / dist), seed, cam), D: dist });

  // One baseline cannot see a scale error: the whole power is read 15 % too strong.
  const one = computeFocusRx({ calib: focusCalibration([base(D, 3)]), lens, targetDistance: D, s });
  assert.ok(one.ok && one.scaleMeasured === false);
  assert.ok(Math.abs(one.rx.sph - rx.sph) > 0.4, `single baseline unexpectedly accurate: ${one.rx.sph}`);

  // Baselines at 33 cm and 100 cm measure the scale; the lens sweep is at a third distance.
  const calib = focusCalibration([base(0.33, 4), base(1.0, 5)]);
  assert.ok(calib.scaleMeasured, 'scale should be measured');
  close(calib.scale, 1.15, 0.03, 'scale');
  const res = computeFocusRx({ calib, lens, targetDistance: D, s });
  assert.ok(res.ok, res.reason);
  close(res.rx.sph, rx.sph, 0.12, 'sph');
  close(res.rx.cyl, rx.cyl, 0.12, 'cyl');
  assert.ok(axisDiff(res.rx.axis, rx.axis) < 5, `axis ${res.rx.axis} vs ${rx.axis}`);
});

test('focusCalibration: one baseline assumes scale 1, rejects implausible or too-close pairs', () => {
  const flat = (x) => ({ overall: { x, edge: false }, perBin: [0, 1, 2].map((k) => ({ k, x: x + 0.01 * k, edge: k === 2 })) });
  const one = focusCalibration([{ an: flat(2.1), D: 0.5 }]);
  assert.equal(one.scale, 1);
  assert.equal(one.scaleMeasured, false);
  close(one.offsetOverall, 0.1, 1e-9, 'offset');
  assert.equal(one.offsets[2], null);                       // edge peak -> unusable orientation
  const near = focusCalibration([{ an: flat(2.1), D: 0.5 }, { an: flat(1.9), D: 0.55 }]);
  assert.equal(near.scaleMeasured, false);                  // 0.18 D apart: too close to measure a scale
  const fine = focusCalibration([{ an: flat(5), D: 0.25 }, { an: flat(1), D: 1.0 }]);
  assert.equal(fine.scaleMeasured, true);                   // implied scale 1.33 is plausible...
  close(fine.scale, 4 / 3, 1e-9, 'scale');
  close(fine.offsetOverall, 5 - (4 / 3) * 4, 1e-9, 'offset'); // a = reported − b·true = −0.333
  const wrong = focusCalibration([{ an: flat(9), D: 0.25 }, { an: flat(1), D: 1.0 }]);
  assert.equal(wrong.scaleMeasured, false);                 // ...but 2.67 means a wrong distance
  assert.ok(Math.abs(wrong.scaleRejected - 8 / 3) < 1e-9);
});

function close(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, `${msg}: expected ${b}, got ${a.toFixed(3)}`); }
