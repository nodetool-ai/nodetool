# PRD: Pi Roam + NodeTool Backend Integration (`nodetool.connect`)

## 1. Summary

Connect Pi Roam's native creative plugins (**Creative Canvas**, **Timeline**, and **Sketch**) to a live NodeTool server through one shared **`nodetool.connect`** plugin, without building a node graph editor inside Pi.

NodeTool remains the workbench for building workflows, running AI and GPU models, and storing large media. Pi Roam remains the collaborative room for people, phone access, workspace permissions, spend approvals, `@mentions`, and fast local editing.

## 2. Problem

Today, the native Pi Roam plugins (`nodetool.canvas`, `nodetool.timeline`, `nodetool.sketch`) are isolated frontends backed by Pi's SQLite store:

- **No AI or GPU execution.** Users and Pi session agents cannot generate images, video, audio, or run saved NodeTool workflows from inside Pi creative surfaces.
- **Media storage ceiling.** Binary files are stored in Pi SQLite and transferred over Pi's 1 MiB Chord WebSocket links, capping Timeline clips at 8 MiB and Canvas/Sketch images at 512–768 KiB.
- **Split-brain with the older prototype.** The earlier `nodetool.creative` plugin already proved server-side NodeTool proxying, Range media streaming, and crash-safe generation recovery, but it lives outside the shared plugin architecture and duplicates Creative Canvas.
- **Workflow editing does not fit Pi.** Editing multi-node DAGs in a narrow Pi session pane or on a phone is worse than NodeTool's own editor, while running proven NodeTool workflows and placing their outputs onto Pi surfaces fits Pi naturally.

## 3. Goals and Non-Goals

### Goals

- **G1.** Configure NodeTool once in Pi (Global, overridable per project) and share that connection across Canvas, Timeline, and Sketch.
- **G2.** Stream large media (up to 2 GiB uploads and HTTP Range seeking) directly between browsers and NodeTool through the Pi server, keeping binary blobs out of Pi SQLite and keeping NodeTool credentials out of the browser.
- **G3.** Run NodeTool media generation (`generate_media`) and saved NodeTool workflows (`run_job`) from Canvas, Timeline, and Sketch with preflight cost estimates, live progress, crash/restart recovery, and connection-wide daily USD budgets.
- **G4.** Support safe human-and-agent collaboration: session agents propose paid runs via Pi Requests, people approve on desktop or phone, and outputs land directly on the active Pi surface.
- **G5.** Preserve full offline and standalone degradation: Canvas, Timeline, and Sketch continue working without `nodetool.connect` installed or while NodeTool is unreachable.

### Non-Goals

- **NG1.** No node graph editor inside Pi Roam. Workflow authoring stays in NodeTool (and optionally via NodeTool MCP).
- **NG2.** No two-way live document sync between Pi and NodeTool. Each artifact has one owner.
- **NG3.** No browser-to-NodeTool direct connections. All traffic passes through the Pi server.
- **NG4.** No default-on NodeTool MCP exposure to all Pi agents until NodeTool ships an author-only MCP profile without spend tools.

## 4. Users, Roles, and Permissions

Pi's workspace roles map directly to NodeTool capabilities without exposing NodeTool credentials:

| Role | Connection visibility | Creative surfaces | Paid runs (generate / workflow) |
| --- | --- | --- | --- |
| **Viewer (Guest)** | Non-secret status only (`online`, `configured`, `serverVersion`, `budgetRemainingUsd`) | Read boards, sketches, timelines, and media previews/originals | Cannot run or propose |
| **Participant** | Non-secret status only | Edit boards, sketches, timelines, and upload media | Can fill inputs and **propose** a run (raises a Pi Request) |
| **Editor** | Non-secret status only | Full edit + send/export to NodeTool | Can **run** directly within the connection's daily budget |
| **Admin (Owner)** | Full config: NodeTool URL, `pi.secrets` token, daily USD budget, agent auto-approve threshold | Full edit | Full run + configure connection and approve requests |
| **Session Agent** | Non-secret status + allowed tools | Edit things via plugin worker tools | Split permission `atLeast: { people: editor, agents: admin }`. Agents **propose** runs via Pi Request unless under the Admin's auto-approve threshold |

## 5. Product Requirements

### 5.1 Shared Connection Plugin (`nodetool.connect`)

- **Configuration thing (`nodetool.connect.connection`):**
  - Declared as a Pi `override` configuration kind, typically created in Global and inherited by every project and session via `inEffectOf` / `inEffectAt`, overridable per project.
  - Fields: NodeTool origin URL (loopback `http://127.0.0.1:7777` first, remote HTTPS with `ntk_...` token in Phase 2), optional secret reference in `pi.secrets`, daily USD budget cap (`null` disables paid runs), and optional small per-run auto-approve cap for agents.
  - **Test connection** action probes `/health` (verifying minimum supported NodeTool version) and, when a token is set, a protected tRPC call (`projects.list`).
- **Media proxy HTTP routes:**
  - `GET /x/nodetool.connect/media/:workspace/:thing/:media/:variant` with signed `SignIns.urlToken`, `abortWhenLost` mid-stream revocation when a viewer loses access, HTTP `Range` 206/416, `ETag` refresh, deleted-asset detection, and `thumb_url` preview with `get_url` fallback.
  - `POST /x/nodetool.connect/upload/:workspace/:thing` streaming upload up to 2 GiB directly to NodeTool asset storage with orphan `deleteAsset` cleanup on failed commit.
- **Connection-wide Run Ledger and Daily Budget:**
  - Budget lives on the connection, not per board or editor, so a session agent cannot multiply spend by creating new things.
  - Before sending a run over `/ws`, the server reserves estimated USD and commits `state = "sent"` with a generated `requestId` / `jobId`.
  - After a disconnect or Pi restart, the server never auto-resends a `sent` run. It reconciles via `lookup_generations([requestId])` or `reconnect_job` with `last_seq` falling back to job lookup, then settles final cost atomically.
- **Offline behavior:**
  - When NodeTool is unreachable, existing Pi content, run history, and cached previews remain readable. Run and Generate buttons disable with a clear status reason. Paid runs are never queued indefinitely while NodeTool is off.
- **MCP integration:**
  - Optional `McpSignInSources` registration kept **off by default** so Pi agents cannot bypass Pi's budget via NodeTool's `execute_code` or spend tools.

### 5.2 Creative Canvas (`nodetool.canvas`)

- **NodeTool-backed media cards:** Support image, video, and audio cards backed by NodeTool asset references streamed through `/x/nodetool.connect/media/...` (with local fallback preserved for existing local cards and offline mode).
- **Generate onto the board:** Toolbar **Generate** sheet with mode (Image, Video, Audio/Speech/Music), NodeTool model picker, prompt, optional selected board cards as references, preflight cost estimate, and remaining daily budget. Places a live progress card immediately and replaces it with finished media cards on completion.
- **Run a saved NodeTool workflow onto the board:** Toolbar **Run workflow** sheet lists saved NodeTool workflows, renders the typed input form from `GET /api/sdk/v1/workflows/{id}/interface` (allowing selected board media cards to populate media inputs), runs `POST /api/sdk/v1/preflight` for cost, and runs the job. Output media cards land arranged inside a labelled frame on the board, and text outputs land as note cards.
- **Agent tools and mentions:** Worker tools for `list_workflows`, `generate` / `propose_generate`, `run_workflow` / `propose_workflow`, and `read_runs`. `@Board` mentions summarize recent runs and outputs.
- **Retire `nodetool.creative`:** Once Canvas reaches parity, remove the older `nodetool.creative` plugin.

### 5.3 Timeline (`nodetool.timeline`)

- **Streaming media storage:** When `nodetool.connect` is online, **Import media** uploads directly to `POST /x/nodetool.connect/upload/...` and `Preview` streams via `/x/nodetool.connect/media/...` with native HTTP Range seeking, lifting the 8 MiB local limit. Offline/disconnected mode keeps the existing 512 KiB chunked local upload path.
- **Generate clips onto tracks:** Toolbar **Generate** action creates video, image, voiceover, or music via `nodetool.connect` and inserts the result at the playhead on the matching track.
- **Clip actions:** Context actions on NodeTool-backed clips for **Isolate subject** and **Run workflow on clip** (feeding the clip asset ID into a saved workflow and inserting the output as a new clip).
- **One-way "Send to NodeTool":** Export action creates a real NodeTool Timeline sequence via tRPC `timeline.create` referencing the already-uploaded NodeTool asset IDs (uploading any remaining local clips first so no media links break). Local JSON and SRT exports remain available offline.

### 5.4 Sketch (`nodetool.sketch`)

- **Export to NodeTool:** Push flattened visible layers (or the active layer) as a NodeTool asset in the workspace's project, with one-click handoff to place the asset on a Creative Canvas board or Timeline track in the same session.
- **Generate / Inpaint onto a new layer:** Toolbar **Generate** action uploads the composite PNG (and optional active layer mask/guide) to NodeTool, runs `generate_media` image or image-edit mode with preflight cost and budget checks, and adds the result as a new non-destructive image layer above the sketch so visibility, opacity, painting, and undo work natively.
- **Large reference images:** Store high-resolution reference layers in NodeTool storage streamed via `/x/nodetool.connect/media/...` when connected, with local data-URL fallback offline.

## 6. Key User Journeys

1. **First-time setup:** Owner opens Global settings in Pi, creates a `NodeTool Connection`, enters `http://127.0.0.1:7777` and a `$5/day` budget, clicks **Test connection**, and sees a green status with NodeTool's version. Every project and session inherits it automatically.
2. **Generate on Canvas (desktop or phone):** Editor opens a Creative Canvas in a session pane, drops a product photo (streamed to NodeTool), clicks **Generate**, selects a video model, sees `about $0.40 · $4.60 left today`, clicks **Run**, watches live progress on a placeholder card, and reviews the resulting video card inline.
3. **Agent-proposed workflow run:** User writes `@Board run the Product Teaser workflow on the selected shoe photo for winter`. The session agent calls `propose_workflow`, raising a Pi Request with inputs and preflight price. The user taps **Approve** on their phone, the Pi server runs the workflow, posts completion to the session, and places the output clips in a frame on the board.
4. **Rough cut in Timeline -> NodeTool:** Editor imports a 120 MiB MP4 into Timeline (streamed via HTTP, Range-seekable immediately), trims and adds titles, generates a voiceover clip onto the audio track, then clicks **Send to NodeTool** to open the full sequence with linked assets in NodeTool.
5. **Sketch to render:** Editor draws a quick composition in Sketch, clicks **Generate**, enters a prompt, approves the cost, and receives a rendered image as a new layer above their lineart that they can dial to 60% opacity or paint over.

## 7. System Architecture and Contracts

```mermaid
flowchart LR
  subgraph Client["Browser / Phone"]
    UI["Canvas / Timeline / Sketch"]
    REQ["Pi Requests & Inbox"]
  end

  subgraph PiServer["Pi Roam Server"]
    CAN["nodetool.canvas"]
    TIM["nodetool.timeline"]
    SKT["nodetool.sketch"]
    CON["nodetool.connect\nConnection · Budget · Ledger · Media Proxy"]
    SEC["pi.secrets"]
    CAN --> CON
    TIM --> CON
    SKT --> CON
    CON --> SEC
  end

  subgraph NT["NodeTool Server"]
    HTTP["REST / tRPC / SDK v1"]
    WS["MsgPack /ws (1 shared socket per connection)"]
    STORE["Project Storage & Runners"]
  end

  UI -->|Chord RPC + signed /x/ URLs| PiServer
  REQ -->|approve / decline| CON
  CON -->|HTTP + Range/ETag| HTTP
  CON -->|generate_media · run_job · lookup · reconnect| WS
  HTTP --> STORE
  WS --> STORE
```

### Cross-plugin contract (`plugins/pi-roam-shared/connect.ts`)

- Pure schema and `connectPlugin.remote("service", { version: 1, ... })` contract bound by name and version across plugins.
- Sibling plugins do not declare `requires: ["nodetool.connect"]` in `plugin.json`. They call the contract when present and fall back to local Pi mode on `not_found`.
- Portable NodeTool client lives in `plugins/pi-roam-connect/nodetool/` (ported from [pi-nodetool-creative/nodetool](file:///Users/mg/workspace/pi-nodetool-creative/nodetool/index.ts), zero Pi imports, no `@nodetool-ai/sdk` dependency).

### Required NodeTool backend fixes (`packages/websocket/`)

- **R1 (`job_id` idempotency):** Update [job-execution.ts](file:///Users/mg/workspace/nodetool/packages/websocket/src/session/job-execution.ts) so `run_job` rejects a repeated `job_id` for an already-running or terminal job with `ALREADY_EXISTS` instead of flipping it back to `running` and re-executing it.
- **R2 (`workflow_etag` and cost parity):** Accept an optional `workflow_etag` on `run_job` (or send the frozen graph inline with `workflow_id`) and verify admission cost estimation matches `/api/sdk/v1/preflight`.
- **R3 (Single-listener handling):** Because a new `/ws` listener replaces an earlier listener for the same job, fall back to persisted job polling if a stream detaches while NodeTool is open in another tab.

## 8. Security, Reliability, and Budget Invariants

- Browsers never receive raw NodeTool URLs, API tokens, or raw NodeTool asset IDs. All media URLs are signed Pi URLs scoped to `(workspace, thing, media, variant)` and checked against live Pi grants.
- Every paid run commits `state = "sent"` and reserves budget before writing to `/ws`, and never auto-resends on transport failure.
- Pi's budget is a UX and team spend guardrail, not an OS sandbox. On machines where agents have shell access, operators who want hard isolation set `NODETOOL_TRUST_LOCALHOST=false` on NodeTool and keep the token out of the agent environment.

## 9. Milestones and Acceptance Criteria

| Milestone | Deliverable | Acceptance criteria |
| --- | --- | --- |
| **M1** | `nodetool.connect` + `plugins/pi-roam-shared/connect.ts` + backend `job_id` guard (`R1`) | Global connection configured and inherited, Viewer cannot read URL/token, 10 MiB video streams with Range 206 and aborts on grant revocation, Pi restart mid-run recovers with 1 result and 1 charge, duplicate `job_id` rejected in `packages/websocket` tests |
| **M2** | Creative Canvas integration + retire `nodetool.creative` | Upload, Range playback, Generate onto board, Run saved workflow onto board, agent `propose` + phone approval, offline fallback, desktop/phone/session-pane Chrome tests pass |
| **M3** | Timeline integration | Large (>10 MiB) video upload + seek via HTTP proxy, Generate clip onto track, one-way Send to NodeTool creates valid sequence, offline 512 KiB chunked fallback still passes |
| **M4** | Sketch integration | Export composite PNG to NodeTool, Generate/Inpaint adds a new undoable image layer, offline fallback still passes |

Every milestone passes plugin `format`, `check`, `test` (`PI_ROAM_BROWSER_TESTS=1`), `test:page`, offline tarball staging via [setup-pi-roam.mjs](file:///Users/mg/workspace/nodetool/scripts/setup-pi-roam.mjs), combined disposable Pi install, and the repository gates (`test:affected`, `typecheck`, `lint`, `harness gate`).

## 10. Open Decisions

- **Q1. NodeTool project mapping:** One NodeTool project per Pi workspace so Canvas, Timeline, and Sketch in the same Pi project/session share one asset library (recommended), or one NodeTool project per thing?
- **Q2. Remote NodeTool in M1:** Loopback plus optional `pi.secrets` token in M1 and remote HTTPS + `ntk_...` right after (recommended), or both in M1?
- **Q3. Backend `job_id` guard timing:** Ship the duplicate-`job_id` refusal in [job-execution.ts](file:///Users/mg/workspace/nodetool/packages/websocket/src/session/job-execution.ts) inside M1 (recommended)?
