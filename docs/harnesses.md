# Agent harness reference

The full reference for every headless harness, CLI command, and agent tool
surface: what it checks, what it does not simulate, and why it is shaped the
way it is. The index — which harness answers which need — is
[AGENTS.md § Agent Harnesses & Tooling](https://github.com/nodetool-ai/nodetool/blob/main/AGENTS.md#agent-harnesses--tooling).
Flag-level reference and the required independent command features:
[cli.md](cli.md#install-command-features).

## Packed CLI smoke

After `npm run build:packages`, pack the release artifacts and check the default
CLI separately from explicitly installed capabilities:

```bash
node scripts/publish-packages.mjs --pack-only --tarballs-dir .packed-artifacts
node scripts/smoke-packed-cli.mjs --core-only --tarballs-dir .packed-artifacts
node scripts/smoke-packed-cli.mjs --tarballs-dir .packed-artifacts
```

The smoke requires an existing tarball directory and does not rewrite those
artifacts. Both profiles install the actual CLI into isolated project and global
consumers. Core mode checks dependency and declaration imports, budgets, help,
version, local JSON execution and the lean server. It does not install optional
command features or media codecs.

The composed profile explicitly installs each independent command pack through
`packs add` and checks its help. It then exercises authored workflows, MCP,
missing-node diagnostics and media capabilities with their selected node packs.
No aggregate command package supplies these capabilities.

For independent CLI and server size reports, use the
[packed-consumer commands](https://github.com/nodetool-ai/nodetool/blob/main/packages/AGENTS.md#package-dependency-order).

## Release catalog pins

After building packages and running `node scripts/prepare-publish.mjs`, run
`node scripts/publish-packages.mjs --pack-only --tarballs-dir <empty-directory>`
on Linux x64. It packs the catalog registrar packages and their companion
libraries, measures each pack in a fresh production install, writes integrity
and size pins, rebuilds the catalog artifact, and packs the remaining packages.
It preserves every previously packed tarball and performs no publication.
The catalog also records original companion hashes, exact npm runtime alias
identities and shared-library pins. Staging verifies these before promotion.

The install size includes the pack’s production dependency tree. Measurement
uses local core directory overrides before final core artifacts exist. npm
packs those directories according to their `files` fields, with scripts
disabled. Each install has a fresh project and home, with a shared download
cache inside the release artifact directory.

Run the deterministic pin, measurement and packing-order regressions with:

```bash
node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/pin-catalog.test.mjs scripts/__tests__/publish-packages.test.mjs scripts/__tests__/install-pins.test.mjs scripts/__tests__/staging-release.test.mjs scripts/__tests__/publish-tarballs.test.mjs
```

The
`packed-install` job in `packed-core-cli.yml` verifies actual Linux measurement
and packing without publishing, then smoke-tests the packed CLI from those
tarballs.

## CLI

Two entry points: `nodetool` (management commands) and `nodetool-chat` (interactive chat).

```bash
# From source (no build needed — uses tsx):
npm run dev:nodetool -- <command>       # nodetool commands
npm run dev:chat -- [flags]             # interactive chat

# From built dist (requires npm run build:packages):
npm run nodetool -- <command>
npm run chat -- [flags]
```

### nodetool chat

Every chat session runs the unified agent loop. There is no mode to select:
`-a, --agent` and `--no-agent` are accepted for backwards compatibility and do
nothing (`packages/cli-chat/src/chat-entry.ts` marks both `[deprecated] No-op`).

```bash
# Interactive chat
npm run dev:chat -- --provider openai --model gpt-5.4-mini
npm run dev:chat -- --provider anthropic --model claude-sonnet-5

# Piped input (non-interactive)
echo "research 5 AI topics" | npm run dev:chat -- --provider openai --model gpt-5.4-mini

# Connect to running WebSocket server
npm run dev:chat -- --url ws://localhost:7777/ws
```

Chat flags:
```
-p, --provider <name>    anthropic, openai, gemini, xai, groq, mistral, deepseek,
                         moonshot, minimax, zai, cerebras, meta, alibaba, together,
                         openrouter, requesty, opper, cheaperinference, api_route,
                         runcrate, standardcompute, uberllm, morse, atlara, bf16, kunavo, trustedrouter, aigrow, sidehop,
                         huggingface, replicate, kie, aki, ollama, lmstudio,
                         claude_agent_sdk, codex, gmi, mlx, node_llama_cpp
                         (any registry provider id also works, e.g. vllm, llama_cpp)
-m, --model <id>         Model ID (e.g. claude-sonnet-5, gpt-5.4-mini)
-w, --workspace <path>   Workspace directory for file tools
--tools <list>           Comma-separated tool names
-u, --url <ws-url>       Connect to WebSocket server instead of local provider
--no-read-only-search    Disable the read-only run_search fan-out primitive
                         (on by default)
--cost-cap <usd>         Ceiling on provider spend for one turn, shared by
                         every loop it starts; 0 lifts it. Default:
                         NODETOOL_AGENT_TURN_COST_CAP_USD
--timeout <s>            Wall-clock bound on one turn, in seconds; 0 leaves it
                         no time at all. Default:
                         NODETOOL_AGENT_TURN_DEADLINE_MS
-a, --agent [mode]       [deprecated] No-op
--no-agent               [deprecated] No-op
```

`--cost-cap` and `--timeout` override two of the five `NODETOOL_AGENT_*`
settings a chat turn on the server reads; the other three (concurrency, total
turns, unpriced-token ceiling) come from the settings alone. The budget is one
object per turn, shared by every loop the turn starts — a sub-agent, an
`execute_plan` DAG, an `AgentNode` reached through `run_node` — so a ceiling
bounds the run rather than each loop. A turn a ceiling refuses says which one:
`Stopped: turn budget of $5 reached`. `nodetool agent run` takes the same two
flags, bounding the whole command instead of one turn, and exits non-zero on a
budget stop.

Interactive chat fills the terminal and restores the previous screen on exit.
Page Up/Page Down scrolls history, Ctrl+G follows the latest output, and Ctrl+O
shows tool details. Alt+Enter or Ctrl+J inserts a newline. Escape cancels a
turn without releasing the next prompt until cleanup finishes.

Interactive commands and session storage are documented in
[the chat CLI reference](cli.md#nodetool-chat). Use `--resume [id]` to reopen a
saved conversation, `/sessions` to choose one, and `/export <path.md>` to export
the transcript. Local and remote approval requests appear in the terminal.
The `chat-terminal` registry selfcheck drives the Ink UI with terminal streams
and tests keyboard input, viewport bounds, sessions, approval cancellation, and
WebSocket event handling without a model key.

### nodetool serve

```bash
npm run dev:nodetool -- serve                     # Start on localhost:7777
npm run dev:nodetool -- serve --host 0.0.0.0      # Bind all interfaces
npm run dev:nodetool -- serve --port 8080          # Custom port
```

The `api-routes` selfcheck runs the whole websocket suite and needs
`--expensive`. The `api-access-control` selfcheck runs only the router files
that check who may call a procedure: document sharing, agent access, cloud
drafts, bug reports, MCP config, project folder migration and app instances.
`test:affected` already runs these files for an API diff, so the gate lists the
check as a suite and runs it with `--include-suites`.

### MCP bundle (.mcpb) for Claude Desktop

```bash
npm run build:mcpb        # → dist/nodetool.mcpb (runs an end-to-end smoke test)
```

Builds a one-file MCP bundle that Claude Desktop (and other MCPB-aware
agents) installs by drag-and-drop. The bundle is a stdio↔streamable-HTTP
bridge (`scripts/mcpb/bridge.mjs`, packed by `scripts/build-mcpb.mjs`) that
talks to a running NodeTool server's `/mcp` endpoint — no native modules, so
one artifact covers macOS/Windows/Linux. When the server isn't running the
bridge starts anyway in offline mode: it serves a `nodetool_status` tool with
startup instructions, retries in the background, and hot-attaches (with
`list_changed` notifications) when the server appears — including after a
mid-session app restart. User config in the bundle: server URL (default
`http://127.0.0.1:7777/mcp`) and an optional bearer token. For CLI agents
(Claude Code, Codex) use `nodetool mcp install` instead. To reach a *deployed*
server rather than a local one, the client points at `/mcp` with a token minted
in **Settings → MCP → Connect an agent remotely** — see
[docs/mcp-production.md](mcp-production.md).

Every release builds and attaches `nodetool-<version>.mcpb` to the GitHub
Release (`release.yaml`, built once on Linux since the bundle is
cross-platform).

The desktop app ships the same bundle: the electron build runs `prepare-mcpb`
and bundles `nodetool.mcpb` as an extra resource (`electron-builder.json`).
**Settings → MCP → Claude Desktop → Install Extension** hands it to the OS
(`window.api.mcp.installBundle` → `MCP_INSTALL_BUNDLE` IPC →
`electron/src/mcpBundle.ts`), which opens Claude Desktop's install dialog
(falling back to reveal-in-folder when no handler is registered). The button is
desktop-only — it's hidden in the browser/remote UI.

### nodetool run (DSL Workflows)

```bash
npm run dev:nodetool -- run workflow.ts            # Run a TypeScript DSL file
npm run dev:nodetool -- run workflow.ts --json     # Output results as JSON
```

### Supervised runs (`--supervise`)

`--supervise` puts an agent on the failure path: a node invocation that throws
after its own error handling raises an escalation, and the agent answers with
one verdict — retry, repair the output, skip the item, or fail. Without the
flag no escalation is ever constructed and the run is unchanged.

Available on `nodetool run`, `nodetool feature cli-workflow workflows run`, and
`nodetool debug` (server surface). The flags configure `ExecutionSessionOptions.supervisor` —
the one integration point every surface shares; no CLI code touches
`WorkflowRunner`.

```bash
npm run dev:nodetool -- feature cli-workflow workflows run <id> --supervise
npm run dev:nodetool -- run workflow.ts --supervise --max-decisions 5
npm run dev:nodetool -- debug <id> --supervise --supervisor-cost-cap 0.25
npm run dev:nodetool -- feature cli-workflow workflows run <id> --supervise \
  --supervisor-model openrouter/openai/gpt-5.4-mini --max-retries 1
```

```
--supervise                       Supervise this run (off unless passed)
--max-decisions <n>               Decisions allowed in the run (default 10)
--max-retries <n>                 Retries per node invocation (default 2)
--supervisor-cost-cap <usd>       Ceiling on supervisor spend (default 0.50)
--supervisor-model <provider/model>  Default anthropic/claude-sonnet-4-6,
                                  or NODETOOL_SUPERVISOR_MODEL
```

Each decision prints a `⛨` line as it happens and the run ends with a
supervised summary (`⛨ supervised: 2 skipped, 1 retried, 3 decisions,
+$0.0200`). With `--json` the decisions appear as `interventions` (run
commands; `nodetool run` wraps them as `{results, interventions}`) or
`server.summary.interventions` plus a `server.supervised` rollup (`debug`).
It is the `Intervention` record from `@nodetool-ai/protocol`, which the editor
surface consumes unchanged. Supervisor spend goes into the prediction
ledger `nodetool costs` reads, one row per billable decision, attributed to the
run and tagged `supervisor` in `node_type`.

Every supervisor failure (timeout, unparseable verdict, exhausted budget,
cancelled run) resolves as `fail`. Details:
[docs/workflow-supervisor-design.md](workflow-supervisor-design.md).

### nodetool debug (Workflow Debug Harness)

Runs a workflow end-to-end on the **server** (headless kernel `WorkflowRunner`)
and optionally in a **real browser** (Playwright driving the `e2e_runner`
harness), then writes a self-contained debug bundle and prints an agent-friendly
verdict. Built for iterative troubleshooting: run → read the report → edit → re-run.

The cheap server run (workflow JSON + all messages/logs/outputs/errors) is on by
default. The **expensive** parts are opt-in flags: `--browser` (Playwright +
Chromium), `--trace` (OpenTelemetry SDK + span overhead), `--stages` (a
screenshot per run stage).

```bash
# Server surface only (default) — accepts a workflow id, JSON file, or DSL .ts file
npm run dev:nodetool -- debug <workflow_id>
npm run dev:nodetool -- debug workflow.json --params '{"prompt":"hi"}'

# Opt into the expensive parts:
npm run dev:nodetool -- debug <id> --trace                 # OTel trace (timing/tokens/cost)
npm run dev:nodetool -- debug <id> --browser               # real-browser surface (Playwright)
npm run dev:nodetool -- debug <id> --stages                # per-stage screenshots (implies --browser)

# Print the full machine-readable report to stdout for an agent to parse
npm run dev:nodetool -- debug <workflow_id> --json

npm run dev:nodetool -- debug <id> --no-server --browser   # browser only
npm run dev:nodetool -- debug <id> --out ./mydebug         # custom bundle dir
npm run dev:nodetool -- debug <id> --timeout 60000         # per-surface timeout (ms)
npm run dev:nodetool -- debug workflow.json --watch        # re-run on file change, print a verdict diff
npm run dev:nodetool -- debug <id> --supervise             # supervise the server surface (see above)
```

The `--watch` flag (file targets only) re-runs after every save and prints just
what changed since the last run — verdict ok/fail transitions, newly-appeared
and resolved issues, and token/cost movement — so the edit→verify loop is a live
diff instead of a fresh full report each time.

The bundle (`nodetool-debug/<id>-<ts>/` by default) contains:

```
report.json        # the full DebugReport (workflow JSON, both surfaces, verdict)
report.md          # human-readable summary
workflow.json      # the resolved graph (runner shape)
server/messages.jsonl   # every processing message (logs, node IO, outputs, errors)
server/trace.jsonl      # OpenTelemetry spans (timing, tokens, cost) — only with --trace
browser/record.json     # the browser RunRecord (events, logs, node IO, artifacts) — only with --browser
browser/screenshot.png  # canvas screenshot of the finished graph
browser/stages/         # canvas screenshots at each stage — only with --stages
browser/console-errors.log
```

Agents can also debug a workflow on a running server via the **`debug_workflow`**
tool. It posts to `POST /api/workflows/:id/debug`, which runs the workflow and
returns the same execution summary and verdict the CLI harness computes —
per-node status and errors, logs, LLM calls, outputs — plus the job record and
the graph overview. The summary reducer and triage live in
`@nodetool-ai/execution/debug`, so CLI and agent surfaces cannot drift.

With `interactive: true`, `run_workflow` and `debug_workflow` put the calling
agent on the failure path the way `--supervise` puts an LLM supervisor there:
a failing node invocation parks the run and the tool returns the escalation
(`status: "escalated"` with the supervisor's `Escalation` record — redacted
inputs, error detail, `allowedActions`). The agent answers via
**`resolve_workflow_escalation`** — retry, substitute, skip, end_stream, or
fail, kernel-enforced against the allowed set — and gets back either the next
escalation or the run's final report. HTTP surface:
`POST /api/workflows/:id/run|debug {interactive: true}` plus
`GET/POST /api/debug/sessions/:id[/verdict|/cancel]`
(`packages/execution/src/service/debug-sessions.ts`). Escalations the agent leaves
unanswered fail closed on the decision timeout (default 10 min). The browser surface is exposed in `web/` as
`npm run test:debug-harness` (env: `NODETOOL_DEBUG_GRAPH`, `NODETOOL_DEBUG_OUT`,
`NODETOOL_DEBUG_PARAMS`).

### nodetool app debug (App-Builder Debug Harness)

Runs a mini app **headlessly** for agent debugging: validates every widget
binding against the workflow's inputs/outputs/variables, simulates the app the
way the web runtime does (seed input defaults, apply params, click the Run
button or a scripted interaction sequence), executes the workflow on the kernel
runner, folds the streamed messages into the app's reactive values, and reports
each widget's final state plus a verdict.

Three target kinds, all producing the same report: an **application id** (read
straight from the applications table, no server), an **ApplicationBundle JSON
file** (the app plus the full graphs of the workflows it binds — operations
reference bundle keys, so it runs without touching the database), and — legacy
— a **workflow id or workflow JSON file** carrying `graph` + `app_doc`, whose
document is lifted onto the host workflow.

```bash
npm run dev:nodetool -- app debug <application_id>
npm run dev:nodetool -- app debug my.app.json          # ApplicationBundle file
npm run dev:nodetool -- app debug workflow.json --params '{"prompt":"hi"}'
npm run dev:nodetool -- app debug <id> --no-run       # static wiring check only
npm run dev:nodetool -- app debug <id> --json         # full AppDebugReport for agents

# Scripted interactions: set values, change inputs, click widgets (by
# component id, unique type, or unique label), and run or cancel an
# operation by id
npm run dev:nodetool -- app debug <id> --interact \
  '[{"set":{"key":"prompt","value":"hi"}},{"click":"Button-1"}]'
npm run dev:nodetool -- app debug <id> --interact \
  '[{"set":{"key":"tone","value":"terse","operationId":"draft"}},{"run":"draft"},{"cancel":"draft"}]'
```

The harness runs **every** declared operation, not just the first: each resolves
its own graph, and state is keyed per operation.

The verdict catches app-level failures a workflow-only run can't: bindings that
reference missing inputs/outputs/variables, apps with operations but no run
trigger, and
display widgets that never receive a value from a completed run. It also catches
what the operation/variable layer makes mis-configurable — an output mapped to
an undeclared variable, a mapping keyed on a node the workflow lacks, an event
naming an operation the document never declares, a widget showing execution
state of an operation nothing can run, and an elapsed `timeoutMs`. A
`persist: true` variable that is `instance`-scoped warns rather than being
silently downgraded. Apps that declare no operations can pass after variable
interactions without executing a workflow. Legacy workflow app documents retain
their implicit operation.

Three warnings cover the app an agent builds that wires up correctly and still
fails a user. A run button with no `disabledWhen` on `op:<id>/exec#running` is
a race the user drives — no policy refuses the second click, so it cancels the
job and restarts it (`replace`), stacks another run (`queue`), or starts one
alongside (`parallel`). An operation nothing binds `exec#error` to fails
invisibly: the app looks idle and says nothing. And a media input widget —
Image, Sketch Pad, Camera Capture, Audio, Audio Recorder, Video, Document —
filling an input with no default, behind a run trigger guarded on nothing, lets
the run start with the input unset, which is a paid call the user did not get
to fill in. A Workflow Form is not one of those: it renders every input of its
operation rather than binding one, so there is no single binding to guard.

The bundle (`nodetool-debug/app-<id>-<ts>/`) contains `report.json`/`report.md`,
`app.json` (the app document), `workflow.json`, and
`server/run-N.messages.jsonl` per triggered run. The report carries final
variable values, the activity label stream, and each invocation's policy
decision, so an agent can see why a run was replaced, queued, or timed out.
Simulator code: `packages/execution/src/app-debug/`
(`@nodetool-ai/execution/app-debug`), so every host — the CLI, the agent build
loop, the server — simulates an app the same way. The CLI keeps target
resolution and bundle writing in `packages/cli-apps/src/app-debug/`.

Conditions and formatting are simulated: after every fold the harness evaluates
each widget's `visibleWhen`/`disabledWhen`, a click or change on a widget that
is hidden or disabled fails the step and names the condition, a run trigger
whose condition never held is an error, and a widget with a `format` template
reports what the template renders. Resource collections come from an in-memory
provider the script seeds — `{"seedResource":{"id":"<binding>","items":[…]}}`
as an interaction step, or a `resource:<binding>` key in `--params`. A
`from: "resource"` input then resolves through it, resource widgets report their
collection in the report, and a `resourceCommand` mutates it; running an
operation whose input reads an unseeded binding fails and says how to seed it.
Not simulated headlessly (the report lists this too, under `notSimulated`):
layout, styling, focus, and scroll; and the stored collections themselves — a
run never reads the database, and `openResource` has no editor to open.

The shipped example apps are curated `ApplicationBundle` files in
`packages/base-nodes/nodetool/examples/apps/`, built from the spec in
`scripts/example-apps/apps.mjs` by `node scripts/build-example-apps.mjs`. The
build resolves every workflow, input, and output by name against the shipped
template graphs, validates each bundle with `nodetool app debug --no-run`, and
writes the preview bundles in `web/public/app-preview/`. Example workflows
carry no `app_doc`. `--regen -p <provider> -m <model>` answers a different
question — would `nodetool app build` produce these apps today? It derives a
`BuildSpec` from each shipped bundle, builds it, and prints the drift
(operations, variables, and widgets compared by what they show, not by their
ids, so two builds of one app differ only where they really differ). It writes
nothing: the curated bundles stay hand-approved, and drift between two model
runs is a signal to read, not a patch to apply. Add `--app <slug>` for one app.
The server lists them at `GET /api/applications/examples`
and installs one with `POST /api/applications/examples/:slug/install`, which
goes through the normal bundle import. Marketing
screenshots come from `web/scripts/screenshot-app-previews.mjs` (renders
`web/app-preview.html` headlessly → `marketing/public/apps/<slug>.png`).

### Marketing chat screenshots

The chat panel on the marketing site is shot the same way — from the real UI,
not mocked up. `npm run chat-shots` (in `web/`) builds the stills the casts
embed, then replays each cast in `web/src/demo/chat/marketing/` through
`web/demo.html?chat=<id>&t=<ms>&bare=1` and writes
`marketing/public/chat/<id>.webp` plus the size manifest the gallery's
`next/image` needs (`marketing/src/data/chatShots.generated.ts`).

The casts are authored rather than recorded, and the run blocks tRPC, so a
re-run reproduces the same frames on any machine with no backend, no model
call, and no credits spent. Changing the prose in a cast changes how the
answer wraps, so re-run the script rather than editing a `.webp`: the height
of each shot is measured from the rendered thread, not declared.

The storyboard surface loop replays the same SCRAPHEART board through the real
`StoryboardBoard` (`web/src/demo/doc/storyboardAssistantCast.ts`), with its
keyframes inlined by `web/scripts/build-storyboard-cast-stills.mjs`. The board
is a shot grid, so six cards are two rows and the surface is *shorter* than a
1080-line frame: the loop lays it out in a frame 1.5× smaller and scales it
back up (`zoom` in `demo/src/hero/SurfaceLoop.tsx`) rather than leaving a
third of the frame empty. `panPx`, which scrolled the taller list the board
used to be, is still there for a cast whose surface overflows. Re-render with
`npm run render:surfaces` in `demo/`, then encode
`marketing/public/surface-storyboard.{mp4,webm}` and its `-poster.webp`.

The storyboard's still frames come from `web/scripts/screenshot-trailer-surfaces.mjs`,
which replays the same cast through Playwright: `trailer-storyboard.webp` for
the movie-trailer use-case page, and one hero written to two trees —
`marketing/public/screen_storyboard.png` (landing page, /creatives, the Product
Hunt slide) and `docs/assets/creative-agent/storyboard-surface.png`. Both are
backend-free, so a re-run reproduces them with no server and no credits spent.

### Marketing project screenshots

The landing page's project section (`marketing/src/components/ProjectSection.tsx`)
tells one session end to end, and three of its four frames are the project
views. Those come from the documentation screenshot suite — `npm run screenshots`
in `web/` drives the real app against the seeded projects in
`packages/websocket/src/screenshot-projects.ts` and writes
`docs/assets/screenshots/project-*.png`. `npm run project-shots` (in `web/`)
then re-encodes those PNGs as WebP into `marketing/public/projects/` and writes
`marketing/src/data/projectShots.generated.ts` with the size `next/image` needs.

The two halves are split because only the first needs a browser, a backend and
a seeded database; re-encoding is deterministic and needs none of them. That is
what `npm run project-shots:check` reads: it re-encodes into memory and fails
when a committed WebP or a recorded size has drifted from its source PNG, so a
stale marketing copy cannot ship unnoticed. A shot may declare a `height` to
crop to its top band (the new-project surface pins its blank-document strip to
the bottom of the viewport, leaving 270px of empty column in the middle at
900px) — a crop and nothing else: no compositing, no re-rendering.

The fourth frame is the chat one, and it is the same session on purpose: the
six keyframes rendered in it are the six stills on the board the project frames
show.

### nodetool app build (Mini-App Build Harness)

Turns a prompt — or a hand-written `spec.json` — into a verified
`ApplicationBundle`, without touching the database. Six stages run in order:
**spec** pins what the app must do, **plan** builds one workflow per operation
with `authorGraph` (or binds one you pin), **author** drives the real `ui_app_*`
tool contract to place and wire the widgets, **check** validates the app's
wiring against those graphs, **run** replays every interaction on the kernel and
asserts what each widget ends up showing, and **judge** asks a model whether
each interaction achieved what was asked — the one question a structural check
cannot answer.

The judge sees only a Check+Run-green app, one call per interaction, given the
spec's intent, the steps, and the widget states they left behind. A verdict of
not-achieved becomes the round's complaint and routes to the Author with the
judge's reasons. It fails closed: a judge that times out, errors, or answers
with something unparseable scores that interaction as not achieved. Its model is
configured apart from the builder's (`--judge-model`,
`NODETOOL_APP_JUDGE_MODEL`), defaulting to a configured model the builder did
not use, because a model grading its own work is the weakest reviewer
available; `report.judge.model` records which one ran. `--no-judge` skips the
stage, and the verdict's `notSimulated` then says nothing scored the app.

Everything wrong at the end of a pass becomes one complaint, and the next round
*edits* the document rather than rebuilding it. The loop fails closed: a budget
that runs out, an issue that reappears after being fixed, or a cancelled signal
ends the build as failed with the reason named — there is no bundle behind a
failed verdict.

```bash
npm run dev:nodetool -- app build "an app that drafts a note from a prompt" -p anthropic -m claude-sonnet-5
npm run dev:nodetool -- app build spec.json -p openai -m gpt-5.4-mini --json
npm run dev:nodetool -- app build "..." -p anthropic -m claude-sonnet-5 --workflow <id>   # bind, never plan
npm run dev:nodetool -- app build "..." -p anthropic -m claude-sonnet-5 --max-repairs 1 --cost-cap 1.00
npm run dev:nodetool -- app build "..." -p anthropic -m claude-sonnet-5 --judge-model openai/gpt-5.4-mini
npm run dev:nodetool -- app build spec.json -p anthropic -m claude-sonnet-5 --no-judge   # structural only
npm run dev:nodetool -- app build "..." -p anthropic -m claude-sonnet-5 --supervise
npm run dev:nodetool -- app build spec.json -p anthropic -m claude-sonnet-5 --watch
```

```
-p, --provider <name>  -m, --model <id>   builder provider/model (required)
--judge-model <provider/model>            judge model (env NODETOOL_APP_JUDGE_MODEL;
                                          default: a configured model ≠ the builder's)
--workflow <id>                           pin an existing workflow (repeatable, operation order)
--max-repairs <n>   --cost-cap <usd>   --timeout <ms>
--out <dir>   --json   --no-judge   --watch
--supervise   --max-decisions <n>   --max-retries <n>
--supervisor-cost-cap <usd>   --supervisor-model <provider/model>
```

`--supervise` and its four bounds are the same flags `nodetool run`, `workflows
run`, and `debug` carry, with the same defaults (env:
`NODETOOL_SUPERVISOR_MODEL`); see [Supervised runs](#supervised-runs---supervise)
above. They apply to the **Run** stage, whose interactions execute on the kernel
— `buildApp` itself is never supervised. Each decision lands in that
interaction's run report and rolls up into `report.supervision` (the
`Intervention` records plus the run summary), and the CLI prints the usual `⛨`
lines. A supervised run's shape is a decision rather than a defect: once the
supervisor has skipped or repaired something, what the run produced less of is
recorded as a warning instead of an issue the Author is asked to repair. The
interaction's expectations stay errors — supervision does not excuse the
contract the spec pinned.

`--watch` (spec-file targets only) re-builds after every save and prints just
what changed since the last build — verdict ok/fail transitions, the stage it
ended on, issues that appeared and resolved, and cost movement. It reuses
`debug --watch`'s differ, so both harnesses read the same. The bundle directory
stays at `nodetool-debug/app-build-<slug>-watch` so each re-build overwrites the
last. A build is a model run: every save spends money.

The bundle (`nodetool-debug/app-build-<slug>-<ts>/`) holds `report.json` (the
`BuildReport`), `report.md`, `spec.json`, `app.bundle.json` (the deliverable,
written only for a green build), and `interactions/<name>/run-N.messages.jsonl`
per replayed run. Exit code 0 only when `verdict.ok`. Build spend lands in the
prediction ledger `nodetool costs` reads, one row per stage, tagged `app-build`.

Harness code: `packages/agents/src/app-build/` (`buildApp`, the spec/author/judge
stages, the `ui_app_*` bridge the `app-tools` eval also scores); the CLI keeps
the flags and the bundle. Design:
[docs/mini-app-build-harness-design.md](mini-app-build-harness-design.md).

#### On the server: `POST /api/applications/build`

The same `buildApp` runs on the server:
`POST /api/applications/build {prompt | spec, provider, model, workflow_ids,
max_repairs, cost_cap_usd, timeout_ms}` returns the `BuildReport`. Provider and
model come from the body, and the server falls back to
`NODETOOL_APP_BUILD_PROVIDER` / `NODETOOL_APP_BUILD_MODEL`. The cost cap
defaults to the harness's own $2.

**There is no `build_app` agent tool.** An agent builds an app the way a person
does — declare the operations, place the widgets, and grade every change with
`debug_app` / `ui_app_debug` — instead of handing the job to a second agent it
cannot see into. The route stays for the CLI, the eval suite, and a caller that
wants the batch build.

Off the browser that path runs through **`create_app`** and **`edit_app`**.
`edit_app` takes `[{tool, input}, …]` naming the same `ui_app_*` tools the Puck
editor exposes, replays them against the saved document through
`app-build/bridge.ts` — the headless twin the Author stage and the `app-tools`
eval already drive — and saves once, CAS on `updated_at`. Call it with no steps
to get the tool catalog and the app's current state. The tools themselves stay
in one implementation, so the browser and the headless path cannot drift.

A build runs for minutes, so `poll: true` returns a session id immediately and
the caller reads `GET /api/debug/sessions/:id` until it settles, or cancels with
`POST /api/debug/sessions/:id/cancel` — the same session machinery an
interactive `debug_workflow` run uses (`packages/execution/src/service/debug-sessions.ts`).
A cancelled build settles as `failed` with `reason: "cancelled"`.

The bundle behind a green verdict is offered, never installed: it becomes an
application through the normal `POST /api/applications/import-bundle`. Server
code: `packages/agents/src/app-build/build-service.ts`.

### nodetool validate (Static Workflow Check)

Checks a workflow against the node registry **without running it** — unknown
node types, missing required properties, unselected models, model properties
naming an unregistered provider or a model id that provider does not offer,
dangling and mis-typed edges, dynamic slots typed with a
JSON-Schema/TypeScript name instead of NodeTool's (`integer` → `int`), DSL
wiring handles left in a property bag (a connection that was never made), and
Code
node bodies. On a DB-id target, where the store is reachable, it also warns
about declared credentials (`required_settings`, a Code node's `secrets`) this
install cannot resolve. Returns in well under a second, so it's the cheap
pre-flight before an expensive `debug` run. Accepts a workflow id, JSON file,
or DSL `.ts` file. File/DSL targets need no database.

Model references are found wherever they sit — a top-level property, an entry
in a `list[…_model]`, one nested in a settings object, or a dynamic slot value.
Both catalogs fail toward silence: an empty provider list means the registry
could not be reached, and a catalog only enumerable over the network (Anthropic,
Ollama, ASR ids anywhere) reports nothing rather than calling a real id a typo.
The check runs at graph *creation* time too — `validate_workflow` sits on the
authoring agent's belt, `create_workflow` refuses to save a graph whose
provider or model the model hallucinated, and one whose model properties are
left unselected (nothing stamps models in at run time, so every Agent node
would die on "Select a model") — and
`POST /api/workflows/:id/run|debug` refuses the run with a
400 before the job row exists, instead of failing on the model node after the
upstream half of the graph has been paid for. The same refusal covers
credentials: a run whose selected providers have no resolvable key (secret
store, then env) is refused with 400 naming each missing secret.

A `nodetool.code.Code` node's `code` is parsed, not just stored: a body that is
not valid JavaScript, uses `export` at the top level, imports a specifier no
installed pack serves (a node declares no packages — its imports are the
declaration, resolved against the catalog),
reads a bare name that is not a sandbox API — including one of the node's own
inputs, which arrive on the `inputs` object, so a bare read is a ReferenceError
too — never returns, or leaves a declared output unset on some return path is
reported against the node. A named `inputs.<name>` read or `stream("name")` /
`emit("name")` call is not an error: the validator, the editor and the graph
tools all count it as a declared handle.
The analysis lives in `@nodetool-ai/node-sdk` (`code-analysis.ts`,
`code-node-validation.ts`), so the graph validator, the `submit_code` planner
and the editor read one AST.

```bash
npm run dev:nodetool -- validate <workflow_id>
npm run dev:nodetool -- validate workflow.json
npm run dev:nodetool -- validate workflow.json --json            # machine-readable report
npm run dev:nodetool -- validate <id> --warnings-as-errors        # exit non-zero on warnings too
```

The same check is exposed to agents through the **`validate_workflow`** tool:
pass an inline `graph` ({nodes, edges}) to check a graph being built, a
`code` program written with `@nodetool-ai/sandbox-dsl` (each issue then names
the line of the node at fault), or a `workflow_id` to fetch and validate a
saved one. The validator core is
`validateGraph` in `@nodetool-ai/node-sdk`.

The credential warning reaches that tool too, on a graph as well as a saved
workflow. The run answers which of the declared names this install holds
(`CapabilityRun.availableSecrets`, built from the context by
`contextSecretAvailability`), and the issue tells the agent where a person sets
one — plus `request_secret` where the run can raise that dialog, and never on a
headless run, where the call fails closed. A run with no reachable store
carries no callback and the check is skipped: nothing could answer, and
reporting every declared key as absent would warn on every graph. The hosts
that inject are audited by
`packages/agents/tests/capability-run-secrets-audit.test.ts`, which records the
runs that deliberately omit it and how many calls each is allowed.

### nodetool timeline validate / debug (Timeline Harness)

Checks a timeline sequence without rendering it, and replays a scripted edit
session against it. The target is a timeline JSON file — a bare
`TimelineDocument` or anything carrying one under `document`, so a
`timeline.get` tRPC response works as-is — or a `timeline_sequences` row
id. A path that exists on disk wins over an id.

```bash
npm run dev:nodetool -- timeline validate <timeline_id>
npm run dev:nodetool -- timeline validate sequence.json --json
npm run dev:nodetool -- timeline validate <id> --warnings-as-errors

npm run dev:nodetool -- timeline debug sequence.json \
  --interact '[{"tool":"add_track","input":{"type":"audio","name":"Music"}},
               {"tool":"animate_clip","input":{"target":"shot","animations":[{"role":"in","preset":"fade"}]}}]'
npm run dev:nodetool -- timeline debug <id> --out ./mydebug --json
```

`validate` reads what a headless check can decide: a clip on a track the
document does not have, a field the schema round trip would strip, an animation
preset that does not exist, baked curves a custom animation could not render
from, timings that cannot render. `debug` runs the same
check, then executes each `--interact` step against the headless
`ui_timeline_*` bridge — the one the `timeline-tools` eval drives — and
validates the document the session left behind. A step names a tool with or
without the `ui_timeline_` prefix; a failing step is recorded and the script
continues, so one bad target does not hide everything after it. Rendering,
playback, decode, and generation are not simulated; the report lists that under
`notSimulated`.

Database-backed `edit_timeline` also runs media adapters. `get_clip_frames`
uses the same contract as `ui_timeline_get_clip_frames`: it decodes source video
frames or renders one text, shape or 3D clip. Frame inspection leaves the saved
document unchanged. Check each returned frame's `complete` flag before treating
it as visual evidence.

`generatively_edit_clip` requires a video-to-video provider/model pair headlessly.
It submits through the generation lifecycle, stores its captured source and
unselected timeline destination, and appends the persisted result as an inactive
take. A document retry reuses the submission. Durable recovery attaches completed
output with the same take id. `apply_take` accepts the candidate explicitly and
returns `undo_version`; restore that version with `restore_timeline_version` to
undo the acceptance.

The same static check is exposed to agents through the **`validate_timeline`**
tool: pass an inline `document` to check a timeline being built, or a
`timeline_id` to validate a saved sequence (scoped to the requesting user). The
timeline assistant is told to call it after edits, before the user renders.

The bundle (`nodetool-debug/timeline-<id>-<ts>/`) holds `report.json`,
`report.md`, and `timeline.json`: the document after the last interaction,
wrapped with the target's size, frame rate and duration so `timeline render`
reads it unchanged. Exit code 0 only when the verdict is ok. Validation and report rules live in
`@nodetool-ai/execution/timeline-debug`; the CLI keeps target resolution, the
interaction script, and the bundle.

### nodetool timeline render (GPU Frame Render)

Renders a timeline through the GPU compositor behind the Render Timeline node,
from the same targets as `validate`. `--stills` writes selected frames as PNGs
named by timeline index, which is how an export is checked frame by frame:
`preview_timeline_frame` draws through Canvas 2D and can differ from the GPU
render. `--sheet [columns]` combines selected frames into one labelled PNG in
place of loose stills. `--only <names-or-ids>` isolates clips while keeping
their ancestor groups and matte sources. `--frames coverage:<file>` selects
integer frame indices from the `Frame` column of a builder's leading comment
and reports skipped rows. `--scale` makes a fast draft with the full-size layout.

```bash
npm run dev:nodetool -- timeline render sequence.json --stills --frames 175,290,376-384 --scale 0.5
npm run dev:nodetool -- timeline render sequence.json --only title --frames coverage:build-sequence.ts --sheet --out review.png
npm run dev:nodetool -- timeline render <timeline_id> --out ad.mp4
```

JSON results include `complete` and clip/time diagnostics for missing required
content. Incomplete final exports retain the artifact and exit with status 1.
Stills and contact sheets retain diagnostics for review and exit with status 0.

Video exports mix audio-track clips, MIDI clips, and embedded video audio at
their timeline offsets. Stills, contact sheets, PNG sequences, and video frame
selections carry no audio. Flags are in
[CLI Reference](cli.md#nodetool-timeline-render-timeline_id_or_file).

### nodetool timeline preflight (Export Check)

Renders a built-in shape-and-text timeline to a small MP4 through the real
compositor and encoder, and exits `1` with the error and the configured Vulkan
driver manifest when the machine cannot export. Run it before a long render on
a new host. Its selfcheck runs the command from source, so the harness gate
exercises a real render wherever it has a WebGPU adapter, as in the CI image.
The no-root lavapipe setup is in
[Headless Linux rendering](cli.md#headless-linux-rendering).

```bash
npm run dev:nodetool -- timeline preflight --json
```

### nodetool timeline preview (Web Preview Server)

Serves a timeline or a storyboard as a web page on a host with no display.
Timeline frames render on demand through the export compositor and are cached
per document version. A storyboard shows each shot's still and take from the
local asset store. The page follows edits to the file or row, so a person can
watch an agent work. The server code is in `packages/cli-timeline/src/preview/`
and its tests drive the routes with a fake renderer. Flags are in
[CLI Reference](cli.md#nodetool-timeline-preview-timeline_or_storyboard).

```bash
npm run dev:nodetool -- timeline preview sequence.json --port 0
```

### nodetool timeline score (Timeline Craft Scorecard)

Deterministic, no-LLM craft scorecard for a timeline document, from the same
targets as `validate`. It exists to make "does an agent-authored timeline
approach the density and polish of the shipped showcase examples" a
repeatable measurement instead of a by-hand `agent run` + `timeline render
--sheet` + eyeballing session, so an agent-harness change can be scored
against a fixed baseline.

The core (`packages/execution/src/timeline-debug/score.ts`,
`scoreTimelineCraft`) computes nine metrics — animations and keyframes per
visible second, distinct animated properties, distinct effect types,
showcase-only feature flags used (`repeater`, `motionBlur`, `layout`,
`blendMode`, `mask`, `animationLinks`, `temporalEcho`), style tracks, text
animators, authored transitions, and scene count (distinct clip start-time
boundaries) — against the **reference band**: the same metrics computed at
runtime for the shipped examples (`cadence`, `kite`, `prism`, `serein`,
`tidewater`, `voltra`; `t-minus-30` is footage-based and excluded) via
`@nodetool-ai/timeline/examples/node`, the loader the product installs and
previews them from, so the band never drifts from a second copy of the set.

Each metric earns 0.4 credit outright, plus up to 0.6 more for reaching the
reference median (capped at 1.0 — exceeding the median earns nothing
further). The score is the mean credit across metrics, as a percentage,
minus 5 points per **distinct** showcase-tier warning code the document
carries (`validateTimelineSequence(doc, { tier: "showcase" })`'s
`showcase_*` codes — new codes land here automatically, since the check
runs, not a copy of it). Distinct, not per instance: four
`showcase_text_collision` findings on four clip pairs are one craft gap, not
four — penalizing by instance count would let one noisy, high-cardinality
check dominate the score. `showcaseWarnings` still lists every instance;
`showcaseWarningCodeCounts` breaks that list down by code (e.g.
`showcase_text_collision ×4`), so volume stays visible even though the
penalty is per code. The floor keeps one missing technique from cratering an
otherwise dense, polished document; the median cap keeps a bloated document
from buying an unbounded score by piling on one metric.

```bash
npm run dev:nodetool -- timeline score <timeline_id>
npm run dev:nodetool -- timeline score sequence.json --json
npm run dev:nodetool -- timeline score <timeline_id> --min-score 70
npm run dev:nodetool -- timeline score <timeline_id> --sheet review-sheet.png
```

`--min-score <n>` is the only way this command fails: without it, the score
is information and the exit code is always 0. `--sheet <out.png>` renders a
GPU contact sheet of 12 evenly spaced frames through `runTimelineRender` —
the same code path `timeline render --sheet` uses, never a second renderer.
Flags are in
[CLI Reference](cli.md#nodetool-timeline-score-timeline_id_or_file).

**`scripts/motion-craft-eval.mjs`** is the eval loop built on top: it runs
`nodetool agent run` against a motion-graphics brief (default: a 20-second
launch spot for a fictional app, dense kinetic type/shapes/data/transitions),
captures the NDJSON event stream to
`nodetool-debug/motion-craft/<timestamp>/events.jsonl`, extracts the timeline
the run settled on (the last `set_timeline_document` that resolved
successfully — direct tool call or nested inside an `execute_code` sandbox
action — falling back to the last one at all, then the last
`create_timeline`), scores it, and writes `report.md` (brief, tool-call
counts, errors, the scorecard, the contact-sheet path, the agent's final
answer). `--runs N` repeats the loop and reports mean/min/max score. Running
it end to end costs a real model call and up to 30 minutes, so it is not part
of any automated check; only its event-parsing unit
(`parseTimelineRunEvents`) is covered, against a trimmed extract of a real
recorded run
(`scripts/__tests__/fixtures/motion-craft-eval-events.sample.jsonl`).

```bash
node scripts/motion-craft-eval.mjs
node scripts/motion-craft-eval.mjs --runs 3 -p claude_agent_sdk -m opus
node scripts/motion-craft-eval.mjs --brief-file brief.txt --max-iterations 40 --timeout 900
```

### 3D clips in preview_timeline_frame

`preview_timeline_frame` composites a sequence at one or more timecodes on
`@napi-rs/canvas` and returns the frames with a per-layer report. A `model3d`
layer is the one kind that path cannot draw itself — there is no WebGL behind
that canvas. So the pass collects every 3D layer of every requested instant
before compositing anything, groups them by the glTF plus the options that fix
a renderer (lighting, intensity, background, animation selection), and hands
each group to one headless Chromium page that loads the model once and returns
one PNG per frame. Grouping is what makes it affordable: a launch costs about a
second, so six timecodes of a turntable are one launch and six frames, not six
launches.

No Chrome on the host — or a launch that fails — is not an error the call
throws. The group's layers are left out and reported as a `model3d_unavailable`
degradation naming the clip. The result, frame and contact sheet report
`complete: false` when content is skipped or approximated. Frames expose
`degradations` alongside the existing `degraded` field. Inspect these fields
before judging the image. An incomplete preview cannot verify the composition.
`visual_output_verified` stays false because rendering or comparing pixels
does not judge whether the visual result meets the brief.
`compare_timeline_frames` returns null scores for incomplete pairs and null
aggregate metrics if either preview is incomplete, so two frames missing the
same layer cannot establish visual equivalence.

Two fields on a 3D layer's report say what the pixels do not:

- `camera` — the pose the layer was drawn with (mode, azimuth, elevation, fov,
  zoom, and the glTF camera's name in `scene` mode), the clip's authored camera
  already folded with the animated camera channels. A turntable mid-sweep
  and a static pose are the same picture at one instant. A `free` camera also
  reports `position`, `target` and `roll_deg`.
- `animation_time_sec` — the glTF animation's own clock: the clip's source time
  times `animation.speed`. It is not the timeline time, so a trimmed or retimed
  clip's animation is readable from the report.

`pass` picks what a 3D layer draws: `beauty` (default, the clip's own
lighting), `clay` (one grey matte material under a fixed light), `depth` or
`normal`. Only the 3D renderer has passes. With any pass but `beauty`, every
other layer draws as usual and is reported as a `render_pass_not_applied`
degradation, and a baked 3D clip is drawn live so the pass applies to it. A
3D layer's report carries the `pass` it drew. Several `times_ms` with
`pass: "clay"` and `sheet: true` give one contact sheet of a blockout.

A blockout is a `model3d` clip with a `free` camera. `edit_timeline` sets and
keys that camera with `set_model3d_style` (`keyAtMs`, lens as `focalLengthMm`
or `fovDeg`), keys a move preset with `apply_model3d_camera_move`, and renders
the grey reference video with `render_model3d_reference`. The
`timeline-model3d` harness runs
`packages/agents/tests/timeline-blockout-path.test.ts`, which drives set,
free camera, moves and clay frames in one pass. The design is
[Blockout 3D](https://github.com/nodetool-ai/nodetool/blob/main/docs/plans/blockout-3d.md).

`render_model3d_reference` takes `target` and an optional `pass` (`clay`,
`depth` or `normal`, default `clay`). The server draws the clip's span through
the headless three.js host with a fixed light on an opaque neutral background,
whatever lighting and background the clip has, encodes the frames to H.264 MP4
in process, stores the video as an asset and writes
`model3dStyle.reference` (`assetId`, `dependencyHash`, `pass`). The result
carries `reference`, `referenceRendered` and `cameraMove`, a sentence that
describes the keyed move. A reference whose hash still matches the clip is
returned without a render. The browser tool
`ui_timeline_render_model3d_reference` runs the same op and renders in the
page. From a shell, `nodetool timeline reference <timeline_id> <clip>` runs it
against the local database ([CLI flags](cli.md#nodetool-timeline-reference-timeline_id-clip)).
Its suite is `packages/agents/tests/capabilities-timeline-reference.test.ts`,
which reads frames back out of the stored video.

A clip whose bake is still current draws as a video layer instead, which the
decoder seeks by clip-local time; a hash that no longer matches puts the live
3D layer back. The pre-pass is
`packages/agents/src/timeline-preview/model3d.ts`, its suite
`packages/agents/tests/timeline-model3d-frames.test.ts`, and the renderer it
calls is `renderGlbFramesHeadless`
(`packages/video-nodes/src/nodes/model3d/render3d-headless.ts`), which the
single-frame `RenderToImage` path also goes through. A diff under either
package runs both suites through `harness gate` (the `timeline-model3d`
harness).

The Blender side has a coverage gap. The sampled producer behind a bake is
exercised by
`packages/blender-nodes/tests/render-animation-sampled.test.ts`, which runs
only where Blender is installed — `BLENDER_PATH`, or `blender` on `PATH` —
and skips everywhere else, CI included: CI installs no Blender because EEVEE
timed out on its GPU-less runners. It therefore runs only where a developer
has Blender. Two defects in that producer surfaced only when CI still ran it: a named animation
that selected nothing because the glTF importer's active action played over the
muted NLA tracks, and RGB output where `render_image` and `render_passes` both
write RGBA, which made a bake frame incomparable to a still.

### Audio-driven timeline motion

`bake_audio_animation` measures a clip's audio (an envelope follower, or one
pulse per detected onset in `mode: "beats"`) and writes the result as a
source-anchored `custom` animation on another clip's property — commonly
`scale`, so a title or a shape pulses with the beat. The write is additive: a
clip can carry a hand-authored preset (a `pop` entrance, a `slide`) alongside
the bake, and the two compose the way any two animations driving the same
channel do — `scale: "multiply"` in `ANIMATED_PROPERTY_FOLD`
(`packages/timeline/src/animation/types.ts`), so the resolved scale at any
instant is the product of both, not one replacing the other. A re-bake with
new settings replaces only the curve it produced before
(`custom.bakedFrom.kind`), never a hand-keyframed animation.

`packages/agents/tests/timeline-audio-drive-demo.test.ts` is the product
demonstration: a 4-second music bed with four kick bursts drives a "DROP"
text clip's `scale` in `beats` mode, on a clip that also carries a 600ms `pop`
entrance. It asserts on the saved document (exactly one baked animation next
to the untouched `pop`, one peak per kick), on motion (`resolveAnimatedLayerProps`
sampled at each kick and between them, checking the resolved scale equals the
product of the pop's own sample and the baked curve's own sample), and on
pixels (`preview_timeline_frame`'s rendering path draws the title measurably
larger on a kick than between kicks). `capabilities-bake-audio-animation.test.ts`
pins the arithmetic itself — the two clock hops from audio-source time through
timeline time to the target clip's own source time — with a synthesized WAV
and no network.

### Generated mattes

`isolate_subject` cuts the subject out of a video clip and carries the mask on
that clip as `generatedMatte` (D2), so a trim, a split or a speed change keeps
the cutout aligned with no second clip to sync. It sends the clip's **whole**
source asset to the caller's provider and model through the provider's
`matte_video` task, inside the generation seam, which stores the grayscale mask
as an asset and records the cost. FAL serves the task through
`fal-ai/birefnet/v2/video`, one model per BiRefNet variant, and downloads the
mask with the provider's own `safeFetch`. The mask is read back at the clip's own source time, which is why a
submission trimmed to the clip's window would need an offset the document does
not carry. A clip that already has a current cutout is handed it back with
`reused: true` and nothing is spent; a matte whose source asset was replaced
under it is stale and is regenerated instead. The knobs on the result — invert,
strength, feather, and putting an earlier version back — are the free
`set_generated_matte` op, which both the headless bridge and `applyTimelineOp`
run through the same helpers in `packages/timeline/src/generatedMatte.ts`.

The provider is never called in a check. `isolateSubjectOnClip`
(`packages/agents/src/capabilities/timeline-isolate-subject.ts`) takes its
runner and its persist step as dependencies, so
`capabilities-isolate-subject.test.ts` drives the whole state machine with a
fake runner and asserts the document: the in-flight write keeps the previous
asset visible, a finished run pushes the displaced result onto `versions` and
keeps the user's own knobs, and a **failed regenerate leaves the previous ready
matte selected** rather than costing the user a working cutout. The HTTP door
the inspector posts to is `POST /api/timelines/:id/isolate-subject`
(`timeline-isolate-subject-route.test.ts`), which is the capability's inputs
minus `timeline_id`. The inspector's model picker lists every model a
configured provider declares for `matte_video`.

### nodetool timeline versions (Timeline Version History)

`timeline versions` reads and writes a sequence's snapshot history against the
local database — manual saves, the autosaves `timeline.update` writes at most
every five minutes, and the pre-restore snapshot that makes a restore undoable.
All five subcommands take `--json`.

```bash
npm run dev:nodetool -- timeline versions list <timeline_id> --save-type manual --limit 10
npm run dev:nodetool -- timeline versions show <timeline_id> 3 --json
npm run dev:nodetool -- timeline versions create <timeline_id> --name "before the recut"
npm run dev:nodetool -- timeline versions restore <timeline_id> 3
npm run dev:nodetool -- timeline versions delete <timeline_id> 3 --yes
```

`restore` mirrors the tRPC router: it snapshots the current state as a
`restore` version, CAS-writes the old document and its render settings back
onto the sequence, then runs the same static check `timeline validate` runs. An
old document is restored against today's schema, so what it used to pass is not
what it passes now — a restore whose document no longer validates exits
non-zero and prints the issues.

Agents get the same history headlessly: **`list_timelines`**,
**`list_timeline_versions`**, **`get_timeline_version`** (read one snapshot's
document without restoring), **`create_timeline_version`** (manual snapshot),
**`delete_timeline_version`**, and **`restore_timeline_version`**, which
snapshots the pre-restore state first and returns the post-restore validation.
None of them needs an open editor or a running server.

### nodetool sketch validate / debug (Sketch Harness)

Checks a sketch (image document) without opening an editor, and replays a
scripted edit session against it. The target is an image document JSON file — a
bare `{sketch, layerBindings}` object or anything carrying one, so a
`sketch.get` response or an `image_documents` row works as-is — or an
`image_documents` row id. A path that exists on disk wins over an id.

```bash
npm run dev:nodetool -- sketch validate <image_document_id>
npm run dev:nodetool -- sketch validate sketch.json --json
npm run dev:nodetool -- sketch validate <id> --warnings-as-errors

npm run dev:nodetool -- sketch debug sketch.json \
  --interact '[{"tool":"add_layer","input":{"name":"Shadow"}},
               {"tool":"set_layer_props","input":{"target":"Shadow","opacity":0.4,"blendMode":"multiply"}}]'
npm run dev:nodetool -- sketch debug <id> --out ./mydebug --json
```

`validate` reads what a headless check can decide: a duplicate layer id, an
`activeLayerId` or binding pointing at a layer the document lacks, opacity or a
blend mode no compositor ships, a binding with no workflow or prompt behind it,
and fields a schema round trip would strip. `debug` runs the same check, then
executes each `--interact` step against the headless `ui_sketch_*` bridge — the
one the `sketch-tools` eval drives — and validates the document the session
left behind. A failing step is recorded and the script continues. The replay
bridge paints new strokes on Skia canvases, but does not load the saved layer
bitmaps, run generation providers or resolve placed image bytes. The report
validates structure and always returns `visual_output_verified: false`.
Its `notSimulated` list records these limits. Media tool results and eval final
state also return this flag. A successful replay does not verify media output.

The same static check is exposed to agents through the **`validate_sketch`**
tool: pass an inline `document` to check a sketch being built, or an
`image_document_id` to validate a saved one (scoped to the requesting user).
**`edit_sketch`** places an image on a layer as well as editing the layer
stack: `set_layer_image` (or `image` on `add_layer`) points a layer at an asset
id, an `asset://` locator, a data: URL or an http(s) URL, and the editor
resolves and draws it on load — the same reference a sketch seeded from an
asset carries, so nothing inlines a bitmap into the document. An asset id that
resolves to nothing is refused rather than stored, because a stored one shows
up as an empty layer. With an editor open, **`ui_sketch_place_image`** does the
same against the live canvas.

Agents also get the version history headlessly: **`list_sketches`**,
**`create_sketch`** (a blank canvas, then `edit_sketch`),
**`list_sketch_versions`**, **`get_sketch_version`** (read one snapshot's
document without restoring), **`create_sketch_version`** (manual snapshot),
**`delete_sketch_version`**, and **`restore_sketch_version`**, which snapshots
the pre-restore state first and returns the post-restore validation.

The bundle (`nodetool-debug/sketch-<id>-<ts>/`) holds `report.json`,
`report.md`, and `sketch.json` (the input document). Exit code 0 only when the
verdict is ok. Validation and report rules live in
`@nodetool-ai/execution/sketch-debug`; the CLI keeps target resolution, the
interaction script, and the bundle.

### nodetool sketch render (Headless Sketch Renderer)

Renders a sketch to a PNG or a layered PSD without an editor or a browser. The
target is the same as `sketch validate`: an image document JSON file or an
`image_documents` row id.

```bash
npm run dev:nodetool -- sketch render <image_document_id> -o poster.png
npm run dev:nodetool -- sketch render sketch.json --width 512 --background "#ffffff"
npm run dev:nodetool -- sketch render sketch.json --layer <layer_id> -o layer.png
npm run dev:nodetool -- sketch render sketch.json --mask -o mask.png
npm run dev:nodetool -- sketch render sketch.json --format psd -o poster.psd --json
```

The compositing rules are the editor's own. Layer hydration, visibility through
groups, group opacity, blend modes, affine and quad transforms, layer effects,
vector layers and placed images live in `@nodetool-ai/image-editor/render.js`,
and the editor's Canvas2D runtime calls the same functions. The PSD writer is
`@nodetool-ai/image-editor/psd.js`, shared with the editor's Export PSD. The
Node host (`@nodetool-ai/agents/sketch-render`) supplies `@napi-rs/canvas`
surfaces, image decoding and the blend-mode table, and re-rasterizes an SVG at
the size a vector layer's transform scales it to.

The PNG is the editor's PNG export: the canvas size, transparent, with mask
layers left out. `--width` or `--height` resamples it, one alone keeping the
aspect ratio. `--layer` draws one layer with its transform and effects but not
its opacity or blend mode, as Export PSD does per layer. `--mask` draws the
inpainting mask, and fails when the mask layer is hidden, as the editor exports
none then. A layer image stored as `asset://` resolves through the local asset
store. Local file paths are refused. Every surface is capped at 16384 px a side
and 32 M pixels, so a document with enormous layer bounds is refused instead of
allocated.

Each layer in the report says whether it was drawn. A layer whose image could
not be read carries an `issue` and makes the command exit non-zero. The same
renderer is the **`render_sketch`** tool for agents and MCP clients (and
`nodetool.sketches.render` in a code action), which saves the output as an
asset.

Checked against the editor itself, with the Canvas2D runtime bundled into
Chromium: layer stacks, blend modes and masks match exactly, group opacity and
effects within three levels per channel. Rotated, warped and resampled edges
differ by antialiasing only.

### nodetool sketch versions (Sketch Version History)

`sketch versions` reads and writes an image document's snapshot history against
the local database — manual saves, the autosaves `sketch.update` writes at most
every five minutes, and the pre-restore snapshot that makes a restore undoable.
The per-layer generation takes (`sketch.versions.*` in the tRPC router) are a
different thing: those record one generated image on one layer, these snapshot
the whole document. All five subcommands take `--json`.

```bash
npm run dev:nodetool -- sketch versions list <image_document_id> --save-type manual --limit 10
npm run dev:nodetool -- sketch versions show <image_document_id> 3 --json
npm run dev:nodetool -- sketch versions create <image_document_id> --name "before the repaint"
npm run dev:nodetool -- sketch versions restore <image_document_id> 3
npm run dev:nodetool -- sketch versions delete <image_document_id> 3 --yes
```

`restore` mirrors the tRPC router (`sketch.documentVersions.restore`): it
snapshots the current state as a `restore` version, CAS-writes the old document
and its canvas settings back onto the image document, then runs the same static
check `sketch validate` runs. An old document is restored against today's
schema, so what it used to pass is not what it passes now — a restore whose
document no longer validates exits non-zero and prints the issues. Layer
bitmaps stay opaque to that check.

`nodetool harness gate` runs a keyless selfcheck for each of the four sketch
harnesses when a diff touches the sketch surface, `packages/image-editor/`
included. These are the checked-in suites, not a run against a saved sketch:

| Harness | Suites |
| --- | --- |
| `sketch-validate` | `execution` sketch-debug; `cli-sketch` sketch-command, sketch-target |
| `sketch-debug` | `cli-sketch` sketch-harness |
| `sketch-render` | all of `image-editor`; `agents` capabilities-sketch-render; `cli-sketch` sketch-render-command |
| `sketch-versions` | `agents` sketch-version-tools; `cli-sketch` sketch-versions-command |

### nodetool jsscript (JS Script Harness)

A JS script is a named, versioned script document — a body plus declared ports,
secrets, a timeout, and saved test cases
([docs/js-script-document-design.md](js-script-document-design.md)). The
target of every command is a script JSON file (a bare `JsScriptDocument` or
anything carrying one under `document`) or a `js_scripts` row id. A path that
exists on disk wins over an id; file targets need no database.

```bash
npm run dev:nodetool -- jsscript schema
npm run dev:nodetool -- jsscript example > script.json
npm run dev:nodetool -- jsscript validate <id|file.json> [--json] [--warnings-as-errors]
npm run dev:nodetool -- jsscript run <id|file.json> --inputs '{"numbers":[1,2,3]}'
npm run dev:nodetool -- jsscript run <id|file.json> --input-streams '{"numbers":[1,2,3]}'
npm run dev:nodetool -- jsscript test <id|file.json> --json
npm run dev:nodetool -- jsscript debug <id|file.json> \
  --interact '[{"tool":"set_code","input":{"code":"await output(\"n\", 1);"}}]'
npm run dev:nodetool -- jsscript versions list|show|create|restore|delete <id>
```

`validate` reads what a headless check can decide: the body's syntax, imports
against the installed catalog (a script has no packages setting), undefined names, undeclared `inputs.*` reads,
outputs no `emit`/`output` call reaches, duplicate or non-identifier port names,
and tests naming ports the script does not declare. A body that declares outputs
and returns them instead of emitting them is an **error** — a script has no
legacy return contract. Zero saved tests and a declared secret this install
lacks are warnings.

`run` and `test` validate the document before execution. Declared outputs must
leave through `output` or `emit`. Saved test cases use `expect` for final values
and `expectedStreamed` for ordered emissions. Unknown case fields are errors.
`run` executes the body once in the QuickJS sandbox. A body that reads its
inputs with `stream` is fed with `--input-streams '{handle: [item, …]}'` instead
of `--inputs`; a staged handle the script does not declare is refused. `test`
runs the document's own saved cases (which stage their own items in
`inputStreams`), grades them the way `test_code` grades a case list, and exits
non-zero on any failure — the keyless selfcheck the harness gate runs, against
`packages/cli-script/tests/fixtures/js-script-sum.json`,
`js-script-running-total.json` and `js-script-timeline-pack.json`, which
imports a shipped sandbox pack. `run` and `test` open the database and install
the sandbox pack catalog, so a body can import packs and save through
`nodetool.*`. `debug` replays each
`--interact` step against the headless `ui_jsscript_*` bridge (tool names with
or without the prefix). A failed run or test result fails the interaction and
report verdict. The session continues after failed steps, validates the document
it left behind, and writes
`nodetool-debug/jsscript-<id>-<ts>/` with `report.json`, `report.md` and
`jsscript.json`. `versions restore` snapshots the pre-restore state first and
re-validates against today's schema, so a restore that no longer validates exits
non-zero. Not simulated: the editor, persistence of a debug session, and secret
values.

Agents reach the same surface through the `js-scripts` capability module —
**`list_js_scripts`** (id, name, description, ports: the discovery surface),
**`get_js_script`**, **`save_js_script`** (validated first, CAS on update),
**`validate_js_script`**, **`run_js_script`** and **`test_js_script`**. A script
runs inside its own envelope: every installed sandbox pack and every
`@nodetool-ai/sandbox-nodetool/<namespace>` module by import, its declared
secrets intersected with whatever allowance the invoking context carries, its
own timeout, and the same imported / `nodetool.*` belt a Code node has.
Composition is bounded like sub-agents: depth cap 4
and a script id chain, so a cycle fails the call naming it. Validation and
report rules live in `@nodetool-ai/execution/js-script-debug`; the CLI keeps
target resolution, the interaction script, and the bundle. Eval suite:
`nodetool eval jsscript-tools`.

### Script voicing tools (no workflow, no browser)

An agent voices a script and cuts it without authoring a workflow:
**`voice_script_lines`** synthesizes each line with its cast voice and saves the
take onto the line, and **`assemble_script_timeline`** lays the voiced takes end
to end into a saved timeline sequence — which `validate_timeline` then checks.
**`list_scripts`** and **`get_script`** find the script and report each line's
status (`draft`, `stale`, `voiced`, `no_voice`).

Voicing defaults to every line that is draft or stale, so one call covers a
script; a line uses its own voice unless the call overrides provider+model+voice
for all of them. Word timings come from a best-effort transcription pass and
ride into the assembled clips as captions. The voice, staleness, and script →
timeline rules live in `@nodetool-ai/timeline`
(`effectiveVoice`/`needsVoicing`/`buildScriptTimeline`), shared with the editor
and the `nodetool.script.*` nodes. Code:
`packages/agents/src/capabilities/scripts.ts`. The `ui_script_*` tools
remain the path when the script is open in a browser.

### Storyboard render tools (no workflow, no browser)

An agent takes a storyboard from directed to delivered without authoring a
workflow: **`create_storyboard`** makes a blank board (then `edit_storyboard`
adds shots), **`render_storyboard_stills`** calls the image model per shot and
saves each still as the shot's keyframe, **`render_storyboard_clips`** animates
those keyframes into clips, **`revise_storyboard_clip`** revises one take, and
**`assemble_storyboard_timeline`** lays the rendered clips into a saved timeline
sequence — which `validate_timeline` then checks. **`list_storyboards`** and
**`get_storyboard`** find the board and its shot ids.
**`get_storyboard_one_take`** reads a board's one-take prompt with the block
compiled from the board and its `[Image N]` references, and
**`update_storyboard_one_take`** writes the prompt, the render settings
(`duration_seconds`, `aspect_ratio`, `resolution`, `model`, `reference_source`),
and each shot's `end_state` and `sound`. `reference_source` picks the `[Image N]`
set: `stills` (the default, the shot stills) or `entities` (the image of each
board entity the shots use, for action that a still would freeze).

`edit_storyboard`'s `set_board` operation accepts screenplay-level `narration`
and `music_prompt` strings. It preserves the screenplay's other fields and
creates a screenplay when needed. An empty string clears the supplied direction.
On an unlinked board, assembly turns these fields into draft narration and music
clips. Linked boards use their script's voiced takes for audio.

Both render tools default to every eligible shot missing that output. With
`stale_only`, they select existing versions whose render inputs changed.
Provider and model come from the call, then the shot, then the board.
An unset model returns an error naming `find_model`.
Stills request `1K` and clips request `1080p`. Clip calls can override resolution.
Clip renders compile creative-context and shot production bindings, local
direction, duration and take count before provider dispatch.

**The still is optional, per shot.** A shot's `render_mode` decides where its
clip comes from: `"keyframe"` (the default) animates the selected still with
`image_to_video`, `"direct"` skips the still and generates from the prompt with
`text_to_video`. Set it with `edit_storyboard`, or pass `mode` to
`render_storyboard_clips` to override every selected shot for one call.
`render_storyboard_stills` skips direct shots unless they are named in
`targets`.

Keyframe stays the default because it is what makes a board affordable and
coherent: a still is the cheap unit to iterate on and the anchor that holds a
character, a palette and a lighting setup steady across shots. Direct earns its
place on two shapes. First-frame conditioning biases the sampler toward the
reference appearance, so a heavy-motion shot comes out stiffer than the same
model's `text_to_video`. And the native-audio models (synced dialogue, diegetic
sound) are weakest on their image path. A direct shot's prompt therefore carries
the framing and the board style too, since no still carries them in.

The prompts, entity seasoning, and shot → timeline
mapping are the editor's own (`entitiesForShot` in `@nodetool-ai/protocol`,
`buildStoryboardTimeline` in `@nodetool-ai/timeline`), so a headless render
matches one done in the UI. Code:
`packages/agents/src/capabilities/storyboards.ts`. The `ui_storyboard_*`
tools remain the path when the board is open in a browser and the user should
watch it fill in.

### Shipped example storyboards

Boards ship the way workflows and apps do — a file on disk, read without a
user, installed into a library with one insert. The bundles are
`packages/base-nodes/nodetool/examples/storyboards/<slug>.storyboard.json`
(the `storyboards` sibling of the example workflows, which is where
`exampleStoryboardsDir` looks by default in the monorepo, the packaged
backend, and the server image). `storyboards.examples` lists them and
`storyboards.installExample` installs one; the web offers them under
**Examples → Storyboards** and **New → New storyboard…**.

Each shot includes its direction and a rendered still. The boards ship without
video clips. The media are `package://` assets under
`assets/nodetool-base/storyboards/<slug>/`, so one copy on disk serves every
user and an install writes no bytes.

`node scripts/build-example-storyboards.mjs` builds them from
`scripts/example-storyboards/boards.mjs` and preserves the checked-in stills.
The stills were rendered through the NodeTool CLI, then resized to 1280×720
JPEGs for shipping. To render a new shot, run
`npm run dev:nodetool -- generate atlascloud bytedance/seedream-v4.5 "<shot prompt>" --aspect-ratio 16:9 -o <shot>.jpg`.
`--draw-stills` draws a vector fallback from the spec when no image provider is
available. Add
`--check` for the CI shape (bundles unchanged, every named media file
present), or `--board <slug>` for one.
`npm run validate:examples` checks each shipped board's shot text and that
every still it names is on disk, and
`scripts/verify-backend-bundle.mjs` checks the same files were staged into the
packaged bundle.

### Shipped compositions

A composition is a group clip with parameters, stored as a JSON asset carrying
`metadata.nodetool_composition` the way entities carry their marker. Six ship
with the product in `packages/base-nodes/nodetool/examples/compositions/`
(title card, lower third, caption bar, callout, end card, logo sting), built
from the spec in `scripts/example-compositions/compositions.mjs` by
`node scripts/build-example-compositions.mjs` (`--check` fails when a bundle
drifts from its spec). The directory is registered in
`PACKAGE_RUNTIME_ASSETS`, so the backend bundle stages it and the verifier
checks it. Agents reach them through `list_compositions`, `get_composition`,
`save_composition` (extract a group from a saved timeline), `delete_composition`
and the `edit_timeline` op `insert_composition`; the pure
`instantiateComposition`/`extractComposition` live in
`packages/timeline/src/composition.ts`.

### Shipped recipes

A recipe is a named outcome, the shipped example app that reaches it, and the
ordered example workflows that app is made of — "one packshot per SKU becomes
the whole channel set", four to six shipped workflows deep. The manifests are
`packages/base-nodes/nodetool/examples/recipes/<slug>.recipe.json` (the
`recipes` sibling of the example workflows, where `exampleRecipesDir` looks by
default in the monorepo, the packaged backend, and the server image). They hold
no graphs and no app documents: each step names a shipped example and each
entry in `apps` a shipped bundle in
`packages/base-nodes/nodetool/examples/apps/`, and `listExampleRecipes`
(`packages/websocket/src/lib/example-recipes.ts`) resolves both against what
the install actually ships, reading each step's node count, thumbnail and
models out of the graph. A recipe with a step or an app that no longer resolves
is dropped from the listing rather than half-offered.

The first entry in `apps` is the one built for that chain and binds every
workflow the chain names — `tests/example-recipes.test.ts` fails when it stops
covering the steps. Any entries after it cover part of the chain and are worth
having anyway.

`workflows.recipes` serves them; the web app shows them above the gallery on
**Examples**, where the card's primary action installs the recipe's app
(`POST /api/applications/examples/:slug/install`, which also creates the
workflows it binds), a step opens that example as a workflow, and "Add all"
copies the whole chain into the library as graphs. The site builds its
`/recipes` pages and the downloadable `.nodetool` bundles from the same manifests
(`marketing/scripts/generate-recipes.mjs`, with the sample renders and page
order in `marketing/scripts/recipes.mjs`), so the page and the product name one
list of workflows. The `recipes` harness is the gate on that: its selfcheck runs
the resolver's suite (`packages/websocket/tests/example-recipes.test.ts`) and
the site generator in `--check` mode, and it fires on any diff touching a
manifest, the resolver, the Examples listing, or the recipe pages.
`npm run validate:examples` also checks every step, alternative and hero
resolves, and `scripts/verify-backend-bundle.mjs` checks the manifests and the
examples they name were staged into the packaged bundle.

### graph-resource fixtures

The nodes that put an approved storyboard, script, timeline or entity into a
graph (`nodetool.storyboard.*`, `nodetool.entity.*`, `nodetool.script.*`,
`nodetool.timeline.*`, `nodetool.game.*`) are only interesting when they are
wired together, and every graph that wires them reads documents a person
approved and spends money on renders. This harness runs them anyway.

```bash
npm run fixtures:graph-resources        # all of them
node scripts/graph-resources-fixtures.mjs e1 --keep   # one, keeping the scratch install
```

`scripts/graph-resources-fixtures.mjs` builds a scratch install — its own
`DB_PATH` and `ASSET_FOLDER` under a temp directory, `NODETOOL_ENABLE_FAKE_PROVIDER=1`
— and seeds it with the world the graphs read: a template board with a
`Product` prop entity and a style entity, the approved cut behind it carrying a
`{{name}} — {{price}}` overlay on its own track, a b-roll board whose stills are
stored assets, and a 16:9 launch cut. Then it runs each graph in
`packages/cli-workflow/fixtures/graph-resources/` through `nodetool debug` and reads the
result back out of the database. The fixtures are the shipped examples with the
generators swapped for `nodetool.fake.*` and the board's models set to the
`fake` provider, so a run costs nothing and needs no key.

Three claims a green run alone would not make:

| Fixture | What it asserts |
|---|---|
| `per-sku-ad-factory.fake.json` | The exported sequence carries the overlay with both placeholders replaced — so the template's cut survived recast, render and assembly, and `FillTimelineText` reached the clip that inherited it. |
| `topdown-native-asset-pack.fake.json` | Every top-down slot receives a staged asset binding and content-addressed path. |
| `three-ratios.fake.json` | Both retargets are new rows naming the source as their template, and every clip keeps the name, start and duration the approved cut gave it. |

The verdict comes from the debug bundle, not the exit code: a graph carrying a
sandboxed `nodetool.code.Code` node has been seen to exit 0 and write no bundle
after a node failed, so a missing bundle is a failure here.

Two shapes the fixtures deliberately do not have, both because of defects
outside this harness:

- **No `Localized Explainer` fixture.** `nodetool.script.*` needs the
  `getScript` / `createScript` / `updateScript` model interfaces, and those are
  wired only in `packages/websocket/src/session/model-interfaces.ts` — not in
  `documentModelInterfaces()`, which is what the CLI installs. Every script node
  fails under `nodetool debug` with "ProcessingContext model interface
  'getScript' is not configured".

The pure half of the harness is the derivation suites — `packages/storyboard`,
`packages/timeline`'s `derive`, protocol's `script-fill` and
`game-slot-prompt`, `packages/game-nodes`, and the node suites in
`core-nodes` and `video-nodes`. `nodetool harness gate` runs both halves on any
diff touching `packages/storyboard/`, `packages/game-nodes/`, the derivation
sources, the node files, the four shipped examples or the fixtures themselves.

### 3D scene tools (no editor, no browser)

An agent builds and fixes a 3D model without an editor open:
**`list_model3ds`** finds the `.glb`/`.gltf` assets, **`create_model3d`** makes
one holding an empty glTF scene (optionally applying operations in the same
call), **`get_model3d`** lists every object with its transform, visibility and
material color plus the scene's world-space bounds, **`edit_model3d`** runs the
`ui_3d_*` verbs — add and delete primitives, lights, blockout figures,
cameras and other library models, set transforms, rename, show and hide, recolor, pose a figure, aim a
camera, select — against the stored document and saves it back
over the same asset, **`validate_model3d`** checks a document statically,
and **`render_model3d`** renders one through headless Blender and stores the
PNG.

The operations, the units (Euler degrees, CSS hex) and the "uuid or name"
addressing live in `@nodetool-ai/model3d`, shared with the browser editor, so a
model built headlessly opens there unchanged and an edit touches only the nodes
it names — an imported model keeps its meshes, textures, skins and animations.
Object ids are stamped into `node.extras.nodetool_id`, because glTF addresses
nodes by array index and a delete renumbers them.

A blockout set is built with the same operations. `add_object` with kind
`figure` adds a jointed mannequin (`body`, `pose`, `height`, `entityId`,
`label`) that `get_model3d` lists as one object of type `Figure`, and
`set_figure` changes its preset. `pose_figure` sets its humanoid bones, a
look point and arm aim points, and `key_figure_pose` keys them over time as a
glTF animation. Kind `camera` adds a named perspective camera
(`position`, `lookAt`, `fovDeg`) that a `model3d` clip selects with
`sceneCameraName`, and `set_camera` re-aims it. The figure geometry and poses
are in `packages/model3d/src/figure.ts`.

The viewport has no headless equivalent: `ui_3d_frame_scene` and
`ui_3d_capture_view` need a WebGL context, and `get_model3d`'s bounds are what
answers "how big is this and where is it" without one. Implementations:
`packages/agents/src/capabilities/model3d.ts`. The `ui_3d_*` tools remain the
path when the model is open in a browser.

### Native game pipeline (templates, staging, playtest, web build)

A built-in game has one mutable draft and immutable published revisions in a project workspace. The
`@nodetool-ai/game-runtime` package validates and simulates it at a fixed tick
rate. Legacy 2D uses WebGPU quads or Canvas 2D. Explicit schema version 3 games
use Rapier WASM physics and Three.js WebGL2. Both starter templates run with
placeholder geometry before media generation. Captures use the selected
renderer and standalone builds include the runtime and verified media.

`create_native_game {project_id, name, dimension: "3d"}` starts an exploration
blockout. The editor provides orbit and fly cameras, picking, transform gizmos,
snapping, diagnostic overlays, script editing and draft undo. Play pins a cloned
draft. Existing script source edits compile during play, preserving tick and
script state. Invalid edits retain the previous source and report a Console
error. Other edits require **Restart from tick 0**. `playtest_native_game` accepts
recorded analog `axes` and `look`, spatial and grounded assertions, and snapshot
replay checks. `autoplay_native_game` returns an unsupported diagnostic for 3D.
Use a recorded route to verify its completion.

`generate_game_asset` imports owned GLB or glTF models and stages normalized GLB
candidates. Dependencies must come from the owned workspace. Models and prepared
colliders require explicit installation with the draft timestamp. Captures return
committed simulation hashes and projected bounds. The renderer package's tests
exercise skinning, shadows, context recovery, disposal and a closed-network
standalone completion route. Desktop capture uses Playwright, which the Package
Manager installs. A build without it reports unavailable capture capability.
See the [3D design](https://github.com/nodetool-ai/nodetool/blob/main/docs/plans/native-game-3d-upgrade.md) and
[runtime contract](https://github.com/nodetool-ai/nodetool/blob/main/packages/game-runtime/README.md).

The `nodetool.game.*` nodes retain asset checks. `LoadGameTemplate` lists native
asset slots. `SlotPrompt` prepares a request for one slot. `SpriteSheet`,
`Tileset`, `SeamlessImage`, `SoundEffect`, and `MusicLoop` check generated media.
`StageGameAssets` validates the fills and writes content-addressed candidates to
the project workspace. Staging does not alter a published game revision.
`install_native_game_asset` installs a selected candidate binding into the draft
with a draft timestamp check. Existing scene and behavior edits remain in place.
`browse_native_game_assets` lists the draft's assets with where each is used,
its prefabs and scenes, the staged candidates, and each slot's generation
prompt. With `digest` and `slot` it returns an installable binding for one
candidate. The editor's Assets panel calls the same catalog and filter. Tests:
`packages/agents/tests/capabilities-game-asset-browser.test.ts` and
`packages/websocket/tests/trpc-game-asset-browser.test.ts`.

Agents can build a complete document with `@nodetool-ai/sandbox-game` and save
it through `edit_native_game`'s atomic `set_document` op. The builder supplies
entities, scripts, asset registration, and tile and arc helpers.
Retained construction adds hermetic preview/apply, typed parameters, prefab
relationships, property overrides and deleted-instance suppression. See
[Retained game construction](game-retained-authoring.md).
`list_example_games`, `get_example_game`, and `install_example_game` expose
the shipped benchmarks and copy their verified assets into an owned project.
`generate_game_asset` prepares aligned sprite sheets, terrain edge variants,
and packed grade LUTs. It also generates sound through sound-effect nodes and
imports TTF/OTF fonts.

`autoplay_native_game` steers standard controls to target contacts or an
observed win and returns a replayable route and level stats. Its search is
bounded. A stalled search is inconclusive. `playtest_native_game` accepts up to
18,000 ticks and can assert engine wins or scripted victory events.
`capture_native_game_frame` supplies images for review against the locked
`game-direction` spec. Schema validation and a successful route do not measure
visual quality. Publishing the draft
with `publish_native_game` creates a revision when the user asks. The web Game
tab supplies direct editing, play, pause, step, reset, a scene tree, and draft
review. The
[`nodetool game` CLI](cli.md#nodetool-game) validates, simulates, captures, and
builds a standalone web player. Run `nodetool game smoke <directory>` after
export to render 300 scripted frames in Chromium and check errors, missing
assets, and tick progress. The `game-flow` selfcheck includes the smoke suite.
`nodetool game preview <game_file>` serves the same web player for a person to
play on a host with no display, and rebuilds it when the file changes.
A legacy export node reports a migration
diagnostic; external-engine scene behavior requires manual reconstruction.

### Native C++ browser export selfcheck

`node scripts/check-native-game-browser.mjs` checks the installed native browser
profile after the pinned WebAssembly build and package builds. It requires
nonempty fixture discovery and exact generated player/worker identity. It runs
the same authored fixtures against the native worker and WebAssembly, with exact
discrete state and numeric tolerances of absolute `1e-5` and relative `1e-6`.
`--native-worker` selects the executable, defaulting to the configured worker or
`native/game/build/game-worker`. It then runs real module workers, IndexedDB saves
and recorded loaded responses, then packs
and unpacks the runtime packages and serves exported 2D and 3D games as static
files. Missing or altered runtime files fail. The request set must remain inside
the exported inventory. Restart transitions must keep advancing rendered frames.

The check also runs CLI and agent authoring tests with the browser profile
enabled. Their sequence rejects faulty source, accepts a correction, reopens the
saved game, verifies assertions and replay, then exports through the shipped tool.
An installation without the browser capability fails explicitly.

Pass `--native-player /path/to/game-player` to compare both dimensions against the
installed Qt player. CI supplies that argument and the software graphics setup.
Screenshots and measurement reports use the configured temporary directory.
Software results establish correctness and cannot satisfy a hardware frame budget.
Build the browser profile with
`node native/game/browser/build.mjs --sdk /path/to/emsdk --build-dir /path/to/browser-build --output-dir packages/game-renderer/dist`,
then run `npm run build:packages` before the selfcheck. Export flags are documented
under [`nodetool game`](cli.md#nodetool-game).

### Native game performance (`game bench`, `game capture`, `game perf`)

Three commands give an agent a pass or fail number for a game's cost. Each
takes `--fail-on-budget` and exits 1 on an overrun of the document's
`performance.budgets`, with defaults for any budget left out. Full flags are in
[`nodetool game`](cli.md#nodetool-game).

| Command | Measures | Budget it enforces |
|---|---|---|
| `nodetool game bench <file> --inputs route.json` | Headless tick time, script time, per-system time, allocations | `tickMs` p95 (default 4 ms) |
| `nodetool game capture <file> --ticks N --json` | One 3D frame's draw calls, triangles, particles, programs | `drawCalls`, `triangles`, `particles` |
| `nodetool game perf <file> --inputs route.json --seconds 10` | Exported play in Chromium on the GPU: frame time, fps, draw calls, triangles, program growth | `frameMs` p95 (default 16.6 ms), counts, zero program growth |

A route is a JSON array of input frames. `bench` feeds it from tick 0. `perf`
replays it with the player's `advance`, then resumes live play, so the measured
window is the state the route reached and not the idle start screen.
`packages/game-runtime/bench/ridgeline-route.json` is a take-off and climb for
RIDGELINE. `perf` runs uncapped frames by default. Its `frameMs` is the time
between rendered frames, and steady play must add no shader programs: growth
means a material changes its program variant each frame. `--software` lets the
command run without a GPU, but its times say nothing about real hardware.

The engine audit and the three.js rules behind these budgets are in
[the engine audit](research/native-game-engine-perf-audit.md) and
[the three.js rules](research/threejs-game-performance.md). The `game-perf`
selfcheck runs the bench, capture budget and perf suites, which include a
deliberately slow player that each failing exit must catch.

### Game flow (guided design and asset graph)

The Game entry opens a guided flow: idea, design, review, look, then build.
Its document is a workflow row carrying `settings.game`, the same record the
headless capabilities use. `design_game` writes a reviewed game design to
workflow settings, and `build_game` creates or selects a game in the
workflow's project and stages a generation graph. The web flow
(`web/src/components/setup/game/`) designs with the same prompt and parser,
then builds without a graph. For the top-down template it generates a level
with `createAdventureGame` (`packages/game-runtime/src/adventure.ts`): rooms
and corridors, gems, enemies, hazards, a locked exit, health, and win and lose
rules, sized by the design's `layout`. It records the game's id on the
workflow, generates each image slot through `games.generateAsset` with the
chosen style and image model, and generates the music slot when a music model
answers. `bindAdventureArt` then points the sprites, animation clips and wall
tiles at the generated frames. Sound effect slots keep the template's built-in
effects. The built-in templates and their manifests live in
`packages/protocol/src/native-game-templates.ts`, and the inspiration chips for
them in `NATIVE_GAME_INSPIRATION_CHIPS`. The pure design, prompt, and
graph placement contracts live in `packages/protocol/src/game-design.ts`,
`game-flow-prompt.ts`, and `game-graph.ts`. Re-running the graph produces asset
candidates; it does not overwrite a published game.

The `game-flow` harness covers those protocol contracts, node registration,
native staging, agent capabilities, persistence, simulation, and renderer
behavior. `npm run fixtures:graph-resources` runs the platformer asset graph
with fake generators and checks that every declared slot gets a staged binding
and path with a content digest. It does not call a media provider.

### Entity library tools (no browser)

The reusable production entities — characters, locations, styles, props — are
image assets carrying a marker under `metadata.nodetool_entity`.
**`list_entities`** lists them (filtered by kind or text), **`get_entity`**
reads one in full, and **`apply_entities`** pastes their descriptors into a
prompt and returns the reference-image asset ids to pass to an image model.
**`create_entity`** tags one of the caller's image assets as an entity (the
same marker write the browser's Save Entity does; generate or save the image
first), **`update_entity`** changes an existing entity's fields — or the
picture it shows, via `asset_id` — and **`delete_entity`** untags one (marker
cleared, asset kept). Swapping the picture writes `reference_asset_id` onto the
marker instead of moving the marker to the other asset, so the entity keeps the
id boards and scripts cast it by; `asset_id: null` puts it back on its own
bytes. The browser's entity editor writes the same field.

The injection rule is `injectEntities` in `@nodetool-ai/protocol`, shared with
the browser's `ui_entity_apply` and the Director node: with explicit
`entity_ids` exactly those apply, otherwise the entities whose name appears in
the text (all of them when the text is empty). An id that resolves to nothing
comes back in `missing_entity_ids` — otherwise the prompt returns unseasoned
and looks fine. Implementations:
`packages/agents/src/capabilities/entities.ts`.

### Media analysis tools (no model)

`understand_video` asks a model what a clip is about. These five measure what
it **is**, and an agent could not get at any of it before without shelling out
to `ffprobe` and parsing text.

| Tool | Answers |
|---|---|
| `analyze_audio` | Duration, sample rate, channels, codec; EBU R128 integrated loudness and loudness range, peak/RMS dBFS, crest factor, clipped samples, DC offset; an RMS/peak envelope over time with the loudest and quietest moments |
| `analyze_audio_spectrum` | Ten named octave bands (sub_bass → air) with each one's share of the energy, the dominant frequency, and spectral centroid/rolloff/flatness/bandwidth averaged and as a series |
| `detect_audio_events` | Silence and sounding segments, onset times, tempo in BPM with a confidence |
| `analyze_video` | Duration, resolution, frame rate, rotation, both codecs; brightness, contrast, saturation and motion per sampled frame; dominant palette; darkest, brightest and busiest moments |
| `detect_video_scenes` | Cut times and per-shot start/end/duration/brightness/motion/palette, plus black-frame and frozen-frame runs |

They take the same reference forms `read_media_bytes` takes — an asset id, an
`asset://` URI, a `/api/storage/` key, a URL, a `data:` URI — and a video's
soundtrack is a valid `analyze_audio` target, so a clip needs no demux first.

**Container metadata is read with Mediabunny** (pure JS). On Node, audio PCM
and video frame decoding go through `@nodetool-ai/runtime/media`, which needs
the `ffmpeg` CLI (`PATH` or `NODETOOL_FFMPEG_PATH`).
`nodetool.audio.GetAudioInfo` is the contrast: it sniffs magic bytes, and
reports a duration only for WAV.

Loudness follows ITU-R BS.1770-4 with EBU Tech 3342 for the range, K-weighted
at the file's own sample rate rather than through 48 kHz coefficients — so
`packages/agents/tests/audio-dsp.test.ts` can pin the scale's own anchor, a
1 kHz sine at -20 dBFS on two channels reading -20.0 LUFS. Cuts are decided
from the luma histogram, not from a pixel difference, so a whip pan inside one
shot does not read as an edit.

Two things the answers say about themselves rather than leaving to be assumed.
Every series is decimated to a point budget and every decode stops at a
duration cap, both reported (`decimated`, `truncated`). And `tempo.reliable`
is false unless the novelty curve carried at least four onsets and the
autocorrelation actually found a period — speech and room tone otherwise
produce a confident-looking BPM from nothing.

The math is pure and lives apart from the capability:
`packages/agents/src/analysis/audio-dsp.ts` (FFT, spectral features, K-weighted
gated loudness, silence) with onsets and tempo in
`packages/timeline/src/audioOnsets.ts`, and `video-frames.ts` (per-frame
statistics, histograms, motion, palettes, cuts), both tested on signals whose
answers are known analytically. `media-decode.ts` is the Mediabunny seam.

### Live browser tools (your own signed-in Chrome)

The `browser_*` capabilities drive one real Chrome page action by action —
`browser_view` (URL, title, indexed interactive elements, screenshot),
`browser_navigate`, `browser_click`, `browser_input_text`, `browser_press_key`,
`browser_select_option`, `browser_move_mouse`, `browser_scroll`,
`browser_console_exec`, `browser_console_view`, `browser_capture_media`,
`browser_upload_asset`, `browser_restart`, `browser_status`. Element indexes
are rebuilt on every view, so a caller views before it acts on an index.

The page is either a headless Chrome the process launched or, through the
**Chrome extension** relay (native messaging host and a local socket), the tab the user is already
signed in to — cookies, sessions and 2FA in place, which is what makes
Midjourney, Sora and the rest reachable at all. The action loop is the same
either way, so only two capabilities mention transports: `browser_status`
reports the one in force (and whether an extension is actually attached, so an
agent learns that before spending a 30-second attach timeout), and
`browser_restart` changes it.

The action loop is its own package, **`@nodetool-ai/browser`** — `CdpPage`,
the session, media capture, file upload, and the extension transport — and it
knows nothing about agents, nodes, assets or workflows: inputs are plain
values, a screenshot comes back as base64. The capability module
(`packages/agents/src/capabilities/browser.ts`) imports it directly and owns
the half that needs a `ProcessingContext`, turning those bytes into an asset
reference and an asset id into bytes. That split is what lets the capabilities
and the `lib.browser.Screenshot` node share one implementation. One session
exists per process and every caller shares it — which is why the cloud profile
drops them all (`packages/agents/src/browser-gate.ts`): one shared page
across tenants is a single-tenant shape, and the node catalog already agreed by
leaving `lib.browser` out of `CLOUD_NODE_NAMESPACES`. Extension setup, the wire
protocol and its limits: [docs/chrome-extension.md](chrome-extension.md).

### Code authoring tools (no workflow, no browser)

An agent writes, checks, and debugs a `nodetool.code.Code` body without
authoring a workflow: **`validate_code`** runs the same static check the
workflow validator runs (syntax, imports against the installed catalog,
undefined names, undeclared `inputs.*` reads, outputs unset on a return path),
**`run_code`** executes a body in the QuickJS sandbox with given inputs and
returns outputs, logs, and error (`yield` bodies return the collected
`streamed` items), and **`test_code`** grades a case list — inputs plus
expected outputs per case — as the regression check after an edit.

Execution matches the Code node: the body-shaping rules (implicit return,
`yield` collection, output normalization) live in `@nodetool-ai/node-sdk`
(`code-body.ts`), shared with `packages/code-nodes`, so a body that passes the
harness runs the same way inside a workflow. Harness runs are hermetic: no node
toolbelt, and only the secrets a call names in `secrets` are readable. These
are not a second CodeAct surface — `execute_code` remains how an agent acts;
this harness authors *node* code. Implementations:
`packages/agents/src/capabilities/code.ts`. In the editor, the Code node's
assistant dialog (code editor + chat side panel, `ui_code_*` tools) drives the
same loop while the user watches.

### nodetool node run (Single-Node Harness)

Runs one node in isolation — instantiate it, feed it a property bag, print what
it emits — without authoring a whole workflow. `--no-secrets` skips the DB for a
hermetic run.

```bash
npm run dev:nodetool -- node run nodetool.text.Concat --props '{"a":"hi ","b":"there"}'
npm run dev:nodetool -- node run <type> --props '{...}' --no-secrets   # hermetic, no DB
npm run dev:nodetool -- node run <type> --props '{...}' --json
```

### nodetool generate (Media Generation)

Generate an image from any registered provider straight to a file — no workflow.
Positional `<provider> <model> <prompt>`, with lenient name matching (`fal-ai` →
`fal_ai`, `flux-schnell` → `fal-ai/flux/schnell` via the provider's model
manifest). Currently covers text-to-image (and image-to-image with `--image`).
Resolves the provider key from the secret store or env (e.g. `FAL_API_KEY`).

```bash
npm run dev:nodetool -- generate fal_ai flux-schnell "a red fox in snow" -o fox.png
npm run dev:nodetool -- generate fal_ai flux-schnell "a logo" --aspect-ratio 1:1 -n 4
npm run dev:nodetool -- generate fal_ai flux-dev "restyle this" --image in.png --strength 0.6
npm run dev:nodetool -- generate fal_ai --list-models              # discover model ids
npm run dev:nodetool -- generate fal_ai flux-schnell "..." --json  # machine-readable
```

### nodetool presets

Browse, compile and eject the generation presets in `@nodetool-ai/presets`
without a workflow, a browser or a provider call. Every command prints JSON.
The compile is the same one `generate_media`, the storyboard renders and the
agent tools run, so a prompt printed here is the prompt a provider receives.
The command lives in `packages/cli-models`. The concepts, the schema and how to
write a preset are in [Presets](presets.md).

```bash
npm run dev:nodetool -- presets list --kind camera --mode video --family kling
npm run dev:nodetool -- presets show camera.dolly-zoom
npm run dev:nodetool -- presets compile camera.dolly-zoom camera.handheld --model <model id> --mode image_to_video --prompt "a red fox"
npm run dev:nodetool -- presets eject camera.dolly-zoom --provider <provider> --model <model id> --out graph.json
```

`compile` takes up to three ids and prints `{ prompt, params, applied, warnings }`.
A non-empty `warnings` array means a preset has no fragment for the model's family
and used `default`. An unknown id, an unsupported mode or a stack that breaks the
slot and conflict rules fails with the reason. `--provider nodetool`
resolves a NodeTool delegate model to its underlying model before the family is
chosen. `eject` writes the graph that the web's **Open as workflow** creates.

The agent-facing form is `list_presets`, `get_preset` and `compile_presets`, and
`preset_ids` on `generate_image`, `edit_image`, `generate_video` and
`animate_image`.

Two selfchecks cover the catalogue:

| Selfcheck | What it runs | Fails on |
|---|---|---|
| `preset-compilation` | `compile-all` in `packages/presets` | A preset that compiles to an empty prompt in any mode for any model family |
| `preset-ejection` | `preset-ejection` in `packages/cli-execution`, a suite-only check (add `--include-suites` to the gate) | An ejected graph that fails `nodetool validate` |

The gate selects them from the **Generation presets** surface when a file under
`packages/presets/`, the `Effects Gallery.json` template or
`scripts/presets/sync-effects-template.mjs` changes. Previews are rendered by
hand with the scripts in [scripts/presets/README.md](https://github.com/nodetool-ai/nodetool/blob/main/scripts/presets/README.md)
and are not a selfcheck.

### nodetool eval (Agent Evaluation Suites)

Runs the graph authoring eval suite (`authorGraph` over the typed DSL pack)
against any registered provider and reports metrics: success rate, expectation
score, one-shot rate (graphs delivered in the first authoring round), authoring
rounds (`execute_code` actions), tool calls, duration, and cost. Cases and
expectations live in `packages/agents/src/evals/`.

```bash
npm run dev:nodetool -- eval graph-planner --list                     # show cases
npm run dev:nodetool -- eval graph-planner -p anthropic -m claude-sonnet-5
npm run dev:nodetool -- eval graph-planner -p ollama -m qwen-3.5:4b --cases summarize,branch-both-paths
npm run dev:nodetool -- eval graph-planner -p openai -m gpt-5.4-mini --json --out report.json
npm run dev:nodetool -- eval graph-planner -p anthropic -m ... --min-success 0.8   # non-zero exit below threshold
```

**Running a suite from CI.** The suites that drive a model run **on request**:
`.github/workflows/agent-eval.yml` is `workflow_dispatch` only, with inputs for
the suites, the provider, the model, the cases, and a floor that overrides every
suite's default for that run. Each suite carries a default floor recorded in the
workflow next to the reason for the number; the run uploads each suite's JSON
and renders one table across all of them. It reports — it opens no PR, is not a
required check, and starts on nobody's schedule, because a model run costs money
and varies enough that an automatic red would as often mean an average night as
a regression.

Two flags exist for the free half. `nodetool eval <suite> --list` marks the
cases that need no API key and no network, and `--keyless` runs exactly those,
asking the suite rather than naming ids (a suite with none refuses the flag).
`--min-cases <n>` fails a run that examined fewer cases than that — the failure
a success rate cannot express, since a suite reports 0 over an empty set and
100% over the survivors of a set that shrank.

**No API key? Use the Claude Agent provider.** In keyless environments —
Claude Code on the web, CI sandboxes — the `claude_agent_sdk` provider runs
every eval suite on the session's own Claude credentials, no secret store
needed. In the web sandbox (uid=0) set `IS_SANDBOX=1` so the nested CLI
accepts the permission bypass:

```bash
IS_SANDBOX=1 npm run dev:nodetool -- eval graph-planner -p claude_agent_sdk -m claude-sonnet-5
```

Details on env stripping and the uid=0 blocker:
[docs/AGENTS.md § Claude Agent provider](https://github.com/nodetool-ai/nodetool/blob/main/docs/AGENTS.md#claude-agent-provider).

A **`graph-e2e`** suite takes the same planner all the way through: it plans a
workflow, executes it on the kernel with the case's inputs, and has an LLM judge
decide whether the outputs achieve the case's goal. A case succeeds only if all
three hold, and that end-to-end rate is what `--min-success` gates on. Two cases
are deterministic (exact string and arithmetic results, judge skipped) and run
without model providers; the rest need one, and cost inference twice — once for
the run, once for the judge.

```bash
npm run dev:nodetool -- eval graph-e2e --list
npm run dev:nodetool -- eval graph-e2e -p anthropic -m claude-sonnet-5
npm run dev:nodetool -- eval graph-e2e -p openai -m gpt-5.4-mini --timeout 600000
```

A **`code-gen`** suite drives `CodePlanner` over the Code-node authoring shapes
(reshape, merge, compute, parse, split, format, validate, seed) and reports
first-pass and post-repair acceptance separately; `--min-success` gates on
post-repair.

```bash
npm run dev:nodetool -- eval code-gen -p anthropic -m claude-sonnet-5
```

The task planner has a suite of its own, scoring the plan without running it:
**`task-planner`** (multi-task DAG quality — parallel width, decomposition
size, tool routing, no synthesis task).

```bash
npm run dev:nodetool -- eval task-planner -p anthropic -m claude-sonnet-5
```

A **`codeact`** suite scores the CodeAct execution mode (steps act by writing
sandboxed JavaScript over the toolbelt instead of JSON tool calls —
[docs/codeact-design.md](codeact-design.md)) on offline instrumented
cases: required tools invoked, action rounds within bounds, result correct.

```bash
npm run dev:nodetool -- eval codeact -p anthropic -m claude-sonnet-5
```

A **`subtask`** suite scores delegation: each of its seven cases hands the
parent an objective it should hand to a `run_subtask` child, and the check is
that the *child* — not the parent — ran the inherited tools. The instrumented
tools record the subtask depth of every call, so "the parent did it itself"
scores differently from "the parent delegated". It also covers subtask count,
recursion depth, error propagation, and whether the delegated result reached
the parent's answer.

```bash
npm run dev:nodetool -- eval subtask --list
npm run dev:nodetool -- eval subtask -p anthropic -m claude-sonnet-5
```

Alongside `graph-planner` (graph authoring) there are fifteen **tool-loop**
suites that drive a real provider through the frontend `ui_*` tool contract against a
headless bridge — no browser — and score the multi-turn tool-calling flow
structurally: `tool-loop` (graph editor), `workflow-escalation`, `script-tools`,
`jsscript-tools`, `sketch-tools`, `timeline-tools`, `storyboard-tools`,
`model3d-tools`, `svg-tools`, `audio-tools`, `app-tools`, `memory-tools`,
`text-document-tools`, `creative-pipeline`, and `game-tools`. Same flags, metrics, and `--min-success` CI gate as `graph-planner`. Details:
[packages/agents/docs/evals.md](https://github.com/nodetool-ai/nodetool/blob/main/packages/agents/docs/evals.md#tool-loop-eval-suites-frontend-ui_-surfaces).

`workflow-escalation` runs the graph tools over objectives that are missing
something only the user can decide — a name, permission to delete, a choice
between two node types — plus an `ask_user` tool wired to a scripted user. Each
case scores both the question the model asked and whether the graph it went on
to build matches the answer, and one case pins every value so that asking at all
is the failure.

```bash
npm run dev:nodetool -- eval timeline-tools --list
npm run dev:nodetool -- eval script-tools -p anthropic -m claude-sonnet-5
npm run dev:nodetool -- eval sketch-tools -p ollama -m qwen-3.5:4b --min-success 0.8
npm run dev:nodetool -- eval workflow-escalation -p anthropic -m claude-sonnet-5
```

An **`app-build`** suite scores `nodetool app build` end to end:
medium-complexity prompts (two operations, a persisted setting, a streaming
output, a gated second step, a condition that hides something) go through
spec → plan → author → check → run → judge, and a case counts as green only
when the build's verdict is ok *and* the delivered bundle has the shape asked
for. It reports the one-shot rate (green with zero repair rounds — the PRD's
north star), the green-within-budget rate that `--min-success` gates on, repair
rounds, cost, and wall clock. Two deterministic cases author from a script over
template graphs, call no provider, and run on every PR in the Quality Gate; the
full suite runs nightly (`.github/workflows/app-build-eval.yml`).

```bash
npm run dev:nodetool -- eval app-build --list
npm run dev:nodetool -- eval app-build -p anthropic -m claude-sonnet-5
# The deterministic cases — no API key needed; the provider is never called.
npm run dev:nodetool -- eval app-build --cases greeting-card,draft-then-publish \
  -p ollama -m none --no-find-model --min-success 1
```

### nodetool jtbd (Jobs To Be Done — the optimization loop)

An eval suite scores a model. A job asks whether the **product** let the agent
get something done, and keeps enough of the run that an outer agent can say what
to change.

A job is one objective taken end to end across whatever surfaces it needs,
stated the way a user would state it ("when I have a scene to shoot, I want it
broken into shots, so I can see the coverage before I spend on renders"), handed
to the agent in the user's own words, and graded on the world it left behind.
No job names a tool: which tool to reach for, in what order, is what is under
test. The worlds are the same headless bridges the `tool-loop` suites drive, so
a job cannot drift from the tool contract those suites pin.

```bash
npm run dev:nodetool -- jtbd list [--json]
npm run dev:nodetool -- jtbd run -p anthropic -m claude-sonnet-5
npm run dev:nodetool -- jtbd run --jobs workflow-from-prompt,timeline-assemble-cut -p openai -m gpt-5.4-mini
npm run dev:nodetool -- jtbd run -p anthropic -m claude-sonnet-5 --min-achieved 0.8
npm run dev:nodetool -- jtbd optimize -p openai -m gpt-5.4-mini   # review the recorded runs
```

`run` writes one bundle per job under `nodetool-debug/jtbd/<job>/`:
`report.json` (transcript, tool calls, outcomes, friction) and `review.md`, the
same thing rendered for a person to read. **The transcript is the point.**
`runToolLoop` used to drain the provider stream and discard every
`ProviderMessageEvent`, so a run recorded which tools fired but never what the
model was told or what it said between calls — enough to score a run, not enough
to diagnose one. It now keeps the whole conversation.

Before any model reviews a run, the pure pass in
`packages/agents/src/jtbd/friction.ts` derives what a transcript decides on its
own, and each signal names an owner. A tool that errored repeatedly, or answered
the same call identically three times, is a **harness** finding — the fix is a
schema or an error string in our code. A run that called no tool at all is a
**prompt** finding. A run that took twice the turns it should have is
**unattributed**, because whether that is a prompt failing to describe the short
path or a tool surface forcing the long one is exactly the judgement a pure pass
cannot make. A rule that guesses confidently sends the fix to the wrong file.

`optimize` is the outer half: it hands one run — the system prompt verbatim,
every assistant turn, every call with its arguments and result — to a *different*
model and asks what one change would make the next run go better. It must name a
target and a change; "improve the prompt" is rejected by the parser. Proposals
land in `proposals.json` next to the run.

**It proposes; it never applies.** Nothing in the loop edits a prompt or a tool.
That is the anti-slop ratchet's posture — it opens a PR, it merges nothing —
and for the same reason: a loop that rewrote its own prompts on a model's say-so
would have no reviewable step between a bad diagnosis and a shipped regression.

Run and review are separate commands because the bundle is the handoff. A run
costs model time; reviewing it is a different model, a different prompt, often a
different day. Splitting them means a bundle can be re-reviewed with a better
optimizer without paying for the runs again, and that a person can read the
transcript before any model proposes anything.

The catalogue's own invariants are tested rather than trusted
(`packages/agents/tests/jtbd-friction.test.ts`): every job states a purpose,
grades at least one outcome, names no tool in its objective, and **fails its own
checks on an untouched world** — a job whose outcomes pass before the agent does
anything is measuring nothing.

### Product-chat jobs and fine-tuning data

`jtbd run` hands a job's tools to the model as native tool calls. The product
never does that. A chat turn with tools runs in CodeAct behind the chat system
prompt, and the browser's `ui_*` tools are called from inside `execute_code`.
`packages/websocket/src/chat-jtbd.ts` runs a job through that real path:

- A `WebSocketClientSession` receives the objective as a `chat_message`.
- The job's headless bridge plays the browser. It is registered as the client
  tool manifest and answers every `tool_call` frame.
- The harness approves every tool and declines every key request, as an
  unattended user would.
- The job's own checks grade the world afterwards.

A job is skipped when one of its tool names is also a server capability,
because the dispatcher would route the call to the server instead of the
bridge.

```bash
npx tsx packages/websocket/scripts/chat-jtbd.ts -p ollama -m gemma4:12b-it-qat \
  --manifest manifest.json --out nodetool-debug/chat-jtbd/gemma.json
```

`packages/websocket/scripts/finetune-data.ts` builds training data on the same
path. It covers the jobs and the `tool-loop` eval cases the chat path can run.
It also generates tasks from seeded families, each with its own starting
document, checks and reference solution. It records each model request and
reply at the wire, and keeps only runs whose checks passed. The training side, its render
and loss-mask rules, and the measurement loop are in
[scripts/finetune/README.md](https://github.com/nodetool-ai/nodetool/blob/main/scripts/finetune/README.md).

### Field-failure evals

`packages/websocket/src/field-evals/` holds failures that recurred in real chat
threads, reduced to cases that run through the same chat turn as
[product-chat jobs](#product-chat-jobs-and-fine-tuning-data): the real system
prompt, skills, CodeAct prelude and server capabilities. Each case carries a
failure code:

| Code | Failure |
|---|---|
| F1 | Invented names: imports, module paths, globals, `ui_*` tools with no editor open |
| F2 | Wrong argument shapes: positional arguments, `title` for `name`, nested ops |
| F3 | Misread result shapes: `.map` on `{ assets, next }` |
| F4 | A declaration that collides with the action prelude |
| F5 | The turn stops before the task is done |
| F6 | Storyboard pipeline order: stills without a model, assembly before rendering |
| F7 | Timeline documents the schema rejects |
| F8 | Dynamic `import()` |

A **replay** case runs the failing action as it was written. It scores 1 when
the action now works, 0.5 when the error names the fix (the case's `guide`),
and 0 otherwise. A **live** case seeds a world, gives a real model the user's
request and grades the world afterwards. It also counts each failed action by
failure code.

```bash
npx tsx packages/websocket/scripts/field-evals.ts --mode replay
npx tsx packages/websocket/scripts/field-evals.ts --mode live -p gemini -m gemini-3.8-flash \
  --fake-media --out nodetool-debug/field-evals/flash.json
npx tsx packages/websocket/scripts/field-evals.ts --dump-context nodetool-debug/field-evals/context
```

`--dump-context` writes the system prompt and tool list a turn sees, for
editing prompts and skills against the cases.
`packages/websocket/tests/field-evals.test.ts` holds each replay case's current
verdict as a floor. Raise a floor when a change improves a case. Strip user
data and secrets from a case before adding it.

### nodetool packs compile (Sandbox npm Modules)

A sandbox pack can declare a guest module by npm dependency name instead of
authoring code (`{"name": ".", "kind": "js", "npm": "js-yaml"}`). This builds
it: esbuild bundles the dependency with pinned resolver conditions and no
externals, a scope-aware scan rejects free references to globals the guest
lacks, and a capability-free QuickJS probe imports the bundle to prove it
initializes. Results are cached by content digest — never by version — under
`<user cache>/nodetool/sandbox-modules`.

```bash
npm run dev:nodetool -- packs compile                  # every installed pack
npm run dev:nodetool -- packs compile --json           # machine-readable report
npm run dev:nodetool -- packs compile --force          # recompile and re-probe
npm run dev:nodetool -- packs compile --pack-search-path <node_modules dir>
```

Everything that stops a module short of admission is a **named skip**, not an
error: `npm-module-builtin-import` (the dependency needs `node:*`),
`npm-module-unresolved`, `npm-module-too-large` (1 MB cap),
`npm-module-forbidden-global`, and `npm-module-probe-failed`. The skips reach
the Package Manager through `packs.sandboxModules` diagnostics.

The server compiles during its own catalog refresh and Electron compiles after
an install, so the command is for a warm cache and for diagnosing one pack. The
CLI's synchronous registry build never compiles: it reads the cache, re-hashing
every recorded input first, and a miss surfaces as `pending-compile` naming this
command. Compiler: `packages/sandbox-compiler`. Design:
[docs/sandbox-package-design.md](sandbox-package-design.md) § Config-only
modules from npm packages.

**Every library the sandbox offers is an importable pack.** There is no library
global — the `data.*` namespace is gone. The packs live in
`packages/sandbox-packs/`, each a package.json manifest plus a SKILL.md, and
every one of them is available out of the box. The current list — which library
each wraps and whether it runs guest-side or host-side — is the table in
[packages/sandbox-packs/README.md](https://github.com/nodetool-ai/nodetool/blob/main/packages/sandbox-packs/README.md); read it
there rather than from a copy that drifts.

**guest** means the compiler bundles the library into QuickJS. **host** means it
runs where the sandbox runs — needed when the library wants Node builtins or a
DOM, when it carries a limit the guest could not enforce on itself (zip's
50 MB inflation cap), or when the code is NodeTool's own and a config-only pack
therefore cannot ship it.

Two packs are authored guest code rather than a library: `-dsl` builds a
workflow graph, `-flow` calls nodes as typed async functions
(docs/dsl-native-flow-design.md). Both are generated from `packages/dsl` and
rebuilt by `npm run build:sandbox-dsl` / `build:sandbox-flow`.

### Native flow: call nodes from sandboxed code

A third way to run nodes, next to `WorkflowRunner` and the graph DSL: guest
code in the QuickJS sandbox calls a node as a typed async function and writes
the control flow in plain JavaScript. `await` is the edge, a variable is the
wire, `Promise.all` is the fan-out — no graph, no edges, no runner.

```js
import "@nodetool-ai/sandbox-nodetool/flow";   // mounts the bridge (body-side, required)
import { concat } from "@nodetool-ai/sandbox-flow/nodetool.text";

const r = await concat({ a: inputs.left, b: inputs.right });
await output("joined", r.output);
```

One module per node namespace, generated by the
same `npm run codegen` pass as the graph DSL and shipped as the
`sandbox-flow` pack. Streaming-output nodes carry `.stream(inputs)` — an
async iterable over cursor calls; early `break` closes the stream and runs
node cleanup. Errors reject the call; `try`/`catch` is the supervisor.

Each call bridges to the host's registry/invoke path through the
`@nodetool-ai/sandbox-nodetool/flow` capability module (`invoke_node`,
`open_node_stream`/`take_node_stream`/`close_node_stream`), so every
invocation passes the per-call permission gate, bills through the invoking
run's `ProcessingContext`, and is bounded by a recursion depth cap of 4 and
16 concurrently open streams per run. v1 limits: streaming *inputs* accept
arrays only (no live guest-produced streams), and the body must import the
capability module itself for the facade to mount — the pack's `SKILL.md`
states both imports.

The host backend is `packages/dsl/src/flow/` (internal; `@nodetool-ai/dsl/flow`
exists for the hidden import, not as a public surface — programs that must
open in the editor, be validated, or run on the server still build a graph).
The capability implementation is `packages/agents/src/capabilities/flow.ts`.
Diffs touching either run the `dsl-native-flow` harness selfcheck via
`nodetool harness gate`. Design and pivot record:
[docs/dsl-native-flow-design.md](dsl-native-flow-design.md).

The `-aws`, `-notion`, `-supabase` and `-twilio` packs are the host
case: they replace the S3, Notion, Supabase and Twilio nodes. Each
builds an authenticated request — `-aws` signs one with SigV4 — and **none of
them sends it**. The guest passes what comes back to its own `fetch`, so the
run's fetch cap and SSRF guard still apply. Credentials
come from `nodetool.secrets.get(name)`, which a Code node can narrow to the
names it declares in its `secrets` property. A host pack's manifest entry is
`{"kind": "host", "host": "<id>"}`, and the id resolves only through NodeTool's
own `SANDBOX_HOST_MODULES` table, which pins the one package allowed to declare
it — a third-party pack can never bring host code. The implementations live in
`packages/agents/src/host-modules/`, with every safety limit inside them.

**Apify is not one of them any more.** A `-apify` pack of exactly this shape
existed and was removed: the request-builder pattern requires the guest to hold
the credential (`nodetool.secrets.get("APIFY_API_TOKEN")`) and to do its own
fetching and polling, which is the wrong trade for a service that runs
third-party code, on third-party machines, against a URL a model chose, and
bills for it. Apify is now a **capability module**
(`@nodetool-ai/sandbox-nodetool/apify`): the token never leaves the host, every
actor passes an allowlist and a session budget, actor inputs are SSRF-screened,
cancellation aborts the remote run, and files it produces become NodeTool
assets. See [Integration Tools](developer/integration-tools.md#apify).

**SerpAPI is a capability module** (`@nodetool-ai/sandbox-nodetool/serpapi`),
and the engine list is discovered rather than declared. SerpAPI is one endpoint
whose `engine` parameter selects which of ~120 contracts applies — Google and
its verticals, Bing, Baidu, DuckDuckGo, Yandex, Naver, YouTube, Amazon, eBay,
Walmart, Yelp, TripAdvisor, the app stores — so `list_serpapi_engines` and
`get_serpapi_engine_schema` read SerpAPI's own engine table and an engine it
ships tomorrow is callable with no diff here. `serpapi_search` runs any of them;
the key stays on the host, `api_key` and `output` are refused from a caller, and
the parameter bag is checked against the engine's contract before the call —
SerpAPI *ignores* an unknown parameter, so a typo is otherwise a billed search
that answers a different question. `web_search` stays what it is: one query
against whichever `SERP_PROVIDER` this install configured. See
[Integration Tools](developer/integration-tools.md#serpapi).

**Google Workspace is a capability module too**
(`@nodetool-ai/sandbox-nodetool/google`), and the only Drive/Gmail/Docs/Sheets/
Calendar surface — the fourteen `lib.google.*` nodes are gone. It authenticates
with the token the user's Google sign-in returns rather than an API key, which
the host resolves and refreshes; a guest never sees it. Its twenty calls are the
fourteen the nodes made plus six they never offered — get one Drive file, get
one Gmail message, list labels, create a spreadsheet, list calendars, delete an
event — and a missing or revoked credential comes back as `{error}` telling the
user to sign in again. A server with no Google login offers none of
it — see `NODETOOL_GOOGLE_WORKSPACE` in
[docs/configuration.md](configuration.md).

**NodeTool's own settings are a capability module**
(`@nodetool-ai/sandbox-nodetool/settings`, also `nodetool.settings.*`), and the
shape of it is the point: `list_settings`, `get_setting` and `set_setting` cover
ordinary configuration, `list_secrets` reports which credentials this install
holds without their values, and there is **no `set_secret`**. The definitions
come from `settingCatalog()` in `@nodetool-ai/config` — the same table the tRPC
settings router answers `settings.list` from — so the capability knows which
names hold credentials instead of guessing from the name, and refuses to read or
write one. On the cloud profile it applies the router's boundary: the host
groups in `CLOUD_HIDDEN_SETTING_GROUPS` are neither listed, read nor written, and
no value falls back to the server's environment. `set_setting` on a setting the
catalog marks `hostPath` (a program or a path on the server's disk) asks the user
every time, even in `auto`.

Setting a secret goes through a bespoke dialog. `request_secret` takes a name, a
reason and a help URL — never a value. The host sends a `secret_request` frame,
the user types the key into a card in their own client, that client saves it
with its own `settings.secrets.upsert` call, and the answer coming back
(`secret_request_response`) says `saved` or `declined` and nothing else. The
credential therefore never enters the guest, the websocket payload, the chat
transcript, or the model's context; the run learns only that a secret now
exists, and reads it — if at all — through `nodetool.secrets.get` under its own
declared `secretScope`. The dialog is a host capability, not a fallback: a
headless run (a workflow on the kernel, the CLI, an eval) carries no
`CapabilityRun.secretPrompt` and the call is refused by name rather than
quietly writing something nobody approved.

These replaced nodes rather than bridges. `lib.browser.WebFetch`,
`DownloadFile`, `Browser` and `SpiderCrawl` are the `fetch` capability plus
`-html`, and `lib.ocr.*` is `-ocr`. Each was a chain of
near-identical nodes that one script now expresses; only `lib.browser.Screenshot`
(a real page over CDP) and `lib.sqlite.GetDatabasePath` stayed nodes.

These packs are still not workspaces — no host code may import one — so npm
links nothing into `node_modules` and discovery reads them from disk instead:
`packages/sandbox-packs/` in a checkout, and `_sandbox/` next to `server.mjs`
in the packaged desktop app and the Docker image, where `bundle-backend.mjs`
stages every pack in that directory and `verify-backend-bundle.mjs` fails a
build that misses one. `shippedPackSearchPaths()`
(`packages/node-sdk/src/pack-loader.ts`) resolves both, and puts the shipped
root last: a pack of the same name installed through the Package Manager
shadows the copy in the app. Declaring a specifier from a pack this host does
not carry still fails validation with "Install `<pack>`". See
[packages/sandbox-packs/README.md](https://github.com/nodetool-ai/nodetool/blob/main/packages/sandbox-packs/README.md).

### nodetool affected (Changed-File → Workspace Mapping)

Maps changed files (or the git working tree) to the minimal set of workspaces to
rebuild/test: the owning package plus its downstream dependents, and a
`build:packages` only when a decorator package (loads from `dist/`) is affected.
Avoids reflexively running the full 1–2 min build.

Workspaces come from the root `package.json`, not from a scan of `packages/` —
`reliability/harness` is a workspace too, and a scan of one directory reported
every change under it as belonging to nothing. `reliability/journeys/` maps to
the harness that runs it (`EXTRA_WORKSPACE_PATHS` in
`packages/cli-harness/src/affected/affected.ts`).

```bash
npm run dev:nodetool -- affected                       # uses git working-tree changes
npm run dev:nodetool -- affected --base main           # diff against a ref
npm run dev:nodetool -- affected packages/cli-harness/src/commands/affected.ts # explicit files
npm run dev:nodetool -- affected --json
```

### npm run mutate (Mutation Testing for TypeScript)

Mutates one TypeScript site at a time (`<` to `<=`, `&&` to `||`, `true` to
`false`, delete `!`, `?.` to `.`, …), runs the owning package's tests, and
reports each mutant the tests fail to kill. A port of
[unclebob/mutator](https://github.com/unclebob/mutator). Use it to check that
a new test actually pins the behavior it claims to.

```bash
npm run mutate -- packages/kernel/src/graph.ts           # one file
npm run mutate -- --base origin/main packages/kernel/src # functions changed on this branch
npm run mutate -- --scan packages/kernel/src             # list sites, run nothing
npm run test:mutation --workspace=packages/kernel        # the package's configured run
node scripts/mutation-score.mjs --survivors kernel       # survivors from the snapshots
```

- **Tests:** a Vitest package runs `vitest related --run` for the mutated
  file. A mutant is killed when that fails or exceeds ten times the baseline
  duration.
- **Coverage:** sites on lines the package's V8 coverage run never hits are
  reported as uncovered and skipped. `--no-coverage` runs them too.
- **Snapshots:** `.metrics/mutate/<namespace>.json` records each function's
  hash and each outcome, so a rerun only retries survivors and functions whose
  text changed.
- **Isolation:** mutants run in overlays under `target/mutation-workers`, one
  per core, each holding a copy of the package. The checkout is never edited.
- **Exit codes:** `0` all killed, `2` baseline failed, `3` a mutant survived.
  Details: [packages/mutator/README.md](https://github.com/nodetool-ai/nodetool/blob/main/packages/mutator/README.md).

### npm run probe:providers (Provider Contract Probes)

Asks OpenAI, Gemini, fal, KIE and, where one is installed, a local acestep.cpp
`ace-server` for one real response each and decodes it with the same production
decoder a run uses. A cassette proves NodeTool still handles
a response a provider gave us *once*; it cannot notice that the provider changed
the response today.

```bash
npm run probe:providers                      # one request per provider, keys from env
npm run probe:providers -- --json --out report.json
npm run probe:providers -- --only openai.chat-completion
npm run probe:providers -- --strict-network  # also fail on an unreachable provider
```

The offline half needs no key and runs on every diff touching
`packages/runtime/src/providers/`: each manifest entry decodes a checked-in raw
HTTP response fixture, and every declared required field is deleted once to
prove the check can fail
(`npm run test --workspace=packages/runtime -- provider-contract-probes`).

**Network failures are reported apart from schema failures.** No body reaching
the decoder (DNS, timeout, 5xx, an HTML gateway page) is a network failure and
does not fail the nightly job; a response that no longer decodes is a schema
failure and does. Budget: one request and USD 0.05 per provider per run,
enforced by the runner. Retained artifacts hold response *shapes* and redacted
messages, never a body — no credential, prompt, request id, or signed URL
survives. Manifest:
`packages/runtime/src/providers/contract/probe-manifest.ts`. Details:
[docs/provider-contract-probes.md](provider-contract-probes.md).

The ACE-Step entry, `acestep.unknown-job`, sends one `GET /job` for an id the
server does not hold and decodes the answer with `decodeAceJobStatus`. Run it
alone with `npm run probe:providers -- --only acestep.unknown-job`. It starts
the installed `ace-server` when `ACESTEP_PROBE_URL` is unset and skips where
none is installed. See
[The ace-server probe](provider-contract-probes.md#the-ace-server-probe).

### Music mode (native timeline)

Music mode has two harnesses that need no UI and one that needs a backend.
The design is in [MUSIC-MODE.md](https://github.com/nodetool-ai/nodetool/blob/main/native/timeline/docs/MUSIC-MODE.md).

| Need | Command |
|---|---|
| Render one context bounce window to a WAV | `nodetool-timeline <fixture.json> --music-bounce OUT.wav --kind mix\|dry --track ID --start-frame N --frames N` |
| Check the ACE-Step backend assumptions on a running `ace-server` | `node native/timeline/scripts/acestep-spike.mjs --url http://127.0.0.1:8085 --pid <ace-server pid>` |
| Check how the ace-server answers an unknown job id | `npm run probe:providers -- --only acestep.unknown-job` |
| Time the tracks UI with 32 audio tracks and 500 audio clips | `node native/timeline/scripts/make-ui-fixture.mjs --music` then `nodetool-timeline native/timeline/fixtures/generated/ui-music-32tracks.json --ui-bench --size 1920x1080 --ui-gui-p95 8` |

`--music-bounce` is the headless form of the bounce that Regenerate and Add
instrument send as context. `--kind mix` renders every audible track and
`--kind dry` renders the target track alone. It writes a 48 kHz stereo 32-bit
float WAV and prints `{"frames","kind","trackId","startFrame","problems","peak"}`
as JSON. The exit code is 0 on success, 1 when a voice had no PCM or the file
could not be written, and 2 for bad arguments. The window is counted in 48 kHz
frames, as every music position is.

`acestep-spike.mjs` sends the requests the design depends on to a running
`ace-server` and prints a results table, one row per MM0 exit item. It mirrors
the wire shapes of acestep.cpp at the commit pinned in
`packages/config/src/acestep-runtime.ts` and cites the source lines in its
header. Start the server with both DiT models and `--max-batch 2` first. It
needs models on disk, so CI does not run it.

### GPU worker and self-hosted rollout fixtures

Two keyless harnesses drive the remote-compute packages against fakes of
their external systems. Neither needs a provider key, a GPU, Docker or a
reachable host.

```bash
npm run test --workspace=packages/compute -- provider-lifecycle-harness
npm run test --workspace=packages/deploy -- self-hosted-rollout-harness
```

- **GPU workers (`packages/compute`).** The real `WorkerManager`, the RunPod
  and Vast.ai providers and their HTTP transports run against a stateful fake
  of both APIs, installed as the global `fetch`
  (`src/__tests__/fixtures/fake-provider-api.ts`). Each case provisions a
  worker, polls it to running, then lets `runReaperOnce` pause it at the idle
  window and destroy it at the hard TTL. It asserts the exact provider calls
  and request bodies. Failure cases cover a pod or instance that dies while
  polling: it must be deleted and no instance row written. A call the fake
  does not route is recorded as unexpected and fails the case. The Verda
  provider is not driven by the fake and relies on its unit tests.
- **Self-hosted Docker (`packages/deploy`).** `DockerDeployer.plan()` and
  `apply()` run with the real `SSHConnection`, `DockerRunGenerator` and
  `StateManager` on a temporary `deployment.yaml`. Only the ssh2 transport is
  replaced, through `_setClientCtorForTest`, by a fake host that answers from a
  small simulated Docker state. The cases assert the exact command sequence of
  a first rollout, a redeploy that replaces the old and a legacy container,
  and a rollout whose health probe never passes. A dry run must open no
  connection. The image transfer from a local Docker daemon is not covered.

Both run as selfchecks for diffs under their package.

### Pause points, races and process kills

Crash and race tests for the cloud transfer and the access rules stop code at
a named step. Server code marks the step with `await pausePoint("<step>")`
from `@nodetool-ai/config/pause-points`. Outside a test it returns at once.

- **Races in one process.** `PauseGate` from
  `@nodetool-ai/config/testing/pause-harness` holds every caller that reaches
  the named steps and releases them in an order the test picks
  (`release(step, position)`). `repeatUnordered` runs the same concurrent
  tasks many times with their start order shuffled.
- **Crashes.** `startPausableProcess` starts a child with
  `NODETOOL_PAUSE_AT=<step>`. The child writes `NODETOOL_PAUSED <step>` to
  stderr and blocks. The test kills it with SIGKILL and starts a new process
  on the same database and files. A thrown exception does not stand in for
  the kill, because it runs rollback and cleanup code that a killed process
  never runs. `NODETOOL_PAUSE_AT` is ignored when `NODE_ENV` is `production`.
- **Races between processes.** `startPostgresServer` in
  `packages/models/tests/helpers/postgres-server.ts` runs `initdb` and
  `pg_ctl` on a temporary directory, so two server processes can wait on one
  row lock. PGlite cannot show that, since it runs in one process. The CI
  image installs the `postgresql` package. Elsewhere set
  `NODETOOL_TEST_PG_BIN` to the server's `bin` directory.

Tests: `packages/config/tests/pause-points.test.ts` and
`packages/models/tests/two-process-postgres.test.ts`. Design:
[technical design, Harnesses](https://github.com/nodetool-ai/nodetool/blob/main/docs/plans/native-cloud-sync/technical-design.md#harnesses).

### npm run crap (CRAP Scores for TypeScript)

Scores each TypeScript function with `CRAP = CC² × (1 − coverage)³ + CC`, a
port of [crapper](https://github.com/unclebob/crapper)'s TypeScript rules.
1–5 is low risk, 5–30 is worth a look, and above 30 the function is complex
and under-tested. Use it to find which function to split or test first.

```bash
npm run crap -- --no-coverage --top 20 packages/kernel  # complexity only
npm run crap -- --changed --run-coverage                # working-tree changes, with tests
npm run crap -- --base origin/main --run-coverage --threshold 30   # CI: exit 2 above 30
npm run crap -- --lcov packages/kernel/coverage/lcov.info --json packages/kernel
```

- **Complexity** is 1 plus each `if`, loop, `catch`, `?:`, `case`/`default`,
  `&&`, `||`, `??`, logical assignment, and `?.` token.
- **Entries** are functions not nested in another entry: top-level functions,
  arrow functions, values a call wraps (`const Card = memo(() => …)` is
  `Card`), top-level object-literal members, and every class member. A route
  callback (`app.get("/users", handler)`) is its own entry, `GET /users`.
  Other nested callbacks count toward their enclosing function, so a store
  built inside `create((set) => …)` is one entry, and its score is the sum of
  every action. A component's score likewise includes its inline handlers.
  Move an action or handler to a module-level function to score it alone.
- **Coverage** is LCOV. A function with `BRDA` branch records is scored by
  branches, otherwise by line hits. A function the report leaves out scores
  0%. By default the tool reads `coverage/lcov.info` in each workspace that
  owns an analyzed file. `--run-coverage` first runs that workspace's related
  tests (`vitest related` or `jest --findRelatedTests`) with LCOV output, and
  Vitest writes the report even when a test fails. When several reports cover
  one file, a line or branch counts as covered if any report hit it.
- Coverage lands on `src/` only when tests load the source. A test that
  imports its own package by name resolves to `dist/` and records nothing for
  `src/`. A package whose tests import it by name aliases that name to
  `src/index.ts` in its `vitest.config.ts`.
- Test files, declaration files, and `tests/`, `__tests__/`, `dist/`, and
  `node_modules/` are skipped. Rules are pinned by
  `scripts/__tests__/crap-score.test.mjs`.

### nodetool harness (Registry, Coverage Audit, and the Gate)

The machine-readable inventory behind harness-first engineering
([docs/HARNESS_FIRST.md](HARNESS_FIRST.md)): every headless harness in
the repo, every product surface with the code paths it owns, and which
harnesses cover which surface. An uncovered surface must carry a written gap
note; one without it fails `audit` and the registry test. Shipping a new
surface means adding it to `packages/cli-harness/src/harness/registry.ts` — with its
harness or its debt written down.

`harness list` distinguishes commands available in an installed CLI from
checks that require a NodeTool checkout. Its JSON entries carry
`requiresCheckout`. `gate` requires the checkout's Git metadata, scripts, and
workspace dependencies. Outside a checkout it returns an actionable error.

`gate` makes the registry executable: it maps a diff onto surfaces by path
and runs the selfcheck of every harness covering a touched surface — keyless,
deterministic invocations like `validate:examples`, the Ring 0 reliability
journeys, a shipped-bundle wiring check, the app-build deterministic cases.
The diff selects the checks, not the author. Harnesses that need a target or
key are printed as manual work, never silently skipped. A selfcheck with
`cost: "expensive"` (a Blender render, the packaged-backend bundle) is skipped
by default even when its surface is touched; pass `--expensive` to include it.

```bash
npm run dev:nodetool -- harness list             # every harness + capabilities
npm run dev:nodetool -- harness audit            # surface coverage + documented gaps
npm run dev:nodetool -- harness audit --strict   # exit 1 while any gap remains
npm run dev:nodetool -- harness gate --base main # run the selfchecks this diff demands
npm run dev:nodetool -- harness gate --dry-run   # plan only
npm run dev:nodetool -- harness gate --all       # every selfcheck (--expensive to widen)
npm run dev:nodetool -- harness gate --strict    # also fail on a touched gap surface
npm run dev:nodetool -- harness gate --timeout 900   # per-selfcheck timeout, in seconds
npm run dev:nodetool -- harness gate --deps     # also route through workspace dependents
npm run dev:nodetool -- harness gate --include-suites  # also run suite-only selfchecks
npm run dev:nodetool -- harness gate --jobs 4   # cheap selfchecks four at a time
npm run dev:nodetool -- harness capabilities     # capability coverage + documented gaps
```

A changed file the registry's `paths` cannot place on any surface fails the
gate outright, as long as it looks like source rather than prose, a test, or
config: a new file the registry has never heard of is exactly the case a
coarse-grained `paths` list is meant to catch. `--strict` widens that to a
touched surface only a gap note covers, the ratchet to pull once a gap is
closed. `--timeout <seconds>` bounds each selfcheck; one that runs past it is
killed and counted as a failure, so a hang fails the gate instead of the CI
job's own timeout cutting it off with no verdict. The Quality Gate's
`harness-gate` leg (`.github/workflows/quality-checks.yml`) runs `harness
gate --base origin/main --timeout 900` on every PR and `harness gate --all`
on push to main, so this is exercised on every diff, not only when an agent
remembers to run it locally.

On POSIX hosts, timeout cleanup kills the selfcheck's process group before
starting the next serial check. Serial checks retain live terminal output.
Their JSON capture keeps the existing per-stream byte limit and fails on
buffer overflow. Interrupting a serial gate with SIGINT or SIGTERM kills its
owned process group and exits with code 130 or 143 without starting later
checks. SIGKILL cannot run this cleanup.

`capabilities` is the same invariant one rung down, over
`packages/cli-harness/src/harness/capability-table.ts`: every exported agent capability
names the suites a selfcheck runs over it, the eval cases that drive a model
through it, or a written gap note. The table is derived —
`npm run capabilities:sync` rewrites it from the live registry, the agent
suites and the eval case files, and `npm run capabilities:check` fails when it
is stale or when a new capability arrives with no check and no gap note. It
also carries a fingerprint of what each capability *declares*, so
`harness gate --base <ref>` can refuse a contract change that left its coverage
mapping untouched while saying nothing about an ordinary refactor. See
[packages/agents/docs/capabilities.md § Capability coverage](https://github.com/nodetool-ai/nodetool/blob/main/packages/agents/docs/capabilities.md#capability-coverage--every-capability-names-its-check).

### Web feature suites

The web app's feature areas outside the graph canvas each have a surface in the
registry: chat, the library (assets, collections, workflow list), models and
provider onboarding, settings (secrets, API keys, costs, workers, node packs,
sharing), and project files. A diff in one of them runs that area's Jest suites
as a cheap selfcheck, in addition to the `web-editor` checks that claim all of
`web/`.

| Harness | Runs |
| --- | --- |
| `web-chat-ui` | Chat components, thread runtime, chat hooks and stores |
| `web-library-ui` | Asset browser, asset viewer, collections, workflow list and their stores |
| `web-models-ui` | Model menu, Hugging Face model list, provider onboarding and model stores |
| `web-settings-ui` | Settings menus, costs, workers, packages, sharing, secrets and pack stores |
| `web-project-files-ui` | Projects, workspace file tree, text editor and document stores |
| `creative-canvas` | Shared canvas commands, web editing, Pi Roam plugin (`plugins/pi-roam-canvas/README.md`) module boundaries and offline staging |
| `editor-packages` | Browser WASM assets, import boundaries, memory and server host contracts, live document conformance and JS Script tools |
| `packed-editor-browser` | Installed tarballs, TypeScript declarations, browser chunks and offline editor interactions |

Run `npm run test:editor:packed -- jsscript-editor` to exercise a single editor.
Omit the package name to run every browser fixture. Use `--report <directory>`
to retain the installed dependency tree, build manifest and requested assets.
The packed consumer (`scripts/editor-packed-consumer.mjs`) serves each build
under a nested path and rejects requests to the app server.

The matching [user journeys](https://github.com/nodetool-ai/nodetool/blob/main/web/tests/journeys/README.md) are manual
harnesses, because each one starts the seeded backend and a browser:
`web-chat-browser`, `web-library-browser`, `web-project-files-browser`,
`storyboard-browser` and `web-editor-browser`. Their commands run
`npm run test:journeys --workspace=web -- <spec files>`.

### nodetool reliability (Cross-Surface Journey Diffs)

Runs a journey from `reliability/journeys/` on every execution surface it
declares and diffs each non-oracle surface against the kernel oracle. A journey
is a small workflow plus the invariants its run must hold — lifecycle pairing,
terminal uniqueness, cleanup leaks — and what it proves is that the kernel
runner and the ws-server produce the *same* stream for it. Reach for it after a
change to execution: `harness gate` already runs the Ring 0 journeys on such a
diff, and this is how you run one by hand.

Run it from `dist`, not from source: the journey fixtures use decorators, which
the `dev:nodetool` transform rejects (`Decorators are not valid here`). Build
the packages first.

```bash
npm run nodetool -- reliability list                    # journeys + their surfaces
npm run nodetool -- reliability run linear-text-pipeline
npm run nodetool -- reliability run <journey> --surface kernel   # repeatable
npm run nodetool -- reliability run <journey> --faults provider-429 --diff
npm run nodetool -- reliability update-goldens <journey>
```

`--faults` replaces the journey's own matrix for that run. Each fault seam has
implemented faults:

| Seam | Faults | Surface |
|---|---|---|
| Provider | `provider-429`, `provider-500`, `provider-timeout`, `provider-truncated-stream`, `provider-malformed-sse`, `provider-slow-drip`, `provider-cost-omission` | kernel, ws-server |
| WS transport | `ws-delay`, `ws-reorder`, `ws-fragment`, `ws-drop-no-fin`, `ws-stall-reads`, `ws-abrupt-close` | ws-server |
| Python bridge | `bridge-exit-mid-request`, `bridge-framing-violation`, `bridge-never-ready`, `bridge-epipe`, `bridge-version-mismatch` | kernel, ws-server |
| Host | `host-disk-full` | kernel |
| Client | `client-slow-consumer` | kernel |

The other names in `KNOWN_FAULT_TYPES` (`reliability/harness/src/cli.ts`)
report as unimplemented. A fault module that sets `preservesOutcome` still has
its journey's goldens compared, and every other faulted run skips them.
`update-goldens` rewrites `expected/` from a fresh unfaulted kernel run — it
cannot tell a fixed bug from a new one, so read the diff before committing it.

Two rings run the journeys in CI. `npm run reliability:ring0`
(`scripts/reliability-ring0.mjs`) runs the fast hermetic journeys on the kernel
and is the `reliability-ring0` selfcheck that `harness gate` selects for
execution changes. `npm run reliability:ring1` (`scripts/reliability-ring1.mjs`)
runs every journey on the kernel and the ws-server with `--diff`, and the
packaged backend with `--packaged`, on every push to `main`. A journey added to
`reliability/journeys/` joins Ring 1 automatically. Add it to `RING0_JOURNEYS`
when it is hermetic and fast.

### npm run parity (Native vs Web Editor Parity)

Compares the native Qt node editor with the web editor to rank what to port or
fix next. `npm run parity:census` counts shortcuts, property editor types and
components from the two source trees and prints parity and review coverage.
`npm run parity` mounts one component at a time on both sides with the same
fixture: the Qt side in `nodetool-parity-host`, built without the editor
window or the graph runner, and the web side on `web/parity.html` under
Playwright. It plays a scenario and compares probe state, the intents each
component sent its host, and screenshots. Neither runs in CI. Setup, the
scenario format and how to add a component are in
[native/parity/README.md](https://github.com/nodetool-ai/nodetool/blob/main/native/parity/README.md).

```bash
npm run parity:census
npm run parity -- --scenario node-menu.search-add
```

### nodetool package (Node-Pack Authoring)

Manages TypeScript **node** packages — the packs contributing node types to the
registry — not the sandbox packs `nodetool packs` handles. `init` scaffolds a
package (prompting for name, description, author), `list` reports what this
install has, and `docs` / `node-docs` / `workflow-docs` generate a pack's
Markdown.

```bash
npm run dev:nodetool -- package list [--available] [--json]
npm run dev:nodetool -- package init
npm run dev:nodetool -- package docs [-o docs] [--compact]
npm run dev:nodetool -- package node-docs [-o docs/nodes] [-p <namespace>]
npm run dev:nodetool -- package workflow-docs [-o docs/workflows] [-e <dir>]
```

### nodetool workflows

The workflow document tools (`ui_get_graph`, `ui_add_node`,
`ui_connect_nodes`, `ui_update_node_data`, `ui_delete_node`, `ui_delete_edge`,
`ui_move_node`, and `ui_set_node_title`) report `source: "editor"` for a live
editor graph and `source: "server"` for saved state. Reads and successful
mutations return `document_revision`, a content hash of the exposed persistent
graph fields. Pass it as `based_on_revision` on the next mutation. A changed
graph returns a revision conflict before applying the edit. Unsaved editor
changes produce a different revision from the saved graph. The revision does
not cover workflow metadata or transient editor selection and execution state.

The default CLI's `workflows list`, `get` and `run` call a server and need
`NODETOOL_API_TOKEN` ([reference](cli.md#nodetool-workflows)). The
`cli-workflow` forms, reached through `feature cli-workflow`, read and write the
local database unless `NODETOOL_API_URL` is set. [`jobs`](cli.md#nodetool-jobs) and
[`assets`](cli.md#nodetool-assets) split the same way.

```bash
# Server
npm run dev:nodetool -- workflows list                          # List workflows
npm run dev:nodetool -- workflows get <workflow_id>             # Get workflow details
npm run dev:nodetool -- workflows run <workflow_id> --params '{"key": "value"}'

# Local database
npm run dev:nodetool -- feature cli-workflow workflows list --json
npm run dev:nodetool -- feature cli-workflow workflows get <id> --json
npm run dev:nodetool -- feature cli-workflow workflows run <workflow_id>
npm run dev:nodetool -- feature cli-workflow workflows run <id> --json

# Run a JSON or DSL file
npm run dev:nodetool -- run workflow.json
npm run dev:nodetool -- run workflow.ts

# Export workflow as TypeScript DSL
npm run dev:nodetool -- workflows export-dsl <workflow_id>
npm run dev:nodetool -- workflows export-dsl <id> -o output.ts  # Write to file
npm run dev:nodetool -- workflows export-dsl workflow.json       # From JSON file

# Export workflow as a shipped template: materialize its referenced assets into
# the package's constant asset dir (rewriting refs to package://<pkg>/<file>)
# and write the example JSON. The assets ship with the build and resolve on any
# install via /api/assets/packages/<pkg>/<file>.
npm run dev:nodetool -- workflows export-example <workflow_id>
npm run dev:nodetool -- workflows export-example <id> --package nodetool-base
npm run dev:nodetool -- workflows export-example workflow.json -o example.json

# Export/import a portable .nodetool bundle (zip): one or more workflow graphs
# plus the bytes of every asset they reference, sharable as a single file (refs
# become bundle://<file> inside, rewritten back to asset:// on import). Also
# exposed over the API (GET /api/workflows/:id/export-bundle, POST
# /api/workflows/export-bundle {workflow_ids}, POST /api/workflows/import-bundle)
# and in the editor command menu (Export/Import Workflow as Bundle).
npm run dev:nodetool -- workflows export-bundle <id> [<id2> ...] -o my-pack.nodetool
npm run dev:nodetool -- workflows import-bundle my-pack.nodetool   # → local library

# Rewrite saved Code node bodies for the `inputs` object. A declared input used
# to arrive as a global of its own name, so an old body ReferenceErrors on its
# first read. The rewrite is done on the AST — a name in a string, a comment, an
# object key, or a local binding is left alone — and is safe to re-run.
npm run dev:nodetool -- workflows migrate-code-inputs --dry-run
npm run dev:nodetool -- workflows migrate-code-inputs [--user-id <id>] [--json]
```

### nodetool apps

Mini apps as portable artifacts, straight against the local database. An
`ApplicationBundle` is one JSON file carrying the app document plus the full
graph of every workflow its operations bind; inside it an operation's
`workflowId` is a bundle-local key, and import creates the workflows and
rewrites the keys to the new ids. The bundle logic is pure and lives in
`@nodetool-ai/app-runtime`, so the CLI, `POST /api/applications/import-bundle`,
and the example-app installer all produce the same rows.

```bash
npm run dev:nodetool -- apps list                          # id, name, operations, updated_at
npm run dev:nodetool -- apps export-bundle <application_id> -o my.app.json
npm run dev:nodetool -- apps export-bundle <id> --released # the released snapshot, not the draft
npm run dev:nodetool -- apps import-bundle my.app.json --project default
npm run dev:nodetool -- apps publish <application_id>      # release the draft as a new version
npm run dev:nodetool -- apps versions <application_id>     # published versions, newest first
npm run dev:nodetool -- apps release <application_id> 2    # serve version 2 again
```

`publish` and `release` refuse an app with a live public link, whose release the
server checks before visitors get it. See
[CLI reference](cli.md#nodetool-apps-publish-versions-release).

A bundled workflow carrying a `sourceId` gets a row id derived from it, so two
bundles that ship the same workflow reuse the row instead of duplicating it —
which is what keeps installing several example apps from filling the library
with copies of one template.

### nodetool jobs

```bash
npm run dev:nodetool -- jobs list                               # List jobs
npm run dev:nodetool -- jobs list --workflow-id <id>             # Filter by workflow
npm run dev:nodetool -- jobs get <job_id>                        # Job details
npm run dev:nodetool -- jobs get <job_id> --json
```

Agents and MCP clients cancel a job with `cancel_job` (`nodetool.jobs.cancel(id)`
in an action), and the web uses the `jobs.cancel` procedure. Both mark the row
cancelled and stop a run executing in the server process, so a cancelled job
is never overwritten as completed.

### nodetool assets

```bash
npm run dev:nodetool -- assets list                             # List assets
npm run dev:nodetool -- assets list --query "photo"             # Search
npm run dev:nodetool -- assets list --content-type image/png    # Filter by type
npm run dev:nodetool -- assets get <asset_id>                   # Asset details
```

### nodetool collections (RAG Vector Store)

Manages the vector-store collections that back RAG: CRUD, document indexing,
and semantic search. Runs in-process against the default vector provider
(sqlite-vec unless `NODETOOL_VECTOR_PROVIDER` points elsewhere) — no server
needed.

```bash
npm run dev:nodetool -- collections list                        # List collections + counts
npm run dev:nodetool -- collections create my_docs --embedding-model <id>
npm run dev:nodetool -- collections index my_docs notes.md report.txt   # Chunk + index files
npm run dev:nodetool -- collections query my_docs "how does X work" -n 5 # Semantic search
npm run dev:nodetool -- collections get my_docs                 # Metadata + document count
npm run dev:nodetool -- collections delete my_docs --yes        # Delete (skip confirm)
```

### nodetool costs

Aggregates the per-call cost records NodeTool tracks for every provider call,
read straight from the local DB — no server needed. LLM calls carry token
counts; image, video and audio generation carries the billing unit, the
quantity and the unit price behind the charge (`costs list` prints them in a
`units` column, e.g. `5 × seconds @ $0.2050`).

```bash
npm run dev:nodetool -- costs summary                           # Overall + per-provider/model
npm run dev:nodetool -- costs list --limit 20                   # Recent calls
npm run dev:nodetool -- costs list --provider anthropic         # Filter by provider/model
npm run dev:nodetool -- costs by-provider                       # Grouped by provider
npm run dev:nodetool -- costs by-model --provider openai        # Grouped by model
```

Generation spend reaches the ledger through `attachRunCostLedger`
(`@nodetool-ai/execution`), which `ExecutionSession` attaches to every run — so
a CLI run, a debug run, an app run and the websocket server all record the same
way, once. A node that knows its own charge (FAL, kie) reports it with
`context.setProviderCost()` and that number wins, reconciled to the provider's
actual billed amount afterwards where a billing API exists. Everything else is
priced off `@nodetool-ai/model-pricing` from the `prediction` message the
capability call emits. A `nodetool generate` run records its own row: it calls
the provider directly and no runner would see it.

**A model in no price catalog still gets a row, with a null cost.** It shows in
`list` as `unpriced` and is counted as `unpriced` in every aggregate, so the
totals read as a lower bound rather than as free — an empty report is worse
than no report.

### nodetool generations

The record of every media generation — image, video, audio, 3D — read from
the local database. A generation is one provider call, tracked as a
`predictions` row opened *before* the call (`running`) and closed with its
outcome (`completed`, `failed`, `cancelled`, or `interrupted` when a restart
orphaned it), its cost, the provider's request id, and the assets it produced.
Every surface that asks a provider for media goes through
`ProcessingContext.runGeneration` (or `runGenerationWith` around a call the
capability switch has no case for), and
`packages/execution/tests/generation-seam-audit.test.ts` fails on a provider
media call outside it. Design:
[docs/media-generation-tracking-design.md](media-generation-tracking-design.md).

```bash
npm run dev:nodetool -- generations list [--status running] [--provider fal] [--capability text_to_video] [--thread-id <id>] [--job-id <id>] [--since <iso>] [--json]
npm run dev:nodetool -- generations get <generation_id> --json
npm run dev:nodetool -- generations await <generation_id> [--timeout 300]   # exit 1 while still running
npm run dev:nodetool -- generations cancel <generation_id>
npm run dev:nodetool -- generations reconcile <generation_id>              # ask the provider what it billed
npm run dev:nodetool -- generations sweep                                  # close orphaned rows, drain the reconcile queue once
npm run dev:nodetool -- generations preview [list filters] [--port 0]      # gallery page of the outputs, for a host with no display
```

Reconciliation is a queue on the table: a row with a provider request id and
no billed amount yet is retried with backoff (1, 5, 30, 120, 720 minutes) by a
worker the server starts, and a provider with no billing API leaves the queue
as `unavailable`. FAL and kie reconcile; the sweep runs at every server start.

Two more commands ask the *provider* instead of the local table — its own
record of what this account ran, from any machine or from the provider's own
site, at the price it billed:

```bash
npm run dev:nodetool -- generations provider-list --provider fal_ai [--model <endpoint>] [--since <iso>] [--limit 50] [--json]
npm run dev:nodetool -- generations provider-get <request_id> --provider fal_ai [--model <endpoint>] [--json]
```

That is `BaseProvider.listGenerations` / `getGeneration`
(`packages/runtime/src/providers/provider-generations.ts`), which a provider
overrides only where it publishes a history API. Exactly those providers
declare `list_generations` / `get_generation`, and every
other provider throws `ProviderGenerationsUnsupportedError`, a capability
answer rather than a failure. FAL answers both through its Platform APIs: a
listing with no model filter comes from the billing feed, which records the
charge and not the outcome (those rows read `status: "unknown"`, and the page
says so), while a listing filtered by endpoint reads the request history for
status, timings and output urls with the costs merged in. AtlasCloud publishes
a prediction lookup and no listing, so it answers `provider-get` only. Both
need the provider's own key, and FAL's Platform APIs need it admin-scoped.

Agents reach the same record through the `generations` capability module
(`list_generations`, `get_generation`, `await_generation`,
`cancel_generation`, `reconcile_generation`, plus
`list_provider_generations` and `get_provider_generation` for the provider's
own record), and every generation capability
(`generate_image`, `generate_video`, `generate_speech`, the storyboard
renders, …) returns the `generation_id` next to the asset. `background: true`
returns the id at once and leaves the follower to finish the job; at most 16
may be open per run, and `await_generation` collects them.

#### Durable generation recovery selfcheck

The `generation-recovery` harness exercises durable acceptance, lease fencing,
FAL queue submission and binding, receipt ordering, destination attachment
recovery, and signed webhook inbox deduplication with local databases and fake
HTTP responses. It never calls a paid provider endpoint. It also holds the
recovery decoder level with the response shapes the live FAL extractors read,
so a shape the live path saves cannot be recovered as a completion with no
asset.

```bash
npm run dev:nodetool -- harness gate packages/execution/src/generation-recovery-worker.ts
```

The gate selects the focused model, execution, runtime, and websocket suites
registered in `packages/cli-harness/src/harness/registry.ts`. Live FAL callback and
billing canaries remain separate operational checks.

### nodetool storage

Asset objects live at `<userId>/<assetId>.<ext>` so the owner is the leading
path segment — the boundary a Supabase RLS policy or S3 bucket policy can
enforce on the object itself. `migrate-keys` moves objects written under the
older flat layout. Required on Supabase/S3 when upgrading; the local file
backend falls back to the flat key on a miss.

```bash
npm run dev:nodetool -- storage migrate-keys --dry-run     # Report, write nothing
npm run dev:nodetool -- storage migrate-keys               # Move them
npm run dev:nodetool -- storage migrate-keys --user-id <id> --json
```

Uploads store `Cache-Control: max-age=<signed URL lifetime>` on each object.
`refresh-cache-control` rewrites asset objects stored before that with
`no-cache`, which made browsers download them again on every mount.

```bash
npm run dev:nodetool -- storage refresh-cache-control --dry-run
npm run dev:nodetool -- storage refresh-cache-control
```

### nodetool auth

Signs in to providers that use an account instead of an API key. `auth claude`
runs the same OAuth flow the `claude` CLI does and writes the tokens to the
Claude Agent SDK's credential file (`$CLAUDE_CONFIG_DIR/.credentials.json`,
default `~/.claude/.credentials.json`), so a NodeTool login and a `claude login`
are interchangeable — the Claude Agent provider picks it up with no extra
configuration.

```bash
npm run dev:nodetool -- auth claude login          # browser + loopback callback
npm run dev:nodetool -- auth claude login --manual # paste the code (headless/remote)
npm run dev:nodetool -- auth claude login --console # Console (API-billed) account
npm run dev:nodetool -- auth claude status
npm run dev:nodetool -- auth claude refresh --force
npm run dev:nodetool -- auth claude logout
```

The same flow is exposed over HTTP at
`/api/oauth/claude/{start,complete,tokens,disconnect}` and as a sign-in card on
the **Models & Providers** settings page. Details:
[packages/runtime/src/providers/oauth/README.md](https://github.com/nodetool-ai/nodetool/blob/main/packages/runtime/src/providers/oauth/README.md).

### nodetool secrets

```bash
npm run dev:nodetool -- secrets list                            # List secret keys
printf %s "$OPENAI_API_KEY" | npm run dev:nodetool -- secrets set OPENAI_API_KEY   # Store (reads stdin)
npm run dev:nodetool -- secrets get OPENAI_API_KEY              # Print value
```

### nodetool worker (Rented GPU Workers)

Provisions a RunPod/Vast worker a NodeTool instance attaches to for Python
nodes, and manages the HuggingFace cache on it over the WebSocket bridge — no
server needed for `worker models`. A worker bills by the minute, so
`--idle-timeout` and `stop` are part of the flow.

```bash
npm run dev:nodetool -- worker profile add hf-a40 --target runpod \
  --image ghcr.io/nodetool-ai/nodetool-worker:latest --gpu "NVIDIA A40" --idle-timeout 15
npm run dev:nodetool -- worker create --profile hf-a40 --attach
npm run dev:nodetool -- worker models list                      # attached worker
npm run dev:nodetool -- worker models download --repo-id stabilityai/sdxl-turbo
npm run dev:nodetool -- worker list
npm run dev:nodetool -- worker stop --all
```

Full reference: [docs/cli.md § nodetool worker](cli.md#nodetool-worker),
walkthrough: [docs/worker-deployment.md](worker-deployment.md).

### nodetool telegram (Telegram Bridge)

Turns Telegram private-chat messages into turns on a running server's agent
loop. The bridge holds no credentials and no conversation state — threads,
tools, permissions, and cost tracking stay on the server, which needs
`NODETOOL_INTEGRATION_TOKEN` set or the linking routes do not exist. Long
polling only; `TELEGRAM_WEBHOOK_URL` makes `serve` refuse to start.

```bash
npm run dev:nodetool -- telegram register-commands              # setMyCommands (deploy step)
npm run dev:nodetool -- telegram serve --config ./telegram-bot.json
```

Env: `TELEGRAM_BOT_TOKEN`, `NODETOOL_INTEGRATION_TOKEN`, `NODETOOL_API_URL`.
File (optional): `allowUsers`, `editThrottleMs`, `maxQueuedTurns`. Full
reference: [docs/cli.md § nodetool telegram](cli.md#nodetool-telegram),
design: [docs/telegram-bot-design.md](telegram-bot-design.md).

### nodetool settings & info

```bash
npm run dev:nodetool -- settings show                           # Show env config
npm run dev:nodetool -- settings show --json
npm run dev:nodetool -- info                                    # System info, API key status
npm run dev:nodetool -- info --json
```

### Global Options

The read commands (`workflows`, `jobs`, `assets`, `models`) hit the local
database, providers, and caches by default — no server required. Pass
`--api-url <url>` (env: `NODETOOL_API_URL`) to route through a remote server
instead.

## Native node editor

Run the standalone workflow graph editor's native build and tests:

```bash
node native/node-editor/scripts/check.mjs
node --test native/node-editor/scripts/check.test.mjs
```

The check configures CMake with testing enabled, builds with Ninja, then runs
CTest offscreen with software rendering. Configuration, build, test failures,
and an empty test registry return a nonzero exit. The script regression suite
uses real CMake/CTest fixtures, including deliberate build and test failures.

Prerequisites are CMake 3.24 or newer, Ninja, a C++20 compiler, and Qt 6.12
or newer with the modules listed in
[`CMakeLists.txt`](https://github.com/nodetool-ai/nodetool/blob/main/native/node-editor/CMakeLists.txt).
Set `CMAKE_PREFIX_PATH` to the Qt kit, or install a Qt 6.12 kit under `~/qt`.
Set `NODETOOL_NODE_EDITOR_BUILD_DIR` to choose a separate build directory.
First configure needs Git and access to the pinned QtNodes repository unless
its FetchContent source is already cached. Missing prerequisites fail the
check and remain visible in its command output.

Changes under `native/node-editor/` select `native-node-editor` in the harness
registry. The root gate reports it as manual work requiring these native
prerequisites. Run the check explicitly to establish native test results.
Offscreen tests do not establish platform input, accessibility, or installed-app
rendering acceptance. See the [editor plan](https://github.com/nodetool-ai/nodetool/blob/main/docs/plans/native-node-editor.md).

## Native Qt presentation checks

The native UI library has a standalone [build and test interface](https://github.com/nodetool-ai/nodetool/blob/main/native/ui_primitives/README.md).
Its checks read native configuration and sources. They do not import web tokens
or require npm packages.

```bash
python3 native/ui_primitives/tools/check_design.py --strict
python3 native/ui_primitives/tools/check_dependencies.py
python3 native/ui_primitives/tools/check_isolated_build.py --qt-prefix /path/to/Qt
```

On Windows, use `py -3` in place of `python3`. The harness gate selects the
Windows Python launcher automatically.

The design check audits the native migration inventory and presentation rules.
The dependency check rejects feature, backend, and web dependencies in the
primitive module. The isolation check copies the module into a temporary tree,
then separately copies the chat and model-picker hosts. It configures, builds,
and tests with Node and npm absent from its tool path. It also installs chat
and loads its packaged QML resources offscreen.

`harness gate` runs the Python contracts for changes to the primitive module
or migrated QML chrome. It reports Qt interaction tests as manual work when
run outside the dedicated native workflow. The standalone
[`native-ui-primitives` workflow](https://github.com/nodetool-ai/nodetool/blob/main/.github/workflows/native-ui-primitives.yml)
provides Qt and runs the native tests separately from web and backend builds.
Offscreen tests do not establish physical mixed-DPI behavior, screen-reader
compatibility, or operating-system IME behavior.

## Observing Agent Execution

NodeTool emits a hierarchy of OpenTelemetry spans that an analyzer agent can
ingest to study and optimize prompts/agents/workflows:

```
workflow.run                       (kernel WorkflowRunner)
  node.process                     (kernel NodeActor — one per node)
    agent.execute                  (Agent.execute)
      agent.plan                   (TaskPlanner / authorGraph / CodePlanner)
        llm.chat / llm.stream      (BaseProvider)
      agent.step                   (CodeActExecutor)
        llm.chat / llm.stream
```

IO- and CPU-bound work gets its own spans, tagged `nodetool.task.kind` =
`io` or `cpu` so a backend can split wall time by resource:

| Span | Kind | Where |
|---|---|---|
| `<METHOD> <route>` (server) | — | Every API request except `/health` and `/ready`. Continues an incoming `traceparent` |
| `GET`, `POST`, … (client) | — | Every outbound `fetch`: provider APIs, S3, Supabase Storage, `safeFetch` |
| `workspace.read` / `write` / `list` / `materialize` / `absorb` | io | `StorageWorkspace` |
| `subprocess.run` | cpu | `runHostBinary`: yt-dlp, Blender |
| `image.encode_png` / `rasterize_svg` / `extract_region` / `thumbnail` | cpu | Image codec helpers and asset thumbnails |
| `audio.peaks`, `video.encode_proxy`, `media.trim_video_window`, `media.extract_audio`, `video.thumbnail`, `audio.thumbnail` | cpu | Waveform peaks, preview proxies, video-edit source windows, audio extraction, asset thumbnails |
| `storage.store` / `retrieve` / `delete` / `list` | io | A run's asset storage (`ProcessingContext.storage` and `assetStorage`), tagged with the backend class |

Other activity spans:

| Span | Where |
|---|---|
| `provider.<method>` | Every non-chat provider call: image, video, audio, 3D, embeddings and rerank. Carries `gen_ai.system`, `gen_ai.operation.name` and `gen_ai.request.model`, never the prompt |
| `python.execute` / `python.execute_stream` | A node run in the Python worker, with `node.type` |
| `ws.command` | Every `/ws` command except `stream_input` frames, with `rpc.method`. Like an API request span, it starts its own trace |

Wrap new IO or CPU work with `withTaskSpan(kind, name, attributes, fn)` from
`@nodetool-ai/runtime`. It runs `fn` directly when telemetry is off.

Declare a new span name in `SAFE_SPAN_NAMES` and each metadata attribute in
`SAFE_TRACE_ATTRIBUTES` (`packages/protocol/src/run-trace.ts`). An undeclared
name or attribute is stored as owner content, so external sinks and retained
summaries see `content.span` without it.
`packages/protocol/tests/run-trace-span-names.test.ts` fails when a literal
span name in the source is undeclared.

Every `llm.chat` / `llm.stream` span carries `gen_ai.usage.input_tokens`,
`gen_ai.usage.output_tokens`, `gen_ai.usage.total_tokens`, and
`gen_ai.usage.cost_usd`. Token counts also appear in the `llm_call`
message events emitted by `BaseProvider`.

#### Sinks

Multiple sinks can run simultaneously (each gets its own span processor).
The network sink sends OTLP/HTTP JSON. Configure a collector that accepts JSON
on its HTTP traces endpoint.

```bash
# JSONL log file (analyzer-friendly — one span per line)
NODETOOL_TRACE_FILE=/tmp/nodetool-trace.jsonl npm run dev:chat
npm run dev:chat -- --trace-file /tmp/nodetool-trace.jsonl

# Stdout — pretty (human) or json (JSONL)
NODETOOL_TRACE_STDOUT=pretty npm run dev:chat
npm run dev:chat -- --trace-stdout pretty
npm run dev:chat -- --trace-stdout json

# OpenTelemetry — Traceloop cloud
TRACELOOP_API_KEY=your-key npm run dev:chat

# OpenTelemetry — custom OTLP backend (Jaeger, Grafana, etc.)
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm run dev:chat
# Full traces URL, used as given; OTEL_EXPORTER_OTLP_HEADERS adds auth headers
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://otlp.example.com/v1/traces npm run dev:server

# Debug logging (all LLM calls, planning details)
NODETOOL_LOG_LEVEL=debug npm run dev:chat
```

The `--trace-file` and `--trace-stdout` flags also work on the `nodetool` CLI:

```bash
npm run dev:nodetool -- --trace-file trace.jsonl run workflow.ts
npm run dev:nodetool -- --trace-stdout pretty workflows run <id>
```

#### JSONL trace schema

Each line in the file is one span:

```json
{
  "trace_id": "...", "span_id": "...", "parent_span_id": "...",
  "name": "agent.plan", "kind": "INTERNAL",
  "start_time_ms": 1700000000000, "end_time_ms": 1700000001234,
  "duration_ms": 1234,
  "status": { "code": "OK" },
  "attributes": {
    "agent.objective": "...", "agent.kind": "plan",
    "agent.provider": "anthropic", "agent.model": "claude-sonnet-5",
    "gen_ai.usage.input_tokens": 150, "gen_ai.usage.output_tokens": 80
  },
  "events": [],
  "resource": { "service.name": "nodetool" }
}
```

See [packages/agents/AGENTS.md](https://github.com/nodetool-ai/nodetool/blob/main/packages/agents/AGENTS.md) for the agent package rules and its index of implementation notes on parallel execution, skills, and tuning.

## App runs phase 1

Run the durable-operation check from the repository root:

```bash
npm run test --workspace=packages/execution -- app-operation app-run-generation
```

The fixtures open a server-owned app run before execution, propagate its
identity to child work, fold its outputs into revisioned instance state, and
read its generation attachment back from the database. They also check
transport retries, failed preparation, cancellation, and stale state writes.
The `app-runs` entry in the [harness registry](https://github.com/nodetool-ai/nodetool/blob/main/packages/cli-harness/src/harness/registry.ts)
selects this check for instance, run, and app-runtime changes.

## Run traces phase 2

Run the stored-trace check from the repository root:

```bash
npm run test --workspace=packages/execution --workspace=packages/runtime --workspace=packages/models --workspace=packages/websocket -- run-trace external-trace-privacy http-tracing
```

The fixture executes a scripted app with a scripted provider and reads the
stored `app.run`, `script.run`, `capability.call` and `llm.*` tree without an
external sink. It checks captured request/response and activity events,
run-resolved secret masking and content-free visitor runs. The bridge check
verifies that live readers receive committed snapshots only. The same check
exercises external content filtering, ownership, deletion and retention. The `run-traces`
entry in the [harness registry](https://github.com/nodetool-ai/nodetool/blob/main/packages/cli-harness/src/harness/registry.ts) selects
this check for the trace store and its execution hosts.

Model and runtime suites cover content separation, duplicate events, limits,
parent deletion, late writes, expiry, export/erasure, external sink filtering
and recording failures. HTTP and WebSocket checks reject cross-owner ancestry.
The model PostgreSQL test uses an isolated test database and actual non-bypass
roles to verify owner reads and denied client writes. Set
`NODETOOL_TEST_POSTGRES_URL` to a local PostgreSQL administrative connection to
run that check.

## Run readers phase 3

`nodetool runs list`, `show`, `trace`, `logs` and `tail` read the same
owner-scoped service as the tRPC `runs` router and `nodetool.runs.*`
capabilities. Start with `show <id> --json`, then focus `trace` on the span
named in `summary.first_failed_span_id`. Resource ids accept their exact
12-character prefixes. Trace and span ids remain full OpenTelemetry ids.

Run the reader check from the repository root after building packages:

```bash
npm run test --workspace=packages/execution --workspace=packages/models --workspace=packages/websocket --workspace=packages/agents --workspace=packages/cli -- runs-phase3 app-debug-versioned-targets app-debug-workflow-inputs-phase3 capabilities-runs runs-command runs-integration run-readers job-find runs-trpc sandbox-api-coverage
```

The check invokes the real CLI on a persisted failing script and verifies its
failed span and ancestor path. It compares reader adapters, exercises bounded
queries and cancellation, and checks that executing `debug_app` operations
return run ids with origin `debug`. Static debug validation creates no run.
Debug workflow runs with widget property bindings record their inputs as
`parameters` and `node_properties`, alongside the pinned workflow snapshot.
Traced jobs read stored events even when content expired. Only jobs without a
registered trace may fall back to their legacy logs.

`tail --json` emits newline-delimited JSON with snapshot updates and a terminal
result. The store retains the latest snapshot of each span, so readers receive
an explicit resnapshot indicator when replay cannot reconstruct intermediate
updates. The CLI deduplicates event identities across polling and resume. See
[run commands](cli.md#nodetool-runs) for filters and output flags. The
`run-readers` entry in the [harness registry](https://github.com/nodetool-ai/nodetool/blob/main/packages/cli-harness/src/harness/registry.ts)
selects the check for these surfaces.

## Run inspection phase 4

The bottom panel's Trace and Logs tabs share a durable run picker. The picker
lists app runs, workflow jobs and chat turns. Browser spans appear above server
spans, and focused spans expose their bounded content. AgentActivity reloads
stored events by instance and operation. “View trace” opens the producing run,
and “Ask the agent” passes run and span ids into chat.

Run the browser-ingestion check from the repository root after building packages:

```bash
npm run test --workspace=packages/websocket -- browser-run-spans-phase4 browser-app-run-phase4 app-runs-workflow
```

The check uses production HTTP routes and the native UI harness. It verifies
owner and visitor restrictions, payload caps, retries, cycle rejection,
server-span protection, browser-root recovery and first-run W3C ancestry.
The `browser-run-spans` and `run-inspection-ui` entries in the
[harness registry](https://github.com/nodetool-ai/nodetool/blob/main/packages/cli-harness/src/harness/registry.ts) run ingestion,
recorder, replay and panel checks when these surfaces change.

The real browser journey starts a keyless app operation, reads its stored
`ui.action → app.run` ancestry, reloads the page, recovers the operation's run, and
checks Trace and Logs against the reader API. A second journey runs the real
in-browser kernel and reads its `app.run → workflow.run → node.process`
ancestry from the same store:

```bash
npm run test:journeys --workspace=web -- run-observability.spec.ts
```

The registry lists this browser journey as a manual check. It owns development
servers through the existing journey fixtures. To isolate ports, set
`SCREENSHOT_BACKEND_PORT`, `SCREENSHOT_WEB_PORT` and `PROXY_API_TARGET` as
described in [web testing](https://github.com/nodetool-ai/nodetool/blob/main/web/TESTING.md).

## App instances and history phase 5

Instance management and historical results use the existing instance API and
common run readers. The `app-instance-history` selfcheck covers bounded instance
lists, operation-specific run recovery, revision-checked version advancement,
and preservation of old execution snapshots:

```bash
npm run test --workspace=packages/models --workspace=packages/execution --workspace=packages/websocket -- app-instance run-list-app-metadata runs-phase3 app-operation
```

The browser completion journey uses real persistence and scripted execution.
Run it after building packages:

```bash
npm run test:journeys --workspace=web -- app-instances.spec.ts run-observability.spec.ts
```

The registry lists browser journeys as manual checks. Instance tabs retain the
application and instance IDs separately. Selecting a historical run is inspection
state and does not replace working variables or invoke an operation.

## Guest access walk

Run the guest sign-in checks from the repository root:

```bash
npm run test --workspace=packages/websocket -- guest-
```

A guest holds an `ntg_` session token with their own user id. The suite boots the
real server in Local mode with the loopback trust bypass on, joins through a guest
link, and walks every route the live Fastify instance registered. A guest must
reach only `/ws`, `/trpc/*` and `GET /api/storage/*`, and no request may resolve to
the local owner. It also checks the tRPC and WebSocket limits, removal and disabled
guests, and repeats sign-in and media reads on a server in SSO and in Supabase mode.

## Deployed app session walk

Run the deployed-app session check from the repository root:

```bash
npm run test --workspace=packages/websocket -- app-session-route-walk
```

A deployed mini app's visitor holds an `nda_` session token that
authenticates as the app's owner. The auth hook in `server.ts` grants it on
`/ws` and refuses it on every other path. The check boots the real server with
`NODETOOL_ENV=production` and no node packs, publishes and deploys an app,
and mints a session through the public route. It then walks every route the
live Fastify instance registered, collected from `onRoute`. A root
`preParsing` hook answers each probed request and records the identity the
auth chain resolved, so no handler runs.

The walk asserts that the token opens no route except `/ws` and that every
route a caller without a credential cannot reach answers it with 401. An owner
credential walks the same routes as a control. On `/ws` the check opens a real
socket with the token and confirms the app scope, the command allowlist, the
refusal of `/ws/download`, expired, tampered and foreign-key tokens, and the
refusal outside production.

The `public-app-deployments` entry in the
[harness registry](https://github.com/nodetool-ai/nodetool/blob/main/packages/cli-harness/src/harness/registry.ts)
selects this check and the browser suite below.

### Public app link in a logged-out browser

```bash
npm run test:public-app --workspace=web
```

The route walk proves what the auth hook does with a token. This suite checks
what a person with the link sees. Its global setup starts the real server with
`NODETOOL_ENV=production`, `NODETOOL_TRUST_LOCALHOST=false` and an owner
`SERVER_AUTH_TOKEN`, so a request without a token is refused even from the
Vite proxy on loopback. The owner then creates an Echo workflow and an app,
sets a budget, publishes and deploys it. Vite starts on its own port and
proxies to that server through `PROXY_API_TARGET`.

Each test starts from a browser context with no session:

- The visitor opens `/a/<token>`, types into the app and runs it, and the
  output shows the echoed text. Every tRPC call the page shell makes along the
  way must be refused, and the page must throw no error.
- A link that was never minted shows the unavailable page.
- The session the link mints, and no token at all, both get 401 or worse from
  the owner's library procedures and `/api/workflows`.

The suite runs in the `User Journeys` workflow after the journey suite. With
`NODETOOL_TRUST_LOCALHOST=true` the first and third tests fail, which is how
the suite was checked to catch an open server.


### Native graph runner

```bash
node scripts/check-native-graph-runner.mjs
```

The default gate lists this check as manual work for `native/graph-runner/`
and the native editor's local execution bridge, because it needs native
libraries that the gate's runner does not install. The
`native-graph-runner.yml` workflow builds and tests the runner in CI. The check parses the guest and harness JavaScript
modules, rebuilds the guest and shader catalog, configures and builds the
C++ runner, runs CTest with empty test registries rejected, and compares
fixture message streams against the TypeScript reference. This is focused
conformance, not the full node parity inventory. Editor changes also retain
the separate manual Qt editor check.

Install the workspace dependencies first. The check requires Node, CMake
3.28 or newer, a C++20 compiler, and a GPU adapter or software Vulkan ICD for
GPU tests. CMake fetches dependencies pinned in the runner's CMake files on
the first build. Set `NODETOOL_GRAPH_RUNNER_BUILD_DIR` to reuse a populated
CMake build directory. The default is `native/graph-runner/build`. The wrapper
always rebuilds sources and guest artifacts before testing, including when
reusing a build. Missing prerequisites and failed commands return nonzero.

### Native graph runner guest contract

```bash
node native/graph-runner/guest/build.mjs native/graph-runner/build/contract-check/guest.js
```

The default gate runs this check for changes to the guest and to the
packages whose sources the guest bundle contains, such as `packages/agents`
and `packages/runtime`. It bundles the guest with esbuild and fails when
bundled code imports a host package export that
`native/graph-runner/guest/module-contract.mjs` does not classify, or when the
contract classifies an export its provider lacks. It needs Node and
`npm run build:packages`, but no native libraries. The
`native-graph-runner.yml` workflow runs the same build, but it does not
trigger on most of these packages.
