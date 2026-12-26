# AETHER — Spatial Design Studio

*Speak it. Shape it. Make it real.*

A browser CAD and 3D-print preparation tool driven by voice, typed commands, webcam hand tracking, mouse and touch. Geometry is exact B-rep (OpenCascade). No backend, account or API key is needed.

## Quick start
```bash
npm install
npm run dev          # http://localhost:5173
npm run build        # dist/index.html (self-contained: modeling, slicing and export work offline)
npx vite preview
```
Camera and microphone need HTTPS or `localhost`, in a top-level tab.

Production builds now restore and verify all vision and voice assets automatically (about 70 MB on disk; downloaded by the browser only when the relevant device is enabled). For local development, you can prefetch them with:
```bash
node scripts/fetch-assets.mjs
```

## Try it
Launch Studio, then type or say:
1. `create a box 80 by 50 by 10`
2. `round the vertical edges`, then `set radius to 3 millimeters`
3. `select the top face`, then `create a 12 millimeter hole in the center`
4. `show me inside`
5. `prepare for printing`, `check printability`, `slice at 0.2 millimeters`
6. `start print simulation`, then `export stl`

## Tests
```bash
npx vitest run                      # geometry, slicing, STL, parser, gestures, templates
python3 tests/validate_stl.py       # independent check; needs: pip install trimesh numpy scipy networkx
npx playwright install chromium     # once; then, after npm run build:
node tests/e2e/acceptance.mjs       # release-gate workflow
node tests/e2e/interaction.mjs      # mouse, gestures, history, layouts, offline
node tests/e2e/extras.mjs           # import/export, sandboxed iframe, file://
node tests/e2e/camera.mjs           # real MediaPipe on a synthetic camera clip
node tests/e2e/voice.mjs            # real Vosk on synthesised speech
# Device lifecycle regression (requires a visible-hand Y4M clip)
AETHER_TEST_VIDEO=/path/to/hand.y4m node tests/e2e/device-regression.mjs
```

## Layout
| Path | Content |
|---|---|
| `src/geometry` | CAD kernel, worker, mesh/STL/printability |
| `src/printing` | Slicer and toolpaths |
| `src/core` | Commands, history, drag sessions, devices, print actions |
| `src/interaction`, `src/vision`, `src/voice` | Gesture engine, tracker, recognisers and parser |
| `src/rendering`, `src/components` | Three.js viewport and UI |
| `samples/` | Sample projects (`.aether.json`) and STL files |
| `docs/` | Architecture, guides, test report, limitations, notices |

### Reproducible CAD kernel
The large generated `src/geometry/occt.data.js` is not stored in Git. The pinned
`replicad-opencascadejs` dependency and `scripts/pack-kernel.mjs` reproduce it
automatically before dev, build and test. Its SHA-256 matches the original supplied
artifact after regeneration. No geometry engine behavior has changed.
