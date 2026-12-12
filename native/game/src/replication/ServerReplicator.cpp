#include "replication/ServerReplicator.h"
#include <algorithm>
#include <set>

namespace nodetool::game::replication {
namespace {

bool persistentEffectMatches(const net::ReplicatedEvent &a,
                             const net::ReplicatedEvent &b) noexcept {
  return a.kind == b.kind && a.entityId == b.entityId && a.detail == b.detail;
}

} // namespace

void ServerReplicator::registerPeer(net::ConnectionId connectionId, std::uint32_t playerId,
                                    std::uint32_t currentTick) {
  PeerReplicationState state;
  state.connectionId = connectionId;
  state.playerId = playerId;
  state.needsBaseline = true;
  state.ackedEpoch = 0;
  state.ackedSnapshotId = 0;
  state.minAcceptableSnapshotId = nextSnapshotId_;
  // Late joiners never replay historical transient events from earlier ticks.
  state.ackedEventCursor = EventCursor{currentTick, kAllOrdinalsInTick};
  state.joinTick = currentTick;
  peers_.insert_or_assign(connectionId, std::move(state));
}

void ServerReplicator::removePeer(net::ConnectionId connectionId) { peers_.erase(connectionId); }

void ServerReplicator::onSceneTransition(std::uint32_t newEpoch, std::uint32_t serverTick) {
  matchEpoch_ = newEpoch;
  handles_.resetForEpoch(newEpoch);
  transientEventHistory_.clear();
  for (auto &[cid, peer] : peers_) {
    (void)cid;
    peer.needsBaseline = true;
    peer.ackedEpoch = 0;
    peer.ackedSnapshotId = 0;
    peer.minAcceptableSnapshotId = nextSnapshotId_;
    peer.ackedEventCursor = EventCursor{serverTick, kAllOrdinalsInTick};
    peer.ackedEntities.clear();
    peer.ackedPersistentEffects.clear();
    peer.inFlightSnapshots.clear();
  }
}

void ServerReplicator::updateWorldState(AuthoritativeWorldState world) {
  if (world.matchEpoch != matchEpoch_) {
    onSceneTransition(world.matchEpoch, world.serverTick);
  }

  std::set<std::string, std::less<>> liveIds;
  for (const auto &ent : world.entities) {
    liveIds.insert(ent.entityId);
  }
  (void)handles_.releaseMissing(liveIds);

  for (auto &ent : world.entities) {
    const net::EntityHandleGen hg = handles_.resolveOrAllocate(ent.entityId);
    ent.handle = hg.handle;
    ent.generation = hg.generation;
  }

  // Stamp epoch on transient events and buffer them for delta peers without truncating at a single
  // snapshot's 256-event wire cap (overflow events paginate across subsequent snapshots).
  if (!world.transientEvents.empty()) {
    TickEventBucket bucket;
    bucket.tick = world.serverTick;
    bucket.events.reserve(std::min(world.transientEvents.size(), kMaxBufferedEventsPerTick));
    for (auto ev : world.transientEvents) {
      if (bucket.events.size() >= kMaxBufferedEventsPerTick) {
        break;
      }
      ev.epoch = matchEpoch_;
      ev.tick = world.serverTick;
      ev.persistent = false;
      ev.persistentRemoved = false;
      bucket.events.push_back(std::move(ev));
    }
    std::stable_sort(bucket.events.begin(), bucket.events.end(),
                     [](const net::ReplicatedEvent &a, const net::ReplicatedEvent &b) {
                       return a.ordinal < b.ordinal;
                     });
    if (!transientEventHistory_.empty() && transientEventHistory_.back().tick == bucket.tick) {
      transientEventHistory_.back() = std::move(bucket);
    } else {
      if (transientEventHistory_.size() >= kMaxBufferedEventTicks) {
        transientEventHistory_.pop_front();
      }
      transientEventHistory_.push_back(std::move(bucket));
    }
  }

  for (auto &pe : world.persistentEffects) {
    pe.epoch = matchEpoch_;
    pe.persistent = true;
    pe.persistentRemoved = false;
  }

  latestWorld_ = std::move(world);
  hasWorldState_ = true;
}

void ServerReplicator::requestBaselineForPeer(net::ConnectionId connectionId) {
  const auto it = peers_.find(connectionId);
  if (it == peers_.end()) {
    return;
  }
  it->second.needsBaseline = true;
  it->second.ackedSnapshotId = 0;
  it->second.minAcceptableSnapshotId = nextSnapshotId_;
  it->second.ackedEntities.clear();
  it->second.ackedPersistentEffects.clear();
  it->second.inFlightSnapshots.clear();
  it->second.bandwidth.baselineResets += 1;
  totalStats_.baselineResets += 1;
}

void ServerReplicator::onSnapshotAck(net::ConnectionId connectionId, std::uint32_t snapshotId,
                                     std::uint32_t ackEpoch) {
  const auto it = peers_.find(connectionId);
  if (it == peers_.end()) {
    return;
  }
  auto &peer = it->second;

  // Explicit client request for a fresh baseline (snapshotId == 0).
  if (snapshotId == 0u) {
    requestBaselineForPeer(connectionId);
    return;
  }

  if (ackEpoch != matchEpoch_) {
    peer.bandwidth.staleAcksIgnored += 1;
    totalStats_.staleAcksIgnored += 1;
    return;
  }

  // Ignore acks predating a baseline reset / recovery boundary without invalidating recovery.
  if (snapshotId < peer.minAcceptableSnapshotId) {
    peer.bandwidth.staleAcksIgnored += 1;
    totalStats_.staleAcksIgnored += 1;
    return;
  }

  if (peer.ackedEpoch == matchEpoch_ && snapshotId <= peer.ackedSnapshotId) {
    peer.bandwidth.staleAcksIgnored += 1;
    totalStats_.staleAcksIgnored += 1;
    return;
  }

  // Ignore acks older than the retained in-flight window (or unknown IDs) without wiping newer
  // in-flight snapshots.
  if (peer.inFlightSnapshots.empty() || snapshotId < peer.inFlightSnapshots.front().snapshotId) {
    peer.bandwidth.staleAcksIgnored += 1;
    totalStats_.staleAcksIgnored += 1;
    return;
  }

  auto histIt = std::find_if(peer.inFlightSnapshots.begin(), peer.inFlightSnapshots.end(),
                             [snapshotId](const SnapshotHistoryEntry &entry) {
                               return entry.snapshotId == snapshotId;
                             });
  if (histIt == peer.inFlightSnapshots.end()) {
    peer.bandwidth.staleAcksIgnored += 1;
    totalStats_.staleAcksIgnored += 1;
    return;
  }

  peer.needsBaseline = false;
  peer.ackedEpoch = matchEpoch_;
  peer.ackedSnapshotId = histIt->snapshotId;
  if (peer.ackedEventCursor < histIt->ackedEventCursor) {
    peer.ackedEventCursor = histIt->ackedEventCursor;
  }
  peer.ackedEntities = std::move(histIt->entities);
  peer.ackedPersistentEffects = std::move(histIt->persistentEffects);

  // Prune all snapshots up to and including the newly acknowledged one.
  peer.inFlightSnapshots.erase(peer.inFlightSnapshots.begin(), histIt + 1);
}

std::vector<net::ReplicatedEvent>
ServerReplicator::collectTransientEventsSince(EventCursor afterCursor, std::uint32_t upToTick,
                                              std::size_t maxCount, bool &outTruncated,
                                              EventCursor &outLastIncluded) const {
  std::vector<net::ReplicatedEvent> out;
  outTruncated = false;
  outLastIncluded = afterCursor;
  for (const auto &bucket : transientEventHistory_) {
    if (bucket.tick < afterCursor.tick || bucket.tick > upToTick) {
      continue;
    }
    for (const auto &ev : bucket.events) {
      const EventCursor evCursor{bucket.tick, static_cast<std::uint32_t>(ev.ordinal)};
      if (!(afterCursor < evCursor)) {
        continue;
      }
      if (out.size() >= maxCount) {
        outTruncated = true;
        return out;
      }
      out.push_back(ev);
      outLastIncluded = evCursor;
    }
  }
  return out;
}

std::optional<PeerSnapshotPacket>
ServerReplicator::buildSnapshotForPeer(net::ConnectionId connectionId, std::uint64_t nowMs) {
  if (!hasWorldState_) {
    return std::nullopt;
  }
  const auto it = peers_.find(connectionId);
  if (it == peers_.end()) {
    return std::nullopt;
  }
  auto &peer = it->second;

  if (nextSnapshotId_ == 0u) {
    nextSnapshotId_ = 1u;
  }
  const std::uint32_t snapId = nextSnapshotId_++;

  // Build recipient-filtered entity map for this peer (strict Owner vs All filtering).
  std::map<std::uint32_t, net::ReplicatedEntity> currentFiltered;
  for (const auto &ent : latestWorld_.entities) {
    if (currentFiltered.size() >= net::kMaxEntitiesPerSnapshot) {
      break;
    }
    net::ReplicatedEntity filtered = filterEntityForRecipient(ent, peer.playerId);
    currentFiltered.emplace(filtered.handle, std::move(filtered));
  }

  const bool sendBaseline =
      peer.needsBaseline || peer.ackedEpoch != matchEpoch_ || peer.ackedSnapshotId == 0u;

  PeerSnapshotPacket pkt;
  pkt.isBaseline = sendBaseline;
  pkt.snapshotId = snapId;
  pkt.matchEpoch = matchEpoch_;
  pkt.serverTick = latestWorld_.serverTick;

  std::map<std::uint32_t, net::ReplicatedEntity> transmittedEntities;
  std::vector<net::ReplicatedEvent> transmittedPersistent;
  EventCursor snapshotEventCursor = peer.ackedEventCursor;

  if (sendBaseline) {
    net::SnapshotBaselineMessage msg;
    msg.snapshotId = snapId;
    msg.serverTick = latestWorld_.serverTick;
    msg.serverTimeMs = nowMs;
    msg.dimension = latestWorld_.dimension;
    msg.score = latestWorld_.score;
    msg.sceneId = latestWorld_.sceneId;
    msg.roster = latestWorld_.roster;
    msg.entities.reserve(currentFiltered.size());
    for (const auto &[handle, ent] : currentFiltered) {
      (void)handle;
      msg.entities.push_back(ent);
    }
    transmittedEntities = std::move(currentFiltered);

    // Include current persistent effects; only include transient events strictly after the peer's
    // event cursor (never replay historical transient sounds to a late joiner).
    for (const auto &pe : latestWorld_.persistentEffects) {
      if (msg.events.size() >= net::kMaxEventsPerSnapshot) {
        break;
      }
      msg.events.push_back(pe);
      transmittedPersistent.push_back(pe);
    }
    const std::size_t remainingSlots = net::kMaxEventsPerSnapshot - msg.events.size();
    bool truncated = false;
    EventCursor lastIncluded = peer.ackedEventCursor;
    const auto freshEvents = collectTransientEventsSince(
        peer.ackedEventCursor, latestWorld_.serverTick, remainingSlots, truncated, lastIncluded);
    for (const auto &ev : freshEvents) {
      msg.events.push_back(ev);
    }
    if (truncated) {
      snapshotEventCursor = lastIncluded;
    } else {
      const EventCursor endOfTick{latestWorld_.serverTick, kAllOrdinalsInTick};
      snapshotEventCursor = (peer.ackedEventCursor < endOfTick) ? endOfTick : peer.ackedEventCursor;
    }
    pkt.payload = std::move(msg);
  } else {
    net::SnapshotDeltaMessage msg;
    msg.snapshotId = snapId;
    msg.baselineSnapshotId = peer.ackedSnapshotId;
    msg.serverTick = latestWorld_.serverTick;
    msg.serverTimeMs = nowMs;
    msg.dimension = latestWorld_.dimension;
    msg.score = latestWorld_.score;
    msg.roster = latestWorld_.roster;

    // Reconstruct the exact entity state the client will hold after applying this delta so
    // epsilon-suppressed components never advance the server's reference state (zero drift).
    transmittedEntities = peer.ackedEntities;

    // 1. Detect despawns (entities in ackedEntities that are absent or replaced by new generation).
    for (const auto &[handle, oldEnt] : peer.ackedEntities) {
      const auto curIt = currentFiltered.find(handle);
      if (curIt == currentFiltered.end() || curIt->second.generation != oldEnt.generation) {
        if (msg.removedEntities.size() < net::kMaxDeltaRemovedEntities) {
          msg.removedEntities.push_back(net::EntityHandleGen{oldEnt.handle, oldEnt.generation});
          transmittedEntities.erase(handle);
        }
      }
    }

    // 2. Detect spawns (new handle or incremented generation) vs component-bitmask deltas.
    for (const auto &[handle, curEnt] : currentFiltered) {
      const auto oldIt = peer.ackedEntities.find(handle);
      if (oldIt == peer.ackedEntities.end() || oldIt->second.generation != curEnt.generation) {
        if (msg.changedEntities.size() < net::kMaxEntitiesPerSnapshot) {
          msg.changedEntities.push_back(curEnt);
          transmittedEntities.insert_or_assign(handle, curEnt);
        }
      } else {
        auto delta = computeEntityDelta(oldIt->second, curEnt);
        if (delta.has_value() && msg.entityDeltas.size() < net::kMaxEntitiesPerSnapshot) {
          applyEntityDelta(transmittedEntities.at(handle), *delta);
          msg.entityDeltas.push_back(std::move(*delta));
        }
      }
    }

    // 3. Synchronize persistent effect removals and additions relative to the peer's acknowledged
    // persistent effect set so connected clients match fresh baselines.
    transmittedPersistent = peer.ackedPersistentEffects;
    for (const auto &oldPe : peer.ackedPersistentEffects) {
      const bool stillActive = std::any_of(
          latestWorld_.persistentEffects.begin(), latestWorld_.persistentEffects.end(),
          [&](const net::ReplicatedEvent &cur) { return persistentEffectMatches(cur, oldPe); });
      if (!stillActive && msg.events.size() < net::kMaxEventsPerSnapshot) {
        net::ReplicatedEvent remEv = oldPe;
        remEv.epoch = matchEpoch_;
        remEv.tick = latestWorld_.serverTick;
        remEv.persistent = true;
        remEv.persistentRemoved = true;
        msg.events.push_back(std::move(remEv));
        std::erase_if(transmittedPersistent,
                      [&](const net::ReplicatedEvent &cur) {
                        return persistentEffectMatches(cur, oldPe);
                      });
      }
    }
    for (const auto &newPe : latestWorld_.persistentEffects) {
      const bool alreadyAcked = std::any_of(
          peer.ackedPersistentEffects.begin(), peer.ackedPersistentEffects.end(),
          [&](const net::ReplicatedEvent &cur) { return persistentEffectMatches(cur, newPe); });
      if (!alreadyAcked && msg.events.size() < net::kMaxEventsPerSnapshot) {
        net::ReplicatedEvent addEv = newPe;
        addEv.epoch = matchEpoch_;
        addEv.persistent = true;
        addEv.persistentRemoved = false;
        msg.events.push_back(addEv);
        transmittedPersistent.push_back(std::move(addEv));
      }
    }

    // 4. Include transient events strictly after peer's last acknowledged (tick, ordinal) cursor.
    const std::size_t remainingSlots = net::kMaxEventsPerSnapshot - msg.events.size();
    bool truncated = false;
    EventCursor lastIncluded = peer.ackedEventCursor;
    const auto freshEvents = collectTransientEventsSince(
        peer.ackedEventCursor, latestWorld_.serverTick, remainingSlots, truncated, lastIncluded);
    for (const auto &ev : freshEvents) {
      msg.events.push_back(ev);
    }
    if (truncated) {
      snapshotEventCursor = lastIncluded;
    } else {
      const EventCursor endOfTick{latestWorld_.serverTick, kAllOrdinalsInTick};
      snapshotEventCursor = (peer.ackedEventCursor < endOfTick) ? endOfTick : peer.ackedEventCursor;
    }
    pkt.payload = std::move(msg);
  }

  // Record snapshot in bounded in-flight history so acking it promotes the peer's reference base.
  if (peer.inFlightSnapshots.size() >= kMaxPeerInFlightSnapshots) {
    peer.inFlightSnapshots.pop_front();
  }
  SnapshotHistoryEntry hist;
  hist.snapshotId = snapId;
  hist.serverTick = latestWorld_.serverTick;
  hist.ackedEventCursor = snapshotEventCursor;
  hist.entities = std::move(transmittedEntities);
  hist.persistentEffects = std::move(transmittedPersistent);
  peer.inFlightSnapshots.push_back(std::move(hist));

  return pkt;
}

void ServerReplicator::recordEncodedBytes(net::ConnectionId connectionId, bool isBaseline,
                                          std::size_t wireBytes) {
  auto record = [&](ReplicationBandwidthStats &stats) {
    if (isBaseline) {
      stats.baselinePackets += 1;
      stats.baselineBytes += wireBytes;
      stats.maxBaselineBytes = std::max(stats.maxBaselineBytes, wireBytes);
    } else {
      stats.deltaPackets += 1;
      stats.deltaBytes += wireBytes;
      stats.maxDeltaBytes = std::max(stats.maxDeltaBytes, wireBytes);
    }
  };
  record(totalStats_);
  if (const auto it = peers_.find(connectionId); it != peers_.end()) {
    record(it->second.bandwidth);
  }
}

std::optional<ReplicationBandwidthStats>
ServerReplicator::peerBandwidth(net::ConnectionId connectionId) const {
  const auto it = peers_.find(connectionId);
  if (it == peers_.end()) {
    return std::nullopt;
  }
  return it->second.bandwidth;
}

bool ServerReplicator::peerHasAckedBaseline(net::ConnectionId connectionId) const noexcept {
  const auto it = peers_.find(connectionId);
  return it != peers_.end() && !it->second.needsBaseline && it->second.ackedEpoch == matchEpoch_ &&
         it->second.ackedSnapshotId != 0u;
}

std::uint32_t ServerReplicator::peerAckedSnapshotId(net::ConnectionId connectionId) const noexcept {
  const auto it = peers_.find(connectionId);
  if (it == peers_.end() || it->second.ackedEpoch != matchEpoch_) {
    return 0u;
  }
  return it->second.ackedSnapshotId;
}

} // namespace nodetool::game::replication
