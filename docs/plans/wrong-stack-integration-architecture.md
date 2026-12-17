# Integrating the wrong.systems 3D/2D Stack into NodeTool — Architecture

Status: revised after architectural review ([wrong-stack-integration-astra-review.md](wrong-stack-integration-astra-review.md)).
Implementation plan: [wrong-stack-integration-tasks.md](wrong-stack-integration-tasks.md).
Related designs: [3D Clips on the Timeline](3d-timeline-clips.md), [Blockout 3D](blockout-3d.md), [Native Game C++ Port](native-game-cpp-port.md).
Upstream reference: `https://wrong.systems/stack/` (`stack.json`, `llms-full.txt`, `stack/essay.md`), checked against tagged manifests, release metadata, and GitHub Actions runs (`wrong-nebula/*`).

Core principle: **NodeTool owns the document, asset, execution, and rendering contracts. Each external engine must satisfy those contracts before its output becomes a standard NodeTool artifact.**

## Goal

Add deterministic, headless 2D vector authoring and tracing, 3D parametric CAD, static mesh conditioning, compound convex-hull collision generation, skeletal rigging, and Blender-free offline 3D path tracing to NodeTool across Desktop Studio, Self-Hosted Docker, Cloud Alpha, and the Browser Runner while preserving:

- Clean MIT licensing and preserved third-party copyright notices across published `@nodetool-ai/*` workspace npm packages and shipped bundles.
- Process-level or container-level tenant isolation on cloud hosts (no unboxed stdio shell spawning and hard CPU, memory, and wall-clock budgets).
- Compatibility with existing NodeTool document and validation contracts (`packages/model3d`, `packages/game-renderer`, `packages/game-runtime`, `native/game`, `packages/timeline`, `packages/image-editor`) with explicit versioned upgrades where contracts expand.

## Non-goals

- Embedding `wrong-nebula/planner` (`gateway.py`, Python stdio MCP) inside NodeTool core. NodeTool owns workflow DAG execution, CodeAct, workspace storage, and generation/asset caching.
- Replacing Blender 5.2+ for `.blend` studio libraries, Geometry Nodes, or complex Cycles shader graphs.
- Replacing Three.js / React Three Fiber in the interactive browser 3D viewport or Qt6 QRhi in `native/timeline-player/src/render3d/` for real-time timeline previews.
- Importing or bundling `GPL-3.0-or-later` code (`sculta`) into any MIT-licensed `@nodetool-ai/*` package or its bundle graph.
- Connecting `native/timeline` QRhi directly into Node's per-layer compositor (`packages/video-nodes/src/nodes/timeline/compositeRender.ts`) without a dedicated integration design.

## Current State in NodeTool

Verified baselines and gaps in the current repository (commit `2016dc2e`):

| Code | Area | Verified Current Behavior and Source |
|---|---|---|
| F1 | Cloud and headless 3D rendering | `render_model3d` (`packages/agents/src/capabilities/model3d.ts`) invokes Blender 5.2+ and is disabled on cloud by `packages/agents/src/blender-gate.ts`. `nodetool.model3d.RenderToImage` (`packages/video-nodes/src/nodes/model3d/render.ts`) tries a browser provider first and falls back on Node to headless Chromium with SwiftShader (`packages/video-nodes/src/nodes/model3d/render3d-headless.ts`, installer estimate ~400 MB in `packages/runtime-install/src/packages/AppBinaryRuntimePackage.ts`). `render_model3d_reference` (`packages/agents/src/capabilities/timeline-reference.ts`) renders a Three.js reference video with different semantics from a Blender bake. |
| F2 | Mesh conditioning and game colliders | `packages/video-nodes/src/nodes/model3d/ops.ts` provides meshoptimizer decimation, and `RepairMesh` (`packages/video-nodes/src/nodes/model3d/cleanup.ts`) welds near-duplicate vertices and drops degenerate faces while discarding materials via the sync byte-only base class `packages/video-nodes/src/nodes/model3d/base.ts`. Watertight repair, UV unwrap, and texture baking require Blender (`packages/blender-nodes/src/nodes/prepare-for-engine.ts`, installer estimate ~1.1 GB). `createGameColliderCandidate3D(..., { shape: "convexHull" })` in `packages/game-renderer/src/renderer3d/import.ts:259-263` emits the 8 AABB corners, and both `packages/protocol/src/game3d/components/collider-geometry.ts` and `packages/protocol/src/native-game.ts` lack compound-hull schemas. |
| F3 | Parametric CAD and offline rigging | `@nodetool-ai/model3d` (`packages/model3d/src/operations.ts`) edits glTF scenes with primitives, joint-based figures using VRM naming conventions (`packages/model3d/src/figure.ts`), cameras, lights, and `add_model`. `Boolean3D` (`packages/video-nodes/src/nodes/model3d/boolean-ops.ts`) runs `manifold-3d` on triangle GLBs and drops materials. `web/src/components/model_editor/exportModel.ts` exports binary STL in the browser, but headless parametric CAD (STEP/3MF/STL with source history) and offline rigging do not exist. |
| F4 | Headless vector authoring and tracing | Browser Sketches parse, sanitize, and encode SVG vector layers in `web/src/components/sketch/vectorLayer.ts`, `web/src/utils/sanitizeSvg.ts`, and `packages/protocol/src/api-schemas/sketch.ts`. `packages/image-editor/src/render/document.ts` hydrates host-rendered layer images without equivalent server-side SVG sanitization. `edit_sketch` (`packages/agents/src/capabilities/sketches.ts`) can replace existing layer image data but has no SVG authoring contract. `nodetool.image.Vectorize` (`packages/image-nodes/src/nodes/image.ts`) relies on remote providers (`fal-ai/recraft/vectorize`) and returns `svg_element`. |
| F5 | Offline timeline 3D export and pre-existing defects | `RenderTimelineNode` (`packages/video-nodes/src/nodes/timeline.ts`) tries browser rendering (`packages/video-nodes/src/nodes/timeline/browserRender.ts`) and falls back to Node compositing (`packages/video-nodes/src/nodes/timeline/compositeRender.ts`), which emits `unsupported_layer` for live or stale-bake 3D (`compositeRender.ts:528-536`) and causes `RenderTimelineNode` (`timeline.ts:1727-1729`) to throw. Two pre-existing bugs block reliable 3D export today: **AF15** (`timeline.ts:752-767` rejects live/stale 3D-only timelines before browser rendering runs) and **AF16** (`packages/runtime/src/media/rgba.ts` drops WebM VP9 `yuva420p` alpha when FFmpeg uses its default `vp9` decoder instead of `libvpx-vp9`). |
| F6 | Existing extension seams and sandbox limits | NodeTool has per-user external MCP pooling (`packages/websocket/src/external-mcp.ts`), binary/npm installers (`packages/runtime-install/src/packages/`), and workspace-staged execution (`packages/runtime/src/host-binaries.ts`). However, `packages/agents/src/wasm-sandbox/` is scalar-only (`i32`/`f32`/`f64`, max 8 args, fresh instance per call), `packages/agents/src/host-modules/dispatcher.ts` does not inject a media store or `ProcessingContext`, and `packages/agents/src/sandbox-media-handle.ts` has no model handle type. |

## Engine Evaluation Matrix

Verified against tagged upstream manifests, repository trees, release assets, and GitHub Actions runs. Unverified registry sizes or unmeasured runtime speedups are omitted until qualified in Phase A1.

| Engine | Inspected Tag / Commit | License | Artifact Status | Proposed Role in NodeTool | Rollout Phase |
|---|---|---|---|---|---|
| **Hullyeah** | `v0.4.0` | `MIT OR Apache-2.0` | npm `hullyeah-3d` publish succeeded (tagged `.wasm`: 924,560 B). GitHub Release has native archives (incl. macOS Metal) + `SHA256SUMS-native.txt`. | Static mesh conditioning (`ConditionMesh`), later compound convex-hull collider decomposition for Rapier and Jolt | A2 (conditioning), A4 (Rapier), A5 (Jolt) |
| **Clipen** | `v0.6.0` | `MIT OR Apache-2.0` | `@wrong-nebula/clipen` manifest exists (tagged npm publish failed). WASM lives in the repo, and GitHub Release has native archives + `SHA256SUMS.txt`. | Local `TraceToVector` / `DrawVector` (`svg_element`), headless Sketch SVG layers, optional `Vectorize` provider | A3 |
| **Sculta** | `v0.4.7` | `GPL-3.0-or-later` | npm `sculta-3d` publish succeeded (tagged `.wasm`: 1,897,134 B). GitHub Release has native CLI + `sculta-server` archives + per-platform `.sha256` files. | Parametric 3D CAD (`CadFromScript`, `generate_cad_model`), STEP/3MF/STL + GLB derivative export across a process or service boundary | A6 |
| **BoneDry** | `v0.2.0` | `MIT OR Apache-2.0` | `bonedry-3d` manifest exists (tagged npm publish skipped). GitHub Release has native archives + separate WASM + `SHA256SUMS.txt`. Published macOS ARM64 benchmark: ~2.83x native over WASM median (20.8 ms vs. 58.78 ms). | Procedural rigging, XPBD kinematics, and `.bvh` mocap cleanup | A7 |
| **Jolteon** | `v0.1.0` (`211fdc43`, binary release incoming) | `MIT` | Binary releases across all packages are scheduled to publish next (npm `jolteon@0.0.3` remains unrelated). Pin published release archives and WASM (if shipped) in Phase A1.1 instead of building Rust in NodeTool CI. | Published-binary cloud/offline beauty stills (`render_model3d`), then explicit versioned `bake_model3d_clip` provider | A8 |
| **Rootcause** | `v0.1.0` (`3c993c50`, binary release incoming) | `MIT` | Prebuilt `.wasm` exists in repo, and binary releases are scheduled to publish next. Pin in Phase A1.1 and qualify against D4 game targets before shipping. | Procedural terrain, water, and botanical `.glb` worlds | A9 (hold for D4 qualification) |
| **Goal Planner** | `v0.2.1` release / `0.2.2` source | `MIT OR Apache-2.0` | Python MCP server (`wrong-nebula/planner`, `gateway.py`). | Optional user-configured local stdio MCP server only | A1 (optional trial) |

## Architectural Decisions

### D1. License Boundary and Third-Party Notice Preservation (AF4)

NodeTool's top-level application is AGPL-3.0 (`LICENSE.txt`), while published workspace packages (`packages/model3d/package.json`, `packages/video-nodes/package.json`, `packages/blender-nodes/package.json`, `packages/image-editor/package.json`, `packages/game-runtime/package.json`) declare `MIT`. Shipped artifacts inside a package can still carry distinct license obligations (for example, `packages/game-runtime/scripts/native-game-notices.txt` includes AGPL notices for native game exports).

- **MIT / Apache-2.0 engines (Hullyeah, Clipen, BoneDry, Jolteon, Rootcause)** may run via WASM workers or managed native binaries invoked by MIT workspace packages.
- **Sculta (`GPL-3.0-or-later`)** stays out of every MIT workspace dependency graph and bundle graph. It runs only across an OS process boundary (explicitly installed CLI) or an independent HTTP service (`sculta-server`). Obtain license review before distributing any integrated Sculta runtime or container image, and retain corresponding source references for redistributed GPL artifacts.
- **Third-party notice retention:** `scripts/bundle-backend.mjs` (`lines 846-860, 918-923, 1242-1252`) strips `LICENSE` files from staged modules. Hullyeah's MIT license requires preserving its copyright and permission notice alongside distributed binaries/WASM. Before pruning staged modules, generate a deterministic third-party notice inventory and verify its presence in Electron, Docker, browser, and native distributions.

### D2. Execution Substrates, Packaging, and Cloud Isolation (AF1, AF2, AF3, AF5)

Hide execution mechanics behind one narrow runner interface per engine (following `packages/blender-nodes/src/run-job.ts`) so workflow nodes and capabilities never branch on local vs. cloud storage.

#### Packaging and Installation Ownership

`bundledHosts` in `packages/protocol/src/runtime-npm-packages.ts` is metadata only and is not read by `scripts/bundle-backend.mjs`. Define **one installation owner per host** so an ordinary dependency never shadows an optional runtime installation in `packages/config/src/optional-modules.ts` (`importOptionalModule`):

- **Pilot (on-demand):** Install WASM packages through `packages/runtime-install/src/packages/NpmRuntimePackage.ts` on desktop/CLI and provision pinned artifacts during Docker/cloud image builds (`packages/config/src/runtime-locations.ts:72-77` returns `null` managed locations in Docker). Do not assume `nodetool runtime` is present in minimal CLI installs (`packages/cli/src/lean/commandFeatures.ts`).
- **Promoted standard dependencies (post-pilot):** Move the package to a declared dependency plus `COMMON_EXTERNAL_PACKAGES` and `REQUIRED_EXTERNAL_PACKAGES` in `scripts/bundle-backend.mjs` (or `SERVER_OPTIONAL_PACKAGES` / `ESBUILD_ONLY_EXTERNAL_PACKAGES` as appropriate for server-only profiles).
- **Worker and WASM staging verification:** Stage compiled worker entry points explicitly (matching the sandbox worker pattern in `scripts/bundle-backend.mjs:1010-1045` and `scripts/verify-backend-bundle.mjs:412-462`). Require a packaged-consumer test that executes the staged worker outside checkout `node_modules`, instantiates WASM on a fixture GLB/PNG, and also tests the missing-WASM failure diagnostic. Add a separate browser build test verifying asset URLs and Web Worker loading.
- **Per-engine native artifact pinning:** Pin every native binary and standalone WASM artifact by engine, version, OS, architecture, variant, and reviewed SHA-256 digest (mirroring `packages/config/src/sd-cpp-runtime.ts`). With binary releases landing across all six engines (Hullyeah, Clipen, Sculta, BoneDry, Jolteon, Rootcause), NodeTool consumes published release archives directly without maintaining Rust builds in CI, while verifying each engine's actual checksum file layout (`SHA256SUMS-native.txt`, `SHA256SUMS.txt`, or per-platform `.sha256`). Adding any managed runtime requires updating `packages/protocol/src/missing-runtime-package.ts`, `packages/runtime-install/src/packages/definitions.ts`, `packages/config/src/runtime-locations.ts`, and the binary resolver/diagnostics so `packages/runtime/src/host-binaries.ts` raises `MissingRuntimePackageError` instead of a generic `HostBinaryMissingError`.

#### Execution and Cloud Resource Isolation

Node `worker_threads` keep CPU work off the event loop and support `AbortSignal` cancellation via `worker.terminate()`, **but Node worker resource limits exclude external allocations such as `ArrayBuffer` and WASM linear memory**. Likewise, `packages/runtime/src/host-binaries.ts` defaults to `process.env` unless replaced and does not confine filesystem or network access.

- **WASM Worker Tier (Desktop fallback, Browser Runner, Worker Containers):** Run WASM inside disposable `worker_threads` (Node) or Web Workers (browser) with hard triangle, vertex, resolution, decoded-byte, output-byte, and wall-clock caps plus `AbortSignal` termination.
- **Managed Native Binary Tier (Desktop, CLI, Self-Hosted Docker):** Invoke binaries through `runHostBinary` with an explicit clean environment (`env: {}` plus allowlisted vars only), concurrency semaphores, `context.workspace.scratchDir()` staging, declared output allowlists, and disabled filesystem imports (`--no-fs` on Sculta CLI, explicit non-mounting invocations for BoneDry).
- **Cloud Alpha Isolation:** Run untrusted cloud jobs in operator-controlled, resource-limited worker processes or containers with OS/cgroup memory and CPU limits, bounded job queues, no outbound network, explicitly mounted inputs only, and no request-time package installation. Record engine name, version, and backend in generation provenance.

### D3. Integration Surfaces, Pack Registration, and Cloud Admission (AF6, AF7, AF8, AF23)

1. **External MCP (Opt-in Evaluation Trial Only — Phase A1):**
   - `EXTERNAL_MCP_SERVERS` is a per-user persisted setting (`packages/websocket/src/external-mcp.ts`), with local stdio gated by deployment profile, auth, and role.
   - `lib.mcp.CallMcpTool` (`packages/integration-nodes/src/nodes/mcp-tool.ts`) does not forward image content, and `packages/agents/src/tools/external-mcp-tools.ts` does not automatically convert arbitrary binary MCP resources into `model_3d` assets.
   - Upstream MCP executables differ by tool (dedicated MCP bins in `hullyeah` and `sculta` manifests, `clipen mcp` subcommand). Keep `https://wrong.systems/mcp` and local stdio presets as an explicit opt-in evaluation seam, not a prerequisite for local engine integration.
2. **Workflow Nodes and Pack Registration:**
   - Never hand-edit `packages/server-minimal/src/feature-catalog.ts` (generated by `scripts/generate-minimal-feature-catalog.mjs`). Register optional engine packs through `scripts/node-catalog/packs.mjs`, `packages/node-catalog/src/register-available-packs.ts`, `packages/pack-core/src/import-pack.ts`, and `packages/server-feature-packs/src/index.ts`.
   - Preserve package dependency boundaries: keep `packages/model3d`, `packages/protocol`, `packages/timeline`, and `packages/server-minimal` free of direct engine dependencies.
   - **Cloud capability admission (`packages/protocol/src/cloud-profile.ts`):** `isCloudNodeType()` currently admits `nodetool.model3d.*` (which would admit native `CadFromScript` if placed there) and denies `nodetool.vector.*` and `lib.mcp.CallMcpTool`. Define explicit per-node execution capability metadata (required runtime, browser support, cloud support) enforced at both registration and execution, keeping native CAD denied on cloud until an isolated worker or service is configured and admitting browser/WASM vector nodes explicitly.
   - **Browser Runner:** Add explicit imports, platform tags, and worker asset loading in `web/src/lib/workflow/browserRunnerCore.ts` for browser-capable nodes.
   - **Node rollout:** Introduce `nodetool.model3d.ConditionMesh` standalone (do not route it through `packages/video-nodes/src/nodes/model3d/base.ts`, which is synchronous, byte-only, and passes original bytes through on `null`). Upgrade `RepairMesh` only after defining explicit material-handling, cancellation, and failure semantics. Introduce local `nodetool.vector.DrawVector` and `nodetool.vector.TraceToVector` returning `svg_element` before adding an explicit opt-in `clipen` provider to `nodetool.image.Vectorize` (no silent fallback to paid remote providers).
3. **Agent Capabilities and CodeAct Sandbox:**
   - Start with typed workflow nodes and agent capabilities (`render_model3d`, `edit_sketch`, `generate_cad_model`, `bake_model3d_clip`).
   - Do not expose GLB engines through scalar-only `packages/agents/src/wasm-sandbox/` or ad-hoc `packages/agents/src/host-modules/` calls before adding a model-media handle contract (`packages/agents/src/sandbox-media-handle.ts`, `packages/agents/src/js-sandbox.ts`) and injecting cancellation, quota accounting, and media store resolution into `packages/agents/src/host-modules/dispatcher.ts`. Bounded SVG strings can cross the host boundary earlier once sanitized.
   - Ship compact single-file `SKILL.md` references under `packages/system-skills/` linked from `nodetool-3d-scene`, `nodetool-sketch`, and `native-game`.
4. **Sketch Vector Authoring and Sanitization (AF21):**
   - Extract a shared, testable server/browser SVG normalization and sanitization module matching `web/src/components/sketch/vectorLayer.ts`, `web/src/utils/sanitizeSvg.ts`, and `packages/protocol/src/api-schemas/sketch.ts`.
   - Enforce decoded image limits (normalize trace inputs to 8-bit non-interlaced PNG via `sharp` in `packages/image-nodes`) and SVG geometry complexity caps before persistence.
   - Add headless `add_vector_layer` and `set_vector_layer` operations in `packages/agents/src/capabilities/sketches.ts` that preserve vector source, dimensions, and editing semantics. Verify with structural SVG round-trip tests and measured Skia/browser rasterization tolerances.
5. **Parametric CAD Provenance and Units (AF22):**
   - `@nodetool-ai/model3d` edits glTF scenes, not parametric CAD history. Persist the Sculta script, parameters, unit system, engine version, and explicit export target (single part vs. named scene/assembly, since Sculta CLI defaults to last-modified part) alongside generated artifacts.
   - Return GLB (meters) as the visualization derivative and STEP, 3MF (declared units), or STL (unitless, labeled) as separate file outputs. Surface Sculta warnings for consumed helper geometry and planar STEP fallbacks. Verify Clipen `forma.rs` profile output (`1 px = 1 mm`) before chaining Clipen into Sculta.

### D4. Target-Profile glTF Compatibility Matrix (AF12, AF13, AF19)

Every 3D engine wrapper accepts an explicit target profile (`editor_glb`, `game_rapier_visual`, `game_native_visual`, `collision_geometry`, `render_jolteon`), runs target-specific normalization, emits a structured compatibility report listing every transformation or stripped feature, and retains the source asset whenever conversion is lossy.

| glTF Feature | `editor_glb` (`packages/model3d/src/validate.ts`) | `game_rapier_visual` (`packages/game-renderer/src/renderer3d/preparation.ts`) | `game_native_visual` (`native/game/src/assets/PreparedAssets.cpp`) | `render_jolteon` (`crates/jolteon-cpu/src/loaders.rs`) |
|---|---|---|---|---|
| `KHR_mesh_quantization` | Accepted (Hullyeah defaults quantization off, so omit `--quantize` unless requested) | Accepted | **Rejected** (float positions required, so omit `--quantize` or expand accessors) | **Incompatible** (`loaders.rs` reads float vertex attributes only, so expand integer/normalized accessors) |
| `EXT_meshopt_compression` | Accepted | Accepted | Accepted | **Unsupported** (pre-decode with `meshoptimizer` before passing to Jolteon) |
| `occlusionTexture` / `emissiveTexture` | Keep | Keep | **Rejected** (`PreparedAssets.cpp:512`, strip or bake into `baseColorTexture` and report) | Keep (base-color/emissive supported) |
| Explicit `TANGENT` + `normalTexture` | Keep | Keep | **Rejected** (`PreparedAssets.cpp:642-645`, strip explicit tangents emitted by Hullyeah `io.rs` when `normalTexture` is present) | Keep |
| Unused `BLEND` material (`collision_hull`) | Strip if unused | Strip if unused | **Must strip** (Hullyeah `io.rs:1492-1494` unconditionally appends a `BLEND` material, marking the whole asset non-opaque and breaking `native/game/src/render/Decals3D.cpp`) | Strip if unused |
| Collision proxies / LODs in visual scene | Separate artifact (never mix into visual scene) | Separate artifact (never delete arbitrary nodes by `UCX_` prefix alone) | Separate artifact | Strip inactive scene roots (`loaders.rs` traverses all parentless nodes, unlike `render3d-core.ts`) |
| Morph targets (BoneDry) | Keep | Keep on visuals, reject on colliders | **Rejected** (strip morph targets and remove/remap morph-weight animation channels and samplers) | Strip or bake rest pose |
| Skeletal skins and animations | Keep | Keep | Max 256 joints/skin (128 GPU + CPU fallback in `Scene3D.cpp`), max 256 channels and samplers/animation, TRS-only, `LINEAR`/`STEP`, max 100,000 cumulative keys | Ignored in `v0.1.0` (static/camera-only pilot) |

### D5. Versioned Compound-Hull Colliders (AF9, AF10, AF11, AF12, Q3)

Existing collider contracts cannot represent multi-hull decompositions. Flattening multiple hulls into one `convexHull()` call blocks concave openings such as an archway (verified in pinned Rapier `0.19.3`).

- **Asset boundary:** Prepare visual GLBs and collision artifacts separately from the same normalized source model (extending `packages/game-renderer/src/renderer3d/import.ts` and `packages/agents/src/capabilities/game3d.ts` rather than overloading `createGameColliderCandidate3D` to mutate visuals). Preserve source-to-part identity and normalized transforms. Note that Hullyeah `hull.rs` raises total hull budgets to at least the part count, so enforce NodeTool's own per-hull and aggregate limits after decomposition.
- **Version 2 Rapier artifact (`preparationVersion: "2"`):** Retain version `"1"` (`convexHull` / `triangleMesh`) untouched for existing documents. Add `shape: "compoundConvex"` with named hull records in documented normalized coordinate space:
  ```json
  {
    "preparationVersion": "2",
    "shape": "compoundConvex",
    "hulls": [
      { "partId": "left-post", "vertices": [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] }
    ]
  }
  ```
- **Validation and runtime obligations (`packages/game-runtime/src/spatial3d/world.ts`):** Validate every hull independently (finite coordinates, nondegenerate volume, vertex and hull budgets, byte size) and compute digests from serialized bytes. Never implicitly flatten a compound into a single convex hull. Update Rapier body mass distribution across constituent hulls, multi-collider handle ownership, contact aggregation, sensors, collision groups, body removal, character controller interactions, scene queries, `GameSnapshot3D`, and deterministic replay validation together.
- **Separate Native Jolt contract (`game_native`, not `game_web`):** Because `packages/game-runtime/scripts/native-game-web-export.mjs` also compiles `native/game` to browsers, name the targets `game_rapier` and `game_native`. `NativeGameColliderOption1` (`packages/protocol/src/native-game.ts`, `native/game/generated/NativeGameTypes.h`, `native/game/src/physics/World.cpp`) is an inline indexed triangle mesh restricted to static identity-scale bodies. Add a canonical compound convex collider variant in `packages/protocol/src/native-game.ts`, regenerate C++ types, and update `native/game/src/document/Document.cpp`, `native/game/src/physics/World.cpp`, `native/game/src/scripts/LuauBackend.cpp`, and `native/game/src/editor/InspectorModel.cpp`. Static triangulated mesh export may serve only as an explicitly labeled interim static-only option.

### D6. Offline 3D Timeline Rendering and Bake Contract (AF14–AF20, Q1)

#### Existing Export Routes and Pre-Existing Fixes (Phase A0)

NodeTool currently has five timeline render/export routes: `RenderTimelineNode` (`packages/video-nodes/src/nodes/timeline.ts`), Node compositor (`packages/video-nodes/src/nodes/timeline/compositeRender.ts`), Timeline CLI (`packages/cli-timeline/src/commands/timeline-render.ts`), agent preview (`packages/agents/src/timeline-preview/frames.ts` + `model3d.ts`), and native export (`native/timeline/src/export/ExportEngine.cpp`). Every route must declare its supported 3D layer capabilities and preserve incomplete-export failures instead of silently dropping layers or routing an explicit engine request through a different renderer without informing the caller.

Before qualifying any new 3D timeline engine, fix two reproduced defects in the existing pipeline:

1. **AF15 (Export eligibility):** `hasRenderableVisual` in `packages/video-nodes/src/nodes/timeline.ts:752-767` treats a visible `model3d` clip as renderable only when it has a current bake hash, rejecting live or stale-bake 3D-only timelines with `"no renderable clips with media"` before `renderInBrowser` runs at line 1678. Fix eligibility to recognize visible `model3d` clips with a `currentAssetId` (or current bake with `assetId`) so browser rendering can execute and Node-only exports report the accurate incomplete-export diagnostic.
2. **AF16 (Transparent VP9 alpha decode):** Blender transparent bakes write WebM VP9 `yuva420p` (`packages/blender-nodes/src/bake.ts:277-305`), yet `openRgbaFrameReader` (`packages/runtime/src/media/rgba.ts`) and `pngFrames` (`packages/runtime/src/media/frames.ts`) invoke FFmpeg without `-c:v libvpx-vp9` (or `-c:v libvpx` for VP8 alpha), causing FFmpeg's default `vp9` decoder to return alpha `255` on every pixel. Probe input video alpha and pass `-c:v libvpx-vp9` / `-c:v libvpx` before `-i` (or fail explicitly if the alpha-capable decoder is absent in the FFmpeg build).

#### Versioned Bake Recipe, Revision, and Time-Domain Contract (AF17, AF18)

- Introduce a shared versioned render recipe across `packages/protocol/src/api-schemas/timeline-tool-contracts.ts`, `packages/protocol/src/api-schemas/timeline.ts`, `packages/timeline/src/model3dBake.ts`, `packages/agents/src/capabilities/timeline-bake.ts`, `packages/agents/src/capabilities/timeline-operations.ts`, `web/src/hooks/timeline/useModel3DBake.ts`, and `packages/blender-nodes/src/nodes/bake-timeline-clip.ts`. Capture engine, engine build, quality/samples, lighting/color treatment, and deterministic seed.
- Include the normalized recipe and source `assetRevision` in bake dependency hashes and compare-and-swap retry deduplication while retaining backward compatibility with existing Blender bake hashes. Centralize bake freshness and `assetRevision` checks across agent, browser, and Node exports (fixing `compositeRender.ts:418,711` omitting `assetRevision`).
- Preserve existing derived-asset semantics (`packages/timeline/src/ops/apply.ts:2034-2075`): the original GLB remains editable.
- Honor NodeTool's two time domains: live model evaluation uses `packages/timeline/src/render/model3dBakeSamples.ts` (trims, speed, time remapping, animation speed, loops, cameras), while baked video playback runs in clip-local time (`compositeRender.ts:379-382`). Apply transforms, masks, mattes, opacity, effects, and transitions once at the timeline compositor layer. Note that `layerShutterTime` (`packages/timeline/src/render/motionBlur.ts`) is a NodeTool helper, not a built-in Jolteon feature.

#### Jolteon vs. QRhi Division of Responsibilities (AF19, AF20, Q1)

- **Jolteon (Bake-first pilot):**
  1. Start with static, opaque, beauty-pass stills (`render_model3d`, `nodetool.model3d.RenderToImage`) using the pinned upstream Jolteon release binary (and published WASM if included), eliminating any Rust build requirement in NodeTool CI.
  2. Benchmark both the published native release binary (`eval_worker` / Metal / CPU / Vulkan) and Jolteon's persistent WASM session API (`crates/jolteon-wasm/src/lib.rs:78-120`) with PNG export before building any custom daemon. Note that `jolteon-dsl::Session` pushes temporal history on evaluation (`crates/jolteon-dsl/src/lib.rs:340-370`) and requires explicit reset/bounds on long sequences, and `runHostBinary` captures stdout as text only (`packages/runtime/src/host-binaries.ts:388-398`). Replace unmeasured rebuild claims with benchmarked numbers.
  3. Expand quantized attributes, decode `EXT_meshopt_compression`, and strip inactive glTF scene roots before passing GLBs to Jolteon. Handle camera FOV clamps (`5–140°`), output dimension clamps (`32–4096`), named cameras, free-camera roll, and clipping planes without double-applying Y-up to Z-up conversion.
  4. Add explicit camera-animated beauty bakes through the versioned bake recipe, then qualify transparent bakes (testing mixed-coverage pixels from `path_cycles.rs` + `postfx.rs` over light and dark backgrounds through the fixed AF16 decoder). Handle `--strict` rollbacks that emit no image.
  5. Defer articulated animation and live `compositeRender.ts` integration (which requires `packages/timeline/src/render/frameCompositor.ts` straight-alpha and pixel-version contracts) until still and bake stages pass qualification.
- **Qt6 QRhi (`native/timeline`):** Keep QRhi as the native desktop renderer. Evaluate its existing offscreen `native/timeline/src/export/OffscreenFrames.cpp` and `FrameServerCli.cpp` (full-frame `.rgba` capture) as a separate desktop export path rather than assuming drop-in compatibility with Node's per-layer compositor (`Model3dSource.cpp` outputs GPU premultiplied RGBA8, `GltfLoader.cpp` skips morph-weight animation and caps GPU skinning at 128 joints, and `Model3dLayerStyle.cpp` selects passes from reference metadata). Use geometric camera checks plus measured visual tolerances across renderers (`packages/blender-nodes/tests/camera-lens.test.ts` checks Blender conventions, not rendered pixels).

## Resolved Design Decisions (Q1–Q4)

| Code | Decision | Chosen Direction |
|---|---|---|
| **Q1** | Offline 3D timeline architecture | **Bake-first for Jolteon.** Keep live 3D on Three.js (browser) and QRhi (native). Fix AF15 and AF16 first, qualify Jolteon on static opaque stills, profile its existing persistent WASM session, add versioned beauty bakes, then qualify transparent bakes. Defer custom raw-frame workers and live Node compositor hooks until profiling justifies them. |
| **Q2** | Hullyeah distribution policy | **On-demand `NpmRuntimePackage` during pilot.** Provision explicitly in Docker/cloud images that enable conditioning. Do not rely on `bundledHosts`. Promote to a required bundled dependency only after verifying packaged worker execution, notice retention, artifact size, and cold-start metrics outside checkout `node_modules`. |
| **Q3** | Compound-hull collider format | **Versioned `preparationVersion: "2"` `compoundConvex` artifact** with named `{ partId, vertices }` hulls in normalized space. Preserve v1 decoding, never implicitly flatten hulls, and deliver Rapier (A4) and native Jolt (A5) as separate phases. |
| **Q4** | Sculta (`GPL-3.0-or-later`) deployment model | **Three deployment-specific paths without a GPL NodeTool pack:** explicit installed/user-supplied CLI (`--no-fs`) on Desktop/CLI, operator-provisioned binary or service on Docker, and resource-isolated worker or private `sculta-server` on Cloud. Complete license review before distributing integrated artifacts. |

## Risks and Constraints

| Code | Risk and Verified Evidence | Mitigation |
|---|---|---|
| R1 | **Licensing and notice stripping.** Bundling `sculta` into MIT packages violates package licensing, and `scripts/bundle-backend.mjs` strips `LICENSE` files needed by Hullyeah's MIT clause. | Keep Sculta across process/HTTP boundaries, generate and verify a third-party notice inventory before bundler pruning, and obtain license review before distributing integrated Sculta. |
| R2 | **Upstream release verification.** Binary releases for all packages (including `jolteon` and `rootcause`) are scheduled to publish next, while earlier releases had inconsistent checksum layouts and skipped or failed npm publishes (`clipen`, `bonedry`) and npm `jolteon@0.0.3` is unrelated. | Once the new releases publish, verify exact GitHub Release URLs, OS/arch coverage, WASM artifacts, license files, and SHA-256 digests in Phase A1.1 before wiring installers. |
| R3 | **Engine input/output limits.** Hullyeah CC0 benchmarks report 87.96% (108 meshes) and 70.5% (44 meshes) watertightness and 67% mean procedural UV coverage. Its GLB exporter preserves selected unbaked material factors rather than arbitrary material graphs and appends a `BLEND` material. Sculta preserves selected PBR factors, base-color/emissive PNG/JPEG textures, and UVs, drops other maps/rigging, defaults to exporting last-modified part, and can fall back to planar STEP faces. Clipen traces 8-bit non-interlaced PNGs only. Jolteon Vulkan compiles shared shader source while `blender_export.py` approximates Mix/Add shaders, and `--strict` rollback can return no image. | Emit structured compatibility and `--strict` reports, normalize PNGs with `sharp` before Clipen, retain source assets on lossy conversion, keep Blender for complex `.blend` / Cycles scenes, and qualify engines on NodeTool fixtures. |
| R4 | **Downstream glTF rejection.** Quantized attributes fail `native/game` and Jolteon. Explicit tangents + `normalTexture`, `occlusionTexture`, `emissiveTexture`, unused `BLEND` materials, morphs, and >100k animation keys fail `native/game`. | Enforce D4 target profiles per consumer and test outputs against `packages/model3d/src/validate.ts`, `packages/game-renderer/src/renderer3d/preparation.ts`, and `native/game/src/assets/PreparedAssets.cpp` in CI. |
| R5 | **Cloud multi-tenant resource exhaustion.** Node `worker_threads` limits exclude `ArrayBuffer`/WASM linear memory, and `runHostBinary` does not confine filesystem or network. | Isolate cloud jobs in cgroup-bounded worker processes/containers with clean env, `--no-fs`, no outbound network, and input/output/concurrency caps. |
| R6 | **Cross-renderer visual drift.** Three.js WebGL, QRhi, Blender, and Jolteon OpenPBR + AgX do not produce identical pixels. | Keep Jolteon an explicit user/agent engine selection, record recipe provenance on bakes, and verify with geometric camera checks and measured visual tolerances. |

## Revised Phased Rollout

Detailed task breakdowns, file lists, and test commands live in [wrong-stack-integration-tasks.md](wrong-stack-integration-tasks.md).

| Phase | Scope | Key Verification Gates | Feasibility |
|---|---|---|---|
| **A0** | Pre-existing timeline export fixes: **AF15** (live/stale 3D-only export eligibility) and **AF16** (transparent WebM VP9/VP8 alpha decode in production FFmpeg reader). | Regression tests for 3D-only live/stale/current/missing-media timelines. End-to-end transparent VP9 `yuva420p` bake composited over solid backgrounds preserves alpha `0/64/128/255`. | Immediate (implemented with this plan) |
| **A1** | Upstream artifact pinning across all six engines once binary releases publish, third-party notice inventory pipeline, capability-based cloud admission gates, and optional MCP interoperability trial (`https://wrong.systems/mcp` + local stdio). | Pinned SHA-256 table for Hullyeah, Clipen, Sculta, BoneDry, Jolteon, and Rootcause, notice verification in staged bundles, explicit `isCloudNodeType` capability gates, and guarded MCP round-trip report. | High |
| **A2** | **Hullyeah** (`v0.4.0` on-demand WASM + optional native binary): standalone `ConditionMesh` node with D4 target profiles and compatibility reports. | Packaged worker runs outside checkout `node_modules`, missing-WASM error test passes, `AbortSignal` cancels worker, outputs pass editor/Rapier/native validators, and material changes are reported. | High |
| **A3** | **Clipen** (`v0.6.0` WASM + pinned native binary): shared SVG sanitizer, local `DrawVector` and `TraceToVector` (`svg_element`), headless Sketch `add_vector_layer`/`set_vector_layer`, optional `Vectorize` provider. | SVG sanitization and structural round-trip tests, 16-bit/WebP inputs normalize via `sharp`, browser/Skia visual tolerance checks, and `npm run capabilities:check` passes. | High |
| **A4** | Versioned `preparationVersion: "2"` `compoundConvex` collider artifacts and Rapier3D integration (`game_rapier`). | Separate visual/collision artifacts, archway capsule traversal passes while posts/lintel block, and dynamic mass, sensors, queries, `GameSnapshot3D`, and replay pass. | Medium |
| **A5** | Native Jolt compound convex collider support (`game_native`) and native-game browser WASM export. | Updated `packages/protocol/src/native-game.ts` and regenerated `NativeGameTypes.h`, plus passing C++ validation, Jolt physics, Luau, inspector, and `native-game-web-export.mjs` tests. | Medium |
| **A6** | **Sculta** (`v0.4.7` GPL-isolated desktop CLI with `--no-fs` and optional isolated `sculta-server`): `CadFromScript` and `generate_cad_model` with script/unit/assembly persistence. | Zero GPL imports in MIT packages, license review cleared, missing binary raises `MissingRuntimePackageError`, unit/assembly/STEP/3MF/STL checks pass, and cloud stays denied without isolated worker. | Medium |
| **A7** | **BoneDry** (`v0.2.0` WASM + pinned native binary): `RigAndAnimate` with `native/game` skinning, animation key-budget, and morph-stripping compliance. | Outputs satisfy `<= 256` joints (128 GPU + CPU fallback verified), `<= 256` channels/samplers, `<= 100,000` keys, and clean morph/weight-channel stripping. | Medium |
| **A8** | **Jolteon** (pinned binary release + WASM if shipped): versioned bake recipe + revision invalidation, static opaque stills (`render_model3d`), native CLI and WASM session profiling, camera-animated beauty bakes, then transparent bakes. | Geometric camera parity, quantized/meshopt/inactive-root sanitization, alpha round trip over light/dark backgrounds via AF16 decoder, temporal trim/speed checks, and bounded session memory. | Medium (stills/bakes), Lower (general timeline) |
| **A9** | **Rootcause** (pinned binary release in A1, held until D4 game-consumer qualification) and optional live path-tracing or QRhi compositor integration if demand and profiling justify them. | D4 target-profile validation (`game_rapier` / `game_native`), qualified consumers, and dedicated integration spec. | Defer |
