// Real Vosk recognition through getUserMedia, fed with synthesised (eSpeak) audio fixtures.
import { chromium } from "playwright";
import fs from "node:fs";
import { createRequire } from "node:module";
import { serve } from "./serve.mjs";
const require = createRequire(import.meta.url);
const mespeak = require("mespeak");
mespeak.loadConfig(require("mespeak/src/mespeak_config.json"));
mespeak.loadVoice(require("mespeak/voices/en/en-us.json"));

/** prepend/append silence to a PCM wav */
function padded(buf, seconds) {
  const rate = buf.readUInt32LE(24);
  const data = buf.subarray(44);
  const silence = Buffer.alloc(Math.round(rate * seconds) * 2);
  const out = Buffer.concat([buf.subarray(0, 44), silence, data, silence]);
  out.writeUInt32LE(out.length - 8, 4);
  out.writeUInt32LE(out.length - 44, 40);
  return out;
}

const cases = [
  { say: "create a box eighty by fifty by twenty", ok: (s) => s.project.bodies.some((b) => b.params.width === 80 && b.params.depth === 50 && b.params.height === 20) },
  { say: "create a cylinder", ok: (s) => s.project.bodies.some((b) => b.type === "cylinder") },
  { say: "show wireframe", ok: (s) => s.display.wireframe },
  { say: "create a sphere", ok: (s) => s.project.bodies.some((b) => b.type === "sphere") },
];
const server = await serve(4183);
const report = [];
fs.mkdirSync("tests/fixtures/audio", { recursive: true });
for (const [i, c] of cases.entries()) {
  const wav = `tests/fixtures/audio/cmd${i}.wav`;
  fs.writeFileSync(wav, padded(Buffer.from(mespeak.speak(c.say, { rawdata: "buffer", speed: 125, pitch: 45, wordgap: 2 })), 1.5));
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${process.cwd()}/${wav}`, "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ permissions: ["microphone"] });
  const external = new Set();
  page.context().on("request", (r) => /^https?:/.test(r.url()) && !r.url().includes("localhost") && external.add(new URL(r.url()).host));
  await page.goto("http://localhost:4183/");
  await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 });
  await page.click("text=Launch Studio");
  const t0 = Date.now();
  await page.click('button:has-text("Mic")');
  await page.waitForFunction(() => ["on", "error"].includes(window.__aether.store.get().mic.status), null, { timeout: 180000 });
  const status = await page.evaluate(() => window.__aether.store.get().mic);
  const load = ((Date.now() - t0) / 1000).toFixed(1);
  let passed = false;
  for (let k = 0; k < 50 && !passed && status.status === "on"; k++) {
    await page.waitForTimeout(500);
    passed = await page.evaluate(`(${c.ok.toString()})(window.__aether.store.get())`);
  }
  const heard = await page.evaluate(() => window.__aether.store.get().log.slice(0, 3).map((l) => l.text));
  report.push({ say: c.say, passed, heard, load: load + " s", status: status.status, detail: status.detail, thirdParty: [...external] });
  console.log(JSON.stringify(report.at(-1)));
  await browser.close();
}
server.close();
console.log(`${report.filter((r) => r.passed).length}/${report.length} spoken commands produced the expected model state`);
