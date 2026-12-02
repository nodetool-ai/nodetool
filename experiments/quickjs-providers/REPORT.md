# QuickJS-ng Provider Bridge Experiment Report

Decides option O1 in [docs/plans/native-apps/full-plan.md](../../docs/plans/native-apps/full-plan.md#6-provider-bridge): whether existing TypeScript provider classes in `packages/runtime/src/providers` run streaming and non-streaming model calls inside a native QuickJS-ng guest when the host supplies only a streaming `fetch` capability.

## Guest runtime

- **Engine**: Native C++ host ([host/](host/)) embedding QuickJS-ng v0.18.0 (commit `d7215b0ad3fc2c562e8317fd9bca058fd4863804`, the same pin as `native/graph-runner/CMakeLists.txt`) and `libcurl` (`curl_multi` on one dedicated network thread). Chosen per user direction to test the native QuickJS sandbox directly instead of the Node-hosted WASM worker in `packages/sandbox-runtime`.
- **Host surface**: Only `globalThis.__hostFetch` (`open`, `next`, `cancel`) reaches the network. Timers (`setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`) drive SDK retry backoff and timeouts. Dynamic module loading from disk is disabled. Every Node builtin and native addon (`node:*`, `node-av`, `mediabunny`, `@mediabunny/server`, `sharp`, `undici`, `ws`, `@napi-rs/canvas`) is replaced at bundle time with a throwing proxy, and the harness verifies `node:fs` access throws loudly inside the guest.
- **Provider source changes**: Zero. `OpenAIProvider`, `GroqProvider` (`OpenAICompatProvider` subclass), `AnthropicProvider`, and `GeminiProvider` are bundled unchanged from `packages/runtime/dist/providers` with `esbuild` (`format: "esm"`, `platform: "browser"`, `target: "es2022"`, `minifySyntax: true`, `minifyWhitespace: true`, matching `native/graph-runner/guest/build.mjs`).
- **Fake server**: [fake-server.mjs](fake-server.mjs) serves OpenAI, Groq, Anthropic, and Gemini JSON and SSE fixtures, with SSE split across small writes including mid-event splits, a streaming tool call per vendor, a `429` with `retry-after: 1`, and a held-open stream for cancellation. The host maps real vendor origins (`https://api.openai.com`, `https://api.groq.com`, `https://api.anthropic.com`, `https://generativelanguage.googleapis.com`) to the local fake server so unmodified providers construct their real URLs and default SDK clients.

## 1. Test matrix (C1 to C7)

All 28 cases pass against the local fake server, compared directly against plain Node (`v24.22.1`) running the same unmodified provider classes.

Command for all vendors:

```bash
cd experiments/quickjs-providers && node bundle.mjs && node run-tests.mjs
```

| Case | OpenAI (`OpenAIProvider`) | Groq (`GroqProvider`) | Anthropic (`AnthropicProvider`) | Gemini (`GeminiProvider`) | Command |
|---|---|---|---|---|---|
| C1. Bundle loads | pass | pass | pass | pass | `node run-tests.mjs <vendor>` |
| C2. Non-streaming text and usage | pass | pass | pass | pass | `node run-tests.mjs <vendor>` |
| C3. Streaming exact chunk parity vs Node | pass (4 items) | pass (4 items) | pass (3 items) | pass (3 items) | `node run-tests.mjs <vendor>` |
| C4. Streaming tool call valid JSON args | pass | pass | pass | pass | `node run-tests.mjs <vendor>` |
| C5. Cancel held-open stream + server close | pass (ends, closed) | pass (rejects, closed) | pass (ends, closed) | pass (rejects, closed) | `node run-tests.mjs <vendor>` |
| C6. 429 + `retry-after` error parity vs Node | pass (`RateLimitError`, 3 tries) | pass (`OpenAICompatError`, 3 tries) | pass (`RateLimitError`, 3 tries) | pass (`Error`, 1 try) | `node run-tests.mjs <vendor>` |
| C7. Auth header (provider key + host-injected) | pass (both modes) | pass (both modes) | pass (both modes) | pass (both modes) | `node run-tests.mjs <vendor>` |

Notes on C5 and C7:

- In C5, both Stainless SDKs (`OpenAIProvider`, `AnthropicProvider`) catch `AbortError` inside their SSE stream iterators and end the loop without throwing, while `GroqProvider` (`OpenAICompatClient`) and `GeminiProvider` reject with `AbortError`. QuickJS-ng matches plain Node on every vendor, and `curl_multi_remove_handle` closes the TCP socket on the fake server (`activeHeldCount === 0`) for all four.
- In C7 mode 2 (placeholder key `"nt-placeholder-key"` in the guest, real header injected per origin by the C++ host replacing any matching guest header), all four vendors work without leaking the placeholder key (`Authorization: Bearer ...` for OpenAI and Groq, `x-api-key` for Anthropic, `x-goog-api-key` for Gemini).

## 2. Missing globals, modules, and source changes

Bare QuickJS-ng v0.18.0 (`./host/build/qjs-provider-host --bare-probe`) natively provides `DOMException`, `queueMicrotask`, `performance`, `atob`, `btoa`, `WeakRef`, and `FinalizationRegistry`. Everything else below was absent from the bare engine.

| ID | Missing global or module | Bundled size | Polyfill enough? | Notes |
|---|---|---|---|---|
| F1 | `TextEncoder`, `TextDecoder` (UTF-8 with `stream: true`) | 3.5 KiB (3,548 B) | Yes | Required at module load by `@nodetool-ai/protocol` and `@anthropic-ai/sdk`, and at runtime for SSE decoding. Already provided by `native/graph-runner`. |
| F2 | `URL`, `URLSearchParams` | 5.1 KiB (5,187 B) | Yes | Required by `GeminiProvider.modelUrl`, `OpenAI`, and `Anthropic` URL resolution. Already provided by `native/graph-runner`. |
| F3 | `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval` | Host binding (C++) | Host required | Required by SDK `retry-after` backoff, `OpenAICompatClient` header timeout, and cancellation scheduling. Already provided by `native/graph-runner`. |
| F4 | `AbortController`, `AbortSignal` (`any`, `abort`, `timeout`, `throwIfAborted`) | 2.0 KiB (2,073 B) | Yes | Required by `OpenAICompatClient` (`AbortSignal.any`, `throwIfAborted`), `OpenAI`, `Anthropic`, and `GeminiProvider` cancellation. **New for `native/graph-runner`.** |
| F5 | `ReadableStream` (`getReader`, `Symbol.asyncIterator`, `cancel`, `tee`) | 3.7 KiB (3,775 B) | Yes | Required by all four streaming paths (`getReader()` in `OpenAICompatClient` and `GeminiProvider`, `Symbol.asyncIterator` in `openai` and `@anthropic-ai/sdk`). **New for `native/graph-runner`.** |
| F6 | `fetch`, `Headers`, `Request`, `Response` | 6.6 KiB (6,787 B) | Yes (over `__hostFetch`) | Built on the single streaming host bridge (`open`, `next`, `cancel`). `OpenAIProvider` and `AnthropicProvider` default factories use `globalThis.fetch` directly. **New for `native/graph-runner`.** |
| F7 | `FormData` | 1.1 KiB (1,105 B) | Yes | Required by `openai` and `@anthropic-ai/sdk` `buildBody()` (`body instanceof FormData`), which otherwise threw `ReferenceError: FormData is not defined`. **New for `native/graph-runner`.** |
| F8 | `console` (`log`, `info`, `warn`, `error`, `debug`) | 0.5 KiB (503 B) | Yes | Used by `@nodetool-ai/config` `createLogger`. Already provided by `native/graph-runner`. |
| F9 | Static/dynamic Node & native imports (`node:diagnostics_channel`, `node:fs`, `node:os`, `node:path`, `node-av`, `mediabunny`, `@mediabunny/server`) | 0.5 KiB throwing proxy | Throwing stub enough | Pulled in transitively by `telemetry.ts` -> `http-client-spans.ts` (`node:diagnostics_channel`), `media-loader.ts` -> `media/index.ts` (dynamic import), and `@anthropic-ai/sdk` credential helpers (dynamic `node:fs`/`node:path`). None executed on C1–C7, so throwing proxies suffice. |
| F10 | `OpenAICompatProvider` static `openai` SDK import | +191.0 KiB in `groq` | No edit required | `openai-compat-provider.ts` imports `OpenAI` at top level for non-chat fallbacks, pulling 191 KiB of the `openai` SDK even when chat uses `OpenAICompatClient`. |

Globals **not** needed for C1–C7 on any of the four vendors: `Buffer`, `process`, `crypto`, `Blob`, `File`, `TextDecoderStream`, `WritableStream`, `TransformStream`, `Event`, `EventTarget`. Source changes to provider files: **none**.

Total new guest polyfill code beyond what `native/graph-runner` already ships (F4 + F5 + F6 + F7): **13.4 KiB** minified.

## 3. Measurements

Measured on Apple Silicon macOS (Release build of `qjs-provider-host`, Node `v24.22.1`, local loopback fake server). Load times are medians of 3 runs, and TTFC values are medians of 5 runs of C3. Peak guest memory is exact QuickJS heap peak tracked via `JS_NewRuntime2` allocator hooks (`peakMallocBytes`), and live heap is `JS_ComputeMemoryUsage().memory_used_size`.

### Per-vendor measurements

| Vendor | Standalone bundle | Added over `protocol`+`config` | Added over `BaseProvider` | Vendor SDK share | Guest load (median) | Node TTFC (median) | QuickJS TTFC (median) | Peak guest heap | Live guest heap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| OpenAI (`OpenAIProvider`) | 1,916.1 KiB | +634.5 KiB | +250.2 KiB | 191.1 KiB | 302.5 ms | 1.06 ms | 1.06 ms | 107.57 MiB | 65.73 MiB |
| Groq (`GroqProvider`) | 1,933.3 KiB | +651.7 KiB | +267.4 KiB | 191.0 KiB | 279.3 ms | 0.64 ms | 0.76 ms | 107.83 MiB | 65.88 MiB |
| Anthropic (`AnthropicProvider`) | 1,923.0 KiB | +641.3 KiB | +257.1 KiB | 208.2 KiB | 307.6 ms | 19.11 ms | 18.20 ms | 107.54 MiB | 65.62 MiB |
| Gemini (`GeminiProvider`) | 1,723.2 KiB | +441.6 KiB | +57.3 KiB | 0.0 KiB | 268.4 ms | 0.63 ms | 0.78 ms | 106.61 MiB | 64.90 MiB |

Anthropic's ~18–19 ms TTFC in both Node and QuickJS reflects two 8 ms server writes (`message_start`, `content_block_start`) before `content_block_delta` emits the first text chunk.

### Cost attribution by dependency layer

`native/graph-runner` already bundles `@nodetool-ai/protocol` and `@nodetool-ai/config`. Measuring each layer isolates the actual marginal cost of O1:

| Layer | Bundle size | Guest load (median) | Peak guest heap | Live guest heap |
|---|---:|---:|---:|---:|
| Polyfills only (all 7 modules) | 22.4 KiB | 1.0 ms | 0.44 MiB | 0.21 MiB |
| `openai` SDK alone | 213.1 KiB | 6.1 ms | 2.11 MiB | 1.14 MiB |
| `@anthropic-ai/sdk` alone | 247.6 KiB | 7.4 ms | 2.22 MiB | 1.16 MiB |
| `@pydantic/genai-prices` alone | 503.6 KiB | 18.4 ms | 2.51 MiB | 1.94 MiB |
| `@nodetool-ai/protocol` + `@nodetool-ai/config` (already in runner) | 1,281.6 KiB | 275.4 ms | 103.72 MiB | 62.55 MiB |
| `BaseProvider` (+ `genai-prices` + `@opentelemetry/api`) | 1,665.9 KiB | 281.0 ms | 106.20 MiB | 64.61 MiB |
| All 4 providers combined | 2,234.7 KiB | 319.8 ms | 109.03 MiB | 66.93 MiB |
| **Net marginal cost of O1 (all 4 providers over `protocol`+`config`)** | **+953.1 KiB** | **+44.4 ms** | **+5.31 MiB** | **+4.38 MiB** |

Nearly all of the standalone ~280–310 ms load time and ~107 MiB peak heap comes from `@nodetool-ai/protocol` + `@nodetool-ai/config`, which `native/graph-runner` already loads. The four providers, both vendor SDKs, `@pydantic/genai-prices`, and the polyfills add +953.1 KiB of JS source, +44.4 ms parse/eval time (before QuickJS bytecode precompilation), and +5.31 MiB peak heap.

### C++ host verification

- Built and ran `qjs-provider-host` under AddressSanitizer + UndefinedBehaviorSanitizer and ThreadSanitizer with zero findings.

## 4. Recommendation

**O1 for all vendors.** All four provider classes (`OpenAIProvider`, `OpenAICompatProvider`/`GroqProvider`, `AnthropicProvider`, and `GeminiProvider`) pass C1–C7 with exact streaming, tool-call, cancellation, retry/error, and host-injected auth parity against plain Node with zero provider source changes. The vendor SDKs are light in QuickJS-ng (~200 KiB, 6–7 ms load, and ~2.2 MiB peak heap each), and the net cost of all four providers plus polyfills over `protocol`+`config` is +953.1 KiB, +44.4 ms load, and +5.31 MiB heap. A single streaming `fetch` host capability plus ~13.4 KiB of web-standard polyfills avoids maintaining a second C++ client (O2) and preserves full vendor feature parity.

## 5. What was not tested

- **Live vendor APIs**: Per user direction, all cases ran against the local fake provider server only. Real TLS/HTTP2 endpoints, live rate limits, and real vendor SSE quirks were not exercised.
- **OpenAI Responses API path**: Tested OpenAI Chat Completions (`gpt-4o-mini`). GPT-5/GPT-6 models route through `generateMessageResponses`/`generateMessagesResponses`, which was not exercised.
- **Non-chat modalities and multipart uploads**: Image, video, audio, TTS, ASR, embeddings, `toFile`, `Blob`/`File` multipart `FormData` serialization, `sharp` image transforms, and `node:zlib`/gzip request compression were not tested.
- **Cloud/OAuth credential flows**: Only API key and host-injected auth headers were tested. Anthropic OAuth/file credential chains (`node:fs`/`node:path`), Gemini Vertex AI JWT signing (`crypto`), and AWS Bedrock/Azure auth were not tested.
- **High-concurrency and large-stream backpressure**: Tested single sequential streams with small SSE chunks. Concurrent multi-stream backpressure, multi-megabyte responses, and `native/graph-runner` admission ledger limits were not tested.
- **Precompiled QuickJS bytecode (`guest.bin`)**: Measured source parse and evaluation load time. `JS_WriteObject`/`JS_ReadObject` bytecode load time in `native/graph-runner` was not measured.
- **Other providers in `packages/runtime/src/providers`**: Only `OpenAIProvider`, `GroqProvider`, `AnthropicProvider`, and `GeminiProvider` were tested (not Ollama, Replicate, Fal, ElevenLabs, or HuggingFace).
