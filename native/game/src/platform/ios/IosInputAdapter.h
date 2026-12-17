#pragma once
// Thread affinity: thread-safe (internal std::mutex guards all mutable input state
// so UIKit main-thread touch/GCController callbacks and the simulation step can
// safely interact without data races).

#include "core/RuntimeTypes.h"
#include "platform/ios/IosPlatformTypes.h"
#include <cstdint>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace nodetool::game::platform::ios {

struct TouchActionButton {
  std::string action;
  // Normalized within the safe-area rectangle: [0, 1] for x, y, width, height.
  double normX = 0.0;
  double normY = 0.0;
  double normWidth = 0.14;
  double normHeight = 0.18;

  bool operator==(const TouchActionButton &) const = default;
};

struct GameControllerState {
  bool connected = false;
  // Left thumbstick in [-1, 1]: +X right, +Y forward/up.
  double leftStickX = 0.0;
  double leftStickY = 0.0;
  // Right thumbstick in [-1, 1]: +X look right, +Y look up.
  double rightStickX = 0.0;
  double rightStickY = 0.0;
  // Digital buttons mapped to standard NodeTool input actions.
  bool jump = false;
  bool interact = false;
  bool primaryAction = false;
  bool secondaryAction = false;
  bool switchScene = false;
  std::map<std::string, bool> extraActions;

  bool operator==(const GameControllerState &) const = default;
};

struct TouchInputConfig {
  double stickRadiusPoints = 64.0;
  double stickDeadzone = 0.12;
  double controllerDeadzone = 0.14;
  double touchLookSensitivity = 1.0;
  double controllerLookScale = 12.0;
  double moveZoneSplitRatio = 0.48;
  double digitalActionThreshold = 0.25;
};

// Thread affinity: thread-safe (all state guarded by mutex_).
class IosInputAdapter {
public:
  explicit IosInputAdapter(TouchInputConfig config = {});

  void setViewport(const ViewportMetrics &viewport);
  ViewportMetrics viewport() const;

  void setActionButtons(std::vector<TouchActionButton> buttons);
  std::vector<TouchActionButton> actionButtons() const;

  // Multi-touch entry points called from UIKit UITouch callbacks (points in view coordinates).
  void onTouchBegan(std::uint64_t touchId, double xPoints, double yPoints);
  void onTouchMoved(std::uint64_t touchId, double xPoints, double yPoints);
  void onTouchEnded(std::uint64_t touchId, double xPoints, double yPoints);
  void onTouchCancelled(std::uint64_t touchId);
  void cancelAllTouches();

  // Direct action button toggle (for accessibility / SwiftUI / UIButton overlays).
  void setTouchActionPressed(const std::string &action, bool pressed);

  // Hardware controller (GCController / GCExtendedGamepad) state update.
  void updateController(const GameControllerState &state);
  void onControllerDisconnected();

  // Clears all active touches, controller state, pending taps, and look impulses.
  // Called on app suspension / resignation to guarantee zero stuck controls.
  void resetAll();

  // Consumes current input state into a single-player TickInput.
  // Look delta is treated as a one-tick impulse and reset to zero after consumption.
  TickInput consumeTickInput(bool is2D);

  // Consumes current input state into a sequenced PlayerInputFrame for multiplayer.
  PlayerInputFrame consumePlayerInputFrame(PlayerId playerId, bool is2D);

  void resetSequence(std::uint32_t nextSequence = 0);
  std::uint32_t lastSequence() const;
  std::size_t activeTouchCount() const;
  bool hasAnyActiveControl() const;

private:
  enum class TouchRole : std::uint8_t {
    MoveStick,
    LookDrag,
    ActionButton,
  };

  struct ActiveTouch {
    TouchRole role = TouchRole::LookDrag;
    double originX = 0.0;
    double originY = 0.0;
    double currentX = 0.0;
    double currentY = 0.0;
    std::string action;
  };

  std::optional<std::string> hitTestActionButtonLocked(double xPoints, double yPoints) const;
  void recomputeTouchStickLocked();
  void recomputeTouchActionsLocked();
  TickInput consumeTickInputLocked(bool is2D);

  mutable std::mutex mutex_;
  TouchInputConfig config_;
  ViewportMetrics viewport_;
  std::vector<TouchActionButton> buttons_;

  // Touch state (guarded by mutex_).
  std::map<std::uint64_t, ActiveTouch> activeTouches_;
  std::optional<std::uint64_t> moveStickTouchId_;
  std::optional<std::uint64_t> lookTouchId_;
  double touchStickX_ = 0.0;
  double touchStickY_ = 0.0;
  double pendingLookX_ = 0.0;
  double pendingLookY_ = 0.0;
  std::map<std::string, bool> touchButtonActions_;
  std::map<std::string, bool> explicitTouchActions_;
  std::set<std::string> pendingTapActions_;

  // Hardware controller state (guarded by mutex_).
  GameControllerState controller_;
  std::set<std::string> prevControllerPressed_;

  // Sequenced multiplayer frame counter (guarded by mutex_).
  std::uint32_t sequence_ = 0;
};

} // namespace nodetool::game::platform::ios
