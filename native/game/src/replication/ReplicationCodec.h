#pragma once
// Thread affinity: stateless codec/filter/apply helpers (safe from any single-threaded caller).
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "replication/ReplicationTypes.h"
#include <cstdint>
#include <optional>
#include <vector>

namespace nodetool::game::replication {

enum class SnapshotApplyStatus : std::uint8_t {
  Applied = 0,
  IgnoredStaleEpoch = 1,
  IgnoredStaleSnapshot = 2,
  MissingBaseline = 3,
};

struct SnapshotApplyResult {
  SnapshotApplyStatus status = SnapshotApplyStatus::Applied;
  std::size_t staleGenerationsIgnored = 0;
  std::vector<net::ReplicatedEvent> acceptedEvents;
};

// Projects an authoritative entity into a recipient-filtered wire ReplicatedEntity,
// strictly omitting any property whose audience is Owner when recipientPlayerId != ownerPlayerId.
net::ReplicatedEntity filterEntityForRecipient(const AuthoritativeEntityState &entity,
                                               std::uint32_t recipientPlayerId);

// Computes a compact component-bitmask delta from `base` to `current` for the same handle & generation.
// Returns std::nullopt when no replicated component changed.
std::optional<net::ReplicatedEntityDelta>
computeEntityDelta(const net::ReplicatedEntity &base, const net::ReplicatedEntity &current);

// Applies a component-bitmask entity delta onto `target`, updating only the components carried
// in `delta.changedMask` to match exact wire reconstruction.
void applyEntityDelta(net::ReplicatedEntity &target, const net::ReplicatedEntityDelta &delta);

// Applies a SnapshotBaselineMessage to ClientWorldState, resetting entities to the baseline
// and filtering transient events through EventDeduplicator.
SnapshotApplyResult applyBaselineSnapshot(ClientWorldState &state, std::uint32_t packetEpoch,
                                          const net::SnapshotBaselineMessage &baseline,
                                          EventDeduplicator &dedup);

// Applies a SnapshotDeltaMessage to ClientWorldState, enforcing epoch checks, baseline matching,
// generation checks (rejecting stale generations), explicit spawns/despawns, and event dedup.
SnapshotApplyResult applyDeltaSnapshot(ClientWorldState &state, std::uint32_t packetEpoch,
                                       const net::SnapshotDeltaMessage &delta,
                                       EventDeduplicator &dedup);

} // namespace nodetool::game::replication
