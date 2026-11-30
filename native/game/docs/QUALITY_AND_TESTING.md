# Native Game Quality, Testing, and Verification

This document defines the verification pyramid, automated coverage meta-guards,
performance measurement workflow, and parallel-agent build protocol for
`native/game/`.

Related docs:

- [Native Game Engine Architecture](ARCHITECTURE.md)
- [Component System Specification](COMPONENT_SYSTEM.md)
- [Rendering and Animation Design](RENDERING_DESIGN.md)
- [Native Game Contributor Rules](../AGENTS.md)

## 1. The Verification Pyramid

All tests must be deterministic by design: fixed seeds, fixed 60 Hz simulation
steps, offline audio mixing, deterministic script op-count budgets (target
`#8092`, replacing current wall-clock rollback deadlines), and **no wall-clock
sleeps as synchronization**.

```mermaid
flowchart TB
    L6["6. Parity Fixtures\nBLACKSITE, Relay Yard, Kindle, Sunrush Kart, Signal Forge"]
    L5["5. End-to-End Integration\nWorker MsgPack RPC, Editor IPC/QML, Browser WASM, Standalone Export"]
    L4["4. All-in-One Feature Scene (TestProject, Target)\nEvery component + 100% of script commands & hooks exercised"]
    L3["3. Multi-Backend Golden Images (Target, #8081)\nReference captures across Metal / Vulkan / OpenGL / D3D / WebGL2 + probes"]
    L2["2. Headless GPU & Validation Gate (Target, #8080)\nEvery render pass on headless device; any graphics validation error fails"]
    L1["1. Unit, Sanitizer, Allocation/Perf, & Fuzz (Target) Suites\nCore, Document, Physics (Jolt/2D), Scripts, Audio, Particles, Hierarchy, Benchmarks"]

    L6 --> L5 --> L4 --> L3 --> L2 --> L1
```

## 2. Coverage Meta-Guards ("Tests That Keep Tests Complete")

Regression tests catch broken behavior, while compile-time typelists and
coverage meta-guards prevent silent drift when new components, commands, RPC
methods, or docs are added.

| Guard | Status | What It Enforces | Command |
|---|---|---|---|
| **Boundary-only JSON** | Active (shrinking allowlist) | Zero `<nlohmann/json.hpp>`, `nlohmann::json`, or codec headers in any non-allowlisted `src/` or `generated/` file. Open debt: remove `Session.{h,cpp}`, `World.cpp`, `World2D.cpp`, and `Particles3D.cpp` once rollback snapshots are binary/typed. | `node native/game/scripts/check-no-internal-json.mjs` (CTest `native-game-no-internal-json`) |
| **C++ codegen drift** | Active | Checked-in `NativeGameTypes.{h,cpp}`, `NativeGameJsonCodec.h`, `NativeGameReflection.h`, (target `NativeGameComponents.h`), and `skipped-refinements.json` match Zod schemas. | `npm --workspace @nodetool-ai/protocol run check:native-game-cpp` |
| **JSON schema drift** | Active | Checked-in `generated/*.schema.json` and `script-contract*.d.ts` match Zod schemas. | `npm --workspace @nodetool-ai/protocol run check:native-game-schema` |
| **Agent docs reachability** | Active | Every `AGENTS.md` has a sibling `CLAUDE.md`, valid relative links, and valid system-skill symlinks. | `npm run check:agents-docs` |
| **Dependency notices** | Active | Pinned QuickJS, Jolt, nlohmann/json, and (target) EnTT licenses are staged in the build output. | CTest `native-game-dependency-notices`, `native-game-json-notice` |
| **Compile-time & runtime feature, component, & script API guard** | Target (`#8082` / `#8095`) | Generated `AuthoredComponentList` typelists fail compilation if any component lacks a handler. Unified `TestProject` CTest (3D + 2D) verifies every component's `StructMeta`/`VariantMeta` (every option struct), manifest factory, `Document` round-trip, reverse teardown, and every `NativeGameScriptCommand` / `NativeGame2dScriptCommand` variant. | Planned CTest `native-game-feature-coverage` |
| **RPC coverage guard** | Target (`#8082` / `#8095`) | Verifies every operation accepted by `Dispatcher` and `EditorController::dispatch` has a handler and a test case. | Planned CTest `native-game-rpc-coverage` |
| **Skill & docs command verifier** | Target (`#8095`) | Scans `packages/system-skills/native-game*/SKILL.md` and verifies every referenced CLI subcommand, flag, schema field, and repo path exists. | Planned `scripts/check-native-game-skills.mjs` |
| **Headless GPU validation gate** | Target (`#8080`) | Runs every render pass under Vulkan validation layers / Metal validation, failing the test on any validation error or warning. | Planned CI GPU job |
| **Multi-backend golden images** | Target (`#8081`) | Compares rendered probe frames against committed golden references across backends (Metal, Vulkan, OpenGL, D3D, browser WebGL2) with bounded perceptual/pixel tolerances. | Planned CTest `native-game-golden-images` |
| **Static analysis (`clang-tidy`, `clazy`)** | Active (requires `CMAKE_EXPORT_COMPILE_COMMANDS=ON`) | Runs `clang-tidy` and `clazy-standalone` across native C++ targets using the build's `compile_commands.json`. | `npm run lint:native -- --build native/game/build` |
| **Sanitizers & `.clang-format` CTest** | ASan/UBSan Active, TSan preset & `.clang-format` CTest Target (`#8095`) | `-DGAME_SANITIZERS=ON` runs ASan and UBSan. [native/AGENTS.md](../../AGENTS.md) rule 15 requires TSan on concurrency changes (currently enabled via manual `-fsanitize=thread` flags until a dedicated CMake preset lands alongside `native-game-clang-format`). | `cmake -DGAME_SANITIZERS=ON ...` and planned CTest `native-game-clang-format` |

## 3. Performance Budgets and Measurement

Never record temporary point-in-time timings in docs. Measure against live
binaries using the repository benchmark commands:

- **Simulation & transaction benchmarks (`course`, `hierarchy`, `queries`,
  `churn`):**
  ```bash
  node native/game/scripts/benchmark-suite.mjs native/game/build --enforce
  ```
  Budgets live in [scenario-budgets.json](../benchmarks/scenario-budgets.json).
  Every scenario verifies deterministic replay (`replayVerified === true`).
- **Per-tick heap allocation regression check:**
  ```bash
  ./native/game/build/game-session-checkpoint-perf-tests
  ```
  Verifies both legacy `step(Json)` and typed `stepTyped(TickInput)` stay
  within fixed per-tick byte budgets independent of inactive scene size (with
  active-entity scaling checks planned).
- **Target reference budgets (scaling goals):**
  - 1,000 dynamic Jolt bodies: **< 1.5 ms** physics step
  - 1,000 scripted entities: **< 2.0 ms** script phase (after direct `JSValue` bridge)
  - 1,000 animated 24-joint characters: **< 0.5 ms** pose evaluation (after `AnimationSystem` + GPU skinning)
  - 10,000-entity play-mode mutable-state clone: **< 10 ms** (with per-tick rollback staying well below frame budget via immutable authored data sharing or edit journals)
  - Procedural sky first bake: **< 1.0 ms**, incremental sun update: **< 0.2 ms**

## 4. Parallel-Agent Build and Worktree Protocol

When multiple agents work on `native/game/` concurrently, follow these rules to
avoid Ninja lock contention, OOMs, and CPU saturation:

1. **Isolated worktree and build directory per agent:** Never run concurrent
   builds against `native/game/build`. Each agent works in its own git worktree
   and configures `native/game/build-<agent-id>`.
2. **Pre-warmed FetchContent sources and `ccache`:** Use the helper scripts
   under `native/game/scripts/`:
   ```bash
   # Headless core/physics/scripts/audio work (skips Qt6, MOC, QML, and shaders):
   native/game/scripts/configure-agent-build.sh <agent-id> --headless
   native/game/scripts/build-agent.sh <agent-id> <target1> [target2 ...]

   # Render-pass work (enables Qt QRhi, disables editor):
   native/game/scripts/configure-agent-build.sh <agent-id> --player
   native/game/scripts/build-agent.sh <agent-id> <narrow-test-target>

   # Editor work:
   native/game/scripts/configure-agent-build.sh <agent-id> --editor
   native/game/scripts/build-agent.sh <agent-id> game-editor game-editor-tests
   ```
3. **Bounded CPU and linker memory:**
   - `configure-agent-build.sh` sets CMake job pools `compile=2;link=1` and
     reuses `native/game/build/_deps/{jolt-src,quickjs-src,json-src}` read-only.
   - `build-agent.sh` passes Ninja `-j 2 -l 8` and exports `CCACHE_BASEDIR`,
     `CCACHE_NOHASHDIR=true`, and `CCACHE_SLOPPINESS` for cross-worktree cache
     hits.
   - Run at most **3 concurrent agents** on a 12-core host (at most 6 compile
     cores active, leaving cores free for OS/IDE responsiveness).
4. **Exclusive file ownership per wave:** Freeze shared headers and contracts
   before fanning out parallel agents. Each parallel agent owns a disjoint set
   of files, runs only its targeted CTest slice, deletes `build-<agent-id>` when
   finished, and commits cleanly on its worktree branch. The coordinator runs
   the full build, CTest, and benchmark gate sequentially after merging each
   wave.
5. **Sanitizer verification:** Run ASan/UBSan in a dedicated build directory
   (`-DGAME_SANITIZERS=ON`) before landing changes that touch memory ownership,
   physics, or raw buffers, and TSan (`-fsanitize=thread`) before landing
   changes that touch threads or cross-thread handoffs.
