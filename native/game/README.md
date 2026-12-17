# Native game runtime

C++20 3D and 2D game runtime (`engine: native-cpp-1`) with deterministic 60 Hz
simulation (Jolt 3D physics, swept AABB 2D physics, EnTT ECS, Luau `0.748`
scripting, and miniaudio mixing). The document and simulation libraries build
and run without Qt. The desktop player (`game-player`) adds Qt 6.12 Quick/QRhi
rendering and offscreen capture, the desktop editor (`game-editor`) shares
document transactions over QML, and the browser build compiles the portable
runtime to Emscripten WebAssembly. The worker reports only the operations it
implements.

## Documentation

- [Architecture Specification](docs/ARCHITECTURE.md) — module layers, boundary-only JSON, tick pipeline, threading, and scripting contracts.
- [Binary Match Protocol (NGMP v1)](docs/PROTOCOL.md) and [Multiplayer Release Qualification](docs/MULTIPLAYER_QUALIFICATION.md) cover the authoritative server, binary wire protocol, replication, prediction, browser, and mobile qualification state.
- [Component System Specification](docs/COMPONENT_SYSTEM.md) — typed document authority, generated metadata, play-mode EnTT ECS, and editor integration.
- [Rendering and Animation Design](docs/RENDERING_DESIGN.md) — QRhi passes, GPU skinning, cache retention, and 2D rendering.
- [Quality, Testing, and Verification](docs/QUALITY_AND_TESTING.md) — verification pyramid, coverage guards, benchmarks, and parallel-agent build protocol.
- [Agent Rules](AGENTS.md) — contributor rules and Definition of Done.
- [C++ Port Plan](../../docs/plans/native-game-cpp-port.md) — original migration context.

## Targets and dependencies

| Target | Kind | Role | Key dependencies |
|---|---|---|---|
| `game_types`, `game_scene`, `game_boundary_json`, `game_physics`, `game_presentation`, `game_document`, `game_scripts`, `game_assets`, `game_core`, `game_service`, `game_multiplayer_client`, `game_browser_bridge` | Static libraries | Portable headless document, ECS, physics (with `CharacterMotor` and hinges), Luau scripting, presentation, socket-free multiplayer client, binary frame codec, and RPC stack (`cmake/Portable.cmake`) | EnTT `3.14.0`, Jolt `5.3.0`, Luau `0.748`, `nlohmann/json` `3.12.0` |
| `game_network`, `game_replication`, `game_server_lib`, `game-server` | Static libraries / executable | NGMP v1 binary protocol, WebSocket/in-memory transports, delta replication, client prediction, interpolation, and standalone Qt-free authoritative match server (`cmake/Multiplayer.cmake`) | `game_types`, `game_physics`, `game_core`, `Threads::Threads` (`ws2_32` on Windows) |
| `game_audio`, `game_player_audio` | Libraries | Headless audio mixer and asset-backed player audio (`cmake/Audio.cmake`) | `miniaudio.h` from [`../audio-io`](../audio-io/README.md) |
| `game_animation` | Static library | Parallel skinning and animation evaluation (`cmake/Animation.cmake`) | `game_types`, `game_assets` |
| `game-worker` | Executable | Length-prefixed MsgPack stdio RPC worker | `game_service` |
| `game-bench` | Executable | Headless tick benchmark runner (`cmake/Delivery.cmake`) | `game_core` |
| `game_render`, `game-player` | Library / executable | Qt Quick / QRhi 2D and 3D renderer (`RenderProfile`, `DynamicResolutionController`) and desktop player with optional `--server` multiplayer join (`GAME_BUILD_PLAYER=ON`) | Qt `6.12` (`Quick`, `Qml`, `ShaderTools`, `GuiPrivate`), `game_core`, `game_replication`, `game_player_audio`, `game_animation` |
| `game_editor_host`, `game_editor_model`, `game_editor_qml`, `game-editor` | Libraries / executable | Qt Quick desktop editor with local 2-player/4-player multiplayer launcher (`EditorMultiplayerHost`) (`GAME_BUILD_EDITOR=ON`, implies `GAME_BUILD_PLAYER=ON`) | Qt `6.12` (`QuickControls2`, `QuickShapes`, `Network`, `Svg`), `game_replication`, [`../ui_primitives`](../ui_primitives/README.md), [`../dock`](../dock/README.md), [`../code-editor`](../code-editor/README.md); optional [`../media-player`](../media-player/README.md) (`GAME_EDITOR_MEDIA_PLAYER=ON` + `Qt6::Multimedia`) and [`../chat`](../chat/README.md) (`GAME_EDITOR_CHAT=ON` + `Qt6::WebSockets`) |
| `nodetool_game_ios_runtime`, `NodeToolGameIOS` | Static library / iOS app | ARM64 iOS and iPadOS host with UIKit, Metal, `AVAudioSession`, and `GCController` adapters (`ios/CMakeLists.txt`) | Portable targets (`GAME_LUAU_CODEGEN=OFF`, iOS 16.4+), Apple system frameworks |
| `game_platform_android` (`libnodetool_game_android.so`) | Static / shared library | Android ARM64 NDK host with JNI bridge, multi-touch, audio focus, and Vulkan 1.1 / GLES3 fallback policy (`src/platform/android/CMakeLists.txt`, `android/`) | Portable targets (`GAME_LUAU_CODEGEN=OFF`), Android NDK / Gradle |
| `native-game` | Emscripten ES module + WASM | Browser runtime with `NGBF`/`NGBI` v1 binary frame transfer and portable multiplayer client (`browser/CMakeLists.txt`) | `game_browser_bridge`, `game_service`, `game_multiplayer_client` (no Qt, native threads, or device audio) |

Key CMake options: `GAME_BUILD_PLAYER` (`OFF`), `GAME_BUILD_EDITOR` (`OFF`),
`GAME_EDITOR_CHAT` (`ON`), `GAME_EDITOR_MEDIA_PLAYER` (`ON`),
`GAME_BUILD_DEPENDENCY_PROBES` (`ON`), `GAME_LUAU_CODEGEN` (`ON` on allowlisted
desktop x86_64/ARM64 targets), and `GAME_SANITIZERS` (`OFF`). Pinned archive
URLs, SHA-256 hashes, and licenses live in [dependencies.json](dependencies.json).

## Authored 3D presentation

The opt-in `scene.environment` contract implements the BLACKSITE-used subset of
the legacy presentation surface. It requires enabled post-processing with explicit
AgX tone mapping and SMAA. Bloom runs before exposure, AgX and sRGB conversion,
followed by vignette and SMAA. Bloom softness controls the high-pass transition
width. Documents without an environment retain the established fixed native
renderer.

The admission bounds are defined in
[native-game-presentation.ts](../../packages/protocol/src/native-game-presentation.ts).
Supported environments use color or procedural skies, height fog, directional or
point lights, and fixed perspective cameras. Lights are bounded to 32, with four
local shadow casters. Shadow maps use 512, 1024 or 2048 pixels and directional
cascades use two to four splits. Unsupported sky modes, spot lights, other
antialiasing modes and orthographic or follow cameras fail admission.

Presentation includes supported material maps, resolved animation, decals and
bounded particle samples. Particle state participates in authenticated live-session
restore and failed-tick rollback. It is not a durable whole-world save format.
glTF metallic/roughness maps read roughness from linear green and metallicity from
linear blue, multiplying each by its authored factor. They share the existing
UV0, sampler and asset-admission rules across Qt and the browser renderer.
HUD widgets support panels, text and bars with admitted fonts and explicit
presentation dimensions. UI images are not admitted.

Post-processing rejects targets beyond its 512 MiB texture budget. Its verified
SMAA lookup tables ship inside the browser bundle and Qt resources. No CDN is
required. [Lookup provenance and regeneration](assets/SMAA.md) records the pinned
implementation and licenses.

## Build and verify

Requires CMake 3.22+, a C++20 compiler, Python 3, Node.js (for CTest schema,
boundary, and fixture checks), and network access for the pinned source archives
on the first configure. Run from the repository root:

```bash
node scripts/check-native-game.mjs
```

`check-native-game.mjs` verifies generated schemas and C++ types, enforces
layer-boundary, no-internal-JSON, and skill checks, builds headless targets
(`-DGAME_BUILD_PLAYER=OFF -DGAME_BUILD_EDITOR=OFF`), and runs CTest.

For focused document/worker work, disable the dependency probes:

```bash
cmake -S native/game -B native/game/build -DCMAKE_BUILD_TYPE=Debug -DGAME_BUILD_DEPENDENCY_PROBES=OFF
cmake --build native/game/build --parallel 2
ctest --test-dir native/game/build --output-on-failure
```

Add `-DGAME_SANITIZERS=ON` in a separate build directory for ASan/UBSan. Dependency
probes and archive pins are described in [dependencies.json](dependencies.json).
[Probe instructions](probes/README.md) include the Qt-free WebAssembly build.
Generated schemas are embedded at configure time, so a packaged worker does not
read the source checkout. Reconfigure after regenerating schemas.

## Documents and transactions

The canonical contract is
[protocol/native-game.ts](../../packages/protocol/src/native-game.ts). Documents
use engine `native-cpp-1`, with schema version 4 for dimension `3d` and schema
version 5 for dimension `2d`. Validation applies
defaults, rejects unknown fields, checks references and hierarchy/prefab cycles,
and requires normalized quaternions and workspace-relative asset paths.

Transactions apply typed operations to a candidate and commit once after complete
validation. Revisions increase on edits, undo, and redo. Undo/redo retain at most
64 document states within an 8 MiB history budget. Normalized documents are
limited to 4 MiB. Inverse operations currently use a validated document
replacement, preserving the document identity and assigning the next revision.
The worker edits drafts. NodeTool's host owns durable save and authorization.
A save supplies the durable base revision and a newer draft revision. Edits,
undo, and redo may advance the draft several times before a save. Persistence
compares the durable base and preserves the accepted draft revision. Retrying a
save succeeds only when the candidate exactly matches the committed document.

Prefab resolution preserves each instance as an anchor. Template entities become
children with namespaced runtime IDs and preserve their authored local transforms,
properties, and behavior definitions. Instance properties belong to the anchor.
They do not implicitly overwrite template properties. Typed `prefabOverrides`
address direct template entity IDs, shallow-merge properties, and replace supplied
name, transform, behaviors, and asset references. Identity and hierarchy cannot be
overridden. Override targets and resource references are validated before commit.

## Worker protocol

`game-worker` reads unsigned big-endian 32-bit lengths followed by MsgPack objects.
Frames are limited to 16 MiB. Stdout contains framed responses only. Stderr contains
diagnostics. Requests use protocol version 1 and a bounded request ID.

Supported operations are `hello`, `validate`, `open`, `inspect`, `transaction`,
`undo`, `redo`, `close`, `cancel`, `start`, `step`, `frame`, `snapshot`,
`restore`, and `reload`. `open` takes a document and session ID.
`transaction` takes session ID, expected revision, and operations. `undo` and
`redo` take session ID and expected revision. `cancel` takes `targetRequestId`.
Mutation requests execute serially while the input reader accepts cancellation.
A cancellation received before commit leaves the document unchanged. Cancellation
received after commit cannot reverse an accepted edit.

Responses contain `protocolVersion`, `requestId`, and either `status: "ok"` with
`result`, or `status: "error"` with a structured error. Conflict errors include
`currentRevision`. `hello` advertises engine identity, schema version, frame budget,
and supported capabilities. Gameplay operations require `start` before stepping or reading simulation state.

Successful requests and post-open session or document operation failures are
deduplicated by request ID and exact request payload within a worker cache
bounded to 64 entries and 16 MiB (`validate` and `open` errors are not cached).
The host must resolve durable retries through its revision record rather than
relying on this transient cache.

## Verification coverage

Headless CTest covers generated-schema admission fixtures shared with
TypeScript, atomic edits, revision conflicts, undo/redo, cloning, reference
checks, cyclic hierarchies, prefab expansion, 2D/3D simulation and ECS
(`SceneRegistry`, `Spatial2D`, checkpoints, camera, visual hierarchy,
particles), Luau scripting, audio, animation, assets, fuzz/property tests,
benchmarks (`game-bench`), 2D/3D fixture suites (`blacksite`, `relay-yard`,
`kindle`, `sunrush-kart`, `signal-forge`), framed worker requests, idempotent
retry, malformed/truncated/oversized frames, and layer-boundary,
no-internal-JSON, skill, and `clang-format` checks. See
[Quality, Testing, and Verification](docs/QUALITY_AND_TESTING.md) for the full
verification matrix and benchmark enforcement. No test here establishes GPU
performance or desktop packaging support.

## Simulation through the worker

After `open`, call `start` with `sessionId` and an optional integer `seed`.
`step` consumes one fixed simulation tick and accepts an optional input frame.
`frame` reads the committed presentation frame. `snapshot` returns engine-specific
simulation state. `restore` accepts that snapshot and publishes a new presentation
generation. Snapshots are authenticated for their originating live session. They cannot
restore into a new worker or a restarted session. An incompatible, foreign, or
invalid snapshot fails without replacing the active session. Worker recovery
reopens the durable authored document. Durable player progress uses a separate
save contract, rather than this session checkpoint format. `reload` validates replacement source before restarting the simulation.

Scripts request storage with `{ kind: "save", scope, slot, data }` or
`{ kind: "load", scope, slot }`. Scope defaults to `progress`. `settings` uses
separate slots. Data is a JSON object with a script-defined version, bounded to
16 KiB, 256 keys and depth 16. Each scope allows 16 slots. There is no snapshot
option. A committed frame exposes at most four ordered `hostRequests`, identified
by generation, tick and sequence. Failed ticks expose none. Completed loads reach
a later recorded `input.loaded` frame, at most two per tick. Restore and restart
discard undelivered results from the old generation.

The Qt player writes versioned JSON records atomically on a bounded IO worker
below its application data directory. The namespace includes the full game ID and engine contract. Storage
failures appear in its `jsonSaveStorage` report. Editor play uses temporary memory
and clears it when play restarts. Headless runs use memory unless supplied a
storage adapter, and report `storagePersistence`. Replays consume recorded load
results without storage IO. Pass `--replay-saves` when replaying input through the
Qt player. Authenticated simulation checkpoints remain restricted to their
originating live session.

Native behaviors execute **Luau (`0.748`)** exclusively (`language: "luau"`
explicit on every `scripts[]` entry) with `Luau.Compiler` and `Luau.VM` across
desktop and Emscripten WebAssembly, plus allowlisted desktop `Luau.CodeGen` on
macOS, Linux, and Windows x86_64/ARM64 (`GAME_LUAU_CODEGEN`). Legacy v4/v5
documents whose `language` is omitted or `"js"` still decode cleanly so original
script source bytes remain intact in the document, and execution or admission
returns an explicit `SCRIPT_ERROR` migration diagnostic instructing callers to
migrate the script to Luau and set `language: "luau"`. Luau builds enforce C++
exception unwinding (`LUA_USE_LONGJMP=0`) so VM unwinds never cross live C++
RAII frames. Commands, timers, and seeded randomness commit with the tick, and a
failed behavior does not publish staged commands.

Luau state, props, events, and checkpoints use copy-on-write `ScriptValue` trees
with zero per-tick JSON parsing on the hot path. The base `lua_State` is locked
with `luaL_sandbox` after stripping unsafe globals, and each invocation runs on
a fresh child thread (`lua_newthread` + `luaL_sandboxthread`) with a locked
`_ENV` metatable that raises `SCRIPT_ERROR` on undeclared global writes. Memory
is bounded to 16 MiB guest headroom via custom `lua_Alloc`, bytecode compilation
uses an LRU cache capped at 256 entries / 16 MiB keyed by trusted internal
compiler/ABI identity, and `lua_callbacks->interrupt` enforces deterministic
fuel within `ScriptHost::TickBudgetScope` alongside an outer 5,000 ms watchdog.
The host preserves structured source diagnostics in `NativeGameWorkerError.details`
alongside the error code and document path.

A Luau script returns a module table of lifecycle hooks (`onStart`,
`onSceneEnter`, `onTriggerEnter`, `onTriggerExit`, `onContact`, `onEvent`,
`onFixedUpdate` or `onUpdate`, `onLateUpdate`, `onDestroy`) or a single function
accepting `ctx`. Mutate `ctx.state` in place or return `{ state = ..., commands = ... }`.
Emit commands with `ctx.command(value)` and bounded diagnostics with `ctx.log(...)`.
`ctx.world.get(id)` returns a deeply frozen entity table (or `nil`) and
`ctx.world.query(query)` queues a next-tick result in `ctx.queryResults`. Both
`ctx.random()` and `math.random()` use the session's deterministic LCG stream.
`ctx.null`, `ctx.array(t?)`, `ctx.object(t?)`, and `ctx.sortedKeys(t)` preserve
lossless JSON `null`, empty `[]`/`{}` identity, and deterministic key order.

Named timers use host globals `after(ticks, name)`, `every(ticks, name)`, and
`cancelTimer(name)`. The name identifies a method on the returned module table.
Timer state is part of snapshots. Hooks are synchronous and run at the fixed
60 Hz simulation tick. Render frequency does not invoke gameplay hooks. Yielding
and unsupported host access fail explicitly.

## Player and offscreen capture

The player requires the pinned Qt Quick and ShaderTools development modules.
Configure the Qt prefix through `NODETOOL_GAME_QT_PREFIX` or `CMAKE_PREFIX_PATH`.
The core check explicitly disables the player. Run its separate check on Linux
with an X server and a Vulkan adapter:

```bash
NODETOOL_GAME_QT_PREFIX=/path/to/qt/6.12.0/gcc_64 \
QSG_RHI_BACKEND=vulkan QT_QPA_PLATFORM=xcb \
xvfb-run -a node scripts/check-native-game-player.mjs
```

The player check uses `native/game/build-player` and fails when Qt or its labelled
player tests are unavailable. Its capture path shares the interactive viewport's
draw implementation. A software Vulkan adapter can establish rendering correctness,
but does not establish a hardware frame-time budget.

The `native-game-player` harness is marked expensive because it needs Qt and a
graphics device. Run `nodetool harness gate --expensive` to include it.

Build the Qt desktop editor with `-DGAME_BUILD_EDITOR=ON` (which enables
`GAME_BUILD_PLAYER=ON`). When `Qt6::WebSockets` and `Qt6::Multimedia` are
present, the editor enables the `NodeTool.Chat` assistant panel
(`GAME_EDITOR_CHAT=ON`, exposing 26 `ui_game_*` host tools) and embedded audio
preview (`GAME_EDITOR_MEDIA_PLAYER=ON`). Run its check from the repository root:

```bash
NODETOOL_GAME_QT_PREFIX=/path/to/qt/6.12.0/gcc_64 \
node scripts/check-native-game-editor.mjs
```

The dedicated [Native game workflow](../../.github/workflows/native-game.yml)
provisions Qt, Mesa Vulkan, and Xvfb and runs the player, GPU validation
(`scripts/check-native-game-gpu-validation.mjs`), editor, delivery
(`scripts/check-native-game-delivery.mjs`), and browser checks for changes to
native game code.

## Game editor modes

`game-editor` opens a game in one of three modes. The mode comes from the
command line at startup and does not change while the editor runs.

| Mode | Command line | Store | Drafts |
|---|---|---|---|
| File | `game-editor path/to/game.json` | `FileGameStore`: the JSON file | `<path>.draft.json` beside the file |
| Host remote | `game-editor --game-id <id> --server <url>`, or `--game-id` when a server answers the probe | `HostGameStore` over the server's `nativeGames` procedures | `<id>.<revision>.draft.json` in `game-drafts` |
| Host local | `game-editor --game-id <id>` when no server answers | `HostGameStore` over the local `documents` module | as host remote |

Flags:

- `--game-id <id>` selects host mode. A path and `--game-id` together are an
  error.
- `--server <url>` selects remote mode and skips the probe. It takes an
  `http` or `https` URL. In file mode it only connects the assistant.
- `--data-dir <path>` is the local NodeTool data folder, the one that holds
  `nodetool.sqlite3` and `writer.lock`. The default is the server's data
  folder: `$XDG_DATA_HOME/nodetool` (fallback `~/.local/share/nodetool`), or
  `%APPDATA%/nodetool` on Windows.
- `--project-folder <path>` grants a folder that holds `games/<id>`. It is
  repeatable. The default grants the data folder.

Without `--server`, the editor probes `GET /health` on
`NODETOOL_SERVER_URL` (default `http://127.0.0.1:7777`) for 750 ms. An
`https` URL is probed over TLS. When no server answers, the editor opens
local data. If `writer.lock` is held, it probes again for 5 s and opens
remote mode when the server answers. `NODETOOL_TOKEN` is the bearer token of
remote mode.

Host-mode drafts live in `game-drafts` under `QStandardPaths::AppDataLocation`,
for example `~/Library/Application Support/game-editor/game-drafts` on macOS.
On open, a draft on the current revision is recovered. A draft on another
revision is renamed `<id>.<revision>.conflict.json` and the editor reports it.
The `exportConflictDraft` socket command copies that file to `path`:
`{"op": "exportConflictDraft", "path": "/tmp/mine.json"}`. It answers when the
copy completes.

Read-only mode: when another app holds `writer.lock` and no server answers,
local mode opens a copy of the database in the session folder and shows the
writer-lock notice. Every save is refused. The editor reads no drafts and
removes or renames none, because the drafts belong to the app that holds the
lock. The external player starts without `NODETOOL_TOKEN` and provider key
variables.

## Agent creation and command line

Use `nodetool game native` for `native-cpp-1` documents. Run `schema` to read
schemas, generated script declarations, and Luau examples, then `create <directory>` for a
bundled obstacle course with a collectible, moving platform, gate, finish action,
HUD, and owned audio. The source scripts are ordinary document fields (with
explicit `language: "luau"`) and can be
replaced through typed transactions. Invalid source edits leave the revision
unchanged.

The registered `native_cpp_game_*` agent tools use the same document operations,
authorized persistence, simulation, and capture services. They expose bounded
inspection, source chunks, staged asset installation, assertions, and replay.
Transport sessions stay inside the host. The CLI's `editor` operation uses the
live editor's user-local socket to share revisions with human edits.

See [native CLI commands](../../docs/cli.md#nodetool-game-native) for exact flags.
The benchmark's `host-roundtrip-ms` metric includes IPC and JSON transport. It
must not be compared directly with an isolated physics or GPU measurement.

## BLACKSITE Reactor Cup

Run this from the repository root with Node.js, CMake, the native player build
dependencies and FFmpeg installed. The launcher builds the desktop player and
dedicated server, prepares the BLACKSITE assets in a temporary directory, and
starts a private match on loopback. Closing the host window ends the match.

```bash
node native/game/samples/blacksite/play.mjs
```

For a LAN match, add `--lan` on the host. Other players run the same command
with `--join 192.168.1.20`, replacing the address with the host's IPv4 address.
Use `--join 127.0.0.1` for a second local client. The default port is 8894.
Use `--port 8896` on each machine to change it. All clients need the same
game revision and assets.

The host presses Enter to start or replay the cup. Move with WASD, aim with
the mouse, fire with the left mouse button or F, jump with Space, reload with
R, and hold Tab for standings. Bots fill vacant slots. Players joining during
a round start with a fresh score. Each round lasts up to 90 seconds.
The first player to reach 5, 7, or 9 frags ends the corresponding round.
Places earn 10, 7, 5, 3, 2, and 1 points. Total frags and then fewer deaths
break ties for the cup.

The Luau director runs on the authoritative server. The `replication`
behavior on the `match` entity publishes numbers through
`state.replicated[entityId][key]`. The server reads only declared replication
properties and respects their audiences. The desktop player's
[BLACKSITE presentation](src/player/BlacksiteCup.cpp) animates the fighters,
renders the scoreboard, and plays audio from snapshots.

## Dedicated server and multiplayer fixtures

`game-server` runs one authoritative match per process over binary WebSocket frames ([NGMP v1](docs/PROTOCOL.md)) with no Qt or GPU dependency:

```bash
./native/game/build/game-server \
  --document native/game/benchmarks/multiplayer-playground-full.json \
  --host 127.0.0.1 --port 7777 --max-players 4 --tick-rate 60 --snapshot-rate 20
```

Options: `--document <path>` (required), `--manifest <path>`, `--host <ipv4>` (default `0.0.0.0`), `--port <u16>` (`0` selects an ephemeral port, default `7777`), `--max-players <1..16>`, `--tick-rate <1..240>`, `--snapshot-rate <1..tickRate>`, `--seed <u32>`, `--telemetry-interval-ms <ms>`, and `--max-ticks <n>`. Unspecified match limits inherit defaults from the document's `multiplayer` section.

Connect a desktop player with `--server` and an optional `--render-profile` (`desktop-high`, `desktop-medium`, `mobile-baseline`, or `mobile-low`):

```bash
./native/game/build-player/game-player \
  native/game/benchmarks/multiplayer-playground-full.json \
  --server ws://127.0.0.1:7777 --render-profile desktop-high
```

In `game-editor`, `EditorMultiplayerHost` (`src/editor/host/EditorMultiplayerHost.h`) launches a local 2-player or 4-player loopback `game-server` session with selectable impairment profiles (`none`, `lan`, `mobile4g`, `poor`), live ownership/RTT/bandwidth/correction diagnostics, and deterministic cleanup of child processes, sockets, and temporary directories on stop or child crash.

Multiplayer fixtures and tests:

- `benchmarks/multiplayer-playground.json` (v4 3D) and `benchmarks/multiplayer-2d.json` (v5 2D): A1 baseline fixtures paired with `benchmarks/multiplayer-traces.json`, `benchmarks/multiplayer-baseline-report.json`, `scripts/benchmark-multiplayer-baseline.mjs`, and `tests/fixtures/multiplayer/baseline.test.mjs`.
- `benchmarks/multiplayer-playground-full.json`: 4-player 3D physics playground with `physicsMaterials` (`ice`, `rubber`, `wood`), `CharacterMotor` spawns, moving platform, pushable crates, CCD rubber spheres, hinged door (`NativeGameJoint3D`), secondary transition scene (`playground_b`), per-player cameras/HUD, and Luau join/leave/resume hooks.
- CTest suites `native-game-network`, `native-game-replication`, `native-game-physics-expansion`, `native-game-multiplayer-playground` (10 integration scenarios), `native-game-render-profile`, and `native-game-editor-multiplayer`.

## Native mobile hosts (iOS and Android)

Both mobile hosts compile the portable C++ engine (`cmake/Portable.cmake`) with `GAME_LUAU_CODEGEN=OFF` (Luau interpreter only, `LUA_USE_LONGJMP=0`) and exclude Qt desktop widgets and editor modules.

- **iOS and iPadOS** ([ios/README.md](ios/README.md)): ARM64 CMake and Xcode project (`ios/CMakeLists.txt`, `src/platform/ios/*`, `ios/App/*`), targeting iOS 16.4+. Build simulator, unsigned device, and Xcode simulator targets with `node native/game/ios/build-ios.mjs --target all --deps-root <deps>`, and run host ASan/UBSan adapter tests via `ios/tests/CMakeLists.txt` (`IosAdapterTest.cpp`).
- **Android** ([android/README.md](android/README.md)): Gradle and NDK CMake project (`android/`, `src/platform/android/*`) targeting `arm64-v8a` (with optional `x86_64` emulator ABI) and a Vulkan 1.1 with GLES3 fallback graphics policy. Check SDK/NDK readiness or build APK/AAB packages with `node native/game/android/build-android.mjs --check|--apk|--aab`, and run host ASan/UBSan adapter tests via `src/platform/android/CMakeLists.txt` (`AndroidAdapterTest.cpp`). Signing credentials stay outside the repository via environment variables.

## Browser runtime and static export

Build with the Emscripten version in [browser/emsdk.version](browser/emsdk.version):

```bash
node native/game/browser/build.mjs --sdk /path/to/emsdk --build-dir /tmp/game-wasm --output-dir packages/game-renderer/dist
npm run build:packages
nodetool game native export ./course/game.json --target web --assets-dir ./course --out ./browser-player --json
```

The browser profile ships the native module, WASM, worker, player, artifact
identity manifest, and notices through the package asset registry. An installation
without that profile returns a capability error. Desktop remains the default
export target. Browser play uses the native simulation and the same dimensional
document routes as desktop.

### Binary browser frame transfer

Hot-path browser ticks exchange versioned little-endian binary buffers instead
of per-tick JSON (`src/browser/BinaryFrame.{h,cpp}`,
`packages/game-renderer/src/native-cpp/binary-frame.ts`):

- **Frames (`NGBF` v1, magic `0x4642474E`)**: 304-byte header (64 bytes fixed
  fields plus 15 section descriptors carrying `{offset, length, stride, count}`)
  with an interned string table and fixed-stride typed arrays for transforms,
  entities, particles, HUD, events, music, queries, and logs.
- **Tick inputs (`NGBI` v1, magic `0x4942474E`)**: 72-byte header plus session
  ID, actions, and loaded saves (64 KiB cap).
- **Transfer pool and memory safety**: The worker validates every slice against
  the live `module.HEAPU8` after each WASM call, copies completed frames into a
  bounded `BinaryFrameBufferPool` of transferable `ArrayBuffer`s
  (`postMessage(..., [buf])`), and skips visual frames if the pool is empty
  without stalling simulation or dropping audio/save side effects. The main
  thread returns each buffer after rendering or superseding it.
- **Compatibility switch and multiplayer packets**: JSON `ng_dispatch` remains
  active for document admission, diagnostics, and the `frameTransport: "binary" | "json"`
  test switch. Online browser sessions pass NGMP v1 WebSocket frames into the
  single-threaded WASM worker through bounded packet hooks (`_ng_push_packet`,
  `_ng_pop_packet`).

### Export targets (`nodetool game native export`)

`nodetool game native export <game_file> --out <directory>` supports five
targets while preserving the separate HTML/Expo exporter:

| `--target` | Output | Key options |
|---|---|---|
| `desktop` (default) | Standalone native desktop player bundle | `--assets-dir`, `--build-dir`, `--force` |
| `web` | Static offline WASM bundle (`connect-src 'self'`, no multiplayer config) by default; online bundle when `--multiplayer-endpoint <ws://\|wss://>` is passed (writes `multiplayer.config.json`, adds `<meta name="nodetool-multiplayer-endpoint">`, scopes `connect-src` to that origin) | `--assets-dir`, `--multiplayer-endpoint`, `--force` |
| `ios` | Unsigned ARM64 CMake/Xcode project, staged assets, SHA-256 `content-manifest.json`, `bundle.json`, and `THIRD_PARTY_NOTICES.txt` (zero embedded signing credentials) | `--assets-dir`, `--name`, `--identifier`, `--app-version`, `--multiplayer-endpoint`, `--require-tools`, `--force` |
| `android` | Gradle + NDK `arm64-v8a` project with `assembleDebug` APK and `bundleRelease` AAB scripts reading signing env vars only at release build time | `--assets-dir`, `--name`, `--identifier`, `--app-version`, `--multiplayer-endpoint`, `--require-tools`, `--force` |
| `server` | Linux dedicated `game-server` bundle (`Dockerfile`, `server-config.json`, staged content manifest, notices) in source-build or prebuilt-binary mode | `--assets-dir`, `--build-dir`, `--server-binary`, `--require-tools`, `--force` |

Serve the complete exported directory over HTTPS or localhost HTTP. Asset hash
verification needs the browser's secure-context Web Crypto API. `file:` URLs cannot
load module workers. Browsers need WebAssembly, module workers, and WebGL2.
Audio requires a gesture. Playing uses local files only and needs no
NodeTool process, SDK, provider key, or external CDN. The page's Content Security
Policy allows same-origin workers, fetches and scripts with `wasm-unsafe-eval`,
and blob URLs for decoded media. A stricter hosting policy must preserve those
capabilities. Startup failures appear in the status element with serving and
browser guidance.

Export refuses an existing destination. It checks runtime identity and prepared
asset hashes, validates document semantics and Luau (or legacy JS) script source through the installed
WebAssembly dispatcher, stages into a sibling directory, verifies written bytes, and
publishes by rename. Cancellation or failure removes staging. Keep all files
listed in `bundle.json` together when uploading to static hosting.
Browser exports allow at most 4096 prepared assets, 64 MiB per asset, and
256 MiB of asset bytes in total. Run `native/game/tests/luau-wasm-parity.mjs` to
verify 3-way exact parity across the native Luau interpreter, desktop
`Luau.CodeGen`, and shipping WebAssembly interpreter.

Run `node scripts/check-native-game-browser.mjs` after building the browser
profile. It rejects invalid artifacts, requires nonempty fixture discovery,
plays both dimensions from static files, checks the closed request set, and
captures screenshots and gzip/startup reports under the configured temporary
directory. Software rendering establishes correctness only.

Append `?benchmark=1` to opt into canvas CPU and GPU synchronization for
measurements. Normal play keeps that synchronization disabled. Completion timing
excludes the DOM compositor and display and is not isolated GPU timing.
Append `?record=1` to retain bounded input history for replay. Normal play retains
no input history. A recording limit stops recording explicitly rather than
discarding earlier inputs.
