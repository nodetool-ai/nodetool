# Cross-platform multiplayer and physics design

This proposal extends the [native runtime](../README.md) with a dedicated server and native mobile players. The [implementation plan](../../../docs/plans/native-game-multiplayer.md) defines delivery order and release tests. The interfaces and budgets below are proposed.

## First playable game

Four people join the same physics playground from desktop, a browser, an iPhone or iPad, and an Android device. Each person controls one character and camera. They push a shared crate, roll a ball across different surfaces, ride a moving platform and open a hinged door. A player can background the app and rejoin without creating a duplicate character. The same document also runs offline.

The server decides which objects moved and which gameplay events occurred. Clients can render different levels of detail. A device dropping to 30 frames per second must still receive the same gameplay outcomes.

## Existing boundaries

[Session](../src/core/Session.h) accepts one [TickInput](../src/core/RuntimeTypes.h). [Session::stepTyped](../src/core/Session.cpp) computes one jump edge and assigns movement to multiple characters. [World.cpp](../src/physics/World.cpp) already consumes movement by entity ID and steps Jolt at 60 Hz. Split player state before changing the physics interface.

The [browser target](../browser/CMakeLists.txt) already compiles the portable C++ libraries for a worker. Its [bridge](../src/browser/Bridge.cpp) parses and serializes JSON. The [native export command](../../../packages/cli-game/src/commands/game-native-cpp.ts) supports desktop and web. The separate [Expo exporter](../../../packages/game-renderer/src/build-expo.ts) packages HTML. Preserve those workflows while adding native mobile projects.

## Runtime ownership

| Decision | Owner | Contract |
|---|---|---|
| D1 | Game document | Authors define spawn slots, physics materials, colliders, joints, replicated properties and input actions. Runtime player assignments stay out of the document. |
| D2 | Dedicated C++ server | One simulation thread owns each match, including its registry, Jolt world, Luau VM, gameplay clock and random state. A standalone host can run one match without Qt, a GPU or a NodeTool backend. |
| D3 | Portable client | Shared C++ code decodes state, predicts local movement and reconciles input. Each platform supplies transport, input, storage, lifecycle and presentation adapters. |
| D4 | Platform renderer | A renderer consumes immutable presentation data. GPU objects stay on its render thread. A change of match or scene clears pending frames, interpolation and picks. |
| D5 | Optional NodeTool services | Room discovery and admission map a participant to a match endpoint. Services stay outside the tick loop. Direct join is enough for the first release. |

Keep transport and platform dependencies outside [the portable libraries](../cmake/Portable.cmake). Native I/O callbacks enqueue bounded messages. The simulation drains them at tick boundaries. Publish completed frames through a mailbox or explicit buffer handoff. A slow renderer may drop an obsolete frame. It cannot stall the simulation or discard a gameplay event.

## Player and script model

Introduce a match roster keyed by PlayerId. A roster entry carries a spawn slot, controlled entity, previous input, last processed sequence, connection state and reconnect deadline. A connection can submit input only for its server-assigned player. A player may spectate without a controlled entity. Game resource IDs retain their existing representation. Compact entity handles exist only within a match.

The multiplayer step consumes one input per active player, ordered by player ID. Resolve ownership before building the existing entity movement map. Compute jump and action edges per player. Treat look deltas as impulses and never repeat them. Hold missing continuous movement for at most three ticks, then use neutral input. Reject duplicate or stale sequences. A new connection starts with neutral history.

Keep the single-input API and its existing behavior for legacy documents, including games that intentionally drive several entities together. A document opting into multiplayer must declare unambiguous spawn slots. In offline play the first local player uses the same slot contract. Resolve the camera and private HUD per viewer. Keep shared score separate from player scores.

Extend the [protocol schemas](../../../packages/protocol/src/native-game.ts) and regenerate typed C++ definitions. Expose join, leave, resume and owner input to server Luau through the existing deferred command pipeline. Preserve [tick ordering and destruction rules](ARCHITECTURE.md). Run gameplay scripts once on the authority. Prediction replays only the movement controller. Declare replicated script values by type, audience and size. Keep private script state, save payloads and timers on the server.

## Match protocol

Use binary messages over a secure WebSocket for the first cross-platform path. A browser worker passes packet bytes into WASM. Native clients implement the same message contract. Keep a reliable ordered channel for lifecycle messages and a replaceable state queue for snapshots. WebSocket delivers ordered bytes, so an older message can delay newer ones after transmission. Coalesce obsolete snapshots before sending. Measure that delay before selecting a datagram transport.

Each packet carries protocol version, message type, payload length, match epoch, sequence and tick. Specify little-endian numeric fields and fixed widths in a versioned codec with shared byte fixtures. Reject unsupported versions, invalid lengths and nonfinite numbers before applying a message. Bound queue bytes, input rate, entity count and decoded payload size. Disconnect a persistently stalled peer without delaying others.

| Phase | Exchange | Result |
|---|---|---|
| Join | Client offers protocol, simulation build compatibility, document and asset digests. Server assigns player, epoch and clock. | Fail visibly on incompatible content before spawning. |
| Baseline | Server sends the active scene, roster, relevant entities and current properties. Client acknowledges the snapshot ID after applying it. | Begin deltas only after acknowledgement. |
| Play | Client submits sequenced movement, look and actions. Server acknowledges processed inputs in snapshots. | Apply input once. Clients cannot assign transforms, scores or ownership. |
| Replicate | Server sends spawn, ownership, despawn and changed state relative to an acknowledged baseline. | Identify an entity by epoch, handle and generation. Ignore stale generations. A missing baseline requests a fresh one. |
| Transition | Server increments the epoch, discards old deltas and sends a new baseline. | Clear old input, events and presentation history before showing the new scene. |
| Resume | Server neutralizes input during absence and reserves the slot for a proposed 30 seconds. | Resume with a fresh baseline or join anew after expiry. Fire leave once on expiry. |

Start with a full relevant set for four players. Encode position, rotation, linear and angular velocity, sleep state, animation state and declared properties. Add quantization only with measured error bounds. Deduplicate transient effects by epoch, tick and event ordinal. Late joiners receive current persistent effects without replaying old sounds.

[SessionSnapshot](../src/core/RuntimeTypes.h) includes Jolt state bytes and private gameplay state. Keep it local for recovery. A network baseline must be independently decodable without restoring an entire Session. Extract replication data after a successful tick, before per-view rendering. Skip HUD layout, cosmetic particles and audio mixing on the server. Failed ticks publish nothing.

## Motion under latency

The server runs at 60 Hz and initially publishes every third tick. Clients estimate server time from timestamp exchanges. Render remote actors two snapshot intervals behind estimated server time, interpolate positions and rotations, and cap extrapolation at one interval. Freeze and request a baseline if the history becomes unusable.

Predict the local character against static collision and sampled moving platforms. Store a bounded history of input, controller state and platform motion. On acknowledgement, reset to authoritative state and replay remaining inputs. Smooth small visible corrections independently of collision. Snap on teleport, ownership change or an expired history window. Display shared rigid bodies from server snapshots. Avoid duplicate impulses when two players push the same body.

This model permits different floating-point results across devices. The first release requires convergence after correction. Whole-world deterministic lockstep and cross-platform restoration of raw Jolt bytes are outside scope.

## Physics and authoring

Use metres, kilograms and seconds for new 3D properties. Keep existing mass and movement defaults for older documents. Add reusable friction and restitution settings, per-body damping, angular velocity and continuous collision detection for selected fast bodies. Explicit mass takes precedence over density. Derive mass from density only for shapes with a defined volume. Validate ranges, references and supported shape combinations before opening a scene.

Add an opt-in character motor with acceleration, braking, air control, slope limits and platform velocity. Share its movement equations between server and prediction. The server alone resolves pushes and contact gameplay. Start constraints with a hinge and angular limits. Store anchors in body-local space, remove constraints before either body and restore them with their bodies on rollback. Test a failed tick immediately after a joint mutation.

Keep the existing swept AABB 2D world and support independent 2D player inputs. Evaluate a separate opt-in rigid-body 2D backend after the shared protocol works. Vehicles, articulated characters, destruction and fluid simulation are later extensions.

## Platform targets

| Target | Runtime and rendering | Delivery |
|---|---|---|
| Desktop | Existing C++ player and QRhi | Preserve desktop export on macOS, Windows and Linux. |
| Browser | Single-threaded WASM inside a module worker, existing WebGL2 renderer | Keep static offline-capable play independent of a game server. Add an explicit multiplayer endpoint to online exports. |
| iOS and iPadOS | Native ARM64 C++ with a lifecycle adapter and QRhi Metal prototype | Generate an Xcode project with bundled assets and an archive path for signed builds. |
| Android | Native ARM64 C++ via NDK and a JNI adapter with QRhi Vulkan prototype | Generate a Gradle project, installable test APK and release AAB. Qualify GLES separately if needed. |
| Server | Headless C++ host on Linux | Ship a standalone binary and a container with the same content manifest. |

### Browser frame transfer

Keep JSON for document admission and diagnostics. Add a versioned binary interface for input, packets and frame output. Publish offsets, lengths, strides, counts and a frame sequence. Validate every range against the current heap. A borrowed view expires on the next engine call or memory growth. Copy the completed frame into a pooled transferable buffer before handing it to the main thread. Return buffers after use. Skip a visual frame when the pool is empty.

Load collision data and essential assets first. Defer optional textures and distant models. Include content digests in cache keys and release decoded staging bytes after upload. Preserve the [browser export contract](../README.md#browser-runtime-and-static-export) for offline games. Online exports declare their permitted connection endpoint. Defer shared memory, WebGPU and separate lightweight builds until profiles justify them.

### Device lifecycle

Map touch, keyboard and controllers to the same actions. Support safe areas, orientation changes, simultaneous movement and camera gestures, and cancellation of held touches. On suspension, clear input, pause offline time, release audio focus and stop presenting. Online matches continue on the server. On resume, rebuild lost GPU resources, restore audio when allowed and request current match state. Never simulate the full suspended interval locally.

Validate QRhi and asset packaging on physical devices before committing to a mobile shell. Measure memory pressure, sustained frame time and thermal throttling. Reduce render resolution, shadows and cosmetic effects before changing gameplay. Keep signing credentials outside generated projects.

## Acceptance and scope

The [implementation plan](../../../docs/plans/native-game-multiplayer.md) defines the fixture, measurements and failure cases. The first release covers direct join, desktop, browser, native mobile and a dedicated server. Public matchmaking, player-host migration, persistent worlds, storefront submission and large-room capacity are separate decisions.
