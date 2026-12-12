#pragma once
#include "core/RuntimeTypes.h"

namespace nodetool::game {

struct CharacterMotorStepResult {
  Vec3 velocity{0.0, 0.0, 0.0};
  Vec3 movedDelta{0.0, 0.0, 0.0};
  bool operator==(const CharacterMotorStepResult &) const = default;
};

struct Velocity2DStepResult {
  schema::NativeGame2dVector velocity{0.0, 0.0};
  schema::NativeGame2dVector movedDelta{0.0, 0.0};
  bool operator==(const Velocity2DStepResult &) const = default;
};

// Pure deterministic character movement solver shared between server Jolt
// simulation (World.cpp), 2D simulation (World2D.cpp), and client-side movement
// prediction (A7).
// Thread affinity: stateless pure math (safe to call from any thread).
class CharacterMotor {
public:
  static constexpr double kDefaultAcceleration = 20.0;
  static constexpr double kDefaultAirControl = 0.35;
  static constexpr double kDefaultMaxSlopeDegrees = 45.0;
  static constexpr Vec3 kDefaultGravity{0.0, -9.81, 0.0};

  // Resolves effective max walkable slope in degrees from character + optional motor config.
  [[nodiscard]] static double effectiveMaxSlopeDegrees(
      const schema::NativeGameCharacter &character) noexcept;

  // Returns true when the given ground surface normal is within maxSlopeDegrees of +Y.
  [[nodiscard]] static bool isWalkableSlope(const Vec3 &groundNormal,
                                            double maxSlopeDegrees) noexcept;

  // Advances character velocity by one fixed step `dt` (seconds) using opt-in
  // acceleration, braking, air control, jump impulse, gravity, and optional
  // moving-platform velocity inheritance.
  [[nodiscard]] static CharacterMotorStepResult step(
      const Vec3 &currentVelocity,
      const Vec3 &desiredMoveDir,
      bool grounded,
      bool jumpEdge,
      const Vec3 &platformVelocity,
      const schema::NativeGameCharacterMotor &motorConfig,
      double maxSpeed,
      double jumpSpeed,
      double dt,
      const Vec3 &gravity = kDefaultGravity) noexcept;

  // Shared legacy 3D character velocity solver when character.motor is omitted.
  // Assigns horizontal velocity directly from current input every tick (including airborne).
  [[nodiscard]] static CharacterMotorStepResult stepLegacy3D(
      const Vec3 &currentVelocity,
      const Vec3 &desiredMoveDir,
      bool grounded,
      bool jumpEdge,
      const Vec3 &groundVelocity,
      double speed,
      double jumpSpeed,
      double dt,
      const Vec3 &gravity = kDefaultGravity) noexcept;

  // Shared authoritative 2D kinematic actor velocity integration used by both
  // World2D and ClientPredictor.
  [[nodiscard]] static Velocity2DStepResult step2D(
      const schema::NativeGame2dVector &currentVelocity,
      const std::optional<schema::NativeGame2dVector> &moveIntent,
      const schema::NativeGame2dVector &gravity,
      double gravityScale,
      double dt) noexcept;
};

} // namespace nodetool::game
