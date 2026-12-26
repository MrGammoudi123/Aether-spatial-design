/** Print Studio actions: placement, analysis, slicing, playback and export. */
import { get, notify, patch, set } from "../state/store";
import { commit, enqueue, modelSignature, sceneBounds, worldPositions } from "./model";
import { evaluateBody, kernelCall, startSlice } from "../geometry/client";
import { transformPositions, round } from "../geometry/math";
import { toAsciiSTL, toBinarySTL, weld, topology, parseSTL, type Analysis } from "../geometry/mesh";
import { download, safeFilename } from "../storage/db";
import { play } from "../audio/sfx";
import { layerPaths, type SliceResult } from "../printing/slicer";
import type { Body } from "../types";

const bodiesOrThrow = () => {
  const { project } = get();
  if (!project.bodies.length) throw new Error("There is nothing to print yet.");
  return project.bodies;
};

/** Drop every body onto Z=0 (keeping stacked relationships) and centre the arrangement. */
export function placeOnBed(): Promise<boolean> {
  if (!get().project.bodies.length) return Promise.resolve(false);
  const b = sceneBounds();
  const d = [-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -b.min[2]].map((v) => round(v, 4));
  if (d.every((v) => Math.abs(v) < 1e-3)) return Promise.resolve(true);
  return commit("Place on print bed", (p) => p.bodies.forEach((x) => (x.position = x.position.map((v, i) => round(v + d[i], 4)) as typeof x.position)));
}

export async function preparePrint() {
  bodiesOrThrow();
  set({ pending: null, preview: null, tool: "select", face: null, edges: null });
  patch("section", { on: false });
  await placeOnBed();
  patch("print", { on: true });
  set({ view: { name: "print", n: get().view.n + 1 } });
}

const printBodies = () => get().project.bodies.map((b) => ({ name: b.name, positions: worldPositions(b), indices: get().results[b.id].indices }));

export async function runAnalysis(): Promise<string> {
  bodiesOrThrow();
  await enqueue(async () => {});
  if (!get().print.on) await preparePrint();
  const { project } = get();
  const sig = modelSignature(project);
  set((s) => ({ busy: s.busy + 1 }));
  try {
    const a = await kernelCall<Analysis>("analyze", { bodies: printBodies(), bed: project.print.bed, nozzle: project.print.nozzle });
    let intersections = "Not evaluated (imported meshes are excluded from the exact test)";
    if (project.bodies.every((b) => b.type !== "mesh")) {
      const hits = await kernelCall<{ a: string; b: string; volume: number }[]>("interference", project.bodies);
      intersections = hits.length ? hits.map((h) => `${h.a} ∩ ${h.b}: ${h.volume.toFixed(1)} mm³`).join("; ") : "No overlapping bodies";
      a.checks.push({ id: "intersect", label: "Intersecting bodies", status: hits.length ? "warning" : "passed", detail: intersections });
    } else a.checks.push({ id: "intersect", label: "Intersecting bodies", status: "not evaluated", detail: intersections });
    patch("print", { analysis: { ...a, sig, intersections } });
    const failed = a.checks.filter((c) => c.status === "failed").length;
    const warn = a.checks.filter((c) => c.status === "warning").length;
    return `Printability: ${failed} failed, ${warn} warning(s), ${a.checks.filter((c) => c.status === "passed").length} passed`;
  } finally {
    set((s) => ({ busy: s.busy - 1 }));
  }
}

let cancelSlice: (() => void) | null = null;
export const cancelSlicing = () => cancelSlice?.();

export async function runSlice(layerHeight?: number): Promise<string> {
  bodiesOrThrow();
  await enqueue(async () => {});
  if (layerHeight !== undefined) {
    if (!(layerHeight >= 0.04 && layerHeight <= 2)) throw new Error("Layer height must be between 0.04 and 2 mm");
    set((s) => ({ project: { ...s.project, print: { ...s.project.print, layerHeight } } }));
  }
  if (!get().print.on) await preparePrint();
  cancelSlice?.();
  const { project } = get();
  const sig = modelSignature(project);
  patch("print", { progress: 0, slice: null, playing: false, sim: false, stale: false });
  const job = await startSlice<SliceResult & { ms: number }>({ bodies: printBodies(), profile: project.print, density: project.density }, (p) => patch("print", { progress: p }));
  cancelSlice = job.cancel;
  try {
    const result = await job.promise;
    if (modelSignature(get().project) !== sig) throw new Error("Model changed during slicing — slice again");
    patch("print", { slice: { ...result, sig }, progress: null, layer: Math.floor(result.layers.length / 2) });
    play("done");
    return `Sliced into ${result.layers.length} layers of ${project.print.layerHeight} mm`;
  } catch (e) {
    patch("print", { progress: null });
    throw e;
  } finally {
    cancelSlice = null;
  }
}

export function setLayer(i: number): string {
  const s = get().print.slice;
  if (!s) throw new Error("Slice the model first.");
  const layer = Math.max(0, Math.min(s.layers.length - 1, Math.round(i)));
  patch("print", { layer, playing: false, sim: false });
  if (!get().print.on) patch("print", { on: true });
  return `Layer ${layer + 1} of ${s.layers.length} (z ${s.layers[layer].z.toFixed(2)} mm)`;
}
export const stepLayer = (d: number) => setLayer(get().print.layer + d);

export async function simulate(play_: boolean): Promise<string> {
  if (!play_) {
    patch("print", { playing: false });
    return "Simulation paused";
  }
  if (!get().print.slice) await runSlice();
  const { print } = get();
  if (!print.slice!.layers.some((l) => layerPaths(l).length)) throw new Error("No toolpaths were generated for this model");
  const restart = !print.sim;
  patch("print", { playing: true, sim: true, view: "3d", on: true, ...(restart ? { layer: 0 } : {}) });
  return "Print simulation running (follows the generated toolpaths)";
}

export interface ExportOptions {
  name: string;
  ascii: boolean;
  selectedOnly: boolean;
  quality: "draft" | "standard" | "fine";
}
export const TOLERANCE = { draft: 0.15, standard: 0.05, fine: 0.015 };

export async function buildSTL(o: ExportOptions) {
  await enqueue(async () => {});
  const { project, selection } = get();
  const bodies: Body[] = o.selectedOnly ? project.bodies.filter((b) => selection.includes(b.id)) : bodiesOrThrow();
  if (!bodies.length) throw new Error("No body selected for export");
  const meshes = [];
  for (const b of bodies) {
    const r = await evaluateBody(b, TOLERANCE[o.quality]);
    if (r.errors.length) throw new Error(`${b.name} has a failed feature — repair it before export: ${r.errors[0].message}`);
    meshes.push(weld(transformPositions(b, r.positions), r.indices));
  }
  const issues: string[] = [];
  meshes.forEach((m, i) => {
    const t = topology(m);
    if (t.nonFinite) throw new Error("Geometry contains non-finite coordinates");
    if (t.boundaryEdges || t.nonManifoldEdges || t.inconsistentEdges) issues.push(`${bodies[i].name}: ${t.boundaryEdges} open, ${t.nonManifoldEdges} non-manifold edges`);
    if (t.volume <= 0) issues.push(`${bodies[i].name}: non-positive volume`);
  });
  const data = o.ascii ? new TextEncoder().encode(toAsciiSTL(meshes, safeFilename(o.name))).buffer : toBinarySTL(meshes);
  // verify what we are about to hand over by parsing it back
  const verified = o.ascii || data.byteLength < 14e6 ? parseSTL(data as ArrayBuffer).length / 9 : meshes.reduce((s, m) => s + m.t.length / 3, 0);
  return { data: data as ArrayBuffer, triangles: verified, issues, bodies: bodies.length };
}

export async function exportSTL(o: ExportOptions) {
  const out = await buildSTL(o);
  download(out.data, `${safeFilename(o.name)}.stl`, "model/stl");
  play("done");
  if (out.issues.length) notify(`Exported with topology warnings: ${out.issues.join("; ")}`, "error");
  return out;
}
