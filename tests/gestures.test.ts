import { describe, it, expect } from "vitest";
import { GestureEngine, syntheticHand, OneEuro, type GestureEvent, type RawHand } from "../src/interaction/gestures";

/** Feed `n` identical 30 Hz frames and collect events. */
function rig() {
  const engine = new GestureEngine();
  engine.config.aspect = 1.6;
  let t = 0;
  const run = (hands: RawHand[], n = 8) => {
    const out: GestureEvent[] = [];
    for (let i = 0; i < n; i++) out.push(...engine.update(hands, (t += 33)));
    return out;
  };
  return { engine, run, wait: (ms: number) => (t += ms) };
}
const types = (e: GestureEvent[]) => e.map((x) => x.type).filter((x) => x !== "hover" && x !== "pinchMove");
const moves = (e: GestureEvent[]) => e.filter((x): x is Extract<GestureEvent, { type: "pinchMove" }> => x.type === "pinchMove");

describe("gesture engine", () => {
  it("stable hover without pinch", () => {
    const { engine, run } = rig();
    const ev = run([syntheticHand(0.5, 0.4, false)], 20);
    expect(types(ev)).toEqual([]);
    expect(engine.state).toBe("hovering");
    expect(engine.hands[0].landmarks).toHaveLength(21);
  });
  it("pinch acquires once and releases once", () => {
    const { run } = rig();
    run([syntheticHand(0.5, 0.4, false)]);
    const a = run([syntheticHand(0.5, 0.4, true)], 30);
    expect(types(a)).toEqual(["pinchStart"]);
    expect(types(run([syntheticHand(0.5, 0.4, false)], 30))).toEqual(["pinchEnd"]);
  });
  it("single-frame pinch glitches are ignored (temporal hysteresis)", () => {
    const { run } = rig();
    run([syntheticHand(0.5, 0.4, false)]);
    expect(types(run([syntheticHand(0.5, 0.4, true)], 1))).toEqual([]);
    expect(types(run([syntheticHand(0.5, 0.4, false)]))).toEqual([]);
  });
  it("jitter stays inside the dead zone", () => {
    const { run } = rig();
    run([syntheticHand(0.5, 0.4, true)], 20);
    const out: GestureEvent[] = [];
    for (let i = 0; i < 30; i++) out.push(...run([syntheticHand(0.5 + (i % 2 ? 0.002 : -0.002), 0.4, true)], 1));
    expect(moves(out).every((m) => m.dx === 0 && m.dy === 0)).toBe(true);
  });
  it("drag follows mirrored viewport coordinates", () => {
    const { run } = rig();
    run([syntheticHand(0.3, 0.4, true)], 20);
    const last = moves(run([syntheticHand(0.5, 0.4, true)], 30)).pop()!;
    expect(last.dx).toBeGreaterThan(0.15);
    expect(Math.abs(last.dy)).toBeLessThan(0.02);
  });
  it("tracking loss freezes, then cancels without committing", () => {
    const { engine, run, wait } = rig();
    run([syntheticHand(0.5, 0.4, true)], 10);
    expect(types(run([], 10))).toEqual(["lost"]);
    expect(engine.state).toBe("tracking-lost");
    wait(3000);
    expect(types(run([], 3))).toEqual(["cancel"]);
  });
  it("reacquisition re-anchors without a jump", () => {
    const { run } = rig();
    run([syntheticHand(0.5, 0.4, true)], 20);
    const before = moves(run([syntheticHand(0.6, 0.4, true)], 20)).pop()!;
    run([], 10);
    const after = run([syntheticHand(0.2, 0.6, true)], 3);
    expect(types(after)).toContain("recovered");
    expect(Math.abs(moves(after)[0].dx - before.dx)).toBeLessThan(0.02);
  });
  it("release after reacquisition asks for confirmation", () => {
    const { run } = rig();
    run([syntheticHand(0.5, 0.4, true)], 10);
    run([], 10);
    const e = run([syntheticHand(0.5, 0.4, false)], 8).find((x) => x.type === "pinchEnd");
    expect(e).toMatchObject({ needsConfirm: true });
  });
  it("keeps two hand identities and prefers the dominant hand", () => {
    const { engine, run } = rig();
    const l = () => syntheticHand(0.25, 0.4, false, "Left");
    const r = () => syntheticHand(0.7, 0.4, false, "Right");
    const first = run([l(), r()]).filter((x) => x.type === "hover").pop();
    const ids = Object.fromEntries(engine.hands.map((h) => [h.handedness, h.id]));
    run([r(), l()]); // detector returns them in the opposite order
    expect(Object.fromEntries(engine.hands.map((h) => [h.handedness, h.id]))).toEqual(ids);
    expect((first as { x: number }).x).toBeGreaterThan(0.6);
  });
  it("two pinching hands report distance ratio", () => {
    const { run } = rig();
    run([syntheticHand(0.35, 0.4, false, "Left"), syntheticHand(0.65, 0.4, false)]);
    const ev = run([syntheticHand(0.35, 0.4, true, "Left"), syntheticHand(0.65, 0.4, true)], 10);
    expect(types(ev)).toContain("twoStart");
    const wide = run([syntheticHand(0.2, 0.4, true, "Left"), syntheticHand(0.8, 0.4, true)], 30);
    const m = wide.filter((x) => x.type === "twoMove").pop() as Extract<GestureEvent, { type: "twoMove" }>;
    expect(m.ratio).toBeGreaterThan(1.6);
  });
  it("suspend (hidden tab) cancels an active manipulation", () => {
    const { engine, run } = rig();
    run([syntheticHand(0.5, 0.4, true)], 10);
    expect(types(engine.suspend())).toEqual(["cancel"]);
    expect(engine.state).toBe("suspended");
  });
  it("One Euro filter smooths noise and follows steps", () => {
    const f = new OneEuro();
    let v = 0;
    for (let i = 0; i < 60; i++) v = f.filter(0.5 + (i % 2 ? 0.003 : -0.003), i * 33);
    expect(Math.abs(v - 0.5)).toBeLessThan(0.002);
    for (let i = 60; i < 75; i++) v = f.filter(0.9, i * 33);
    expect(v).toBeGreaterThan(0.88);
  });
});
