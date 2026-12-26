/** The 3D workspace: viewport, pointer/touch input, hand skeleton overlay and contextual controls. */
import { useEffect, useRef, useState } from "react";
import { Viewport, viewport } from "../rendering/Viewport";
import { useStore, patch, get, set, saveSettings } from "../state/store";
import { beginSession, endSession, sessionActive, updateSession, cancelSession, addSketch } from "../core/session";
import { engine, tracker, lastFrame, rehearsalPointer, feed } from "../core/devices";
import { confirmPending, cancelAll, featureValue, previewPending, withValue, act } from "../core/commands";
import { simulate, setLayer, cancelSlicing } from "../core/print";

const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

function HandOverlay() {
  const ref = useRef<HTMLCanvasElement>(null);
  const thumb = useRef<HTMLCanvasElement>(null);
  const bg = useRef<HTMLVideoElement>(null);
  const camera = useStore((s) => s.camera.status);
  const settings = useStore((s) => s.settings);
  const rehearsal = useStore((s) => s.rehearsal);
  useEffect(() => {
    let raf = 0;
    const alpha = new Map<number, number>();
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = ref.current;
      if (!c) return;
      const st = get().settings;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = c.clientWidth, h = c.clientHeight;
      if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
      if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr);
      const g = c.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      for (const hand of engine.hands) {
        const a = Math.min(1, (alpha.get(hand.id) ?? 0) + 0.12);
        alpha.set(hand.id, a);
        g.globalAlpha = st.skeletonOpacity * a;
        const active = hand.pinching;
        const color = engine.state === "tracking-lost" ? "#ffb84d" : active ? "#42ffd1" : "#00e5ff";
        const pt = (i: number) => [hand.landmarks[i].x * w, hand.landmarks[i].y * h] as const;
        g.strokeStyle = color;
        g.lineWidth = 2 * st.skeletonSize;
        g.shadowColor = color;
        g.shadowBlur = st.effects ? 9 : 0;
        g.beginPath();
        for (const [i, j] of BONES) g.moveTo(...pt(i)), g.lineTo(...pt(j));
        g.stroke();
        hand.landmarks.forEach((_, i) => {
          const tip = [4, 8, 12, 16, 20].includes(i);
          g.fillStyle = tip ? "#eafbff" : color;
          g.beginPath();
          g.arc(...pt(i), (tip ? 4.5 : 2.6) * st.skeletonSize, 0, 7);
          g.fill();
        });
        const cx = hand.cursor.x * w, cy = hand.cursor.y * h;
        g.strokeStyle = active ? "#42ffd1" : "#eafbff";
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(cx, cy, active ? 9 : 15, 0, 7);
        g.stroke();
        if (active) {
          g.beginPath();
          g.arc(cx, cy, 2.5, 0, 7);
          g.fillStyle = "#42ffd1";
          g.fill();
        }
        g.shadowBlur = 0;
        g.font = "10px ui-monospace, monospace";
        g.fillStyle = color;
        g.fillText(`${hand.handedness} ${Math.round(hand.score * 100)}%`, cx + 18, cy - 8);
        g.globalAlpha = 1;
      }
      const t = thumb.current;
      if (t && tracker?.video.videoWidth) {
        const tg = t.getContext("2d")!;
        t.height = Math.round((t.width * tracker.video.videoHeight) / tracker.video.videoWidth);
        tg.save();
        tg.translate(t.width, 0);
        tg.scale(-1, 1);
        tg.drawImage(tracker.video, 0, 0, t.width, t.height);
        tg.strokeStyle = "#00e5ff";
        tg.lineWidth = 1.5;
        if (performance.now() - lastFrame.at < 300)
          for (const hand of lastFrame.raw) {
            tg.beginPath();
            for (const [i, j] of BONES) tg.moveTo(hand.landmarks[i].x * t.width, hand.landmarks[i].y * t.height), tg.lineTo(hand.landmarks[j].x * t.width, hand.landmarks[j].y * t.height);
            tg.stroke();
          }
        tg.restore();
      }
      if (bg.current && tracker && bg.current.srcObject !== tracker.video.srcObject) bg.current.srcObject = tracker.video.srcObject;
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <>
      {camera === "on" && settings.cameraBackground && <video ref={bg} autoPlay muted playsInline className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-cover opacity-25" />}
      <canvas ref={ref} className="pointer-events-none absolute inset-0 z-10 h-full w-full" data-testid="hand-overlay" />
      {camera === "on" && settings.thumbnail && <canvas ref={thumb} width={176} height={132} className="pointer-events-none absolute left-3 bottom-3 z-10 w-28 md:w-44 rounded-md border border-cyan/30" />}
      {rehearsal && (
        <div className="pointer-events-none absolute left-1/2 top-12 z-20 -translate-x-1/2 rounded border border-warn/60 bg-void/90 px-3 py-1 text-center text-[11px] text-warn">
          REHEARSAL — pointer-driven synthetic hand, not camera tracking · press = pinch
        </div>
      )}
    </>
  );
}

function ViewCube() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setTimeout(() => viewport.current?.attachViewCube(ref.current), 0);
    return () => clearTimeout(id);
  }, []);
  // each face: screen-right, screen-down and normal expressed in Z-up world axes
  const face = (name: "top" | "bottom" | "front" | "back" | "right" | "left", r: number[], d: number[], n: number[]) => (
    <button style={{ transform: `matrix3d(${r},0,${d},0,${n},0,${n.map((x) => x * 18)},1)` }} onClick={() => set({ view: { name, n: get().view.n + 1 } })} aria-label={`${name} view`}>
      {name === "bottom" ? "BASE" : name.toUpperCase()}
    </button>
  );
  return (
    <div className="absolute right-3 top-3 z-20 flex flex-col items-center gap-2">
      <div className="p-2">
        <div className="cube" ref={ref}>
          {face("top", [1, 0, 0], [0, -1, 0], [0, 0, 1])}
          {face("bottom", [1, 0, 0], [0, 1, 0], [0, 0, -1])}
          {face("front", [1, 0, 0], [0, 0, -1], [0, -1, 0])}
          {face("back", [-1, 0, 0], [0, 0, -1], [0, 1, 0])}
          {face("right", [0, 1, 0], [0, 0, -1], [1, 0, 0])}
          {face("left", [0, -1, 0], [0, 0, -1], [-1, 0, 0])}
        </div>
      </div>
      <button className="btn !min-h-7 !px-2 text-[10px]" onClick={() => act({ intent: "view", view: "iso" })}>ISO</button>
      <button className="btn !min-h-7 !px-2 text-[10px]" onClick={() => act({ intent: "view", view: "focus" })}>FIT</button>
    </div>
  );
}

function ContextBar() {
  const pending = useStore((s) => s.pending);
  const preview = useStore((s) => s.preview);
  const drag = useStore((s) => s.drag);
  const confirm = useStore((s) => s.confirm);
  const section = useStore((s) => s.section);
  const printOn = useStore((s) => s.print.on);
  const lock = useStore((s) => s.lock);
  const precision = useStore((s) => s.precision);
  const tool = useStore((s) => s.tool);
  const [text, setText] = useState("");
  const value = pending ? featureValue(pending.feature) : 0;
  useEffect(() => setText(String(value)), [value]);
  return (
    <div className="absolute bottom-3 left-1/2 z-20 flex w-max max-w-[94%] -translate-x-1/2 flex-col items-center gap-2">
      {drag && <div className="panel rounded-md px-3 py-1 font-mono text-xs text-mint">{drag.label}{precision && " · precision"}</div>}
      {confirm && (
        <div className="panel flex flex-wrap items-center gap-2 rounded-lg border-warn/60 px-3 py-2 text-xs" role="alertdialog">
          <span className="text-warn">{confirm.text}</span>
          <button className="btn btn-primary" onClick={() => (set({ confirm: null }), confirm.run())}>Confirm</button>
          <button className="btn" onClick={cancelAll}>Cancel</button>
        </div>
      )}
      {pending && (
        <form
          className="panel flex flex-wrap items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs"
          onSubmit={async (e) => {
            e.preventDefault();
            const n = parseFloat(text);
            if (Number.isFinite(n) && n !== value) set({ pending: { ...pending, feature: withValue(pending.feature, n) } });
            await confirmPending();
          }}
          data-testid="pending-bar"
        >
          <span className="eyebrow !text-mint">{pending.feature.type}</span>
          <input
            className="field !w-20"
            aria-label="Value in millimetres"
            type="number"
            step="0.1"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const n = parseFloat(e.target.value);
              if (Number.isFinite(n) && n !== 0) previewPending(withValue(pending.feature, n));
            }}
          />
          <span>mm</span>
          <span className={preview?.error ? "max-w-72 text-danger" : "text-[#8fb9c9]"}>{preview?.error ?? (preview?.result ? "valid preview · amber = original" : "computing preview…")}</span>
          <button className="btn btn-primary" type="submit" disabled={!!preview?.error}>Confirm ⏎</button>
          <button className="btn" type="button" onClick={cancelAll}>Cancel</button>
        </form>
      )}
      {section.on && !printOn && (
        <div className="panel flex flex-wrap items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs">
          <span className="eyebrow">Section</span>
          {(["x", "y", "z"] as const).map((a) => (
            <button key={a} className={`btn !min-h-7 ${section.axis === a ? "btn-on" : ""}`} onClick={() => act({ intent: "section", on: true, axis: a })}>{a.toUpperCase()}</button>
          ))}
          <input type="range" className="w-32 accent-[#00e5ff]" aria-label="Section position" min={-120} max={120} step={0.25} value={section.position} onChange={(e) => patch("section", { position: +e.target.value })} />
          <input type="number" className="field !w-20" aria-label="Section position in mm" value={section.position} step={0.5} onChange={(e) => patch("section", { position: +e.target.value || 0 })} />
          <label className="flex items-center gap-1"><input type="checkbox" checked={section.caps} onChange={(e) => patch("section", { caps: e.target.checked })} />caps</label>
          <button className="btn !min-h-7" onClick={() => patch("section", { on: false })}>Close</button>
        </div>
      )}
      {(tool === "move" || tool === "rotate") && !printOn && !pending && (
        <div className="panel flex flex-wrap items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs">
          {(["none", "x", "y", "z", "xy", "xz", "yz"] as const).map((l) => (
            <button key={l} className={`btn !min-h-7 !px-2 ${lock === l ? "btn-on" : ""}`} onClick={() => act({ intent: "lock", lock: l })}>{l === "none" ? "Free" : l.toUpperCase()}</button>
          ))}
          <button className={`btn !min-h-7 ${precision ? "btn-on" : ""}`} onClick={() => set({ precision: !precision })}>Precision</button>
        </div>
      )}
    </div>
  );
}

function LayerBar() {
  const print = useStore((s) => s.print);
  const slice = print.slice;
  if (!print.on) return null;
  if (print.progress !== null)
    return (
      <div className="panel absolute bottom-3 left-1/2 z-30 flex w-80 max-w-[94%] -translate-x-1/2 items-center gap-3 rounded-lg p-3 text-xs">
        Slicing
        <progress className="h-2 flex-1 accent-[#00e5ff]" value={print.progress} max={1} />
        <button className="btn" onClick={cancelSlicing}>Cancel</button>
      </div>
    );
  if (!slice) return print.stale ? <div className="panel absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-lg px-3 py-2 text-xs text-warn">Model changed — previous slices were discarded. Slice again.</div> : null;
  const layer = slice.layers[print.layer];
  return (
    <div className="panel absolute bottom-3 left-1/2 z-20 w-[min(620px,95%)] -translate-x-1/2 rounded-lg p-2 text-xs" data-testid="layer-bar">
      <div className="flex items-center gap-2">
        <button className="btn !min-h-7" aria-label="Previous layer" onClick={() => setLayer(print.layer - 1)}>‹</button>
        <input type="range" className="flex-1 accent-[#00e5ff]" aria-label="Layer" min={0} max={slice.layers.length - 1} value={print.layer} onChange={(e) => setLayer(+e.target.value)} />
        <button className="btn !min-h-7" aria-label="Next layer" onClick={() => setLayer(print.layer + 1)}>›</button>
        <input type="number" className="field !w-20" aria-label="Layer number" min={1} max={slice.layers.length} value={print.layer + 1} onChange={(e) => e.target.value && setLayer(+e.target.value - 1)} />
        <span className="font-mono">/ {slice.layers.length}</span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <button className="btn !min-h-7 btn-primary" onClick={() => (print.playing ? simulate(false) : simulate(true))}>{print.playing ? "Pause" : print.sim ? "Resume" : "Simulate"}</button>
        {print.sim && <button className="btn !min-h-7" onClick={() => (patch("print", { sim: false, playing: false }), setTimeout(() => simulate(true)))}>Restart</button>}
        {print.sim && <button className="btn !min-h-7" onClick={() => patch("print", { sim: false, playing: false })}>Stop</button>}
        <label className="flex items-center gap-1">speed
          <select className="field !w-20" value={print.speed} onChange={(e) => patch("print", { speed: +e.target.value })}>
            {[1, 5, 20, 100, 500].map((v) => <option key={v} value={v}>{v}×</option>)}
          </select>
        </label>
        <button className={`btn !min-h-7 ${print.view === "2d" ? "btn-on" : ""}`} onClick={() => patch("print", { view: print.view === "2d" ? "3d" : "2d" })}>2D layer</button>
        <button className={`btn !min-h-7 ${print.toolpaths ? "btn-on" : ""}`} onClick={() => patch("print", { toolpaths: !print.toolpaths })}>{print.toolpaths ? "Toolpaths" : "Cross-sections"}</button>
        <label className="flex items-center gap-1">explode<input type="range" className="w-20 accent-[#00e5ff]" min={0} max={1} step={0.05} value={print.exploded} onChange={(e) => patch("print", { exploded: +e.target.value })} /></label>
        <span className="ml-auto font-mono text-mint">z {layer.z.toFixed(2)} · {layer.area.toFixed(1)} mm² · {layer.islands} region(s) · {layer.holes} hole(s)</span>
      </div>
    </div>
  );
}

function Layer2D() {
  const print = useStore((s) => s.print);
  const bed = useStore((s) => s.project.print.bed);
  if (!print.on || !print.slice || print.view !== "2d") return null;
  const l = print.slice.layers[print.layer];
  const xs = print.slice.layers.flatMap((x) => x.contours.flatMap((c) => c.pts.filter((_, i) => i % 2 === 0)));
  const ys = print.slice.layers.flatMap((x) => x.contours.flatMap((c) => c.pts.filter((_, i) => i % 2 === 1)));
  let [x0, x1, y0, y1] = [-bed[0] / 4, bed[0] / 4, -bed[1] / 4, bed[1] / 4];
  if (xs.length) {
    [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const x of xs) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x));
    for (const y of ys) (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y));
  }
  const path = (p: number[], close = false) => p.reduce((s, v, i) => (i % 2 ? `${s},${-v}` : `${s}${i ? "L" : "M"}${v}`), "") + (close ? "Z" : "");
  const lines = (paths: number[][], color: string) => paths.map((p, i) => <path key={color + i} d={path(p)} fill="none" stroke={color} strokeWidth={0.28} strokeLinecap="round" />);
  return (
    <div className="absolute inset-0 z-[15] bg-void/95 p-4 pb-28" data-testid="layer-2d">
      <div className="eyebrow mb-1">Top view · layer {print.layer + 1} · orange solid · white sparse · mint walls</div>
      <svg className="h-full w-full" viewBox={`${x0 - 3} ${-y1 - 3} ${x1 - x0 + 6} ${y1 - y0 + 6}`}>
        <path d={l.contours.map((c) => path(c.pts, true)).join("")} fill="rgba(0,229,255,0.09)" fillRule="evenodd" stroke="#00e5ff" strokeWidth={0.15} />
        {print.toolpaths && <>{lines(l.outer, "#42ffd1")}{lines(l.inner, "#438cff")}{lines(l.solid, "#ff8a5c")}{lines(l.infill, "#eafbff")}</>}
      </svg>
    </div>
  );
}

export function SketchPad({ onClose }: { onClose: () => void }) {
  const [points, setPoints] = useState<[number, number][]>([]);
  const [kind, setKind] = useState<"polygon" | "rect" | "circle">("polygon");
  const [w, setW] = useState(12);
  const [h, setH] = useState(8);
  const [u, setU] = useState(0);
  const [v, setV] = useState(0);
  const [depth, setDepth] = useState(-4);
  const s = get();
  const res = s.results[s.selection[s.selection.length - 1]];
  const face = s.face ? res?.faces[s.face.index] : res?.faces.find((f) => f.normal[2] > 0.99);
  const uv = face?.uv ?? { min: [-20, -20], max: [20, 20] };
  const span = Math.max(uv.max[0] - uv.min[0], uv.max[1] - uv.min[1], 10) * 1.2;
  const profile = kind === "polygon" ? ({ kind, points } as const) : kind === "rect" ? ({ kind, w, h, u, v } as const) : ({ kind, d: w, u, v } as const);
  const num = (label: string, value: number, fn: (n: number) => void) => (
    <label className="text-[11px]">{label}<input type="number" step="0.5" className="field" value={value} onChange={(e) => fn(+e.target.value)} /></label>
  );
  return (
    <div>
      <p className="mb-2 text-xs text-[#9fc4d2]">Profile on the {s.face ? "selected" : "top"} face. Positive depth extrudes a boss; negative cuts a pocket. Grid 1 mm, origin at face centre.</p>
      <div className="mb-2 flex gap-1">
        {(["polygon", "rect", "circle"] as const).map((k) => <button key={k} className={`btn ${kind === k ? "btn-on" : ""}`} onClick={() => setKind(k)}>{k}</button>)}
        {kind === "polygon" && <button className="btn" onClick={() => setPoints(points.slice(0, -1))}>Undo point</button>}
      </div>
      <svg
        className="aspect-square max-h-72 w-full cursor-crosshair rounded border border-cyan/25 bg-void"
        viewBox={`${-span / 2} ${-span / 2} ${span} ${span}`}
        onClick={(e) => {
          const m = e.currentTarget.getScreenCTM()!.inverse();
          const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
          const q: [number, number] = [Math.round(p.x), Math.round(-p.y)];
          if (kind === "polygon") setPoints([...points, q]);
          else (setU(q[0]), setV(q[1]));
        }}
      >
        <rect x={uv.min[0]} y={-uv.max[1]} width={uv.max[0] - uv.min[0]} height={uv.max[1] - uv.min[1]} fill="rgba(67,140,255,0.12)" stroke="#438cff" strokeWidth={span / 300} />
        <path d={`M${-span / 2},0H${span / 2}M0,${-span / 2}V${span / 2}`} stroke="#1b5f7a" strokeWidth={span / 500} />
        {kind === "polygon" && points.length > 0 && <polygon points={points.map(([a, b]) => `${a},${-b}`).join(" ")} fill="rgba(66,255,209,0.2)" stroke="#42ffd1" strokeWidth={span / 200} />}
        {kind === "polygon" && points.map(([a, b], i) => <circle key={i} cx={a} cy={-b} r={span / 90} fill="#eafbff" />)}
        {kind === "rect" && <rect x={u - w / 2} y={-v - h / 2} width={w} height={h} fill="rgba(66,255,209,0.2)" stroke="#42ffd1" strokeWidth={span / 200} />}
        {kind === "circle" && <circle cx={u} cy={-v} r={w / 2} fill="rgba(66,255,209,0.2)" stroke="#42ffd1" strokeWidth={span / 200} />}
      </svg>
      <div className="mt-2 grid grid-cols-5 gap-2">
        {kind !== "polygon" && num(kind === "rect" ? "width" : "diameter", w, setW)}
        {kind === "rect" && num("height", h, setH)}
        {kind !== "polygon" && num("u", u, setU)}
        {kind !== "polygon" && num("v", v, setV)}
        {num("depth ±", depth, setDepth)}
      </div>
      <button className="btn btn-primary mt-3 w-full" disabled={kind === "polygon" && points.length < 3} onClick={() => void addSketch(profile.kind === "polygon" ? { kind: "polygon", points } : profile, depth).then((ok) => ok && onClose())}>
        {depth > 0 ? "Extrude profile" : "Cut pocket"}
      </button>
    </div>
  );
}

export function Stage() {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const message = useStore((s) => s.message);
  const kernel = useStore((s) => s.kernel);
  const kernelError = useStore((s) => s.kernelError);
  const busy = useStore((s) => s.busy);
  const empty = useStore((s) => !s.project.bodies.length);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!message) return;
    setShown(true);
    const id = setTimeout(() => setShown(false), message.kind === "error" ? 7000 : 3200);
    return () => clearTimeout(id);
  }, [message]);
  useEffect(() => {
    const el = host.current!;
    let vp: Viewport;
    try {
      vp = new Viewport(el);
    } catch (e) {
      setError(`WebGL2 is unavailable in this browser (${(e as Error).message}). Typed commands and export still work.`);
      return;
    }
    viewport.current = vp;
    let down: { x: number; y: number; moved: boolean; active: boolean } | null = null;
    let pointers = 0;
    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
    };
    const canvas = vp.renderer.domElement;
    // capture phase: decide whether a drag edits geometry or orbits, never both
    const onDown = (e: PointerEvent) => {
      const p = local(e);
      pointers++;
      if (get().rehearsal) {
        e.stopPropagation();
        rehearsalPointer(p.x / p.w, p.y / p.h, true);
        return;
      }
      if (pointers > 1 || e.button !== 0 || vp.gizmo.axis) {
        if (down?.active) cancelSession();
        down = null;
        return;
      }
      const s = get();
      const hit = vp.pick(p.x, p.y, e.pointerType === "touch" ? 18 : 9);
      if (s.tool === "measure" && hit && !s.print.on) {
        beginSession(p.x, p.y);
        down = null;
        return;
      }
      const editing = (!!s.pending && !!hit) || (s.tool === "section" && s.section.on) || (!!hit && s.tool !== "select" && s.tool !== "measure" && !s.print.on);
      down = { x: p.x, y: p.y, moved: false, active: editing };
      if (editing) {
        vp.controls.enabled = false;
        beginSession(p.x, p.y);
      }
    };
    const onMove = (e: PointerEvent) => {
      const p = local(e);
      if (get().rehearsal) return rehearsalPointer(p.x / p.w, p.y / p.h);
      if (down) {
        if (Math.hypot(p.x - down.x, p.y - down.y) > 4) down.moved = true;
        if (down.active && down.moved && sessionActive()) updateSession(p.x, p.y, p.x - down.x, p.y - down.y, 0, e.shiftKey);
      } else if (e.pointerType === "mouse" && !get().print.on) vp.setHover(vp.pick(p.x, p.y));
    };
    const onUp = (e: PointerEvent) => {
      pointers = Math.max(0, pointers - 1);
      const p = local(e);
      if (get().rehearsal) return rehearsalPointer(p.x / p.w, p.y / p.h, false);
      vp.controls.enabled = true;
      if (!down) return;
      if (down.active) endSession();
      else if (!down.moved && !vp.gizmo.axis && !get().print.on) {
        const hit = vp.pick(down.x, down.y, e.pointerType === "touch" ? 18 : 9);
        void import("../core/session").then((m) => m.selectPick(hit, e.shiftKey || e.ctrlKey || e.metaKey));
      }
      down = null;
    };
    const onLeave = () => {
      vp.setHover(null);
      if (get().rehearsal) rehearsalPointer(0.5, 0.5, false, false);
    };
    canvas.addEventListener("pointerdown", onDown, { capture: true });
    el.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    (window as any).__aether = { viewport: vp, store: { get }, feed, engine };
    return () => {
      canvas.removeEventListener("pointerdown", onDown, { capture: true });
      el.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      vp.destroy();
      viewport.current = null;
    };
  }, []);
  const spatial = useStore((s) => s.display.spatial);
  return (
    <main className="workspace-bg relative min-h-0 min-w-0 flex-1 overflow-hidden">
      <div id="stage" ref={host} className="absolute inset-0" />
      <Layer2D />
      <HandOverlay />
      <ViewCube />
      <ContextBar />
      <LayerBar />
      {spatial && <button className="btn absolute left-3 top-3 z-30" onClick={() => (patch("display", { spatial: false }), saveSettings({}))}>Exit Spatial Mode</button>}
      <div className="pointer-events-none absolute left-1/2 top-3 z-30 flex w-max max-w-[70%] -translate-x-1/2 flex-col items-center gap-1" aria-live="polite">
        {message && shown && <div data-testid="toast" className={`panel rise rounded-md px-3 py-1.5 text-xs ${message.kind === "error" ? "!border-danger/70 text-danger" : message.kind === "ok" ? "text-mint" : ""}`}>{message.text}</div>}
      </div>
      {(kernel !== "ready" || busy > 0) && (
        <div className={`pointer-events-none absolute left-3 top-3 z-20 text-[11px] ${kernel === "error" ? "text-danger" : "text-cyan"}`} data-testid="kernel-status">
          {kernel === "loading" ? "◌ Initialising CAD kernel…" : kernel === "error" ? `CAD kernel failed: ${kernelError}` : "◌ Computing geometry…"}
        </div>
      )}
      {empty && kernel === "ready" && !error && (
        <div className="pointer-events-none absolute inset-x-0 top-[24%] z-[5] px-6 text-center">
          <p className="font-display text-xl tracking-wide text-ice/80">The bench is clear.</p>
          <p className="mt-1 text-sm text-[#7fa9ba]">Say or type “create a box 80 by 50 by 10”, or use Create on the toolbar.</p>
        </div>
      )}
      {error && <div className="absolute inset-0 grid place-items-center p-8 text-center text-sm text-danger">{error}</div>}
    </main>
  );
}
