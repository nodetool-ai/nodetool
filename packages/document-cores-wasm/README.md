# `@nodetool-ai/document-cores-wasm`

WebAssembly compilation of `native/document-cores/` for browser editors and
Node.js fallback when a prebuilt `@nodetool-ai/document-cores-<target>` N-API
addon is not installed.

Import a single core from `/workflow`, `/script`, `/storyboard`, `/timeline`
or `/extras` to include only its binary in a browser build. The extras core
supports JS scripts, sketches, applications, games, text documents and 3D
models. The `/smoke` entry is for diagnostics.

```ts
import { loadScriptWasmCore } from "@nodetool-ai/document-cores-wasm/script";

const core = await loadScriptWasmCore();
const handle = core.createScriptHandle();
try {
  const snapshot = handle.getSnapshot();
  console.log(snapshot.json);
} finally {
  handle.dispose();
}
```

The root entry re-exports every core for existing callers. A core loads its
binary on first use and shares the instance across callers. Supplying
`wasmBinary` creates a separate instance and leaves the shared cache intact.

Rebuild the WASM artifacts from C++20 sources at the repository root.

```bash
python3 native/document-cores/wasm/build_wasm.py
```
