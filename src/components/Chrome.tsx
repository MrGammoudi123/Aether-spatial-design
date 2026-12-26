/** Top bar, contextual toolbar and command centre. */
import { useEffect, useState } from "react";
import { useStore, set, patch, type Dialog } from "../state/store";
import { act, runCommand, setTool, cancelAll, confirmPending, addBody } from "../core/commands";
import { enableCamera, disableCamera, enableMic, disableMic, talk, stopAllDevices, setListenMode, enableRehearsal, disableRehearsal } from "../core/devices";
import { persist, scheduleSave } from "../core/model";
import { makeBody } from "../projects/templates";
import { PRIMITIVE_DEFAULTS, type PrimitiveType } from "../types";
import type { ToolName } from "../voice/parser";

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d="M16 2 29 27H3Z" fill="none" stroke="#00e5ff" strokeWidth="2" />
      <path d="M16 2 16 19 3 27M16 19 29 27" fill="none" stroke="#438cff" strokeWidth="1.3" />
      <circle cx="16" cy="19" r="2.4" fill="#42ffd1" />
    </svg>
  );
}

const open = (dialog: Dialog) => set({ dialog });

export function TopBar() {
  const name = useStore((s) => s.project.name);
  const save = useStore((s) => s.saveState);
  const past = useStore((s) => s.past.length);
  const future = useStore((s) => s.future.length);
  const camera = useStore((s) => s.camera);
  const mic = useStore((s) => s.mic);
  const rehearsal = useStore((s) => s.rehearsal);
  const dot = (st: string) => <span className={`inline-block h-2 w-2 rounded-full ${st === "on" ? "bg-mint shadow-[0_0_8px_#42ffd1]" : st === "starting" ? "bg-warn animate-pulse" : st === "error" ? "bg-danger" : "bg-[#3c5a6a]"}`} />;
  return (
    <header className="panel z-30 flex h-12 shrink-0 items-center gap-2 overflow-x-auto !border-x-0 !border-t-0 px-3">
      <button className="flex items-center gap-2" onClick={() => set({ launched: false })} title="Home">
        <Logo />
        <span className="hidden font-display text-[15px] tracking-[0.34em] sm:inline">AETHER</span>
      </button>
      <span className="mx-1 hidden h-5 w-px bg-cyan/20 sm:block" />
      <input
        className="hidden w-44 rounded bg-transparent px-1.5 py-1 text-[13px] hover:bg-white/5 focus:bg-void sm:block"
        aria-label="Project name"
        value={name}
        maxLength={80}
        onChange={(e) => (set((s) => ({ project: { ...s.project, name: e.target.value } })), scheduleSave())}
      />
      <button className="hidden whitespace-nowrap text-[11px] text-[#6fa9bd] sm:block" onClick={() => void persist()} data-testid="save-state">
        {save === "saved" ? "● Saved" : save === "saving" ? "Saving…" : save === "unsaved" ? "○ Unsaved" : "⚠ Storage blocked"}
      </button>
      <div className="ml-auto flex items-center gap-1.5">
        <button className="btn" disabled={!past} onClick={() => act({ intent: "control", action: "undo" })} aria-label="Undo" title="Undo (Ctrl+Z)">↶</button>
        <button className="btn" disabled={!future} onClick={() => act({ intent: "control", action: "redo" })} aria-label="Redo" title="Redo (Ctrl+Y)">↷</button>
        <button className="btn" onClick={() => (camera.status === "off" || camera.status === "error" ? void enableCamera() : disableCamera())} aria-label="Camera" title={camera.detail || "Enable camera hand tracking"}>
          {dot(camera.status)} <span className="hidden md:inline">Camera</span><span className="md:hidden">📷</span>
        </button>
        <button className="btn" onClick={() => (mic.status === "off" || mic.status === "error" ? void enableMic() : disableMic())} aria-label="Mic" title={mic.detail || "Enable voice commands"}>
          {dot(mic.status)} <span className="hidden md:inline">Mic</span><span className="md:hidden">🎙</span>
        </button>
        {(camera.status !== "off" || mic.status !== "off") && <button className="btn !border-danger/60 !text-danger" onClick={stopAllDevices}>Stop devices</button>}
        <button className={`btn hidden lg:inline-flex ${rehearsal ? "btn-on" : ""}`} onClick={() => (rehearsal ? disableRehearsal() : enableRehearsal())}>Rehearsal</button>
        <button className="btn" onClick={() => open("projects")}>Projects</button>
        <button className="btn" onClick={() => open("settings")} aria-label="Settings">⚙</button>
        <button className="btn" onClick={() => open("help")} aria-label="Help and commands">?</button>
        <button className="btn btn-primary order-first md:order-none" onClick={() => open("export")}>Export</button>
      </div>
    </header>
  );
}

const ICON: Record<string, string> = {
  select: "M5 3l14 8-6 1.5-3 6.5z",
  create: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
  sketch: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3",
  move: "M12 2v20M2 12h20M12 2l-3 3m3-3 3 3M12 22l-3-3m3 3 3-3M2 12l3-3m-3 3 3 3M22 12l-3-3m3 3-3 3",
  rotate: "M20 12a8 8 0 1 1-3-6.2M20 3v5h-5",
  scale: "M4 20h7v-7H4zM11 13l9-9M14 4h6v6",
  extrude: "M4 16l8 4 8-4-8-4zM12 12V3m0 0L9 6m3-3 3 3",
  fillet: "M4 4h8a8 8 0 0 1 8 8v8H4z",
  chamfer: "M4 4h9l7 7v9H4z",
  hole: "M3 3h18v18H3zM12 8a4 4 0 1 0 .01 0",
  shell: "M4 5v14h16V5M7 5v11h10V5",
  boolean: "M9 8a6 6 0 1 0 .01 0M15 8a6 6 0 1 0 .01 0",
  measure: "M3 8h18v8H3zM7 8v4m4-4v3m4-3v4",
  section: "M4 5l16 14M6 3h12l3 6-3 3M4 12l-1 6 4 3h8",
  print: "M4 20h16M6 20V7h12v13M9 7V4h6v3M12 10v4",
};
const Icon = ({ name }: { name: string }) => (
  <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={ICON[name]} />
  </svg>
);

export function Toolbar() {
  const tool = useStore((s) => s.tool);
  const printOn = useStore((s) => s.print.on);
  const sectionOn = useStore((s) => s.section.on);
  const [menu, setMenu] = useState<"create" | "boolean" | null>(null);
  const pick = (t: ToolName) => {
    setMenu(null);
    if (t === "fillet" || t === "chamfer" || t === "shell" || t === "hole") {
      // open a preview on the current selection right away
      cancelAll();
      return void act(t === "shell" ? { intent: "shell" } : t === "hole" ? { intent: "hole" } : { intent: t });
    }
    setTool(t);
  };
  const button = (id: string, label: string, onClick: () => void, on: boolean) => (
    <button
      key={id}
      className={`flex h-12 w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md border text-[9.5px] transition-colors md:h-[46px] md:w-[58px] ${on ? "border-mint/70 bg-mint/10 text-mint" : "border-transparent text-[#a9cbd8] hover:border-cyan/30 hover:text-white"}`}
      onClick={onClick}
      aria-pressed={on}
      data-tool={id}
    >
      <Icon name={id} />
      {label}
    </button>
  );
  return (
    <div className="relative z-20 order-last shrink-0 md:order-none">
      <nav className="panel flex h-full gap-0.5 overflow-x-auto p-1 md:flex-col md:overflow-y-auto md:!border-y-0 md:!border-l-0" aria-label="Modeling tools">
        {button("select", "Select", () => pick("select"), tool === "select" && !printOn)}
        {button("create", "Create", () => setMenu(menu === "create" ? null : "create"), menu === "create")}
        {button("sketch", "Sketch", () => (setMenu(null), open("sketch")), false)}
        {button("move", "Move", () => pick("move"), tool === "move")}
        {button("rotate", "Rotate", () => pick("rotate"), tool === "rotate")}
        {button("scale", "Scale", () => pick("scale"), tool === "scale")}
        {button("extrude", "Face push", () => pick("extrude"), tool === "extrude")}
        {button("fillet", "Fillet", () => pick("fillet"), tool === "fillet")}
        {button("chamfer", "Chamfer", () => pick("chamfer"), tool === "chamfer")}
        {button("hole", "Hole", () => pick("hole"), tool === "hole")}
        {button("shell", "Hollow", () => pick("shell"), tool === "shell")}
        {button("boolean", "Combine", () => setMenu(menu === "boolean" ? null : "boolean"), menu === "boolean")}
        {button("measure", "Measure", () => (pick("measure"), patch("display", { measurements: true })), tool === "measure")}
        {button("section", "Section", () => (sectionOn ? (patch("section", { on: false }), setTool("select")) : pick("section")), sectionOn)}
        {button("print", "Print", () => (printOn ? void act({ intent: "print", action: "exit" }) : void act({ intent: "print", action: "prepare" })), printOn)}
      </nav>
      {menu && (
        <div className="panel absolute bottom-full left-0 z-40 mb-1 grid w-64 grid-cols-2 gap-1 rounded-lg p-2 md:bottom-auto md:left-full md:top-14 md:mb-0 md:ml-1">
          {menu === "create" ? (
            <>
              {(Object.keys(PRIMITIVE_DEFAULTS) as Exclude<PrimitiveType, "mesh">[]).map((t) => (
                <button key={t} className="btn capitalize" onClick={() => (setMenu(null), void addBody(makeBody(t)))}>{t === "box" ? "box / cube" : t}</button>
              ))}
              <button className="btn col-span-2 !border-mint/50" onClick={() => (setMenu(null), open("templates"))}>Engineering templates…</button>
            </>
          ) : (
            <>
              {(["union", "subtract", "intersect"] as const).map((op) => <button key={op} className="btn capitalize" onClick={() => (setMenu(null), act({ intent: "boolean", op }))}>{op}</button>)}
              <button className="btn" onClick={() => (setMenu(null), act({ intent: "duplicate" }))}>Duplicate</button>
              {(["x", "y", "z"] as const).map((a) => <button key={a} className="btn" onClick={() => (setMenu(null), act({ intent: "mirror", axis: a }))}>Mirror {a.toUpperCase()}</button>)}
              <button className="btn" onClick={() => (setMenu(null), act({ intent: "pattern", kind: "linear", count: 3 }))}>Linear ×3</button>
              <button className="btn" onClick={() => (setMenu(null), act({ intent: "pattern", kind: "circular", count: 6 }))}>Circular ×6</button>
              <p className="col-span-2 text-[10.5px] text-[#7fa9ba]">Booleans use the shift-click selection order: first object is the base.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Deterministic next-step suggestions from the current context. */
function useSuggestions(): string[] {
  const n = useStore((s) => s.project.bodies.length);
  const tool = useStore((s) => s.tool);
  const face = useStore((s) => !!s.face);
  const edges = useStore((s) => !!s.edges);
  const pending = useStore((s) => s.pending?.feature.type);
  const print = useStore((s) => (s.print.on ? (s.print.slice ? "sliced" : "on") : "off"));
  if (pending) return pending === "fillet" || pending === "chamfer" ? ["set radius to 3 millimeters", "confirm", "cancel"] : ["confirm", "cancel"];
  if (print === "sliced") return ["next layer", "show layer 10", "start print simulation", "export STL"];
  if (print === "on") return ["check printability", "slice at 0.2 millimeters", "export STL"];
  if (!n) return ["create a box 80 by 50 by 10", "create a cylinder diameter 30 height 60", "create a cube"];
  if (face) return ["extrude this face by 10", "create a 12 millimeter hole in the center", "make it hollow", "push this face inward"];
  if (edges) return ["fillet", "chamfer this edge", "measure this edge"];
  if (tool === "move") return ["move it up 10", "lock the z axis", "place it on the floor", "center the object"];
  if (tool === "rotate") return ["rotate 45 degrees around z", "reset rotation"];
  return ["round the vertical edges", "select the top face", "show me inside", "prepare for printing", "make it twice as tall"];
}

export function CommandBar() {
  const [text, setText] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState(-1);
  const partial = useStore((s) => s.partial);
  const heard = useStore((s) => s.heard);
  const log = useStore((s) => s.log);
  const mic = useStore((s) => s.mic);
  const gesture = useStore((s) => s.gesture);
  const tool = useStore((s) => s.tool);
  const mode = useStore((s) => s.settings.listenMode);
  const camera = useStore((s) => s.camera);
  const recording = useStore((s) => s.recording);
  const suggestions = useSuggestions();
  const last = log[log.length - 1];
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).matches?.("input, textarea, select");
      if (e.key === "Escape") {
        cancelAll();
        set({ dialog: null });
      }
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") (e.preventDefault(), act({ intent: "control", action: e.shiftKey ? "redo" : "undo" }));
      else if (mod && e.key.toLowerCase() === "y") (e.preventDefault(), act({ intent: "control", action: "redo" }));
      else if (mod && e.key.toLowerCase() === "s") (e.preventDefault(), act({ intent: "control", action: "save" }));
      else if (mod && e.key.toLowerCase() === "d") (e.preventDefault(), act({ intent: "duplicate" }));
      else if (e.key === "Enter") void confirmPending();
      else if (e.key === "Delete" || e.key === "Backspace") act({ intent: "control", action: "delete" });
      else if (e.key === "/") (e.preventDefault(), document.getElementById("command-input")?.focus());
      else if (e.key === " " && !e.repeat) (e.preventDefault(), talk(true));
      else if (!mod && { v: "select", g: "move", r: "rotate", s: "scale", e: "extrude" }[e.key]) setTool({ v: "select", g: "move", r: "rotate", s: "scale", e: "extrude" }[e.key] as ToolName);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === " " && mode === "push") talk(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", up);
    return () => (window.removeEventListener("keydown", key), window.removeEventListener("keyup", up));
  }, [mode]);
  return (
    <footer className="panel z-20 shrink-0 !border-x-0 !border-b-0 px-3 py-2" style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}>
      <div className="mb-1.5 flex items-center gap-3 overflow-hidden text-[11px]">
        <span className={`eyebrow whitespace-nowrap ${mic.listening ? "!text-mint" : ""}`}>{mic.status === "on" ? (mic.listening ? "● Listening" : "Mic idle — hold to talk") : mic.status === "starting" ? mic.detail : "Voice off"}</span>
        <span className="min-w-0 flex-1 truncate" data-testid="transcript" aria-live="polite">
          {partial ? <span className="italic text-cyan">{partial}…</span> : last ? <span className={last.ok ? "text-[#bfe6f2]" : "text-danger"} title={last.source}>{last.text}</span> : heard || <span className="text-[#557d8e]">Commands appear here</span>}
        </span>
        <span className="hidden whitespace-nowrap text-[#7fa9ba] md:inline">tool <b className="text-ice">{tool}</b></span>
        <span className="hidden whitespace-nowrap text-[#7fa9ba] md:inline">gesture <b className="text-ice">{camera.status === "starting" ? camera.detail : gesture}</b></span>
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t) return;
          setText("");
          setCursor(-1);
          setHistory((h) => [t, ...h].slice(0, 30));
          void runCommand(t, "typed");
        }}
      >
        {mic.status === "on" && (
          <>
            {mode === "push" ? (
              <button type="button" className={`btn ${mic.listening ? "btn-on" : ""}`} onPointerDown={() => talk(true)} onPointerUp={() => talk(false)} onPointerCancel={() => talk(false)} onPointerLeave={() => mic.listening && talk(false)}>Hold to talk</button>
            ) : (
              <button type="button" className="btn !text-danger" onClick={disableMic}>■ Stop</button>
            )}
            <select className="field !w-auto" aria-label="Listening mode" value={mode} onChange={(e) => setListenMode(e.target.value as "push" | "continuous")}>
              <option value="continuous">Continuous</option>
              <option value="push">Push-to-talk</option>
            </select>
          </>
        )}
        <input
          id="command-input"
          className="field !py-2 !text-[13px]"
          placeholder="Type a command — e.g. create a box 80 by 50 by 10   ( / )"
          value={text}
          maxLength={200}
          aria-label="Command input"
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const i = Math.max(-1, Math.min(history.length - 1, cursor + (e.key === "ArrowUp" ? 1 : -1)));
            setCursor(i);
            setText(history[i] ?? "");
          }}
        />
        <button className="btn btn-primary" type="submit">Run</button>
        <button type="button" className={`btn hidden sm:inline-flex ${recording ? "!border-danger !text-danger" : ""}`} onClick={() => open("macros")}>{recording ? `● Rec ${recording.length}` : "Macros"}</button>
      </form>
      <div className="mt-1.5 flex gap-1.5 overflow-x-auto">
        {suggestions.map((s) => <button key={s} className="btn !min-h-6 !py-0.5 !text-[10.5px] !text-[#8fc6d8]" onClick={() => void runCommand(s, "typed")}>“{s}”</button>)}
      </div>
    </footer>
  );
}
