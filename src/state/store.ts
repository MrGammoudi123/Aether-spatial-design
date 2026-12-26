import { create } from "zustand";
import { newProject, type Body, type EdgeRef, type EvalResult, type Feature, type Project } from "../types";
import type { ToolName } from "../voice/parser";
import type { SliceResult } from "../printing/slicer";
import type { Analysis } from "../geometry/mesh";

export type DisplayMode = "engineering" | "holographic" | "realistic";
export type Quality = "auto" | "performance" | "balanced" | "cinematic";
export type Dialog = null | "export" | "projects" | "settings" | "help" | "templates" | "devices" | "calibration" | "tutorial" | "sketch" | "macros" | "speech-consent";

export interface Settings {
  quality: Quality;
  effects: boolean;
  reducedMotion: boolean;
  highContrast: boolean;
  skeletonOpacity: number;
  skeletonSize: number;
  cameraBackground: boolean;
  thumbnail: boolean;
  dominant: "Left" | "Right";
  sensitivity: number;
  muted: boolean;
  volume: number;
  pinchOn: number;
  pinchOff: number;
  bounds: { x0: number; x1: number; y0: number; y1: number };
  speechEngine: "vosk" | "browser";
  listenMode: "push" | "continuous";
  diagnostics: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  quality: "auto",
  effects: true,
  reducedMotion: typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  highContrast: false,
  skeletonOpacity: 0.95,
  skeletonSize: 1,
  cameraBackground: false,
  thumbnail: true,
  dominant: "Right",
  sensitivity: 1,
  muted: false,
  volume: 0.35,
  pinchOn: 0.3,
  pinchOff: 0.48,
  bounds: { x0: 0.12, x1: 0.88, y0: 0.1, y1: 0.85 },
  speechEngine: "vosk",
  listenMode: "continuous",
  diagnostics: false,
};

function loadSettings(): Settings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem("aether-settings") ?? "{}") };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export type Result = EvalResult & { key: string; ms: number };

export interface State {
  launched: boolean;
  project: Project;
  results: Record<string, Result>;
  kernel: "loading" | "ready" | "error";
  kernelError: string;
  busy: number;
  selection: string[];
  face: { body: string; index: number } | null;
  edges: { body: string; indices: number[]; ref: EdgeRef } | null;
  tool: ToolName;
  pending: { body: string; feature: Feature; needsConfirm?: boolean } | null;
  preview: { body: Body; result: Result | null; error: string | null } | null;
  drag: { id: string; body: Body; scale: number; label: string; guides: [number, number, number][] } | null;
  past: { label: string; bodies: string }[];
  future: { label: string; bodies: string }[];
  saveState: "saved" | "saving" | "unsaved" | "unavailable";
  log: { text: string; ok: boolean; source: string }[];
  partial: string;
  heard: string;
  message: { text: string; kind: "info" | "error" | "ok"; id: number } | null;
  confirm: { text: string; run: () => void } | null;
  dialog: Dialog;
  settings: Settings;
  display: { mode: DisplayMode; wireframe: boolean; measurements: boolean; explode: number; spatial: boolean; presentation: boolean };
  section: { on: boolean; axis: "x" | "y" | "z"; position: number; caps: boolean };
  lock: "x" | "y" | "z" | "xy" | "xz" | "yz" | "none";
  space: "world" | "local";
  precision: boolean;
  snapping: boolean;
  view: { name: "front" | "top" | "right" | "back" | "left" | "bottom" | "iso" | "focus" | "print"; n: number };
  print: {
    on: boolean;
    analysis: (Analysis & { sig: string; intersections: string }) | null;
    slice: (SliceResult & { sig: string; ms: number }) | null;
    progress: number | null;
    stale: boolean;
    layer: number;
    view: "3d" | "2d";
    playing: boolean;
    sim: boolean;
    speed: number;
    toolpaths: boolean;
    exploded: number;
  };
  camera: { status: "off" | "starting" | "on" | "error"; detail: string };
  mic: { status: "off" | "starting" | "on" | "error"; detail: string; listening: boolean };
  rehearsal: boolean;
  gesture: string;
  /** world points picked with the measure tool */
  points: [number, number, number][];
  recording: string[] | null;
}

export const useStore = create<State>(() => ({
  launched: false,
  project: newProject(),
  results: {},
  kernel: "loading",
  kernelError: "",
  busy: 0,
  selection: [],
  face: null,
  edges: null,
  tool: "select",
  pending: null,
  preview: null,
  drag: null,
  past: [],
  future: [],
  saveState: "saved",
  log: [],
  partial: "",
  heard: "",
  message: null,
  confirm: null,
  dialog: null,
  settings: loadSettings(),
  display: { mode: "engineering", wireframe: false, measurements: true, explode: 0, spatial: false, presentation: false },
  section: { on: false, axis: "y", position: 0, caps: true },
  lock: "none",
  space: "world",
  precision: false,
  snapping: true,
  view: { name: "iso", n: 0 },
  print: { on: false, analysis: null, slice: null, progress: null, stale: false, layer: 0, view: "3d", playing: false, sim: false, speed: 100, toolpaths: true, exploded: 0 },
  camera: { status: "off", detail: "" },
  mic: { status: "off", detail: "", listening: false },
  rehearsal: false,
  gesture: "No hand input",
  points: [],
  recording: null,
}));

export const get = useStore.getState;
export const set = useStore.setState;

export const patch = <K extends "settings" | "display" | "section" | "print" | "mic" | "camera">(key: K, value: Partial<State[K]>) =>
  set((s) => ({ [key]: { ...s[key], ...value } }) as Partial<State>);

export function saveSettings(v: Partial<Settings>) {
  patch("settings", v);
  try {
    localStorage.setItem("aether-settings", JSON.stringify(get().settings));
  } catch {
    /* storage blocked */
  }
}

let messageId = 0;
export function notify(text: string, kind: "info" | "error" | "ok" = "info") {
  set({ message: { text, kind, id: ++messageId } });
}
