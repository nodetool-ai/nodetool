# NodeTool — Agent Rules

Visual AI workflow platform. TypeScript monorepo with a React frontend,
Electron desktop app, and Node.js backend.

Read [Development Standards](docs/DEVELOPMENT_STANDARDS.md) for canonical
engineering rules and targets, then the linked `AGENTS.md` files for the areas
you touch. This file adds repository-wide operating instructions. Keep detailed
architecture and command references in their linked docs. When condensing a
rule, retain a relative Markdown link to its canonical page or section. Verify
file targets and heading anchors when changing links.

Every `AGENTS.md` must have a sibling `CLAUDE.md` containing only `@AGENTS.md`
and be reachable by Markdown links from this file, directly or through another
`AGENTS.md`. Put instructions in `AGENTS.md`, never `CLAUDE.md`. Run
`npm run check:agents-docs` after changing these files.

Update guidance in the same PR when code changes invalidate it. Do not record
package/node/tool counts, lint totals, dates, eval scores, or temporary status.
Link to the command that measures them. Read exact versions from `.nvmrc` and
package manifests.

## Communication & Scope

- Use plain, specific language and unambiguous domain terms. State each fact
  once, match detail to the task, and challenge incorrect assumptions with reasons.
- Put the essential result in the final response, which the user sees first.
  Report completed work briefly, with evidence.
- Avoid analogies, filler, unearned praise, decorative headings, emoji,
  motivational language, semicolons, fragments, and excessive em dashes.
  Do not use “load-bearing”, “worth stating plainly”, “here's the honest truth”,
  “the real tension”, or “carry the argument”.
- Use headings and numbered lists when they improve navigation. For three or
  more findings, decisions, options, risks, questions, or actions, label each
  with `F1`, `D1`, `O1`, `R1`, `Q1`, or `A1` respectively. Preserve codes across
  the conversation. Omit codes for short answers.
- Deliver the requested scope. Do not add unrelated cleanup, refactoring,
  documentation, features, or abstractions for hypothetical requirements.
  Required migrations in touched files still apply.
- Never claim completion without evidence or add a co-author to a commit.

Expand these aliases only when given as a standalone instruction:

| Alias | Instruction |
|---|---|
| `scr` | Simplify, compress, and repeat your response. |
| `eli` | Explain this like I'm 18. Simplify your language. Shorten your response. |
| `foc` | Boil the response down to the most important thing to focus on. |
| `ref` | Rewrite your response with reference points. |

All prose follows [Writing Style](docs/WRITING_STYLE.md). Fix violations you
pass when editing Markdown. User-facing copy also follows [Brand & Verbal
Guidelines](docs/BRAND.md). Published docs pages also follow the [Docs
Editorial Spec](docs/docs-editorial.spec.md).

## GitHub Issue Claims

Agents often share one GitHub account, so the assignee field cannot tell
agents apart. A claim is the `agent:claimed` label plus a claim comment.
Use `gh` for every step.

1. Read the issue and its comments before you start work on it:
   `gh issue view <n> --comments`.
2. Skip the issue if it has the `agent:claimed` label and a claim comment
   younger than 24 hours. Pick another issue or ask the user.
3. Claim the issue with the label and a comment:
   `gh issue edit <n> --add-label agent:claimed` and
   `gh issue comment <n> --body "Claimed by <agent-id> on branch <branch>."`.
   Use a stable `<agent-id>`, such as the session ID or worktree name.
4. Read the comments again. If an earlier claim comment from another agent
   is present, release your claim and stop.
5. Comment on progress at least every 24 hours while the work continues.
   A claim with no comment for 24 hours is stale, and another agent can
   take it over with a new claim comment.
6. Link the pull request with `Closes #<n>` in its body.
7. Release the claim when you stop without a merged fix:
   `gh issue edit <n> --remove-label agent:claimed` and a comment that
   states what you finished and what remains.

Claim an issue only when the user asks you to work on it or to pick one.

## Quick Navigation

- **[Development Standards](docs/DEVELOPMENT_STANDARDS.md)** — Required for all work.
- **[Repository Skills](#repository-skills)** — Task-specific engineering and NodeTool authoring workflows.
- **[Design System](docs/DESIGN.md)** — Required for React UI work.
- **[Native C++ and Qt](native/AGENTS.md)** — Memory, thread ownership and sanitizer rules for every project under `native/`.
- **[Native UI primitives](native/ui_primitives/AGENTS.md)** — Qt Quick presentation rules and the independent [native design specification](native/ui_primitives/DESIGN.md).
- **[Qt Quick performance](native/ui_primitives/PERFORMANCE.md)** — Required for native lists, grids and scrolling panels: virtualized views, row-level models, async images, frame measurement.
- **[UX Guidelines](docs/UX_GUIDELINES.md)** — Required for UI work: entry points, model defaults, keeping work, empty states, errors, labels, small windows. Drawn from the UX research studies.
- **[UI Primitives Strategy](web/src/components/ui_primitives/STRATEGY.md)** — Required for frontend work.
- **[Harness-First Engineering](docs/HARNESS_FIRST.md)** — The doctrine: every surface headlessly drivable, the registry, `nodetool harness audit`
- **[Agent Harnesses & Tooling](#agent-harnesses--tooling)** — Validate, debug, run, single-node, browser, deploy, trace (the tools that close the build→verify loop)
- **[Harness Reference](docs/harnesses.md)** — Every harness and agent tool surface in full: flags, what it simulates, the design behind it. CLI flags: [docs/cli.md](docs/cli.md)
- **[Production Deploy (Docker)](docs/docker-production-deploy.md)** — How `main` reaches api.nodetool.ai: the release gates, restricted SSH, and rolling drain
- **[Dev Environment](docs/dev-environment.md)** — Sandboxed/proxied `npm install`, WebGPU without a Vulkan driver, building the VST instrument host
- **[TypeScript Backend](packages/AGENTS.md)** — TypeScript backend packages (`packages/`), and the index of the per-package overlays
- **[Agent System](packages/agents/AGENTS.md)** — Package rules and the index of implementation notes: sandbox, capabilities, planning, evals, tuning
- **[Agent Architecture & Tools](docs/AGENTS.md)** — Agent architecture, tools, skills, workflow nodes
- **[JavaScript Sandbox](docs/javascript-sandbox.md)** — The QuickJS guest: capabilities, limits, imports, security model, and how the Code node and CodeAct use it
- **[Editor packages](docs/editor-packages-design.md)** and the [native Pi Roam editors](docs/editor-packages-design.md#native-pi-roam-editors)
- **[Web UI](web/src/AGENTS.md)** — React web application
  - [Components](web/src/components/AGENTS.md), [Stores](web/src/stores/AGENTS.md), [Contexts](web/src/contexts/AGENTS.md), [Hooks](web/src/hooks/AGENTS.md), [Utils](web/src/utils/AGENTS.md), [ServerState](web/src/serverState/AGENTS.md), [Lib](web/src/lib/AGENTS.md), [Config](web/src/config/AGENTS.md)
- **[Testing](web/TESTING.md)** — Web testing guide (Jest, React Testing Library, Playwright)
- **[Native chat](native/chat/AGENTS.md)** — Qt Quick chat component and standalone app
- **[Electron](electron/src/AGENTS.md)** — Desktop app
- **[Native Game](native/game/AGENTS.md)** — C++ game documents and worker
- **[Mobile](mobile/AGENTS.md)** — React Native / Expo app
- **[Scripts](scripts/AGENTS.md)** — Build and release scripts
- **[Marketing site](marketing/AGENTS.md)** — Recipe pages, production media, generated catalog data, and media verification
- **[Workflow Runner Example](examples/workflow_runner/AGENTS.md)** — Embeddable workflow-runner example app
- **[Error Tracing](docs/error-tracing.md)** — Redacted error traces in the deployment database: capture points, redaction, agent tools, Supabase RLS and opt-in sync
- **[Agent Model Routing](docs/agent-model-routing.md)** — Which model implements, fixes and reviews delegated agent work, the review pipeline and fix-agent prompt rules
- **[Product Analytics](docs/analytics.md)** — Opt-in anonymous analytics: the typed event schema, consent per client, the ingest route, retention
- **[URL Egress Inventory](docs/url-egress-inventory.md)** — Every surface that fetches a caller-provided URL, the one address table, and the SSRF policy each surface applies
- **[Writing Style](docs/WRITING_STYLE.md)** — Anti-slop prose rules and the forbidden-expressions list for all docs and Markdown
- **[Docs Editorial Spec](docs/docs-editorial.spec.md)** — What a published docs page must show and cut, page archetypes, and the `check:docs-prose` lint
- **[Brand & Verbal Guidelines](docs/BRAND.md)** — Positioning, voice, messaging pillars, and product lexicon for anything user-facing


### Standards by Task

Use these sections for the detailed rules summarized below.

| Task | Canonical sections |
|---|---|
| Language and runtime | [TypeScript](docs/DEVELOPMENT_STANDARDS.md#1-typescript), [ES modules](docs/DEVELOPMENT_STANDARDS.md#2-es-modules--node-runtime), [error handling](docs/DEVELOPMENT_STANDARDS.md#18-error-handling) |
| Components and state | [React](docs/DEVELOPMENT_STANDARDS.md#3-react), [Zustand](docs/DEVELOPMENT_STANDARDS.md#4-zustand), [TanStack Query](docs/DEVELOPMENT_STANDARDS.md#6-tanstack-query-v5), [ReactFlow](docs/DEVELOPMENT_STANDARDS.md#7-reactflow-12) |
| UI quality | [MUI and primitives](docs/DEVELOPMENT_STANDARDS.md#5-mui-v7--emotion--ui-primitives), [accessibility](docs/DEVELOPMENT_STANDARDS.md#14-accessibility-a11y), [performance](docs/DEVELOPMENT_STANDARDS.md#15-performance) |
| Native Qt UI | [Native presentation rules](docs/DEVELOPMENT_STANDARDS.md#23-native-qt-ui), [native design specification](native/ui_primitives/DESIGN.md), [Qt Quick performance](native/ui_primitives/PERFORMANCE.md) |
| API and persistence | [Fastify](docs/DEVELOPMENT_STANDARDS.md#9-fastify-http--websocket-server), [Drizzle](docs/DEVELOPMENT_STANDARDS.md#10-drizzle-orm), [Zod](docs/DEVELOPMENT_STANDARDS.md#11-zod-validation), [WebSocket protocol](docs/DEVELOPMENT_STANDARDS.md#13-websocket-protocol) |
| Verification and diagnostics | [testing](docs/DEVELOPMENT_STANDARDS.md#8-testing), [observability](docs/DEVELOPMENT_STANDARDS.md#17-observability), [enforcement](docs/DEVELOPMENT_STANDARDS.md#22-enforcement) |
| Security boundaries | [application security](docs/DEVELOPMENT_STANDARDS.md#16-security), [Electron security](docs/DEVELOPMENT_STANDARDS.md#12-electron-security) |
| Delivering changes | [documentation and comments](docs/DEVELOPMENT_STANDARDS.md#19-documentation--comments), [commits and PRs](docs/DEVELOPMENT_STANDARDS.md#20-git-commits-prs), [dependencies](docs/DEVELOPMENT_STANDARDS.md#21-dependencies--versions) |

## Repository Skills

Skills live in `.agents/skills/`, which is the path Codex scans. The `.claude`
symlink exposes the same files to Claude Code; a skill that must be
typed rather than invoked on its own says so once for each agent, in
`disable-model-invocation` and in `agents/openai.yaml`. Use a skill when
requested or when its description and invocation policy match the task. Read the selected `SKILL.md`, then only
the supporting references needed for the current operation. User instructions
take precedence over skill guidelines.

Two kinds sit in that directory. An **engineering skill** is a real directory
and directs work on this repository. A **NodeTool skill** teaches a product
surface, so it ships to every install as a system skill: the document lives in
[`packages/system-skills/<name>/`](packages/system-skills/README.md) and
`.agents/skills/<name>` is a symlink to it. Edit the shipped copy, never a
second one, and keep it to a single `SKILL.md` — `load_skill` returns one
document and nothing else in the directory reaches the product.
`npm run check:agents-docs` enforces both.

| Task | Skill |
|---|---|
| Implement an existing spec or tickets | [implement](.claude/skills/implement/SKILL.md) |
| Diagnose code failures or performance regressions | [diagnosing-bugs](.claude/skills/diagnosing-bugs/SKILL.md) |
| Review a diff, branch, or PR | [code-review](.claude/skills/code-review/SKILL.md) |
| Remove unnecessary code or prose from a requested change | [unslop](.claude/skills/unslop/SKILL.md) |
| Develop behavior test-first | [tdd](.claude/skills/tdd/SKILL.md) |
| Write or repair web and workflow Playwright tests | [e2e-testing](.claude/skills/yts806379-everything-claude-code-e2e-testing/SKILL.md) |
| Fine-tune a local chat model: sample, train on Runpod, evaluate, analyse | [finetune-chat-model](.claude/skills/finetune-chat-model/SKILL.md) |
| Run blind first-time-user QA through the browser (typed only) | [agentic-qa](.claude/skills/agentic-qa/SKILL.md) |
| Run a UX research study with blind agent participants and track its insights (typed only) | [ux-research](.claude/skills/ux-research/SKILL.md) |
| Remove AI tells from prose | [humanizer](.claude/skills/humanizer/SKILL.md) |
| Map source structure before reading selected code | [ast-grep-outline](.claude/skills/ast-grep-outline/SKILL.md) |
| Write or modernize C++, such as `native/timeline/` | [modern-cpp](.claude/skills/modern-cpp/SKILL.md) |
| Design module interfaces and test boundaries | [codebase-design](.claude/skills/codebase-design/SKILL.md) |
| Turn an agreed discussion into a spec or dependent tickets | [to-spec](.claude/skills/to-spec/SKILL.md), [to-tickets](.claude/skills/to-tickets/SKILL.md) |
| Create or edit a NodeTool workflow graph | [nodetool-workflow-builder](.claude/skills/nodetool-workflow-builder/SKILL.md) |
| Create or update a NodeTool node implementation | [nodetool-custom-node-developer](.claude/skills/nodetool-custom-node-developer/SKILL.md) |
| Higgsfield provider nodes | [higgsfield-nodes](packages/higgsfield-nodes/AGENTS.md) |
| Diagnose a failed run on any NodeTool surface | [nodetool-troubleshooter](.claude/skills/nodetool-troubleshooter/SKILL.md) |
| Direct storyboards, render shots, and assemble timelines | [storyboard-core](.claude/skills/storyboard-core/SKILL.md) |
| Build or repair a mini app | [nodetool-app-builder](.claude/skills/nodetool-app-builder/SKILL.md) |
| Repair delivered footage: cutout, upscale, outpaint, lip sync | [nodetool-video-post](.claude/skills/nodetool-video-post/SKILL.md) |
| Write sandbox JavaScript: Code nodes, JS scripts, packs | [nodetool-js-scripting](.claude/skills/nodetool-js-scripting/SKILL.md) |
| Build or edit a sketch (image document) | [nodetool-sketch](.claude/skills/nodetool-sketch/SKILL.md) |
| Build, edit or render a 3D model | [nodetool-3d-scene](.claude/skills/nodetool-3d-scene/SKILL.md) |
| Block out a shot in 3D as a reference for video generation | [blockout-3d](.claude/skills/blockout-3d/SKILL.md) |
| Write or revise a NodeTool skill, user or shipped | [nodetool-skill-author](.claude/skills/nodetool-skill-author/SKILL.md) |
| Configure providers, credentials and model selection | [nodetool-model-provider-config](.claude/skills/nodetool-model-provider-config/SKILL.md) |
| Build ingestion, vector indexing and retrieval | [nodetool-rag-indexing](.claude/skills/nodetool-rag-indexing/SKILL.md) |
| Build a browser automation agent | [nodetool-browser-agent](.claude/skills/nodetool-browser-agent/SKILL.md) |
| Integrate over REST, tRPC, WebSocket, MCP or the chat API | [nodetool-api-reference](.claude/skills/nodetool-api-reference/SKILL.md) |
| Deploy or operate a server or worker | [nodetool-deployment](.claude/skills/nodetool-deployment/SKILL.md) |
| Build a playable native game or an asset pack | [native-game](.claude/skills/native-game/SKILL.md) |

The full shipped set, including the model-line prompting guides and the motion
craft skills, is in
[packages/system-skills/README.md](packages/system-skills/README.md).

Use [ask-matt](.claude/skills/ask-matt/SKILL.md) when the user asks which
engineering workflow fits. See [skill maintenance guidance](.claude/README.md#maintaining-skills)
when updating skills.

## Architecture

Use this map to select an area overlay. Package dependencies are declared in
workspace manifests. Build in dependency order with `npm run build:packages`.

| Area | Location |
|---|---|
| Shared messages and schemas | `packages/protocol/` |
| Configuration, secrets, auth, storage | `packages/{config,security-core,security,auth,storage}/` |
| Persistence contracts and selected database adapters | `packages/{models-core,database-sqlite,database-postgres}/`, full `packages/models/` |
| Node definitions and registry | `packages/node-sdk/`, domain node packages, `packages/base-nodes/` re-exports |
| Lean providers, workspace and actor execution | `packages/{runtime-core,execution-core,nodes-core}/` |
| Full processing context and kernel compatibility exports | `packages/runtime/`, `packages/kernel/` |
| HTTP-independent asset, document, search, archive, error and pack services | `packages/{asset-services,document-services,search-services,workflow-services,project-services,error-trace-services,pack-host}/` |
| Planning and execution agents, chat | `packages/agents/`, `packages/chat/` |
| Lean execution host and default CLI | `packages/{server-core,server-minimal,cli}/` |
| Pack metadata, authorized installation and full node registration | `packages/{pack-core,pack-manager,node-catalog}/` |
| Full API and browser automation | `packages/websocket/`, `packages/browser/` |
| Independently installed CLI command features | `packages/cli-{workflow,harness,chat,models,admin,mcp,server,apps,game,timeline,sketch,script}/` |
| Shared CLI utilities and optional command implementation libraries | `packages/cli-{common,execution,local,providers}/` |
| Shared app state, pricing, 3D documents, RAG | `packages/{app-runtime,model-pricing,model3d,vectorstore}/` |
| Shared QuickJS worker, optional dependency compiler and guest-only packs | `packages/sandbox-runtime/`, `packages/sandbox-compiler/`, `packages/sandbox-packs/` (packs are not workspaces) |
| Browser document client and hosts | `packages/{document-client,editor-host-memory,editor-host-server}/` |
| React editors, UI and view state | [Editor packages](docs/editor-packages-design.md#f3-editors), [UI kit](packages/ui/README.md), [editor kit](packages/editor-kit/README.md) |
| Creative Canvas | [Shared core](packages/canvas-core/README.md), [native Pi Roam plugin](plugins/pi-roam-canvas/README.md) |
| Web, desktop, mobile | `web/`, `electron/`, `mobile/` |
| Product-demo recordings | `demo/`, `web/src/demo/` ([guide](demo/README.md)) |

The default [CLI](packages/cli/README.md) and [execution server](packages/server-minimal/README.md)
compose the lean packages. Authoring, chat, MCP and deployment commands live in
independently installed [command features](docs/cli.md#install-command-features).
Keep their dependency separation and packed-consumer checks described in the
[backend rules](packages/AGENTS.md#package-dependency-order).

### Cross-Package Rules

- Use ESM and `@nodetool-ai/<package>` imports across packages. Never import
  from `dist/` in source. Relative imports need `.js` in compiled output.
- A project is a folder. `Workspace` is the code interface to it: a local
  directory, or a key prefix in object storage in the cloud. A run's
  `context.workspace` is its project's folder, and `.nodetool/` in it is
  reserved. See [Project folders](docs/workspaces.md).
- Access run files through `context.workspace`: `read`, `write`, `list`, `stat`,
  `copy`, `move`, `delete` with folder-relative paths. Do not branch on local
  versus cloud storage. `workspace.localDir` is null for virtual workspaces.
  Host binaries stage files through `materialize`/`absorb` and `scratchDir`.
  Nodes holding live files must require a local workspace. `context.workspaceDir`
  is deprecated.
- Workflow WebSocket messages use MsgPack and existing serialization helpers.
  REST uses JSON. Frontend connections use `GlobalWebSocketManager`, never new
  `WebSocket` instances. Frontend tools use the `ui_` prefix.
- The lean text adapter and workspace implementation live in
  [`runtime-core`](packages/runtime-core/README.md). Full provider adapters live
  in `packages/runtime/src/providers/`. Python nodes connect
  lazily through `PythonStdioBridge` using length-prefixed MsgPack over stdio.

#### Resource ID Principles

- Generated resource IDs are 32 lowercase hexadecimal characters. Keep the
  full ID in models, stores, documents, messages, URLs, and internal APIs.
  Preserve named IDs such as `personal:<user_id>` and legacy IDs verbatim.
- Agent-facing output may shorten a full resource ID to its first 12
  characters through `shortResourceId` from `@nodetool-ai/protocol`. Compact
  only fields that identify resources (`id`, `*_id`, `*_ids`, and resource
  URIs). Never truncate hashes, etags, external IDs, or arbitrary strings.
- Every boundary that accepts an agent-visible resource ID must accept either
  the full ID or an exact 12-character prefix. Resolve a prefix only when it
  has one match in the caller's authorized scope. Return an ambiguity error
  when it has multiple matches. Never guess or use `startsWith` without the
  exact-length and uniqueness checks.
- Return one ID form consistently within a tool result. Do not expose a short
  ID and then require the full ID in a related tool call.
- Temporary media handles are not persistent resource IDs. Preserve their
  scheme or filename, resolve them only through the current run's temporary
  storage, and do not require a database asset row. Register handles with the
  context that created them. A filename's shape alone cannot authorize a read.
- Add a boundary test whenever an ID crosses between models, agent compaction,
  REST or tool input, browser state, or temporary storage. The test must use
  the same ID form that the upstream boundary returns.

### Frontend Rules

Read [Design System](docs/DESIGN.md), [UX Guidelines](docs/UX_GUIDELINES.md)
and [Primitives Strategy](web/src/components/ui_primitives/STRATEGY.md) before
UI work. Use [Standards by Task](#standards-by-task) for React, state,
accessibility, and performance rules.

- Use [shared UI primitives](packages/ui/README.md) in editor packages.
  Web callers can use `web/src/components/ui_primitives/` for app adapters.
  Keep raw MUI controls inside the UI kit and web primitives. Create a primitive if none fits.
  Migrate raw MUI usage and fix design-token violations in every UI file touched.
- Use `sx` for one-off styles. Define reusable `styled()` primitives in the
  [UI kit](packages/ui/README.md) or web primitives. Prefer `FlexRow`/`FlexColumn` for flex layout. Use `Box` when
  significant additional `sx` overrides are needed.
- Use theme colors and named `SPACING`/`GAP`/`PADDING`, typography,
  `BORDER_RADIUS`, `MOTION`, and `Z_INDEX` tokens. No raw size, color, radius,
  transition, or z-index values. Font weights are `400`, `500`, or `600`.
- Follow the [editor import rules](docs/editor-packages-design.md#enforcement)
  and the [headless UI architecture](docs/plans/headless-ui-architecture.md).
  In `F2`/`F3` packages (`packages/editor-kit`, `packages/*-editor`), do not
  import `@mui/*`, `@emotion/*`, `@base-ui/*`, `lucide-react`, `@radix-ui/*`,
  or `@floating-ui/*` directly. Route controls and icons through `@nodetool-ai/ui`
  (`F1`) and follow the styling hierarchy: primitive props, semantic variants,
  `@layer nt.editors` `.nt-*` package CSS reading `--nt-*` tokens, and inline
  `style` only for runtime geometry or `--nt-*` variables. Check progress with
  `npm run audit:editor-decoupling` and enforce the ratchet with
  `npm run lint:editor-architecture` (chained into `npm run lint`).
  Keep application services in `web/src/editor_host/`. For Pi Roam, follow the
  [plugin guides](docs/editor-packages-design.md#native-pi-roam-editors) and their SDK controls and tests.
- Render stored media through `ResponsiveImage`, `VideoPlayer`, or
  `AudioPlayback` with a `locator` prop in web or the [editor kit](packages/editor-kit/src/media.tsx).
  `asset://<id>` and media refs are
  identifiers, never `src`/`poster` URLs. The `src` prop accepts a
  `ResolvedMediaUrl` from `utils/resolveMediaUri.ts` or
  `hooks/useResolvedMediaUri.ts`. The boundary is checked by
  `design-tokens/no-unresolved-media-src` and
  `web/src/__tests__/mediaResolutionBoundary.test.ts`. See the
  [media resolution boundary](web/src/components/ui_primitives/STRATEGY.md#media-resolution-is-the-rendering-boundary).
- Zustand holds client state, delivered through typed context hooks and read
  with selectors. TanStack Query holds server state. Follow the central
  standards for effects, memoization, and mutation invalidation.

### File & Naming Conventions

Components, store files, types, and interfaces use PascalCase. Hooks use
camelCase with a `use` prefix and descriptive names. Utilities use camelCase.
Constants use UPPER_SNAKE_CASE. Tests use the source name plus `.test.ts(x)`
in the area's existing test directory (`__tests__/` or package `tests/`).
Give custom hooks explicit return types. Use braces for control statements
and `Array.isArray()` to identify arrays.

Import order: React/core libraries, third-party libraries, stores/contexts,
components, utilities/types, then styles.

## Prerequisites

```bash
nvm use                 # Required Node version from .nvmrc
npm install             # Install workspace dependencies
npm run build:packages  # Build backend packages in dependency order
```

In a fresh agent container (Claude Code on the web, Codex, or another
sandboxed or proxied checkout), run [`scripts/setup-agent-env.sh`](scripts/setup-agent-env.sh) instead of
`npm install`. It installs dependencies with the flags that survive a proxy,
links workspaces missing from a cached tree, and creates `.env` with a
`SECRETS_MASTER_KEY`. In a new git worktree it clones `node_modules/` and
`dist/` from the main checkout with copy-on-write (APFS, btrfs, XFS) and
installs only when the file system cannot clone. It is idempotent, so run it
at the start of every session. Then run `npm run build:packages`.

`npm start` performs first-run setup (`npm run bootstrap`) and starts the API
on port 7777. `npm run dev` adds the web UI and `npm run doctor` reports
environment state. Python 3.11+ with conda is optional for Python nodes.
Slash commands are in [.claude/README.md](.claude/README.md).

- On missing-module/type-definition failures in untouched files, install
  dependencies first, then rerun checks before investigating further. A
  workspace added since the last install has no `node_modules/@nodetool-ai/`
  link and fails every build that imports it. Run `npm install` to link it.
- Run `npm run media:pull` in a new checkout. Example media lives on
  media.nodetool.ai, and tests read it from disk. See
  [package media](packages/base-nodes/AGENTS.md#package-media-nodetoolassetsnodetool-basemediajson).
- Run `npm run build:packages` before `test:affected` and `harness gate`.
  Selfchecks that run the CLI fail on a missing command-feature `dist/` output, which
  looks like a gate failure but is an unbuilt tree.
- The runtime and base-nodes suites need a Vulkan ICD, as in CI (the
  [CI image](docker/ci/README.md) ships it). Install
  `mesa-vulkan-drivers` before a suite-wide run. Media runs through
  `@nodetool-ai/runtime/media`, which spawns the `ffmpeg` CLI, so the suites
  need `ffmpeg` on `PATH` or at `NODETOOL_FFMPEG_PATH` (the CI image installs
  it). Make test media with `@nodetool-ai/runtime/media/testing`, never the CLI.
- SQLite uses Node's built-in `node:sqlite`, and remaining native modules ship
  N-API prebuilds, so no `postinstall` `node-gyp` rebuild is required.
- For sandbox/proxy download failures, use `npm install --ignore-scripts` only
  for lint/typecheck work. See [Dev Environment](docs/dev-environment.md).
- Agent shared-shader timeline qualification requires the optional `webgpu`
  addon and an adapter, including Mesa lavapipe on headless Linux. Run real
  adapter-backed tests without skips. For lavapipe, unset `DISPLAY` and set
  both `VK_ICD_FILENAMES` and `VK_DRIVER_FILES` to the installed lavapipe ICD
  JSON path. `VK_DRIVER_FILES` takes precedence. Keep deliberately missing-addon
  and missing-adapter tests separate from adapter-backed rendering coverage.
  See [S5 qualification](docs/plans/color-precision/results/s5-agent-rendering.md)
  for the migration gate and the unchanged production caller boundary.
- “No WebGPU adapter available (Node/Dawn)” requires a Vulkan ICD such as
  lavapipe. Do not skip the test. Follow the
  [headless WebGPU setup](docs/dev-environment.md#webgpu-on-a-headless-machine).
- `mobile/` has a separate dependency tree and is not a root workspace. Use
  `npm --prefix mobile …`, never `--workspace=mobile`. Build protocol before
  mobile typecheck, which the root `npm run typecheck` includes. Install its
  tree with `npm --prefix mobile ci`. `npm --prefix mobile install` rewrites
  `mobile/package-lock.json`, so revert that file if it changes.
  Its `@nodetool-ai/app-runtime` source mapping must agree
  across `mobile/metro.config.js`, `tsconfig.json`, and `jest.config.js`.
- Node packages using decorators and loading from `dist/` (`base-nodes`,
  `node-sdk`, `fal-nodes`, `replicate-nodes`, `elevenlabs-nodes`) need
  `npm run build:packages` after edits and before `npm run dev`.
- Give a new worktree its dependencies with `scripts/setup-agent-env.sh`,
  which clones every `node_modules/` and `dist/` from the main checkout
  instead of running `npm install`. It uses copy-on-write clones on macOS
  (APFS) and Linux reflink file systems (btrfs, XFS).
  Rebuild with `npm run build:packages`. After a
  dependency change, check the package's placement with `npm explain` and
  run `npm run fix:lockfile-libc`. See
  [worktrees with cloned dependencies](docs/dev-environment.md#worktrees-with-cloned-dependencies-macos-and-linux).

## Build, Lint & Test Commands

Run from the repository root unless noted. Use [package.json](package.json) for
the full script list and [testing standards](docs/DEVELOPMENT_STANDARDS.md#8-testing)
for test design.

| Task | Command |
|---|---|
| Backend and Vite development servers | `npm run dev` |
| Backend only, port 7777 | `npm run dev:server` |
| Electron against Vite, with conda environment | `npm run electron:dev` |
| Build all / backend packages | `npm run build` / `npm run build:packages` |
| Test one backend package | `npm run test --workspace=packages/<name>` |
| Watch one backend package | `npm run test:watch --workspace=packages/<name>` |
| Inspect affected test selection | `npm run test:affected -- --dry-run` |
| Run the C++ (ctest) tests affected by a change | `npm run test:affected:native` |
| Full aggregate check, when explicitly needed | `npm run check` |

### Mandatory Post-Change Verification

After any code change, run these four checks. All must pass before declaring
completion:

```bash
npm run test:affected
npm run typecheck
npm run lint
npm run dev:nodetool -- harness gate --base origin/main
```

Use these for routine verification. Do not substitute the full `npm run test`
and `npm run test:packages` suites. Run additional checks only when a documented
trigger below applies or the diff crosses a dependency the selection misses.
For documentation-only changes, check affected links and run
`npm run check:agents-docs` when agent instructions change.

`test:affected` selects from commits since the merge-base with `origin/main`
plus working-tree changes. Backend tests run through Turbo with dependency
builds. App-only changes select related Jest tests. Changes to app dependencies
select the app's whole suite. A file outside every workspace selects the checks
that `PATH_CHECKS` lists for it, such as `validate:examples` for an example
generator. A change under a native CMake project such as `native/graph-runner/`
runs `npm run test:affected:native`. It reads the project's configured build
directory and runs only the ctest tests whose sources, headers, scripts or
bundles changed. Nested projects such as `native/media-store` count as projects,
and `--components` lists the projects a change reaches without a build. Any other non-documentation file outside every workspace selects all
suites. Use `-- --base <ref>` to change the base or pass file paths to inspect
selection. If you change `buildPlan` in `scripts/test-affected.mjs`, update
`scripts/__tests__/test-affected.test.mjs`.

`harness gate` selects selfchecks through
`packages/cli-harness/src/harness/registry.ts`. Add `--dry-run` to inspect its plan.
See [gate selection](docs/HARNESS_FIRST.md#the-gate) and
[CLI flags](docs/cli.md#nodetool-harness-gate-files). Run known affected
suites directly when a shared fixture or generated file creates an undeclared
dependency. Passing lint does not prove tests pass.

### Claims, Checks, and Measurements

See [Harness-First rules](docs/HARNESS_FIRST.md#the-rules) for reproduction and
verification requirements.

- Prove a new check fails on deliberately invalid input, then restore it.
  File audits must also assert that they inspected something.
- Reproduce bugs before fixing them and ship the reproduction. Reproduce a
  proposed rule's failure before enforcing it. Until then, report the concern.
- Claims about “all” call sites or files require enumeration. Scope conclusions
  to what you inspected. Comments are hypotheses, not evidence of behavior.
- Capture the exit status of the command being measured. A successful pipe to
  `head` does not prove its producer succeeded. `pgrep -f` can match its own
  calling shell. Recheck surprising results with an independent measurement.
- After programmatic edits, check bytes for stray control characters. Exercise
  graph/list algorithms on large inputs to catch accidental quadratic work.

## Common Pitfalls

### Deployment & Packaging

- Production ships a self-contained GHCR image to the Docker host. Backend, `web/dist`,
  and workflow examples deploy together through `.github/workflows/docker.yml`,
  `fly-deploy.yml` (named **Deploy to Docker**), and the adjacent
  `nodetool-deploy/rolling-deploy.sh`. Follow the
  [production deploy guide](docs/docker-production-deploy.md). Self-hosting uses
  `docker-compose.yml` or `packages/deploy`, not the retired `deploy.sh`. See
  [deployment commands](docs/cli.md#nodetool-deploy).
- `node scripts/docker-smoke.mjs http://localhost:7777` checks a running image's
  app. Local auth trusts loopback inside the container, so this smoke setup
  needs `--network host`.
- The packaged Electron backend flattens paths into `server.mjs`. Register
  runtime data in `PACKAGE_RUNTIME_ASSETS`
  (`packages/config/src/package-asset-registry.ts`) and load JSON via
  `loadPackageAssetJson` from `@nodetool-ai/config`, not paths relative to
  `import.meta.url`. See [packaged file layout](electron/src/AGENTS.md#packaged-file-layout).
- Bundling stages one version per package name in flat `_modules/`, so hoisted
  version conflicts can appear only in the artifact. Run `npm run backend:smoke`
  after changing `scripts/bundle-backend.mjs`, native dependencies, or lazy
  backend loads.

### Generated Files

- Never hand-edit price catalogs. Use `npm run generate:fal`,
  `npm run generate:kie`, or `npm run sync:genspend` (after `build:packages`).
  Check GenSpend drift with `npm run sync:genspend:check`. Pin or block matches
  in `scripts/genspend/aliases.json`. Price changes require review, not
  auto-merge. See [model-pricing](packages/model-pricing/README.md).
- Provider codegen drift checks use checked-in fixtures without live schema,
  pricing, or timestamp inputs: `npm run generate:fal:check` and
  `npm run generate:kie:check`. Refresh intended fixture output with
  `node scripts/provider-codegen-check.mjs --provider <fal|kie> --write`.
  The gate must compare output and fail on differences or an empty comparison.
  See [FAL codegen](packages/fal-codegen/README.md) and
  [KIE codegen](packages/kie-codegen/README.md).
- FAL and Replicate nodes exist only for ids in their codegen `src/configs/`,
  and Gemini image models are listed by hand. `npm run check:provider-gaps`
  (needs provider keys) lists upstream models with no node. It runs weekly in
  `model-watch.yml` and opens a `provider-gap` issue. Skip a model on purpose in
  `scripts/provider-gaps/ignore.json`, with the reason. The same run asks Gemini
  for the Veo ids NodeTool offers and the ids in
  `scripts/provider-gaps/served.json`, and opens a `provider-drift` issue for
  any it no longer serves.
- Anti-slop override blocks are generated. Do not hand-edit them. The backlog
  config is report-only (`npm run lint:anti-slop`), while enforced rules run
  inside `npm run lint`. Use `lint:anti-slop:count`, `:targets`, `:write`, and
  `:check`. See [Working the backlog](tools/oxlint/anti-slop/README.md#working-the-backlog).

### Nested Claude Agent Sessions

The Claude Agent provider runs the installed `claude` CLI headless. In nested
sessions, strip `CLAUDECODE` and `CLAUDE_CODE_*`, `CLAUDE_SESSION_*`,
`CLAUDE_ENABLE_*`, `CLAUDE_AFTER_*`, `CLAUDE_AUTO_*` variables. Run as a
non-root user because the CLI refuses `bypassPermissions` at uid 0 outside a
sandbox. Preserve `ANTHROPIC_BASE_URL`, `HTTP_PROXY`, and `HTTPS_PROXY` for
routing. See [Claude Agent provider](docs/AGENTS.md#claude-agent-provider).

## Agent Harnesses & Tooling

Prefer existing harnesses to custom scripts. Read the relevant entry in
[Harness Reference](docs/harnesses.md) before first use in a session. Full flags
are in [CLI Reference](docs/cli.md).

Run CLI commands from source with `npm run dev:nodetool -- <command>`, or from
built output with `npm run nodetool -- <command>` after `build:packages`.
When inside an in-product agent context, prefer the available agent/MCP tools
from `packages/agents/src/tools/mcp-tools.ts` over shell commands.

| Need | Command or tool |
|---|---|
| [Check native Qt presentation](native/ui_primitives/README.md) | `python3 native/ui_primitives/tools/check_design.py --strict` and `python3 native/ui_primitives/tools/check_dependencies.py` |
| [Validate a graph before running it](docs/harnesses.md#nodetool-validate-static-workflow-check) | `nodetool validate <id\|file.json\|file.ts>` / `validate_workflow` |
| [Isolate a node](docs/harnesses.md#nodetool-node-run-single-node-harness) | `nodetool node run <type> --props '{…}' [--no-secrets]` |
| [Run and inspect a workflow](docs/harnesses.md#nodetool-debug-workflow-debug-harness) | `nodetool debug <id\|file>` / `debug_workflow` |
| [Recheck a file on save](docs/harnesses.md#nodetool-debug-workflow-debug-harness) | `nodetool debug file.ts --watch` |
| [Inspect a browser-specific failure](docs/harnesses.md#nodetool-debug-workflow-debug-harness) | `nodetool debug <id> --browser --trace --stages` |
| [Measure a native game's tick and frame cost](docs/harnesses.md#native-game-performance-game-bench-game-capture-game-perf) | `nodetool game perf <file> --inputs route.json --fail-on-budget` |
| [Build and verify a mini app](docs/harnesses.md#nodetool-app-build-mini-app-build-harness) | `nodetool app build "<prompt>" -p <provider> -m <model>` / `debug_app` |
| [Execute a workflow](docs/harnesses.md#nodetool-run-dsl-workflows) | `nodetool run <file>` / `run_workflow` / `start_background_job` |
| [Author a workflow as a TypeScript project](docs/cli.md#nodetool-workflows-init-name) | `nodetool workflows init <name>`, `tsc --noEmit`, `nodetool dsl push <file.ts>` |
| [Inspect changed workspaces](docs/harnesses.md#nodetool-affected-changed-file--workspace-mapping) | `nodetool affected` |
| [Find complex, under-tested functions](docs/harnesses.md#npm-run-crap-crap-scores-for-typescript) | `npm run crap -- --changed --run-coverage` |
| [Check capability coverage](docs/harnesses.md#nodetool-harness-registry-coverage-audit-and-the-gate) | `nodetool harness capabilities` / `npm run capabilities:check` |
| [Probe provider contracts](docs/harnesses.md#npm-run-probeproviders-provider-contract-probes) | `npm run probe:providers` |
| [Measure agent task completion](docs/harnesses.md#nodetool-jtbd-jobs-to-be-done--the-optimization-loop) | `nodetool jtbd run` / `jtbd optimize` |
| [Find mutants the tests miss](docs/harnesses.md#npm-run-mutate-mutation-testing-for-typescript) | `npm run mutate -- --base origin/main packages/<name>/src` |
| [Check GPU worker and self-hosted rollout fixtures](docs/harnesses.md#gpu-worker-and-self-hosted-rollout-fixtures) | `npm run test --workspace=packages/compute -- provider-lifecycle-harness` / `--workspace=packages/deploy -- self-hosted-rollout-harness` |
| [Run shipped resource fixtures](docs/harnesses.md#graph-resource-fixtures) | `npm run fixtures:graph-resources` |
| [Inspect generation status, cost, and assets](docs/harnesses.md#nodetool-generations) | `nodetool generations list\|get\|await\|cancel\|reconcile\|sweep` |

Other task references:

| Task | Documentation |
|---|---|
| Graph authoring, jobs, assets | [Workflows](docs/harnesses.md#nodetool-workflows), [jobs](docs/harnesses.md#nodetool-jobs), [assets](docs/harnesses.md#nodetool-assets) |
| Scripts and storyboards | [Script/storyboard link design](docs/script-storyboard-link/design.md), [script voicing](docs/harnesses.md#script-voicing-tools-no-workflow-no-browser), [storyboard rendering](docs/harnesses.md#storyboard-render-tools-no-workflow-no-browser) |
| 3D scenes and games | [3D tools](docs/harnesses.md#3d-scene-tools-no-editor-no-browser), [native game pipeline](docs/harnesses.md#native-game-pipeline-templates-staging-playtest-web-build), [game flow](docs/harnesses.md#game-flow-guided-design-and-asset-graph) |
| Entities and media | [Entity library](docs/harnesses.md#entity-library-tools-no-browser), [media analysis](docs/harnesses.md#media-analysis-tools-no-model), [timeline previews](docs/harnesses.md#nodetool-timeline-validate--debug-timeline-harness) |
| Chat and remote deployment | [Chat](docs/harnesses.md#nodetool-chat), [deployment and workers](docs/cli.md#deployment-and-workers) |

Selfcheck mappings live in the [harness registry](packages/cli-harness/src/harness/registry.ts).

### In-Browser Workflow Harness

The real-backend graph harness records canvas rendering, IO, traces, and
screenshots. From `web/`, use `npm run test:e2e-runner` or
`npm run test:e2e-runner:headed`. It also backs `nodetool debug --browser` and
`npm run test:debug-harness`. See [runner guide](web/src/e2e_runner/README.md).

For web E2E, build backend packages, then run `npx playwright install chromium`
and `npm run test:e2e` from `web/`. Playwright starts the servers. See
[Testing](web/TESTING.md). Electron main-process tests use Jest in
`electron/src/__tests__/` (`npm test` from `electron/`), with no Playwright suite.

## Observing Agent Execution

Runs emit an OpenTelemetry span tree with token usage and
`gen_ai.usage.cost_usd` on LLM spans. Use `--trace-file <f.jsonl>` or
`--trace-stdout pretty|json` on CLI runs, or `NODETOOL_TRACE_*` / OTLP variables.
See [span hierarchy and sinks](docs/harnesses.md#observing-agent-execution).

## Security

Follow [Security](docs/DEVELOPMENT_STANDARDS.md#16-security) and
[Electron Security](docs/DEVELOPMENT_STANDARDS.md#12-electron-security).

- Outbound fetches of URLs chosen by callers, providers, or models must use
  `safeFetch` or `fetchExternalMedia` from `@nodetool-ai/runtime`. A predicate
  checking the initial URL does not validate redirects. Maintain the
  [URL Egress Inventory](docs/url-egress-inventory.md). Its audit is
  `packages/runtime/tests/url-egress-audit.test.ts`.
