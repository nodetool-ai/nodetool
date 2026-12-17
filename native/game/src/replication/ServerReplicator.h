#pragma once
// Thread affinity: single simulation thread only.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "network/Transport.h"
#include "replication/ReplicationCodec.h"
#include "replication/ReplicationTypes.h"
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <optional>
#include <string>
#include <variant>
#include <vector>

namespace nodetool::game::replication {

struct PeerSnapshotPacket {
  bool isBaseline = true;
  std::uint32_t snapshotId = 0;
  std::uint32_t matchEpoch = 1;
  std::uint32_t serverTick = 0;
  net::PacketPayload payload;
};

// Manages per-epoch entity handle allocation, per-peer baseline acknowledgement tracking,
// recipient-filtered baseline/delta generation, scene transition resets, transient event
// history, and wire bandwidth accounting.
// Thread affinity: single simulation thread only.
class ServerReplicator {
public:
  static constexpr std::size_t kMaxPeerInFlightSnapshots = 16;
  static constexpr std::size_t kMaxBufferedEventTicks = 64;
  static constexpr std::size_t kMaxBufferedEventsPerTick = 4096;

  ServerReplicator() = default;

  // Registers or replaces a joined peer connection and forces an immediate fresh baseline.
  void registerPeer(net::ConnectionId connectionId, std::uint32_t playerId,
                    std::uint32_t currentTick);

  // Removes peer tracking when a connection closes (roster grace state stays in MatchServer).
  void removePeer(net::ConnectionId connectionId);

  // Resets handle allocator, discards all prior delta baselines for every peer, and clears
  // transient event buffers from the previous epoch.
  void onSceneTransition(std::uint32_t newEpoch, std::uint32_t serverTick);

  // Assigns epoch-scoped (handle, generation) to every live entity, recycles handles of
  // despawned entities (bumping generation on reuse), and caches the authoritative state.
  void updateWorldState(AuthoritativeWorldState world);

  // Handles a client SnapshotAck. If snapshotId == 0, schedules a fresh SnapshotBaseline for that
  // peer. Acknowledgements older than the retained window or predating a reset are ignored as stale
  // without wiping newer in-flight snapshots; matching snapshots promote the peer's delta base.
  void onSnapshotAck(net::ConnectionId connectionId, std::uint32_t snapshotId,
                     std::uint32_t ackEpoch);

  // Explicitly forces a fresh SnapshotBaseline on the next build call for this peer.
  void requestBaselineForPeer(net::ConnectionId connectionId);

  // Builds either a recipient-filtered SnapshotBaseline (until baseline acked) or a
  // recipient-filtered component-bitmask SnapshotDelta for a peer.
  // Late joiners receive current persistent effects without replaying historical transient events.
  std::optional<PeerSnapshotPacket> buildSnapshotForPeer(net::ConnectionId connectionId,
                                                         std::uint64_t nowMs);

  // Records exact encoded wire byte size for bandwidth telemetry.
  void recordEncodedBytes(net::ConnectionId connectionId, bool isBaseline, std::size_t wireBytes);

  std::uint32_t matchEpoch() const noexcept { return matchEpoch_; }
  const EntityHandleAllocator &handleAllocator() const noexcept { return handles_; }
  const AuthoritativeWorldState &latestWorld() const noexcept { return latestWorld_; }
  const ReplicationBandwidthStats &totalBandwidth() const noexcept { return totalStats_; }
  std::optional<ReplicationBandwidthStats> peerBandwidth(net::ConnectionId connectionId) const;
  bool peerHasAckedBaseline(net::ConnectionId connectionId) const noexcept;
  std::uint32_t peerAckedSnapshotId(net::ConnectionId connectionId) const noexcept;

private:
  // Strictly greater than any valid uint16_t event ordinal, denoting that all events in `tick`
  // have been acknowledged or skipped.
  static constexpr std::uint32_t kAllOrdinalsInTick = 0x10000u;

  struct EventCursor {
    std::uint32_t tick = 0;
    std::uint32_t ordinal = kAllOrdinalsInTick;
    auto operator<=>(const EventCursor &) const = default;
  };

  struct SnapshotHistoryEntry {
    std::uint32_t snapshotId = 0;
    std::uint32_t serverTick = 0;
    EventCursor ackedEventCursor;
    std::map<std::uint32_t, net::ReplicatedEntity> entities;
    std::vector<net::ReplicatedEvent> persistentEffects;
  };

  struct PeerReplicationState {
    net::ConnectionId connectionId = net::kInvalidConnectionId;
    std::uint32_t playerId = 0;
    bool needsBaseline = true;
    std::uint32_t ackedEpoch = 0;
    std::uint32_t ackedSnapshotId = 0;
    std::uint32_t minAcceptableSnapshotId = 1;
    EventCursor ackedEventCursor;
    std::uint32_t joinTick = 0;
    std::map<std::uint32_t, net::ReplicatedEntity> ackedEntities;
    std::vector<net::ReplicatedEvent> ackedPersistentEffects;
    std::deque<SnapshotHistoryEntry> inFlightSnapshots;
    ReplicationBandwidthStats bandwidth;
  };

  struct TickEventBucket {
    std::uint32_t tick = 0;
    std::vector<net::ReplicatedEvent> events;
  };

  std::vector<net::ReplicatedEvent> collectTransientEventsSince(EventCursor afterCursor,
                                                                std::uint32_t upToTick,
                                                                std::size_t maxCount,
                                                                bool &outTruncated,
                                                                EventCursor &outLastIncluded) const;

  std::uint32_t matchEpoch_ = 1;
  std::uint32_t nextSnapshotId_ = 1;
  bool hasWorldState_ = false;
  EntityHandleAllocator handles_;
  AuthoritativeWorldState latestWorld_;
  std::deque<TickEventBucket> transientEventHistory_;
  std::map<net::ConnectionId, PeerReplicationState> peers_;
  ReplicationBandwidthStats totalStats_;
};

} // namespace nodetool::game::replication
