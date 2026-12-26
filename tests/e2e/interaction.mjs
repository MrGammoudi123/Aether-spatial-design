import { chromium } from "playwright";
import fs from "node:fs";
import { serve } from "./serve.mjs";

const shots = "tests/screenshots";
const server = await serve(4186);
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const results = [];
const check = (name, ok, detail = "") => (results.push(!!ok), console.log(ok ? "PASS" : "FAIL", name, detail));
const state = (expr) => page.evaluate(`(() => { const s = window.__aether.store.get(); return ${expr}; })()`);
const idle = async () => { await page.waitForTimeout(250); await page.waitForFunction(() => window.__aether.store.get().busy === 0, null, { timeout: 60000 }); await page.waitForTimeout(250); };
const run = async (cmd) => { await page.fill("#command-input", cmd); await page.press("#command-input", "Enter"); await idle(); return state("s.log[s.log.length-1]"); };
const fresh = async () => { await page.goto("http://localhost:4186/"); await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 }); await page.click("text=Launch Studio"); };
const stage = () => page.locator("#stage").boundingBox();
const screenOf = (p) => page.evaluate((p) => { const v = window.__aether.viewport; return v.project(v.camera.position.clone().set(...p)); }, p);

await fresh();
// permission denial (no permission granted, fake device absent)
await page.click('button:has-text("Camera")');
await page.waitForFunction(() => window.__aether.store.get().camera.status === "error", null, { timeout: 30000 });
check("camera denial handled", true, await state("s.camera.detail"));

await run("create a box 40 by 40 by 20");
await run("front view"); await run("isometric view");
// mouse: click selects the top face, drag with move tool moves
let box = await stage();
let top = await screenOf([0, 0, 20]);
await page.mouse.click(box.x + top.x, box.y + top.y);
await page.waitForTimeout(400);
check("mouse face pick", await state("!!s.face && s.results[s.face.body].faces[s.face.index].normal[2] > 0.9"));
await run("move");
top = await screenOf([-12, -12, 20]);
await page.mouse.move(box.x + top.x, box.y + top.y);
await page.mouse.down();
await page.mouse.move(box.x + top.x + 90, box.y + top.y + 10, { steps: 12 });
await page.mouse.up();
await idle();
check("mouse drag move commits once", await state("s.project.bodies[0].position.some(v => v !== 0) && s.past[s.past.length-1].label === 'Move'"), String(await state("s.project.bodies[0].position")));
await run("undo");
check("undo restores position", await state("s.project.bodies[0].position.every(v => v === 0)"));

// rehearsal pinch: face push by gesture through the real gesture engine
await run("select");
await page.click('button:has-text("Rehearsal")');
await page.click('[data-tool="extrude"]'); await idle();
box = await stage();
top = await screenOf([0, 0, 20]);
await page.mouse.move(box.x + top.x, box.y + top.y);
await page.waitForTimeout(700);
await page.mouse.down();
await page.waitForTimeout(700);
for (let i = 1; i <= 10; i++) { await page.mouse.move(box.x + top.x, box.y + top.y - i * 8); await page.waitForTimeout(100); }
await page.waitForTimeout(900);
await page.screenshot({ path: `${shots}/13-gesture-extrude.png` });
const during = await state("s.pending && s.pending.feature.distance");
await page.mouse.up();
await page.waitForTimeout(700); await idle();
const h = await state("s.results[s.project.bodies[0].id].bbox.max[2]");
check("pinch-drag extrudes the face and keeps the base", h > 22 && (await state("s.results[s.project.bodies[0].id].bbox.min[2]")) === 0, `preview ${during} mm → height ${h}`);
check("one history entry per gesture", await state("s.past.filter(p => p.label.startsWith('extrude')).length === 1"));
await page.click('button:has-text("Rehearsal")');

// 20 changes, undo all, redo all
await run("select");
const vol = () => state("s.results[s.project.bodies[0].id].volume");
const trail = [await vol()];
for (let i = 1; i <= 20; i++) { await run(`set width to ${40 + i} millimeters`); trail.push(await vol()); }
let ok = true;
for (let i = 19; i >= 0; i--) { await run("undo"); ok &&= Math.abs((await vol()) - trail[i]) < 1e-6; }
for (let i = 1; i <= 20; i++) { await run("redo"); ok &&= Math.abs((await vol()) - trail[i]) < 1e-6; }
check("G11 20x undo/redo", ok);

// booleans through commands
await run("select all"); await run("delete selected");
await run("create a box 40 by 40 by 10");
await run("create a cylinder diameter 20 height 30");
await run("move it left 40"); 
await run("center the object");
await run("select all");
let r = await run("subtract the second object");
check("boolean subtract", r.ok && Math.abs((await vol()) - (16000 - Math.PI * 1000)) < 1e-2, r.text);
await run("duplicate");
check("duplicate", await state("s.project.bodies.length === 2"));
r = await run("make it hollow");
await run("create a circular pattern");
check("circular pattern", await state("s.project.bodies.length >= 7"), String(await state("s.project.bodies.length")));
await run("select all"); await run("delete selected");

// templates + display modes + sketch
await page.click('[data-tool="create"]'); await page.click("text=Engineering templates");
await page.click("text=Mechanical bracket"); await page.click("text=Add to scene"); await idle();
check("template added", await state("s.project.bodies.length === 1 && s.project.bodies[0].features.length === 4"));
await run("holographic view"); await page.waitForTimeout(800);
await page.screenshot({ path: `${shots}/14-holographic.png` });
await run("select all"); await run("delete selected");
await run("create a box 50 by 40 by 10"); await run("select the top face");
await page.click('[data-tool="sketch"]');
const svg = await page.locator('[role="dialog"] svg').boundingBox();
for (const [x, y] of [[0.35, 0.35], [0.65, 0.4], [0.5, 0.65]]) await page.mouse.click(svg.x + svg.width * x, svg.y + svg.height * y);
await page.screenshot({ path: `${shots}/15-sketch.png` });
await page.click("text=Cut pocket"); await idle();
check("polygon sketch pocket cuts material", (await vol()) < 20000, String(await vol()));
await run("realistic view"); await page.waitForTimeout(500);
await page.screenshot({ path: `${shots}/16-realistic.png` });
await run("engineering view");

// responsive layouts
for (const [w, hh, name] of [[1024, 768, "tablet"], [390, 844, "mobile"], [844, 390, "landscape"]]) {
  await page.setViewportSize({ width: w, height: hh }); await page.waitForTimeout(900);
  await run("isometric view"); await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/17-${name}.png` });
  const over = await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, canvas: document.querySelector("#stage").getBoundingClientRect().height }));
  check(`layout ${w}x${hh}`, over.x <= 0 && over.canvas > 100, JSON.stringify(over));
}
await page.setViewportSize({ width: 1920, height: 1080 });

// performance (software rendering)
const perf = [];
const measure = async (label) => { await page.waitForTimeout(2500); const s = await page.evaluate(() => window.__aether.viewport.getStats()); perf.push({ label, fps: +s.fps.toFixed(1), triangles: s.triangles, calls: s.calls }); };
await run("select all"); await run("delete selected"); await measure("empty");
await run("create a cube"); await measure("1 object");
let t = Date.now(); await run("create a linear pattern 10"); const t10 = Date.now() - t; await measure("10 objects");
await run("select the last object"); t = Date.now(); await run("create a linear pattern 21"); await run("select the last object"); await run("create a linear pattern 21"); const t50 = Date.now() - t; await measure(`${await state("s.project.bodies.length")} objects`);
await run("select all"); await run("delete selected");
for (let i = 0; i < 10; i++) { await run("create a torus"); await run("delete selected"); }
const heap = await page.evaluate(() => performance.memory?.usedJSHeapSize);
await run("create a sphere"); await run("prepare for printing");
t = Date.now(); await run("slice at 0.1 millimeters"); await page.waitForFunction(() => window.__aether.store.get().print.slice, null, { timeout: 90000 });
perf.push({ label: "slice sphere 400 layers", ms: Math.round(await state("s.print.slice.ms")), wall: Date.now() - t, layers: await state("s.print.slice.layers.length") });
perf.push({ label: "heap MB after churn", value: heap && Math.round(heap / 1048576) });
perf.push({ label: "pattern to 10 bodies ms", value: t10 }, { label: "grow 10→50 bodies ms", value: t50 });
console.log("PERF", JSON.stringify(perf));
fs.writeFileSync("tests/performance.json", JSON.stringify(perf, null, 2));

// offline reload through the service worker
await page.evaluate(() => navigator.serviceWorker.ready);
await context.setOffline(true);
await page.reload();
await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 });
await page.click("text=Launch Studio");
await run("create a box 10 by 10 by 10");
check("offline: reload, model and kernel work", (await state("s.project.bodies.length")) === 1 && Math.abs((await vol()) - 1000) < 1e-6);
await context.setOffline(false);

console.log(`${results.filter(Boolean).length}/${results.length} passed; page errors:`, errors.length ? errors : "none");
await browser.close(); server.close();
process.exit(results.every(Boolean) ? 0 : 1);
