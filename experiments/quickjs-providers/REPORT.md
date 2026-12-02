# QuickJS-ng Provider Bridge Experiment Report

Decides option O1 in [docs/plans/native-apps/full-plan.md](../../docs/plans/native-apps/full-plan.md#6-provider-bridge): whether existing TypeScript provider classes in `packages/runtime/src/providers` run streaming and non-streaming model calls inside a native QuickJS-ng guest when the host supplies only a streaming `fetch` network capability and implements all required Web APIs natively in C++.

## Guest runtime

- **Engine**: Native C++ host ([host/](host/)) embedding QuickJS-ng v0.18.0 (commit `d7215b0ad3fc2c562e8317fd9bca058fd4863804`, the same pin as `native/graph-runner/CMakeLists.txt`) and `libcurl` (`curl_multi` on one dedicated network thread). Chosen per user direction to test the native QuickJS sandbox directly with all Web API polyfills implemented in C++ and zero JS guest polyfills.
- **Host surface**: Only `fetch` reaches the network, backed directly in C++ by `FetchClient` (`open`, streaming chunks, `cancel`). All required Web globals (`TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`, `AbortController`, `AbortSignal`, `ReadableStream`, `Headers`, `Request`, `Response`, `FormData`, `console`, timers) are native C++ QuickJS classes with `gc_mark` and RAII finalizers. Dynamic module loading from disk is disabled. Every Node builtin and native addon (`node:*`, `node-av`, `mediabunny`, `@mediabunny/server`, `sharp`, `undici`, `ws`, `@napi-rs/canvas`) is replaced at bundle time with a throwing proxy, and the harness verifies `node:fs` access throws loudly inside the guest.
- **Provider source changes**: Zero. `OpenAIProvider`, `GroqProvider` (`OpenAICompatProvider` subclass), `AnthropicProvider`, and `GeminiProvider` are bundled unchanged from `packages/runtime/dist/providers` with `esbuild` (`format: "esm"`, `platform: "browser"`, `target: "es2022"`, `minifySyntax: true`, `minifyWhitespace: true`, matching `native/graph-runner/guest/build.mjs`), with zero guest polyfill JS in the bundle.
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

Bare QuickJS-ng v0.18.0 (`./host/build/qjs-provider-host --bare-probe`) natively provides `DOMException`, `queueMicrotask`, `performance`, `atob`, `btoa`, `WeakRef`, and `FinalizationRegistry`. Everything else below was absent from the bare engine and implemented natively in C++ under [host/](host/) (zero JS guest polyfills).

| ID | Missing global or module | C++ implementation size | Native C++ binding enough? | Notes |
|---|---|---|---|---|
| F1 | `TextEncoder`, `TextDecoder` (UTF-8 with `stream: true`) | 351 LOC (11.8 KiB, [web_text_encoding.cpp](host/web_text_encoding.cpp)) | Yes | Required at module load by `@nodetool-ai/protocol` and `@anthropic-ai/sdk`, and at runtime for SSE decoding. Already provided by `native/graph-runner`. |
| F2 | `URL`, `URLSearchParams` | 763 LOC (26.8 KiB, [web_url.cpp](host/web_url.cpp)) | Yes | Required by `GeminiProvider.modelUrl`, `OpenAI`, and `Anthropic` URL resolution. Already provided by `native/graph-runner`. |
| F3 | `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval` | Host loop ([main.cpp](host/main.cpp)) | Yes | Required by SDK `retry-after` backoff, `OpenAICompatClient` header timeout, and cancellation scheduling. Already provided by `native/graph-runner`. |
| F4 | `AbortController`, `AbortSignal` (`any`, `abort`, `timeout`, `throwIfAborted`) | 469 LOC (16.5 KiB, [web_abort.cpp](host/web_abort.cpp)) | Yes | Required by `OpenAICompatClient` (`AbortSignal.any`, `throwIfAborted`), `OpenAI`, `Anthropic`, and `GeminiProvider` cancellation. **New for `native/graph-runner`.** |
| F5 | `ReadableStream`, `DefaultReader`, `DefaultController`, `AsyncIterator` | 993 LOC (35.3 KiB, [web_streams.cpp](host/web_streams.cpp)) | Yes | Required by all four streaming paths (`getReader()` in `OpenAICompatClient` and `GeminiProvider`, `Symbol.asyncIterator` in `openai` and `@anthropic-ai/sdk`, `tee()` for `Response.clone()`). **New for `native/graph-runner`.** |
| F6 | `fetch`, `Headers`, `Request`, `Response`, `FormData`, `console` | 1,202 LOC (45.0 KiB, [web_fetch.cpp](host/web_fetch.cpp)) + 537 LOC (16.0 KiB, [fetch_client.cpp](host/fetch_client.cpp)) | Yes | Direct C++ bridge from `fetch()` to `curl_multi` streaming transport plus `FormData` (required by `openai` and `@anthropic-ai/sdk` `buildBody()` `instanceof FormData` checks) and `console` (used by `@nodetool-ai/config` `createLogger`). `fetch`/`Headers`/`Request`/`Response`/`FormData` are **new for `native/graph-runner`.** |
| F7 | Static/dynamic Node & native imports (`node:diagnostics_channel`, `node:fs`, `node:os`, `node:path`, `node-av`, `mediabunny`, `@mediabunny/server`) | 0.5 KiB throwing proxy | Throwing stub enough | Pulled in transitively by `telemetry.ts` -> `http-client-spans.ts` (`node:diagnostics_channel`), `media-loader.ts` -> `media/index.ts` (dynamic import), and `@anthropic-ai/sdk` credential helpers (dynamic `node:fs`/`node:path`). None executed on C1–C7, so throwing proxies suffice. |
| F8 | `OpenAICompatProvider` static `openai` SDK import | +191.0 KiB in `groq` | No edit required | `openai-compat-provider.ts` imports `OpenAI` at top level for non-chat fallbacks, pulling 191 KiB of the `openai` SDK even when chat uses `OpenAICompatClient`. |

Globals **not** needed for C1–C7 on any of the four vendors: `Buffer`, `process`, `crypto`, `Blob`, `File`, `TextDecoderStream`, `WritableStream`, `TransformStream`, `Event`, `EventTarget`. Source changes to provider files: **none**. Guest JS polyfill bytes: **0 B**.

## 3. Measurements

Measured on Apple Silicon macOS (Release build of `qjs-provider-host`, Node `v24.22.1`, local loopback fake server). Load times are medians of 3 runs, and TTFC values are medians of 5 runs of C3. Peak guest memory is exact QuickJS heap peak tracked via `JS_NewRuntime2` allocator hooks (`peakMallocBytes`), and live heap is `JS_ComputeMemoryUsage().memory_used_size`.

### Per-vendor measurements (zero JS polyfills in bundle)

| Vendor | Standalone bundle | Added over `protocol`+`config` | Added over `BaseProvider` | Vendor SDK share | Guest load (median) | Node TTFC (median) | QuickJS TTFC (median) | Peak guest heap | Live guest heap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| OpenAI (`OpenAIProvider`) | 1,893.5 KiB | +634.4 KiB | +250.2 KiB | 191.1 KiB | 312.8 ms | 1.17 ms | 1.06 ms | 107.60 MiB | 65.72 MiB |
| Groq (`GroqProvider`) | 1,910.7 KiB | +651.6 KiB | +267.4 KiB | 191.0 KiB | 285.6 ms | 0.68 ms | 0.76 ms | 107.67 MiB | 65.78 MiB |
| Anthropic (`AnthropicProvider`) | 1,900.4 KiB | +641.2 KiB | +257.0 KiB | 208.2 KiB | 312.9 ms | 18.90 ms | 20.53 ms | 107.31 MiB | 65.52 MiB |
| Gemini (`GeminiProvider`) | 1,700.7 KiB | +441.5 KiB | +57.3 KiB | 0.0 KiB | 279.5 ms | 0.69 ms | 0.77 ms | 106.38 MiB | 64.74 MiB |

Anthropic's ~19–21 ms TTFC in both Node and QuickJS reflects two 8 ms server writes (`message_start`, `content_block_start`) before `content_block_delta` emits the first text chunk.

### Cost attribution by dependency layer

`native/graph-runner` already bundles `@nodetool-ai/protocol` and `@nodetool-ai/config`. Measuring each layer isolates the actual marginal cost of O1:

| Layer | Bundle size | Guest load (median) | Peak guest heap | Live guest heap |
|---|---:|---:|---:|---:|
| `@nodetool-ai/protocol` + `@nodetool-ai/config` (already in runner) | 1,259.2 KiB | 284.9 ms | 103.59 MiB | 62.46 MiB |
| `BaseProvider` (+ `genai-prices` + `@opentelemetry/api`) | 1,643.4 KiB | 289.5 ms | 106.10 MiB | 64.52 MiB |
| All 4 providers combined | 2,212.2 KiB | 332.4 ms | 108.94 MiB | 66.83 MiB |
| **Net marginal cost of O1 (all 4 providers over `protocol`+`config`)** | **+953.0 KiB** | **+47.5 ms** | **+5.35 MiB** | **+4.37 MiB** |

Nearly all of the standalone ~280–315 ms load time and ~107 MiB peak heap comes from `@nodetool-ai/protocol` + `@nodetool-ai/config`, which `native/graph-runner` already loads. Moving all Web APIs to C++ removes 22.4 KiB of guest JS polyfills entirely, leaving only +953.0 KiB of provider/SDK/pricing JS source, +47.5 ms parse/eval time (before QuickJS bytecode precompilation), and +5.35 MiB peak heap.

### C++ host verification

- Built and ran `qjs-provider-host` under AddressSanitizer + UndefinedBehaviorSanitizer (with `-UNDEBUG` QuickJS GC leak assertions enabled) across all four HTTP vendors, S1–S5, and all three live `ClaudeAgentProvider` (`sonnet`) calls, and under ThreadSanitizer across `openai`, `groq`, and S1–S5, with zero findings.

## 4. Subprocess providers (Option B C++ host primitives)

To cover subprocess-based providers (`SdCpp`, `AceStep`, `Wan2GP`, `ClaudeAgent`, `Antigravity`, `Copilot`) without polyfilling full Node builtins (`node:child_process`, `node:net`, `node:readline`, `node:http`, `node:crypto`, `Buffer`) and with zero guest JS helpers, the native host also implements three narrow C++ modules:

| Module | C++ size | Primitives exposed | Replaces |
|---|---:|---|---|
| [web_process.cpp](host/web_process.cpp) | 977 LOC (34.0 KiB) | `__hostProcess.spawn(cmd, args, opts)` (allowlist-gated, inherits host `environ` minus `NODE_OPTIONS`/`CLAUDECODE` with guest overlay so guest JS never sees host `process.env`, returns C++ `ReadableStream` for `stdout`/`stderr`, `write`, `end`, `kill`, `exit`), `__hostProcess.readLines(stream)`, `__hostProcess.freeLoopbackPort()`, `__hostProcess.isAllowedExecutable(path)` | `node:child_process`, `EventEmitter`, `node:readline`, `node:net`, `node:fs` executable checks |
| [web_crypto.cpp](host/web_crypto.cpp) | 124 LOC (3.9 KiB) | `crypto.getRandomValues`, `crypto.randomUUID`, `crypto.timingSafeEqual` | `node:crypto`, `Buffer` comparisons |
| [web_loopback_http.cpp](host/web_loopback_http.cpp) | 590 LOC (18.6 KiB) | `__hostHttp.serveLoopbackJson(handler)` (ephemeral `127.0.0.1:0` only) | `node:http` (ACP MCP tool bridge) |

### Subprocess test matrix (S1 to S5)

Command:

```bash
cd experiments/quickjs-providers && node bundle.mjs && node run-subprocess-tests.mjs
```

| Case | Result | What it verifies |
|---|---|---|
| S1. Allowlist enforcement | pass | `__hostProcess.spawn("/bin/sh", ...)` throws `Executable not allowed by host grant` when `allowedExecutables` is empty |
| S2. Stdio NDJSON + C++ `readLines` | pass | Spawns [fake-cli.mjs](fake-cli.mjs), writes NDJSON to stdin, streams split-chunk + CRLF + trailing NDJSON stdout lines and stderr through C++ `readLines`, exits `0` |
| S3. Local HTTP daemon lifecycle | pass | Allocates port via `freeLoopbackPort()`, starts local HTTP daemon, polls `/health` and `POST /generate` over C++ `fetch`, terminates via `kill("SIGTERM")` |
| S4. Loopback JSON bridge + Web Crypto | pass | Generates 32-byte token with `crypto.getRandomValues()`, checks bearer header with `crypto.timingSafeEqual()`, serves 401/200 `/tools` and `/mcp` JSON-RPC via `serveLoopbackJson()` |
| S5. Held subprocess cancellation | pass | Reads initial NDJSON line from held-open process, kills via `SIGTERM`, terminates `readLines` loop and resolves `exit` cleanly |

### Live `ClaudeAgentProvider` test with real Claude Sonnet

Wired Option B (`globalThis.__hostProcess`) into [packages/runtime/src/providers/claude-cli.ts](../../packages/runtime/src/providers/claude-cli.ts) (`systemLookupEnv` and `runClaudeCli`, keeping the Node `child_process`/`readline` fallback when `__hostProcess` is absent or a custom `spawn` is injected). All 87 tests in `claude-cli.test.ts` and `claude-agent-provider.test.ts` pass. Bundled real `ClaudeAgentProvider` ([guest/entry-claude-agent.mjs](guest/entry-claude-agent.mjs), 1,680.3 KiB, zero guest JS polyfills, `node:fs`/`node:fs/promises`/`node:os`/`node:path` blocked) and ran three real calls against the local `claude` CLI (`model: "sonnet"`) via [run-claude-agent-live.mjs](run-claude-agent-live.mjs):

```bash
cd experiments/quickjs-providers && node run-claude-agent-live.mjs
```

| Case | Result | Output / tool execution | Usage (in / cached / out) | TTFC | Elapsed | Peak guest heap |
|---|---|---|---|---:|---:|---:|
| 1. `generateMessage` (`sonnet`) | pass | `"SONNET_OK_42"` | 4,929 / 4,927 / 11 | — | 1,804 ms | 106.53 MiB |
| 2. `generateMessages` streaming (`sonnet`) | pass | 7 chunks, `done: true`, `"Hello from QuickJS, a tiny JavaScript engine saying hi!"` | 4,930 / 4,928 / 28 | 928 ms | 1,854 ms | 106.52 MiB |
| 3. `generateLoop` with custom tool (`sonnet`) | pass | `get_weather({ city: "Berlin" })` executed inside QuickJS over MCP control frames, `"It's 19°C and sunny in Berlin right now."` | 10,926 / 10,922 / 83 | 1,079 ms | 2,449 ms | 106.54 MiB |

`ClaudeAgentProvider` handles tool calling through `control_request`/`control_response` MCP frames directly over `claude`'s stdio, so all three cases ran with zero `node:http`, `node:fs`, `node:os`, or `node:path` access in the guest.

Wiring Option B into the remaining subprocess files (`sdcpp-server.ts`, `acestep-server.ts`, `wan2gp-server.ts`, and `acp-session.ts`) follows the same host-detection pattern, plus replacing `ACP_BRIDGE_SOURCE`'s `node -e` child proxy for standalone native builds without Node installed.

## 5. Recommendation

**O1 for all vendors.** All four unmodified provider classes (`OpenAIProvider`, `GroqProvider`, `AnthropicProvider`, and `GeminiProvider`) pass C1–C7 with exact streaming, tool-call, cancellation, retry/error, and host-injected auth parity against plain Node using native C++ Web API bindings and zero guest JS polyfills. The vendor SDKs are light in QuickJS-ng (~200 KiB and ~2.2 MiB peak heap each), and all four providers combined add +953.0 KiB source, +47.5 ms load time, and +5.35 MiB peak heap over `@nodetool-ai/protocol` + `@nodetool-ai/config`. Implementing `fetch`, `ReadableStream`, `AbortController`, and `FormData` natively in C++ avoids maintaining a second C++ LLM client (O2) while preserving full vendor feature parity, and the Option B C++ primitives (`web_process`, `web_crypto`, `web_loopback_http`) cover the subprocess provider patterns cleanly with allowlist isolation.

## 6. What was not tested

- **Live HTTP vendor APIs**: Per user direction, HTTP cases C1–C7 ran against the local fake provider server only (real TLS/HTTP2 endpoints, live rate limits, and live HTTP vendor SSE quirks were not exercised). Live end-to-end calls were tested through `ClaudeAgentProvider` with `model: "sonnet"`.
- **OpenAI Responses API path**: Tested OpenAI Chat Completions (`gpt-4o-mini`). GPT-5/GPT-6 models route through `generateMessageResponses`/`generateMessagesResponses`, which was not exercised.
- **Non-chat modalities and multipart uploads**: Image, video, audio, TTS, ASR, embeddings, `toFile`, `Blob`/`File` multipart `FormData` serialization, `sharp` image transforms, and `node:zlib`/gzip request compression were not tested.
- **Cloud/OAuth credential flows**: Only API key and host-injected auth headers were tested for HTTP providers. Anthropic OAuth/file credential chains (`node:fs`/`node:path`), Gemini Vertex AI JWT signing (`crypto`), and AWS Bedrock/Azure auth were not tested.
- **High-concurrency and large-stream backpressure**: Tested single sequential streams with small SSE chunks. Concurrent multi-stream backpressure, multi-megabyte responses, and `native/graph-runner` admission ledger limits were not tested.
- **Precompiled QuickJS bytecode (`guest.bin`)**: Measured source parse and evaluation load time. `JS_WriteObject`/`JS_ReadObject` bytecode load time in `native/graph-runner` was not measured.
- **Other providers in `packages/runtime/src/providers`**: Only `OpenAIProvider`, `GroqProvider`, `AnthropicProvider`, `GeminiProvider`, and `ClaudeAgentProvider` were tested (not Ollama, Replicate, Fal, ElevenLabs, HuggingFace, Antigravity, Copilot, or local media daemons wired end to end).
