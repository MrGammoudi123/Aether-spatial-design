# Verification report

**Environment:** Linux sandbox, 2 CPU cores, 2 GB RAM, no GPU. Node 20. Playwright Chromium headless shell with SwiftShader (software WebGL). No physical camera, microphone or touch device.

## Results
| Command | Result |
|---|---|
| `npx vitest run` | 99/99 passed |
| `node tests/e2e/acceptance.mjs` | 19/19, no console errors |
| `node tests/e2e/interaction.mjs` | 16/16, no page errors. On the final build the 15 functional checks passed, then a 360 s cap stopped the slow performance section |
| `node tests/e2e/performance.mjs` | Offline reload passed on the final build; measurements below |
| `node tests/e2e/extras.mjs` | 8/8 |
| `node tests/e2e/camera.mjs` | 21 landmarks, pinch detected, box moved, one "Move" history entry |
| `node tests/e2e/voice.mjs` | 4/4 spoken commands changed the model as expected |
| `python3 tests/validate_stl.py` (trimesh) | 9/9 watertight, consistent winding, volume within 0.05 % of CAD |

Geometry G01–G12 and slicing S01–S07 are covered by `tests/kernel.test.ts`, except G11 and S07, which run in the browser suites.

The extras and camera suites were last run just before two small final changes (a licence note, and orbit during an open preview). The ZIP was extracted and `npm ci && npm run build` succeeded.

**How device paths were tested.** The camera test feeds Chromium a video built from two AI-generated hand photos, run through the real MediaPipe model. The voice test feeds eSpeak-synthesised audio through the real Vosk model. Neither replaces testing with a person, webcam and microphone. Observed speech imperfections: one utterance split in two, and a stray extra word.

## Feature status
| Feature | Status |
|---|---|
| CAD primitives, features, history, Booleans, patterns, templates | Implemented and verified |
| Typed commands, mouse, keyboard | Implemented and verified |
| Printability, slicing, layer views, simulation | Implemented and verified (software rendering) |
| STL export/import, STEP export, project save/reopen | Implemented and verified |
| Offline reload, sandboxed iframe, `file://` modeling | Implemented and verified |
| Single-hand tracking and pinch manipulation | Verified on synthetic video; **real webcam pending** |
| Local speech recognition | Verified on synthetic speech; **human voice pending** |
| Two-hand gestures, tracking loss, identity | Unit-tested only; hardware pending |
| Fist freeze, calibration wizard, camera switching | Implemented, **not tested** |
| Browser speech service | Implemented, **not tested** |
| Sound cues, touch gestures | Implemented, not verified by ear or on a device |
| Responsive layouts (1920×1080, 1366×768, 1024×768, 390×844, 844×390) | Screenshots inspected; automated overflow check on the last three |
| Firefox, Safari, Edge, Android, iOS | **Not tested** |
| Opening STL in Cura / PrusaSlicer / FreeCAD | **Not checked** |
| Visual regression tests | Not implemented |

## Measured performance (software rendering, not GPU hardware)
| Case | Value |
|---|---|
| Empty scene | ~19 FPS |
| 1 / 10 / 50 objects | ~13 / 32 / 37 FPS (fill-rate bound; varies with framing and between runs, as low as 10 FPS) |
| Slice 40 mm sphere, 400 layers | 1.85 s in worker |
| Pattern 10 → ~50 bodies | ~3.8 s (up to 20 s in a larger viewport) |
| Speech model ready (cached network, sandbox) | ~5–7 s |
| JS heap after create/delete churn | ~43 MB (excludes WASM and GPU memory) |

The 60 FPS target, hand-tracking rate and gesture latency were **not measured** on reference hardware. Use Settings → Developer diagnostics to read them on your machine.

## Defects found and fixed during QA
- "rotate … around" parsed as fillet.
- Oversize fillet produced a corrupt solid.
- A fast hand movement or reacquisition left gesture tracking stuck.
- The service worker stalled speech model loading.
- MediaPipe 1.x telemetry.
- "exit print mode" entered print mode.
- Mirrored view cube.
