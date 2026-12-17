---
layout: page
title: "Native C++ Engine"
permalink: /game-engine/native
description: "Author, simulate, playtest, and export 2D and 3D games with the C++20, Luau, Jolt, QRhi, and authoritative multiplayer engine."
---

The native game engine (`engine: "native-cpp-1"`) is a C++20 runtime for 2D and 3D games with fixed 60 Hz simulation, EnTT `3.14.0` play-mode ECS, Jolt `5.3.0` 3D physics, swept AABB 2D physics, Luau `0.748` scripting, Qt `6.12` QRhi rendering, `miniaudio` mixing, and a standalone authoritative multiplayer server (`game-server`).

> **Runs:** locally on desktop (macOS, Linux, Windows), headless without Qt or a GPU (`game-worker`, `game-server`, `game-bench`), or in browsers via Emscripten WebAssembly. **Needs:** no API key. Source builds require CMake 3.22+, a C++20 compiler, Python 3, and Node.js. Desktop `game-player` and `game-editor` require Qt `6.12` Quick and ShaderTools (`NODETOOL_GAME_QT_PREFIX`).
{: .callout-note}

Create, validate, and simulate a starter `native-cpp-1` game from the CLI:

```bash
nodetool game native create ./course --title "Relay Course" --json
nodetool game native validate ./course/game.json --json
nodetool game native simulate ./course/game.json --ticks 120 --verify-replay --json
```

For 2D, pass `--dimension 2d` to `create` and `schema`.

## Browser engine vs native C++ engine

NodeTool ships two game engines with separate document envelopes, schemas, and tools. Keep a game on the engine it started with and do not copy fields between them.

| Area | Browser engine (`/game-engine/`) | Native C++ engine (`native-cpp-1`) |
|---|---|---|
| Default use | Default for new games in the web editor | Native desktop/WASM builds, Luau/Jolt games, or authoritative multiplayer |
| Document versions | 2D schemas `1`, `2`, `4` (`engineVersion` `"1"`/`"3"`) and 3D schema `3` (`"2"`) | `engine: "native-cpp-1"`, schema `4` (`dimension: "3d"`) and schema `5` (`dimension: "2d"`) |
| Scripting | JavaScript in QuickJS | Luau `0.748` (`language: "luau"`), with desktop `Luau.CodeGen` on allowlisted x86_64/ARM64 targets |
| Simulation and physics | TypeScript runtime (Rapier 3D, swept AABB 2D) | C++20 EnTT `3.14.0`, Jolt `5.3.0` 3D (hinges, `CharacterMotor`, CCD), ported C++ swept AABB 2D |
| Rendering | Canvas2D/WebGPU (2D), WebGL2 (3D) | Qt `6.12` QRhi (Metal, Vulkan, D3D11/D3D12, OpenGL) on desktop and WebGL2 in browser WASM |
| Audio | Web Audio API | Deterministic C++ `AudioMixer` (48 kHz WAV) and `miniaudio` `AudioDevice` |
| Multiplayer | Not included | Dedicated Qt-free `game-server` over NGMP v1 binary WebSockets |
| Editor | Browser Game Editor (`/game-editor`) | Standalone Qt Quick `game-editor` (file, local host, and remote host modes) |
| CLI and agent tools | `nodetool game ...` and `create_native_game` / `edit_native_game` | `nodetool game native ...` and `native_cpp_game_*` |

## Document format and authoring

The canonical schema lives in `packages/protocol/src/native-game.ts`, with 3D presentation bounds in `packages/protocol/src/native-game-presentation.ts` and multiplayer, physics material, hinge, and touch-control schemas in `packages/protocol/src/native-game-multiplayer.ts`. C++ POD structs, reflection tables, and boundary JSON codecs generate directly from those Zod definitions.

- **Schema versions.** 3D documents declare `engine: "native-cpp-1"`, `schemaVersion: 4`, `dimension: "3d"`. 2D documents declare `engine: "native-cpp-1"`, `schemaVersion: 5`, `dimension: "2d"`.
- **Admission validation.** Validation applies defaults, rejects unknown fields, checks asset/scene/entity references and hierarchy or prefab cycles, and requires normalized quaternions and workspace-relative asset paths.
- **Atomic transactions.** `game-worker` and `game-editor` apply typed operation batches against `expectedRevision`, commit only after full validation, and reject stale revisions with `currentRevision`. Normalized documents are capped at 4 MiB, and undo/redo keeps up to 64 states within an 8 MiB history budget.
- **Prefab overrides.** Expanding a prefab keeps the instance as an anchor and namespaces template descendants. Typed `prefabOverrides` target direct template entity IDs to shallow-merge `props` or replace `name`, `transform`, `behaviors`, and `assetIds` without changing identity or hierarchy.

### Luau scripting

Native behaviors execute **Luau (`0.748`)** exclusively. Set `language: "luau"` on every entry in `document.scripts[]` and in `setScript` transactions. Legacy v4/v5 documents whose `language` is omitted or `"js"` still decode so original source bytes stay intact, and admission or execution returns an explicit `SCRIPT_ERROR` migration diagnostic until the script is ported to Luau.

A script returns either a table of lifecycle hooks (`onStart`, `onSceneEnter`, `onTriggerEnter`, `onTriggerExit`, `onContact`, `onEvent`, `onFixedUpdate` or `onUpdate`, `onLateUpdate`, `onDestroy`) or a single function taking `ctx`. Mutate `ctx.state` in place or return `{ state = ..., commands = ... }`:

```lua
return {
  onStart = function(ctx)
    ctx.state.ticks = 0
  end,

  onFixedUpdate = function(ctx)
    ctx.state.ticks = (ctx.state.ticks or 0) + 1
    local actions = ctx.input.actions
    local moveRight = (actions ~= nil and actions.right == true) and 1 or 0
    local moveLeft = (actions ~= nil and actions.left == true) and 1 or 0
    local dirX = moveRight - moveLeft
    if dirX ~= 0 then
      ctx.command({ kind = "move", direction = { dirX, 0, 0 } })
    end
  end,
}
```

Native 2D scripts use `{ x = dirX, y = 0 }` tables rather than 3-element arrays and reject 3D commands such as `applyImpulse` or `jump` on `move`.

- **Host APIs.** Hooks read `ctx.tick`, `ctx.state`, `ctx.input`, `ctx.props`, `ctx.events`, `ctx.queryResults`, and `ctx.camera` (3D). `ctx.world.get(id)` returns a deeply frozen table (or `nil`), and `ctx.world.query(q)` delivers results on the next tick in `ctx.queryResults`. `ctx.command(cmd)` queues deferred commands validated and committed with the tick. `ctx.random()` and `math.random()` advance the session's deterministic LCG stream. Host globals `after(ticks, name)`, `every(ticks, name)`, and `cancelTimer(name)` schedule named methods on the returned module table. `ctx.null`, `ctx.array(t?)`, `ctx.object(t?)`, and `ctx.sortedKeys(t)` preserve JSON `null`, empty array vs object identity, and deterministic key ordering.
- **Replicated state.** In multiplayer matches, server-side Luau writes declared replicated values into `ctx.state.replicated[entityId][key]`. The server reads only properties declared on the entity's `replication` component and enforces their `all` or `owner` audience.
- **Sandbox and limits.** Every call runs in a fresh sandboxed thread (`luaL_sandboxthread`) with `io`, `os`, `require`, `debug`, `coroutine`, and other host APIs removed and a locked `_ENV` that raises `SCRIPT_ERROR` on undeclared global writes. Declare all variables with `local`. Default caps: `maxStateBytes` 64 KiB (max 1 MiB), `maxCommands` 128 per behavior (4,096 per tick), `maxTimers` 32 per behavior (max 128), 64 log lines per call (256 per tick, 4 KiB per line), 16 MiB guest heap headroom, deterministic `lua_callbacks->interrupt` fuel, and a 5,000 ms outer watchdog. A failed hook rolls back the tick atomically without publishing staged commands.
- **Saves and checkpoints.** Scripts persist durable data with `{ kind = "save", scope = "progress", slot = "run", data = { level = 2 } }` and `{ kind = "load", scope = "progress", slot = "run" }` (`progress` or `settings` scope, 16 slots per scope, JSON object up to 16 KiB, 256 keys, depth 16, up to 4 host requests per tick). Completed loads arrive on a later recorded tick in `ctx.input.loaded`. `game-player` writes atomic JSON files under its application data directory, browser WASM builds use IndexedDB, and editor play uses temporary memory. Live simulation snapshots (`snapshot`/`restore`) are HMAC-authenticated to their originating live session and cannot restore into a new process or restarted session.

### Native Game Editor

The Qt Quick desktop editor (`game-editor`, launched from a source checkout via `npm run game-editor -- ...`) edits `native-cpp-1` documents over typed transactions and selects its storage mode from startup flags:

| Mode | Invocation | Store | Draft location |
|---|---|---|---|
| File | `game-editor path/to/game.json` | `FileGameStore` on the JSON file | `<path>.draft.json` beside the file |
| Host remote | `game-editor --game-id <id> --server <url>`, or `--game-id` when a server answers `NODETOOL_SERVER_URL` | `HostGameStore` over the server's `nativeGames` procedures (`NODETOOL_TOKEN`) | `<id>.<revision>.draft.json` in `game-drafts` |
| Host local | `game-editor --game-id <id>` when no server answers | Local `documents` module (`--data-dir`, repeatable `--project-folder`) | Same `game-drafts` directory under app data |

If another process holds `writer.lock` and no server answers, local mode opens a read-only database copy and refuses saves without touching drafts. On open, a draft matching a different revision is moved to `<id>.<revision>.conflict.json` and can be exported over the editor socket with `exportConflictDraft`.

When built with `Qt6::WebSockets` and `Qt6::Multimedia`, `game-editor` enables the `NodeTool.Chat` assistant panel (`GAME_EDITOR_CHAT=ON`, exposing the `ui_game_*` host tools) and embedded audio preview (`GAME_EDITOR_MEDIA_PLAYER=ON`). Inside the editor, `EditorMultiplayerHost` launches a local 2-player or 4-player loopback `game-server` match with selectable network impairment profiles (`none`, `lan`, `mobile4g`, `poor`) and tears down child processes, sockets, and temp directories on stop or crash.

### CLI and agent tools

`nodetool game native` drives `game-worker`, `game-player`, `game-editor`, and the native exporter directly. See [`nodetool game native`](/cli#nodetool-game-native) for environment variables and flags.

| Command | Action |
|---|---|
| `nodetool game native schema [--dimension 2d\|3d]` | Prints document, transaction, and command JSON schemas plus Luau declarations and an example |
| `nodetool game native capabilities --json` | Queries the installed `game-worker` engine identity, schema versions, and operations |
| `nodetool game native create <dir> [--dimension 2d\|3d] [--title <name>]` | Writes a validated starter course document and owned media files |
| `nodetool game native validate <file>` | Runs schema, semantic, and Luau script validation through `game-worker` |
| `nodetool game native inspect <file> [--scene <id>] [--offset N] [--limit N] [--fields ...]` | Paginates entity fields from a validated document |
| `nodetool game native transact <file> <tx.json> --out <out.json>` | Applies revisioned operations and writes the accepted document |
| `nodetool game native simulate <file> --ticks N [--seed S] [--inputs f] [--assertions f] [--verify-replay]` | Steps headless simulation, checks `{tick, path, equals}` assertions, and optionally verifies midpoint restore |
| `nodetool game native bench <file> [--ticks N] [--warmup N] [--seed S] [--inputs f]` | Measures host-to-worker round-trip tick latency (includes IPC and JSON transport) |
| `nodetool game native capture <file> --out frame.png [--ticks N] [--seed S] [--inputs f] [--assets-dir dir]` | Renders a committed tick offscreen through `game-player` |
| `nodetool game native export <file> --out <dir> [--target desktop\|web\|ios\|android\|server]` | Stages, verifies, and publishes a standalone bundle |
| `nodetool game native editor <req.json> --socket <path>` | Sends a validated operation (`inspect`, `transaction`, `undo`, `redo`, `save`, `start`, `stop`, `step`, `select`) to a running `game-editor` |

Agents use the matching `native_cpp_game_*` tool set (`native_cpp_game_schema`, `native_cpp_game_create`, `native_cpp_game_get`, `native_cpp_game_edit`, `native_cpp_game_install_asset`, `native_cpp_game_simulate`, `native_cpp_game_capture`, `native_cpp_game_bench`, `native_cpp_game_export`, and `native_cpp_game_editor`). Unlike the browser-engine tool set, the native family has no built-in autoplay, asset-generation, or publish step: generate media with the regular media tools and install prepared files via `native_cpp_game_install_asset`.

## Rendering, physics, and audio

### Rendering

Desktop rendering runs on Qt `6.12` `QRhi` (Metal on macOS, Vulkan and OpenGL on Linux, D3D11/D3D12, Vulkan, and OpenGL on Windows). Simulation runs on its own thread and publishes immutable `NativeFrame` snapshots to `FrameMailbox`. The render thread never mutates simulation state.

- **3D pipeline (`Scene3D`).** Enabled when `scene.environment` is authored (documents without `scene.environment` use the fixed non-environment fallback renderer). `Scene3D` runs modular passes:
  - Directional cascaded shadow maps (2 to 4 splits, `512`/`1024`/`2048` px) plus up to 4 local point shadow casters, with 5-tap PCF, hardware instancing, and GPU skinning.
  - Depth and `R32_UINT` Entity-ID prepass (`Prepass3D`) for GPU pixel picking in `game-editor`.
  - Opt-in horizon-based GTAO with 5x5 bilateral depth-aware denoise (`GtaoPass3D`, `R8` AO target).
  - Forward Cook-Torrance GGX PBR (`ForwardPbrPass3D`) with split-sum IBL (embedded DFG LUT and PMREM cubemap baked from color or procedural sky), glTF base-color, normal, and metallic-roughness maps (linear G = roughness, linear B = metallic), scalar emissive (`emissiveFactor` and `KHR_materials_emissive_strength`, while `emissiveTexture` and `occlusionTexture` are rejected), optional screen-space GTAO sampling, up to 32 directional or point lights, and height fog.
  - Parallel glTF skeletal pose evaluation on `WorkerPool` into a per-frame `128 x 3x4` affine joint-palette UBO for GPU linear-blend skinning (with a clean fallback above 128 joints).
  - Projected world-space decals (`Decals3D`) and back-to-front depth-faded transparents interleaved with billboard, stretched, and tetrahedron mesh particles (`Effects3D`).
  - Post-processing (`PostFX3D`, bounded to a 512 MiB target budget): NaN-safe 5-mip 13-tap Karis-average downsample and 3x3 tent upsample bloom, exposure, AgX tone mapping, sRGB conversion, vignette, and SMAA using embedded lookup tables (no CDN).
  - Screen HUD (`Hud3D`): safe-area `panel`, `text`, and `bar` widgets with admitted fonts. UI images are not admitted.
  - Admission bounds: `scene.environment` requires `postProcessing.enabled: true`, `toneMapping: "agx"`, and `antialias: "smaa"`, and accepts color or procedural skies, height fog, and directional or point lights (spot lights, HDRI skies, and other antialiasing modes fail admission). Separately, entity `camera3d` components accept fixed perspective cameras only (orthographic and follow `camera3d` modes fail admission), while document-level `camera` accepts fixed or `firstPerson` cameras.
  - Quality scaling: `game-player` accepts `--render-profile` (`desktop-high`, `desktop-medium`, `mobile-baseline`, `mobile-low`), applying shadow, post-processing, GTAO, and GPU cache ceilings plus optional `DynamicResolutionController` scaling without mutating the document.
- **2D pipeline (`Scene2D`).** Draws aspect-fitted cameras, parallax backgrounds, sprite atlas UVs with normalized `pivot` and `trim` rectangles, tilemap batches, ambient plus up to 32 2D point lights, and screen HUD overlays.

### Physics

Simulation ticks run at a fixed 60 Hz (`dt = 1/60` s):

- **3D (`Jolt 5.3.0`).** Supports `static`, `kinematic`, and `dynamic` bodies with `box`, `sphere`, `capsule`, `compound` (up to 64 sub-shapes), and static `mesh` colliders, 16 collision layers with bitmasks, reusable `physicsMaterials` (`friction`, `restitution`, `linearDamping`, `angularDamping`), per-body mass/density/damping/angular velocity, and opt-in continuous collision detection (`ccd: true`) for fast bodies.
- **Character controller and joints.** `character` entities support an opt-in `CharacterMotor` (`acceleration`, `braking`, `airControl`, `maxSlopeDegrees`, `inheritPlatformVelocity`) whose movement equations are shared between server simulation and client-side prediction. 3D scenes also support `hinge` joints (`scene.joints[]`) with body-local anchors and axes, angular limits (`minAngle`/`maxAngle`), and optional motors.
- **2D (`World2D`).** Ports the swept AABB solver to C++ with `static` and `kinematic` bodies, solid and one-way tilemaps, sensors, moving-platform carry and push, and strict fixed-ancestor hierarchy rules (no rotated, scaled, or moving physics ancestors).
- **Atomic tick rollback.** Normal ticks avoid full physics snapshots and restore lightweight fields on failure. Ticks that run scene transitions, imperative physics commands (`setPosition`, `setVelocity`, `applyImpulse`), or scripted despawns capture a rollback checkpoint (including Jolt state and joints) and restore the exact pre-tick state if the tick fails.

### Audio

- **Deterministic mixer (`AudioMixer`).** Decodes mono or stereo PCM16 and float32 WAV assets (up to 64 MiB), mixes exact 48 kHz stereo buffers (800 frames per 60 Hz tick), routes voices through named buses, applies 3D/2D listener positioning, deduplicates per-tick audio events, and writes deterministic offline stereo WAV files during offscreen capture via `game-player --capture <png> --audio-capture <wav>`.
- **Live playback (`AudioDevice`).** `game-player` feeds mixed stereo PCM into a `miniaudio` playback device over a lock-free single-producer/single-consumer ring buffer. The OS audio callback performs no heap allocations, locks, or file I/O. In multiplayer sessions, `PlayerAudio` refills the ring buffer on the client 60 Hz clock between 20 Hz server snapshots. When no system audio device is available, `AudioDevice` records the diagnostic and simulation keeps running.

## Authoritative multiplayer

`game-server` is a standalone, Qt-free, GPU-free C++20 executable that runs one authoritative match per process over binary WebSocket frames (NGMP v1, specified in `native/game/docs/PROTOCOL.md`).

Start a server and connect a desktop player:

```bash
./native/game/build/game-server \
  --document native/game/benchmarks/multiplayer-playground-full.json \
  --host 127.0.0.1 --port 7777 --max-players 4 --tick-rate 60 --snapshot-rate 20

./native/game/build-player/game-player \
  native/game/benchmarks/multiplayer-playground-full.json \
  --server ws://127.0.0.1:7777 --render-profile desktop-high
```

Server options: `--document <path>` (required), `--manifest <path>` (asset manifest digest check), `--host <ipv4>` (default `0.0.0.0`), `--port <u16>` (`0` for ephemeral, default `7777`), `--max-players <1..16>`, `--tick-rate <60>`, `--snapshot-rate <1..tickRate>` (default from document or `20`), `--seed <u32>` (default `1`), `--telemetry-interval-ms <ms>` (default `5000`, `0` disables), and `--max-ticks <n>` (`0` runs until signal). Unspecified limits inherit from the document's `multiplayer` block.

How synchronization works:

- **NGMP v1 binary protocol.** Every WebSocket binary message begins with a 28-byte little-endian header (`magic: 'NGMP'`, `version: 1`, `msgType: 1..13`, flags, total packet size up to 256 KiB / 262,144 bytes with payload up to 262,116 bytes, `matchEpoch`, `sequence`, `tick`). Lifecycle messages and inputs travel on `ReliableOrdered`, and snapshots travel on `ReplaceableState` with pre-send coalescing so obsolete queued snapshots drop before transmission. Per-peer receive (512 KiB), send (1 MiB), and input (64 frames, 120 frames/s) queues are bounded, and stalled peers disconnect without stalling the match loop.
- **Handshake and resume.** `JoinRequest` presents protocol version, simulation build identity, document SHA-256 digest, and asset manifest digest. Incompatible content fails visibly with `JoinReject`. Disconnected players keep their roster slot during `reconnectGraceSeconds` (default 30 s), resume with a reconnect token and fresh `SnapshotBaseline`, and trigger Luau `onPlayerResume`.
- **60 Hz authority and 20 Hz snapshots.** The server runs Luau scripts, Jolt/2D physics, and collision events once at 60 Hz and broadcasts full `SnapshotBaseline` packets followed by component-bitmask `SnapshotDelta` packets at 20 Hz. `SceneTransition` increments `matchEpoch`, discards stale deltas, and delivers a fresh baseline for the new scene.
- **Client-side prediction and interpolation.** `MultiplayerClient` (`ClientPredictor`, `RemoteInterpolator`, `ClockSync`) predicts the local player's `CharacterMotor` against static geometry and moving platforms, resets to authoritative state on input acknowledgement, replays unacknowledged inputs, and smoothly reconciles small errors. Remote actors interpolate behind estimated server time.
- **Declared replication and audiences.** Entities opt in through `replication` (`replicated`, `ownerMode: "server" | "player" | "none"`, `priority`, and `properties[]` with `key`, `valueType: "bool" | "number" | "string"`, `audience: "all" | "owner"`, and optional `maxBytes`). Scripts publish values through `state.replicated[entityId][key]`. The server omits undeclared keys and sends `"owner"` properties only to the controlling client.

### Try the BLACKSITE Reactor Cup sample

BLACKSITE Reactor Cup is a playable 6-slot first-person multiplayer sample powered by `game-server`, `game-player`, and Luau scripts (`native/game/samples/blacksite/cup.luau`, `controls.luau`).

> **Runs:** locally on your machine or LAN. **Needs:** Node.js, CMake, Qt `6.12` Quick/ShaderTools (`NODETOOL_GAME_QT_PREFIX`), and FFmpeg on `PATH`.
{: .callout-note}

Run from the repository root to build `game-server` and `game-player` in `native/game/build-player`, prepare assets in a temporary directory, and launch a private loopback match:

```bash
node native/game/samples/blacksite/play.mjs
```

For a LAN match or a second local client:

```bash
# Host on all interfaces (default port 8894)
node native/game/samples/blacksite/play.mjs --lan

# Join from another machine on the LAN (use the host's IPv4 address)
node native/game/samples/blacksite/play.mjs --join 192.168.1.20

# Join a second local client on a custom port
node native/game/samples/blacksite/play.mjs --join 127.0.0.1 --port 8896
```

- All players need the same game revision and prepared assets. Closing the host window ends the match.
- Controls: **Enter** (host starts or replays the cup), **WASD** (move), **Mouse** (aim), **Left click** or **F** (fire), **Space** (jump), **R** (reload), **Tab** (standings).
- Bots fill vacant slots. Each cup runs three rounds of up to 90 seconds, ending early at 5, 7, or 9 frags respectively. Places award 10, 7, 5, 3, 2, and 1 cup points. The Luau director on `match` writes fighter and match state into `state.replicated`, keeping `ammo`, `reload`, and `hit` on `"owner"` audience while `game-player` animates fighters, HUD, and audio from snapshots.

## Export targets and platforms

`nodetool game native export <game_file> --out <directory>` supports five targets without altering the browser engine's HTML/Tauri/Expo exporter:

| `--target` | Output | Key options |
|---|---|---|
| `desktop` (default) | Standalone native desktop player bundle | `--assets-dir`, `--build-dir`, `--force` |
| `web` | Static offline WASM bundle (`connect-src 'self'`, no multiplayer config), or an online bundle with `multiplayer.config.json` and origin-scoped `connect-src` when `--multiplayer-endpoint` is given | `--assets-dir`, `--multiplayer-endpoint`, `--force` |
| `ios` | Unsigned ARM64 CMake and Xcode project (`NodeToolGameIOS`, iOS 16.4+), staged assets, SHA-256 `content-manifest.json`, `bundle.json`, and `THIRD_PARTY_NOTICES.txt` (zero embedded signing credentials) | `--assets-dir`, `--name`, `--identifier`, `--app-version`, `--multiplayer-endpoint`, `--require-tools`, `--force` |
| `android` | Gradle and NDK `arm64-v8a` project (`libnodetool_game_android.so`) with debug APK and release AAB scripts reading keystore env vars only at release build time | `--assets-dir`, `--name`, `--identifier`, `--app-version`, `--multiplayer-endpoint`, `--require-tools`, `--force` |
| `server` | Linux dedicated `game-server` bundle (`Dockerfile`, `server-config.json`, staged content manifest, notices) in container source-build or `--server-binary` prebuilt mode | `--assets-dir`, `--build-dir`, `--server-binary`, `--require-tools`, `--force` |

### Browser WASM runtime and binary frame transfer

The `web` target compiles the portable C++ runtime (including `game_multiplayer_client`, without Qt, pthreads, or device audio) using the Emscripten version pinned in `native/game/browser/emsdk.version` (`6.0.13`).

- **Binary frame transfer (`NGBF` / `NGBI` v1).** Hot-path worker ticks exchange little-endian binary buffers instead of per-tick JSON: `NGBF` frames (`0x4642474E`, 304-byte header plus 15 section descriptors, interned string table, and typed arrays for transforms, entities, particles, HUD, events, music, queries, and logs) and `NGBI` tick inputs (`0x4942474E`, 72-byte header, 64 KiB cap). The worker validates every slice against `HEAPU8`, copies frames into a bounded `BinaryFrameBufferPool` of transferable `ArrayBuffer`s, and skips visual frames when the pool is empty without stalling simulation or dropping audio or save side effects. Online browser sessions pass NGMP v1 WebSocket packets through `_ng_push_packet` and `_ng_pop_packet`.
- **Hosting contract.** Serve the complete exported directory over HTTPS or `localhost` HTTP. Browsers need WebAssembly, module workers, WebGL2, and secure-context Web Crypto for asset digest checks (`file://` URLs fail). Keep all files listed in `bundle.json` together, preserve the page's Content Security Policy (`wasm-unsafe-eval`, same-origin workers and fetches, `blob:` URLs for decoded media), and stay within the browser export caps (4,096 assets, 64 MiB per asset, 256 MiB total). Append `?benchmark=1` for synchronized frame timing or `?record=1` for bounded replay input recording.

### Platform verification status

Current qualification state from `native/game/docs/MULTIPLAYER_QUALIFICATION.md`:

| Platform / target | Status | Verified scope and gaps |
|---|---|---|
| macOS ARM64 desktop (`game-player`, `game-editor`, `game-server`) | Partially verified | Headless CTest, Metal render/viewport/profile suites, `game-player --server`, and `game-editor` local multiplayer pass. Sustained 15-minute GPU soak is unverified. |
| Linux desktop (`Qt 6.12` Vulkan/OpenGL + Xvfb) | Unverified locally | `.github/workflows/native-game.yml` defines Linux CI jobs for player, Vulkan GPU validation, editor, delivery, and offline browser checks. Local Linux multiplayer qualification and hardware frame-time budgets remain unverified (software Vulkan proves rendering correctness only). |
| Windows desktop (`Qt 6.12` D3D11/D3D12/Vulkan) | Unverified | Not yet qualified on a native Windows host. |
| Browser WASM (Chromium, Firefox, Safari) | Unverified | C++ bridge tests, binary frame transfer, 3-way `luau-wasm-parity.mjs`, and Node loopback `game-server` join pass, and Linux CI checks offline static browser exports in Chromium. Live multiplayer WebGL2 browser runs across Chromium, Firefox, and Safari plus cold-cache startup measurements remain unverified. |
| Linux dedicated server (`game-server` + Docker) | Unverified on Linux | Loopback `game-server` verified on macOS ARM64. Linux ELF execution, Docker runtime, and 15-minute sustained server load remain unverified. |
| iOS and iPadOS (`NodeToolGameIOS`, `GAME_LUAU_CODEGEN=OFF`) | Prototype / unverified | ARM64 simulator and unsigned device builds plus host ASan/UBSan adapter tests pass. `IosMetalHost::presentFrame()` currently renders a clear-color prototype pass only. Full 3D/2D scene rendering and physical iPhone/iPad runs are unverified. |
| Android (`libnodetool_game_android.so`, `arm64-v8a`, `GAME_LUAU_CODEGEN=OFF`) | Prototype / unverified | Host ASan/UBSan adapter tests, Vulkan 1.1 / GLES3 fallback policy tests, and Gradle/NDK export pass. `AndroidGraphicsHost` uses `DefaultPrototypeSurface` without full Vulkan/GLES3 scene draws. Android NDK/Gradle compilation, APK/AAB builds, emulator, and physical devices are unverified. |

## Building and testing from source

Run the core headless check from the repository root (checks generated schemas and C++ types, boundary-only JSON, CMake layer boundaries, native game skills, builds headless targets with `-DGAME_BUILD_PLAYER=OFF -DGAME_BUILD_EDITOR=OFF`, and runs CTest):

```bash
node scripts/check-native-game.mjs
```

Run desktop player and editor checks with Qt `6.12` configured via `NODETOOL_GAME_QT_PREFIX` (or `CMAKE_PREFIX_PATH`):

```bash
# Desktop player and offscreen capture (builds into native/game/build-player)
NODETOOL_GAME_QT_PREFIX=/path/to/qt/6.12.0/<kit> node scripts/check-native-game-player.mjs

# Linux with Xvfb and Vulkan
NODETOOL_GAME_QT_PREFIX=/path/to/qt/6.12.0/gcc_64 \
  QSG_RHI_BACKEND=vulkan QT_QPA_PLATFORM=xcb \
  xvfb-run -a node scripts/check-native-game-player.mjs

# Desktop editor
NODETOOL_GAME_QT_PREFIX=/path/to/qt/6.12.0/<kit> node scripts/check-native-game-editor.mjs
```

Additional build and verification scripts:

- **Sanitizers:** configure a separate build directory with `-DGAME_SANITIZERS=ON` for ASan and UBSan.
- **GPU validation:** `node scripts/check-native-game-gpu-validation.mjs native/game/build-player` runs GPU render suites with Khronos Vulkan or Metal validation enabled.
- **Simulation benchmarks:** `node native/game/scripts/benchmark-suite.mjs native/game/build --enforce` checks scenario budgets and deterministic replay (`replayVerified: true`).
- **Browser WASM profile and Luau parity:** build with `node native/game/browser/build.mjs --sdk /path/to/emsdk --build-dir /tmp/game-wasm --output-dir packages/game-renderer/dist`, bundle the browser package with `npm run build:native-browser --workspace=packages/game-renderer`, then run `node scripts/check-native-game-browser.mjs` and `node native/game/tests/luau-wasm-parity.mjs --worker native/game/build/game-worker --wasm packages/game-renderer/dist/native-game.mjs`.
- **Mobile host checks:** see `native/game/ios/README.md` (`node native/game/ios/build-ios.mjs --target all --deps-root <deps>`) and `native/game/android/README.md` (`node native/game/android/build-android.mjs --check`).

## Failure modes

| Symptom or error | Cause and behavior | Fix |
|---|---|---|
| `SCRIPT_ERROR` mentioning Luau migration on open or validate | Document `scripts[]` entry omits `language` or sets `language: "js"`. Source bytes stay intact in the document, and execution refuses to run. | Port the script to Luau and set `language: "luau"`. |
| `SCRIPT_ERROR` on variable assignment or coroutine yield | Locked `_ENV` rejects undeclared globals, and hooks must stay synchronous. The tick rolls back atomically with zero staged commands published. | Declare variables with `local` and use `after`/`every` tick timers instead of yielding. |
| Transaction conflict error with `currentRevision` | `expectedRevision` no longer matches the document's current revision. The edit is not applied. | Read the latest document state, rebuild the operation against `currentRevision`, and retry. |
| `Direct TLS WebSocket (wss://) is not supported by game-player; use ws://` | `game-player --server` currently implements plain `ws://` WebSocket client transport only. | Connect over `ws://` on loopback or a private LAN/tunnel, or use a browser WASM export for `wss://`. |
| `JoinReject` (`DocumentDigestMismatch`, `AssetManifestMismatch`, `RoomFull`, `ProtocolVersionMismatch`, `BuildMismatch`) | Client content or protocol does not match the running `game-server`, or the match reached `--max-players`. | Distribute matching `game.json` and prepared assets, or raise `--max-players` up to the document capacity (max 16). |
| Export fails on existing output or missing browser runtime profile | Export refuses to overwrite an existing directory without `--force`, and `--target web` requires an installed WASM browser profile. Failed runs remove staging without altering the destination. | Pass `--force` to replace an existing directory, or build and install the browser WASM profile first. |
| Browser WASM export stalls or fails asset checks on `file://` | Module workers cannot load from `file://` and Web Crypto digest verification requires a secure origin. | Serve the exported directory over HTTPS or `http://localhost`. |
| CMake configure fails in `check-native-game-player.mjs` or `check-native-game-editor.mjs` | Qt `6.12` Quick and ShaderTools modules were not found. | Set `NODETOOL_GAME_QT_PREFIX` or `CMAKE_PREFIX_PATH` to your Qt `6.12` kit path. |

## Developer references

- Published docs: [Game Engine Overview](/game-engine/), [`nodetool game native` CLI](/cli#nodetool-game-native), [Publish and Export](/game-engine/publishing), [Game Engine Coverage](/game-engine/coverage), [Game Document Reference](/developer/game-documents), [Game Testing and Replay](/developer/game-testing), and [Game Player Delivery and Security](/developer/game-player-delivery).
- Repository specifications: [Native game runtime README](https://github.com/nodetool-ai/nodetool/blob/main/native/game/README.md), [Architecture](https://github.com/nodetool-ai/nodetool/blob/main/native/game/docs/ARCHITECTURE.md), [Component System](https://github.com/nodetool-ai/nodetool/blob/main/native/game/docs/COMPONENT_SYSTEM.md), [Rendering and Animation Design](https://github.com/nodetool-ai/nodetool/blob/main/native/game/docs/RENDERING_DESIGN.md), [NGMP v1 Protocol](https://github.com/nodetool-ai/nodetool/blob/main/native/game/docs/PROTOCOL.md), [Multiplayer Release Qualification](https://github.com/nodetool-ai/nodetool/blob/main/native/game/docs/MULTIPLAYER_QUALIFICATION.md), and [Quality, Testing, and Verification](https://github.com/nodetool-ai/nodetool/blob/main/native/game/docs/QUALITY_AND_TESTING.md).
