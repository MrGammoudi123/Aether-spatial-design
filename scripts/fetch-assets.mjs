// Self-host every optional runtime asset so the deployed app needs no third-party host.
// Usage: node scripts/fetch-assets.mjs   (run before `npm run build`)
import fs from "node:fs";
import path from "node:path";

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log("copied    ", to);
};
const download = async (url, to) => {
  if (fs.existsSync(to)) return console.log("present   ", to);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, Buffer.from(await res.arrayBuffer()));
  console.log("downloaded", to);
};

const wasm = "node_modules/@mediapipe/tasks-vision/wasm";
for (const f of fs.readdirSync(wasm).filter((f) => f.startsWith("vision_wasm"))) copy(`${wasm}/${f}`, `public/mediapipe/${f}`);
copy("node_modules/vosk-browser/dist/vosk.js", "public/vendor/vosk.js");
await download("https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task", "public/models/hand_landmarker.task");
await download("https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz", "public/models/vosk-model-small-en-us-0.15.tar.gz");
