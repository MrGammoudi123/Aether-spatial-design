// Tests the real, bundled vision and speech engines using synthetic camera/audio devices.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { serve } from "./serve.mjs";
const server = await serve(4198);
const clip = process.env.AETHER_TEST_VIDEO;
if (!clip) throw new Error("Set AETHER_TEST_VIDEO to a Y4M clip containing a visible hand");
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}),
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--use-file-for-fake-video-capture="+clip,
    "--use-file-for-fake-audio-capture="+process.cwd()+"/tests/fixtures/audio/cmd1.wav", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required", "--no-sandbox"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, permissions: ["camera", "microphone"] });
  const failures = [], external = new Set();
  page.on("pageerror", e => failures.push(e.message));
  page.on("request", r => { if (/^https?:/.test(r.url()) && !r.url().includes("localhost:4198")) external.add(r.url()); });
  await page.addInitScript(() => {
    window.__streams = [];
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (options) => {
      const s = await real(options); window.__streams.push(s); return s;
    };
  });
  const state = (k) => page.evaluate(k => window.__aether.store.get()[k], k);
  await page.goto("http://localhost:4198/");
  await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 });
  await page.click("text=Launch Studio");
  await page.getByRole("button", { name: "Camera", exact: true }).click();
  await page.waitForFunction(() => ["on", "error"].includes(window.__aether.store.get().camera.status), null, { timeout: 120000 });
  console.log("CAMERA", await state("camera"));
  assert.equal((await state("camera")).status, "on");
  await page.waitForFunction(() => window.__aether.engine.hands.some(h => h.landmarks.length === 21), null, { timeout: 45000 });
  console.log("PASS: real 21-point hand inference");
  await page.getByRole("button", { name: "Camera", exact: true }).click();
  assert.equal((await state("camera")).status, "off");
  await page.waitForFunction(() => window.__streams.flatMap(s=>s.getTracks()).every(t=>t.readyState==="ended"));
  console.log("PASS: camera stopped all tracks");
  // Reopen then stop rapidly to catch late permission/model completions.
  await page.getByRole("button", { name: "Camera", exact: true }).click();
  await page.getByRole("button", { name: "Camera", exact: true }).click();
  await page.waitForTimeout(1000);
  assert.equal((await state("camera")).status, "off");
  await page.waitForFunction(() => window.__streams.flatMap(s=>s.getTracks()).every(t=>t.readyState==="ended"));
  console.log("PASS: cancelled start does not resurrect camera");
  await page.getByRole("button", { name: "Mic", exact: true }).click();
  await page.waitForFunction(() => ["on", "error"].includes(window.__aether.store.get().mic.status), null, { timeout: 150000 });
  console.log("MIC", await state("mic"));
  assert.equal((await state("mic")).status, "on");
  await page.waitForFunction(() => window.__aether.store.get().project.bodies.some(b=>b.type==="cylinder"), null, { timeout: 45000 });
  console.log("PASS: synthesized speech created cylinder");
  await page.getByRole("button", { name: "Stop devices" }).click();
  await page.waitForFunction(() => window.__streams.flatMap(s=>s.getTracks()).every(t=>t.readyState==="ended"));
  assert.equal((await state("mic")).status, "off");
  assert.equal((await state("camera")).status, "off");
  assert.deepEqual([...external], []);
  assert.deepEqual(failures, []);
  console.log("PASS: stop releases all media; no third-party requests or page errors");
} finally {
  await browser.close();
  server.close();
}
