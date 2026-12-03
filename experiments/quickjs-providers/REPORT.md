# QuickJS-ng Provider Bridge Experiment Report

Decides option O1 in [docs/plans/native-apps/full-plan.md](../../docs/plans/native-apps/full-plan.md#6-provider-bridge): whether existing TypeScript provider classes across NodeTool run streaming, non-streaming, embedding, and media calls inside a native QuickJS-ng guest when the host supplies only a streaming `fetch` network capability and implements all required Web APIs natively in C++.

## Guest runtime

- **Engine**: Native C++ host ([host/](host/)) embedding QuickJS-ng v0.18.0 (commit `d7215b0ad3fc2c562e8317fd9bca058fd4863804`, the same pin as `native/graph-runner/CMakeLists.txt`) and `libcurl` (`curl_multi` on one dedicated network thread).
- **Host surface**: Only `fetch` reaches the network, backed directly in C++ by `FetchClient` (`open`, streaming chunks, `cancel`). All required Web globals (`TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`, `AbortController`, `AbortSignal`, `ReadableStream`, `WritableStream`, `TransformStream`, `pipeTo`, `pipeThrough`, `Headers`, `Request`, `Response`, `Blob`, `File`, `FormData` with multipart/form-data serialization, `crypto`, `console`, timers) are native C++ QuickJS classes with `gc_mark` and RAII finalizers. Dynamic module loading from disk is disabled. Every Node builtin and native addon (`node:*`, `node-av`, `mediabunny`, `@mediabunny/server`, `sharp`, `undici`, `ws`, `@napi-rs/canvas`, `node-llama-cpp`, `@fugood/whisper.node`, `onnxruntime-node`, `@huggingface/transformers`, `@nodetool-ai/browser`) is replaced at bundle time with a throwing proxy (with named ESM exports for `node:*` builtins so static named imports throw the explicit blocked-module error).
- **Provider source changes**: 49 of 62 HTTP/JS providers passed with zero source changes. Fixing the 4 mechanical Node-isms across 14 provider files plus `registerPackageAssetJson` in `@nodetool-ai/config` (and `claude-cli.ts` Option B `__hostProcess`) brought all **62 / 62 HTTP and pure-JS providers to 100% passing** and all **74 / 74 providers to `C1` load/instantiate passing** with zero guest JS polyfills. All 74 provider classes are bundled from `packages/runtime/dist/providers`, `packages/whisper-cpp/dist`, and `packages/transformers-js-provider/dist` with `esbuild` (`format: "esm"`, `platform: "browser"`, `target: "es2022"`, `minifySyntax: true`, `minifyWhitespace: true`, matching `native/graph-runner/guest/build.mjs`).
- **Fake server**: [fake-server.mjs](fake-server.mjs) and [fake-server-extended.mjs](fake-server-extended.mjs) serve OpenAI Chat Completions, OpenAI Responses API (`/responses`), Anthropic Messages, Gemini and Vertex AI, AWS Bedrock Converse + binary EventStream, Ollama `/api/show` + `/api/chat` NDJSON, 4 embedding APIs, 18 media/audio/video/3D/ASR/MCP endpoints, and a shared public-HTTPS fake CDN (`https://cdn.nodetool-fake.test`) for `safeFetch()` downloads.

## 1. All-providers test matrix (74 / 74 NodeTool providers)

Tested every registered provider in `PROVIDER_IDS` (72) plus `CustomOpenAIProvider` and `PythonProvider` (74 total, catalogued in [providers-catalog.mjs](providers-catalog.mjs)), comparing unmodified QuickJS-ng execution directly against plain Node (`v24.22.1`):

```bash
cd experiments/quickjs-providers && node bundle.mjs && node run-all-providers.mjs
```

### Summary across all 74 providers

| Group | Total | Unmodified pass | Pass after F1–F4 fixes | Blocked | Non-HTTP transport / native |
|---|---:|---:|---:|---:|---:|
| Chat HTTP (`chat-sdk`, `chat-compat`, `chat-bespoke`, `local-http` chat) | 39 | 34 | **39 / 39** | 0 | 0 |
| Embedding HTTP (`cohere`, `voyage`, `jina`, `assetfeed`) | 4 | 4 | **4 / 4** | 0 | 0 |
| Media / 3D / Audio / Video / ASR / MCP HTTP (`media-http`, `local-http` media) | 18 | 10 | **18 / 18** | 0 | 0 |
| In-process pure JS (`fake`) | 1 | 1 | **1 / 1** | 0 | 0 |
| Subprocess CLI / local daemon | 4 | 0 (1 live via Option B) | 0 (4 / 4 `C1` pass, 1 live) | 0 | 4 |
| Chrome extension CDP bridge | 4 | 0 | 0 (4 / 4 `C1` pass) | 0 | 4 |
| Native N-API addon / Python stdio | 4 | 0 | 0 (4 / 4 `C1` pass) | 0 | 4 |
| **Total** | **74** | **49 / 62 HTTP+JS (79%)** | **62 / 62 HTTP+JS (100%)** | **0** | **12 (all 12 `C1` pass)** |

All 74 providers bundle with `esbuild` with zero build errors and pass `C1` load and instantiation in QuickJS-ng.

### Passing providers (62 / 62 HTTP + pure-JS exact parity vs Node)

- **39 Chat HTTP providers (all pass `C1` load, `C2` non-stream, `C3` stream parity, `C4` streaming tool call, `C5` cancel + server socket close, `C6` 429 retry/error parity, `C7` provider-key + host-injected auth where applicable)**:
  - OpenAI SDK & Responses API: `openai`, `azure_openai`, `meta` (`/v1/responses`), `codex` (`/backend-api/codex/responses`)
  - Bespoke HTTP chat: `anthropic`, `gemini`, `gemini_vertex` (API-key mode), `bedrock` (AWS SigV4 HMAC-SHA256 + binary EventStream CRC32), `ollama` (`/api/show` + NDJSON `/api/chat`)
  - OpenAI-compatible & discovered-compat HTTP: `aki`, `alibaba`, `api_route`, `atlascloud`, `byteplus`, `cerebras`, `cheaperinference`, `custom_openai`, `deepseek`, `evolink`, `gmi`, `groq`, `llama_cpp`, `lmstudio`, `minimax`, `mistral`, `moonshot`, `morse`, `nodetool` (OpenRouter delegate), `openrouter`, `opper`, `requesty`, `runcrate`, `sarvam` (`api-subscription-key`), `standardcompute`, `together`, `uberllm`, `vllm`, `xai`, `zai`
- **4 Embedding HTTP providers (all pass `C1`, `M1` vector parity, `M2` 429 error parity, `M3` both auth modes)**:
  - `cohere`, `voyage`, `jina`, `assetfeed`
- **18 Media / Audio / Video / 3D / ASR / MCP HTTP providers (all pass `C1`, `M1` exact byte/JSON parity, `M2` HTTP error parity, `M3` both auth modes where applicable)**:
  - `fal_ai` (`textToImage` queue + `safeFetch`), `replicate` (`textToImage` via `replicate` SDK + `TransformStream`, HTTP 400 error parity in `M2` because `replicate-retry.ts` sleeps 155 s on 429), `elevenlabs` (`textToSpeechEncoded`), `huggingface` (`callEndpoint` `text-to-image`), `kie` (`textToImage`), `comfy_cloud` (`textToImage` via Comfy Router), `topaz` (`upscaleImage` via native C++ `FormData` + `Blob` multipart upload + `safeFetch`), `reve` (`textToImage`), `higgsfield` (`textToImage` with embedded manifest allowlist check intact), `useapi` (`textToImage`), `vgenv` (`textToVideo`), `toapis` (`textToImage`), `kling` (`textToImage`), `meshy` (`textTo3D` GLB), `rodin` (`textTo3D` GLB), `whisper_cpp_server` (`automaticSpeechRecognition` via native C++ `FormData` + `Blob` WAV upload), `acestep` (`textToMusic` over HTTP URL mode with multipart/mixed 32-bit float WAV), `wangp` (`textToVideo` over Streamable HTTP MCP JSON-RPC)
- **1 In-process pure-JS provider**:
  - `fake` (`FakeProvider`: chat, streaming, tool call, `textToImage`, `textToVideo`, `textToSpeechEncoded`, and `textTo3D` exact parity vs Node)

### Web-portability fixes applied (F1–F4, unblocking the remaining 13 HTTP + 3 non-HTTP `C1` providers)

Every initial blocker across the 74 providers was one of four narrow Node-isms rather than a missing Web standard, and all four are now fixed:

| Root cause | Count | Providers unblocked | Fix applied |
|---|---:|---|---|
| Unguarded `process.env` | 6 HTTP + 3 non-HTTP `C1` | `alibaba`, `byteplus`, `llama_cpp`, `ollama`, `kie`, `acestep`, `stable_diffusion_cpp`, `node_llama_cpp`, `whisper_cpp` | Guarded env reads with `typeof process !== "undefined"` (matching `providers/index.ts`) |
| `Buffer` global | 4 HTTP | `reve`, `useapi`, `wangp`, `acestep` | Exported `decodeBase64` from `media-ref-bytes.ts` (`Uint8Array.fromBase64` / `atob`), replaced `Buffer.concat`/`Buffer.from` with `Uint8Array` loops and byte-index multipart scanning |
| Static `node:crypto` / `node:zlib` | 2 HTTP | `vgenv`, `bedrock` | Switched `vgenv-provider.ts` to `globalThis.crypto.randomUUID()`; replaced `node:crypto` + `node:zlib` in `bedrock-transport.ts` with pure-TypeScript FIPS 180-4 SHA-256, RFC 2104 HMAC-SHA256, and IEEE 802.3 CRC32 (keeping synchronous signatures intact) |
| Runtime `loadPackageAssetJson` / `timer.unref()` | 2 HTTP + 1 non-HTTP `C1` | `comfy_cloud`, `higgsfield`, `whisper_cpp` | Added `registerPackageAssetJson` in `@nodetool-ai/config` (preserving registry allowlist checks, used to embed `higgsfield-manifest.json`), fell back to empty GPU catalog on `!IS_NODE` in `comfy-gpu-models.ts`, and guarded `this.timer?.unref?.()` in `packages/whisper-cpp/src/context-cache.ts` |

### Non-HTTP providers (12 total — all 12 pass `C1` load + instantiate)

| Category | Providers | `C1` bundle load | Transport / runtime requirement |
|---|---|---|---|
| Subprocess CLI / daemon | `claude_agent_sdk`, `antigravity`, `copilot`, `stable_diffusion_cpp` | 4 / 4 pass | `claude_agent_sdk` already runs live via Option B `__hostProcess` (section 5). `antigravity`, `copilot`, and `stable_diffusion_cpp` need Option B `__hostProcess` + `__hostHttp` wiring |
| Chrome extension bridge | `dreamina`, `chatgpt`, `gemini_web`, `google_flow` | 4 / 4 pass | Require Chrome extension CDP bridge (`@nodetool-ai/browser`) |
| Native N-API / Python stdio | `node_llama_cpp`, `whisper_cpp`, `transformers_js`, `python` | 4 / 4 pass | Require host-side native bindings (`node-llama-cpp`, `@fugood/whisper.node`, `onnxruntime-node`) or `PythonStdioBridge` |

## 2. Core 4-vendor deep matrix (`C1` to `C7`)

All 28 cases continue to pass against the local fake server, compared directly against plain Node (`v24.22.1`):

```bash
cd experiments/quickjs-providers && node bundle.mjs && node run-tests.mjs
```

| Case | OpenAI (`OpenAIProvider`) | Groq (`GroqProvider`) | Anthropic (`AnthropicProvider`) | Gemini (`GeminiProvider`) |
|---|---|---|---|---|
| C1. Bundle loads | pass (305.0 ms) | pass (287.3 ms) | pass (313.3 ms) | pass (277.1 ms) |
| C2. Non-streaming text and usage | pass | pass | pass | pass |
| C3. Streaming exact chunk parity vs Node | pass (4 items, 1.05 ms TTFC) | pass (4 items, 0.72 ms TTFC) | pass (3 items, 18.34 ms TTFC) | pass (3 items, 0.75 ms TTFC) |
| C4. Streaming tool call valid JSON args | pass | pass | pass | pass |
| C5. Cancel held-open stream + server close | pass (ends, closed) | pass (rejects, closed) | pass (ends, closed) | pass (rejects, closed) |
| C6. 429 + `retry-after` error parity vs Node | pass (`RateLimitError`, 3 tries) | pass (`OpenAICompatError`, 3 tries) | pass (`RateLimitError`, 3 tries) | pass (`Error`, 1 try) |
| C7. Auth header (provider key + host-injected) | pass (both modes) | pass (both modes) | pass (both modes) | pass (both modes) |

## 3. Native C++ Web APIs required across all 74 providers

Bare QuickJS-ng v0.18.0 (`./host/build/qjs-provider-host --bare-probe`) natively provides `DOMException`, `queueMicrotask`, `performance`, `atob`, `btoa`, `WeakRef`, and `FinalizationRegistry`. Everything below was absent from the bare engine and implemented natively in C++ under [host/](host/) (zero guest JS polyfills):

| ID | Missing global or module | C++ implementation size | Native C++ binding enough? | Notes |
|---|---|---|---|---|
| F1 | `TextEncoder`, `TextDecoder` (UTF-8 with `stream: true`) | 351 LOC (11.8 KiB, [web_text_encoding.cpp](host/web_text_encoding.cpp)) | Yes | Already provided by `native/graph-runner`. |
| F2 | `URL`, `URLSearchParams` | 763 LOC (26.8 KiB, [web_url.cpp](host/web_url.cpp)) | Yes | Already provided by `native/graph-runner`. |
| F3 | `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval` | Host loop ([main.cpp](host/main.cpp)) | Yes | Already provided by `native/graph-runner`. |
| F4 | `AbortController`, `AbortSignal` (`any`, `abort`, `timeout`, `throwIfAborted`) | 469 LOC (16.5 KiB, [web_abort.cpp](host/web_abort.cpp)) | Yes | Required by `OpenAICompatClient`, `OpenAI`, `Anthropic`, `Gemini`, `ComfyCloud`, `Toapis`, `Kling`, `Meshy`, `Rodin`, `WhisperServer`. **New for `native/graph-runner`.** |
| F5 | `ReadableStream`, `WritableStream`, `TransformStream`, `pipeTo`, `pipeThrough` | 3,194 LOC (116.8 KiB, [web_streams.cpp](host/web_streams.cpp)) | Yes | `ReadableStream` needed by all streaming chat providers. `TransformStream` + `WritableStream` discovered during the 74-provider expansion: required at module load time by `replicate`, `comfy_cloud`, `whisper_cpp_server`, `whisper_cpp`, and `transformers_js` (`eventsource-parser` subclasses `TransformStream`). **New for `native/graph-runner`.** |
| F6 | `fetch`, `Headers`, `Request`, `Response` (incl. `.blob()`), `Blob`, `File`, `FormData` (multipart/form-data), `console` | 1,788 LOC (66.2 KiB, [web_fetch.cpp](host/web_fetch.cpp)) + 537 LOC (16.0 KiB, [fetch_client.cpp](host/fetch_client.cpp)) | Yes | Direct C++ bridge to `curl_multi` streaming transport. `Blob`, `File`, `Response.prototype.blob()`, and `FormData` multipart serialization added during the 74-provider expansion unlocked `topaz` and `whisper_cpp_server` unmodified. **New for `native/graph-runner`.** |
| F7 | `crypto` (`getRandomValues`, `randomUUID`, `timingSafeEqual`) | 124 LOC (3.9 KiB, [web_crypto.cpp](host/web_crypto.cpp)) | Yes | Required by `codex`, `comfy_cloud`, Option B MCP auth, and `vgenv` once switched off `node:crypto`. Adding `crypto.subtle` (SHA-256 / HMAC-SHA256) would also cover `bedrock` SigV4 and `gemini_vertex` service-account OAuth. |
| F8 | Static/dynamic Node & native imports | Throwing proxy | Throwing stub enough | All 74 providers bundle cleanly with blocked `node:*` and native addons. Only `bedrock` and `vgenv` hit a blocked `node:crypto` import on the hot path. |

## 4. Measurements

Measured on Apple Silicon macOS (Release build of `qjs-provider-host`, Node `v24.22.1`, local loopback fake server). Load times are medians of 3 runs. Peak guest memory is exact QuickJS heap peak tracked via `JS_NewRuntime2` allocator hooks (`peakMallocBytes`), and live heap is `JS_ComputeMemoryUsage().memory_used_size`.

### Cost attribution by dependency layer (up to all 66 HTTP + subprocess + pure-JS providers combined)

| Layer | Bundle size | Added over `protocol`+`config` | Guest load (median) | Peak guest heap | Live guest heap |
|---|---:|---:|---:|---:|---:|
| `@nodetool-ai/protocol` + `@nodetool-ai/config` (already in runner) | 1,263.2 KiB | — | 294.5 ms | 104.61 MiB | 63.06 MiB |
| `BaseProvider` (+ `genai-prices` + `@opentelemetry/api`) | 1,644.5 KiB | +381.2 KiB | 319.9 ms | 107.02 MiB | 65.07 MiB |
| 4 core vendors (`openai`, `groq`, `anthropic`, `gemini`) | 2,219.3 KiB | +956.1 KiB | 366.0 ms | 109.88 MiB | 67.41 MiB |
| **All 66 HTTP + subprocess + pure-JS providers combined** | **4,378.7 KiB** | **+3,115.5 KiB** | **483.0 ms (+188.5 ms)** | **130.39 MiB (+25.78 MiB)** | **82.16 MiB (+19.10 MiB)** |

Standalone bundle sizes across all 74 providers range from 1,655.0 KiB (`assetfeed`, `cohere`, `jina`, `voyage`, `reve`) to 2,376.1 KiB (`nodetool`) among `packages/runtime` providers, and 4,369–4,391 KiB for the three external-package providers (`whisper_cpp_server`, `whisper_cpp`, `transformers_js`) that import `@nodetool-ai/transformers-js-nodes`.

### C++ host verification

- Built `qjs-provider-host` in Release and Debug + AddressSanitizer + UndefinedBehaviorSanitizer + `-UNDEBUG` (QuickJS GC leak assertions enabled) with AppleClang 21 (`-Wall -Wextra -Wpedantic`, zero warnings).
- Ran the ASan + UBSan + `-UNDEBUG` build across 12 representative providers covering every new C++ Web API (`topaz`, `replicate`, `whisper_cpp_server`, `openai`, `groq`, `anthropic`, `gemini`, `codex`, `meta`, `fake`, `fal_ai`, `cohere`) plus `S1`–`S5`, with 12/12 + 5/5 passing and zero sanitizer or GC leak findings.
- Verified `web_streams.cpp` (`WritableStream`, `TransformStream`, `pipeTo`, `pipeThrough`, cyclic GC stress) under macOS `leaks --atExit`: 0 leaks for 0 total leaked bytes.

## 5. Subprocess providers (Option B C++ host primitives)

To cover subprocess-based providers (`SdCpp`, `AceStep`, `Wan2GP`, `ClaudeAgent`, `Antigravity`, `Copilot`) without polyfilling full Node builtins (`node:child_process`, `node:net`, `node:readline`, `node:http`, `node:crypto`, `Buffer`) and with zero guest JS helpers, the native host implements three narrow C++ modules:

| Module | C++ size | Primitives exposed | Replaces |
|---|---:|---|---|
| [web_process.cpp](host/web_process.cpp) | 1,046 LOC (35.8 KiB) | `__hostProcess.spawn(cmd, args, opts)` (allowlist-gated, inherits host `environ` minus `NODE_OPTIONS`/`CLAUDECODE` with guest overlay, returns C++ `ReadableStream` for `stdout`/`stderr`, `write`, `end`, `kill`, `exit`), `__hostProcess.readLines(stream)`, `__hostProcess.freeLoopbackPort()`, `__hostProcess.isAllowedExecutable(path)` | `node:child_process`, `EventEmitter`, `node:readline`, `node:net`, `node:fs` executable checks |
| [web_crypto.cpp](host/web_crypto.cpp) | 124 LOC (3.9 KiB) | `crypto.getRandomValues`, `crypto.randomUUID`, `crypto.timingSafeEqual` | `node:crypto`, `Buffer` comparisons |
| [web_loopback_http.cpp](host/web_loopback_http.cpp) | 590 LOC (18.6 KiB) | `__hostHttp.serveLoopbackJson(handler)` (ephemeral `127.0.0.1:0` only) | `node:http` (ACP MCP tool bridge) |

### Subprocess test matrix (`S1` to `S5`)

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

Wired Option B (`globalThis.__hostProcess`) into [packages/runtime/src/providers/claude-cli.ts](../../packages/runtime/src/providers/claude-cli.ts) (`systemLookupEnv` and `runClaudeCli`, keeping the Node `child_process`/`readline` fallback when `__hostProcess` is absent or a custom `spawn` is injected). Bundled real `ClaudeAgentProvider` ([guest/entry-claude-agent.mjs](guest/entry-claude-agent.mjs), zero guest JS polyfills, `node:fs`/`node:fs/promises`/`node:os`/`node:path` blocked) and ran three real calls against the local `claude` CLI (`model: "sonnet"`) via [run-claude-agent-live.mjs](run-claude-agent-live.mjs):

| Case | Result | Output / tool execution | Usage (in / cached / out) | TTFC | Elapsed | Peak guest heap |
|---|---|---|---|---:|---:|---:|
| 1. `generateMessage` (`sonnet`) | pass | `"SONNET_OK_42"` | 4,929 / 4,927 / 11 | — | 1,804 ms | 106.53 MiB |
| 2. `generateMessages` streaming (`sonnet`) | pass | 7 chunks, `done: true`, `"Hello from QuickJS, a tiny JavaScript engine saying hi!"` | 4,930 / 4,928 / 28 | 928 ms | 1,854 ms | 106.52 MiB |
| 3. `generateLoop` with custom tool (`sonnet`) | pass | `get_weather({ city: "Berlin" })` executed inside QuickJS over MCP control frames, `"It's 19°C and sunny in Berlin right now."` | 10,926 / 10,922 / 83 | 1,079 ms | 2,449 ms | 106.54 MiB |

## 6. Recommendation

**O1 scales to the entire provider fleet.** Expanding the experiment to all 74 providers proves:

1. **All 62 / 62 HTTP and pure-JS providers (100%) run in QuickJS-ng** with exact output, streaming, tool-calling, cancellation, error, and host-injected auth parity against plain Node, using native C++ Web APIs and zero guest JS polyfills (49/62 passed completely unmodified, and the remaining 13 passed after fixing 4 mechanical Node-isms).
2. **All 66 HTTP + subprocess + pure-JS providers combined** fit in 4,378.7 KiB (+3,115.5 KiB over `protocol`+`config`), load in +188.5 ms (before QuickJS bytecode precompilation), and add +25.78 MiB peak heap.
3. **Only two additional standard Web APIs** were needed beyond the initial 4-vendor set: `Blob`/`File` + multipart `FormData` serialization in `fetch()`, and `WritableStream`/`TransformStream` + `pipeTo`/`pipeThrough`. Both implemented cleanly in C++20 with zero leaks.
4. **The 12 non-HTTP providers all pass `C1` load and split cleanly**: 4 subprocess/daemon providers fit Option B (`__hostProcess` + `__hostHttp`), while 4 Chrome extension providers and 4 native N-API / Python providers inherently require host-side bridges outside the QuickJS sandbox.

## 7. What was not tested

- **Live HTTP vendor APIs**: HTTP parity cases ran against the local fake provider server only (real TLS/HTTP2 endpoints, live rate limits, and live vendor response quirks were not exercised). Live end-to-end calls were tested through `ClaudeAgentProvider` (`model: "sonnet"`).
- **Cloud/OAuth credential flows**: `gemini_vertex` was tested in API-key mode (`GOOGLE_VERTEX_API_KEY`). Service-account RS256 JWT signing (`crypto.subtle`) and ADC filesystem credentials were not exercised.
- **Secondary modalities on multi-modal providers**: Each provider was exercised on its primary capability (`generateMessage`/`generateMessages`, `generateEmbedding`, `textToImage`, `upscaleImage`, `textToVideo`, `textToSpeechEncoded`, `textToMusic`, `textTo3D`, `automaticSpeechRecognition`, or `callEndpoint`). Secondary media methods on chat providers (such as `OpenAIProvider.textToImage` or `AlibabaProvider.textToVideo`) were not individually exercised.
- **High-concurrency and large-stream backpressure**: Tested single sequential streams per QuickJS instance. Concurrent multi-stream backpressure, multi-megabyte uploads/downloads, and `native/graph-runner` admission ledger limits were not tested.
- **Precompiled QuickJS bytecode (`guest.bin`)**: Measured source parse and evaluation load time, not `JS_WriteObject`/`JS_ReadObject` bytecode load time.
