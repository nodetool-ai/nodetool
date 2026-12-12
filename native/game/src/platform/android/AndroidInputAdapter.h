#pragma once
// Thread affinity: thread-safe. All public methods synchronize via `mutex_`
// so the Android UI input thread can push MotionEvent/KeyEvent updates while
// the simulation thread consumes per-tick input frames.

#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include <cstdint>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace nodetool::game::platform::android {

// Matches android.view.MotionEvent action masked constants.
enum class TouchAction : std::int32_t {
  Down = 0,
  Up = 1,
  Move = 2,
  Cancel = 3,
  PointerDown = 5,
  PointerUp = 6,
};

// Standard Android KeyEvent keycodes handled by the portable adapter.
namespace keycode {
inline constexpr std::int32_t kDpadUp = 19;
inline constexpr std::int32_t kDpadDown = 20;
inline constexpr std::int32_t kDpadLeft = 21;
inline constexpr std::int32_t kDpadRight = 22;
inline constexpr std::int32_t kA = 29;
inline constexpr std::int32_t kD = 32;
inline constexpr std::int32_t kE = 33;
inline constexpr std::int32_t kS = 47;
inline constexpr std::int32_t kT = 48;
inline constexpr std::int32_t kW = 51;
inline constexpr std::int32_t kSpace = 62;
inline constexpr std::int32_t kButtonA = 96;
inline constexpr std::int32_t kButtonB = 97;
inline constexpr std::int32_t kButtonX = 99;
inline constexpr std::int32_t kButtonY = 100;
inline constexpr std::int32_t kButtonL1 = 102;
inline constexpr std::int32_t kButtonR1 = 103;
inline constexpr std::int32_t kButtonStart = 108;
} // namespace keycode

struct TouchButtonZone {
  std::string action;
  std::string label;
  double normalizedX = 0.85;
  double normalizedY = 0.80;
  double normalizedRadius = 0.08;
};

struct TouchControlsConfig {
  bool enabled = true;
  schema::NativeGameTouchControlsLayout layout = schema::NativeGameTouchControlsLayout::TwinStick;
  double deadzone = 0.12;
  double lookSensitivity = 1.0;
  double moveStickMaxRadiusPx = 120.0;
  double gamepadLookSpeedPerTick = 12.0;
  std::vector<TouchButtonZone> buttons;
};

struct ViewportLayout {
  int widthPx = 1280;
  int heightPx = 720;
  float density = 1.0f;
  schema::NativeGameUiFrameInsets safeArea{};
};

struct GamepadAxes {
  double leftX = 0.0;       // AXIS_X: -1 left, +1 right
  double leftY = 0.0;       // AXIS_Y: -1 up/forward, +1 down/backward
  double rightX = 0.0;      // AXIS_Z: -1 left, +1 right
  double rightY = 0.0;      // AXIS_RZ: -1 up, +1 down
  double hatX = 0.0;        // AXIS_HAT_X
  double hatY = 0.0;        // AXIS_HAT_Y
  double leftTrigger = 0.0; // AXIS_LTRIGGER / AXIS_BRAKE in [0, 1]
  double rightTrigger = 0.0;// AXIS_RTRIGGER / AXIS_GAS in [0, 1]
};

struct InputAdapterSnapshot {
  std::size_t activeTouchPointers = 0;
  bool moveStickActive = false;
  bool cameraDragActive = false;
  std::uint32_t nextInputSequence = 1;
};

// Thread affinity: thread-safe (synchronized via `mutex_`).
class AndroidInputAdapter {
public:
  static constexpr std::size_t kMaxActivePointers = 16;
  static constexpr std::size_t kMaxTouchButtons = 16;

  AndroidInputAdapter();
  explicit AndroidInputAdapter(TouchControlsConfig config);

  void configure(const TouchControlsConfig &config);
  void configureFromDocument(const std::optional<schema::NativeGameTouchControls> &controls);
  void setViewport(const ViewportLayout &layout);

  // Android UI thread ingress.
  void onTouchEvent(TouchAction action, std::int32_t pointerId, double xPx, double yPx);
  void cancelAllTouches();
  void onKeyEvent(std::int32_t androidKeyCode, bool pressed);
  void onGamepadAxes(const GamepadAxes &axes);
  // Clears stored gamepad axes and held gamepad buttons without disturbing active touches.
  void onGamepadDisconnected();
  void setActionState(const std::string &action, bool pressed);

  // Clears every held touch, key, gamepad axis, action, and pending look delta.
  // Called on onPause, onStop, and surface/focus loss so controls never stick.
  void clearAll();

  // Simulation thread egress. Consumes one-shot look impulses and quick taps.
  TickInput consumeTickInput(bool is2D);
  PlayerInputFrame consumePlayerInputFrame(PlayerId playerId, bool is2D);

  void resetSequence(std::uint32_t nextSequence = 1);
  InputAdapterSnapshot snapshot() const;

private:
  enum class PointerRole : std::uint8_t {
    Unassigned = 0,
    MoveStick = 1,
    CameraLook = 2,
    Button = 3,
  };

  struct ActivePointer {
    std::int32_t pointerId = -1;
    PointerRole role = PointerRole::Unassigned;
    double originX = 0.0;
    double originY = 0.0;
    double lastX = 0.0;
    double lastY = 0.0;
    std::string buttonAction;
  };

  static TouchControlsConfig defaultConfig();
  static double sanitizeFinite(double value, double fallback = 0.0) noexcept;
  static double clampUnit(double value) noexcept;
  static std::optional<std::string> mapAndroidKeyCode(std::int32_t keyCode);
  static bool isGamepadKeyCode(std::int32_t keyCode) noexcept;

  void applyMoveStickDeltaLocked(double dx, double dy);
  std::optional<std::string> hitTestButtonLocked(double xPx, double yPx) const;
  void recomputeTouchButtonsLocked();
  void recomputeKeyActionsLocked();
  void clearTouchesLocked();
  TickInput consumeTickInputLocked(bool is2D);

  mutable std::mutex mutex_; // Guards all state below across UI and simulation threads.
  TouchControlsConfig config_;
  ViewportLayout viewport_;

  std::map<std::int32_t, ActivePointer> pointers_;
  double touchMoveX_ = 0.0;       // -1 left, +1 right
  double touchMoveForward_ = 0.0; // -1 backward, +1 forward
  std::map<std::string, bool> touchButtons_;

  std::set<std::int32_t> heldKeyCodes_;
  std::map<std::string, bool> keyActions_;
  std::map<std::string, bool> explicitActions_;
  std::set<std::string> pendingTouchTapPresses_;
  std::set<std::string> pendingKeyTapPresses_;

  GamepadAxes gamepadAxes_{};
  double pendingLookX_ = 0.0;
  double pendingLookY_ = 0.0;
  std::uint32_t nextSequence_ = 1;
};

} // namespace nodetool::game::platform::android
