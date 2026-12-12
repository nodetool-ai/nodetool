#include "network/InMemoryTransport.h"
#include <algorithm>
#include <cmath>

namespace nodetool::game::net {
namespace {

constexpr std::size_t kMaxTraceEntries = 65536;

std::uint64_t splitMix64Step(std::uint64_t &state) noexcept {
  state += 0x9E3779B97F4A7C15ULL;
  std::uint64_t z = state;
  z = (z ^ (z >> 30u)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27u)) * 0x94D049BB133111EBULL;
  return z ^ (z >> 31u);
}

void pushBoundedEvent(std::vector<NetworkEvent> &events, NetworkEvent ev,
                      std::size_t maxEvents) {
  if (events.size() < maxEvents || ev.kind == NetworkEventKind::Disconnected) {
    events.push_back(std::move(ev));
  }
}

} // namespace

// --- InMemoryServerTransport ---

void InMemoryServerTransport::poll(std::uint64_t nowMs) { hub_.pollServer(nowMs); }

std::vector<NetworkEvent> InMemoryServerTransport::drainEvents() {
  return hub_.drainServerEvents();
}

bool InMemoryServerTransport::send(ConnectionId connectionId, PacketChannel channel,
                                   std::span<const std::uint8_t> bytes) {
  return hub_.sendFromServer(connectionId, channel, bytes);
}

void InMemoryServerTransport::disconnect(ConnectionId connectionId, DisconnectReason reason,
                                         std::string_view detail) {
  hub_.disconnectLink(connectionId, reason, detail, true);
}

bool InMemoryServerTransport::isConnected(ConnectionId connectionId) const {
  return hub_.isLinkConnected(connectionId);
}

TransportStats InMemoryServerTransport::stats() const { return hub_.serverStats(); }

// --- InMemoryClientTransport ---

void InMemoryClientTransport::poll(std::uint64_t nowMs) { hub_.pollClient(connectionId_, nowMs); }

std::vector<NetworkEvent> InMemoryClientTransport::drainEvents() {
  return hub_.drainClientEvents(connectionId_);
}

bool InMemoryClientTransport::send(ConnectionId connectionId, PacketChannel channel,
                                   std::span<const std::uint8_t> bytes) {
  if (connectionId != connectionId_) {
    return false;
  }
  return hub_.sendFromClient(connectionId_, channel, bytes);
}

bool InMemoryClientTransport::sendToServer(PacketChannel channel,
                                           std::span<const std::uint8_t> bytes) {
  return hub_.sendFromClient(connectionId_, channel, bytes);
}

void InMemoryClientTransport::disconnect(ConnectionId connectionId, DisconnectReason reason,
                                         std::string_view detail) {
  if (connectionId == connectionId_) {
    hub_.disconnectLink(connectionId_, reason, detail, false);
  }
}

bool InMemoryClientTransport::isConnected(ConnectionId connectionId) const {
  return connectionId == connectionId_ && hub_.isLinkConnected(connectionId_);
}

TransportStats InMemoryClientTransport::stats() const { return hub_.clientStats(connectionId_); }

// --- InMemoryNetworkHub ---

InMemoryNetworkHub::InMemoryNetworkHub(TransportLimits limits,
                                       NetworkImpairmentConfig impairment)
    : limits_(limits), impairment_(impairment),
      prngState_(impairment.seed == 0 ? 1ULL : impairment.seed), server_(*this) {}

std::uint64_t InMemoryNetworkHub::nextRand() noexcept { return splitMix64Step(prngState_); }

double InMemoryNetworkHub::nextUnitDouble() noexcept {
  constexpr double kInv53 = 1.0 / 9007199254740992.0; // 2^-53
  return static_cast<double>(nextRand() >> 11u) * kInv53;
}

std::uint32_t InMemoryNetworkHub::sampleDelayMs(PacketChannel channel) noexcept {
  std::uint32_t delay = impairment_.baseLatencyMs;
  if (impairment_.jitterMs > 0) {
    delay += static_cast<std::uint32_t>(nextRand() % (impairment_.jitterMs + 1u));
  }
  if (channel == PacketChannel::ReplaceableState && impairment_.reorderProbability > 0.0 &&
      nextUnitDouble() < impairment_.reorderProbability) {
    delay += impairment_.reorderExtraDelayMs;
  }
  return delay;
}

bool InMemoryNetworkHub::shouldDrop(PacketChannel channel) noexcept {
  const double prob = (channel == PacketChannel::ReplaceableState)
                          ? impairment_.replaceableDropProbability
                          : impairment_.reliableDropProbability;
  if (prob <= 0.0) {
    return false;
  }
  if (prob >= 1.0) {
    return true;
  }
  return nextUnitDouble() < prob;
}

void InMemoryNetworkHub::recordTrace(const ImpairmentTraceEntry &entry) {
  if (traceEnabled_ && trace_.size() < kMaxTraceEntries) {
    trace_.push_back(entry);
  }
}

std::unique_ptr<InMemoryClientTransport> InMemoryNetworkHub::connectClient(std::uint64_t nowMs) {
  currentTimeMs_ = std::max(currentTimeMs_, nowMs);
  const ConnectionId id = nextConnectionId_++;
  LinkState link;
  link.id = id;
  link.connected = true;
  link.clientStats.activeConnections = 1;

  NetworkEvent clientEv;
  clientEv.kind = NetworkEventKind::Connected;
  clientEv.connectionId = id;
  pushBoundedEvent(link.clientEvents, std::move(clientEv), limits_.maxPendingEvents);

  NetworkEvent serverEv;
  serverEv.kind = NetworkEventKind::Connected;
  serverEv.connectionId = id;
  pushBoundedEvent(serverEvents_, std::move(serverEv), limits_.maxPendingEvents);

  links_.emplace(id, std::move(link));
  serverStats_.activeConnections += 1;
  return std::make_unique<InMemoryClientTransport>(*this, id);
}

void InMemoryNetworkHub::setPeerStalled(ConnectionId connectionId, bool stalled,
                                        std::uint64_t nowMs) {
  auto it = links_.find(connectionId);
  if (it == links_.end() || !it->second.connected) {
    return;
  }
  currentTimeMs_ = std::max(currentTimeMs_, nowMs);
  if (stalled && !it->second.stalled) {
    it->second.stalled = true;
    it->second.stalledSinceMs = currentTimeMs_;
  } else if (!stalled) {
    it->second.stalled = false;
    it->second.stalledSinceMs = 0;
  }
}

void InMemoryNetworkHub::setImpairment(NetworkImpairmentConfig config, bool reseed) {
  impairment_ = config;
  if (reseed) {
    prngState_ = (impairment_.seed == 0) ? 1ULL : impairment_.seed;
  }
}

std::size_t InMemoryNetworkHub::serverOutboundQueueBytes(ConnectionId connectionId) const noexcept {
  auto it = links_.find(connectionId);
  return it == links_.end() ? 0 : it->second.serverToClientBytes;
}

bool InMemoryNetworkHub::sendFromServer(ConnectionId connectionId, PacketChannel channel,
                                        std::span<const std::uint8_t> bytes) {
  auto it = links_.find(connectionId);
  if (it == links_.end() || !it->second.connected || bytes.empty() ||
      bytes.size() > limits_.maxPacketBytes) {
    return false;
  }
  LinkState &link = it->second;
  const std::uint64_t sendOrder = nextSendOrder_++;

  if (shouldDrop(channel)) {
    serverStats_.droppedPackets += 1;
    recordTrace(ImpairmentTraceEntry{connectionId, true, channel, sendOrder, currentTimeMs_,
                                     currentTimeMs_, true, false});
    return true;
  }

  // Coalesce unsent queued ReplaceableState packets in place when stalled or sent in the same tick.
  // Packets already in flight over simulated WAN propagation delay are not recalled from the wire.
  if (channel == PacketChannel::ReplaceableState) {
    for (auto qIt = link.serverToClient.begin(); qIt != link.serverToClient.end(); ++qIt) {
      if (qIt->channel == PacketChannel::ReplaceableState &&
          (link.stalled || qIt->sendTimeMs == currentTimeMs_)) {
        link.serverToClientBytes -= qIt->bytes.size();
        qIt->bytes.assign(bytes.begin(), bytes.end());
        qIt->sendOrder = sendOrder;
        qIt->sendTimeMs = currentTimeMs_;
        qIt->deliverAtMs = currentTimeMs_ + sampleDelayMs(channel);
        link.serverToClientBytes += qIt->bytes.size();
        serverStats_.coalescedSnapshots += 1;
        serverStats_.bytesSent += bytes.size();
        serverStats_.packetsSent += 1;
        serverStats_.maxPeerQueueBytes =
            std::max(serverStats_.maxPeerQueueBytes, link.serverToClientBytes);
        recordTrace(ImpairmentTraceEntry{connectionId, true, channel, sendOrder, currentTimeMs_,
                                         qIt->deliverAtMs, false, true});
        return true;
      }
    }
  }

  if (link.serverToClientBytes + bytes.size() > limits_.maxPeerSendQueueBytes) {
    // Isolate and evict only the stalled peer without delaying healthy peers.
    disconnectLink(connectionId, DisconnectReason::StalledPeer,
                   "Peer outbound send queue exceeded budget", true);
    return false;
  }

  std::uint64_t deliverAt = currentTimeMs_ + sampleDelayMs(channel);
  if (channel == PacketChannel::ReliableOrdered) {
    deliverAt = std::max(deliverAt, link.lastReliableS2CDeliverMs);
    link.lastReliableS2CDeliverMs = deliverAt;
  }

  QueuedPacket pkt;
  pkt.channel = channel;
  pkt.sendOrder = sendOrder;
  pkt.sendTimeMs = currentTimeMs_;
  pkt.deliverAtMs = deliverAt;
  pkt.bytes.assign(bytes.begin(), bytes.end());

  link.serverToClientBytes += pkt.bytes.size();
  link.serverToClient.push_back(std::move(pkt));
  serverStats_.bytesSent += bytes.size();
  serverStats_.packetsSent += 1;
  serverStats_.maxPeerQueueBytes =
      std::max(serverStats_.maxPeerQueueBytes, link.serverToClientBytes);

  recordTrace(ImpairmentTraceEntry{connectionId, true, channel, sendOrder, currentTimeMs_,
                                   deliverAt, false, false});
  return true;
}

bool InMemoryNetworkHub::sendFromClient(ConnectionId connectionId, PacketChannel channel,
                                        std::span<const std::uint8_t> bytes) {
  auto it = links_.find(connectionId);
  if (it == links_.end() || !it->second.connected || bytes.empty() ||
      bytes.size() > limits_.maxPacketBytes) {
    return false;
  }
  LinkState &link = it->second;
  const std::uint64_t sendOrder = nextSendOrder_++;

  if (shouldDrop(channel)) {
    link.clientStats.droppedPackets += 1;
    recordTrace(ImpairmentTraceEntry{connectionId, false, channel, sendOrder, currentTimeMs_,
                                     currentTimeMs_, true, false});
    return true;
  }

  if (link.clientToServerBytes + bytes.size() > limits_.maxPeerRecvQueueBytes) {
    link.clientStats.droppedPackets += 1;
    return false;
  }

  std::uint64_t deliverAt = currentTimeMs_ + sampleDelayMs(channel);
  if (channel == PacketChannel::ReliableOrdered) {
    deliverAt = std::max(deliverAt, link.lastReliableC2SDeliverMs);
    link.lastReliableC2SDeliverMs = deliverAt;
  }

  QueuedPacket pkt;
  pkt.channel = channel;
  pkt.sendOrder = sendOrder;
  pkt.sendTimeMs = currentTimeMs_;
  pkt.deliverAtMs = deliverAt;
  pkt.bytes.assign(bytes.begin(), bytes.end());

  link.clientToServerBytes += pkt.bytes.size();
  link.clientToServer.push_back(std::move(pkt));
  link.clientStats.bytesSent += bytes.size();
  link.clientStats.packetsSent += 1;
  link.clientStats.maxPeerQueueBytes =
      std::max(link.clientStats.maxPeerQueueBytes, link.clientToServerBytes);

  recordTrace(ImpairmentTraceEntry{connectionId, false, channel, sendOrder, currentTimeMs_,
                                   deliverAt, false, false});
  return true;
}

void InMemoryNetworkHub::pollServer(std::uint64_t nowMs) {
  currentTimeMs_ = std::max(currentTimeMs_, nowMs);

  std::vector<ConnectionId> stalledEvictions;

  for (auto &[id, link] : links_) {
    if (!link.connected) {
      continue;
    }

    // Check stall timeout on server->client outbound queue.
    if (link.stalled && !link.serverToClient.empty() &&
        currentTimeMs_ >= link.stalledSinceMs &&
        (currentTimeMs_ - link.stalledSinceMs) >= limits_.stallDisconnectThresholdMs) {
      stalledEvictions.push_back(id);
      continue;
    }

    // Deliver due client->server packets.
    std::vector<QueuedPacket> ready;
    auto it = link.clientToServer.begin();
    while (it != link.clientToServer.end()) {
      if (it->deliverAtMs <= currentTimeMs_) {
        link.clientToServerBytes -= it->bytes.size();
        ready.push_back(std::move(*it));
        it = link.clientToServer.erase(it);
      } else {
        ++it;
      }
    }

    std::stable_sort(ready.begin(), ready.end(), [](const QueuedPacket &a, const QueuedPacket &b) {
      if (a.deliverAtMs != b.deliverAtMs) {
        return a.deliverAtMs < b.deliverAtMs;
      }
      return a.sendOrder < b.sendOrder;
    });

    for (auto &pkt : ready) {
      serverStats_.bytesReceived += pkt.bytes.size();
      serverStats_.packetsReceived += 1;
      NetworkEvent ev;
      ev.kind = NetworkEventKind::PacketReceived;
      ev.connectionId = id;
      ev.channel = pkt.channel;
      ev.payload = std::move(pkt.bytes);
      pushBoundedEvent(serverEvents_, std::move(ev), limits_.maxPendingEvents);
    }
  }

  for (ConnectionId id : stalledEvictions) {
    disconnectLink(id, DisconnectReason::StalledPeer,
                   "Peer stalled beyond stallDisconnectThresholdMs", true);
  }
}

void InMemoryNetworkHub::pollClient(ConnectionId connectionId, std::uint64_t nowMs) {
  currentTimeMs_ = std::max(currentTimeMs_, nowMs);
  auto it = links_.find(connectionId);
  if (it == links_.end()) {
    return;
  }
  LinkState &link = it->second;
  if (!link.connected || link.stalled) {
    return;
  }

  std::vector<QueuedPacket> ready;
  auto qIt = link.serverToClient.begin();
  while (qIt != link.serverToClient.end()) {
    if (qIt->deliverAtMs <= currentTimeMs_) {
      link.serverToClientBytes -= qIt->bytes.size();
      ready.push_back(std::move(*qIt));
      qIt = link.serverToClient.erase(qIt);
    } else {
      ++qIt;
    }
  }

  std::stable_sort(ready.begin(), ready.end(), [](const QueuedPacket &a, const QueuedPacket &b) {
    if (a.deliverAtMs != b.deliverAtMs) {
      return a.deliverAtMs < b.deliverAtMs;
    }
    return a.sendOrder < b.sendOrder;
  });

  for (auto &pkt : ready) {
    link.clientStats.bytesReceived += pkt.bytes.size();
    link.clientStats.packetsReceived += 1;
    NetworkEvent ev;
    ev.kind = NetworkEventKind::PacketReceived;
    ev.connectionId = connectionId;
    ev.channel = pkt.channel;
    ev.payload = std::move(pkt.bytes);
    pushBoundedEvent(link.clientEvents, std::move(ev), limits_.maxPendingEvents);
  }
}

std::vector<NetworkEvent> InMemoryNetworkHub::drainServerEvents() {
  std::vector<NetworkEvent> out;
  out.swap(serverEvents_);
  return out;
}

std::vector<NetworkEvent> InMemoryNetworkHub::drainClientEvents(ConnectionId connectionId) {
  auto it = links_.find(connectionId);
  if (it == links_.end()) {
    return {};
  }
  std::vector<NetworkEvent> out;
  out.swap(it->second.clientEvents);
  return out;
}

void InMemoryNetworkHub::disconnectLink(ConnectionId connectionId, DisconnectReason reason,
                                        std::string_view detail, bool initiatedByServer) {
  auto it = links_.find(connectionId);
  if (it == links_.end() || !it->second.connected) {
    return;
  }
  LinkState &link = it->second;
  // Flush any already-due server->client messages before closing cleanly when not stalled.
  if (initiatedByServer && !link.stalled) {
    pollClient(connectionId, currentTimeMs_);
  }

  link.connected = false;
  link.stalled = false;
  link.serverToClient.clear();
  link.serverToClientBytes = 0;
  link.clientToServer.clear();
  link.clientToServerBytes = 0;

  if (serverStats_.activeConnections > 0) {
    serverStats_.activeConnections -= 1;
  }
  link.clientStats.activeConnections = 0;

  NetworkEvent serverEv;
  serverEv.kind = NetworkEventKind::Disconnected;
  serverEv.connectionId = connectionId;
  serverEv.disconnectReason = reason;
  serverEv.detail = std::string(detail);
  pushBoundedEvent(serverEvents_, std::move(serverEv), limits_.maxPendingEvents);

  NetworkEvent clientEv;
  clientEv.kind = NetworkEventKind::Disconnected;
  clientEv.connectionId = connectionId;
  clientEv.disconnectReason = reason;
  clientEv.detail = std::string(detail);
  pushBoundedEvent(link.clientEvents, std::move(clientEv), limits_.maxPendingEvents);
}

bool InMemoryNetworkHub::isLinkConnected(ConnectionId connectionId) const noexcept {
  auto it = links_.find(connectionId);
  return it != links_.end() && it->second.connected;
}

TransportStats InMemoryNetworkHub::serverStats() const noexcept { return serverStats_; }

TransportStats InMemoryNetworkHub::clientStats(ConnectionId connectionId) const noexcept {
  auto it = links_.find(connectionId);
  return it == links_.end() ? TransportStats{} : it->second.clientStats;
}

} // namespace nodetool::game::net
