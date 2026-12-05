# Native Game Engine — Agent and Contributor Rules

Follow [Development Standards](../../docs/DEVELOPMENT_STANDARDS.md) and
[Native C++ and Qt Rules](../AGENTS.md). Every change under `native/game/` must
conform to these architecture and design specifications:

- [Architecture Specification](docs/ARCHITECTURE.md): module layers, boundary-only JSON, tick pipeline, entity lifecycle, threading, and scripting contracts.
- [Component System Specification](docs/COMPONENT_SYSTEM.md): typed document authority, Zod-generated component metadata, play-mode EnTT ECS, and editor integration.
- [Rendering and Animation Design](docs/RENDERING_DESIGN.md): QRhi multi-backend passes, GPU skinning, cache retention, and 2D rendering.
- [Quality, Testing, and Verification](docs/QUALITY_AND_TESTING.md): verification pyramid, coverage meta-guards, benchmarks, and parallel-agent build protocol.
- [Original C++ Port Plan](../../docs/plans/native-game-cpp-port.md): historical milestone context.

## Non-Negotiable Engineering Rules

1. **C++20, RAII, and explicit ownership.** Use `std::unique_ptr` by default.
   `std::shared_ptr` requires a comment explaining why unique ownership is
   impossible. Raw pointers never own. No naked `new` or `delete` (except Qt
   QObject-parented items, documented at the call site).
2. **Headless simulation isolation.** Document, scene, physics, scripting,
   audio, and simulation libraries (`game_types`, `game_scene`, `game_document`,
   `game_core`, `game_scripts`, `game_audio`, `game_service`) must never depend
   on Qt or graphics libraries.
3. **Boundary-only JSON.** Do not add `<nlohmann/json.hpp>`,
   `document/Schema.h`, `NativeGameJsonCodec.h`, or
   `boundary/RuntimeJsonCodec.h` to internal headers or subsystems. Pass typed
   structs from `NativeGameTypes.h` and `src/core/RuntimeTypes.h`. Keep JSON
   strictly inside the allowlisted files enforced by
   `node native/game/scripts/check-no-internal-json.mjs` (remaining internal
   rollback allowlist debt is tracked in [ARCHITECTURE.md](docs/ARCHITECTURE.md#known-layer-and-json-cleanups-still-open)).
4. **Never edit generated files by hand.** Authored schemas live in
   `packages/protocol/src/native-game*.ts`. Regenerate with:
   - `npm --workspace @nodetool-ai/protocol run generate:native-game-schema`
   - `npm --workspace @nodetool-ai/protocol run generate:native-game-cpp`
5. **Thread affinity and safe lifetime.** Declare thread affinity at the top of
   every new or touched class. Move data across threads only via `FrameMailbox`
   or explicit queues. Never declare namespace-scope `thread_local` variables
   (use function-local `static thread_local` accessors for MSVC leak-check
   safety).
6. **C++ safety across Luau script calls.** Never mutate
   `entities_` or a `SceneRegistry` pool while a `ScriptWorld` view or EnTT
   iterator is live, and never hold entity or component references across
   `ScriptHost::invokeTyped` or structural edits (swap-and-pop and sorting
   invalidate references). Keep `LUA_USE_LONGJMP=0` so Luau VM errors unwind via
   C++ exceptions and never `longjmp` across live C++ RAII frames.
7. **Deterministic, bounded execution.** Keep all requests, assets, commands,
   timers, logs, Luau `lua_Alloc` (16 MiB guest cap), `lua_callbacks->interrupt`
   budgets, and flush rounds (max 16) bounded.
   Never use wall-clock sleeps as test synchronization, and never use
   wall-clock deadlines for replay-visible rollbacks (keep `steady_clock` only
   as an outer fatal watchdog, with zero pthreads in Emscripten WASM). Report
   unsupported operations explicitly and never swallow errors silently.
8. **Worker stdio framing.** `game-worker` stdout contains only length-prefixed
   MsgPack frames. Diagnostics go to stderr.
9. **GPU cache retention and NaN safety.** Do not evict hidden dynamic mesh
   caches on a single-frame cull. Evict only on despawn, scene change, document
   reload, or explicit LRU/memory cap. Sanitize NaN/Inf values using IEEE-754
   float bit tests before HDR bloom downsampling (`postfx.frag`).
10. **Bounded parallel builds.** When running parallel agents, use
    `native/game/scripts/configure-agent-build.sh` and
    `native/game/scripts/build-agent.sh` (`compile=2;link=1`, Ninja `-j 2 -l 8`,
    isolated `build-<agent-id>`, shared `_deps`, `ccache`). Clean up temporary
    `build-<agent-id>` directories when done.

## Game Editor Modes

`game-editor` runs in file mode (a JSON path), host remote mode, or host local
mode (`--game-id`, with `--server`, `--data-dir` and `--project-folder`). The
modes, the probe, the draft folder, read-only mode and the
`exportConflictDraft` socket command are described in
[Game editor modes](README.md#game-editor-modes).

- Editor code outside `src/editor/host` names no file or network class.
  `native/game/tests/check_editor_io.py` enforces this with an empty
  allowlist. Put new file and path helpers in `src/editor/host/EditorFiles.h`.
- A read-only `HostGameStore` never writes, renames or removes a file in the
  draft folder.
- The external player gets `EditorController::externalPlayerEnvironment`.
  Add a new secret variable name there.

## Definition of Done

Before claiming completion or merging changes under `native/game/`:

1. Zero new compiler warnings in touched files.
2. `node native/game/scripts/check-no-internal-json.mjs` passes.
3. `npm --workspace @nodetool-ai/protocol run check:native-game-schema` and
   `npm --workspace @nodetool-ai/protocol run check:native-game-cpp` pass.
4. Relevant CTest suites pass (`node scripts/check-native-game.mjs` for full
   headless verification, and targeted render or editor tests when touching
   Qt/QRhi).
5. `node native/game/scripts/benchmark-suite.mjs native/game/build --enforce`
   passes with `replayVerified: true` when touching simulation, physics,
   document, or scripting hot paths.
6. `npm run check:agents-docs` passes when changing any `AGENTS.md` or Markdown
   documentation.
