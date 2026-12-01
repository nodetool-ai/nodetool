// typed-document.md: counts the calls to the JSON views of the typed document
// (documentObject, clipObject, trackObject, clipsJson) that have no
// `json-boundary: <reason>` comment on the same line. A JSON view is allowed
// only where the whole object leaves the process or enters a JSON-only API.
// A field read straight from a view (`view(...).value(` or `view(...)[`) is
// not a boundary, so it counts even on a marked line. The counts only fall.
// Run: node json-views.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const CEILING = 471;
const FIELD_READ_CEILING = 125;

const native = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const roots = ["timeline/src", "timeline/qml", "timeline/tests", "timeline-player/src", "timeline-player/qml", "timeline-player/tests"];
const call = /\b(documentObject|clipObject|trackObject|clipsJson)\s*\(/g;
const extensions = /\.(cpp|h|mm)$/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { yield* files(path); }
    else if (extensions.test(name)) { yield path; }
  }
}

// The view calls on this line whose result is read with `.value(` or `[`.
function fieldReads(code) {
  let found = 0;
  for (const match of code.matchAll(call)) {
    let depth = 1;
    let i = match.index + match[0].length;
    for (; i < code.length && depth > 0; ++i) {
      if (code[i] === "(") { ++depth; } else if (code[i] === ")") { --depth; }
    }
    if (depth === 0 && /^\s*(\.\s*value\s*\(|\[)/.test(code.slice(i))) { ++found; }
  }
  return found;
}

const perFile = [];
const readFiles = [];
let total = 0;
let totalReads = 0;
let inspected = 0;
for (const root of roots) {
  let dir;
  try { dir = statSync(join(native, root)) && join(native, root); } catch { continue; }
  for (const path of files(dir)) {
    ++inspected;
    let count = 0;
    let reads = 0;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const code = line.replace(/\/\/.*$/, "");
      reads += fieldReads(code);
      if (line.includes("json-boundary")) { continue; }
      count += (code.match(call) ?? []).length;
    }
    if (count > 0) { perFile.push([count, relative(native, path)]); total += count; }
    if (reads > 0) { readFiles.push([reads, relative(native, path)]); totalReads += reads; }
  }
}
if (inspected === 0) { console.error("json-views: no source file inspected"); process.exit(2); }
if (process.argv.includes("--list")) {
  perFile.sort((a, b) => b[0] - a[0]);
  for (const [count, path] of perFile) { console.log(`${count}\t${path}`); }
  readFiles.sort((a, b) => b[0] - a[0]);
  for (const [count, path] of readFiles) { console.log(`${count}\tfield reads\t${path}`); }
}
console.log(`unmarked JSON views: ${total} in ${perFile.length} files (ceiling ${CEILING}, ${inspected} files inspected)`);
if (total > CEILING) {
  console.error(`json-views: ${total} exceeds the ceiling ${CEILING}. Read the typed node, or mark a real boundary with // json-boundary: <reason>.`);
  process.exit(1);
}
console.log(`field reads through a JSON view: ${totalReads} in ${readFiles.length} files (ceiling ${FIELD_READ_CEILING})`);
if (totalReads > FIELD_READ_CEILING) {
  console.error(`json-views: ${totalReads} field reads exceed the ceiling ${FIELD_READ_CEILING}. Read the typed node field.`);
  process.exit(1);
}
