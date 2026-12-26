/** Triangle-mesh utilities: welding, STL I/O and topology-aware printability analysis. */
import type { Vec3 } from "../types";
import { boundsOf, cross, dot, len, sub } from "./math";

export interface Mesh {
  v: Float64Array; // xyz
  t: Uint32Array; // triangle vertex indices
}

/** Merge vertices closer than tol (spatial hash, checks neighbouring cells). */
export function weld(positions: ArrayLike<number>, indices?: ArrayLike<number>, tol = 1e-4): Mesh {
  const cell = tol * 4;
  const map = new Map<string, number[]>();
  const verts: number[] = [];
  const find = (x: number, y: number, z: number): number => {
    const ix = Math.floor(x / cell), iy = Math.floor(y / cell), iz = Math.floor(z / cell);
    const fx = x / cell - ix, fy = y / cell - iy, fz = z / cell - iz;
    const xs = fx < 0.3 ? [ix, ix - 1] : fx > 0.7 ? [ix, ix + 1] : [ix];
    const ys = fy < 0.3 ? [iy, iy - 1] : fy > 0.7 ? [iy, iy + 1] : [iy];
    const zs = fz < 0.3 ? [iz, iz - 1] : fz > 0.7 ? [iz, iz + 1] : [iz];
    for (const a of xs)
      for (const b of ys)
        for (const c of zs) {
          const list = map.get(`${a},${b},${c}`);
          if (!list) continue;
          for (const i of list)
            if (Math.abs(verts[i * 3] - x) <= tol && Math.abs(verts[i * 3 + 1] - y) <= tol && Math.abs(verts[i * 3 + 2] - z) <= tol) return i;
        }
    const id = verts.length / 3;
    verts.push(x, y, z);
    const key = `${ix},${iy},${iz}`;
    const l = map.get(key);
    if (l) l.push(id);
    else map.set(key, [id]);
    return id;
  };
  const n = indices ? indices.length : positions.length / 3;
  const remap: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = (indices ? indices[i] : i) * 3;
    remap.push(find(positions[k], positions[k + 1], positions[k + 2]));
  }
  const tris: number[] = [];
  for (let i = 0; i + 2 < remap.length; i += 3) {
    const [a, b, c] = [remap[i], remap[i + 1], remap[i + 2]];
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  return { v: new Float64Array(verts), t: new Uint32Array(tris) };
}

export const vert = (m: Mesh, i: number): Vec3 => [m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]];

export function signedVolume(m: Mesh) {
  let vol = 0;
  for (let i = 0; i < m.t.length; i += 3) vol += dot(vert(m, m.t[i]), cross(vert(m, m.t[i + 1]), vert(m, m.t[i + 2])));
  return vol / 6;
}

export function surfaceArea(m: Mesh) {
  let a = 0;
  for (let i = 0; i < m.t.length; i += 3)
    a += len(cross(sub(vert(m, m.t[i + 1]), vert(m, m.t[i])), sub(vert(m, m.t[i + 2]), vert(m, m.t[i])))) / 2;
  return a;
}

export interface Topology {
  triangles: number;
  nonFinite: number;
  badIndices: number;
  degenerate: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  inconsistentEdges: number;
  components: number;
  volume: number;
}

export function topology(m: Mesh): Topology {
  let nonFinite = 0, badIndices = 0, degenerate = 0;
  const nv = m.v.length / 3;
  for (const x of m.v) if (!Number.isFinite(x)) nonFinite++;
  const edges = new Map<number, { n: number; dir: number }>();
  const parent = Array.from({ length: nv }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) (parent[i] = parent[parent[i]]), (i = parent[i]);
    return i;
  };
  for (let i = 0; i < m.t.length; i += 3) {
    const tri = [m.t[i], m.t[i + 1], m.t[i + 2]];
    if (tri.some((x) => x >= nv)) {
      badIndices++;
      continue;
    }
    const [a, b, c] = tri.map((x) => vert(m, x));
    if (len(cross(sub(b, a), sub(c, a))) < 1e-10) degenerate++;
    for (let k = 0; k < 3; k++) {
      const p = tri[k], q = tri[(k + 1) % 3];
      const key = p < q ? p * nv + q : q * nv + p;
      const e = edges.get(key) ?? { n: 0, dir: 0 };
      e.n++;
      e.dir += p < q ? 1 : -1;
      edges.set(key, e);
      parent[root(p)] = root(q);
    }
  }
  let boundaryEdges = 0, nonManifoldEdges = 0, inconsistentEdges = 0;
  for (const e of edges.values()) {
    if (e.n === 1) boundaryEdges++;
    else if (e.n > 2) nonManifoldEdges++;
    else if (e.dir !== 0) inconsistentEdges++;
  }
  const roots = new Set<number>();
  for (const x of m.t) if (x < nv) roots.add(root(x));
  return { triangles: m.t.length / 3, nonFinite, badIndices, degenerate, boundaryEdges, nonManifoldEdges, inconsistentEdges, components: roots.size, volume: signedVolume(m) };
}

/* ---------------- STL ---------------- */

const triNormal = (a: Vec3, b: Vec3, c: Vec3): Vec3 => {
  const n = cross(sub(b, a), sub(c, a));
  const l = len(n) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
};

export function toBinarySTL(meshes: Mesh[]): ArrayBuffer {
  const count = meshes.reduce((s, m) => s + m.t.length / 3, 0);
  const buf = new ArrayBuffer(84 + count * 50);
  const dv = new DataView(buf);
  new Uint8Array(buf, 0, 80).set(new TextEncoder().encode("AETHER binary STL - units: millimetres"));
  dv.setUint32(80, count, true);
  let o = 84;
  for (const m of meshes)
    for (let i = 0; i < m.t.length; i += 3) {
      const p = [vert(m, m.t[i]), vert(m, m.t[i + 1]), vert(m, m.t[i + 2])];
      for (const vec of [triNormal(p[0], p[1], p[2]), ...p])
        for (const x of vec) {
          if (!Number.isFinite(x)) throw new Error("Mesh contains non-finite coordinates");
          dv.setFloat32(o, x, true);
          o += 4;
        }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  return buf;
}

export function toAsciiSTL(meshes: Mesh[], name = "aether"): string {
  const out = [`solid ${name}`];
  for (const m of meshes)
    for (let i = 0; i < m.t.length; i += 3) {
      const p = [vert(m, m.t[i]), vert(m, m.t[i + 1]), vert(m, m.t[i + 2])];
      out.push(` facet normal ${triNormal(p[0], p[1], p[2]).join(" ")}`, "  outer loop");
      for (const q of p) out.push(`   vertex ${q.join(" ")}`);
      out.push("  endloop", " endfacet");
    }
  out.push(`endsolid ${name}`);
  return out.join("\n");
}

export const MAX_IMPORT_BYTES = 15 * 1024 * 1024;
export const MAX_IMPORT_TRIANGLES = 150000;

/** Parses binary or ASCII STL into a triangle soup (9 numbers per triangle). */
export function parseSTL(buf: ArrayBuffer): number[] {
  if (buf.byteLength > MAX_IMPORT_BYTES) throw new Error("STL file is larger than 15 MB");
  const out: number[] = [];
  const dv = new DataView(buf);
  const binCount = buf.byteLength >= 84 ? dv.getUint32(80, true) : -1;
  if (binCount >= 0 && 84 + binCount * 50 === buf.byteLength) {
    if (binCount > MAX_IMPORT_TRIANGLES) throw new Error(`Too many triangles (${binCount})`);
    for (let i = 0; i < binCount; i++) for (let k = 0; k < 9; k++) out.push(dv.getFloat32(84 + i * 50 + 12 + k * 4, true));
  } else {
    const text = new TextDecoder().decode(buf);
    if (!text.trimStart().startsWith("solid")) throw new Error("Not a valid STL file");
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
    let mm: RegExpExecArray | null;
    while ((mm = re.exec(text))) {
      out.push(+mm[1], +mm[2], +mm[3]);
      if (out.length > MAX_IMPORT_TRIANGLES * 9) throw new Error("Too many triangles");
    }
  }
  if (!out.length || out.length % 9) throw new Error("STL contains no complete triangles");
  if (out.some((x) => !Number.isFinite(x) || Math.abs(x) > 1e5)) throw new Error("STL contains invalid coordinates");
  return out;
}

/* ---------------- Printability ---------------- */

export type Status = "passed" | "warning" | "failed" | "not evaluated";
export interface Check {
  id: string;
  label: string;
  status: Status;
  detail: string;
}
export interface Analysis {
  checks: Check[];
  /** triangle soup of highlighted regions */
  overhang: number[];
  thin: number[];
}

/** Möller–Trumbore ray/triangle distance, or Infinity. */
function ray(o: Vec3, d: Vec3, a: Vec3, b: Vec3, c: Vec3) {
  const e1 = sub(b, a), e2 = sub(c, a);
  const p = cross(d, e2);
  const det = dot(e1, p);
  if (Math.abs(det) < 1e-12) return Infinity;
  const t = sub(o, a);
  const u = dot(t, p) / det;
  if (u < -1e-9 || u > 1 + 1e-9) return Infinity;
  const q = cross(t, e1);
  const v = dot(d, q) / det;
  if (v < -1e-9 || u + v > 1 + 1e-9) return Infinity;
  const k = dot(e2, q) / det;
  return k > 1e-5 ? k : Infinity;
}

export function analyzePrint(
  bodies: { name: string; positions: ArrayLike<number>; indices?: ArrayLike<number> }[],
  bed: Vec3,
  nozzle: number,
): Analysis {
  const checks: Check[] = [];
  const add = (id: string, label: string, status: Status, detail: string) => checks.push({ id, label, status, detail });
  if (!bodies.length) {
    add("empty", "Model", "failed", "There are no printable bodies.");
    return { checks, overhang: [], thin: [] };
  }
  const meshes = bodies.map((b) => weld(b.positions, b.indices));
  const tops = meshes.map(topology);
  const sum = (k: keyof Topology) => tops.reduce((s, t) => s + (t[k] as number), 0);
  const pf = (id: string, label: string, n: number, bad: Status, what: string) =>
    add(id, label, n ? bad : "passed", n ? `${n} ${what}` : `0 ${what}`);
  pf("finite", "Finite coordinates", sum("nonFinite"), "failed", "non-finite coordinates");
  pf("index", "Triangle indices", sum("badIndices"), "failed", "invalid indices");
  pf("degen", "Degenerate triangles", sum("degenerate"), "warning", "degenerate triangles");
  pf("open", "Open boundaries", sum("boundaryEdges"), "failed", "boundary edges");
  pf("manifold", "Manifold edges", sum("nonManifoldEdges"), "failed", "non-manifold edges");
  pf("winding", "Winding consistency", sum("inconsistentEdges"), "failed", "inconsistently wound edges");
  const neg = tops.filter((t) => t.volume <= 0).length;
  add("volume", "Signed volume", neg ? "failed" : "passed", `${sum("volume").toFixed(1)} mm³${neg ? " — a body is inside-out or empty" : ""}`);
  const comps = sum("components");
  add("components", "Connected shells", comps > bodies.length ? "warning" : "passed", `${comps} shell(s) across ${bodies.length} bod${bodies.length > 1 ? "ies" : "y"} (internal cavities count as shells)`);

  const bounds = meshes.map((m) => boundsOf(m.v));
  const outside = bodies.filter((_, i) => {
    const { min, max } = bounds[i];
    return min[0] < -bed[0] / 2 - 1e-3 || max[0] > bed[0] / 2 + 1e-3 || min[1] < -bed[1] / 2 - 1e-3 || max[1] > bed[1] / 2 + 1e-3 || min[2] < -1e-3 || max[2] > bed[2] + 1e-3;
  });
  add("fit", "Fits build volume", outside.length ? "failed" : "passed", outside.length ? `Outside ${bed.join(" × ")} mm: ${outside.map((b) => b.name).join(", ")}` : `Inside ${bed.join(" × ")} mm`);
  const floating = bodies.filter((_, i) => {
    if (bounds[i].min[2] <= 0.02) return false;
    // supported if it touches another body's bounds
    return !bounds.some((o, j) => j !== i && [0, 1, 2].every((k) => bounds[i].min[k] <= o.max[k] + 0.02 && bounds[i].max[k] >= o.min[k] - 0.02));
  });
  add("float", "Floating parts", floating.length ? "warning" : "passed", floating.length ? `Above the bed: ${floating.map((b) => b.name).join(", ")}` : "Every body touches the bed or another body (bounding-box test)");

  // overhangs: downward faces steeper than 45° that are not on the bed
  const overhang: number[] = [];
  let overArea = 0;
  const thin: number[] = [];
  const all: [Vec3, Vec3, Vec3][] = [];
  meshes.forEach((m) => {
    for (let i = 0; i < m.t.length; i += 3) {
      const tri: [Vec3, Vec3, Vec3] = [vert(m, m.t[i]), vert(m, m.t[i + 1]), vert(m, m.t[i + 2])];
      all.push(tri);
      const n = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]));
      const l = len(n);
      if (l && n[2] / l < -Math.SQRT1_2 - 1e-3 && Math.max(tri[0][2], tri[1][2], tri[2][2]) > 0.05) {
        overhang.push(...tri[0], ...tri[1], ...tri[2]);
        overArea += l / 2;
      }
    }
  });
  add("overhang", "Overhangs over 45°", overArea > 0.5 ? "warning" : "passed", overArea > 0.5 ? `${overArea.toFixed(1)} mm² may need support (angle test only; bridging is not modelled)` : "No significant downward surfaces");

  const limit = nozzle * 2;
  if (all.length > 40000) add("thin", "Thin walls", "not evaluated", "Mesh too dense for ray sampling; use draft tessellation.");
  else {
    const step = Math.max(1, Math.floor(all.length / 500));
    let sampled = 0;
    for (let i = 0; i < all.length; i += step) {
      const [a, b, c] = all[i];
      const n = cross(sub(b, a), sub(c, a));
      const l = len(n);
      if (l < 1e-9) continue;
      sampled++;
      const d: Vec3 = [-n[0] / l, -n[1] / l, -n[2] / l];
      const o: Vec3 = [(a[0] + b[0] + c[0]) / 3 + d[0] * 1e-4, (a[1] + b[1] + c[1]) / 3 + d[1] * 1e-4, (a[2] + b[2] + c[2]) / 3 + d[2] * 1e-4];
      let best = Infinity;
      for (const [p, q, s] of all) {
        best = Math.min(best, ray(o, d, p, q, s));
        if (best < limit - 1e-3) break;
      }
      if (best < limit - 1e-3) thin.push(...a, ...b, ...c);
    }
    add("thin", "Thin walls", thin.length ? "warning" : "passed", thin.length ? `${thin.length / 9} of ${sampled} samples are thinner than ${limit} mm (approximate)` : `${sampled} ray samples all ≥ ${limit} mm (approximate; small features can be missed)`);
  }
  return { checks, overhang, thin };
}
