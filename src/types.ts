/** Core data model. All lengths are millimetres, Z is up, angles are degrees. */
export type Vec3 = [number, number, number];

export type PrimitiveType = "box" | "plate" | "cylinder" | "tube" | "sphere" | "cone" | "torus" | "mesh";

export type FaceName = "top" | "bottom" | "front" | "back" | "left" | "right";

/** Semantic face reference: never relies on triangle indices. */
export interface FaceRef {
  name?: FaceName;
  normal: Vec3;
  /** face centre relative to the shape bounding box, 0..1 per axis */
  rel: Vec3;
  geom: string;
}

export interface EdgeSig {
  type: string;
  rel: Vec3;
  dir: Vec3;
}

export type EdgeRef =
  | { mode: "all" }
  | { mode: "vertical" }
  | { mode: "top" }
  | { mode: "bottom" }
  | { mode: "face"; face: FaceRef }
  | { mode: "list"; edges: EdgeSig[] };

export type SketchProfile =
  | { kind: "rect"; w: number; h: number; u: number; v: number }
  | { kind: "circle"; d: number; u: number; v: number }
  | { kind: "polygon"; points: [number, number][] };

export type BooleanOp = "union" | "subtract" | "intersect";

export type Feature =
  | { id: string; type: "fillet"; radius: number; edges: EdgeRef }
  | { id: string; type: "chamfer"; radius: number; edges: EdgeRef }
  | { id: string; type: "extrude"; face: FaceRef; distance: number }
  | { id: string; type: "hole"; face: FaceRef; diameter: number; depth: number | null; u: number; v: number }
  | { id: string; type: "shell"; thickness: number; face: FaceRef }
  | { id: string; type: "sketch"; face: FaceRef; profile: SketchProfile; depth: number }
  /** `at` is the host transform when the boolean was created, so later moves carry the result */
  | { id: string; type: "boolean"; op: BooleanOp; tool: Body; at?: { position: Vec3; rotation: Vec3 } }
  | { id: string; type: "mirror"; axis: "x" | "y" | "z" };

export type MaterialName = "ceramic" | "titanium" | "cyan" | "graphite" | "amber";

export interface Body {
  id: string;
  name: string;
  type: PrimitiveType;
  params: Record<string, number>;
  position: Vec3;
  /** extrinsic X, then Y, then Z rotation about the body pivot */
  rotation: Vec3;
  material: MaterialName;
  features: Feature[];
  /** only for imported meshes: triangle soup, 9 numbers per triangle */
  mesh?: number[];
}

export interface PrintProfile {
  name: string;
  bed: Vec3;
  nozzle: number;
  layerHeight: number;
  filament: number;
  walls: number;
  topBottomLayers: number;
  infill: number;
  infillPattern: "lines" | "grid";
  printSpeed: number;
  travelSpeed: number;
}

export interface Macro {
  name: string;
  commands: string[];
}

export interface Project {
  schema: 2;
  id: string;
  name: string;
  created: number;
  updated: number;
  bodies: Body[];
  print: PrintProfile;
  density: number;
  displayUnit: "mm" | "cm" | "in";
  macros: Macro[];
  thumbnail?: string;
}

export interface FaceInfo {
  start: number;
  count: number;
  type: string;
  center: Vec3;
  normal: Vec3;
  area: number;
  ref: FaceRef;
  /** 2D extent in the face frame for planar faces */
  uv?: { u: Vec3; v: Vec3; min: [number, number]; max: [number, number]; origin: Vec3 };
}

export interface EdgeInfo {
  start: number;
  count: number;
  type: string;
  length: number;
  mid: Vec3;
  radius?: number;
  sig: EdgeSig;
}

export interface EvalResult {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  edgePositions: Float32Array;
  faces: FaceInfo[];
  edges: EdgeInfo[];
  volume: number;
  area: number;
  bbox: { min: Vec3; max: Vec3 };
  valid: boolean;
  solids: number;
  errors: { featureId: string; message: string }[];
  /** true when measurements come from triangles rather than the CAD kernel */
  meshBased: boolean;
}

export const DEFAULT_PRINT: PrintProfile = {
  name: "Generic FDM",
  bed: [220, 220, 250],
  nozzle: 0.4,
  layerHeight: 0.2,
  filament: 1.75,
  walls: 2,
  topBottomLayers: 4,
  infill: 20,
  infillPattern: "lines",
  printSpeed: 50,
  travelSpeed: 150,
};

let counter = 0;
export const uid = (p = "id") => `${p}_${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function newProject(name = "Untitled study"): Project {
  return {
    schema: 2,
    id: uid("prj"),
    name,
    created: Date.now(),
    updated: Date.now(),
    bodies: [],
    print: { ...DEFAULT_PRINT, bed: [...DEFAULT_PRINT.bed] },
    density: 1.24,
    displayUnit: "mm",
    macros: [],
  };
}

export const PRIMITIVE_DEFAULTS: Record<Exclude<PrimitiveType, "mesh">, Record<string, number>> = {
  box: { width: 40, depth: 40, height: 40 },
  plate: { width: 80, depth: 50, height: 4 },
  cylinder: { diameter: 30, height: 40 },
  tube: { diameter: 40, inner: 20, height: 30 },
  sphere: { diameter: 40 },
  cone: { diameter: 36, top: 0, height: 40 },
  torus: { diameter: 50, section: 10 },
};
