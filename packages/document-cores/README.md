# `@nodetool-ai/document-cores`

Node.js host loader for the Qt-free C++20 document cores (`native/document-cores/`).

Loads the prebuilt platform N-API v8 addon (`@nodetool-ai/document-cores-<platform>-<arch>`)
when installed and falls back automatically to `@nodetool-ai/document-cores-wasm`
(WebAssembly) with zero postinstall scripts.
