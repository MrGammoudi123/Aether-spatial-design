/** Promise-based RPC to the geometry worker. */
import KernelWorker from "./worker?worker&inline";
import wasmData from "./occt.data.js";
import type { Body, EvalResult } from "../types";

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  progress?: (p: number) => void;
}

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();
let boot: Promise<unknown> | null = null;

function call<T>(op: string, args: unknown, progress?: (p: number) => void): { id: number; promise: Promise<T> } {
  const id = ++seq;
  const promise = new Promise<T>((resolve, reject) => pending.set(id, { resolve, reject, progress }));
  worker!.postMessage({ id, op, args });
  return { id, promise };
}

export function initKernel(): Promise<unknown> {
  if (boot) return boot;
  worker = new KernelWorker();
  worker.onmessage = (ev) => {
    const { id, result, error, progress } = ev.data;
    const p = pending.get(id);
    if (!p) return;
    if (progress !== undefined) return p.progress?.(progress);
    pending.delete(id);
    if (error) p.reject(new Error(error));
    else p.resolve(result);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error("Geometry worker crashed: " + e.message));
    pending.clear();
    worker?.terminate();
    boot = null;
  };
  boot = call("init", wasmData).promise;
  return boot;
}

export async function evaluateBody(body: Body, tolerance = 0.05): Promise<EvalResult & { ms: number }> {
  await initKernel();
  return call<EvalResult & { ms: number }>("evaluate", { body, tolerance }).promise;
}

export async function kernelCall<T>(op: "step" | "interference" | "analyze", args: unknown): Promise<T> {
  await initKernel();
  return call<T>(op, args).promise;
}

export async function startSlice<T>(args: unknown, progress: (p: number) => void) {
  await initKernel();
  const job = call<T>("slice", args, progress);
  return { promise: job.promise, cancel: () => worker?.postMessage({ op: "cancel", args: job.id }) };
}
