# wrong.systems Stack Integration — Implementation Plan

Companion to [wrong-stack-integration-architecture.md](wrong-stack-integration-architecture.md) and [wrong-stack-integration-astra-review.md](wrong-stack-integration-astra-review.md). Every task below is self-contained for an agent starting fresh. Read `docs/plans/wrong-stack-integration-architecture.md` first. It defines the contracts, and this plan defines sequencing, exact files, schemas, and acceptance tests.

Ground rules for every task:

- Write a failing test first for every bug fix and new behavior before changing production code.
- Keep `packages/model3d`, `packages/protocol`, `packages/timeline`, and `packages/server-minimal` free of direct wrong.systems engine dependencies. Load optional engine adapters through `packages/pack-core/src/import-pack.ts`.
- Never edit generated `packages/server-minimal/src/feature-catalog.ts` directly. Update `scripts/node-catalog/packs.mjs` and regenerate with `scripts/generate-minimal-feature-catalog.mjs`.
- Never import or bundle `GPL-3.0-or-later` (`sculta`) into any MIT workspace package or its bundle graph.
- Keep prose and comments compliant with `docs/WRITING_STYLE.md`. Run `npm run check:agents-docs` after doc edits and targeted workspace tests + typechecks after code edits.
- Commit per task with a conventional commit message and do not reformat unrelated code.

Dependency graph:

```text
A0 (AF15 + AF16 pre-existing fixes) ───────────────────────────────────────────► A8 (Jolteon stills + bakes)
A1 (pins + notices + cloud capabilities + MCP trial)
  ├──► A2 (Hullyeah ConditionMesh + D4 profiles)
  │      └──► A4 (v2 compoundConvex + Rapier3D) ──► A5 (native/game Jolt + web export)
  ├──► A3 (Clipen SVG sanitizer + DrawVector/TraceToVector + Sketch ops)
  ├──► A6 (Sculta GPL-isolated CLI/service + CadFromScript)
  ├──► A7 (BoneDry rigging + native/game budget compliance)
  └──► A8 (Jolteon stills + versioned bake recipe + transparent bakes) ──► A9 (Rootcause / deferred live PT)
```

---

## Phase A0 — Pre-Existing Timeline Export Fixes (AF15, AF16)

Address both reproduced timeline export defects independently before introducing any new rendering engine.

### A0.1 — Fix live/stale 3D-only timeline export eligibility (AF15) — Done

**Goal:** Allow a visible `model3d` clip with a `currentAssetId` (live or stale bake) to pass export eligibility in `RenderTimelineNode` so browser rendering runs instead of failing early with `"no renderable clips with media"`, while missing-media `model3d` clips still reject cleanly and Node-only exports report the incomplete-export diagnostic.

**Read first:** `packages/video-nodes/src/nodes/timeline.ts` (`hasRenderableVisual`, `RenderTimelineNode.process`, `renderRoughCut`), `packages/video-nodes/src/nodes/timeline/compositeRender.ts` (`unsupported_layer`), `packages/timeline/src/render/sceneModel.ts`, `packages/video-nodes/tests/timeline-composite.test.ts`.

**Steps:**

1. Write failing tests in `packages/video-nodes/tests/timeline-composite.test.ts` for four 3D-only timelines (no audio, no other clips):
   - Live `model3d` clip (`currentAssetId` set, no `bake`) with browser renderer enabled calls `renderInBrowser`.
   - Stale-bake `model3d` clip (`currentAssetId` set, mismatched `dependencyHash`) with browser renderer enabled calls `renderInBrowser`.
   - Live or stale-bake `model3d` clip with browser renderer disabled reaches `renderTimelineComposited` and throws the incomplete-export error (`unsupported_layer`) instead of `"no renderable clips with media"`.
   - Missing-media `model3d` clip (no `currentAssetId`, no current bake with `assetId`) still rejects with `/no renderable clips/`.
2. Update `hasRenderableVisual` in `packages/video-nodes/src/nodes/timeline.ts` so a visible `model3d` clip is renderable when `Boolean(clip.currentAssetId)` is true or when a matching current bake has a non-empty `assetId`. Export `hasRenderableVisual` for direct unit coverage alongside the `RenderTimelineNode` tests.

**Acceptance:**

- New tests fail before the change and pass after.
- `npx vitest run tests/timeline-composite.test.ts tests/timeline-model3d-export.test.ts tests/timeline-nodes.test.ts` passes in `packages/video-nodes`.
- `npm run lint --workspace=packages/video-nodes` passes.

### A0.2 — Fix transparent WebM VP9/VP8 alpha decoding in production FFmpeg reader (AF16) — Done

**Goal:** Preserve alpha when reading transparent WebM VP9 (`yuva420p`) or VP8 (`yuva420p`) videos through NodeTool's production frame readers (`openRgbaFrameReader` and `pngFrames`) instead of decoding every pixel to alpha `255`.

**Read first:** `packages/runtime/src/media/ffmpeg.ts` (`listEncoders`, `resetMediaFfmpegCache`), `packages/runtime/src/media/probe.ts`, `packages/runtime/src/media/rgba.ts` (`openRgbaFrameReader`), `packages/runtime/src/media/frames.ts` (`pngFrames`), `packages/runtime/src/media/codecs.ts`, `packages/runtime/src/media/index.ts`, `packages/video-nodes/src/nodes/timeline/rawFrames.ts`, `packages/video-nodes/tests/timeline-alpha-encode.test.ts`.

**Steps:**

1. Write failing tests first:
   - In `packages/runtime/tests/media/vp9-alpha-decode.test.ts`: encode a 3-frame WebM VP9 `yuva420p` fixture with four regions of alpha `0`, `64`, `128`, `255` and assert `openRgbaFrameReader` (at `t = 0` and with `seekSec > 0`) and `pngFrames({ alpha: true })` preserve all four alpha bands, opaque VP9 (`yuv420p`) does not force `libvpx-vp9`, and `probeVideoInput` throws an explicit missing-decoder error if the required alpha decoder is unavailable.
   - In `packages/video-nodes/tests/timeline-vp9-alpha-composite.test.ts`: encode a real transparent VP9 WebM `yuva420p` 3D bake and composite it through `renderTimelineComposited` over both light and dark solid backgrounds, verifying transparent pixels reveal the background color, semi-transparent pixels blend, and opaque pixels match foreground.
2. In `packages/runtime/src/media/ffmpeg.ts`:
   - Add cached `listDecoders(signal?)` mirroring `listEncoders` and clear its cache inside `resetMediaFfmpegCache()`.
   - Add `probeVideoInput(filePath, signal?)` using `probeMedia(filePath, { signal, frameRatePackets: 1 })` (with existing `probeWithFfmpegStderr` fallback for stills). When `probe.video.alpha === true` and `probe.video.codec` is `"vp9"` or `"vp8"`, select `"libvpx-vp9"` or `"libvpx"` if available in `listDecoders(signal)`, or throw an explicit error naming the missing decoder so alpha is never silently discarded.
3. Export `hasDecoder` in `packages/runtime/src/media/codecs.ts` and `packages/runtime/src/media/index.ts`.
4. Update `openRgbaFrameReader` in `packages/runtime/src/media/rgba.ts` and the `opts.alpha === true` branch of `pngFrames` in `packages/runtime/src/media/frames.ts` to prepend `-c:v <inputDecoder>` before `-i <filePath>` when `probeVideoInput` returns an input decoder.

**Acceptance:**

- New runtime and video-nodes tests fail before the fix (showing alpha `255` across all regions) and pass after rebuilding `@nodetool-ai/runtime`.
- `npx vitest run tests/media/vp9-alpha-decode.test.ts tests/media/media-review-fixes.test.ts tests/media/media-module.test.ts` passes in `packages/runtime`.
- `npm run build --workspace=packages/runtime` and `npx vitest run tests/timeline-vp9-alpha-composite.test.ts tests/timeline-alpha-encode.test.ts tests/timeline-model3d-export.test.ts` pass in `packages/video-nodes`.
- `npm run lint --workspace=packages/runtime` and `npm run lint --workspace=packages/video-nodes` pass.

---

## Phase A1 — Qualification, Notice Inventory, Cloud Capabilities, and MCP Trial

### A1.1 — Pin upstream binary releases and checksum manifests

**Goal:** Once tomorrow's upstream binary releases publish across all packages, record exact pinned versions, download URLs, OS/arch coverage, artifact sizes, and SHA-256 digests for Hullyeah, Clipen, Sculta, BoneDry, Jolteon, and Rootcause (plus published WASM files where provided).

**Read first:** `packages/config/src/sd-cpp-runtime.ts`, `packages/config/src/app-binary-runtime.ts`, `packages/protocol/src/runtime-npm-packages.ts`, `packages/runtime-install/src/packages/NpmRuntimePackage.ts`.

**Steps:**

1. Inspect the newly published GitHub Releases for all six engines and verify their exact checksum files (`SHA256SUMS-native.txt`, `SHA256SUMS.txt`, per-platform `.sha256`, or any updated uniform checksum manifest) plus npm tarball integrity hashes where published.
2. Confirm OS/arch availability (macOS arm64/x64, Linux x64/arm64, Windows x64), WASM asset availability, and license files inside each archive (confirming npm `jolteon@0.0.3` is still excluded).
3. Add a pinned release catalog module (following `packages/config/src/sd-cpp-runtime.ts`) declaring per-engine, per-platform, and per-WASM SHA-256 digests.
4. Add a verifier test confirming every manifest entry has a 64-hex SHA-256 digest and fails cleanly on digest mismatch during extraction.

**Acceptance:** Unit tests verify digest format, cover all six engines' published release metadata, and fail on digest mismatch during extraction.

### A1.2 — Generate and verify third-party notice inventory before bundler pruning (AF4)

**Goal:** Preserve required MIT/Apache-2.0/GPL license notices (including Hullyeah's MIT copyright clause) even when `scripts/bundle-backend.mjs` prunes `LICENSE` files from staged modules.

**Read first:** `scripts/bundle-backend.mjs:846-925,1242-1255`, `scripts/verify-backend-bundle.mjs`, `packages/game-runtime/scripts/native-game-notices.txt`.

**Steps:**

1. Before `scripts/bundle-backend.mjs` removes `LICENSE*` files from staged directories, collect package name, version, license expression, and license text into a deterministic `THIRD_PARTY_NOTICES.txt` written into the staged bundle.
2. Add a verification check in `scripts/verify-backend-bundle.mjs` confirming `THIRD_PARTY_NOTICES.txt` exists and contains an entry for every staged WASM or native runtime package.
3. Mirror the notice artifact check for Electron, Docker, browser, and native game export builds.

**Acceptance:** `verify-backend-bundle.mjs` fails when a staged package notice is missing and passes when generated.

### A1.3 — Add explicit per-node execution capability metadata and cloud admission checks (AF8)

**Goal:** Prevent native-only nodes placed in `nodetool.model3d.*` (such as `CadFromScript`) from inheriting cloud admission while allowing browser/WASM vector nodes (`nodetool.vector.*`) explicitly.

**Read first:** `packages/protocol/src/cloud-profile.ts`, `scripts/node-catalog/packs.mjs`, `scripts/generate-minimal-feature-catalog.mjs`, `packages/node-catalog/src/register-available-packs.ts`, `packages/server-feature-packs/src/index.ts`.

**Steps:**

1. Define an explicit execution capability descriptor (runtime tier, browser support, cloud support, required managed runtime ID) for node packs and individual node types.
2. Update `isCloudNodeType()` in `packages/protocol/src/cloud-profile.ts` and execution-time guards so admission checks explicit capability metadata rather than relying only on broad namespace prefixes.
3. Add unit tests covering `nodetool.model3d.ConditionMesh`, `nodetool.model3d.CadFromScript`, `nodetool.vector.DrawVector`, `nodetool.vector.TraceToVector`, and `lib.mcp.CallMcpTool` across desktop, Docker, cloud, and browser profiles.

**Acceptance:** Cloud profile denies `CadFromScript` and `CallMcpTool`, admits qualified WASM vector nodes when enabled, and enforces checks at both registration and execution.

### A1.4 — Run opt-in external MCP interoperability trial (AF6)

**Goal:** Qualify `https://wrong.systems/mcp` and local stdio presets as an optional evaluation route without blocking local engine phases.

**Read first:** `packages/websocket/src/external-mcp.ts`, `packages/integration-nodes/src/nodes/mcp-tool.ts`, `packages/agents/src/tools/external-mcp-tools.ts`.

**Steps:**

1. Verify guarded SSRF handshake (`safeFetch`) to `https://wrong.systems/mcp` and confirm local stdio remains blocked on cloud profiles.
2. Document exact upstream MCP executable names (`hullyeah-3d` / `sculta-3d` dedicated MCP bins, `clipen mcp`) and record tool discovery, bounded download behavior, cancellation, and asset-conversion gaps (`mcp-tool.ts` image/binary limits) in a trial note.

**Acceptance:** Trial report records pass/fail per check. Hosted endpoint remains opt-in until handshake and bounded asset round trip pass.

---

## Phase A2 — Hullyeah Static Mesh Conditioning (`ConditionMesh`)

### A2.1 — Build isolated Hullyeah WASM worker + optional native binary runner (AF1, AF2, AF5, Q2)

**Goal:** Execute `hullyeah-3d@0.4.0` through one narrow runner interface supporting disposable `worker_threads` (Node), Web Workers (browser), and optional pinned native binary (`runHostBinary` with clean env).

**Read first:** `packages/blender-nodes/src/run-job.ts`, `packages/runtime/src/host-binaries.ts`, `packages/config/src/optional-modules.ts`, `packages/runtime-install/src/packages/NpmRuntimePackage.ts`, `scripts/bundle-backend.mjs:1010-1045`, `scripts/verify-backend-bundle.mjs:412-462`.

**Steps:**

1. Register `hullyeah-3d` as an on-demand `NpmRuntimePackage` for desktop/CLI and an explicit Docker/cloud build-time provisioned optional package (do not rely on `bundledHosts`, and enforce one installation owner per host).
2. Implement the worker entry point (`hullyeah-worker`) with hard input byte, triangle/vertex, and wall-clock limits, calling `worker.terminate()` on `AbortSignal`.
3. Add explicit worker compilation/staging in `scripts/bundle-backend.mjs` and verification in `scripts/verify-backend-bundle.mjs`.
4. Add an optional native binary adapter reading `SHA256SUMS-native.txt` pinned digests and invoking `runHostBinary` with `env: {}` plus allowlisted vars, concurrency semaphore, and `context.workspace.scratchDir()`.

**Acceptance:**

- Packaged-consumer test launches the staged worker outside checkout `node_modules`, instantiates WASM on a fixture GLB, verifies output, and repeats with WASM absent to assert a clear diagnostic.
- `AbortSignal` test confirms immediate worker termination without hanging.
- Browser test verifies worker URL and WASM loading.

### A2.2 — Implement D4 target-profile glTF sanitizer and compatibility report (AF13)

**Goal:** Normalize Hullyeah outputs per target profile (`editor_glb`, `game_rapier_visual`, `game_native_visual`, `render_jolteon`) and return a structured report of every change or rejection.

**Read first:** `packages/model3d/src/validate.ts`, `packages/game-renderer/src/renderer3d/preparation.ts`, `native/game/src/assets/PreparedAssets.cpp:283-287,491-562,642-649`, `native/game/src/render/Decals3D.cpp:289-300`.

**Steps:**

1. Implement a shared glTF profile sanitizer that:
   - Keeps quantization off by default (do not pass `--quantize` for `game_native_visual` or `render_jolteon`, and expand integer/normalized vertex attributes when targeting float-only consumers).
   - Strips unused `collision_hull` `alphaMode: BLEND` materials unconditionally appended by Hullyeah `io.rs:1492-1494` so opaque assets stay eligible for `native/game` decals.
   - Strips explicit `TANGENT` attributes when `normalTexture` is present for `game_native_visual` (`PreparedAssets.cpp:642-645`).
   - Strips or bakes `occlusionTexture` and `emissiveTexture` for `game_native_visual` (`PreparedAssets.cpp:512`) and records every lossy action in `CompatibilityReport`.
2. Verify outputs against `packages/model3d/src/validate.ts`, `packages/game-renderer/src/renderer3d/preparation.ts`, and `native/game` validation fixtures.

**Acceptance:** Unit tests verify `collision_hull` `BLEND` stripping, tangent stripping with `normalTexture`, float-position expansion, and non-empty `CompatibilityReport` on lossy transforms.

### A2.3 — Ship standalone `nodetool.model3d.ConditionMesh` node (AF8, AF23)

**Goal:** Expose Hullyeah mesh conditioning as a standalone async workflow node without forcing it through sync byte-only `packages/video-nodes/src/nodes/model3d/base.ts`.

**Read first:** `packages/video-nodes/src/nodes/model3d/base.ts`, `packages/video-nodes/src/nodes/model3d/cleanup.ts`, `scripts/node-catalog/packs.mjs`, `web/src/lib/workflow/browserRunnerCore.ts`.

**Steps:**

1. Implement `nodetool.model3d.ConditionMesh` accepting a `model_3d` input, target profile, repair/UV/decimation options, and strict mode, returning conditioned `model_3d`, `--strict` verdict, and `CompatibilityReport` (retaining the source asset untouched).
2. Register the optional pack through `scripts/node-catalog/packs.mjs`, regenerate `packages/server-minimal/src/feature-catalog.ts`, and wire browser imports in `web/src/lib/workflow/browserRunnerCore.ts`.
3. Defer adding a Hullyeah mode to `RepairMesh` until `ConditionMesh` proves material-preservation and failure semantics in real runs.

**Acceptance:** Workflow execution tests verify success, cancellation, explicit error on invalid GLB (never silent passthrough), and compatibility report output on Node and browser.

---

## Phase A3 — Clipen Vector Authoring, Tracing, and Headless Sketch Layers

### A3.1 — Implement shared server/browser SVG normalization and sanitization module (AF21)

**Goal:** Move Sketch SVG sanitization rules into a shared, testable package usable by both browser Sketches and headless server capabilities.

**Read first:** `web/src/components/sketch/vectorLayer.ts`, `web/src/utils/sanitizeSvg.ts`, `packages/protocol/src/api-schemas/sketch.ts`, `packages/image-editor/src/render/document.ts`.

**Steps:**

1. Extract SVG parsing, active-content stripping (`<script>`, event handlers, external `<image>` / `<use>` refs), dimension normalization, source-length caps, and path/node complexity limits into a shared module in `packages/image-editor` (or `packages/protocol`).
2. Wire `web/src/components/sketch/vectorLayer.ts` and `web/src/utils/sanitizeSvg.ts` to reuse the shared policy so browser and server accept and reject identical SVG inputs.

**Acceptance:** Unit tests reject XSS/external-href/oversized SVGs and round-trip valid Clipen presentation-attribute SVGs identically on Node and browser.

### A3.2 — Build Clipen `v0.6.0` WASM worker + pinned native binary runner (AF3, AF5)

**Goal:** Run Clipen Pipe drawing and bitmap tracing via pinned WASM (`worker_threads` / Web Worker) and optional SHA-256-verified native binary (`SHA256SUMS.txt`).

**Read first:** `packages/image-nodes/package.json` (`sharp`), `packages/runtime-install/src/packages/definitions.ts`, `packages/protocol/src/missing-runtime-package.ts`.

**Steps:**

1. Add Clipen pinned digests (WASM + per-platform native archives) and worker/binary runner enforcing input pixel-count, SVG-byte, and wall-clock caps.
2. Add a `sharp` pre-pass normalizing any input image (16-bit PNG, interlaced PNG, JPEG, WebP, RGBA) into 8-bit non-interlaced PNG before Clipen tracing (`clipen-export/src/trace.rs`).

**Acceptance:** Packaged worker test traces 16-bit PNG, interlaced PNG, and WebP fixtures cleanly and terminates on `AbortSignal`.

### A3.3 — Add `nodetool.vector.DrawVector` and `nodetool.vector.TraceToVector` + opt-in `Vectorize` provider (AF8, AF21)

**Goal:** Ship local vector workflow nodes returning `svg_element`, then wire Clipen as an explicit opt-in provider on `nodetool.image.Vectorize` with no automatic paid fallback.

**Read first:** `packages/image-nodes/src/nodes/image.ts:3318-3370,3792-3816`, `packages/protocol/src/cloud-profile.ts`.

**Steps:**

1. Implement `nodetool.vector.DrawVector` (Clipen-Pipe script to sanitized `svg_element`) and `nodetool.vector.TraceToVector` (image to sanitized `svg_element`) with explicit cloud and browser capability flags.
2. Add `"clipen"` as an explicit provider choice on `nodetool.image.Vectorize` that fails clearly if Clipen is unavailable instead of silently falling back to paid remote providers.

**Acceptance:** Node tests confirm valid `svg_element` output, explicit error without paid fallback when unavailable, and cloud admission for enabled vector nodes.

### A3.4 — Add headless `add_vector_layer` and `set_vector_layer` to `edit_sketch` + system skill (AF21)

**Goal:** Enable agents to author and update editable SVG vector layers headlessly in Sketch documents.

**Read first:** `packages/agents/src/capabilities/sketches.ts`, `packages/system-skills/nodetool-sketch/SKILL.md`.

**Steps:**

1. Add `add_vector_layer` and `set_vector_layer` ops in `packages/agents/src/capabilities/sketches.ts`, compiling optional Clipen-Pipe scripts or raw SVG through the A3.1 sanitizer and preserving vector source, dimensions, and editing metadata.
2. Add structural SVG round-trip tests and measured Skia vs. browser rasterization tolerance tests (replacing any pixel-identical assumption).
3. Update `packages/system-skills/nodetool-sketch/SKILL.md` with concise Clipen-Pipe authoring guidance and run `npm run capabilities:check`.

**Acceptance:** `npm run capabilities:check` passes, vector layers stay editable in the Sketch UI after headless creation, and Skia/browser raster tolerance checks pass.

---

## Phase A4 — Versioned Compound-Hull Colliders and Rapier3D Integration (`game_rapier`)

### A4.1 — Define `preparationVersion: "2"` `compoundConvex` protocol schema (AF9, Q3)

**Goal:** Add a versioned compound-hull collider schema while preserving version `"1"` decoding untouched.

**Read first:** `packages/protocol/src/game3d/components/collider-geometry.ts`, `packages/protocol/src/game3d/components/assets.ts`, `packages/protocol/src/game3d/components/collider.ts`, `packages/protocol/src/game3d/index.ts`, `packages/game-runtime/src/prepared-collider3d.ts`.

**Steps:**

1. Add `preparationVersion: "2"` and `shape: "compoundConvex"` with named hull entries `{ partId: string, vertices: number[] }` in documented normalized coordinate space, plus coordinate-space, finite-number, nondegenerate-volume, per-hull vertex, max-hull-count, and serialized byte-budget validators.
2. Preserve version `"1"` (`convexHull`, `triangleMesh`) parsing and existing tests unchanged.
3. Reject implicit flattening of a compound collider into a single convex hull.

**Acceptance:** Protocol tests accept valid v1 and v2 artifacts, reject degenerate/NaN/over-budget v2 hulls, and compute digests from serialized bytes.

### A4.2 — Derive visual and collision artifacts separately from normalized source (AF12)

**Goal:** Generate `compoundConvex` collision artifacts via Hullyeah `decompose(per_part=true)` without mutating or mixing proxy meshes into the visual GLB.

**Read first:** `packages/game-renderer/src/renderer3d/import.ts`, `packages/game-renderer/tests/preparation3d.test.ts`, `packages/agents/src/capabilities/game3d.ts`.

**Steps:**

1. Introduce a separate compound-collider preparation function taking normalized source geometry (preserving scale, orientation, origin, mirrored winding, and source-to-part identity) and running Hullyeah decomposition with explicit NodeTool hull/vertex caps (overriding Hullyeah `hull.rs` raising budgets to part count).
2. Keep visual GLB preparation separate so `UCX_*` proxy meshes are never added to or blindly name-stripped from visual assets.
3. Update `packages/agents/src/capabilities/game3d.ts` to store visual and `compoundConvex` collider artifacts as distinct bindings.

**Acceptance:** Archway fixture produces separate clean visual GLB and multi-hull v2 collider JSON with accurate bounds, hull counts, and digest.

### A4.3 — Implement multi-collider body support in Rapier3D runtime (AF10)

**Goal:** Attach multiple convex-hull colliders to one Rapier rigid body with accurate mass, contacts, queries, snapshots, and deterministic replay.

**Read first:** `packages/game-runtime/src/spatial3d/world.ts`, `packages/protocol/src/game3d/index.ts` (`GameSnapshot3D`).

**Steps:**

1. Attach one Rapier `ColliderDesc.convexHull(...)` per validated v2 hull on the entity's body (keeping v1 single-collider path intact).
2. Distribute dynamic body mass proportionally by hull volume (or total mass once on the rigid body) so effective entity mass is never multiplied by hull count.
3. Update multi-collider handle ownership maps, contact/collision event aggregation per entity, sensors, collision groups, body removal, character controller sweeps, raycast/shape queries, versioned `GameSnapshot3D` serialization/restoration, and replay verification.

**Acceptance:** End-to-end Rapier `0.19.3` runtime test using the actual prepared v2 archway artifact proves a capsule passes through the center opening while posts and lintel block, dynamic mass matches the configured body mass, and snapshot save/restore + replay match deterministically.

---

## Phase A5 — Native Jolt Compound Colliders (`game_native`) and Browser Export

### A5.1 — Add canonical compound convex collider to native-game protocol and C++ runtime (AF11)

**Goal:** Support compound convex shapes in `native/game` Jolt physics without conflating them with static `NativeGameColliderOption1` triangle meshes.

**Read first:** `packages/protocol/src/native-game.ts`, `native/game/generated/NativeGameTypes.h`, `native/game/src/physics/World.cpp`, `native/game/src/document/Document.cpp`, `native/game/src/scripts/LuauBackend.cpp`, `native/game/src/editor/InspectorModel.cpp`.

**Steps:**

1. Add a canonical compound convex collider variant to `packages/protocol/src/native-game.ts` (explicitly separate from static `mesh` colliders) and regenerate `native/game/generated/NativeGameTypes.h`.
2. Implement `JPH::StaticCompoundShapeSettings` / `JPH::ConvexHullShapeSettings` construction and validation in `native/game/src/physics/World.cpp` and `native/game/src/document/Document.cpp`.
3. Update `LuauBackend.cpp` and `InspectorModel.cpp` to inspect and script compound colliders cleanly.
4. Keep static triangulated mesh export labeled explicitly as a static-only compatibility option where needed.

**Acceptance:** Native C++ validation and Jolt archway collision/mass/serialization tests pass under sanitizers per `native/AGENTS.md`.

### A5.2 — Qualify native-game browser WASM export with compound colliders (AF11)

**Goal:** Verify `game_native` scenes with compound colliders export and run cleanly in browsers via `packages/game-runtime/scripts/native-game-web-export.mjs`.

**Read first:** `packages/game-runtime/scripts/native-game-web-export.mjs`, `packages/game-runtime/scripts/native-game-notices.txt`.

**Steps:**

1. Run native-game web export on an archway scene using compound colliders and verify physics parity and notice bundling.

**Acceptance:** Browser export loads, archway traversal succeeds, and notice checks pass.

---

## Phase A6 — Sculta Parametric 3D CAD (GPL-Isolated CLI and Service)

### A6.1 — Register Sculta runtime installer and diagnostics without MIT package imports (AF3, AF4, AF5, Q4)

**Goal:** Allow explicit user/operator installation of `sculta v0.4.7` CLI (and optional `sculta-server` HTTP endpoint) while keeping zero GPL code in MIT workspace packages.

**Read first:** `packages/protocol/src/missing-runtime-package.ts`, `packages/runtime-install/src/packages/definitions.ts`, `packages/config/src/runtime-locations.ts`, `packages/runtime/src/host-binaries.ts`, `packages/blender-nodes/AGENTS.md`.

**Steps:**

1. Complete license review for distributing or pointing users to Sculta binaries/containers and document corresponding-source metadata.
2. Add Sculta runtime metadata across `missing-runtime-package.ts`, `definitions.ts`, `runtime-locations.ts`, and binary resolver/status checks using per-platform `.sha256` verification so missing binaries raise `MissingRuntimePackageError` (not `HostBinaryMissingError`).
3. Implement `ScultaRunner` with two transports:
   - Local desktop/CLI: `runHostBinary` with `env: {}` plus allowlisted vars, `--no-fs` (or strictly staged job import dir), explicit output allowlist, wall-clock timeout, and concurrency semaphore.
   - Docker/Cloud: authenticated HTTP client to operator-provisioned `sculta-server` (which disables FS imports, sets statement limits, and bounds queues) inside cgroup-limited infrastructure.

**Acceptance:** Dependency checks confirm zero `sculta` imports in any MIT `package.json` or bundle. Missing binaries throw `MissingRuntimePackageError`, and `--no-fs` blocks host file reads in a negative security test.

### A6.2 — Implement `nodetool.model3d.CadFromScript` and `generate_cad_model` with source/unit/assembly provenance (AF8, AF22)

**Goal:** Run parametric CAD scripts and persist source script, parameters, units, engine version, and target part/assembly selection alongside derived GLB/STEP/3MF/STL outputs.

**Read first:** `packages/agents/src/capabilities/model3d.ts`, `packages/model3d/src/operations.ts`, `packages/protocol/src/cloud-profile.ts`.

**Steps:**

1. Implement `CadFromScript` accepting script source, parameters, unit system, explicit export target (`part` vs. named `scene`/assembly so multi-part builds never silently export only the last-modified part), and output formats (`glb`, `step`, `3mf`, `stl`).
2. Persist CAD script + unit metadata + Sculta version in asset metadata/provenance. Return GLB (meters) as the `model_3d` visualization derivative and STEP/3MF/STL as separate typed outputs, surfacing warnings for consumed helper geometry and planar STEP fallbacks.
3. Keep `CadFromScript` denied on cloud unless a configured isolated `sculta-server` worker is enabled (A1.3).
4. Add `generate_cad_model` agent capability feeding `edit_model3d` (`add_model`) and verify Clipen `forma.rs` (`1 px = 1 mm`) handoff in an integration test before advertising Clipen-to-Sculta chaining.

**Acceptance:** Unit and integration tests verify unit scaling (GLB meters vs. STEP/3MF declared units vs. labeled unitless STL), explicit assembly export, preserved base-color/emissive textures, rollback diagnostics on `--strict`, and cloud denial when unconfigured.

### A6.3 — Design model-media handles before exposing GLB engines to CodeAct (AF7)

**Goal:** Gate any future CodeAct/sandbox access to Hullyeah or Sculta behind an explicit model-handle contract instead of ad-hoc strings.

**Read first:** `packages/agents/src/sandbox-media-handle.ts`, `packages/agents/src/host-modules/dispatcher.ts`, `packages/agents/src/js-sandbox.ts`, `packages/protocol/src/sandbox-host.ts`.

**Steps:**

1. Extend `sandbox-media-handle.ts` with a typed `model` media handle registered in `js-sandbox.ts` invocation media storage.
2. Inject cancellation (`AbortSignal`), quota accounting, and scoped media resolution into `host-modules/dispatcher.ts`.

**Acceptance:** Host-module tests verify forged `sandbox://media/<id>` handles are rejected, valid model handles promote cleanly to assets, and timeouts cancel underlying worker calls.

---

## Phase A7 — BoneDry Procedural Rigging and Kinematics

### A7.1 — Build BoneDry `v0.2.0` WASM + pinned native runner (AF3, AF5)

**Goal:** Run BoneDry through a worker/native runner using pinned `SHA256SUMS.txt` digests (native archives + separate `.wasm`) without implicit filesystem auto-mounting from BoneDry's npm wrapper.

**Read first:** `packages/runtime-install/src/packages/definitions.ts`, `packages/runtime/src/host-binaries.ts`.

**Steps:**

1. Load the pinned `bonedry.wasm` directly in a Node `worker_threads` / Web Worker (bypassing implicit FS auto-mount behavior in upstream `npm/lib/runtime.mjs`), plus an optional native CLI adapter via `runHostBinary` with clean env and explicit staged paths.

**Acceptance:** Packaged worker test rigs a fixture GLB outside checkout `node_modules` and cancels cleanly on `AbortSignal`.

### A7.2 — Ship `nodetool.model3d.RigAndAnimate` with `native/game` animation and morph budgets (AF13)

**Goal:** Export rigged/animated GLBs that comply with D4 target profiles, including `native/game` skinning, animation key, and morph-stripping constraints.

**Read first:** `native/game/src/assets/PreparedAssets.cpp:733-799`, `native/game/src/render/Scene3DPassTypes.h:35`, `native/game/src/render/Scene3D.cpp:1420,1615`.

**Steps:**

1. Implement `RigAndAnimate` with target-profile post-processing:
   - Enforce `<= 256` joints/skin (emit a warning above 128 joints noting CPU fallback in `Scene3D.cpp`).
   - Enforce `<= 256` channels and samplers per animation, TRS-only paths, `LINEAR` or `STEP` interpolation, and `<= 100,000` cumulative keys for `game_native_visual`.
   - When stripping morph targets for `game_native_visual`, also strip/remap morph-weight animation channels and samplers so no dangling references remain.
2. Add validation fixtures covering GPU skinning (`<= 128` joints), CPU fallback (`129–256` joints), cumulative key budget overflow, and morph-weight stripping.

**Acceptance:** Output GLBs pass `packages/model3d/src/validate.ts`, `packages/game-renderer/src/renderer3d/preparation.ts`, and `native/game` `PreparedAssets` tests.

---

## Phase A8 — Jolteon Stills and Versioned Offline Timeline Bakes (Requires A0)

### A8.1 — Introduce shared versioned bake recipe and centralize revision invalidation (AF17, AF18)

**Goal:** Decouple `bake_model3d_clip` from Blender-only fields and enforce `assetRevision` invalidation consistently across agent, browser, and Node exports.

**Read first:** `packages/protocol/src/api-schemas/timeline-tool-contracts.ts:627-633`, `packages/protocol/src/api-schemas/timeline.ts:2414-2448`, `packages/timeline/src/model3dBake.ts`, `packages/timeline/src/ops/apply.ts:2034-2075`, `packages/agents/src/capabilities/timeline-bake.ts`, `packages/agents/src/capabilities/timeline-operations.ts:326-340`, `packages/video-nodes/src/nodes/timeline/compositeRender.ts:418,711`, `web/src/hooks/timeline/useModel3DBake.ts`, `packages/blender-nodes/src/nodes/bake-timeline-clip.ts`.

**Steps:**

1. Define a versioned `Model3DBakeRecipe` schema (`engine`, `engineVersion`, `samples`, `lighting`, `colorManagement`, `transparent`, `seed`) in `packages/protocol/src/api-schemas/timeline.ts` and `timeline-tool-contracts.ts`.
2. Update `computeModel3DBakeHash` in `packages/timeline/src/model3dBake.ts` to incorporate the normalized recipe while staying backward-compatible with legacy Blender hashes when no recipe is set.
3. Include normalized recipe + source `assetRevision` in `timeline-operations.ts` CAS retry deduplication.
4. Centralize bake freshness evaluation (`isModel3DBakeCurrent`) and pass `assetRevision` in `compositeRender.ts:418,711` and `timeline.ts` so editing a GLB under the same `assetId` invalidates its bake on every export route.

**Acceptance:** Tests verify legacy Blender bakes remain valid, recipe changes invalidate hashes, in-place GLB edits (`assetRevision` bump) invalidate bakes in `compositeRender.ts`, and derived-asset semantics keep the original GLB editable.

### A8.2 — Qualify pinned Jolteon release binary on static, opaque beauty stills (AF19, Q1)

**Goal:** Deliver cloud-capable static opaque still rendering (`render_model3d` and optional `RenderToImage` engine) using the pinned upstream Jolteon release binary (and published WASM if shipped), without building Rust in NodeTool CI.

**Read first:** `packages/agents/src/capabilities/model3d.ts`, `packages/agents/src/blender-gate.ts`, `packages/video-nodes/src/nodes/model3d/render.ts`, `packages/video-nodes/src/nodes/model3d/render3d-core.ts`.

**Steps:**

1. Wire the pinned Jolteon release binary (from A1.1) through `packages/runtime-install/src/packages/definitions.ts`, `packages/protocol/src/missing-runtime-package.ts`, `packages/config/src/runtime-locations.ts`, and `runHostBinary` with clean env and staged scratch directories (plus WASM worker fallback if a WASM asset ships).
2. Implement the `render_jolteon` GLB pre-pass: decode `EXT_meshopt_compression`, expand quantized/integer vertex attributes to floats (`loaders.rs:869-931`), and strip inactive glTF scene roots so Jolteon renders only the selected scene (`loaders.rs:1313-1317`).
3. Implement camera translation handling named cameras, orbit framing, target offsets, free-camera roll, clipping planes, FOV clamping (`5–140°`), dimension clamping (`32–4096`), and single Y-up to Z-up conversion (no double conversion).
4. Handle `--strict` rollbacks that produce no PNG by surfacing the diagnostic error clearly instead of assuming an output image exists.
5. Extend `render_model3d` (`engine: "jolteon_fast" | "jolteon_pt" | "eevee" | "cycles"`) so cloud deployments can render 3D stills when `isBlenderEnabled()` is false.

**Acceptance:** Geometric camera parity fixtures (center/corner projected markers across FOVs, aspect ratios, and roll angles) pass within defined pixel tolerance. Quantized and meshopt GLBs render cleanly, inactive scene roots are excluded, and `--strict` rollback returns structured failure without crashing.

### A8.3 — Profile Jolteon native binary and WASM session and ship opaque camera-animated bakes (AF18, AF19, Q1)

**Goal:** Benchmark the published Jolteon native binary (`eval_worker`, Metal/CPU/Vulkan) and persistent WASM session API (`crates/jolteon-wasm/src/lib.rs`) for multi-frame camera animation and wire explicit opaque beauty bakes through A8.1's versioned recipe.

**Read first:** `packages/timeline/src/render/model3dBakeSamples.ts`, `packages/video-nodes/src/nodes/timeline/compositeRender.ts:379-382`, `packages/agents/src/capabilities/timeline-bake.ts`.

**Steps:**

1. Benchmark native release CLI throughput and persistent WASM session load, per-frame camera eval, PNG encode, and retained memory across 100+ frames (verifying explicit history resets for `jolteon-dsl::Session` so memory stays bounded). Only pursue a custom Rust raw-frame worker later if profiling shows PNG encode/transport is the bottleneck.
2. Sample camera poses and clip timing exclusively via `packages/timeline/src/render/model3dBakeSamples.ts` (respecting trims, speed, and remapping during bake while keeping baked video playback in clip-local time).
3. Wire `"jolteon_fast"` and `"jolteon_pt"` as explicit engines in `bake_model3d_clip`, `useModel3DBake.ts`, and `bake-timeline-clip.ts` for static/camera-animated opaque clips (explicitly rejecting articulated skinned animations until per-frame pose baking is added).

**Acceptance:** A 100-frame benchmark records bounded memory and measured cache-hit times. Trimmed 2x-speed camera-animated clips render matching keyframes at expected timestamps, and skinned clips return a clear unsupported-animation diagnostic.

### A8.4 — Qualify transparent Jolteon bakes end-to-end through fixed AF16 decoder (AF16, AF19)

**Goal:** Qualify `transparent=true` Jolteon bakes over both light and dark backgrounds, verifying mixed-coverage edges (`path_cycles.rs` + `postfx.rs`) and WebM VP9 `yuva420p` round-trip decoding.

**Read first:** `packages/blender-nodes/src/bake.ts:277-305`, `packages/runtime/src/media/rgba.ts`, `packages/video-nodes/tests/timeline-vp9-alpha-composite.test.ts`.

**Steps:**

1. Render a transparent Jolteon fixture containing opaque geometry, empty background, and anti-aliased silhouettes.
2. Inspect straight-alpha pixels for `postfx.rs` identity-zeroing artifacts and record any required upstream patch or sample-count threshold.
3. Encode to WebM VP9 `yuva420p` and composite over light and dark backgrounds through `renderTimelineComposited` using the AF16 decoder fix.

**Acceptance:** End-to-end transparent Jolteon bake passes alpha, halo, and background-reveal checks over light and dark backdrops.

---

## Phase A9 — Deferred Candidates (Rootcause, Live Path Tracing, QRhi Compositor)

### A9.1 — Hold until upstream releases and profiling justify dedicated specs (AF19, AF20, AF24)

**Goal:** Avoid speculative work on unshipped upstream artifacts or unmeasured hot paths.

**Trigger conditions before starting:**

- **Rootcause (`nodetool.model3d.GenerateWorld`):** Pin the newly published binary release and verify its `MIT` license and checksums in A1.1, then confirm a target consumer (`game_rapier` or `game_native`) passes D4 validation before wiring the node.
- **Live Jolteon in `compositeRender.ts`:** A8 bake profiling demonstrates demand and a dedicated spec covers `packages/timeline/src/render/frameCompositor.ts` straight-alpha/pixel-version contracts, cancellation, and container resource limits.
- **Desktop QRhi offline export (`native/timeline/src/export/FrameServerCli.cpp`):** Evaluate as a standalone desktop exporter first. Write a separate per-layer straight-alpha adapter spec before coupling `Model3dSource.cpp` (GPU premultiplied RGBA8) to Node's `compositeRender.ts`.
