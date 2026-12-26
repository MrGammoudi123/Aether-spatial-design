import { chromium } from "playwright";
import fs from "node:fs";
import { serve } from "./serve.mjs";

const shots = "tests/screenshots";
const server = await serve(4187);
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
const fresh = async () => { await page.goto("http://localhost:4187/"); await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 }); await page.click("text=Launch Studio"); };
const stage = () => page.locator("#stage").boundingBox();
const screenOf = (p) => page.evaluate((p) => { const v = window.__aether.viewport; return v.project(v.camera.position.clone().set(...p)); }, p);

await fresh();
const vol = () => state("s.results[s.project.bodies[0].id].volume");
// responsive layouts
await page.setViewportSize({ width: 1366, height: 768 });

// performance (software rendering)
const perf = [];
const measure = async (label) => { await run("isometric view"); await page.waitForTimeout(3000); const s = await page.evaluate(() => window.__aether.viewport.getStats()); perf.push({ label, fps: +s.fps.toFixed(1), triangles: s.triangles, calls: s.calls }); };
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
