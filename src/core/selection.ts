/** Mapping between tessellated picking data and semantic CAD references. */
import type { EdgeRef, EvalResult, FaceName, FaceRef, Vec3 } from "../types";

export const FACE_DIRS_UI: Record<FaceName, Vec3> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
};

/** Prefer a named reference for outermost axis-aligned faces; otherwise a geometric signature. */
export function faceRefFor(r: EvalResult, index: number): FaceRef {
  const f = r.faces[index];
  if (f.type === "PLANE")
    for (const [name, d] of Object.entries(FACE_DIRS_UI) as [FaceName, Vec3][]) {
      if (f.normal[0] * d[0] + f.normal[1] * d[1] + f.normal[2] * d[2] < 0.999) continue;
      const k = d.findIndex((v) => v !== 0);
      const extreme = d[k] > 0 ? r.bbox.max[k] : r.bbox.min[k];
      const rivals = r.faces.filter((o) => o !== f && o.type === "PLANE" && Math.abs(o.center[k] - extreme) < 1e-4);
      if (Math.abs(f.center[k] - extreme) < 1e-4 && rivals.every((o) => o.area <= f.area)) return { ...f.ref, name };
    }
  return f.ref;
}

export function edgeIndices(r: EvalResult, ref: EdgeRef): number[] {
  const out: number[] = [];
  r.edges.forEach((e, i) => {
    if (
      ref.mode === "all" ||
      (ref.mode === "vertical" && e.sig.type === "LINE" && Math.abs(e.sig.dir[2]) > 0.999) ||
      (ref.mode === "top" && Math.abs(e.mid[2] - r.bbox.max[2]) < 1e-4) ||
      (ref.mode === "bottom" && Math.abs(e.mid[2] - r.bbox.min[2]) < 1e-4)
    )
      out.push(i);
    else if (ref.mode === "list" && ref.edges.some((s) => s.type === e.sig.type && s.rel.every((v, k) => Math.abs(v - e.sig.rel[k]) < 1e-4))) out.push(i);
  });
  return out;
}
