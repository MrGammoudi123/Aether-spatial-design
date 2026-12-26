import { useEffect, useState } from "react";
import { useStore, set, get, notify, patch } from "./state/store";
import { initKernel } from "./geometry/client";
import { loadProject, commit, persist } from "./core/model";
import { listProjects, saveProject } from "./storage/db";
import { buildTemplate } from "./projects/templates";
import { Stage } from "./components/Stage";
import { TopBar, Toolbar, CommandBar, Logo } from "./components/Chrome";
import { Inspector } from "./components/Inspector";
import { Dialogs, TutorialCard, importFile } from "./components/Dialogs";
import { play, audioSettings } from "./audio/sfx";
import { viewport } from "./rendering/Viewport";
import { newProject, type Project } from "./types";

function Launch() {
  const kernel = useStore((s) => s.kernel);
  const [recent, setRecent] = useState<Project | null>(null);
  useEffect(() => void listProjects().then((l) => setRecent(l.find((p) => p.bodies.length) ?? null)), []);
  const enter = () => (set({ launched: true }), play("boot"));
  return (
    <div className="workspace-bg fixed inset-0 z-40 overflow-y-auto">
      <svg className="pointer-events-none absolute left-1/2 top-1/2 h-[150vmin] w-[150vmin] -translate-x-1/2 -translate-y-1/2 opacity-30" viewBox="-200 -200 400 400" aria-hidden>
        <g className="spin-slow" fill="none" stroke="#00e5ff" strokeWidth="0.35">
          <circle r="190" strokeDasharray="1 7" /><circle r="152" /><circle r="118" strokeDasharray="40 12" /><path d="M-190 0H190M0-190V190" opacity="0.35" />
        </g>
      </svg>
      <div className="relative mx-auto flex min-h-full max-w-3xl flex-col items-center justify-center px-6 py-10 text-center">
        <div className="rise"><Logo size={64} /></div>
        <h1 className="rise mt-4 font-display text-5xl font-light tracking-[0.42em] sm:text-7xl" style={{ animationDelay: "0.08s", paddingLeft: "0.42em" }}>AETHER</h1>
        <p className="rise eyebrow mt-2 !text-[12px]" style={{ animationDelay: "0.14s" }}>Spatial Design Studio</p>
        <p className="rise mt-6 text-lg text-ice/90 sm:text-2xl" style={{ animationDelay: "0.22s" }}>Speak it. Shape it. <span className="text-mint">Make it real.</span></p>
        <p className="rise mt-3 max-w-lg text-sm text-[#8fb9c9]" style={{ animationDelay: "0.28s" }}>Exact CAD solids, hand and voice control through an ordinary webcam and microphone, true cross-section slicing and millimetre-accurate STL.</p>
        <div className="rise mt-8 grid w-full max-w-md gap-2" style={{ animationDelay: "0.36s" }}>
          <button className="btn btn-primary !py-3 !text-sm" onClick={enter}>Launch Studio</button>
          <div className="grid grid-cols-2 gap-2">
            <button className="btn" disabled={kernel !== "ready"} onClick={async () => {
              enter();
              await loadProject(newProject("Sample — mounting plate"));
              const bodies = buildTemplate("plate");
              await commit("Sample project", (p) => p.bodies.push(...bodies));
              set({ selection: [bodies[0].id], view: { name: "iso", n: get().view.n + 1 } });
            }}>Start with a sample</button>
            <button className="btn" onClick={() => (enter(), set({ dialog: "projects" }))}>Open saved project</button>
            <button className="btn" onClick={() => (enter(), set({ dialog: "tutorial" }))}>Interactive tutorial</button>
            <button className="btn" onClick={() => (enter(), set({ dialog: "devices" }))}>Camera & mic setup</button>
          </div>
          {recent && <button className="btn" disabled={kernel !== "ready"} onClick={() => (enter(), void loadProject(recent))}>Resume “{recent.name}”</button>}
          <button className="text-xs text-[#7fa9ba] underline-offset-4 hover:underline" onClick={enter}>Continue without devices</button>
        </div>
        <p className="mt-6 text-[11px] text-[#557d8e]" role="status">
          {kernel === "loading" ? "◌ Warming up the CAD kernel…" : kernel === "ready" ? "● CAD kernel ready · nothing is recorded; camera frames stay on this device" : "CAD kernel failed to start in this browser"}
        </p>
      </div>
    </div>
  );
}

export default function App() {
  const launched = useStore((s) => s.launched);
  const settings = useStore((s) => s.settings);
  const spatial = useStore((s) => s.display.spatial || s.display.presentation);

  useEffect(() => {
    audioSettings.muted = settings.muted;
    audioSettings.volume = settings.volume;
    initKernel().then(
      () => set({ kernel: "ready" }),
      (e: Error) => set({ kernel: "error", kernelError: e.message }),
    );
    // autosave thumbnails after the model settles
    let id = 0;
    const unsub = useStore.subscribe((s, p) => {
      if (s.saveState === "saved" && p.saveState === "saving" && s.project.bodies.length) {
        clearTimeout(id);
        id = window.setTimeout(() => {
          const thumbnail = viewport.current?.thumbnail();
          if (!thumbnail) return;
          const project = { ...get().project, thumbnail };
          set({ project });
          void saveProject(project);
        }, 600);
      }
    });
    const flush = () => document.hidden && get().saveState === "unsaved" && void persist();
    document.addEventListener("visibilitychange", flush);
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const f = e.dataTransfer?.files[0];
      if (f) void importFile(f);
    };
    const over = (e: DragEvent) => e.preventDefault();
    window.addEventListener("drop", drop);
    window.addEventListener("dragover", over);
    if (window.origin !== "null" && "serviceWorker" in navigator && location.protocol.startsWith("http") && window.isSecureContext) {
      // only register when the file is actually deployed next to the app
      fetch("./sw.js", { method: "HEAD" })
        .then(async (r) => {
          if (r.ok && r.headers.get("content-type")?.includes("javascript")) await navigator.serviceWorker.register("./sw.js");
        })
        .catch(() => {});
    }
    const onError = (e: PromiseRejectionEvent) => notify(String(e.reason?.message ?? e.reason), "error");
    window.addEventListener("unhandledrejection", onError);
    patch("display", { explode: 0 });
    return () => {
      unsub();
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragover", over);
      window.removeEventListener("unhandledrejection", onError);
    };
  }, []);

  return (
    <div className={`flex h-[100dvh] flex-col ${settings.highContrast ? "high-contrast" : ""} ${settings.reducedMotion ? "reduced-motion" : ""}`}>
      {launched && (
        <>
          {!spatial && <TopBar />}
          <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
            {!spatial && <Toolbar />}
            <Stage />
            {!spatial && <Inspector />}
          </div>
          <CommandBar />
          <TutorialCard />
        </>
      )}
      {!launched && <Launch />}
      <Dialogs />
    </div>
  );
}
