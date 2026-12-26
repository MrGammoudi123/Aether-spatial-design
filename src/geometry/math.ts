import type { Body, Vec3 } from "../types";

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const round = (v: number, d = 3) => {
  const k = 10 ** d;
  return Math.round(v * k) / k + 0;
};

/** Nominal height used for the rotation pivot (stable under features). */
export function pivotOf(b: Body): Vec3 {
  const p = b.params;
  switch (b.type) {
    case "sphere":
      return [0, 0, p.diameter / 2];
    case "torus":
      return [0, 0, p.section / 2];
    case "mesh":
      return [0, 0, (p.height ?? 0) / 2];
    default:
      return [0, 0, (p.height ?? 0) / 2];
  }
}

/** Row-major rotation matrix Rz * Ry * Rx. */
export function rotationMatrix(r: Vec3): number[] {
  const [x, y, z] = r.map((d) => (d * Math.PI) / 180);
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

export const applyM = (m: number[], v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

/** world = position + pivot + R (local - pivot) */
export function toWorld(b: Body, p: Vec3): Vec3 {
  const pv = pivotOf(b);
  return add(add(b.position, pv), applyM(rotationMatrix(b.rotation), sub(p, pv)));
}

export function toLocal(b: Body, w: Vec3): Vec3 {
  const pv = pivotOf(b);
  const m = rotationMatrix(b.rotation);
  const t = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  return add(applyM(t, sub(sub(w, b.position), pv)), pv);
}

export const dirToWorld = (b: Body, d: Vec3) => applyM(rotationMatrix(b.rotation), d);

export function transformPositions(b: Body, pos: ArrayLike<number>): Float64Array {
  const out = new Float64Array(pos.length);
  const m = rotationMatrix(b.rotation);
  const pv = pivotOf(b);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i] - pv[0], y = pos[i + 1] - pv[1], z = pos[i + 2] - pv[2];
    out[i] = m[0] * x + m[1] * y + m[2] * z + pv[0] + b.position[0];
    out[i + 1] = m[3] * x + m[4] * y + m[5] * z + pv[1] + b.position[1];
    out[i + 2] = m[6] * x + m[7] * y + m[8] * z + pv[2] + b.position[2];
  }
  return out;
}

export function boundsOf(pos: ArrayLike<number>) {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = pos[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  if (!pos.length) return { min: [0, 0, 0] as Vec3, max: [0, 0, 0] as Vec3 };
  return { min, max };
}
