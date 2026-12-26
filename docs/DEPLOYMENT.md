# Deployment

`npm run build` produces `dist/index.html` (about 11 MB, 7.8 MB gzipped) plus `sw.js`, `manifest.webmanifest` and `icon.svg`.

- **Modeling only:** serve or double-click `index.html`. `file://` was tested for modeling and slicing.
- **Camera and microphone:** serve over HTTPS (or localhost) as a top-level page. In an embedded preview, use "Open in new tab" in the Camera & microphone dialog. An embedding iframe needs `allow="camera; microphone"`.
- **Offline / PWA:** deploy the whole `dist/` folder so `sw.js` registers.
- **Self-hosted assets:** run `node scripts/fetch-assets.mjs` before building. The app prefers `./mediapipe`, `./vendor` and `./models`, and otherwise falls back to jsDelivr, Google Storage and the vosk-browser GitHub Pages site.
- Serve `.tar.gz` as a plain binary (no `Content-Encoding: gzip`), and `.wasm` as `application/wasm`.
- No special isolation headers are needed (single-threaded WASM).
