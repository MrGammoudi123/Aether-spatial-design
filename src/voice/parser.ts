/**
 * Deterministic English intent parser shared by speech, typed input and tests.
 * No eval, no model: text -> validated, structured intent. Lengths are returned in mm.
 * To add a language, provide another parse() that emits the same Intent union.
 */
import type { BooleanOp, FaceName, PrimitiveType } from "../types";

export type ToolName = "select" | "move" | "rotate" | "scale" | "extrude" | "fillet" | "chamfer" | "hole" | "shell" | "measure" | "section" | "print" | "create" | "boolean" | "sketch";
export type Axis = "x" | "y" | "z";
export type Dim = "width" | "depth" | "height" | "diameter" | "inner" | "top" | "section";

export type Intent =
  | { intent: "create"; type: Exclude<PrimitiveType, "mesh">; params: Record<string, number> }
  | { intent: "select"; target: "kind" | "last" | "all" | "face" | "thisEdge" | "allEdges" | "verticalEdges" | "topEdges" | "bottomEdges" | "none"; face?: FaceName; kind?: string }
  | { intent: "tool"; tool: ToolName }
  | { intent: "move"; axis: Axis; distance: number }
  | { intent: "lock"; lock: "x" | "y" | "z" | "xy" | "xz" | "yz" | "none" }
  | { intent: "space"; space: "world" | "local" }
  | { intent: "rotate"; angle: number; axis: Axis }
  | { intent: "scale"; factor: number; dim?: Dim }
  | { intent: "set"; dim: Dim; value: number }
  | { intent: "align"; mode: "center" | "floor" | "resetRotation" }
  | { intent: "extrude"; distance?: number }
  | { intent: "fillet" | "chamfer"; radius?: number; edges?: "vertical" | "all" | "top" | "bottom" }
  | { intent: "setRadius"; value: number }
  | { intent: "hole"; diameter?: number; depth?: number }
  | { intent: "shell"; thickness?: number }
  | { intent: "setThickness"; value: number }
  | { intent: "boolean"; op: BooleanOp }
  | { intent: "duplicate" }
  | { intent: "mirror"; axis: Axis }
  | { intent: "pattern"; kind: "linear" | "circular"; count: number; spacing?: number }
  | { intent: "view"; view: "front" | "top" | "right" | "iso" | "focus" }
  | { intent: "display"; what: "measurements" | "wireframe" | "engineering" | "holographic" | "realistic" | "exploded" | "spatial" | "presentation"; on: boolean }
  | { intent: "section"; on: boolean; axis?: Axis; position?: number }
  | { intent: "measure"; what: "edge" | "volume" | "area" }
  | { intent: "mode"; name: "precision" | "snapping"; on: boolean }
  | { intent: "control"; action: "confirm" | "cancel" | "stop" | "undo" | "redo" | "delete" | "save" | "help" }
  | { intent: "print"; action: "prepare" | "check" | "place" | "slice" | "layer" | "next" | "prev" | "simulate" | "pause" | "export" | "exit"; value?: number }
  | { intent: "clarify"; message: string }
  | { intent: "unknown"; text: string };

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** Replace spoken numbers ("one hundred and five", "zero point two", "minus forty five") with digits. */
export function wordsToNumbers(text: string): string {
  const tok = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  const digit = (w: string) => (w in UNITS && UNITS[w] < 10 ? UNITS[w] : w === "oh" ? 0 : /^\d$/.test(w) ? +w : null);
  let i = 0;
  while (i < tok.length) {
    let value = 0, used = false, last: "unit" | "teen" | "tens" | "hundred" | null = null;
    let j = i;
    for (; j < tok.length; j++) {
      const w = tok[j];
      if (w in TENS && (last === null || last === "hundred")) (value += TENS[w]), (last = "tens"), (used = true);
      else if (w in UNITS && UNITS[w] < 10 && (last === null || last === "tens" || last === "hundred")) (value += UNITS[w]), (last = "unit"), (used = true);
      else if (w in UNITS && UNITS[w] >= 10 && (last === null || last === "hundred")) (value += UNITS[w]), (last = "teen"), (used = true);
      else if (w === "hundred" && (used || tok[j - 1] === "a")) (value = (value || 1) * 100), (last = "hundred"), (used = true);
      else if (w === "and" && last === "hundred" && (tok[j + 1] in UNITS || tok[j + 1] in TENS)) continue;
      else break;
    }
    let str = used ? String(value) : /^\d+(\.\d+)?$/.test(tok[i]) ? tok[i] : null;
    if (!used && str !== null) j = i + 1;
    if (tok[j] === "point" && digit(tok[j + 1] ?? "") !== null) {
      // decimals are read digit by digit
      let dec = "";
      let k = j + 1;
      while (k < tok.length) {
        const d = digit(tok[k]);
        if (d !== null) dec += d;
        else if (/^\d+$/.test(tok[k])) dec += tok[k];
        else break;
        k++;
      }
      str = `${str ?? "0"}.${dec}`;
      j = k;
    }
    if (str === null) {
      out.push(tok[i]);
      i++;
    } else {
      out.push(str);
      i = j;
    }
  }
  return out.join(" ").replace(/\b(minus|negative) (\d)/g, "-$2");
}

export function normalize(raw: string): string {
  let t = raw.toLowerCase().replace(/°/g, " degrees ").replace(/(\d)\s*[×*]\s*(\d)/g, "$1 by $2").replace(/(\d)x(\d)/g, "$1 by $2");
  t = t.replace(/(\d)(mm|cm|inches|inch)\b/g, "$1 $2");
  t = t.replace(/[,!?;:"']/g, " ").replace(/\.(?!\d)/g, " ").replace(/(\D)-(?=[a-z])/g, "$1 ");
  t = t.replace(/\bmilli meters?\b/g, "mm").replace(/\b(millimet(er|re)s?|mils?)\b/g, "mm").replace(/\bcentimet(er|re)s?\b/g, "cm");
  t = t.replace(/\bfill it\b|\bfill at\b|\bfilet\b/g, "fillet").replace(/\bshamfer\b/g, "chamfer");
  t = t.replace(/\bs t l\b/g, "stl");
  return wordsToNumbers(t).replace(/\s+/g, " ").trim();
}

interface Num {
  value: number; // mm
  raw: number;
  index: number;
  end: number;
}

function numbers(t: string): Num[] {
  const re = /(-?\d*\.?\d+)\s*(mm|cm|inches|inch)?/g;
  const found: (Num & { unit?: string })[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) found.push({ raw: +m[1], value: +m[1], unit: m[2], index: m.index, end: m.index + m[0].length });
  const fallback = [...found].reverse().find((f) => f.unit)?.unit;
  for (const f of found) {
    const u = f.unit ?? fallback ?? "mm";
    f.value = +(f.raw * (u === "cm" ? 10 : u.startsWith("inch") ? 25.4 : 1)).toFixed(4);
  }
  return found;
}

const DIM_WORDS: [Dim | "radius", RegExp][] = [
  ["inner", /inner diameter|inside diameter|bore/],
  ["top", /top diameter/],
  ["section", /section|tube diameter|thickness of the ring/],
  ["diameter", /outer diameter|diameter/],
  ["radius", /radius/],
  ["width", /width|wide/],
  ["depth", /depth|deep|length|long/],
  ["height", /height|high|tall|thick/],
];

/** Find "diameter 30", "diameter of 30" or "30 mm wide" style pairs. */
function namedDims(t: string, nums: Num[]): { dims: Record<string, number>; used: Set<number> } {
  const dims: Record<string, number> = {};
  const used = new Set<number>();
  let text = t;
  for (const [key, re] of DIM_WORDS) {
    const src = re.source;
    const before = new RegExp(`(?:${src})(?: of| to| is)? (?=-?\\.?\\d)`, "g").exec(text);
    let n: Num | undefined;
    if (before) n = nums.find((x) => x.index === before.index + before[0].length);
    if (!n) {
      const after = new RegExp(`(-?\\d*\\.?\\d+)(?: mm| cm| inches| inch)?(?: in)? (?:${src})\\b`).exec(text);
      if (after) n = nums.find((x) => x.index === after.index);
    }
    if (n && !used.has(n.index)) {
      dims[key] = n.value;
      used.add(n.index);
      text = text.replace(re, (s) => "_".repeat(s.length));
    }
  }
  return { dims, used };
}

const axisIn = (t: string): Axis | undefined => (/\b(z|zed|zee)\b/.test(t) ? "z" : /\b(y|why)\b/.test(t) ? "y" : /\b(x|ex)\b/.test(t) ? "x" : undefined);
const faceIn = (t: string): FaceName | undefined => (t.match(/\b(top|bottom|front|back|left|right)\b/)?.[1] as FaceName | undefined);

export function parse(raw: string): Intent {
  const t = normalize(raw);
  if (!t) return { intent: "unknown", text: raw };
  const nums = numbers(t);
  const n0 = nums[0];
  const has = (re: RegExp) => re.test(t);

  // control words
  if (has(/^(undo)( that| it| last)?$/)) return { intent: "control", action: "undo" };
  if (has(/^(redo)( that| it)?$/)) return { intent: "control", action: "redo" };
  if (has(/^(confirm|yes|apply|accept|commit)( that| it)?$/)) return { intent: "control", action: "confirm" };
  if (has(/^(cancel|never mind|abort)( that| it)?$/)) return { intent: "control", action: "cancel" };
  if (has(/^(stop|freeze|halt)$|^stop listening$/)) return { intent: "control", action: "stop" };
  if (has(/\bsave\b.*\bproject\b|^save$/)) return { intent: "control", action: "save" };
  if (has(/^(help|show (the )?commands|what can i say)$/)) return { intent: "control", action: "help" };
  if (has(/^(delete|remove|erase)( (the )?(selected|selection|this|it|object|current object))*$/)) return { intent: "control", action: "delete" };
  if (has(/^(delete|remove|erase)\b/)) return { intent: "clarify", message: "Say “delete selected” to delete the current object." };

  // printing
  if (has(/(exit|leave|close) print|back to (modeling|design)|modeling mode/)) return { intent: "print", action: "exit" };
  if (has(/prepare .*print|print (studio|mode|preparation)/)) return { intent: "print", action: "prepare" };
  if (has(/check.*print|printability/)) return { intent: "print", action: "check" };
  if (has(/(place|put|drop).*(print bed|build plate|bed)\b/)) return { intent: "print", action: "place" };
  if (has(/\bslice\b/)) return { intent: "print", action: "slice", value: n0?.value };
  if (has(/next layer/)) return { intent: "print", action: "next" };
  if (has(/previous layer|last layer back|layer down/)) return { intent: "print", action: "prev" };
  if (has(/\b(show|go to|view)? ?layer (number )?\d/)) return { intent: "print", action: "layer", value: n0?.raw };
  if (has(/(start|play|run|resume).*(simulation|print)/)) return { intent: "print", action: "simulate" };
  if (has(/(pause|stop).*(simulation|print|playback)|^pause$/)) return { intent: "print", action: "pause" };
  if (has(/export.*(stl|model)|download stl|^export$/)) return { intent: "print", action: "export" };

  // modes and display
  if (has(/precision( mode)?/)) return { intent: "mode", name: "precision", on: !has(/disable|off|exit|stop/) };
  if (has(/snapping|snap\b/)) return { intent: "mode", name: "snapping", on: !has(/disable|off|stop/) };
  const off = has(/\b(hide|disable|off|exit|close)\b/);
  if (has(/measurements|dimensions$/) && has(/show|hide|enable|disable/)) return { intent: "display", what: "measurements", on: !off };
  if (has(/wireframe/)) return { intent: "display", what: "wireframe", on: !off };
  if (has(/holographic|hologram/)) return { intent: "display", what: "holographic", on: !off };
  if (has(/realistic|studio (view|mode)/)) return { intent: "display", what: "realistic", on: !off };
  if (has(/engineering (view|mode)/)) return { intent: "display", what: "engineering", on: true };
  if (has(/explode/)) return { intent: "display", what: "exploded", on: !off };
  if (has(/spatial mode|distraction free/)) return { intent: "display", what: "spatial", on: !off };
  if (has(/presentation|turntable/)) return { intent: "display", what: "presentation", on: !off };
  if (has(/section|inside|cross.?section|cut ?away/) && !has(/section diameter/)) {
    return { intent: "section", on: !off, axis: axisIn(t), position: n0?.value };
  }
  if (has(/measure.*edge/)) return { intent: "measure", what: "edge" };
  if (has(/volume/)) return { intent: "measure", what: "volume" };
  if (has(/surface area/)) return { intent: "measure", what: "area" };
  if (has(/\b(front|top|right|side) view\b|view from (the )?(front|top|right)/)) return { intent: "view", view: has(/front/) ? "front" : has(/top/) ? "top" : "right" };
  if (has(/isometric|iso view/)) return { intent: "view", view: "iso" };
  if (has(/focus|frame (the )?selection|zoom to/)) return { intent: "view", view: "focus" };

  // selection
  if (has(/^select( tool| mode)?$/)) return { intent: "tool", tool: "select" };
  if (has(/^(deselect|select nothing|clear selection)/)) return { intent: "select", target: "none" };
  if (has(/^select\b/)) {
    if (has(/vertical edges/)) return { intent: "select", target: "verticalEdges" };
    if (has(/top edges/)) return { intent: "select", target: "topEdges" };
    if (has(/bottom edges/)) return { intent: "select", target: "bottomEdges" };
    if (has(/all (the )?edges/)) return { intent: "select", target: "allEdges" };
    if (has(/edge/)) return { intent: "select", target: "thisEdge" };
    if (has(/face|side/)) {
      const face = faceIn(t);
      return face ? { intent: "select", target: "face", face } : { intent: "clarify", message: "Which face? Say top, bottom, front, back, left or right — or point and pinch." };
    }
    if (has(/all|everything/)) return { intent: "select", target: "all" };
    if (has(/last|latest|newest/)) return { intent: "select", target: "last" };
    const kind = t.match(/\b(cube|box|cylinder|sphere|ball|cone|torus|tube|plate)\b/)?.[1];
    if (kind) return { intent: "select", target: "kind", kind };
    return { intent: "clarify", message: "Select what? Try “select the cube” or “select the top face”." };
  }

  // booleans and copies
  if (has(/\b(merge|union|combine|join)\b/)) return { intent: "boolean", op: "union" };
  if (has(/\bsubtract\b/)) return { intent: "boolean", op: "subtract" };
  if (has(/\bintersect(ion)?\b/)) return { intent: "boolean", op: "intersect" };
  if (has(/linear (pattern|array)/)) return { intent: "pattern", kind: "linear", count: n0?.raw ?? 3, spacing: nums[1]?.value };
  if (has(/circular (pattern|array)/)) return { intent: "pattern", kind: "circular", count: n0?.raw ?? 6 };
  if (has(/^(duplicate|copy|clone)\b/)) return { intent: "duplicate" };
  if (has(/\bmirror\b/)) {
    const axis = axisIn(t);
    return axis ? { intent: "mirror", axis } : { intent: "clarify", message: "Mirror across which axis — X, Y or Z?" };
  }

  // locks and coordinate space
  if (has(/\block\b|\bunlock\b|free movement|move along/)) {
    if (has(/unlock|free/)) return { intent: "lock", lock: "none" };
    const plane = t.match(/\b(x y|x z|y z|xy|xz|yz)\b/)?.[1].replace(" ", "") as "xy" | "xz" | "yz" | undefined;
    const axis = plane ?? axisIn(t);
    return axis ? { intent: "lock", lock: axis } : { intent: "clarify", message: "Lock which axis or plane?" };
  }
  if (has(/(world|local) (axis|axes|space|coordinates)/)) return { intent: "space", space: has(/local/) ? "local" : "world" };

  // alignment
  if (has(/center (the )?(object|it|selection)|^center$/)) return { intent: "align", mode: "center" };
  if (has(/on (the )?(floor|ground)|drop (it|to floor)/)) return { intent: "align", mode: "floor" };
  if (has(/reset rotation/)) return { intent: "align", mode: "resetRotation" };

  // create
  const shapeWord = t.match(/\b(cube|box|block|cylinder|sphere|ball|cone|torus|donut|ring|tube|pipe|plate)\b/)?.[1];
  if (has(/\b(create|make|add|new|build|insert)\b/) && shapeWord && !has(/\bhole\b|make it/)) {
    let type = ({ cube: "box", block: "box", ball: "sphere", donut: "torus", ring: "torus", pipe: "tube" } as Record<string, string>)[shapeWord] ?? shapeWord;
    if (has(/hollow cylinder/)) type = "tube";
    const { dims, used } = namedDims(t, nums);
    if (dims.radius !== undefined) dims.diameter = dims.radius * 2;
    delete dims.radius;
    const free = nums.filter((n) => !used.has(n.index)).map((n) => n.value);
    const order: Record<string, Dim[]> = {
      box: ["width", "depth", "height"], plate: ["width", "depth", "height"], cylinder: ["diameter", "height"],
      tube: ["diameter", "inner", "height"], sphere: ["diameter"], cone: ["diameter", "height"], torus: ["diameter", "section"],
    };
    const keys = order[type].filter((k) => dims[k] === undefined);
    if (shapeWord === "cube") {
      const s = free[0] ?? dims.width ?? dims.height ?? dims.depth;
      if (s !== undefined) dims.width = dims.depth = dims.height = s;
    } else free.slice(0, keys.length).forEach((v, i) => (dims[keys[i]] = v));
    if (nums.some((n) => n.raw <= 0)) return { intent: "clarify", message: "Dimensions must be greater than zero." };
    return { intent: "create", type: type as Exclude<PrimitiveType, "mesh">, params: dims };
  }

  // dimensions without a shape word ("create 80 by 50 by 20") describe a box
  if (has(/^(create|make) (a |an )?-?[\d.]+( mm| cm| inches| inch)? by /) && nums.length === 3 && nums.every((n) => n.raw > 0))
    return { intent: "create", type: "box", params: { width: nums[0].value, depth: nums[1].value, height: nums[2].value } };

  // modeling
  if (has(/fillet|\bround(ed)?\b|chamfer|bevel/)) {
    const kind = has(/chamfer|bevel/) ? "chamfer" : "fillet";
    if (has(/(set|change).*(radius|distance)/) && n0) return { intent: "setRadius", value: n0.value };
    const edges = has(/vertical/) ? "vertical" : has(/top/) ? "top" : has(/bottom/) ? "bottom" : has(/all|corners|everything/) ? "all" : undefined;
    return { intent: kind, radius: n0?.value, edges };
  }
  if (has(/radius/) && n0) return { intent: "setRadius", value: n0.value };
  if (has(/\bhole\b|drill|cut through/)) {
    const { dims } = namedDims(t, nums);
    const depth = has(/blind|deep/) ? dims.depth : undefined;
    const diameter = dims.diameter ?? (dims.radius ? dims.radius * 2 : n0?.value);
    return { intent: "hole", diameter: diameter === depth ? nums[1]?.value : diameter, depth };
  }
  if (has(/wall thickness/) && n0) return { intent: "setThickness", value: n0.value };
  if (has(/hollow|shell/)) return { intent: "shell", thickness: n0?.value };
  if (has(/extrude|push|pull/)) {
    const sign = has(/inward|push .*in\b|down|into/) ? -1 : 1;
    return { intent: "extrude", distance: n0 ? Math.abs(n0.value) * (n0.value < 0 ? -1 : sign) : undefined };
  }

  // transforms
  if (has(/\brotate|\bturn\b/)) {
    if (!n0) return { intent: "tool", tool: "rotate" };
    return { intent: "rotate", angle: n0.raw, axis: axisIn(t) ?? "z" };
  }
  if (has(/twice|double|half|triple|times (as )?|(bigger|smaller|larger|scale) .*(by|percent)|\d+ percent/)) {
    let factor = has(/twice|double/) ? 2 : has(/half/) ? 0.5 : has(/triple/) ? 3 : n0?.raw ?? 1;
    if (has(/percent/) && n0) factor = has(/smaller/) ? 1 - n0.raw / 100 : has(/bigger|larger/) ? 1 + n0.raw / 100 : n0.raw / 100;
    const dim: Dim | undefined = has(/tall|high/) ? "height" : has(/wide/) ? "width" : has(/deep|long/) ? "depth" : undefined;
    return factor > 0 ? { intent: "scale", factor, dim } : { intent: "clarify", message: "Scale factor must be positive." };
  }
  if (has(/\b(set|change|make)\b/) && n0) {
    const { dims } = namedDims(t, nums);
    const [key, value] = Object.entries(dims)[0] ?? [];
    if (key) return { intent: "set", dim: (key === "radius" ? "diameter" : key) as Dim, value: key === "radius" ? value * 2 : value };
  }
  if (has(/\b(move|nudge|shift|raise|lower)\b/)) {
    if (!n0) return { intent: "tool", tool: "move" };
    let axis = axisIn(t);
    let sign = 1;
    if (has(/\b(up|raise)\b/)) axis = "z";
    else if (has(/\b(down|lower)\b/)) (axis = "z"), (sign = -1);
    else if (has(/\bleft\b/)) (axis = "x"), (sign = -1);
    else if (has(/\bright\b/)) axis = "x";
    else if (has(/\b(back|backward|away)\b/)) axis = "y";
    else if (has(/\b(forward|front|toward)\b/)) (axis = "y"), (sign = -1);
    return axis ? { intent: "move", axis, distance: sign * n0.value } : { intent: "clarify", message: "Move in which direction? Up, down, left, right, or along X, Y or Z." };
  }

  const tool = t.match(/^(?:(?:use|switch to|activate) (?:the )?)?(select|move|rotate|scale|extrude|fillet|chamfer|measure|section|sketch)(?: tool| mode)?$/)?.[1];
  if (tool) return { intent: "tool", tool: tool as ToolName };
  return { intent: "unknown", text: raw };
}
