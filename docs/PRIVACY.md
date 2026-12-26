# Privacy

- Camera and microphone start only after you press Enable, independently. Indicators stay visible, and **Stop devices** ends all media tracks.
- Camera frames are processed in the page by MediaPipe. They are not stored or uploaded.
- The default speech engine (Vosk) processes audio on-device. Audio is not retained.
- The optional browser speech service may send audio to the browser vendor. It requires explicit consent each time it is enabled.
- No analytics or API keys. `@mediapipe/tasks-vision` is pinned to 0.10.21 because the 1.x bundle tested here posted usage logs to `odml.pa.googleapis.com`. With self-hosted assets, the camera and speech tests made no third-party requests.
- Without self-hosting, first use downloads runtime files from jsDelivr, Google Storage (vision) and GitHub Pages (speech model). Those hosts see an ordinary HTTP request (IP address, user agent).
- Stored locally: projects (IndexedDB), settings and calibration numbers (localStorage), cached assets (Cache Storage / IndexedDB). Clear site data to remove them.
- Imported files are size-limited and validated; nothing in them is executed.
