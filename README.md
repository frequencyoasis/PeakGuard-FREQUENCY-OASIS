# Frequency Oasis — PeakGuard

Look-ahead limiter and peak-control app. Black and gold, installable, works offline.
No build step, no dependencies, no audio ever uploaded.

## Put it on GitHub Pages
1. Create a repository and upload **every file in this folder** to its root.
2. Settings → Pages → Deploy from a branch → `main` / `(root)`.
3. Open the Pages link in Chrome on Android → menu → **Install app**.

It must be served over https (Pages does this) or localhost. Opening `index.html`
from your file manager will not work: browsers block AudioWorklet there.

Local try-out: `python3 -m http.server 8080` then open `http://localhost:8080`.

## The engine
input gain → 8x interpolated peak detector (stereo linked) → knee / strength /
ceiling gain → look-ahead minimum → release (optionally adaptive) → attack ramp →
delayed audio × gain → output gain

- **Sample-peak ceiling:** enforced on every sample.
- **True-peak mode:** aims 0.3 dB under the ceiling. In `test.js`, checked against a
  separate 16x meter, it stayed under the ceiling on music, sine and impulse signals
  and reached about 0.1 dB over on white noise. Not a certified true-peak meter.
- **Latency:** look-ahead + 32 samples.

## Files
| File | Job |
|---|---|
| `limiter.js` | DSP core (live, export and tests share it) |
| `worklet.js` | Real-time audio thread |
| `render-worker.js` | Whole-file analysis and export |
| `audio-io.js` | Decoding, demo loop, WAV export |
| `visuals.js` | Corona, Strata, Lens, meters |
| `app.js` | Interface, transport, A/B, presets |
| `store.js` | Saved settings |
| `selftest.html`, `selftest.js` | On-device engine check |
| `test.js`, `package.json` | Node tests |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | PWA |

Tests: `node test.js` (DSP), and open `selftest.html` on the device (the live audio
thread against the tested engine, plus its speed there). After changing files, bump `CACHE` in `sw.js`.

## Not in this version
Microphone input and LUFS loudness.
