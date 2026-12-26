# Architecture

```
voice (Vosk / browser) ┐
typed text ────────────┼─> parser ─> Intent ─> core/commands ─┐
buttons / inspector ───┘                                      ├─> core/model (queued, validated commit)
webcam ─> MediaPipe ─> GestureEngine ─> core/session ─────────┤        │
mouse / touch ────────────────────────────┘                   │        v
                                             Project (parametric, source of truth)
                                                              │
                              geometry worker: OpenCascade eval, STEP, slicer, analysis
                                                              │
                                        rendering/Viewport (derived, disposable)
```

**Representations**
1. `Project`: bodies (primitive, parameters, transform, ordered features). Only this is saved.
2. Exact B-rep, built in the worker from (1) and cached by parameter hash.
3. Tessellation with per-face and per-edge groups, for display and picking.
4. Temporary previews (`store.preview`, `store.drag`), never saved.
5. Welded print mesh in world space.
6. Slice and toolpath data, stamped with a model signature and discarded on any change.

**Commit path.** Mutations run through one promise queue. A draft is evaluated first. A failing new feature rejects the commit, so no history entry is created. Previews are latest-wins with one kernel job in flight.

**Threads.** CAD, slicing and analysis run in an inline Web Worker. Vosk runs in its own worker. MediaPipe inference runs on the main thread, processing only the latest frame at 30 Hz or less with adaptive back-off. Rendering uses `requestAnimationFrame`. High-frequency hand data stays outside React state.

**Coordinates.** Millimetres, Z up, everywhere (CAD, scene, STL), so there is no axis conversion. A body's world point is `position + pivot + Rz·Ry·Rx (p − pivot)`, where the pivot is the primitive's nominal centre.

**Choices.** Plain Three.js (no R3F) for direct control of picking and resources. Zustand for state. A ~40-line IndexedDB wrapper instead of Dexie. One geometry kernel (OCCT); Clipper only for 2D polygon work. WebGL2 only (no WebGPU path).

**Deployment shape.** The build is one `index.html`. The kernel WASM is gzip+base64 packed by `scripts/pack-kernel.mjs` (rerun it after upgrading `replicad-opencascadejs`).
