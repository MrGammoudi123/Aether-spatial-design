import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import initOC from "replicad-opencascadejs";
import { evaluate, setKernel, interference } from "../src/geometry/kernel";
import { weld, topology, toBinarySTL, toAsciiSTL, parseSTL, analyzePrint } from "../src/geometry/mesh";
import { sliceAll } from "../src/printing/slicer";
import { transformPositions, boundsOf } from "../src/geometry/math";
import { DEFAULT_PRINT, PRIMITIVE_DEFAULTS, type Body, type Feature, type PrimitiveType, type FaceRef } from "../src/types";

beforeAll(async () => {
  const oc = await (initOC as any)({ wasmBinary: fs.readFileSync("node_modules/replicad-opencascadejs/dist/replicad_single.wasm"), print: () => {}, printErr: () => {} });
  setKernel(oc);
}, 60000);

let n = 0;
const body = (type: PrimitiveType, params: Record<string, number> = {}, features: Feature[] = [], extra: Partial<Body> = {}): Body => ({
  id: "b" + n++, name: type, type, params: { ...(PRIMITIVE_DEFAULTS as any)[type], ...params }, position: [0, 0, 0], rotation: [0, 0, 0], material: "ceramic", features, ...extra,
});
const face = (name: FaceRef["name"]): FaceRef => ({ name, normal: [0, 0, 1], rel: [0.5, 0.5, 1], geom: "PLANE" });
const box = (w: number, d: number, h: number, f: Feature[] = []) => body("box", { width: w, depth: d, height: h }, f);
const mesh = (b: Body) => {
  const r = evaluate(b, 0.02);
  return { r, m: weld(transformPositions(b, r.positions), r.indices) };
};
const closed = (b: Body) => {
  const t = topology(mesh(b).m);
  expect([t.boundaryEdges, t.nonManifoldEdges, t.inconsistentEdges]).toEqual([0, 0, 0]);
  expect(t.volume).toBeGreaterThan(0);
};
const size = (r: ReturnType<typeof evaluate>) => r.bbox.max.map((v, i) => v - r.bbox.min[i]);
const hole = (d: number): Feature => ({ id: "h", type: "hole", face: face("top"), diameter: d, depth: null, u: 0, v: 0 });
const profile = { ...DEFAULT_PRINT };

describe("geometry acceptance", () => {
  it("G01 cube", () => {
    const r = evaluate(box(20, 20, 20));
    size(r).forEach((s) => expect(s).toBeCloseTo(20, 5));
    expect(r.volume).toBeCloseTo(8000, 5);
    expect(r.area).toBeCloseTo(2400, 5);
    expect(r.faces).toHaveLength(6);
    expect(r.edges).toHaveLength(12);
    closed(box(20, 20, 20));
  });
  it("G02 box", () => expect(evaluate(box(80, 50, 20)).volume).toBeCloseTo(80000, 4));
  it("G03 cylinder: exact and tessellated", () => {
    const b = body("cylinder", { diameter: 20, height: 30 });
    expect(evaluate(b).volume).toBeCloseTo(3000 * Math.PI, 3);
    const v = topology(mesh(b).m).volume;
    expect(Math.abs(v - 3000 * Math.PI) / (3000 * Math.PI)).toBeLessThan(0.005);
    closed(b);
  });
  it("G04 face extrusion", () => {
    const r = evaluate(box(20, 20, 20, [{ id: "e", type: "extrude", face: face("top"), distance: 10 }]));
    expect(r.errors).toEqual([]);
    expect(size(r)).toEqual([expect.closeTo(20, 5), expect.closeTo(20, 5), expect.closeTo(30, 5)]);
    expect(r.bbox.min[2]).toBeCloseTo(0, 5);
    expect(r.volume).toBeCloseTo(12000, 4);
    expect(r.faces).toHaveLength(6);
    const inward = evaluate(box(20, 20, 20, [{ id: "e", type: "extrude", face: face("top"), distance: -5 }]));
    expect(inward.volume).toBeCloseTo(6000, 4);
  });
  it("G05 through hole", () => {
    const b = box(60, 40, 10, [hole(10)]);
    const r = evaluate(b);
    expect(r.errors).toEqual([]);
    expect(r.volume).toBeCloseTo(24000 - 250 * Math.PI, 3);
    closed(b);
    expect(r.edges.some((e) => e.radius && Math.abs(e.radius - 5) < 1e-3)).toBe(true);
  });
  it("G06 real fillet", () => {
    const b = box(40, 40, 40, [{ id: "f", type: "fillet", radius: 3, edges: { mode: "all" } }]);
    const r = evaluate(b);
    expect(r.errors).toEqual([]);
    expect(r.valid).toBe(true);
    expect(r.volume).toBeLessThan(64000);
    expect(r.volume).toBeGreaterThan(62500);
    expect(r.faces.length).toBe(26);
    closed(b);
    const stl = parseSTL(toBinarySTL([mesh(b).m]));
    expect(stl.length / 9).toBeGreaterThan(100); // rounding is exported
  });
  it("G06b chamfer", () => {
    const r = evaluate(box(40, 40, 40, [{ id: "f", type: "chamfer", radius: 3, edges: { mode: "vertical" } }]));
    expect(r.volume).toBeCloseTo(64000 - 4 * 4.5 * 40, 3);
  });
  it("G07 impossible fillet keeps previous geometry", () => {
    const r = evaluate(box(40, 40, 40, [{ id: "f", type: "fillet", radius: 30, edges: { mode: "all" } }]));
    expect(r.errors[0].message).toMatch(/too large/);
    expect(r.volume).toBeCloseTo(64000, 4);
  });
  it("G08 hollow container", () => {
    const b = box(60, 40, 30, [{ id: "s", type: "shell", thickness: 2, face: face("top") }]);
    const r = evaluate(b);
    expect(r.errors).toEqual([]);
    expect(r.volume).toBeCloseTo(15552, 3);
    closed(b);
    const s = sliceAll([mesh(b).m], profile);
    expect(s.layers[75].area).toBeCloseTo(60 * 40 - 56 * 36, 2); // cavity visible in section
    expect(s.layers[0].area).toBeCloseTo(2400, 2);
    const bad = evaluate(box(60, 40, 30, [{ id: "s", type: "shell", thickness: 25, face: face("top") }]));
    expect(bad.errors).toHaveLength(1);
  });
  it("G09 booleans", () => {
    const tool = box(20, 20, 20, []);
    const op = (o: "union" | "subtract" | "intersect", x: number) =>
      evaluate(box(20, 20, 20, [{ id: "o", type: "boolean", op: o, tool: { ...tool, position: [x, 0, 0] } }]));
    expect(op("union", 10).volume).toBeCloseTo(12000, 3);
    expect(op("subtract", 10).volume).toBeCloseTo(4000, 3);
    expect(op("intersect", 10).volume).toBeCloseTo(4000, 3);
    expect(op("union", 50).volume).toBeCloseTo(16000, 3);
    expect(op("union", 50).solids).toBe(2);
    expect(op("union", 20).volume).toBeCloseTo(16000, 3);
    expect(op("intersect", 20).errors).toHaveLength(1);
    expect(op("subtract", 50).errors).toHaveLength(1);
    expect(interference([box(20, 20, 20), box(20, 20, 20, [])])[0].volume).toBeCloseTo(8000, 3);
  });
  it("G10 parametric regeneration", () => {
    const feats: Feature[] = [hole(8), { id: "f", type: "fillet", radius: 3, edges: { mode: "vertical" } }];
    const a = evaluate(box(40, 30, 10, feats));
    const b = evaluate(box(70, 30, 10, feats));
    expect([a.errors, b.errors]).toEqual([[], []]);
    expect(b.volume - a.volume).toBeCloseTo(30 * 30 * 10, 2);
    // signature reference to one specific edge survives a width change
    const base = evaluate(box(40, 30, 10));
    const sig = base.edges.find((e) => e.mid[0] > 19 && e.mid[1] > 14)!.sig;
    const c = evaluate(box(70, 30, 10, [{ id: "f", type: "fillet", radius: 2, edges: { mode: "list", edges: [sig] } }]));
    expect(c.errors).toEqual([]);
    expect(c.faces).toHaveLength(7);
    const broken = evaluate(box(70, 30, 10, [{ id: "x", type: "extrude", distance: 3, face: { normal: [1, 0, 0], rel: [0.5, 0.5, 0.5], geom: "CYLINDRE" } }]));
    expect(broken.errors[0].message).toMatch(/reselect/);
  });
  it("G12 transformed export", () => {
    const b = body("box", { width: 30, depth: 10, height: 5 }, [], { position: [12, -7, 3], rotation: [0, 0, 90] });
    const { m } = mesh(b);
    for (const buf of [toBinarySTL([m]), new TextEncoder().encode(toAsciiSTL([m])).buffer as ArrayBuffer]) {
      const bb = boundsOf(parseSTL(buf));
      [[7, -22, 3], [17, 8, 8]].forEach((v, i) => v.forEach((x, k) => expect((i ? bb.max : bb.min)[k]).toBeCloseTo(x, 4)));
    }
    // mesh transform matches the kernel transform used by booleans / STEP
    const rot = body("box", { width: 30, depth: 10, height: 5 }, [], { position: [4, 5, 6], rotation: [30, 20, 50] });
    const host = body("box", { width: 200, depth: 200, height: 1 }, [{ id: "u", type: "boolean", op: "union", tool: rot }], {});
    const u = evaluate(host);
    const bb = boundsOf(transformPositions(rot, evaluate({ ...rot }).positions));
    expect(u.bbox.max[2]).toBeCloseTo(bb.max[2], 3);
  });
  it("mirror, torus, cone, sphere, tube are closed solids", () => {
    for (const t of ["torus", "cone", "sphere", "tube", "plate"] as PrimitiveType[]) closed(body(t));
    closed(body("cone", { top: 10 }));
    const m = evaluate(box(20, 20, 20, [{ id: "p", type: "sketch", face: face("top"), depth: 5, profile: { kind: "polygon", points: [[0, 0], [8, 0], [0, 8]] } }, { id: "m", type: "mirror", axis: "x" }]));
    expect(m.errors).toEqual([]);
    expect(m.volume).toBeCloseTo(8000 + 160, 3);
    const pocket = evaluate(box(20, 20, 20, [{ id: "p", type: "sketch", face: face("top"), depth: -5, profile: { kind: "rect", w: 4, h: 4, u: 0, v: 0 } }]));
    expect(pocket.volume).toBeCloseTo(8000 - 80, 3);
  });
  it("printability flags problems", () => {
    const good = mesh(box(20, 20, 20)).r;
    const a = analyzePrint([{ name: "a", positions: good.positions, indices: good.indices }], [220, 220, 250], 0.4);
    expect(a.checks.filter((c) => c.status === "failed")).toEqual([]);
    const openMesh = analyzePrint([{ name: "o", positions: good.positions, indices: good.indices.slice(3) }], [10, 10, 10], 0.4);
    expect(openMesh.checks.find((c) => c.id === "open")!.status).toBe("failed");
    expect(openMesh.checks.find((c) => c.id === "fit")!.status).toBe("failed");
  });
});

describe("slicing acceptance", () => {
  it("S01 cube layers", () => {
    const s = sliceAll([mesh(box(20, 20, 20)).m], profile);
    expect(s.layers).toHaveLength(100);
    for (const l of s.layers) {
      expect(l.area).toBeCloseTo(400, 3);
      expect([l.islands, l.holes]).toEqual([1, 0]);
    }
    expect(s.openContours).toBe(0);
  });
  it("S02 tube", () => {
    const s = sliceAll([mesh(body("tube", { diameter: 40, inner: 20, height: 30 })).m], profile);
    const l = s.layers[60];
    expect([l.islands, l.holes]).toEqual([1, 1]);
    expect(Math.abs(l.area - 300 * Math.PI) / (300 * Math.PI)).toBeLessThan(0.005);
  });
  it("S03 + S06 plate hole preserved and infill clipped", { timeout: 60000 }, () => {
    const s = sliceAll([mesh(box(60, 40, 10, [hole(10)])).m], profile);
    expect(s.layers).toHaveLength(50);
    for (const l of s.layers) {
      expect(l.holes).toBe(1);
      for (const path of [...l.outer, ...l.inner, ...l.solid, ...l.infill])
        for (let i = 2; i < path.length; i += 2)
          for (let k = 0; k <= 10; k++) {
            const x = path[i - 2] + ((path[i] - path[i - 2]) * k) / 10;
            const y = path[i - 1] + ((path[i + 1] - path[i - 1]) * k) / 10;
            expect(Math.hypot(x, y)).toBeGreaterThan(4.99);
            expect(Math.abs(x)).toBeLessThanOrEqual(30);
            expect(Math.abs(y)).toBeLessThanOrEqual(20);
          }
    }
    expect(s.layers[25].infill.length).toBeGreaterThan(0);
    expect(s.layers[0].infill.length).toBe(0); // solid bottom
  });
  it("S04 two bodies", () => {
    const b = box(10, 10, 10);
    const s = sliceAll([mesh({ ...b, position: [-20, 0, 0] }).m, mesh({ ...b, position: [20, 0, 0] }).m], profile);
    expect(s.layers[10].islands).toBe(2);
  });
  it("S05 partial final layer", () => {
    const s = sliceAll([mesh(box(10, 10, 10.1)).m], profile);
    expect(s.layers).toHaveLength(51);
    const last = s.layers[50];
    expect(last.z1 - last.z0).toBeCloseTo(0.1, 6);
    expect(last.area).toBeCloseTo(100, 3);
  });
  it("S01b vertices exactly on the slicing plane", () => {
    const s = sliceAll([mesh(box(10, 10, 10, [{ id: "s", type: "sketch", face: face("top"), depth: 0.3, profile: { kind: "rect", w: 4, h: 4, u: 0, v: 0 } }])).m], profile);
    expect(s.openContours).toBe(0);
  });
});
