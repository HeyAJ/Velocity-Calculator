/**
 * sim.js: a virtual optical bench, shared by the unit tests, the in-app demo
 * mode and the browser end-to-end test.
 *
 * It simulates a phone camera (pinhole plus pixel grid, optional roll) and a thin
 * sphero-cylindrical spectacle lens with independent ray tracing:
 *     camera pixel -> ray slope α -> hits the lens at r = s·α -> deviated by −P(r − c)
 *     -> travels u -> lands on the target -> the analytic target is sampled there.
 * For the focus-sweep method it renders camera defocus blur. The blur ellipse is
 * the image of the camera aperture under the dioptric defocus matrix.
 */
import * as O from './optics.js';

export function makeCamera({ width = 1280, height = 720, fpx = 1000, cx, cy, roll = 0 } = {}) {
  return { width, height, fpx, cx: cx ?? width / 2, cy: cy ?? height / 2, roll };
}

/** World ray slope (view frame, y up) -> pixel (x right, y down). */
export function slopeToPixel(alphaWorld, cam) {
  // The camera body is rolled CCW by `roll`, so world directions appear rotated by −roll.
  const a = O.apply(O.rot(-cam.roll), alphaWorld);
  return [cam.cx + cam.fpx * a[0], cam.cy - cam.fpx * a[1]];
}
export function pixelToSlope(px, py, cam) {
  const a = [(px - cam.cx) / cam.fpx, -(py - cam.cy) / cam.fpx];
  return O.apply(O.rot(cam.roll), a);
}

/** Target dot centres in metres (world frame, rows horizontal). Keys are "i,j", with j increasing DOWNWARD. */
export function dotGrid({ n = 7, spacing = 0.008, center = [0, 0] } = {}) {
  const h = (n - 1) / 2;
  const dots = new Map();
  for (let j = -h; j <= h; j++) {
    for (let i = -h; i <= h; i++) dots.set(`${i},${j}`, [center[0] + i * spacing, center[1] - j * spacing]);
  }
  return dots;
}

/**
 * Exact paraxial image slope of target point rt seen through the lens.
 * The ray satisfies rt = (s + u)·α − u·P·(s·α − c), so
 *     [(s + u)·I − s·u·P]·α = rt − u·P·c
 */
export function slopeOfTargetPoint(rt, { P = [0, 0, 0, 0], s, u, c = [0, 0] }) {
  const A = O.sub(O.scale(O.I2, s + u), O.scale(P, s * u));
  const Pc = O.apply(P, c);
  return O.apply(O.inv(A), [rt[0] - u * Pc[0], rt[1] - u * Pc[1]]);
}

/** Analytic pixel positions of all dots (no rendering), for testing the math alone. */
export function dotPixels({ dots, lens, s, u, cam }) {
  const out = new Map();
  for (const [k, rt] of dots) out.set(k, slopeToPixel(slopeOfTargetPoint(rt, { ...(lens || {}), s, u }), cam));
  return out;
}

/**
 * Render a grayscale image (Uint8ClampedArray, w*h) of the dot-grid target seen
 * through the lens. The lens has a circular aperture of radius `apertureR`
 * (metres) centred at lensCenter. Outside it rays pass straight and a dark
 * frame rim of width `rimW` is drawn. Set `roi` to render only a sub-rectangle;
 * the rest is filled with `white`.
 */
export function renderDotTarget({
  cam, s, u,
  lens = null,                    // { P, c } in the camera VIEW frame, or null (no glasses)
  lensCenter = [0, 0], apertureR = 0.022, rimW = 0.003,
  grid = { n: 7, spacing: 0.008, center: [0, 0], dotR: 0.0016, markerScale: 1.6 },
  white = 232, black = 28, noise = 2.0, supersample = 3, seed = 1,
  blurSigmaPx = 0.6, roi = null,
}) {
  const { width: w, height: h } = cam;
  const img = new Float32Array(w * h).fill(white);
  const half = (grid.n - 1) / 2;
  const sp = grid.spacing, r2 = grid.dotR * grid.dotR;
  const rm2 = (grid.dotR * (grid.markerScale ?? 1.6)) ** 2;
  const D = s + u;
  const ss = supersample;
  const X0 = roi ? roi.x : 0, Y0 = roi ? roi.y : 0, X1 = roi ? roi.x + roi.w : w, Y1 = roi ? roi.y + roi.h : h;
  for (let py = Y0; py < Y1; py++) {
    for (let px = X0; px < X1; px++) {
      let acc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const a = pixelToSlope(px + (sx + 0.5) / ss - 0.5, py + (sy + 0.5) / ss - 0.5, cam);
          const rl0 = s * a[0], rl1 = s * a[1];
          const dl = Math.hypot(rl0 - lensCenter[0], rl1 - lensCenter[1]);
          let t0, t1;
          if (lens && dl <= apertureR) {
            const c = lens.c || [0, 0];
            const dx = rl0 - c[0], dy = rl1 - c[1];
            const a0 = a[0] - (lens.P[0] * dx + lens.P[1] * dy);
            const a1 = a[1] - (lens.P[2] * dx + lens.P[3] * dy);
            t0 = rl0 + u * a0; t1 = rl1 + u * a1;
          } else if (lens && dl <= apertureR + rimW) {
            acc += black * 0.6;          // spectacle frame rim
            continue;
          } else {
            t0 = D * a[0]; t1 = D * a[1];
          }
          const i = Math.round((t0 - grid.center[0]) / sp), j = Math.round(-(t1 - grid.center[1]) / sp);
          let v = white;
          if (Math.abs(i) <= half && Math.abs(j) <= half) {
            const ddx = t0 - (grid.center[0] + i * sp), ddy = t1 - (grid.center[1] - j * sp);
            if (ddx * ddx + ddy * ddy <= (i === 0 && j === 0 ? rm2 : r2)) v = black;
          }
          acc += v;
        }
      }
      img[py * w + px] = acc / (ss * ss);
    }
  }
  return finish(img, w, h, blurSigmaPx, noise, seed);
}

/** Siemens star (black and white sectors) seen straight on, as a Float32Array in [black, white]. */
export function renderSiemensStar({ width, height, cx = width / 2, cy = height / 2, radiusPx, spokes = 36, white = 232, black = 28, supersample = 3 }) {
  const img = new Float32Array(width * height);
  const ss = supersample;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const dx = x + (sx + 0.5) / ss - 0.5 - cx, dy = y + (sy + 0.5) / ss - 0.5 - cy;
          const r = Math.hypot(dx, dy);
          if (r > radiusPx) { acc += white; continue; }
          const ang = Math.atan2(dy, dx);
          const k = Math.floor(((ang + Math.PI) / (2 * Math.PI)) * 2 * spokes);
          acc += k % 2 ? black : white;
        }
      }
      img[y * width + x] = acc / (ss * ss);
    }
  }
  return img;
}

/**
 * Covariance (pixel², PIXEL frame with y down) of the camera's defocus blur.
 *  Dcam:   focus-demand matrix of the incoming light (view frame), dioptres
 *  focusD: dioptres the camera is currently focused at
 *  apertureM: entrance-pupil diameter (metres); fpx: focal length in pixels
 * A uniform disk pupil of radius a has covariance (a²/4)·I. A pupil point x
 * lands at angle Δ·x with Δ = focusD·I − Dcam. So Σ = fpx²·(A²/16)·Δ².
 */
export function defocusCovariancePx(Dcam, focusD, apertureM, fpx, sigma0 = 0.5) {
  const Delta = O.sub(O.scale(O.I2, focusD), Dcam);
  const S = O.scale(O.mul(Delta, Delta), (fpx * fpx * apertureM * apertureM) / 16);
  // view (y up) -> pixel (y down): conjugate with diag(1, −1), which flips the off-diagonal sign.
  return [S[0] + sigma0 * sigma0, -S[1], -S[2], S[3] + sigma0 * sigma0];
}

/**
 * Convolve `src` with an anisotropic Gaussian (covariance Sigma in px²) inside roi.
 * Direct 2-D convolution, fine for small ROIs.
 */
export function blurAnisotropic(src, w, h, Sigma, roi) {
  const out = new Float32Array(src);
  const det = Sigma[0] * Sigma[3] - Sigma[1] * Sigma[2];
  const iS = [Sigma[3] / det, -Sigma[1] / det, -Sigma[2] / det, Sigma[0] / det];
  const R = Math.min(25, Math.ceil(3 * Math.sqrt(Math.max(Sigma[0], Sigma[3]))) + 1);
  const kern = [];
  let ksum = 0;
  // Integrate the Gaussian over each pixel's area (4×4 sub-samples), as a sensor pixel does.
  // Point-sampling a sub-pixel kernel distorts its shape differently at different angles,
  // which would fake an orientation-dependent cylinder error.
  const SS = 4;
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      let v = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = dx + (sx + 0.5) / SS - 0.5, py = dy + (sy + 0.5) / SS - 0.5;
          const q = px * px * iS[0] + px * py * (iS[1] + iS[2]) + py * py * iS[3];
          if (q <= 9) v += Math.exp(-0.5 * q);
        }
      }
      if (v > 0) { kern.push(dx, dy, v); ksum += v; }
    }
  }
  for (let k = 2; k < kern.length; k += 3) kern[k] /= ksum;
  const x0 = roi.x, y0 = roi.y, x1 = roi.x + roi.w, y1 = roi.y + roi.h;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      let a = 0;
      for (let k = 0; k < kern.length; k += 3) {
        const xx = Math.min(w - 1, Math.max(0, x + kern[k])), yy = Math.min(h - 1, Math.max(0, y + kern[k + 1]));
        a += kern[k + 2] * src[yy * w + xx];
      }
      out[y * w + x] = a;
    }
  }
  return out;
}

export function finish(img, w, h, blurSigmaPx, noise, seed) {
  const blurred = blurSigmaPx > 0 ? gaussianBlur(img, w, h, blurSigmaPx) : img;
  const rnd = mulberry32(seed);
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) out[i] = blurred[i] + (noise ? noise * gaussian(rnd) : 0);
  return out;
}

export function gaussianBlur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const k = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) a += k[i + r] * src[y * w + Math.min(w - 1, Math.max(0, x + i))];
      tmp[y * w + x] = a;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) a += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
      out[y * w + x] = a;
    }
  }
  return out;
}

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function gaussian(rnd) {
  let u = 0, v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
