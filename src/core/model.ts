/** Authoritative project mutations: validate via the kernel, then commit one history entry. */
import { evaluateBody } from "../geometry/client";
import { boundsOf, transformPositions } from "../geometry/math";
import { saveProject } from "../storage/db";
import { get, notify, patch, set, type Result } from "../state/store";
import { play } from "../audio/sfx";
import type { Body, Project, Vec3 } from "../types";

export const geomKey = (b: Body) => JSON.stringify([b.type, b.params, b.features, b.mesh?.length ?? 0]);
export const modelSignature = (p: Project) => JSON.stringify([p.bodies.map((b) => [geomKey(b), b.position, b.rotation]), p.print, p.density]);

let queue: Promise<unknown> = Promise.resolve();
export function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

export async function evaluateCached(b: Body): Promise<Result> {
  const key = geomKey(b);
  const have = get().results[b.id];
  if (have?.key === key) return have;
  set((s) => ({ busy: s.busy + 1 }));
  try {
    return { ...(await evaluateBody(b)), key };
  } finally {
    set((s) => ({ busy: s.busy - 1 }));
  }
}

function invalidatePrint(project: Project) {
  const { print } = get();
  const sig = modelSignature(project);
  const stale = !!print.slice && print.slice.sig !== sig;
  if (stale || (print.analysis && print.analysis.sig !== sig))
    patch("print", { slice: stale ? null : print.slice, analysis: null, stale: stale || print.stale, playing: false, sim: false, layer: stale ? 0 : print.layer });
}

let saveTimer = 0;
export function scheduleSave() {
  set({ saveState: "unsaved" });
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void persist(), 700);
}

export async function persist(): Promise<boolean> {
  clearTimeout(saveTimer);
  set({ saveState: "saving" });
  const p = { ...get().project, updated: Date.now() };
  const ok = await saveProject(p);
  set({ saveState: ok ? "saved" : "unavailable" });
  return ok;
}

function apply(project: Project, results: Record<string, Result>) {
  const ids = new Set(project.bodies.map((b) => b.id));
  const s = get();
  set({
    project,
    results,
    selection: s.selection.filter((i) => ids.has(i)),
    // topology indices are only meaningful for unchanged geometry
    face: s.face && ids.has(s.face.body) && s.results[s.face.body]?.key === results[s.face.body]?.key ? s.face : null,
    edges: s.edges && ids.has(s.edges.body) && s.results[s.edges.body]?.key === results[s.edges.body]?.key ? s.edges : null,
    preview: null,
    drag: null,
    points: [],
  });
  invalidatePrint(project);
  scheduleSave();
}

async function evaluateAll(bodies: Body[]) {
  const results: Record<string, Result> = {};
  for (const b of bodies) results[b.id] = await evaluateCached(b);
  return results;
}

/**
 * Apply a mutation. `strict` lists feature ids that must succeed; failures leave the
 * previous valid model untouched and create no history entry.
 */
export function commit(label: string, mutate: (p: Project) => void, strict: string[] = []): Promise<boolean> {
  return enqueue(async () => {
    const before = get().project;
    const draft = structuredClone(before);
    try {
      mutate(draft);
      const results = await evaluateAll(draft.bodies);
      for (const b of draft.bodies) {
        const bad = results[b.id].errors.find((e) => strict.includes(e.featureId));
        if (bad) throw new Error(bad.message);
      }
      const broken = draft.bodies.flatMap((b) => results[b.id].errors.map((e) => `${b.name}: ${e.message}`));
      draft.updated = Date.now();
      set((s) => ({ past: [...s.past.slice(-79), { label, bodies: JSON.stringify(before.bodies) }], future: [] }));
      apply(draft, results);
      if (broken.length) notify(`Repair needed — ${broken[0]}`, "error");
      return true;
    } catch (e) {
      set({ preview: null, drag: null });
      notify((e as Error).message, "error");
      play("error");
      return false;
    }
  });
}

export function travel(dir: "undo" | "redo"): Promise<boolean> {
  return enqueue(async () => {
    const s = get();
    const from = dir === "undo" ? s.past : s.future;
    const entry = from[from.length - 1];
    if (!entry) {
      notify(`Nothing to ${dir}`);
      return false;
    }
    const project = { ...s.project, bodies: JSON.parse(entry.bodies) as Body[] };
    const results = await evaluateAll(project.bodies);
    const current = { label: entry.label, bodies: JSON.stringify(s.project.bodies) };
    set({
      past: dir === "undo" ? s.past.slice(0, -1) : [...s.past, current],
      future: dir === "redo" ? s.future.slice(0, -1) : [...s.future, current],
      pending: null,
    });
    apply(project, results);
    notify(`${dir === "undo" ? "Undid" : "Redid"}: ${entry.label}`);
    return true;
  });
}

export function loadProject(project: Project): Promise<void> {
  return enqueue(async () => {
    set({ selection: [], face: null, edges: null, pending: null, preview: null, drag: null, results: {}, past: [], future: [] });
    patch("print", { slice: null, analysis: null, stale: false, layer: 0, playing: false, sim: false, on: false });
    patch("section", { on: false });
    set({ project: { ...project, bodies: [] } });
    const bodies: Body[] = [];
    const results: Record<string, Result> = {};
    for (const b of project.bodies) {
      try {
        results[b.id] = await evaluateCached(b);
        bodies.push(b);
      } catch (e) {
        notify(`Could not rebuild ${b.name}: ${(e as Error).message}`, "error");
      }
    }
    set({ project: { ...project, bodies }, results, saveState: "saved", view: { name: "iso", n: get().view.n + 1 } });
    scheduleSave();
  });
}

/** Latest-wins live preview: only one kernel job in flight, stale results are dropped. */
let wanted: Body | null = null;
let running = false;
export function requestPreview(body: Body) {
  wanted = body;
  set((s) => ({ preview: { body, result: s.preview?.body.id === body.id ? s.preview.result : null, error: null } }));
  if (running) return;
  running = true;
  void (async () => {
    while (wanted) {
      const job: Body = wanted;
      wanted = null;
      try {
        const result = { ...(await evaluateBody(job, 0.1)), key: geomKey(job) };
        if (!wanted && get().preview && geomKey(get().preview!.body) === result.key) {
          const err = result.errors.find((e) => e.featureId === job.features[job.features.length - 1]?.id);
          set({ preview: { body: job, result: err ? null : result, error: err?.message ?? null } });
        }
      } catch (e) {
        if (!wanted && get().preview) set({ preview: { body: job, result: null, error: (e as Error).message } });
      }
    }
    running = false;
  })();
}
export function clearPreview() {
  wanted = null;
  set({ preview: null });
}

export function worldPositions(b: Body) {
  const r = get().results[b.id];
  return r ? transformPositions(b, r.positions) : new Float64Array();
}
export function worldBounds(b: Body) {
  return boundsOf(worldPositions(b));
}
export function sceneBounds(bodies = get().project.bodies) {
  const all = bodies.map(worldBounds);
  if (!all.length) return { min: [0, 0, 0] as Vec3, max: [0, 0, 0] as Vec3 };
  return {
    min: [0, 1, 2].map((k) => Math.min(...all.map((a) => a.min[k]))) as Vec3,
    max: [0, 1, 2].map((k) => Math.max(...all.map((a) => a.max[k]))) as Vec3,
  };
}
