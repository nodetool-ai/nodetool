#include "platform/ios/IosInputAdapter.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace nodetool::game::platform::ios {
namespace {

double sanitizeFinite(double value) noexcept {
  return std::isfinite(value) ? value : 0.0;
}

std::pair<double, double> applyRadialDeadzone(double x, double y, double deadzone) noexcept {
  x = sanitizeFinite(x);
  y = sanitizeFinite(y);
  const double mag = std::hypot(x, y);
  if (mag <= deadzone || mag <= 1e-9) {
    return {0.0, 0.0};
  }
  const double clampedMag = std::min(1.0, mag);
  const double rescaled =
      std::clamp((clampedMag - deadzone) / std::max(1e-6, 1.0 - deadzone), 0.0, 1.0);
  return {(x / mag) * rescaled, (y / mag) * rescaled};
}

std::vector<TouchActionButton> defaultActionButtons() {
  return {
      TouchActionButton{.action = "jump",
                        .normX = 0.80,
                        .normY = 0.68,
                        .normWidth = 0.16,
                        .normHeight = 0.24},
      TouchActionButton{.action = "interact",
                        .normX = 0.63,
                        .normY = 0.72,
                        .normWidth = 0.14,
                        .normHeight = 0.20},
      TouchActionButton{.action = "switch_scene",
                        .normX = 0.80,
                        .normY = 0.04,
                        .normWidth = 0.18,
                        .normHeight = 0.14},
  };
}

void collectControllerActions(const GameControllerState &controller,
                              std::map<std::string, bool> &out) {
  if (!controller.connected) {
    return;
  }
  if (controller.jump) {
    out["jump"] = true;
  }
  if (controller.interact) {
    out["interact"] = true;
  }
  if (controller.primaryAction) {
    out["primary"] = true;
  }
  if (controller.secondaryAction) {
    out["secondary"] = true;
  }
  if (controller.switchScene) {
    out["switch_scene"] = true;
  }
  for (const auto &[action, pressed] : controller.extraActions) {
    if (pressed) {
      out[action] = true;
    }
  }
}

} // namespace

IosInputAdapter::IosInputAdapter(TouchInputConfig config)
    : config_(config), buttons_(defaultActionButtons()) {}

void IosInputAdapter::setViewport(const ViewportMetrics &viewport) {
  std::scoped_lock lock(mutex_);
  viewport_ = viewport;
}

ViewportMetrics IosInputAdapter::viewport() const {
  std::scoped_lock lock(mutex_);
  return viewport_;
}

void IosInputAdapter::setActionButtons(std::vector<TouchActionButton> buttons) {
  std::scoped_lock lock(mutex_);
  buttons_ = std::move(buttons);
}

std::vector<TouchActionButton> IosInputAdapter::actionButtons() const {
  std::scoped_lock lock(mutex_);
  return buttons_;
}

std::optional<std::string> IosInputAdapter::hitTestActionButtonLocked(double xPoints,
                                                                      double yPoints) const {
  const double left = viewport_.safeLeft();
  const double top = viewport_.safeTop();
  const double safeW = std::max(1.0, viewport_.safeRight() - left);
  const double safeH = std::max(1.0, viewport_.safeBottom() - top);

  for (const auto &btn : buttons_) {
    const double bx0 = left + btn.normX * safeW;
    const double by0 = top + btn.normY * safeH;
    const double bx1 = bx0 + btn.normWidth * safeW;
    const double by1 = by0 + btn.normHeight * safeH;
    if (xPoints >= bx0 && xPoints <= bx1 && yPoints >= by0 && yPoints <= by1) {
      return btn.action;
    }
  }
  return std::nullopt;
}

void IosInputAdapter::recomputeTouchStickLocked() {
  if (!moveStickTouchId_.has_value()) {
    touchStickX_ = 0.0;
    touchStickY_ = 0.0;
    return;
  }
  const auto it = activeTouches_.find(*moveStickTouchId_);
  if (it == activeTouches_.end()) {
    moveStickTouchId_.reset();
    touchStickX_ = 0.0;
    touchStickY_ = 0.0;
    return;
  }
  const double radius = std::max(1.0, config_.stickRadiusPoints);
  const double dx = (it->second.currentX - it->second.originX) / radius;
  // Screen Y grows downward on UIKit; pushing finger up yields +stickY (forward).
  const double dy = (it->second.originY - it->second.currentY) / radius;
  const auto [sx, sy] = applyRadialDeadzone(dx, dy, config_.stickDeadzone);
  touchStickX_ = sx;
  touchStickY_ = sy;
}

void IosInputAdapter::recomputeTouchActionsLocked() {
  touchButtonActions_.clear();
  for (const auto &[id, touch] : activeTouches_) {
    (void)id;
    if (touch.role == TouchRole::ActionButton && !touch.action.empty()) {
      touchButtonActions_[touch.action] = true;
    }
  }
}

void IosInputAdapter::onTouchBegan(std::uint64_t touchId, double xPoints, double yPoints) {
  std::scoped_lock lock(mutex_);
  xPoints = sanitizeFinite(xPoints);
  yPoints = sanitizeFinite(yPoints);

  ActiveTouch touch;
  touch.originX = xPoints;
  touch.originY = yPoints;
  touch.currentX = xPoints;
  touch.currentY = yPoints;

  if (auto action = hitTestActionButtonLocked(xPoints, yPoints); action.has_value()) {
    touch.role = TouchRole::ActionButton;
    touch.action = *action;
    pendingTapActions_.insert(*action);
  } else {
    const double left = viewport_.safeLeft();
    const double safeW = std::max(1.0, viewport_.safeRight() - left);
    const double splitX = left + safeW * config_.moveZoneSplitRatio;
    if (xPoints <= splitX && !moveStickTouchId_.has_value()) {
      touch.role = TouchRole::MoveStick;
      moveStickTouchId_ = touchId;
    } else if (!lookTouchId_.has_value()) {
      touch.role = TouchRole::LookDrag;
      lookTouchId_ = touchId;
    } else {
      touch.role = TouchRole::LookDrag;
    }
  }

  activeTouches_[touchId] = std::move(touch);
  recomputeTouchStickLocked();
  recomputeTouchActionsLocked();
}

void IosInputAdapter::onTouchMoved(std::uint64_t touchId, double xPoints, double yPoints) {
  std::scoped_lock lock(mutex_);
  auto it = activeTouches_.find(touchId);
  if (it == activeTouches_.end()) {
    return;
  }
  xPoints = sanitizeFinite(xPoints);
  yPoints = sanitizeFinite(yPoints);
  const double dx = xPoints - it->second.currentX;
  const double dy = yPoints - it->second.currentY;
  it->second.currentX = xPoints;
  it->second.currentY = yPoints;

  if (it->second.role == TouchRole::MoveStick) {
    recomputeTouchStickLocked();
  } else if (it->second.role == TouchRole::LookDrag && lookTouchId_.has_value() &&
             *lookTouchId_ == touchId) {
    pendingLookX_ += dx * config_.touchLookSensitivity;
    pendingLookY_ += dy * config_.touchLookSensitivity;
  }
}

void IosInputAdapter::onTouchEnded(std::uint64_t touchId, double xPoints, double yPoints) {
  std::scoped_lock lock(mutex_);
  const auto it = activeTouches_.find(touchId);
  if (it != activeTouches_.end()) {
    if (it->second.role == TouchRole::LookDrag && lookTouchId_.has_value() &&
        *lookTouchId_ == touchId) {
      const double safeX = sanitizeFinite(xPoints);
      const double safeY = sanitizeFinite(yPoints);
      const double dx = (safeX - it->second.currentX) * config_.touchLookSensitivity;
      const double dy = (safeY - it->second.currentY) * config_.touchLookSensitivity;
      if (std::isfinite(dx) && std::isfinite(dy)) {
        pendingLookX_ += dx;
        pendingLookY_ += dy;
      }
    }
    activeTouches_.erase(it);
  }
  if (moveStickTouchId_.has_value() && *moveStickTouchId_ == touchId) {
    moveStickTouchId_.reset();
  }
  if (lookTouchId_.has_value() && *lookTouchId_ == touchId) {
    lookTouchId_.reset();
  }
  recomputeTouchStickLocked();
  recomputeTouchActionsLocked();
}

void IosInputAdapter::onTouchCancelled(std::uint64_t touchId) {
  std::scoped_lock lock(mutex_);
  const auto it = activeTouches_.find(touchId);
  if (it != activeTouches_.end()) {
    if (it->second.role == TouchRole::ActionButton && !it->second.action.empty()) {
      pendingTapActions_.erase(it->second.action);
    }
    if (it->second.role == TouchRole::LookDrag && lookTouchId_.has_value() &&
        *lookTouchId_ == touchId) {
      pendingLookX_ = 0.0;
      pendingLookY_ = 0.0;
    }
    activeTouches_.erase(it);
  }
  if (moveStickTouchId_.has_value() && *moveStickTouchId_ == touchId) {
    moveStickTouchId_.reset();
  }
  if (lookTouchId_.has_value() && *lookTouchId_ == touchId) {
    lookTouchId_.reset();
  }
  recomputeTouchStickLocked();
  recomputeTouchActionsLocked();
}

void IosInputAdapter::cancelAllTouches() {
  std::scoped_lock lock(mutex_);
  activeTouches_.clear();
  moveStickTouchId_.reset();
  lookTouchId_.reset();
  touchStickX_ = 0.0;
  touchStickY_ = 0.0;
  pendingLookX_ = 0.0;
  pendingLookY_ = 0.0;
  touchButtonActions_.clear();
  explicitTouchActions_.clear();
  pendingTapActions_.clear();
}

void IosInputAdapter::setTouchActionPressed(const std::string &action, bool pressed) {
  std::scoped_lock lock(mutex_);
  if (action.empty()) {
    return;
  }
  explicitTouchActions_[action] = pressed;
  if (pressed) {
    pendingTapActions_.insert(action);
  }
}

void IosInputAdapter::updateController(const GameControllerState &state) {
  std::scoped_lock lock(mutex_);
  controller_ = state;
  if (!controller_.connected) {
    prevControllerPressed_.clear();
    return;
  }

  std::map<std::string, bool> current;
  collectControllerActions(controller_, current);
  for (const auto &[action, pressed] : current) {
    if (pressed && !prevControllerPressed_.contains(action)) {
      pendingTapActions_.insert(action);
    }
  }
  prevControllerPressed_.clear();
  for (const auto &[action, pressed] : current) {
    if (pressed) {
      prevControllerPressed_.insert(action);
    }
  }
}

void IosInputAdapter::onControllerDisconnected() {
  std::scoped_lock lock(mutex_);
  controller_ = GameControllerState{};
  prevControllerPressed_.clear();
}

void IosInputAdapter::resetAll() {
  std::scoped_lock lock(mutex_);
  activeTouches_.clear();
  moveStickTouchId_.reset();
  lookTouchId_.reset();
  touchStickX_ = 0.0;
  touchStickY_ = 0.0;
  pendingLookX_ = 0.0;
  pendingLookY_ = 0.0;
  touchButtonActions_.clear();
  explicitTouchActions_.clear();
  pendingTapActions_.clear();
  controller_ = GameControllerState{};
  prevControllerPressed_.clear();
}

TickInput IosInputAdapter::consumeTickInputLocked(bool is2D) {
  TickInput result;

  // Combine analog left sticks (touch + hardware controller), clamped to unit disk.
  double moveX = touchStickX_;
  double moveY = touchStickY_;
  double lookX = pendingLookX_;
  double lookY = pendingLookY_;

  if (controller_.connected) {
    const auto [cx, cy] =
        applyRadialDeadzone(controller_.leftStickX, controller_.leftStickY,
                            config_.controllerDeadzone);
    moveX += cx;
    moveY += cy;

    const auto [rx, ry] =
        applyRadialDeadzone(controller_.rightStickX, controller_.rightStickY,
                            config_.controllerDeadzone);
    // GCExtendedGamepad +Y is up; match screen look convention where -Y looks up.
    lookX += rx * config_.controllerLookScale;
    lookY -= ry * config_.controllerLookScale;
  }

  const double moveMag = std::hypot(moveX, moveY);
  if (moveMag > 1.0) {
    moveX /= moveMag;
    moveY /= moveMag;
  }

  if (is2D) {
    result.move = schema::NativeGame2dVector{.x = moveX, .y = moveY};
  } else {
    // Match native/game/src/core/PlayerInput.h: +X right, -Z forward, +Z backward.
    result.move = Vec3{moveX, 0.0, -moveY};
  }

  // Merge digital action states from touch buttons, explicit UI overlays,
  // hardware controller, and short taps that began and ended between ticks.
  for (const auto &[action, pressed] : touchButtonActions_) {
    if (pressed) {
      result.actions[action] = true;
    }
  }
  for (const auto &[action, pressed] : explicitTouchActions_) {
    if (pressed) {
      result.actions[action] = true;
    }
  }
  collectControllerActions(controller_, result.actions);
  for (const auto &action : pendingTapActions_) {
    result.actions[action] = true;
  }
  pendingTapActions_.clear();

  // Mirror analog movement into standard directional actions for scripts reading ctx.input.actions.
  result.actions["right"] = moveX > config_.digitalActionThreshold;
  result.actions["left"] = moveX < -config_.digitalActionThreshold;
  result.actions["forward"] = moveY > config_.digitalActionThreshold;
  result.actions["backward"] = moveY < -config_.digitalActionThreshold;

  const auto jumpIt = result.actions.find("jump");
  result.jump = jumpIt != result.actions.end() && jumpIt->second;

  // Look delta is a one-tick impulse; never repeated on subsequent ticks.
  if (std::abs(lookX) > 1e-9 || std::abs(lookY) > 1e-9) {
    result.look = schema::NativeGame2dVector{.x = lookX, .y = lookY};
  }
  pendingLookX_ = 0.0;
  pendingLookY_ = 0.0;

  return result;
}

TickInput IosInputAdapter::consumeTickInput(bool is2D) {
  std::scoped_lock lock(mutex_);
  return consumeTickInputLocked(is2D);
}

PlayerInputFrame IosInputAdapter::consumePlayerInputFrame(PlayerId playerId, bool is2D) {
  std::scoped_lock lock(mutex_);
  PlayerInputFrame frame;
  frame.playerId = playerId;
  frame.sequence = ++sequence_;
  frame.input = consumeTickInputLocked(is2D);
  return frame;
}

void IosInputAdapter::resetSequence(std::uint32_t nextSequence) {
  std::scoped_lock lock(mutex_);
  sequence_ = nextSequence;
}

std::uint32_t IosInputAdapter::lastSequence() const {
  std::scoped_lock lock(mutex_);
  return sequence_;
}

std::size_t IosInputAdapter::activeTouchCount() const {
  std::scoped_lock lock(mutex_);
  return activeTouches_.size();
}

bool IosInputAdapter::hasAnyActiveControl() const {
  std::scoped_lock lock(mutex_);
  if (!activeTouches_.empty() || !pendingTapActions_.empty()) {
    return true;
  }
  if (std::abs(touchStickX_) > 1e-9 || std::abs(touchStickY_) > 1e-9 ||
      std::abs(pendingLookX_) > 1e-9 || std::abs(pendingLookY_) > 1e-9) {
    return true;
  }
  for (const auto &[action, pressed] : explicitTouchActions_) {
    (void)action;
    if (pressed) {
      return true;
    }
  }
  if (controller_.connected) {
    const auto [lx, ly] =
        applyRadialDeadzone(controller_.leftStickX, controller_.leftStickY,
                            config_.controllerDeadzone);
    const auto [rx, ry] =
        applyRadialDeadzone(controller_.rightStickX, controller_.rightStickY,
                            config_.controllerDeadzone);
    if (std::abs(lx) > 1e-9 || std::abs(ly) > 1e-9 || std::abs(rx) > 1e-9 ||
        std::abs(ry) > 1e-9 || controller_.jump || controller_.interact ||
        controller_.primaryAction || controller_.secondaryAction || controller_.switchScene) {
      return true;
    }
    for (const auto &[action, pressed] : controller_.extraActions) {
      (void)action;
      if (pressed) {
        return true;
      }
    }
  }
  return false;
}

} // namespace nodetool::game::platform::ios
