// Builds the write instance of documents: node documents/build.mjs <outDir> [nodetool-graph-runner]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServiceModule } from "../../module-build.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [outDir, compiler] = process.argv.slice(2);
if (!outDir) throw new Error("usage: build.mjs <outDir> [compiler]");
const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
const out = await buildServiceModule({ entry: join(here, "entry.mjs"), outDir, manifest, compiler });
console.log(JSON.stringify(out));
