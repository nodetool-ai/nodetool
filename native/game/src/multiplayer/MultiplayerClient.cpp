#include "multiplayer/MultiplayerClient.h"
#include <algorithm>
#include <cmath>

namespace nodetool::game::multiplayer {

const PresentationEntity *PresentationView::findEntity(std::string_view entityId) const noexcept {
  for (const auto &e : entities) {
    if (e.entityId == entityId) {
      return &e;
    }
  }
  return nullptr;
}

MultiplayerClient::MultiplayerClient(MultiplayerClientConfig config,
                                     net::INetworkTransport &transport,
                                     net::ConnectionId connectionId)
    : config_(std::move(config)), transport_(&transport), connectionId_(connectionId),
      predictor_(config_.predictor), interpolator_(config_.interpolator) {}

void MultiplayerClient::attachTransport(net::INetworkTransport &transport,
                                        net::ConnectionId connectionId) {
  transport_ = &transport;
  connectionId_ = connectionId;
}

std::vector<StaticColliderBox>
MultiplayerClient::extractStaticColliders(const schema::NativeGameScene &scene) {
  std::vector<StaticColliderBox> boxes;
  for (const auto &ent : scene.entities) {
    if (!ent.body.has_value() || ent.body->type != schema::NativeGameBodyType::Static ||
        !ent.collider.has_value()) {
      continue;
    }
    if (const auto *simple = std::get_if<schema::NativeGameColliderOption0>(&*ent.collider)) {
      if (simple->sensor) {
        continue;
      }
      if (simple->shape == schema::NativeGameColliderOption0Shape::Box) {
        StaticColliderBox box;
        box.entityId = ent.id;
        box.position = {static_cast<float>(ent.transform.position[0]),
                        static_cast<float>(ent.transform.position[1]),
                        static_cast<float>(ent.transform.position[2])};
        box.rotation = {static_cast<float>(ent.transform.rotation[0]),
                        static_cast<float>(ent.transform.rotation[1]),
                        static_cast<float>(ent.transform.rotation[2]),
                        static_cast<float>(ent.transform.rotation[3])};
        box.halfExtents = {static_cast<float>(simple->halfExtents[0]),
                           static_cast<float>(simple->halfExtents[1]),
                           static_cast<float>(simple->halfExtents[2])};
        boxes.push_back(std::move(box));
      }
    }
  }
  return boxes;
}

bool MultiplayerClient::sendPacket(net::PacketChannel channel, net::PacketPayload payload,
                                   std::uint32_t tick) {
  if (!transport_ || !transport_->isConnected(connectionId_)) {
    return false;
  }
  net::Packet pkt;
  pkt.header.flags = (channel == net::PacketChannel::ReplaceableState)
                         ? net::kPacketFlagReplaceable
                         : net::kPacketFlagReliable;
  pkt.header.matchEpoch = matchEpoch_;
  pkt.header.sequence = nextClientSeq_++;
  pkt.header.tick = tick;
  pkt.payload = std::move(payload);
  const auto bytes = net::encodePacket(pkt);
  return transport_->send(connectionId_, channel, bytes);
}

bool MultiplayerClient::beginJoin(std::uint64_t nowMs) {
  net::JoinRequestMessage req;
  req.clientProtocolVersion = net::kProtocolVersion;
  req.buildIdentity = config_.buildIdentity;
  req.documentDigest = config_.documentDigest;
  req.assetManifestDigest = config_.assetManifestDigest;
  req.requestedPlayerId = playerId_;
  req.reconnectToken = reconnectToken_;
  state_ = ClientConnectionState::Joining;
  waitingForBaseline_ = true;
  lastPingSentMs_ = nowMs;
  return sendPacket(net::PacketChannel::ReliableOrdered, std::move(req), 0u);
}

void MultiplayerClient::suspend(std::uint64_t nowMs,
                                std::optional<net::DisconnectReason> disconnectReason) {
  (void)nowMs;
  state_ = ClientConnectionState::Suspended;
  predictor_.clearHistory();
  if (disconnectReason.has_value() && transport_ && transport_->isConnected(connectionId_)) {
    transport_->disconnect(connectionId_, *disconnectReason, "client_suspended");
  }
}

bool MultiplayerClient::resume(std::uint64_t nowMs) {
  predictor_.clearHistory();
  waitingForBaseline_ = true;
  if (transport_ && transport_->isConnected(connectionId_) && playerId_ != 0) {
    state_ = ClientConnectionState::Joined;
    return requestFreshBaseline(nowMs);
  }
  return beginJoin(nowMs);
}

bool MultiplayerClient::resumeWithTransport(net::INetworkTransport &newTransport,
                                            net::ConnectionId newConnectionId,
                                            std::uint64_t nowMs) {
  attachTransport(newTransport, newConnectionId);
  predictor_.clearHistory();
  interpolator_.clear();
  worldState_.hasBaseline = false;
  waitingForBaseline_ = true;
  return beginJoin(nowMs);
}

bool MultiplayerClient::requestFreshBaseline(std::uint64_t nowMs) {
  if (!transport_ || !transport_->isConnected(connectionId_)) {
    return false;
  }
  if (lastBaselineRequestMs_ != 0 &&
      nowMs < lastBaselineRequestMs_ + config_.baselineRetryIntervalMs) {
    return false;
  }
  lastBaselineRequestMs_ = nowMs;
  waitingForBaseline_ = true;
  baselineRequestsSent_ += 1;
  net::SnapshotAckMessage req;
  req.snapshotId = 0u; // 0 explicitly requests a fresh baseline.
  req.matchEpoch = matchEpoch_;
  return sendPacket(net::PacketChannel::ReliableOrdered, std::move(req), worldState_.serverTick);
}

std::uint32_t MultiplayerClient::submitLocalInput(const std::array<float, 3> &move,
                                                  const std::array<float, 2> &look, bool jump,
                                                  const std::vector<net::ActionInput> &actions,
                                                  std::uint64_t nowMs, float fixedDt) {
  if (state_ != ClientConnectionState::Joined || playerId_ == 0) {
    return 0u;
  }
  const std::uint32_t seq = nextInputSeq_++;
  if (seq == 0u) {
    nextInputSeq_ = 2u;
  }

  // Immediate local prediction (0 ms local latency: motion visible on the very next frame).
  if (predictor_.initialized() && matchEpoch_ != 0) {
    predictor_.predictLocalStep(matchEpoch_, seq, move, look, jump, fixedDt);
    rebuildPresentationView(nowMs);
  }

  net::InputFrameMessage msg;
  msg.playerId = playerId_;
  msg.inputSeq = seq;
  msg.move = move;
  msg.look = look;
  msg.inputFlags = 0u;
  if (jump) {
    msg.inputFlags |= net::kInputFlagJump;
  }
  if (worldState_.dimension == 2u) {
    msg.inputFlags |= net::kInputFlagMoveIs2D;
  }
  msg.actions = actions;
  (void)sendPacket(net::PacketChannel::ReliableOrdered, std::move(msg), worldState_.serverTick);
  return seq;
}

void MultiplayerClient::updateControlledEntityAndPlatforms() {
  std::string newControlled;
  std::uint32_t ackedSeqFromRoster = lastAckedInputSeq_;
  for (const auto &rp : worldState_.roster) {
    if (rp.playerId == playerId_) {
      newControlled = rp.controlledEntityId;
      ackedSeqFromRoster = std::max(ackedSeqFromRoster, rp.lastProcessedInputSeq);
      break;
    }
  }
  lastAckedInputSeq_ = ackedSeqFromRoster;

  const bool ownershipChanged = (!controlledEntityId_.empty() && newControlled != controlledEntityId_);
  controlledEntityId_ = newControlled;

  // Collect sampled moving platforms (kinematic or non-player dynamic platforms with velocity)
  // for local CharacterMotor platform velocity inheritance.
  std::vector<MovingPlatformSample> platforms;
  for (const auto &[handle, ent] : worldState_.entitiesByHandle) {
    (void)handle;
    if (ent.ownerPlayerId != 0 || ent.entityId == controlledEntityId_) {
      continue;
    }
    if (ent.entityId.find("platform") != std::string::npos ||
        (ent.entityFlags & net::kEntityFlagHasVelocity) != 0u) {
      if (ent.entityId.find("platform") != std::string::npos) {
        MovingPlatformSample sample;
        sample.entityId = ent.entityId;
        sample.position = ent.position;
        sample.halfExtents = {1.5f * ent.scale[0], 0.25f * ent.scale[1], 1.5f * ent.scale[2]};
        sample.linearVelocity = ent.linearVelocity;
        platforms.push_back(std::move(sample));
      }
    }
  }
  predictor_.setMovingPlatforms(std::move(platforms));

  if (!controlledEntityId_.empty()) {
    if (const auto *ent = worldState_.findByEntityId(controlledEntityId_)) {
      const bool handleChanged = (controlledHandle_ != 0 && ent->handle != controlledHandle_);
      controlledHandle_ = ent->handle;
      const bool grounded = (ent->entityFlags & net::kEntityFlagGrounded) != 0u;
      if (!predictor_.initialized()) {
        predictor_.resetToAuthoritative(worldState_.matchEpoch, ent->handle, ent->position,
                                        ent->rotation, ent->linearVelocity, grounded,
                                        ent->platformVelocity);
      } else {
        (void)predictor_.reconcile(worldState_.matchEpoch, ent->handle, lastAckedInputSeq_,
                                   ent->position, ent->rotation, ent->linearVelocity, grounded,
                                   ent->platformVelocity, ownershipChanged || handleChanged);
      }
    }
  }
}

void MultiplayerClient::syncAfterWorldUpdate(std::uint64_t nowMs, bool isBaseline) {
  clockSync_.bootstrapFromServerTime(worldState_.serverTimeMs, nowMs);
  waitingForBaseline_ = false;
  lastBaselineRequestMs_ = 0;

  // Send reliable SnapshotAck for received baseline or delta.
  net::SnapshotAckMessage ack;
  ack.snapshotId = worldState_.snapshotId;
  ack.matchEpoch = worldState_.matchEpoch;
  (void)sendPacket(net::PacketChannel::ReliableOrdered, std::move(ack), worldState_.serverTick);

  if (isBaseline) {
    interpolator_.setEpoch(worldState_.matchEpoch);
    interpolator_.clear();
  }

  // Reconcile local controlled entity first so controlledHandle_ is current.
  updateControlledEntityAndPlatforms();

  // Push remote entities into RemoteInterpolator.
  for (const auto &[handle, ent] : worldState_.entitiesByHandle) {
    if (handle == controlledHandle_ && !controlledEntityId_.empty()) {
      continue;
    }
    (void)interpolator_.pushSample(worldState_.matchEpoch, worldState_.serverTimeMs, ent);
  }
}

void MultiplayerClient::handlePacket(const net::Packet &packet, std::uint64_t nowMs) {
  std::visit(
      [&](const auto &msg) {
        using T = std::decay_t<decltype(msg)>;
        if constexpr (std::is_same_v<T, net::JoinAcceptMessage>) {
          playerId_ = msg.playerId;
          spawnSlot_ = msg.spawnSlot;
          serverTickRate_ = msg.tickRate;
          serverSnapshotRate_ = msg.snapshotRate;
          matchEpoch_ = msg.matchEpoch;
          reconnectToken_ = msg.reconnectToken;
          state_ = ClientConnectionState::Joined;
          rejectReason_.reset();
          interpolator_.setSnapshotRate(msg.snapshotRate);
          interpolator_.setEpoch(msg.matchEpoch);
          eventDedup_.resetForEpoch(msg.matchEpoch);
          clockSync_.bootstrapFromServerTime(msg.serverTimeMs, nowMs);
          if (worldState_.matchEpoch != msg.matchEpoch) {
            worldState_.clearForEpoch(msg.matchEpoch);
          }
          // Kick off immediate clock sync Ping.
          net::PingMessage ping{nowMs};
          lastPingSentMs_ = nowMs;
          (void)sendPacket(net::PacketChannel::ReliableOrdered, std::move(ping), msg.serverTick);
        } else if constexpr (std::is_same_v<T, net::JoinRejectMessage>) {
          state_ = ClientConnectionState::Rejected;
          rejectReason_ = msg.reason;
          lastErrorMessage_ = msg.message;
        } else if constexpr (std::is_same_v<T, net::InputAckMessage>) {
          if (packet.header.matchEpoch < matchEpoch_) {
            stalePacketsRejected_ += 1;
            return;
          }
          if (msg.playerId == playerId_) {
            lastAckedInputSeq_ = std::max(lastAckedInputSeq_, msg.ackedInputSeq);
          }
        } else if constexpr (std::is_same_v<T, net::SnapshotBaselineMessage>) {
          if (matchEpoch_ != 0 && packet.header.matchEpoch < matchEpoch_) {
            stalePacketsRejected_ += 1;
            return;
          }
          if (packet.header.matchEpoch > matchEpoch_) {
            matchEpoch_ = packet.header.matchEpoch;
            predictor_.clearHistory();
          }
          auto res = replication::applyBaselineSnapshot(worldState_, packet.header.matchEpoch, msg,
                                                        eventDedup_);
          staleGenerationsIgnored_ += res.staleGenerationsIgnored;
          if (res.status == replication::SnapshotApplyStatus::Applied) {
            baselinesReceived_ += 1;
            for (auto &ev : res.acceptedEvents) {
              acceptedEvents_.push_back(std::move(ev));
            }
            syncAfterWorldUpdate(nowMs, /*isBaseline=*/true);
          } else {
            stalePacketsRejected_ += 1;
          }
        } else if constexpr (std::is_same_v<T, net::SnapshotDeltaMessage>) {
          if (matchEpoch_ != 0 && packet.header.matchEpoch < matchEpoch_) {
            stalePacketsRejected_ += 1;
            return;
          }
          // Capture removed handles before applyDelta mutates worldState_.
          const auto removed = msg.removedEntities;
          auto res = replication::applyDeltaSnapshot(worldState_, packet.header.matchEpoch, msg,
                                                     eventDedup_);
          staleGenerationsIgnored_ += res.staleGenerationsIgnored;
          if (res.status == replication::SnapshotApplyStatus::Applied) {
            deltasReceived_ += 1;
            for (const auto &rem : removed) {
              (void)interpolator_.removeEntity(rem.handle, rem.generation);
            }
            for (auto &ev : res.acceptedEvents) {
              acceptedEvents_.push_back(std::move(ev));
            }
            syncAfterWorldUpdate(nowMs, /*isBaseline=*/false);
          } else if (res.status == replication::SnapshotApplyStatus::MissingBaseline) {
            (void)requestFreshBaseline(nowMs);
          } else {
            stalePacketsRejected_ += 1;
          }
        } else if constexpr (std::is_same_v<T, net::SceneTransitionMessage>) {
          if (msg.newEpoch <= matchEpoch_) {
            stalePacketsRejected_ += 1;
            return;
          }
          sceneTransitionsReceived_ += 1;
          matchEpoch_ = msg.newEpoch;
          // Stop prediction replay at epoch boundary and clear all prior-scene presentation/history.
          predictor_.clearHistory();
          controlledHandle_ = 0;
          interpolator_.setEpoch(msg.newEpoch);
          eventDedup_.resetForEpoch(msg.newEpoch);
          worldState_.clearForEpoch(msg.newEpoch);
          worldState_.sceneId = msg.sceneId;
          waitingForBaseline_ = true;
        } else if constexpr (std::is_same_v<T, net::PongMessage>) {
          clockSync_.recordPong(msg.clientSendMs, msg.serverTimeMs, nowMs);
        } else if constexpr (std::is_same_v<T, net::DisconnectMessage>) {
          if (state_ != ClientConnectionState::Suspended) {
            state_ = ClientConnectionState::Disconnected;
          }
          lastErrorMessage_ = msg.message;
        } else if constexpr (std::is_same_v<T, net::ErrorMessage>) {
          lastErrorMessage_ = msg.message;
        }
      },
      packet.payload);
}

void MultiplayerClient::poll(std::uint64_t nowMs, float renderDt) {
  if (transport_) {
    transport_->poll(nowMs);
    const auto events = transport_->drainEvents();
    for (const auto &ev : events) {
      if (ev.kind == net::NetworkEventKind::Disconnected) {
        if (state_ != ClientConnectionState::Suspended &&
            state_ != ClientConnectionState::Rejected) {
          state_ = ClientConnectionState::Disconnected;
        }
        lastErrorMessage_ = ev.detail;
      } else if (ev.kind == net::NetworkEventKind::PacketReceived) {
        const auto decoded = net::decodePacket(ev.payload);
        if (decoded.packet.has_value()) {
          handlePacket(*decoded.packet, nowMs);
        }
      }
    }
  }

  if (state_ == ClientConnectionState::Joined) {
    if (nowMs >= lastPingSentMs_ + config_.pingIntervalMs) {
      lastPingSentMs_ = nowMs;
      (void)sendPacket(net::PacketChannel::ReliableOrdered, net::PingMessage{nowMs},
                       worldState_.serverTick);
    }
    if (waitingForBaseline_ || interpolator_.needsBaselineRequest()) {
      if (requestFreshBaseline(nowMs)) {
        interpolator_.clearBaselineRequestFlag();
      }
    }
  }

  predictor_.decayVisualCorrection(renderDt);
  rebuildPresentationView(nowMs);
}

void MultiplayerClient::rebuildPresentationView(std::uint64_t nowMs) {
  PresentationView view;
  view.valid = worldState_.hasBaseline;
  view.matchEpoch = worldState_.matchEpoch;
  view.serverTick = worldState_.serverTick;
  view.snapshotId = worldState_.snapshotId;
  view.dimension = worldState_.dimension;
  view.score = worldState_.score;
  view.sceneId = worldState_.sceneId;
  view.localPlayerId = playerId_;
  view.controlledEntityId = controlledEntityId_;
  view.roster = worldState_.roster;
  view.persistentEffects = worldState_.persistentEffects;

  const double estServerMs = clockSync_.estimatedServerTimeMs(nowMs);
  view.entities.reserve(worldState_.entitiesByHandle.size());

  for (const auto &[handle, ent] : worldState_.entitiesByHandle) {
    PresentationEntity pe;
    pe.handle = ent.handle;
    pe.generation = ent.generation;
    pe.entityId = ent.entityId;
    pe.ownerPlayerId = ent.ownerPlayerId;
    pe.isLocalPlayer = (!controlledEntityId_.empty() && ent.entityId == controlledEntityId_);
    pe.grounded = (ent.entityFlags & net::kEntityFlagGrounded) != 0u;
    pe.sleeping = (ent.entityFlags & net::kEntityFlagSleeping) != 0u;
    pe.position = ent.position;
    pe.rotation = ent.rotation;
    pe.scale = ent.scale;
    pe.linearVelocity = ent.linearVelocity;
    pe.angularVelocity = ent.angularVelocity;
    pe.animation = ent.animation;
    pe.animationTime = ent.animationTime;
    pe.props = ent.props;

    if (pe.isLocalPlayer && predictor_.initialized() &&
        predictor_.currentEpoch() == worldState_.matchEpoch) {
      pe.position = predictor_.renderPosition();
      pe.rotation = predictor_.renderRotation();
      pe.linearVelocity = predictor_.simVelocity();
      pe.grounded = predictor_.simGrounded();
    } else if (!pe.isLocalPlayer) {
      if (const auto interp = interpolator_.sample(handle, estServerMs); interp.has_value()) {
        pe.position = interp->position;
        pe.rotation = interp->rotation;
        pe.scale = interp->scale;
        pe.linearVelocity = interp->linearVelocity;
        pe.angularVelocity = interp->angularVelocity;
      }
    }
    view.entities.push_back(std::move(pe));
  }

  presentation_ = std::move(view);
}

schema::NativeFrame MultiplayerClient::buildNativeFrame() const {
  if (presentation_.dimension == 2u) {
    schema::NativeFrame2D frame;
    frame.tick = static_cast<std::int64_t>(presentation_.serverTick);
    frame.generation = static_cast<std::int64_t>(presentation_.matchEpoch);
    frame.sceneId = presentation_.sceneId;
    frame.dimension = "2d";
    frame.score = presentation_.score;
    frame.entities.reserve(presentation_.entities.size());
    for (const auto &pe : presentation_.entities) {
      schema::NativeFrameEntity2D fe;
      fe.id = pe.entityId;
      fe.name = pe.entityId;
      fe.transform.x = static_cast<double>(pe.position[0]);
      fe.transform.y = static_cast<double>(pe.position[1]);
      fe.transform.rotation =
          2.0 * std::atan2(static_cast<double>(pe.rotation[2]), static_cast<double>(pe.rotation[3]));
      fe.transform.scaleX = static_cast<double>(pe.scale[0]);
      fe.transform.scaleY = static_cast<double>(pe.scale[1]);
      fe.grounded = pe.grounded;
      schema::NativeGame2dVector vel;
      vel.x = static_cast<double>(pe.linearVelocity[0]);
      vel.y = static_cast<double>(pe.linearVelocity[1]);
      fe.velocity = vel;
      if (!pe.animation.empty()) {
        fe.animation = pe.animation;
      }
      frame.worldTransforms.emplace(fe.id, fe.transform);
      frame.entities.push_back(std::move(fe));
    }
    frame.omittedFields_.reset();
    return frame;
  }

  schema::NativeFrame3D frame;
  frame.tick = static_cast<std::int64_t>(presentation_.serverTick);
  frame.generation = static_cast<std::int64_t>(presentation_.matchEpoch);
  frame.sceneId = presentation_.sceneId;
  frame.dimension = "3d";
  frame.score = presentation_.score;
  frame.entities.reserve(presentation_.entities.size());
  for (const auto &pe : presentation_.entities) {
    schema::NativeFrameEntity3D fe;
    fe.id = pe.entityId;
    fe.name = pe.entityId;
    fe.transform.position = {static_cast<double>(pe.position[0]),
                             static_cast<double>(pe.position[1]),
                             static_cast<double>(pe.position[2])};
    fe.transform.rotation = {static_cast<double>(pe.rotation[0]),
                             static_cast<double>(pe.rotation[1]),
                             static_cast<double>(pe.rotation[2]),
                             static_cast<double>(pe.rotation[3])};
    fe.transform.scale = {static_cast<double>(pe.scale[0]), static_cast<double>(pe.scale[1]),
                          static_cast<double>(pe.scale[2])};
    fe.grounded = pe.grounded;
    fe.velocity = std::array<double, 3>{static_cast<double>(pe.linearVelocity[0]),
                                        static_cast<double>(pe.linearVelocity[1]),
                                        static_cast<double>(pe.linearVelocity[2])};
    frame.worldTransforms.emplace(fe.id, fe.transform);
    frame.entities.push_back(std::move(fe));
  }
  frame.omittedFields_.reset();
  return frame;
}

std::vector<net::ReplicatedEvent> MultiplayerClient::drainAcceptedEvents() {
  std::vector<net::ReplicatedEvent> out;
  out.swap(acceptedEvents_);
  return out;
}

} // namespace nodetool::game::multiplayer
