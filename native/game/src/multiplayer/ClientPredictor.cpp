#include "multiplayer/ClientPredictor.h"
#include <algorithm>
#include <cmath>

namespace nodetool::game::multiplayer {
namespace {

constexpr double kRadToDeg = 180.0 / 3.14159265358979323846;

std::array<float, 3> rotateByQuat(const std::array<float, 4> &q,
                                  const std::array<float, 3> &v) noexcept {
  // q = (x, y, z, w)
  const float qx = q[0];
  const float qy = q[1];
  const float qz = q[2];
  const float qw = q[3];
  const float tx = 2.0f * (qy * v[2] - qz * v[1]);
  const float ty = 2.0f * (qz * v[0] - qx * v[2]);
  const float tz = 2.0f * (qx * v[1] - qy * v[0]);
  return {
      v[0] + qw * tx + (qy * tz - qz * ty),
      v[1] + qw * ty + (qz * tx - qx * tz),
      v[2] + qw * tz + (qx * ty - qy * tx),
  };
}

std::array<float, 4> conjugateQuat(const std::array<float, 4> &q) noexcept {
  return {-q[0], -q[1], -q[2], q[3]};
}

} // namespace

ClientPredictor::ClientPredictor(ClientPredictorConfig config) : config_(std::move(config)) {
  if (config_.maxHistoryEntries == 0) {
    config_.maxHistoryEntries = 128;
  }
}

void ClientPredictor::setConfig(ClientPredictorConfig config) {
  config_ = std::move(config);
  if (config_.maxHistoryEntries == 0) {
    config_.maxHistoryEntries = 128;
  }
  while (history_.size() > config_.maxHistoryEntries) {
    droppedUpToSeq_ = std::max(droppedUpToSeq_, history_.front().inputSeq);
    historyDroppedEntries_ = true;
    history_.pop_front();
  }
}

void ClientPredictor::setStaticColliders(std::vector<StaticColliderBox> colliders) {
  staticColliders_ = std::move(colliders);
}

void ClientPredictor::setMovingPlatforms(std::vector<MovingPlatformSample> platforms) {
  movingPlatforms_ = std::move(platforms);
}

void ClientPredictor::clearHistory() noexcept {
  history_.clear();
  prevJump_ = false;
  historyDroppedEntries_ = false;
  droppedUpToSeq_ = 0;
}

void ClientPredictor::invalidate() noexcept {
  initialized_ = false;
  currentEpoch_ = 0;
  trackedHandle_ = 0;
  trackedGeneration_ = 0;
  simPos_ = {0.0f, 0.0f, 0.0f};
  simRot_ = {0.0f, 0.0f, 0.0f, 1.0f};
  simVel_ = {0.0f, 0.0f, 0.0f};
  simGrounded_ = false;
  simPlatformVel_ = {0.0f, 0.0f, 0.0f};
  visualPosOffset_ = {0.0f, 0.0f, 0.0f};
  visualRenderRot_ = {0.0f, 0.0f, 0.0f, 1.0f};
  hasVisualRotBlend_ = false;
  clearHistory();
}

void ClientPredictor::resetToAuthoritative(std::uint32_t matchEpoch, std::uint32_t entityHandle,
                                           const std::array<float, 3> &pos,
                                           const std::array<float, 4> &rot,
                                           const std::array<float, 3> &vel, bool grounded,
                                           const std::array<float, 3> &platformVel,
                                           std::uint32_t entityGeneration) {
  initialized_ = true;
  currentEpoch_ = matchEpoch;
  trackedHandle_ = entityHandle;
  trackedGeneration_ = entityGeneration;
  simPos_ = pos;
  simRot_ = normalizeQuat(rot);
  simVel_ = vel;
  simGrounded_ = grounded;
  simPlatformVel_ = platformVel;
  visualPosOffset_ = {0.0f, 0.0f, 0.0f};
  visualRenderRot_ = simRot_;
  hasVisualRotBlend_ = false;
  clearHistory();
}

ClientPredictor::SimState ClientPredictor::stepSimulation(const SimState &in,
                                                          const std::array<float, 3> &move,
                                                          bool jumpEdge, float dt) const noexcept {
  SimState out = in;
  if (!std::isfinite(dt) || dt <= 0.0f) {
    return out;
  }

  if (config_.dimension == 2u) {
    // Share the exact authoritative 2D velocity integration with World2D.cpp.
    const schema::NativeGame2dVector curVel{static_cast<double>(in.vel[0]),
                                            static_cast<double>(in.vel[1])};
    const schema::NativeGame2dVector moveIntent{static_cast<double>(move[0]),
                                                static_cast<double>(move[1])};
    const schema::NativeGame2dVector grav2d{config_.gravity[0], config_.gravity[1]};
    const Velocity2DStepResult stepped = CharacterMotor::step2D(
        curVel, moveIntent, grav2d, config_.gravityScale2D, static_cast<double>(dt));
    out.vel[0] = static_cast<float>(stepped.velocity.x);
    out.vel[1] = static_cast<float>(stepped.velocity.y);
    out.pos[0] += static_cast<float>(stepped.movedDelta.x);
    out.pos[1] += static_cast<float>(stepped.movedDelta.y);
    return out;
  }

  // 3D: Share exact CharacterMotor::step / stepLegacy3D equations with server World.cpp.
  const Vec3 curVel{static_cast<double>(in.vel[0]), static_cast<double>(in.vel[1]),
                    static_cast<double>(in.vel[2])};
  const Vec3 desiredMove{static_cast<double>(move[0]), static_cast<double>(move[1]),
                         static_cast<double>(move[2])};
  const Vec3 platVel{static_cast<double>(in.platformVel[0]), static_cast<double>(in.platformVel[1]),
                     static_cast<double>(in.platformVel[2])};

  const CharacterMotorStepResult stepped =
      config_.motorConfig.has_value()
          ? CharacterMotor::step(curVel, desiredMove, in.grounded, jumpEdge, platVel,
                                 *config_.motorConfig, config_.maxSpeed, config_.jumpSpeed,
                                 static_cast<double>(dt), config_.gravity)
          : CharacterMotor::stepLegacy3D(curVel, desiredMove, in.grounded, jumpEdge, platVel,
                                         config_.maxSpeed, config_.jumpSpeed,
                                         static_cast<double>(dt), config_.gravity);

  out.vel = {static_cast<float>(stepped.velocity[0]), static_cast<float>(stepped.velocity[1]),
             static_cast<float>(stepped.velocity[2])};
  out.pos[0] += static_cast<float>(stepped.movedDelta[0]);
  out.pos[1] += static_cast<float>(stepped.movedDelta[1]);
  out.pos[2] += static_cast<float>(stepped.movedDelta[2]);
  if (jumpEdge && in.grounded) {
    out.grounded = false;
  }

  resolveCollisions(out);
  return out;
}

void ClientPredictor::resolveCollisions(SimState &state) const noexcept {
  if (config_.dimension != 3u) {
    return;
  }
  constexpr float kSupportTolerance = 0.02f;
  constexpr float kSeparatingVelEps = 0.05f;
  const float halfTotalHeight = config_.capsuleHalfHeight + config_.capsuleRadius;
  const float radius = config_.capsuleRadius;
  const double maxSlopeDeg =
      (config_.motorConfig.has_value() && config_.motorConfig->maxSlopeDegrees.has_value())
          ? *config_.motorConfig->maxSlopeDegrees
          : config_.maxSlopeDegrees;

  bool hitWalkableGround = false;
  std::array<float, 3> sampledPlatformVel{0.0f, 0.0f, 0.0f};

  auto resolveAgainstBox = [&](const std::array<float, 3> &boxPos,
                               const std::array<float, 4> &boxRot,
                               const std::array<float, 3> &halfExtents,
                               const std::array<float, 3> &surfaceVel) {
    const auto normRot = normalizeQuat(boxRot);
    const auto invRot = conjugateQuat(normRot);
    const std::array<float, 3> rel{state.pos[0] - boxPos[0], state.pos[1] - boxPos[1],
                                   state.pos[2] - boxPos[2]};
    const std::array<float, 3> localPos = rotateByQuat(invRot, rel);

    // Approximate vertical capsule as an AABB of (radius, halfTotalHeight, radius) in local space
    // for flat/tilted surfaces and ramps.
    const float extX = halfExtents[0] + radius;
    const float extY = halfExtents[1] + halfTotalHeight;
    const float extZ = halfExtents[2] + radius;

    const float penX = extX - std::fabs(localPos[0]);
    const float penY = extY - std::fabs(localPos[1]);
    const float penZ = extZ - std::fabs(localPos[2]);

    const bool penetrating = (penX > 0.0f && penY > 0.0f && penZ > 0.0f);
    if (!penetrating) {
      // Recognize touching walkable support within a small tolerance when motion
      // is non-separating so stationary grounded characters keep support across frames.
      if (penX < -kSupportTolerance || penY < -kSupportTolerance || penZ < -kSupportTolerance) {
        return;
      }
      std::array<float, 3> localNormal{0.0f, 0.0f, 0.0f};
      if (penY <= 0.0f && penX > 0.0f && penZ > 0.0f) {
        localNormal[1] = (localPos[1] >= 0.0f) ? 1.0f : -1.0f;
      } else if (penX <= 0.0f && penY > 0.0f && penZ > 0.0f) {
        localNormal[0] = (localPos[0] >= 0.0f) ? 1.0f : -1.0f;
      } else if (penZ <= 0.0f && penX > 0.0f && penY > 0.0f) {
        localNormal[2] = (localPos[2] >= 0.0f) ? 1.0f : -1.0f;
      } else {
        return;
      }
      const std::array<float, 3> worldNormal = rotateByQuat(normRot, localNormal);
      const float relVn = (state.vel[0] - surfaceVel[0]) * worldNormal[0] +
                          (state.vel[1] - surfaceVel[1]) * worldNormal[1] +
                          (state.vel[2] - surfaceVel[2]) * worldNormal[2];
      const Vec3 normalVec{static_cast<double>(worldNormal[0]), static_cast<double>(worldNormal[1]),
                           static_cast<double>(worldNormal[2])};
      if (CharacterMotor::isWalkableSlope(normalVec, maxSlopeDeg) && relVn <= kSeparatingVelEps) {
        hitWalkableGround = true;
        sampledPlatformVel = surfaceVel;
      }
      return;
    }

    std::array<float, 3> localNormal{0.0f, 0.0f, 0.0f};
    float penetration = 0.0f;
    if (penY <= penX && penY <= penZ) {
      penetration = penY;
      localNormal[1] = (localPos[1] >= 0.0f) ? 1.0f : -1.0f;
    } else if (penX <= penZ) {
      penetration = penX;
      localNormal[0] = (localPos[0] >= 0.0f) ? 1.0f : -1.0f;
    } else {
      penetration = penZ;
      localNormal[2] = (localPos[2] >= 0.0f) ? 1.0f : -1.0f;
    }

    const std::array<float, 3> worldNormal = rotateByQuat(normRot, localNormal);
    state.pos[0] += worldNormal[0] * penetration;
    state.pos[1] += worldNormal[1] * penetration;
    state.pos[2] += worldNormal[2] * penetration;

    const float relVn = (state.vel[0] - surfaceVel[0]) * worldNormal[0] +
                        (state.vel[1] - surfaceVel[1]) * worldNormal[1] +
                        (state.vel[2] - surfaceVel[2]) * worldNormal[2];
    if (relVn < 0.0f) {
      state.vel[0] -= relVn * worldNormal[0];
      state.vel[1] -= relVn * worldNormal[1];
      state.vel[2] -= relVn * worldNormal[2];
    }

    const Vec3 normalVec{static_cast<double>(worldNormal[0]), static_cast<double>(worldNormal[1]),
                         static_cast<double>(worldNormal[2])};
    if (CharacterMotor::isWalkableSlope(normalVec, maxSlopeDeg) && relVn <= kSeparatingVelEps) {
      hitWalkableGround = true;
      sampledPlatformVel = surfaceVel;
    }
  };

  for (const auto &box : staticColliders_) {
    if (box.isKinematic) {
      continue;
    }
    resolveAgainstBox(box.position, box.rotation, box.halfExtents, {0.0f, 0.0f, 0.0f});
  }

  for (const auto &plat : movingPlatforms_) {
    resolveAgainstBox(plat.position, plat.rotation, plat.halfExtents, plat.linearVelocity);
  }

  state.grounded = hitWalkableGround;
  state.platformVel = hitWalkableGround ? sampledPlatformVel : std::array<float, 3>{0.0f, 0.0f, 0.0f};
}

void ClientPredictor::predictLocalStep(std::uint32_t matchEpoch, std::uint32_t inputSeq,
                                       const std::array<float, 3> &move,
                                       const std::array<float, 2> &look, bool jump, float dt) {
  if (!initialized_) {
    return;
  }
  if (matchEpoch != currentEpoch_) {
    // Never advance currentEpoch_ onto prior-scene simulated state; require an
    // authoritative baseline/reset for the new epoch before resuming prediction.
    invalidate();
    return;
  }

  const bool jumpEdge = jump && !prevJump_;
  prevJump_ = jump;

  SimState current;
  current.pos = simPos_;
  current.rot = simRot_;
  current.vel = simVel_;
  current.grounded = simGrounded_;
  current.platformVel = simPlatformVel_;

  const SimState next = stepSimulation(current, move, jumpEdge, dt);
  simPos_ = next.pos;
  simRot_ = next.rot;
  simVel_ = next.vel;
  simGrounded_ = next.grounded;
  simPlatformVel_ = next.platformVel;

  PredictedInputEntry entry;
  entry.matchEpoch = matchEpoch;
  entry.inputSeq = inputSeq;
  entry.move = move;
  entry.look = look;
  entry.jump = jump;
  entry.jumpEdge = jumpEdge;
  entry.dt = dt;
  entry.predictedPos = simPos_;
  entry.predictedRot = simRot_;
  entry.predictedVel = simVel_;
  entry.grounded = simGrounded_;
  entry.platformVel = simPlatformVel_;

  if (history_.size() >= config_.maxHistoryEntries) {
    droppedUpToSeq_ = std::max(droppedUpToSeq_, history_.front().inputSeq);
    historyDroppedEntries_ = true;
    history_.pop_front();
  }
  history_.push_back(entry);
}

ReconcileOutcome ClientPredictor::reconcile(
    std::uint32_t authoritativeEpoch, std::uint32_t entityHandle,
    std::uint32_t lastProcessedInputSeq, const std::array<float, 3> &authPos,
    const std::array<float, 4> &authRot, const std::array<float, 3> &authVel, bool authGrounded,
    const std::array<float, 3> &authPlatformVel, bool ownershipChanged,
    std::uint32_t entityGeneration) {
  ReconcileOutcome outcome;
  const auto normalizedAuthRot = normalizeQuat(authRot);

  if (!initialized_) {
    resetToAuthoritative(authoritativeEpoch, entityHandle, authPos, normalizedAuthRot, authVel,
                         authGrounded, authPlatformVel, entityGeneration);
    return outcome;
  }

  const std::array<float, 3> prevRenderPos = renderPosition();
  const std::array<float, 4> prevRenderRot = renderRotation();
  const std::array<float, 3> prevSimPos = simPos_;
  const std::array<float, 4> prevSimRot = simRot_;

  const bool epochChanged = (authoritativeEpoch != currentEpoch_);
  const bool generationChanged =
      (trackedGeneration_ != 0 && entityGeneration != 0 && entityGeneration != trackedGeneration_);
  const bool handleChanged =
      (trackedHandle_ != 0 && (entityHandle != trackedHandle_ || generationChanged));

  // Epoch boundary or ownership/entity change: stop replay immediately, clear history, and snap.
  if (epochChanged || ownershipChanged || handleChanged) {
    outcome.snapped = true;
    outcome.epochBoundaryStoppedReplay = epochChanged;
    outcome.correctionMeters = distanceMeters(prevSimPos, authPos);
    outcome.correctionDegrees = quaternionAngleDegrees(prevSimRot, normalizedAuthRot);

    currentEpoch_ = authoritativeEpoch;
    trackedHandle_ = entityHandle;
    trackedGeneration_ = entityGeneration;
    simPos_ = authPos;
    simRot_ = normalizedAuthRot;
    simVel_ = authVel;
    simGrounded_ = authGrounded;
    simPlatformVel_ = authPlatformVel;
    visualPosOffset_ = {0.0f, 0.0f, 0.0f};
    visualRenderRot_ = simRot_;
    hasVisualRotBlend_ = false;
    clearHistory();
    snapCount_ += 1;
    reconcileCount_ += 1;
    recordCorrectionError(outcome.correctionMeters, outcome.correctionDegrees);
    return outcome;
  }

  if (trackedGeneration_ == 0 && entityGeneration != 0) {
    trackedGeneration_ = entityGeneration;
  }

  // Detect history exhaustion: server acknowledged a sequence (including 0) older than our
  // retained window after entries were evicted from the bounded buffer, so replay cannot
  // reconstruct the missing inputs.
  const bool historyExhausted =
      historyDroppedEntries_ && (history_.empty() || lastProcessedInputSeq < droppedUpToSeq_);

  if (historyExhausted) {
    outcome.snapped = true;
    outcome.historyExhausted = true;
    outcome.correctionMeters = distanceMeters(prevSimPos, authPos);
    outcome.correctionDegrees = quaternionAngleDegrees(prevSimRot, normalizedAuthRot);

    simPos_ = authPos;
    simRot_ = normalizedAuthRot;
    simVel_ = authVel;
    simGrounded_ = authGrounded;
    simPlatformVel_ = authPlatformVel;
    visualPosOffset_ = {0.0f, 0.0f, 0.0f};
    visualRenderRot_ = simRot_;
    hasVisualRotBlend_ = false;
    clearHistory();
    snapCount_ += 1;
    historyExhaustionCount_ += 1;
    reconcileCount_ += 1;
    recordCorrectionError(outcome.correctionMeters, outcome.correctionDegrees);
    return outcome;
  }

  // Drop acknowledged entries up to lastProcessedInputSeq.
  while (!history_.empty() && history_.front().matchEpoch == authoritativeEpoch &&
         history_.front().inputSeq <= lastProcessedInputSeq) {
    history_.pop_front();
  }
  if (history_.empty() ||
      (historyDroppedEntries_ && lastProcessedInputSeq >= droppedUpToSeq_)) {
    historyDroppedEntries_ = false;
    droppedUpToSeq_ = 0;
  }

  // Reset to authoritative state and replay remaining unacknowledged inputs in the same epoch.
  SimState replayed;
  replayed.pos = authPos;
  replayed.rot = normalizedAuthRot;
  replayed.vel = authVel;
  replayed.grounded = authGrounded;
  replayed.platformVel = authPlatformVel;

  for (auto &entry : history_) {
    // Hard invariant: never replay across a matchEpoch boundary.
    if (entry.matchEpoch != authoritativeEpoch) {
      outcome.epochBoundaryStoppedReplay = true;
      break;
    }
    replayed = stepSimulation(replayed, entry.move, entry.jumpEdge, entry.dt);
    entry.predictedPos = replayed.pos;
    entry.predictedRot = replayed.rot;
    entry.predictedVel = replayed.vel;
    entry.grounded = replayed.grounded;
    entry.platformVel = replayed.platformVel;
    outcome.replayedCount += 1;
  }

  replayedInputs_ += outcome.replayedCount;
  reconcileCount_ += 1;

  simPos_ = replayed.pos;
  simRot_ = replayed.rot;
  simVel_ = replayed.vel;
  simGrounded_ = replayed.grounded;
  simPlatformVel_ = replayed.platformVel;

  outcome.correctionMeters = distanceMeters(prevSimPos, simPos_);
  outcome.correctionDegrees = quaternionAngleDegrees(prevSimRot, simRot_);
  recordCorrectionError(outcome.correctionMeters, outcome.correctionDegrees);

  const bool teleportSnap =
      outcome.correctionMeters > static_cast<double>(config_.teleportSnapThresholdMeters) ||
      outcome.correctionDegrees > static_cast<double>(config_.teleportSnapThresholdDegrees);

  if (teleportSnap) {
    outcome.snapped = true;
    visualPosOffset_ = {0.0f, 0.0f, 0.0f};
    visualRenderRot_ = simRot_;
    hasVisualRotBlend_ = false;
    snapCount_ += 1;
  } else {
    // Preserve visual continuity by capturing the visual delta and decaying it smoothly
    // independently of physics/collision.
    visualPosOffset_ = {prevRenderPos[0] - simPos_[0], prevRenderPos[1] - simPos_[1],
                        prevRenderPos[2] - simPos_[2]};
    if (quaternionAngleDegrees(prevRenderRot, simRot_) > 0.01) {
      visualRenderRot_ = prevRenderRot;
      hasVisualRotBlend_ = true;
    } else {
      visualRenderRot_ = simRot_;
      hasVisualRotBlend_ = false;
    }
  }

  return outcome;
}

void ClientPredictor::decayVisualCorrection(float renderDt) noexcept {
  if (!std::isfinite(renderDt) || renderDt <= 0.0f) {
    return;
  }
  const float factor = std::exp(-std::max(0.0f, config_.visualSmoothingRate) * renderDt);
  visualPosOffset_[0] *= factor;
  visualPosOffset_[1] *= factor;
  visualPosOffset_[2] *= factor;
  const float offsetSq = visualPosOffset_[0] * visualPosOffset_[0] +
                         visualPosOffset_[1] * visualPosOffset_[1] +
                         visualPosOffset_[2] * visualPosOffset_[2];
  if (offsetSq < 1e-8f) {
    visualPosOffset_ = {0.0f, 0.0f, 0.0f};
  }

  if (hasVisualRotBlend_) {
    const float blendT = 1.0f - factor;
    visualRenderRot_ = slerpQuat(visualRenderRot_, simRot_, blendT);
    if (quaternionAngleDegrees(visualRenderRot_, simRot_) < 0.01) {
      visualRenderRot_ = simRot_;
      hasVisualRotBlend_ = false;
    }
  } else {
    visualRenderRot_ = simRot_;
  }
}

std::array<float, 3> ClientPredictor::renderPosition() const noexcept {
  return {simPos_[0] + visualPosOffset_[0], simPos_[1] + visualPosOffset_[1],
          simPos_[2] + visualPosOffset_[2]};
}

std::array<float, 4> ClientPredictor::renderRotation() const noexcept {
  return hasVisualRotBlend_ ? visualRenderRot_ : simRot_;
}

void ClientPredictor::recordCorrectionError(double meters, double degrees) {
  lastCorrectionMeters_ = meters;
  lastCorrectionDegrees_ = degrees;
  maxCorrectionMeters_ = std::max(maxCorrectionMeters_, meters);
  maxCorrectionDegrees_ = std::max(maxCorrectionDegrees_, degrees);
  if (recentCorrectionMeters_.size() >= kMaxErrorSamples) {
    recentCorrectionMeters_.pop_front();
  }
  recentCorrectionMeters_.push_back(meters);
}

PredictionMetrics ClientPredictor::metrics() const {
  PredictionMetrics m;
  m.maxCorrectionMeters = maxCorrectionMeters_;
  m.lastCorrectionMeters = lastCorrectionMeters_;
  m.maxCorrectionDegrees = maxCorrectionDegrees_;
  m.lastCorrectionDegrees = lastCorrectionDegrees_;
  m.snapCount = snapCount_;
  m.replayedInputs = replayedInputs_;
  m.reconcileCount = reconcileCount_;
  m.historyExhaustionCount = historyExhaustionCount_;
  if (!recentCorrectionMeters_.empty()) {
    std::vector<double> sorted(recentCorrectionMeters_.begin(), recentCorrectionMeters_.end());
    std::sort(sorted.begin(), sorted.end());
    const std::size_t idx = std::min(
        sorted.size() - 1u,
        static_cast<std::size_t>(std::ceil(static_cast<double>(sorted.size()) * 0.95)) - 1u);
    m.p95CorrectionMeters = sorted[idx];
  }
  return m;
}

double ClientPredictor::distanceMeters(const std::array<float, 3> &a,
                                       const std::array<float, 3> &b) noexcept {
  const double dx = static_cast<double>(a[0]) - static_cast<double>(b[0]);
  const double dy = static_cast<double>(a[1]) - static_cast<double>(b[1]);
  const double dz = static_cast<double>(a[2]) - static_cast<double>(b[2]);
  return std::sqrt(dx * dx + dy * dy + dz * dz);
}

std::array<float, 4> ClientPredictor::normalizeQuat(const std::array<float, 4> &q) noexcept {
  const double lenSq = static_cast<double>(q[0]) * q[0] + static_cast<double>(q[1]) * q[1] +
                       static_cast<double>(q[2]) * q[2] + static_cast<double>(q[3]) * q[3];
  if (!std::isfinite(lenSq) || lenSq <= 1e-12) {
    return {0.0f, 0.0f, 0.0f, 1.0f};
  }
  const double inv = 1.0 / std::sqrt(lenSq);
  return {static_cast<float>(q[0] * inv), static_cast<float>(q[1] * inv),
          static_cast<float>(q[2] * inv), static_cast<float>(q[3] * inv)};
}

double ClientPredictor::quaternionAngleDegrees(const std::array<float, 4> &a,
                                               const std::array<float, 4> &b) noexcept {
  const auto na = normalizeQuat(a);
  const auto nb = normalizeQuat(b);
  double dot = static_cast<double>(na[0]) * nb[0] + static_cast<double>(na[1]) * nb[1] +
               static_cast<double>(na[2]) * nb[2] + static_cast<double>(na[3]) * nb[3];
  dot = std::clamp(std::fabs(dot), 0.0, 1.0);
  return 2.0 * std::acos(dot) * kRadToDeg;
}

std::array<float, 4> ClientPredictor::slerpQuat(const std::array<float, 4> &a,
                                                const std::array<float, 4> &b, float t) noexcept {
  const auto na = normalizeQuat(a);
  auto nb = normalizeQuat(b);
  const float tc = std::clamp(t, 0.0f, 1.0f);
  float dot = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2] + na[3] * nb[3];
  if (dot < 0.0f) {
    dot = -dot;
    nb = {-nb[0], -nb[1], -nb[2], -nb[3]};
  }
  if (dot > 0.9995f) {
    return normalizeQuat({na[0] + (nb[0] - na[0]) * tc, na[1] + (nb[1] - na[1]) * tc,
                          na[2] + (nb[2] - na[2]) * tc, na[3] + (nb[3] - na[3]) * tc});
  }
  const float theta = std::acos(std::clamp(dot, -1.0f, 1.0f));
  const float sinTheta = std::sin(theta);
  const float wa = std::sin((1.0f - tc) * theta) / sinTheta;
  const float wb = std::sin(tc * theta) / sinTheta;
  return normalizeQuat({na[0] * wa + nb[0] * wb, na[1] * wa + nb[1] * wb, na[2] * wa + nb[2] * wb,
                        na[3] * wa + nb[3] * wb});
}

} // namespace nodetool::game::multiplayer
