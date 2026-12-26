/** Drag sessions shared by pinch gestures, pointer and touch. Start values are stable: no drift. */
import { get, notify, set } from "../state/store";
import { viewport, type Pick } from "../rendering/Viewport";
import { cancelAll, confirmPending, edit, featureValue, previewPending, scaleBody, selectBody, showSection, startPending, withValue } from "./commands";
import { commit, worldBounds } from "./model";
import { faceRefFor, edgeIndices } from "./selection";
import { setLayer } from "./print";
import { dirToWorld, round, toWorld } from "../geometry/math";
import { named } from "../projects/templates";
import { play } from "../audio/sfx";
import { uid, type Body, type Feature, type Vec3 } from "../types";

type Session =
  | { kind: "transform"; tool: "move" | "rotate" | "scale"; body: Body; x0: number; y0: number; z: number; center: Vec3; others: { min: Vec3; max: Vec3 }[]; box: { min: Vec3; max: Vec3 }; lastSnap: string }
  | { kind: "param"; value0: number; perPx: { x: number; y: number }; feature: Feature }
  | { kind: "section"; pos0: number }
  | { kind: "layer"; layer0: number }
  | { kind: "orbit"; lx: number; ly: number };

let session: Session | null = null;
export const sessionActive = () => !!session;

export function selectPick(p: Pick | null, additive = false) {
  if (!p) return selectBody(null);
  const { selection, results } = get();
  const body = p.body;
  const sel = additive ? [...selection.filter((s) => s !== body), body] : [body];
  if (p.edge !== null) {
    const e = results[body].edges[p.edge];
    const ref = { mode: "list" as const, edges: [e.sig] };
    set({ selection: sel, edges: { body, indices: [p.edge], ref }, face: null });
  } else set({ selection: sel, face: p.face >= 0 ? { body, index: p.face } : null, edges: null });
  play("select");
}

export function beginSession(x: number, y: number, opts: { additive?: boolean; gesture?: boolean } = {}) {
  const v = viewport.current;
  if (!v) return;
  session = null;
  const s = get();
  const hit = v.pick(x, y);
  if (s.print.on && s.print.slice && opts.gesture) {
    session = { kind: "layer", layer0: s.print.layer };
    return;
  }
  if (s.pending) {
    session = paramSession(v, s.pending.body, s.pending.feature);
    return;
  }
  const tool = s.tool;
  if (tool === "measure" && hit) {
    const point = v.snapPoint(hit, x, y);
    const points = s.points.length === 1 ? [s.points[0], point] : [point];
    set({ points });
    if (points.length === 2) notify(`Distance ${round(Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1], points[1][2] - points[0][2]), 3)} mm`, "ok");
    selectPick(hit, opts.additive);
    return;
  }
  if (tool === "section" && s.section.on) {
    session = { kind: "section", pos0: s.section.position };
    return;
  }
  if (tool === "move" || tool === "rotate" || tool === "scale") {
    const id = hit?.body ?? s.selection[s.selection.length - 1];
    const body = s.project.bodies.find((b) => b.id === id);
    if (body) {
      if (!s.selection.includes(body.id)) selectBody(body.id);
      const box = worldBounds(body);
      const center = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2) as Vec3;
      session = { kind: "transform", tool, body, x0: x, y0: y, z: hit?.point.z ?? center[2], center, box, others: s.project.bodies.filter((b) => b.id !== body.id).map(worldBounds), lastSnap: "" };
      play("pinch");
      return;
    }
  }
  if (tool === "extrude" || tool === "fillet" || tool === "chamfer" || tool === "hole" || tool === "shell") {
    if (hit) {
      const body = s.project.bodies.find((b) => b.id === hit.body)!;
      if (body.type === "mesh") return notify("Imported meshes do not support CAD features", "error");
      const res = s.results[body.id];
      let feature: Feature;
      if (tool === "fillet" || tool === "chamfer") {
        let ref;
        if (s.edges?.body === body.id && (hit.edge === null || s.edges.indices.includes(hit.edge))) ref = s.edges.ref;
        else if (hit.edge !== null) ref = { mode: "list" as const, edges: [res.edges[hit.edge].sig] };
        else ref = { mode: "face" as const, face: faceRefFor(res, hit.face) };
        set({ edges: { body: body.id, indices: hit.edge !== null ? [hit.edge] : edgeIndices(res, ref), ref }, face: null, selection: [body.id] });
        feature = { id: uid("f"), type: tool, radius: 0.5, edges: ref };
      } else {
        const face = hit.face >= 0 ? faceRefFor(res, hit.face) : named("top");
        set({ face: { body: body.id, index: hit.face }, edges: null, selection: [body.id] });
        feature = tool === "extrude" ? { id: uid("f"), type: "extrude", face, distance: 1 } : tool === "hole" ? { id: uid("f"), type: "hole", face, diameter: 4, depth: null, u: 0, v: 0 } : { id: uid("f"), type: "shell", thickness: 1.5, face };
      }
      startPending(body, feature);
      session = paramSession(v, body.id, feature);
      play("pinch");
      return;
    }
  }
  if (hit) {
    selectPick(hit, opts.additive);
    return;
  }
  if (opts.gesture) session = { kind: "orbit", lx: x, ly: y };
}

function paramSession(v: NonNullable<typeof viewport.current>, bodyId: string, feature: Feature): Session {
  const s = get();
  const body = s.project.bodies.find((b) => b.id === bodyId)!;
  const res = s.results[bodyId];
  let perPx = { x: 0.08, y: -0.08 };
  if (feature.type === "extrude") {
    // drag along the face normal as seen on screen
    const face = s.face?.body === bodyId ? res.faces[s.face.index] : undefined;
    const at = toWorld(body, face?.center ?? [0, 0, res.bbox.max[2]]);
    const axis = v.screenAxis(at, dirToWorld(body, face?.normal ?? [0, 0, 1]));
    const l2 = axis.x * axis.x + axis.y * axis.y;
    perPx = l2 > 0.04 ? { x: axis.x / l2, y: axis.y / l2 } : { x: 0, y: -v.mmPerPixel(at) };
  } else {
    const k = feature.type === "hole" ? 0.12 : 0.04;
    perPx = { x: k, y: -k };
  }
  return { kind: "param", value0: featureValue(feature), perPx, feature };
}

export function updateSession(x: number, y: number, dx: number, dy: number, roll = 0, assist = false) {
  const v = viewport.current;
  if (!session || !v) return;
  const s = get();
  const gain = s.settings.sensitivity * (s.precision || assist ? 0.2 : 1);
  if (session.kind === "orbit") {
    v.orbit(x - session.lx, y - session.ly);
    session.lx = x;
    session.ly = y;
    return;
  }
  if (session.kind === "layer") {
    const count = s.print.slice!.layers.length;
    setLayer(session.layer0 - (dy / 300) * count * gain);
    return;
  }
  if (session.kind === "section") {
    showSection(true, s.section.axis, round(session.pos0 + (s.section.axis === "z" ? -dy : dx) * 0.25 * gain, s.precision ? 2 : 1));
    return;
  }
  if (session.kind === "param") {
    let value = session.value0 + (dx * session.perPx.x + dy * session.perPx.y) * gain;
    const step = s.snapping ? (s.precision ? 0.1 : session.feature.type === "extrude" ? 1 : 0.5) : 0.01;
    value = Math.round(value / step) * step;
    if (session.feature.type !== "extrude" && session.feature.type !== "sketch") value = Math.max(step, value);
    if (value === 0) value = step;
    if (s.pending && featureValue(s.pending.feature) !== round(value, 2)) previewPending(withValue(s.pending.feature, value));
    return;
  }
  const { body, tool, box } = session;
  const draft: Body = structuredClone(body);
  let factor = 1, label = "";
  const guides: Vec3[] = [];
  if (tool === "scale") {
    factor = Math.exp((-dy / 220) * gain);
    if (s.snapping) factor = Math.round(factor / (s.precision ? 0.01 : 0.05)) * (s.precision ? 0.01 : 0.05);
    factor = Math.max(0.1, factor);
    label = `× ${round(factor, 2)}`;
  } else if (tool === "rotate") {
    const axis = s.lock === "x" ? 0 : s.lock === "y" ? 1 : 2;
    let angle = (dx * 0.5 - (roll * 180) / Math.PI) * gain;
    if (s.snapping) angle = Math.round(angle / (s.precision ? 1 : 15)) * (s.precision ? 1 : 15);
    draft.rotation[axis] = round(body.rotation[axis] + angle, 2);
    label = `${"XYZ"[axis]} ${angle >= 0 ? "+" : ""}${round(angle, 1)}°`;
  } else {
    let delta: Vec3 = [0, 0, 0];
    const lock = s.lock;
    if (lock === "z" || lock === "xz" || lock === "yz") {
      // vertical constraints follow the screen
      const mm = v.mmPerPixel(session.center);
      const right = v.viewDirection();
      const rx = right[1], ry = -right[0];
      const n = Math.hypot(rx, ry) || 1;
      delta = [(rx / n) * dx * mm, (ry / n) * dx * mm, -dy * mm];
      if (lock === "z") delta[0] = delta[1] = 0;
      if (lock === "xz") delta[1] = 0;
      if (lock === "yz") delta[0] = 0;
    } else {
      const plane: Vec3 = [session.center[0], session.center[1], session.z];
      const a = v.rayPlane(session.x0, session.y0, plane, [0, 0, 1]);
      const b = v.rayPlane(session.x0 + dx, session.y0 + dy, plane, [0, 0, 1]);
      if (a && b) delta = [b[0] - a[0], b[1] - a[1], 0];
      if (lock === "x") delta[1] = 0;
      if (lock === "y") delta[0] = 0;
    }
    delta = delta.map((d) => d * gain) as Vec3;
    const step = s.precision ? 0.1 : 1;
    let snapped = "";
    if (s.snapping) {
      delta = delta.map((d) => Math.round(d / step) * step) as Vec3;
      // magnetic alignment: faces and centres of other bodies
      for (let k = 0; k < 3; k++) {
        if (!delta[k]) continue;
        const mine = [box.min[k], (box.min[k] + box.max[k]) / 2, box.max[k]].map((m) => m + delta[k]);
        let best = s.precision ? 0.4 : 2, shift = 0, at: number | null = null;
        for (const o of session.others)
          for (const t of [o.min[k], (o.min[k] + o.max[k]) / 2, o.max[k]])
            for (const m of mine)
              if (Math.abs(t - m) < best) (best = Math.abs(t - m)), (shift = t - m), (at = t);
        if (at !== null) {
          delta[k] += shift;
          guides.push([k, at, session.center[1]]);
          snapped += `${k}:${at};`;
        }
      }
    }
    if (snapped && snapped !== session.lastSnap) play("snap");
    session.lastSnap = snapped;
    draft.position = body.position.map((p, i) => round(p + delta[i], 3)) as Vec3;
    label = `Δ ${delta.map((d) => round(d, 2)).join(", ")} mm`;
  }
  set({ drag: { id: body.id, body: draft, scale: factor, label, guides } });
}

export function commitDrag() {
  const d = get().drag;
  if (!d) return;
  const before = get().project.bodies.find((b) => b.id === d.id);
  if (!before || (d.scale === 1 && String(before.position) === String(d.body.position) && String(before.rotation) === String(d.body.rotation))) return set({ drag: null });
  void edit(d.scale !== 1 ? "Scale" : String(before.rotation) !== String(d.body.rotation) ? "Rotate" : "Move", d.id, (b) => {
    if (d.scale !== 1) scaleBody(b, d.scale);
    else (b.position = d.body.position), (b.rotation = d.body.rotation);
  }).then((ok) => ok && play("confirm"));
}

export function endSession(needsConfirm = false) {
  const s = session;
  session = null;
  if (!s) return;
  if (s.kind === "transform") {
    if (needsConfirm && get().drag) set({ confirm: { text: "Tracking was interrupted. Apply the previewed transform?", run: commitDrag } });
    else commitDrag();
  } else if (s.kind === "param") {
    if (needsConfirm) return notify("Preview held — say “confirm” or “cancel”.");
    // a click without drag keeps the preview so it can be typed, spoken or confirmed
    const p = get().pending;
    if (p && featureValue(p.feature) !== s.value0) void confirmPending();
  }
}

export function cancelSession() {
  session = null;
  cancelAll();
}

/* two-hand interaction: camera unless the tool edits geometry */
let twoStartState: { body: Body | null; dist: number } | null = null;
export function twoStart() {
  const s = get();
  session = null;
  const body = s.project.bodies.find((b) => b.id === s.selection[s.selection.length - 1]) ?? null;
  twoStartState = { body: (s.tool === "scale" || s.tool === "rotate") && !s.pending ? body : null, dist: 1 };
}
export function twoMove(ratio: number, angle: number, dx: number, dy: number) {
  const v = viewport.current;
  if (!twoStartState || !v) return;
  const s = get();
  const { body } = twoStartState;
  if (!body) {
    v.zoom(twoStartState.dist / ratio);
    twoStartState.dist = ratio;
    return;
  }
  const draft = structuredClone(body);
  let factor = 1, label = "";
  if (s.tool === "scale") {
    factor = Math.max(0.1, s.snapping ? Math.round(ratio * 20) / 20 : ratio);
    label = `× ${round(factor, 2)}`;
  } else {
    let deg = (angle * 180) / Math.PI;
    if (s.snapping) deg = Math.round(deg / 5) * 5;
    draft.rotation[2] = round(body.rotation[2] + deg, 2);
    label = `Z ${round(deg, 1)}°`;
  }
  void dx;
  void dy;
  set({ drag: { id: body.id, body: draft, scale: factor, label, guides: [] } });
}
export function twoEnd() {
  twoStartState = null;
  commitDrag();
}

/** Sketch feature on the selected (or top) face. */
export function addSketch(profile: Extract<Feature, { type: "sketch" }>["profile"], depth: number) {
  const s = get();
  const body = s.project.bodies.find((b) => b.id === s.selection[s.selection.length - 1]);
  if (!body || body.type === "mesh") return notify("Select a parametric object first", "error"), Promise.resolve(false);
  const face = s.face?.body === body.id ? faceRefFor(s.results[body.id], s.face.index) : named("top");
  const f: Feature = { id: uid("f"), type: "sketch", face, profile, depth };
  return commit(depth > 0 ? "Sketch boss" : "Sketch pocket", (p) => p.bodies.find((b) => b.id === body.id)!.features.push(f), [f.id]);
}

