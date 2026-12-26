// Builds every template from application geometry and writes sample projects + STL files.
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import initOC from "replicad-opencascadejs";
import { evaluate, setKernel, interference } from "../src/geometry/kernel";
import { weld, topology, toBinarySTL } from "../src/geometry/mesh";
import { transformPositions, boundsOf } from "../src/geometry/math";
import { TEMPLATES, buildTemplate } from "../src/projects/templates";
import { validateProject } from "../src/storage/db";
import { newProject } from "../src/types";

beforeAll(async () => {
  setKernel(await (initOC as any)({ wasmBinary: fs.readFileSync("node_modules/replicad-opencascadejs/dist/replicad_single.wasm"), print: () => {}, printErr: () => {} }));
}, 60000);

describe("templates and samples", () => {
  const manifest: Record<string, unknown> = {};
  it.each(TEMPLATES.map((t) => t.id))("%s builds cleanly and is watertight", { timeout: 30000 }, (id) => {
    fs.mkdirSync("samples", { recursive: true });
    const bodies = buildTemplate(id);
    let volume = 0;
    const meshes = bodies.map((b) => {
      const r = evaluate(b, 0.02);
      expect(r.errors).toEqual([]);
      expect(r.valid).toBe(true);
      volume += r.volume;
      const m = weld(transformPositions(b, r.positions), r.indices);
      const t = topology(m);
      expect([t.boundaryEdges, t.nonManifoldEdges, t.inconsistentEdges]).toEqual([0, 0, 0]);
      return m;
    });
    const all = meshes.flatMap((m) => Array.from(m.v));
    const bb = boundsOf(all);
    expect(bb.min[2]).toBeGreaterThan(-0.01);
    if (bodies.length > 1) expect(interference(bodies)).toEqual([]);
    else expect(evaluate(bodies[0]).solids).toBe(1);
    const project = { ...newProject(TEMPLATES.find((t) => t.id === id)!.title), bodies };
    expect(validateProject(JSON.stringify(project)).bodies).toHaveLength(bodies.length);
    fs.writeFileSync(`samples/${id}.aether.json`, JSON.stringify(project, null, 1));
    fs.writeFileSync(`samples/${id}.stl`, Buffer.from(toBinarySTL(meshes)));
    manifest[id] = { bodies: bodies.length, cadVolume: +volume.toFixed(3), size: bb.max.map((v, i) => +(v - bb.min[i]).toFixed(3)) };
    fs.writeFileSync("samples/manifest.json", JSON.stringify(manifest, null, 1));
  });
  it("rejects malformed projects", () => {
    expect(() => validateProject("{")).toThrow(/JSON/);
    expect(() => validateProject('{"schema":1,"bodies":[]}')).toThrow(/schema/);
    expect(() => validateProject('{"schema":2,"bodies":[{"type":"box","params":{"width":"x"},"position":[0,0,0],"rotation":[0,0,0],"features":[]}]}')).toThrow(/dimensions/);
    expect(() => validateProject('{"schema":2,"bodies":[{"type":"evil"}]}')).toThrow(/shape/);
  });
});
