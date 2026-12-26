# `@nodetool-ai/document-cores-wasm`

WebAssembly compilation of `native/document-cores/` for browser editors and
Node.js fallback when a prebuilt `@nodetool-ai/document-cores-<target>` N-API
addon is not installed.

Rebuild the WASM artifact from C++20 sources with:

```bash
python3 native/document-cores/wasm/build_wasm.py
```
