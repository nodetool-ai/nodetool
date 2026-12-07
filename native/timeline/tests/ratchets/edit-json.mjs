// typed-document.md D9: counts the JSON left inside the typed edit code. An
// edit source file is a non-test C++ file under src/edit, src/music, src/midi,
// src/aiassist or src/audio/automation that names `EditResult`, or whose name
// ends in `Edit`/`Edits`/`Ops` or holds `Typed` (the typed edit helpers and the
// step pattern ops). Each hit on a
// line counts: a `json-bridge` mark, a `toJson` call (typed to JSON) and a
// `fromJson` call (JSON to typed). A line marked `json-boundary: <reason>`
// does not count: the payload, the clipboard, a CLI, a tool result, a resource
// literal or an oracle hands the edit JSON there. The mark sits on the line of
// the call. The counts only fall.
// Run: node edit-json.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const CEILING = 0;

const timeline = join(dirname(fileURLToPath(import.meta.url)), "../..");
const roots = ["src/edit", "src/music", "src/midi", "src/aiassist", "src/audio/automation"];
const hit = /json-bridge|\btoJson(?:_\w+)?\s*\(|\bfromJson(?:_\w+)?\s*\(/g;
const editFile = /\bEditResult\b/;
const editName = /(Edits?|Ops|Typed\w*)\.(cpp|h|mm)$/;
const extensions = /\.(cpp|h|mm)$/;
const test = /(^|\/)tst_|\.test\.|(^|\/)tests?\//;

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
  for (const path of files(join(timeline, root))) {
    // Forward slashes, so the test-file pattern also matches Windows paths.
    const name = relative(timeline, path).replaceAll("\\", "/");
    if (test.test(name)) { continue; }
    const text = readFileSync(path, "utf8");
    if (!editFile.test(text) && !editName.test(name)) { continue; }
    ++inspected;
    const lines = [];
    let count = 0;
    // A Windows checkout has CRLF line ends, and `.` does not match `\r`.
    text.split(/\r?\n/).forEach((line, index) => {
      if (line.includes("json-boundary")) { return; }
      // A `json-bridge` mark sits in a comment, so it counts before the comment is cut.
      const marks = (line.match(/json-bridge/g) ?? []).length;
      const code = line.replace(/\/\/.*$/, "");
      const calls = (code.match(hit) ?? []).filter((m) => m !== "json-bridge").length;
      if (marks + calls > 0) { count += marks + calls; lines.push(`${name}:${index + 1}: ${line.trim()}`); }
    });
    if (count > 0) { perFile.push([count, name, lines]); total += count; }
  }
}
if (inspected === 0) { console.error("edit-json: no edit source file inspected"); process.exit(2); }
if (process.argv.includes("--list")) {
  perFile.sort((a, b) => b[0] - a[0]);
  for (const [count, path, lines] of perFile) {
    console.log(`${count}\t${path}`);
    for (const line of lines) { console.log(`\t${line.slice(0, 200)}`); }
  }
}
console.log(`JSON in typed edit code: ${total} in ${perFile.length} files (ceiling ${CEILING}, ${inspected} edit files inspected)`);
if (total > CEILING) {
  console.error(`edit-json: ${total} exceeds the ceiling ${CEILING}. Read and write the typed structs, or mark a real boundary with // json-boundary: <reason>.`);
  process.exit(1);
}
