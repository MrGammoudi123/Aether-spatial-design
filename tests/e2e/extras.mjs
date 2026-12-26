// Self-hosted assets, sandboxed iframe, file://, import/export formats, measure, macros, tutorial.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { serve } from "./serve.mjs";

const results = [];
const check = (name, ok, detail = "") => (results.push(!!ok), console.log(ok ? "PASS" : "FAIL", name, detail));
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const server = await serve(4189);
const make = async (url) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(url);
  return page;
};
const api = (target, page) => {
  const state = (expr) => target.evaluate(`(() => { const s = window.__aether.store.get(); return ${expr}; })()`);
  const run = async (cmd) => {
    await target.fill("#command-input", cmd);
    await target.press("#command-input", "Enter");
    await page.waitForTimeout(400);
    await target.waitForFunction(() => window.__aether.store.get().busy === 0, null, { timeout: 60000 });
    await page.waitForTimeout(400);
    return state("s.log[s.log.length-1]");
  };
  return { state, run };
};

let page = await make("http://localhost:4189/");
await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 });
await page.click("text=Launch Studio");
let { state, run } = api(page, page);
await run("create a box 40 by 30 by 20");
// STEP export
await page.click('button:has-text("Export")');
const [step] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click("text=STEP (CAD)")]);
const stepText = fs.readFileSync(await step.path(), "utf8");
check("STEP export", stepText.startsWith("ISO-10303-21") && stepText.includes("MANIFOLD_SOLID_BREP"), `${stepText.length} bytes`);
// STL re-import
await page.locator('[role="dialog"] input[type=file]').setInputFiles("samples/plate.stl");
await page.waitForFunction(() => window.__aether.store.get().project.bodies.length === 2, null, { timeout: 60000 });
await page.waitForTimeout(800);
check("STL import as mesh", await state("s.project.bodies[1].type === 'mesh' && Math.abs(s.results[s.project.bodies[1].id].volume - 19452.7) < 2"), String(await state("s.results[s.project.bodies[1].id].volume")));
let r = await run("round the corners");
check("mesh CAD edit honestly refused", !r.ok && /not parametric/.test(r.text), r.text);
await run("delete selected");
// point-to-point measure with snapping to corners
await run("select the cube"); await run("top view"); await run("measure");
await page.click('[data-tool="measure"]');
await page.waitForTimeout(800);
const at = (p) => page.evaluate((p) => { const v = window.__aether.viewport; const s = v.project(v.camera.position.clone().set(...p)); const b = document.querySelector("#stage").getBoundingClientRect(); return { x: s.x + b.x, y: s.y + b.y }; }, p);
for (const p of [[-20, -15, 20], [20, 15, 20]]) { const s = await at(p); await page.mouse.click(s.x + (p[0] < 0 ? 3 : -3), s.y + (p[1] < 0 ? -3 : 3)); await page.waitForTimeout(500); }
const d = await state("s.points.length === 2 && Math.hypot(...s.points[0].map((v, i) => v - s.points[1][i]))");
check("two-point distance snaps to corners", Math.abs(d - 50) < 1e-3, String(d));
await run("select");
// macro record and replay
await page.click('button:has-text("Macros")'); await page.click("text=Start recording");
await run("create a cylinder diameter 10 height 12");
await run("move it up 5");
await page.click('button:has-text("Rec ")'); await page.click("text=Save macro");
await page.locator('[role="dialog"] textarea').fill("create a cylinder diameter 14 height 12\nmove it up 9");
await page.click('[role="dialog"] button:has-text("Run")');
await page.waitForFunction(() => window.__aether.store.get().project.bodies.some((b) => b.params.diameter === 14 && b.position[2] === 9), null, { timeout: 30000 }).then(() => check("macro replay with edited parameters", true), () => check("macro replay with edited parameters", false));
// tutorial: every step checks real model state
await run("select all"); await run("delete selected");
await page.click('button[title="Home"]'); await page.click("text=Interactive tutorial");
for (let i = 0; i < 6; i++) { await page.click("text=Do it for me", { timeout: 40000 }); await page.waitForTimeout(3500); }
check("guided challenge completes", await page.isVisible("text=You built a real printable"));

// sandboxed iframe (no same-origin): storage, caches and service worker are unavailable
const wrap = await make("about:blank");
const errors = [];
wrap.on("pageerror", (e) => errors.push(e.message));
await wrap.goto("http://localhost:4189/");
await wrap.setContent(`<iframe sandbox="allow-scripts allow-forms allow-downloads" src="http://localhost:4189/index.html" style="width:1300px;height:740px;border:0"></iframe>`);
const frame = await (await wrap.waitForSelector("iframe")).contentFrame();
await frame.waitForSelector("text=CAD kernel ready", { timeout: 90000 }).then(async () => {
  await frame.locator("text=Launch Studio").click({ noWaitAfter: true });
  const f = api(frame, wrap);
  await f.run("create a cube");
  await wrap.waitForTimeout(1500);
  check("sandboxed iframe models", (await f.state("s.project.bodies.length")) === 1, `save state: ${await f.state("s.saveState")}`);
}, () => check("sandboxed iframe models", false, errors.join(";")));

// plain file:// (double-click the built index.html)
for (const c of browser.contexts()) await c.close();
page = await make("file://" + path.resolve("dist/index.html"));
await page.waitForSelector("text=CAD kernel ready", { timeout: 90000 }).then(async () => {
  await page.click("text=Launch Studio");
  const f = api(page, page);
  await f.run("create a box 10 by 10 by 10");
  await f.run("slice at 0.2");
  await page.waitForTimeout(2000);
  check("file:// modeling and slicing", (await f.state("s.print.slice?.layers.length")) === 50);
}, () => check("file:// modeling and slicing", false));

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
await browser.close(); server.close();
process.exit(results.every(Boolean) ? 0 : 1);
