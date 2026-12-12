#pragma once
// Thread affinity: single client loop thread only.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "NativeGameTypes.h"
#include "physics/CharacterMotor.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <optional>
#include <string>
#include <vector>

namespace nodetool::game::multiplayer {

struct StaticColliderBox {
  std::string entityId;
  std::array<float, 3> position{0.0f, 0.0f, 0.0f};
  std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> halfExtents{0.5f, 0.5f, 0.5f};
  bool isKinematic = false;
  std::array<float, 3> localOffset{0.0f, 0.0f, 0.0f};
  std::array<float, 4> localRotation{0.0f, 0.0f, 0.0f, 1.0f};
};

struct MovingPlatformSample {
  std::string entityId;
  std::array<float, 3> position{0.0f, 0.0f, 0.0f};
  std::array<float, 4> rotation{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> halfExtents{1.5f, 0.25f, 1.5f};
  std::array<float, 3> linearVelocity{0.0f, 0.0f, 0.0f};
};

struct ClientPredictorConfig {
  std::size_t maxHistoryEntries = 128;
  std::uint8_t dimension = 3;
  float capsuleRadius = 0.4f;
  float capsuleHalfHeight = 0.6f;
  double maxSpeed = 5.0;
  double jumpSpeed = 6.0;
  double maxSlopeDegrees = 45.0;
  Vec3 gravity{0.0, -9.81, 0.0};
  double gravityScale2D = 1.0;
  std::optional<schema::NativeGameCharacterMotor> motorConfig;
  float teleportSnapThresholdMeters = 1.5f;
  float teleportSnapThresholdDegrees = 45.0f;
  float visualSmoothingRate = 18.0f; // Exponential decay rate (1/s) for small visual errors
};

struct PredictedInputEntry {
  std::uint32_t matchEpoch = 1;
  std::uint32_t inputSeq = 0;
  std::array<float, 3> move{0.0f, 0.0f, 0.0f};
  std::array<float, 2> look{0.0f, 0.0f};
  bool jump = false;
  bool jumpEdge = false;
  float dt = 1.0f / 60.0f;
  std::array<float, 3> predictedPos{0.0f, 0.0f, 0.0f};
  std::array<float, 4> predictedRot{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> predictedVel{0.0f, 0.0f, 0.0f};
  bool grounded = false;
  std::array<float, 3> platformVel{0.0f, 0.0f, 0.0f};
};

struct PredictionMetrics {
  double maxCorrectionMeters = 0.0;
  double p95CorrectionMeters = 0.0;
  double lastCorrectionMeters = 0.0;
  double maxCorrectionDegrees = 0.0;
  double lastCorrectionDegrees = 0.0;
  std::uint64_t snapCount = 0;
  std::uint64_t replayedInputs = 0;
  std::uint64_t reconcileCount = 0;
  std::uint64_t historyExhaustionCount = 0;
};

struct ReconcileOutcome {
  bool snapped = false;
  bool epochBoundaryStoppedReplay = false;
  bool historyExhausted = false;
  std::size_t replayedCount = 0;
  double correctionMeters = 0.0;
  double correctionDegrees = 0.0;
};

// Local character movement predictor and authoritative reconciler sharing CharacterMotor::step.
// Smooths small visual errors independently of collision and snaps immediately on teleports,
// ownership changes, epoch changes, or history exhaustion.
// Thread affinity: single client loop thread only.
class ClientPredictor {
public:
  static constexpr std::size_t kMaxErrorSamples = 256;

  explicit ClientPredictor(ClientPredictorConfig config = {});

  void setConfig(ClientPredictorConfig config);
  const ClientPredictorConfig &config() const noexcept { return config_; }

  void setStaticColliders(std::vector<StaticColliderBox> colliders);
  const std::vector<StaticColliderBox> &staticColliders() const noexcept {
    return staticColliders_;
  }
  void setMovingPlatforms(std::vector<MovingPlatformSample> platforms);

  // Initializes or resets local character state without recording a correction error.
  void resetToAuthoritative(std::uint32_t matchEpoch, std::uint32_t entityHandle,
                            const std::array<float, 3> &pos, const std::array<float, 4> &rot,
                            const std::array<float, 3> &vel, bool grounded,
                            const std::array<float, 3> &platformVel = {0.0f, 0.0f, 0.0f},
                            std::uint32_t entityGeneration = 0);

  // Clears all pending unacknowledged inputs and resets jump edge tracking.
  void clearHistory() noexcept;

  // Invalidates prediction completely (ownership loss, suspend, or scene/epoch transition)
  // so no local steps run until resetToAuthoritative receives a new authoritative entity.
  void invalidate() noexcept;

  // Advances predicted local character state immediately on input submission (0 ms local latency).
  void predictLocalStep(std::uint32_t matchEpoch, std::uint32_t inputSeq,
                        const std::array<float, 3> &move, const std::array<float, 2> &look,
                        bool jump, float dt);

  // Reconciles predicted state against authoritative server state, replaying unacknowledged
  // inputs in the same epoch and stopping replay strictly at a matchEpoch boundary.
  ReconcileOutcome reconcile(std::uint32_t authoritativeEpoch, std::uint32_t entityHandle,
                             std::uint32_t lastProcessedInputSeq,
                             const std::array<float, 3> &authPos,
                             const std::array<float, 4> &authRot,
                             const std::array<float, 3> &authVel, bool authGrounded,
                             const std::array<float, 3> &authPlatformVel, bool ownershipChanged,
                             std::uint32_t entityGeneration = 0);

  // Exponentially decays visual smoothing offset independently of simulation/collision state.
  void decayVisualCorrection(float renderDt) noexcept;

  bool initialized() const noexcept { return initialized_; }
  std::uint32_t currentEpoch() const noexcept { return currentEpoch_; }
  std::uint32_t trackedEntityHandle() const noexcept { return trackedHandle_; }
  std::uint32_t trackedEntityGeneration() const noexcept { return trackedGeneration_; }
  std::size_t historySize() const noexcept { return history_.size(); }

  // Simulation-authoritative predicted pose (used for collision and replay).
  std::array<float, 3> simPosition() const noexcept { return simPos_; }
  std::array<float, 4> simRotation() const noexcept { return simRot_; }
  std::array<float, 3> simVelocity() const noexcept { return simVel_; }
  bool simGrounded() const noexcept { return simGrounded_; }
  std::array<float, 3> simPlatformVelocity() const noexcept { return simPlatformVel_; }

  // Smoothed visual pose (simPose + decaying visual error offset).
  std::array<float, 3> renderPosition() const noexcept;
  std::array<float, 4> renderRotation() const noexcept;

  PredictionMetrics metrics() const;

  // Utility helpers for computing position distance (metres) and quaternion angle (degrees).
  static double distanceMeters(const std::array<float, 3> &a,
                               const std::array<float, 3> &b) noexcept;
  static double quaternionAngleDegrees(const std::array<float, 4> &a,
                                       const std::array<float, 4> &b) noexcept;
  static std::array<float, 4> normalizeQuat(const std::array<float, 4> &q) noexcept;
  static std::array<float, 4> slerpQuat(const std::array<float, 4> &a,
                                        const std::array<float, 4> &b, float t) noexcept;

private:
  struct SimState {
    std::array<float, 3> pos{0.0f, 0.0f, 0.0f};
    std::array<float, 4> rot{0.0f, 0.0f, 0.0f, 1.0f};
    std::array<float, 3> vel{0.0f, 0.0f, 0.0f};
    bool grounded = false;
    std::array<float, 3> platformVel{0.0f, 0.0f, 0.0f};
  };

  SimState stepSimulation(const SimState &in, const std::array<float, 3> &move, bool jumpEdge,
                          float dt) const noexcept;
  void resolveCollisions(SimState &state) const noexcept;
  void recordCorrectionError(double meters, double degrees);

  ClientPredictorConfig config_;
  std::vector<StaticColliderBox> staticColliders_;
  std::vector<MovingPlatformSample> movingPlatforms_;

  bool initialized_ = false;
  std::uint32_t currentEpoch_ = 0;
  std::uint32_t trackedHandle_ = 0;
  std::uint32_t trackedGeneration_ = 0;
  bool prevJump_ = false;
  bool historyDroppedEntries_ = false;
  std::uint32_t droppedUpToSeq_ = 0;

  std::array<float, 3> simPos_{0.0f, 0.0f, 0.0f};
  std::array<float, 4> simRot_{0.0f, 0.0f, 0.0f, 1.0f};
  std::array<float, 3> simVel_{0.0f, 0.0f, 0.0f};
  bool simGrounded_ = false;
  std::array<float, 3> simPlatformVel_{0.0f, 0.0f, 0.0f};

  // Visual smoothing offset (independent of collision).
  std::array<float, 3> visualPosOffset_{0.0f, 0.0f, 0.0f};
  std::array<float, 4> visualRenderRot_{0.0f, 0.0f, 0.0f, 1.0f};
  bool hasVisualRotBlend_ = false;

  std::deque<PredictedInputEntry> history_;

  double maxCorrectionMeters_ = 0.0;
  double lastCorrectionMeters_ = 0.0;
  double maxCorrectionDegrees_ = 0.0;
  double lastCorrectionDegrees_ = 0.0;
  std::uint64_t snapCount_ = 0;
  std::uint64_t replayedInputs_ = 0;
  std::uint64_t reconcileCount_ = 0;
  std::uint64_t historyExhaustionCount_ = 0;
  std::deque<double> recentCorrectionMeters_;
};

} // namespace nodetool::game::multiplayer
