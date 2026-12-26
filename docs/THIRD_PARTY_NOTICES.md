# Third-party notices

| Component | Version | Licence | Text |
|---|---|---|---|
| Open CASCADE Technology (in replicad-opencascadejs) | 1.2.1 | LGPL-2.1 (with OCCT exception) | `licenses/replicad-opencascadejs.txt`, `licenses/OCCT-LGPL-exception.txt` |
| replicad | 1.2.2 | MIT | `licenses/replicad.txt` |
| three.js | 0.180.0 | MIT | `licenses/three.txt` |
| React | 19.2 | MIT | `licenses/react.txt` |
| Zustand | 5 | MIT | `licenses/zustand.txt` |
| clipper-lib (Clipper, Angus Johnson) | 6.4.2 | BSL-1.0 | `licenses/BSL-1.0.txt` |
| MediaPipe Tasks Vision | 0.10.21 | Apache-2.0 | `licenses/Apache-2.0.txt` |
| MediaPipe Hand Landmarker model (downloaded at run time or by script) | float16/1 | Apache-2.0 per Google's model card | same |
| vosk-browser | 0.0.8 | Apache-2.0 | same |
| vosk-model-small-en-us (downloaded at run time or by script) | 0.15 | Apache-2.0 per alphacephei.com/vosk/models | same |
| Tailwind CSS, clsx, tailwind-merge, Vite, vite-plugin-singlefile | — | MIT | — |

Test-only tools, not distributed in the app: Vitest (MIT), Playwright (Apache-2.0), meSpeak (GPL, generates audio fixtures), trimesh (MIT).

**LGPL obligations.** `src/geometry/occt.data.js` is the unmodified replicad-opencascadejs WASM, gzip+base64 encoded. `occt-glue.js` is its loader with one URL expression replaced (see `scripts/pack-kernel.mjs`). Source and build configuration: https://github.com/sgenoud/replicad (`packages/replicad-opencascadejs`) and https://github.com/Open-Cascade-SAS/OCCT. To use a modified kernel, replace the package files, run `node scripts/pack-kernel.mjs`, then `npm run build`. Keep these notices with any redistribution of `dist/`.

No third-party art, fonts or audio are bundled. Icons and sounds are original. The hand photos in `tests/fixtures` are AI-generated test inputs. Check licence terms against your own distribution needs; this list is not legal advice.
