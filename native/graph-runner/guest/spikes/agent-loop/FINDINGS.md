# Spike: the chat agent loop in the QuickJS guest

Question: can `processChat` (packages/chat) run one turn with tools inside the
graph-runner guest, with no server? Answer: yes. The turn runs and gives the
correct event sequence. The bundle is too large and token counting is too slow
for production as it is.

## Files

| File | Purpose |
|---|---|
| `turn.mjs` | Guest entry: scripted fake provider, `processChat`, three tools, timings |
| `agents-slice.mjs` | The `@nodetool-ai/agents` names the turn needs, from source |
| `runtime-patch.mjs` | Provider of `@nodetool-ai/runtime` for the bundle: `host/runtime.mjs` plus 6 names |
| `build.mjs` | esbuild with the guest plugins, plus in-memory contract edits |
| `driver.cpp`, `build-driver.sh` | Loads the bundle in `gr::Guest`, reports load time and peak RSS |
| `node-bench.mts` | The same timings in Node, for comparison |

Run from `native/graph-runner`:

```bash
node guest/spikes/agent-loop/build.mjs <out>/turn.js
build/nodetool-graph-runner compile --bundle <out>/turn.js --out <out>/turn.bin
guest/spikes/agent-loop/build-driver.sh $PWD $PWD/build <out>
<out>/agent-loop-driver <out>/turn.bin <workspace dir with notes.txt>
(cd ../.. && npx tsx native/graph-runner/guest/spikes/agent-loop/node-bench.mts)
```

## Turn result

The script has two rounds. Round 1 is text and three tool calls: `read_file`,
`execute_code` (CodeAct) and `download_file`. Round 2 is text. The guest
event sequence:

1. chunk "Let me look."
2. tool_call read_file, tool_call execute_code, tool_call download_file
3. tool_result execute_code `{"ok":true,"toolCalls":0,"result":3}`. This ran a nested QuickJS sandbox through `guest/host/sandbox.mjs`.
4. tool_result download_file: an error result, because `HostOptions::allowHttpFetch` is off in the driver. The network path is not tested.
5. tool_result read_file `1\thello from notes`, through the `files` host capability.
6. chunk "Done: 3."
7. final message: assistant "Done: 3."

The returned history has 6 messages: user, assistant, 3 tool, assistant.

## Stubs and replacements

1. `@nodetool-ai/agents` imported from `packages/chat/src` goes to `agents-slice.mjs`. The package index pulls the server tool catalog. The contract maps it to `guest/host/agents.mjs`, which lacks `extractInjectableImages`, `stripImagePayload` and `truncateToolResult` (build error).
2. `ACTIVE_MODEL_CONTEXT_KEY` and `mediaResolverFor` are copied into `runtime-patch.mjs`. The contract marks them not-yet-ported, and the first load failed on `ACTIVE_MODEL_CONTEXT_KEY`. The originals live in `runtime/src/context.ts`, which is the full ProcessingContext.
3. `isProviderMessageEvent` and `isProviderSessionUpdate` come from `runtime/dist/providers/types.js`. The contract marks them not-yet-ported. They are pure.
4. `countTokens` and `initializeTokenCounter` come from `runtime/dist/token-counter.js`. The contract marks them native-addon, but js-tiktoken is pure JS and works in the guest. `read_file` fails without `initializeTokenCounter`.
5. `chat-codeact.ts` imports `../js-sandbox.js` (Node worker threads). It goes to `guest/host/sandbox.mjs`.
6. The tools use `ungatedCapabilityRun`. There is no permission gate.
7. `sandboxModuleCatalog: null`. No sandbox packs are importable.
8. `globalThis.__nodetool = {}`. `Guest::load` requires it after a load. This bundle has no nodes.

Node builtins imported by bundled `packages/agents` modules, all through the
contract's stubs and none on the turn's path: crypto (28 modules), path (17),
fs/promises (10), fs (6), url (4), buffer (3), timers/promises (3),
child_process (2: vst-host-adapter, timeline-preview render client), module,
os, readline, v8 (1 each). `runtime/dist/http-client-spans.js` imports
diagnostics_channel.

## Measurements

Apple M4 Pro. One process per run. RSS is the driver's `ru_maxrss`, the only
proxy for the guest heap.

| Item | Value |
|---|---|
| Bundle source | 46.8 MB, unminified |
| Bytecode | 35.7 MB |
| Load from bytecode (3 runs) | 3824, 4041, 3802 ms. Module evaluation inside that: 1.6 to 2.7 s |
| Load from source | 9.9 to 19.8 s |
| Peak RSS | 119 MB before the load, 460 MB after (bytecode). 640 MB from source |
| One turn, 3 tools | 4 to 14 ms |

Largest bundle inputs: packages/timeline 7.4 MB, js-tiktoken 5.6 MB,
@llamaindex/liteparse 3.9 MB, packages/agents 3.2 MB, packages/game-runtime
2.8 MB, pdfjs-dist 2.3 MB, packages/models 1.5 MB, mediabunny 1.4 MB,
packages/protocol 1.4 MB.

Cause: `createChatCodeActSession` imports `codeact/tool-api.ts`, which imports
`capabilities/registry.ts`. The registry dynamic-imports every capability
module, and esbuild bundles each one: search-services, models, timeline, game,
pdf, liteparse, the VST host. `guest/host/sandbox.mjs` adds the optional
libraries (tiktoken, liteparse).

### Speed per turn

The histories alternate user and assistant text. The 1000-message history is
79k tokens, short of the requested 100k. Times in ms. Guest times are the
range of 3 bytecode runs. Node times are from one tsx run.

| Messages | Tokens | Step | Guest | Node |
|---|---|---|---|---|
| 10 | 0.8k | loop without provider wait | 0 | 3 |
| 10 | 0.8k | JSON stringify + parse | 0 | 0 |
| 10 | 0.8k | `estimatePromptTokens` | 9 to 11 | 1.3 |
| 10 | 0.8k | `countTokens` | 7 to 10 | 0.9 |
| 100 | 15k | loop without provider wait | 0 to 1 | 0.2 |
| 100 | 15k | JSON stringify + parse | 0 to 1 | 0.2 |
| 100 | 15k | `estimatePromptTokens` | **149 to 209** | 13 |
| 100 | 15k | `countTokens` | **147 to 256** | 30 |
| 1000 | 79k | loop without provider wait | 1 to 2 | 0.6 |
| 1000 | 79k | JSON stringify + parse | 4 to 7 | 1.3 |
| 1000 | 79k | `estimatePromptTokens` | **862 to 1043** | 59 |
| 1000 | 79k | `countTokens` | **736 to 1336** | 65 |

- **Token counting.** The runtime counts with js-tiktoken through `countTokens` (`runtime/src/token-counter.ts`). `BaseProvider._admitTurn` calls `estimatePromptTokens` on every round when a `turnBudget` is set. `read_file` also calls `countTokens`. The guest is 12 to 17 times slower than Node.
- **Compaction.** `processChat` runs no compaction or summarization helper. There is nothing to measure.
- **Hot spots over 50 ms in the guest.** `estimatePromptTokens` and `countTokens` at 15k tokens and more. Move them into a C++ Host function that takes the message JSON and returns a count. The loop and the JSON work stay in the guest.

## History and approval

- **History.** `processChat` is stateless. It takes `messages`, pushes the user message and the finalized assistant and tool messages, and returns the array. It reads no database. The host must load the thread's messages before a turn and store the new tail after it. It must also store the `providerSession` token from `onProviderSession` and pass it to the next turn.
- **Tool errors.** A tool that throws becomes a tool message, but `onToolResult` does not fire for it. A UI then sees a tool call with no result event.
- **Approval.** The spike is ungated. A real turn reads the gate from `PERMISSION_GATE_CONTEXT_KEY` (`capabilities/gate-from-context.ts`). The host must set a gate whose `requestApproval` is an asynchronous host operation that suspends the guest until the user answers. CodeAct needs its `SandboxClock` paused during that wait, or the action timeout kills the program mid-prompt.

## Design against the code

Section 7.9 and the `ChatStream` of section 8.8 make the provider guest return
tool calls, and "the app runs the tool". The spike shows that the whole loop,
with CodeAct and the capability tools, can run in a guest. M9 must choose.
Opinion: run the loop in a guest. The tools and CodeAct are TypeScript and
already work there. A C++ loop needs a second tool router.

## Recommendation for the M9 agent slice, by effort

1. **Small.** In `guest/module-contract.mjs`, classify `isProviderMessageEvent`, `isProviderSessionUpdate`, `countTokens` and `initializeTokenCounter` as guest. Move `ACTIVE_MODEL_CONTEXT_KEY` and `mediaResolverFor` from `runtime/src/context.ts` into a leaf module.
2. **Small.** Add an `@nodetool-ai/agents/chat-loop` subpath export with `Tool`, `extractInjectableImages`, `stripImagePayload` and `truncateToolResult`. `packages/chat` imports from it, not from the index.
3. **Small.** In `processChat`, catch a tool error in `executeTool` and call `onToolResult` with it. The server gets the same fix.
4. **Medium.** Count tokens in C++ through a Host function, with a character estimate when the function is absent. This removes 0.15 to 1 s per round at 15k to 79k tokens.
5. **Medium.** Approval as a host async operation, with the CodeAct clock paused during the wait. History and `providerSession` storage in the Host.
6. **Large.** Cut the bundle. `capabilities/registry.ts` must take its module loaders as an injected table, not as static `import()` calls, so the guest build lists only the chat capabilities. `chat-codeact.ts` must not import the timeline, game, flow and fabric package helpers eagerly. Target: under 5 MB and a load under 500 ms. Today the guest loads in 3.8 s and adds 340 MB.
