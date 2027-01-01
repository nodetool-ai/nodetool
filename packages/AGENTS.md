# TypeScript Backend Packages

**Navigation**: [Root AGENTS.md](../AGENTS.md) → **TypeScript Backend Packages**

> **Read [docs/DEVELOPMENT_STANDARDS.md](../docs/DEVELOPMENT_STANDARDS.md) first.** It is the canonical source for TypeScript, ES modules, Fastify, Drizzle, Zod, testing, error handling, and security standards. The rules below are the area-specific overlay for `packages/`.

The `packages/` workspaces implement the workflow runtime, API server, CLI,
[React editors](../docs/editor-packages-design.md) and supporting libraries.

## Package Overview

| Package | Description |
|---------|-------------|
| [Document client](document-client/README.md) | Live backend contract, host interfaces and optimistic sessions |
| [UI](ui/README.md), [editor kit](editor-kit/README.md) | Shared controls and view behavior |
| [Editor packages](../docs/editor-packages-design.md#f3-editors) | Portable React editor roots, stores and sessions |
| [Server host](editor-host-server/README.md), [memory host](editor-host-memory/README.md) | NodeTool transport or in-page WASM and media |
| [Timeline core](timeline-core/README.md), [canvas core](canvas-core/README.md) | Shared domain code for multiple consumers |
| `@nodetool-ai/presets` | Browser-safe preset schemas, model families and prompt compilation |
| `@nodetool-ai/protocol` | Shared message types, Zod schemas, protocol definitions |
| `@nodetool-ai/config` | Configuration loading and logging utilities |
| `@nodetool-ai/security-core` | Shared secret encryption without keychain dependencies |
| `@nodetool-ai/security` | Full master-key and keychain integration using shared encryption |
| `@nodetool-ai/auth` | Authentication middleware and utilities |
| `@nodetool-ai/storage` | File storage adapters (local, S3) |
| `@nodetool-ai/models-core` | Shared repository contracts, execution-table schemas and migrations |
| `@nodetool-ai/database-sqlite`, `@nodetool-ai/database-postgres` | Independently selected Drizzle database adapters |
| `@nodetool-ai/models` | Full application models using the shared execution schemas |
| `@nodetool-ai/node-sdk` | BaseNode class, NodeRegistry, node authoring API, type system |
| `@nodetool-ai/runtime-core`, `@nodetool-ai/execution-core`, `@nodetool-ai/nodes-core` | Lean workspace and remote text services, shared actors, and audited execution nodes |
| `@nodetool-ai/runtime` | Full ProcessingContext, provider adapters and media services |
| `@nodetool-ai/kernel` | Full-host compatibility exports of the shared actor implementation |
| `@nodetool-ai/server-core`, `@nodetool-ai/server-minimal` | Authenticated execution routes and the standalone SQLite composition |
| `@nodetool-ai/pack-core`, `@nodetool-ai/pack-manager` | Pack metadata and admitted resolution, then authorized installation and removal |
| [`@nodetool-ai/runtime-install`](runtime-install/README.md) | Runtime package installs (micromamba, conda, uv, Python packs, npm runtime libraries) for the desktop app, the CLI and other Node.js hosts |
| `@nodetool-ai/sandbox-runtime` | Shared QuickJS interpreter and worker isolation for explicitly selected sandbox hosts |
| `@nodetool-ai/agents` | Planning agent system — TaskPlanner, TaskExecutor, CodeActExecutor, Tool registry |
| `@nodetool-ai/chat` | Chat message processing and token counting |
| `@nodetool-ai/base-nodes` | Compatibility shell re-exporting the domain node packages (`core-nodes`, `text-nodes`, `llm-nodes`, `data-nodes`, `document-nodes`, `image-nodes`, `audio-nodes`, `video-nodes`, `integration-nodes`, `code-nodes`, `automation-nodes`) as `ALL_BASE_NODES` |
| `@nodetool-ai/fal-nodes` | FAL AI integration nodes |
| `@nodetool-ai/fal-codegen` | Code generator for FAL AI node definitions |
| `@nodetool-ai/mutator` | `nodetool-mutator`, mutation testing for TypeScript ([README](mutator/README.md)) |
| `@nodetool-ai/replicate-nodes` | Replicate integration nodes |
| `@nodetool-ai/elevenlabs-nodes` | ElevenLabs TTS integration nodes |
| `@nodetool-ai/minimax-nodes` | MiniMax TTS, music, image, and video nodes |
| `@nodetool-ai/huggingface` | HuggingFace model discovery and downloads |
| `@nodetool-ai/vectorstore` | SQLite-vec vector store for RAG |
| `@nodetool-ai/websocket` | Fastify HTTP + WebSocket server (main API, port 7777) |
| `@nodetool-ai/cli` | Lean command-line interface (`nodetool`), workflow execution, and explicit installed-feature loading |
| `@nodetool-ai/cli-*` command features | Independently installed command implementations, selected through the pack manager |
| `@nodetool-ai/cli-common`, `@nodetool-ai/cli-execution`, `@nodetool-ai/cli-local`, `@nodetool-ai/cli-providers` | Shared command implementation libraries, separate from feature registration |
| `@nodetool-ai/asset-services`, `@nodetool-ai/document-services`, `@nodetool-ai/workflow-services`, `@nodetool-ai/project-services`, `@nodetool-ai/error-trace-services` | Canonical persistence and archive services shared by CLI and HTTP hosts |
| [`@nodetool-ai/search-services`](search-services/README.md) | Library search: the index of assets and documents, its inline writes and reconcile, and the one query every search surface calls |
| `@nodetool-ai/pack-host` | HTTP-independent node-pack composition with explicit provider hooks |
| `@nodetool-ai/deploy` | Cloud deployment utilities |
| `@nodetool-ai/dsl` | Workflow DSL for programmatic workflow creation |
| `@nodetool-ai/storyboard` | Storyboard derivations — `recastStoryboard`, `planShotRenders`, and the one render path under `io/` |
| `@nodetool-ai/game-nodes` | Native game asset nodes — read template slots, prompt and check assets, stage candidates |
| `@nodetool-ai/game-runtime` | Deterministic built-in game simulation, validation, and sample |
| `@nodetool-ai/game-renderer` | Native 2D and 3D rendering, headless capture, and standalone web export |
| `@nodetool-ai/app-runtime` | Mini-app document, bindings, instance state, and the streaming fold — dependency-free, shared by web, mobile, and `app debug` ([README](app-runtime/README.md)) |
| `@nodetool-ai/analytics` | Opt-in anonymous product analytics: the shared event schema, validation, bucketing and client core ([docs](../docs/analytics.md)) |
| `@nodetool-ai/app-export` | Exports a mini app as a standalone Vite + Node project that runs its workflows in process ([README](app-export/README.md)) |
| [`@nodetool-ai/native-services`](native-services/README.md) | Zero-dependency catalog, locator, and one-shot process primitives for NodeTool native service binaries |
| `@nodetool-ai/daemon-client`, `@nodetool-ai/native-runtime`, `@nodetool-ai/service-runtime` | Native service clients and platform-package hosts shipping the two per-platform native families (`@nodetool-ai/daemon-<target>` and `@nodetool-ai/native-runtime-<target>`, built via `scripts/release/native-services.mjs`) |

Command implementations import the domain services directly. Keep `pack-host` free of HTTP and agent imports. Full hosts inject their provider hooks. The HTTP package reexports the canonical service implementations for existing callers.

## Package Overlays

Each of these adds package-specific rules on top of this file. Read this file
first, then the overlay for the package you are touching.

- [`presets`](presets/AGENTS.md) — shared preset schemas, model families and compiler
- [`agents`](agents/AGENTS.md) — planning, execution, capabilities, evals
- [`atlascloud-nodes`](atlascloud-nodes/AGENTS.md) — AtlasCloud API wrapper
- [`audio-nodes`](audio-nodes/AGENTS.md) — audio editing & DSP
- [`automation-nodes`](automation-nodes/AGENTS.md) — triggers, OS automation, browser, SQLite path
- [`base-nodes`](base-nodes/AGENTS.md) — core workflow nodes
- [`blender-nodes`](blender-nodes/AGENTS.md) — headless Blender render and mesh preparation
- [`data-nodes`](data-nodes/AGENTS.md) — dataframes, filtering, feeds & charts
- [`fal-codegen`](fal-codegen/AGENTS.md) — FAL manifest generator
- [`game-nodes`](game-nodes/AGENTS.md) — native templates, slot prompts, asset staging
- [`game-renderer`](game-renderer/AGENTS.md) — native game rendering, capture, export, and the three.js performance rules
- [`fal-nodes`](fal-nodes/AGENTS.md) — FAL node factory
- [`image-nodes`](image-nodes/AGENTS.md) — image processing & shaders
- [`kie-codegen`](kie-codegen/AGENTS.md) — KIE config & manifest generator
- [`kie-nodes`](kie-nodes/AGENTS.md) — KIE node factory
- [`llm-nodes`](llm-nodes/AGENTS.md) — LLM, image, TTS & agent nodes
- [`models`](models/AGENTS.md) — persistence layer, tables, migrations
- [`mutator`](mutator/AGENTS.md) — mutation testing tool
- [`node-sdk`](node-sdk/AGENTS.md) — `BaseNode`, `NodeRegistry`, type system
- [`replicate-nodes`](replicate-nodes/AGENTS.md) — Replicate node factory
- [`runtime`](runtime/AGENTS.md) — `ProcessingContext` & LLM providers
- [`security`](security/AGENTS.md) — secret storage & encryption
- [`storyboard`](storyboard/AGENTS.md) — recast a board, plan and run its shot renders
- [`timeline`](timeline/AGENTS.md) — clip editing math
- [`topaz-nodes`](topaz-nodes/AGENTS.md) — Topaz API wrapper
- [`transformers-js-nodes`](transformers-js-nodes/AGENTS.md) — local transformers.js inference
- [`video-nodes`](video-nodes/AGENTS.md) — video editing & assembly

A package with no overlay is governed by this file alone.

## Build Commands

All packages use TypeScript and are built with `tsc`. The recommended way to build is:

```bash
# From repo root — builds all packages in dependency order (ALWAYS use this)
npm run build:packages

# Build a single package (only when its dependencies are already built)
npm run build --workspace=packages/websocket
```

## Development

```bash
# Start both the API server and the web frontend
npm run dev

# Start the API server only (tsx --watch, restarts on change)
npm run dev:server
```

`dev:watch` and `dev:watch:server` are aliases of these two.

**Important**: The dev server uses `tsx --watch` which runs TypeScript directly. However, `base-nodes`, `node-sdk`, `fal-nodes`, `replicate-nodes`, `elevenlabs-nodes`, and `minimax-nodes` use decorators and load from `dist/`. If you change these packages, run `npm run build:packages` first.

## Testing

Each package has its own test suite using **Vitest**:

```bash
# Run tests for all packages
npm run test:packages

# Run tests for a single package
npm run test --workspace=packages/kernel

# Watch mode for a single package
npm run test:watch --workspace=packages/kernel
```

Windows test portability: build expected OS-local filesystem paths with
`node:path` (`join`/`resolve`). Do not append a hard-coded `/` to `tmpdir()` or
another native path; Windows returns `\` separators.

The in-browser workflow harness exercises the full backend end-to-end via `packages/websocket/src/e2e-server.ts` (real runner, in-memory DB, scripted-provider fallback). Run it from `web` with `npm run test:e2e-runner`. See **[web/src/e2e_runner/README.md](../web/src/e2e_runner/README.md)**.

## Browser packages

Follow the [layer rules](../docs/editor-packages-design.md#target-layers).
Import from public package entry points. Use a host port for services and
a slot for app panels. Keep WASM imports specific to the document kind.
Each mounted editor owns its stores and subscriptions. Keep a single copy
of React and shared framework libraries through peer dependencies.

Run `npm run check:editor-boundaries -- --report` to see callers and
compatibility paths. Run `npm run test:editor:packed -- <package>` after
changing an editor root, export, runtime dependency, asset or host adapter.
Each [Pi Roam editor](../docs/editor-packages-design.md#native-pi-roam-editors)
keeps its SDK in a separate dependency tree.

## Package Dependency Order

Package manifests define the dependency graph. `npm run build:packages` uses
that graph to build dependencies before their consumers. Do not restore the
former full-runtime dependency through a lean package's public types.

| Consumer | Shared implementation or selected adapter |
|---|---|
| [`presets`](presets/README.md), consumed by agents and browser previews | Protocol and Zod only, with host-injected catalogue loading |
| [`nodes-core`](nodes-core/README.md) | [`execution-core`](execution-core/README.md) actors and [`runtime-core`](runtime-core/README.md) services |
| Full `kernel`, `runtime`, `models` and `security` | Compatibility exports or composition of the shared core implementations |
| [`database-sqlite`](database-sqlite/README.md), [`database-postgres`](database-postgres/README.md) | [`models-core`](models-core/README.md) with the selected database driver |
| [`server-minimal`](server-minimal/README.md) | [`server-core`](server-core/README.md), core nodes, SQLite, encrypted secrets and explicit features |
| Default [`cli`](cli/README.md) | Lean execution services and [`pack-manager`](pack-manager/README.md) |
| Pack manager and full node catalog | [`pack-core`](pack-core/README.md) metadata and admitted package resolution |
| Explicit [CLI command features](../docs/cli.md#install-command-features) | Each feature owns its command implementations and selected dependencies |

Keep agents, codecs, GPU and browser runtimes, local inference, compilers,
Ink/React terminal code, cloud and deploy/compute SDKs, MCP and tracing exporters
outside the production dependency closures of `cli` and `server-minimal`. Optional dependencies install by default. Required
peers and public declaration imports must not bring these features into either
closure. Use explicitly installed features and the existing pack installer.
The shared [QuickJS worker](sandbox-runtime/README.md) belongs to the optional
sandbox feature, and its dependency compiler remains separately selected.

Run separate normal-script packed-consumer checks after dependency changes:

```bash
node scripts/minimal-packed-consumer.mjs @nodetool-ai/presets /tmp/nodetool-presets-check
node scripts/minimal-packed-consumer.mjs @nodetool-ai/cli /tmp/nodetool-cli-check
node scripts/minimal-packed-consumer.mjs @nodetool-ai/server-minimal /tmp/nodetool-server-check
```

The [consumer runner](../scripts/minimal-packed-consumer.mjs) measures each
installation and invokes the [dependency guard](../scripts/minimal-dependency-guard.mjs)
on reachable JavaScript and declarations. Its deliberate forbidden-edge tests
live in [the guard suite](../scripts/__tests__/minimal-dependency-guard.test.mjs).
Build first as required by the [verification rules](../AGENTS.md#mandatory-post-change-verification).

The [installed-pack feature](server-feature-packs/README.md) admits audited node
types. Browser, local-inference and other legacy nodes still require their host
access to be audited before use in the lean host. Full compositions remain
available through explicitly installed command features and the classic server
feature. No aggregate CLI package is required.
Do not describe a catalog entry as a runnable lean feature.

## Key Packages

### `@nodetool-ai/websocket` — API Server

The main entry point for the backend. Provides:
- REST API endpoints (`/api/workflows`, `/api/assets`, `/api/applications`, etc.). Jobs, settings, projects, and collection CRUD moved to the tRPC routers in `src/trpc/routers/`; `POST /api/collections/:name/index` stayed on REST for the multipart upload
- WebSocket endpoint (`/ws`) for streaming workflow execution (MsgPack serialization)
- OpenAI-compatible endpoint (`/v1/chat/completions`)
- MCP server integration
- Health check endpoint (`/health`)

```bash
PORT=7777 HOST=127.0.0.1 node packages/websocket/dist/server.js
```

### `@nodetool-ai/kernel` — Workflow Runtime

Reexports the workflow execution engine from `execution-core` for full hosts:
- `WorkflowRunner` — executes workflow graphs
- `NodeInbox` / `NodeActor` — actor-model message passing
- Graph traversal and topological ordering

### `@nodetool-ai/runtime` — LLM Providers

Provides adapters for AI providers:
- `AnthropicProvider`, `OpenAIProvider`, `GeminiProvider`
- `OllamaProvider`, `MistralProvider`, `GroqProvider`
- `ClaudeAgentProvider` — Claude through the headless Claude Code CLI (uses Claude subscription, not API key)
- `PythonStdioBridge` — calls Python-based nodes (HuggingFace, MLX) via local stdio subprocess
- `ProcessingContext` — execution context with secret resolution

### `@nodetool-ai/agents` — Agent System

Multi-step planning agent with:
- `TaskPlanner` — decomposes objectives into a DAG of Steps
- `ParallelTaskExecutor` / `TaskExecutor` — walk the DAG, one `CodeActExecutor` per step
- The capability registry (`src/capabilities/`), plus the `Tool` class kept for compatibility belts
- Skills system — user-scoped records plus the `SKILL.md` files shipped in `packages/system-skills/`, both reached through `list_skills` / `load_skill`
- See the [package rules](agents/AGENTS.md) before editing it and [docs/AGENTS.md](../docs/AGENTS.md) for the architecture

### `@nodetool-ai/node-sdk` — Node Authoring

Base classes and registry for building workflow nodes:
- `BaseNode` — abstract base class for all nodes
- `NodeRegistry` — registers and resolves node types
- Type system for node inputs/outputs (connections enforce compatible types)

### CLI and Agent Harnesses

The default `nodetool` command lives in `packages/cli`. Full commands and agent
harnesses live in independently installed command features. The registry belongs
to `cli-harness`, and full workflow tooling belongs to `cli-workflow`. Beyond
server/jobs/assets/secrets management, it ships the harnesses an agent uses to
close the build→verify loop. Run from source with `npm run dev:nodetool -- <cmd>`
(no build) or from `dist` with `npm run nodetool -- <cmd>`. Full flags in
[CLI documentation](../docs/cli.md) and the [root AGENTS.md](../AGENTS.md).

| Command | Harness | When |
|---|---|---|
| `validate <id\|file>` (`validate.ts`) | Static graph check — unknown nodes, missing props, unselected models, unavailable provider/model ids, dangling or mis-typed edges, leftover DSL wiring handles, and unresolved declared credentials on DB-id targets | **Cheap pre-flight before any run.** Sub-second; no DB for file/DSL targets. Core: `validateGraph` in `node-sdk` |
| `debug <id\|file>` (`debug.ts`) | Run a workflow end-to-end on the headless kernel and bundle every message/log/output/error/trace; `--browser` adds a real Playwright surface, `--stages` per-stage shots, `--watch` a per-save verdict diff | Run-and-inspect; iterative troubleshooting |
| `node run <type> --props '{…}'` (`node.ts`) | Single-node harness — instantiate one node, feed a prop bag, print what it emits; `--no-secrets` skips the DB | Isolate one node without authoring a graph |
| `run <file>` / `workflows run <id>` | Execute a workflow (id, JSON, or DSL `.ts`) | Quick run by id/file |
| `affected [--base main]` (`affected.ts`) | Map changed files → minimal workspaces to rebuild/test (owning package + downstream + `build:packages` only if a decorator package is hit) | Before reflexively running the full 1–2 min build |
| `deploy …` (`deploy.ts`) | Docker deployments (local or over SSH), remote workflow sync/run, and deployment users. GPU workers on Runpod, Vast or Verda use `nodetool worker` (`worker.ts`) | Self-host / cloud ops |
| `--trace-file` / `--trace-stdout` | OTel span tree (timing, tokens, cost) on any run | Profiling agents/workflows |

The same `validate`/`debug` capabilities are exposed to in-product agents as the
`validate_workflow` / `debug_workflow` MCP tools in
`packages/agents/src/tools/mcp-tools.ts` (alongside `run_workflow`,
`create_workflow`, `search_nodes`, `get_node_info`, job/asset tools). See the
[root harness index](../AGENTS.md#agent-harnesses--tooling) and
[docs/AGENTS.md](../docs/AGENTS.md).

## Rules

Baseline rules (see [DEVELOPMENT_STANDARDS](../docs/DEVELOPMENT_STANDARDS.md) for the full set):

- All packages use ES modules (`"type": "module"` in package.json).
- TypeScript strict mode is enabled in all packages.
- Test files go in `tests/` or `src/__tests__/`.
- Each package exports a clean public API via `src/index.ts`.
- Inter-package imports use workspace references (`@nodetool-ai/...`).
- Never import from `dist/` directories in source code.
- Use Vitest for all package tests (not Jest).
- Throw `Error` objects, not strings. Comment intentionally empty catch blocks.

Backend-specific standards (full detail in `DEVELOPMENT_STANDARDS.md`):

- **Fastify routes** declare a `schema` for body/query/params/response — unvalidated payloads are bugs. See [§9](../docs/DEVELOPMENT_STANDARDS.md#9-fastify-http--websocket-server).
- **Drizzle** schemas live in `models/src/schema/`; migrations are generated, not hand-written. No raw SQL when a builder works. See [§10](../docs/DEVELOPMENT_STANDARDS.md#10-drizzle-orm).
- **Zod** is the canonical validator. Schemas and types are co-located: `export const Foo = z.object({...}); export type Foo = z.infer<typeof Foo>;`. See [§11](../docs/DEVELOPMENT_STANDARDS.md#11-zod-validation).
- **`AbortController`** is mandatory for cancellable async (LLM calls, fetches, subprocesses). Plumb the signal through.
- **OpenTelemetry spans** wrap every external call, every workflow step, every IPC handler. Use `gen_ai.*`, `http.*`, `db.*`, `rpc.*` semantic attributes. No PII in spans. See [§17](../docs/DEVELOPMENT_STANDARDS.md#17-observability).
- **WebSocket** payloads on `/ws` are MsgPack, not JSON. Heartbeats every 30s. Backpressure via `bufferedAmount` checks. See [§13](../docs/DEVELOPMENT_STANDARDS.md#13-websocket-protocol).
- **No `console.log`** in committed `packages/*/src/`. Use the structured logger.
- **Native `fetch`** (Node 22) — no `node-fetch`/`axios` in new code without justification.
- **Errors at boundaries** return discriminated `Result` types when expected; throws are for bugs.

`packages/*` currently has `@typescript-eslint/no-explicit-any` disabled (transitional). **target**: zero `any` in `packages/protocol`, `packages/kernel`, `packages/runtime`, `packages/agents`, `packages/node-sdk`. New code must use `unknown` + narrowing or proper generics.

## Node Authoring — Bug Patterns to Avoid

These cross-cutting rules — distilled from shipped bug fixes — apply to **every**
node you write or edit, whether or not its package has an overlay. The overlays
listed above add to, not replace, this list.

### Output contract

- **Every key your `process()`/`genProcess()` returns must be a declared output
  slot** in `metadataOutputTypes`. The graph editor only exposes declared slots
  as connectable handles, so a returned key that isn't declared (a stray `name`,
  `output`, `row_id`, …) is **unreachable downstream** — the data silently
  vanishes. This bit automation-, image-, and audio-nodes.
- **Test that each declared output port is actually populated, and never test a
  node only as a terminal sink** — sinks collect every returned value regardless
  of slot name, so they hide slot-name mismatches. Assert the invariant
  "every returned key is a declared slot" (see
  `automation-nodes/tests/trigger-entry.test.ts`).
- **A streaming output handle (`chunk`) must be produced by an `async *genProcess`
  generator**, and `outputCorrelation` must match: `iteration` for streamed
  chunks, `single` for the final aggregate. Declaring a `chunk` output on a node
  whose `process()` only returns a final value leaves it permanently empty.
- **Implement every prop you declare.** A declared-but-unwired prop (filter
  `extensions`, `include_subdirectories`, `timeout_seconds`, `gain_db`) is a
  silent no-op. If you delegate to a shared loader, make sure it honors those props.

### Media refs (ImageRef / VideoRef / AudioRef / Model3DRef)

- **An image, audio, video or document input whose default is the empty ref
  placeholder is required** unless the `@prop` says `required: false`
  (`isPropertyRequired` in node-sdk). Validation reports it unset, and the
  generated DSL types make it a non-optional input. Declare `required: false`
  on a media input the node can run without, such as an optional mask, end
  frame or reference. A `default: null` media input derives nothing.
- **`data` carries RAW base64 or a `Uint8Array` — never a `data:` URI.** The hot
  consumers (`decodeAssetBytes` in websocket, `asUint8Array` in openai-provider)
  do `Buffer.from(data, "base64")` with no prefix stripping, so a
  `data:image/png;base64,` prefix corrupts every saved/forwarded asset. Put the
  MIME type in `content_type`, not inline in `data`.
- **Always include the `type` discriminator** (`"image"`/`"audio"`/`"video"`/
  `"model3d"`) on every ref you emit — `isAssetLikeValue`, asset auto-save, and
  downstream type detection all key off it. A bare `Uint8Array` output is an
  untyped value; wrap it as `{ type, data }`.
- **Use your package's `*Ref`/`*RefFromBytes` helper** (`imageRef`/`videoRef`,
  `audioRefFromBytes`/`audioRefFromWav`, the minimax `*RefFromBytes`) instead of
  hand-rolling the object literal — the helper sets `type` and raw-base64 `data`
  correctly.
- **Read input media bytes with the async, context-aware resolver**
  (`loadMediaRefBytes(value, context)` in runtime, or `audioBytesAsync` /
  `videoBytesAsync`). The sync readers (`audioBytes`) see only inline `data` and
  return empty for `asset://`/`file://`/`http`/storage refs — a node that uses
  them silently drops media supplied as an asset or URL.
- **Choosing inline `data` vs `uri`: check `.length > 0`, never bare
  truthiness.** A zero-length `Uint8Array` is truthy, so `if (ref.data)` shadows
  a perfectly good `uri`. Guard `data.length > 0` and fall through to URI/asset
  resolution.

### Indices, bounds, and numeric guards

- **No `if (end < 0) end = length` catch-all.** Pick exactly one documented
  sentinel (e.g. `-1` = "through the end") and count *other* negatives from the
  end Python-style (`len + end`). Always clamp indices and crop/extract boxes to
  the valid range before slicing — downstream libs (sharp) throw on out-of-range,
  and wrappers may swallow the error and silently return the un-cropped input.
- **Never write `Number(x) !== null` / `Number(x) !== undefined`.** `Number()`
  returns a number or `NaN`, never null — the guard is always true and the branch
  is dead. Use `Number.isFinite(x)`, or treat the prop default (usually `0`) as
  "unset". Test *both* branches of every bound check.
- **Evaluate any divisor derived from a prop at the prop's declared `min` and
  `max`.** If it can reach `0` or non-finite (e.g. `2^(bitDepth-1)-1` at
  `bitDepth=1`), floor/clamp it. Test the boundary values, not just the default.
- **Generate evenly-spaced float series as `i * step`, not repeated `+= step`** —
  accumulation drifts for fractional steps (frame ticks at `1000/30`).
- **Track "did X happen" with an explicit boolean set at the decision point**, not
  by inferring `result !== input` — that's wrong when the result legitimately
  equals the input (a snap landing exactly on the cursor).

### Defaults, dead code, and parsing

- **Apply defaults as `{ ...options, key: options?.key ?? DEFAULT }` — spread
  first, default last.** Spreading `...options` *after* a default lets an explicit
  `key: undefined` clobber it (an explicit `undefined` is a present key).
- **A prop default lives in exactly one place (the descriptor).** Inline
  `?? literal` fallbacks must reference that same value, never a hardcoded copy
  that drifts. Collapse any `a ?? a`. A default filename's extension must match
  the bytes actually written.
- **Treat a logically-unreachable branch as a bug, not dead weight** — it almost
  always means the intended behavior was silently never executed (e.g. a dead
  `else if` inside an outer truthy `if` dropped conditional fields). When a
  runtime factory mirrors a codegen reference, keep the branch structure identical.
- **Parse structured binary/markup by structure, not fixed offsets.** Walk RIFF
  chunks honoring word-alignment padding (`offset += 8 + size + (size & 1)`);
  validate the full magic signature *and* minimum byte length before indexing;
  check both byte orders for endian-sensitive formats (TIFF `II*`/`MM\0*`); never
  trust a declared length field from external/streamed data — clamp to bytes
  present. Read feed fields by element/attribute, not RSS-only assumptions.
- **Treat empty-string and whitespace-only input as a valid empty case**, not just
  `null`/`undefined` — `.trim()` before `JSON.parse`/`new RegExp`/numeric parse.
- **Never build an expression evaluator with `new Function`/`with` or naive
  substring `.replace()` of keywords** (it corrupts string literals and makes
  chained comparisons always-true). Tokenize and parse; throw on invalid input
  instead of silently returning an empty result.
- **Release native/GPU handles in a `finally` block, never on the trailing happy
  path.** Allocate as `let h: T | undefined`, `h?.destroy()` in `finally`, so a
  throw during encode/submit/`mapAsync` can't leak the handle.

## External-API Wrapper Nodes

Packages that wrap third-party AI APIs (`atlascloud-nodes`, `topaz-nodes`,
`replicate-nodes`, `kie-nodes`, `fal-nodes`, `minimax-nodes`, …) share a billing
and transport surface where transient errors cost real money.

- **Reach the vendor through its runtime provider.** A node calls
  `context.callProviderEndpoint({ provider, capability, model, input })`,
  uploads input media with `context.uploadProviderMedia` and fetches result
  files with `context.downloadProviderMedia`. The call runs inside the
  generation seam, so it writes the generation record, receipt and
  `prediction` message. The vendor transport and the API key live only in the
  provider class in `packages/runtime/src/providers/`. A node keeps its
  `requiredSettings` declaration but never reads the key, calls `fetch` on the
  vendor, or imports a vendor SDK. Realtime WebSocket nodes are the one
  exception until providers gain a session interface. See the
  [provider endpoint interface](../docs/plans/provider-endpoint-interface.md).
- **Test a provider node against `ScriptedProvider`** through
  `context.setProviderResolver`, not a mocked `fetch` or SDK. Assert the
  endpoint request it logs and the `prediction` message the run emits.

The rules below come from shipped fixes. They apply to the transport code in
the provider classes:

- **Never retry a non-idempotent request (job-creating `POST`, state-transition
  `PATCH`) on 5xx** — the server may have already acted (and billed) before the
  error. Retry only `GET`/`HEAD` and idempotent `PUT`s (presigned uploads).
- **Always retry the *download* of a billed result** (429/5xx with backoff) — once
  a job is submitted and billed, a transient CDN blip must not discard the
  paid-for output. Also retry *thrown* network errors (ECONNRESET/timeout) for
  idempotent requests, and drain a discarded response body before retrying so the
  keep-alive connection is reusable.
- **Parse `Retry-After` as either delay-seconds *or* an HTTP-date**, clamp to
  `>= 0`, and fall back to exponential backoff when unparseable. Never feed a raw
  `Number(header)` into `sleep` — an HTTP-date yields `NaN` and fires immediately.
- **Centralize terminal poll states in shared SUCCESS/FAILURE sets covering all
  synonyms** (`fail`/`failed`, `cancel`/`canceled`/`cancelled`,
  `complete`/`completed`/`done`/`succeeded`). A terminal status a poll loop
  doesn't recognize must never silently degrade into a timeout. Don't sleep after
  the final poll attempt.
- **Harden SSRF checks on every URL you download**: normalize the host to numeric
  octets using full `inet_aton` semantics (decimal `2130706433`, hex `0x7f...`,
  octal, short-form `127.1`) and unwrap IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`)
  *before* range-checking private/loopback/link-local/metadata; block `localhost`
  and `*.localhost`. A dotted-quad regex is not enough (the
  `169.254.169.254` metadata IP has many encodings). `atlascloud-factory.ts` has the
  hardened reference.
- **Extract output URLs by recursively scanning** string / `FileOutput`
  (`.url()`/`.url`) / array / named-key-object shapes; accept a *nested* string
  only if it matches `^(https?:|data:)`. Don't assume the URL sits under a fixed
  key. Don't advertise an API option that produces an extra output the node's
  single-output extractor can't surface.
- **Detect all-numeric enums and register numeric values + numeric default**, and
  coerce the API arg back to a number — a `String()` cast sends `"768"` and fails
  the model's integer schema.
- **Prune empty args by stripping only top-level `null`/`undefined`/`""` keys** —
  never recurse into user-supplied `dict[...]` inputs (you'd mutate their intended
  shape) and never strip `0`/`false`. Return `null` (so arg-cleanup drops it) for
  an asset that can't be turned into a publicly reachable URL — never hand a remote
  API a local/relative path.
- **AssetRefs**: read both snake_case `mime_type` *and* camelCase `mimeType` (prompt
  @-mention injection uses camelCase); model a multi-asset input as
  `list[image]`/`list[video]`/`list[audio]`, not a single asset type with
  `array: true`.
- **Multipart upload**: stop chunking once the source is fully consumed (no
  zero-byte trailing parts) and echo correlation IDs (`uploadId`) from the
  accept/initiate step into the complete call.
- **Wire `AbortSignal` into the runtime's cooperative cancellation hook** (e.g.
  transformers.js `InterruptableStoppingCriteria`), not just a post-hoc
  `signal.aborted` check, and surface `AbortError` (not the internal interrupt
  error). Clean up the listener.

## Adding or Changing a Node

A node's type, properties, and outputs are copied into generated files and
pinned by tests. Update them in the same change, or CI fails:

1. Search the package's tests for the node list it exports, such as
   `OPENAI_NODES` in `llm-nodes/tests/openai.test.ts`. Tests pin these
   lists with `toHaveLength`, so a new node changes the expected count.
2. Run `npm run build:packages`, then regenerate every DSL copy:
   `npm run codegen:dsl` for `packages/dsl`, then `npm run build:sandbox-dsl`
   and `npm run build:sandbox-flow` for the sandbox guest packs.
   `codegen:dsl:check`, `build:sandbox-dsl:check` and
   `build:sandbox-flow:check` gate each copy in CI.
3. Run `npm run generate:node-docs`. Commit the pages for the nodes you
   changed and their namespace index. Leave regenerated pages for untouched
   nodes out of the change.

## Adding a New Package

1. Create directory under `packages/<name>/` with `package.json`, `tsconfig.json`, `src/index.ts`.
2. Set `"name": "@nodetool-ai/<name>"` and `"type": "module"` in package.json.
   A public package also needs `license`, `publishConfig`, and a `repository`
   that names `https://github.com/nodetool-ai/nodetool.git`. npm rejects a
   provenance publish without it, and every dependent is held back.
   `scripts/__tests__/publish-packages.test.mjs` checks this.
3. Add the workspace path to the root `package.json` `workspaces` array.
4. Run `npm install` from the repo root to link the workspace. `npm run build:packages` is `turbo run build --filter="./packages/*"`, which derives build order from each package's declared dependencies — there is no per-package step to add.
