#pragma once
// Thread affinity: single simulation thread only.
// Strictly Qt-free and GPU-free. Boundary JSON is handled only via Document.h text helpers.

#include "NativeGameTypes.h"
#include "network/Protocol.h"
#include "network/Transport.h"
#include "replication/ServerReplicator.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game {
class Session;
}

namespace nodetool::game::server {

struct ServerPlayerInput {
  std::uint32_t playerId = 0;
  std::uint32_t inputSeq = 0;
  std::array<float, 3> move{0.0f, 0.0f, 0.0f};
  std::array<float, 2> look{0.0f, 0.0f};
  bool jump = false;
  bool moveIs2D = false;
  std::uint32_t actionsBitmask = 0;
  std::vector<net::ActionInput> actions;
};

struct ServerTickOutput {
  std::uint32_t tick = 0;
  std::uint8_t dimension = 3;
  double score = 0.0;
  std::string sceneId;
  bool sceneChanged = false;
  std::vector<net::ReplicatedEntity> entities;
  std::vector<replication::AuthoritativeEntityState> authoritativeEntities;
  std::vector<net::ReplicatedEvent> events;
  std::vector<net::ReplicatedEvent> persistentEffects;
};

// Decouples MatchServer from Session internals so authoritative multiplayer sessions and test
// doubles plug into MatchServer without rewriting network/match orchestration.
// Thread affinity: single simulation thread only.
class IServerMatchSimulation {
public:
  virtual ~IServerMatchSimulation() = default;

  virtual std::string buildIdentity() const = 0;
  virtual std::string documentDigest() const = 0;
  virtual std::string assetManifestDigest() const = 0;
  virtual std::string currentSceneId() const = 0;
  virtual std::uint32_t currentTick() const = 0;
  virtual std::uint8_t dimension() const = 0;
  virtual std::uint32_t matchEpoch() const { return 1u; }
  virtual std::optional<std::uint16_t> fixedTickRate() const { return std::nullopt; }
  virtual std::optional<std::uint16_t> maxPlayersLimit() const { return std::nullopt; }

  virtual void onPlayerJoin(std::uint32_t playerId, std::uint16_t spawnSlot) = 0;
  virtual void onPlayerDisconnect(std::uint32_t playerId) { (void)playerId; }
  virtual void onPlayerResume(std::uint32_t playerId) { (void)playerId; }
  virtual void onPlayerLeave(std::uint32_t playerId) = 0;
  virtual std::vector<std::uint32_t> expireDisconnectedPlayers() { return {}; }
  virtual std::string controlledEntityForPlayer(std::uint32_t playerId) const = 0;
  virtual double scoreForPlayer(std::uint32_t playerId) const {
    (void)playerId;
    return 0.0;
  }

  // Advances simulation by one fixed tick. Must throw on simulation error;
  // MatchServer guarantees zero snapshots/events are published on a failed tick.
  virtual ServerTickOutput step(std::span<const ServerPlayerInput> inputs) = 0;

  // Extracts the current authoritative world state without advancing simulation.
  virtual ServerTickOutput captureBaseline() const = 0;
};

// Default simulation adapter wrapping nodetool::game::Session with full A4/A8 multiplayer support.
// Thread affinity: single simulation thread only.
class SessionMatchSimulation final : public IServerMatchSimulation {
public:
  static constexpr std::uint16_t kFixedTickRate = 60;

  explicit SessionMatchSimulation(schema::NativeGameDocument document, std::uint32_t seed = 1,
                                  std::string assetManifestDigestOverride = {});
  ~SessionMatchSimulation() override;

  std::string buildIdentity() const override;
  std::string documentDigest() const override;
  std::string assetManifestDigest() const override;
  std::string currentSceneId() const override;
  std::uint32_t currentTick() const override;
  std::uint8_t dimension() const override;
  std::uint32_t matchEpoch() const override;
  std::optional<std::uint16_t> fixedTickRate() const override { return kFixedTickRate; }
  std::optional<std::uint16_t> maxPlayersLimit() const override { return maxPlayersLimit_; }

  void onPlayerJoin(std::uint32_t playerId, std::uint16_t spawnSlot) override;
  void onPlayerDisconnect(std::uint32_t playerId) override;
  void onPlayerResume(std::uint32_t playerId) override;
  void onPlayerLeave(std::uint32_t playerId) override;
  std::vector<std::uint32_t> expireDisconnectedPlayers() override;
  std::string controlledEntityForPlayer(std::uint32_t playerId) const override;
  double scoreForPlayer(std::uint32_t playerId) const override;

  ServerTickOutput step(std::span<const ServerPlayerInput> inputs) override;
  ServerTickOutput captureBaseline() const override;

  Session &session() noexcept { return *session_; }
  const Session &session() const noexcept { return *session_; }
  std::uint64_t leaveCallbackCount() const noexcept { return leaveCallbackCount_; }

private:
  ServerTickOutput extractFrame(const schema::NativeFrame &frame, bool sceneChanged) const;
  std::string findEntityForSlot(std::uint16_t spawnSlot) const;
  void bindFallbackSlotEntities();

  std::unique_ptr<Session> session_;
  std::string buildIdentity_;
  std::string documentDigest_;
  std::string assetManifestDigest_;
  std::string currentSceneId_;
  std::uint8_t dimension_ = 3;
  std::uint16_t maxPlayersLimit_ = 4;
  std::uint32_t currentTick_ = 0;
  std::uint64_t leaveCallbackCount_ = 0;
  std::map<std::uint32_t, std::uint16_t> playerSlots_;
  std::map<std::uint32_t, std::uint32_t> serverToSessionPlayer_;
  std::map<std::uint32_t, std::uint32_t> sessionToServerPlayer_;
};

struct MatchServerConfig {
  std::uint16_t maxPlayers = 4;
  std::uint16_t tickRate = 60;
  std::uint16_t snapshotRate = 20;
  std::uint32_t reconnectGraceMs = 30000;
  std::size_t maxInputQueuePerPeer = net::kMaxPeerInputQueueDepth;
  std::uint32_t maxInputsPerSecondPerPeer = net::kMaxInputRatePerSecond;
  std::uint32_t seed = 1;
};

// Structured server telemetry containing strictly operational metrics (zero private payloads).
struct MatchServerTelemetry {
  std::uint64_t tickCount = 0;
  std::uint64_t failedTicks = 0;
  std::uint64_t overloadTicks = 0;
  double tickAvgMs = 0.0;
  double tickP95Ms = 0.0;
  double tickP99Ms = 0.0;
  double tickMaxMs = 0.0;
  std::size_t activePeers = 0;
  std::size_t activePlayers = 0;
  std::size_t maxQueueBytes = 0;
  std::uint64_t bytesSent = 0;
  std::uint64_t bytesReceived = 0;
  std::uint64_t snapshotsBroadcast = 0;
  std::uint64_t rejectedJoins = 0;
  replication::ReplicationBandwidthStats replication;
  std::map<net::DisconnectReason, std::uint64_t> disconnectReasons;
};

struct TickStepStatus {
  bool succeeded = true;
  bool snapshotPublished = false;
  bool sceneTransitioned = false;
  std::uint32_t tick = 0;
  std::uint32_t matchEpoch = 1;
  double tickMs = 0.0;
  std::string errorMessage;
};

// Qt-free authoritative match host.
// Ownership: owns simulation_ uniquely via std::unique_ptr and replicator_ by value; borrows
// transport_ (caller must keep transport_ alive for the lifetime of MatchServer).
// Thread affinity: single simulation thread only.
class MatchServer {
public:
  MatchServer(MatchServerConfig config, std::unique_ptr<IServerMatchSimulation> simulation,
              net::INetworkTransport &transport);
  ~MatchServer();

  MatchServer(const MatchServer &) = delete;
  MatchServer &operator=(const MatchServer &) = delete;

  // Polls network events without advancing simulation (useful for join handshakes).
  void pollNetwork(std::uint64_t nowMs);

  // Advances one fixed simulation tick: polls transport, drains bounded per-peer inputs,
  // steps simulation, and broadcasts recipient-filtered baselines/deltas at snapshotRate.
  // Publishes nothing if simulation throws.
  TickStepStatus stepOnce(std::uint64_t nowMs);

  // Gracefully disconnects all active peers with DisconnectReason::ServerShutdown.
  void shutdown(std::uint64_t nowMs);

  const MatchServerConfig &config() const noexcept { return config_; }
  std::uint32_t matchEpoch() const noexcept { return matchEpoch_; }
  std::uint32_t currentTick() const noexcept { return currentTick_; }
  std::size_t joinedPlayerCount() const noexcept { return players_.size(); }
  bool isShuttingDown() const noexcept { return shuttingDown_; }
  const replication::ServerReplicator &replicator() const noexcept { return replicator_; }
  IServerMatchSimulation &simulation() noexcept { return *simulation_; }
  const IServerMatchSimulation &simulation() const noexcept { return *simulation_; }

  MatchServerTelemetry telemetry() const;
  std::string formatTelemetryLine() const;

  // Loads and validates a game document JSON file via Document.h (no JSON types exposed here).
  static schema::NativeGameDocument loadDocumentFromFile(std::string_view filePath);
  static std::string computeFileDigest(std::string_view filePath);

private:
  struct QueuedInput {
    std::uint32_t matchEpoch = 0;
    ServerPlayerInput input;
  };

  struct PeerSession {
    net::ConnectionId connectionId = net::kInvalidConnectionId;
    bool joined = false;
    std::uint32_t playerId = 0;
    std::uint32_t nextServerSeq = 1;
    std::uint32_t lastAckedSnapshotId = 0;
    std::uint64_t rateWindowStartMs = 0;
    std::uint32_t inputsInCurrentWindow = 0;
    std::uint32_t lastReceivedInputSeq = 0;
    std::deque<QueuedInput> inputQueue;
  };

  struct PlayerRosterEntry {
    std::uint32_t playerId = 0;
    std::uint16_t spawnSlot = 0;
    net::ConnectionId connectionId = net::kInvalidConnectionId;
    net::PlayerConnectionState connectionState = net::PlayerConnectionState::Connected;
    std::uint32_t lastProcessedInputSeq = 0;
    std::uint64_t disconnectDeadlineMs = 0;
    double playerScore = 0.0;
    std::string reconnectToken;
  };

  void handleNetworkEvent(const net::NetworkEvent &ev, std::uint64_t nowMs);
  void handlePacket(PeerSession &peer, const net::Packet &packet, std::uint64_t nowMs);
  void handleJoinRequest(PeerSession &peer, const net::JoinRequestMessage &req,
                         std::uint64_t nowMs);
  void handleInputFrame(PeerSession &peer, std::uint32_t packetEpoch,
                        const net::InputFrameMessage &input, std::uint64_t nowMs);
  void handlePeerDisconnected(net::ConnectionId connectionId, net::DisconnectReason reason,
                              std::uint64_t nowMs);
  void expireDisconnectedPlayers(std::uint64_t nowMs);

  std::optional<std::uint16_t> allocateSpawnSlot() const noexcept;
  std::string generateReconnectToken(std::uint32_t playerId);
  std::vector<net::ReplicatedPlayer> buildRosterView() const;
  replication::AuthoritativeWorldState buildAuthoritativeWorld(const ServerTickOutput &output,
                                                               std::uint64_t nowMs) const;
  bool sendPeerSnapshot(PeerSession &peer, std::uint64_t nowMs);

  bool sendPacket(PeerSession &peer, net::PacketChannel channel, net::PacketPayload payload,
                  std::uint32_t tick, std::size_t *outWireBytes = nullptr);
  void sendJoinRejectAndClose(PeerSession &peer, net::JoinRejectReason reason,
                              std::string_view message);
  void sendProtocolError(PeerSession &peer, net::ProtocolErrorCode code, std::string_view message,
                         bool disconnectPeer);
  void recordTickDuration(double tickMs);

  MatchServerConfig config_;
  std::unique_ptr<IServerMatchSimulation> simulation_;
  net::INetworkTransport &transport_;
  replication::ServerReplicator replicator_;
  bool shuttingDown_ = false;
  std::uint32_t matchEpoch_ = 1;
  std::uint32_t currentTick_ = 0;
  std::uint32_t nextPlayerId_ = 1;
  std::uint32_t snapshotAccumulator_ = 0;
  std::uint64_t tokenPrngState_ = 0xD1B54A32D192ED03ULL;

  std::map<net::ConnectionId, PeerSession> peers_;
  std::map<std::uint32_t, PlayerRosterEntry> players_;

  std::uint64_t tickCount_ = 0;
  std::uint64_t failedTicks_ = 0;
  std::uint64_t overloadTicks_ = 0;
  double tickMaxMs_ = 0.0;
  double tickSumMs_ = 0.0;
  std::deque<double> recentTickMs_;
  std::uint64_t snapshotsBroadcast_ = 0;
  std::uint64_t rejectedJoins_ = 0;
  std::map<net::DisconnectReason, std::uint64_t> disconnectReasons_;
};

} // namespace nodetool::game::server
