# Native game multiplayer implementation plan

The [design](../../native/game/docs/MULTIPLAYER.md) defines the proposed runtime contracts. Deliver a four-player physics playground on desktop, WASM, iOS or iPadOS, and Android against a Linux server. Keep existing single-player games playable throughout.

## Delivery order

Start with A1. A2, A3 and A4 can then proceed independently. A5 through A7 establish a playable network session. A8 can start after A4 while the transport work proceeds. Join these paths at A9. Do not wait for final packaging to test real devices.

| Milestone | Requires | Exit evidence |
|---|---|---|
| A1. Record baselines | Existing runtime | Repeatable fixture, input trace and machine-readable measurements |
| A2. Establish native mobile hosts | A1 | Same local game on an iPhone, iPad and Android device |
| A3. Bound browser frame transfer | A1 | WASM parity, transfer profile and static export test |
| A4. Separate player state | A1 | Independent movement, scripts and cameras in one headless world |
| A5. Run an authoritative match | A4 | Two clients join a headless server over loopback |
| A6. Replicate world state | A5 | Late join, despawn, scene transition and recovery tests |
| A7. Predict and reconcile movement | A6 | Recorded corrections under simulated network impairment |
| A8. Expand physical interactions | A4 | Material, motor, hinge and rollback fixtures |
| A9. Connect all targets | A2, A3, A7, A8 | Four different client platforms share one world |
| A10. Add editor and export workflows | A9 | Reproducible local multiplayer launch and installable outputs |
| A11. Qualify release | A10 | Device matrix, failure drills and measured budgets |

## A1. Record baselines

Build a small 3D scene with four spawn markers, a ramp, a moving platform, a crate, a sphere and a door. Initially use existing components and record unsupported interactions. Add a 2D fixture with two characters. Record input traces for simultaneous movement, opposing turns, jump edges and idle periods. Pin the document and asset digests in each report.

Measure simulation, frame extraction, encoding, worker transfer, rendering and peak memory separately. Record build flags, device, OS, browser, GPU backend and fixture digest. Use the [prior browser report](native-game-cpp-browser-bench.json) for its measurement method. Remeasure the current build. Software rendering only establishes correctness.

## A2. Establish native mobile hosts

Build [portable CMake targets](../../native/game/cmake/Portable.cmake) for Apple ARM64 and Android NDK ARM64. Exclude desktop tools and editor modules. Verify the interpreter path, bundled asset reads, QRhi surface creation, audio interruption and lifecycle callbacks. Use the same typed frame as desktop. Keep device services outside the simulation.

Install development builds on real devices. Walk, rotate the camera and jump with simultaneous touches. Rotate the device, background it, resume it and recreate the surface. Verify no stuck controls, duplicated audio, stale frames or accumulated simulation time. Record unsupported shader formats and packaging dependencies before choosing the final host integration.

## A3. Bound browser frame transfer

Extend [Bridge.cpp](../../native/game/src/browser/Bridge.cpp) and the [browser player](../../packages/game-renderer/src/native-cpp/player.ts) with the versioned binary frame path. Keep a test switch for the existing JSON route. Compare both routes on the same recorded inputs. Check transforms, camera, entity order, animation, HUD and event ordering. Include a heap growth case and a renderer that holds every available transfer buffer.

Build with the [pinned SDK](../../native/game/browser/emsdk.version). Exercise the [browser verification commands](../../native/game/README.md#browser-runtime-and-static-export) and [Luau parity test](../../native/game/tests/luau-wasm-parity.mjs). Verify that a static game starts with no multiplayer endpoint. Record compressed bytes, time to first controllable frame and allocations per tick. Retain the old route until the new one demonstrates equal behavior and lower transfer cost.

## A4. Separate player state

Add optional multiplayer fields to [native game schemas](../../packages/protocol/src/native-game.ts), regenerate the C++ types and extend document validation. Add roster and per-player input history to [Session](../../native/game/src/core/Session.h), including checkpoint, restore and failed-tick paths. Route owner input to the existing entity movement map. Separate per-player view state from shared simulation state.

Extend [3D session tests](../../native/game/tests/SessionTest.cpp) and [2D session tests](../../native/game/tests/Session2DTest.cpp). Two players move in opposite directions, jump on adjacent ticks and change cameras independently. Test an unowned character, duplicate slot assignment, script failure after a join and a restore while a button is held. Replay existing single-input fixtures unchanged.

## A5. Run an authoritative match

Add a Qt-free server executable, portable message codec, in-memory transport for tests and a WebSocket adapter. Run one match per process initially. Load a validated content bundle, accept direct joins, assign slots and process bounded input queues on the simulation thread. Start with full snapshots. Report tick cost, overload, queue depth and disconnect reasons without recording private payloads.

Specify the protocol in a checked-in table with field widths and maximum sizes. Round-trip identical fixtures through native and WASM builds. Reject an incompatible document, unsupported version, invalid input and a fifth player when the room is full. A stalled client must not delay the other client. Confirm that a failed tick publishes no state or effects.

## A6. Replicate world state

Add baseline acknowledgements and component deltas. Track entity generations, scene epochs, recipient visibility and event IDs. Keep network state separate from [local physics snapshots](../../native/game/src/core/RuntimeTypes.h). Measure bytes per message before introducing quantization.

Join after a crate moves. Drop a baseline in the in-memory transport, reuse a handle, change scenes and inject a delayed prior-scene update. Verify eventual convergence, no duplicate spawn or sound, and no private fields in another player's stream. Suspend a client both inside and beyond the reconnect window. Assert one roster entry on resume and one leave callback on expiry.

## A7. Predict and reconcile movement

Share a local movement function between prediction and authority. Track acknowledged input, bounded replay history, clock offset, correction distance and interpolation underruns. Exercise history exhaustion, teleport, ownership changes and reconnection. Stop replay at an epoch boundary.

Use a seeded transport simulator for delay, jitter, dropped state and reordering. Separately test WebSocket delivery stalls with an actual connection. Distinguish application message loss from retransmission delay. Capture the input sequence and server tick for every failed assertion. Decide whether unreliable datagrams are necessary from these results.

## A8. Expand physical interactions

Extend [World.cpp](../../native/game/src/physics/World.cpp), typed physics state, generated component metadata and editor properties in small changes. Implement materials and angular motion first, then the optional character motor, then hinge constraints. Keep legacy settings as defaults.

Compare rebound height and stopping distance on two materials. Test a spinning box, a fast sphere against a thin wall, a platform carrying a stationary character, and a door reaching its angular limit. Remove a hinge endpoint during a tick and force rollback. Compare the next successful step with an uninterrupted control run. Add angular velocity and motor state to replication before A9.

## A9. Connect all targets

Run the same build-compatible document on a desktop, a browser worker, an Apple mobile device and an Android device against one server. Repeat with iPadOS and a second browser. Have two players push the same crate while the others operate the door and ride the platform. Record all four views and the server trace.

Switch a phone between networks, suspend it, then resume. Verify that reconnection applies a fresh baseline, clears stale input and preserves the player's assignment within the grace period. Complete a scene transition while one client is suspended. Verify that changing graphics quality does not change server physics.

## A10. Add editor and export workflows

Extend [native export](../../packages/cli-game/src/commands/game-native-cpp.ts) with proposed targets `ios`, `android` and `server`. Keep `desktop`, `web` and the separate Expo workflow compatible. Generate Xcode and Gradle projects, a Linux server bundle and a container recipe. Check asset hashes, licenses, missing tools and output collisions. Build an archive, APK and AAB in configured packaging jobs. Never embed signing credentials.

Expose local multiplayer launch for two and four players through the editor host. Show ownership, authoritative tick, round-trip time, bandwidth and correction distance. Support a selectable impairment profile. Launch and stop twice. Verify that the host releases child processes, connections and temporary files even after one player crashes.

## A11. Qualify release

Use the following provisional budgets for the playground. Establish named reference hardware in A1 and record any revised target with its measurement and rationale. Run a 15-minute warmed session per device. Report percentiles and peak memory alongside averages. Use ten fresh browser navigations for startup.

| Measurement | Proposed acceptance criterion |
|---|---|
| Server | Sustain 60 ticks per second with p99 tick work below 16.7 ms and no growing backlog. |
| Client simulation | Keep p95 tick work below 4 ms on reference desktop and 8 ms on reference mobile. |
| Presentation | Keep p95 frame time at or below 16.7 ms on desktop and 33.3 ms on baseline mobile. Report thermal degradation separately. |
| Browser | Target at most 5 MiB compressed WASM and 15 MiB total initial transfer. Reach controllable play in under 6 seconds at p90 on 25 Mbps with 50 ms round-trip time and a cold cache. |
| Network | Start at 20 snapshots per second. Target average downstream traffic below 100 KiB/s per client including protocol overhead, excluding initial asset downloads. |
| Recovery | At 100 ms round-trip time, 20 ms jitter and 2% simulated state loss, show local motion on the next rendered frame. After motion stops and delivery recovers, converge within 5 cm and 2 degrees within one second. |
| Stress | At 200 ms round-trip time and 5% simulated state loss, require bounded queues, no duplicate gameplay events and recovery by baseline. |

Cover macOS, Windows and Linux players, a Linux server, Chromium, Firefox and Safari, and physical iPhone, iPad and Android devices. Include a lower-memory Android device. Record the actual backend, OS and hardware for each row. Mark unavailable combinations unverified. Run offline regression fixtures separately from the mixed-platform match.

Follow the [native verification rules](../../native/game/AGENTS.md#definition-of-done) and [repository checks](../../AGENTS.md#mandatory-post-change-verification) for implementation changes. Add each new fixture to affected-test selection. Preserve failure traces, benchmark reports and artifact digests with release evidence. Fall back to the existing offline player for legacy games. Reject incompatible multiplayer sessions explicitly.

## Decisions after the first release

Use measured bottlenecks to prioritize WebGPU, datagram transport, interest filtering and larger rooms. Evaluate vehicles, a second 2D physics backend and player-hosted games as separate projects. Each changes the compatibility or authority model and needs its own acceptance fixture.
