// Restore pinned device assets before deployment. Generated files are not committed.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log("copied    ", to);
};
const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const download = (url, to, sha) => {
  if (fs.existsSync(to) && digest(to) === sha) return console.log("verified  ", to);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temp = to + ".tmp";
  try {
    execFileSync("curl", ["--fail", "--location", "--retry", "2", "--connect-timeout", "20", "--max-time", "180", "--silent", "--show-error", url, "-o", temp], { stdio: "inherit" });
    if (digest(temp) !== sha) throw new Error("SHA-256 mismatch: " + to);
    fs.renameSync(temp, to);
    console.log("downloaded and verified", to);
  } finally {
    fs.rmSync(temp, { force: true });
  }
};
const wasm = "node_modules/@mediapipe/tasks-vision/wasm";
for (const f of fs.readdirSync(wasm).filter((f) => f.startsWith("vision_wasm"))) copy(`${wasm}/${f}`, `public/mediapipe/${f}`);
copy("node_modules/vosk-browser/dist/vosk.js", "public/vendor/vosk.js");
download("https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task", "public/models/hand_landmarker.task", "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1");
download("https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz", "public/models/vosk-model-small-en-us-0.15.tar.gz", "f0b24bb92a48ca575b6a96500d6b543f0f079c573dfe85bbe16001fc0404e1d8");
