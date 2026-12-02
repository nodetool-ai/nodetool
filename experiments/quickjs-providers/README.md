# QuickJS-ng Provider Bridge Experiment

Tests whether NodeTool's unmodified TypeScript provider classes (`OpenAIProvider`, `GroqProvider`, `AnthropicProvider`, `GeminiProvider`) run inside a native QuickJS-ng v0.18.0 guest when the host provides all Web APIs in C++ (`fetch`, `Headers`, `Request`, `Response`, `ReadableStream`, `AbortController`, `AbortSignal`, `TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`, `FormData`, `console`, timers) with zero guest JS polyfills.

See [REPORT.md](REPORT.md) for the findings, measurements, and recommendation for `docs/plans/native-apps/full-plan.md` section 6.

## Build and run

Build the workspace packages once from the repository root (`npm run build:packages` or `./node_modules/.bin/turbo run build --filter=@nodetool-ai/runtime...`), then build the native host and run the experiment:

```bash
cd experiments/quickjs-providers/host
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j8
cd ..
node bundle.mjs
node run-tests.mjs
node run-subprocess-tests.mjs
node run-claude-agent-live.mjs   # requires local `claude` CLI login
```

Pass one or more vendor names (`openai`, `groq`, `anthropic`, `gemini`) to run a subset:

```bash
node run-tests.mjs openai gemini
```

To inspect what globals bare QuickJS-ng v0.18.0 exposes before any C++ Web APIs are installed:

```bash
./host/build/qjs-provider-host --bare-probe
```
