/**
 * Geometric slicer.
 *
 * Sampling convention: N = ceil(H / h) layers. Layer i spans [i·h, min((i+1)·h, H)] and is
 * sampled at the middle of that span, so a shorter final layer is sampled inside the part.
 * Vertices exactly on the plane count as "above" (symbolic perturbation), which removes
 * duplicate segments and coplanar-triangle special cases for closed manifold meshes.
 */
import ClipperLib from "clipper-lib";
import type { PrintProfile } from "../types";
import type { Mesh } from "../geometry/mesh";

export const SCALE = 10000;
type IPt = { X: number; Y: number };
type Paths = IPt[][];
/** flat xy list */
export type Line = number[];

export interface Layer {
  index: number;
  z0: number;
  z1: number;
  z: number;
  contours: { pts: Line; hole: boolean }[];
  area: number;
  islands: number;
  holes: number;
  outer: Line[];
  inner: Line[];
  solid: Line[];
  infill: Line[];
}

export interface SliceResult {
  layers: Layer[];
  height: number;
  layerHeight: number;
  openContours: number;
  thinLayers: number;
  extrusion: number;
  travel: number;
  filamentMm: number;
  grams: number;
  seconds: number;
}

/** Intersect one closed mesh with the plane z = const and chain oriented loops. */
export function sliceMesh(m: Mesh, z: number): { loops: Line[]; open: number } {
  const nv = m.v.length / 3;
  const next = new Map<number, { to: number; x: number; y: number }>();
  const point = (p: number, q: number) => {
    const a = p < q ? p : q, b = p < q ? q : p;
    const za = m.v[a * 3 + 2], zb = m.v[b * 3 + 2];
    const t = (z - za) / (zb - za);
    return { key: a * nv + b, x: m.v[a * 3] + (m.v[b * 3] - m.v[a * 3]) * t, y: m.v[a * 3 + 1] + (m.v[b * 3 + 1] - m.v[a * 3 + 1]) * t };
  };
  for (let i = 0; i < m.t.length; i += 3) {
    const a = m.t[i], b = m.t[i + 1], c = m.t[i + 2];
    const sa = m.v[a * 3 + 2] >= z, sb = m.v[b * 3 + 2] >= z, sc = m.v[c * 3 + 2] >= z;
    if (sa === sb && sb === sc) continue;
    let up: ReturnType<typeof point> | null = null;
    let down: ReturnType<typeof point> | null = null;
    for (const [p, q, sp, sq] of [[a, b, sa, sb], [b, c, sb, sc], [c, a, sc, sa]] as [number, number, boolean, boolean][]) {
      if (sp === sq) continue;
      if (sq) up = point(p, q);
      else down = point(p, q);
    }
    next.set(down!.key, { to: up!.key, x: down!.x, y: down!.y });
  }
  const loops: Line[] = [];
  let open = 0;
  while (next.size) {
    const start = next.keys().next().value as number;
    let key = start;
    const loop: Line = [];
    let seg = next.get(key);
    while (seg) {
      next.delete(key);
      loop.push(seg.x, seg.y);
      key = seg.to;
      seg = next.get(key);
    }
    if (key !== start) open++;
    else if (loop.length >= 6) loops.push(loop);
  }
  return { loops, open };
}

const toInt = (l: Line): IPt[] => {
  const out: IPt[] = [];
  for (let i = 0; i < l.length; i += 2) out.push({ X: Math.round(l[i] * SCALE), Y: Math.round(l[i + 1] * SCALE) });
  return out;
};
const toLine = (p: IPt[], close = false): Line => {
  const out: Line = [];
  for (const q of p) out.push(q.X / SCALE, q.Y / SCALE);
  if (close && p.length) out.push(p[0].X / SCALE, p[0].Y / SCALE);
  return out;
};

function boolOp(a: Paths, b: Paths, type: number, fill = ClipperLib.PolyFillType.pftNonZero): Paths {
  const c = new ClipperLib.Clipper();
  if (a.length) c.AddPaths(a, ClipperLib.PolyType.ptSubject, true);
  if (b.length) c.AddPaths(b, ClipperLib.PolyType.ptClip, true);
  const out: Paths = [];
  c.Execute(type, out, fill, fill);
  return out;
}

export function offsetPaths(paths: Paths, delta: number): Paths {
  if (!paths.length) return [];
  const co = new ClipperLib.ClipperOffset(2, 0.005 * SCALE);
  co.AddPaths(paths, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const out: Paths = [];
  co.Execute(out, delta * SCALE);
  return out;
}

export const areaOf = (paths: Paths) => paths.reduce((s, p) => s + ClipperLib.Clipper.Area(p), 0) / SCALE / SCALE;

/** Union of all bodies' cross-sections at height z. */
export function regionAt(meshes: Mesh[], z: number): { region: Paths; open: number } {
  let region: Paths = [];
  let open = 0;
  for (const m of meshes) {
    const s = sliceMesh(m, z);
    open += s.open;
    if (!s.loops.length) continue;
    const own = boolOp(s.loops.map(toInt), [], ClipperLib.ClipType.ctUnion);
    region = region.length ? boolOp(region, own, ClipperLib.ClipType.ctUnion) : own;
  }
  region = ClipperLib.Clipper.CleanPolygons(region, 0.001 * SCALE).filter((p: IPt[]) => p.length >= 3);
  return { region, open };
}

/** Parallel lines at `angle`, clipped to the region (holes respected). */
export function hatch(region: Paths, spacing: number, angle: number): Line[] {
  if (!region.length || spacing <= 0) return [];
  const c = Math.cos(angle), s = Math.sin(angle);
  let lo = Infinity, hi = -Infinity, lo2 = Infinity, hi2 = -Infinity;
  for (const p of region)
    for (const q of p) {
      const x = q.X / SCALE, y = q.Y / SCALE;
      const across = -x * s + y * c, along = x * c + y * s;
      lo = Math.min(lo, across);
      hi = Math.max(hi, across);
      lo2 = Math.min(lo2, along);
      hi2 = Math.max(hi2, along);
    }
  const clip = new ClipperLib.Clipper();
  // lines are anchored to the origin so they stack consistently between layers
  for (let k = Math.ceil(lo / spacing - 0.5); (k + 0.5) * spacing < hi; k++) {
    const d = (k + 0.5) * spacing;
    const at = (t: number) => ({ X: Math.round((t * c - d * s) * SCALE), Y: Math.round((t * s + d * c) * SCALE) });
    clip.AddPath([at(lo2 - 1), at(hi2 + 1)], ClipperLib.PolyType.ptSubject, false);
  }
  clip.AddPaths(region, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  clip.Execute(ClipperLib.ClipType.ctIntersection, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  const lines: Paths = ClipperLib.Clipper.OpenPathsFromPolyTree(tree);
  const out = lines.map((p) => toLine(p));
  const key = (l: Line) => -l[0] * s + l[1] * c;
  out.sort((a, b) => key(a) - key(b));
  // serpentine order reduces travel
  return out.map((l, i) => {
    const forward = l[0] * c + l[1] * s < l[l.length - 2] * c + l[l.length - 1] * s;
    return forward === (i % 2 === 0) ? l : [l[l.length - 2], l[l.length - 1], l[0], l[1]];
  });
}

const length = (l: Line) => {
  let s = 0;
  for (let i = 2; i < l.length; i += 2) s += Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]);
  return s;
};

export const layerPaths = (l: Layer) => [...l.outer, ...l.inner, ...l.solid, ...l.infill];
export const MAX_LAYERS = 2500;

/** Generator so the worker can report progress and be cancelled between layers. */
export function* slicer(meshes: Mesh[], profile: PrintProfile, density = 1.24): Generator<number, SliceResult> {
  const h = profile.layerHeight;
  if (!(h >= 0.04 && h <= 2)) throw new Error("Layer height must be between 0.04 and 2 mm");
  let height = 0;
  for (const m of meshes) for (let i = 2; i < m.v.length; i += 3) height = Math.max(height, m.v[i]);
  height = Math.round(height * 1e4) / 1e4;
  if (height <= 0) throw new Error("Nothing to slice above the print bed");
  const count = Math.ceil(height / h - 1e-6);
  if (count > MAX_LAYERS) throw new Error(`${count} layers exceeds the limit of ${MAX_LAYERS}; use a thicker layer height`);

  const regions: Paths[] = [];
  const meta: { z0: number; z1: number; z: number }[] = [];
  let openContours = 0;
  for (let i = 0; i < count; i++) {
    const z0 = i * h, z1 = Math.min((i + 1) * h, height), z = (z0 + z1) / 2;
    const { region, open } = regionAt(meshes, z);
    openContours += open;
    regions.push(region);
    meta.push({ z0, z1, z });
    yield (i / count) * 0.4;
  }

  const lw = profile.nozzle;
  const layers: Layer[] = [];
  let extrusion = 0, travel = 0, volume = 0, thinLayers = 0;
  let px = 0, py = 0;
  for (let i = 0; i < count; i++) {
    const region = regions[i];
    const outer: Line[] = [], inner: Line[] = [];
    for (let w = 0; w < profile.walls; w++) {
      const loops = offsetPaths(region, -(w + 0.5) * lw);
      for (const p of loops) (w ? inner : outer).push(toLine(p, true));
    }
    if (region.length && profile.walls && !outer.length) thinLayers++;
    const fillArea = profile.walls ? offsetPaths(region, -profile.walls * lw) : region;
    let core: Paths = [];
    const n = profile.topBottomLayers;
    if (i - n >= 0 && i + n < count) {
      core = fillArea;
      for (let k = 1; k <= n && core.length; k++) {
        core = boolOp(core, regions[i - k], ClipperLib.ClipType.ctIntersection);
        core = boolOp(core, regions[i + k], ClipperLib.ClipType.ctIntersection);
      }
    }
    const solidRegion = core.length ? boolOp(fillArea, core, ClipperLib.ClipType.ctDifference) : fillArea;
    const angle = i % 2 ? (3 * Math.PI) / 4 : Math.PI / 4;
    const solid = hatch(solidRegion, lw, angle);
    let infill: Line[] = [];
    if (core.length && profile.infill > 0) {
      const spacing = (lw * 100) / Math.min(100, profile.infill);
      infill =
        profile.infillPattern === "grid"
          ? [...hatch(core, spacing * 2, Math.PI / 4), ...hatch(core, spacing * 2, (3 * Math.PI) / 4)]
          : hatch(core, spacing, angle);
    }
    const contours = region.map((p) => ({ pts: toLine(p), hole: !ClipperLib.Clipper.Orientation(p) }));
    const layer: Layer = {
      index: i,
      ...meta[i],
      contours,
      area: areaOf(region),
      islands: contours.filter((c) => !c.hole).length,
      holes: contours.filter((c) => c.hole).length,
      outer, inner, solid, infill,
    };
    for (const path of layerPaths(layer)) {
      travel += Math.hypot(path[0] - px, path[1] - py);
      const l = length(path);
      extrusion += l;
      volume += l * lw * (meta[i].z1 - meta[i].z0);
      px = path[path.length - 2];
      py = path[path.length - 1];
    }
    layers.push(layer);
    yield 0.4 + (i / count) * 0.6;
  }
  const filamentMm = volume / ((Math.PI * profile.filament ** 2) / 4);
  return {
    layers, height, layerHeight: h, openContours, thinLayers, extrusion, travel, filamentMm,
    grams: (volume / 1000) * density,
    seconds: extrusion / profile.printSpeed + travel / profile.travelSpeed,
  };
}

export function sliceAll(meshes: Mesh[], profile: PrintProfile, density?: number): SliceResult {
  const g = slicer(meshes, profile, density);
  let s = g.next();
  while (!s.done) s = g.next();
  return s.value;
}
