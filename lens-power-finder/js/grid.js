/**
 * grid.js: find the dot-grid target in a grayscale image with sub-pixel accuracy,
 * index every dot on its lattice (i, j), and fit affine maps between two views.
 * Pure functions with no DOM; they work on Uint8ClampedArray grayscale images.
 *
 * Pipeline: local-mean (adaptive) threshold -> connected components ->
 * contrast-weighted centroids -> lattice basis from nearest neighbours ->
 * iterative lattice growth with least-squares refits -> canonical indices
 * centred on the middle dot.
 */

/** RGBA (canvas ImageData.data) -> 8-bit luma. */
export function rgbaToGray(rgba, w, h, out = new Uint8ClampedArray(w * h)) {
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    out[i] = (77 * rgba[j] + 150 * rgba[j + 1] + 29 * rgba[j + 2]) >> 8;
  }
  return out;
}

function integralImage(gray, w, h) {
  const W = w + 1;
  const ii = new Int32Array(W * (h + 1)); // safe up to 8.4 Mpx of 8-bit data
  for (let y = 0; y < h; y++) {
    let row = 0;
    const o = (y + 1) * W, p = y * W, g = y * w;
    for (let x = 0; x < w; x++) {
      row += gray[g + x];
      ii[o + x + 1] = ii[p + x + 1] + row;
    }
  }
  return ii;
}

/**
 * Detect dark round blobs on a lighter background.
 * Returns [{x, y, area, bw, bh, contrast}] with x and y the sub-pixel centroid.
 */
export function detectDots(gray, w, h, opts = {}) {
  const r = opts.windowRadius ?? Math.max(8, Math.round(Math.min(w, h) / 14));
  const k = opts.darkFraction ?? 0.22;     // pixel must be darker than (1 − k)·local mean
  const minDelta = opts.minDelta ?? 14;    // ...and at least this many grey levels darker
  const minArea = opts.minArea ?? 6;
  const maxArea = opts.maxArea ?? Math.round(w * h * 0.01);
  const N = w * h;
  const ii = integralImage(gray, w, h);
  const W = w + 1;
  const bg = new Float32Array(N);
  const mask = new Uint8Array(N);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const ry0 = y0 * W, ry1 = y1 * W;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const m = (ii[ry1 + x1] - ii[ry0 + x1] - ii[ry1 + x0] + ii[ry0 + x0]) / ((x1 - x0) * (y1 - y0));
      const idx = y * w + x;
      bg[idx] = m;
      const g = gray[idx];
      if (g < m * (1 - k) && g < m - minDelta) mask[idx] = 1;
    }
  }

  const label = new Int32Array(N);
  const stack = new Int32Array(N);
  const blobs = [];
  let next = 1;
  for (let start = 0; start < N; start++) {
    if (!mask[start] || label[start]) continue;
    const id = next++;
    let sp = 0;
    stack[sp++] = start;
    label[start] = id;
    let area = 0, minx = w, maxx = -1, miny = h, maxy = -1;
    while (sp) {
      const p = stack[--sp];
      const py = (p / w) | 0, px = p - py * w;
      area++;
      if (px < minx) minx = px;
      if (px > maxx) maxx = px;
      if (py < miny) miny = py;
      if (py > maxy) maxy = py;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = py + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = px + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !label[q]) { label[q] = id; stack[sp++] = q; }
        }
      }
    }
    if (area < minArea || area > maxArea) continue;
    if (minx <= 0 || miny <= 0 || maxx >= w - 1 || maxy >= h - 1) continue;
    const bw = maxx - minx + 1, bh = maxy - miny + 1;
    if (Math.max(bw, bh) / Math.min(bw, bh) > 3.5) continue;
    if (area / (bw * bh) < 0.35) continue;

    // Contrast-weighted centroid over a slightly padded box. Soft anti-aliased edge
    // pixels count with partial weight. Pixels of other blobs are excluded.
    const pad = Math.max(1, Math.round(0.25 * Math.max(bw, bh)));
    const X0 = Math.max(0, minx - pad), X1 = Math.min(w - 1, maxx + pad);
    const Y0 = Math.max(0, miny - pad), Y1 = Math.min(h - 1, maxy + pad);
    let sw = 0, sx = 0, sy = 0;
    for (let y = Y0; y <= Y1; y++) {
      for (let x = X0; x <= X1; x++) {
        const q = y * w + x;
        const lq = label[q];
        if (lq !== 0 && lq !== id) continue;
        const wt = bg[q] - gray[q];
        if (wt <= 0) continue;
        sw += wt; sx += wt * x; sy += wt * y;
      }
    }
    if (sw <= 0) continue;
    blobs.push({ x: sx / sw, y: sy / sw, area, bw, bh, contrast: sw / area });
  }
  return blobs;
}

const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });

/** Least squares p = O + i·b1 + j·b2 over assigned cells. Returns {O, b1, b2, rms}. */
function fitLattice(cells) {
  // Regressors [1, i, j]: solve the normal equations once for x and once for y.
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], bx = [0, 0, 0], by = [0, 0, 0];
  for (const c of cells) {
    const v = [1, c.i, c.j];
    for (let a = 0; a < 3; a++) {
      bx[a] += v[a] * c.x; by[a] += v[a] * c.y;
      for (let b = 0; b < 3; b++) A[3 * a + b] += v[a] * v[b];
    }
  }
  const sx = solve3(A, bx), sy = solve3(A, by);
  if (!sx || !sy) return null;
  const O = [sx[0], sy[0]], b1 = [sx[1], sy[1]], b2 = [sx[2], sy[2]];
  let ss = 0;
  for (const c of cells) {
    const ex = O[0] + c.i * b1[0] + c.j * b2[0] - c.x;
    const ey = O[1] + c.i * b1[1] + c.j * b2[1] - c.y;
    ss += ex * ex + ey * ey;
  }
  return { O, b1, b2, rms: Math.sqrt(ss / Math.max(1, cells.length)) };
}

function solve3(A, b) {
  const m = [[A[0], A[1], A[2], b[0]], [A[3], A[4], A[5], b[1]], [A[6], A[7], A[8], b[2]]];
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-12) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

/**
 * Find the dot lattice among the blobs. The target's middle dot is a larger
 * "marker" dot. It anchors the indices, so the grid may be partly hidden (for
 * example by the spectacle frame when a plus lens magnifies the pattern).
 * Without a marker the whole n×n grid must be visible.
 *
 * Returns { ok, cells: Map("i,j" -> {x,y,area}), b1, b2, O, rms, count, hasMarker }.
 * Indices are canonical: (0,0) is the marker (middle) dot, i grows to the RIGHT
 * along rows and j grows DOWNWARD in the image.
 */
export function findGrid(blobs, opts = {}) {
  const n = opts.n ?? 7;
  const minDots = opts.minDots ?? 12;
  if (blobs.length < minDots) return fail(`only ${blobs.length} dots found`, { nDetected: blobs.length });

  // 1) Dominant blob size: the area with the most similar-sized companions.
  let A0 = 0, bestCount = -1;
  for (const b of blobs) {
    let c = 0;
    for (const o of blobs) if (o.area <= b.area * 1.6 && o.area >= b.area / 1.6) c++;
    if (c > bestCount) { bestCount = c; A0 = b.area; }
  }
  // Keep generously larger blobs too, so the marker (about 2.6× the area) survives.
  const pts = blobs.filter((b) => b.area >= A0 / 2 && b.area <= A0 * 4.5);
  if (pts.length < minDots) return fail('dots have inconsistent sizes', { nDetected: pts.length });

  // 2) Origin: the first blob, nearest the median centre outward, whose 4 nearest
  //    neighbours look like a lattice cross (two ± pairs at similar distances).
  const med = (arr) => { const a = [...arr].sort((x, y) => x - y); return a[a.length >> 1]; };
  const cx = opts.center ? opts.center[0] : med(pts.map((p) => p.x));
  const cy = opts.center ? opts.center[1] : med(pts.map((p) => p.y));
  const order = [...pts].sort((a, b) => ((a.x - cx) ** 2 + (a.y - cy) ** 2) - ((b.x - cx) ** 2 + (b.y - cy) ** 2));
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
  let origin = null, b1 = null, b2 = null;
  for (const cand0 of order.slice(0, 12)) {
    const nb = pts.filter((p) => p !== cand0)
      .map((p) => ({ v: [p.x - cand0.x, p.y - cand0.y], d: Math.hypot(p.x - cand0.x, p.y - cand0.y) }))
      .sort((a, b) => a.d - b.d).slice(0, 4);
    if (nb.length < 4 || nb[3].d > 1.9 * nb[0].d) continue;
    // Opposite pairs must cancel: v_a + v_b ≈ 0 for two disjoint pairs.
    const sumsOk = nb.every((q) => nb.some((r) => r !== q && Math.hypot(q.v[0] + r.v[0], q.v[1] + r.v[1]) < 0.3 * q.d));
    if (!sumsOk) continue;
    const r1 = nb.reduce((a, b) => (b.v[0] > a.v[0] ? b : a));
    const c2 = nb.filter((q) => q !== r1 && Math.abs(cross(r1.v, q.v)) > 0.3 * r1.d * q.d);
    if (!c2.length) continue;
    const r2 = c2.reduce((a, b) => (b.v[1] > a.v[1] ? b : a));
    origin = cand0; b1 = r1.v; b2 = r2.v[1] < 0 ? [-r2.v[0], -r2.v[1]] : r2.v;
    break;
  }
  if (!origin) return fail('no regular dot neighbourhood found');

  // 4) Grow the lattice outward, refitting O, b1, b2 at every ring.
  let lat = { O: [origin.x, origin.y], b1, b2, rms: 0 };
  let cells = [];
  const tolFrac = opts.tolerance ?? 0.3;
  for (let ring = 1; ring <= n; ring++) {
    const B = [lat.b1[0], lat.b2[0], lat.b1[1], lat.b2[1]];
    const d = B[0] * B[3] - B[1] * B[2];
    if (Math.abs(d) < 1e-9) return fail('degenerate lattice');
    const Bi = [B[3] / d, -B[1] / d, -B[2] / d, B[0] / d];
    const step = Math.min(Math.hypot(...lat.b1), Math.hypot(...lat.b2));
    const byCell = new Map();
    for (const p of pts) {
      const dx = p.x - lat.O[0], dy = p.y - lat.O[1];
      const i = Math.round(Bi[0] * dx + Bi[1] * dy), j = Math.round(Bi[2] * dx + Bi[3] * dy);
      if (Math.max(Math.abs(i), Math.abs(j)) > ring) continue;
      const ex = lat.O[0] + i * lat.b1[0] + j * lat.b2[0] - p.x;
      const ey = lat.O[1] + i * lat.b1[1] + j * lat.b2[1] - p.y;
      const err = Math.hypot(ex, ey);
      if (err > tolFrac * step) continue;
      const key = `${i},${j}`;
      const prev = byCell.get(key);
      if (!prev || err < prev.err) byCell.set(key, { i, j, x: p.x, y: p.y, area: p.area, err });
    }
    cells = [...byCell.values()];
    if (cells.length < 5) return fail('lattice did not grow');
    const fit = fitLattice(cells);
    if (!fit) return fail('lattice fit failed');
    lat = fit;
  }

  // 5) Anchor the indices on the marker dot (the one clearly larger dot).
  const areas = cells.map((c) => c.area).sort((a, b) => a - b);
  const Am = areas[areas.length >> 1];
  const markers = cells.filter((c) => c.area > 1.7 * Am);
  let ci, cj, hasMarker = false;
  if (markers.length === 1) {
    ci = markers[0].i; cj = markers[0].j; hasMarker = true;
  } else if (markers.length === 0) {
    // No marker: fall back to the old rule that the whole n × n grid must be visible.
    let imin = Infinity, imax = -Infinity, jmin = Infinity, jmax = -Infinity;
    for (const c of cells) {
      imin = Math.min(imin, c.i); imax = Math.max(imax, c.i);
      jmin = Math.min(jmin, c.j); jmax = Math.max(jmax, c.j);
    }
    if (imax - imin !== n - 1 || jmax - jmin !== n - 1) {
      return fail(`centre marker not visible and lattice is ${imax - imin + 1}×${jmax - jmin + 1}, not ${n}×${n}`, { nDetected: cells.length });
    }
    ci = (imin + imax) / 2; cj = (jmin + jmax) / 2;
  } else {
    return fail('more than one marker-sized dot (glare or clutter?)', { nDetected: cells.length });
  }

  // 6) Drop dots that are clipped (for example by the frame rim) or merged: their
  //    area is far from the typical dot, so their centroid is unreliable.
  const out = new Map();
  for (const c of cells) {
    const isMarker = hasMarker && c.i === ci && c.j === cj;
    if (!isMarker && (c.area < 0.6 * Am || c.area > 1.6 * Am)) continue;
    out.set(`${c.i - ci},${c.j - cj}`, { x: c.x, y: c.y, area: c.area });
  }
  let spanI = 0, spanJ = 0;
  { const is = [...out.keys()].map((k) => +k.split(',')[0]), js = [...out.keys()].map((k) => +k.split(',')[1]);
    spanI = Math.max(...is) - Math.min(...is); spanJ = Math.max(...js) - Math.min(...js); }
  if (out.size < minDots || spanI < 2 || spanJ < 2) {
    return fail(`only ${out.size} usable grid dots`, { nDetected: out.size });
  }
  const O = [lat.O[0] + ci * lat.b1[0] + cj * lat.b2[0], lat.O[1] + ci * lat.b1[1] + cj * lat.b2[1]];
  return { ok: true, cells: out, b1: lat.b1, b2: lat.b2, O, rms: lat.rms, count: out.size, hasMarker, nDetected: blobs.length };
}

/**
 * Least-squares affine map dst ≈ A·src + t. Points are [x, y] arrays.
 * Returns { A: [a, b, c, d] (row-major), t: [tx, ty], rms, n }.
 */
export function fitAffine(src, dst) {
  const n = src.length;
  if (n < 3) throw new Error('need at least 3 point pairs');
  let mx = 0, my = 0, nx = 0, ny = 0;
  for (let i = 0; i < n; i++) { mx += src[i][0]; my += src[i][1]; nx += dst[i][0]; ny += dst[i][1]; }
  mx /= n; my /= n; nx /= n; ny /= n;
  let sxx = 0, sxy = 0, syy = 0, xX = 0, yX = 0, xY = 0, yY = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx, y = src[i][1] - my, X = dst[i][0] - nx, Y = dst[i][1] - ny;
    sxx += x * x; sxy += x * y; syy += y * y;
    xX += x * X; yX += y * X; xY += x * Y; yY += y * Y;
  }
  const d = sxx * syy - sxy * sxy;
  if (Math.abs(d) < 1e-12) throw new Error('degenerate point set');
  const a = (xX * syy - yX * sxy) / d, b = (yX * sxx - xX * sxy) / d;
  const c = (xY * syy - yY * sxy) / d, e = (yY * sxx - xY * sxy) / d;
  const t = [nx - a * mx - b * my, ny - c * mx - e * my];
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const px = a * src[i][0] + b * src[i][1] + t[0] - dst[i][0];
    const py = c * src[i][0] + e * src[i][1] + t[1] - dst[i][1];
    ss += px * px + py * py;
  }
  return { A: [a, b, c, e], t, rms: Math.sqrt(ss / n), n };
}

/**
 * Fit the affine map between two detected grids using the dots present in both.
 * One round of outlier rejection drops dots whose residual is far above the
 * rest, such as a dot half-hidden by the frame or hit by a reflection.
 */
export function fitGridToGrid(refCells, measCells) {
  let src = [], dst = [];
  for (const [k, p] of refCells) {
    const q = measCells.get(k);
    if (q) { src.push([p.x, p.y]); dst.push([q.x, q.y]); }
  }
  let fit = fitAffine(src, dst);
  const lim = Math.max(3 * fit.rms, 0.75);
  const keep = src.map((p, i) => {
    const ex = fit.A[0] * p[0] + fit.A[1] * p[1] + fit.t[0] - dst[i][0];
    const ey = fit.A[2] * p[0] + fit.A[3] * p[1] + fit.t[1] - dst[i][1];
    return Math.hypot(ex, ey) <= lim;
  });
  const kept = keep.filter(Boolean).length;
  if (kept < src.length && kept >= 6) {
    src = src.filter((_, i) => keep[i]); dst = dst.filter((_, i) => keep[i]);
    fit = fitAffine(src, dst);
  }
  fit.dropped = src.length === kept ? keep.length - kept : 0;
  return fit;
}

/**
 * Average several detections of the same static grid (the reference frames).
 * A dot is kept if it appears in at least `minFraction` of the frames.
 */
export function averageGrids(grids, minFraction = 0.6) {
  const acc = new Map();
  let b1 = [0, 0], b2 = [0, 0];
  for (const g of grids) {
    b1 = [b1[0] + g.b1[0] / grids.length, b1[1] + g.b1[1] / grids.length];
    b2 = [b2[0] + g.b2[0] / grids.length, b2[1] + g.b2[1] / grids.length];
    for (const [k, p] of g.cells) {
      const a = acc.get(k) || { x: 0, y: 0, area: 0, n: 0 };
      a.x += p.x; a.y += p.y; a.area += p.area; a.n++;
      acc.set(k, a);
    }
  }
  const cells = new Map();
  let jitter = 0, jn = 0;
  for (const [k, a] of acc) {
    if (a.n < minFraction * grids.length) continue;
    const mean = { x: a.x / a.n, y: a.y / a.n, area: a.area / a.n };
    cells.set(k, mean);
    for (const g of grids) {
      const p = g.cells.get(k);
      if (p) { jitter += (p.x - mean.x) ** 2 + (p.y - mean.y) ** 2; jn++; }
    }
  }
  return { cells, b1, b2, frames: grids.length, jitterPx: Math.sqrt(jitter / Math.max(1, jn)) };
}
