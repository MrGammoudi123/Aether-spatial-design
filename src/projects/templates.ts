/** Procedural engineering templates built only from editable primitives and features. */
import { PRIMITIVE_DEFAULTS, uid, type Body, type EdgeRef, type FaceName, type FaceRef, type Feature, type MaterialName, type PrimitiveType, type Vec3 } from "../types";

export const named = (name: FaceName): FaceRef => ({ name, normal: [0, 0, 1], rel: [0.5, 0.5, 1], geom: "PLANE" });

export function makeBody(type: PrimitiveType, params: Record<string, number> = {}, features: Feature[] = [], extra: Partial<Body> = {}): Body {
  const names: Record<string, string> = { box: "Box", plate: "Plate", cylinder: "Cylinder", tube: "Tube", sphere: "Sphere", cone: "Cone", torus: "Torus", mesh: "Mesh" };
  return {
    id: uid("body"),
    name: names[type],
    type,
    params: { ...(type === "mesh" ? {} : PRIMITIVE_DEFAULTS[type]), ...params },
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    material: "ceramic",
    features,
    ...extra,
  };
}

const hole = (diameter: number, u: number, v: number, face: FaceName = "top"): Feature => ({ id: uid("f"), type: "hole", face: named(face), diameter, depth: null, u, v });
const fillet = (radius: number, edges: EdgeRef = { mode: "vertical" }): Feature => ({ id: uid("f"), type: "fillet", radius, edges });
const union = (tool: Body): Feature => ({ id: uid("f"), type: "boolean", op: "union", tool });
const box = (w: number, d: number, h: number, position: Vec3, features: Feature[] = []) => makeBody("box", { width: w, depth: d, height: h }, features, { position });

export interface Template {
  id: string;
  title: string;
  blurb: string;
  fields: [key: string, label: string, value: number][];
  build(p: Record<string, number>): Body[];
}

const body = (name: string, b: Body, material: MaterialName = "ceramic"): Body => ({ ...b, name, material });

export const TEMPLATES: Template[] = [
  {
    id: "plate",
    title: "Mounting plate",
    blurb: "Rounded plate with four parametric mounting holes",
    fields: [["width", "Width", 80], ["depth", "Depth", 50], ["thickness", "Thickness", 5], ["hole", "Hole Ø", 5], ["inset", "Hole inset", 8], ["radius", "Corner radius", 6]],
    build: (p) => {
      const x = p.width / 2 - p.inset, y = p.depth / 2 - p.inset;
      return [body("Mounting plate", makeBody("plate", { width: p.width, depth: p.depth, height: p.thickness }, [fillet(p.radius), hole(p.hole, x, y), hole(p.hole, -x, y), hole(p.hole, x, -y), hole(p.hole, -x, -y)]), "titanium")];
    },
  },
  {
    id: "container",
    title: "Hollow container",
    blurb: "Open-top container with rounded corners and exact walls",
    fields: [["width", "Width", 60], ["depth", "Depth", 40], ["height", "Height", 30], ["wall", "Wall", 2], ["radius", "Corner radius", 6]],
    build: (p) => [body("Container", makeBody("box", { width: p.width, depth: p.depth, height: p.height }, [fillet(p.radius), { id: uid("f"), type: "shell", thickness: p.wall, face: named("top") }]))],
  },
  {
    id: "washer",
    title: "Washer",
    blurb: "Parametric washer (tube primitive)",
    fields: [["outer", "Outer Ø", 24], ["inner", "Inner Ø", 10.5], ["thickness", "Thickness", 2.5]],
    build: (p) => [body("Washer", makeBody("tube", { diameter: p.outer, inner: p.inner, height: p.thickness }), "titanium")],
  },
  {
    id: "bracket",
    title: "Mechanical bracket",
    blurb: "L-bracket with mounting holes and a stiffening rib",
    fields: [["width", "Width", 30], ["leg", "Leg length", 45], ["thickness", "Thickness", 5], ["hole", "Hole Ø", 6]],
    build: (p) => {
      const t = p.thickness, L = p.leg, W = p.width;
      const upright = box(W, t, L, [0, L / 2 - t / 2, 0], [hole(p.hole, 0, L / 4, "front")]);
      const rib = box(t, L * 0.45, t, [0, L / 2 - t - (L * 0.45) / 2 + 0.01, t - 0.01]);
      rib.params.height = L * 0.35;
      // chamfer the free top edge so the rib becomes a triangular gusset
      const cut = Math.min(L * 0.35, L * 0.45) - 1.5;
      rib.features = [{ id: uid("f"), type: "chamfer", radius: cut, edges: { mode: "list", edges: [{ type: "LINE", rel: [0.5, 0, 1], dir: [1, 0, 0] }] } }];
      return [body("Bracket", box(W, L, t, [0, 0, 0], [union(upright), hole(p.hole, W / 4, -L / 4), hole(p.hole, -W / 4, -L / 4), union(rib)]), "graphite")];
    },
  },
  {
    id: "stand",
    title: "Phone stand",
    blurb: "Angled back rest, front lip and base",
    fields: [["width", "Width", 70], ["depth", "Depth", 80], ["back", "Back height", 75], ["angle", "Lean angle°", 18], ["slot", "Phone slot", 13]],
    build: (p) => {
      const front = -p.depth / 2 + 8;
      const lip = box(p.width, 5, 14, [0, front, 0]);
      const rest = box(p.width, 6, p.back, [0, front + 2.5 + p.slot + 3, 0]);
      // lean backwards while keeping the lower edge buried in the base
      const a = (p.angle * Math.PI) / 180;
      rest.rotation = [-p.angle, 0, 0];
      rest.position = [0, rest.position[1] + (p.back / 2) * Math.sin(a), (p.back / 2) * (Math.cos(a) - 1) + 2];
      return [body("Phone stand", box(p.width, p.depth, 6, [0, 0, 0], [union(lip), union(rest)]), "cyan")];
    },
  },
  {
    id: "enclosure",
    title: "Electronics enclosure",
    blurb: "Shelled base with a separate lid",
    fields: [["width", "Width", 70], ["depth", "Depth", 45], ["height", "Height", 25], ["wall", "Wall", 2]],
    build: (p) => [
      body("Enclosure base", makeBody("box", { width: p.width, depth: p.depth, height: p.height }, [fillet(4), { id: uid("f"), type: "shell", thickness: p.wall, face: named("top") }], { position: [-(p.width / 2 + 5), 0, 0] }), "graphite"),
      body(
        "Lid",
        makeBody("plate", { width: p.width, depth: p.depth, height: p.wall }, [fillet(4), { id: uid("f"), type: "sketch", face: named("top"), depth: 3, profile: { kind: "rect", w: p.width - 2 * p.wall - 0.4, h: p.depth - 2 * p.wall - 0.4, u: 0, v: 0 } }], { position: [p.width / 2 + 5, 0, 0] }),
        "ceramic",
      ),
    ],
  },
  {
    id: "organizer",
    title: "Cable organizer",
    blurb: "Weighted bar with cable slots",
    fields: [["slots", "Slots", 4], ["cable", "Cable Ø", 5], ["depth", "Depth", 20]],
    build: (p) => {
      const n = Math.max(1, Math.min(10, Math.round(p.slots)));
      const pitch = p.cable + 9, W = n * pitch + 8;
      const cuts: Feature[] = [];
      for (let i = 0; i < n; i++) cuts.push({ id: uid("f"), type: "sketch", face: named("top"), depth: -(p.cable + 3), profile: { kind: "rect", w: p.cable, h: p.depth + 2, u: (i - (n - 1) / 2) * pitch, v: 0 } });
      return [body("Cable organizer", box(W, p.depth, p.cable + 8, [0, 0, 0], cuts), "cyan")];
    },
  },
  {
    id: "keychain",
    title: "Custom keychain",
    blurb: "Tag with ring hole and a raised polygon emblem",
    fields: [["length", "Length", 50], ["width", "Width", 22], ["thickness", "Thickness", 3], ["sides", "Emblem sides", 6]],
    build: (p) => {
      const n = Math.max(3, Math.min(12, Math.round(p.sides)));
      const r = p.width * 0.28;
      const points: [number, number][] = Array.from({ length: n }, (_, i) => [p.length * 0.12 + r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
      return [body("Keychain", makeBody("plate", { width: p.length, depth: p.width, height: p.thickness }, [fillet(Math.min(8, p.width / 2 - 0.5)), { id: uid("f"), type: "sketch", face: named("top"), depth: 1.2, profile: { kind: "polygon", points } }, hole(5, -p.length / 2 + 7, 0)]), "amber")];
    },
  },
];

export const buildTemplate = (id: string, values: Record<string, number> = {}) => {
  const t = TEMPLATES.find((x) => x.id === id)!;
  return t.build({ ...Object.fromEntries(t.fields.map(([k, , v]) => [k, v])), ...values });
};
