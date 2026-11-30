// typed-document.md, swarm Rule 7: counts the calls to the JSON views of the
// typed document (documentObject, clipObject, trackObject, clipsJson) that
// have no `json-boundary: <reason>` comment on the same line. A JSON view is
// allowed only where the whole object leaves the process or enters a
// JSON-only API. The count only falls. Run: node json-views.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const CEILING = 505;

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

const perFile = [];
let total = 0;
let inspected = 0;
for (const root of roots) {
  let dir;
  try { dir = statSync(join(native, root)) && join(native, root); } catch { continue; }
  for (const path of files(dir)) {
    ++inspected;
    let count = 0;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.includes("json-boundary")) { continue; }
      const code = line.replace(/\/\/.*$/, "");
      count += (code.match(call) ?? []).length;
    }
    if (count > 0) { perFile.push([count, relative(native, path)]); total += count; }
  }
}
if (inspected === 0) { console.error("json-views: no source file inspected"); process.exit(2); }
if (process.argv.includes("--list")) {
  perFile.sort((a, b) => b[0] - a[0]);
  for (const [count, path] of perFile) { console.log(`${count}\t${path}`); }
}
console.log(`unmarked JSON views: ${total} in ${perFile.length} files (ceiling ${CEILING}, ${inspected} files inspected)`);
if (total > CEILING) {
  console.error(`json-views: ${total} exceeds the ceiling ${CEILING}. Read the typed node, or mark a real boundary with // json-boundary: <reason>.`);
  process.exit(1);
}
