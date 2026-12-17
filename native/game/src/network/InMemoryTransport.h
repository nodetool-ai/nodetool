#pragma once
// Thread affinity: single owning test/simulation thread (not thread-safe).
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "network/Transport.h"
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::game::net {

struct NetworkImpairmentConfig {
  std::uint64_t seed = 1;
  std::uint32_t baseLatencyMs = 0;
  std::uint32_t jitterMs = 0;
  double replaceableDropProbability = 0.0;
  double reliableDropProbability = 0.0;
  double reorderProbability = 0.0;
  std::uint32_t reorderExtraDelayMs = 25;
};

struct ImpairmentTraceEntry {
  ConnectionId connectionId = kInvalidConnectionId;
  bool serverToClient = true;
  PacketChannel channel = PacketChannel::ReliableOrdered;
  std::uint64_t sendOrder = 0;
  std::uint64_t sendTimeMs = 0;
  std::uint64_t deliverTimeMs = 0;
  bool dropped = false;
  bool coalesced = false;
  bool operator==(const ImpairmentTraceEntry &) const = default;
};

class InMemoryNetworkHub;

// Non-owning server endpoint view over an InMemoryNetworkHub.
// Lifetime: owned by InMemoryNetworkHub; never outlives its hub.
// Thread affinity: single simulation/test thread only.
class InMemoryServerTransport final : public INetworkTransport {
public:
  explicit InMemoryServerTransport(InMemoryNetworkHub &hub) noexcept : hub_(hub) {}

  void poll(std::uint64_t nowMs) override;
  std::vector<NetworkEvent> drainEvents() override;
  bool send(ConnectionId connectionId, PacketChannel channel,
            std::span<const std::uint8_t> bytes) override;
  void disconnect(ConnectionId connectionId, DisconnectReason reason,
                  std::string_view detail = {}) override;
  bool isConnected(ConnectionId connectionId) const override;
  TransportStats stats() const override;

private:
  InMemoryNetworkHub &hub_;
};

// Client endpoint handle connected to an InMemoryNetworkHub.
// Lifetime: must not outlive its InMemoryNetworkHub.
// Thread affinity: single simulation/test thread only.
class InMemoryClientTransport final : public INetworkTransport {
public:
  InMemoryClientTransport(InMemoryNetworkHub &hub, ConnectionId connectionId) noexcept
      : hub_(hub), connectionId_(connectionId) {}
  ~InMemoryClientTransport() override = default;

  ConnectionId connectionId() const noexcept { return connectionId_; }

  void poll(std::uint64_t nowMs) override;
  std::vector<NetworkEvent> drainEvents() override;
  bool send(ConnectionId connectionId, PacketChannel channel,
            std::span<const std::uint8_t> bytes) override;
  void disconnect(ConnectionId connectionId, DisconnectReason reason,
                  std::string_view detail = {}) override;
  bool isConnected(ConnectionId connectionId) const override;
  TransportStats stats() const override;

  // Convenience overload sending directly to the server connection.
  bool sendToServer(PacketChannel channel, std::span<const std::uint8_t> bytes);

private:
  InMemoryNetworkHub &hub_;
  ConnectionId connectionId_ = kInvalidConnectionId;
};

// Deterministic in-memory network hub with seeded impairment & stall simulation.
// Thread affinity: single simulation/test thread only.
class InMemoryNetworkHub {
public:
  explicit InMemoryNetworkHub(TransportLimits limits = {},
                              NetworkImpairmentConfig impairment = {});

  InMemoryServerTransport &server() noexcept { return server_; }
  const InMemoryServerTransport &server() const noexcept { return server_; }

  // Creates a new simulated client connection to the server.
  std::unique_ptr<InMemoryClientTransport> connectClient(std::uint64_t nowMs = 0);

  // Simulates a stalled peer whose outbound server->client pipe stops draining.
  void setPeerStalled(ConnectionId connectionId, bool stalled, std::uint64_t nowMs = 0);

  // Updates impairment parameters dynamically (re-seeds PRNG if reseed == true).
  void setImpairment(NetworkImpairmentConfig config, bool reseed = false);

  // Enables bounded trace recording for impairment determinism verification.
  void setTraceEnabled(bool enabled) noexcept { traceEnabled_ = enabled; }
  const std::vector<ImpairmentTraceEntry> &trace() const noexcept { return trace_; }
  void clearTrace() noexcept { trace_.clear(); }

  std::size_t serverOutboundQueueBytes(ConnectionId connectionId) const noexcept;

private:
  friend class InMemoryServerTransport;
  friend class InMemoryClientTransport;

  struct QueuedPacket {
    PacketChannel channel = PacketChannel::ReliableOrdered;
    std::uint64_t sendOrder = 0;
    std::uint64_t sendTimeMs = 0;
    std::uint64_t deliverAtMs = 0;
    std::vector<std::uint8_t> bytes;
  };

  struct LinkState {
    ConnectionId id = kInvalidConnectionId;
    bool connected = true;
    bool stalled = false;
    std::uint64_t stalledSinceMs = 0;
    std::uint64_t lastReliableS2CDeliverMs = 0;
    std::uint64_t lastReliableC2SDeliverMs = 0;
    std::deque<QueuedPacket> serverToClient;
    std::size_t serverToClientBytes = 0;
    std::deque<QueuedPacket> clientToServer;
    std::size_t clientToServerBytes = 0;
    std::vector<NetworkEvent> clientEvents;
    TransportStats clientStats;
  };

  std::uint64_t nextRand() noexcept;
  double nextUnitDouble() noexcept;
  std::uint32_t sampleDelayMs(PacketChannel channel) noexcept;
  bool shouldDrop(PacketChannel channel) noexcept;

  void pollServer(std::uint64_t nowMs);
  void pollClient(ConnectionId connectionId, std::uint64_t nowMs);
  std::vector<NetworkEvent> drainServerEvents();
  std::vector<NetworkEvent> drainClientEvents(ConnectionId connectionId);
  bool sendFromServer(ConnectionId connectionId, PacketChannel channel,
                      std::span<const std::uint8_t> bytes);
  bool sendFromClient(ConnectionId connectionId, PacketChannel channel,
                      std::span<const std::uint8_t> bytes);
  void disconnectLink(ConnectionId connectionId, DisconnectReason reason,
                      std::string_view detail, bool initiatedByServer);
  bool isLinkConnected(ConnectionId connectionId) const noexcept;
  TransportStats serverStats() const noexcept;
  TransportStats clientStats(ConnectionId connectionId) const noexcept;
  void recordTrace(const ImpairmentTraceEntry &entry);

  TransportLimits limits_;
  NetworkImpairmentConfig impairment_;
  std::uint64_t prngState_ = 1;
  std::uint64_t currentTimeMs_ = 0;
  std::uint64_t nextSendOrder_ = 1;
  ConnectionId nextConnectionId_ = 1;
  std::map<ConnectionId, LinkState> links_;
  std::vector<NetworkEvent> serverEvents_;
  TransportStats serverStats_;
  InMemoryServerTransport server_;
  bool traceEnabled_ = false;
  std::vector<ImpairmentTraceEntry> trace_;
};

} // namespace nodetool::game::net
