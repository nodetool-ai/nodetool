// Counts non-boundary Qt JSON mentions (`QJsonObject`, `QJsonArray`, `QJsonValue`,
// `QJsonDocument`, `QJsonParseError`) in `native/node-editor/src/` (excluding
// `src/model/generated/`). Lines with `// json-boundary: <reason>` are allowed
// at true wire/file/clipboard/opaque-payload boundaries.
//
// Ceilings only fall. Run: node native/node-editor/tests/ratchets/json-usage.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const TOTAL_CEILING = 1855;
const SUBSYSTEM_CEILINGS = {
  canvas: 50,
  document: 308,
  graph: 370,
  interfaces: 62,
  layout: 14,
  library: 14,
  media: 12,
  properties: 159,
  run: 221,
  server: 372,
  ui: 266,
  root: 7
};

const nodeEditorRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const srcRoot = join(nodeEditorRoot, "src");
const generatedPrefix = join(srcRoot, "model", "generated");
const jsonRe = /\bQJson(?:Object|Array|Value|Document|ParseError)\b/g;
const extensions = /\.(cpp|h|mm)$/;

function* walkFiles(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (full === generatedPrefix) continue;
    if (statSync(full).isDirectory()) {
      yield* walkFiles(full);
    } else if (extensions.test(name)) {
      yield full;
    }
  }
}

const showList = process.argv.includes("--list");
const bySubsystem = Object.fromEntries(Object.keys(SUBSYSTEM_CEILINGS).map((k) => [k, 0]));
const perFile = [];
let total = 0;

for (const path of walkFiles(srcRoot)) {
  const rel = relative(srcRoot, path).replace(/\\/g, "/");
  const subsystem = rel.includes("/") ? rel.split("/")[0] : "root";
  let count = 0;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.includes("json-boundary")) continue;
    const code = line.replace(/\/\/.*$/, "");
    if (jsonRe.test(code)) {
      count += 1;
    }
    jsonRe.lastIndex = 0;
  }
  if (count > 0) {
    perFile.push([count, rel]);
    bySubsystem[subsystem] = (bySubsystem[subsystem] ?? 0) + count;
    total += count;
  }
}

if (showList) {
  for (const [count, rel] of perFile.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]))) {
    console.log(`${String(count).padStart(4)}  src/${rel}`);
  }
  console.log("");
}

console.log(`json-usage: total=${total}/${TOTAL_CEILING}`);
let failed = false;
if (total > TOTAL_CEILING) {
  console.error(`FAIL: total ${total} exceeds ceiling ${TOTAL_CEILING}`);
  failed = true;
} else if (total < TOTAL_CEILING) {
  console.log(`NOTE: total dropped to ${total} (ceiling ${TOTAL_CEILING}) — lower TOTAL_CEILING`);
}

for (const [sub, ceiling] of Object.entries(SUBSYSTEM_CEILINGS)) {
  const actual = bySubsystem[sub] ?? 0;
  const mark = actual > ceiling ? "FAIL" : actual < ceiling ? "LOWER" : "ok";
  console.log(`  ${sub.padEnd(12)} ${String(actual).padStart(4)} / ${String(ceiling).padStart(4)}  ${mark}`);
  if (actual > ceiling) {
    failed = true;
  }
}

if (failed) {
  process.exit(1);
}
