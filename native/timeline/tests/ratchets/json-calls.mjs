// typed-document.md step 3.4: `node.json(key)` reads a key that the schema does
// not name (an `extras` key). A schema field reads through its member or its
// `<name>Or` getter. The count of `.json(` and `->json(` calls in the sources
// stays at the ceiling. Run: node json-calls.mjs [--list]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const CEILING = 0;

const native = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const roots = ["timeline/src", "timeline-player/src"];
const pattern = /(\.|->)json\(/g;
const extensions = /\.(cpp|h|mm)$/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "generated" && name !== "third_party") { yield* files(path); } }
    else if (extensions.test(name)) { yield path; }
  }
}

let total = 0;
let inspected = 0;
for (const root of roots) {
  for (const path of files(join(native, root))) {
    ++inspected;
    const count = (readFileSync(path, "utf8").match(pattern) ?? []).length;
    if (count > 0) {
      total += count;
      if (process.argv.includes("--list")) { console.log(`${count}\t${relative(native, path)}`); }
    }
  }
}
if (inspected === 0) { console.error("json-calls: no source file inspected"); process.exit(2); }
console.log(`json( calls: ${total} (ceiling ${CEILING}, ${inspected} files inspected)`);
if (total > CEILING) {
  console.error(`json-calls: ${total} exceeds the ceiling ${CEILING}. Read the typed field or its <name>Or getter.`);
  process.exit(1);
}
