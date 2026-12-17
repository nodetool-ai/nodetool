#pragma once
// Thread affinity: pure data types and single-threaded simulation/client helpers.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "network/Protocol.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game::replication {

enum class PropAudience : std::uint8_t {
  All = 0,
  Owner = 1,
};

struct AuthoritativeProp {
  net::ReplicatedProp prop;
  PropAudience audience = PropAudience::All;
  bool operator==(const AuthoritativeProp &) const = default;
};

struct AuthoritativeEntityState {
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
  std::vector<AuthoritativeProp> props;
  bool operator==(const AuthoritativeEntityState &) const = default;
};

struct AuthoritativeWorldState {
  std::uint32_t matchEpoch = 1;
  std::uint32_t serverTick = 0;
  std::uint64_t serverTimeMs = 0;
  std::uint8_t dimension = 3;
  double score = 0.0;
  std::string sceneId;
  std::vector<net::ReplicatedPlayer> roster;
  std::vector<AuthoritativeEntityState> entities;
  std::vector<net::ReplicatedEvent> transientEvents;
  std::vector<net::ReplicatedEvent> persistentEffects;
  bool operator==(const AuthoritativeWorldState &) const = default;
};

struct EventKey {
  std::uint32_t epoch = 0;
  std::uint32_t tick = 0;
  std::uint16_t ordinal = 0;

  auto operator<=>(const EventKey &) const = default;
};

// Reconstructed client-side world state independently decoded from NGMP snapshots
// (contains zero SessionSnapshot or Jolt bytes).
struct ClientWorldState {
  static constexpr std::size_t kMaxSnapshotHistory = 16;

  struct StoredSnapshot {
    std::uint32_t snapshotId = 0;
    std::map<std::uint32_t, net::ReplicatedEntity> entitiesByHandle;
    std::map<std::string, std::uint32_t, std::less<>> handleByEntityId;
    std::vector<net::ReplicatedEvent> persistentEffects;
  };

  bool hasBaseline = false;
  std::uint32_t matchEpoch = 0;
  std::uint32_t snapshotId = 0;
  std::uint32_t serverTick = 0;
  std::uint64_t serverTimeMs = 0;
  std::uint8_t dimension = 3;
  double score = 0.0;
  std::string sceneId;
  std::vector<net::ReplicatedPlayer> roster;
  std::map<std::uint32_t, net::ReplicatedEntity> entitiesByHandle;
  std::map<std::string, std::uint32_t, std::less<>> handleByEntityId;
  std::vector<net::ReplicatedEvent> persistentEffects;
  std::deque<StoredSnapshot> snapshotHistory;

  void clearForEpoch(std::uint32_t newEpoch) {
    hasBaseline = false;
    matchEpoch = newEpoch;
    snapshotId = 0;
    serverTick = 0;
    serverTimeMs = 0;
    score = 0.0;
    sceneId.clear();
    roster.clear();
    entitiesByHandle.clear();
    handleByEntityId.clear();
    persistentEffects.clear();
    snapshotHistory.clear();
  }

  void recordCurrentInHistory() {
    if (snapshotId == 0) {
      return;
    }
    if (snapshotHistory.size() >= kMaxSnapshotHistory) {
      snapshotHistory.pop_front();
    }
    snapshotHistory.push_back(
        StoredSnapshot{snapshotId, entitiesByHandle, handleByEntityId, persistentEffects});
  }

  const StoredSnapshot *findSnapshotInHistory(std::uint32_t id) const noexcept {
    for (auto it = snapshotHistory.rbegin(); it != snapshotHistory.rend(); ++it) {
      if (it->snapshotId == id) {
        return &(*it);
      }
    }
    return nullptr;
  }

  const net::ReplicatedEntity *findByEntityId(std::string_view entityId) const noexcept {
    const auto it = handleByEntityId.find(entityId);
    if (it == handleByEntityId.end()) {
      return nullptr;
    }
    const auto entIt = entitiesByHandle.find(it->second);
    return (entIt != entitiesByHandle.end()) ? &entIt->second : nullptr;
  }
};

// Allocates compact (handle, generation) pairs scoped to a match epoch.
// Despawned handles are recycled onto a free list with an incremented generation
// so clients can reliably reject stale updates for recycled handles.
// Thread affinity: single simulation thread only.
class EntityHandleAllocator {
public:
  static constexpr std::uint32_t kMaxHandles = static_cast<std::uint32_t>(net::kMaxEntitiesPerSnapshot);

  void resetForEpoch(std::uint32_t newEpoch) {
    epoch_ = newEpoch;
    activeByEntityId_.clear();
    entityIdByHandle_.clear();
    freeHandles_.clear();
    generations_.clear();
    nextHandle_ = 1;
  }

  std::uint32_t epoch() const noexcept { return epoch_; }

  net::EntityHandleGen resolveOrAllocate(const std::string &entityId) {
    if (const auto it = activeByEntityId_.find(entityId); it != activeByEntityId_.end()) {
      return it->second;
    }
    std::uint32_t handle = 0;
    std::uint32_t gen = 1;
    if (!freeHandles_.empty()) {
      handle = freeHandles_.front();
      freeHandles_.pop_front();
      gen = generations_[handle] + 1u;
      if (gen == 0u) {
        gen = 1u;
      }
      generations_[handle] = gen;
    } else {
      handle = nextHandle_++;
      gen = 1u;
      generations_[handle] = gen;
    }
    const net::EntityHandleGen hg{handle, gen};
    activeByEntityId_.emplace(entityId, hg);
    entityIdByHandle_.emplace(handle, entityId);
    return hg;
  }

  std::optional<net::EntityHandleGen> find(std::string_view entityId) const noexcept {
    const auto it = activeByEntityId_.find(entityId);
    if (it == activeByEntityId_.end()) {
      return std::nullopt;
    }
    return it->second;
  }

  std::optional<net::EntityHandleGen> release(std::string_view entityId) {
    const auto it = activeByEntityId_.find(entityId);
    if (it == activeByEntityId_.end()) {
      return std::nullopt;
    }
    const net::EntityHandleGen hg = it->second;
    activeByEntityId_.erase(it);
    entityIdByHandle_.erase(hg.handle);
    freeHandles_.push_back(hg.handle);
    return hg;
  }

  // Reconciles the allocator against the set of live entity IDs for the current tick,
  // releasing any entities that disappeared and returning their despawned handles.
  std::vector<net::EntityHandleGen> releaseMissing(const std::set<std::string, std::less<>> &liveIds) {
    std::vector<net::EntityHandleGen> despawned;
    for (auto it = activeByEntityId_.begin(); it != activeByEntityId_.end();) {
      if (!liveIds.contains(it->first)) {
        const net::EntityHandleGen hg = it->second;
        despawned.push_back(hg);
        entityIdByHandle_.erase(hg.handle);
        freeHandles_.push_back(hg.handle);
        it = activeByEntityId_.erase(it);
      } else {
        ++it;
      }
    }
    return despawned;
  }

  std::size_t activeCount() const noexcept { return activeByEntityId_.size(); }

private:
  std::uint32_t epoch_ = 1;
  std::uint32_t nextHandle_ = 1;
  std::map<std::string, net::EntityHandleGen, std::less<>> activeByEntityId_;
  std::map<std::uint32_t, std::string> entityIdByHandle_;
  std::map<std::uint32_t, std::uint32_t> generations_;
  std::deque<std::uint32_t> freeHandles_;
};

// Bounded transient event deduplicator keyed by (epoch, tick, ordinal).
// Thread affinity: single client loop thread only.
class EventDeduplicator {
public:
  static constexpr std::size_t kMaxTrackedEvents = 2048;

  void resetForEpoch(std::uint32_t newEpoch) {
    epoch_ = newEpoch;
    seenSet_.clear();
    seenOrder_.clear();
  }

  // Returns true only the first time a transient event ID in the active epoch is seen.
  // Persistent effects bypass transient deduplication.
  bool accept(const net::ReplicatedEvent &ev) {
    if (ev.persistent) {
      return true;
    }
    if (epoch_ != 0 && ev.epoch != epoch_) {
      return false;
    }
    const EventKey key{ev.epoch, ev.tick, ev.ordinal};
    if (seenSet_.contains(key)) {
      return false;
    }
    if (seenOrder_.size() >= kMaxTrackedEvents) {
      seenSet_.erase(seenOrder_.front());
      seenOrder_.pop_front();
    }
    seenSet_.insert(key);
    seenOrder_.push_back(key);
    return true;
  }

  std::size_t trackedCount() const noexcept { return seenSet_.size(); }

private:
  std::uint32_t epoch_ = 0;
  std::set<EventKey> seenSet_;
  std::deque<EventKey> seenOrder_;
};

struct ReplicationBandwidthStats {
  std::uint64_t baselinePackets = 0;
  std::uint64_t baselineBytes = 0;
  std::uint64_t deltaPackets = 0;
  std::uint64_t deltaBytes = 0;
  std::size_t maxBaselineBytes = 0;
  std::size_t maxDeltaBytes = 0;
  std::uint64_t staleAcksIgnored = 0;
  std::uint64_t baselineResets = 0;

  std::uint64_t totalBytes() const noexcept { return baselineBytes + deltaBytes; }
  std::uint64_t totalPackets() const noexcept { return baselinePackets + deltaPackets; }

  double averageBaselineBytes() const noexcept {
    return baselinePackets > 0 ? static_cast<double>(baselineBytes) / static_cast<double>(baselinePackets)
                               : 0.0;
  }

  double averageDeltaBytes() const noexcept {
    return deltaPackets > 0 ? static_cast<double>(deltaBytes) / static_cast<double>(deltaPackets) : 0.0;
  }

  double averageKiBPerSecond(double durationSeconds) const noexcept {
    if (durationSeconds <= 0.0) {
      return 0.0;
    }
    return (static_cast<double>(totalBytes()) / durationSeconds) / 1024.0;
  }
};

} // namespace nodetool::game::replication
