#include "physics/CharacterMotor.h"

#include <algorithm>
#include <cmath>

namespace nodetool::game {
namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kEpsilon = 1e-12;

double sanitizeFinite(double value, double fallback = 0.0) noexcept {
  return std::isfinite(value) ? value : fallback;
}

} // namespace

double CharacterMotor::effectiveMaxSlopeDegrees(
    const schema::NativeGameCharacter &character) noexcept {
  const double raw =
      (character.motor.has_value() && character.motor->maxSlopeDegrees.has_value())
          ? *character.motor->maxSlopeDegrees
          : character.maxSlopeDegrees;
  return std::clamp(sanitizeFinite(raw, kDefaultMaxSlopeDegrees), 0.0, 89.0);
}

bool CharacterMotor::isWalkableSlope(const Vec3 &groundNormal,
                                     double maxSlopeDegrees) noexcept {
  const double nx = sanitizeFinite(groundNormal[0]);
  const double ny = sanitizeFinite(groundNormal[1]);
  const double nz = sanitizeFinite(groundNormal[2]);
  const double lenSq = nx * nx + ny * ny + nz * nz;
  if (lenSq <= kEpsilon) {
    return false;
  }
  const double clampedDeg =
      std::clamp(sanitizeFinite(maxSlopeDegrees, kDefaultMaxSlopeDegrees), 0.0, 89.0);
  const double cosMaxSlope = std::cos(clampedDeg * (kPi / 180.0));
  const double unitY = ny / std::sqrt(lenSq);
  return unitY >= cosMaxSlope - 1e-6;
}

CharacterMotorStepResult CharacterMotor::step(
    const Vec3 &currentVelocity,
    const Vec3 &desiredMoveDir,
    bool grounded,
    bool jumpEdge,
    const Vec3 &platformVelocity,
    const schema::NativeGameCharacterMotor &motorConfig,
    double maxSpeed,
    double jumpSpeed,
    double dt,
    const Vec3 &gravity) noexcept {
  const Vec3 safeVel{sanitizeFinite(currentVelocity[0]),
                     sanitizeFinite(currentVelocity[1]),
                     sanitizeFinite(currentVelocity[2])};
  if (!std::isfinite(dt) || dt <= 0.0) {
    return CharacterMotorStepResult{safeVel, Vec3{0.0, 0.0, 0.0}};
  }

  double moveX = sanitizeFinite(desiredMoveDir[0]);
  double moveZ = sanitizeFinite(desiredMoveDir[2]);
  const double moveLenSq = moveX * moveX + moveZ * moveZ;
  if (moveLenSq > 1.0) {
    const double invLen = 1.0 / std::sqrt(moveLenSq);
    moveX *= invLen;
    moveZ *= invLen;
  }

  const bool inheritPlatform = motorConfig.inheritPlatformVelocity.value_or(true);
  const double platX =
      (grounded && inheritPlatform) ? sanitizeFinite(platformVelocity[0]) : 0.0;
  const double platY = grounded ? sanitizeFinite(platformVelocity[1]) : 0.0;
  const double platZ =
      (grounded && inheritPlatform) ? sanitizeFinite(platformVelocity[2]) : 0.0;

  double relVx = safeVel[0] - platX;
  double relVz = safeVel[2] - platZ;

  const double acceleration = std::max(
      0.0, sanitizeFinite(motorConfig.acceleration.value_or(kDefaultAcceleration),
                          kDefaultAcceleration));
  const double braking = std::max(
      0.0, sanitizeFinite(motorConfig.braking.value_or(acceleration), acceleration));
  const double airControl = std::clamp(
      sanitizeFinite(motorConfig.airControl.value_or(kDefaultAirControl),
                     kDefaultAirControl),
      0.0, 1.0);
  const double clampedMaxSpeed = std::max(0.0, sanitizeFinite(maxSpeed));

  if (moveLenSq > kEpsilon) {
    const double targetRelVx = moveX * clampedMaxSpeed;
    const double targetRelVz = moveZ * clampedMaxSpeed;
    const double rate = grounded ? acceleration : (acceleration * airControl);
    const double maxDelta = rate * dt;
    const double dx = targetRelVx - relVx;
    const double dz = targetRelVz - relVz;
    const double dist = std::hypot(dx, dz);
    if (dist <= maxDelta || dist <= kEpsilon) {
      relVx = targetRelVx;
      relVz = targetRelVz;
    } else {
      const double scale = maxDelta / dist;
      relVx += dx * scale;
      relVz += dz * scale;
    }
  } else if (grounded) {
    const double maxDelta = braking * dt;
    const double speed = std::hypot(relVx, relVz);
    if (speed <= maxDelta || speed <= kEpsilon) {
      relVx = 0.0;
      relVz = 0.0;
    } else {
      const double scale = (speed - maxDelta) / speed;
      relVx *= scale;
      relVz *= scale;
    }
  }

  double nextVx = relVx + platX;
  double nextVz = relVz + platZ;
  double nextVy = safeVel[1];

  if (grounded) {
    if (jumpEdge) {
      const double clampedJump = std::max(0.0, sanitizeFinite(jumpSpeed));
      nextVy = (inheritPlatform ? platY : 0.0) + clampedJump;
    } else {
      nextVy = platY;
    }
  } else {
    const double gx = sanitizeFinite(gravity[0], kDefaultGravity[0]);
    const double gy = sanitizeFinite(gravity[1], kDefaultGravity[1]);
    const double gz = sanitizeFinite(gravity[2], kDefaultGravity[2]);
    nextVx += gx * dt;
    nextVy += gy * dt;
    nextVz += gz * dt;
  }

  CharacterMotorStepResult result;
  result.velocity = Vec3{nextVx, nextVy, nextVz};
  result.movedDelta = Vec3{nextVx * dt, nextVy * dt, nextVz * dt};
  return result;
}

} // namespace nodetool::game
