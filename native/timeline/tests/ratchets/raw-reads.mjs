// typed-document.md step 3.5: the JSON `raw` members are gone from the C++
// timeline and timeline player. Any `.raw` or `->raw` in their C++ fails. Run: node raw-reads.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const CEILING = 0;

const native = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const roots = ["timeline/src", "timeline/qml", "timeline/tests", "timeline-player/src", "timeline-player/qml", "timeline-player/tests"];
const pattern = /(\.|->)raw\b/g;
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
    const count = (readFileSync(path, "utf8").match(pattern) ?? []).length;
    if (count > 0) { perFile.push([count, relative(native, path)]); total += count; }
  }
}
if (inspected === 0) { console.error("raw-reads: no source file inspected"); process.exit(2); }
if (process.argv.includes("--list")) {
  perFile.sort((a, b) => b[0] - a[0]);
  for (const [count, path] of perFile) { console.log(`${count}\t${path}`); }
}
console.log(`raw reads: ${total} in ${perFile.length} files (ceiling ${CEILING}, ${inspected} files inspected)`);
if (total > CEILING) {
  console.error(`raw-reads: ${total} exceeds the ceiling ${CEILING}. Read the typed node instead.`);
  process.exit(1);
}
