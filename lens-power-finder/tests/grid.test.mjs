import test from 'node:test';
import assert from 'node:assert/strict';
import * as O from '../js/optics.js';
import { detectDots, findGrid, fitGridToGrid, averageGrids, fitAffine } from '../js/grid.js';
import { makeCamera, render } from './synth.mjs';

const axisDiff = (a, b) => { const d = Math.abs(((a - b) % 180 + 180) % 180); return Math.min(d, 180 - d); };

// A 480x480 centre crop of a 1080p phone frame (main camera: f ≈ 1500 px).
const cam = (roll = 0) => makeCamera({ width: 480, height: 480, fpx: 1500, roll });
const GRID = { n: 7, spacing: 0.008, center: [0, 0], dotR: 0.0016 };

function measure({ rx, s = 0.2, u = 0.2, roll = 0, c = [0, 0], lensCenter = [0, 0], noise = 2, blur = 0.7, seed = 3, grid = GRID, apertureR = 0.022 }) {
  const camera = cam(roll);
  const refImg = render({ cam: camera, s, u, lens: null, grid, noise, blurSigmaPx: blur, seed });
  const lensImg = render({ cam: camera, s, u, lens: { P: O.rxToMatrix(rx), c }, lensCenter, apertureR, grid, noise, blurSigmaPx: blur, seed: seed + 1 });
  const g0 = findGrid(detectDots(refImg, camera.width, camera.height));
  const g1 = findGrid(detectDots(lensImg, camera.width, camera.height));
  assert.ok(g0.ok, `reference grid: ${g0.reason}`);
  assert.ok(g1.ok, `lens grid: ${g1.reason}`);
  const fit = fitGridToGrid(g0.cells, g1.cells);
  const M = O.pixelAffineToViewFrame(fit.A, g0.b1);
  const P = O.viewToTabo(O.powerFromMagnification(M, s, u), 'examiner');
  return { rx: O.matrixToRx(P), fit, g0, g1 };
}

test('reference grid: 49 dots, canonical indices, sub-pixel accuracy', () => {
  const camera = cam(0);
  const img = render({ cam: camera, s: 0.2, u: 0.2, lens: null, grid: GRID, noise: 2, blurSigmaPx: 0.7 });
  const g = findGrid(detectDots(img, camera.width, camera.height));
  assert.ok(g.ok, g.reason);
  assert.equal(g.count, 49);
  assert.ok(g.cells.has('0,0') && g.cells.has('-3,-3') && g.cells.has('3,3'));
  // Truth: dot (i,j) projects to (cx + f·i·a/D, cy + f·j·a/D) with D = 0.4 m and a = 8 mm.
  const step = (1500 * 0.008) / 0.4;
  let worst = 0;
  for (const [k, p] of g.cells) {
    const [i, j] = k.split(',').map(Number);
    const ex = 240 + i * step, ey = 240 + j * step;
    worst = Math.max(worst, Math.hypot(p.x - ex, p.y - ey));
  }
  assert.ok(worst < 0.25, `worst centroid error ${worst.toFixed(3)} px`);
  // Row vector points right, column vector points down.
  assert.ok(g.b1[0] > 25 && Math.abs(g.b1[1]) < 1);
  assert.ok(g.b2[1] > 25 && Math.abs(g.b2[0]) < 1);
});

const CASES = [
  { rx: { sph: -2.0, cyl: 0, axis: 180 } },
  { rx: { sph: 2.5, cyl: 0, axis: 180 } },
  { rx: { sph: -3.25, cyl: -1.5, axis: 30 }, roll: 3 * O.DEG },
  { rx: { sph: 1.0, cyl: -2.0, axis: 135 }, c: [0.002, -0.001] },
  { rx: { sph: -6.0, cyl: -0.75, axis: 90 }, roll: -5 * O.DEG },
  { rx: { sph: 0.5, cyl: -1.25, axis: 12 }, c: [-0.003, 0.002], lensCenter: [0.002, 0] },
  { rx: { sph: 3.5, cyl: -0.5, axis: 170 } },
  // Narrow frame (30 mm tall lens): the magnified grid is partly hidden, and the marker keeps the indices right.
  { rx: { sph: 3.0, cyl: -1.0, axis: 60 }, apertureR: 0.015, minHidden: 1 },
  // Finer target (5 mm pitch, 1 mm dots), as recommended for strong plus lenses.
  { rx: { sph: 4.0, cyl: -0.75, axis: 100 }, grid: { n: 7, spacing: 0.005, center: [0, 0], dotR: 0.001, markerScale: 1.6 } },
  { rx: { sph: -7.5, cyl: -1.0, axis: 5 }, grid: { n: 7, spacing: 0.005, center: [0, 0], dotR: 0.001, markerScale: 1.6 } },
];

for (const cse of CASES) {
  const { sph, cyl, axis } = cse.rx;
  test(`full image pipeline recovers ${O.fmtD(sph)} ${O.fmtD(cyl)} x ${axis}`, () => {
    const { rx, fit, g1 } = measure(cse);
    if (cse.minHidden) assert.ok(g1.count <= 49 - cse.minHidden, `expected some dots hidden by the frame, saw ${g1.count}`);
    const tol = 0.06;
    assert.ok(Math.abs(rx.sph - sph) < tol, `sph ${rx.sph.toFixed(3)} vs ${sph}`);
    assert.ok(Math.abs(rx.cyl - cyl) < tol, `cyl ${rx.cyl.toFixed(3)} vs ${cyl}`);
    if (Math.abs(cyl) >= 0.5) assert.ok(axisDiff(rx.axis, axis) < 2.5, `axis ${rx.axis.toFixed(1)} vs ${axis}`);
    assert.ok(fit.rms < 0.35, `affine residual ${fit.rms.toFixed(3)} px`);
  });
}

test('grid without a marker still works when fully visible', () => {
  const { rx, g0 } = measure({ rx: { sph: -1.5, cyl: -0.5, axis: 80 }, grid: { ...GRID, markerScale: 1 } });
  assert.equal(g0.hasMarker, false);
  assert.ok(Math.abs(rx.sph + 1.5) < 0.06 && Math.abs(rx.cyl + 0.5) < 0.06, JSON.stringify(rx));
});

test('averaging reference frames reduces jitter', () => {
  const camera = cam(0);
  const grids = [1, 2, 3, 4].map((seed) =>
    findGrid(detectDots(render({ cam: camera, s: 0.2, u: 0.2, lens: null, grid: GRID, noise: 4, seed }), 480, 480)));
  grids.forEach((g) => assert.ok(g.ok, g.reason));
  const avg = averageGrids(grids);
  assert.equal(avg.cells.size, 49);
  assert.ok(avg.jitterPx < 0.2, `jitter ${avg.jitterPx}`);
});

test('fitAffine recovers a known transform exactly', () => {
  const A = [1.1, -0.05, 0.08, 0.93], t = [3.5, -7.25];
  const src = [[0, 0], [10, 0], [0, 10], [7, 3], [-4, 9]];
  const dst = src.map(([x, y]) => [A[0] * x + A[1] * y + t[0], A[2] * x + A[3] * y + t[1]]);
  const f = fitAffine(src, dst);
  f.A.forEach((v, i) => assert.ok(Math.abs(v - A[i]) < 1e-12));
  assert.ok(Math.abs(f.t[0] - t[0]) < 1e-9 && Math.abs(f.t[1] - t[1]) < 1e-9);
});

test('no grid in an empty image is reported, not hallucinated', () => {
  const img = new Uint8ClampedArray(480 * 480).fill(200);
  const g = findGrid(detectDots(img, 480, 480));
  assert.equal(g.ok, false);
});
