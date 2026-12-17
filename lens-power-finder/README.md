# Lens Power Finder

Read the power of a pair of glasses (**sphere, cylinder, axis**) with a phone camera and a laptop screen. It is a static web app with no install, no build step and no server: every image is processed on the phone, in the browser.

> **Prototype. Not a medical device.** It reads the power of the glasses you *have*, not the prescription your eyes *need*. Check against a lensmeter at any optician before ordering lenses.

| Pattern method | Focus sweep (calibrated) | Results |
|---|---|---|
| ![Pattern method result](docs/pattern-result.jpg) | ![Focus sweep result](docs/focus-calibrated.jpg) | ![Results table](docs/results.jpg) |

*Screenshots from the automated browser test, which uses the built-in virtual camera.*

## Two ways to measure

| | **Pattern** (recommended) | **Focus sweep** |
|---|---|---|
| Idea | The lens stretches a dot grid; the 2×2 stretch matrix *is* the prescription | The camera's focus motor works like a lensmeter's Badal optometer; the app finds the sharpest focus for each edge orientation, with and without the glasses |
| Phones | Any phone browser with a camera (Android, iPhone) | Browsers with manual focus control: Chrome on most Android phones. The app checks this |
| Target | `target.html` (Dots) on a laptop or monitor | `target.html#star` (Siemens star) |
| Best for | Everything, especially **plus** (reading) lenses | Minus lenses; the physics of your autofocus observation |

The physics, derivations, error budget and references are in **[RESEARCH.md](RESEARCH.md)**.

## Run it

The camera API only works on a **secure page**: `https://`, or `http://localhost` on the same device.

- **On your phone:** put this folder on any static HTTPS host (GitHub Pages, Netlify, Cloudflare Pages, Vercel…). Open `index.html` on the phone and `target.html` on a laptop.
- **Without a camera:** open `index.html?demo=1`, or tap **Demo mode**. A virtual camera looks through a virtual lens whose prescription you choose, and the whole pipeline runs on it.
- **Locally:** `npm run serve` (Python's static server on port 8080), then open <http://localhost:8080>. A phone on the same Wi-Fi **cannot** use the camera via `http://<laptop-ip>:8080`, because that is not a secure page. Use an HTTPS host or an HTTPS tunnel.

## Pattern method, step by step

1. **Target.** On a laptop, open `target.html` (Dots), brightness up, full screen. Use the slider to make the grid about 3–4 cm wide.
2. **Phone.** Fix it on a stand or a stack of books, camera facing the screen squarely. Measure **camera ↔ screen** with a tape measure, to a few mm, and enter it (default 40 cm). This number matters most: 1 cm off is 2.5 % of the power (0.10 D on a −4.00 lens).
3. **Start camera.** Wait for `Grid ✓ 49 dots · centre marker ✓`.
4. **1 · Capture reference** with nothing between the phone and the screen.
5. **Glasses** halfway (default 20 cm from the screen):
   - **front of the glasses toward the phone** (arms pointing at the screen);
   - lens centred on the camera;
   - frame line **parallel to the dot rows**: the axis is measured relative to them;
   - lens **parallel to the screen**: 10° of tilt adds a false 0.13 D cylinder on a 4 D lens.

   Prop the glasses up rather than holding them. The reading updates live.
6. **2 · Measure** and hold still (20 frames), then **Save to Right/Left lens**. From the phone's side, the wearer's right lens is on your left.
7. Choose **Left lens (OS)** at the top and repeat. The **Results** tab shows both lenses, the spherical equivalent and the plus-cylinder form, and copies them as text.

Strong plus lenses: move the glasses closer to the screen. The app shows the plus limit for your geometry (+4.75 D at 20 cm, +9.75 D at 10 cm).

## Focus sweep, step by step

1. Open the **Focus sweep** tab. It says whether your browser gives manual focus control, and which lens powers your camera's focus range can read.
2. **Target.** `target.html#star` on a laptop, filling the camera view, star centre inside the focus box. Minus glasses: 50–100 cm. Plus glasses: 25–33 cm (the pattern method is better for plus).
3. **Calibrate.** No glasses. Enter the camera ↔ screen distance and press **1 · Baseline sweep**. **Recommended:** repeat at a second distance at least 1 D away (e.g. 33 cm and 100 cm), each measured with a ruler to a few mm. This measures your camera's **focus scale**, which many phones do not calibrate. A 10 % scale error would read a −4.00 lens as −4.42.
4. **Glasses.** Hold them the way the phone would *wear* them: back of the lens toward the camera, lens centred, frame level with the phone's horizontal. Enter the **lens ↔ camera gap** (about 1 cm; on a −8.00 lens 3 mm of error is 0.30 D). Make sure the distance box matches where the phone is now, then press **2 · Lens sweep**.
5. Read the result and save it to the right or left lens.

## Accuracy

On the virtual optical bench (independent ray tracing, realistic defocus blur, noise):

- **Pattern method:** within 0.023 D sphere, 0.007 D cylinder and 0.06° axis from −8.00 to +4.25 D.
- **Focus sweep:** within 0.04 D sphere, 0.06 D cylinder and 1° axis.

**Not yet validated against a real lensmeter.** Real-world error will be dominated by the setup: the distances you enter, lens tilt and the phone's camera (see the error budget in RESEARCH.md). If you test it on real glasses, compare with an optician's lensmeter reading.

What it does not do: bifocals and progressives (power changes across the lens), prism, pupillary distance.

## Development

```
npm test          # 34 unit tests (node:test, Node 20+): optics, dot grid, focus sweep, calibration
npm run e2e       # browser end-to-end test: needs Playwright and Chromium
npm run serve     # static server on http://localhost:8080
```

For `npm run e2e` on a fresh machine: `npm install --no-save playwright && npx playwright install chromium`. The test drives the real UI in headless Chromium:

- the pattern method on four prescriptions;
- the focus sweep, including a camera with a 12 % focus-scale error;
- the real-camera path with Chromium's fake camera.

| Path | What it is |
|---|---|
| `index.html` | App: Pattern, Focus sweep, Results and How it works tabs |
| `target.html` | On-screen targets: 7×7 dot grid with a larger centre dot; Siemens star |
| `js/optics.js` | Power matrix and power vector conversions, both inverse models, statistics (pure) |
| `js/grid.js` | Dot detection, lattice indexing, affine fitting (pure) |
| `js/focus.js` | Orientation-resolved sharpness, peak finding, focus calibration, sweep → prescription (pure) |
| `js/camera.js` | Real camera (`getUserMedia` + manual focus) and the virtual camera |
| `js/sim.js` | Virtual optical bench: ray-traced dot target, defocus blur |
| `js/app.js` | UI and measurement workflow |
| `tests/` | Unit tests; `tests/e2e/` browser test |
| `RESEARCH.md` | How lensmeters work, the physics of both methods, error budget, references |
