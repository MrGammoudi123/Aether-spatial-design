/** Camera, microphone and rehearsal wiring. Devices start only after an explicit user action. */
import { HandTracker } from "../vision/tracker";
import { GestureEngine, syntheticHand, type GestureEvent, type RawHand } from "../interaction/gestures";
import { BrowserRecognizer, VoskRecognizer, type Recognizer, type RecognizerHandlers } from "../voice/recognizer";
import { get, notify, patch, saveSettings, set } from "../state/store";
import { viewport } from "../rendering/Viewport";
import { beginSession, cancelSession, endSession, twoEnd, twoMove, twoStart, updateSession } from "./session";
import { runCommand } from "./commands";
import { play, sfxBusy } from "../audio/sfx";

export const engine = new GestureEngine();
export let tracker: HandTracker | null = null;
let recognizer: Recognizer | null = null;
export const lastFrame: { raw: RawHand[]; at: number } = { raw: [], at: 0 };
let hadHand = false;
let start = { x: 0, y: 0 };

/** raw camera landmarks -> mirrored viewport coordinates */
function mapFrame(raws: RawHand[]): RawHand[] {
  const { settings } = get();
  const el = document.getElementById("stage");
  const W = el?.clientWidth || 4, H = el?.clientHeight || 3;
  const vw = tracker?.video.videoWidth || 640, vh = tracker?.video.videoHeight || 480;
  let map: (x: number, y: number) => { x: number; y: number };
  if (settings.cameraBackground) {
    // matches CSS object-fit: cover
    const k = Math.max(W / vw, H / vh);
    const ox = (W - vw * k) / 2, oy = (H - vh * k) / 2;
    map = (x, y) => ({ x: ((1 - x) * vw * k + ox) / W, y: (y * vh * k + oy) / H });
    engine.config.aspect = W / H;
  } else {
    const b = settings.bounds;
    map = (x, y) => ({ x: (1 - x - b.x0) / (b.x1 - b.x0), y: (y - b.y0) / (b.y1 - b.y0) });
    engine.config.aspect = ((b.x1 - b.x0) * vw) / ((b.y1 - b.y0) * vh);
  }
  return raws.map((h) => ({ ...h, landmarks: h.landmarks.map((p) => ({ ...map(p.x, p.y), z: p.z })) }));
}

function handle(events: GestureEvent[]) {
  const v = viewport.current;
  const el = document.getElementById("stage");
  if (!v || !el) return;
  const W = el.clientWidth, H = el.clientHeight;
  for (const e of events) {
    switch (e.type) {
      case "hover":
        v.setHover(v.pick(e.x * W, e.y * H));
        break;
      case "pinchStart":
        start = { x: e.x * W, y: e.y * H };
        beginSession(start.x, start.y, { gesture: true });
        break;
      case "pinchMove":
        updateSession(e.x * W, e.y * H, e.dx * W, e.dy * H, get().tool === "rotate" ? e.roll : 0, e.assist);
        break;
      case "pinchEnd":
        endSession(e.needsConfirm);
        break;
      case "twoStart":
        twoStart();
        break;
      case "twoMove":
        twoMove(e.ratio, e.angle, e.dx, e.dy);
        break;
      case "twoEnd":
        twoEnd();
        break;
      case "lost":
        notify("Hand tracking lost — preview frozen", "error");
        break;
      case "recovered":
        notify("Hand reacquired", "ok");
        break;
      case "cancel":
        cancelSession();
        notify(e.reason);
        break;
      case "freeze":
        notify(e.on ? "Spatial controls frozen (hold a fist again to resume)" : "Spatial controls resumed");
        break;
    }
  }
}

export function feed(raws: RawHand[], t: number) {
  const { settings } = get();
  Object.assign(engine.config, { pinchOn: settings.pinchOn, pinchOff: settings.pinchOff, dominant: settings.dominant });
  handle(engine.update(raws, t));
  const h = engine.hands;
  if (h.length && !hadHand) play("hand");
  hadHand = h.length > 0;
  if (!h.length) viewport.current?.setHover(null);
  const text = !h.length
    ? engine.state === "tracking-lost" ? "Tracking lost" : "No hand visible"
    : `${engine.state === "manipulating" ? "Pinch — " + get().tool : engine.state === "two-hand" ? "Two hands" : engine.state === "frozen" ? "Frozen" : h.map((x) => x.pose).join(" + ")} · ${h.map((x) => x.handedness[0]).join("+")}`;
  if (text !== get().gesture) set({ gesture: text });
}

export async function enableCamera(facing: "user" | "environment" = "user") {
  if (tracker) return;
  disableRehearsal();
  const t = new HandTracker();
  tracker = t;
  patch("camera", { status: "starting", detail: "Starting…" });
  const fail = (e: unknown) => {
    if (tracker !== t) return;
    const err = e instanceof Error ? e : new Error(String(e ?? "Tracking engine failed to load"));
    disableCamera();
    const detail =
      err.name === "NotAllowedError" ? "Camera permission denied. Allow it in the address bar, or open the app in its own tab. Mouse, touch and rehearsal mode still work."
      : err.name === "NotFoundError" ? "No camera found. Mouse, touch and rehearsal mode still work."
      : `Camera unavailable: ${err.message}`;
    patch("camera", { status: "error", detail });
    notify(detail, "error");
  };
  try {
    await t.start(
      (raws, now) => {
        if (tracker !== t) return;
        lastFrame.raw = raws;
        lastFrame.at = now;
        feed(mapFrame(raws), now);
      },
      (detail) => { if (tracker === t) patch("camera", { detail, status: detail === "Tracking" ? "on" : "starting" }); },
      facing, fail,
    );
  } catch (e) { fail(e); }
}

let facing: "user" | "environment" = "user";
export async function switchCamera() {
  facing = facing === "user" ? "environment" : "user";
  disableCamera();
  await enableCamera(facing);
}

export function disableCamera() {
  tracker?.stop();
  tracker = null;
  lastFrame.raw = [];
  hadHand = false;
  handle(engine.reset());
  patch("camera", { status: "off", detail: "" });
  set({ gesture: "No hand input" });
}

let fragment: { text: string; at: number } | null = null;
const handlers: RecognizerHandlers = {
  partial: (text) => {
    if (fragment) fragment.at = performance.now();
    set({ partial: fragment ? `${fragment.text} ${text}` : text });
  },
  final: (text, confidence) => {
    set({ partial: "" });
    if (/^stop listening$/i.test(text)) return disableMic();
    // speech engines may end an utterance at a pause: hold incomplete fragments and join them
    const joined = fragment && performance.now() - fragment.at < 3500 ? `${fragment.text} ${text}` : text;
    fragment = null;
    if (/(^(create|make|add|set|create a|make a|slice at)|\b(by|the|a|to|and|diameter|height))$/i.test(joined)) {
      fragment = { text: joined, at: performance.now() };
      set({ partial: joined });
      return;
    }
    void runCommand(joined, "voice", confidence);
  },
  status: (detail) => patch("mic", { detail }),
  error: (detail) => {
    disableMic();
    patch("mic", { status: "error", detail });
    notify(detail, "error");
  },
};

export async function enableMic(consented = false) {
  if (recognizer) return;
  const engineName = get().settings.speechEngine;
  if (engineName === "browser" && !consented) return set({ dialog: "speech-consent" });
  let r: Recognizer;
  const scoped: RecognizerHandlers = {
    partial: text => { if (recognizer === r) handlers.partial(text); },
    final: (text, confidence) => { if (recognizer === r) handlers.final(text, confidence); },
    status: text => { if (recognizer === r) handlers.status(text); },
    error: text => { if (recognizer === r) handlers.error(text); },
  };
  r = engineName === "browser" ? new BrowserRecognizer(scoped, sfxBusy) : new VoskRecognizer(scoped, sfxBusy);
  recognizer = r;
  patch("mic", { status: "starting", detail: "Starting…" });
  try {
    await r.start();
    if (recognizer !== r) return r.stop();
    const open = get().settings.listenMode === "continuous";
    r.setOpen(open);
    patch("mic", { status: "on", listening: open });
  } catch (e) {
    r.stop();
    if (recognizer !== r) return;
    const err = e instanceof Error ? e : new Error(String(e ?? "Speech model failed to load"));
    recognizer = null;
    const detail = err.name === "NotAllowedError" ? "Microphone permission denied. Type commands instead — they use the same parser." : `Speech unavailable: ${err.message}`;
    patch("mic", { status: "error", detail, listening: false });
    notify(detail, "error");
  }
}

export function disableMic() {
  recognizer?.stop();
  recognizer = null;
  fragment = null;
  set({ partial: "" });
  patch("mic", { status: "off", detail: "", listening: false });
}

export function talk(open: boolean) {
  if (!recognizer || get().mic.status !== "on") return;
  recognizer.setOpen(open);
  patch("mic", { listening: open });
}

export function setListenMode(mode: "push" | "continuous") {
  saveSettings({ listenMode: mode });
  talk(mode === "continuous");
}

export const speechLatency = () => (recognizer instanceof VoskRecognizer ? recognizer.latencyMs : null);

export function stopAllDevices() {
  disableCamera();
  disableMic();
  disableRehearsal();
  notify("Camera and microphone stopped");
}

/* ---------- rehearsal: pointer-driven synthetic hand, clearly NOT camera tracking ---------- */
let pointer = { x: 0.5, y: 0.5, down: false, inside: false };
let timer = 0;
export function rehearsalPointer(x: number, y: number, down?: boolean, inside = true) {
  pointer = { x, y, down: down ?? pointer.down, inside };
}
export function enableRehearsal() {
  if (timer) return;
  disableCamera();
  handle(engine.reset());
  set({ rehearsal: true });
  timer = window.setInterval(() => {
    if (document.hidden) return;
    const el = document.getElementById("stage");
    if (el) engine.config.aspect = el.clientWidth / Math.max(1, el.clientHeight);
    feed(pointer.inside ? [syntheticHand(pointer.x, pointer.y, pointer.down)] : [], performance.now());
  }, 33);
  notify("Rehearsal mode: your pointer drives a synthetic hand. This is not camera tracking.");
}
export function disableRehearsal() {
  if (!timer) return;
  clearInterval(timer);
  timer = 0;
  handle(engine.reset());
  set({ rehearsal: false, gesture: "No hand input" });
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) handle(engine.suspend());
});
window.addEventListener("pagehide", () => {
  disableCamera();
  disableMic();
  disableRehearsal();
});
