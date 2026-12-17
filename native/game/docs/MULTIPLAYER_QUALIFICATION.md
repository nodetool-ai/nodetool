# Native Game Multiplayer Release Qualification

This report records the Milestone A11 qualification state for the native C++ multiplayer runtime (`engine: native-cpp-1`), comparing provisional A11 release budgets against measured workspace results and marking every unavailable hardware, browser, or toolchain target **Unverified**.

Related documents:

- [Binary Match Protocol (NGMP v1)](PROTOCOL.md)
- [Native Game Architecture](ARCHITECTURE.md)
- [Quality, Testing, and Verification](QUALITY_AND_TESTING.md)
- [Native Game Runtime README](../README.md)

## Reference Hardware and Toolchain

| Component | Measured Host Configuration |
|---|---|
| Host hardware | Apple M4 Pro (ARM64), 12 logical CPUs, 24 GiB RAM |
| Host OS | macOS (`Darwin 27.0.0`, `arm64`) |
| C++ compiler | AppleClang `21.0.0` (`clang-2100.3.34.2`) |
| Desktop UI / GPU | Qt `6.12` with QRhi Metal backend |
| Apple mobile SDK | Xcode `27.0` (`Build 27A266a`, `iPhoneOS27.0.sdk`, `iPhoneSimulator27.0.sdk`) |
| WebAssembly SDK | Homebrew Emscripten `7.0.0-git` (pinned `6.0.13` in [browser/emsdk.version](../browser/emsdk.version) is absent on this host) |
| Script & test runtimes | Node.js `v24.22.1`, Python `3.11.13` |
| Absent toolchains / hardware | Android SDK/NDK/Gradle, Playwright browser shells (Chromium/Firefox/Safari), `xvfb-run`, Windows host, Linux host, physical iPhone/iPad/Android devices |

## Provisional Budgets vs Measured Results

All native C++ figures below were measured on the reference Apple M4 Pro host in `RelWithDebInfo` with Luau `0.748` (`GAME_LUAU_CODEGEN=ON` on desktop, `OFF` on iOS/WASM). Re-measure on target hardware before claiming release readiness on unverified platforms.

| Budget Area | Provisional Criterion | Measured Result (Reference Host) | Status | Measurement Command |
|---|---|---|---|---|
| Server 60 Hz tick | Sustain 60 Hz with p99 `< 16.7 ms` and no growing backlog | 300 ticks on `multiplayer-playground-full.json`: `avg = 0.273 ms`, `p95 = 0.329 ms`, `p99 = 0.639 ms`, `max = 0.917 ms`, `failedTicks = 0`, `overloadTicks = 0` | Pass on macOS ARM64. Linux server and 15-min sustained load **Unverified** | `./native/game/build/game-server --document native/game/benchmarks/multiplayer-playground-full.json --host 127.0.0.1 --port 0 --max-ticks 300 --telemetry-interval-ms 0` |
| Client simulation (desktop) | p95 `< 4 ms` on reference desktop | 3D A1 baseline (`multiplayer-playground.json`, 21 entities, 180 ticks): `p50 = 0.049 ms`, `p95 = 0.056 ms`, `max = 0.139 ms`, peak RSS `36.7 MiB`, `replayVerified = true`, exact A1 `finalFrameDigest` parity (`6/6` in `baseline.test.mjs`). 3D full A4+A8 fixture (`multiplayer-playground-full.json`, 23 entities, 180 ticks): `p50 = 0.085 ms`, `p95 = 0.123 ms`, `max = 0.234 ms`, peak RSS `30.3 MiB`, `replayVerified = true`. 2D A1 baseline (`multiplayer-2d.json`, 11 entities): `p95 = 0.026 ms`, peak RSS `12.4 MiB`. Expanded 3D physics (`8` crates, `6` spheres, `2` compounds, hinge, ramp, platform, `4` chars, 600 ticks): `p50 = 0.0112 ms`, `p95 = 0.0177 ms`, `p99 = 0.0247 ms`, `max = 0.0309 ms`. All 5 `benchmark-suite.mjs --enforce` scenarios pass with `replayVerified = true`. | Pass on macOS ARM64 | `./native/game/build/game-bench native/game/benchmarks/multiplayer-playground.json --ticks 180 --warmup 30`, `./native/game/build/game-bench native/game/benchmarks/multiplayer-playground-full.json --ticks 180 --warmup 30`, `NATIVE_GAME_BUILD_DIR=native/game/build node --test native/game/tests/fixtures/multiplayer/baseline.test.mjs`, `./native/game/build/game-physics-expansion-tests`, `node native/game/scripts/benchmark-suite.mjs native/game/build --enforce` |
| Client simulation (mobile) | p95 `< 8 ms` on reference mobile | Not measured on physical mobile CPUs | **Unverified** (requires physical iPhone/iPad/Android hardware) | Run `IosAdapterTest` / `AndroidAdapterTest` and on-device profiler |
| Presentation (desktop & mobile) | `<= 16.7 ms` desktop p95, `<= 33.3 ms` baseline mobile p95. Report thermal degradation separately | Functional desktop GPU verification passes on Apple M4 Pro Metal (`RenderProfileTest` across `DesktopHigh`, `DesktopMedium`, `MobileBaseline`, `MobileLow`, `RenderTest`, `GameViewportTest`, and live `game-player --server ... --render-profile mobile-baseline --capture`). Mobile hosts currently run prototype presentation only (`IosMetalHost::presentFrame()` submits a clear-color pass without 3D/2D `NativeFrame` scene draws, and `AndroidGraphicsHost` defaults to `DefaultPrototypeSurface` without EGL/Vulkan scene draws). Sustained 15-min warmed frame times and mobile thermal throttling were not run. | **Unverified** (mobile scene rendering is **Prototype / Unverified**, and 15-min warmed GPU soak plus mobile thermal throttling were not measured) | `node native/game/scripts/benchmark.mjs native/game/build-player native/game/benchmarks/course.json --render --enforce` |
| Browser WASM size & transfer | `<= 5 MiB` compressed WASM, `<= 15 MiB` total initial transfer, `< 6 s` p90 cold cache on 25 Mbps / 50 ms RTT (10 navigations) | Post-A9 integrated build with `game_multiplayer_client` linked (Homebrew Emscripten `7.0.0-git`): `native-game.wasm` is `7,452,649 B` (`7.107 MiB`) raw, `1,900,101 B` (`1.812 MiB`) gzip-9, `1,248,635 B` (`1.191 MiB`) brotli (up from the pre-A9 A3 binary-frame baseline of `6,788,329 B` raw / `1.665 MiB` gzip / `1.101 MiB` brotli). `native-game.mjs` is `82,469 B` raw, `19,332 B` gzip-9. Binary `NGBF` v1 frame transfer over 120 ticks in Node cuts frame bytes by 37.0% in 3D (`13,736 B` vs `21,792 B`) and 42.1% in 2D (`7,304 B` vs `12,619 B`), with `0.889 ms` p95 (3D) and `0.373 ms` p95 (2D) step+transfer+decode. Live WASM joined `game-server` over loopback WebSocket (`21` entities decoded, `19,814 B/s` downstream). `luau-wasm-parity.mjs` passed (`numericTolerance: 0`). | WASM size passes on `7.0.0-git`. Pinned `6.0.13` build, total transfer with assets, and cold-cache browser p90 startup **Unverified** | `node native/game/browser/build.mjs --sdk <emsdk-6.0.13> --build-dir /tmp/game-wasm --output-dir <game-renderer-dist>`, `node scripts/check-native-game-browser.mjs`, `node native/game/tests/luau-wasm-parity.mjs` |
| Network downstream traffic | `< 100 KiB/s` average per client at 20 Hz snapshots | 4-player playground over 180 ticks (3.0 s at 60 Hz / 20 Hz snapshots): `avgDownstream = 26.903 KiB/s` per client (`avgBaseline = 1,805.750 B`, `avgDelta = 1,367.461 B`, `8` baselines, `243` deltas) | Pass | `./native/game/build/game-replication-tests` |
| Impairment recovery | At `100 ms` RTT, `20 ms` jitter, `2%` state loss: local motion on next rendered frame, `<= 5 cm` and `<= 2 deg` within 1 s after stop and delivery recovery | Local prediction moves on the next rendered frame. Post-recovery error `finalPosErr = 0.000 cm`, `finalRotErr = 0.000 deg`, `maxCorr = 0.228 m`, `p95Corr = 0.132 m` | Pass | `./native/game/build/game-replication-tests`, `./native/game/build/game-multiplayer-playground-tests` |
| Stress recovery | At `200 ms` RTT and `5%` state loss: bounded queues, `0` duplicate gameplay events, recovery by baseline | Prediction history and server send queue (`<= 1 MiB`) stayed bounded, `0` duplicate gameplay events, clean `SnapshotBaseline` recovery, and loopback WebSocket stall distinguished from packet loss without spurious baseline resets | Pass | `./native/game/build/game-replication-tests`, `./native/game/build/game-multiplayer-playground-tests` |

Historical pre-multiplayer A1 baseline metrics and pinned SHA-256 fixture digests live in [multiplayer-baseline-report.json](../benchmarks/multiplayer-baseline-report.json).

## Platform and Browser Compatibility Matrix

| Target | Graphics / Runtime Backend | Tested OS & Hardware | Qualification Status | Verified Scope / Missing Requirement |
|---|---|---|---|---|
| macOS desktop | Qt `6.12` QRhi Metal, ARM64 | macOS `Darwin 27.0.0`, Apple M4 Pro | Partially Verified | Headless simulation, Metal render suites (`RenderTest`, `GameViewportTest`, `RenderProfileTest`), `game-player --server`, and `game-editor-multiplayer-tests` pass. Sustained 15-min GPU soak **Unverified**. |
| Windows desktop | Qt `6.12` QRhi D3D11 / Vulkan | None | **Unverified** | No Windows host or MSVC toolchain on this runner. |
| Linux desktop | Qt `6.12` QRhi Vulkan / OpenGL + Xvfb | None locally (CI workflow defined) | **Unverified locally** | No Linux host or `xvfb-run` locally. Covered in `.github/workflows/native-game.yml` on Linux CI runners. |
| Linux dedicated server | Headless C++20 `game-server` (no Qt/GPU) + container | macOS ARM64 host only | **Unverified on Linux** | Loopback WebSocket `game-server` verified on macOS ARM64. Linux ELF build and Docker runtime execution require a Linux host and container daemon. |
| Browser — Chromium | Single-threaded WASM + Module Worker + WebGL2 | Node.js `v24.22.1` only | **Unverified** | C++ `BridgeTest`, TS `game-runtime`/`game-renderer` tests, and Homebrew `7.0.0-git` WASM build verified. Pinned `emsdk 6.0.13` and Playwright Chromium headless shell are absent on this host. |
| Browser — Firefox | Single-threaded WASM + Module Worker + WebGL2 | None | **Unverified** | Playwright Firefox browser binary absent on this host. |
| Browser — Safari | Single-threaded WASM + Module Worker + WebGL2 | None | **Unverified** | Safari/WebKit automated browser runner absent on this host. |
| iOS (iPhone) | ARM64 C++20 + UIKit / `CAMetalLayer` (prototype clear-color presentation) / `AVAudioSession`, `GAME_LUAU_CODEGEN=OFF` | Xcode `27.0` (`iPhoneOS27.0.sdk`, `iPhoneSimulator27.0.sdk`) on macOS host | Prototype / **Unverified** (Device and scene rendering **Unverified**) | ARM64 device and simulator static libs, `NodeToolGameIOS.app`, Xcode simulator build, and host ASan/UBSan `IosAdapterTest` pass. `IosMetalHost::presentFrame()` currently submits a prototype clear-color pass rather than full 3D/2D `NativeFrame` scene rendering. Full scene rendering, physical iPhone install, touch/controller latency, audio calls, memory pressure, and thermal runs remain unverified. |
| iPadOS (iPad) | Universal ARM64 iOS target (`NodeToolGameIOS`, prototype clear-color presentation) | Xcode `27.0` cross-compile only | Prototype / **Unverified** (Device and scene rendering **Unverified**) | Universal ARM64 build verified. `IosMetalHost::presentFrame()` runs prototype clear-color presentation only. Full scene rendering, physical iPad safe-area, orientation, sustained frame time, and thermal throttling remain unverified. |
| Android (mid-tier ARM64) | C++20 NDK + JNI + `AndroidGraphicsHost` (`DefaultPrototypeSurface`, Vulkan 1.1 policy target `arm64-v8a`) | macOS host adapter tests only | Prototype / **Unverified** (NDK, device, and scene rendering **Unverified**) | Host ASan/UBSan `AndroidAdapterTest` and `MultiplayerPlaygroundTest` Scenario 7 pass, and Gradle/NDK project + export checks pass. `AndroidJniBridge` currently installs `DefaultPrototypeSurface` (surface lifecycle validation without EGL/Vulkan scene rendering). Full Vulkan/GLES3 scene rendering, Android SDK/NDK/Gradle builds, emulator, and physical ARM64 device runs remain unverified. |
| Android (low-memory ARM64) | C++20 NDK + JNI + `AndroidGraphicsHost` (`DefaultPrototypeSurface`, GLES3 fallback `< 2048 MiB` RAM policy) | macOS host policy test only | Prototype / **Unverified** | `evaluateAndroidGraphicsPolicy` GLES3 fallback logic unit-tested on host. `AndroidGraphicsHost` uses `DefaultPrototypeSurface` when no external GPU `SurfaceFactory` is supplied. Real APK/AAB install, GLES3 scene rendering, and low-memory pressure require Android SDK/NDK and a physical low-memory Android device. |

## Failure Drills and Safety Checks

### Prerequisite Runtime Fixes

- **WorkerPool (`native/game/src/core/WorkerPool.{h,cpp}`)**: Verified inline/parallel external dispatch serialization under `callMutex_`, deadlock-free re-entrant worker dispatch, and thread cleanup on partial construction failure in `game-animation-tests` under standalone TSan (`-fsanitize=thread`) and ASan+UBSan (`-fsanitize=address,undefined`).
- **Transactional GPU upload batches (`native/game/src/render/ResourceUpdateBatchGuard.h`, `Scene3D.cpp`, `Scene2D.cpp`)**: Verified `UploadTransaction` releases unsubmitted `QRhiResourceUpdateBatch` objects and rolls back staged texture/mesh/surface cache markers on pre-submission failure in `game-render-tests` on `QRhi::Null` and Metal.
- **Viewport stale-frame clearing (`native/game/src/render/GameViewport.{h,cpp}`)**: Verified `GameViewportRenderer::synchronize()` clears `framePtr_` and stale session errors on mailbox disconnect, empty replacement, and epoch/scene transitions in `game-viewport-tests` on Metal.
- **Single-player 3D frame compatibility (`native/game/src/core/Session.{h,cpp}`, `native/game/src/server/MatchServer.cpp`)**: Stopped writing live physics `angularVelocity` back onto authored `NativeFrameEntity3D::body` in `Session::baseFrameTyped`, exposing live spin through `Session::angularVelocityTyped` for server replication instead. `baseline.test.mjs` passes `6/6` with exact A1 `finalFrameDigest` parity (`52fd309c...`).
- **Typed snapshot persistent music fidelity (`native/game/src/core/RuntimeTypes.h`, `native/game/src/core/Session.cpp`)**: Stored `SessionSnapshot::music` directly as `std::vector<schema::NativePresentationEvent>` instead of lossily round-tripping through `MusicVoiceState` (which dropped `entityId`, truncated `double` volume/position to `float`, and overwrote event `generation`). `game-bench` on `multiplayer-playground-full.json` passes with `replayVerified = true`, backed by bit-for-bit continuation assertions in `MultiplayerPlaygroundTest`.

### Ten-Scenario Multiplayer Playground Verification

`./native/game/build/game-multiplayer-playground-tests` exercises [multiplayer-playground-full.json](../benchmarks/multiplayer-playground-full.json) (passing in `RelWithDebInfo` and under ASan+UBSan):

1. Four clients join `game-server` over loopback WebSocket, a fifth client receives `RoomFull`, and owner-only replicated props do not leak to other peers.
2. Independent per-player movement, jump edges, per-player cameras, and private HUD payloads.
3. Two players cooperatively push a shared dynamic crate and observe replicated displacement.
4. One player rides the moving kinematic platform with inherited velocity while another swings the hinged door within its `[-pi/2, +pi/2]` angular limits.
5. Late joiner receives current world state and active persistent music without replaying historical transient sound effects, while receiving subsequent live sound effects.
6. Loopback WebSocket disconnect and reconnect within the 30-second grace window preserves one roster entry, delivers a fresh baseline, and invokes Luau `onPlayerResume`.
7. `AndroidPlatformAdapter` + `MultiplayerClient` suspend/resume clears held input, runs zero local catch-up ticks during suspension, rebuilds the graphics surface, requests a fresh baseline, and keeps the player slot.
8. Scene transition (`playground` -> `playground_b`) while a client is disconnected delivers an epoch-2 baseline on reconnect with zero stale entities from `playground`.
9. Network impairment recovery under `100 ms` RTT / `20 ms` jitter / `2%` loss and `200 ms` RTT / `20 ms` jitter / `5%` loss meets immediate local prediction, bounded queues, zero duplicate events, and `<= 5 cm` / `<= 2 deg` convergence within 1 second.
10. The same `multiplayer-playground-full.json` document runs offline via `Session::stepTyped` with crate physics, bit-for-bit checkpoint/restore continuation across generations, and scene transition, while the original A1 `multiplayer-playground.json` remains valid and preserves exact legacy `NativeFrame` output.

### Editor Local Multiplayer and Crash Recovery

`QT_QPA_PLATFORM=offscreen ./native/game/build-player/game-editor-multiplayer-tests` verifies:

- Two consecutive 2-player and two consecutive 4-player loopback launch/stop cycles with zero leaked child processes, zero open connections, and deleted temporary session directories.
- Real OS `SIGKILL` of a spawned child player process tears down `game-server`, sibling processes, WebSocket sockets, and the temporary session folder, then succeeds on immediate relaunch.
- Live `Mobile4G` impairment (`100 ms` RTT / `20 ms` jitter / `2%` drop) measurably raises reported RTT alongside `EditorController` authoring of `multiplayer.*` and `touchControls.*` settings.

### Static, Boundary, and Codegen Guards

| Guard | Command | Enforces |
|---|---|---|
| Editor I/O isolation | `python3 native/game/tests/check_editor_io.py` | Zero file or network classes outside `native/game/src/editor/host/` (empty allowlist) |
| Boundary-only JSON | `node native/game/scripts/check-no-internal-json.mjs` | Zero `nlohmann/json` includes or types in internal simulation, physics, replication, network, render, or binary-frame C++ files |
| CMake layer boundaries | `node native/game/scripts/check-layer-boundaries.mjs` | Acyclic CMake target DAG, lower-layer JSON/Qt/VM isolation, `World.cpp` `-fno-rtti` |
| Protocol codegen & schemas | `npm --workspace @nodetool-ai/protocol run check:native-game-schema` and `check:native-game-cpp` | Checked-in JSON schemas and generated C++ headers match Zod sources |
| Docs & skill links | `npm run check:agents-docs` and `node scripts/check-native-game-skills.mjs` | Reachable `AGENTS.md` files, valid Markdown links/anchors, repo paths, and `nodetool game` subcommands |
| Export credential hygiene | `npm --workspace @nodetool-ai/cli-game run test -- game-native-export.test.ts` | Zero embedded signing credentials or team IDs in generated `ios` and `android` exports, with collision and license checks enforced |

### Affected-Test Selection

`scripts/native-ci-test-selection.mjs` delegates directly to `scripts/test-affected-native.mjs`, which reads CMake File API (`codemodel-v2`, `cmakeFiles-v1`), `ctest --show-only=json-v1`, and compiler depfiles (`ninja -t deps` / `*.o.d`). No hardcoded directory list is required:

- Changes under `native/game/src/{network,replication,multiplayer,server,platform/android}` map directly to `native-game-network`, `native-game-replication`, `native-game-bridge`, `native-game-multiplayer-playground`, `native-game-render-profile`, and `native-game-editor-multiplayer`.
- Changes under `native/game/src/platform/ios/` (compiled by the standalone `native/game/ios/CMakeLists.txt` project) fall back to running all `native/game` tests rather than skipping.
- `NATIVE_GAME_BUILD_DIR=native/game/build node --test native/game/tests/fixtures/multiplayer/baseline.test.mjs` passes `6/6` with exact A1 `finalFrameDigest` parity in both 3D (`52fd309c...`) and 2D (`1dfb8f9c...`).

## Remaining Limitations and Unverified Targets

- **Mobile scene rendering (Prototype / Unverified)**: Both native mobile hosts currently run prototype frame presentation rather than full 3D/2D `NativeFrame` scene rendering. `AndroidGraphicsHost` defaults to `DefaultPrototypeSurface` when no external Vulkan or GLES3 `SurfaceFactory` is attached (validating surface lifecycle and dimensions without submitting GPU draws), and `IosMetalHost::presentFrame()` submits a clear-color Metal pass without encoding scene geometry, sprites, or UI.
- **Sustained 15-minute thermal and memory soaks**: Not executed on desktop or mobile. Peak RSS measurements are process high-water marks from short runs.
- **Physical mobile devices**: No physical iPhone, iPad, or Android device (including low-memory GLES3 Android hardware) was attached to this host.
- **Android NDK / Gradle builds**: Android SDK, NDK, and Gradle are absent on this host. `arm64-v8a` native compilation, `AAssetManager` packaging, APK/AAB builds, and Android emulator runs remain unverified.
- **Pinned Emscripten SDK (`6.0.13`)**: Absent on this host. WASM artifacts and parity were built with Homebrew Emscripten `7.0.0-git`.
- **Browser cold-cache startup and multi-browser matrix**: Playwright Chromium, Firefox, and Safari browser binaries are absent on this host, leaving live WebGL2 browser rendering and 10-navigation cold-cache startup timing (`25 Mbps` / `50 ms` RTT) unverified locally.
- **Windows and Linux hosts**: Windows desktop, Linux desktop (`xvfb-run` + Vulkan/OpenGL), and Linux dedicated server ELF + Docker container runs were not executed on native hosts here.
