// Real MediaPipe inference through getUserMedia, fed by a synthetic camera clip built from hand photos.
import { chromium } from "playwright";
import fs from "node:fs";
import { serve } from "./serve.mjs";

const W = 640, H = 480, clip = "/tmp/hand.y4m";
const uri = (f) => "data:image/jpeg;base64," + fs.readFileSync(f).toString("base64");
{
  const b = await chromium.launch();
  const p = await b.newPage();
  const fd = fs.openSync(clip, "w");
  fs.writeSync(fd, `YUV4MPEG2 W${W} H${H} F15:1 Ip A1:1 C420jpeg\n`);
  const imgs = [uri("tests/fixtures/hand-open.jpg"), uri("tests/fixtures/hand-pinch.jpg")];
  await p.setContent(`<canvas id=c width=${W} height=${H}></canvas>`);
  await p.evaluate(async (s) => { window.imgs = await Promise.all(s.map((u) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = u; }))); }, imgs);
  const frame = async (img, dx) => {
    const b64 = await p.evaluate(([img, dx, W, H]) => {
      const g = document.getElementById("c").getContext("2d");
      const i = window.imgs[img];
      g.fillStyle = "#bbb"; g.fillRect(0, 0, W, H);
      g.drawImage(i, 0, 0, 4, 4, 0, 0, W, H);
      const k = Math.max(W / i.width, H / i.height) * 0.92;
      g.drawImage(i, (W - i.width * k) / 2 + dx, (H - i.height * k) / 2, i.width * k, i.height * k);
      const d = g.getImageData(0, 0, W, H).data;
      const out = new Uint8Array(W * H * 1.5);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4, r = d[o], gg = d[o + 1], bb = d[o + 2];
        out[y * W + x] = 0.299 * r + 0.587 * gg + 0.114 * bb;
        if (!(x & 1) && !(y & 1)) {
          const c = (y / 2) * (W / 2) + x / 2;
          out[W * H + c] = -0.169 * r - 0.331 * gg + 0.5 * bb + 128;
          out[W * H * 1.25 + c] = 0.5 * r - 0.419 * gg - 0.081 * bb + 128;
        }
      }
      let s = ""; for (let i = 0; i < out.length; i += 32768) s += String.fromCharCode(...out.subarray(i, i + 32768));
      return btoa(s);
    }, [img, dx, W, H]);
    return Buffer.from(b64, "base64");
  };
  const write = (buf, n) => { for (let i = 0; i < n; i++) { fs.writeSync(fd, "FRAME\n"); fs.writeSync(fd, buf); } };
  write(await frame(0, 0), 60);
  write(await frame(1, 0), 45);
  for (let k = 1; k <= 15; k++) write(await frame(1, -k * 6), 4); // moving left in camera = right when mirrored
  write(await frame(1, -90), 30);
  write(await frame(0, -90), 45);
  fs.closeSync(fd);
  await b.close();
}

const server = await serve(4182);
const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${clip}`, "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const external = new Set();
const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, permissions: ["camera"] });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.context().on("request", (r) => /^https?:/.test(r.url()) && !r.url().includes("localhost") && external.add(new URL(r.url()).host));
await page.goto("http://localhost:4182/");
await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 });
await page.click("text=Launch Studio");
await page.fill("#command-input", "create a box 40 by 40 by 20");
await page.press("#command-input", "Enter");
await page.waitForFunction(() => window.__aether.store.get().project.bodies.length === 1);
await page.waitForTimeout(800);
await page.fill("#command-input", "move");
await page.press("#command-input", "Enter");
await page.evaluate(() => {
  window.__seen = { frames: 0, landmarks: 0, poses: {}, states: {}, hand: "", score: 0 };
  setInterval(() => {
    const e = window.__aether.engine;
    for (const h of e.hands) {
      window.__seen.frames++; window.__seen.landmarks = h.landmarks.length; window.__seen.poses[h.pose] = (window.__seen.poses[h.pose] || 0) + 1;
      window.__seen.hand = h.handedness; window.__seen.score = h.score;
    }
    window.__seen.states[e.state] = 1;
  }, 100);
});
await page.click('button:has-text("Camera")');
await page.waitForFunction(() => ["on", "error"].includes(window.__aether.store.get().camera.status), null, { timeout: 120000 });
console.log("camera", await page.evaluate(() => window.__aether.store.get().camera));
let shot = false;
for (let i = 0; i < 90; i++) {
  await page.waitForTimeout(500);
  const pose = await page.evaluate(() => window.__aether.engine.hands[0]?.pose);
  if (pose === "open" && !shot) { await page.screenshot({ path: "tests/screenshots/12-camera-hand.png" }); shot = true; }
  const moved = await page.evaluate(() => window.__aether.store.get().project.bodies[0].position.some((v) => Math.abs(v) > 0.5));
  if (moved && i > 20) break;
}
const out = await page.evaluate(() => ({ seen: window.__seen, position: window.__aether.store.get().project.bodies[0].position, undo: window.__aether.store.get().past.map((p) => p.label) }));
console.log(JSON.stringify(out));
await page.click("text=Stop devices");
console.log("third-party hosts contacted:", [...external]);
console.log("after stop", await page.evaluate(() => window.__aether.store.get().camera.status), "errors", errors);
await browser.close();
server.close();
