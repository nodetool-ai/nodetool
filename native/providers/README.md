# native/providers (`nodetool_providers`)

In-process LLM provider host for native NodeTool apps. It runs the TypeScript provider classes (`OpenAIProvider`, `AnthropicProvider`, `GeminiProvider`, `GroqProvider`) and multi-step agent turns (`execute_code` and `web_fetch`) inside a QuickJS-ng guest runtime with no NodeTool server process. `native/chat` (`nodetool_chat_host_backend`) consumes it directly; `native/providers` is Qt-free (`CMAKE_AUTOMOC OFF`), compiles as C++20, and requires `node` (with workspace `esbuild`) at build time to emit the ES2022 guest bundle.

## Targets & Dependencies

| Target | Kind | Dependencies | Contents |
|---|---|---|---|
| `nodetool_providers` | `STATIC` library | Public: `nodetool_core`, `nodetool_media_store`<br>Private: `nodetool_net`, `qjs`, `gr_kernel`, `gr_js`, `nlohmann_json::nlohmann_json`, `Threads::Threads` | `src/providers.cpp` and QuickJS Web API bindings (`src/web/web_{abort,crypto,fetch,streams,text_encoding,url}.cpp`). Sets target property `NODETOOL_PROVIDER_GUEST_BUNDLE` to `${CMAKE_CURRENT_BINARY_DIR}/provider-guest.js`. |
| `provider_guest_bundle` | Custom target | `node` running `guest/build.mjs` over `guest/*.mjs` and `packages/{runtime,chat,agents}/src/*.ts` | Builds `provider-guest.js` and `provider-guest.js.meta.json` using esbuild (`platform: "browser"`, conditions `nodetool-guest`, `nodetool-dev`, `import`, `default`). Replaces Node built-ins and native addons with throwing proxy stubs. |
| `tst_providers` | Executable (`BUILD_TESTING`) | Private: `nodetool_providers`, `nodetool_net`, `qjs` (`ws2_32` on Windows); depends on `provider_guest_bundle` | Loopback test suite (`tests/tst_providers.cpp`, `tests/fake_vendor_server.h`) registered as 29 CTest cases (`providers_<case>`). |

Standalone builds automatically pull `../core`, `../media-store`, `../net`, and `../graph-runner` via `add_subdirectory(... EXCLUDE_FROM_ALL)` when those targets are absent.

## Architecture & Public API

### Public Headers (`include/nodetool/providers/`)

| Header | Namespace / Symbols | Responsibility |
|---|---|---|
| `providers.h` | `nodetool::providers::open`, `Providers`, `ProviderHost`, `ChatStream`, `ProviderOptions`, `ProviderGrants`, `ProviderPublicPolicy`, `ProviderGuestStats`, `Capability`, `ProviderInfo`, `ModelInfo`, `ChatMessage`, `ToolSpec`, `ChatChunk`, `ToolCallChunk`, `ToolResultChunk`, `ApprovalRequestChunk`, `ChatEnd`, `ChatRequest`, `GuestTool`, `TurnRequest`, `EmbeddingRequest`, `Embeddings` | Opens a standalone provider host, lists granted providers and chat models, validates stored keys, streams single chat completions or full agent turns, and exposes thread-safe runtime probes. |
| `secret_source.h` | `nodetool::SecretSource` | Minimal credential lookup interface (`read(std::string_view name)`) guarded by `NODETOOL_SECRET_SOURCE_DEFINED` so `native/secrets` and `native/providers` share the type without coupling. |

### Offered Providers & Key Isolation

| Provider ID | Secret Name | Default Origin | Auth Header |
|---|---|---|---|
| `openai` | `OPENAI_API_KEY` | `https://api.openai.com` | `authorization` |
| `anthropic` | `ANTHROPIC_API_KEY` | `https://api.anthropic.com` | `x-api-key` |
| `gemini` | `GEMINI_API_KEY` | `https://generativelanguage.googleapis.com` | `x-goog-api-key` |
| `groq` | `GROQ_API_KEY` | `https://api.groq.com` | `authorization` |

API keys never enter QuickJS memory. `guest/entry.mjs` constructs every provider with the placeholder `"host-injected"` (`nodetool::net::kKeyPlaceholder`), and `nodetool::net::EgressPolicy` swaps in the real secret only on the provider's allowlisted origin (or `ProviderOptions::baseUrls` override) and declared auth headers. Cross-origin redirects strip both the secret and the placeholder, and providers omitted from `ProviderGrants::providerIds` get no origin rule, base URL, or key.

### Guest / Host Boundary & Web APIs

- **RPC dispatch**: C++ invokes `globalThis.__providers.{offered, chat, turn, listModels, checkKey, approve, cancel}(id, json)` on the guest thread and receives streamed chunks and completion payloads through `globalThis.__host.{emit, end}(id, json)`.
- **Installed Web APIs (`src/web/`)**: Native QuickJS implementations of `fetch`, `__publicFetch`, `Headers`, `Request`, `Response`, `FormData`, `console`, `ReadableStream`, `AbortController`, `AbortSignal`, `TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`, and `crypto` (`getRandomValues`, `randomUUID`, `timingSafeEqual`), plus host `setTimeout`/`setInterval`/`clearTimeout`/`clearInterval`.
- **Fetch streaming & back-pressure**: `web::FetchBridge` streams chunks from `nodetool::net::Client` into native `ReadableStream` bodies, pausing the HTTP transfer at 256 KiB outstanding bytes and resuming at 128 KiB. Dropping an unread `Response` or cloned tee branches cancels the underlying transfer on GC finalization (`onAbandon`).
- **Agent turns & CodeAct sandbox (`guest/agent-turn.mjs`, `guest/sandbox.mjs`)**: `ProviderHost::runTurn` runs `processChat` (`@nodetool-ai/chat/guest`) inside the provider guest with optional `GuestTool::CodeAct` (`execute_code`) and `GuestTool::WebFetch` (`web_fetch`). `web_fetch` calls `globalThis.__publicFetch` (`net::Request::publicOnly = true`), enforcing `PublicEgressMode::PublicHttpsOnly` (overridable via `ProviderPublicPolicy`) with no key injection and a 100,000-character body cap. CodeAct executes in an isolated per-turn `gr::js::Engine` via `globalThis.__host.sandbox.{start, step, resume, close}` backed by `gr::host::installSandboxSessions`.
- **Tool approvals**: Calls to tools listed in `TurnRequest::needsApproval` (directly or from CodeAct) emit `ChatChunk::Kind::ApprovalRequest` and pause until `ProviderHost::answerApproval(turnId, approvalId, approved)` resolves them. Denying returns an error tool result to the model; while a CodeAct action waits on approval, its `codeActTimeoutMs` clock (60,000 ms default) is paused.
- **Current slice limits & error mapping**: `embed()` returns `Errc::Unsupported`, and `listModels()` for non-`Chat` capabilities or without `ProviderGrants::providerChat` returns `Errc::NotGranted`. Guest errors map HTTP 401/403 to `Errc::Unauthorized`, 429 to retryable `Errc::Busy`, egress refusals (`Refusing ...`) to `Errc::NotGranted`, status 0 / transport failures to retryable `Errc::Offline`, aborts to `Errc::Cancelled`, and missing keys to `Errc::Unauthorized` on `chat`/`runTurn` or `Errc::NotFound` on `checkKey`.

## Ownership, Threading & Lifecycle

- **Three threads per `ProviderHost`**: A 1-worker `nodetool::Lane` (`m_work`) runs blocking `SecretSource::read()` calls and `listProviders()`. A dedicated guest thread (`ThreadRole::HostLane`) owns the QuickJS `JSRuntime` (512 MiB memory limit, 16 MiB stack), `JSContext`, `FetchBridge`, timers, handlers, and per-turn CodeAct `gr::js::Engine` instances. `nodetool::net::Client` runs its own worker thread (`maxConcurrent = 64`, `useSystemProxy = false`) and posts `FetchEvent`s into the mutex-guarded `Inbox` via `std::weak_ptr<Inbox>`.
- **Async startup**: `providers::open()` starts the guest thread in the background and evaluates `guestBundle` there; the first guest request waits in `Inbox`. Bundle load failures keep the thread running in a broken state that fails calls with `Errc::Internal`.
- **Thread safety**: All `ProviderHost` methods are thread-safe; `stats()` reads atomics and `net::Client::stats()`, so UI threads can call it without blocking. `SecretSource::read()` must be thread-safe and is called only on the Work lane. Process-wide QuickJS class IDs are allocated once via `web::assignClassIds` so concurrent `ProviderHost` instances never collide.
- **`ChatStream` ownership**: Move-only, single owning thread; its destructor silences callbacks and cancels the turn. Pull mode (`next(std::stop_token)`) requires `ThreadRole::Worker` (returning `Errc::WrongThread` otherwise), yields a `std::span<const ChatChunk>` valid until the next `next()` call, and returns an empty span on clean end before reading `end()`. Push mode (`std::move(stream).then(receiver, onChunks, onEnd)`) returns a `Task` that delivers batched chunks and one `onEnd` call on `receiver`'s thread; destroying the `Task` (including inside `onChunks`) cancels and silences further delivery.
- **Cancellation**: `ChatStream::cancel()` is callable from any thread. For agent turns, it immediately sets a shared atomic cancel flag that interrupts busy loops and sleeps in the CodeAct sandbox and aborts the turn before another model call starts, then posts `__providers.cancel(id)` to abort fetches and open approvals.
- **Shutdown order**: `~ProviderHostImpl()` drains `m_work` (5 s deadline) before destroying `Guest`. `~Guest()` sets `Inbox::stopping` and `Inbox::halt` (interrupting active CodeAct runs) and joins the guest thread before destroying `net::Client`. Inside the guest thread, `teardown()` shuts down `net::Client`, ends open handlers as cancelled, destroys sandbox sessions and engines, clears `FetchBridge` and timers, frees `JSContext` then `JSRuntime`, and calls `Inbox::failQueued()`.
- **Environment variables**: `NODETOOL_PROVIDER_GUEST_LOG` logs guest `console.*` and timer/job errors to `stderr`. `NODETOOL_PROVIDER_GUEST_BUNDLE_OVERRIDE` overrides the bundle path in `tst_providers`.

## Usage

### CMake

```cmake
if(NOT TARGET nodetool_providers)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../providers
        ${CMAKE_CURRENT_BINARY_DIR}/nodetool_providers EXCLUDE_FROM_ALL)
endif()

get_target_property(PROVIDER_GUEST_BUNDLE nodetool_providers NODETOOL_PROVIDER_GUEST_BUNDLE)

target_link_libraries(my_target PRIVATE nodetool_providers)
target_compile_definitions(my_target PRIVATE
    NODETOOL_PROVIDER_GUEST_BUNDLE="${PROVIDER_GUEST_BUNDLE}")
add_dependencies(my_target provider_guest_bundle)
```

### C++

```cpp
#include "nodetool/providers/providers.h"

nodetool::ProviderOptions options;
options.guestBundle = NODETOOL_PROVIDER_GUEST_BUNDLE;
options.secrets = secretSource; // std::shared_ptr<nodetool::SecretSource>

nodetool::ProviderGrants grants;
grants.providerIds = {"openai", "anthropic"};
grants.providerChat = true;

auto opened = nodetool::providers::open(std::move(options), std::move(grants));
if (!opened) return;
auto host = std::move(opened).value();

nodetool::TurnRequest req;
req.providerId = "openai";
req.model = "gpt-4o-mini";
req.userInput = "Compute 1 + 2 and fetch https://example.com";
req.tools = {nodetool::GuestTool::CodeAct, nodetool::GuestTool::WebFetch};
req.needsApproval = {nodetool::GuestTool::WebFetch};

nodetool::ChatStream stream = host->runTurn(std::move(req));
for (;;) {
    auto batch = stream.next(); // Worker thread; use std::move(stream).then(...) for UI threads.
    if (!batch || batch->empty()) break;
    for (const auto& chunk : *batch) {
        if (chunk.kind == nodetool::ChatChunk::Kind::ApprovalRequest) {
            (void)host->answerApproval(chunk.approval.turnId, chunk.approval.id, true);
        }
    }
}
nodetool::Result<nodetool::ChatEnd> summary = stream.end();
```

## Build & Test

Configure, build, and run all 29 CTest cases from `native/providers/`:

```sh
cmake -S native/providers -B native/providers/build-release \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build native/providers/build-release --parallel
ctest --test-dir native/providers/build-release --output-on-failure
```

Sanitizer builds:

```sh
# ASan + UBSan
cmake -S native/providers -B native/providers/build-asan \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer"
cmake --build native/providers/build-asan --parallel
ctest --test-dir native/providers/build-asan --output-on-failure

# TSan
cmake -S native/providers -B native/providers/build-tsan \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer"
cmake --build native/providers/build-tsan --parallel
ctest --test-dir native/providers/build-tsan --output-on-failure
```

Run a single case or the startup/memory benchmark directly:

```sh
./native/providers/build-release/tst_providers agent_approval_clock
./native/providers/build-release/tst_providers bench
```

Repo-level checks (see [native/AGENTS.md](../AGENTS.md)): `npm run test:affected:native` runs affected CTest targets, `npm run lint:native -- --build native/providers/build-release` runs clang-tidy on changed lines, and [check-guest-exports.mjs](../../scripts/check-guest-exports.mjs) imports `PROVIDER_GUEST_RESOLVE_OPTIONS` from `guest/build.mjs` to audit guest bundle exports.

### Test Coverage (`tst_providers`)

All tests run against the loopback `fake_vendor::Server` (OpenAI Chat Completions, OpenAI Responses API, Anthropic Messages, and bulk/redirect endpoints) with no external network access:

- **Chat & model discovery**: `stream`, `tool`, `responses`, `models`, `grants`, `check_key`, `then`, `then_destroy`.
- **Key isolation & egress policy**: `heap` (scans live QuickJS blocks with `trackGuestHeap` to verify the real key is absent while `"host-injected"` is present), `redirect`, `refused`, `web_fetch_no_key`.
- **Agent turns, approvals & CodeAct sandbox**: `agent_code` (also executes `sandbox_bridge_import_order` to verify `__nativeCapabilityDispatch` cannot leak across import order or specifier collisions), `agent_tool_error`, `agent_approve`, `agent_deny`, `agent_approval_clock`, `agent_approval_cancel`.
- **Cancellation, concurrency & teardown**: `cancel`, `agent_cancel`, `agent_cancel_no_call`, `agent_cancel_sleep`, `destroy_during_action`, `stats_any_thread`, `concurrent_hosts`, `net_cancel_queued`.
- **Fetch flow control & GC cleanup**: `web_fetch_backpressure`, `fetch_abandoned_body`, `fetch_abandoned_clone`.

## Related

- [native/AGENTS.md](../AGENTS.md) — ownership, threading, sanitizer, and lint rules for native packages
- [native/core](../core/README.md) — `Result`, `Error`, `Op`, `Task`, `Receiver`, and `Lane` primitives
- [native/net](../net/README.md) — `net::Client`, `EgressPolicy`, and secret header injection
- [native/graph-runner](../graph-runner/README.md) — QuickJS `js::Engine` and `gr::host::installSandboxSessions` used by CodeAct
- [native/secrets](../secrets/README.md) — keychain-backed and fake `SecretSource` implementations
- [native/chat-local](../chat-local/README.md) — `HostProviderChatBackend`, the primary consumer of `nodetool_providers`
- [native/media-store](../media-store/README.md) — shared media store dependency
- [Native C++ Host interface](../../docs/plans/native-apps/host-interface-native.md) — design spec (sections 7.9, 8.8, D19–D24)
- [Service modules](../../docs/plans/native-apps/service-modules.md) — guest module boundary and approval call design
