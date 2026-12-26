/**
 * Optional heavy assets (vision WASM, models, speech engine) are loaded from the app's own
 * folder when self-hosted (`node scripts/fetch-assets.mjs`), otherwise from pinned public URLs
 * on first use. They are cached in Cache Storage for later offline use.
 */
export const ASSETS = {
  visionWasm: { local: "mediapipe/vision_wasm_internal.wasm", remote: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm/vision_wasm_internal.wasm" },
  handModel: { local: "models/hand_landmarker.task", remote: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task" },
  voskJs: { local: "vendor/vosk.js", remote: "https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js" },
  voskModel: { local: "models/vosk-model-small-en-us-0.15.tar.gz", remote: "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz" },
};

export async function resolveAsset(asset: { local: string; remote: string }): Promise<{ url: string; local: boolean }> {
  if (location.protocol.startsWith("http")) {
    const url = new URL(asset.local, new URL(import.meta.env.BASE_URL, location.origin)).href;
    try {
      const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(8000) });
      if (res.ok && !res.headers.get("content-type")?.includes("text/html")) return { url, local: true };
    } catch {
      /* fall through to remote */
    }
  }
  return { url: asset.remote, local: false };
}

export async function fetchCached(url: string, onProgress?: (fraction: number) => void): Promise<ArrayBuffer> {
  const cache = "caches" in window ? await caches.open("aether-assets-v1").catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`);
  const total = +(res.headers.get("content-length") ?? 0);
  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array<ArrayBuffer>);
    got += value.length;
    if (total) onProgress?.(Math.min(1, got / total));
  }
  const blob = new Blob(chunks);
  await cache?.put(url, new Response(blob)).catch(() => {});
  return blob.arrayBuffer();
}
