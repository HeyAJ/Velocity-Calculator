# Can a phone camera replace a lensmeter?

Research notes behind **Lens Power Finder**: how a lensmeter works, why your camera "refocuses like an eye" when you put glasses in front of it, the two measuring methods this project implements, and the error budget, computed and not guessed.

**Short answer: yes, for single-vision glasses.** A lensmeter measures one thing: how a lens bends light. A phone camera can measure that in two physically different ways, and this project implements both:

| | Method A: **Pattern** | Method B: **Focus sweep** |
|---|---|---|
| What the phone measures | How the lens **stretches** a dot grid (magnification in every direction) | How far the camera must **refocus** for each edge orientation |
| Lensmeter it imitates | Automated lensmeter (beam deflection, Prentice's rule) | Manual focimeter (Badal optometer) |
| Your observation | — | This is it, made quantitative |
| Works on | Any phone browser with a camera | Browsers that expose manual focus (Chrome on most Android phones) |
| Simulated accuracy | ≤ 0.023 D sphere, ≤ 0.007 D cylinder, ≤ 0.06° axis | ≤ 0.04 D sphere, ≤ 0.06 D cylinder, ≤ 1° axis |
| Main real-world error | Camera↔screen distance (1 cm ≈ 2.5 % of the power) | Lens↔camera gap (3 mm ≈ 0.30 D at −8); focus-scale calibration |

The simulated numbers come from a physically modelled virtual camera (section 6). They show the algorithms are right. They do **not** replace testing against a real lensmeter, which this project has not had yet.

---

## 1. What a lensmeter measures

Glasses correct the eye by changing the **vergence** of light: its curvature, in dioptres (D = 1/metre). A sphero-cylindrical lens has:

- **Sphere S**: power in one principal meridian.
- **Cylinder C**: the extra power in the meridian at 90° to it.
- **Axis α**: the direction of the sphere-only meridian, in the TABO convention: degrees counter-clockwise from 3 o'clock, as seen by someone **facing the wearer**.
- (Prism, from decentration; this project does not measure it.)

A lensmeter reports the **back vertex power** (BVP): send parallel light into the front of the lens, and measure the vergence leaving the back surface. Opticians quote BVP because the back surface faces the eye.

Mathematically a sphero-cylinder is a **2×2 symmetric matrix**, the dioptric power matrix (Long 1976, Harris 1997):

```
        ⎡ S + C·sin²α     −C·sinα·cosα ⎤          ⎡ M + J0    J45   ⎤
  P  =  ⎢                              ⎥    =     ⎢                 ⎥
        ⎣ −C·sinα·cosα    S + C·cos²α  ⎦          ⎣  J45     M − J0 ⎦
```

with the Thibos power vector `M = S + C/2`, `J0 = −(C/2)·cos2α`, `J45 = −(C/2)·sin2α` (Thibos 1997). Three numbers fully describe the lens. Any method that measures how the lens maps directions, in two dimensions, gets all three. Averages of repeated readings must be taken on `(M, J0, J45)`, never on sphere, cylinder and axis separately (an axis of 179° and 1° average to 90°, which is nonsense).

### 1.1 The manual focimeter: the Badal principle

A manual focimeter has an illuminated **target** that slides along the optical axis, a **standard lens** (power `Fs`) whose focal point sits at the lens stop, where the back of the glasses rests, and a **telescope** focused at infinity. You turn the power wheel until the target looks sharp. Sharp means the light leaving the glasses is parallel.

Why the wheel is linear in dioptres: put the target a distance `x` beyond the standard lens's front focal point. Newton's lens equation (`x·x′ = f²`) puts its image `f²/x` beyond the back focal point, so the vergence at the lens stop is:

```
V = x / f²  =  x · Fs²        (proportional to x)
```

Every dioptre of lens power moves the target by the same distance, `f²` (1.6 mm for a 40 mm standard lens). That is the **Badal principle**. For a sphero-cylinder, the lines of the target come into focus at **two** wheel positions, one per principal meridian (S and S + C). Rotating the target to make the lines sharp gives the axis (EyeWiki Lensometry; Wilkinson & Bragg 2015).

### 1.2 The automated lensmeter: deflection

Automated lensmeters skip focusing. They send several beams through the lens at known positions and measure, on a sensor, how far each one is **deflected**. **Prentice's rule**: a ray passing `h` cm from the optical centre of a `F` D lens is deviated by `h·F` prism dioptres (1 prism dioptre = 1 cm of shift at 1 m). In matrix form, a ray hitting the lens at position `r` changes direction by `−P·r`. With three or more beams that are not in one line, the deflections give a linear system for all of `P` (example: US5331394A, 1994).

**This is the key idea for a phone:** a lens is a linear map of directions. Measure that map and you have the prescription.

---

## 2. Your observation, explained

> "When I put glasses in front of the camera and focus and then remove it, the camera gets blurred and adjusts itself, like our eyes."

What happens, step by step:

1. A **minus** lens spreads the light from the screen out more, as if the screen were **closer** (it forms a virtual image nearer to the camera). A **plus** lens does the opposite.
2. Autofocus moves the camera's lens until that virtual image is sharp.
3. You remove the glasses. The real screen is not where the camera is focused, so the picture blurs until autofocus finds it again.

The camera is doing exactly what your eye's lens does when you put on someone else's glasses.

**Why this is a measuring instrument, not just a curiosity.** A phone lens of focal length `f` focusing on an object at distance `d` must move `f²/(d − f) ≈ f²·(1/d)` away from its infinity position (Newton's equation again). That travel is **proportional to the object's vergence in dioptres**: about **30 µm per dioptre** for `f = 5.5 mm`. So the focus motor of a phone camera is a Badal optometer, the same principle as the focimeter's power wheel. That is why Android's camera API reports the lens position as a **focus distance in dioptres** (`LENS_FOCUS_DISTANCE`).

Quantitatively, with glasses of power `F` a gap `s` in front of the camera and the target `u` beyond them (`D = s + u`):

```
at the glasses:       L  = −1/u
leaving the glasses:  L′ = L + F
at the camera:        Lc = L′ / (1 − s·L′)
focus needed:         FD = −Lc            (dioptres, what the camera's focus setting must be)
```

Without glasses `FD₀ = 1/D`. For a small gap `FD − FD₀ ≈ −F`: **the focus shift is the lens power.** A −4.00 D lens moves the focus by about 4 D, about 0.12 mm of lens travel.

**Prior art.** 6 Over 6 Vision's patent **US10712233B2** describes this method in its FIG. 3: photograph an object through the centre of the lens, remove the lens, photograph again, and determine the power from the change in the camera's autofocus information. The idea is sound and has been patented. 6 Over 6's app (The Framery, formerly GlassesOn) needs a computer screen, which points to the screen-pattern approach of their patent US10670494B2. This project's recommended method is also a screen-pattern method.

### 2.1 The catch on the web, and the workaround

A web page **cannot read where autofocus put the lens.** In Chromium's Android camera code (`VideoCaptureCamera2.java`), the `focusDistance` a page can read comes from the capture *request*, not from the camera's *result* metadata, so during continuous autofocus it does not report the autofocus position.

What a page **can** do, in Chrome on Android, is switch autofocus off and set the focus itself: the W3C Image Capture constraints `focusMode: 'manual'` and `focusDistance` (metres). Chromium maps them to Camera2 `CONTROL_AF_MODE_OFF` and `LENS_FOCUS_DISTANCE = 1/metres`. It advertises the range as `min = 1/LENS_INFO_MINIMUM_FOCUS_DISTANCE` and `max = 1/LENS_INFO_HYPERFOCAL_DISTANCE`.

So the app **runs its own autofocus**. It sweeps the focus across the range, scores sharpness at every step, and finds the peak. That turns out to be better than reading autofocus would have been. It scores sharpness **separately for each edge orientation**, and each orientation's peak is the power in one meridian. That gives cylinder and axis, which a single autofocus value cannot.

On iPhone, WebKit exposes a `focusDistance` capability for some cameras (WebKit bug 260327 reports it missing on one camera). I could not confirm that manual focus mode works there. The app checks capabilities at runtime and falls back to the pattern method when the sweep is not possible.

---

## 3. Method A: pattern distortion (recommended)

**Setup.** Camera — `s` — glasses — `u` — flat screen showing a dot grid, `D = s + u`.

**Derivation.** A ray leaves the camera at slope `α`. It hits the lens at `r = s·α`, is deviated by `−P·r` (Prentice, matrix form), and lands on the screen at

```
r_t = (s + u)·α − s·u·P·α
```

Without the glasses, the same screen point is seen at slope `α₀ = r_t / (s + u)`. So the view through the glasses is a **linear map** of the reference view, `α = M·α₀`, with

```
M = (s + u) · [ (s + u)·I − s·u·P ]⁻¹          and, inverted,          P = (1/s + 1/u) · (I − M⁻¹)
```

For a sphere this is `F = (1/s + 1/u)·(1 − 1/m)`. At `s = u = 20 cm`, `F = 10·(1 − 1/m)`: a −4.00 lens shrinks the grid to 71.4 %, a +2.00 lens enlarges it to 125 %. A sphere scales the grid evenly. A cylinder stretches it along one direction, and that direction gives the axis.

**Why no camera calibration is needed.** A camera maps ray slopes to pixels linearly (`x_px = c + f_px·tanα`), so the same `M` relates the two **pixel** images. The phone camera's own lens distortion is negligible near the image centre, where the grid sits.

**Why "halfway".** For a fixed `D`, the lens effect `s·u/D` peaks at `s = u`, and there `∂F/∂u = 0`: errors in where you hold the glasses enter only at second order (2 cm off-centre at `D = 40 cm` → 1 % of the power).

**Plus-lens limit.** The camera can only focus through the glasses while the light leaving them toward the camera still diverges: `F < 1/u`. The app warns from `1/u − 0.25 D`: +4.75 D at `u = 20 cm`, +6.42 D at 15 cm, +9.75 D at 10 cm. Strong plus lenses are read with the glasses closer to the screen.

**Axis.** In this setup the camera looks at the **front** of the glasses, which is the examiner's (and lensmeter's) view, so the measured axis is TABO directly. The fitted map is rotated so the reference grid's rows are horizontal. That removes any roll of the phone, and it means the axis is measured **relative to the dot rows**: keep the frame's horizontal line parallel to them.

**Pipeline** (`js/grid.js`, `js/optics.js`):

1. **Target.** A 7×7 dot grid whose centre dot is 1.6× larger. The big dot anchors the row/column indices, so a grid partly hidden behind the frame is still labelled correctly.
2. **Detection.** Adaptive threshold (local mean from an integral image), connected components, shape filters, contrast-weighted **sub-pixel centroids**.
3. **Lattice.** Two basis vectors from nearest neighbours. The grid is grown ring by ring with least-squares refits, and the large dot fixes the canonical `(i, j)`.
4. **Reference.** 10 frames without glasses, averaged.
5. **Measurement.** An affine fit of reference → current dots (one round of outlier rejection), converted to a y-up view frame with roll removed, inverted to `P` and symmetrised. Results are averaged over 20 frames on `(M, J0, J45)`, after median/MAD rejection of shaky frames.

---

## 4. Method B: focus sweep (your observation, made precise)

**Model, matrix form** (`js/optics.js`):

```
L′ = P − (1/u)·I          Lc = L′·(I − s·L′)⁻¹          Dcam = −Lc            (2×2, "focus demand")
inverse:   L′ = Lc·(I + s·Lc)⁻¹ ,   P = L′ + (1/u)·I
```

**Sharpness per orientation.** An edge whose brightness gradient points along unit vector `n` is blurred only by the part of the defocus blur along `n`. With the camera focused at `f`, the blur spot is the camera's aperture mapped through the dioptric error `E = Dcam − f·I`. Its width along `n` is proportional to `|E·n|`, and

```
|E·n|² = (nᵀ·Dcam·n − f)² + (n⊥ᵀ·Dcam·n)²        is smallest at        f = nᵀ·Dcam·n = M + J0·cos2θ + J45·sin2θ
```

So the focus at which edges of gradient direction `θ` are **sharpest** is the meridional power in direction `θ`. This holds for any rotationally symmetric aperture and blur shape.

**Estimator** (`js/focus.js`):

1. A **Siemens star** target (`target.html#star`) has edges in every orientation.
2. At each focus step, Sobel gradient energy in the central box is split into **16 orientation bins** (11.25° apart, soft triangular weights) and normalised by mean brightness², so auto-exposure cancels.
3. The sweep runs coarse (0.25 D steps across the camera's range), then fine (0.05 D around the peaks). Each bin's peak is found with a log-parabola (Gaussian) fit for sub-step precision.
4. A weighted least-squares fit of `M + J0·cos2θ + J45·sin2θ` to the 16 peaks follows. The soft bins average each orientation over ±11.25°, which shrinks the cos2θ/sin2θ terms by exactly `(sin h / h)²`, `h = π/16` (1.3 %). The fit divides that back out.
5. The result is inverted to the lens power and mirrored to TABO (`axis → 180° − axis`). In this setup the camera looks through the **back** of the lens, as the wearer's eye does, which is a left-right mirror of the examiner's view.

**Calibration.** Two independent errors of the camera's focus scale cancel by measuring **differences**:

- **Offset** (the scale's zero, plus the camera's own astigmatism, separately for each orientation). One baseline sweep without glasses measures it.
- **Scale.** Android declares the focus distance `CALIBRATED`, `APPROXIMATE` or `UNCALIBRATED` (`LENS_INFO_FOCUS_DISTANCE_CALIBRATION`), and a web page cannot see which. A camera that reports 1.10 D for every true 1.00 D makes a −4.00 lens read −4.42 (1 baseline at 50 cm). Baselines at **two distances at least 1 D apart** (e.g. 33 cm and 100 cm) measure the scale and remove it. The app rejects implied scales outside ×0.6–×1.6, which mean a wrong distance.

**Measurable range.** The camera must be able to focus on the light leaving the glasses. For a camera that focuses from 5 m (0.2 D) to 10 cm (10 D), with a 1.2 cm gap and a 0.3 D safety margin:

| Target distance | Measurable lens powers |
|---|---|
| 25 cm | −6.78 to +3.70 D |
| 33 cm | −7.83 to +2.64 D |
| 50 cm | −8.93 to +1.55 D |
| 100 cm | −9.97 to +0.51 D |

Plus (reading) glasses need a close target; minus glasses work best at 50–100 cm. The app computes the range for your phone's actual focus range.

---

## 5. Error budget (all numbers computed, see `tests/` and below)

### 5.1 Pattern method (D = 40 cm, glasses halfway)

| Source | Size | Effect |
|---|---|---|
| Camera↔screen distance `D` wrong by 1 cm | 2.5 % of the power | +0.05 D at −2, +0.10 D at −4, +0.20 D at −8 |
| Glasses 2 cm off the midpoint | 1 % (second order) | +0.04 D at −4, +0.08 D at −8 |
| Lens tilted 10° (Martin's formula, n = 1.5) | +1 % sphere, false cylinder 3.1 % of F | 4 D lens: +0.04 D sphere, **0.13 D false cylinder** (15°: 0.29 D) |
| Focus breathing (the camera refocuses between reference and measurement; image scale changes by about `f·ΔFD`, f = 5.5 mm) | 0.2–0.9 % | +0.05 D at −4, +0.11 D at −8, −0.04 D at +3, −0.06 D at +4 |
| Lens thickness (thin-lens model vs back vertex power) | see 5.3 | ≤ 0.09 D for −8 to +4 |

The distance `D` is the one to measure carefully, with a tape measure, to a few millimetres.

### 5.2 Focus-sweep method

| Source | Effect |
|---|---|
| Target distance wrong by 1 cm, **one** baseline at that distance | ≤ 0.01 D: the baseline absorbs it |
| Lens↔camera gap wrong by 3 mm (1.5 vs 1.2 cm, target 50 cm) | −0.04 D at −2, −0.10 D at −4, −0.19 D at −6, **−0.30 D at −8** |
| Focus scale off by 10 %, one baseline (target 50 cm; +2 lens at 33 cm) | −0.21 D at −2, −0.42 D at −4, **−0.88 D at −8**, +0.19 D at +2 |
| Focus scale off by 10 %, two baselines (33 + 100 cm), distances exact | 0.00 D |
| Two baselines, near distance entered 2 mm long | +0.03 D at −2, +0.05 D at −4, +0.09 D at −8 |
| Two baselines, near distance entered 1 cm long | +0.14 D at −2, +0.23 D at −4, +0.44 D at −8 |
| Lens tilt | as in 5.1 |
| Lens thickness | see 5.3, matters for plus lenses |

The gap matters because of **effectivity**, the same reason a −8.00 spectacle lens becomes about −7.30 as a contact lens. For strong minus lenses, measure the gap or hold the lens as close to the camera as the camera bump allows.

### 5.3 Thick lenses: what each method reads vs the lensmeter's back vertex power

The table compares an exact paraxial ray trace through realistic meniscus lenses (front curve F1, centre thickness t, index n) with each method's thin-lens reading:

| Lens (BVP) | Design | Pattern, glasses at 20 cm | Focus, 25 cm | Focus, 33 cm | Focus, 50 cm | Focus, 100 cm |
|---|---|---|---|---|---|---|
| +6.00 | F1 +10, t 6.5 mm | out of range (−0.07 D at 10 cm) | out of range | out of range | out of range | out of range |
| +4.00 | F1 +8, t 4.5 mm | −0.09 D (−0.04 D at 15 cm) | −0.24 D | out of range | out of range | out of range |
| +2.50 | F1 +6.5, t 3.5 mm | −0.02 D | −0.15 D | −0.11 D | out of range | out of range |
| +1.00 | F1 +5, t 2.5 mm | +0.01 D | −0.09 D | −0.06 D | −0.04 D | out of range |
| −2.00 | F1 +4, t 2.0 mm | +0.03 D | −0.06 D | −0.04 D | −0.02 D | −0.01 D |
| −4.00 | F1 +3, t 1.8 mm, n 1.60 | +0.04 D | −0.04 D | −0.03 D | −0.02 D | −0.01 D |
| −8.00 | F1 +1.5, t 1.5 mm, n 1.67 | +0.05 D | out of range | −0.01 D | −0.01 D | −0.00 D |

**Conclusion:** the focus method under-reads plus lenses by 0.1–0.25 D, because plus lenses force a close target and the thin-lens model ignores the lens thickness. The error depends on the unknown front curve, so it cannot be corrected without measuring the lens. **Use the pattern method for plus lenses.** Minus lenses are fine with either method.

---

## 6. Validation done so far

All of it is software validation on a virtual optical bench (`js/sim.js`). The virtual camera ray-traces the dot target through a thin sphero-cylindrical lens, independently of the measuring code, and renders defocus blur as the camera aperture mapped through the dioptric error, integrated over each pixel's area.

**Pattern method** (9 prescriptions from −8.00 −2.00 to +4.25 −1.00, two noise levels, phone rolled 2°, lens decentred, 36 mm lens opening, 1 px blur): max error **0.023 D sphere, 0.007 D cylinder, 0.06° axis**. 38–49 of the 49 dots were usable (strong plus lenses push outer dots behind the frame).

**Focus method** (noisy images, camera focus offset +0.15 D, camera's own astigmatism 0.12 D):

| True | Measured |
|---|---|
| −2.50 DS (target 50 cm) | −2.50 −0.00 |
| −4.00 −1.50 × 30 (50 cm) | −3.97 −1.56 × 29.9 |
| +1.00 −1.25 × 100 (33 cm) | +1.02 −1.29 × 99.4 |
| −6.00 −0.75 × 160 (50 cm) | −6.00 −0.75 × 160.9 |
| +2.50 DS (25 cm) | +2.50 −0.00 |

The camera offset was recovered as +0.148 to +0.149 D (true +0.150) in every case. Noise-free, −3.00 −1.00 at ten axes reads within 0.02 D sphere, 0.04 D cylinder and 0.4° axis. A camera whose focus scale is 15 % off reads −4.00 −1.00 × 150 as **−4.62 −1.19 with one baseline** and as **−3.99 −1.02 × 150.1 with two**; the scale is recovered as 1.150.

**Two simulator artifacts found and fixed on the way:**

- With 8 orientation bins the cylinder read **5 % weak** (the bin-averaging effect above). Now: 16 bins plus the exact correction.
- Blur kernels sampled at single points made tilted blur ellipses the wrong shape. That faked up to 1.6° of axis error. Real sensors integrate light over each pixel, and the simulator now does too.

**Browser end-to-end** (`npm run e2e`, headless Chromium driving the real UI with the virtual camera): pattern −2.25 −0.75 × 80, +1.50 −1.25 × 25, −5.00 DS and +3.00 −0.50 × 150 all display exactly the true prescription. Focus sweep: −3.50 −1.25 × 60 reads −3.49 −1.28 × 59.4. A camera whose focus scale is 12 % off, calibrated at 33 + 100 cm (scale recovered as 1.120), reads −5.00 −0.75 × 120 as −5.00 −0.76 × 120.4. The real-camera path with Chromium's fake camera starts, and refuses the focus sweep because that device reports no usable focus range.

**Not done yet:** measuring real glasses with real phones against a real lensmeter. That is the next step, and the only one that can confirm real-world accuracy.

---

## 7. How this compares with existing work

| System | Principle | Reported performance |
|---|---|---|
| **The Framery (formerly GlassesOn)**, 6 Over 6 Vision. Related patents: US10670494B2 (screen pattern through the lens), US10712233B2 (also the autofocus method) | Phone camera + computer screen (+ a card) | Vendor claim: within 0.25 D; single vision only, sphere −6.00 to +3.00, cylinder to −2.50 |
| **JAND (Warby Parker)**: "fixtureless lensmeter" patents US10036685B2, US10557773B2 | Phone photographs a screen pattern through the glasses, held roughly halfway; sphere, cylinder and axis from the distortion | Patents; no accuracy figure found |
| **EyeNetra Netrometer** (Matsumoto et al., Frontiers in Optics 2015) | Clip-on add-on, wavefront sensing with the phone camera; also maps progressive lenses | Paper: comparable to commercial lensmeters; marketing claim 0.08 D |
| **PolyU 3D-printed smartphone lensmeter + AI** (ARVO 2025, IOVS 66(8)) | 3D-printed attachment | Very high correlation with a digital auto-lensmeter (sphere, plano-cyl, sphero-cyl) |
| **This project** | Method A as in the first two rows; method B is the autofocus idea, implemented as an orientation-resolved focus sweep | Simulation: section 6. Real-world: not yet tested |

---

## 8. Limitations, stated plainly

- **Single-vision lenses only.** Bifocals and progressives change power across the lens; the reading depends on where you look through them.
- **No prism, no pupillary distance.**
- **Not a medical device.** It reads the power of the glasses you have, not what your eyes need now. An eye examination finds the latter.
- **The focus sweep** needs a browser with manual focus, a measured lens↔camera gap, and ideally a two-distance calibration. It reads plus lenses 0.1–0.25 D low.
- **The pattern method** needs a carefully measured camera↔screen distance and the lens held parallel to the screen.
- **No real-device validation yet** (section 6).

---

## 9. References

Lensmeters and ophthalmic optics:

- Focimeter. Wikipedia. <https://en.wikipedia.org/wiki/Focimeter>
- Prentice's rule. Wikipedia. <https://en.wikipedia.org/wiki/Prentice%27s_rule>
- Lensometry. EyeWiki, American Academy of Ophthalmology. <https://eyewiki.aao.org/Lensometry>
- Wilkinson M.E., Bragg T. *Plus Cylinder Manual Lensometry.* EyeRounds.org, University of Iowa, 2015. <https://eyerounds.org/video/Refraction/pdfs/PlusCylManualLensometry.pdf>
- Long W.F. A matrix formalism for decentration problems. *Am J Optom Physiol Opt* 1976;53(1):27–33.
- Harris W.F. Dioptric power: its nature and its representation in three- and four-dimensional space. *Optom Vis Sci* 1997;74(6):349–366.
- Thibos L.N., Wheeler W., Horner D. Power vectors: an application of Fourier analysis to the description and statistical analysis of refractive error. *Optom Vis Sci* 1997;74(6):367–375.

Patents:

- US5331394A, automated lensometer (1994). <https://patents.google.com/patent/US5331394A/en>
- US10670494B2, 6 Over 6 Vision (2020). <https://patents.google.com/patent/US10670494B2/en>
- US10712233B2, 6 Over 6 Vision (2020), FIG. 3: lens power from autofocus information. <https://patents.google.com/patent/US10712233B2/en>
- US10036685B2, JAND Inc., fixtureless lensmeter (2018). <https://patents.google.com/patent/US10036685B2/en>
- US10557773B2, JAND Inc., fixtureless lensmeter system (2020). <https://patents.google.com/patent/US10557773B2/en>

Smartphone lensmeters:

- Matsumoto M. et al. *High-order Power Map and Low-order Lensmeter using a Smartphone Add-on.* Frontiers in Optics 2015. <https://eyenetra.com/studies/Frontiers%20In%20Optics%20-%20Netrometer.pdf>
- EyeNetra Netrometer product page. <https://eyenetra.com/product-netrometer.html>
- Li H.Y., Zhai X., Wong W.F., Ngan A.C. Validation of a 3D printed smartphone based lensmeter enhanced by artificial intelligence. *IOVS* 2025;66(8) (ARVO abstract). <https://research.polyu.edu.hk/en/publications/validation-of-a-3d-printed-smartphone-based-lensmeter-enhanced-by/>
- The Framery (formerly GlassesOn), App Store listing. <https://apps.apple.com/us/app/id1153638659>

Camera and browser APIs:

- Android `CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION`. <https://developer.android.com/reference/android/hardware/camera2/CameraCharacteristics#LENS_INFO_FOCUS_DISTANCE_CALIBRATION>
- Android `CaptureRequest.LENS_FOCUS_DISTANCE`. <https://developer.android.com/reference/android/hardware/camera2/CaptureRequest#LENS_FOCUS_DISTANCE>
- W3C MediaStream Image Capture (`focusMode`, `focusDistance`). <https://w3c.github.io/mediacapture-image/>
- Chromium, `VideoCaptureCamera2.java`. <https://source.chromium.org/chromium/chromium/src/+/main:media/capture/video/android/java/src/org/chromium/media/VideoCaptureCamera2.java>
- WebKit bug 260327, focusDistance missing for one iPhone camera. <https://bugs.webkit.org/show_bug.cgi?id=260327>
- Dynamsoft, *How to Control Camera Focus with JavaScript* (Chrome on Android focus control). <https://www.dynamsoft.com/codepool/camera-focus-control-on-web.html>
