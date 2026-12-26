import { useEffect, useRef, useState } from "react";
import { useStore, set, get, saveSettings, notify, DEFAULT_SETTINGS, patch } from "../state/store";
import { switchCamera, enableCamera, enableMic, enableRehearsal, engine, lastFrame, tracker, speechLatency } from "../core/devices";
import { loadProject, persist, commit } from "../core/model";
import { buildSTL, type ExportOptions } from "../core/print";
import { runCommand, selectBody } from "../core/commands";
import { kernelCall } from "../geometry/client";
import { parseSTL } from "../geometry/mesh";
import { boundsOf, round } from "../geometry/math";
import { download, listProjects, deleteProject, saveProject, validateProject, safeFilename } from "../storage/db";
import { TEMPLATES, buildTemplate, makeBody } from "../projects/templates";
import { viewport } from "../rendering/Viewport";
import { audioSettings, play } from "../audio/sfx";
import { newProject, uid, type Project } from "../types";
import { SketchPad } from "./Stage";

const close = () => set({ dialog: null });

/* ---------- export / import ---------- */
export async function importFile(file: File) {
  try {
    if (/\.stl$/i.test(file.name)) {
      const tris = parseSTL(await file.arrayBuffer());
      const bb = boundsOf(tris);
      const cx = (bb.min[0] + bb.max[0]) / 2, cy = (bb.min[1] + bb.max[1]) / 2;
      const mesh = tris.map((v, i) => round(v - [cx, cy, bb.min[2]][i % 3], 5));
      const body = makeBody("mesh", { height: round(bb.max[2] - bb.min[2], 4) }, [], { name: file.name.slice(0, 40), mesh, position: [round(cx, 4), round(cy, 4), round(bb.min[2], 4)] });
      if (await commit("Import STL", (p) => p.bodies.push(body))) {
        selectBody(body.id);
        notify(`Imported ${tris.length / 9} triangles as a non-parametric mesh`, "ok");
      }
    } else {
      const p = validateProject(await file.text());
      await loadProject({ ...p, id: uid("prj") });
      notify(`Opened ${p.name}`, "ok");
    }
    set({ dialog: null, launched: true });
  } catch (e) {
    notify((e as Error).message, "error");
  }
}

function ExportDialog() {
  const project = useStore((s) => s.project);
  const selection = useStore((s) => s.selection);
  const [o, setO] = useState<ExportOptions>({ name: safeFilename(project.name), ascii: false, selectedOnly: false, quality: "fine" });
  const [report, setReport] = useState("");
  const [working, setWorking] = useState(false);
  const run = async (fn: () => Promise<string>) => {
    setWorking(true);
    setReport("Working…");
    try {
      setReport(await fn());
    } catch (e) {
      setReport("✕ " + (e as Error).message);
    }
    setWorking(false);
  };
  return (
    <div className="space-y-3 text-xs">
      <label className="block">File name<input className="field mt-1" value={o.name} onChange={(e) => setO({ ...o, name: e.target.value })} /></label>
      <div className="grid grid-cols-2 gap-2">
        <label>Tessellation
          <select className="field mt-1" value={o.quality} onChange={(e) => setO({ ...o, quality: e.target.value as "fine" })}>
            <option value="draft">Draft · 0.15 mm</option><option value="standard">Standard · 0.05 mm</option><option value="fine">Fine · 0.015 mm</option>
          </select>
        </label>
        <label>Format
          <select className="field mt-1" value={o.ascii ? "a" : "b"} onChange={(e) => setO({ ...o, ascii: e.target.value === "a" })}>
            <option value="b">Binary STL</option><option value="a">ASCII STL</option>
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={o.selectedOnly} disabled={!selection.length} onChange={(e) => setO({ ...o, selectedOnly: e.target.checked })} />Selected body only</label>
      <p className="text-[#7fa9ba]">STL has no units. Coordinates are written in millimetres, Z up, with all transforms applied. Multiple bodies are written as separate shells.</p>
      <button
        className="btn btn-primary w-full"
        disabled={working || !project.bodies.length}
        onClick={() =>
          run(async () => {
            const out = await buildSTL(o);
            download(out.data, `${safeFilename(o.name)}.stl`, "model/stl");
            play("done");
            return `✓ ${out.bodies} bod${out.bodies > 1 ? "ies" : "y"}, ${out.triangles.toLocaleString()} triangles, ${(out.data.byteLength / 1024).toFixed(1)} KB, parsed back successfully.${out.issues.length ? " ⚠ " + out.issues.join("; ") : " Watertight and consistently wound."}`;
          })
        }
      >
        Download STL
      </button>
      <div className="grid grid-cols-2 gap-2">
        <button className="btn" disabled={working || !project.bodies.length} onClick={() => run(async () => (download(await kernelCall<ArrayBuffer>("step", project.bodies), `${safeFilename(o.name)}.step`), "✓ STEP exported (exact B-rep; imported meshes are skipped)."))}>STEP (CAD)</button>
        <button className="btn" onClick={() => (download(JSON.stringify(project, null, 1), `${safeFilename(o.name)}.aether.json`, "application/json"), setReport("✓ Editable project saved."))}>Project JSON</button>
        <button className="btn" onClick={() => { const url = viewport.current?.screenshot(); if (url) void fetch(url).then((r) => r.blob()).then((b) => download(b, `${safeFilename(o.name)}.png`, "image/png")); }}>Screenshot PNG</button>
        <label className="btn">Import STL / JSON<input type="file" accept=".stl,.json" className="sr-only" onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} /></label>
      </div>
      {report && <p role="status" data-testid="export-report" className={report.startsWith("✕") ? "text-danger" : "text-mint"}>{report}</p>}
    </div>
  );
}

/* ---------- projects ---------- */
function ProjectsDialog() {
  const current = useStore((s) => s.project.id);
  const [list, setList] = useState<Project[]>([]);
  const [armed, setArmed] = useState("");
  const refresh = () => void listProjects().then(setList);
  useEffect(() => void persist().then(refresh), []);
  return (
    <div className="text-xs">
      <div className="mb-3 flex flex-wrap gap-2">
        <button className="btn btn-primary" onClick={() => void persist().then(() => loadProject(newProject())).then(() => (close(), set({ launched: true })))}>New project</button>
        <button className="btn" onClick={() => void persist().then(() => notify("Saved", "ok")).then(refresh)}>Save</button>
        <button className="btn" onClick={() => { const name = window.prompt("Save as", `${get().project.name} copy`); if (!name) return; set((s) => ({ project: { ...s.project, id: uid("prj"), name: name.slice(0, 80), created: Date.now() } })); void persist().then(refresh); }}>Save as…</button>
        <label className="btn">Open file…<input type="file" accept=".json,.stl" className="sr-only" onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} /></label>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {list.map((p) => (
          <li key={p.id} className={`rounded-lg border p-2 ${p.id === current ? "border-mint/60" : "border-cyan/15"}`}>
            <button className="block w-full text-left" onClick={() => void loadProject(p).then(() => (close(), set({ launched: true })))}>
              {p.thumbnail ? <img src={p.thumbnail} alt="" className="mb-1 aspect-[8/5] w-full rounded object-cover" /> : <div className="mb-1 grid aspect-[8/5] w-full place-items-center rounded bg-void text-[#557d8e]">no preview</div>}
              <div className="truncate font-medium">{p.name}</div>
              <div className="text-[10px] text-[#7fa9ba]">{p.bodies.length} bodies · {new Date(p.updated).toLocaleString()}</div>
            </button>
            <div className="mt-1 flex gap-1">
              <button className="btn !min-h-6" onClick={() => void saveProject({ ...p, id: uid("prj"), name: `${p.name} copy`, updated: Date.now() }).then(refresh)}>Duplicate</button>
              <button className={`btn !min-h-6 ${armed === p.id ? "!border-danger !text-danger" : ""}`} onClick={() => (armed === p.id ? void deleteProject(p.id).then(refresh) : setArmed(p.id))}>{armed === p.id ? "Confirm delete" : "Delete"}</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- settings ---------- */
function Diagnostics() {
  const [, tick] = useState(0);
  const results = useStore((s) => s.results);
  const slice = useStore((s) => s.print.slice);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 600);
    return () => clearInterval(id);
  }, []);
  const s = viewport.current?.getStats();
  const mem = (performance as any).memory?.usedJSHeapSize;
  const last = Object.values(results).reduce((m, r) => Math.max(m, r.ms), 0);
  const rows: [string, string][] = [
    ["FPS", s ? s.fps.toFixed(0) : "—"],
    ["Frame submit", s ? `${s.frame.toFixed(1)} ms` : "—"],
    ["Triangles", s?.triangles.toLocaleString() ?? "—"],
    ["Draw calls", String(s?.calls ?? "—")],
    ["Hand inference", tracker ? `${tracker.inferenceMs.toFixed(1)} ms @ ${tracker.fps.toFixed(0)} Hz (${tracker.delegate})` : "camera off"],
    ["Speech latency", speechLatency() ? `${speechLatency()!.toFixed(0)} ms` : "not measured"],
    ["Slowest body build", last ? `${last.toFixed(0)} ms` : "—"],
    ["Slice time", slice ? `${slice.ms.toFixed(0)} ms` : "—"],
    ["JS heap", mem ? `${(mem / 1048576).toFixed(0)} MB` : "not exposed by browser"],
  ];
  return <dl className="grid grid-cols-2 font-mono text-[11px]" data-testid="diagnostics">{rows.map(([a, b]) => <div key={a} className="contents"><dt className="text-[#7fa9ba]">{a}</dt><dd>{b}</dd></div>)}</dl>;
}

function SettingsDialog() {
  const s = useStore((x) => x.settings);
  const display = useStore((x) => x.display);
  const check = (label: string, key: "effects" | "reducedMotion" | "highContrast" | "cameraBackground" | "thumbnail" | "muted" | "diagnostics") => (
    <label className="flex items-center gap-2"><input type="checkbox" checked={s[key]} onChange={(e) => (saveSettings({ [key]: e.target.checked }), key === "muted" && (audioSettings.muted = e.target.checked))} />{label}</label>
  );
  const range = (label: string, key: "skeletonOpacity" | "skeletonSize" | "sensitivity" | "volume", min: number, max: number) => (
    <label className="block">{label} <span className="font-mono text-[#7fa9ba]">{s[key].toFixed(2)}</span><input type="range" className="w-full accent-[#00e5ff]" min={min} max={max} step={0.05} value={s[key]} onChange={(e) => (saveSettings({ [key]: +e.target.value }), key === "volume" && ((audioSettings.volume = +e.target.value), play("select")))} /></label>
  );
  return (
    <div className="grid gap-4 text-xs sm:grid-cols-2">
      <div className="space-y-2">
        <h4 className="eyebrow">Display</h4>
        <div className="flex flex-wrap gap-1">
          {(["engineering", "holographic", "realistic"] as const).map((m) => <button key={m} className={`btn capitalize ${display.mode === m ? "btn-on" : ""}`} onClick={() => patch("display", { mode: m })}>{m}</button>)}
          <button className={`btn ${display.wireframe ? "btn-on" : ""}`} onClick={() => patch("display", { wireframe: !display.wireframe })}>Wireframe</button>
          <button className={`btn ${display.measurements ? "btn-on" : ""}`} onClick={() => patch("display", { measurements: !display.measurements })}>Dimensions</button>
          <button className={`btn ${display.spatial ? "btn-on" : ""}`} onClick={() => (patch("display", { spatial: !display.spatial }), close())}>Spatial Mode</button>
          <button className={`btn ${display.presentation ? "btn-on" : ""}`} onClick={() => (void runCommand(display.presentation ? "exit presentation mode" : "presentation mode", "typed"), close())}>Turntable</button>
          <button className="btn" disabled={get().project.bodies.length < 2} onClick={() => patch("display", { explode: display.explode ? 0 : 1 })}>Exploded view</button>
        </div>
        <label className="block">Quality
          <select className="field mt-1" value={s.quality} onChange={(e) => saveSettings({ quality: e.target.value as "auto" })}>
            <option value="auto">Auto</option><option value="performance">Performance</option><option value="balanced">Balanced</option><option value="cinematic">Cinematic</option>
          </select>
        </label>
        {check("Cinematic effects (bloom, glow)", "effects")}
        {check("Reduced motion", "reducedMotion")}
        {check("High contrast", "highContrast")}
        <h4 className="eyebrow pt-2">Sound</h4>
        {check("Mute interface sounds", "muted")}
        {range("Volume", "volume", 0, 1)}
      </div>
      <div className="space-y-2">
        <h4 className="eyebrow">Hands</h4>
        {range("Skeleton opacity", "skeletonOpacity", 0.2, 1)}
        {range("Skeleton size", "skeletonSize", 0.5, 2)}
        {range("Gesture sensitivity", "sensitivity", 0.3, 2)}
        <label className="block">Dominant hand
          <select className="field mt-1" value={s.dominant} onChange={(e) => saveSettings({ dominant: e.target.value as "Right" })}><option>Right</option><option>Left</option></select>
        </label>
        {check("Camera as faint background", "cameraBackground")}
        {check("Show camera thumbnail", "thumbnail")}
        <div className="flex gap-1">
          <button className="btn" onClick={() => set({ dialog: "calibration" })}>Calibrate hand…</button>
          <button className="btn" onClick={() => saveSettings({ pinchOn: DEFAULT_SETTINGS.pinchOn, pinchOff: DEFAULT_SETTINGS.pinchOff, bounds: DEFAULT_SETTINGS.bounds })}>Reset calibration</button>
        </div>
        <h4 className="eyebrow pt-2">Speech engine</h4>
        <select className="field" aria-label="Speech engine" value={s.speechEngine} onChange={(e) => saveSettings({ speechEngine: e.target.value as "vosk" })}>
          <option value="vosk">Local Vosk (on-device, ≈41 MB first use)</option>
          <option value="browser">Browser service (may send audio to a vendor)</option>
        </select>
        <p className="text-[10px] text-[#557d8e]">Restart the microphone to apply.</p>
      </div>
      <div className="sm:col-span-2">
        {check("Developer diagnostics (measured values)", "diagnostics")}
        {s.diagnostics && <div className="mt-2 rounded border border-cyan/15 p-2"><Diagnostics /></div>}
      </div>
    </div>
  );
}

/* ---------- command reference ---------- */
const COMMANDS: [string, string[]][] = [
  ["Create", ["create a cube", "create a 50 millimeter cube", "create a box 80 by 50 by 20", "create a cylinder diameter 30 height 60", "create a sphere", "create a cone", "create a torus", "create a hollow cylinder", "create a rectangular plate"]],
  ["Select", ["select the cube", "select the last object", "select the top face", "select the front face", "select all edges", "select the vertical edges", "select all objects", "deselect"]],
  ["Transform", ["move", "move it up 10 millimeters", "move along x", "lock the z axis", "rotate 45 degrees around z", "scale", "make it twice as tall", "set width to 80 millimeters", "center the object", "place it on the floor", "reset rotation"]],
  ["Model", ["extrude this face by 10 millimeters", "push this face inward", "round the corners", "round the vertical edges", "set fillet radius to 3", "chamfer this edge", "create a hole", "make a 12 millimeter hole in the center", "cut through", "make it hollow", "set wall thickness to 2 millimeters", "merge these objects", "subtract the second object", "intersect", "duplicate", "mirror across x", "create a linear pattern", "create a circular pattern"]],
  ["Inspect", ["show measurements", "hide measurements", "show wireframe", "show me inside", "enable section view", "measure this edge", "show volume", "show surface area", "front view", "top view", "isometric view", "focus on selection"]],
  ["Control", ["precision mode", "enable snapping", "disable snapping", "confirm", "cancel", "stop", "undo", "redo", "delete selected", "save project"]],
  ["Print", ["prepare for printing", "check printability", "place on the print bed", "slice at 0.2 millimeters", "show layer 100", "next layer", "previous layer", "start print simulation", "pause simulation", "export stl"]],
];

function HelpDialog() {
  const tool = useStore((s) => s.tool);
  const [q, setQ] = useState("");
  return (
    <div className="text-xs">
      <input className="field mb-2" placeholder="Search commands…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search commands" />
      <p className="mb-3 rounded border border-cyan/20 p-2 text-[#9fc4d2]">
        <b className="text-ice">Current tool: {tool}.</b> {tool === "move" ? "Pinch or drag an object; lock axes with “lock the z axis”." : tool === "rotate" ? "Drag horizontally or twist your wrist; two hands turn around Z." : tool === "scale" ? "Drag up/down, or pinch with both hands and separate." : "Point to hover, pinch to select, pinch empty space to orbit, two pinches to zoom."} Open palm = release. Hold a fist = freeze. Keys: V G R S E tools · / command · Enter confirm · Esc cancel · Space talk · Ctrl+Z/Y.
      </p>
      <p className="order-last mb-3 text-[10px] text-[#557d8e]">Includes Open CASCADE Technology (LGPL-2.1) via replicad, three.js, React, Zustand (MIT), Clipper (BSL-1.0), MediaPipe and Vosk (Apache-2.0). Full notices: docs/THIRD_PARTY_NOTICES.md in the source archive.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {COMMANDS.map(([group, list]) => {
          const hits = list.filter((c) => c.includes(q.toLowerCase()));
          return hits.length ? (
            <div key={group}>
              <h4 className="eyebrow mb-1">{group}</h4>
              <ul>{hits.map((c) => <li key={c}><button className="w-full rounded px-1.5 py-0.5 text-left hover:bg-cyan/10" onClick={() => (close(), void runCommand(c, "typed"))}>“{c}”</button></li>)}</ul>
            </div>
          ) : null;
        })}
      </div>
    </div>
  );
}

function TemplatesDialog() {
  const [id, setId] = useState(TEMPLATES[0].id);
  const [values, setValues] = useState<Record<string, number>>({});
  const t = TEMPLATES.find((x) => x.id === id)!;
  return (
    <div className="grid gap-4 text-xs sm:grid-cols-[1fr_1fr]">
      <ul className="space-y-1">
        {TEMPLATES.map((x) => (
          <li key={x.id}><button className={`w-full rounded-md border px-2 py-1.5 text-left ${x.id === id ? "border-mint/60 bg-mint/10" : "border-cyan/15"}`} onClick={() => (setId(x.id), setValues({}))}><b>{x.title}</b><div className="text-[10.5px] text-[#7fa9ba]">{x.blurb}</div></button></li>
        ))}
      </ul>
      <div>
        <div className="grid grid-cols-2 gap-2">
          {t.fields.map(([k, label, def]) => <label key={k}>{label}<input type="number" step="0.5" className="field mt-0.5" value={values[k] ?? def} onChange={(e) => setValues({ ...values, [k]: +e.target.value })} /></label>)}
        </div>
        <button className="btn btn-primary mt-3 w-full" onClick={async () => {
          const bodies = buildTemplate(id, values);
          if (await commit(`Template: ${t.title}`, (p) => p.bodies.push(...bodies))) {
            selectBody(bodies[0].id);
            set({ view: { name: "iso", n: get().view.n + 1 }, dialog: null });
          }
        }}>Add to scene</button>
      </div>
    </div>
  );
}

/* ---------- devices and calibration ---------- */
function DevicesDialog() {
  const camera = useStore((s) => s.camera);
  const mic = useStore((s) => s.mic);
  return (
    <div className="space-y-3 text-xs">
      <p className="text-[#9fc4d2]">Both are optional and independent. Camera frames are analysed on this device and never stored or uploaded. The default speech engine also runs locally. Each asks your browser for permission only when you press Enable.</p>
      {([["Camera · hand tracking", camera, () => void enableCamera()], ["Microphone · voice", mic, () => void enableMic()]] as const).map(([title, st, on]) => (
        <div key={title} className="flex items-center gap-3 rounded-lg border border-cyan/15 p-3">
          <div className="min-w-0 flex-1"><b>{title}</b><div className={st.status === "error" ? "text-danger" : "text-[#7fa9ba]"}>{st.detail || (st.status === "on" ? "Active" : "Off")}</div></div>
          <button className="btn btn-primary" disabled={st.status === "on" || st.status === "starting"} onClick={on}>{st.status === "on" ? "Enabled" : "Enable"}</button>
        </div>
      ))}
      <p className="text-[10.5px] text-[#557d8e]">First use downloads the hand model (≈8 MB) and vision runtime, and the speech model (≈41 MB), unless self-hosted. Sandboxed previews may block devices: open the app in its own HTTPS tab.</p>
      <div className="flex flex-wrap gap-2">
        <a className="btn" href={location.href} target="_blank" rel="noreferrer">Open in new tab ↗</a>
        {camera.status === "on" && <button className="btn" onClick={() => void switchCamera()}>Switch camera</button>}
        <button className="btn" onClick={() => set({ dialog: "calibration" })}>Calibrate hand</button>
        <button className="btn" onClick={() => (enableRehearsal(), close())}>Rehearse without camera</button>
        <button className="btn" onClick={close}>Continue without devices</button>
      </div>
    </div>
  );
}

const STEPS = [
  "Show an open palm and hold it still.",
  "Pinch thumb and index finger together, and hold.",
  "Move your hand as far left and right as is comfortable.",
  "Move your hand as high and low as is comfortable.",
];

function CalibrationDialog() {
  const camera = useStore((s) => s.camera);
  const [step, setStep] = useState(0);
  const [info, setInfo] = useState("");
  const [progress, setProgress] = useState(0);
  const data = useRef({ open: 0, pinch: [] as number[], xs: [] as number[], ys: [] as number[], hand: "" });
  useEffect(() => {
    if (camera.status !== "on" || step >= 4) return;
    let count = 0;
    const id = setInterval(() => {
      const h = engine.hands[0];
      const raw = lastFrame.raw[0];
      if (!h || !raw || performance.now() - lastFrame.at > 300) return setInfo("Looking for your hand…");
      const d = data.current;
      const wrist = raw.landmarks[9];
      if (step === 0) {
        if (h.pose !== "open") return setInfo("Open all fingers");
        d.open = h.pinchRatio;
        d.hand = h.handedness;
        setInfo(`${h.handedness} hand, scale ${(h.size * 100).toFixed(0)}`);
        count += 4;
      } else if (step === 1) {
        if (h.pinchRatio > 0.55) return setInfo("Bring the fingertips together");
        d.pinch.push(h.pinchRatio);
        setInfo(`Pinch distance ${h.pinchRatio.toFixed(2)}`);
        count += 4;
      } else if (step === 2) {
        d.xs.push(1 - wrist.x);
        const span = Math.max(...d.xs) - Math.min(...d.xs);
        setInfo(`Horizontal range ${(span * 100).toFixed(0)}%`);
        count += span > 0.3 ? 3 : 0;
      } else {
        d.ys.push(wrist.y);
        const span = Math.max(...d.ys) - Math.min(...d.ys);
        setInfo(`Vertical range ${(span * 100).toFixed(0)}%`);
        count += span > 0.25 ? 3 : 0;
      }
      setProgress(Math.min(100, count));
      if (count >= 100) {
        clearInterval(id);
        play("confirm");
        setProgress(0);
        setStep(step + 1);
      }
    }, 80);
    return () => clearInterval(id);
  }, [camera.status, step]);
  useEffect(() => {
    if (step !== 4) return;
    const d = data.current;
    const sorted = [...d.pinch].sort((a, b) => a - b);
    const pinchOn = Math.max(0.2, Math.min(0.42, (sorted[Math.floor(sorted.length * 0.8)] ?? 0.2) + 0.1));
    const clamp = (v: number) => Math.max(0.02, Math.min(0.98, v));
    saveSettings({
      pinchOn,
      pinchOff: pinchOn + 0.18,
      dominant: d.hand === "Left" ? "Left" : "Right",
      bounds: { x0: clamp(Math.min(...d.xs)), x1: clamp(Math.max(...d.xs)), y0: clamp(Math.min(...d.ys) - 0.08), y1: clamp(Math.max(...d.ys)) },
    });
  }, [step]);
  if (camera.status !== "on")
    return (
      <div className="space-y-3 text-xs">
        <p>Calibration needs the camera. {camera.detail}</p>
        <button className="btn btn-primary" onClick={() => void enableCamera()} disabled={camera.status === "starting"}>Enable camera</button>
        <button className="btn ml-2" onClick={close}>Skip</button>
      </div>
    );
  return (
    <div className="space-y-3 text-sm">
      {step < 4 ? (
        <>
          <div className="eyebrow">Step {step + 1} of 4</div>
          <p>{STEPS[step]}</p>
          <progress className="h-2 w-full accent-[#42ffd1]" max={100} value={progress} />
          <p className="font-mono text-xs text-mint">{info}</p>
          <button className="btn" onClick={() => setStep(step + 1 === 4 ? 4 : step + 1)}>Skip step</button>
          <button className="btn ml-2" onClick={close}>Skip calibration</button>
        </>
      ) : (
        <>
          <p className="text-mint">✓ Calibration saved on this device (thresholds and comfort area only, never images).</p>
          <button className="btn" onClick={() => (data.current = { open: 0, pinch: [], xs: [], ys: [], hand: "" }, setStep(0))}>Repeat</button>
          <button className="btn btn-primary ml-2" onClick={close}>Done</button>
        </>
      )}
    </div>
  );
}

/* ---------- guided challenge: checks real model state ---------- */
const CHALLENGE: { text: string; command: string; done: () => boolean }[] = [
  { text: "Create an 80 × 50 × 10 mm box", command: "create a box 80 by 50 by 10", done: () => get().project.bodies.some((b) => b.params.width === 80 && b.params.depth === 50 && b.params.height === 10) },
  { text: "Round the vertical edges to 3 mm", command: "fillet the vertical edges 3", done: () => get().project.bodies.some((b) => b.features.some((f) => f.type === "fillet")) },
  { text: "Select the top face and drill a 12 mm hole", command: "create a 12 millimeter hole in the center", done: () => get().project.bodies.some((b) => b.features.some((f) => f.type === "hole")) },
  { text: "Look inside with a section view", command: "show me inside", done: () => get().section.on },
  { text: "Slice it for printing at 0.2 mm", command: "slice at 0.2 millimeters", done: () => !!get().print.slice },
  { text: "Export the STL", command: "export stl", done: () => get().log.some((l) => l.ok && /STL exported/.test(l.text)) },
];

export function TutorialCard() {
  const dialog = useStore((s) => s.dialog);
  const [step, setStep] = useState(0);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (dialog === "tutorial") (setOn(true), setStep(0), set({ dialog: null }));
  }, [dialog]);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => {
      setStep((n) => (n < CHALLENGE.length && CHALLENGE[n].done() ? (play("done"), n + 1) : n));
    }, 400);
    return () => clearInterval(id);
  }, [on]);
  if (!on) return null;
  const c = CHALLENGE[step];
  return (
    <div className="panel rise fixed left-2 top-14 z-40 w-64 rounded-lg p-3 text-xs md:left-[76px]">
      <div className="flex justify-between"><span className="eyebrow !text-mint">Design challenge {Math.min(step + 1, CHALLENGE.length)}/{CHALLENGE.length}</span><button onClick={() => setOn(false)} aria-label="Close tutorial">✕</button></div>
      {c ? (
        <>
          <p className="mt-1.5 text-[13px]">{c.text}</p>
          <p className="mt-1 text-[#7fa9ba]">Say or type: “{c.command}”. With hands: point, pinch and drag.</p>
          <div className="mt-2 flex gap-1">
            <button className="btn btn-primary" onClick={() => void runCommand(c.command, "typed")}>Do it for me</button>
            <button className="btn" onClick={() => setStep(step + 1)}>Skip</button>
          </div>
        </>
      ) : <p className="mt-2 text-mint">You built a real printable bracket plate. ✓</p>}
    </div>
  );
}

function MacrosDialog() {
  const macros = useStore((s) => s.project.macros);
  const recording = useStore((s) => s.recording);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const update = (m: typeof macros) => (set((s) => ({ project: { ...s.project, macros: m } })), void persist());
  return (
    <div className="space-y-3 text-xs">
      <p className="text-[#9fc4d2]">Record a sequence of commands, then edit the numbers before replaying. Every line goes through the same validated parser.</p>
      {recording ? (
        <div className="rounded border border-danger/50 p-2">
          <b className="text-danger">Recording {recording.length} command(s)</b>
          <pre className="my-1 whitespace-pre-wrap font-mono text-[11px]">{recording.join("\n") || "Run some commands…"}</pre>
          <button className="btn btn-primary" disabled={!recording.length} onClick={() => (update([...macros, { name: `Macro ${macros.length + 1}`, commands: recording }]), set({ recording: null }))}>Save macro</button>
          <button className="btn ml-1" onClick={() => set({ recording: null })}>Discard</button>
          <button className="btn ml-1" onClick={close}>Keep recording</button>
        </div>
      ) : <button className="btn btn-primary" onClick={() => (set({ recording: [] }), close())}>● Start recording</button>}
      {macros.map((m, i) => (
        <div key={i} className="rounded border border-cyan/15 p-2">
          <b>{m.name}</b>
          <textarea className="field mt-1" rows={Math.min(8, m.commands.length + 1)} value={drafts[i] ?? m.commands.join("\n")} onChange={(e) => setDrafts({ ...drafts, [i]: e.target.value })} aria-label={`${m.name} commands`} />
          <div className="mt-1 flex gap-1">
            <button className="btn btn-primary" onClick={async () => { close(); for (const line of (drafts[i] ?? m.commands.join("\n")).split("\n").filter((l) => l.trim())) if (!(await runCommand(line.trim(), "typed"))) break; }}>Run</button>
            <button className="btn" onClick={() => update(macros.map((x, k) => (k === i ? { ...x, commands: (drafts[i] ?? x.commands.join("\n")).split("\n").filter(Boolean) } : x)))}>Save edits</button>
            <button className="btn" onClick={() => update(macros.filter((_, k) => k !== i))}>Delete</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function ConsentDialog() {
  return (
    <div className="space-y-3 text-xs">
      <p className="text-warn">The browser’s speech service may send your microphone audio to the browser vendor’s servers for processing.</p>
      <p>The local Vosk engine keeps audio on this device.</p>
      <button className="btn btn-primary" onClick={() => (close(), void enableMic(true))}>I agree — use browser service</button>
      <button className="btn ml-2" onClick={() => (saveSettings({ speechEngine: "vosk" }), close(), void enableMic())}>Use local engine instead</button>
    </div>
  );
}

const TITLES: Record<string, string> = { export: "Export & import", projects: "Projects", settings: "Settings", help: "Command reference", templates: "Engineering templates", devices: "Camera & microphone", calibration: "Hand calibration", sketch: "Sketch profile", macros: "Voice macros", "speech-consent": "Before using browser speech" };

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [dialog]);
  if (!dialog || dialog === "tutorial") return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-void/70 p-3 backdrop-blur-sm" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={TITLES[dialog]} className="panel rise max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl p-4 shadow-2xl outline-none">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-lg tracking-wide">{TITLES[dialog]}</h2>
          <button className="btn" onClick={close} aria-label="Close dialog">✕</button>
        </div>
        {dialog === "export" && <ExportDialog />}
        {dialog === "projects" && <ProjectsDialog />}
        {dialog === "settings" && <SettingsDialog />}
        {dialog === "help" && <HelpDialog />}
        {dialog === "templates" && <TemplatesDialog />}
        {dialog === "devices" && <DevicesDialog />}
        {dialog === "calibration" && <CalibrationDialog />}
        {dialog === "sketch" && <SketchPad onClose={close} />}
        {dialog === "macros" && <MacrosDialog />}
        {dialog === "speech-consent" && <ConsentDialog />}
      </div>
    </div>
  );
}
