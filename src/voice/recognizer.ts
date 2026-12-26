/** Real speech recognition: local Vosk (default) or the browser's service (explicit opt-in). */
import { ASSETS, resolveAsset } from "../utils/assets";

export interface RecognizerHandlers {
  partial(text: string): void;
  final(text: string, confidence: number): void;
  status(text: string): void;
  error(text: string): void;
}

export interface Recognizer {
  start(): Promise<void>;
  stop(): void;
  /** push-to-talk gate; continuous mode keeps it open */
  setOpen(open: boolean): void;
}

/** Closed command vocabulary: improves small-model accuracy considerably. */
const VOCAB = `create make add a an the cube box cylinder sphere ball cone torus donut tube pipe plate rectangular hollow diameter radius height width depth wide tall high deep long
zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred point minus negative and by
millimeters millimeter centimeters centimeter inches inch degrees percent select last top bottom front back left right face edge edges vertical all objects deselect this it that
move up down along x y z lock unlock axis free rotate around scale twice as half set to center object on floor reset rotation extrude push pull inward round rounded corners fillet chamfer hole in cut through drill shell wall thickness
merge these union subtract second intersect duplicate mirror across linear circular pattern array show hide measurements wireframe me inside enable disable section view measure volume surface area isometric focus selection precision mode snapping
confirm cancel stop undo redo delete selected save project prepare for printing check printability place print bed slice layer next previous start simulation pause export s t l holographic realistic engineering exploded spatial presentation help`
  .split(/\s+/)
  .filter(Boolean);

async function loadScript(url: string) {
  await new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    const timer = setTimeout(() => { s.remove(); reject(new Error("Timed out loading speech engine.")); }, 20000);
    s.onload = () => { clearTimeout(timer); resolve(); };
    s.onerror = () => { clearTimeout(timer); reject(new Error("Could not load the speech engine. Check the connection or self-host it.")); };
    document.head.appendChild(s);
  });
}

let voskModel: any = null;
let modelLoading: Promise<any> | null = null;
async function loadVosk(url: string) {
  if (!modelLoading) {
    modelLoading = new Promise((resolve, reject) => {
      const model = new (window as any).Vosk.Model(url, -1);
      const timer = setTimeout(() => { model.terminate(); reject(new Error("Speech model timed out. Check your connection and retry.")); }, 120000);
      model.on("load", (m: any) => {
        clearTimeout(timer);
        if (m.result) resolve(model);
        else { model.terminate(); reject(new Error("Speech model could not be loaded.")); }
      });
    }).catch(e => { modelLoading = null; throw e; });
  }
  return modelLoading;
}

export class VoskRecognizer implements Recognizer {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private rec: any = null;
  private node: ScriptProcessorNode | null = null;
  private open = false;
  private stopped = false;
  latencyMs = 0;
  private lastVoice = 0;
  private h: RecognizerHandlers;
  private muted: () => boolean;
  constructor(h: RecognizerHandlers, muted: () => boolean) {
    this.h = h;
    this.muted = muted;
  }

  async start() {
    this.stopped = false;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone API unavailable. Open the app over HTTPS in its own tab.");
    this.h.status("Waiting for microphone permission…");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }, video: false });
    if (this.stopped) { stream.getTracks().forEach(t => t.stop()); return; }
    this.stream = stream;
    stream.getAudioTracks().forEach(track => track.addEventListener("ended", () => { if (!this.stopped) this.h.error("Microphone disconnected. Enable it again."); }, { once: true }));
    this.ctx = new AudioContext();
    await this.ctx.resume();
    if (!voskModel) {
      this.h.status("Loading speech engine…");
      const js = await resolveAsset(ASSETS.voskJs);
      if (!(window as any).Vosk) await loadScript(js.url);
      const model = await resolveAsset(ASSETS.voskModel);
      this.h.status(model.local ? "Loading local speech model…" : "Downloading speech model (≈41 MB, first use only)…");
      const created = await loadVosk(model.url);
      voskModel = created;
    }
    if (this.stopped) return this.stop();
    const sr = this.ctx.sampleRate;
    this.rec = new voskModel.KaldiRecognizer(sr, JSON.stringify([...VOCAB, "[unk]"]));
    this.rec.setWords(true);
    this.rec.on("result", (m: any) => {
      if (this.stopped) return;
      const text = (m.result.text as string).replace(/\[unk\]/g, "").trim();
      if (!text) return;
      const words = m.result.result as { conf: number }[] | undefined;
      const conf = words?.length ? words.reduce((s, w) => s + w.conf, 0) / words.length : 1;
      this.latencyMs = performance.now() - this.lastVoice;
      this.h.final(text, conf);
    });
    this.rec.on("partialresult", (m: any) => {
      if (this.stopped || !this.open) return;
      const p = (m.result.partial as string).replace(/\[unk\]/g, "").trim();
      if (p) this.h.partial(p);
    });
    const source = this.ctx.createMediaStreamSource(this.stream!);
    this.node = this.ctx.createScriptProcessor(4096, 1, 1);
    this.node.onaudioprocess = (e) => {
      if (!this.open || !this.rec) return;
      const data = e.inputBuffer.getChannelData(0);
      let energy = 0;
      for (let i = 0; i < data.length; i += 16) energy = Math.max(energy, Math.abs(data[i]));
      if (energy > 0.04) this.lastVoice = performance.now();
      // half-duplex: ignore audio while interface sounds play
      if (this.muted()) data.fill(0);
      this.rec.acceptWaveform(e.inputBuffer);
    };
    source.connect(this.node);
    this.node.connect(this.ctx.destination);
    this.h.status("Ready");
  }

  setOpen(open: boolean) {
    if (this.open && !open) this.rec?.retrieveFinalResult();
    this.open = open;
  }

  stop() {
    this.stopped = true;
    this.open = false;
    if (this.node) this.node.onaudioprocess = null;
    this.node?.disconnect();
    this.node = null;
    this.rec?.remove();
    this.rec = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

export const browserSpeechAvailable = () => "SpeechRecognition" in window || "webkitSpeechRecognition" in window;

export class BrowserRecognizer implements Recognizer {
  private rec: any = null;
  private open = false;
  private h: RecognizerHandlers;
  private muted: () => boolean;
  constructor(h: RecognizerHandlers, muted: () => boolean) {
    this.h = h;
    this.muted = muted;
  }
  async start() {
    const C = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!C) throw new Error("This browser has no built-in speech recognition.");
    this.rec = new C();
    this.rec.lang = "en-US";
    this.rec.continuous = true;
    this.rec.interimResults = true;
    this.rec.onresult = (e: any) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (this.muted()) continue;
        if (r.isFinal) this.h.final(r[0].transcript.trim(), r[0].confidence || 0.8);
        else this.h.partial(r[0].transcript);
      }
    };
    this.rec.onerror = (e: any) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      this.open = false;
      this.h.error(e.error === "not-allowed" ? "Microphone permission was denied." : `Speech service error: ${e.error}`);
    };
    // automatic recovery from ordinary interruptions
    this.rec.onend = () => {
      if (this.open && this.rec) setTimeout(() => this.open && this.safeStart(), 300);
    };
    this.h.status("Ready");
  }
  private safeStart() {
    try {
      this.rec?.start();
    } catch {
      /* already running */
    }
  }
  setOpen(open: boolean) {
    this.open = open;
    if (open) this.safeStart();
    else this.rec?.stop();
  }
  stop() {
    this.open = false;
    if (this.rec) { this.rec.onresult = null; this.rec.onerror = null; this.rec.onend = null; this.rec.abort(); }
    this.rec = null;
  }
}
