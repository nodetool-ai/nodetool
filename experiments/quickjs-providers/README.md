# QuickJS-ng Provider Bridge Experiment

Tests whether NodeTool's unmodified TypeScript provider classes (all 72 `PROVIDER_IDS` plus `CustomOpenAIProvider` and `PythonProvider`, 74 classes total) run inside a native QuickJS-ng v0.18.0 guest when the host provides Web APIs in C++ (`fetch`, `Headers`, `Request`, `Response`, `Blob`, `File`, `FormData` with multipart serialization, `ReadableStream`, `WritableStream`, `TransformStream`, `pipeTo`, `pipeThrough`, `AbortController`, `AbortSignal`, `TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`, `crypto`, `console`, timers) with zero guest JS polyfills.

See [REPORT.md](REPORT.md) for the full 74-provider findings, blocker taxonomy, measurements, and recommendation for `docs/plans/native-apps/full-plan.md` section 6.

## Build and run

Build the workspace provider packages once from the repository root, then build the native host and run the experiment:

```bash
./node_modules/.bin/turbo run build --filter=@nodetool-ai/runtime... --filter=@nodetool-ai/whisper-cpp... --filter=@nodetool-ai/transformers-js-provider...
cd experiments/quickjs-providers/host
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j8
cd ..
node bundle.mjs
node run-all-providers.mjs       # all 74 providers vs Node
node run-tests.mjs               # deep C1-C7 matrix for the 4 core HTTP vendors
node run-subprocess-tests.mjs    # Option B subprocess, Web Crypto, and loopback HTTP primitives
node run-claude-agent-live.mjs   # live Sonnet test (requires local `claude` CLI login)
```

Filter `run-all-providers.mjs` by provider ID or category (`chat-sdk`, `chat-compat`, `chat-bespoke`, `embedding`, `media-http`, `local-http`, `in-process-js`, `subprocess`, `chrome-extension`, `in-process-native`):

```bash
node run-all-providers.mjs openai codex meta topaz replicate whisper_cpp_server
node run-all-providers.mjs --category media-http
```

Filter `run-tests.mjs` by vendor name (`openai`, `groq`, `anthropic`, `gemini`):

```bash
node run-tests.mjs openai gemini
```

Inspect what globals bare QuickJS-ng v0.18.0 exposes before any C++ Web APIs are installed:

```bash
./host/build/qjs-provider-host --bare-probe
```
