/**
 * Values for the compiled-check contract test: the shipped examples, samples
 * made from the zod schema itself, and seeded mutations of both. Everything is
 * deterministic, so a run compares the same values every time.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Def {
  type?: string;
  check?: string;
  checks?: Array<{ _zod: { def: Def } }>;
  minimum?: number;
  maximum?: number;
  length?: number;
  pattern?: RegExp;
  inclusive?: boolean;
  value?: number;
  entries?: Record<string, unknown>;
  values?: unknown[];
  innerType?: Schema;
  in?: Schema;
  out?: Schema;
  element?: Schema;
  items?: Schema[];
  keyType?: Schema;
  valueType?: Schema;
  options?: Schema[];
  left?: Schema;
  right?: Schema;
  shape?: Record<string, Schema>;
}
export type Schema = { _zod: { def: Def; innerType?: Schema; optin?: string; optout?: string; propValues?: Record<string, Set<unknown>> } };

const here = dirname(fileURLToPath(import.meta.url));
export const EXAMPLES = resolve(here, "../../../base-nodes/nodetool/examples");

export function readExamples(folder: string, pick: (json: Record<string, unknown>) => unknown): unknown[] {
  const dir = join(EXAMPLES, folder);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => pick(JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>))
    .filter((v) => v !== undefined);
}

/** A small seeded generator. It uses the high bits, which vary more than the low bits of this generator. */
export function random(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return Math.floor((s / 2147483648) * n);
  };
}

const HEX32 = "0123456789abcdef0123456789abcdef";
const STRING_CANDIDATES = ["x", HEX32, "a1", "2026-01-01T00:00:00.000Z", "name_1", "1", "#ffffff", "ab"];

function checksOf(schema: Schema): Def[] {
  return (schema._zod.def.checks ?? []).map((c: { _zod: { def: Def } }) => c._zod.def);
}

function stringSample(schema: Schema, pick: (n: number) => number): string {
  const checks = checksOf(schema);
  let min = 0;
  let max = Infinity;
  const patterns: RegExp[] = [];
  for (const c of checks) {
    if (c.check === "min_length" && c.minimum !== undefined) min = Math.max(min, c.minimum);
    if (c.check === "max_length" && c.maximum !== undefined) max = Math.min(max, c.maximum);
    if (c.check === "length_equals" && c.length !== undefined) min = max = c.length;
    if (c.check === "string_format" && c.pattern) patterns.push(c.pattern);
  }
  const fits = (s: string) => s.length >= min && s.length <= max && patterns.every((p) => { p.lastIndex = 0; return p.test(s); });
  const start = pick(STRING_CANDIDATES.length);
  for (let i = 0; i < STRING_CANDIDATES.length; i++) {
    const s = STRING_CANDIDATES[(start + i) % STRING_CANDIDATES.length]!;
    if (fits(s)) return s;
  }
  const padded = "a".repeat(Math.max(min, 1));
  return padded.length <= max ? padded : "a";
}

function numberSample(schema: Schema, pick: (n: number) => number): number {
  let lo = -1e6;
  let hi = 1e6;
  let int = false;
  for (const c of checksOf(schema)) {
    if (c.check === "greater_than" && c.value !== undefined) lo = Math.max(lo, c.inclusive ? c.value : c.value + 1e-3);
    if (c.check === "less_than" && c.value !== undefined) hi = Math.min(hi, c.inclusive ? c.value : c.value - 1e-3);
    if (c.check === "number_format") int = true;
  }
  const choices = [lo, hi, (lo + hi) / 2, Math.min(Math.max(1, lo), hi), Math.min(Math.max(0, lo), hi)];
  let n = choices[pick(choices.length)]!;
  if (int) n = Math.min(Math.max(Math.ceil(n), Math.ceil(lo)), Math.floor(hi));
  return n;
}

/**
 * A value made from the schema. `full` fills every optional field. The union
 * option, the enum value and the numbers rotate with the seed.
 */
export function sample(schema: Schema, seed: number, full: boolean): unknown {
  const pick = random(seed * 7919 + 17);
  const walk = (s: Schema, depth: number): unknown => {
    const d = s._zod.def;
    if (depth > 14) return undefined;
    switch (d.type) {
      case "string": return stringSample(s, pick);
      case "number": return numberSample(s, pick);
      case "boolean": return pick(2) === 0;
      case "null": return null;
      case "unknown": case "any": return depth > 6 ? "x" : { k: pick(5) };
      case "enum": { const v = Object.values(d.entries ?? {}); return v[pick(v.length)]; }
      case "literal": { const values = d.values ?? []; return values[pick(values.length)]; }
      case "optional": case "nullable": case "default": case "prefault": case "readonly":
        if (!full && pick(3) !== 0) return d.type === "nullable" ? null : undefined;
        return d.innerType ? walk(d.innerType, depth) : undefined;
      case "lazy": return depth > 4 || !s._zod.innerType ? null : walk(s._zod.innerType, depth + 1);
      case "pipe": return d.in && d.out ? walk(d.in._zod.def.type === "transform" ? d.out : d.in, depth) : undefined;
      case "transform": return "x";
      case "array": {
        let min = 0;
        let max = 3;
        for (const c of checksOf(s)) {
          if (c.check === "min_length" && c.minimum !== undefined) min = c.minimum;
          if (c.check === "max_length" && c.maximum !== undefined) max = Math.min(max, c.maximum);
          if (c.check === "length_equals" && c.length !== undefined) min = max = c.length;
        }
        const n = Math.max(min, Math.min(max, depth > 8 ? 0 : 1 + pick(2)));
        return d.element ? Array.from({ length: n }, () => walk(d.element!, depth + 1)) : [];
      }
      case "tuple": return (d.items ?? []).map((item: Schema) => walk(item, depth + 1));
      case "record": {
        const keyDef = d.keyType?._zod.def;
        const key = keyDef?.type === "enum" ? String(Object.values(keyDef.entries ?? {})[0]) : keyDef?.type === "literal" ? String((keyDef.values ?? [])[0]) : `key${pick(9)}`;
        return depth > 8 || !d.valueType ? {} : { [key]: walk(d.valueType, depth + 1) };
      }
      case "union": { const opts = d.options ?? []; return opts.length ? walk(opts[pick(opts.length)]!, depth) : undefined; }
      case "intersection": {
        const l = d.left ? walk(d.left, depth) : undefined;
        const r = d.right ? walk(d.right, depth) : undefined;
        return l && r && typeof l === "object" && typeof r === "object" ? { ...l, ...r } : l;
      }
      case "object": {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(d.shape ?? {})) {
          const value = walk(v, depth + 1);
          if (value !== undefined) out[k] = value;
        }
        return out;
      }
      default: return undefined;
    }
  };
  return walk(schema, 0);
}

const BAD = [null, "x", -1, 1.5, true, [], {}, undefined, 1e9, Number.NaN, Infinity, "", -1e9, 2, 101, "a".repeat(300)];

/** Seeded mutations: walk to a random place, then replace, delete or add one value. */
export function* mutations(base: unknown, seed: number, count: number): Generator<unknown> {
  const pick = random(seed);
  const text = JSON.stringify(base);
  for (let i = 0; i < count; i++) {
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object") {
      yield BAD[pick(BAD.length)];
      continue;
    }
    let at = value;
    for (let depth = 0; depth < 14; depth++) {
      const keys = Object.keys(at);
      if (!keys.length) {
        at[Array.isArray(at) ? 0 : `extra${i}`] = BAD[pick(BAD.length)];
        break;
      }
      const key = keys[pick(keys.length)]!;
      const next = at[key];
      if (next && typeof next === "object" && pick(6)) {
        at = next;
        continue;
      }
      const what = pick(4);
      if (what === 0) at[key] = BAD[pick(BAD.length)];
      else if (what === 1) delete at[key];
      else if (what === 2) at[Array.isArray(at) ? at.length : `unknown${i}`] = 1;
      else at[key] = typeof next === "number" ? -next - 1 : typeof next === "string" ? "" : BAD[pick(BAD.length)];
      break;
    }
    yield value;
  }
}

/** Every leaf and container path of `value`, each set once to every bad value. */
export function* leafProbes(value: unknown, limit: number): Generator<unknown> {
  const text = JSON.stringify(value);
  const shapes = new Map<string, (string | number)[]>();
  const walk = (v: unknown, path: (string | number)[]) => {
    const shape = path.map((k) => (typeof k === "number" ? "#" : k)).join(".");
    if (path.length && !shapes.has(shape)) shapes.set(shape, path);
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
  };
  walk(value, []);
  for (const path of [...shapes.values()].slice(0, limit)) {
    for (const bad of BAD) {
      const copy = JSON.parse(text);
      let node = copy;
      for (const key of path.slice(0, -1)) node = node?.[key];
      if (!node || typeof node !== "object") continue;
      node[path.at(-1)!] = bad;
      yield copy;
    }
  }
}

/** The R1 spike's large timeline, at `target` bytes: example clips, captions, MIDI notes and takes. */
export function largeTimeline(target: number): Record<string, unknown> {
  interface ExampleTimeline {
    tracks: Array<{ id: string }>;
    clips: Array<{ id: string }>;
    markers: Array<{ id: string }>;
  }
  const bundles = readExamples("timelines", (j) => j.document) as ExampleTimeline[];
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let n = 0;
  const hex = () => (++n).toString(16).padStart(32, "0");
  const tracks: unknown[] = [];
  const clips: unknown[] = [];
  const markers: unknown[] = [];
  const lists: Record<string, unknown[]> = { tracks, clips, markers };
  const doc: Record<string, unknown> = {
    tracks, clips, markers, transcript: [], scriptEnabled: true,
    tempo: { bpm: 120, offsetMs: 0, timeSignature: { beatsPerBar: 4, beatUnit: 4 } }
  };
  let bytes = JSON.stringify(doc).length;
  const push = (list: "tracks" | "clips" | "markers", items: unknown[]) => {
    lists[list]!.push(...items);
    bytes += JSON.stringify(items).length;
  };
  for (let copy = 0; bytes < target * 0.5; copy++) {
    for (const example of bundles) {
      if (bytes >= target * 0.5) break;
      let text = JSON.stringify({ tracks: example.tracks, clips: example.clips, markers: example.markers });
      for (const item of [...example.tracks, ...example.clips]) text = text.replaceAll(`"${item.id}"`, `"${item.id}_${copy}"`);
      const part = JSON.parse(text) as ExampleTimeline;
      push("tracks", part.tracks);
      push("clips", part.clips);
      push("markers", part.markers.map((m) => ({ ...m, id: `${m.id}_${copy}` })));
    }
  }
  const words = "the quick brown fox jumps over a lazy dog while two editors cut the final scene and grade it".split(" ");
  const track = (type: string, name: string) => {
    const id = hex();
    push("tracks", [{ id, name, type, index: tracks.length, visible: true, locked: false }]);
    return id;
  };
  const clip = (trackId: string, mediaType: string, startMs: number, extra: object) => ({
    id: hex(), trackId, name: `${mediaType} ${clips.length}`, startMs, durationMs: 4000, inPointMs: 0, outPointMs: 4000,
    mediaType, sourceType: "generated", status: "generated", locked: false, versions: [], currentAssetId: hex(), ...extra
  });
  const captions = track("subtitle", "Captions");
  for (let i = 0, goal = bytes + target * 0.2; bytes < goal; i++) {
    push("clips", [clip(captions, "overlay", i * 4000, {
      caption: { words: Array.from({ length: 12 }, (_, w) => ({ word: words[(i + w) % words.length], startMs: w * 333, endMs: w * 333 + 290, confidence: Math.round(rnd() * 1000) / 1000 })) },
      speaker: "Speaker 1", paragraphId: hex()
    })]);
  }
  const midi = track("midi", "Keys");
  for (let i = 0, goal = bytes + target * 0.15; bytes < goal; i++) {
    push("clips", [clip(midi, "midi", i * 4000, {
      notes: Array.from({ length: 200 }, (_, k) => ({ id: hex().slice(20), pitch: 36 + Math.floor(rnd() * 48), velocity: 1 + Math.floor(rnd() * 126), startTick: k * 120, durationTick: 110 }))
    })]);
  }
  const shots = track("video", "Shots");
  for (let i = 0; bytes < target; i++) {
    push("clips", [clip(shots, "video", i * 4000, {
      prompt: `Wide shot ${i}: ${words.join(" ")}`, provider: "fal_ai", model: "fal-ai/veo3", aspectRatio: "16:9", resolution: "1080p",
      versions: Array.from({ length: 6 }, () => ({
        id: hex(), createdAt: "2026-11-20T10:00:00.000Z", jobId: hex(), assetId: hex(), workflowUpdatedAt: "2026-11-20T09:00:00.000Z",
        dependencyHash: hex(), paramOverridesSnapshot: { prompt: words.join(" "), seed: Math.floor(rnd() * 1e9), steps: 30 },
        costCredits: 1.25, durationMs: 4000, status: "success", provider: "fal_ai", model: "fal-ai/veo3"
      }))
    })]);
  }
  return doc;
}
