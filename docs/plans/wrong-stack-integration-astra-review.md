# Architectural review of the wrong.systems integration

**Verdict — Revise before implementation.** The individual engines offer credible additions to NodeTool. The proposed architecture underestimates the work required to integrate them safely, particularly in game physics, cloud execution, asset compatibility, and timeline rendering.

I would approve a narrowly scoped Hullyeah and Clipen pilot. I would hold the compound-collider integration, cloud-native execution, and Jolteon timeline integration until their respective contracts are redesigned.

The most consequential findings are:

- **AF1–AF4** cover packaging, installation, and licensing assumptions that would prevent reliable distribution.
- **AF5–AF8** cover cloud execution, MCP, QuickJS, and node registration boundaries.
- **AF9–AF13** cover incompatible game physics schemas and material or animation loss.
- **AF14–AF20** cover timeline rendering, including two existing export failures I reproduced.
- **AF21–AF24** cover vector editing, CAD interchange, and inaccurate upstream claims.

## Review scope and evidence

I reviewed the working-tree proposal against NodeTool commit `2016dc2e29b72f1a8fa665a2f1239e0df85a6cb1`. The proposal itself is untracked. Its SHA-256 begins `10e21c98985e`.

I checked all 39 distinct repository-root-qualified paths in the proposal, resolved the abbreviated filenames, inspected the relevant source and consumers, enumerated 182 package manifests and lockfiles, reviewed upstream tagged source and release metadata, and ran read-only, in-memory behavioral probes.

No files were written or edited.

In the findings below, **P** refers to `docs/plans/wrong-stack-integration-architecture.md`, with line numbers from the reviewed copy. Other paths are relative to the repository root.

---

## 1. Packaging, installation and licensing

### AF1 — Important — `bundledHosts` does not control backend bundling

**Proposal:** P33, P64–65, P133, P141.

The proposed shared manifest between `nodetool runtime add` and Docker does not exist in the form described.

`packages/protocol/src/runtime-npm-packages.ts:9–25,118–126` defines `bundledHosts` as metadata. I found no consumer of that property in the backend bundler.

The actual distribution mechanisms are separate.

| Mechanism | Actual behavior | Source |
|---|---|---|
| `COMMON_EXTERNAL_PACKAGES` | Externalizes and stages packages into the flat `_modules/` tree across backend profiles | `scripts/bundle-backend.mjs:142–186,262–267,703–751` |
| `REQUIRED_EXTERNAL_PACKAGES` | Makes missing staged dependencies a build failure | `scripts/bundle-backend.mjs:133–140,806–815` |
| `SERVER_OPTIONAL_PACKAGES` | Installs a separate nested npm tree for the server profile | `scripts/bundle-backend.mjs:235–260,1128–1170,1234–1238` |
| `ESBUILD_ONLY_EXTERNAL_PACKAGES` | Keeps optional imports external without copying them into the flat tree | `scripts/bundle-backend.mjs:269–295` |
| `importOptionalModule` | Tries the ordinary dependency graph first, followed by the configured optional directory on Node | `packages/config/src/optional-modules.ts:12–55,72–95` |

Adding Hullyeah to `bundledHosts` alone changes none of those behaviors. Adding it to `COMMON_EXTERNAL_PACKAGES` alone can produce a warning and a skipped package when unavailable.

Adding it to both ordinary and optional installations creates another problem. The ordinary installation wins module resolution, potentially shadowing an updated optional installation.

**Recommendation.** Define one installation owner per host. For the pilot, use the optional runtime mechanism and explicitly provision the server image when needed. If Hullyeah becomes standard functionality, promote it to a declared dependency and required staged package for the selected profiles.

### AF2 — Important — The proposed WASM packaging verification is incomplete

**Proposal:** P63–65, P133–134.

The underlying reason for externalization is correct. Hullyeah's Node loader reads a sibling WASM file relative to its module location. Its browser entry point instead exposes an explicit loader accepting WASM bytes, a module, or a response.

See the upstream [package exports](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/package.json#L10-L25), [Node loader](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/lib/index.mjs#L9-L14), and [browser loader](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/lib/edge.mjs#L6-L17).

The proposed worker also needs a real executable entry point. Merely staging the npm package does not ensure that a compiled worker exists at the URL used by the bundled application.

NodeTool already handles this distinction for its sandbox worker:

- `scripts/bundle-backend.mjs:1010–1045,1532–1534`
- `scripts/verify-backend-bundle.mjs:412–462`

The verifier's existing sandbox-pack checks at `scripts/verify-backend-bundle.mjs:488–524` do not automatically verify arbitrary new engine WASM files.

**Recommendation.** Require a packaged-consumer test that launches the actual worker from the staged application, instantiates its WASM, processes a small GLB, and verifies the output. Run it without access to checkout `node_modules`. Repeat with the WASM deliberately absent and require a useful failure.

Browser builds need their own asset URL and worker-loading test.

### AF3 — Important — Runtime installation is neither uniformly SHA-256 verified nor available on every host

**Proposal:** P33, P56, P64–69, P135.

The current installers have materially different trust and availability models.

- `packages/runtime-install/src/packages/NpmRuntimePackage.ts:93–118,154–165,203–208` checks installed package manifests and invokes npm with configured specifications. It does not independently verify every installed WASM binary against a NodeTool SHA-256 digest.
- `packages/config/src/sd-cpp-runtime.ts:27–45,155–182` provides a stronger precedent for pinned native artifacts.
- `packages/config/src/app-binary-runtime.ts:192–195,219,346–352` verifies Blender's published digest but permits Chrome archives without a provided digest.
- `scripts/release/install-pins.mjs:31–57,62–95` and `packages/pack-manager/src/packs/project.ts:214–224` implement a separate npm integrity mechanism.

The proposed uniform `SHA256SUMS.txt` lookup is also incorrect.

| Engine | Verified release convention |
|---|---|
| [Hullyeah v0.4.0](https://github.com/wrong-nebula/hullyeah/releases/tag/v0.4.0) | `SHA256SUMS-native.txt` |
| [Clipen v0.6.0](https://github.com/wrong-nebula/clipen/releases/tag/v0.6.0) | `SHA256SUMS.txt` |
| [Sculta v0.4.7](https://github.com/wrong-nebula/sculta/releases/tag/v0.4.7) | Platform-specific `.sha256` files |
| [BoneDry v0.2.0](https://github.com/wrong-nebula/bonedry/releases/tag/v0.2.0) | `SHA256SUMS.txt`, including a separately published WASM artifact |

Docker is a distinct case. `packages/config/src/runtime-locations.ts:72–77` returns null managed installation locations for Docker. `packages/protocol/src/missing-runtime-package.ts:118–133` directs Docker users toward mounted dependencies.

The CLI's runtime command also belongs to an independently installed feature, as shown in `packages/cli/src/lean/commandFeatures.ts:14–16`.

**Recommendation.** Pin artifacts by engine, version, OS, architecture, and variant. Verify their digests from reviewed release metadata. Provision Docker and cloud workers at image-build or deployment time.

Adding a runtime requires changes to at least:

- `packages/protocol/src/missing-runtime-package.ts:12–40,70–81,257–268`
- `packages/runtime-install/src/packages/definitions.ts:22–62,121–140`
- `packages/config/src/runtime-locations.ts:70–121`
- The corresponding binary resolver, installer, status checks, and missing-package diagnostics.

Without the binary mapping, `runHostBinary` reports a generic `HostBinaryMissingError` for Sculta instead of the proposed `MissingRuntimePackageError`. See `packages/runtime/src/host-binaries.ts:408–410`.

### AF4 — Important — The license policy overlooks shipped artifacts and notice removal

**Proposal:** P11, P20, P41–47, P51–56, P121.

The five workspace license declarations are correctly identified.

| Package | MIT declaration |
|---|---|
| `model3d` | `packages/model3d/package.json:30` |
| `video-nodes` | `packages/video-nodes/package.json:65` |
| `blender-nodes` | `packages/blender-nodes/package.json:44` |
| `image-editor` | `packages/image-editor/package.json:63` |
| `game-runtime` | `packages/game-runtime/package.json:67` |

The repository license is AGPLv3, confirmed by `LICENSE.txt:1–2,540–553`.

There are three problems with D1.

**First**, an npm package's declared license does not establish the license of every shipped artifact. `packages/game-runtime/package.json:49–52,73–75` explicitly exports native artifacts and notices. `packages/game-runtime/scripts/native-game-notices.txt:131–133` includes NodeTool's AGPL license.

**Second**, the existing bundler deliberately removes ordinary license files from staged modules.

- `scripts/bundle-backend.mjs:846–860`
- `scripts/bundle-backend.mjs:918–923`
- `scripts/bundle-backend.mjs:1242–1252`

The WASM file survives. The upstream `LICENSE` file can be deleted. Hullyeah's [MIT grant explicitly requires preservation of its copyright and permission notice](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/LICENSE#L5-L15).

**Third**, process separation is a sensible architectural policy, but it does not automatically settle every GPL distribution question. The distinction between separate programs and a combined work, redistribution of binaries, corresponding source, and modifications must be assessed for each delivered product. See [GPLv3 sections 5–6](https://opensource.org/license/gpl-3.0) and [AGPLv3 section 13](https://opensource.org/license/agpl-3.0).

**Recommendation.** Keep Sculta out of MIT workspace dependency and bundle graphs. Generate a third-party notice inventory before pruning, verify it in the final Electron, Docker, browser, and native distributions, and retain corresponding source information for redistributed GPL artifacts. Obtain license review before distributing an integrated Sculta runtime.

---

## 2. Execution architecture and security boundaries

### AF5 — Important — Disposable workers do not provide the promised cloud resource isolation

**Proposal:** P12, P62–69, P125.

A Node worker is useful for cancellation and keeping CPU-intensive work off the event loop. It does not establish a hard tenant memory boundary.

Node's worker resource limits exclude external allocations such as `ArrayBuffer` storage. The process can still encounter global memory exhaustion. See the [Node.js worker resource-limit documentation](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html#new-workerfilename-options).

This matters for WASM linear memory, decoded mesh buffers, image textures, acceleration structures, and output frames.

The existing native execution helper also has narrower responsibilities than the proposal assumes.

`packages/runtime/src/host-binaries.ts:226–247,283–307,388–398,415–441` implements subprocess execution, cancellation, bounded text capture and concurrency. The environment defaults to `process.env` unless explicitly replaced. A working directory and output allowlist do not confine a process's filesystem or network access.

There is a concrete upstream reason to enforce this boundary. Sculta's CLI enables filesystem imports by default and offers `--no-fs` and restricted import-directory options. See [Sculta CLI lines 347–348 and 476–485](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-cli/src/main.rs#L347-L348) and its [filesystem options](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-cli/src/main.rs#L476-L485). BoneDry's [npm runtime](https://github.com/wrong-nebula/bonedry/blob/v0.2.0/npm/lib/runtime.mjs#L45-L110) also contains filesystem-backed automatic mounting behavior.

**Recommendation.**

- Run untrusted cloud jobs in operator-controlled, resource-limited worker processes or containers.
- Enforce CPU, memory, wall-clock, queue, decoded-input, output and concurrent-job budgets.
- Supply only explicitly mounted job inputs and disable filesystem imports where supported.
- Provide a clean environment and deny unnecessary network access.
- Keep the engine version and backend in generation provenance.

The proposed worker-thread implementation remains useful inside that execution boundary.

### AF6 — Important — External MCP is an evaluation seam with limited asset interoperability

**Proposal:** P33, P73–75, P132.

The existing MCP pooling and guarded remote transport are genuine.

However, `EXTERNAL_MCP_SERVERS` is a persisted per-user setting, defined at `packages/websocket/src/external-mcp.ts:51–52`. Local stdio authorization depends on deployment profile, authentication and user role at lines 100–132. Non-local transports use guarded fetch at lines 148–172.

The workflow node has another limitation.

`packages/integration-nodes/src/nodes/mcp-tool.ts:88–99,142–184` returns text, structured results and resource links. It explicitly does not forward image content. `packages/agents/src/tools/external-mcp-tools.ts:783–825,866–879` normalizes MCP content without turning arbitrary binary resources into NodeTool model assets.

Consequently, a successful remote modeling request does not automatically produce a usable `model_3d` workflow output.

The proposed command names also need proper MCP entry points. Hullyeah and Sculta expose dedicated MCP executables in their [Hullyeah manifest](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/package.json#L27-L32) and [Sculta manifest](https://github.com/wrong-nebula/sculta/blob/v0.4.7/package.json#L38-L43). Clipen documents `clipen mcp`.

**Recommendation.** Make A1 an explicit opt-in interoperability trial. Verify tool discovery, session behavior, binary transfer, bounded downloads, asset ownership, cancellation and authorization for remote data transmission.

Keep the hosted endpoint unqualified until an actual guarded MCP handshake and representative asset round trip pass.

### AF7 — Important — The QuickJS conclusion is only half correct

**Proposal:** P33, P82.

The scalar WASM limitation is correctly identified.

`packages/protocol/src/sandbox-wasm.ts:29–50` and `packages/agents/docs/js-sandbox.md:303–337` establish the following contract.

| Constraint | Existing limit |
|---|---:|
| Argument types | `i32`, `f32`, `f64` |
| Maximum arguments | 8 |
| Maximum results | 1 |
| Worker pool | 4 |
| Concurrent calls per invocation | 2 |
| Calls per invocation | 256 |
| Aggregate execution budget | 30 seconds |
| Per-call timeout | 5 seconds |

`packages/agents/src/wasm-sandbox/workers.ts:49–59` creates a fresh instance per call. Stateful pointer-based engine interfaces cannot be exposed through this mechanism.

The proposed host-module solution has additional missing contracts.

- `packages/protocol/src/sandbox-host.ts:142–145,199–224,281` restricts host modules to declared identities and exports.
- `packages/agents/src/host-modules/dispatcher.ts:91–108,114–155` validates the module and arguments, then calls the implementation with the supplied arguments. It does not inject a run-scoped media store or processing context.
- `packages/agents/src/sandbox-media-handle.ts:26–51,116–157` supports registered image, audio and video handles. It does not define a model handle.
- `packages/agents/src/js-sandbox.ts:1712,1813–1816,1972,2083` owns and resolves the invocation's media store.

A host module cannot manufacture a valid `sandbox://media/<id>` string and assume the rest of the system can resolve it.

**Recommendation.** Start with typed workflow nodes and agent capabilities. Add sandbox access later through a trusted, explicitly registered host interface with injected cancellation, quota accounting, asset resolution and promotion.

Use bounded SVG strings where appropriate. Design an actual model-media handle contract before exposing GLB transformations through CodeAct.

### AF8 — Important — Optional pack registration and cloud admission require additional changes

**Proposal:** P76–83, P133–136.

`packages/server-minimal/src/feature-catalog.ts:1` is generated. Editing it directly is the wrong registration point.

Relevant sources include:

- `scripts/generate-minimal-feature-catalog.mjs:15–30,46–50`
- `scripts/node-catalog/packs.mjs:3–25,46–56,92–99`
- `packages/node-catalog/src/register-available-packs.ts:12,23–40,79–89`
- `packages/pack-core/src/import-pack.ts:26–55`
- `packages/server-feature-packs/src/index.ts:98–114`

There is also a consequential namespace mismatch. I evaluated the actual `isCloudNodeType()` implementation from `packages/protocol/src/cloud-profile.ts:77–105,134–141,202–206,333–348`.

| Proposed or existing node | Current cloud namespace result |
|---|---|
| `nodetool.model3d.ConditionMesh` | Allowed |
| `nodetool.model3d.CadFromScript` | Allowed |
| `nodetool.model3d.RenderToImage` | Allowed |
| `nodetool.image.Vectorize` | Allowed |
| `nodetool.vector.DrawVector` | Denied |
| `nodetool.vector.TraceToVector` | Denied |
| `lib.mcp.CallMcpTool` | Denied |

These results establish namespace eligibility, without establishing that the proposed nodes are installed or registered.

The implication is that a native CAD node placed in an existing admitted base namespace could inherit cloud eligibility, while the intended browser-safe vector nodes remain unavailable.

The Browser Runner independently imports selected modules at `web/src/lib/workflow/browserRunnerCore.ts:119–124,196–208,334–342`. It does not automatically import every newly registered node.

**Recommendation.** Define explicit execution capabilities for each node and engine. Check them during registration and again during execution. Add browser-specific imports, platform tags and worker assets. Keep native CAD denied on cloud until a suitable worker is configured.

---

## 3. Mesh conditioning and game physics

### AF9 — Important — The existing collider format cannot represent compound hulls

**Proposal:** P29, P85, P133, P142.

The AABB observation is accurate.

`packages/game-renderer/src/renderer3d/import.ts:259–263` enumerates the eight combinations of minimum and maximum bounds. The behavior is intentionally conservative and tested at `packages/game-renderer/tests/preparation3d.test.ts:170–179`.

The replacement is considerably larger than a new decomposition call.

| Contract | Existing representation |
|---|---|
| Prepared geometry | One flat XYZ vertex array and optional indices |
| Collider asset binding | `convexHull` or `triangleMesh` |
| Prepared artifact version | `"1"` |
| Rapier body record | One collider |
| Physics snapshot | One numeric collider handle per entity |

Evidence:

- `packages/protocol/src/game3d/components/collider-geometry.ts:4–13`
- `packages/protocol/src/game3d/components/assets.ts:26–27`
- `packages/protocol/src/game3d/components/collider.ts:23–24`
- `packages/game-runtime/src/prepared-collider3d.ts:10–41`
- `packages/game-runtime/src/spatial3d/world.ts:142–190,215–225,258–276,598–601`
- `packages/protocol/src/game3d/index.ts:247–251`

I exercised the real protocol schemas in memory. `{hulls: [...]}` failed validation. `{vertices: hulls.flat()}` passed structural validation.

The latter representation loses the decomposition because `world.ts:218` calls Rapier's single `convexHull()` constructor.

**Recommendation.** Introduce an explicit compound geometry and binding version. Preserve the existing single-hull representation and decoder for existing documents.

### AF10 — Important — Flattening the hulls demonstrably breaks concave collision

**Proposal:** P85, P133, P142.

I reproduced this using the repository's pinned Rapier `0.19.3`, loaded through the existing `prepareRapier3D()` implementation.

The synthetic geometry was an archway with two vertical posts and a lintel. A capsule swept through its center and through its solid portions.

| Geometry | Center opening | Post | Lintel |
|---|---|---|---|
| Single convex hull over every point | Blocked | Blocked | Blocked |
| Three hulls attached to one fixed body | Clear | Blocked | Blocked |

The single hull produced a center collision at approximately `1.25` units into the sweep. The compound representation permitted passage.

This directly validates the concern behind Q3. The probe used synthetic hulls, without invoking Hullyeah or Jolt.

Supporting references:

- `packages/game-runtime/package.json:27,76–83`
- `packages/game-runtime/src/spatial3d/world.ts:21–46,215–225`

Multiple colliders introduce additional runtime obligations. `world.ts:258–276` currently assigns the entire dynamic mass to one collider. Applying that behavior independently to every hull would multiply the entity's effective mass. Snapshot restoration also checks collider counts and handle ownership.

**Recommendation.** Update mass allocation, handle ownership, contact aggregation, sensors, collision groups, removal, controller interactions, scene queries, snapshots and replay validation together. Require the archway test to exercise the actual prepared artifact and runtime session.

### AF11 — Important — Native Jolt uses a separate document and collider schema

**Proposal:** P85, P95, P133, P142.

The reference to `NativeGameColliderOption1` is misleading. That generated type represents an indexed triangle mesh.

`packages/protocol/src/native-game.ts:21–22,43–61,132` defines the native contract:

- Engine `native-cpp-1`, 3D schema version 4.
- Primitive box, sphere and capsule colliders.
- An inline `mesh` collider containing XYZ tuples and triangle indices.

The generated type appears in `native/game/generated/NativeGameTypes.h:580`. Its physics implementation at `native/game/src/physics/World.cpp:196–240` requires identity scale, prohibits mesh characters and non-static mesh bodies, and constructs `JPH::MeshShapeSettings`.

The web game contract is independently versioned at `packages/protocol/src/game3d/index.ts:86,114–127`.

My schema probe confirmed that the native mesh representation validates and a proposed compound representation fails.

The native game can itself be exported to browsers through `packages/game-runtime/scripts/native-game-web-export.mjs:9–25,57–60`. Consequently, the proposed `game_web` profile is ambiguous.

**Recommendation.** Separate the Rapier and native-game targets explicitly. Introduce a native compound shape through the canonical TypeScript protocol, regenerate C++ bindings, and update native validation, physics, scripting and inspector behavior.

Additional affected locations include:

- `native/game/src/document/Document.cpp:1234–1245,1343–1349,2676–2692`
- `native/game/src/scripts/LuauBackend.cpp:3620–3685`
- `native/game/src/editor/InspectorModel.cpp:521–548`

A triangulated, static-only export is a reasonable interim compatibility option. It should be labeled accordingly.

### AF12 — Important — The proposed collider extraction occurs at the wrong asset boundary

**Proposal:** P85, P95.

`createGameColliderCandidate3D()` receives prepared model bytes and returns collider bytes and a collider binding. Its return type at `packages/game-renderer/src/renderer3d/import.ts:232–240` provides no replacement visual GLB.

The agent also prepares models and colliders separately at `packages/agents/src/capabilities/game3d.ts:278–329`.

Replacing this helper cannot simultaneously guarantee that the stored visual asset has had its `UCX_*` meshes removed.

Further constraints:

- Model normalization applies scale, orientation and origin adjustments at `import.ts:170–225`.
- Existing collider preparation rejects skinned and morph-target geometry at `import.ts:253–255`.
- Triangle extraction composes world transforms and corrects mirrored winding at `import.ts:264–284`.
- Prepared artifacts contain a digest, counts, bounds and preparation version at `import.ts:285–295`.

Hullyeah's [GLB exporter](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/crates/hullyeah-core/src/io.rs#L1120-L1165) can include LODs and collision proxies in its visual scene. The [per-part decomposition code](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/crates/hullyeah-core/src/hull.rs#L745-L769) also raises the requested total hull budget to at least the number of parts.

**Recommendation.** Prepare visual and collision products as separate artifacts derived from the same normalized source. Maintain explicit source-to-part identity and transforms. Independently validate hull counts, nondegenerate volume, finite coordinates, byte budgets and aggregate geometry limits.

Avoid deleting arbitrary mesh nodes based solely on a `UCX_` name prefix.

### AF13 — Important — D4 contains incorrect glTF assumptions and omits significant rejection cases

**Proposal:** P77, P89–98, P124.

The proposed target-profile approach is necessary. Its compatibility matrix requires revision.

#### Quantization

`packages/model3d/src/validate.ts:66–81,133–140` explicitly recognizes `KHR_mesh_quantization`.

`packages/game-renderer/src/renderer3d/preparation.ts:66–69,150–169` also recognizes it.

I supplied both validators with an actual GLB using normalized unsigned-byte positions and a four-byte stride. Both accepted it. Both rejected an unknown required extension.

Native game correctly remains restrictive. `native/game/src/assets/PreparedAssets.cpp:283–287,556–562` rejects the required quantization extension and requires float positions.

The proposed Hullyeah `--no-quantize` flag is incorrect. Its [CLI](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/crates/hullyeah-cli/src/main.rs#L107-L134) defaults quantization off and supports `--quantize` and `--no-hulls`.

#### Materials and textures

The promise of a material-preserving `RepairMesh` mode is too broad.

Hullyeah's [GLB export implementation](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/crates/hullyeah-core/src/io.rs#L1473-L1494) preserves selected unbaked material factors. Its baked path constructs new texture bindings. It does not establish lossless preservation of arbitrary source material graphs and textures.

Native game additionally rejects:

- Emissive and occlusion textures at `PreparedAssets.cpp:512`.
- Unsupported material extensions at lines 500–509.
- Normal textures combined with explicit tangents at lines 642–645.
- Missing required UV or normal attributes at lines 645–649.

Hullyeah emits explicit tangents in its [GLB attribute writer](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/crates/hullyeah-core/src/io.rs#L1317-L1344).

There is also a subtle unused-material issue. Hullyeah unconditionally appends a `collision_hull` material with `alphaMode: BLEND` at [lines 1492–1494](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/crates/hullyeah-core/src/io.rs#L1492-L1494). Native preparation marks the whole model non-opaque when any material is non-opaque, at `PreparedAssets.cpp:491–495,540–543`. The decal system subsequently rejects such receivers at `native/game/src/render/Decals3D.cpp:289–300`.

Removing hull meshes alone can therefore leave an otherwise opaque model unsuitable for decals.

#### Animation and skinning

Native game permits 256 joints per skin at `PreparedAssets.cpp:733–736`. The GPU limit is 128, with a CPU path in `native/game/src/render/Scene3DPassTypes.h:35` and `Scene3D.cpp:1420,1615`.

Further limits at `PreparedAssets.cpp:768–799` include 256 channels and samplers per animation, TRS-only targets, `LINEAR` or `STEP` interpolation, and 100,000 cumulative animation keys.

BoneDry's [GLB exporter](https://github.com/wrong-nebula/bonedry/blob/v0.2.0/crates/bonedry-export/src/glb_export.rs#L639-L737) can emit skeletal tracks and morph-weight animation. A 128-joint clip with two channels per joint and 400 keys already exceeds the cumulative key budget.

Removing morph targets also requires removing or remapping weight animation channels, samplers and associated references.

**Recommendation.** Define explicit profiles for editor GLB, Rapier visuals, native-game visuals, collision geometry and each render backend. Produce a structured compatibility report identifying every transformation and rejected feature. Preserve original assets whenever a conversion is lossy.

---

## 4. Offline 3D timeline rendering

This is the section of the proposal requiring the most substantial redesign.

### AF14 — Important — `compositeRender.ts` is only one part of the export contract

**Proposal:** P32, P102–106, P114–115, P136, P140.

The cited `compositeRender.ts:528` behavior is correct but incomplete.

`packages/video-nodes/src/nodes/timeline/compositeRender.ts:528–536` emits an `unsupported_layer` diagnostic for live or stale-bake 3D and returns no layer. Lines 786–793 mark the composite incomplete. The main export node throws on that condition at `packages/video-nodes/src/nodes/timeline.ts:1727–1729`.

This distinction matters. The supported caller does not quietly accept the missing 3D layer.

There are multiple independent routes.

| Route | Current contract |
|---|---|
| Main `RenderTimeline` node | Tries browser rendering by default, with a Node fallback on browser unavailability |
| Node compositor | Supports current baked 3D as video and reports live 3D as an incomplete export |
| Timeline CLI | Invokes the compositor directly |
| Agent timeline preview | Already pre-renders live 3D frames using a separate headless browser path |
| Native timeline export | Own Qt/QRhi execution path |

Evidence:

- `packages/video-nodes/src/nodes/timeline.ts:1292–1300,1678–1729,1944–1961`
- `packages/cli-timeline/src/commands/timeline-render.ts:354–365,419–428,547–555`
- `packages/agents/src/timeline-preview/frames.ts:632–636,1039–1055,1089–1104`
- `packages/agents/src/timeline-preview/model3d.ts:153–205`
- `native/timeline/src/export/ExportEngine.cpp:428`

The browser route runs through `packages/video-nodes/src/nodes/timeline/browserRender.ts:422–432,632–648,687` and `web/src/components/timeline/render/headless/renderPage.ts:173–199`.

**Recommendation.** Define an explicit render-capability matrix for each route. Preserve incomplete-render failures. Avoid routing a request for a particular engine through a semantically different fallback without informing the caller.

### AF15 — Pre-existing — A live 3D-only timeline can fail before browser rendering is selected

**Proposal:** P32, P105, P140.

I reproduced an export eligibility defect in the current repository.

`packages/video-nodes/src/nodes/timeline.ts:752–767` counts a visible `model3d` clip as renderable only when it has a matching bake hash.

The guard at lines 1586–1590 runs before browser selection at line 1678.

For a timeline containing one visible, uncaptioned 3D clip with no audio, I evaluated the actual guard alongside the shared scene evaluator.

| Clip state | Export eligibility | Scene evaluation |
|---|---|---|
| Live GLB | False | Live `model3d` layer |
| Stale bake | False | Live `model3d` layer |
| Current bake | True | Video layer |

The live and stale cases produce the “no renderable clips with media” error before the browser renderer gets an opportunity to render them.

The scene evaluator itself has the proper distinction at `packages/timeline/src/render/sceneModel.ts:1454–1500`.

**Recommendation.** Fix export eligibility independently of the engine integration. Determine whether the sequence has meaningful content first, then validate the selected renderer's capabilities. Require explicit regression tests for 3D-only live, stale, current and missing-media timelines.

### AF16 — Pre-existing — Transparent baked video can lose alpha in the production Node decoder

**Proposal:** P106, P133, P136.

This is the strongest experimentally verified rendering defect in the review.

The Blender bake implementation selects WebM VP9 with `yuva420p` for transparent output at `packages/blender-nodes/src/bake.ts:277–305`.

The production compositor obtains frames through:

- `packages/video-nodes/src/nodes/timeline/compositeRender.ts:351–382`
- `packages/video-nodes/src/nodes/timeline/rawFrames.ts:220–240,337–383`
- `packages/runtime/src/media/rgba.ts:46–87`

The decoder path does not explicitly select an alpha-capable VP9 input decoder.

I generated a three-frame VP9 alpha fixture entirely in memory using NodeTool's media test helper and FFmpeg 9.0.2. It contained four regions with distinct alpha values. I then passed the encoded bytes through the actual production frame stream and comparison decoder.

| Sample | Region 1 | Region 2 | Region 3 | Region 4 |
|---|---:|---:|---:|---:|
| Original alpha | 0 | 64 | 128 | 255 |
| Production frame stream | 255 | 255 | 255 | 255 |
| Explicit `libvpx-vp9` decoder | 0 | 64 | 129 | 255 |

The comparison result held across all three frames.

The existing alpha test explicitly selects the decoder at `packages/video-nodes/tests/timeline-alpha-encode.test.ts:74–83`. The model3d export test uses a different fixture format at `packages/video-nodes/tests/timeline-model3d-export.test.ts:64,92,127–163`.

These tests do not establish the transparent bake's complete production round trip.

**Recommendation.** Fix or explicitly gate alpha-capable decoding before adding another transparent bake producer. Test against the actual compositing path over both light and dark backgrounds, including partially transparent edges.

The reproduction establishes a failure on the inspected FFmpeg installation. Other deployed decoder builds require separate qualification.

### AF17 — Important — The bake operation has no engine-selection or render-recipe contract

**Proposal:** P80, P105–106, P114, P136.

The existing bake pipeline is Blender-specific across multiple layers.

| Location | Constraint |
|---|---|
| `packages/protocol/src/api-schemas/timeline-tool-contracts.ts:627–633` | The bake operation accepts only a target |
| `packages/protocol/src/api-schemas/timeline.ts:2414–2448` | The stored bake contains asset ID, dependency hash and optional asset revision |
| `packages/timeline/src/model3dBake.ts:43–66,86–124` | Render settings and camera parameters model Blender's job |
| `packages/agents/src/capabilities/timeline-bake.ts:40–58,78–150` | Imports Blender, selects its settings, records Blender generation provenance |
| `web/src/hooks/timeline/useModel3DBake.ts:123–149,167–190,203–225` | Has a separate Blender workflow invocation |
| `packages/blender-nodes/src/nodes/bake-timeline-clip.ts:138–163` | Implements the workflow-node bake route |

I confirmed that supplying additional engine and sample fields to the existing style/bake representation does not preserve them through the current schema. Adding fields inside `bake` also does not affect the current dependency hash.

This follows from `packages/timeline/src/model3dBake.ts:265–274`, which deliberately excludes `bake` and `reference`.

`packages/agents/src/capabilities/timeline-operations.ts:326–340` additionally deduplicates compare-and-swap retries using only clip ID and dependency hash.

**Recommendation.** Introduce a versioned render recipe shared by the UI, agent operation and workflow node. It should capture the selected engine, engine build, relevant settings, sampling policy, color treatment and deterministic seed where applicable.

Include the normalized recipe and source revision in cache and retry identity. Retain compatibility with existing Blender bake hashes.

Preserve the existing asset/version behavior in `packages/timeline/src/ops/apply.ts:2034–2075`. A bake remains a derived asset attached to the clip. The original GLB remains editable.

### AF18 — Important — The proposal omits critical time, revision and compositing semantics

**Proposal:** P105–106, P111, P140.

NodeTool has separate time domains for live models and baked videos.

`packages/timeline/src/render/model3dBakeSamples.ts:66–102` evaluates clip trims, speed, time remapping, animation speed, loop behavior, named animation duration and animated cameras.

`packages/video-nodes/src/nodes/timeline/compositeRender.ts:379–382` plays a baked video from clip-local time.

I reproduced the distinction with a five-second source trim and 2× playback. At 200 milliseconds into the clip:

- Live model time was 5.4 seconds.
- Current baked video time was 0.2 seconds.

Applying source remapping again to baked frames would produce incorrect animation.

The `layerShutterTime` function cited in P106 is a NodeTool timeline helper, defined in `packages/timeline/src/render/motionBlur.ts:187`. It does not establish Jolteon's support for NodeTool's entire temporal sampling model.

There is also a revision inconsistency.

`packages/timeline/src/model3dBake.ts:213–247` can invalidate a bake when the original GLB is edited under the same asset ID. The Node compositor supplies only the ordinary hash at `compositeRender.ts:418,711`. The export eligibility guard does the same.

My probe confirmed that a matching hash remains current without a supplied revision and becomes stale when the changed revision is supplied.

**Recommendation.** Centralize bake eligibility and source revision resolution across agent, browser and Node exports. Use NodeTool's existing frame and camera sampling functions. Apply transforms, masks, mattes, opacity, effects and transitions once at the timeline layer.

Any future live-render provider must also honor `packages/timeline/src/render/frameCompositor.ts:158–170`, including straight-alpha RGBA8, dimensions and pixel-version invalidation.

### AF19 — Important — Jolteon is suitable for a constrained pilot, with considerably more adapter work than estimated

**Proposal:** P102–114, P136, P140.

I reviewed Jolteon at commit [`211fdc43`](https://github.com/wrong-nebula/jolteon/tree/211fdc43be42782a6597f5432a77b14f6e5b5b29).

Several observations in the proposal are accurate. Its current glTF loader lacks general animation/skinning playback, the CLI worker creates a fresh scene session per job, and its EXR output does not furnish NodeTool's required RGB normal pass.

The following details change the implementation strategy.

#### Existing session support

The [CLI worker](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-cli/src/eval_worker.rs#L37-L116) is already a persistent process. It accepts NUL-delimited script and PNG paths and reuses the renderer. It creates a new `Session` for each job.

The [WASM interface](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-wasm/src/lib.rs#L78-L120) already exposes persistent session creation, loading and evaluation. Its [export API](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-wasm/src/lib.rs#L156-L169) supports PNG and EXR, while the CPU renderer internally has RGBA8 output.

Profile that existing API before committing to a custom Rust executable.

The [session implementation](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-dsl/src/lib.rs#L88-L105) includes temporal history, snapshots and caches. Its [evaluation method](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-dsl/src/lib.rs#L340-L370) pushes history on evaluation. Long sequences require bounded retained state and defined reset behavior.

The `0 ms` rebuild claim should be replaced by measured cache-hit and resource-use results.

#### GLB compatibility

There is a serious cross-engine incompatibility omitted from D4.

Jolteon's loader retrieves accessor component types at [lines 800–814](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-cpu/src/loaders.rs#L800-L814), but reads position and related vertex attributes as floating-point data at [lines 869–931](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-cpu/src/loaders.rs#L869-L931).

Hullyeah's [quantized exporter](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/crates/hullyeah-core/src/io.rs#L1178-L1288) emits integer and normalized attributes.

A Jolteon render profile must expand these accessors before ingestion. Meshopt decompression alone is insufficient.

The loader also traverses [every parentless node](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-cpu/src/loaders.rs#L1313-L1317). Three.js uses the selected glTF scene at `packages/video-nodes/src/nodes/model3d/render3d-core.ts:572–602`. An asset with inactive scene roots can therefore produce different pictures.

#### Camera and output semantics

Jolteon's [camera DSL](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-dsl/src/lib.rs#L1014-L1049) clamps vertical FOV to 5–140 degrees and output dimensions to 32–4096. Its glTF loader already applies the Y-up to Z-up conversion and reads the first embedded camera's orientation.

A wrapper must avoid applying that model conversion twice and must explicitly resolve named cameras, orbit framing, target offsets, free-camera roll and clipping planes.

The proposed straight-alpha guarantee also needs qualification. Jolteon's [path tracer](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-cpu/src/path_cycles.rs#L669-L689) records object identity from the first sample while averaging alpha across samples. Its [post-processing code](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-cpu/src/postfx.rs#L853-L878) can force alpha to zero from that identity. Mixed-coverage pixels require image-based testing.

Finally, strict evaluation can fail and roll back without producing a rendered image. Returning a fixed-size oracle alongside a successful PNG cannot be assumed.

**Recommendation.** Begin with opaque, static, beauty-pass stills. Add explicit camera playback and transparent bakes after measured qualification. Defer articulated animation and live compositor integration.

### AF20 — Important — QRhi is an existing native exporter with a different interface and rendering contract

**Proposal:** P115, P136, P140.

NodeTool already has an offscreen native timeline implementation.

- `native/timeline/src/export/OffscreenFrames.cpp:32–73,100–132`
- `native/timeline/src/export/FrameServerCli.cpp:55–75,119–156`
- `native/timeline-player/src/render3d/Model3dRenderer.h:50–64`

The frame server accepts source or sequence requests and writes complete captured `.rgba` files with dimensions and stride.

The underlying 3D layer source has a different interface. `native/timeline-player/src/render3d/Model3dSource.cpp:112–125` returns a GPU texture with premultiplied RGBA8, sRGB transfer metadata and backend-dependent vertical orientation.

The Node compositor expects straight-alpha CPU pixels. The existing native frame server does not expose a drop-in per-layer API for that consumer.

The proposal also overstates rendering parity.

- `native/timeline-player/src/render3d/GltfLoader.cpp:868–927` supports meshopt.
- `CameraMath.cpp:148–177,330` implements camera behavior including roll.
- `GltfLoader.cpp:1550–1552` permits more imported joints than `Model3dRenderer.cpp:19,718,1075` can upload through its 128-joint rendering path.
- `GltfLoader.cpp:1618–1646` skips weight animation.
- `native/timeline-player/src/preview/SceneEval.cpp:1259–1268` emits live model layers.
- `Model3dLayerStyle.cpp:104–119` selects a rendering pass from the stored reference metadata, whereas the TypeScript bake/reference contracts treat references separately.

The existing `packages/blender-nodes/tests/camera-lens.test.ts:12–14,65–95` checks a Blender camera helper and source conventions. It does not render comparison images.

`native/timeline/src/render3d/tst_render3d_gpu.cpp:727–829` supplies useful native rendering tests but does not establish cross-backend pixel parity.

**Recommendation.** Keep QRhi as a native rendering implementation. Evaluate its existing frame server as a separate desktop export option. Require a dedicated integration design before connecting it to Node's per-layer compositor.

Use geometric camera parity and explicitly measured visual tolerances. The current evidence does not justify a pixel-parity claim across Three.js, QRhi, Blender and Jolteon.

---

## 5. Vector authoring, CAD and upstream verification

### AF21 — Important — Sketch vector support requires an authoring and sanitization contract

**Proposal:** P31, P77, P81, P134.

The proposal correctly identifies the absence of first-class headless vector authoring. Its description of the existing sanitization boundary is inaccurate.

The relevant implementation is primarily:

- `web/src/components/sketch/vectorLayer.ts:9–13,83–181`
- `web/src/utils/sanitizeSvg.ts:19–24`
- `packages/protocol/src/api-schemas/sketch.ts:670–677,717–733`

The browser parses and sanitizes SVG, constrains dimensions and source length, filters external or active content, and stores encoded SVG inside the sketch layer representation.

`packages/image-editor/src/render/document.ts:140–167` hydrates rendered image data through the host. It does not provide equivalent SVG source sanitization by itself.

The existing headless editing implementation at `packages/agents/src/capabilities/sketches.ts:682–699,737–810,941–957,1043–1104` also permits image data replacement. This offers partial functionality for an existing vector layer, without a dedicated SVG authoring contract.

`packages/image-nodes/src/nodes/image.ts:3318–3370` defines `Vectorize` as a provider-backed operation returning an `svg_element` with `content`. Its current server classification appears at lines 3792–3816.

Clipen's [PNG trace implementation](https://github.com/wrong-nebula/clipen/blob/v0.6.0/crates/clipen-export/src/trace.rs#L120-L131) confirms the 8-bit, non-interlaced limitation.

**Recommendation.**

Implement a shared, testable SVG normalization and sanitization policy before persistence. Preserve the vector layer's source representation, dimensions and editing semantics. Apply complexity limits to decoded images and expanded vector geometry.

Start with separate local `TraceToVector` and `DrawVector` operations. Reuse the established `svg_element` result. Add a `Vectorize` provider option afterward, with explicit provider selection and no automatic paid fallback.

Replace the proposed identical-render gate with structural round-trip tests and measured rasterization tolerances across Skia and browser renderers.

### AF22 — Important — The CAD integration needs to preserve source, units and assembly semantics

**Proposal:** P30, P42–43, P78, P123, P135.

`@nodetool-ai/model3d` is an appropriate visualization and scene-editing destination. It is not a parametric solid-model document.

`packages/model3d/src/operations.ts:343–356,523–540` and `packages/model3d/src/merge.ts:161–166,252–269,292–304` operate on glTF scene content. A GLB merged into a scene does not preserve an editable Sculta construction history.

The upstream contracts introduce several additional requirements.

- Sculta's [CLI](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-cli/src/main.rs#L62-L72) defaults to exporting the last-modified part. Exporting an assembly requires an explicit scene choice.
- Its [scene export logic](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-cli/src/main.rs#L622-L639) warns about consumed helper geometry.
- Its [format-specific unit handling](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-core/src/export.rs#L2845-L2864) converts GLB to meters, declares units in STEP and 3MF, and writes STL coordinates without unit metadata.
- Its [STEP exporter](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-core/src/export.rs#L2755-L2763) can fall back to planar-face representations.
- Clipen's [profile exporter](https://github.com/wrong-nebula/clipen/blob/v0.6.0/crates/clipen-export/src/forma.rs#L28-L46) emits Forma-Pipe extrusion scripts from closed paths, converts coordinates and treats a pixel as one millimeter. The proposed Clipen-to-Sculta integration needs a verified dialect and geometry handoff.

R3's statement that Sculta drops all textures is also incorrect. Its [format compatibility table](https://github.com/wrong-nebula/sculta/blob/v0.4.7/docs/reference/language-and-formats.md#L186-L198) documents preservation of selected PBR factors, base-color and emissive PNG/JPEG images, and UVs. Other maps and rigging data are lost.

**Recommendation.** Persist the CAD script, parameters, units, engine version and selected parts alongside generated artifacts. Return the GLB as a visualization derivative and STEP, STL or 3MF as separate file outputs. Report any loss of analytic geometry.

### AF23 — Important — Several current-state gaps are overstated

**Proposal:** P28–31.

The repository already has useful functionality that should shape the integration.

| Proposal claim | Verified correction |
|---|---|
| LODs require Blender | `packages/video-nodes/src/nodes/model3d/ops.ts:12–16,50–65` already provides meshoptimizer-backed decimation. Blender offers a broader preparation pipeline. |
| NodeTool has no STL authoring | `web/src/components/model_editor/exportModel.ts:10,23,103–104` already exports binary STL geometry. Parametric and headless CAD authoring remain gaps. |
| Figures are VRM mannequins | `packages/model3d/src/figure.ts:1–17,43` implements a joint-based figure using VRM naming conventions. Its representation differs from a general imported skinned VRM character. |
| `RenderToImage` uses Chromium | `packages/video-nodes/src/nodes/model3d/render.ts:153–192` first attempts a browser provider, then selects the environment-specific renderer. |
| The reference renderer is a Blender alternative | `packages/agents/src/capabilities/timeline-reference.ts:72–105,115–126` produces a dedicated Three.js reference video. It has different semantics from a bake. |

The cited 400 MB Chrome and approximately 1.1 GB Blender figures correspond to installer estimates in `packages/runtime-install/src/packages/AppBinaryRuntimePackage.ts:28–41`. They should remain estimates.

A further integration issue is `packages/video-nodes/src/nodes/model3d/base.ts:19–28`. Its transformation hook receives only bytes and passes the original model through when the transformation produces no result. That interface is insufficient for a worker-backed operation needing cancellation, diagnostics and an explicit failure state.

**Recommendation.** Introduce `ConditionMesh` independently first. Add an explicit conditioning mode to `RepairMesh` only after defining material preservation, failure and cancellation behavior.

### AF24 — Important — The upstream evaluation matrix mixes verified facts with unsupported claims

**Proposal:** P37–47, P69, P122–123, P141.

I checked the tagged manifests, available repository trees, release metadata and publishing jobs.

| Engine | Assessment |
|---|---|
| Hullyeah v0.4.0 | [MIT OR Apache-2.0](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/package.json#L1-L5). The tagged WASM alone is 924,560 bytes. A [tagged npm publishing job succeeded](https://github.com/wrong-nebula/hullyeah/actions/runs/47357425525/job/145125571495). The claimed 876 KB unpacked npm footprint remains unverified. |
| Clipen v0.6.0 | [MIT OR Apache-2.0](https://github.com/wrong-nebula/clipen/blob/v0.6.0/package.json#L1-L25). An npm manifest exists under `@wrong-nebula/clipen`. The [tagged npm publishing job failed](https://github.com/wrong-nebula/clipen/actions/runs/47669797559/job/146146015204). The repository contains WASM, while the inspected release assets contain native archives. |
| Sculta v0.4.7 | [GPL-3.0-or-later](https://github.com/wrong-nebula/sculta/blob/v0.4.7/package.json#L1-L5). A [tagged npm publishing job succeeded](https://github.com/wrong-nebula/sculta/actions/runs/49248541434/job/151512495236). The tagged WASM is 1,897,134 bytes. Native server artifacts also exist. |
| BoneDry v0.2.0 | [MIT OR Apache-2.0](https://github.com/wrong-nebula/bonedry/blob/v0.2.0/npm/package.json#L1-L23). An npm manifest exists for `bonedry-3d`. Its [tagged npm publishing job was skipped](https://github.com/wrong-nebula/bonedry/actions/runs/48670318112/job/149594321660). The release includes a separate WASM file. |
| Jolteon v0.1.0 | [MIT](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/Cargo.toml#L20-L23). No published GitHub release found. Its WASM crate exists, but the inspected repository tree contained no prebuilt `.wasm` artifact. |
| Rootcause v0.1.0 | [MIT](https://github.com/wrong-nebula/rootcause/blob/3c993c50bb1ac86576d937660b1fc7a65131b9a1/Cargo.toml#L17-L21), correcting the dual-license claim. No GitHub release found. The repository does contain a prebuilt WASM artifact. |
| Goal Planner | [MIT OR Apache-2.0](https://github.com/wrong-nebula/planner/blob/66352363ba101004d0d538bbc868c8fd72385903/pyproject.toml#L5-L11). Python describes the implementation language. The source manifest identifies version 0.2.2, while the latest inspected GitHub release was v0.2.1. |

Other corrections:

- Hullyeah's [CC0 benchmark](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/bench/cc0_hybrid_results.json#L1-L18) supports the cited 87.96% and 70.5% results for the measured datasets. These cover 108 and 44 meshes respectively. They do not predict NodeTool's success rate.
- Its [procedural UV benchmark](https://github.com/wrong-nebula/hullyeah/blob/v0.4.0/bench/forma_1000_uv_policy_results.json#L1-L14) reports 67% mean coverage. The narrower UV figures in R3 should identify their exact benchmark subset.
- BoneDry's [published comparison](https://github.com/wrong-nebula/bonedry/blob/v0.2.0/bench/results/perf_summary.json#L1-L41) includes a 20.8 ms native median and 58.78 ms WASM median on macOS ARM64, approximately 2.83×. A universal 3–5× performance assumption is unjustified.
- Jolteon's Vulkan shader build [reads shared shader source](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-gpu/vulkan/compile.py#L28-L43), which contains [programmable surface evaluation](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-gpu/src/shaders.metal#L1043-L1046). Mix/Add approximation also occurs in the [Blender export translation](https://github.com/wrong-nebula/jolteon/blob/211fdc43be42782a6597f5432a77b14f6e5b5b29/crates/jolteon-cpu/src/blender_export.py#L114-L146). The categorical Vulkan limitation in R3 is insufficiently supported.

Use measured performance and compatibility fixtures for the selected NodeTool deployment. Pin the exact engine build and backend used for those results.

---

## 6. Direct recommendations on Q1–Q4

### Q1 — Restrict Jolteon to explicit still rendering and baking initially

**Recommendation: choose the bake-first option.**

Keep live 3D on the existing Three.js browser renderer and the native application on QRhi. The Node compositor should continue to require a current bake when it cannot supply a live layer.

The proposed headless QRhi path would require a separate integration before it becomes available to the Node compositor.

For Jolteon:

1. Qualify static, opaque, beauty-pass stills from a pinned build.
2. Benchmark the existing persistent WASM session using PNG output.
3. Add camera animation and explicit offline baking.
4. Qualify transparent rendering and production video decoding.
5. Introduce raw-frame transport only if profiling demonstrates a substantial benefit.
6. Consider live compositor integration after the render contract, cancellation, timeline sampling and resource budgets are established.

A custom Rust session worker may eventually be worthwhile. The proposed 150-line estimate excludes process supervision, framing, binary transport, backpressure, cancellation, session reset, retained history, error recovery and asset validation.

`runHostBinary` also captures stdout as text at `packages/runtime/src/host-binaries.ts:388–398`. It cannot directly serve the proposed persistent raw RGBA stream.

### Q2 — Keep Hullyeah on demand during the pilot

**Recommendation: use an on-demand `NpmRuntimePackage` initially.**

For Docker or cloud deployments that explicitly enable mesh conditioning, provision the pinned package during image construction.

Promote it to a bundled dependency only after verifying:

- Actual npm artifact size and integrity.
- Supported Node and browser entry points.
- Complete worker and WASM staging.
- License notice retention.
- Cold-start, memory and throughput measurements.
- Successful operation without checkout dependencies.

If first-run offline conditioning becomes an explicit product requirement, bundle it for desktop and selected server profiles with the corresponding required-package checks.

Do not rely on `bundledHosts` to implement the distribution policy.

### Q3 — Yes, introduce a versioned compound-hull format

**Recommendation: preserve hull boundaries explicitly and implement separate Rapier and Jolt adapters.**

A suitable prepared artifact could take this form:

```json
{
  "preparationVersion": "2",
  "shape": "compoundConvex",
  "hulls": [
    {
      "partId": "left-post",
      "vertices": [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]
    }
  ]
}
```

The example illustrates the representation. The final schema should define its coordinate space, numeric limits, hull budgets and validation requirements.

I prefer named hull records over a bare `number[][]` because they support part identity, diagnostics and future representation of explicitly authored rigid components.

For version 2:

- Store hull vertices in one documented normalized coordinate space.
- Validate each hull independently and enforce aggregate budgets.
- Compute binding metadata from the actual serialized artifact.
- Retain the version 1 decoder and behavior.
- Attach multiple Rapier hulls to the appropriate body.
- Implement a corresponding native compound representation through the native protocol and Jolt.
- Version snapshot and replay behavior where required.

Never implicitly flatten a compound into one convex hull.

### Q4 — Use an isolated Sculta runtime or service, without requiring a GPL NodeTool pack

**Recommendation: provide three deployment-specific paths.**

| Deployment | Preferred integration |
|---|---|
| Desktop and trusted CLI | Explicitly installed or user-supplied executable with controlled inputs and fixed output declarations |
| Self-hosted Docker | Operator-provisioned binary or separate service |
| Hosted cloud | Resource-isolated worker or authenticated private service with no request-time installation |

Sculta already has a potentially useful upstream server. Its [server interface](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-server/src/main.rs#L8-L27) accepts evaluation requests and uploaded assets. Its [evaluation implementation](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-server/src/main.rs#L231-L258) disables filesystem imports and sets a statement limit. It also has a [bounded connection queue](https://github.com/wrong-nebula/sculta/blob/v0.4.7/crates/sculta-server/src/main.rs#L666-L686).

Evaluate that service before designing a new server wrapper. Its application-level limits still require deployment-level resource controls.

A separate GPL-licensed NodeTool pack is unnecessary for ordinary independent executable or service integration. Revisit that decision if NodeTool distributes or links Sculta's implementation inside a combined package.

The final distribution arrangement still requires license review.

---

## 7. Revised rollout order

The original A2 combines three independently significant projects. Mesh conditioning, Rapier compound physics and native Jolt integration should be separate deliveries.

| Phase | Revised scope | Required evidence | Feasibility |
|---|---|---|---|
| **A1** | Upstream qualification, optional MCP trials, artifact and license inventory | Pinned artifacts, actual MCP round trip, supported host matrix, resource measurements | High |
| **A2** | Hullyeah WASM `ConditionMesh` for static assets | Packaged worker runs, cancellation works, output validates, material changes are reported | High |
| **A3** | Clipen local tracing, drawing and headless vector editing | SVG round trip, safety checks, browser and Node visual comparisons, input normalization | High |
| **A4** | Versioned compound-collider artifacts and Rapier integration | Archway traversal, solid collision, mass, snapshots, replay, transforms and asset digests | Medium |
| **A5** | Native Jolt compound support and native-game browser export | Generated protocol, C++ validation, physics tests, native and WASM export qualification | Medium |
| **A6** | Sculta trusted desktop CLI and optional isolated service | License and provenance review, unit/assembly tests, STEP and 3MF verification, bounded execution | Medium |
| **A7** | BoneDry rigid and skeletal animation pilot | Skinning limits, animation budgets, GPU/CPU fallback, morph compatibility, visual tests | Medium |
| **A8** | Jolteon stills followed by explicit beauty bakes | Camera fixtures, alpha round trip, source revision invalidation, temporal correctness, resource tests | Medium for stills, lower for general timeline export |
| **A9** | Rootcause and possible live path-tracing integration | Stable artifacts, qualified consumers, demonstrated demand and performance | Defer |

AF15 and AF16 should be addressed independently before qualifying any new timeline engine. They affect the existing export infrastructure.

I would retain MCP as an optional evaluation route throughout. Its success should not be a prerequisite for integrating the independently available local engines.

The proposed one-to-two-week estimate is plausible for an isolated Hullyeah or Clipen prototype. It is not supported for the proposed A2 scope across both physics engines and deployment environments.

---

## 8. File-path and dependency audit

### Local references

All 39 distinct repository-root-qualified paths in the proposal exist. The three related design links at P4 also resolve.

The two exact source landmarks cited in the proposal are correct:

- `packages/game-renderer/src/renderer3d/import.ts:259–263` contains the eight-corner convex candidate.
- `packages/video-nodes/src/nodes/timeline/compositeRender.ts:528–536` contains the unsupported live-3D diagnostic.

Several abbreviated references should be expanded to avoid ambiguity.

| Proposal shorthand | Resolved file |
|---|---|
| `model3d/validate.ts` | `packages/model3d/src/validate.ts` |
| `figure.ts` | `packages/model3d/src/figure.ts` |
| `boolean-ops.ts` | `packages/video-nodes/src/nodes/model3d/boolean-ops.ts` |
| `render3d-core.ts` | `packages/video-nodes/src/nodes/model3d/render3d-core.ts` |
| `render3d-headless.ts` | `packages/video-nodes/src/nodes/model3d/render3d-headless.ts` |
| `browserRender.ts` | `packages/video-nodes/src/nodes/timeline/browserRender.ts` |
| `compositeRender.ts` | `packages/video-nodes/src/nodes/timeline/compositeRender.ts` |
| `timeline-bake.ts` | `packages/agents/src/capabilities/timeline-bake.ts` |
| `timeline-reference.ts` | `packages/agents/src/capabilities/timeline-reference.ts` |
| `feature-catalog.ts` | `packages/server-minimal/src/feature-catalog.ts` |
| `camera-lens.test.ts` | `packages/blender-nodes/tests/camera-lens.test.ts` |
| `PreparedAssets` | `native/game/src/assets/PreparedAssets.cpp` |

The four upstream Jolteon Rust files explicitly cited at P102 also exist at the inspected commit.

### Actual package ownership

No wrong.systems engine dependency appeared in the enumerated package manifests or lockfiles.

The existing dependency directions support optional adapters, with the following constraints.

| Package | Verified dependencies and ownership |
|---|---|
| `model3d` | No runtime dependencies. Keep scene operations independent of engine installation. `packages/model3d/package.json:18–30` |
| `video-nodes` | Owns glTF Transform, manifold-3d, meshoptimizer, Three.js, Playwright, runtime and timeline dependencies. `packages/video-nodes/package.json:17–37` |
| `blender-nodes` | Runtime dependencies include config, SDK, node utilities, protocol and runtime. `model3d` and `timeline` are development dependencies. `packages/blender-nodes/package.json:17–31` |
| `agents` | Directly depends on model3d, timeline, image-editor, game-runtime, node-catalog and sandbox-runtime. Uses optional pack loading for Blender/video implementations. `packages/agents/package.json:22–47` |
| `image-nodes` | Owns Sharp as a server-side dependency. `packages/image-nodes/package.json:17–26` |
| `game-renderer` | Depends on game-runtime, protocol, runtime and Three.js. `packages/game-renderer/package.json:20–31` |
| `game-runtime` | Rapier is an optional peer and development dependency. `packages/game-runtime/package.json:26–31,76–83` |

The existing `importPack` strategy is appropriate for optional engine adapters. Preserve the dependency separation required by `packages/AGENTS.md:143–185`.

Avoid introducing direct engine dependencies into the shared protocol, model document, timeline evaluation or lean server packages.

---

## 9. Verification summary

### Spec coverage

| Proposed decision | Review result |
|---|---|
| D1 — Licensing | Correct general intent. Distribution notices, upstream license corrections and GPL obligations remain unresolved. |
| D2 — Execution substrates | Feasible after separating host installation, artifact staging and cloud isolation. |
| D3 — Integration surfaces | MCP and workflow extensions are feasible. Sandbox handles and compound colliders require new contracts. |
| D4 — Target profiles | Necessary, with substantial corrections to the compatibility matrix. |
| D5 — Offline rendering | Suitable for a restricted bake-first pilot. Live compositor integration remains premature. |

### Verified

I performed read-only Git inspection, filesystem and manifest enumeration, source tracing, upstream tagged-source review, and in-memory probes against the existing TypeScript implementation and installed dependencies.

The behavioral probes established that:

- Quantized GLB input is accepted by the inspected editor and web-game validators.
- Existing web and native collider schemas reject compound representations.
- A flattened convex hull blocks a traversable archway in Rapier.
- Proposed node namespaces inherit different cloud eligibility.
- Existing bake schema and hashing omit the proposed engine identity.
- A live or stale-bake 3D-only timeline can fail export eligibility.
- The production Node frame decoder lost VP9 alpha on the inspected FFmpeg installation.

### Not verified

I could not independently retrieve the current wrong.systems stack reference documents, inspect live npm registry tarballs, or establish a live MCP session with `https://wrong.systems/mcp`. GitHub publication jobs and repository manifests provide useful evidence, but they do not prove current registry availability or exact published package size.

I did not build the native applications, execute Jolt or QRhi GPU tests, install upstream engines, produce Docker or Electron bundles, or perform cross-renderer image comparisons. Those operations would require writes or installation activity outside the requested read-only review.

The upstream performance figures are published measurements from their respective projects, without independent reproduction here.

## Final verdict

**Approve the integration direction conditionally. Return the architecture document for revision before committing to the proposed rollout.**

The highest-value initial deliverable is local, static mesh conditioning followed by local vector tracing and editable SVG output. Both fit NodeTool's existing workflow and asset model with manageable extensions.

Compound game collision is a separate protocol and physics project. Sculta needs an explicit distribution and execution model. Jolteon should begin as an optional still renderer and then become an explicit bake provider after the existing timeline defects are addressed.

The central architectural principle should be that **NodeTool owns the document, asset, execution and rendering contracts. Each external engine must prove compatibility with those contracts before its output becomes a standard NodeTool artifact.**