/**
 * Pure gesture engine: landmark frames in, interaction events out.
 * Coordinates are already mirrored/mapped to the viewport (0..1).
 * The same engine consumes webcam frames, pointer rehearsal frames and test fixtures.
 */
export interface Pt {
  x: number;
  y: number;
  z: number;
}
export interface RawHand {
  landmarks: Pt[];
  handedness: "Left" | "Right";
  score: number;
}
export interface Hand extends RawHand {
  id: number;
  pinching: boolean;
  pinchRatio: number;
  cursor: Pt;
  palm: Pt;
  roll: number;
  size: number;
  pose: "pinch" | "open" | "fist" | "point" | "other";
}

export type GestureState = "idle" | "hovering" | "manipulating" | "two-hand" | "tracking-lost" | "suspended" | "frozen";

export type GestureEvent =
  | { type: "hover"; x: number; y: number }
  | { type: "pinchStart"; x: number; y: number }
  | { type: "pinchMove"; x: number; y: number; dx: number; dy: number; roll: number; assist: boolean }
  | { type: "pinchEnd"; needsConfirm: boolean }
  | { type: "twoStart" }
  | { type: "twoMove"; ratio: number; angle: number; dx: number; dy: number }
  | { type: "twoEnd" }
  | { type: "lost" }
  | { type: "recovered" }
  | { type: "cancel"; reason: string }
  | { type: "freeze"; on: boolean };

/** One Euro filter (Casiez et al. 2012). */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private t = 0;
  private minCutoff: number;
  private beta: number;
  constructor(minCutoff = 1.4, beta = 6) {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }
  filter(value: number, tMs: number) {
    if (this.x === null) {
      this.x = value;
      this.t = tMs;
      return value;
    }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000);
    this.t = tMs;
    const alpha = (cut: number) => 1 / (1 + 1 / (2 * Math.PI * cut * dt));
    const d = (value - this.x) / dt;
    this.dx += alpha(1) * (d - this.dx);
    this.x += alpha(this.minCutoff + this.beta * Math.abs(this.dx)) * (value - this.x);
    return this.x;
  }
}

const dist = (a: Pt, b: Pt, aspect: number) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);

export interface GestureConfig {
  pinchOn: number;
  pinchOff: number;
  dominant: "Left" | "Right";
  aspect: number;
}

interface Track {
  id: number;
  filters: OneEuro[];
  hand: Hand;
  seen: number;
  onFrames: number;
  offFrames: number;
  outliers: number;
}

export class GestureEngine {
  config: GestureConfig = { pinchOn: 0.3, pinchOff: 0.48, dominant: "Right", aspect: 4 / 3 };
  state: GestureState = "idle";
  private tracks: Track[] = [];
  private nextId = 1;
  private active: { id: number; side: "Left" | "Right"; x0: number; y0: number; roll0: number; ox: number; oy: number; lx: number; ly: number } | null = null;
  private two: { d0: number; a0: number; cx: number; cy: number } | null = null;
  private lostAt = 0;
  private fistSince = 0;
  private fistLatch = false;
  private frozen = false;

  get hands(): Hand[] {
    return this.tracks.map((t) => t.hand);
  }

  reset(): GestureEvent[] {
    const out: GestureEvent[] = this.active || this.two ? [{ type: "cancel", reason: "Interaction interrupted" }] : [];
    this.tracks = [];
    this.active = null;
    this.two = null;
    this.frozen = false;
    this.state = "idle";
    return out;
  }

  suspend(): GestureEvent[] {
    const out = this.reset();
    this.state = "suspended";
    return out;
  }

  private analyse(track: Track, raw: RawHand, t: number) {
    const aspect = this.config.aspect;
    const lm = raw.landmarks.map((p, i) => ({
      x: track.filters[i * 2].filter(p.x, t),
      y: track.filters[i * 2 + 1].filter(p.y, t),
      z: p.z,
    }));
    const size = Math.max(1e-4, dist(lm[0], lm[9], aspect));
    const pinchRatio = dist(lm[4], lm[8], aspect) / size;
    const extended = [8, 12, 16, 20].map((tip) => dist(lm[tip], lm[0], aspect) > dist(lm[tip - 2], lm[0], aspect) * 1.12);
    const n = extended.filter(Boolean).length;
    const prev = track.hand?.pinching ?? false;
    let pinching = prev;
    const fist = n === 0 && dist(lm[4], lm[9], aspect) < size * 0.75;
    if (!prev) {
      track.onFrames = pinchRatio < this.config.pinchOn && !fist ? track.onFrames + 1 : 0;
      if (track.onFrames >= 2) (pinching = true), (track.offFrames = 0);
    } else {
      track.offFrames = pinchRatio > this.config.pinchOff ? track.offFrames + 1 : 0;
      if (track.offFrames >= 2) (pinching = false), (track.onFrames = 0);
    }
    const palm = [0, 5, 9, 13, 17].reduce((a, i) => ({ x: a.x + lm[i].x / 5, y: a.y + lm[i].y / 5, z: a.z + lm[i].z / 5 }), { x: 0, y: 0, z: 0 });
    const pose: Hand["pose"] = fist ? "fist" : pinching ? "pinch" : n === 4 ? "open" : extended[0] && n === 1 ? "point" : "other";
    track.hand = {
      ...raw,
      landmarks: lm,
      id: track.id,
      pinching,
      pinchRatio,
      pose,
      size,
      palm,
      roll: Math.atan2(lm[9].y - lm[0].y, (lm[9].x - lm[0].x) * aspect),
      cursor: pinching ? { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2, z: lm[8].z } : lm[8],
    };
    track.seen = t;
  }

  /** Match detections to tracks by wrist proximity so identities never swap. */
  private associate(raws: RawHand[], t: number) {
    const free = [...this.tracks];
    const updated: Track[] = [];
    const pairs: [number, Track, number][] = [];
    raws.forEach((r, i) => free.forEach((tr) => pairs.push([dist(r.landmarks[0], tr.hand.landmarks[0], this.config.aspect), tr, i])));
    pairs.sort((a, b) => a[0] - b[0]);
    const used = new Set<number>();
    const done = new Set<Track>();
    for (const [d, tr, i] of pairs) {
      if (used.has(i) || done.has(tr)) continue;
      if (d > 0.45) continue; // too far to be the same hand
      if (d > 0.3 && ++tr.outliers < 3) {
        // outlier rejection: a brief implausible jump is ignored, a persistent one is accepted
        used.add(i);
        done.add(tr);
        updated.push(tr);
        continue;
      }
      tr.outliers = 0;
      used.add(i);
      done.add(tr);
      this.analyse(tr, raws[i], t);
      updated.push(tr);
    }
    raws.forEach((r, i) => {
      if (used.has(i) || updated.length >= 2) return;
      const tr: Track = { id: this.nextId++, filters: Array.from({ length: 42 }, () => new OneEuro()), hand: null as unknown as Hand, seen: t, onFrames: 0, offFrames: 0, outliers: 0 };
      this.analyse(tr, r, t);
      updated.push(tr);
    });
    // tracks briefly missing are retained for 150 ms
    for (const tr of free) if (!done.has(tr) && t - tr.seen < 150) updated.push(tr);
    this.tracks = updated;
  }

  update(raws: RawHand[], t: number): GestureEvent[] {
    const out: GestureEvent[] = [];
    this.associate(raws.filter((r) => r.score >= 0.6 && r.landmarks.length === 21), t);
    const present = this.tracks.filter((tr) => t - tr.seen < 150).map((tr) => tr.hand);

    // a hand reacquired after loss gets a new track: hand the operation over to it
    if (this.active && this.state === "tracking-lost" && !present.some((h) => h.id === this.active!.id)) {
      const again = present.find((h) => h.handedness === this.active!.side);
      if (again) this.active.id = again.id;
    }

    // engaged hand: the one already manipulating, else dominant, else first
    const engaged = this.active ? present.find((h) => h.id === this.active!.id) : undefined;
    const primary = engaged ?? present.find((h) => h.handedness === this.config.dominant) ?? present[0];
    const secondary = present.find((h) => h !== primary);

    if (!present.length || (this.active && !engaged)) {
      if ((this.active || this.two) && this.state !== "tracking-lost") {
        if (this.two) {
          this.two = null;
          out.push({ type: "cancel", reason: "Tracking lost during two-hand gesture" });
          this.state = "idle";
        } else {
          this.state = "tracking-lost";
          this.lostAt = t;
          out.push({ type: "lost" });
        }
      } else if (this.state === "tracking-lost" && t - this.lostAt > 2500) {
        this.active = null;
        this.state = "idle";
        out.push({ type: "cancel", reason: "Tracking lost — operation cancelled, geometry unchanged" });
      } else if (!this.active && !this.frozen) this.state = "idle";
      return out;
    }

    // closed fist held for 600 ms toggles freeze
    if (primary!.pose === "fist" && !this.active) {
      if (!this.fistSince) this.fistSince = t;
      if (!this.fistLatch && t - this.fistSince > 600) {
        this.fistLatch = true;
        this.frozen = !this.frozen;
        out.push({ type: "freeze", on: this.frozen });
      }
    } else (this.fistSince = 0), (this.fistLatch = false);
    if (this.frozen) {
      this.state = "frozen";
      return out;
    }

    const h = primary!;
    if (this.state === "tracking-lost" && this.active) {
      // re-anchor so reacquisition never causes a positional jump
      this.active.ox = this.active.lx - h.cursor.x;
      this.active.oy = this.active.ly - h.cursor.y;
      this.state = "manipulating";
      out.push({ type: "recovered" });
      const looksPinched = h.pinchRatio < this.config.pinchOn;
      if (looksPinched) h.pinching = true;
      if (!h.pinching) {
        this.active = null;
        this.state = "hovering";
        out.push({ type: "pinchEnd", needsConfirm: true });
        return out;
      }
    }

    // two-hand mode: both hands pinching
    if (!this.active && h.pinching && secondary?.pinching) {
      const [a, b] = [h, secondary].sort((p, q) => p.cursor.x - q.cursor.x);
      const d = dist(a.cursor, b.cursor, this.config.aspect);
      const ang = Math.atan2(b.cursor.y - a.cursor.y, (b.cursor.x - a.cursor.x) * this.config.aspect);
      const cx = (a.cursor.x + b.cursor.x) / 2, cy = (a.cursor.y + b.cursor.y) / 2;
      if (!this.two) {
        this.two = { d0: Math.max(d, 0.02), a0: ang, cx, cy };
        out.push({ type: "twoStart" });
      }
      this.state = "two-hand";
      out.push({ type: "twoMove", ratio: d / this.two.d0, angle: this.two.a0 - ang, dx: cx - this.two.cx, dy: cy - this.two.cy });
      return out;
    }
    if (this.two) {
      if (h.pinching || secondary?.pinching) return out;
      this.two = null;
      this.state = "hovering";
      out.push({ type: "twoEnd" });
      return out;
    }

    if (!this.active) {
      out.push({ type: "hover", x: h.cursor.x, y: h.cursor.y });
      this.state = "hovering";
      if (h.pinching) {
        this.active = { id: h.id, side: h.handedness, x0: h.cursor.x, y0: h.cursor.y, roll0: h.roll, ox: 0, oy: 0, lx: h.cursor.x, ly: h.cursor.y };
        this.state = "manipulating";
        out.push({ type: "pinchStart", x: h.cursor.x, y: h.cursor.y });
      }
    } else if (h.pinching) {
      const x = h.cursor.x + this.active.ox, y = h.cursor.y + this.active.oy;
      this.active.lx = x;
      this.active.ly = y;
      let dx = x - this.active.x0, dy = y - this.active.y0;
      if (Math.hypot(dx, dy) < 0.006) dx = dy = 0; // dead zone
      out.push({ type: "pinchMove", x, y, dx, dy, roll: h.roll - this.active.roll0, assist: !!secondary && secondary.pose === "pinch" });
    } else {
      this.active = null;
      this.state = "hovering";
      out.push({ type: "pinchEnd", needsConfirm: false });
    }
    return out;
  }
}

/** Canonical right hand with the index tip at (x, y): used by rehearsal mode and tests. */
export function syntheticHand(x: number, y: number, pinch: boolean, handedness: "Left" | "Right" = "Right"): RawHand {
  const base: [number, number][] = [
    [0.02, 0.26], [-0.04, 0.23], [-0.08, 0.18], [-0.1, 0.13], [-0.11, 0.09],
    [-0.02, 0.13], [-0.01, 0.08], [-0.005, 0.04], [0, 0],
    [0.02, 0.12], [0.03, 0.06], [0.035, 0.02], [0.04, -0.02],
    [0.055, 0.13], [0.07, 0.08], [0.078, 0.045], [0.085, 0.015],
    [0.08, 0.15], [0.1, 0.12], [0.112, 0.095], [0.125, 0.07],
  ];
  const landmarks = base.map(([a, b]) => ({ x: x + a * 0.75, y: y + b, z: 0 }));
  if (pinch) {
    landmarks[4] = { x: x - 0.004, y: y + 0.006, z: 0 };
    landmarks[3] = { x: x - 0.035, y: y + 0.06, z: 0 };
  }
  return { landmarks, handedness, score: 0.99 };
}
