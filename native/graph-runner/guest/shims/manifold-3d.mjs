// Guest wrapper for manifold-3d: loads manifold.wasm from bundle assets
// (__host.bundleAssets) and invokes the Emscripten factory on QuickJS's
// WebAssembly host without touching node:module or import.meta.url.
import ManifoldModule from "manifold-3d/manifold.js";
import readManifoldWasm from "nodetool:manifold-wasm";

export default async function createManifold(moduleArg = {}) {
  const wasmBinary = moduleArg.wasmBinary ?? readManifoldWasm();
  return ManifoldModule({
    locateFile: (file) => file,
    ...moduleArg,
    wasmBinary
  });
}
