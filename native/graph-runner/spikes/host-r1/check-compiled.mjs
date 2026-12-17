// The compiled parse against Zod: equal output on the fixture, on every
// shipped example, and on mutations of them; a mutation Zod refuses must FAIL.
//   node check-compiled.mjs <fixture-dir>
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { timelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { collectStrippedPaths } from "@nodetool-ai/execution/timeline-debug";
import { FAIL, compileSchema } from "./compile-schema.mjs";
const here = dirname(fileURLToPath(import.meta.url));
const examples = resolve(here, "../../../../packages/base-nodes/nodetool/examples/timelines");
const compiled = compileSchema(timelineDocument);
console.log(compiled.stats);
let same = 0, refused = 0, mismatch = 0, strippedSeen = 0;
function compare(value, label) {
  const zod = timelineDocument.safeParse(value);
  const mine = compiled.parse(value);
  if (zod.success !== (mine !== FAIL)) { mismatch++; console.log("verdict differs", label, zod.error?.issues?.[0]); return; }
  if (!zod.success) { refused++; return; }
  if (JSON.stringify(zod.data) !== JSON.stringify(mine)) { mismatch++; console.log("output differs", label); return; }
  const paths = new Set();
  collectStrippedPaths(value, zod.data, "", paths);
  if (paths.size > 0) { strippedSeen++; if (!compiled.state.unknown) { mismatch++; console.log("missed strip", label, [...paths][0]); } }
  same++;
}
const fixture = readFileSync(join(process.argv[2], "document.json"), "utf8");
compare(JSON.parse(fixture), "fixture");
let seed = 3;
const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const bad = [null, "x", -1, 1.5, true, [], {}, undefined, 1e9, NaN];
for (const file of readdirSync(examples)) {
  const text = JSON.stringify(JSON.parse(readFileSync(join(examples, file), "utf8")).document);
  compare(JSON.parse(text), file);
  for (let i = 0; i < 300; i++) {
    const value = JSON.parse(text);
    // Walk to a random place, then replace, delete or add one value.
    let at = value;
    for (let depth = 0; depth < 12; depth++) {
      const keys = Object.keys(at);
      if (!keys.length) break;
      const key = keys[random(keys.length)];
      const next = at[key];
      if (next && typeof next === "object" && random(6)) { at = next; continue; }
      const what = random(3);
      if (what === 0) at[key] = bad[random(bad.length)];
      else if (what === 1) delete at[key];
      else at[Array.isArray(at) ? at.length : `unknown${i}`] = 1;
      break;
    }
    compare(value, `${file} #${i}`);
  }
}
// One leaf or container of every shape the examples and the fixture hold, with
// every bad value, so each numeric bound meets a value outside it.
const shapes = new Map();
const pristine = new Map(readdirSync(examples).map((f) => [f, JSON.stringify(JSON.parse(readFileSync(join(examples, f), "utf8")).document)]));
pristine.set("fixture", fixture);
for (const [file, text] of pristine) {
  const walk = (value, path) => {
    const shape = path.map((k) => (typeof k === "number" ? "#" : k)).join(".");
    if (path.length && !shapes.has(shape)) shapes.set(shape, { file, path });
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, i]));
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
  };
  walk(JSON.parse(text), []);
}
const values = [...bad, -1e9, 1e6, 99999, 2, 101, -0.5, "a".repeat(5000)];
for (const { file, path } of shapes.values()) {
  // The fixture is 5 MB: keep only the clip, track or marker the path is in.
  const doc = JSON.parse(pristine.get(file));
  const at = [...path];
  for (const list of ["tracks", "clips", "markers"]) {
    if (!Array.isArray(doc[list])) continue;
    const keep = at[0] === list && typeof at[1] === "number" ? [doc[list][at[1]]] : doc[list].slice(0, 1);
    doc[list] = keep;
    if (at[0] === list && typeof at[1] === "number") at[1] = 0;
  }
  const text = JSON.stringify(doc);
  for (const value of values) {
    const copy = JSON.parse(text);
    let node = copy;
    for (const key of at.slice(0, -1)) node = node?.[key];
    if (!node || typeof node !== "object") continue;
    node[at.at(-1)] = value;
    compare(copy, `${at.join(".")} = ${String(value).slice(0, 20)}`);
  }
}
console.log({ shapes: shapes.size, same, refused, strippedSeen, mismatch });
process.exit(mismatch || !refused || !strippedSeen ? 1 : 0);
