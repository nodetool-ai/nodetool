#include "network/Protocol.h"
#include "core/Error.h"
#include <bit>
#include <cmath>
#include <cstring>
#include <limits>
#include <type_traits>

namespace nodetool::game::net {
namespace {

class ByteWriter {
public:
  explicit ByteWriter(std::vector<std::uint8_t> &out) : out_(out) {}

  void writeU8(std::uint8_t value) {
    ensureBudget(1);
    out_.push_back(value);
  }

  void writeU16(std::uint16_t value) {
    ensureBudget(2);
    const unsigned v = value;
    out_.push_back(static_cast<std::uint8_t>(v & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((v >> 8u) & 0xFFu));
  }

  void writeU32(std::uint32_t value) {
    ensureBudget(4);
    out_.push_back(static_cast<std::uint8_t>(value & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((value >> 8u) & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((value >> 16u) & 0xFFu));
    out_.push_back(static_cast<std::uint8_t>((value >> 24u) & 0xFFu));
  }

  void writeU64(std::uint64_t value) {
    ensureBudget(8);
    for (unsigned shift = 0; shift < 64; shift += 8) {
      out_.push_back(static_cast<std::uint8_t>((value >> shift) & 0xFFu));
    }
  }

  void writeF32(float value, const char *field) {
    if (!std::isfinite(value)) {
      throw Error("validation_error", std::string("Non-finite f32 in ") + field);
    }
    writeU32(std::bit_cast<std::uint32_t>(value));
  }

  void writeF64(double value, const char *field) {
    if (!std::isfinite(value)) {
      throw Error("validation_error", std::string("Non-finite f64 in ") + field);
    }
    writeU64(std::bit_cast<std::uint64_t>(value));
  }

  void writeString(std::string_view text, const char *field) {
    if (text.size() > kMaxStringBytes) {
      throw Error("resource_limit", std::string("String exceeds kMaxStringBytes in ") + field);
    }
    writeU16(static_cast<std::uint16_t>(text.size()));
    ensureBudget(text.size());
    out_.insert(out_.end(), text.begin(), text.end());
  }

private:
  void ensureBudget(std::size_t extra) const {
    if (extra > kMaxPacketBytes || out_.size() > kMaxPacketBytes - extra) {
      throw Error("resource_limit", "Encoded NGMP packet exceeds kMaxPacketBytes");
    }
  }

  std::vector<std::uint8_t> &out_;
};

class ByteReader {
public:
  explicit ByteReader(std::span<const std::uint8_t> data) noexcept : data_(data) {}

  bool readU8(std::uint8_t &out) noexcept {
    if (remaining() < 1) {
      return false;
    }
    out = data_[offset_++];
    return true;
  }

  bool readU16(std::uint16_t &out) noexcept {
    if (remaining() < 2) {
      return false;
    }
    out = static_cast<std::uint16_t>(data_[offset_]) |
          static_cast<std::uint16_t>(static_cast<std::uint16_t>(data_[offset_ + 1]) << 8u);
    offset_ += 2;
    return true;
  }

  bool readU32(std::uint32_t &out) noexcept {
    if (remaining() < 4) {
      return false;
    }
    out = static_cast<std::uint32_t>(data_[offset_]) |
          (static_cast<std::uint32_t>(data_[offset_ + 1]) << 8u) |
          (static_cast<std::uint32_t>(data_[offset_ + 2]) << 16u) |
          (static_cast<std::uint32_t>(data_[offset_ + 3]) << 24u);
    offset_ += 4;
    return true;
  }

  bool readU64(std::uint64_t &out) noexcept {
    if (remaining() < 8) {
      return false;
    }
    std::uint64_t value = 0;
    for (unsigned i = 0; i < 8; ++i) {
      value |= static_cast<std::uint64_t>(data_[offset_ + i]) << (i * 8u);
    }
    offset_ += 8;
    out = value;
    return true;
  }

  bool readF32(float &out) noexcept {
    std::uint32_t bits = 0;
    if (!readU32(bits)) {
      return false;
    }
    const float value = std::bit_cast<float>(bits);
    if (!std::isfinite(value)) {
      return false;
    }
    out = value;
    return true;
  }

  bool readF64(double &out) noexcept {
    std::uint64_t bits = 0;
    if (!readU64(bits)) {
      return false;
    }
    const double value = std::bit_cast<double>(bits);
    if (!std::isfinite(value)) {
      return false;
    }
    out = value;
    return true;
  }

  bool readString(std::string &out) {
    std::uint16_t len = 0;
    if (!readU16(len) || len > kMaxStringBytes || remaining() < len) {
      return false;
    }
    out.assign(reinterpret_cast<const char *>(data_.data() + offset_), len);
    offset_ += len;
    return true;
  }

  std::size_t remaining() const noexcept { return data_.size() - offset_; }
  bool atEnd() const noexcept { return offset_ == data_.size(); }

private:
  std::span<const std::uint8_t> data_;
  std::size_t offset_ = 0;
};

bool isValidMessageType(std::uint16_t raw) noexcept {
  return raw >= static_cast<std::uint16_t>(MessageType::JoinRequest) &&
         raw <= static_cast<std::uint16_t>(MessageType::Error);
}

bool isValidJoinRejectReason(std::uint16_t raw) noexcept {
  return raw >= static_cast<std::uint16_t>(JoinRejectReason::ProtocolVersionMismatch) &&
         raw <= static_cast<std::uint16_t>(JoinRejectReason::InvalidRequest);
}

bool isValidDisconnectReason(std::uint16_t raw) noexcept {
  return raw >= static_cast<std::uint16_t>(DisconnectReason::ClientRequested) &&
         raw <= static_cast<std::uint16_t>(DisconnectReason::TransportError);
}

bool isValidProtocolErrorCode(std::uint16_t raw) noexcept {
  return raw >= static_cast<std::uint16_t>(ProtocolErrorCode::BadHeader) &&
         raw <= static_cast<std::uint16_t>(ProtocolErrorCode::InternalError);
}

bool isValidConnectionState(std::uint8_t raw) noexcept {
  return raw <= static_cast<std::uint8_t>(PlayerConnectionState::Spectating);
}

bool isValidPropKind(std::uint8_t raw) noexcept {
  return raw >= static_cast<std::uint8_t>(ReplicatedPropKind::Bool) &&
         raw <= static_cast<std::uint8_t>(ReplicatedPropKind::String);
}

void writeReplicatedPlayer(ByteWriter &w, const ReplicatedPlayer &p) {
  if (!isValidConnectionState(static_cast<std::uint8_t>(p.connectionState))) {
    throw Error("validation_error", "Invalid PlayerConnectionState");
  }
  w.writeU32(p.playerId);
  w.writeU16(p.spawnSlot);
  w.writeU8(static_cast<std::uint8_t>(p.connectionState));
  w.writeU32(p.lastProcessedInputSeq);
  w.writeString(p.controlledEntityId, "controlledEntityId");
  w.writeF64(p.playerScore, "playerScore");
}

bool readReplicatedPlayer(ByteReader &r, ReplicatedPlayer &p) {
  std::uint8_t stateRaw = 0;
  if (!r.readU32(p.playerId) || !r.readU16(p.spawnSlot) || !r.readU8(stateRaw) ||
      !isValidConnectionState(stateRaw) || !r.readU32(p.lastProcessedInputSeq) ||
      !r.readString(p.controlledEntityId) || !r.readF64(p.playerScore)) {
    return false;
  }
  p.connectionState = static_cast<PlayerConnectionState>(stateRaw);
  return true;
}

void writeReplicatedProps(ByteWriter &w, const std::vector<ReplicatedProp> &props) {
  if (props.size() > kMaxEntityProps) {
    throw Error("resource_limit", "Entity props exceed kMaxEntityProps");
  }
  w.writeU16(static_cast<std::uint16_t>(props.size()));
  for (const auto &prop : props) {
    const auto kindRaw = static_cast<std::uint8_t>(prop.kind);
    if (!isValidPropKind(kindRaw)) {
      throw Error("validation_error", "Invalid ReplicatedPropKind");
    }
    w.writeString(prop.key, "prop.key");
    w.writeU8(kindRaw);
    switch (prop.kind) {
    case ReplicatedPropKind::Bool:
      w.writeU8(prop.boolValue ? 1u : 0u);
      break;
    case ReplicatedPropKind::Number:
      w.writeF64(prop.numberValue, "prop.numberValue");
      break;
    case ReplicatedPropKind::String:
      w.writeString(prop.stringValue, "prop.stringValue");
      break;
    }
  }
}

bool readReplicatedProps(ByteReader &r, std::vector<ReplicatedProp> &props) {
  std::uint16_t propCount = 0;
  if (!r.readU16(propCount) || propCount > kMaxEntityProps) {
    return false;
  }
  props.clear();
  props.reserve(propCount);
  for (std::uint16_t i = 0; i < propCount; ++i) {
    ReplicatedProp prop;
    std::uint8_t kindRaw = 0;
    if (!r.readString(prop.key) || !r.readU8(kindRaw) || !isValidPropKind(kindRaw)) {
      return false;
    }
    prop.kind = static_cast<ReplicatedPropKind>(kindRaw);
    switch (prop.kind) {
    case ReplicatedPropKind::Bool: {
      std::uint8_t b = 0;
      if (!r.readU8(b) || b > 1u) {
        return false;
      }
      prop.boolValue = (b == 1u);
      break;
    }
    case ReplicatedPropKind::Number:
      if (!r.readF64(prop.numberValue)) {
        return false;
      }
      break;
    case ReplicatedPropKind::String:
      if (!r.readString(prop.stringValue)) {
        return false;
      }
      break;
    }
    props.push_back(std::move(prop));
  }
  return true;
}

void writeReplicatedEntity(ByteWriter &w, const ReplicatedEntity &e) {
  if ((static_cast<unsigned>(e.entityFlags) & ~static_cast<unsigned>(kEntityFlagsMask)) != 0u) {
    throw Error("validation_error", "Unknown bits in ReplicatedEntity::entityFlags");
  }
  w.writeU32(e.handle);
  w.writeU32(e.generation);
  w.writeU32(e.ownerPlayerId);
  w.writeU8(e.entityFlags);
  w.writeString(e.entityId, "entityId");
  for (float v : e.position) {
    w.writeF32(v, "position");
  }
  for (float v : e.rotation) {
    w.writeF32(v, "rotation");
  }
  for (float v : e.scale) {
    w.writeF32(v, "scale");
  }
  for (float v : e.linearVelocity) {
    w.writeF32(v, "linearVelocity");
  }
  for (float v : e.angularVelocity) {
    w.writeF32(v, "angularVelocity");
  }
  if ((e.entityFlags & kEntityFlagHasMotorState) != 0u) {
    for (float v : e.platformVelocity) {
      w.writeF32(v, "platformVelocity");
    }
  }
  w.writeString(e.animation, "animation");
  w.writeF32(e.animationTime, "animationTime");
  writeReplicatedProps(w, e.props);
}

bool readReplicatedEntity(ByteReader &r, ReplicatedEntity &e) {
  if (!r.readU32(e.handle) || !r.readU32(e.generation) || !r.readU32(e.ownerPlayerId) ||
      !r.readU8(e.entityFlags) ||
      (static_cast<unsigned>(e.entityFlags) & ~static_cast<unsigned>(kEntityFlagsMask)) != 0u ||
      !r.readString(e.entityId)) {
    return false;
  }
  for (float &v : e.position) {
    if (!r.readF32(v)) {
      return false;
    }
  }
  for (float &v : e.rotation) {
    if (!r.readF32(v)) {
      return false;
    }
  }
  for (float &v : e.scale) {
    if (!r.readF32(v)) {
      return false;
    }
  }
  for (float &v : e.linearVelocity) {
    if (!r.readF32(v)) {
      return false;
    }
  }
  for (float &v : e.angularVelocity) {
    if (!r.readF32(v)) {
      return false;
    }
  }
  e.platformVelocity = {0.0f, 0.0f, 0.0f};
  if ((e.entityFlags & kEntityFlagHasMotorState) != 0u) {
    for (float &v : e.platformVelocity) {
      if (!r.readF32(v)) {
        return false;
      }
    }
  }
  if (!r.readString(e.animation) || !r.readF32(e.animationTime)) {
    return false;
  }
  return readReplicatedProps(r, e.props);
}

void writeReplicatedEntityDelta(ByteWriter &w, const ReplicatedEntityDelta &d) {
  if ((static_cast<unsigned>(d.changedMask) & ~static_cast<unsigned>(kDeltaMaskAll)) != 0u) {
    throw Error("validation_error", "Unknown bits in ReplicatedEntityDelta::changedMask");
  }
  w.writeU32(d.handle);
  w.writeU32(d.generation);
  w.writeU16(d.changedMask);
  if ((d.changedMask & kDeltaMaskTransform) != 0u) {
    for (float v : d.position) {
      w.writeF32(v, "delta.position");
    }
    for (float v : d.rotation) {
      w.writeF32(v, "delta.rotation");
    }
  }
  if ((d.changedMask & kDeltaMaskScale) != 0u) {
    for (float v : d.scale) {
      w.writeF32(v, "delta.scale");
    }
  }
  if ((d.changedMask & kDeltaMaskLinearVelocity) != 0u) {
    for (float v : d.linearVelocity) {
      w.writeF32(v, "delta.linearVelocity");
    }
  }
  if ((d.changedMask & kDeltaMaskAngularVelocity) != 0u) {
    for (float v : d.angularVelocity) {
      w.writeF32(v, "delta.angularVelocity");
    }
  }
  if ((d.changedMask & kDeltaMaskFlagsAndMotor) != 0u) {
    if ((static_cast<unsigned>(d.entityFlags) & ~static_cast<unsigned>(kEntityFlagsMask)) != 0u) {
      throw Error("validation_error", "Unknown bits in ReplicatedEntityDelta::entityFlags");
    }
    w.writeU8(d.entityFlags);
    if ((d.entityFlags & kEntityFlagHasMotorState) != 0u) {
      for (float v : d.platformVelocity) {
        w.writeF32(v, "delta.platformVelocity");
      }
    }
  }
  if ((d.changedMask & kDeltaMaskAnimation) != 0u) {
    w.writeString(d.animation, "delta.animation");
    w.writeF32(d.animationTime, "delta.animationTime");
  }
  if ((d.changedMask & kDeltaMaskOwner) != 0u) {
    w.writeU32(d.ownerPlayerId);
  }
  if ((d.changedMask & kDeltaMaskProps) != 0u) {
    writeReplicatedProps(w, d.props);
  }
}

bool readReplicatedEntityDelta(ByteReader &r, ReplicatedEntityDelta &d) {
  if (!r.readU32(d.handle) || !r.readU32(d.generation) || !r.readU16(d.changedMask) ||
      (static_cast<unsigned>(d.changedMask) & ~static_cast<unsigned>(kDeltaMaskAll)) != 0u) {
    return false;
  }
  if ((d.changedMask & kDeltaMaskTransform) != 0u) {
    for (float &v : d.position) {
      if (!r.readF32(v)) {
        return false;
      }
    }
    for (float &v : d.rotation) {
      if (!r.readF32(v)) {
        return false;
      }
    }
  }
  if ((d.changedMask & kDeltaMaskScale) != 0u) {
    for (float &v : d.scale) {
      if (!r.readF32(v)) {
        return false;
      }
    }
  }
  if ((d.changedMask & kDeltaMaskLinearVelocity) != 0u) {
    for (float &v : d.linearVelocity) {
      if (!r.readF32(v)) {
        return false;
      }
    }
  }
  if ((d.changedMask & kDeltaMaskAngularVelocity) != 0u) {
    for (float &v : d.angularVelocity) {
      if (!r.readF32(v)) {
        return false;
      }
    }
  }
  if ((d.changedMask & kDeltaMaskFlagsAndMotor) != 0u) {
    if (!r.readU8(d.entityFlags) ||
        (static_cast<unsigned>(d.entityFlags) & ~static_cast<unsigned>(kEntityFlagsMask)) != 0u) {
      return false;
    }
    d.platformVelocity = {0.0f, 0.0f, 0.0f};
    if ((d.entityFlags & kEntityFlagHasMotorState) != 0u) {
      for (float &v : d.platformVelocity) {
        if (!r.readF32(v)) {
          return false;
        }
      }
    }
  }
  if ((d.changedMask & kDeltaMaskAnimation) != 0u) {
    if (!r.readString(d.animation) || !r.readF32(d.animationTime)) {
      return false;
    }
  }
  if ((d.changedMask & kDeltaMaskOwner) != 0u) {
    if (!r.readU32(d.ownerPlayerId)) {
      return false;
    }
  }
  if ((d.changedMask & kDeltaMaskProps) != 0u) {
    if (!readReplicatedProps(r, d.props)) {
      return false;
    }
  }
  return true;
}

void writeReplicatedEvent(ByteWriter &w, const ReplicatedEvent &ev) {
  if (ev.persistentRemoved && !ev.persistent) {
    throw Error("validation_error", "ReplicatedEvent persistentRemoved requires persistent flag");
  }
  w.writeU32(ev.epoch);
  w.writeU32(ev.tick);
  w.writeU16(ev.ordinal);
  w.writeString(ev.kind, "event.kind");
  w.writeString(ev.entityId, "event.entityId");
  w.writeString(ev.detail, "event.detail");
  std::uint8_t flags = 0u;
  if (ev.persistent) {
    flags |= kEventFlagPersistent;
  }
  if (ev.persistentRemoved) {
    flags |= kEventFlagPersistentRemoved;
  }
  w.writeU8(flags);
}

bool readReplicatedEvent(ByteReader &r, ReplicatedEvent &ev) {
  std::uint8_t flags = 0;
  if (!r.readU32(ev.epoch) || !r.readU32(ev.tick) || !r.readU16(ev.ordinal) ||
      !r.readString(ev.kind) || !r.readString(ev.entityId) || !r.readString(ev.detail) ||
      !r.readU8(flags) || (static_cast<unsigned>(flags) & ~static_cast<unsigned>(kEventFlagsMask)) != 0u) {
    return false;
  }
  ev.persistent = (flags & kEventFlagPersistent) != 0u;
  ev.persistentRemoved = (flags & kEventFlagPersistentRemoved) != 0u;
  if (ev.persistentRemoved && !ev.persistent) {
    return false;
  }
  return true;
}

DecodeResult fail(ProtocolErrorCode code, std::string message) noexcept {
  DecodeResult res;
  res.errorCode = code;
  res.errorMessage = std::move(message);
  return res;
}

} // namespace

MessageType messageTypeOf(const PacketPayload &payload) noexcept {
  if (std::holds_alternative<JoinRequestMessage>(payload)) {
    return MessageType::JoinRequest;
  }
  if (std::holds_alternative<JoinAcceptMessage>(payload)) {
    return MessageType::JoinAccept;
  }
  if (std::holds_alternative<JoinRejectMessage>(payload)) {
    return MessageType::JoinReject;
  }
  if (std::holds_alternative<InputFrameMessage>(payload)) {
    return MessageType::InputFrame;
  }
  if (std::holds_alternative<InputAckMessage>(payload)) {
    return MessageType::InputAck;
  }
  if (std::holds_alternative<SnapshotBaselineMessage>(payload)) {
    return MessageType::SnapshotBaseline;
  }
  if (std::holds_alternative<SnapshotDeltaMessage>(payload)) {
    return MessageType::SnapshotDelta;
  }
  if (std::holds_alternative<SnapshotAckMessage>(payload)) {
    return MessageType::SnapshotAck;
  }
  if (std::holds_alternative<SceneTransitionMessage>(payload)) {
    return MessageType::SceneTransition;
  }
  if (std::holds_alternative<PingMessage>(payload)) {
    return MessageType::Ping;
  }
  if (std::holds_alternative<PongMessage>(payload)) {
    return MessageType::Pong;
  }
  if (std::holds_alternative<DisconnectMessage>(payload)) {
    return MessageType::Disconnect;
  }
  return MessageType::Error;
}

std::vector<std::uint8_t> encodePacket(const Packet &packet) {
  if ((static_cast<unsigned>(packet.header.flags) & ~static_cast<unsigned>(kPacketFlagsMask)) !=
      0u) {
    throw Error("validation_error", "Unknown bits in PacketHeader::flags");
  }
  const MessageType msgType = messageTypeOf(packet.payload);

  std::vector<std::uint8_t> out;
  out.reserve(kHeaderBytes + 64);
  // Reserve 28-byte header slot; patch payloadLength once payload is written.
  out.resize(kHeaderBytes, 0);

  ByteWriter w(out);
  std::visit(
      [&](const auto &msg) {
        using T = std::decay_t<decltype(msg)>;
        if constexpr (std::is_same_v<T, JoinRequestMessage>) {
          w.writeU16(msg.clientProtocolVersion);
          w.writeString(msg.buildIdentity, "buildIdentity");
          w.writeString(msg.documentDigest, "documentDigest");
          w.writeString(msg.assetManifestDigest, "assetManifestDigest");
          w.writeU32(msg.requestedPlayerId);
          w.writeString(msg.reconnectToken, "reconnectToken");
        } else if constexpr (std::is_same_v<T, JoinAcceptMessage>) {
          if (msg.playerId == 0 || msg.tickRate == 0 || msg.tickRate > 240 ||
              msg.snapshotRate == 0 || msg.snapshotRate > msg.tickRate || msg.maxPlayers == 0 ||
              msg.maxPlayers > kMaxPlayers || msg.spawnSlot >= msg.maxPlayers ||
              msg.matchEpoch == 0) {
            throw Error("validation_error", "Invalid JoinAcceptMessage field bounds");
          }
          w.writeU32(msg.playerId);
          w.writeU16(msg.spawnSlot);
          w.writeU16(msg.tickRate);
          w.writeU16(msg.snapshotRate);
          w.writeU16(msg.maxPlayers);
          w.writeU32(msg.matchEpoch);
          w.writeU32(msg.serverTick);
          w.writeU64(msg.serverTimeMs);
          w.writeString(msg.reconnectToken, "reconnectToken");
          w.writeString(msg.sceneId, "sceneId");
        } else if constexpr (std::is_same_v<T, JoinRejectMessage>) {
          if (!isValidJoinRejectReason(static_cast<std::uint16_t>(msg.reason))) {
            throw Error("validation_error", "Invalid JoinRejectReason");
          }
          w.writeU16(static_cast<std::uint16_t>(msg.reason));
          w.writeString(msg.message, "message");
        } else if constexpr (std::is_same_v<T, InputFrameMessage>) {
          if ((static_cast<unsigned>(msg.inputFlags) & ~static_cast<unsigned>(kInputFlagsMask)) !=
              0u) {
            throw Error("validation_error", "Unknown bits in InputFrameMessage::inputFlags");
          }
          if (msg.actions.size() > kMaxActionsPerInput) {
            throw Error("resource_limit", "InputFrame actions exceed kMaxActionsPerInput");
          }
          w.writeU32(msg.playerId);
          w.writeU32(msg.inputSeq);
          for (float v : msg.move) {
            w.writeF32(v, "move");
          }
          for (float v : msg.look) {
            w.writeF32(v, "look");
          }
          w.writeU8(msg.inputFlags);
          w.writeU32(msg.actionsBitmask);
          w.writeU16(static_cast<std::uint16_t>(msg.actions.size()));
          for (const auto &action : msg.actions) {
            w.writeString(action.name, "action.name");
            w.writeU8(action.pressed ? 1u : 0u);
          }
        } else if constexpr (std::is_same_v<T, InputAckMessage>) {
          w.writeU32(msg.playerId);
          w.writeU32(msg.ackedInputSeq);
          w.writeU32(msg.serverTick);
        } else if constexpr (std::is_same_v<T, SnapshotBaselineMessage>) {
          if (msg.dimension != 2u && msg.dimension != 3u) {
            throw Error("validation_error", "SnapshotBaseline dimension must be 2 or 3");
          }
          if (msg.roster.size() > kMaxPlayers || msg.entities.size() > kMaxEntitiesPerSnapshot ||
              msg.events.size() > kMaxEventsPerSnapshot) {
            throw Error("resource_limit", "SnapshotBaseline exceeds array bounds");
          }
          w.writeU32(msg.snapshotId);
          w.writeU32(msg.serverTick);
          w.writeU64(msg.serverTimeMs);
          w.writeU8(msg.dimension);
          w.writeF64(msg.score, "score");
          w.writeString(msg.sceneId, "sceneId");
          w.writeU16(static_cast<std::uint16_t>(msg.roster.size()));
          for (const auto &player : msg.roster) {
            writeReplicatedPlayer(w, player);
          }
          w.writeU16(static_cast<std::uint16_t>(msg.entities.size()));
          for (const auto &entity : msg.entities) {
            writeReplicatedEntity(w, entity);
          }
          w.writeU16(static_cast<std::uint16_t>(msg.events.size()));
          for (const auto &ev : msg.events) {
            writeReplicatedEvent(w, ev);
          }
        } else if constexpr (std::is_same_v<T, SnapshotDeltaMessage>) {
          if (msg.dimension != 2u && msg.dimension != 3u) {
            throw Error("validation_error", "SnapshotDelta dimension must be 2 or 3");
          }
          if (msg.roster.size() > kMaxPlayers ||
              msg.changedEntities.size() > kMaxEntitiesPerSnapshot ||
              msg.entityDeltas.size() > kMaxEntitiesPerSnapshot ||
              msg.removedEntities.size() > kMaxDeltaRemovedEntities ||
              msg.events.size() > kMaxEventsPerSnapshot) {
            throw Error("resource_limit", "SnapshotDelta exceeds array bounds");
          }
          w.writeU32(msg.snapshotId);
          w.writeU32(msg.baselineSnapshotId);
          w.writeU32(msg.serverTick);
          w.writeU64(msg.serverTimeMs);
          w.writeU8(msg.dimension);
          w.writeF64(msg.score, "score");
          w.writeU16(static_cast<std::uint16_t>(msg.roster.size()));
          for (const auto &player : msg.roster) {
            writeReplicatedPlayer(w, player);
          }
          w.writeU16(static_cast<std::uint16_t>(msg.changedEntities.size()));
          for (const auto &entity : msg.changedEntities) {
            writeReplicatedEntity(w, entity);
          }
          w.writeU16(static_cast<std::uint16_t>(msg.entityDeltas.size()));
          for (const auto &delta : msg.entityDeltas) {
            writeReplicatedEntityDelta(w, delta);
          }
          w.writeU16(static_cast<std::uint16_t>(msg.removedEntities.size()));
          for (const auto &rem : msg.removedEntities) {
            w.writeU32(rem.handle);
            w.writeU32(rem.generation);
          }
          w.writeU16(static_cast<std::uint16_t>(msg.events.size()));
          for (const auto &ev : msg.events) {
            writeReplicatedEvent(w, ev);
          }
        } else if constexpr (std::is_same_v<T, SnapshotAckMessage>) {
          w.writeU32(msg.snapshotId);
          w.writeU32(msg.matchEpoch);
        } else if constexpr (std::is_same_v<T, SceneTransitionMessage>) {
          w.writeU32(msg.newEpoch);
          w.writeU32(msg.serverTick);
          w.writeString(msg.sceneId, "sceneId");
        } else if constexpr (std::is_same_v<T, PingMessage>) {
          w.writeU64(msg.clientSendMs);
        } else if constexpr (std::is_same_v<T, PongMessage>) {
          w.writeU64(msg.clientSendMs);
          w.writeU64(msg.serverTimeMs);
        } else if constexpr (std::is_same_v<T, DisconnectMessage>) {
          if (!isValidDisconnectReason(static_cast<std::uint16_t>(msg.reason))) {
            throw Error("validation_error", "Invalid DisconnectReason");
          }
          w.writeU16(static_cast<std::uint16_t>(msg.reason));
          w.writeString(msg.message, "message");
        } else if constexpr (std::is_same_v<T, ErrorMessage>) {
          if (!isValidProtocolErrorCode(static_cast<std::uint16_t>(msg.code))) {
            throw Error("validation_error", "Invalid ProtocolErrorCode");
          }
          w.writeU16(static_cast<std::uint16_t>(msg.code));
          w.writeString(msg.message, "message");
        }
      },
      packet.payload);

  const std::uint32_t payloadLength = static_cast<std::uint32_t>(out.size() - kHeaderBytes);
  std::vector<std::uint8_t> headerBytes;
  headerBytes.reserve(kHeaderBytes);
  ByteWriter hw(headerBytes);
  hw.writeU32(kProtocolMagic);
  hw.writeU16(kProtocolVersion);
  hw.writeU16(static_cast<std::uint16_t>(msgType));
  hw.writeU16(packet.header.flags);
  hw.writeU16(0u); // reserved must be 0 in v1
  hw.writeU32(payloadLength);
  hw.writeU32(packet.header.matchEpoch);
  hw.writeU32(packet.header.sequence);
  hw.writeU32(packet.header.tick);
  std::memcpy(out.data(), headerBytes.data(), kHeaderBytes);
  return out;
}

DecodeResult decodePacket(std::span<const std::uint8_t> bytes) {
  try {
    if (bytes.size() < kHeaderBytes) {
      return fail(ProtocolErrorCode::BadHeader, "Packet smaller than 28-byte NGMP header");
    }
    if (bytes.size() > kMaxPacketBytes) {
      return fail(ProtocolErrorCode::BadHeader, "Packet exceeds kMaxPacketBytes");
    }

    ByteReader r(bytes);
    Packet packet;
    std::uint16_t msgTypeRaw = 0;
    if (!r.readU32(packet.header.magic) || !r.readU16(packet.header.version) ||
        !r.readU16(msgTypeRaw) || !r.readU16(packet.header.flags) ||
        !r.readU16(packet.header.reserved) || !r.readU32(packet.header.payloadLength) ||
        !r.readU32(packet.header.matchEpoch) || !r.readU32(packet.header.sequence) ||
        !r.readU32(packet.header.tick)) {
      return fail(ProtocolErrorCode::BadHeader, "Failed to read NGMP header");
    }

    if (packet.header.magic != kProtocolMagic) {
      return fail(ProtocolErrorCode::BadHeader, "Invalid NGMP magic");
    }
    if (packet.header.version != kProtocolVersion) {
      return fail(ProtocolErrorCode::UnsupportedVersion, "Unsupported NGMP version");
    }
    if (!isValidMessageType(msgTypeRaw)) {
      return fail(ProtocolErrorCode::BadHeader, "Unknown NGMP message type");
    }
    if ((static_cast<unsigned>(packet.header.flags) & ~static_cast<unsigned>(kPacketFlagsMask)) !=
        0u) {
      return fail(ProtocolErrorCode::BadHeader, "Unknown NGMP header flags");
    }
    if (packet.header.reserved != 0) {
      return fail(ProtocolErrorCode::BadHeader, "Non-zero reserved header field");
    }
    if (packet.header.payloadLength > kMaxPayloadBytes ||
        bytes.size() != kHeaderBytes + static_cast<std::size_t>(packet.header.payloadLength)) {
      return fail(ProtocolErrorCode::BadHeader, "NGMP payloadLength mismatch");
    }

    packet.header.msgType = static_cast<MessageType>(msgTypeRaw);

    switch (packet.header.msgType) {
    case MessageType::JoinRequest: {
      JoinRequestMessage msg;
      if (!r.readU16(msg.clientProtocolVersion) || !r.readString(msg.buildIdentity) ||
          !r.readString(msg.documentDigest) || !r.readString(msg.assetManifestDigest) ||
          !r.readU32(msg.requestedPlayerId) || !r.readString(msg.reconnectToken)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed JoinRequest payload");
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::JoinAccept: {
      JoinAcceptMessage msg;
      if (!r.readU32(msg.playerId) || !r.readU16(msg.spawnSlot) || !r.readU16(msg.tickRate) ||
          !r.readU16(msg.snapshotRate) || !r.readU16(msg.maxPlayers) ||
          !r.readU32(msg.matchEpoch) || !r.readU32(msg.serverTick) ||
          !r.readU64(msg.serverTimeMs) || !r.readString(msg.reconnectToken) ||
          !r.readString(msg.sceneId)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed JoinAccept payload");
      }
      if (msg.playerId == 0 || msg.tickRate == 0 || msg.tickRate > 240 || msg.snapshotRate == 0 ||
          msg.snapshotRate > msg.tickRate || msg.maxPlayers == 0 || msg.maxPlayers > kMaxPlayers ||
          msg.spawnSlot >= msg.maxPlayers || msg.matchEpoch == 0) {
        return fail(ProtocolErrorCode::InvalidPayload, "JoinAccept bounds check failed");
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::JoinReject: {
      JoinRejectMessage msg;
      std::uint16_t reasonRaw = 0;
      if (!r.readU16(reasonRaw) || !isValidJoinRejectReason(reasonRaw) ||
          !r.readString(msg.message)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed JoinReject payload");
      }
      msg.reason = static_cast<JoinRejectReason>(reasonRaw);
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::InputFrame: {
      InputFrameMessage msg;
      if (!r.readU32(msg.playerId) || !r.readU32(msg.inputSeq)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed InputFrame header");
      }
      for (float &v : msg.move) {
        if (!r.readF32(v)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Non-finite or truncated InputFrame move");
        }
      }
      for (float &v : msg.look) {
        if (!r.readF32(v)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Non-finite or truncated InputFrame look");
        }
      }
      std::uint16_t actionCount = 0;
      if (!r.readU8(msg.inputFlags) ||
          (static_cast<unsigned>(msg.inputFlags) & ~static_cast<unsigned>(kInputFlagsMask)) != 0u ||
          !r.readU32(msg.actionsBitmask) || !r.readU16(actionCount) ||
          actionCount > kMaxActionsPerInput) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed InputFrame flags/actions");
      }
      msg.actions.reserve(actionCount);
      for (std::uint16_t i = 0; i < actionCount; ++i) {
        ActionInput act;
        std::uint8_t pressedRaw = 0;
        if (!r.readString(act.name) || !r.readU8(pressedRaw) || pressedRaw > 1u) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed InputFrame action entry");
        }
        act.pressed = (pressedRaw == 1u);
        msg.actions.push_back(std::move(act));
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::InputAck: {
      InputAckMessage msg;
      if (!r.readU32(msg.playerId) || !r.readU32(msg.ackedInputSeq) ||
          !r.readU32(msg.serverTick)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed InputAck payload");
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::SnapshotBaseline: {
      SnapshotBaselineMessage msg;
      if (!r.readU32(msg.snapshotId) || !r.readU32(msg.serverTick) ||
          !r.readU64(msg.serverTimeMs) || !r.readU8(msg.dimension) ||
          (msg.dimension != 2u && msg.dimension != 3u) || !r.readF64(msg.score) ||
          !r.readString(msg.sceneId)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotBaseline header");
      }
      std::uint16_t rosterCount = 0;
      if (!r.readU16(rosterCount) || rosterCount > kMaxPlayers) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotBaseline rosterCount");
      }
      msg.roster.reserve(rosterCount);
      for (std::uint16_t i = 0; i < rosterCount; ++i) {
        ReplicatedPlayer p;
        if (!readReplicatedPlayer(r, p)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotBaseline player");
        }
        msg.roster.push_back(std::move(p));
      }
      std::uint16_t entityCount = 0;
      if (!r.readU16(entityCount) || entityCount > kMaxEntitiesPerSnapshot) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotBaseline entityCount");
      }
      msg.entities.reserve(entityCount);
      for (std::uint16_t i = 0; i < entityCount; ++i) {
        ReplicatedEntity e;
        if (!readReplicatedEntity(r, e)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotBaseline entity");
        }
        msg.entities.push_back(std::move(e));
      }
      std::uint16_t eventCount = 0;
      if (!r.readU16(eventCount) || eventCount > kMaxEventsPerSnapshot) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotBaseline eventCount");
      }
      msg.events.reserve(eventCount);
      for (std::uint16_t i = 0; i < eventCount; ++i) {
        ReplicatedEvent ev;
        if (!readReplicatedEvent(r, ev)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotBaseline event");
        }
        msg.events.push_back(std::move(ev));
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::SnapshotDelta: {
      SnapshotDeltaMessage msg;
      if (!r.readU32(msg.snapshotId) || !r.readU32(msg.baselineSnapshotId) ||
          !r.readU32(msg.serverTick) || !r.readU64(msg.serverTimeMs) || !r.readU8(msg.dimension) ||
          (msg.dimension != 2u && msg.dimension != 3u) || !r.readF64(msg.score)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotDelta header");
      }
      std::uint16_t rosterCount = 0;
      if (!r.readU16(rosterCount) || rosterCount > kMaxPlayers) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotDelta rosterCount");
      }
      msg.roster.reserve(rosterCount);
      for (std::uint16_t i = 0; i < rosterCount; ++i) {
        ReplicatedPlayer p;
        if (!readReplicatedPlayer(r, p)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotDelta player");
        }
        msg.roster.push_back(std::move(p));
      }
      std::uint16_t changedCount = 0;
      if (!r.readU16(changedCount) || changedCount > kMaxEntitiesPerSnapshot) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotDelta changedEntityCount");
      }
      msg.changedEntities.reserve(changedCount);
      for (std::uint16_t i = 0; i < changedCount; ++i) {
        ReplicatedEntity e;
        if (!readReplicatedEntity(r, e)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotDelta entity");
        }
        msg.changedEntities.push_back(std::move(e));
      }
      std::uint16_t deltaCount = 0;
      if (!r.readU16(deltaCount) || deltaCount > kMaxEntitiesPerSnapshot) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotDelta entityDeltaCount");
      }
      msg.entityDeltas.reserve(deltaCount);
      for (std::uint16_t i = 0; i < deltaCount; ++i) {
        ReplicatedEntityDelta d;
        if (!readReplicatedEntityDelta(r, d)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotDelta entityDelta");
        }
        msg.entityDeltas.push_back(std::move(d));
      }
      std::uint16_t removedCount = 0;
      if (!r.readU16(removedCount) || removedCount > kMaxDeltaRemovedEntities) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotDelta removedCount");
      }
      msg.removedEntities.reserve(removedCount);
      for (std::uint16_t i = 0; i < removedCount; ++i) {
        EntityHandleGen hg;
        if (!r.readU32(hg.handle) || !r.readU32(hg.generation)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotDelta removed entry");
        }
        msg.removedEntities.push_back(hg);
      }
      std::uint16_t eventCount = 0;
      if (!r.readU16(eventCount) || eventCount > kMaxEventsPerSnapshot) {
        return fail(ProtocolErrorCode::InvalidPayload, "Invalid SnapshotDelta eventCount");
      }
      msg.events.reserve(eventCount);
      for (std::uint16_t i = 0; i < eventCount; ++i) {
        ReplicatedEvent ev;
        if (!readReplicatedEvent(r, ev)) {
          return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotDelta event");
        }
        msg.events.push_back(std::move(ev));
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::SnapshotAck: {
      SnapshotAckMessage msg;
      if (!r.readU32(msg.snapshotId) || !r.readU32(msg.matchEpoch)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed SnapshotAck payload");
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::SceneTransition: {
      SceneTransitionMessage msg;
      if (!r.readU32(msg.newEpoch) || !r.readU32(msg.serverTick) || !r.readString(msg.sceneId)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed SceneTransition payload");
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::Ping: {
      PingMessage msg;
      if (!r.readU64(msg.clientSendMs)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed Ping payload");
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::Pong: {
      PongMessage msg;
      if (!r.readU64(msg.clientSendMs) || !r.readU64(msg.serverTimeMs)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed Pong payload");
      }
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::Disconnect: {
      DisconnectMessage msg;
      std::uint16_t reasonRaw = 0;
      if (!r.readU16(reasonRaw) || !isValidDisconnectReason(reasonRaw) ||
          !r.readString(msg.message)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed Disconnect payload");
      }
      msg.reason = static_cast<DisconnectReason>(reasonRaw);
      packet.payload = std::move(msg);
      break;
    }
    case MessageType::Error: {
      ErrorMessage msg;
      std::uint16_t codeRaw = 0;
      if (!r.readU16(codeRaw) || !isValidProtocolErrorCode(codeRaw) ||
          !r.readString(msg.message)) {
        return fail(ProtocolErrorCode::InvalidPayload, "Malformed Error payload");
      }
      msg.code = static_cast<ProtocolErrorCode>(codeRaw);
      packet.payload = std::move(msg);
      break;
    }
    }

    if (!r.atEnd()) {
      return fail(ProtocolErrorCode::InvalidPayload, "Trailing bytes after NGMP payload");
    }

    DecodeResult res;
    res.packet = std::move(packet);
    return res;
  } catch (...) {
    return fail(ProtocolErrorCode::InternalError, "Unexpected exception decoding NGMP packet");
  }
}

std::string_view disconnectReasonName(DisconnectReason reason) noexcept {
  switch (reason) {
  case DisconnectReason::ClientRequested:
    return "client_requested";
  case DisconnectReason::ServerShutdown:
    return "server_shutdown";
  case DisconnectReason::StalledPeer:
    return "stalled_peer";
  case DisconnectReason::ProtocolViolation:
    return "protocol_violation";
  case DisconnectReason::RateLimitExceeded:
    return "rate_limit_exceeded";
  case DisconnectReason::Timeout:
    return "timeout";
  case DisconnectReason::Kicked:
    return "kicked";
  case DisconnectReason::TransportError:
    return "transport_error";
  }
  return "unknown";
}

std::string_view joinRejectReasonName(JoinRejectReason reason) noexcept {
  switch (reason) {
  case JoinRejectReason::ProtocolVersionMismatch:
    return "protocol_version_mismatch";
  case JoinRejectReason::BuildMismatch:
    return "build_mismatch";
  case JoinRejectReason::DocumentDigestMismatch:
    return "document_digest_mismatch";
  case JoinRejectReason::AssetManifestMismatch:
    return "asset_manifest_mismatch";
  case JoinRejectReason::RoomFull:
    return "room_full";
  case JoinRejectReason::InvalidReconnectToken:
    return "invalid_reconnect_token";
  case JoinRejectReason::ServerShuttingDown:
    return "server_shutting_down";
  case JoinRejectReason::InvalidRequest:
    return "invalid_request";
  }
  return "unknown";
}

std::string_view protocolErrorCodeName(ProtocolErrorCode code) noexcept {
  switch (code) {
  case ProtocolErrorCode::BadHeader:
    return "bad_header";
  case ProtocolErrorCode::UnsupportedVersion:
    return "unsupported_version";
  case ProtocolErrorCode::InvalidPayload:
    return "invalid_payload";
  case ProtocolErrorCode::RateLimited:
    return "rate_limited";
  case ProtocolErrorCode::UnauthorizedPlayer:
    return "unauthorized_player";
  case ProtocolErrorCode::InternalError:
    return "internal_error";
  }
  return "unknown";
}

} // namespace nodetool::game::net
