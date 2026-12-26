/** Short procedural interface sounds (Web Audio). No assets, no music. */
export type Sound = "boot" | "hand" | "select" | "pinch" | "snap" | "confirm" | "error" | "done";

let ctx: AudioContext | null = null;
let busyUntil = 0;
export const audioSettings = { muted: false, volume: 0.35 };
/** true while a cue is audible, so the recogniser can ignore it */
export const sfxBusy = () => performance.now() < busyUntil;

const NOTES: Record<Sound, [number, number, number][]> = {
  boot: [[220, 0, 0.12], [330, 0.08, 0.12], [495, 0.16, 0.2]],
  hand: [[660, 0, 0.07], [990, 0.06, 0.09]],
  select: [[740, 0, 0.05]],
  pinch: [[520, 0, 0.035]],
  snap: [[1240, 0, 0.025]],
  confirm: [[520, 0, 0.06], [780, 0.05, 0.1]],
  error: [[180, 0, 0.1], [150, 0.1, 0.14]],
  done: [[440, 0, 0.08], [660, 0.07, 0.08], [880, 0.14, 0.14]],
};

export function play(name: Sound) {
  if (audioSettings.muted || !audioSettings.volume) return;
  // browsers only allow audio after a user gesture
  if (!(navigator as any).userActivation?.hasBeenActive) return;
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    let end = 0;
    for (const [freq, at, dur] of NOTES[name]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime + at;
      osc.type = name === "error" ? "triangle" : "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(audioSettings.volume * 0.25, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      end = Math.max(end, at + dur);
    }
    busyUntil = performance.now() + end * 1000 + 150;
  } catch {
    /* audio unavailable */
  }
}
