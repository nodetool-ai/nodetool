#include "platform/android/AndroidInputAdapter.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace nodetool::game::platform::android {

namespace {

constexpr double kDirectionActionThreshold = 0.35;
constexpr double kTriggerActionThreshold = 0.5;

void applyRadialDeadzone(double rawX, double rawY, double deadzone, double &outX, double &outY) {
  const double clampedDeadzone = std::clamp(deadzone, 0.0, 0.95);
  const double mag = std::hypot(rawX, rawY);
  if (!std::isfinite(mag) || mag <= clampedDeadzone) {
    outX = 0.0;
    outY = 0.0;
    return;
  }
  const double clampedMag = std::min(mag, 1.0);
  const double rescaled = (clampedMag - clampedDeadzone) / (1.0 - clampedDeadzone);
  const double scale = rescaled / mag;
  outX = std::clamp(rawX * scale, -1.0, 1.0);
  outY = std::clamp(rawY * scale, -1.0, 1.0);
}

} // namespace

AndroidInputAdapter::AndroidInputAdapter() : config_(defaultConfig()) {}

AndroidInputAdapter::AndroidInputAdapter(TouchControlsConfig config) { configure(config); }

TouchControlsConfig AndroidInputAdapter::defaultConfig() {
  TouchControlsConfig cfg;
  cfg.enabled = true;
  cfg.layout = schema::NativeGameTouchControlsLayout::TwinStick;
  cfg.deadzone = 0.12;
  cfg.lookSensitivity = 1.0;
  cfg.moveStickMaxRadiusPx = 120.0;
  cfg.gamepadLookSpeedPerTick = 12.0;
  cfg.buttons = {
      TouchButtonZone{.action = "jump",
                      .label = "Jump",
                      .normalizedX = 0.88,
                      .normalizedY = 0.78,
                      .normalizedRadius = 0.08},
      TouchButtonZone{.action = "interact",
                      .label = "Interact",
                      .normalizedX = 0.75,
                      .normalizedY = 0.84,
                      .normalizedRadius = 0.075},
  };
  return cfg;
}

double AndroidInputAdapter::sanitizeFinite(double value, double fallback) noexcept {
  return std::isfinite(value) ? value : fallback;
}

double AndroidInputAdapter::clampUnit(double value) noexcept {
  return std::clamp(sanitizeFinite(value, 0.0), -1.0, 1.0);
}

void AndroidInputAdapter::configure(const TouchControlsConfig &config) {
  std::scoped_lock lock(mutex_);
  TouchControlsConfig sanitized = config;
  sanitized.deadzone = std::clamp(sanitizeFinite(config.deadzone, 0.12), 0.0, 0.95);
  sanitized.lookSensitivity = std::clamp(sanitizeFinite(config.lookSensitivity, 1.0), 0.01, 20.0);
  sanitized.moveStickMaxRadiusPx =
      std::clamp(sanitizeFinite(config.moveStickMaxRadiusPx, 120.0), 16.0, 600.0);
  sanitized.gamepadLookSpeedPerTick =
      std::clamp(sanitizeFinite(config.gamepadLookSpeedPerTick, 12.0), 0.0, 120.0);
  if (sanitized.buttons.size() > kMaxTouchButtons) {
    sanitized.buttons.resize(kMaxTouchButtons);
  }
  for (auto &btn : sanitized.buttons) {
    btn.normalizedX = std::clamp(sanitizeFinite(btn.normalizedX, 0.85), 0.0, 1.0);
    btn.normalizedY = std::clamp(sanitizeFinite(btn.normalizedY, 0.80), 0.0, 1.0);
    btn.normalizedRadius = std::clamp(sanitizeFinite(btn.normalizedRadius, 0.08), 0.02, 0.35);
  }
  config_ = std::move(sanitized);
}

void AndroidInputAdapter::configureFromDocument(
    const std::optional<schema::NativeGameTouchControls> &controls) {
  TouchControlsConfig cfg = defaultConfig();
  if (controls.has_value()) {
    if (controls->enabled.has_value()) {
      cfg.enabled = *controls->enabled;
    }
    if (controls->layout.has_value()) {
      cfg.layout = *controls->layout;
    }
    if (controls->deadzone.has_value()) {
      cfg.deadzone = *controls->deadzone;
    }
    if (controls->lookSensitivity.has_value()) {
      cfg.lookSensitivity = *controls->lookSensitivity;
    }
    if (controls->buttons.has_value()) {
      cfg.buttons.clear();
      for (const auto &authoredBtn : *controls->buttons) {
        if (cfg.buttons.size() >= kMaxTouchButtons) {
          break;
        }
        TouchButtonZone zone;
        zone.action = authoredBtn.action;
        zone.label = authoredBtn.label;
        if (authoredBtn.position.has_value()) {
          zone.normalizedX = authoredBtn.position->x;
          zone.normalizedY = authoredBtn.position->y;
        }
        cfg.buttons.push_back(std::move(zone));
      }
    }
  }
  configure(cfg);
}

void AndroidInputAdapter::setViewport(const ViewportLayout &layout) {
  std::scoped_lock lock(mutex_);
  viewport_.widthPx = std::max(1, layout.widthPx);
  viewport_.heightPx = std::max(1, layout.heightPx);
  viewport_.density = std::isfinite(layout.density) && layout.density > 0.0f ? layout.density : 1.0f;
  viewport_.safeArea.left = std::max(0.0, sanitizeFinite(layout.safeArea.left, 0.0));
  viewport_.safeArea.right = std::max(0.0, sanitizeFinite(layout.safeArea.right, 0.0));
  viewport_.safeArea.top = std::max(0.0, sanitizeFinite(layout.safeArea.top, 0.0));
  viewport_.safeArea.bottom = std::max(0.0, sanitizeFinite(layout.safeArea.bottom, 0.0));
}

std::optional<std::string> AndroidInputAdapter::hitTestButtonLocked(double xPx, double yPx) const {
  const double safeLeft = viewport_.safeArea.left;
  const double safeTop = viewport_.safeArea.top;
  const double safeWidth =
      std::max(1.0, static_cast<double>(viewport_.widthPx) - safeLeft - viewport_.safeArea.right);
  const double safeHeight =
      std::max(1.0, static_cast<double>(viewport_.heightPx) - safeTop - viewport_.safeArea.bottom);
  const double minDim = std::min(safeWidth, safeHeight);

  for (const auto &btn : config_.buttons) {
    if (btn.action.empty()) {
      continue;
    }
    const double cx = safeLeft + btn.normalizedX * safeWidth;
    const double cy = safeTop + btn.normalizedY * safeHeight;
    const double radiusPx = btn.normalizedRadius * minDim;
    const double dist = std::hypot(xPx - cx, yPx - cy);
    if (dist <= radiusPx) {
      return btn.action;
    }
  }
  return std::nullopt;
}

void AndroidInputAdapter::applyMoveStickDeltaLocked(double dx, double dy) {
  const double radius = std::max(16.0, config_.moveStickMaxRadiusPx);
  const double rawX = dx / radius;
  // Screen Y increases downward, so pushing finger up (negative dy) means forward (+1).
  const double rawForward = -dy / radius;
  double outX = 0.0;
  double outForward = 0.0;
  applyRadialDeadzone(rawX, rawForward, config_.deadzone, outX, outForward);
  if (config_.layout == schema::NativeGameTouchControlsLayout::DpadButtons) {
    touchMoveX_ = std::abs(outX) >= kDirectionActionThreshold ? (outX > 0.0 ? 1.0 : -1.0) : 0.0;
    touchMoveForward_ =
        std::abs(outForward) >= kDirectionActionThreshold ? (outForward > 0.0 ? 1.0 : -1.0) : 0.0;
  } else {
    touchMoveX_ = outX;
    touchMoveForward_ = outForward;
  }
}

void AndroidInputAdapter::recomputeTouchButtonsLocked() {
  touchButtons_.clear();
  for (const auto &[id, ptr] : pointers_) {
    (void)id;
    if (ptr.role == PointerRole::Button && !ptr.buttonAction.empty()) {
      touchButtons_[ptr.buttonAction] = true;
    }
  }
}

void AndroidInputAdapter::clearTouchesLocked() {
  pointers_.clear();
  touchMoveX_ = 0.0;
  touchMoveForward_ = 0.0;
  touchButtons_.clear();
  pendingTouchTapPresses_.clear();
  pendingLookX_ = 0.0;
  pendingLookY_ = 0.0;
}

void AndroidInputAdapter::onTouchEvent(TouchAction action, std::int32_t pointerId, double xPx,
                                       double yPx) {
  std::scoped_lock lock(mutex_);
  if (!config_.enabled) {
    return;
  }
  if (action == TouchAction::Cancel) {
    clearTouchesLocked();
    return;
  }

  const double safeX = sanitizeFinite(xPx, 0.0);
  const double safeY = sanitizeFinite(yPx, 0.0);

  if (action == TouchAction::Down || action == TouchAction::PointerDown) {
    if (pointers_.size() >= kMaxActivePointers && !pointers_.contains(pointerId)) {
      return;
    }
    ActivePointer ptr;
    ptr.pointerId = pointerId;
    ptr.originX = safeX;
    ptr.originY = safeY;
    ptr.lastX = safeX;
    ptr.lastY = safeY;

    if (const auto hitAction = hitTestButtonLocked(safeX, safeY); hitAction.has_value()) {
      ptr.role = PointerRole::Button;
      ptr.buttonAction = *hitAction;
      pendingTouchTapPresses_.insert(*hitAction);
    } else {
      bool hasMoveStick = false;
      bool hasCameraDrag = false;
      for (const auto &[existingId, existingPtr] : pointers_) {
        if (existingId == pointerId) {
          continue;
        }
        if (existingPtr.role == PointerRole::MoveStick) {
          hasMoveStick = true;
        } else if (existingPtr.role == PointerRole::CameraLook) {
          hasCameraDrag = true;
        }
      }
      const double safeLeft = viewport_.safeArea.left;
      const double safeWidth = std::max(
          1.0, static_cast<double>(viewport_.widthPx) - safeLeft - viewport_.safeArea.right);
      const double splitX = safeLeft + safeWidth * 0.5;
      if (safeX < splitX && !hasMoveStick) {
        ptr.role = PointerRole::MoveStick;
      } else if (!hasCameraDrag) {
        ptr.role = PointerRole::CameraLook;
      } else {
        ptr.role = PointerRole::Unassigned;
      }
    }

    pointers_[pointerId] = std::move(ptr);
    recomputeTouchButtonsLocked();
    return;
  }

  if (action == TouchAction::Move) {
    const auto it = pointers_.find(pointerId);
    if (it == pointers_.end()) {
      return;
    }
    ActivePointer &ptr = it->second;
    if (ptr.role == PointerRole::MoveStick) {
      applyMoveStickDeltaLocked(safeX - ptr.originX, safeY - ptr.originY);
    } else if (ptr.role == PointerRole::CameraLook) {
      const double dx = (safeX - ptr.lastX) * config_.lookSensitivity;
      const double dy = (safeY - ptr.lastY) * config_.lookSensitivity;
      if (std::isfinite(dx) && std::isfinite(dy)) {
        pendingLookX_ += dx;
        pendingLookY_ += dy;
      }
    }
    ptr.lastX = safeX;
    ptr.lastY = safeY;
    return;
  }

  if (action == TouchAction::Up || action == TouchAction::PointerUp) {
    const auto it = pointers_.find(pointerId);
    if (it != pointers_.end()) {
      const ActivePointer &ptr = it->second;
      const PointerRole releasedRole = ptr.role;
      if (releasedRole == PointerRole::CameraLook) {
        const double dx = (safeX - ptr.lastX) * config_.lookSensitivity;
        const double dy = (safeY - ptr.lastY) * config_.lookSensitivity;
        if (std::isfinite(dx) && std::isfinite(dy)) {
          pendingLookX_ += dx;
          pendingLookY_ += dy;
        }
      }
      pointers_.erase(it);
      if (releasedRole == PointerRole::MoveStick) {
        touchMoveX_ = 0.0;
        touchMoveForward_ = 0.0;
      } else if (releasedRole == PointerRole::Button) {
        recomputeTouchButtonsLocked();
      }
    }
  }
}

void AndroidInputAdapter::cancelAllTouches() {
  std::scoped_lock lock(mutex_);
  clearTouchesLocked();
}

std::optional<std::string> AndroidInputAdapter::mapAndroidKeyCode(std::int32_t keyCode) {
  switch (keyCode) {
  case keycode::kW:
  case keycode::kDpadUp:
    return "forward";
  case keycode::kS:
  case keycode::kDpadDown:
    return "backward";
  case keycode::kA:
  case keycode::kDpadLeft:
    return "left";
  case keycode::kD:
  case keycode::kDpadRight:
    return "right";
  case keycode::kSpace:
  case keycode::kButtonA:
    return "jump";
  case keycode::kE:
  case keycode::kButtonX:
    return "interact";
  case keycode::kT:
  case keycode::kButtonY:
    return "switch_scene";
  case keycode::kButtonB:
    return "crouch";
  case keycode::kButtonL1:
    return "sprint";
  case keycode::kButtonR1:
    return "fire";
  case keycode::kButtonStart:
    return "start";
  default:
    return std::nullopt;
  }
}

bool AndroidInputAdapter::isGamepadKeyCode(std::int32_t keyCode) noexcept {
  switch (keyCode) {
  case keycode::kDpadUp:
  case keycode::kDpadDown:
  case keycode::kDpadLeft:
  case keycode::kDpadRight:
  case keycode::kButtonA:
  case keycode::kButtonB:
  case keycode::kButtonX:
  case keycode::kButtonY:
  case keycode::kButtonL1:
  case keycode::kButtonR1:
  case keycode::kButtonStart:
    return true;
  default:
    return false;
  }
}

void AndroidInputAdapter::recomputeKeyActionsLocked() {
  keyActions_.clear();
  for (const std::int32_t heldCode : heldKeyCodes_) {
    if (const auto mapped = mapAndroidKeyCode(heldCode); mapped.has_value()) {
      keyActions_[*mapped] = true;
    }
  }
}

void AndroidInputAdapter::onKeyEvent(std::int32_t androidKeyCode, bool pressed) {
  std::scoped_lock lock(mutex_);
  const auto action = mapAndroidKeyCode(androidKeyCode);
  if (!action.has_value()) {
    return;
  }
  if (pressed) {
    const bool newlyPressed = heldKeyCodes_.insert(androidKeyCode).second;
    if (newlyPressed) {
      pendingKeyTapPresses_.insert(*action);
    }
  } else {
    heldKeyCodes_.erase(androidKeyCode);
  }
  recomputeKeyActionsLocked();
}

void AndroidInputAdapter::onGamepadAxes(const GamepadAxes &axes) {
  std::scoped_lock lock(mutex_);
  gamepadAxes_.leftX = clampUnit(axes.leftX);
  gamepadAxes_.leftY = clampUnit(axes.leftY);
  gamepadAxes_.rightX = clampUnit(axes.rightX);
  gamepadAxes_.rightY = clampUnit(axes.rightY);
  gamepadAxes_.hatX = clampUnit(axes.hatX);
  gamepadAxes_.hatY = clampUnit(axes.hatY);
  gamepadAxes_.leftTrigger = std::clamp(sanitizeFinite(axes.leftTrigger, 0.0), 0.0, 1.0);
  gamepadAxes_.rightTrigger = std::clamp(sanitizeFinite(axes.rightTrigger, 0.0), 0.0, 1.0);
}

void AndroidInputAdapter::onGamepadDisconnected() {
  std::scoped_lock lock(mutex_);
  gamepadAxes_ = GamepadAxes{};
  for (auto it = heldKeyCodes_.begin(); it != heldKeyCodes_.end();) {
    if (isGamepadKeyCode(*it)) {
      if (const auto mapped = mapAndroidKeyCode(*it); mapped.has_value()) {
        pendingKeyTapPresses_.erase(*mapped);
      }
      it = heldKeyCodes_.erase(it);
    } else {
      ++it;
    }
  }
  recomputeKeyActionsLocked();
}

void AndroidInputAdapter::setActionState(const std::string &action, bool pressed) {
  if (action.empty()) {
    return;
  }
  std::scoped_lock lock(mutex_);
  const bool wasPressed = explicitActions_.contains(action) && explicitActions_[action];
  explicitActions_[action] = pressed;
  if (pressed && !wasPressed) {
    pendingKeyTapPresses_.insert(action);
  }
}

void AndroidInputAdapter::clearAll() {
  std::scoped_lock lock(mutex_);
  clearTouchesLocked();
  heldKeyCodes_.clear();
  keyActions_.clear();
  explicitActions_.clear();
  pendingKeyTapPresses_.clear();
  gamepadAxes_ = GamepadAxes{};
}

TickInput AndroidInputAdapter::consumeTickInputLocked(bool is2D) {
  TickInput result;

  // Merge all action sources: touch buttons, keyboard/gamepad buttons, triggers, explicit actions,
  // and one-shot tap pulses that completed between ticks.
  auto applyActionMap = [&](const std::map<std::string, bool> &src) {
    for (const auto &[name, active] : src) {
      if (active) {
        result.actions[name] = true;
      }
    }
  };
  applyActionMap(touchButtons_);
  applyActionMap(keyActions_);
  applyActionMap(explicitActions_);
  for (const auto &tapped : pendingTouchTapPresses_) {
    result.actions[tapped] = true;
  }
  for (const auto &tapped : pendingKeyTapPresses_) {
    result.actions[tapped] = true;
  }
  pendingTouchTapPresses_.clear();
  pendingKeyTapPresses_.clear();

  if (gamepadAxes_.rightTrigger >= kTriggerActionThreshold) {
    result.actions["fire"] = true;
  }
  if (gamepadAxes_.leftTrigger >= kTriggerActionThreshold) {
    result.actions["aim"] = true;
  }

  // Combine digital directional keys + touch virtual stick + gamepad left stick & D-pad hat.
  const auto actionActive = [&](const char *name) {
    const auto it = result.actions.find(name);
    return it != result.actions.end() && it->second;
  };
  const double keyX = static_cast<double>(int(actionActive("right")) - int(actionActive("left")));
  const double keyForward =
      static_cast<double>(int(actionActive("forward")) - int(actionActive("backward")));

  double padMoveX = 0.0;
  double padMoveForward = 0.0;
  applyRadialDeadzone(gamepadAxes_.leftX, -gamepadAxes_.leftY, config_.deadzone, padMoveX,
                      padMoveForward);
  const double hatX =
      std::abs(gamepadAxes_.hatX) >= kDirectionActionThreshold ? gamepadAxes_.hatX : 0.0;
  const double hatForward =
      std::abs(gamepadAxes_.hatY) >= kDirectionActionThreshold ? -gamepadAxes_.hatY : 0.0;

  double combinedX = keyX + touchMoveX_ + padMoveX + hatX;
  double combinedForward = keyForward + touchMoveForward_ + padMoveForward + hatForward;
  const double combinedMag = std::hypot(combinedX, combinedForward);
  if (combinedMag > 1.0 && std::isfinite(combinedMag)) {
    combinedX /= combinedMag;
    combinedForward /= combinedMag;
  }

  if (combinedX > kDirectionActionThreshold) {
    result.actions["right"] = true;
  } else if (combinedX < -kDirectionActionThreshold) {
    result.actions["left"] = true;
  }
  if (combinedForward > kDirectionActionThreshold) {
    result.actions["forward"] = true;
  } else if (combinedForward < -kDirectionActionThreshold) {
    result.actions["backward"] = true;
  }

  result.jump = actionActive("jump");

  if (is2D) {
    result.move = schema::NativeGame2dVector{.x = combinedX, .y = combinedForward};
  } else {
    // 3D convention matches core/PlayerInput.h: +X right, -Z forward, +Z backward.
    result.move = Vec3{combinedX, 0.0, -combinedForward};
  }

  // Look deltas are strict one-shot impulses: combine touch drag + gamepad right stick and reset.
  double padLookX = 0.0;
  double padLookY = 0.0;
  applyRadialDeadzone(gamepadAxes_.rightX, gamepadAxes_.rightY, config_.deadzone, padLookX,
                      padLookY);
  const double totalLookX =
      pendingLookX_ + padLookX * config_.gamepadLookSpeedPerTick * config_.lookSensitivity;
  const double totalLookY =
      pendingLookY_ + padLookY * config_.gamepadLookSpeedPerTick * config_.lookSensitivity;
  pendingLookX_ = 0.0;
  pendingLookY_ = 0.0;

  if (std::isfinite(totalLookX) && std::isfinite(totalLookY) &&
      (totalLookX != 0.0 || totalLookY != 0.0)) {
    result.look = schema::NativeGame2dVector{.x = totalLookX, .y = totalLookY};
  }

  return result;
}

TickInput AndroidInputAdapter::consumeTickInput(bool is2D) {
  std::scoped_lock lock(mutex_);
  return consumeTickInputLocked(is2D);
}

PlayerInputFrame AndroidInputAdapter::consumePlayerInputFrame(PlayerId playerId, bool is2D) {
  std::scoped_lock lock(mutex_);
  PlayerInputFrame frame;
  frame.playerId = playerId;
  frame.sequence = nextSequence_++;
  if (nextSequence_ == 0) {
    nextSequence_ = 1;
  }
  frame.input = consumeTickInputLocked(is2D);
  return frame;
}

void AndroidInputAdapter::resetSequence(std::uint32_t nextSequence) {
  std::scoped_lock lock(mutex_);
  nextSequence_ = nextSequence == 0 ? 1 : nextSequence;
}

InputAdapterSnapshot AndroidInputAdapter::snapshot() const {
  std::scoped_lock lock(mutex_);
  InputAdapterSnapshot out;
  out.activeTouchPointers = pointers_.size();
  for (const auto &[id, ptr] : pointers_) {
    (void)id;
    if (ptr.role == PointerRole::MoveStick) {
      out.moveStickActive = true;
    } else if (ptr.role == PointerRole::CameraLook) {
      out.cameraDragActive = true;
    }
  }
  out.nextInputSequence = nextSequence_;
  return out;
}

} // namespace nodetool::game::platform::android
