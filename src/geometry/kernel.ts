/**
 * Authoritative CAD evaluation: parametric Body -> exact OpenCascade B-rep -> tessellation.
 * Pure module (no DOM / no worker APIs) so it runs both in the worker and in Vitest.
 */
import * as r from "replicad";
import type { Body, EdgeInfo, EdgeRef, EdgeSig, EvalResult, FaceInfo, FaceName, FaceRef, Feature, Vec3 } from "../types";
import { add, cross, dot, len, norm, pivotOf, scale, sub, boundsOf } from "./math";

type OC = any;
let oc: OC;
export function setKernel(instance: OC) {
  oc = instance;
  r.setOC(instance);
}

export class GeometryError extends Error {}

const tup = (v: any): Vec3 => {
  const t = v.toTuple() as Vec3;
  v.delete?.();
  return t;
};

function bboxOf(shape: any): { min: Vec3; max: Vec3 } {
  const [min, max] = shape.boundingBox.bounds as [Vec3, Vec3];
  return { min: [...min] as Vec3, max: [...max] as Vec3 };
}

const need = (v: number, label: string, min = 0.05, max = 2000) => {
  if (!Number.isFinite(v) || v < min || v > max) throw new GeometryError(`${label} must be between ${min} and ${max} mm (got ${v})`);
  return v;
};

export function primitive(b: Body): any {
  const p = b.params;
  switch (b.type) {
    case "box":
    case "plate": {
      const w = need(p.width, "Width"), d = need(p.depth, "Depth"), h = need(p.height, "Height");
      return r.makeBox([-w / 2, -d / 2, 0], [w / 2, d / 2, h]);
    }
    case "cylinder":
      return r.makeCylinder(need(p.diameter, "Diameter") / 2, need(p.height, "Height"));
    case "tube": {
      const od = need(p.diameter, "Outer diameter"), id = need(p.inner, "Inner diameter"), h = need(p.height, "Height");
      if (id >= od - 0.1) throw new GeometryError("Inner diameter must be smaller than outer diameter");
      return r.makeCylinder(od / 2, h).cut(r.makeCylinder(id / 2, h + 2, [0, 0, -1]));
    }
    case "sphere": {
      const rad = need(p.diameter, "Diameter") / 2;
      return r.makeSphere(rad).translate([0, 0, rad]);
    }
    case "cone": {
      const r1 = need(p.diameter, "Base diameter") / 2;
      const r2 = need(p.top, "Top diameter", 0) / 2;
      const h = need(p.height, "Height");
      if (Math.abs(r1 - r2) < 0.01) return r.makeCylinder(r1, h);
      let pen = r.draw([0, 0]).lineTo([r1, 0]);
      if (r2 > 0) pen = pen.lineTo([r2, h]);
      return (pen.lineTo([0, h]).close().sketchOnPlane("XZ") as any).revolve([0, 0, 1]);
    }
    case "torus": {
      const sec = need(p.section, "Section diameter") / 2;
      const R = need(p.diameter, "Ring diameter") / 2;
      if (sec >= R) throw new GeometryError("Torus section must be smaller than the ring diameter");
      return (r.drawCircle(sec).translate(R, sec).sketchOnPlane("XZ") as any).revolve([0, 0, 1]);
    }
    default:
      throw new GeometryError("Imported meshes have no parametric CAD solid");
  }
}

export const FACE_DIRS: Record<FaceName, Vec3> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
};

function faceData(face: any, box: { min: Vec3; max: Vec3 }) {
  const bb = bboxOf(face);
  const size = sub(box.max, box.min);
  let center: Vec3 = scale(add(bb.min, bb.max), 0.5);
  const type = face.geomType as string;
  let normal: Vec3;
  if (type === "PLANE") {
    normal = norm(tup(face.normalAt()));
    // bbox centre projected onto the face plane (stable even with holes in the face)
    const onPlane = tup(face.center);
    center = sub(center, scale(normal, dot(sub(center, onPlane), normal)));
  } else {
    normal = norm(tup(face.normalAt()));
  }
  const rel = [0, 1, 2].map((k) => (size[k] > 1e-6 ? (center[k] - box.min[k]) / size[k] : 0.5)) as Vec3;
  return { center, normal, type, ref: { normal, rel, geom: type } as FaceRef, bb };
}

export function resolveFace(shape: any, ref: FaceRef): any {
  const box = bboxOf(shape);
  const faces = shape.faces as any[];
  const data = faces.map((f) => ({ f, ...faceData(f, box) }));
  if (ref.name) {
    const dir = FACE_DIRS[ref.name];
    const planar = data.filter((d) => d.type === "PLANE" && dot(d.normal, dir) > 0.99);
    if (!planar.length) throw new GeometryError(`This solid has no planar ${ref.name} face`);
    const level = Math.max(...planar.map((d) => dot(d.center, dir)));
    const at = planar.filter((d) => dot(d.center, dir) > level - 1e-4);
    at.sort((a, b) => r.measureArea(b.f) - r.measureArea(a.f));
    return at[0].f;
  }
  let best: any = null;
  let score = Infinity;
  for (const d of data) {
    if (d.type !== ref.geom || dot(d.normal, ref.normal) < 0.95) continue;
    const s = len(sub(d.ref.rel, ref.rel)) + (1 - dot(d.normal, ref.normal));
    if (s < score) {
      score = s;
      best = d.f;
    }
  }
  if (!best || score > 0.25) throw new GeometryError("A referenced face no longer exists. Edit or remove this feature and reselect the face.");
  return best;
}

export function edgeSig(edge: any, box: { min: Vec3; max: Vec3 }): { sig: EdgeSig; mid: Vec3 } {
  const mid = tup(edge.pointAt(0.5));
  let dir: Vec3 = norm(tup(edge.tangentAt(0.5)));
  const size = sub(box.max, box.min);
  const rel = [0, 1, 2].map((k) => (size[k] > 1e-6 ? (mid[k] - box.min[k]) / size[k] : 0.5)) as Vec3;
  if (dir[0] + dir[1] * 1.01 + dir[2] * 1.02 < 0) dir = scale(dir, -1);
  return { sig: { type: edge.geomType, rel, dir }, mid };
}

function selectEdges(shape: any, ref: EdgeRef): any[] {
  const box = bboxOf(shape);
  const edges = shape.edges as any[];
  const info = edges.map((e) => ({ e, ...edgeSig(e, box) }));
  let out: any[] = [];
  if (ref.mode === "all") out = edges;
  else if (ref.mode === "vertical") out = info.filter((i) => i.sig.type === "LINE" && Math.abs(i.sig.dir[2]) > 0.999).map((i) => i.e);
  else if (ref.mode === "top" || ref.mode === "bottom") {
    const z = ref.mode === "top" ? box.max[2] : box.min[2];
    out = info.filter((i) => Math.abs(i.mid[2] - z) < 1e-4).map((i) => i.e);
  } else if (ref.mode === "face") {
    const face = resolveFace(shape, ref.face);
    const ids = new Set((face.edges as any[]).map((e) => e.hashCode));
    out = edges.filter((e) => ids.has(e.hashCode));
  } else {
    for (const want of ref.edges) {
      let best: any = null, score = Infinity;
      for (const i of info) {
        if (i.sig.type !== want.type || Math.abs(dot(i.sig.dir, want.dir)) < 0.9) continue;
        const s = len(sub(i.sig.rel, want.rel));
        if (s < score) (score = s), (best = i.e);
      }
      if (!best || score > 0.25) throw new GeometryError("A referenced edge no longer exists. Edit or remove this feature and reselect the edge.");
      out.push(best);
    }
  }
  if (!out.length) throw new GeometryError("No edges match that selection on this solid");
  return out;
}

/** Largest radius the neighbouring planar faces can accommodate for straight selected edges. */
function maxEdgeRadius(shape: any, selected: any[]): number {
  const ids = new Set(selected.map((e) => e.hashCode));
  let limit = Infinity;
  for (const face of shape.faces as any[]) {
    if (face.geomType !== "PLANE") continue;
    const edges = face.edges as any[];
    const lines = edges.filter((e) => e.geomType === "LINE").map((e) => ({ id: e.hashCode, a: tup(e.pointAt(0)), b: tup(e.pointAt(1)) }));
    const points = lines.flatMap((l) => [l.a, l.b]);
    for (const l of lines) {
      if (!ids.has(l.id)) continue;
      const d = norm(sub(l.b, l.a));
      const dist = (p: Vec3) => len(cross(sub(p, l.a), d));
      let width = 0;
      for (const p of points) width = Math.max(width, dist(p));
      if (width < 1e-6) continue;
      const opposite = lines.some(
        (o) => o.id !== l.id && ids.has(o.id) && Math.abs(dot(norm(sub(o.b, o.a)), d)) > 0.999 && Math.abs(dist(o.a) - width) < 1e-4,
      );
      limit = Math.min(limit, opposite ? width / 2 : width);
    }
  }
  return limit;
}

export function isValidShape(shape: any): boolean {
  const an = new oc.BRepCheck_Analyzer(shape.wrapped, true, false, false);
  const ok = an.IsValid();
  an.delete();
  return ok;
}

export function solidCount(shape: any): number {
  let n = 0;
  for (const s of r.iterTopo(shape.wrapped, "solid")) {
    n++;
    (s as any).delete?.();
  }
  return n;
}

/** face frame: u/v axes chosen so that the top face maps u=+X, v=+Y */
export function faceFrame(normal: Vec3): { u: Vec3; v: Vec3 } {
  const helper: Vec3 = Math.abs(normal[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const u = norm(cross(helper, normal));
  return { u, v: cross(normal, u) };
}

function requirePlanar(face: any) {
  if (face.geomType !== "PLANE") throw new GeometryError("That operation needs a planar face. Curved faces are not supported.");
}

function prism(points: Vec3[], vec: Vec3): any {
  const face = r.makePolygon(points);
  const v = new r.Vector(vec);
  const solid = r.basicFaceExtrusion(face, v);
  face.delete();
  v.delete();
  return solid;
}

function checkResult(shape: any, what: string) {
  if (!isValidShape(shape)) throw new GeometryError(`${what} produced an invalid solid`);
  const v = r.measureVolume(shape);
  if (!(v > 1e-6)) throw new GeometryError(`${what} would remove all material`);
  return v;
}

export function applyFeature(shape: any, f: Feature): any {
  switch (f.type) {
    case "fillet":
    case "chamfer": {
      need(f.radius, f.type === "fillet" ? "Radius" : "Chamfer distance", 0.05, 500);
      const selected = selectEdges(shape, f.edges);
      const limit = maxEdgeRadius(shape, selected);
      const label = f.type === "fillet" ? "Fillet" : "Chamfer";
      if (f.radius > limit + 1e-6 || (Math.abs(f.radius - limit) < 1e-6 && f.type === "chamfer"))
        throw new GeometryError(`${label} ${f.radius} mm is too large here. Maximum is about ${Math.floor(limit * 100) / 100} mm.`);
      const ids = new Set(selected.map((e) => e.hashCode));
      const before = bboxOf(shape);
      let out: any;
      try {
        const radius = (e: any) => (ids.has(e.hashCode) ? f.radius : null);
        out = f.type === "fillet" ? shape.fillet(radius) : shape.chamfer(radius);
        checkResult(out, label);
      } catch (e) {
        if (e instanceof GeometryError) throw e;
        throw new GeometryError(`${label} ${f.radius} mm is not possible on these edges. Try a smaller value.`);
      }
      const after = bboxOf(out);
      for (let k = 0; k < 3; k++)
        if (after.min[k] < before.min[k] - 0.01 || after.max[k] > before.max[k] + 0.01)
          throw new GeometryError(`${label} ${f.radius} mm would distort the solid`);
      return out;
    }
    case "extrude": {
      const face = resolveFace(shape, f.face);
      requirePlanar(face);
      if (!Number.isFinite(f.distance) || Math.abs(f.distance) < 0.01) throw new GeometryError("Extrusion distance must be non-zero");
      const n = faceData(face, bboxOf(shape)).normal;
      const vec = new r.Vector(scale(n, f.distance));
      const tool = r.basicFaceExtrusion(face, vec);
      const out = f.distance > 0 ? shape.fuse(tool, { simplify: true }) : shape.cut(tool, { simplify: true });
      tool.delete();
      checkResult(out, "Extrusion");
      return out;
    }
    case "hole": {
      const face = resolveFace(shape, f.face);
      requirePlanar(face);
      need(f.diameter, "Hole diameter");
      const box = bboxOf(shape);
      const d = faceData(face, box);
      const { u, v } = faceFrame(d.normal);
      const c = add(add(d.center, scale(u, f.u)), scale(v, f.v));
      const reach = len(sub(box.max, box.min)) + 2;
      const depth = f.depth == null ? reach : need(f.depth, "Hole depth");
      const start = add(c, scale(d.normal, 1));
      const tool = r.makeCylinder(f.diameter / 2, depth + 1, start, scale(d.normal, -1));
      const before = r.measureVolume(shape);
      const out = shape.cut(tool);
      tool.delete();
      const after = checkResult(out, "Hole");
      if (before - after < 1e-4) throw new GeometryError("The hole does not intersect any material");
      return out;
    }
    case "shell": {
      need(f.thickness, "Wall thickness", 0.1);
      const face = resolveFace(shape, f.face);
      const box = bboxOf(shape);
      const size = sub(box.max, box.min);
      if (f.thickness * 2 >= Math.min(size[0], size[1], size[2] * 2))
        throw new GeometryError(`Wall thickness ${f.thickness} mm leaves no cavity in a ${size.map((s) => +s.toFixed(1)).join(" × ")} mm solid`);
      const before = r.measureVolume(shape);
      const hash = face.hashCode;
      let out: any;
      try {
        out = shape.shell(f.thickness, (ff: any) => ff.when(({ element }: any) => element.hashCode === hash));
        const after = checkResult(out, "Hollowing");
        if (after >= before) throw new GeometryError("Hollowing would grow the solid; this shape is not supported");
      } catch (e) {
        if (e instanceof GeometryError) throw e;
        throw new GeometryError("The kernel could not hollow this shape with that wall thickness");
      }
      return out;
    }
    case "sketch": {
      const face = resolveFace(shape, f.face);
      requirePlanar(face);
      if (Math.abs(f.depth) < 0.01) throw new GeometryError("Sketch depth must be non-zero");
      const d = faceData(face, bboxOf(shape));
      const { u, v } = faceFrame(d.normal);
      const at = (a: number, b: number) => add(add(d.center, scale(u, a)), scale(v, b));
      const overlap = 0.001;
      // bosses start slightly inside the face and pockets slightly outside for a clean boolean
      const lift = scale(d.normal, f.depth > 0 ? 0 : overlap);
      const vec = scale(d.normal, f.depth > 0 ? f.depth : f.depth - overlap);
      let tool: any;
      const pr = f.profile;
      if (pr.kind === "circle") {
        need(pr.d, "Circle diameter");
        tool = r.makeCylinder(pr.d / 2, Math.abs(f.depth) + (f.depth > 0 ? 0 : overlap), add(at(pr.u, pr.v), lift), scale(d.normal, f.depth > 0 ? 1 : -1));
      } else {
        const pts: [number, number][] =
          pr.kind === "rect"
            ? (need(pr.w, "Profile width"),
              need(pr.h, "Profile height"),
              [
                [pr.u - pr.w / 2, pr.v - pr.h / 2],
                [pr.u + pr.w / 2, pr.v - pr.h / 2],
                [pr.u + pr.w / 2, pr.v + pr.h / 2],
                [pr.u - pr.w / 2, pr.v + pr.h / 2],
              ])
            : pr.points;
        if (pts.length < 3) throw new GeometryError("A polygon needs at least three points");
        tool = prism(pts.map(([a, b]) => add(at(a, b), lift)), vec);
        if (r.measureVolume(tool) < 0) tool = prism([...pts].reverse().map(([a, b]) => add(at(a, b), lift)), vec);
      }
      const out = f.depth > 0 ? shape.fuse(tool, { simplify: true }) : shape.cut(tool);
      tool.delete();
      checkResult(out, "Sketch feature");
      return out;
    }
    case "boolean":
      throw new GeometryError("Boolean features are evaluated by buildShape");
    case "mirror": {
      const plane = f.axis === "x" ? "YZ" : f.axis === "y" ? "XZ" : "XY";
      return shape.mirror(plane, f.axis === "z" ? pivotHeight(shape) : [0, 0, 0]);
    }
  }
}

const pivotHeight = (shape: any): Vec3 => {
  const b = bboxOf(shape);
  return [0, 0, (b.min[2] + b.max[2]) / 2];
};

/** Apply a body's transform to its local shape. */
export function place(shape: any, b: Body): any {
  const pv = pivotOf(b);
  let s = shape.clone();
  const axes: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  b.rotation.forEach((angle, i) => {
    if (Math.abs(angle) > 1e-9) s = s.rotate(angle, pv, axes[i]);
  });
  if (len(b.position) > 1e-9) s = s.translate(b.position);
  return s;
}

/** Inverse of place(): bring a world-space shape into the body's local frame. */
function unplace(shape: any, b: Body): any {
  const pv = pivotOf(b);
  let s = len(b.position) > 1e-9 ? shape.translate(scale(b.position, -1)) : shape;
  const axes: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let i = 2; i >= 0; i--) if (Math.abs(b.rotation[i]) > 1e-9) s = s.rotate(-b.rotation[i], pv, axes[i]);
  return s;
}

function booleanFeature(shape: any, body: Body, f: Extract<Feature, { type: "boolean" }>): any {
  const inner = buildShape(f.tool);
  if (inner.errors.length) throw new GeometryError(inner.errors[0].message);
  const at = f.at ?? { position: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 };
  const tool = unplace(place(inner.shape, f.tool), { ...body, ...at });
  const before = r.measureVolume(shape);
  const toolVol = r.measureVolume(tool);
  const out = f.op === "union" ? shape.fuse(tool, { simplify: true }) : f.op === "subtract" ? shape.cut(tool, { simplify: true }) : shape.intersect(tool);
  const vol = r.measureVolume(out);
  if (f.op === "intersect" && !(vol > 1e-5)) throw new GeometryError("The objects do not overlap, so the intersection is empty");
  if (f.op === "subtract" && before - vol < 1e-5) throw new GeometryError("The objects do not overlap, so subtraction changes nothing");
  if (f.op === "union" && vol > before + toolVol + 1e-3) throw new GeometryError("Union failed");
  checkResult(out, "Boolean");
  return out;
}

/** Evaluate the feature history. A failing feature is reported and skipped; earlier geometry is preserved. */
export function buildShape(b: Body): { shape: any; errors: { featureId: string; message: string }[] } {
  let shape = primitive(b);
  const errors: { featureId: string; message: string }[] = [];
  for (const f of b.features) {
    try {
      shape = f.type === "boolean" ? booleanFeature(shape, b, f) : applyFeature(shape, f);
    } catch (e) {
      errors.push({ featureId: f.id, message: e instanceof GeometryError ? e.message : `The CAD kernel rejected this ${f.type} operation` });
    }
  }
  return { shape, errors };
}

export function tessellate(shape: any, tolerance = 0.05, angularTolerance = 0.2): Omit<EvalResult, "errors"> {
  const box = bboxOf(shape);
  const mesh = shape.mesh({ tolerance, angularTolerance });
  const em = shape.meshEdges({ tolerance, angularTolerance });
  const faceByHash = new Map<number, any>();
  for (const f of shape.faces as any[]) faceByHash.set(f.hashCode, f);
  const faces: FaceInfo[] = mesh.faceGroups.map((g: any) => {
    const face = faceByHash.get(g.faceId);
    const d = faceData(face, box);
    const info: FaceInfo = { start: g.start, count: g.count, type: d.type, center: d.center, normal: d.normal, area: r.measureArea(face), ref: d.ref };
    if (d.type === "PLANE") {
      const { u, v } = faceFrame(d.normal);
      const min: [number, number] = [Infinity, Infinity];
      const max: [number, number] = [-Infinity, -Infinity];
      for (let i = g.start; i < g.start + g.count; i++) {
        const k = mesh.triangles[i] * 3;
        const rel = sub([mesh.vertices[k], mesh.vertices[k + 1], mesh.vertices[k + 2]], d.center);
        const pu = dot(rel, u), pv = dot(rel, v);
        min[0] = Math.min(min[0], pu);
        min[1] = Math.min(min[1], pv);
        max[0] = Math.max(max[0], pu);
        max[1] = Math.max(max[1], pv);
      }
      info.uv = { u, v, min, max, origin: d.center };
    }
    return info;
  });
  const edgeByHash = new Map<number, any>();
  for (const e of shape.edges as any[]) edgeByHash.set(e.hashCode, e);
  const edges: EdgeInfo[] = em.edgeGroups.map((g: any) => {
    const edge = edgeByHash.get(g.edgeId);
    const { sig, mid } = edgeSig(edge, box);
    const length = r.measureLength(edge);
    const info: EdgeInfo = { start: g.start, count: g.count, type: sig.type, length, mid, sig };
    if (sig.type === "CIRCLE") {
      // radius from three points on the arc (works for partial arcs too)
      const a = tup(edge.pointAt(0)), b = tup(edge.pointAt(0.25)), c = tup(edge.pointAt(0.5));
      const ab = len(sub(b, a)), bc = len(sub(c, b)), ca = len(sub(a, c));
      const area = len(cross(sub(b, a), sub(c, a))) / 2;
      if (area > 1e-9) info.radius = (ab * bc * ca) / (4 * area);
    }
    return info;
  });
  const volume = r.measureVolume(shape);
  const area = (shape.faces as any[]).reduce((s, f) => s + r.measureArea(f), 0);
  return {
    positions: new Float32Array(mesh.vertices),
    normals: new Float32Array(mesh.normals),
    indices: new Uint32Array(mesh.triangles),
    edgePositions: new Float32Array(em.lines),
    faces,
    edges,
    volume,
    area,
    bbox: box,
    valid: isValidShape(shape),
    solids: solidCount(shape),
    meshBased: false,
  };
}

/** Imported (non-parametric) meshes: measurements are mesh-based estimates. */
export function meshResult(b: Body): EvalResult {
  const src = b.mesh ?? [];
  const positions = new Float32Array(src);
  const normals = new Float32Array(src.length);
  const indices = new Uint32Array(src.length / 3);
  let volume = 0, area = 0;
  for (let i = 0; i < src.length; i += 9) {
    const a = src.slice(i, i + 3) as Vec3, c = src.slice(i + 3, i + 6) as Vec3, d = src.slice(i + 6, i + 9) as Vec3;
    const n = cross(sub(c, a), sub(d, a));
    area += len(n) / 2;
    volume += dot(a, cross(c, d)) / 6;
    const nn = norm(n);
    for (let k = 0; k < 3; k++) normals.set(nn, i + k * 3);
  }
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  return {
    positions, normals, indices,
    edgePositions: new Float32Array(),
    faces: [], edges: [],
    volume, area,
    bbox: boundsOf(src),
    valid: true,
    solids: 1,
    errors: [],
    meshBased: true,
  };
}

export function evaluate(b: Body, tolerance = 0.05): EvalResult {
  if (b.type === "mesh") return meshResult(b);
  const { shape, errors } = buildShape(b);
  return { ...tessellate(shape, tolerance, tolerance < 0.03 ? 0.1 : 0.2), errors };
}

export async function toSTEP(bodies: Body[]): Promise<ArrayBuffer> {
  const shapes = bodies.filter((b) => b.type !== "mesh").map((b) => ({ shape: place(buildShape(b).shape, b), name: b.name }));
  if (!shapes.length) throw new GeometryError("STEP export needs at least one parametric body");
  return r.exportSTEP(shapes).arrayBuffer();
}

/** Exact interference volume between pairs of bodies whose bounds overlap. */
export function interference(bodies: Body[]): { a: string; b: string; volume: number }[] {
  const placed = bodies.filter((b) => b.type !== "mesh").map((b) => ({ b, s: place(buildShape(b).shape, b) }));
  const out: { a: string; b: string; volume: number }[] = [];
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) {
      const A = bboxOf(placed[i].s), B = bboxOf(placed[j].s);
      if ([0, 1, 2].some((k) => A.max[k] <= B.min[k] + 1e-6 || B.max[k] <= A.min[k] + 1e-6)) continue;
      const common = placed[i].s.intersect(placed[j].s);
      const v = r.measureVolume(common);
      if (v > 1e-3) out.push({ a: placed[i].b.name, b: placed[j].b.name, volume: v });
    }
  return out;
}
