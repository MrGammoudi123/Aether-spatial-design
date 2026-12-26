# Device reliability fix
- Production previously omitted the pinned device assets, relying on external hosts at runtime. The build now restores the locked MediaPipe WASM and Vosk runtime from npm, and verifies official model downloads by SHA-256. The app remains static.
- Cancelled or stale camera/mic starts cannot override newer sessions; camera disconnect/inference exceptions and undefined speech-engine rejections now surface useful errors. Stopping releases tracks and clears buffered utterances.
- Standalone voice tool commands (move, rotate, select) are no longer held indefinitely as partial fragments. Touch cancellation releases push-to-talk.
- Shell cache version bumped; root-relative model resolution handles nested URLs.
- Verification on Chromium 158, synthetic media devices with real MediaPipe/Vosk: 21 hand landmarks, stop/restart cancellation, cylinder creation from recorded synthesized speech, all tracks ended on Stop Devices; no third-party network requests or page errors. Unit tests 99/99, TypeScript and production build passed. Physical camera, accents, iOS and Android hardware remain unverified.
