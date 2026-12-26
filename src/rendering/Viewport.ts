/** Three.js presentation layer. Reads the store; never holds authoritative geometry. Z is up. */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { get, set, patch, useStore, type State, type Result } from "../state/store";
import { boundsOf, pivotOf, round, transformPositions } from "../geometry/math";
import { weld } from "../geometry/mesh";
import { sliceMesh, layerPaths } from "../printing/slicer";
import type { Body, MaterialName, Vec3 } from "../types";

const MATERIALS: Record<MaterialName, { color: number; metalness: number; roughness: number }> = {
  ceramic: { color: 0xc8dbe6, metalness: 0.05, roughness: 0.38 },
  titanium: { color: 0x9ca7b4, metalness: 0.85, roughness: 0.42 },
  cyan: { color: 0x2bb7cc, metalness: 0.2, roughness: 0.42 },
  graphite: { color: 0x566272, metalness: 0.5, roughness: 0.5 },
  amber: { color: 0xe0a458, metalness: 0.15, roughness: 0.45 },
};

export interface Pick {
  body: string;
  face: number;
  edge: number | null;
  point: THREE.Vector3;
}

interface Node {
  group: THREE.Group;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  edges: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  result: Result;
}

export interface Stats {
  fps: number;
  frame: number;
  triangles: number;
  calls: number;
}

const v3 = (a: Vec3) => new THREE.Vector3(...a);

export class Viewport {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(36, 1, 0.5, 6000);
  controls: OrbitControls;
  gizmo: TransformControls;
  private anchor = new THREE.Object3D();
  private labels = new CSS2DRenderer();
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private bodies = new THREE.Group();
  private overlay = new THREE.Group();
  private measures = new THREE.Group();
  private sectionGroup = new THREE.Group();
  private bed = new THREE.Group();
  private layersGroup = new THREE.Group();
  private grid = new THREE.Group();
  private nodes = new Map<string, Node>();
  private hoverMesh: THREE.Mesh;
  private nozzle = new THREE.Group();
  private clip = new THREE.Plane();
  private stats: Stats = { fps: 0, frame: 0, triangles: 0, calls: 0 };
  private raf = 0;
  private last = performance.now();
  private unsub: () => void;
  private observer: ResizeObserver;
  private ratio = 1;
  private slowFrames = 0;
  private sim: { mesh: THREE.InstancedMesh; seg: Float32Array; ends: number[]; cum: Float64Array; pos: number } | null = null;
  private cube: HTMLElement | null = null;
  private keys: Record<string, string> = {};
  private container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.info.autoReset = false;
    this.renderer.domElement.setAttribute("aria-label", "3D modeling viewport");
    this.renderer.domElement.style.touchAction = "none";
    container.appendChild(this.renderer.domElement);
    this.labels.domElement.className = "labels-layer";
    container.appendChild(this.labels.domElement);

    this.camera.up.set(0, 0, 1);
    this.camera.position.set(150, -190, 140);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.target.set(0, 0, 10);
    this.controls.maxDistance = 2500;
    this.controls.minDistance = 8;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentRotation.set(Math.PI / 2, 0, 0);
    this.scene.environmentIntensity = 0.45;
    pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight(0xbfeaff, 0x0a1420, 0.7));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(90, -120, 220);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -180, right: 180, top: 180, bottom: -180, near: 1, far: 600 });
    key.shadow.radius = 5;
    const rim = new THREE.DirectionalLight(0x00e5ff, 1.1);
    rim.position.set(-160, 140, 60);
    this.scene.add(key, rim);

    this.buildGrid();
    this.scene.add(this.grid, this.bodies, this.overlay, this.measures, this.sectionGroup, this.bed, this.layersGroup, this.anchor);

    this.hoverMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.22, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, side: THREE.DoubleSide }));
    this.hoverMesh.visible = false;
    this.scene.add(this.hoverMesh);

    const head = new THREE.MeshStandardMaterial({ color: 0x8fa3b8, metalness: 0.8, roughness: 0.3 });
    const tip = new THREE.Mesh(new THREE.ConeGeometry(2.2, 4, 24), new THREE.MeshStandardMaterial({ color: 0xffb84d, emissive: 0xff8a00, emissiveIntensity: 0.8 }));
    tip.rotation.x = -Math.PI / 2;
    tip.position.z = 2;
    const block = new THREE.Mesh(new THREE.BoxGeometry(11, 9, 8), head);
    block.position.z = 8;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 14, 20), head);
    stem.rotation.x = Math.PI / 2;
    stem.position.z = 19;
    this.nozzle.add(tip, block, stem);
    this.nozzle.visible = false;
    this.scene.add(this.nozzle);

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.size = 0.8;
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener("dragging-changed", (e) => {
      this.controls.enabled = !e.value;
      if (e.value) return;
      const d = get().drag;
      if (d) void import("../core/session").then((m) => m.commitDrag());
    });
    this.gizmo.addEventListener("objectChange", () => {
      const id = get().selection[get().selection.length - 1];
      const b = get().project.bodies.find((x) => x.id === id);
      if (!b || !this.gizmo.dragging) return;
      const pv = pivotOf(b);
      const e = new THREE.Euler().setFromQuaternion(this.anchor.quaternion, "ZYX");
      const rot = [e.x, e.y, e.z].map((r) => round((r * 180) / Math.PI, 2)) as Vec3;
      const pos = [this.anchor.position.x - pv[0], this.anchor.position.y - pv[1], this.anchor.position.z - pv[2]].map((x) => round(x, 2)) as Vec3;
      const rotating = this.gizmo.mode === "rotate";
      set({ drag: { id: b.id, body: { ...b, position: rotating ? b.position : pos, rotation: rotating ? rot : b.rotation }, scale: 1, label: rotating ? `${rot.join("°, ")}°` : `${pos.join(", ")} mm`, guides: [] } });
    });

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.35, 0.75);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.resize();
    this.unsub = useStore.subscribe((s, p) => this.sync(s, p));
    this.sync(get(), null);
    this.loop();
  }

  attachViewCube(el: HTMLElement | null) {
    this.cube = el;
  }

  getStats() {
    return this.stats;
  }

  private buildGrid() {
    const make = (size: number, step: number, color: number, opacity: number) => {
      const g = new THREE.GridHelper(size, size / step, color, color);
      g.rotation.x = Math.PI / 2;
      const m = g.material as THREE.LineBasicMaterial;
      m.transparent = true;
      m.opacity = opacity;
      m.depthWrite = false;
      return g;
    };
    const minor = make(600, 10, 0x1b5f7a, 0.2);
    const major = make(600, 50, 0x2b9fc4, 0.32);
    major.position.z = 0.01;
    const axis = (to: Vec3, color: number) => new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), v3(to)]), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75 }));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.ShadowMaterial({ opacity: 0.35 }));
    floor.receiveShadow = true;
    floor.position.z = -0.05;
    this.grid.add(minor, major, floor, axis([60, 0, 0], 0xff5964), axis([0, 60, 0], 0x42ffd1), axis([0, 0, 60], 0x438cff));
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    this.applyRatio();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    // keep the model in frame on tall phone screens
    this.camera.fov = w < h ? 36 + Math.min(24, (h / w - 1) * 22) : 36;
    this.camera.updateProjectionMatrix();
    for (const g of [this.overlay, this.sectionGroup])
      g.traverse((o: any) => o.material?.resolution?.set(w, h));
  }

  private applyRatio() {
    const q = get().settings.quality;
    const device = window.devicePixelRatio || 1;
    this.ratio = q === "performance" ? 1 : q === "cinematic" ? Math.min(2, device) : q === "balanced" ? Math.min(1.5, device) : Math.min(1.75, device);
    this.renderer.setPixelRatio(this.ratio);
    this.composer.setPixelRatio(this.ratio);
    this.renderer.shadowMap.enabled = q !== "performance";
  }

  private dispose(o: THREE.Object3D) {
    o.traverse((c: any) => {
      c.geometry?.dispose();
      if (Array.isArray(c.material)) c.material.forEach((m: THREE.Material) => m.dispose());
      else c.material?.dispose();
      if (c instanceof CSS2DObject) c.element.remove();
      if (c instanceof THREE.InstancedMesh) c.dispose();
    });
  }
  private clear(g: THREE.Group) {
    for (const c of [...g.children]) {
      this.dispose(c);
      c.traverse((x) => x instanceof CSS2DObject && x.element.remove());
      g.remove(c);
    }
  }

  private makeNode(body: Body, result: Result): Node {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(result.positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(result.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(result.indices, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    mesh.castShadow = true;
    mesh.userData.id = body.id;
    let lines = result.edgePositions;
    if (!lines.length) {
      const e = new THREE.EdgesGeometry(geo, 25);
      lines = new Float32Array(e.getAttribute("position").array);
      e.dispose();
    }
    const eg = new THREE.BufferGeometry();
    eg.setAttribute("position", new THREE.BufferAttribute(lines, 3));
    const edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial());
    const group = new THREE.Group();
    group.add(mesh, edges);
    return { group, mesh, edges, result };
  }

  private applyTransform(obj: THREE.Object3D, b: Body, scale = 1) {
    const pv = v3(pivotOf(b));
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(b.rotation.map((d) => (d * Math.PI) / 180) as Vec3), "ZYX"));
    const pos = v3(b.position).add(pv).sub(pv.clone().multiplyScalar(scale).applyQuaternion(q));
    obj.position.copy(pos);
    obj.quaternion.copy(q);
    obj.scale.setScalar(scale);
    obj.updateMatrixWorld(true);
  }

  private sync(s: State, p: State | null) {
    const changed = <K extends keyof State>(...k: K[]) => !p || k.some((x) => s[x] !== p[x]);
    if (p && s.settings !== p.settings) this.resize();
    if (changed("view")) requestAnimationFrame(() => this.setView(s.view.name));
    const sceneChanged = changed("project", "results", "preview", "drag", "selection", "display", "section", "print", "settings", "points", "tool");
    const highlightChanged = sceneChanged || changed("face", "edges");
    if (sceneChanged) this.syncBodies(s);
    if (highlightChanged) this.syncHighlights(s);
    const key = (name: string, value: string, fn: () => void) => {
      if (this.keys[name] !== value) (this.keys[name] = value), fn();
    };
    const geometry = s.project.bodies.map((b) => `${b.id}:${s.results[b.id]?.key}:${b.position}:${b.rotation}`).join("|");
    const dragKey = s.drag ? JSON.stringify([s.drag.body.position, s.drag.body.rotation, s.drag.scale, s.drag.guides]) : "";
    key("measure", `${geometry}|${dragKey}|${s.selection}|${s.face?.index}|${s.edges?.indices}|${s.display.measurements}|${s.print.on}|${!!s.print.slice}|${s.preview?.result?.key}|${s.project.displayUnit}|${s.tool}|${s.points}`, () => this.syncMeasures(s));
    key("section", `${geometry}|${JSON.stringify(s.section)}|${s.print.on}`, () => this.syncSection(s));
    key("bed", `${s.print.on}|${s.project.print.bed}|${s.print.analysis?.sig.length}|${!!s.print.analysis}`, () => this.syncBed(s));
    const slice = s.print.slice;
    key("layers", `${s.print.on}|${slice?.sig.length}|${slice?.ms}|${s.print.exploded}|${s.print.toolpaths}|${s.print.sim}|${slice ? "" : "none"}`, () => this.buildLayers(s));
    if (!p || s.print.layer !== p.print.layer || s.print !== p.print) this.showLayer(s);
    if (changed("tool", "selection", "project", "print", "pending")) this.syncGizmo(s);
  }

  private syncBodies(s: State) {
    const want = new Set<string>();
    const center = new THREE.Vector3();
    const list = s.project.bodies;
    const centers = list.map((b) => {
      const r = s.results[b.id];
      if (!r) return new THREE.Vector3();
      return v3(r.bbox.min).add(v3(r.bbox.max)).multiplyScalar(0.5).add(v3(b.position));
    });
    centers.forEach((c) => center.addScaledVector(c, 1 / Math.max(1, list.length)));
    list.forEach((original, i) => {
      const preview = s.preview?.body.id === original.id && s.preview.result ? s.preview : null;
      const body = preview ? preview.body : original;
      const result = preview ? preview.result! : s.results[body.id];
      if (!result) return;
      want.add(body.id);
      let node = this.nodes.get(body.id);
      if (!node || node.result !== result) {
        if (node) this.bodies.remove(node.group), this.dispose(node.group);
        node = this.makeNode(body, result);
        this.nodes.set(body.id, node);
        this.bodies.add(node.group);
      }
      const dragging = s.drag?.id === body.id ? s.drag : null;
      this.applyTransform(node.group, dragging ? dragging.body : body, dragging?.scale ?? 1);
      if (s.display.explode && list.length > 1) node.group.position.add(centers[i].clone().sub(center).multiplyScalar(s.display.explode * 0.7));
      this.styleNode(node, body, s);
    });
    for (const [id, node] of this.nodes)
      if (!want.has(id)) {
        this.bodies.remove(node.group);
        this.dispose(node.group);
        this.nodes.delete(id);
      }
  }

  private styleNode(node: Node, body: Body, s: State) {
    const m = node.mesh.material, e = node.edges.material;
    const spec = MATERIALS[body.material] ?? MATERIALS.ceramic;
    const selected = s.selection.includes(body.id);
    const mode = s.display.mode;
    const slicing = s.print.on && !!s.print.slice;
    m.color.setHex(spec.color);
    m.metalness = mode === "engineering" ? Math.min(0.35, spec.metalness) : spec.metalness;
    m.roughness = mode === "engineering" ? 0.55 : spec.roughness;
    m.envMapIntensity = mode === "realistic" ? 1.6 : 0.8;
    m.emissive.setHex(selected ? 0x0a3c46 : 0x000000);
    const holo = mode === "holographic";
    let opacity = holo ? 0.16 : 1;
    if (holo) m.color.setHex(0x2aa9d6), m.emissive.setHex(selected ? 0x115a55 : 0x07364a);
    if (slicing) opacity = s.print.sim ? 0.05 : 0.14;
    m.transparent = opacity < 1;
    m.opacity = opacity;
    m.depthWrite = opacity >= 1;
    m.wireframe = s.display.wireframe;
    m.side = s.section.on ? THREE.DoubleSide : THREE.FrontSide;
    m.clippingPlanes = s.section.on && !s.print.on ? [this.clip] : [];
    e.clippingPlanes = m.clippingPlanes;
    node.mesh.castShadow = opacity >= 1;
    e.color.setHex(selected ? 0x42ffd1 : holo ? 0x00e5ff : s.settings.highContrast ? 0xffffff : 0x0d2534);
    e.transparent = true;
    e.opacity = slicing ? 0.25 : mode === "realistic" && !selected ? 0.12 : selected || holo || s.settings.highContrast ? 0.95 : 0.55;
    m.needsUpdate = true;
  }

  private thickLines(points: number[] | Float32Array, color: number, width: number, depthTest = true) {
    const geo = new LineSegmentsGeometry().setPositions(points as number[]);
    const mat = new LineMaterial({ color, linewidth: width, depthTest, transparent: true });
    mat.resolution.set(this.container.clientWidth, this.container.clientHeight);
    const l = new LineSegments2(geo, mat);
    l.renderOrder = 5;
    return l;
  }

  private faceGeometry(node: Node, index: number) {
    const f = node.result.faces[index];
    const pos: number[] = [];
    for (let i = f.start; i < f.start + f.count; i++) {
      const k = node.result.indices[i] * 3;
      pos.push(node.result.positions[k], node.result.positions[k + 1], node.result.positions[k + 2]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    return g;
  }

  private follow(obj: THREE.Object3D, node: Node) {
    obj.position.copy(node.group.position);
    obj.quaternion.copy(node.group.quaternion);
    obj.scale.copy(node.group.scale);
  }

  private syncHighlights(s: State) {
    this.clear(this.overlay);
    this.hoverMesh.visible = false;
    if (s.print.on && s.print.slice) return;
    const face = s.face && this.nodes.get(s.face.body);
    if (face && face.result.faces[s.face!.index] && !s.preview) {
      const m = new THREE.Mesh(this.faceGeometry(face, s.face!.index), new THREE.MeshBasicMaterial({ color: 0x42ffd1, transparent: true, opacity: 0.45, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, side: THREE.DoubleSide, clippingPlanes: s.section.on ? [this.clip] : [] }));
      this.follow(m, face);
      this.overlay.add(m);
    }
    const edges = s.edges && this.nodes.get(s.edges.body);
    const committed = s.edges && s.results[s.edges.body];
    if (edges && committed) {
      const pts: number[] = [];
      for (const i of s.edges!.indices) {
        // during a preview the original edges stay highlighted
        const g = committed.edges[i];
        if (!g) continue;
        for (let k = g.start * 3; k < (g.start + g.count) * 3; k++) pts.push(committed.edgePositions[k]);
      }
      if (pts.length) {
        const l = this.thickLines(pts, 0x42ffd1, 4);
        this.follow(l, edges);
        this.overlay.add(l);
      }
    }
    // ghost of the committed geometry while a change is proposed
    const id = s.preview?.body.id ?? s.drag?.id;
    const body = s.project.bodies.find((b) => b.id === id);
    const result = body && s.results[body.id];
    if (body && result && (s.preview?.result || s.drag)) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(result.edgePositions.slice(), 3));
      const ghost = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffb84d, transparent: true, opacity: 0.6, depthTest: false }));
      this.applyTransform(ghost, body);
      this.overlay.add(ghost);
    }
    for (const guide of s.drag?.guides ?? []) {
      const axis = guide[0], at = guide[1];
      const a: Vec3 = [-150, -150, 0], b: Vec3 = [150, 150, 0];
      a[axis] = b[axis] = at;
      if (axis === 2) (a[1] = b[1] = guide[2]);
      else a[(axis + 1) % 2] = -150;
      this.overlay.add(this.thickLines([...a, ...b], 0xffb84d, 1.5, false));
    }
  }

  private fmt(mm: number) {
    const u = get().project.displayUnit;
    return u === "mm" ? `${round(mm, 2)} mm` : u === "cm" ? `${round(mm / 10, 3)} cm` : `${round(mm / 25.4, 3)} in`;
  }

  private label(text: string, at: THREE.Vector3, onClick?: () => void, cls = "") {
    const el = document.createElement(onClick ? "button" : "div");
    el.className = `dim-label ${cls}`;
    el.textContent = text;
    if (onClick) {
      el.style.pointerEvents = "auto";
      el.title = "Edit this dimension";
      el.addEventListener("click", onClick);
    }
    const o = new CSS2DObject(el);
    o.position.copy(at);
    return o;
  }

  /** Dimension lines from the local bounding box of the selection. */
  private syncMeasures(s: State) {
    this.clear(this.measures);
    if (s.tool === "measure" && s.points.length) {
      const pts = s.points.map(v3);
      for (const p of pts) this.measures.add(this.label("+", p, undefined, "accent"));
      if (pts.length === 2) {
        this.measures.add(this.thickLines([...s.points[0], ...s.points[1]], 0x42ffd1, 2, false));
        this.measures.add(this.label(`distance ${this.fmt(pts[0].distanceTo(pts[1]))}`, pts[0].clone().add(pts[1]).multiplyScalar(0.5), undefined, "accent"));
      }
    }
    if (!s.display.measurements || (s.print.on && s.print.slice)) return;
    const id = s.selection[s.selection.length - 1];
    const node = id ? this.nodes.get(id) : undefined;
    const body = s.project.bodies.find((b) => b.id === id);
    if (!node || !body) return;
    const { min, max } = node.result.bbox;
    const scale = s.drag?.id === id ? s.drag.scale : 1;
    const holder = new THREE.Group();
    this.follow(holder, node);
    const off = Math.max(4, Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 0.14);
    const pts: number[] = [];
    const dim = (a: Vec3, b: Vec3, out: Vec3, key: string) => {
      const A = v3(a), B = v3(b), o = v3(out).multiplyScalar(off);
      const A2 = A.clone().add(o), B2 = B.clone().add(o);
      const dir = B2.clone().sub(A2);
      const length = dir.length();
      if (length < 1e-3) return;
      dir.normalize();
      const side = v3(out).normalize().multiplyScalar(off * 0.14);
      const head = Math.min(off * 0.3, length * 0.25);
      const push = (p: THREE.Vector3, q: THREE.Vector3) => pts.push(p.x, p.y, p.z, q.x, q.y, q.z);
      push(A, A.clone().add(o.clone().multiplyScalar(1.15)));
      push(B, B.clone().add(o.clone().multiplyScalar(1.15)));
      push(A2, B2);
      for (const [end, sign] of [[A2, 1], [B2, -1]] as const) {
        const base = end.clone().addScaledVector(dir, head * sign);
        push(end, base.clone().add(side));
        push(end, base.clone().sub(side));
      }
      const param = key === "width" && !("width" in body.params) ? "diameter" : key === "depth" && !("depth" in body.params) ? "" : key;
      const editable = param in body.params && body.type !== "mesh";
      holder.add(
        this.label(
          this.fmt(length * scale),
          A2.clone().add(B2).multiplyScalar(0.5),
          editable
            ? () => {
                const text = window.prompt(`${body.name} ${param} in mm`, String(body.params[param]));
                if (text !== null) void import("../core/commands").then((m) => m.runCommand(`set ${param === "diameter" ? "diameter" : param} to ${text} mm`, "typed"));
              }
            : undefined,
        ),
      );
    };
    dim([min[0], min[1], min[2]], [max[0], min[1], min[2]], [0, -1, 0], "width");
    dim([max[0], min[1], min[2]], [max[0], max[1], min[2]], [1, 0, 0], "depth");
    dim([min[0], min[1], min[2]], [min[0], min[1], max[2]], [-1, 0, 0], "height");
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    holder.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x67d9ee, transparent: true, opacity: 0.8 })));
    if (s.edges?.body === id) {
      const picked = s.edges.indices.slice(0, 1);
      for (const i of picked) {
        const e = node.result.edges[i];
        if (e) holder.add(this.label(e.radius ? `edge ${this.fmt(e.length)} · R ${this.fmt(e.radius)}` : `edge ${this.fmt(e.length)}`, v3(e.mid), undefined, "accent"));
      }
    } else if (s.face?.body === id) {
      const f = node.result.faces[s.face.index];
      if (f) holder.add(this.label(`face ${round(f.area, 1)} mm²`, v3(f.center), undefined, "accent"));
    }
    this.measures.add(holder);
  }

  /** Clipping plane plus true cross-section contours and caps computed from the mesh. */
  private syncSection(s: State) {
    this.clear(this.sectionGroup);
    const { on, axis, position, caps } = s.section;
    if (!on || s.print.on) return;
    const k = "xyz".indexOf(axis);
    const n = new THREE.Vector3();
    n.setComponent(k, -1);
    // keep the half behind the plane relative to the default camera
    if (k === 1) n.setComponent(k, 1);
    this.clip.set(n, -n.getComponent(k) * position);
    // permutation (u, v, w) with w = section axis keeps handedness
    const u = (k + 1) % 3, v = (k + 2) % 3;
    for (const b of s.project.bodies) {
      const r = s.results[b.id];
      if (!r) continue;
      const w = transformPositions(b, r.positions);
      const rot = new Float64Array(w.length);
      for (let i = 0; i < w.length; i += 3) (rot[i] = w[i + u]), (rot[i + 1] = w[i + v]), (rot[i + 2] = w[i + k]);
      const { loops } = sliceMesh(weld(rot, r.indices), position + 1.3e-4);
      if (!loops.length) continue;
      const to3 = (a: number, c: number): Vec3 => {
        const p: Vec3 = [0, 0, 0];
        (p[u] = a), (p[v] = c), (p[k] = position);
        return p;
      };
      const lines: number[] = [];
      for (const l of loops) for (let i = 0; i < l.length; i += 2) lines.push(...to3(l[i], l[i + 1]), ...to3(l[(i + 2) % l.length], l[(i + 3) % l.length]));
      this.sectionGroup.add(this.thickLines(lines, 0xffb84d, 2.5, false));
      if (!caps) continue;
      const polys = loops.map((l) => Array.from({ length: l.length / 2 }, (_, i) => new THREE.Vector2(l[i * 2], l[i * 2 + 1])));
      const outers = polys.filter((p) => !THREE.ShapeUtils.isClockWise(p));
      const holes = polys.filter((p) => THREE.ShapeUtils.isClockWise(p));
      const inside = (p: THREE.Vector2, poly: THREE.Vector2[]) => {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++)
          if (poly[i].y > p.y !== poly[j].y > p.y && p.x < ((poly[j].x - poly[i].x) * (p.y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
        return c;
      };
      const tri: number[] = [];
      const area = (p: THREE.Vector2[]) => Math.abs(THREE.ShapeUtils.area(p));
      for (const o of outers) {
        const own = holes.filter((h) => inside(h[0], o) && !outers.some((x) => x !== o && area(x) < area(o) && inside(h[0], x)));
        const all = [o, ...own].flat();
        for (const f of THREE.ShapeUtils.triangulateShape([...o], own.map((h) => [...h]))) for (const i of f) tri.push(...to3(all[i].x, all[i].y));
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(tri, 3));
      this.sectionGroup.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xb8742a, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })));
    }
    const size = 90;
    const frame = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x438cff, transparent: true, opacity: 0.55 }));
    const corner = (a: number, c: number) => {
      const p = new THREE.Vector3();
      p.setComponent(u, a), p.setComponent(v, c), p.setComponent(k, position);
      return p;
    };
    frame.geometry.setFromPoints([corner(-size / 2, -size / 2), corner(size / 2, -size / 2), corner(size / 2, size / 2), corner(-size / 2, size / 2)]);
    this.sectionGroup.add(frame);
  }

  private syncBed(s: State) {
    this.clear(this.bed);
    this.grid.visible = !s.print.on;
    if (!s.print.on) return;
    const [w, d, h] = s.project.print.bed;
    const plate = new THREE.Mesh(new THREE.BoxGeometry(w, d, 4), new THREE.MeshStandardMaterial({ color: 0x141e2b, metalness: 0.6, roughness: 0.55 }));
    plate.position.z = -2.05;
    plate.receiveShadow = true;
    const pts: number[] = [];
    for (let x = -w / 2; x <= w / 2 + 1e-6; x += 10) pts.push(x, -d / 2, 0, x, d / 2, 0);
    for (let y = -d / 2; y <= d / 2 + 1e-6; y += 10) pts.push(-w / 2, y, 0, w / 2, y, 0);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x1e6c86, transparent: true, opacity: 0.55 }));
    const vol = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, d, h)), new THREE.LineBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.3 }));
    vol.position.z = h / 2;
    this.bed.add(plate, lines, vol, this.label(`${w} × ${d} × ${h} mm`, new THREE.Vector3(0, -d / 2 - 8, 0)));
    const mark = (tri: number[], color: number) => {
      if (!tri.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(tri, 3));
      this.bed.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -5, depthWrite: false })));
    };
    mark(s.print.analysis?.overhang ?? [], 0xff5964);
    mark(s.print.analysis?.thin ?? [], 0xffb84d);
  }

  /** Build instanced "deposited material" from the generated toolpaths. */
  private buildLayers(s: State) {
    this.clear(this.layersGroup);
    this.sim = null;
    this.nozzle.visible = false;
    const slice = s.print.slice;
    if (!s.print.on || !slice) return;
    const total = slice.layers.reduce((n, l) => n + layerPaths(l).reduce((a, p) => a + p.length / 2 - 1, 0), 0);
    const lean = total > 120000;
    const seg: number[] = [];
    const ends: number[] = [];
    for (const l of slice.layers) {
      const paths = lean ? [...l.outer, ...l.solid.filter(() => l.index === slice.layers.length - 1)] : s.print.toolpaths ? layerPaths(l) : l.contours.map((c) => [...c.pts, c.pts[0], c.pts[1]]);
      for (const p of paths) for (let i = 2; i < p.length; i += 2) seg.push(p[i - 2], p[i - 1], p[i], p[i + 1], l.index);
      ends.push(seg.length / 5);
    }
    const count = seg.length / 5;
    if (!count) return;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ metalness: 0.1, roughness: 0.6 }), count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 0, 1), p = new THREE.Vector3(), sc = new THREE.Vector3();
    const cum = new Float64Array(count + 1);
    const lw = s.project.print.nozzle;
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const [x0, y0, x1, y1, li] = seg.slice(i * 5, i * 5 + 5);
      const layer = slice.layers[li];
      const length = Math.hypot(x1 - x0, y1 - y0);
      cum[i + 1] = cum[i] + length;
      p.set((x0 + x1) / 2, (y0 + y1) / 2, (layer.z0 + layer.z1) / 2 + s.print.exploded * li * 0.6);
      q.setFromAxisAngle(up, Math.atan2(y1 - y0, x1 - x0));
      sc.set(length + lw * 0.3, lw * (s.print.toolpaths ? 0.86 : 0.5), (layer.z1 - layer.z0) * 0.92);
      mesh.setMatrixAt(i, m.compose(p, q, sc));
      mesh.setColorAt(i, color.setHex(li % 2 ? 0x19a9c4 : 0x2cc9df));
    }
    mesh.frustumCulled = false;
    this.layersGroup.add(mesh);
    this.sim = { mesh, seg: new Float32Array(seg), ends, cum, pos: 0 };
    this.showLayer(s);
  }

  private highlight: THREE.Object3D | null = null;
  private showLayer(s: State) {
    if (this.highlight) {
      this.layersGroup.remove(this.highlight);
      this.dispose(this.highlight);
      this.highlight = null;
    }
    const slice = s.print.slice;
    if (!slice || !this.sim || !s.print.on) return;
    const i = Math.min(s.print.layer, slice.layers.length - 1);
    const layer = slice.layers[i];
    const start = i ? this.sim.ends[i - 1] : 0;
    if (s.print.sim) {
      // re-anchor playback if the user scrubbed to another layer
      const at = this.sim.cum;
      if (this.sim.pos < at[start] || this.sim.pos > at[this.sim.ends[i]]) this.sim.pos = at[start];
    } else this.sim.mesh.count = start;
    const z = layer.z1 + s.print.exploded * i * 0.6;
    const g = new THREE.Group();
    const lines: number[] = [];
    for (const c of layer.contours)
      for (let k = 0; k < c.pts.length; k += 2) lines.push(c.pts[k], c.pts[k + 1], z, c.pts[(k + 2) % c.pts.length], c.pts[(k + 3) % c.pts.length], z);
    if (lines.length) g.add(this.thickLines(lines, 0xffb84d, 2.5, false));
    if (s.print.toolpaths && !s.print.sim) {
      const path = (paths: number[][], color: number) => {
        const pts: number[] = [];
        for (const p of paths) for (let k = 2; k < p.length; k += 2) pts.push(p[k - 2], p[k - 1], z, p[k], p[k + 1], z);
        if (pts.length) g.add(this.thickLines(pts, color, 1.5));
      };
      path(layer.outer, 0x42ffd1);
      path(layer.inner, 0x438cff);
      path(layer.solid, 0xff8a5c);
      path(layer.infill, 0xeafbff);
      const travel: number[] = [];
      const all = layerPaths(layer);
      for (let k = 1; k < all.length; k++) travel.push(all[k - 1][all[k - 1].length - 2], all[k - 1][all[k - 1].length - 1], z, all[k][0], all[k][1], z);
      if (travel.length) {
        const tg = new THREE.BufferGeometry();
        tg.setAttribute("position", new THREE.Float32BufferAttribute(travel, 3));
        const l = new THREE.LineSegments(tg, new THREE.LineDashedMaterial({ color: 0x8aa0b4, dashSize: 1, gapSize: 1, transparent: true, opacity: 0.5 }));
        l.computeLineDistances();
        g.add(l);
      }
    }
    this.highlight = g;
    this.layersGroup.add(g);
  }

  private stepSimulation(dt: number) {
    const s = get();
    const sim = this.sim, slice = s.print.slice;
    this.nozzle.visible = !!(sim && slice && s.print.sim && s.print.on);
    if (!sim || !slice || !s.print.sim) return;
    const total = sim.cum[sim.cum.length - 1];
    if (s.print.playing) sim.pos = Math.min(total, sim.pos + dt * s.project.print.printSpeed * s.print.speed);
    let lo = 0, hi = sim.cum.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sim.cum[mid] <= sim.pos) lo = mid;
      else hi = mid - 1;
    }
    const [x0, y0, x1, y1, li] = sim.seg.subarray(lo * 5, lo * 5 + 5);
    const span = sim.cum[lo + 1] - sim.cum[lo] || 1;
    const f = Math.min(1, (sim.pos - sim.cum[lo]) / span);
    sim.mesh.count = lo + (f > 0.5 ? 1 : 0);
    this.nozzle.position.set(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, slice.layers[li].z1 + s.print.exploded * li * 0.6);
    if (s.print.playing && li !== s.print.layer) patch("print", { layer: li });
    if (s.print.playing && sim.pos >= total) {
      sim.mesh.count = sim.ends[sim.ends.length - 1];
      patch("print", { playing: false });
    }
  }

  private syncGizmo(s: State) {
    const id = s.selection[s.selection.length - 1];
    const body = s.project.bodies.find((b) => b.id === id);
    if (this.gizmo.dragging) return;
    if (!body || (s.tool !== "move" && s.tool !== "rotate") || s.pending || (s.print.on && s.print.slice)) return void this.gizmo.detach();
    const pv = pivotOf(body);
    this.anchor.position.set(body.position[0] + pv[0], body.position[1] + pv[1], body.position[2] + pv[2]);
    this.anchor.rotation.set(...(body.rotation.map((d) => (d * Math.PI) / 180) as Vec3), "ZYX");
    this.gizmo.setMode(s.tool === "move" ? "translate" : "rotate");
    this.gizmo.setSpace(s.space);
    this.gizmo.translationSnap = s.snapping ? (s.precision ? 0.1 : 1) : null;
    this.gizmo.rotationSnap = s.snapping ? ((s.precision ? 1 : 15) * Math.PI) / 180 : null;
    this.gizmo.attach(this.anchor);
  }

  /* ---------- queries used by interaction ---------- */

  private ray(x: number, y: number) {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2((x / this.container.clientWidth) * 2 - 1, -(y / this.container.clientHeight) * 2 + 1), this.camera);
    return rc;
  }

  project(p: THREE.Vector3) {
    const q = p.clone().project(this.camera);
    return { x: ((q.x + 1) / 2) * this.container.clientWidth, y: ((1 - q.y) / 2) * this.container.clientHeight };
  }

  pick(x: number, y: number, tolerance = 9): Pick | null {
    const s = get();
    const meshes = [...this.nodes.values()].map((n) => n.mesh);
    let hits = this.ray(x, y).intersectObjects(meshes, false);
    if (s.section.on && !s.print.on) hits = hits.filter((h) => this.clip.distanceToPoint(h.point) >= -1e-3);
    let hit = hits[0];
    if (!hit) {
      // allow targeting silhouette edges from slightly outside
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        hit = this.ray(x + dx * tolerance, y + dy * tolerance).intersectObjects(meshes, false)[0];
        if (hit) break;
      }
    }
    if (!hit) return null;
    const id = hit.object.userData.id as string;
    const node = this.nodes.get(id)!;
    const tri = hit.faceIndex! * 3;
    const face = node.result.faces.findIndex((f) => tri >= f.start && tri < f.start + f.count);
    let edge: number | null = null, best = tolerance;
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    const ep = node.result.edgePositions;
    node.result.edges.forEach((e, i) => {
      for (let k = e.start; k + 1 < e.start + e.count; k += 2) {
        a.fromArray(ep, k * 3).applyMatrix4(node.group.matrixWorld);
        b.fromArray(ep, k * 3 + 3).applyMatrix4(node.group.matrixWorld);
        // skip edges clearly behind the hit surface
        if (Math.min(a.distanceTo(this.camera.position), b.distanceTo(this.camera.position)) > hit.distance + a.distanceTo(b) + 2) continue;
        const pa = this.project(a), pb = this.project(b);
        const vx = pb.x - pa.x, vy = pb.y - pa.y;
        const t = Math.max(0, Math.min(1, ((x - pa.x) * vx + (y - pa.y) * vy) / (vx * vx + vy * vy || 1)));
        const d = Math.hypot(pa.x + vx * t - x, pa.y + vy * t - y);
        const depth = a.clone().lerp(b, t).distanceTo(this.camera.position);
        if (d < best && depth < hit.distance * 1.03 + 1) (best = d), (edge = i);
      }
    });
    return { body: id, face, edge, point: hit.point };
  }

  /** snap a picked point to edge ends, edge midpoints or circle centres within a few pixels */
  snapPoint(p: Pick, x: number, y: number): Vec3 {
    const node = this.nodes.get(p.body);
    const out = p.point.clone();
    if (!node) return [out.x, out.y, out.z];
    let best = 10;
    const ep = node.result.edgePositions;
    for (const e of node.result.edges) {
      const at = (i: number) => new THREE.Vector3().fromArray(ep, i * 3);
      const candidates = [at(e.start), at(e.start + e.count - 1), v3(e.mid)];
      if (e.radius && Math.abs(e.length - 2 * Math.PI * e.radius) < 0.01) {
        const c = new THREE.Vector3();
        for (let i = e.start; i < e.start + e.count; i++) c.add(at(i));
        candidates.push(c.divideScalar(e.count));
      }
      for (const local of candidates) {
        const w = local.applyMatrix4(node.group.matrixWorld);
        const s = this.project(w);
        const d = Math.hypot(s.x - x, s.y - y);
        if (d < best) (best = d), out.copy(w);
      }
    }
    return [out.x, out.y, out.z];
  }

  setHover(p: Pick | null) {
    const node = p && this.nodes.get(p.body);
    if (!p || !node || p.face < 0) return void (this.hoverMesh.visible = false);
    this.hoverMesh.geometry.dispose();
    this.hoverMesh.geometry = this.faceGeometry(node, p.face);
    this.follow(this.hoverMesh, node);
    this.hoverMesh.visible = true;
  }

  rayPlane(x: number, y: number, point: Vec3, normal: Vec3): Vec3 | null {
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(v3(normal).normalize(), v3(point));
    const out = new THREE.Vector3();
    return this.ray(x, y).ray.intersectPlane(plane, out) ? [out.x, out.y, out.z] : null;
  }

  mmPerPixel(at: Vec3) {
    const d = this.camera.position.distanceTo(v3(at));
    return (2 * d * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.container.clientHeight);
  }

  viewDirection(): Vec3 {
    const d = this.camera.getWorldDirection(new THREE.Vector3());
    return [d.x, d.y, d.z];
  }

  /** screen-space direction (pixels per mm) of a world axis at a point */
  screenAxis(at: Vec3, dir: Vec3) {
    const a = this.project(v3(at)), b = this.project(v3(at).add(v3(dir).multiplyScalar(10)));
    return { x: (b.x - a.x) / 10, y: (b.y - a.y) / 10 };
  }

  orbit(dx: number, dy: number) {
    const off = this.camera.position.clone().sub(this.controls.target);
    const r = off.length();
    let theta = Math.atan2(off.y, off.x) - dx * 0.008;
    const phi = Math.max(0.05, Math.min(Math.PI - 0.05, Math.acos(off.z / r) - dy * 0.008));
    off.set(r * Math.sin(phi) * Math.cos(theta), r * Math.sin(phi) * Math.sin(theta), r * Math.cos(phi));
    this.camera.position.copy(this.controls.target).add(off);
    this.camera.lookAt(this.controls.target);
  }

  zoom(factor: number) {
    const off = this.camera.position.clone().sub(this.controls.target);
    off.setLength(Math.max(8, Math.min(2500, off.length() * factor)));
    this.camera.position.copy(this.controls.target).add(off);
  }

  setView(name: State["view"]["name"]) {
    const s = get();
    const box = new THREE.Box3();
    const only = name === "focus" ? s.selection : [];
    for (const [id, n] of this.nodes) if (!only.length || only.includes(id)) box.expandByObject(n.group);
    const empty = box.isEmpty();
    const center = empty ? new THREE.Vector3(0, 0, 10) : box.getCenter(new THREE.Vector3());
    let radius = empty ? 50 : Math.max(12, box.getSize(new THREE.Vector3()).length() / 2);
    if (name === "print") radius = Math.max(radius * 1.4, Math.max(...s.project.print.bed.slice(0, 2)) * 0.32);
    const fit = (radius / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.35 / Math.min(1, this.camera.aspect * 1.1);
    const current = this.camera.position.clone().sub(this.controls.target).normalize();
    const dirs: Record<string, Vec3> = { back: [0, 1, 0.0001], left: [-1, 0, 0.0001], bottom: [0, -0.001, -1], front: [0, -1, 0.0001], top: [0, -0.001, 1], right: [1, 0, 0.0001], iso: [0.62, -0.78, 0.62], print: [0.5, -0.8, 0.62] };
    const dir = name === "focus" ? current : v3(dirs[name]).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, fit);
    this.controls.update();
  }

  thumbnail(): string {
    this.renderer.render(this.scene, this.camera);
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = 150;
    const src = this.renderer.domElement;
    const g = c.getContext("2d")!;
    g.fillStyle = "#061019";
    g.fillRect(0, 0, 240, 150);
    const k = Math.max(240 / src.width, 150 / src.height);
    g.drawImage(src, (240 - src.width * k) / 2, (150 - src.height * k) / 2, src.width * k, src.height * k);
    return c.toDataURL("image/jpeg", 0.75);
  }

  screenshot(): string {
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const c = document.createElement("canvas");
    c.width = src.width;
    c.height = src.height;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(c.width / 2, c.height / 2, 0, c.width / 2, c.height / 2, c.width * 0.7);
    grad.addColorStop(0, "#0c2133");
    grad.addColorStop(1, "#030810");
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0);
    return c.toDataURL("image/png");
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden) return;
    const now = performance.now();
    const elapsed = (now - this.last) / 1000;
    const dt = Math.min(0.1, elapsed);
    this.last = now;
    const s = get();
    this.controls.autoRotate = s.display.presentation && !s.settings.reducedMotion;
    this.controls.autoRotateSpeed = 1.6;
    this.controls.update();
    // playback follows wall-clock time even when rendering is slow
    this.stepSimulation(Math.min(0.5, elapsed));
    this.renderer.info.reset();
    const start = performance.now();
    const bloom = s.settings.effects && s.settings.quality !== "performance" && !s.settings.highContrast && (s.display.mode === "holographic" || s.settings.quality === "cinematic");
    if (bloom) {
      this.scene.background = new THREE.Color(0x030810);
      this.composer.render();
    } else {
      this.scene.background = null;
      this.renderer.render(this.scene, this.camera);
    }
    this.labels.render(this.scene, this.camera);
    const info = this.renderer.info.render;
    this.stats = { fps: this.stats.fps * 0.92 + (dt ? 0.08 / dt : 0), frame: this.stats.frame * 0.9 + (performance.now() - start) * 0.1, triangles: info.triangles, calls: info.calls };
    if (s.settings.quality === "auto") {
      this.slowFrames = dt > 0.045 ? this.slowFrames + 1 : Math.max(0, this.slowFrames - 1);
      if (this.slowFrames > 60 && this.ratio > 0.8) {
        this.ratio = Math.max(0.8, this.ratio - 0.25);
        this.renderer.setPixelRatio(this.ratio);
        this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
        this.slowFrames = 0;
      }
    }
    if (this.cube) {
      const e = this.camera.matrixWorldInverse.elements;
      // CSS matrix: world axes -> screen (y flipped); cube faces are authored in Z-up
      this.cube.style.transform = `matrix3d(${e[0]},${-e[1]},${e[2]},0,${e[4]},${-e[5]},${e[6]},0,${e[8]},${-e[9]},${e[10]},0,0,0,0,1)`;
    }
  };

  /** bounds of every displayed body (used by tests and tools) */
  bounds() {
    const pts: number[] = [];
    for (const b of get().project.bodies) {
      const r = get().results[b.id];
      if (r) for (const x of transformPositions(b, r.positions)) pts.push(x);
    }
    return boundsOf(pts);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.unsub();
    this.observer.disconnect();
    this.clear(this.bodies);
    this.clear(this.overlay);
    this.clear(this.measures);
    this.clear(this.layersGroup);
    this.gizmo.dispose();
    this.controls.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.domElement.remove();
  }
}

export const viewport: { current: Viewport | null } = { current: null };
