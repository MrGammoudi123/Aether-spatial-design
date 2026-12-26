/// <reference lib="webworker" />
/** Heavy computation off the UI thread: CAD evaluation, STEP, interference, slicing, analysis. */
import initOC from "./occt-glue.js";
import { evaluate, interference, setKernel, toSTEP } from "./kernel";
import { slicer } from "../printing/slicer";
import { analyzePrint, weld } from "./mesh";

let ready: Promise<void> | null = null;
let cancelled = new Set<number>();
const cache = new Map<string, any>();

async function boot(dataUrl: string) {
  // plain base64 (optionally with a data: prefix)
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  // the wasm ships gzip-compressed inside the app bundle
  let wasm: ArrayBuffer = bytes.buffer;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b)
    wasm = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  // the Emscripten glue fetches by URL, so hand it an in-memory blob
  const url = URL.createObjectURL(new Blob([wasm], { type: "application/wasm" }));
  const oc = await (initOC as any)({ wasmBinary: wasm, locateFile: () => url, print: () => {}, printErr: () => {} });
  URL.revokeObjectURL(url);
  setKernel(oc);
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, op, args } = ev.data;
  if (op === "cancel") {
    cancelled.add(args);
    return;
  }
  const reply = (result: unknown) => self.postMessage({ id, result });
  try {
    if (op === "init") {
      ready = boot(args);
      await ready;
      return reply(true);
    }
    await ready;
    const t0 = performance.now();
    if (op === "evaluate") {
      const { body, tolerance } = args;
      // cache on geometry only: transform and material never change the local solid
      const key = JSON.stringify([body.type, body.params, body.features, body.mesh?.length, tolerance]);
      let res = cache.get(key);
      if (!res) {
        res = evaluate(body, tolerance);
        cache.set(key, res);
        if (cache.size > 80) cache.delete(cache.keys().next().value!);
      }
      return reply({ ...res, ms: performance.now() - t0 });
    }
    if (op === "step") return reply(await toSTEP(args));
    if (op === "interference") return reply(interference(args));
    if (op === "analyze") return reply(analyzePrint(args.bodies, args.bed, args.nozzle));
    if (op === "slice") {
      const meshes = args.bodies.map((b: any) => weld(b.positions, b.indices));
      const gen = slicer(meshes, args.profile, args.density);
      let step = gen.next();
      let last = performance.now();
      while (!step.done) {
        if (performance.now() - last > 60) {
          self.postMessage({ id, progress: step.value });
          await new Promise((r) => setTimeout(r, 0));
          if (cancelled.has(id)) {
            cancelled.delete(id);
            throw new Error("cancelled");
          }
          last = performance.now();
        }
        step = gen.next();
      }
      return reply({ ...step.value, ms: performance.now() - t0 });
    }
    throw new Error("Unknown operation " + op);
  } catch (e) {
    self.postMessage({ id, error: e instanceof Error ? e.message : "The geometry kernel failed on this input" });
  }
};
