/** IndexedDB project storage plus strict validation of imported project JSON. */
import { DEFAULT_PRINT, PRIMITIVE_DEFAULTS, type Body, type Feature, type Project } from "../types";

const DB = "aether-studio";
const STORE = "projects";
const memory = new Map<string, Project>();

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => (db.close(), resolve(req.result));
    tx.onerror = tx.onabort = () => (db.close(), reject(tx.error));
  });
}

/** Returns false when persistent storage is unavailable (e.g. sandboxed frame). */
export async function saveProject(p: Project): Promise<boolean> {
  memory.set(p.id, p);
  try {
    await run("readwrite", (s) => s.put(p));
    return true;
  } catch {
    return false;
  }
}
export async function listProjects(): Promise<Project[]> {
  let all: Project[];
  try {
    all = await run<Project[]>("readonly", (s) => s.getAll());
  } catch {
    all = [...memory.values()];
  }
  return all.sort((a, b) => b.updated - a.updated);
}
export async function deleteProject(id: string) {
  memory.delete(id);
  try {
    await run("readwrite", (s) => s.delete(id));
  } catch {
    /* memory only */
  }
}

export const MAX_PROJECT_BYTES = 8 * 1024 * 1024;
const FEATURES = ["fillet", "chamfer", "extrude", "hole", "shell", "sketch", "boolean", "mirror"];

const finite = (v: unknown, limit = 1e5) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= limit;
const vec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => finite(x));
const str = (v: unknown, max = 80) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").slice(0, max);

function checkBody(b: any, depth = 0): Body {
  const fail = (m: string): never => {
    throw new Error(`Invalid project: ${m}`);
  };
  if (depth > 6 || !b || typeof b !== "object") fail("bad body");
  if (b.type !== "mesh" && !(b.type in PRIMITIVE_DEFAULTS)) fail("unknown shape type");
  if (!vec(b.position) || !vec(b.rotation)) fail("bad transform");
  if (!b.params || Object.values(b.params).some((v) => !finite(v))) fail("bad dimensions");
  if (!Array.isArray(b.features) || b.features.length > 100) fail("bad feature list");
  if (b.mesh && (!Array.isArray(b.mesh) || b.mesh.length > 150000 * 9 || b.mesh.length % 9 || !b.mesh.every((v: unknown) => finite(v)))) fail("bad mesh data");
  const features: Feature[] = b.features.map((f: any) => {
    if (!FEATURES.includes(f?.type)) fail("unknown feature");
    if (f.type === "boolean") return { ...f, id: str(f.id), tool: checkBody(f.tool, depth + 1) };
    return { ...f, id: str(f.id) };
  });
  return { id: str(b.id), name: str(b.name), type: b.type, params: { ...b.params }, position: b.position, rotation: b.rotation, material: str(b.material) as Body["material"], features, ...(b.mesh ? { mesh: b.mesh } : {}) };
}

export function validateProject(text: string): Project {
  if (text.length > MAX_PROJECT_BYTES) throw new Error("Project file is larger than 8 MB");
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Project file is not valid JSON");
  }
  if (raw?.schema !== 2 || !Array.isArray(raw.bodies)) throw new Error("Not an AETHER project (schema 2)");
  if (raw.bodies.length > 100) throw new Error("Too many bodies (limit 100)");
  const print = { ...DEFAULT_PRINT, ...raw.print };
  if (!vec(print.bed) || ["nozzle", "layerHeight", "filament", "printSpeed", "travelSpeed"].some((k) => !finite((print as any)[k]) || (print as any)[k] <= 0))
    throw new Error("Invalid print profile");
  return {
    schema: 2,
    id: str(raw.id) || "imported",
    name: str(raw.name) || "Imported",
    created: finite(raw.created, 1e15) ? raw.created : Date.now(),
    updated: Date.now(),
    bodies: raw.bodies.map((b: any) => checkBody(b)),
    print,
    density: finite(raw.density) ? raw.density : 1.24,
    displayUnit: ["mm", "cm", "in"].includes(raw.displayUnit) ? raw.displayUnit : "mm",
    macros: Array.isArray(raw.macros) ? raw.macros.slice(0, 30).map((m: any) => ({ name: str(m?.name), commands: (m?.commands ?? []).slice(0, 60).map((c: unknown) => str(c, 200)) })) : [],
  };
}

export const safeFilename = (s: string) => s.replace(/[^\w\- .]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "aether-model";

export function download(data: BlobPart, name: string, type = "application/octet-stream") {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
