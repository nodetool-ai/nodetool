#pragma once
// Thread affinity: stateless binary codec functions and POD message structs (no shared mutable state).
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace nodetool::game::net {

// 'NGMP' little-endian (bytes: 0x4E, 0x47, 0x4D, 0x50)
inline constexpr std::uint32_t kProtocolMagic = 0x504D474Eu;
inline constexpr std::uint16_t kProtocolVersion = 1u;

inline constexpr std::size_t kHeaderBytes = 28u;
inline constexpr std::size_t kMaxPacketBytes = 262144u; // 256 KiB
inline constexpr std::size_t kMaxPayloadBytes = kMaxPacketBytes - kHeaderBytes;
inline constexpr std::size_t kMaxStringBytes = 256u;
inline constexpr std::size_t kMaxPlayers = 16u;
inline constexpr std::size_t kMaxEntitiesPerSnapshot = 2048u;
inline constexpr std::size_t kMaxEventsPerSnapshot = 256u;
inline constexpr std::size_t kMaxActionsPerInput = 32u;
inline constexpr std::size_t kMaxEntityProps = 32u;
inline constexpr std::size_t kMaxDeltaRemovedEntities = 2048u;
inline constexpr std::size_t kMaxPeerRecvQueueBytes = 512u * 1024u;
inline constexpr std::size_t kMaxPeerSendQueueBytes = 1024u * 1024u;
inline constexpr std::size_t kMaxPeerInputQueueDepth = 64u;
inline constexpr std::uint32_t kMaxInputRatePerSecond = 120u;

inline constexpr std::uint16_t kPacketFlagReliable = 1u << 0u;
inline constexpr std::uint16_t kPacketFlagReplaceable = 1u << 1u;
inline constexpr std::uint16_t kPacketFlagsMask = kPacketFlagReliable | kPacketFlagReplaceable;

inline constexpr std::uint8_t kInputFlagJump = 1u << 0u;
inline constexpr std::uint8_t kInputFlagMoveIs2D = 1u << 1u;
inline constexpr std::uint8_t kInputFlagsMask = kInputFlagJump | kInputFlagMoveIs2D;

inline constexpr std::uint8_t kEntityFlagGrounded = 1u << 0u;
inline constexpr std::uint8_t kEntityFlagSleeping = 1u << 1u;
inline constexpr std::uint8_t kEntityFlagHasVelocity = 1u << 2u;
inline constexpr std::uint8_t kEntityFlagHasAngularVelocity = 1u << 3u;
inline constexpr std::uint8_t kEntityFlagHasAnimation = 1u << 4u;
inline constexpr std::uint8_t kEntityFlagHasMotorState = 1u << 5u;
inline constexpr std::uint8_t kEntityFlagsMask =
    kEntityFlagGrounded | kEntityFlagSleeping | kEntityFlagHasVelocity |
    kEntityFlagHasAngularVelocity | kEntityFlagHasAnimation | kEntityFlagHasMotorState;

inline constexpr std::uint8_t kEventFlagPersistent = 1u << 0u;
inline constexpr std::uint8_t kEventFlagPersistentRemoved = 1u << 1u;
inline constexpr std::uint8_t kEventFlagsMask =
    static_cast<std::uint8_t>(kEventFlagPersistent | kEventFlagPersistentRemoved);

inline constexpr std::uint16_t kDeltaMaskTransform = 1u << 0u;
inline constexpr std::uint16_t kDeltaMaskScale = 1u << 1u;
inline constexpr std::uint16_t kDeltaMaskLinearVelocity = 1u << 2u;
inline constexpr std::uint16_t kDeltaMaskAngularVelocity = 1u << 3u;
inline constexpr std::uint16_t kDeltaMaskFlagsAndMotor = 1u << 4u;
inline constexpr std::uint16_t kDeltaMaskAnimation = 1u << 5u;
inline constexpr std::uint16_t kDeltaMaskOwner = 1u << 6u;
inline constexpr std::uint16_t kDeltaMaskProps = 1u << 7u;
inline constexpr std::uint16_t kDeltaMaskAll =
    kDeltaMaskTransform | kDeltaMaskScale | kDeltaMaskLinearVelocity | kDeltaMaskAngularVelocity |
    kDeltaMaskFlagsAndMotor | kDeltaMaskAnimation | kDeltaMaskOwner | kDeltaMaskProps;

enum class MessageType : std::uint16_t {
  JoinRequest = 1,
  JoinAccept = 2,
  JoinReject = 3,
  InputFrame = 4,
  InputAck = 5,
  SnapshotBaseline = 6,
  SnapshotDelta = 7,
  SnapshotAck = 8,
  SceneTransition = 9,
  Ping = 10,
  Pong = 11,
  Disconnect = 12,
  Error = 13,
};

enum class JoinRejectReason : std::uint16_t {
  ProtocolVersionMismatch = 1,
  BuildMismatch = 2,
  DocumentDigestMismatch = 3,
  AssetManifestMismatch = 4,
  RoomFull = 5,
  InvalidReconnectToken = 6,
  ServerShuttingDown = 7,
  InvalidRequest = 8,
};

enum class DisconnectReason : std::uint16_t {
  ClientRequested = 1,
  ServerShutdown = 2,
  StalledPeer = 3,
  ProtocolViolation = 4,
  RateLimitExceeded = 5,
  Timeout = 6,
  Kicked = 7,
  TransportError = 8,
};

enum class ProtocolErrorCode : std::uint16_t {
  BadHeader = 1,
  UnsupportedVersion = 2,
  InvalidPayload = 3,
  RateLimited = 4,
  UnauthorizedPlayer = 5,
  InternalError = 6,
};

enum class PlayerConnectionState : std::uint8_t {
  Connected = 0,
  DisconnectedGrace = 1,
  Spectating = 2,
};

enum class ReplicatedPropKind : std::uint8_t {
  Bool = 1,
  Number = 2,
  String = 3,
};

struct PacketHeader {
  std::uint32_t magic = kProtocolMagic;
  std::uint16_t version = kProtocolVersion;
  MessageType msgType = MessageType::Ping;
  std::uint16_t flags = kPacketFlagReliable;
  std::uint16_t reserved = 0;
  std::uint32_t payloadLength = 0;
  std::uint32_t matchEpoch = 0;
  std::uint32_t sequence = 0;
  std::uint32_t tick = 0;
  bool operator==(const PacketHeader &) const = default;
};

struct JoinRequestMessage {
  std::uint16_t clientProtocolVersion = kProtocolVersion;
  std::string buildIdentity;
  std::string documentDigest;
  std::string assetManifestDigest;
  std::uint32_t requestedPlayerId = 0;
  std::string reconnectToken;
  bool operator==(const JoinRequestMessage &) const = default;
};

struct JoinAcceptMessage {
  std::uint32_t playerId = 0;
  std::uint16_t spawnSlot = 0;
  std::uint16_t tickRate = 60;
  std::uint16_t snapshotRate = 20;
  std::uint16_t maxPlayers = 4;
  std::uint32_t matchEpoch = 1;
  std::uint32_t serverTick = 0;
  std::uint64_t serverTimeMs = 0;
  std::string reconnectToken;
  std::string sceneId;
  bool operator==(const JoinAcceptMessage &) const = default;
};

struct JoinRejectMessage {
  JoinRejectReason reason = JoinRejectReason::InvalidRequest;
  std::string message;
  bool operator==(const JoinRejectMessage &) const = default;
};

struct ActionInput {
  std::string name;
  bool pressed = false;
  bool operator==(const ActionInput &) const = default;
};

struct InputFrameMessage {
  std::uint32_t playerId = 0;
  std::uint32_t inputSeq = 0;
  std::array<float, 3> move{0.0f, 0.0f, 0.0f};
  std::array<float, 2> look{0.0f, 0.0f};
  std::uint8_t inputFlags = 0;
  std::uint32_t actionsBitmask = 0;
  std::vector<ActionInput> actions;
  bool operator==(const InputFrameMessage &) const = default;
};

struct InputAckMessage {
  std::uint32_t playerId = 0;
  std::uint32_t ackedInputSeq = 0;
  std::uint32_t serverTick = 0;
  bool operator==(const InputAckMessage &) const = default;
};

struct ReplicatedProp {
  std::string key;
  ReplicatedPropKind kind = ReplicatedPropKind::Bool;
  bool boolValue = false;
  double numberValue = 0.0;
  std::string stringValue;
  bool operator==(const ReplicatedProp &) const = default;
};

struct ReplicatedPlayer {
  std::uint32_t playerId = 0;
  std::uint16_t spawnSlot = 0;
  PlayerConnectionState connectionState = PlayerConnectionState::Connected;
  std::uint32_t lastProcessedInputSeq = 0;
  std::string controlledEntityId;
  double playerScore = 0.0;
  bool operator==(const ReplicatedPlayer &) const = default;
};

struct ReplicatedEntity {
  std::uint32_t handle = 0;
  std::uint32_t generation = 0;
  std::uint32_t ownerPlayerId = 0;
  std::uint8_t entityFlags = 0;
  std::string entityId;
  std::array<float, 3> position{0.0f, 0.0f, 0.0f};
  std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> scale{1.0f, 1.0f, 1.0f};
  std::array<float, 3> linearVelocity{0.0f, 0.0f, 0.0f};
  std::array<float, 3> angularVelocity{0.0f, 0.0f, 0.0f};
  std::array<float, 3> platformVelocity{0.0f, 0.0f, 0.0f};
  std::string animation;
  float animationTime = 0.0f;
  std::vector<ReplicatedProp> props;
  bool operator==(const ReplicatedEntity &) const = default;
};

struct ReplicatedEntityDelta {
  std::uint32_t handle = 0;
  std::uint32_t generation = 0;
  std::uint16_t changedMask = 0;
  std::uint32_t ownerPlayerId = 0;
  std::uint8_t entityFlags = 0;
  std::array<float, 3> position{0.0f, 0.0f, 0.0f};
  std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> scale{1.0f, 1.0f, 1.0f};
  std::array<float, 3> linearVelocity{0.0f, 0.0f, 0.0f};
  std::array<float, 3> angularVelocity{0.0f, 0.0f, 0.0f};
  std::array<float, 3> platformVelocity{0.0f, 0.0f, 0.0f};
  std::string animation;
  float animationTime = 0.0f;
  std::vector<ReplicatedProp> props;
  bool operator==(const ReplicatedEntityDelta &) const = default;
};

struct ReplicatedEvent {
  std::uint32_t epoch = 0;
  std::uint32_t tick = 0;
  std::uint16_t ordinal = 0;
  std::string kind;
  std::string entityId;
  std::string detail;
  bool persistent = false;
  bool persistentRemoved = false;
  bool operator==(const ReplicatedEvent &) const = default;
};

struct EntityHandleGen {
  std::uint32_t handle = 0;
  std::uint32_t generation = 0;
  bool operator==(const EntityHandleGen &) const = default;
};

struct SnapshotBaselineMessage {
  std::uint32_t snapshotId = 0;
  std::uint32_t serverTick = 0;
  std::uint64_t serverTimeMs = 0;
  std::uint8_t dimension = 3;
  double score = 0.0;
  std::string sceneId;
  std::vector<ReplicatedPlayer> roster;
  std::vector<ReplicatedEntity> entities;
  std::vector<ReplicatedEvent> events;
  bool operator==(const SnapshotBaselineMessage &) const = default;
};

struct SnapshotDeltaMessage {
  std::uint32_t snapshotId = 0;
  std::uint32_t baselineSnapshotId = 0;
  std::uint32_t serverTick = 0;
  std::uint64_t serverTimeMs = 0;
  std::uint8_t dimension = 3;
  double score = 0.0;
  std::vector<ReplicatedPlayer> roster;
  std::vector<ReplicatedEntity> changedEntities;
  std::vector<ReplicatedEntityDelta> entityDeltas;
  std::vector<EntityHandleGen> removedEntities;
  std::vector<ReplicatedEvent> events;
  bool operator==(const SnapshotDeltaMessage &) const = default;
};

struct SnapshotAckMessage {
  std::uint32_t snapshotId = 0;
  std::uint32_t matchEpoch = 0;
  bool operator==(const SnapshotAckMessage &) const = default;
};

struct SceneTransitionMessage {
  std::uint32_t newEpoch = 0;
  std::uint32_t serverTick = 0;
  std::string sceneId;
  bool operator==(const SceneTransitionMessage &) const = default;
};

struct PingMessage {
  std::uint64_t clientSendMs = 0;
  bool operator==(const PingMessage &) const = default;
};

struct PongMessage {
  std::uint64_t clientSendMs = 0;
  std::uint64_t serverTimeMs = 0;
  bool operator==(const PongMessage &) const = default;
};

struct DisconnectMessage {
  DisconnectReason reason = DisconnectReason::ClientRequested;
  std::string message;
  bool operator==(const DisconnectMessage &) const = default;
};

struct ErrorMessage {
  ProtocolErrorCode code = ProtocolErrorCode::InvalidPayload;
  std::string message;
  bool operator==(const ErrorMessage &) const = default;
};

using PacketPayload = std::variant<JoinRequestMessage, JoinAcceptMessage, JoinRejectMessage,
                                   InputFrameMessage, InputAckMessage, SnapshotBaselineMessage,
                                   SnapshotDeltaMessage, SnapshotAckMessage, SceneTransitionMessage,
                                   PingMessage, PongMessage, DisconnectMessage, ErrorMessage>;

struct Packet {
  PacketHeader header;
  PacketPayload payload = PingMessage{};
  bool operator==(const Packet &) const = default;
};

struct DecodeResult {
  std::optional<Packet> packet;
  ProtocolErrorCode errorCode = ProtocolErrorCode::InvalidPayload;
  std::string errorMessage;
  bool ok() const noexcept { return packet.has_value(); }
};

// Returns the MessageType matching the active variant alternative.
MessageType messageTypeOf(const PacketPayload &payload) noexcept;

// Encodes a Packet into a little-endian NGMP v1 byte vector.
// Populates header magic, version, msgType, reserved=0, and payloadLength automatically.
// Throws nodetool::game::Error on non-finite floats, invalid enum values, or budget overruns.
std::vector<std::uint8_t> encodePacket(const Packet &packet);

// Decodes and strictly validates an NGMP v1 byte buffer.
// Rejects malformed wire data via DecodeResult without throwing protocol exceptions.
DecodeResult decodePacket(std::span<const std::uint8_t> bytes);

// Human-readable enum label helpers for structured telemetry & diagnostics.
std::string_view disconnectReasonName(DisconnectReason reason) noexcept;
std::string_view joinRejectReasonName(JoinRejectReason reason) noexcept;
std::string_view protocolErrorCodeName(ProtocolErrorCode code) noexcept;

} // namespace nodetool::game::net
