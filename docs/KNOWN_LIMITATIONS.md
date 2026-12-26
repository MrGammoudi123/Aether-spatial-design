# Known limitations and risks

**Not implemented:** G-code, 3MF, support generation, mesh repair, WebGPU, languages other than English, relative depth gestures, custom pivot editing, body-to-body align commands, text features, visual regression tests.

**Partial**
- Face offset, sketch, hole and shell work on planar faces only. A face offset after a fillet raises the flat region only.
- Ribs are made with sketches or Booleans; there is no dedicated rib tool.
- Mirror flips the body across a world plane (duplicate first to keep the original).
- "Brushed titanium" is a metallic material without a brush texture.
- Thin-wall and overhang analysis are approximate. Floating-part detection uses bounding boxes.
- Imported meshes can only be transformed, sectioned, sliced and exported.

**Risks**
- Real-world hand and speech accuracy is unverified: lighting, accents and noise matter. Calibrate, or use typed commands.
- The small Vosk model may miss technical words such as "chamfer" or "fillet"; "round the corners" is an alternative.
- MediaPipe runs on the main thread, so slow devices may stutter while tracking.
- Very complex models rebuild their whole feature history on each edit.
- Production builds self-host pinned vision and speech assets. A first visit must download the relevant runtime/model; subsequent use can reuse cached assets. Real physical camera and microphone reliability still depends on device permissions, hardware and browser support.
- The single-file build takes a few seconds to parse and unpack the CAD kernel on slow devices, and needs `DecompressionStream`.
- Browser storage can be evicted; export the project JSON for backups.
