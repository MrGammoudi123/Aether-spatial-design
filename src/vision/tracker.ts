/**
 * Webcam + MediaPipe Hand Landmarker. Frames stay on this device; nothing is recorded.
 * tasks-vision is pinned to 0.10.21: newer 1.x bundles send usage logs to odml.pa.googleapis.com.
 */
import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import type { RawHand } from "../interaction/gestures";
import { ASSETS, fetchCached, resolveAsset } from "../utils/assets";

export class HandTracker {
  video = document.createElement("video");
  private stream: MediaStream | null = null;
  private landmarker: HandLandmarker | null = null;
  private raf = 0;
  private lastVideoTime = -1;
  private nextAt = 0;
  private stopped = false;
  inferenceMs = 0;
  fps = 0;
  delegate = "GPU";

  async start(onFrame: (hands: RawHand[], t: number) => void, onStatus: (s: string) => void, facing: "user" | "environment" = "user", onError: (e: unknown) => void = console.error) {
    this.stopped = false;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera API unavailable. Open the app over HTTPS (or localhost) in its own tab.");
    onStatus("Waiting for camera permission…");
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: facing }, audio: false });
    if (this.stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
    this.stream = stream;
    stream.getVideoTracks().forEach(track => track.addEventListener("ended", () => { if (!this.stopped) onError(new Error("Camera disconnected. Enable it again.")); }, { once: true }));
    this.video.srcObject = stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    if (this.stopped) return;
    onStatus("Loading hand model…");
    const wasm = await resolveAsset(ASSETS.visionWasm);
    const fileset = await FilesetResolver.forVisionTasks(wasm.url.slice(0, wasm.url.lastIndexOf("/")));
    const model = new Uint8Array(await fetchCached((await resolveAsset(ASSETS.handModel)).url, (p) => onStatus(`Downloading hand model ${Math.round(p * 100)}%`)));
    if (this.stopped) return;
    const make = (delegate: "GPU" | "CPU") =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model.slice(), delegate },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      });
    try {
      const model = await make("GPU");
      if (this.stopped) { model.close(); return; }
      this.landmarker = model;
    } catch {
      if (this.stopped) return;
      this.delegate = "CPU";
      const model = await make("CPU");
      if (this.stopped) { model.close(); return; }
      this.landmarker = model;
    }
    if (this.stopped) return this.stop();
    onStatus("Tracking");
    let last = performance.now();
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      const now = performance.now();
      // latest-frame processing only: no queue, adaptive rate (≤ 30 Hz)
      if (document.hidden || now < this.nextAt || this.video.readyState < 2 || this.video.currentTime === this.lastVideoTime) return;
      this.lastVideoTime = this.video.currentTime;
      let res;
      try { res = this.landmarker!.detectForVideo(this.video, now); }
      catch (e) { this.stop(); onError(e); return; }
      this.inferenceMs = performance.now() - now;
      this.nextAt = now + Math.max(33, this.inferenceMs * 1.8);
      this.fps = this.fps * 0.8 + (1000 / Math.max(1, now - last)) * 0.2;
      last = now;
      onFrame(
        res.landmarks.map((lm, i) => ({
          landmarks: lm,
          // MediaPipe labels assume a mirrored input image; the raw stream is not mirrored
          handedness: res.handedness[i]?.[0]?.categoryName === "Left" ? "Right" : "Left",
          score: res.handedness[i]?.[0]?.score ?? 0,
        })),
        now,
      );
    };
    loop();
  }

  stop() {
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.landmarker?.close();
    this.landmarker = null;
    this.lastVideoTime = -1;
    this.nextAt = 0;
    this.fps = 0;
  }
}
