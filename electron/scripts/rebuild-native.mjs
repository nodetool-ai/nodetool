// Native modules in the backend are N-API with prebuilt binaries, and SQLite
// uses Node's built-in `node:sqlite`. No V8-locked native addon currently
// requires a node-gyp rebuild. Kept as a documented no-op for `rebuild:native`.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

console.log(
  `No V8-locked native modules to rebuild for Node ${process.versions.node} (${process.arch}).`
);

try {
  require.resolve("node-llama-cpp/package.json");
  console.log(
    "node-llama-cpp ships prebuilt N-API binaries; no rebuild required."
  );
} catch {
  console.log("node-llama-cpp not installed; skipping.");
}
