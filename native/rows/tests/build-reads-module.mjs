// Builds the reads service module for native/rows tests.
// Supplies the QuickJS host/async-hooks.mjs shim if SLICES.reads does not yet
// declare "node:async_hooks" (needed by @nodetool-ai/models db-runtime.js).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServiceModule, SLICES } from "../../graph-runner/guest/module-build.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const guestDir = join(here, "../../graph-runner/guest");
const readsDir = join(guestDir, "modules/reads");
const [outDir, compiler] = process.argv.slice(2);
if (!outDir) throw new Error("usage: build-reads-module.mjs <outDir> [compiler]");

const manifest = JSON.parse(readFileSync(join(readsDir, "manifest.json"), "utf8"));
const readSlices = { ...(SLICES?.reads ?? {}) };
if (!("node:async_hooks" in readSlices)) {
  if (existsSync(join(guestDir, "host/async-hooks.mjs"))) {
    readSlices["node:async_hooks"] = "host/async-hooks.mjs";
  } else if (existsSync(join(guestDir, "modules/documents/slices/async-hooks.mjs"))) {
    readSlices["node:async_hooks"] = "modules/documents/slices/async-hooks.mjs";
  }
}
const slices = { ...SLICES, reads: readSlices };

const out = await buildServiceModule({ entry: join(readsDir, "entry.mjs"), outDir, manifest, slices, compiler });
console.log(JSON.stringify(out));
