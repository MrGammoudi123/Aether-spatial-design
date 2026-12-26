/** Shared command layer: voice, typing, buttons, gestures and tests all end up here. */
import { parse, type Dim, type Intent, type ToolName } from "../voice/parser";
import { get, notify, patch, set } from "../state/store";
import { clearPreview, commit, persist, requestPreview, sceneBounds, travel, worldBounds } from "./model";
import { play } from "../audio/sfx";
import { dirToWorld, round, toWorld } from "../geometry/math";
import { FACE_DIRS_UI, faceRefFor, edgeIndices } from "./selection";
import { named, makeBody } from "../projects/templates";
import { exportSTL, placeOnBed, preparePrint, runAnalysis, runSlice, setLayer, stepLayer, simulate } from "./print";
import { uid, type Body, type EdgeRef, type FaceName, type FaceRef, type Feature, type Vec3 } from "../types";

export function target(): Body | null {
  const { selection, project } = get();
  return project.bodies.find((b) => b.id === selection[selection.length - 1]) ?? project.bodies[project.bodies.length - 1] ?? null;
}

const need = () => {
  const b = target();
  if (!b) throw new Error("Create or select an object first.");
  return b;
};
const parametric = () => {
  const b = need();
  if (b.type === "mesh") throw new Error("Imported meshes are not parametric: you can move, rotate, slice and export them, but not edit their CAD features.");
  return b;
};

export function selectBody(id: string | null, additive = false) {
  const { selection } = get();
  set({ selection: id === null ? [] : additive ? [...selection.filter((s) => s !== id), id] : [id], face: null, edges: null });
}

export const edit = (label: string, id: string, fn: (b: Body) => void, strict: string[] = []) =>
  commit(label, (p) => {
    const b = p.bodies.find((x) => x.id === id);
    if (!b) throw new Error("That object no longer exists");
    fn(b);
  }, strict);

export function scaleBody(b: Body, f: number) {
  if (b.mesh) b.mesh = b.mesh.map((v) => v * f);
  for (const k of Object.keys(b.params)) b.params[k] = round(b.params[k] * f, 4);
  for (const ft of b.features) {
    if (ft.type === "fillet" || ft.type === "chamfer") ft.radius *= f;
    else if (ft.type === "extrude") ft.distance *= f;
    else if (ft.type === "hole") (ft.diameter *= f), (ft.u *= f), (ft.v *= f), ft.depth !== null && (ft.depth *= f);
    else if (ft.type === "shell") ft.thickness *= f;
    else if (ft.type === "sketch") {
      ft.depth *= f;
      const p = ft.profile;
      if (p.kind === "rect") (p.w *= f), (p.h *= f), (p.u *= f), (p.v *= f);
      else if (p.kind === "circle") (p.d *= f), (p.u *= f), (p.v *= f);
      else p.points = p.points.map(([a, c]) => [a * f, c * f]);
    } else if (ft.type === "boolean") {
      scaleBody(ft.tool, f);
      ft.tool.position = ft.tool.position.map((v) => v * f) as Vec3;
      if (ft.at) ft.at.position = ft.at.position.map((v) => v * f) as Vec3;
    }
  }
}

export function addBody(body: Body) {
  const { project } = get();
  if (project.bodies.length >= 100) return Promise.resolve(notify("Project limit of 100 bodies reached", "error")).then(() => false);
  if (project.bodies.length && body.position.every((v) => v === 0)) {
    const b = sceneBounds();
    const half = (body.params.width ?? body.params.diameter ?? 40) / 2;
    body.position = [round(b.max[0] + 10 + half, 1), 0, 0];
  }
  return commit(`Create ${body.name}`, (p) => p.bodies.push(body)).then((ok) => {
    if (ok) {
      selectBody(body.id);
      set({ view: { name: "focus", n: get().view.n + 1 } });
      play("confirm");
    }
    return ok;
  });
}

export function selectFaceByName(name: FaceName) {
  const b = need();
  const res = get().results[b.id];
  const dir = FACE_DIRS_UI[name];
  let best = -1, score = -Infinity;
  res.faces.forEach((f, i) => {
    const n = dirToWorld(b, f.normal);
    const facing = n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2];
    if (f.type !== "PLANE" || facing < 0.9) return;
    const c = toWorld(b, f.center);
    const s = c[0] * dir[0] + c[1] * dir[1] + c[2] * dir[2] + f.area * 1e-7;
    if (s > score) (score = s), (best = i);
  });
  if (best < 0) throw new Error(`${b.name} has no planar ${name} face`);
  set({ selection: [b.id], face: { body: b.id, index: best }, edges: null });
  return `Selected the ${name} face of ${b.name}`;
}

export function selectEdgesBy(ref: EdgeRef) {
  const b = parametric();
  const indices = edgeIndices(get().results[b.id], ref);
  if (!indices.length) throw new Error("No matching edges on this object");
  set({ selection: [b.id], edges: { body: b.id, indices, ref }, face: null });
  return `${indices.length} edge segment(s) selected`;
}

/** Face used by modeling operations: the selected one, otherwise the top face. */
function activeFace(b: Body): FaceRef {
  const { face, results } = get();
  if (face?.body === b.id) {
    const r = results[b.id];
    return faceRefFor(r, face.index);
  }
  return named("top");
}

function activeEdges(b: Body, wanted?: "vertical" | "all" | "top" | "bottom"): EdgeRef {
  if (wanted) return { mode: wanted };
  const { edges, face, results } = get();
  if (edges?.body === b.id) return edges.ref;
  if (face?.body === b.id) return { mode: "face", face: faceRefFor(results[b.id], face.index) };
  return b.type === "box" || b.type === "plate" ? { mode: "vertical" } : { mode: "all" };
}

/* ---------- pending (previewed, adjustable) operations ---------- */

export function featureValue(f: Feature): number {
  switch (f.type) {
    case "fillet":
    case "chamfer":
      return f.radius;
    case "extrude":
      return f.distance;
    case "sketch":
      return f.depth;
    case "hole":
      return f.diameter;
    case "shell":
      return f.thickness;
    default:
      return 0;
  }
}
export function withValue(f: Feature, v: number): Feature {
  const n = round(v, 2);
  switch (f.type) {
    case "fillet":
    case "chamfer":
      return { ...f, radius: Math.max(0.1, n) };
    case "extrude":
      return { ...f, distance: n };
    case "sketch":
      return { ...f, depth: n };
    case "hole":
      return { ...f, diameter: Math.max(0.5, n) };
    case "shell":
      return { ...f, thickness: Math.max(0.2, n) };
    default:
      return f;
  }
}

export function previewPending(feature: Feature) {
  const pending = get().pending;
  if (!pending) return;
  set({ pending: { ...pending, feature } });
  const b = get().project.bodies.find((x) => x.id === pending.body);
  if (b) requestPreview({ ...b, features: [...b.features, feature] });
}

export function startPending(b: Body, feature: Feature) {
  set({ pending: { body: b.id, feature }, selection: [b.id], tool: feature.type === "boolean" || feature.type === "mirror" || feature.type === "sketch" ? get().tool : feature.type });
  previewPending(feature);
}

export async function confirmPending(): Promise<boolean> {
  const { pending } = get();
  if (!pending) return false;
  set({ pending: null });
  clearPreview();
  const ok = await edit(`${pending.feature.type} ${featureValue(pending.feature)} mm`, pending.body, (b) => b.features.push(pending.feature), [pending.feature.id]);
  if (ok) {
    play("confirm");
    // one-shot edits return to Select so a later pinch cannot start another edit by surprise
    if (["fillet", "chamfer", "hole", "shell"].includes(get().tool)) set({ tool: "select" });
  }
  return ok;
}

export function cancelAll() {
  set({ pending: null, confirm: null, drag: null });
  clearPreview();
}

export function setTool(tool: ToolName) {
  cancelAll();
  set({ points: [] });
  if (tool === "print") return void preparePrint();
  if (get().print.on && tool !== "select") patch("print", { on: false });
  set({ tool });
  if (tool === "section") showSection(true);
}

export function showSection(on: boolean, axis?: "x" | "y" | "z", position?: number) {
  const { section, project } = get();
  const a = axis ?? section.axis;
  const b = sceneBounds();
  const sel = project.bodies.length ? worldBounds(target()!) : b;
  const k = "xyz".indexOf(a);
  patch("section", { on, axis: a, position: position ?? round((sel.min[k] + sel.max[k]) / 2, 2) });
}

const describe = (b: Body) => `${b.name} (${Object.entries(b.params).map(([k, v]) => `${k} ${v}`).join(", ")} mm)`;

async function ok(p: Promise<boolean>, message: string): Promise<string> {
  if (!(await p)) throw new Error(get().message?.text ?? "Operation failed");
  return message;
}

export async function runIntent(it: Intent, source: "voice" | "typed" | "button"): Promise<string> {
  const st = get();
  switch (it.intent) {
    case "create": {
      const b = makeBody(it.type, it.params);
      if (it.type === "tube" && it.params.diameter && !it.params.inner) b.params.inner = round(it.params.diameter * 0.6, 2);
      if (it.type === "torus" && it.params.diameter && !it.params.section) b.params.section = round(it.params.diameter * 0.2, 2);
      return ok(addBody(b), `Created ${describe(b)}`);
    }
    case "select": {
      cancelAll();
      if (it.target === "none") return selectBody(null), "Selection cleared";
      if (it.target === "all") return set({ selection: st.project.bodies.map((b) => b.id), face: null, edges: null }), `Selected ${st.project.bodies.length} object(s)`;
      if (it.target === "face") return selectFaceByName(it.face!);
      if (it.target === "allEdges") return selectEdgesBy({ mode: "all" });
      if (it.target === "verticalEdges") return selectEdgesBy({ mode: "vertical" });
      if (it.target === "topEdges") return selectEdgesBy({ mode: "top" });
      if (it.target === "bottomEdges") return selectEdgesBy({ mode: "bottom" });
      if (it.target === "thisEdge") {
        if (st.edges) return `Edge already selected`;
        throw new Error("Click or pinch near an edge to select it.");
      }
      const types: Record<string, string[]> = { cube: ["box"], box: ["box"], cylinder: ["cylinder"], sphere: ["sphere"], ball: ["sphere"], cone: ["cone"], torus: ["torus"], tube: ["tube"], plate: ["plate"] };
      const list = it.target === "kind" ? st.project.bodies.filter((b) => types[it.kind!].includes(b.type)) : st.project.bodies;
      const b = list[list.length - 1];
      if (!b) throw new Error("No such object in the scene");
      selectBody(b.id);
      play("select");
      return `Selected ${b.name}`;
    }
    case "tool":
      if (it.tool === "extrude" || it.tool === "fillet" || it.tool === "chamfer") return runIntent(it.tool === "extrude" ? { intent: "extrude" } : { intent: it.tool }, source);
      setTool(it.tool);
      return `${it.tool} tool — pinch and drag, or drag with the mouse`;
    case "move": {
      const b = need();
      const k = "xyz".indexOf(it.axis);
      const unit: Vec3 = [0, 0, 0];
      unit[k] = 1;
      const dir = st.space === "local" ? dirToWorld(b, unit) : unit;
      return ok(edit("Move", b.id, (x) => (x.position = x.position.map((v, i) => round(v + dir[i] * it.distance, 4)) as Vec3)), `Moved ${b.name} ${it.distance} mm along ${it.axis.toUpperCase()}`);
    }
    case "lock":
      set({ lock: it.lock });
      return it.lock === "none" ? "Movement unlocked" : `Locked to ${it.lock.toUpperCase()}`;
    case "space":
      set({ space: it.space });
      return `${it.space} axes`;
    case "rotate": {
      const b = need();
      const k = "xyz".indexOf(it.axis);
      return ok(edit("Rotate", b.id, (x) => (x.rotation[k] = round((x.rotation[k] + it.angle) % 360, 3))), `Rotated ${b.name} ${it.angle}° around ${it.axis.toUpperCase()}`);
    }
    case "scale": {
      const b = need();
      if (!it.dim) return ok(edit("Scale", b.id, (x) => scaleBody(x, it.factor)), `Scaled ${b.name} × ${it.factor}`);
      const key = it.dim in b.params ? it.dim : it.dim !== "height" && "diameter" in b.params ? "diameter" : null;
      if (!key) throw new Error(`${b.name} has no ${it.dim} dimension`);
      return ok(edit(`Scale ${key}`, b.id, (x) => (x.params[key] = round(x.params[key] * it.factor, 4))), `${b.name} ${key} is now ${round(b.params[key] * it.factor, 3)} mm`);
    }
    case "set": {
      const b = parametric();
      const key: Dim | null = it.dim in b.params ? it.dim : (it.dim === "width" || it.dim === "depth") && "diameter" in b.params ? "diameter" : null;
      if (!key) throw new Error(`${b.name} has no ${it.dim} dimension`);
      return ok(edit(`Set ${key}`, b.id, (x) => (x.params[key] = it.value)), `${b.name} ${key} set to ${it.value} mm`);
    }
    case "align": {
      const b = need();
      const wb = worldBounds(b);
      if (it.mode === "resetRotation") return ok(edit("Reset rotation", b.id, (x) => (x.rotation = [0, 0, 0])), "Rotation reset");
      return ok(
        edit(it.mode === "center" ? "Center" : "Place on floor", b.id, (x) => {
          if (it.mode === "floor") x.position[2] = round(x.position[2] - wb.min[2], 4);
          else {
            x.position[0] = round(x.position[0] - (wb.min[0] + wb.max[0]) / 2, 4);
            x.position[1] = round(x.position[1] - (wb.min[1] + wb.max[1]) / 2, 4);
          }
        }),
        it.mode === "floor" ? "Placed on the floor" : "Centered",
      );
    }
    case "extrude": {
      const b = parametric();
      const face = st.face?.body === b.id ? faceRefFor(st.results[b.id], st.face.index) : null;
      if (!face) throw new Error("Select a face first — e.g. “select the top face”.");
      const f: Feature = { id: uid("f"), type: "extrude", face, distance: it.distance ?? 5 };
      if (it.distance !== undefined) return ok(edit(`Extrude ${it.distance} mm`, b.id, (x) => x.features.push(f), [f.id]), `Extruded face by ${it.distance} mm`);
      startPending(b, f);
      return "Extrude preview: pinch/drag to adjust, then confirm";
    }
    case "fillet":
    case "chamfer": {
      const b = parametric();
      const ref = activeEdges(b, it.edges);
      const indices = edgeIndices(st.results[b.id], ref);
      if (indices.length) set({ selection: [b.id], edges: { body: b.id, indices, ref }, face: null });
      const f: Feature = { id: uid("f"), type: it.intent, radius: it.radius ?? (it.intent === "fillet" ? 2 : 1.5), edges: ref };
      if (it.radius !== undefined) return ok(edit(`${it.intent} ${it.radius} mm`, b.id, (x) => x.features.push(f), [f.id]), `Applied ${it.radius} mm ${it.intent}`);
      startPending(b, f);
      return `${it.intent} preview: pinch/drag for radius, say “set radius to 3”, or confirm`;
    }
    case "setRadius": {
      if (st.pending && (st.pending.feature.type === "fillet" || st.pending.feature.type === "chamfer" || st.pending.feature.type === "hole")) {
        const value = st.pending.feature.type === "hole" ? it.value * 2 : it.value;
        set({ pending: { ...st.pending, feature: withValue(st.pending.feature, value) } });
        return ok(confirmPending(), `Radius set to ${it.value} mm`);
      }
      const b = parametric();
      const last = [...b.features].reverse().find((f) => f.type === "fillet" || f.type === "chamfer");
      if (last) return ok(edit(`Radius ${it.value} mm`, b.id, (x) => ((x.features.find((f) => f.id === last.id) as { radius: number }).radius = it.value), [last.id]), `Radius set to ${it.value} mm`);
      return runIntent({ intent: "fillet", radius: it.value }, source);
    }
    case "hole": {
      const b = parametric();
      const f: Feature = { id: uid("f"), type: "hole", face: activeFace(b), diameter: it.diameter ?? 8, depth: it.depth ?? null, u: 0, v: 0 };
      if (it.diameter !== undefined) {
        if (st.pending) cancelAll();
        return ok(edit(`Hole Ø${it.diameter}`, b.id, (x) => x.features.push(f), [f.id]), `Ø${it.diameter} mm ${it.depth ? `${it.depth} mm deep` : "through"} hole in the face centre`);
      }
      startPending(b, f);
      return "Hole preview: pinch/drag for diameter, then confirm";
    }
    case "shell": {
      const b = parametric();
      if (b.features.some((f) => f.type === "shell")) throw new Error("This object is already hollow — say “set wall thickness to…”");
      const f: Feature = { id: uid("f"), type: "shell", thickness: it.thickness ?? 2, face: activeFace(b) };
      return ok(edit("Hollow", b.id, (x) => x.features.push(f), [f.id]), `Hollowed with ${f.thickness} mm walls, open face removed`);
    }
    case "setThickness": {
      const b = parametric();
      const last = [...b.features].reverse().find((f) => f.type === "shell");
      if (!last) return runIntent({ intent: "shell", thickness: it.value }, source);
      return ok(edit("Wall thickness", b.id, (x) => ((x.features.find((f) => f.id === last.id) as { thickness: number }).thickness = it.value), [last.id]), `Wall thickness ${it.value} mm`);
    }
    case "boolean": {
      const bodies = st.project.bodies;
      const ids = st.selection.length >= 2 ? st.selection : bodies.length === 2 ? bodies.map((b) => b.id) : [];
      if (ids.length < 2) throw new Error("Select two or more objects first (shift-click, or “select all”).");
      const [base, ...tools] = ids.map((id) => bodies.find((b) => b.id === id)!);
      if (base.type === "mesh" || tools.some((t) => t.type === "mesh")) throw new Error("Boolean operations need parametric solids; imported meshes are not supported.");
      const features: Feature[] = tools.map((t) => ({ id: uid("f"), type: "boolean", op: it.op, tool: structuredClone(t), at: { position: [...base.position], rotation: [...base.rotation] } }));
      const label = { union: "Union", subtract: "Subtract", intersect: "Intersect" }[it.op];
      const done = commit(label, (p) => {
        p.bodies.find((b) => b.id === base.id)!.features.push(...features);
        p.bodies = p.bodies.filter((b) => !tools.some((t) => t.id === b.id));
      }, features.map((f) => f.id));
      const msg = await ok(done, `${label}: ${base.name} with ${tools.map((t) => t.name).join(", ")}`);
      selectBody(base.id);
      return msg;
    }
    case "duplicate":
    case "pattern": {
      const b = need();
      const wb = worldBounds(b);
      const copies: Body[] = [];
      const copy = () => ({ ...structuredClone(b), id: uid("body"), name: `${b.name} copy` });
      if (it.intent === "duplicate") {
        const c = copy();
        c.position[0] = round(c.position[0] + (wb.max[0] - wb.min[0]) + 8, 2);
        copies.push(c);
      } else {
        const n = Math.round(it.count);
        if (n < 2 || n > 24) throw new Error("Pattern count must be between 2 and 24");
        const size = Math.max(wb.max[0] - wb.min[0], wb.max[1] - wb.min[1]);
        for (let i = 1; i < n; i++) {
          const c = copy();
          if (it.kind === "linear") c.position[0] = round(b.position[0] + i * (it.spacing ?? wb.max[0] - wb.min[0] + 8), 2);
          else {
            const radius = Math.hypot(b.position[0], b.position[1]) || Math.max(size * 1.5, (size * n) / 5);
            const a0 = Math.hypot(b.position[0], b.position[1]) ? Math.atan2(b.position[1], b.position[0]) : 0;
            const a = a0 + (i * 2 * Math.PI) / n;
            c.position = [round(radius * Math.cos(a), 3), round(radius * Math.sin(a), 3), b.position[2]];
            c.rotation[2] = round(b.rotation[2] + (i * 360) / n, 3);
          }
          copies.push(c);
        }
        if (it.kind === "circular" && !Math.hypot(b.position[0], b.position[1])) {
          const radius = Math.max(size * 1.5, (size * n) / 5);
          return ok(commit("Circular pattern", (p) => {
            p.bodies.find((x) => x.id === b.id)!.position[0] = radius;
            p.bodies.push(...copies);
          }), `Circular pattern of ${n}`);
        }
      }
      const msg = await ok(commit(it.intent === "duplicate" ? "Duplicate" : "Pattern", (p) => p.bodies.push(...copies)), it.intent === "duplicate" ? "Duplicated" : `Pattern of ${copies.length + 1}`);
      if (copies.length === 1) selectBody(copies[0].id);
      return msg;
    }
    case "mirror": {
      const b = need();
      if (b.type === "mesh") throw new Error("Mirroring imported meshes is not supported.");
      const f: Feature = { id: uid("f"), type: "mirror", axis: it.axis };
      return ok(
        edit(`Mirror ${it.axis.toUpperCase()}`, b.id, (x) => {
          x.features.push(f);
          const k = "xyz".indexOf(it.axis);
          if (k < 2) x.position[k] = -x.position[k];
          x.rotation = x.rotation.map((v, i) => (i === k ? v : -v)) as Vec3;
        }, [f.id]),
        `Mirrored across ${it.axis.toUpperCase()}`,
      );
    }
    case "view":
      set({ view: { name: it.view, n: st.view.n + 1 } });
      return `${it.view} view`;
    case "display": {
      if (it.what === "measurements") patch("display", { measurements: it.on });
      else if (it.what === "wireframe") patch("display", { wireframe: it.on });
      else if (it.what === "exploded") patch("display", { explode: it.on ? 1 : 0 });
      else if (it.what === "spatial") patch("display", { spatial: it.on });
      else if (it.what === "presentation") patch("display", { presentation: it.on, mode: it.on ? "realistic" : "engineering", measurements: !it.on });
      else patch("display", { mode: it.on ? it.what : "engineering" });
      return `${it.what} ${it.on ? "on" : "off"}`;
    }
    case "section":
      showSection(it.on, it.axis, it.position);
      return it.on ? `Section view on ${get().section.axis.toUpperCase()} at ${get().section.position} mm` : "Section view off";
    case "measure": {
      const b = need();
      const r = st.results[b.id];
      if (it.what === "edge") {
        if (!st.edges) throw new Error("Select an edge first (click or pinch near it).");
        const e = st.results[st.edges.body].edges;
        return `Selected edge length: ${round(st.edges.indices.reduce((s, i) => s + e[i].length, 0), 3)} mm`;
      }
      const kind = r.meshBased ? "mesh estimate" : "exact CAD";
      return it.what === "volume"
        ? `${b.name} volume: ${round(r.volume, 2)} mm³ (${kind}), ≈ ${round((r.volume / 1000) * st.project.density, 2)} g solid`
        : `${b.name} surface area: ${round(r.area, 2)} mm² (${kind})`;
    }
    case "mode":
      set(it.name === "precision" ? { precision: it.on } : { snapping: it.on });
      return `${it.name === "precision" ? "Precision mode" : "Snapping"} ${it.on ? "on" : "off"}`;
    case "control":
      switch (it.action) {
        case "undo":
          cancelAll();
          return ok(travel("undo"), "Undone");
        case "redo":
          return ok(travel("redo"), "Redone");
        case "confirm": {
          if (st.confirm) {
            set({ confirm: null });
            st.confirm.run();
            return "Confirmed";
          }
          if (st.pending) return ok(confirmPending(), "Applied");
          return "Nothing waiting for confirmation";
        }
        case "cancel":
        case "stop":
          cancelAll();
          patch("print", { playing: false });
          return it.action === "stop" ? "Stopped" : "Cancelled";
        case "save":
          return ok(persist(), "Project saved");
        case "help":
          set({ dialog: "help" });
          return "Command reference";
        case "delete": {
          const ids = st.selection;
          if (!ids.length) throw new Error("Nothing is selected.");
          const names = st.project.bodies.filter((b) => ids.includes(b.id)).map((b) => b.name).join(", ");
          const run = () => void commit(`Delete ${names}`, (p) => (p.bodies = p.bodies.filter((b) => !ids.includes(b.id))));
          if (source === "voice") {
            set({ confirm: { text: `Delete ${names}? Say “confirm” or “cancel”.`, run } });
            return "Waiting for confirmation";
          }
          run();
          return `Deleted ${names} (undo to restore)`;
        }
      }
      return "";
    case "print":
      switch (it.action) {
        case "prepare":
          await preparePrint();
          return "Print Studio: model placed on the bed";
        case "exit":
          patch("print", { on: false, playing: false, sim: false });
          return "Back to modeling";
        case "place":
          return ok(placeOnBed(), "Placed on the print bed");
        case "check":
          return runAnalysis();
        case "slice":
          return runSlice(it.value);
        case "layer":
          return setLayer((it.value ?? 1) - 1);
        case "next":
          return stepLayer(1);
        case "prev":
          return stepLayer(-1);
        case "simulate":
          return simulate(true);
        case "pause":
          return simulate(false);
        case "export":
          if (source === "button") set({ dialog: "export" });
          else await exportSTL({ name: st.project.name, ascii: false, selectedOnly: false, quality: "fine" });
          return source === "button" ? "Export options" : "STL exported (binary, millimetres)";
      }
      return "";
    case "clarify":
      throw new Error(it.message);
    case "unknown":
      throw new Error(`I didn’t understand “${it.text}”. Open the command list for examples.`);
  }
}

let lastVoice = { text: "", at: 0 };

/** Entry point for speech and typed text. */
export async function runCommand(text: string, source: "voice" | "typed", confidence = 1): Promise<boolean> {
  if (source === "voice") {
    // never execute the same utterance twice (interim/final or recogniser restarts)
    if (text === lastVoice.text && performance.now() - lastVoice.at < 1500) return false;
    lastVoice = { text, at: performance.now() };
  }
  const intent = parse(text);
  set({ heard: text });
  const log = (message: string, good: boolean) => set((s) => ({ log: [...s.log.slice(-39), { text: `“${text}” → ${message}`, ok: good, source }] }));
  const destructive = intent.intent === "control" ? intent.action === "delete" : ["hole", "shell", "boolean"].includes(intent.intent);
  if (source === "voice" && confidence < (destructive ? 0.75 : 0.45) && intent.intent !== "unknown") {
    set({ confirm: { text: `Did you say “${text}”? Say “confirm” or “cancel”.`, run: () => void runCommand(text, "typed") } });
    log("low confidence — waiting for confirmation", false);
    return false;
  }
  try {
    const message = await runIntent(intent, source);
    log(message, true);
    notify(message, "ok");
    if (get().recording && !(intent.intent === "control")) set({ recording: [...get().recording!, text] });
    return true;
  } catch (e) {
    const message = (e as Error).message;
    log(message, false);
    notify(message, "error");
    play("error");
    return false;
  }
}

export const act = (intent: Intent) =>
  runIntent(intent, "button").then(
    (m) => m && notify(m, "ok"),
    (e: Error) => notify(e.message, "error"),
  );
