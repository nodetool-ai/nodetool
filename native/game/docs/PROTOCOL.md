# Native Game Binary Match Protocol (NGMP v1)

This specification defines the binary wire protocol exchanged between `game-server` and native or browser WASM clients. All multi-byte integers and IEEE-754 floating-point values are encoded in **little-endian** byte order.

Implementation: [Protocol.h](../src/network/Protocol.h), [Protocol.cpp](../src/network/Protocol.cpp).

## Framing and Transport Channels

NGMP packets travel as discrete binary messages (one NGMP packet per WebSocket binary frame).

| Channel | Value | Semantics |
|---|---|---|
| `ReliableOrdered` | `0` | Ordered, non-coalesced delivery for join handshake, acks, scene transitions, inputs, ping/pong, disconnect, and errors. |
| `ReplaceableState` | `1` | Ordered delivery with pre-send coalescing. Newer snapshots drop unsent queued snapshots for the same peer and append at the queue tail so packet sequence order and `ReliableOrdered` ordering are preserved. |

## Hard Limits

Both encoders and decoders enforce these bounds before allocating or applying state. Decoders reject any packet violating a limit, containing trailing bytes, non-finite floats (`NaN` or `Inf`), invalid enum values, or non-zero reserved header fields.

| Limit | Constant | Value |
|---|---|---|
| Fixed header size | `kHeaderBytes` | `28` bytes |
| Maximum packet size | `kMaxPacketBytes` | `262144` bytes (256 KiB) |
| Maximum payload size | `kMaxPayloadBytes` | `262116` bytes |
| Maximum UTF-8 string length | `kMaxStringBytes` | `256` bytes |
| Maximum protocol players | `kMaxPlayers` | `16` (default server room cap: `4`) |
| Maximum entities per snapshot | `kMaxEntitiesPerSnapshot` | `2048` |
| Maximum events per snapshot | `kMaxEventsPerSnapshot` | `256` |
| Maximum named actions per input | `kMaxActionsPerInput` | `32` |
| Maximum replicated props per entity | `kMaxEntityProps` | `32` |
| Maximum removed handles per delta | `kMaxDeltaRemovedEntities` | `2048` |
| Maximum per-peer receive queue | `kMaxPeerRecvQueueBytes` | `524288` bytes (512 KiB) |
| Maximum per-peer send queue | `kMaxPeerSendQueueBytes` | `1048576` bytes (1 MiB) |
| Maximum per-peer input queue depth | `kMaxPeerInputQueueDepth` | `64` frames |
| Maximum client input rate | `kMaxInputRatePerSecond` | `120` frames/s |

## Primitive Encodings

| Type | Width | Layout |
|---|---|---|
| `u8` | 1 B | Unsigned 8-bit integer |
| `u16` | 2 B | Little-endian unsigned 16-bit integer |
| `u32` | 4 B | Little-endian unsigned 32-bit integer |
| `u64` | 8 B | Little-endian unsigned 64-bit integer |
| `f32` | 4 B | Little-endian IEEE-754 binary32 (must satisfy `std::isfinite`) |
| `f64` | 8 B | Little-endian IEEE-754 binary64 (must satisfy `std::isfinite`) |
| `string` | `2 + N` B | `u16` byte length (`N <= 256`) followed by `N` UTF-8 bytes (no NUL terminator) |

## Fixed Packet Header (28 Bytes)

| Offset | Width | Type | Field | Contract |
|---|---|---|---|---|
| `0` | 4 B | `u8[4]` | `magic` | ASCII `'N','G','M','P'` (`0x504D474E` little-endian) |
| `4` | 2 B | `u16` | `version` | Protocol version. Must equal `1`. |
| `6` | 2 B | `u16` | `msgType` | Message type ID (`1..13`). |
| `8` | 2 B | `u16` | `flags` | Bit `0`: reliable (`0x0001`), Bit `1`: replaceable (`0x0002`). Unknown bits must be `0`. |
| `10` | 2 B | `u16` | `reserved` | Must be `0` in v1. |
| `12` | 4 B | `u32` | `payloadLength` | Exact payload byte length (`<= 262116`). Total packet size must equal `28 + payloadLength`. |
| `16` | 4 B | `u32` | `matchEpoch` | Monotonic scene/match epoch (`0` before join, `>= 1` after join). |
| `20` | 4 B | `u32` | `sequence` | Per-sender monotonic packet sequence number. |
| `24` | 4 B | `u32` | `tick` | Authoritative server tick or client target tick. |

## Message Types

| `msgType` | Name | Direction | Channel |
|---|---|---|---|
| `1` | `JoinRequest` | Client -> Server | `ReliableOrdered` |
| `2` | `JoinAccept` | Server -> Client | `ReliableOrdered` |
| `3` | `JoinReject` | Server -> Client | `ReliableOrdered` |
| `4` | `InputFrame` | Client -> Server | `ReliableOrdered` |
| `5` | `InputAck` | Server -> Client | `ReliableOrdered` |
| `6` | `SnapshotBaseline` | Server -> Client | `ReplaceableState` |
| `7` | `SnapshotDelta` | Server -> Client | `ReplaceableState` |
| `8` | `SnapshotAck` | Client -> Server | `ReliableOrdered` |
| `9` | `SceneTransition` | Server -> Client | `ReliableOrdered` |
| `10` | `Ping` | Client -> Server | `ReliableOrdered` |
| `11` | `Pong` | Server -> Client | `ReliableOrdered` |
| `12` | `Disconnect` | Bidirectional | `ReliableOrdered` |
| `13` | `Error` | Server -> Client | `ReliableOrdered` |

## Payload Schemas

### `1`: `JoinRequest`

| Field | Type | Constraints |
|---|---|---|
| `clientProtocolVersion` | `u16` | Client protocol version (`1`) |
| `buildIdentity` | `string` | Simulation build identifier |
| `documentDigest` | `string` | Canonical document SHA-256 hex digest |
| `assetManifestDigest` | `string` | Asset manifest SHA-256 hex digest |
| `requestedPlayerId` | `u32` | `0` for new join, prior ID for reconnect |
| `reconnectToken` | `string` | Empty for new join, server-issued token for reconnect |

### `2`: `JoinAccept`

| Field | Type | Constraints |
|---|---|---|
| `playerId` | `u32` | Server-assigned player ID (`>= 1`) |
| `spawnSlot` | `u16` | Assigned spawn slot (`0..maxPlayers-1`) |
| `tickRate` | `u16` | Server simulation tick rate in Hz (`1..240`; `Session`-backed dedicated servers run at `60`) |
| `snapshotRate` | `u16` | Snapshot broadcast rate in Hz (`1..tickRate`) |
| `maxPlayers` | `u16` | Active match capacity (`1..16`) |
| `matchEpoch` | `u32` | Current match epoch (`>= 1`) |
| `serverTick` | `u32` | Current authoritative server tick |
| `serverTimeMs` | `u64` | Server monotonic clock in milliseconds |
| `reconnectToken` | `string` | Opaque per-player resume token |
| `sceneId` | `string` | Active scene ID |

### `3`: `JoinReject`

| Field | Type | Constraints |
|---|---|---|
| `reason` | `u16` | `JoinRejectReason` (`1..8`) |
| `message` | `string` | Human-readable diagnostic (no private payloads) |

`JoinRejectReason`: `1` = `ProtocolVersionMismatch`, `2` = `BuildMismatch`, `3` = `DocumentDigestMismatch`, `4` = `AssetManifestMismatch`, `5` = `RoomFull`, `6` = `InvalidReconnectToken`, `7` = `ServerShuttingDown`, `8` = `InvalidRequest`.

### `4`: `InputFrame`

| Field | Type | Constraints |
|---|---|---|
| `playerId` | `u32` | Must match connection's server-assigned player ID |
| `inputSeq` | `u32` | Strictly increasing per-player input sequence (`>= 1`) |
| `move` | `f32[3]` | Movement vector `(x, y, z)`, finite |
| `look` | `f32[2]` | Look delta `(dx, dy)`, finite |
| `inputFlags` | `u8` | Bit `0`: `jump`, Bit `1`: `moveIs2D`. Unknown bits must be `0`. |
| `actionsBitmask` | `u32` | Fast bitmask for indexed input actions |
| `actionCount` | `u16` | `<= 32` |
| `actions[actionCount]` | `{ string name, u8 pressed }` | `pressed` must be `0` or `1` |

### `5`: `InputAck`

| Field | Type | Constraints |
|---|---|---|
| `playerId` | `u32` | Player ID |
| `ackedInputSeq` | `u32` | Highest input sequence applied by simulation |
| `serverTick` | `u32` | Authoritative tick where input was processed |

### `6`: `SnapshotBaseline`

| Field | Type | Constraints |
|---|---|---|
| `snapshotId` | `u32` | Monotonic snapshot sequence ID (`>= 1`) |
| `serverTick` | `u32` | Authoritative tick of this snapshot |
| `serverTimeMs` | `u64` | Server monotonic clock in milliseconds |
| `dimension` | `u8` | `2` (2D) or `3` (3D) |
| `score` | `f64` | Shared match score, finite |
| `sceneId` | `string` | Active scene ID |
| `rosterCount` | `u16` | `<= 16` |
| `roster[rosterCount]` | `ReplicatedPlayer` | See table below |
| `entityCount` | `u16` | `<= 2048` |
| `entities[entityCount]` | `ReplicatedEntity` | See table below |
| `eventCount` | `u16` | `<= 256` |
| `events[eventCount]` | `ReplicatedEvent` | See table below |

#### `ReplicatedPlayer`

| Field | Type | Constraints |
|---|---|---|
| `playerId` | `u32` | Player ID (`>= 1`) |
| `spawnSlot` | `u16` | Spawn slot index |
| `connectionState` | `u8` | `0` = `Connected`, `1` = `DisconnectedGrace`, `2` = `Spectating` |
| `lastProcessedInputSeq` | `u32` | Latest processed input sequence |
| `controlledEntityId` | `string` | Empty when spectating |
| `playerScore` | `f64` | Per-player score, finite |

#### `ReplicatedEntity`

| Field | Type | Constraints |
|---|---|---|
| `handle` | `u32` | Compact match-scoped entity handle |
| `generation` | `u32` | Handle generation counter |
| `ownerPlayerId` | `u32` | `0` when server-owned |
| `entityFlags` | `u8` | Bit `0`: `grounded`, Bit `1`: `sleeping`, Bit `2`: `hasVelocity`, Bit `3`: `hasAngularVelocity`, Bit `4`: `hasAnimation`, Bit `5`: `hasMotorState`. Unknown bits must be `0`. |
| `entityId` | `string` | Authored or runtime entity ID |
| `position` | `f32[3]` | World position `(x, y, z)`, finite |
| `rotation` | `f32[4]` | Orientation quaternion `(x, y, z, w)`, finite |
| `scale` | `f32[3]` | Scale `(x, y, z)`, finite |
| `linearVelocity` | `f32[3]` | Linear velocity `(vx, vy, vz)`, finite |
| `angularVelocity` | `f32[3]` | Angular velocity `(wx, wy, wz)`, finite |
| `platformVelocity` | `f32[3]` (optional) | Present only when `entityFlags` bit `5` (`hasMotorState`) is set, finite |
| `animation` | `string` | Active clip name (empty if none) |
| `animationTime` | `f32` | Playback time in seconds, finite |
| `propCount` | `u16` | `<= 32` |
| `props[propCount]` | `ReplicatedProp` | `{ string key, u8 kind (1=Bool, 2=Number, 3=String), value }` |

`ReplicatedProp` value layout: `kind == 1` writes `u8` (`0` or `1`); `kind == 2` writes `f64` (finite); `kind == 3` writes `string`.

#### `ReplicatedEvent`

| Field | Type | Constraints |
|---|---|---|
| `epoch` | `u32` | Match epoch |
| `tick` | `u32` | Tick where event fired |
| `ordinal` | `u16` | Per-tick deterministic event index |
| `kind` | `string` | Event kind |
| `entityId` | `string` | Source entity ID |
| `detail` | `string` | Bounded public event detail |
| `eventFlags` | `u8` | Bit `0`: `persistent` (active persistent effect re-synced in baselines and delta additions), Bit `1`: `persistentRemoved` (removes an active persistent effect in `SnapshotDelta`; requires Bit `0`). Unknown bits must be `0`. |

### `7`: `SnapshotDelta`

Defined in v1 for A6 delta replication.

| Field | Type | Constraints |
|---|---|---|
| `snapshotId` | `u32` | Monotonic snapshot ID (`>= 1`) |
| `baselineSnapshotId` | `u32` | Acknowledged baseline snapshot ID (`>= 1`) |
| `serverTick` | `u32` | Authoritative server tick |
| `serverTimeMs` | `u64` | Server monotonic clock in milliseconds |
| `dimension` | `u8` | `2` or `3` |
| `score` | `f64` | Shared match score, finite |
| `rosterCount` | `u16` | `<= 16` |
| `roster[rosterCount]` | `ReplicatedPlayer` | Updated roster entries |
| `changedEntityCount` | `u16` | `<= 2048` |
| `changedEntities[changedEntityCount]` | `ReplicatedEntity` | Newly spawned or full-replacement entities |
| `entityDeltaCount` | `u16` | `<= 2048` |
| `entityDeltas[entityDeltaCount]` | `ReplicatedEntityDelta` | Component-bitmask partial updates for existing entities |
| `removedCount` | `u16` | `<= 2048` |
| `removed[removedCount]` | `{ u32 handle, u32 generation }` | Despawned entity handles |
| `eventCount` | `u16` | `<= 256` |
| `events[eventCount]` | `ReplicatedEvent` | New transient events and persistent-effect additions or removals |

#### `ReplicatedEntityDelta`

| Field | Type | Constraints |
|---|---|---|
| `handle` | `u32` | Compact match-scoped entity handle |
| `generation` | `u32` | Handle generation counter |
| `changedMask` | `u16` | Bit `0`: transform (`position` + `rotation`), Bit `1`: `scale`, Bit `2`: `linearVelocity`, Bit `3`: `angularVelocity`, Bit `4`: `entityFlags` (+ `platformVelocity` if bit 5 set), Bit `5`: `animation` + `animationTime`, Bit `6`: `ownerPlayerId`, Bit `7`: `props`. Unknown bits must be `0`. |
| Conditional fields | — | Encoded in ascending bit order only for bits set in `changedMask`. |

### `8`: `SnapshotAck`

| Field | Type | Constraints |
|---|---|---|
| `snapshotId` | `u32` | Acknowledged snapshot ID (`0` requests a fresh `SnapshotBaseline` from the server) |
| `matchEpoch` | `u32` | Match epoch of the acknowledged snapshot or baseline request |

### `9`: `SceneTransition`

| Field | Type | Constraints |
|---|---|---|
| `newEpoch` | `u32` | Incremented match epoch |
| `serverTick` | `u32` | Tick when transition occurred |
| `sceneId` | `string` | Target scene ID |

### `10`: `Ping`

| Field | Type | Constraints |
|---|---|---|
| `clientSendMs` | `u64` | Client timestamp in milliseconds |

### `11`: `Pong`

| Field | Type | Constraints |
|---|---|---|
| `clientSendMs` | `u64` | Echoed client timestamp |
| `serverTimeMs` | `u64` | Server monotonic clock in milliseconds |

### `12`: `Disconnect`

| Field | Type | Constraints |
|---|---|---|
| `reason` | `u16` | `DisconnectReason` (`1..8`) |
| `message` | `string` | Reason description |

`DisconnectReason`: `1` = `ClientRequested`, `2` = `ServerShutdown`, `3` = `StalledPeer`, `4` = `ProtocolViolation`, `5` = `RateLimitExceeded`, `6` = `Timeout`, `7` = `Kicked`, `8` = `TransportError`.

### `13`: `Error`

| Field | Type | Constraints |
|---|---|---|
| `code` | `u16` | `ProtocolErrorCode` (`1..6`) |
| `message` | `string` | Error message |

`ProtocolErrorCode`: `1` = `BadHeader`, `2` = `UnsupportedVersion`, `3` = `InvalidPayload`, `4` = `RateLimited`, `5` = `UnauthorizedPlayer`, `6` = `InternalError`.

## Shared Byte Fixtures (Native / WASM Parity)

The canonical fixtures below are asserted byte-for-byte in [NetworkServerTest.cpp](../tests/NetworkServerTest.cpp).

### Fixture 1: `Ping` (36 bytes)

Header: `magic='NGMP'`, `version=1`, `msgType=10`, `flags=1`, `reserved=0`, `payloadLength=8`, `matchEpoch=1`, `sequence=7`, `tick=42`.
Payload: `clientSendMs=0x0102030405060708`.

```text
4e 47 4d 50  01 00  0a 00  01 00  00 00
08 00 00 00  01 00 00 00  07 00 00 00  2a 00 00 00
08 07 06 05 04 03 02 01
```

### Fixture 2: `InputFrame` (74 bytes)

Header: `magic='NGMP'`, `version=1`, `msgType=4`, `flags=1`, `reserved=0`, `payloadLength=46`, `matchEpoch=2`, `sequence=15`, `tick=120`.
Payload: `playerId=1`, `inputSeq=9`, `move=[1.0, 0.0, -0.5]`, `look=[0.25, -0.25]`, `inputFlags=0x01 (jump)`, `actionsBitmask=0x00000003`, `actions=[{"interact", 1}]`.

```text
4e 47 4d 50  01 00  04 00  01 00  00 00
2e 00 00 00  02 00 00 00  0f 00 00 00  78 00 00 00
01 00 00 00  09 00 00 00
00 00 80 3f  00 00 00 00  00 00 00 bf
00 00 80 3e  00 00 80 be
01  03 00 00 00  01 00
08 00  69 6e 74 65 72 61 63 74  01
```
