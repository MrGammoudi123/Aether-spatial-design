/** Right-hand inspector: scene, properties, feature history; print settings in Print Studio. */
import { useEffect, useState } from "react";
import { useStore, set, patch } from "../state/store";
import { act, edit, selectBody, featureValue, withValue } from "../core/commands";
import { commit, modelSignature, scheduleSave, worldBounds } from "../core/model";
import { placeOnBed, runAnalysis, runSlice } from "../core/print";
import { weld, surfaceArea, signedVolume } from "../geometry/mesh";
import { round } from "../geometry/math";
import { DEFAULT_PRINT, type Body, type Feature, type MaterialName, type PrintProfile, type Vec3 } from "../types";

export function Num({ value, onCommit, label, suffix, step = 1, disabled }: { value: number; onCommit: (n: number) => void; label: string; suffix?: string; step?: number; disabled?: boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(round(value, 3))), [value]);
  const apply = () => {
    const n = parseFloat(text);
    if (Number.isFinite(n) && Math.abs(n - value) > 1e-6) onCommit(n);
    else setText(String(round(value, 3)));
  };
  return (
    <label className="block min-w-0 text-[10.5px] text-[#7fa9ba]">
      {label}{suffix && <span className="opacity-60"> {suffix}</span>}
      <input className="field" type="number" step={step} disabled={disabled} value={text} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), apply())} />
    </label>
  );
}

const Section = ({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) => (
  <section className="border-b border-cyan/10 px-3 py-3">
    <div className="mb-2 flex items-center justify-between">
      <h3 className="eyebrow">{title}</h3>
      {right}
    </div>
    {children}
  </section>
);

function FeatureRow({ body, f, index, error }: { body: Body; f: Feature; index: number; error?: string }) {
  const label: Record<Feature["type"], string> = { fillet: "Fillet", chamfer: "Chamfer", extrude: "Face offset", hole: "Hole", shell: "Hollow", sketch: "Sketch", boolean: "Boolean", mirror: "Mirror" };
  const detail = f.type === "boolean" ? `${f.op} · ${f.tool.name}` : f.type === "mirror" ? `across ${f.axis.toUpperCase()}` : f.type === "fillet" || f.type === "chamfer" ? `${f.edges.mode} edges` : "face" in f ? `${f.face.name ?? "picked"} face` : "";
  const change = (patchFeature: (x: Feature) => Feature) => edit(`Edit ${f.type}`, body.id, (b) => (b.features[index] = patchFeature(b.features[index])), [f.id]);
  const editable = f.type !== "boolean" && f.type !== "mirror";
  return (
    <li className={`rounded-md border p-2 ${error ? "border-danger/70 bg-danger/10" : "border-cyan/15 bg-void/50"}`}>
      <div className="flex items-center gap-2 text-xs">
        <span className="font-mono text-[#557d8e]">{index + 1}</span>
        <span className="font-medium">{label[f.type]}</span>
        <span className="truncate text-[10.5px] text-[#7fa9ba]">{detail}</span>
        <button className="ml-auto text-[#7fa9ba] hover:text-danger" aria-label={`Remove ${label[f.type]}`} onClick={() => edit(`Remove ${f.type}`, body.id, (b) => b.features.splice(index, 1))}>✕</button>
      </div>
      {editable && (
        <div className="mt-1 grid grid-cols-3 gap-1.5">
          <Num label={f.type === "hole" ? "Ø mm" : f.type === "sketch" ? "depth mm" : "mm"} value={featureValue(f)} step={0.5} onCommit={(n) => change((x) => withValue(x, n))} />
          {f.type === "hole" && (
            <>
              <Num label="offset u" value={f.u} onCommit={(n) => change((x) => ({ ...x, u: n }) as Feature)} />
              <Num label="offset v" value={f.v} onCommit={(n) => change((x) => ({ ...x, v: n }) as Feature)} />
              <Num label="depth (0=thru)" value={f.depth ?? 0} onCommit={(n) => change((x) => ({ ...x, depth: n > 0 ? n : null }) as Feature)} />
            </>
          )}
        </div>
      )}
      {f.type === "boolean" && (
        <div className="mt-1 grid grid-cols-3 gap-1.5">
          {Object.entries(f.tool.params).map(([k, v]) => <Num key={k} label={`tool ${k}`} value={v} onCommit={(n) => change((x) => (x.type === "boolean" ? { ...x, tool: { ...x.tool, params: { ...x.tool.params, [k]: n } } } : x))} />)}
          {[0, 1, 2].map((k) => <Num key={k} label={`tool ${"XYZ"[k]}`} value={f.tool.position[k]} onCommit={(n) => change((x) => (x.type === "boolean" ? { ...x, tool: { ...x.tool, position: x.tool.position.map((p, i) => (i === k ? n : p)) as Vec3 } } : x))} />)}
        </div>
      )}
      {error && <p className="mt-1 text-[10.5px] text-danger">⚠ Needs repair: {error}</p>}
    </li>
  );
}

function ModelInspector() {
  const project = useStore((s) => s.project);
  const results = useStore((s) => s.results);
  const selection = useStore((s) => s.selection);
  const body = project.bodies.find((b) => b.id === selection[selection.length - 1]);
  const res = body && results[body.id];
  const unit = project.displayUnit;
  const k = unit === "mm" ? 1 : unit === "cm" ? 10 : 25.4;
  const wb = body && res ? worldBounds(body) : null;
  return (
    <>
      <Section title={`Scene · ${project.bodies.length}`}>
        {!project.bodies.length && <p className="text-xs text-[#7fa9ba]">No objects yet.</p>}
        <ul className="max-h-40 space-y-0.5 overflow-y-auto">
          {project.bodies.map((b) => (
            <li key={b.id}>
              <button className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs ${selection.includes(b.id) ? "bg-mint/10 text-mint" : "hover:bg-white/5"}`} onClick={(e) => selectBody(b.id, e.shiftKey || e.ctrlKey || e.metaKey)}>
                <span className="opacity-60">◇</span>
                <span className="truncate">{b.name}</span>
                <span className="ml-auto text-[10px] text-[#557d8e]">{b.features.length ? `${b.features.length} feat.` : b.type}</span>
                {!!results[b.id]?.errors.length && <span className="text-danger">⚠</span>}
              </button>
            </li>
          ))}
        </ul>
      </Section>
      {body && res && wb ? (
        <>
          <Section title="Selected">
            <input className="field mb-2" aria-label="Object name" defaultValue={body.name} key={body.id + body.name} maxLength={60} onBlur={(e) => e.target.value && e.target.value !== body.name && edit("Rename", body.id, (b) => (b.name = e.target.value))} />
            <div className="grid grid-cols-3 gap-1.5">
              {Object.entries(body.params).map(([key, v]) => (
                <Num key={key} label={key === "diameter" ? "Ø" : key} suffix="mm" value={v} disabled={body.type === "mesh"} onCommit={(n) => edit(`Set ${key}`, body.id, (b) => (b.params[key] = n))} />
              ))}
            </div>
            {body.type === "mesh" && <p className="mt-1 text-[10.5px] text-warn">Imported mesh: not parametric. Transform, section, slice and export only.</p>}
          </Section>
          <Section title="Position · rotation">
            <div className="grid grid-cols-3 gap-1.5">
              {[0, 1, 2].map((i) => <Num key={i} label={"XYZ"[i]} suffix="mm" value={body.position[i]} onCommit={(n) => edit("Move", body.id, (b) => (b.position[i] = n))} />)}
              {[0, 1, 2].map((i) => <Num key={i} label={`R${"XYZ"[i]}`} suffix="°" step={5} value={body.rotation[i]} onCommit={(n) => edit("Rotate", body.id, (b) => (b.rotation[i] = n))} />)}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              <button className="btn !min-h-6" onClick={() => act({ intent: "align", mode: "floor" })}>On floor</button>
              <button className="btn !min-h-6" onClick={() => act({ intent: "align", mode: "center" })}>Center</button>
              <button className="btn !min-h-6" onClick={() => act({ intent: "scale", factor: 1.1 })}>+10%</button>
              <button className="btn !min-h-6" onClick={() => act({ intent: "scale", factor: 1 / 1.1 })}>−10%</button>
              <button className="btn !min-h-6 !text-danger" onClick={() => act({ intent: "control", action: "delete" })}>Delete</button>
            </div>
          </Section>
          <Section
            title={res.meshBased ? "Measurements · mesh estimate" : "Measurements · exact CAD"}
            right={
              <select className="field !w-16" aria-label="Display units" value={unit} onChange={(e) => (set((s) => ({ project: { ...s.project, displayUnit: e.target.value as "mm" } })), scheduleSave())}>
                <option>mm</option><option>cm</option><option>in</option>
              </select>
            }
          >
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11.5px] [&_dt]:text-[#7fa9ba] [&_dd]:text-right [&_dd]:font-mono" data-testid="measurements">
              <dt>Bounds W×D×H</dt><dd>{[0, 1, 2].map((i) => round((wb.max[i] - wb.min[i]) / k, unit === "mm" ? 2 : 3)).join(" × ")}</dd>
              <dt>Volume</dt><dd data-testid="volume">{round(res.volume, 2)} mm³</dd>
              <dt>Surface area</dt><dd>{round(res.area, 2)} mm²</dd>
              <dt>Mass (solid)</dt><dd>{round((res.volume / 1000) * project.density, 2)} g</dd>
              <dt>Density g/cm³</dt>
              <dd><input className="field !w-20 !py-0 text-right" type="number" step="0.01" min="0.1" aria-label="Material density" value={project.density} onChange={(e) => (set((s) => ({ project: { ...s.project, density: Math.max(0.1, +e.target.value || 1) } })), scheduleSave())} /></dd>
              <dt>Solid check</dt><dd className={res.valid ? "text-mint" : "text-danger"}>{res.meshBased ? "not evaluated" : res.valid ? `valid · ${res.solids} solid` : "invalid"}</dd>
              {res.meshBased && <><dt>Mesh area</dt><dd>{round(surfaceArea(weld(res.positions, res.indices)), 1)}</dd><dt>Signed vol.</dt><dd>{round(signedVolume(weld(res.positions, res.indices)), 1)}</dd></>}
              {res.edges.filter((e) => e.radius).length > 0 && <><dt>Circle radii</dt><dd>{[...new Set(res.edges.filter((e) => e.radius).map((e) => round(e.radius!, 2)))].slice(0, 5).join(", ")} mm</dd></>}
            </dl>
          </Section>
          <Section title="Material">
            <div className="flex gap-2">
              {(["ceramic", "titanium", "cyan", "graphite", "amber"] as MaterialName[]).map((m) => (
                <button key={m} title={m === "titanium" ? "brushed titanium" : m} aria-label={m} className={`h-6 w-6 rounded-full border-2 ${body.material === m ? "border-mint" : "border-transparent"}`} style={{ background: { ceramic: "#c8dbe6", titanium: "linear-gradient(135deg,#d2d9e0,#6f7a88)", cyan: "#2bb7cc", graphite: "#566272", amber: "#e0a458" }[m] }} onClick={() => commit("Material", (p) => (p.bodies.find((b) => b.id === body.id)!.material = m))} />
              ))}
            </div>
          </Section>
          <Section title="Feature history">
            <div className="mb-1.5 rounded-md border border-cyan/15 bg-void/50 p-2 text-xs"><span className="font-mono text-[#557d8e]">0</span> <span className="ml-1 font-medium capitalize">{body.type}</span> <span className="text-[10.5px] text-[#7fa9ba]">base primitive</span></div>
            <ol className="space-y-1.5">
              {body.features.map((f, i) => <FeatureRow key={f.id} body={body} f={f} index={i} error={res.errors.find((e) => e.featureId === f.id)?.message} />)}
            </ol>
          </Section>
        </>
      ) : (
        <p className="p-4 text-xs text-[#7fa9ba]">Click, pinch or say “select…” to inspect an object.</p>
      )}
    </>
  );
}

function PrintInspector() {
  const project = useStore((s) => s.project);
  const print = useStore((s) => s.print);
  const p = project.print;
  const update = (v: Partial<PrintProfile>) => {
    set((s) => ({ project: { ...s.project, print: { ...s.project.print, ...v } } }));
    patch("print", { slice: null, analysis: null, stale: !!print.slice, playing: false, sim: false });
    scheduleSave();
  };
  const slice = print.slice && print.slice.sig === modelSignature(project) ? print.slice : null;
  const num = (label: string, key: "nozzle" | "layerHeight" | "filament" | "walls" | "topBottomLayers" | "infill" | "printSpeed" | "travelSpeed", min: number, max: number, step: number) => (
    <Num label={label} value={p[key]} step={step} onCommit={(n) => update({ [key]: Math.max(min, Math.min(max, n)) })} />
  );
  const color = { passed: "text-mint", warning: "text-warn", failed: "text-danger", "not evaluated": "text-[#7fa9ba]" };
  return (
    <>
      <Section title="Print Studio" right={<button className="btn !min-h-6" onClick={() => act({ intent: "print", action: "exit" })}>Back to model</button>}>
        <div className="grid grid-cols-2 gap-1.5">
          <button className="btn" onClick={() => void placeOnBed()}>Place on bed</button>
          <button className="btn" onClick={() => act({ intent: "align", mode: "center" })}>Center selected</button>
          <button className="btn" onClick={() => act({ intent: "rotate", angle: 90, axis: "x" })}>Rotate X 90°</button>
          <button className="btn" onClick={() => act({ intent: "rotate", angle: 90, axis: "y" })}>Rotate Y 90°</button>
          <button className="btn" onClick={() => act({ intent: "print", action: "check" })}>Check printability</button>
          <button className="btn btn-primary" onClick={() => act({ intent: "print", action: "slice" })}>Slice</button>
        </div>
      </Section>
      <Section title={`Profile · ${p.name}`} right={<button className="btn !min-h-6" onClick={() => update({ ...DEFAULT_PRINT, bed: [...DEFAULT_PRINT.bed] })}>Defaults</button>}>
        <div className="grid grid-cols-3 gap-1.5">
          {[0, 1, 2].map((i) => <Num key={i} label={`bed ${"XYZ"[i]}`} value={p.bed[i]} onCommit={(n) => update({ bed: p.bed.map((v, k) => (k === i ? Math.max(10, Math.min(1000, n)) : v)) as Vec3 })} />)}
          {num("nozzle mm", "nozzle", 0.1, 2, 0.05)}
          {num("layer mm", "layerHeight", 0.04, 2, 0.04)}
          {num("filament Ø", "filament", 1, 4, 0.05)}
          {num("walls", "walls", 0, 10, 1)}
          {num("top/bottom", "topBottomLayers", 0, 20, 1)}
          {num("infill %", "infill", 0, 100, 5)}
          {num("print mm/s", "printSpeed", 5, 500, 5)}
          {num("travel mm/s", "travelSpeed", 5, 800, 10)}
          <label className="text-[10.5px] text-[#7fa9ba]">pattern
            <select className="field" value={p.infillPattern} onChange={(e) => update({ infillPattern: e.target.value as "lines" })}>
              <option value="lines">lines</option><option value="grid">grid</option>
            </select>
          </label>
        </div>
        <p className="mt-1.5 text-[10px] text-[#557d8e]">Editable example values, not a calibrated machine profile.</p>
      </Section>
      <Section title="Printability" right={<button className="btn !min-h-6" onClick={() => void runAnalysis()}>Run</button>}>
        {!print.analysis ? <p className="text-xs text-[#7fa9ba]">Not evaluated.</p> : (
          <ul className="space-y-1" data-testid="analysis">
            {print.analysis.checks.map((c) => (
              <li key={c.id} className="text-[11px]">
                <div className="flex justify-between gap-2"><span>{c.label}</span><span className={`font-mono uppercase ${color[c.status]}`}>{c.status}</span></div>
                <div className="text-[10px] text-[#6a95a7]">{c.detail}</div>
              </li>
            ))}
            <li className="text-[10px] text-[#557d8e]">Red highlight: overhang. Amber: thin-wall samples.</li>
          </ul>
        )}
      </Section>
      <Section title="Slice results">
        {!slice ? <p className="text-xs text-[#7fa9ba]">{print.stale ? "Stale results discarded — slice again." : "Not sliced."}</p> : (
          <>
            <dl className="grid grid-cols-2 gap-y-1 text-[11.5px] [&_dt]:text-[#7fa9ba] [&_dd]:text-right [&_dd]:font-mono" data-testid="slice-stats">
              <dt>Layers</dt><dd>{slice.layers.length}</dd>
              <dt>Model height</dt><dd>{round(slice.height, 2)} mm</dd>
              <dt>Est. filament</dt><dd>{round(slice.filamentMm / 1000, 2)} m</dd>
              <dt>Est. mass</dt><dd>{round(slice.grams, 1)} g</dd>
              <dt>Est. motion time</dt><dd>{Math.floor(slice.seconds / 3600)} h {Math.round((slice.seconds % 3600) / 60)} min</dd>
              <dt>Open contours</dt><dd className={slice.openContours ? "text-danger" : "text-mint"}>{slice.openContours}</dd>
              <dt>Computed in</dt><dd>{Math.round(slice.ms)} ms</dd>
            </dl>
            {slice.thinLayers > 0 && <p className="mt-1 text-[10.5px] text-warn">{slice.thinLayers} layer(s) contain features narrower than the nozzle that receive no wall path.</p>}
            <p className="mt-1.5 text-[10px] text-[#557d8e]">Estimates: path length × line width × layer height at constant speeds. No acceleration, retraction, heating or supports. No G-code is generated.</p>
          </>
        )}
        <button className="btn mt-2 w-full" onClick={() => void runSlice().catch(() => {})}>Re-slice</button>
      </Section>
    </>
  );
}

export function Inspector() {
  const printOn = useStore((s) => s.print.on);
  const [open, setOpen] = useState(() => window.innerWidth >= 1000);
  // collapse automatically when the window becomes narrow (rotation, resize)
  useEffect(() => {
    let wide = window.innerWidth >= 1000;
    const resize = () => {
      const now = window.innerWidth >= 1000;
      if (now !== wide) setOpen((wide = now));
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    if (printOn && window.innerWidth >= 768) setOpen(true);
  }, [printOn]);
  return (
    <>
      <button className="btn absolute right-2 top-32 z-30 !px-2 md:top-36" style={open ? { display: "none" } : undefined} onClick={() => setOpen(true)} aria-label="Open inspector">⟨ Inspector</button>
      {open && (
        <aside className="panel absolute bottom-0 right-0 top-0 z-30 w-[min(300px,86vw)] overflow-y-auto !border-y-0 !border-r-0 lg:static lg:shrink-0" aria-label="Inspector">
          <button className="sticky top-0 z-10 flex w-full items-center justify-between border-b border-cyan/10 bg-deep px-3 py-1.5 text-[11px] text-[#7fa9ba]" onClick={() => setOpen(false)}>
            <span>Inspector</span><span>collapse ⟩</span>
          </button>
          {printOn ? <PrintInspector /> : <ModelInspector />}
        </aside>
      )}
    </>
  );
}
