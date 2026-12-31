---
layout: page
title: "Agent System"
permalink: /agents
description: "Architecture of the NodeTool agent system — planning, execution, tools, skills, and workflow integration."
---

**Navigation**: [Root AGENTS.md](../AGENTS.md) → **Agent System**

> Code in `@nodetool-ai/agents` follows the canonical standards in [DEVELOPMENT_STANDARDS.md](DEVELOPMENT_STANDARDS.md) — in particular, the rules for [TypeScript (§1)](DEVELOPMENT_STANDARDS.md#1-typescript), [Error handling (§18)](DEVELOPMENT_STANDARDS.md#18-error-handling), [Observability (§17)](DEVELOPMENT_STANDARDS.md#17-observability), and [Security/Sandboxing (§16)](DEVELOPMENT_STANDARDS.md#16-security). This document describes the architecture; the standards doc describes the rules.

The **agent system** (`@nodetool-ai/agents`) gives LLMs the ability to decompose complex objectives into steps, execute those steps with tools, and return structured results. It powers the Agent, Research Agent, and Control Agent nodes in the workflow editor, as well as the standalone Agent CLI.

---

## Architecture Overview

There is one loop. A host — a chat turn, `nodetool agent run`, an MCP client —
builds a **CodeAct session** over a gated toolbelt and hands the user's message
to it. The model acts by writing sandboxed JavaScript; decomposition is
something it can ask for, not a stage the host imposes.

```
user message ──▶ CodeAct session (one turn over the gated belt)
                   │
                   ├── execute_code ──▶ QuickJS sandbox ──▶ nodetool.* toolbelt
                   │
                   └── create_plan ──▶ TaskPlanner ──▶ a task DAG, shown, not run
                            │
                            └── execute_plan ──▶ ParallelTaskExecutor
                                                   └── TaskExecutor
                                                        └── CodeActExecutor (per step)

                     each task's result ──▶ context.memory  ("task:<id>")
                     the session's next turn reads it and writes the answer
```

### The classes behind that

| Class | What it does | Source |
|---|---|---|
| **CodeActExecutor** | The action loop: one step or one turn, sandboxed JavaScript over the belt | `packages/agents/src/codeact/codeact-executor.ts` |
| **TaskPlanner** | `planMultiTask` decomposes an objective into a task DAG; `create_plan` is its only caller | `packages/agents/src/task-planner.ts` |
| **ParallelTaskExecutor** | Runs a plan's independent tasks concurrently; `execute_plan` is its only caller | `packages/agents/src/parallel-task-executor.ts` |
| **TaskExecutor** | Walks one task's step DAG in dependency order | `packages/agents/src/task-executor.ts` |
| **SubAgentTool** | `run_subtask` / `start_subtask` / `run_search` — a child loop under the parent's budget and gate | `packages/agents/src/subagent.ts` |

`createChatCodeActSession` (`src/codeact/chat-codeact.ts`) is what a host
constructs. It owns the system prompt, the sandbox package allowlist, the
split between resident and direct tools, and the clock that stops an action's
wall clock while a permission prompt is open.

---

## Planning Phase

Planning happens when the model calls `create_plan`, and not before.
**TaskPlanner** decomposes the objective into **Tasks**, each an ordered DAG of
**Steps** with dependency edges.

```ts
interface Task {
  id: string;
  title: string;
  description?: string;
  steps: Step[];
}

interface Step {
  id: string;
  instructions: string;
  dependsOn: string[];          // IDs of prerequisite steps (forms a DAG)
  tools?: string[];             // restrict available tools for this step
  outputSchema?: string;        // JSON schema for step output validation
  completed: boolean;
}
```

The planner builds the plan incrementally: the model calls `add_task` once per
task and `finish_plan` to commit. Each task is validated as it arrives — unique
ids, dependencies that resolve, no cycle — and a rejected one comes back as the
tool result for the model to fix.

`create_plan` stops there. Running the plan is a separate call, `execute_plan`,
which takes the tasks inline — so the user sees what will run before it does,
and a caller that already knows the decomposition skips `create_plan`
altogether.

---

## Execution Phase

`execute_plan` hands the plan to **ParallelTaskExecutor**, which starts each
task the moment its last dependency settles rather than in barrier rounds
(`utils/dag-scheduler.ts`). Each task's **TaskExecutor** schedules its step DAG
the same way, and each step gets a **CodeActExecutor** running the code-action
loop:

1. Build messages — the CodeAct contract, the tool catalog, the step instructions
2. Stream the LLM response
3. Run the action's JavaScript in the QuickJS sandbox, where the toolbelt is imported from `@nodetool-ai/sandbox-nodetool/<namespace>`
4. Feed the observation (return value, logs, error) back as the tool result
5. Repeat until the program calls `finish(result)`, the run's budget stops it, or the step's action rounds run out (`maxStepIterations`, defaulting to `DEFAULT_MAX_STEP_ITERATIONS` in `packages/agents/src/constants.ts`)
6. Validate the result against the step's output schema — host-side, in `finish`

Each task's result lands in `context.memory` under `task:<id>` and comes back
in `execute_plan`'s answer. There is no synthesis stage: the session's next
turn writes the answer, reading `read_shared` for anything the return did not
carry.

A run's bounds — a USD cap, a wall clock, a limit on open provider
conversations, and a cumulative turn count — are one `RunBudget` the host
creates and every loop below it shares, so a sub-agent reserves against its
parent instead of opening a fresh allowance. Each admitted turn holds its own
reservation handle and commits that handle, so concurrent loops under one
budget cannot release each other's headroom. A step that a cap or deadline
stops fails naming that reason. See
[packages/agents/docs/planning-and-execution.md § One budget per run](../packages/agents/docs/planning-and-execution.md#one-budget-per-run-nodetool-airuntime--runbudget).

See [codeact-design.md](codeact-design.md) for the action protocol and
the sandbox limits that apply per action, and [javascript-sandbox.md](javascript-sandbox.md)
for the engine itself — capabilities, limits, imports, security model.
Results a later action or turn needs go through memory
(`nodetool.memory.*`); there is no cross-action variable bag.

---

## Memory

Every `ProcessingContext` carries an **`AgentMemory`** at `context.memory` — the single namespaced store for results shared between steps, tasks, sub-agents, and tools. There are no parallel result maps; all executors write and read through the same API.

```ts
import { memoryKeys } from "@nodetool-ai/runtime";

context.memory.set({
  key: memoryKeys.task("research"),
  kind: "task_result",
  value: { findings: ["alpha", "beta"] },
  source: "research",
  title: "Research findings"
});

context.memory.getValue(memoryKeys.task("research"));
```

| Namespace | Helper | Used For |
|---|---|---|
| `step:<id>` | `memoryKeys.step(id)` | Per-step results |
| `task:<id>` | `memoryKeys.task(id)` | Per-task results |
| `input:<key>` | `memoryKeys.input(key)` | Caller-supplied inputs and edge inputs |
| `shared:<key>` | `memoryKeys.shared(key)` | Cross-agent communication, tool-published facts |

**Access pattern — progressive disclosure via tool calls**: memory contents are NOT auto-injected into prompts. The agent uses three auto-attached tools:

| Tool | Purpose |
|---|---|
| `list_shared` | Discover available entries (metadata only — keys, titles, kinds, byte sizes) |
| `read_shared` | Fetch full values for specific keys |
| `share_result` | Publish a value under `shared:<key>` for other agents to discover |

The default execution system prompt explains these tools; the user message names only the **specific** upstream keys the planner declared as required for the step. Values are pulled on demand.

For the full API, tool schemas, propagation flow, examples, and troubleshooting, see [Agent Memory System](agent-memory.md).

### Transcript compaction

Memory is what survives between steps. Compaction is what the model still sees
of the conversation those steps happened in.

A stateless provider is sent the whole thread on every turn, so a long session
eventually exceeds the model's context window and each turn from then on fails
with an error the user can do nothing about. Before that happens, the chat turn
summarizes everything before its last few user turns and sends the summary in
their place. The summarizer prompt names what must survive verbatim: standing
goals and constraints, decisions taken, every artifact reference (`asset://`
uris, workflow and document ids, file paths), open questions, and what the last
tool results concluded.

The summary is persisted as a `role: "user"` message marked
`execution_event_type: "compaction"`. History assembly starts at the newest such
row, so the cut lands on a user-message boundary and a tool call is never
separated from its result. Only the provider's view shortens — every original
row stays in the database for the UI and for `nodetool.threads.*`, and the web
renders the record as a collapsed "Earlier conversation summarized" card the
user can open.

Two triggers: the prompt reaching 90% of the model's input window (or
`NODETOOL_CHAT_COMPACTION_TOKENS` when set), and the provider reporting that
the prompt did not fit, which compacts and retries the turn once. A provider that holds the
transcript itself skips the first — shortening what NodeTool sends does not
shorten what that provider already has. A summarizer call that fails leaves the
thread whole and lets the turn run, since the alternative to an imperfect
summary is no turn at all.

`NODETOOL_CHAT_COMPACTION_KEEP_TURNS` sets how many recent user turns stay
verbatim and `NODETOOL_COMPACTION_MODEL` picks a different model to write the
summary. Implementation:
`packages/websocket/src/session/chat-compaction.ts`. Compaction applies to a
chat thread, not to a step: a step transcript is bounded by the iteration cap
and the tool-result cut instead (`MAX_TOOL_RESULT_CHARS`, 25 000 characters).

---

## Tool System

A tool that is still a class extends a single base class:

```ts
abstract class Tool {
  abstract readonly name: string;
  abstract readonly description: string;
  abstract readonly inputSchema: Record<string, unknown>; // JSON Schema

  abstract process(
    context: ProcessingContext,
    params: Record<string, unknown>,
  ): Promise<unknown>;

  toProviderTool(): ProviderTool;  // convert to LLM tool-call format
}
```

### Built-In Capabilities

Most built-in work is no longer one class per tool. A **capability** is a spec
(wire name, description, JSON schema, category, user message) in
`src/capabilities/<module>.specs.ts` plus an implementation in `<module>.ts`.
`DECLARED_CAPABILITY_MODULES` (`src/capabilities/registry.ts`) is the module
list, and `capabilityModuleDrift` reports when the eager spec table and the
lazy implementation table disagree.

| Module | Capabilities |
|---|---|
| `workflows` | `list_workflows`, `get_workflow`, `create_workflow`, `update_workflow`, `add_workflow_link`, `remove_workflow_link`, `delete_workflow`, `list_workflow_versions`, `get_workflow_version`, `create_workflow_version`, `restore_workflow_version`, `delete_workflow_version`, `set_workflow_access`, `run_workflow`, `debug_workflow`, `resolve_workflow_escalation`, `validate_workflow`, `start_background_job`, `get_example_workflow`, `search_examples`, `export_workflow_digraph` |
| `nodes` | `list_nodes`, `search_nodes`, `get_node_info` |
| `presets` | `list_presets`, `get_preset`, `compile_presets` — the camera and effect preset catalogue and the compiler that turns up to three presets into model-specific wording. `generate_image`, `edit_image`, `generate_video` and `animate_image` take `preset_ids`, and `edit_storyboard` sets a shot's `camera.preset_ids`. See [Presets](presets.md) and the [Preset Catalog Reference](developer/presets.md) |
| `models` | `find_model`, `list_models`, `list_provider_models` |
| `files` | `read_file`, `write_file`, `list_directory`, `edit_file`, `glob`, `grep`, `todo_write` |
| `web` | `web_search`, `image_search`, `browser`, `take_screenshot`, `download_file`, `http_request` |
| `browser` | `browser_status`, `browser_view`, `browser_navigate`, `browser_restart`, `browser_click`, `browser_input_text`, `browser_move_mouse`, `browser_press_key`, `browser_select_option`, `browser_scroll`, `browser_console_exec`, `browser_console_view`, `browser_capture_media`, `browser_upload_asset` |
| `serpapi` | `list_serpapi_engines`, `get_serpapi_engine_schema`, `serpapi_search`, `get_serpapi_account`, `get_serpapi_locations` |
| `apify` | `search_apify_actors`, `get_apify_actor`, `get_apify_actor_schema`, `run_apify_actor`, `get_apify_run`, `abort_apify_run`, `get_apify_dataset_items`, `get_apify_key_value_record` |
| `collections` | `list_collections`, `query_collection`, `vector_text_search`, `vector_index`, `vector_hybrid_search`, `vector_recursive_split_and_index`, `vector_markdown_split_and_index`, `vector_batch_index`, `create_collection`, `delete_collection` |
| `documents` | `extract_pdf_text`, `extract_pdf_tables`, `convert_pdf_to_markdown`, `convert_markdown_to_pdf`, `convert_document` |
| `assets` | `list_assets`, `get_asset`, `save_asset`, `read_asset`, `asset_search`, `asset_list`, `list_images`, `view_image`, `update_asset` |
| `jobs` | `list_jobs`, `get_job`, `get_job_logs`, `cancel_job` |
| `costs` | `get_cost_summary` |
| `search` | `search`, `search_read` — one query over every asset and document the user owns, matched on names, prompts, descriptions, tags and extracted file text, and the passage at a match's locator. CodeAct reaches them as `nodetool.search.query` and `nodetool.search.read`. The `query` of `list_workflows`, `list_timelines`, `list_sketches` and `list_js_scripts` goes through the same index. See [Search services](../packages/search-services/README.md) |
| `workers` | `list_workers`, `get_worker_status`, `stop_worker` — see and pause rented GPU workers. Renting and destroying stay in the `nodetool worker` CLI, and every call follows the production rule of the tRPC router |
| `generations` | `list_generations`, `get_generation`, `await_generation`, `cancel_generation`, `reconcile_generation` — the record of every media generation (one row per provider call, opened before the call, closed with cost and asset ids). `generate_image`, `edit_image`, `generate_video`, `animate_image`, `generate_speech`, `generate_music` and the storyboard renders return the `generation_id` these take, and accept `background: true` to return it before the provider answers. Design: [media-generation-tracking-design.md](media-generation-tracking-design.md) |
| `apps` | `list_apps`, `get_app`, `create_app`, `edit_app`, `debug_app`, `delete_app` |
| `code` | `validate_code`, `run_code`, `test_code` |
| `flow` | `invoke_node`, `open_node_stream`, `take_node_stream`, `close_node_stream` |
| `js-scripts` | `list_js_scripts`, `get_js_script`, `save_js_script`, `validate_js_script`, `run_js_script`, `test_js_script`, `list_js_script_versions`, `get_js_script_version`, `create_js_script_version`, `restore_js_script_version`, `delete_js_script_version`, `delete_js_script` |
| `media` | `generate_image`, `edit_image`, `generate_video`, `animate_image`, `generate_speech`, `generate_music`, `transcribe_audio`, `embed_text`, `read_media_bytes`, `critique_image`, `compare_images`, `score_image_adherence`, `understand_video`, `media_edit`, `media_probe`, `yt_dlp` |
| `analysis` | `analyze_audio`, `analyze_audio_spectrum`, `detect_audio_events`, `analyze_video`, `detect_video_scenes` |
| `timelines` | `list_timelines`, `create_timeline`, `get_timeline`, `set_timeline_document`, `list_timeline_versions`, `get_timeline_version`, `create_timeline_version`, `restore_timeline_version`, `delete_timeline_version`, `edit_timeline`, `validate_timeline`, `preview_timeline_frame`, `compare_timeline_frames`, `render_timeline`, `delete_timeline` |
| `fonts` | `list_fonts` — the families a text clip can name, from `listFontFamilies` (`@nodetool-ai/timeline/fonts/list`), the listing the editor's font picker reads |
| `hf-downloads` | `download_hf_model`, `get_hf_download` — download a Hugging Face repository into the host cache on the Model Manager's `DownloadManager`. Each download asks with the repository and its size under the rule key `download_hf_model:<repo>`, refuses when less than 5 GB would stay free, and refuses on a shared server (production, the cloud profile, or enforced auth). Cache deletion stays in the app |
| `compositions` | `list_compositions`, `get_composition`, `save_composition`, `delete_composition` — group clips with parameters stored as JSON assets; `edit_timeline`'s `insert_composition` op instantiates one |
| `sketches` | `list_sketches`, `create_sketch`, `get_sketch`, `list_sketch_versions`, `get_sketch_version`, `create_sketch_version`, `restore_sketch_version`, `delete_sketch_version`, `edit_sketch`, `validate_sketch`, `render_sketch`, `delete_sketch` |
| `model3d` | `list_model3ds`, `create_model3d`, `get_model3d`, `edit_model3d`, `validate_model3d`, `render_model3d` |
| `storyboards` | `list_storyboards`, `create_storyboard`, `get_storyboard`, `render_storyboard_stills`, `render_storyboard_clips`, `revise_storyboard_clip`, `edit_storyboard_clip_range`, `render_storyboard_scene_clips`, `assemble_storyboard_timeline`, `edit_storyboard`, `extract_script_from_storyboard`, `delete_storyboard`, `get_storyboard_one_take`, `update_storyboard_one_take` |
| `scripts` | `list_scripts`, `create_script`, `get_script`, `voice_script_lines`, `assemble_script_timeline`, `edit_script`, `derive_storyboard_from_script`, `delete_script` |
| `entities` | `list_entities`, `get_entity`, `apply_entities`, `create_entity`, `update_entity`, `delete_entity` |
| `memory` | `memory_save`, `memory_get`, `memory_list`, `memory_search`, `memory_update`, `memory_delete` — durable notes scoped to the **user**, not the thread. A memory saved in one conversation is readable from every later one; `memory_search` is a keyword match over title and content — every word must appear. The turn's prompt block carries this thread's memories in full plus a count of the ones held elsewhere. |
| `threads` | `list_threads`, `get_thread`, `get_message` |
| `text-documents` | `create_document`, `read_document`, `edit_document`, `list_document_versions`, `create_document_version`, `restore_document_version`, `import_document`, `export_document`, `import_google_doc`, `export_google_doc` — Markdown documents in a project folder, the files the document editor opens. Each change keeps the content it replaces as a version, once per agent turn or workflow run, and `write_file` or `edit_file` on a document keeps the same version. Import reads .md, .txt, .html, .docx and .pdf files and Google Docs. Export writes PDF, HTML or a new Google Doc. See the [document editor PRD](document-editor/prd.md) |
| `trash` | `list_deleted_documents`, `restore_deleted_document` — the caller's deleted workflows, timelines and projects inside their restore period, through the functions the tRPC `deletedDocuments` router calls. Ending a restore period early stays in the app |
| `projects` | `list_projects`, `search_projects`, `create_project`, `update_project`, `move_to_project`, `delete_project` — `delete_project` runs the server's full delete, injected as `deleteProject` through `getAllMcpTools`, and refuses the Personal project and the run's own project |
| `shared` | `list_shared`, `read_shared`, `share_result` |
| `agents` | `run_subtask`, `run_search`, `start_subtask`, `wait_subtasks`, `create_plan`, `execute_plan` |
| `google` | `google_drive_*`, `gmail_*`, `google_docs_*`, `google_sheets_*`, `google_calendar_*` |
| `packs` | `list_sandbox_packages`, `get_sandbox_package_docs` |
| `settings` | `list_settings`, `get_setting`, `set_setting`, `list_secrets`, `request_secret` |
| `skills` | `list_skills`, `load_skill`, `create_skill`, `update_skill`, `delete_skill` |
| `ui` | the `ui_*` workflow-document tools, derived from `WORKFLOW_DOCUMENT_TOOL_NAMES` |

What is still a `Tool` class is what is not request/response: `FinishStepTool`
(`finish-step-tool.ts`), `ControlNodeTool` (`control-tool.ts`), and
`RunSubtaskTool` (`run-subtask-tool.ts`). `capabilityFromTool`
(`capabilities/adapters.ts`) wraps one as a capability, and
`toolFromCapability` goes the other way for a belt that still wants classes.

### The permission gate

Every actionable call runs one ladder, in `capabilities/invoke.ts`: a
read-class capability goes straight to its implementation, then the mode and
category decide (`decidePermission`), then the session allow-set, then the
approval round trip. A capability declares its `category` (`read`, `write`,
`execute`, `external`) in its spec; a `Tool` reaches the same ladder through
[`gateLegacyTools`](../packages/agents/src/capabilities/legacy-tools.ts), which
caches one invocation run per belt and context. It adapts only legacy
implementations with `capabilityFromTool`. Native compatibility wrappers retain
their specs and implementations. Chat, MCP, and headless evals use their owned
`CapabilityRun` directly, and provider declarations are generated from specs.


The gate is per run, not per tool. A host publishes one
`PermissionGateOptions` on the context under `PERMISSION_GATE_CONTEXT_KEY`, and
every loop it never constructed reads that object with `gateFromContext` rather
than building its own: an `AgentNode` reached through `run_node`, a JS script,
a sub-agent several levels down. Every host sets one: the workflow-run hosts
set `headlessGate` (`auto`, escalations denied) explicitly, so a context that
reaches `gateFromContext` with no gate is a bug, logged at error level and
answered by denying every call past read. Which host sets what is the table in
[packages/agents/docs/permission-gate.md § Where the permission gate is set](../packages/agents/docs/permission-gate.md#where-the-permission-gate-is-set).

### The MCP surface is CodeAct too

An external agent (Claude Code, ChatGPT, …) that connects to NodeTool's MCP
server gets the same shape a chat turn gets, for the same reason: **one action
tool**, not a flat catalog.

`registerAgentMcpTools` (`packages/websocket/src/mcp-agent-tools.ts`) builds a
`createChatCodeActSession` over the derived belt — `getBuiltinTools()` plus
`getAllMcpTools()` plus Google Workspace — and registers `execute_code`,
`view_image`, which is direct because pixels cannot ride a sandbox action's JSON
observation envelope, and the direct set: `DIRECT_TOOL_NAMES` minus every key of
`SDK_NATIVE_TOOL_REPLACEMENTS`, because an MCP client is the host agent that
table describes and its own `read_file` must not sit beside NodeTool's. What
survives is discovery, the server-side reach behind NodeTool's SSRF guard and
secrets, and `run_subtask`. A local session (stdio, or a loopback request from
the local user `1` to a non-production Local-mode server, see
`isLocalMcpSession` in `packages/websocket/src/lib/mcp-mount.ts`) also gets `inspect_packs` and `manage_packs`
(`packages/websocket/src/mcp-pack-tools.ts`). They run the `nodetool packs` CLI
in a child process, because MCP and server processes refuse pack installs. Everything else on that belt is
reachable inside an action by import, through the `nodetool.*` object
model, or found with `await nodetool.searchTools("query")`. MCP has no system
prompt, so the guest contract leads the `execute_code` description and is also
the server `instructions` string. The machine-readable form is
`nodetool://capabilities` (tools) plus `nodetool://sandbox` (guest surface).

Registering every bridged tool flat is what this replaced: it made a scoped MCP
session NodeTool's largest surface anywhere, tens of thousands of tokens of
schema before the caller did anything. It is one action tool plus the direct set
now, and it cannot drift from the chat surface because both call the same
session builder.

`mcp-server.ts` used to hand-build a second product surface beside that one —
native `run_workflow` / `get_asset` / `get_node_info` / collection tools, a flat
`ui_*` renderer bridge, and seven MCP App HTML views. All of it is gone; each
capability stays available inside an action. The `ui_*` tools are on the belt of
a scoped session: `runBridgedTool` routes one to a connected editor over the
websocket renderer registry, optionally targeted with `renderer_id` (list them
with `list_renderers`). A workflow-document tool falls back to its server-side
implementation when no editor is open; any other `ui_*` call reports that it
needs one.

### Workflow Harness Tools

`validate_workflow` and `debug_workflow` (in `capabilities/workflows.ts`) are the
agent-facing front ends to the same harnesses the CLI exposes as
`nodetool validate` and `nodetool debug` — use them to author and verify graphs
from inside an agent:

- **`validate_workflow`** — static check of an inline `graph` ({nodes, edges})
  being built, a `@nodetool-ai/sandbox-dsl` program as `code` (issues carry
  the line of the node at fault), or a saved `workflow_id`: unknown node types, missing required
  props, unselected models, unregistered providers, model ids the provider does
  not offer, dangling/mis-typed edges, leftover DSL wiring handles.
  Sub-second. Run it before the expensive
  `debug`. `create_workflow` and `POST /api/workflows/:id/run|debug` apply the
  provider/model half of this check themselves, so a hallucinated model id is
  refused at save and at run rather than surfacing mid-execution.
  `create_workflow` and `update_workflow` also refuse a node type the registry
  does not have. A workflow file edited in a project folder passes the same
  checks before it is stored
  ([Workflows are files in the folder](developer/project-folders.md#workflows-are-files-in-the-folder)).
- **`debug_workflow`** — run a workflow and return status, outputs, errors, job
  logs, and a graph overview in one call.
- **`debug_app`** — validate a mini app's bindings, simulate it, and return each
  widget's final state with a verdict. `run: false` is the free, instant wiring
  check an agent runs after every edit.
- **`create_app`** / **`edit_app`** — author the app itself. `create_app` makes
  the row; `edit_app` takes a list of `{tool, input}` steps naming the same
  `ui_app_*` tools the browser editor exposes, applies them to the saved
  document through the headless bridge (`app-build/bridge.ts`, which the
  `app-tools` eval and the build harness's Author stage already drive), and
  writes the result back once. `edit_app` with no steps returns every tool and
  its schema. Without these two the `ui_app_*` tools only existed inside a live
  Puck editor, so a chat agent could debug an app but never build one. There is
  still no `build_app` tool: the batch harness lives on at
  `POST /api/applications/build` and `nodetool app build`.
- **`run_workflow`** / **`start_background_job`** — execute synchronously, or
  start a detached run and get its job id back at once. Poll `get_job` until it
  settles: the settled job carries the run's `outputs`, and `get_job_logs`
  carries its log tail and any node error.
- **`create_workflow`**, **`search_nodes`**, **`list_nodes`**, **`get_node_info`**,
  **`get_example_workflow`**, **`export_workflow_digraph`** — build and inspect
  graphs against the live node registry.
- **`search_examples`** — rank the shipped example workflows for a query (BM25
  over name, tags, description, node types and comment text) and return each
  hit as a sandbox DSL program the agent can adapt. CodeAct reaches it as
  `nodetool.workflows.searchExamples(query, { limit })`.

The full harness index — CLI commands, the browser surface, single-node runs,
deploy, and tracing — is in the [root AGENTS.md](../AGENTS.md#agent-harnesses--tooling).

### JavaScript Sandbox

A CodeAct action (`execute_code`) and the `CodeNode` workflow node both run user JavaScript inside a **QuickJS WebAssembly** sandbox (`packages/agents/src/js-sandbox.ts`). QuickJS runs in its own WASM instance with a separate heap, providing a true memory/CPU boundary — unlike Node's `node:vm` which shares the V8 heap.

**Limits enforced:**

| Limit | Value |
|-------|-------|
| Execution timeout | 30 s |
| Guest heap | 64 MB |
| Guest stack | 512 KB |
| Max output size | 100 KB |
| Max loop iterations | 10 000 |
| Max `fetch` calls | 20 |
| Max response body | 1 MB |

The sandbox exposes a curated surface: vanilla JavaScript plus bridge globals (`fetch`, `workspace`, `getSecret`, `nodetool.secrets.*`, `sleep`, `crypto`, `console`, `media`, `image`/`audio`/`video`). Third-party libraries are not globals — each is a **sandbox package** the body imports (`import yaml from "@nodetool-ai/sandbox-yaml"`). NodeTool ships them in `packages/sandbox-packs/`. See [javascript-sandbox.md](javascript-sandbox.md) for the full global table and the pack list.

### Builtin Tools in Tool-Agent Nodes (`runAgentLoop`)

Tools that workflow tool-agent nodes expose via `runAgentLoop` (in
`@nodetool-ai/llm-nodes`) live in their own registry. Builtin
node tools are registered into it at module load via
`registerBuiltinAgentToolClasses` or, for lazily-built sets,
`registerBuiltinAgentToolFactory` (which is what
`packages/base-nodes/src/index.ts` uses to register the `browser_*` CDP tools),
and resolved with `resolveBuiltinAgentTool(name)`.

**Hydration contract:** a tool may be passed as a fully-formed `ToolLike` (has
`process` + `inputSchema`) or a bare name-stub (`{ name }`). `runAgentLoop`
hydrates stubs by name before use, so either form works — a real tool passes
through unchanged. **But a stub is inert until hydrated:** it has no `process`,
so if you build tools by name and execute them *outside* `runAgentLoop`, call
`resolveBuiltinAgentTool` / `hydrateBuiltinAgentTool` yourself first, or the
model gets a schemaless tool and every call is rejected as "Unknown tool".

```ts
// In a tool-agent node, getTools() may return hydrated tools…
return TOOL_NAMES.map((name) => resolveBuiltinAgentTool(name)).filter(Boolean);
// …or stubs (runAgentLoop will hydrate them):
return TOOL_NAMES.map((name) => ({ name }));
```

### Writing a Custom Tool

```ts
import { Tool } from "@nodetool-ai/agents";
import type { ProcessingContext } from "@nodetool-ai/runtime";

class WeatherTool extends Tool {
  readonly name = "get_weather";
  readonly description = "Get current weather for a city.";
  readonly inputSchema = {
    type: "object",
    properties: {
      city: { type: "string", description: "City name" },
    },
    required: ["city"],
  };

  async process(context: ProcessingContext, params: Record<string, unknown>) {
    const city = String(params.city);
    const res = await fetch(`https://api.example.com/weather?q=${encodeURIComponent(city)}`);
    return await res.json();
  }
}
```

**Rules for custom tools**:
- Always validate params before use (the schema provides type hints to the LLM, but doesn't enforce at runtime).
- Return serializable values (JSON-compatible objects).
- Handle errors within `process` — throw `Error` objects with descriptive messages.
- Use `context` for secret resolution, storage access, and provider calls.

---

## Skills

Skills are user-scoped database records with `name`, `description`, and
markdown `content` columns. A turn's system prompt carries the **catalog** —
one line per skill the user owns, name and description — and the body arrives
only when the model calls `load_skill` or the user types `/<name>`. Two tiers
share that catalog: the user's own rows, and the system skills below.

### System Skills

A **system skill** ships with the build instead of living in a row. It is a
`SKILL.md` — YAML frontmatter naming it, Markdown body — under a directory that
carries its name, in `packages/system-skills/` in a checkout and staged to
`_skills/` beside the bundled `server.mjs` in the desktop app and the Docker
image. `NODETOOL_SYSTEM_SKILLS_DIR` overrides both roots
([Environment Variables](environment-variables.md)).

```markdown
---
name: launch-commercial
description: Turn a product page URL into a finished launch commercial — ... Use when someone asks for an ad, a launch spot, a promo or a commercial from a product page or website.
---

# Product Page → Launch Commercial Agent

You are a single agent. Your job: …
```

The `description` is what the model chooses from in the catalog, so it says
*when* the skill applies, not what it contains.

`list_skills` and `load_skill` serve both tiers, so a system skill reaches the
model exactly the way a user skill does. The difference is that it is read-only:
`create_skill`, `update_skill`, and `delete_skill` refuse a shipped name, naming
the verb they refused — `"<name>" is a system skill that ships with NodeTool and
cannot be overwritten. Pick another name; load_skill still reads it.`, and
likewise `edited`, `renamed over`, and `deleted`. A user row that already held
the name predates the reservation and wins — reserving names only stops new ones.

Nothing imports these files, so `packages/system-skills` is not a workspace and
npm links nothing. A file whose frontmatter is missing or malformed, or whose
`name` disagrees with its directory, is skipped rather than failing the catalog.

#### Model-line prompting guides

Seven system skills carry the prompting rules for a generation model line —
`nano-banana-pro-prompting`, `gpt-image-2-prompting`, `flux-2-klein-prompting`,
`seedance-2-prompting`, `veo-3-prompting`, `minimax-h3-prompting`,
`wan-2-6-prompting`. Each line wants a differently shaped prompt, and the same
prompt written for all of them gets the blandest reading every one has.

They reach the model two ways, and neither is auto-selection. The description
names the model ids every provider serves the line under, so an agent that
already picked its model can call `load_skill` off the catalog. And
`find_model` attaches `prompting_skill` to a matching route (lifted to the top
level alongside `ref`), which puts the guide's name in front of the model at
the step before the prompt is written rather than after the render comes back
wrong. The table is `MODEL_PROMPTING_SKILLS` in
`packages/agents/src/model-prompting-skills.ts`; matching is on the model id
alone, so a new provider serving a covered line needs no change.
`packages/agents/tests/model-prompting-skills.test.ts` pins each pattern
against the ids the shipped provider manifests name, both directions — the line
it must claim and the neighbouring version it must not.

### Skill Resolution

A turn's system prompt carries the **catalog** — one line per skill, name and
description — and the model calls `load_skill` for the body it wants. Typing
`/<name>` skips that round trip: naming a skill is asking for it, so its body
arrives in the same block.

Nothing selects a skill on the model's behalf. Word overlap between an
objective and a description used to do it, and it picked the wrong document
often enough that the catalog replaced it. `find_model`'s `prompting_skill` is
not an exception: it names a skill in a tool result and the model still decides
whether to load it. The `skillDirs` option, the
`NODETOOL_AGENT_SKILL_DIRS`, `NODETOOL_AGENT_SKILLS` and
`NODETOOL_AGENT_AUTO_SKILLS` environment variables, and filesystem `SKILL.md`
discovery are all gone.

---

## Workflow Nodes

The agent system surfaces in the workflow editor through several node types defined in `packages/llm-nodes/src/nodes/agents.ts`:

| Node | Purpose |
|---|---|
| **AgentNode** | General-purpose agent with streaming output, tool access, and control edges |
| **SummarizerNode** | Summarize text with streaming output |
| **ExtractorNode** | Extract structured data from text |
| **ClassifierNode** | Classify text into categories |
| **DecisionNode** | Answer a yes/no question about its inputs, including images and video frames, and route `value` to `if_true` or `if_false`. It is the approval step for brand reviews ([Pattern 9](cookbook/patterns.md#pattern-9-brand-review)). Its `decision` output can drive a `Loop` ([Workflow Loops](workflow-loops.md)) |
| **CreateThreadNode** | Manage multi-turn conversation threads |

### Control Edges

When an agent node has outgoing control edges, **ControlNodeTool** instances are automatically added to its tool list. The agent can call these tools to trigger downstream nodes with specific parameter values:

```
AgentNode ──control edge──> ImageGeneratorNode
   │
   └─ LLM calls "image_generator" tool with { prompt: "sunset over mountains" }
      → ImageGeneratorNode receives prompt override and executes
```

---

## Running an agent from code

Build a session, hand it the message, read the stream.
`createChatCodeActSession` turns a toolbelt into the `execute_code` action plus
whichever tools you want the provider to see directly; the belt itself is
whatever the host assembles — `getBuiltinTools()` plus the host's own
additions, which is what `buildCliAgentBelt` does for the CLI.

```ts
import { createChatCodeActSession } from "@nodetool-ai/agents";

const session = createChatCodeActSession({
  tools: belt,                       // ToolSignatureSource[]
  executeTool: (call) => router(call), // the gated tool router
  signal: abortController.signal
});

// session.systemPrompt goes in the system message; session.tools are what the
// provider is offered. Run them through the host's own generateLoop.
```

`packages/cli-chat/src/commands/agent.ts` is the smallest complete example: it
assembles the belt, wraps it with `createCliCodeActTurn`, and runs
`processChat`. The stream it forwards is the shared `ProcessingMessage`
union — `chunk`, `planning_update`, `task_update`, `tool_call_update`,
`tool_result_update`, `step_result`, `log_update`.

To validate a structured deliverable, put the schema on the step that produces
it: `execute_plan`'s steps carry `output_schema`, and `finish()` validates
host-side. There is no run-level output schema, because there is no run-level
synthesis stage to validate.

---

## Configuration Reference

A session's options, not an agent's — these are the fields of
`ChatCodeActSessionOptions` (`src/codeact/chat-codeact.ts`) and the run bounds
that reach it through the context.

| Option | Default | Description |
|---|---|---|
| `tools` | required | The belt as tool signatures — server and client tools alike |
| `executeTool` | required | The gated tool router the sandbox's calls go through |
| `signal` | — | Cancels the turn and every loop under it |
| `actionTimeoutMs` | `DEFAULT_CODEACT_ACTION_TIMEOUT_MS` | Wall clock for one code action |
| `maxToolCallsPerAction` | `50` | Tool calls one action may consume |
| `residentToolNames` | `CODEACT_RESIDENT_TOOL_NAMES` | Tools documented in full in the prompt |
| `directToolNames` | — | Belt tools also offered as provider tools, documented as direct calls |
| `clock` | — | `SandboxClock` that stops the action budget while a permission prompt is open |
| `sandboxPackages` | none | Package specifiers this session consents to import |

A plan's own per-step bound is not a session option: `execute_plan` passes
`maxStepIterations` to the executors, which fall back to
`DEFAULT_MAX_STEP_ITERATIONS` (`packages/agents/src/constants.ts`) when a
caller names none.

Provider, model and permission mode belong to the host's turn, not to the
session. The run's bounds are one `RunBudget` on the context
(`RUN_BUDGET_CONTEXT_KEY`) — USD cap, wall clock, concurrency, turn count —
and the permission gate is likewise on the context
(`PERMISSION_GATE_CONTEXT_KEY`), so a loop the host never constructed reads
both instead of inventing its own.

---

## Claude Agent provider

`ClaudeAgentProvider` (`packages/runtime/src/providers/claude-agent-provider.ts`)
reaches Claude through the user's installed Claude Code CLI instead of an API
key. It sends no `ANTHROPIC_API_KEY`. The CLI authenticates with the machine's
logged-in Claude subscription (credentials under `~/.claude`), so it bills
against the subscription rather than per-token API spend. No npm package is
involved: the provider runs the `claude` executable itself.

### Transport

`packages/runtime/src/providers/claude-cli.ts` starts one process per turn:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages --tools <built-ins> --setting-sources= \
  --strict-mcp-config --permission-mode bypassPermissions ...
```

Both sides exchange JSON lines. The provider first sends an `initialize`
control request with the system prompt (which replaces the Claude Code preset),
the structured-output schema, the skills to enable, and the names of the MCP
servers it serves itself. Then it sends the user turn and translates the
stream (`system/init`, `stream_event` deltas, `assistant`, `user` tool results,
`result`) into `ProviderStreamItem`s. Stdin closes after the first `result`,
which ends the process.

NodeTool's tools reach the CLI's agent loop as a host-served MCP server named
`nodetool_tools`. The CLI sends `mcp_message` control requests (`initialize`,
`tools/list`, `tools/call`) over the same pipes, and the provider answers them
from its tool handlers. Nothing listens on a port, and each tool's JSON Schema
goes to the CLI unchanged.

- `generateMessages` is the tool-free primitive: one turn, every built-in
  disabled (`--tools ""` plus `--disallowedTools`), structured output through
  `--json-schema`.
- `generateLoop` lets the CLI run its own loop over the offered tools. NodeTool
  file and search tools that a built-in covers (`read_file` → `Read`, and the
  others in `SDK_NATIVE_TOOL_REPLACEMENTS`) are replaced when a workspace is
  given. User skills are written to a throwaway local plugin loaded with
  `--plugin-dir-no-mcp`. `providedToolsOnly` keeps the loop to the supplied
  tools. `webSearchOnly`, set by `runNativeWebSearch`, keeps only `WebSearch`
  and runs the turn in an empty temporary directory removed afterwards.
- A `threadId` resumes the CLI session (`--resume`) and sends only the new user
  turn. The session token is surfaced as a `ProviderSessionUpdate`.

Provider id: `claude_agent_sdk` (`PROVIDER_IDS.CLAUDE_AGENT_SDK`). It registers
with no credential kwargs (it is always "configured"; a missing CLI surfaces at
call time) and is pruned from the cloud profile. Token usage is attributed to
the concrete model the CLI resolves an alias to.

### Finding the CLI

The `CLAUDE_CLI_PATH` setting (Settings → Models & Providers → Advanced, or the environment)
pins the executable. It must exist. When it is unset, the provider takes the
binary of the Claude Code session that started the process
(`CLAUDE_CODE_EXECPATH`, used only when the file is named `claude`), then the
first `claude` on `PATH`, then the install locations: `~/.local/bin/claude`
(native installer), `~/.claude/local/claude`, `/opt/homebrew/bin/claude`,
`/usr/local/bin/claude`, `/usr/bin/claude`, and the npm, Bun and Volta bin
directories. On Windows it looks for `claude.exe` on `PATH` and in
`%USERPROFILE%\.local\bin`. An npm `.cmd` shim is skipped because it needs a
shell to start. A desktop app started outside a shell often has a `PATH`
without these directories, which is why the locations are probed.

### Signing in

`nodetool auth claude login` runs the same OAuth flow the `claude` CLI does
(public client, PKCE, JSON token endpoint) and writes the tokens to
`$CLAUDE_CONFIG_DIR/.credentials.json` — the file the CLI reads — so a NodeTool
login and a `claude login` are interchangeable. On a headless or remote host,
`--manual` skips the loopback listener and takes the `code#state` shown in the
browser instead. The same flow is served at
`/api/oauth/claude/{start,complete,tokens,disconnect}` and rendered as a sign-in
card on the Models & Providers settings page. Implementation and protocol notes:
[packages/runtime/src/providers/oauth/README.md](../packages/runtime/src/providers/oauth/README.md).

`CLAUDE_CODE_OAUTH_TOKEN` remains the alternative on hosts with no interactive
login. It is explicitly allowlisted through the nested-session env stripping
below, together with `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`,
`CLAUDE_CODE_USE_FOUNDRY` and the matching `CLAUDE_CODE_SKIP_*_AUTH`, so a
nested CLI signs in the way its parent session does.

The command line (`nodetool chat`, `nodetool agent run`) defaults to this
provider when Claude Code started it (`CLAUDECODE=1`) and no `--provider` is
given. See `sessionDefaultProvider` in `packages/cli-providers`.

### Nested sessions

When NodeTool itself runs **under** Claude Code (e.g. Claude Code on the web),
the inherited `CLAUDECODE` / `CLAUDE_CODE_*` / `CLAUDE_SESSION_*` /
`CLAUDE_ENABLE_*` / `CLAUDE_AFTER_*` / `CLAUDE_AUTO_*` env vars are stripped from
the spawned child so the nested CLI starts clean. `ANTHROPIC_BASE_URL` and
`HTTP_PROXY` / `HTTPS_PROXY` are preserved for API routing. `NODE_OPTIONS` is
dropped so an inherited value cannot break an npm-installed CLI.

The CLI refuses `bypassPermissions` as `root` outside a sandbox. Run the server
as a non-root user, or set `IS_SANDBOX=1` inside an actual sandboxed container.
`IS_SANDBOX` is preserved by `buildChildEnv()`. Do not set it on a multi-tenant
host.

### Tests

`tests/providers/claude-agent-provider.test.ts` covers the stream translation
with a scripted runner. `tests/providers/claude-cli.test.ts` drives the real
transport against `tests/fixtures/fake-claude-cli.mjs`, which speaks the control
protocol. `tests/providers/claude-agent-provider.e2e.test.ts` runs every
provider feature against the real, signed-in CLI and is skipped unless
`NODETOOL_CLAUDE_CLI_E2E=1`:

```bash
cd packages/runtime
NODETOOL_CLAUDE_CLI_E2E=1 npx vitest run tests/providers/claude-agent-provider.e2e.test.ts
```

---

## Related Pages

- [Agent Memory System](agent-memory.md) — Unified memory across all agent types: API, propagation, examples
- [Chat & Agents](global-chat-agents.md) — Using agents in the chat interface
- [Agent CLI](agent-cli.md) — Running agents from the command line
- [Custom Nodes Guide](developer/custom-nodes-guide.md) — Building custom workflow nodes
