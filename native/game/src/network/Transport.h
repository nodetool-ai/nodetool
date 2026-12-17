#pragma once
// Thread affinity: declared per concrete transport implementation.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "network/Protocol.h"
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game::net {

using ConnectionId = std::uint64_t;
inline constexpr ConnectionId kInvalidConnectionId = 0;

enum class PacketChannel : std::uint8_t {
  ReliableOrdered = 0,
  ReplaceableState = 1,
};

enum class NetworkEventKind : std::uint8_t {
  Connected = 0,
  Disconnected = 1,
  PacketReceived = 2,
  BackpressureWarning = 3,
};

struct NetworkEvent {
  NetworkEventKind kind = NetworkEventKind::PacketReceived;
  ConnectionId connectionId = kInvalidConnectionId;
  PacketChannel channel = PacketChannel::ReliableOrdered;
  std::vector<std::uint8_t> payload;
  DisconnectReason disconnectReason = DisconnectReason::ClientRequested;
  std::string detail;
};

struct TransportLimits {
  std::size_t maxPacketBytes = kMaxPacketBytes;
  std::size_t maxPeerRecvQueueBytes = kMaxPeerRecvQueueBytes;
  std::size_t maxPeerSendQueueBytes = kMaxPeerSendQueueBytes;
  std::size_t maxPendingEvents = 4096;
  std::uint32_t stallDisconnectThresholdMs = 5000;
  std::uint32_t keepalivePingIntervalMs = 5000;
  std::uint32_t keepaliveTimeoutMs = 15000;
};

struct TransportStats {
  std::uint64_t bytesSent = 0;
  std::uint64_t bytesReceived = 0;
  std::uint64_t packetsSent = 0;
  std::uint64_t packetsReceived = 0;
  std::uint64_t coalescedSnapshots = 0;
  std::uint64_t droppedPackets = 0;
  std::size_t maxPeerQueueBytes = 0;
  std::size_t activeConnections = 0;
};

// Transport-independent boundary consumed by MatchServer and portable clients.
// Thread affinity: single owning loop thread (simulation thread on server,
// network/client loop thread on client). All I/O is non-blocking.
class INetworkTransport {
public:
  virtual ~INetworkTransport() = default;

  // Advances non-blocking I/O, keepalives, backpressure, and scheduled deliveries.
  virtual void poll(std::uint64_t nowMs) = 0;

  // Drains all events queued since the previous drain call.
  virtual std::vector<NetworkEvent> drainEvents() = 0;

  // Enqueues a binary packet for transmission. On PacketChannel::ReplaceableState,
  // an unsent queued replaceable packet for the same connection is coalesced in place.
  // Returns false if the connection is unknown/closed or rejected for backpressure.
  virtual bool send(ConnectionId connectionId, PacketChannel channel,
                    std::span<const std::uint8_t> bytes) = 0;

  // Requests clean disconnection of a peer.
  virtual void disconnect(ConnectionId connectionId, DisconnectReason reason,
                          std::string_view detail = {}) = 0;

  // Returns true if the connection is currently open.
  virtual bool isConnected(ConnectionId connectionId) const = 0;

  // Returns bounded transport telemetry counters.
  virtual TransportStats stats() const = 0;
};

} // namespace nodetool::game::net
