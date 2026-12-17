#include "replication/ReplicationCodec.h"
#include <algorithm>
#include <cmath>

namespace nodetool::game::replication {
namespace {

constexpr float kFloatEpsilon = 1e-5f;

bool approxEqual(float a, float b) noexcept { return std::fabs(a - b) <= kFloatEpsilon; }

template <std::size_t N>
bool approxEqualArray(const std::array<float, N> &a, const std::array<float, N> &b) noexcept {
  for (std::size_t i = 0; i < N; ++i) {
    if (!approxEqual(a[i], b[i])) {
      return false;
    }
  }
  return true;
}

bool propsEqual(const std::vector<net::ReplicatedProp> &a,
                const std::vector<net::ReplicatedProp> &b) noexcept {
  if (a.size() != b.size()) {
    return false;
  }
  for (std::size_t i = 0; i < a.size(); ++i) {
    if (a[i].key != b[i].key || a[i].kind != b[i].kind) {
      return false;
    }
    switch (a[i].kind) {
    case net::ReplicatedPropKind::Bool:
      if (a[i].boolValue != b[i].boolValue) {
        return false;
      }
      break;
    case net::ReplicatedPropKind::Number:
      if (std::fabs(a[i].numberValue - b[i].numberValue) > 1e-9) {
        return false;
      }
      break;
    case net::ReplicatedPropKind::String:
      if (a[i].stringValue != b[i].stringValue) {
        return false;
      }
      break;
    }
  }
  return true;
}

} // namespace

net::ReplicatedEntity filterEntityForRecipient(const AuthoritativeEntityState &entity,
                                               std::uint32_t recipientPlayerId) {
  net::ReplicatedEntity out;
  out.handle = entity.handle;
  out.generation = entity.generation;
  out.ownerPlayerId = entity.ownerPlayerId;
  out.entityFlags = entity.entityFlags;
  out.entityId = entity.entityId.substr(0, net::kMaxStringBytes);
  out.position = entity.position;
  out.rotation = entity.rotation;
  out.scale = entity.scale;
  out.linearVelocity = entity.linearVelocity;
  out.angularVelocity = entity.angularVelocity;
  out.platformVelocity = ((entity.entityFlags & net::kEntityFlagHasMotorState) != 0u)
                             ? entity.platformVelocity
                             : std::array<float, 3>{0.0f, 0.0f, 0.0f};
  out.animation = entity.animation.substr(0, net::kMaxStringBytes);
  out.animationTime = entity.animationTime;

  out.props.reserve(std::min(entity.props.size(), net::kMaxEntityProps));
  for (const auto &ap : entity.props) {
    if (out.props.size() >= net::kMaxEntityProps) {
      break;
    }
    if (ap.audience == PropAudience::Owner &&
        (entity.ownerPlayerId == 0 || recipientPlayerId != entity.ownerPlayerId)) {
      continue;
    }
    out.props.push_back(ap.prop);
  }
  return out;
}

std::optional<net::ReplicatedEntityDelta>
computeEntityDelta(const net::ReplicatedEntity &base, const net::ReplicatedEntity &current) {
  if (base.handle != current.handle || base.generation != current.generation) {
    return std::nullopt;
  }

  net::ReplicatedEntityDelta delta;
  delta.handle = current.handle;
  delta.generation = current.generation;

  if (!approxEqualArray(base.position, current.position) ||
      !approxEqualArray(base.rotation, current.rotation)) {
    delta.changedMask |= net::kDeltaMaskTransform;
    delta.position = current.position;
    delta.rotation = current.rotation;
  }
  if (!approxEqualArray(base.scale, current.scale)) {
    delta.changedMask |= net::kDeltaMaskScale;
    delta.scale = current.scale;
  }
  if (!approxEqualArray(base.linearVelocity, current.linearVelocity)) {
    delta.changedMask |= net::kDeltaMaskLinearVelocity;
    delta.linearVelocity = current.linearVelocity;
  }
  if (!approxEqualArray(base.angularVelocity, current.angularVelocity)) {
    delta.changedMask |= net::kDeltaMaskAngularVelocity;
    delta.angularVelocity = current.angularVelocity;
  }
  const bool motorChanged =
      ((base.entityFlags & net::kEntityFlagHasMotorState) != 0u ||
       (current.entityFlags & net::kEntityFlagHasMotorState) != 0u) &&
      !approxEqualArray(base.platformVelocity, current.platformVelocity);
  if (base.entityFlags != current.entityFlags || motorChanged) {
    delta.changedMask |= net::kDeltaMaskFlagsAndMotor;
    delta.entityFlags = current.entityFlags;
    delta.platformVelocity = current.platformVelocity;
  }
  if (base.animation != current.animation || !approxEqual(base.animationTime, current.animationTime)) {
    delta.changedMask |= net::kDeltaMaskAnimation;
    delta.animation = current.animation;
    delta.animationTime = current.animationTime;
  }
  if (base.ownerPlayerId != current.ownerPlayerId) {
    delta.changedMask |= net::kDeltaMaskOwner;
    delta.ownerPlayerId = current.ownerPlayerId;
  }
  if (!propsEqual(base.props, current.props)) {
    delta.changedMask |= net::kDeltaMaskProps;
    delta.props = current.props;
  }

  if (delta.changedMask == 0u) {
    return std::nullopt;
  }
  return delta;
}

void applyEntityDelta(net::ReplicatedEntity &target, const net::ReplicatedEntityDelta &ed) {
  if ((ed.changedMask & net::kDeltaMaskTransform) != 0u) {
    target.position = ed.position;
    target.rotation = ed.rotation;
  }
  if ((ed.changedMask & net::kDeltaMaskScale) != 0u) {
    target.scale = ed.scale;
  }
  if ((ed.changedMask & net::kDeltaMaskLinearVelocity) != 0u) {
    target.linearVelocity = ed.linearVelocity;
  }
  if ((ed.changedMask & net::kDeltaMaskAngularVelocity) != 0u) {
    target.angularVelocity = ed.angularVelocity;
  }
  if ((ed.changedMask & net::kDeltaMaskFlagsAndMotor) != 0u) {
    target.entityFlags = ed.entityFlags;
    target.platformVelocity = ((ed.entityFlags & net::kEntityFlagHasMotorState) != 0u)
                                  ? ed.platformVelocity
                                  : std::array<float, 3>{0.0f, 0.0f, 0.0f};
  }
  if ((ed.changedMask & net::kDeltaMaskAnimation) != 0u) {
    target.animation = ed.animation;
    target.animationTime = ed.animationTime;
  }
  if ((ed.changedMask & net::kDeltaMaskOwner) != 0u) {
    target.ownerPlayerId = ed.ownerPlayerId;
  }
  if ((ed.changedMask & net::kDeltaMaskProps) != 0u) {
    target.props = ed.props;
  }
}

SnapshotApplyResult applyBaselineSnapshot(ClientWorldState &state, std::uint32_t packetEpoch,
                                          const net::SnapshotBaselineMessage &baseline,
                                          EventDeduplicator &dedup) {
  SnapshotApplyResult result;
  if (packetEpoch == 0 || (state.matchEpoch != 0 && packetEpoch < state.matchEpoch)) {
    result.status = SnapshotApplyStatus::IgnoredStaleEpoch;
    return result;
  }
  if (state.hasBaseline && packetEpoch == state.matchEpoch &&
      baseline.snapshotId <= state.snapshotId) {
    result.status = SnapshotApplyStatus::IgnoredStaleSnapshot;
    return result;
  }

  if (packetEpoch != state.matchEpoch) {
    state.clearForEpoch(packetEpoch);
    dedup.resetForEpoch(packetEpoch);
  }

  state.hasBaseline = true;
  state.matchEpoch = packetEpoch;
  state.snapshotId = baseline.snapshotId;
  state.serverTick = baseline.serverTick;
  state.serverTimeMs = baseline.serverTimeMs;
  state.dimension = baseline.dimension;
  state.score = baseline.score;
  state.sceneId = baseline.sceneId;
  state.roster = baseline.roster;

  state.entitiesByHandle.clear();
  state.handleByEntityId.clear();
  for (const auto &ent : baseline.entities) {
    state.entitiesByHandle.insert_or_assign(ent.handle, ent);
    state.handleByEntityId.insert_or_assign(ent.entityId, ent.handle);
  }

  state.persistentEffects.clear();
  for (const auto &ev : baseline.events) {
    if (ev.persistent) {
      if (!ev.persistentRemoved) {
        state.persistentEffects.push_back(ev);
      }
    } else if (dedup.accept(ev)) {
      result.acceptedEvents.push_back(ev);
    }
  }
  state.recordCurrentInHistory();

  result.status = SnapshotApplyStatus::Applied;
  return result;
}

SnapshotApplyResult applyDeltaSnapshot(ClientWorldState &state, std::uint32_t packetEpoch,
                                       const net::SnapshotDeltaMessage &delta,
                                       EventDeduplicator &dedup) {
  SnapshotApplyResult result;
  if (packetEpoch == 0 || (state.matchEpoch != 0 && packetEpoch < state.matchEpoch)) {
    result.status = SnapshotApplyStatus::IgnoredStaleEpoch;
    return result;
  }
  if (!state.hasBaseline || packetEpoch != state.matchEpoch) {
    result.status = SnapshotApplyStatus::MissingBaseline;
    return result;
  }
  if (delta.snapshotId <= state.snapshotId) {
    result.status = SnapshotApplyStatus::IgnoredStaleSnapshot;
    return result;
  }
  if (delta.baselineSnapshotId == 0) {
    result.status = SnapshotApplyStatus::MissingBaseline;
    return result;
  }

  std::map<std::uint32_t, net::ReplicatedEntity> workingEntities;
  std::map<std::string, std::uint32_t, std::less<>> workingIds;
  std::vector<net::ReplicatedEvent> workingPersistentEffects;
  if (delta.baselineSnapshotId == state.snapshotId) {
    workingEntities = state.entitiesByHandle;
    workingIds = state.handleByEntityId;
    workingPersistentEffects = state.persistentEffects;
  } else if (const auto *hist = state.findSnapshotInHistory(delta.baselineSnapshotId);
             hist != nullptr) {
    workingEntities = hist->entitiesByHandle;
    workingIds = hist->handleByEntityId;
    workingPersistentEffects = hist->persistentEffects;
  } else {
    result.status = SnapshotApplyStatus::MissingBaseline;
    return result;
  }

  // Validate delta entity handles before mutating state so a missing entity triggers a clean
  // baseline request without corrupting the reconstructed world.
  for (const auto &ed : delta.entityDeltas) {
    const auto it = workingEntities.find(ed.handle);
    if (it == workingEntities.end()) {
      result.status = SnapshotApplyStatus::MissingBaseline;
      return result;
    }
    if (ed.generation > it->second.generation) {
      result.status = SnapshotApplyStatus::MissingBaseline;
      return result;
    }
  }

  // Apply explicit despawns, ignoring stale generations.
  for (const auto &rem : delta.removedEntities) {
    const auto it = workingEntities.find(rem.handle);
    if (it == workingEntities.end()) {
      result.staleGenerationsIgnored += 1;
      continue;
    }
    if (it->second.generation != rem.generation) {
      result.staleGenerationsIgnored += 1;
      continue;
    }
    const auto idIt = workingIds.find(it->second.entityId);
    if (idIt != workingIds.end() && idIt->second == rem.handle) {
      workingIds.erase(idIt);
    }
    workingEntities.erase(it);
  }

  // Apply explicit spawns / full entity updates, rejecting stale generations.
  for (const auto &ent : delta.changedEntities) {
    const auto it = workingEntities.find(ent.handle);
    if (it != workingEntities.end()) {
      if (ent.generation < it->second.generation) {
        result.staleGenerationsIgnored += 1;
        continue;
      }
      if (it->second.entityId != ent.entityId) {
        const auto oldIdIt = workingIds.find(it->second.entityId);
        if (oldIdIt != workingIds.end() && oldIdIt->second == ent.handle) {
          workingIds.erase(oldIdIt);
        }
      }
    }
    workingEntities.insert_or_assign(ent.handle, ent);
    workingIds.insert_or_assign(ent.entityId, ent.handle);
  }

  // Apply component-bitmask deltas for existing entities, ignoring stale generations.
  for (const auto &ed : delta.entityDeltas) {
    const auto it = workingEntities.find(ed.handle);
    if (it == workingEntities.end() || ed.generation < it->second.generation) {
      result.staleGenerationsIgnored += 1;
      continue;
    }
    applyEntityDelta(it->second, ed);
  }

  for (const auto &ev : delta.events) {
    if (ev.persistent) {
      auto matches = [&](const net::ReplicatedEvent &cur) {
        return cur.kind == ev.kind && cur.entityId == ev.entityId && cur.detail == ev.detail;
      };
      if (ev.persistentRemoved) {
        std::erase_if(workingPersistentEffects, matches);
      } else {
        const auto existing =
            std::find_if(workingPersistentEffects.begin(), workingPersistentEffects.end(), matches);
        if (existing == workingPersistentEffects.end()) {
          workingPersistentEffects.push_back(ev);
        } else {
          *existing = ev;
        }
      }
    } else if (dedup.accept(ev)) {
      result.acceptedEvents.push_back(ev);
    }
  }

  state.entitiesByHandle = std::move(workingEntities);
  state.handleByEntityId = std::move(workingIds);
  state.persistentEffects = std::move(workingPersistentEffects);
  state.snapshotId = delta.snapshotId;
  state.serverTick = delta.serverTick;
  state.serverTimeMs = delta.serverTimeMs;
  state.dimension = delta.dimension;
  state.score = delta.score;
  state.roster = delta.roster;
  state.recordCurrentInHistory();

  result.status = SnapshotApplyStatus::Applied;
  return result;
}

} // namespace nodetool::game::replication
