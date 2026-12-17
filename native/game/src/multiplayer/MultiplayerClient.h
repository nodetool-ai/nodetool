#pragma once
// Thread affinity: single client loop thread only.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "NativeGameTypes.h"
#include "multiplayer/ClientPredictor.h"
#include "multiplayer/ClockSync.h"
#include "multiplayer/RemoteInterpolator.h"
#include "network/Protocol.h"
#include "network/Transport.h"
#include "replication/ReplicationCodec.h"
#include "replication/ReplicationTypes.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <optional>
#include <string>
#include <vector>

namespace nodetool::game::multiplayer {

enum class ClientConnectionState : std::uint8_t {
  Disconnected = 0,
  Joining = 1,
  Joined = 2,
  Suspended = 3,
  Rejected = 4,
};

struct MultiplayerClientConfig {
  std::string buildIdentity;
  std::string documentDigest;
  std::string assetManifestDigest;
  std::uint32_t pingIntervalMs = 500;
  std::uint32_t baselineRetryIntervalMs = 200;
  std::size_t maxPendingEvents = 256;
  std::size_t maxPendingEventBytes = 64 * 1024;
  ClientPredictorConfig predictor;
  RemoteInterpolatorConfig interpolator;
};

struct PresentationEntity {
  std::uint32_t handle = 0;
  std::uint32_t generation = 0;
  std::string entityId;
  std::uint32_t ownerPlayerId = 0;
  bool isLocalPlayer = false;
  bool grounded = false;
  bool sleeping = false;
  std::array<float, 3> position{0.0f, 0.0f, 0.0f};
  std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> scale{1.0f, 1.0f, 1.0f};
  std::array<float, 3> linearVelocity{0.0f, 0.0f, 0.0f};
  std::array<float, 3> angularVelocity{0.0f, 0.0f, 0.0f};
  std::string animation;
  float animationTime = 0.0f;
  std::vector<net::ReplicatedProp> props;
};

struct PresentationView {
  bool valid = false;
  std::uint32_t matchEpoch = 0;
  std::uint32_t serverTick = 0;
  std::uint32_t snapshotId = 0;
  std::uint8_t dimension = 3;
  double score = 0.0;
  std::string sceneId;
  std::uint32_t localPlayerId = 0;
  std::string controlledEntityId;
  std::vector<net::ReplicatedPlayer> roster;
  std::vector<PresentationEntity> entities;
  std::vector<net::ReplicatedEvent> persistentEffects;

  const PresentationEntity *findEntity(std::string_view entityId) const noexcept;
};

// Portable single-threaded multiplayer client shared across desktop, browser WASM, iOS, and Android.
// Ownership: borrows transport_ (caller must keep transport alive for client lifetime or update
// it via attachTransport before polling); owns ClockSync, ClientPredictor, RemoteInterpolator,
// ClientWorldState, and EventDeduplicator uniquely by value.
// Thread affinity: single client loop thread only.
class MultiplayerClient {
public:
  MultiplayerClient(MultiplayerClientConfig config, net::INetworkTransport &transport,
                    net::ConnectionId connectionId);

  MultiplayerClient(const MultiplayerClient &) = delete;
  MultiplayerClient &operator=(const MultiplayerClient &) = delete;

  // Replaces transport reference/connection (e.g. after mobile network reconnect).
  void attachTransport(net::INetworkTransport &transport, net::ConnectionId connectionId);

  // Sends JoinRequest (new join, or reconnect if playerId + reconnectToken are populated).
  bool beginJoin(std::uint64_t nowMs);

  // Suspends local play: clears held local input, stops sending movement, clears prediction
  // history. Optionally sends clean transport disconnect when disconnectReason is provided.
  void suspend(std::uint64_t nowMs,
               std::optional<net::DisconnectReason> disconnectReason = std::nullopt);

  // Resumes play on the current connection (clears stale input and requests fresh baseline)
  // or reconnects using stored playerId + reconnectToken if transport was disconnected.
  bool resume(std::uint64_t nowMs);

  // Convenience for reconnecting on a newly established transport connection using reconnectToken.
  bool resumeWithTransport(net::INetworkTransport &newTransport, net::ConnectionId newConnectionId,
                           std::uint64_t nowMs);

  // Submits a local input frame: immediately predicts local character motion on the current frame
  // (0 ms local latency) and transmits an InputFrame packet over ReliableOrdered.
  // Returns the assigned inputSeq, or 0 if suspended/not joined.
  std::uint32_t submitLocalInput(const std::array<float, 3> &move, const std::array<float, 2> &look,
                                 bool jump, const std::vector<net::ActionInput> &actions,
                                 std::uint64_t nowMs, float fixedDt = 1.0f / 60.0f);

  // Polls network transport, processes packets, sends periodic Ping and baseline recovery requests,
  // decays visual smoothing, and updates the immutable PresentationView.
  void poll(std::uint64_t nowMs, float renderDt = 1.0f / 60.0f);

  // Explicitly sends a SnapshotAck{snapshotId=0, matchEpoch} to request a fresh baseline.
  bool requestFreshBaseline(std::uint64_t nowMs);

  // Builds a complete typed NativeFrame (3D or 2D) from the latest immutable PresentationView so
  // all platform renderers consume identical presentation data.
  schema::NativeFrame buildNativeFrame() const;

  // Extracts static colliders from a typed 3D scene for ClientPredictor local collision.
  static std::vector<StaticColliderBox>
  extractStaticColliders(const schema::NativeGameScene &scene);

  ClientConnectionState connectionState() const noexcept { return state_; }
  bool isJoined() const noexcept { return state_ == ClientConnectionState::Joined; }
  bool isSuspended() const noexcept { return state_ == ClientConnectionState::Suspended; }
  std::uint32_t playerId() const noexcept { return playerId_; }
  std::uint16_t spawnSlot() const noexcept { return spawnSlot_; }
  std::uint32_t matchEpoch() const noexcept { return matchEpoch_; }
  const std::string &reconnectToken() const noexcept { return reconnectToken_; }
  const std::string &controlledEntityId() const noexcept { return controlledEntityId_; }
  std::uint32_t lastInputSeqSent() const noexcept { return nextInputSeq_ > 0 ? nextInputSeq_ - 1u : 0u; }
  std::uint32_t lastAckedInputSeq() const noexcept { return lastAckedInputSeq_; }
  std::optional<net::JoinRejectReason> rejectReason() const noexcept { return rejectReason_; }
  const std::string &lastErrorMessage() const noexcept { return lastErrorMessage_; }

  const ClockSync &clockSync() const noexcept { return clockSync_; }
  const ClientPredictor &predictor() const noexcept { return predictor_; }
  ClientPredictor &mutablePredictor() noexcept { return predictor_; }
  const RemoteInterpolator &interpolator() const noexcept { return interpolator_; }
  const replication::ClientWorldState &worldState() const noexcept { return worldState_; }
  const PresentationView &presentation() const noexcept { return presentation_; }

  // Drains newly accepted deduplicated transient events since the previous drain call.
  std::vector<net::ReplicatedEvent> drainAcceptedEvents();
  std::size_t pendingAcceptedEventCount() const noexcept { return acceptedEvents_.size(); }
  std::size_t pendingAcceptedEventBytes() const noexcept { return acceptedEventBytes_; }
  std::uint64_t droppedAcceptedEvents() const noexcept { return droppedAcceptedEvents_; }

  std::uint64_t baselinesReceived() const noexcept { return baselinesReceived_; }
  std::uint64_t deltasReceived() const noexcept { return deltasReceived_; }
  std::uint64_t baselineRequestsSent() const noexcept { return baselineRequestsSent_; }
  std::uint64_t stalePacketsRejected() const noexcept { return stalePacketsRejected_; }
  std::uint64_t staleGenerationsIgnored() const noexcept { return staleGenerationsIgnored_; }
  std::uint64_t sceneTransitionsReceived() const noexcept { return sceneTransitionsReceived_; }

private:
  bool sendPacket(net::PacketChannel channel, net::PacketPayload payload, std::uint32_t tick);
  void handlePacket(const net::Packet &packet, std::uint64_t nowMs);
  void syncAfterWorldUpdate(std::uint64_t nowMs, bool isBaseline);
  void rebuildPresentationView(std::uint64_t nowMs);
  void updateControlledEntityAndPlatforms();
  void pushAcceptedEvent(net::ReplicatedEvent ev);
  void clearAcceptedEvents() noexcept;

  MultiplayerClientConfig config_;
  net::INetworkTransport *transport_ = nullptr; // Non-owning; caller owns transport lifetime.
  net::ConnectionId connectionId_ = net::kInvalidConnectionId;

  ClientConnectionState state_ = ClientConnectionState::Disconnected;
  std::uint32_t playerId_ = 0;
  std::uint16_t spawnSlot_ = 0;
  std::uint16_t serverTickRate_ = 60;
  std::uint16_t serverSnapshotRate_ = 20;
  std::uint32_t matchEpoch_ = 0;
  std::string reconnectToken_;
  std::string controlledEntityId_;
  std::uint32_t controlledHandle_ = 0;
  std::uint32_t controlledGeneration_ = 0;
  std::optional<net::JoinRejectReason> rejectReason_;
  std::string lastErrorMessage_;

  std::uint32_t nextClientSeq_ = 1;
  std::uint32_t nextInputSeq_ = 1;
  std::uint32_t lastAckedInputSeq_ = 0;
  std::uint64_t lastPingSentMs_ = 0;
  std::uint64_t lastBaselineRequestMs_ = 0;
  bool waitingForBaseline_ = false;

  ClockSync clockSync_;
  ClientPredictor predictor_;
  RemoteInterpolator interpolator_;
  replication::ClientWorldState worldState_;
  replication::EventDeduplicator eventDedup_;
  std::deque<net::ReplicatedEvent> acceptedEvents_;
  std::size_t acceptedEventBytes_ = 0;
  std::uint64_t droppedAcceptedEvents_ = 0;
  PresentationView presentation_;

  std::uint64_t baselinesReceived_ = 0;
  std::uint64_t deltasReceived_ = 0;
  std::uint64_t baselineRequestsSent_ = 0;
  std::uint64_t stalePacketsRejected_ = 0;
  std::uint64_t staleGenerationsIgnored_ = 0;
  std::uint64_t sceneTransitionsReceived_ = 0;
};

} // namespace nodetool::game::multiplayer
