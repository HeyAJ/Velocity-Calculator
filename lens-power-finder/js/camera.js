/**
 * camera.js: camera access for the app. Browser only.
 *
 * RealCamera wraps getUserMedia plus the W3C Image Capture constraints
 * (focusMode / focusDistance). Chrome on Android maps focusDistance (metres) to
 * Camera2 LENS_FOCUS_DISTANCE (dioptres, = 1/metres) with AF switched off. It
 * does NOT report where the autofocus put the lens (the value comes from the
 * capture request, not the result), so the focus method sweeps the focus itself.
 *
 * SimCamera is a virtual phone camera for demo and testing. It renders the
 * target as seen through a virtual lens into a canvas and streams it with
 * canvas.captureStream(), so the app runs the exact same pipeline.
 */
import * as O from './optics.js';
import { rgbaToGray } from './grid.js';
import { makeCamera, renderDotTarget, renderSiemensStar, defocusCovariancePx, blurAnisotropic, gaussianBlur } from './sim.js';

export function waitFrames(video, n = 1) {
  return new Promise((resolve) => {
    if (typeof video.requestVideoFrameCallback === 'function') {
      let left = n;
      const cb = () => { if (--left <= 0) resolve(); else video.requestVideoFrameCallback(cb); };
      video.requestVideoFrameCallback(cb);
      // Safety net: some browsers stop delivering callbacks for static streams.
      setTimeout(resolve, 80 * n + 250);
    } else {
      setTimeout(resolve, 40 * n);
    }
  });
}

async function waitForVideo(video) {
  if (video.videoWidth > 0) return;
  await new Promise((res) => {
    const done = () => { video.removeEventListener('loadedmetadata', done); res(); };
    video.addEventListener('loadedmetadata', done);
    setTimeout(done, 4000);
  });
}

/** Copies a region of the current video frame into a grayscale buffer. */
export class FrameGrabber {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.gray = null;
  }
  grab(video, roi) {
    const { x, y, w, h } = roi;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h; this.gray = new Uint8ClampedArray(w * h);
    }
    this.ctx.drawImage(video, x, y, w, h, 0, 0, w, h);
    const data = this.ctx.getImageData(0, 0, w, h).data;
    rgbaToGray(data, w, h, this.gray);
    return { gray: this.gray, w, h, x, y };
  }
}

export class RealCamera {
  constructor() { this.kind = 'real'; this.stream = null; this.track = null; }

  async start(video, { width = 1920, height = 1080 } = {}) {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera needs a secure page: open it over https:// (or http://localhost).');
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: width }, height: { ideal: height } },
    });
    this.track = this.stream.getVideoTracks()[0];
    video.srcObject = this.stream;
    await video.play().catch(() => {});
    await waitForVideo(video);
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.track = null;
  }

  describe() {
    const s = this.track?.getSettings?.() || {};
    return `${this.track?.label || 'camera'} · ${s.width || '?'}×${s.height || '?'}`;
  }

  /** Can this browser/camera do a manual focus sweep? Returns the range in dioptres. */
  focusSupport() {
    const caps = this.track?.getCapabilities?.() || {};
    const modes = caps.focusMode || [];
    const fd = caps.focusDistance;
    if (!fd || !(fd.max > fd.min) || !modes.includes('manual')) {
      return {
        ok: false, modes,
        reason: 'This browser/camera does not expose manual focus control (needed for the focus sweep). It works in Chrome on most Android phones. Use the Pattern method instead.',
      };
    }
    // Chrome reports metres: min = 1/minimum-focus-distance(D), max = 1/hyperfocal(D).
    const dMax = 1 / fd.min;
    const dMin = fd.max > 1e4 ? 0 : 1 / fd.max;
    // A usable sweep needs a real close-focus range (some virtual or fixed-focus
    // cameras advertise placeholder ranges such as 10–100 m).
    if (dMax < 2 || dMax - dMin < 1.5) {
      return {
        ok: false, modes,
        reason: `This camera reports a focus range of only ${dMin.toFixed(2)}–${dMax.toFixed(2)} D (${(100 / Math.max(dMax, 1e-3)).toFixed(0)} cm and beyond), too small for a focus sweep. Use the Pattern method.`,
      };
    }
    return { ok: true, dMin, dMax, minM: fd.min, maxM: fd.max, modes };
  }

  async setFocusDiopters(d) {
    const fs = this.focusSupport();
    if (!fs.ok) throw new Error(fs.reason);
    const m = Math.min(fs.maxM, Math.max(fs.minM, 1 / Math.max(d, 1e-6)));
    try {
      await this.track.applyConstraints({ focusMode: 'manual', focusDistance: m });
    } catch {
      await this.track.applyConstraints({ advanced: [{ focusMode: 'manual', focusDistance: m }] });
    }
    return 1 / m;
  }

  async setContinuousFocus() {
    const modes = this.track?.getCapabilities?.().focusMode || [];
    if (!modes.includes('continuous')) return;
    try { await this.track.applyConstraints({ focusMode: 'continuous' }); } catch {
      try { await this.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch { /* ignore */ }
    }
  }
}

/**
 * Virtual phone camera. The scene is either the dot target (pattern method,
 * camera looks at the FRONT of the glasses) or the Siemens star (focus method,
 * camera at the eye looking through the BACK of the lens).
 */
export class SimCamera {
  constructor({ size = 720, fpx = 1400, pupilM = 0.003, offsetD = 0.1, scaleD = 1 } = {}) {
    this.kind = 'sim';
    this.size = size;
    this.cam = makeCamera({ width: size, height: size, fpx });
    this.pupilM = pupilM;          // entrance pupil diameter (m)
    // Pretend focus-scale errors: the camera REPORTS offsetD + scaleD × (true focus, D).
    this.offsetD = offsetD;
    this.scaleD = scaleD;
    this.focusD = null;            // null means continuous AF
    this.scene = { kind: 'dots', lensRx: { sph: -2.25, cyl: -0.75, axis: 80 }, glassesIn: false, D: 0.4, u: 0.2, s: 0.012 };
    this.frames = [];
    this.frameIdx = 0;
  }

  async start(video) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.size; this.canvas.height = this.size;
    this.ctx = this.canvas.getContext('2d');
    this.render();
    this.stream = this.canvas.captureStream(30);
    this.track = this.stream.getVideoTracks()[0];
    video.srcObject = this.stream;
    await video.play().catch(() => {});
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      if (this.frames.length) {
        this.ctx.putImageData(this.frames[this.frameIdx++ % this.frames.length], 0, 0);
      }
      requestAnimationFrame(loop);
    };
    loop();
    await waitForVideo(video);
  }

  stop() { this.running = false; this.stream?.getTracks().forEach((t) => t.stop()); }
  describe() { return `virtual phone camera · ${this.size}×${this.size}`; }

  setScene(patch) {
    const before = JSON.stringify(this.scene);
    Object.assign(this.scene, patch);
    if (JSON.stringify(this.scene) !== before) this.render();
  }

  focusSupport() { return { ok: true, dMin: 0.2, dMax: 10, minM: 0.1, maxM: 5, simulated: true }; }
  async setFocusDiopters(d) { this.focusD = Math.min(10, Math.max(0.2, d)); this.render(); return this.focusD; }
  async setContinuousFocus() { this.focusD = null; this.render(); }

  /** Lens power matrix in the camera's view frame for the current scene. */
  lensView() {
    const P = O.rxToMatrix(this.scene.lensRx);
    return this.scene.kind === 'star' ? O.viewToTabo(P, 'wearer') : P;  // the mirror is its own inverse
  }

  render() {
    const N = this.size, sc = this.scene;
    const toImageData = (gray) => {
      const id = new ImageData(N, N);
      for (let i = 0, j = 0; i < N * N; i++, j += 4) { id.data[j] = id.data[j + 1] = id.data[j + 2] = gray[i]; id.data[j + 3] = 255; }
      return id;
    };
    if (sc.kind === 'dots') {
      const s = sc.D - sc.u;
      this.frames = [1, 2].map((seed) => toImageData(renderDotTarget({
        cam: this.cam, s, u: sc.u,
        lens: sc.glassesIn ? { P: this.lensView(), c: [0.0015, -0.001] } : null,
        apertureR: 0.02,
        grid: { n: 7, spacing: 0.006, center: [0, 0], dotR: 0.0012, markerScale: 1.6 },
        noise: 2.5, supersample: 2, seed, blurSigmaPx: 0.7,
      })));
    } else {
      if (!this.star) {
        this.star = renderSiemensStar({ width: N, height: N, radiusPx: N * 0.46, spokes: 36, supersample: 2 });
        this.starSoft = gaussianBlur(this.star, N, N, 2.0);
      }
      // Incoming light: the target at D through the lens (if present), lens s from the camera.
      const u = sc.D - sc.s;
      const Dcam = sc.glassesIn ? O.focusDemandMatrix(this.lensView(), sc.s, u) : O.scale(O.I2, 1 / sc.D);
      // Continuous AF settles on the mean (spherical-equivalent) demand.
      const reported = this.focusD ?? this.offsetD + this.scaleD * (Dcam[0] + Dcam[3]) / 2;
      const trueFocus = (reported - this.offsetD) / this.scaleD;
      const Sigma = defocusCovariancePx(Dcam, trueFocus, this.pupilM, this.cam.fpx);
      const roi = focusRoi(N, N);
      const pad = 6;
      const r2 = { x: roi.x - pad, y: roi.y - pad, w: roi.w + 2 * pad, h: roi.h + 2 * pad };
      const img = blurAnisotropic(this.star, N, N, Sigma, r2);
      const out = new Uint8ClampedArray(N * N);
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const inside = x >= r2.x && x < r2.x + r2.w && y >= r2.y && y < r2.y + r2.h;
          out[y * N + x] = inside ? img[y * N + x] : this.starSoft[y * N + x];
        }
      }
      this.frames = [toImageData(out)];
    }
    if (this.ctx && this.frames.length) this.ctx.putImageData(this.frames[0], 0, 0);
  }
}

/** Region analysed by the pattern method: the central 70 % square. */
export function patternRoi(vw, vh) {
  const side = Math.round(0.7 * Math.min(vw, vh));
  return { x: Math.round((vw - side) / 2), y: Math.round((vh - side) / 2), w: side, h: side };
}
/** Region analysed by the focus method: the central 32 % square (lens centre, star centre). */
export function focusRoi(vw, vh) {
  const side = Math.round(0.32 * Math.min(vw, vh));
  return { x: Math.round((vw - side) / 2), y: Math.round((vh - side) / 2), w: side, h: side };
}
