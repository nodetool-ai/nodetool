---
layout: page
title: "Architecture & Lifecycle"
description: "Packages, the actor-based execution engine, run messages, providers, storage, and the Python worker bridge."
---

A workflow run is a set of actors, one per node, that pass values to each other through inboxes and stream status messages to the client while they work.

One run, as the client sees it over the WebSocket (`run_job`, then the messages defined in `packages/protocol/src/messages.ts`):

```text
Client                              Server
  |--- run_job ---------------------->|
  |<------------- job_update (queued) |   only when the run waits for a slot
  |<------------ job_update (running) |
  |<---- node_update (node A running) |
  |<--- node_progress (node A 1/10)   |
  |<-- node_update (node A completed) |
  |<---- node_update (node B running) |
  |<-------------- output_update (B)  |
  |<-- node_update (node B completed) |
  |<-------- job_update (completed)   |
```

A failing node arrives as `node_update` with `status: "error"`. A client that drops sends `reconnect_job` with the job id to resume the stream, and `cancel_job` stops the run. The full command and message schemas are in the [WebSocket API](websocket-api.md#typical-message-sequence).

## System Components

### Core Packages

| Package | Purpose |
|---------|---------|
| **@nodetool-ai/kernel** | Workflow execution engine -- graph validation, correlation analysis, node actors, inbox routing, edge counting |
| **@nodetool-ai/execution** | `ExecutionSession`, the one place that constructs `WorkflowRunner` |
| **@nodetool-ai/runtime** | `ProcessingContext`, model providers, workspace, Python bridge |
| **@nodetool-ai/protocol** | Shared message types and schemas (`job_update`, `node_update`, `edge_update`, `task_update`, and the rest) |
| **@nodetool-ai/node-sdk** | `BaseNode`, the `@prop` decorator, `NodeRegistry`, and the pack loader |
| **@nodetool-ai/agents** | CodeAct sessions, task planner and executors, agent tools and capabilities, the JavaScript sandbox |
| **@nodetool-ai/websocket** | HTTP, WebSocket, and MCP server |
| **@nodetool-ai/dsl** | TypeScript DSL for building workflows programmatically with type-safe factories |
| **@nodetool-ai/config** | Settings management and environment configuration |
| **@nodetool-ai/chat** | Chat message processing: tool-call orchestration, streaming responses, token counting |
| **@nodetool-ai/models** | Data models on Drizzle ORM: SQLite for local and desktop, PostgreSQL or Supabase for cloud |
| **@nodetool-ai/auth**, **@nodetool-ai/security** | Pluggable auth providers and HTTP middleware, secret storage and encryption |

### Infrastructure Packages

| Package | Purpose |
|---------|---------|
| **@nodetool-ai/deploy** | Docker image builds and self-hosted server provisioning over SSH |
| **@nodetool-ai/storage** | Asset storage backends (local filesystem, S3, Supabase, in-memory) |
| **@nodetool-ai/vectorstore** | Vector store providers (SQLite-vec, Pinecone, Supabase) for RAG workflows |
| **@nodetool-ai/cli** | The `nodetool` command-line interface: chat, agents, workflow execution, deployment, and package management |
| **@nodetool-ai/base-nodes** | Compatibility shell that re-exports the domain node packages and registers the built-in packs. Each domain (`core-nodes`, `text-nodes`, `llm-nodes`, and so on) is its own workspace package |

See [Packages](packages.md) for how node packages are structured and registered.

### Frontend

| Package | Purpose |
|---------|---------|
| **web** | React application -- workflow editor, asset explorer, model manager, global chat |
| **electron** | Desktop app that runs the backend and the web UI |
| **mobile** | React Native / Expo app |


## Execution Engine

### WorkflowRunner

`WorkflowRunner` validates the graph, spawns a `NodeActor` per node, dispatches initial data to the input nodes, counts edges, and propagates End-Of-Stream (EOS) signals. Independent nodes run in parallel when their inputs are ready. The step order is in [Execution Strategies](execution-strategies.md).

### NodeActor

Each node in a workflow runs as a `NodeActor` with one of four execution modes. Two special cases come first: a trigger node started by a trigger event emits the event payload and completes, and `nodetool.control.Loop` runs in a kernel-owned loop mode. See [Execution Strategies](execution-strategies.md).

| Mode | Behavior | When to Use |
|------|----------|-------------|
| **Buffered** | Collects all inputs before processing | Default for most nodes. Use when you need all data before you can produce output (e.g., image resize, text formatting). |
| **Streaming input** | Processes inputs as they arrive, one at a time | Use for nodes that handle items in a stream (e.g., filtering, transforming individual items). |
| **Streaming output** | Produces outputs incrementally as they become available | Use for LLMs and generators that emit tokens/chunks over time (e.g., Agent, ListGenerator). |
| **Controlled** | Manages its own execution lifecycle with cached input replay | Use for nodes driven by control edges, such as a node an Agent calls as a tool. The node re-runs once per `run` event with its cached data inputs. |

### Correlation-Aware Scheduling

There is no `sync_mode` setting. Every value carries a correlation lineage, and the
buffered actor path (`_runCorrelated` in `NodeActor`) fires a node once per
matched set of correlated inputs. Outputs declare how they relate to their
inputs with **`outputCorrelation`** (`forward`, `iteration`, `chunk`,
`aggregate`, `single`). Join nodes like `Zip` and `Cross` pair values from
independent iteration sources within their common parent scope.

See [correlation-design.md](https://github.com/nodetool-ai/nodetool/blob/main/docs/correlation-design.md) for the full model.

### ProcessingContext

The `ProcessingContext` provides the runtime environment for node execution:

- **Message queue** -- Collects `ProcessingMessage` events for streaming to clients
- **Cache interface** -- A `CacheAdapter` (`get`, `set`, `has`, `delete`) for intermediate results. The default is the in-memory `MemoryCache`.
- **Asset storage** -- `StorageAdapter` interface supporting local filesystem, S3, or Supabase
- **Workspace** -- `context.workspace` reads and writes the run's files without branching on local or cloud storage
- **Asset output modes** -- `native` (the default), `data_uri`, `temp_url`, `storage_url`, `workspace`, `raw`
- **User context** -- Authentication tokens, user data, workspace information


## Job Lifecycle (run, stream, reconnect, cancel)

`WorkflowRunner` validates the graph, spawns one `NodeActor` per node, and routes values between actors over inboxes. The editor runs workflows over the WebSocket with `run_job`. `POST /api/workflows/{id}/run` is the HTTP route for agents and the CLI. Actors run in-process and stream their results out.

{% mermaid %}
sequenceDiagram
    participant Client
    participant API as API Server
    participant Runner as WorkflowRunner
    participant Actor as NodeActor (per node)
    participant Msg as Messaging/WS

    Client->>API: run_job (WebSocket) or POST /api/workflows/{id}/run
    API->>Runner: Validate graph + spawn actors
    Runner->>Actor: Dispatch inputs, run per execution mode
    Actor->>Msg: Emit streaming events (node/edge updates)
    Msg-->>Client: token/output events
    Client-->>API: reconnect_job with the job id
    API-->>Msg: resume stream
    Client->>API: cancel_job over the WebSocket (or the jobs.cancel tRPC procedure)
    API->>Runner: cancel run
    Runner-->>Actor: teardown and cleanup
    Runner-->>Msg: end event
    Msg-->>Client: completion / cancelled status
{% endmermaid %}

### Message Types

The protocol layer (`packages/protocol/src/messages.ts`) defines the messages a run emits. The main ones:

| Message | Purpose |
|---------|---------|
| **`job_update`** | Overall job status: `queued` (with `queue_position`), `running`, `completed`, `failed`, `cancelled` |
| **`node_update`** | Per-node status: `running`, `completed`, `error`, `warning`, with the node's result or error |
| **`node_progress`** | Progress inside a running node |
| **`edge_update`** | Data flowing through a connection, with a message counter |
| **`output_update`** | A value produced by an output node |
| **`log_update`** | Log lines from a node |
| **`task_update`** | Agent task lifecycle: `task_planned`, `task_created`, `step_started`, `step_completed`, `step_failed`, `task_completed`, `task_failed`, and others |
| **`tool_call_update`** / **`tool_result_update`** | Agent tool calls and their results |

The file also defines `planning_update`, `chunk`, `notification`, `error`, and more. Each message type has a Zod schema.


## Agent System

A host (a chat turn, `nodetool agent run`, an MCP client) builds a **CodeAct session** over a gated toolbelt. The model acts by writing JavaScript that runs in the QuickJS [sandbox](javascript-sandbox.md). Decomposition happens only when the model asks for it.

### Components

- **CodeActExecutor** -- The action loop: one step or one turn of sandboxed JavaScript over the toolbelt
- **TaskPlanner** -- Breaks an objective into tasks with dependencies when the model calls `create_plan`
- **ParallelTaskExecutor** -- Runs a plan's independent tasks concurrently when the model calls `execute_plan`
- **TaskExecutor** -- Walks one task's step DAG in dependency order
- **StepExecutor** -- Runs individual steps, each through a CodeActExecutor
- **SubAgentTool** -- `run_subtask`, `start_subtask`, and `run_search` start a child loop under the parent's budget

Each task's result goes to `context.memory` under `task:<id>`. There is no synthesis stage: the session's next turn reads those results and writes the answer. See [Agent System](https://github.com/nodetool-ai/nodetool/blob/main/docs/AGENTS.md) for the full design.

### Tools

Tools are grouped into capability modules under `packages/agents/src/capabilities/`. Examples: `web`, `browser`, `files`, `assets`, `workflows`, `jobs`, `models`, `collections`, `documents`, `google`, `memory`, `shared`, `apps`, and `timelines`. The model calls them as imports from `@nodetool-ai/sandbox-nodetool/<namespace>`. External MCP servers add more through the same belt.


## Providers

Model providers share one interface (`BaseProvider` in `packages/runtime/src/providers/`). A provider handles authentication, model listing, and inference calls. Which modalities each provider offers (text, image, video, speech, transcription, embeddings, 3D) is in the capability matrix on the [Providers](providers.md) page.

| Kind | Providers |
|------|-----------|
| **Cloud text and multimodal** | OpenAI, Anthropic, Google Gemini, xAI, DeepSeek, Mistral, Groq, Cerebras, Cohere, Alibaba Cloud, GMI Cloud, Moonshot, MiniMax, Together |
| **Media and model hosts** | FAL, Replicate, Hugging Face, Kie.ai, AtlasCloud, ElevenLabs, Topaz, Reve, ImagineArt, Higgsfield |
| **Routers** | OpenRouter, Requesty, Opper, API Route, Cheaper Inference, Runcrate, Standard Compute, MartLLM, Morse, Atlara, bf16.ai, Kunavo, TrustedRouter, AIGROW, Sidehop, AI API (aiapi.network) |
| **Local and self-hosted** | Ollama, LM Studio, vLLM, llama.cpp, and Python-bridge providers such as MLX |
| **Agent and OAuth backends** | Claude Agent SDK, Codex |
| **Custom** | OpenAI-compatible endpoints you register |

Credentials resolve from the secret store first, then from environment variables.


## Storage Architecture

Storage has three backends. An in-memory adapter also exists for tests.

| Backend | Use case |
|---------|----------|
| **Local filesystem** | Desktop app, development. Single machine only |
| **S3-compatible** | Production (AWS, MinIO) |
| **Supabase Storage** | Supabase deployments |

`NODETOOL_STORAGE_BACKEND` selects the backend (`file`, `s3`, or `supabase`, default `file`). Assets and temp files use the same backend with separate buckets: `ASSET_BUCKET` for permanent assets and `TEMP_BUCKET` for intermediate results. See [Storage](storage.md) for configuration details.


## API server modules

The full server (`nodetool server serve`, or `npm run dev:server` from a
checkout) lives in the `@nodetool-ai/websocket` package. Its entry point is
`packages/websocket/src/server.ts`. The main modules:

| Module | What it does |
|---|---|
| `server.ts` | Fastify entry point. Registers CORS, rate limiting, auth, the WebSocket plugin, tRPC, and the route plugins, then starts the listener |
| `routes/` | Fastify route plugins, one per area: health, workflows, assets, nodes, storage, files, collections, applications, timelines, storyboards, OAuth, provider webhooks, `/v1` |
| `trpc/` | The tRPC router mounted at `/trpc`. JSON list, metadata, and delete operations live here |
| `websocket-client-session.ts` | WebSocket connections for workflow execution and chat |
| `http-api.ts` | Shared request handler and options (`handleApiRequest`, `getUserId`) that route plugins call |
| `models-api.ts` | Model management and provider registration |
| `settings-registry.ts` | Reads setting values from the database. The setting definitions live in `@nodetool-ai/config` |
| `storage-api.ts` | Binary `GET` and `HEAD` for stored assets |
| `mcp-server.ts` | Model Context Protocol server, mounted at `/mcp` |
| `openai-api.ts` | OpenAI-compatible `/v1/chat/completions` and `/v1/models` |

`npm run dev:server` runs `scripts/dev-server.mjs`, which starts the server from
TypeScript source under `tsx watch`. Run `npm run build:packages` first.

## Python Worker Bridge

Python nodes and Python-only local providers run in a separate worker process. By default the TS backend spawns the worker with `python -m nodetool.worker --stdio` and communicates over a local stdio protocol. When `NODETOOL_WORKER_URL` is set, it connects to a running worker over WebSocket instead:

- binary-safe MessagePack payloads
- 4-byte big-endian length framing on stdio, one frame per message on WebSocket
- in-band discovery, execution, status, progress, chunk, and error messages
- structured `load_errors` so import failures are visible without parsing logs

See [Python Bridge Protocol](python-bridge-protocol.md) for the full wire protocol and lifecycle.

## Notes

- The server listens on `http://127.0.0.1:7777` by default.
- The WebSocket uses MessagePack by default and can switch to JSON. See [Chat API](chat-api.md).

## Related

- [Native Runtime & Asset Service Architecture](native-runtime-architecture.md) -- Headless native binaries, two-layer document sessions, unified `AssetBackend`, and `nodetool-graph-runner`
- [Key Concepts](key-concepts.md) -- High-level overview of workflows, nodes, and models
- [API Reference](api-reference.md) -- REST and WebSocket API documentation
- [Python Bridge Protocol](python-bridge-protocol.md) -- TS ↔ Python worker transport and message schemas
- [Developer Guide](developer/) -- Building custom nodes and extensions
- [Deployment Guide](deployment.md) -- Running NodeTool in production
