#pragma once
// Pure value types shared across the iOS/iPadOS platform host adapters.
// No thread affinity (immutable value types copied across boundaries).

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace nodetool::game::platform::ios {

struct SafeAreaInsets {
  double top = 0.0;
  double left = 0.0;
  double bottom = 0.0;
  double right = 0.0;

  bool operator==(const SafeAreaInsets &) const = default;
};

enum class InterfaceOrientation : std::uint8_t {
  Portrait = 0,
  PortraitUpsideDown = 1,
  LandscapeLeft = 2,
  LandscapeRight = 3,
};

struct ViewportMetrics {
  double widthPoints = 844.0;
  double heightPoints = 390.0;
  double scaleFactor = 3.0;
  SafeAreaInsets safeArea;
  InterfaceOrientation orientation = InterfaceOrientation::LandscapeLeft;

  std::uint32_t pixelWidth() const noexcept {
    const double scaled = std::max(1.0, widthPoints) * std::max(1.0, scaleFactor);
    return static_cast<std::uint32_t>(std::llround(scaled));
  }

  std::uint32_t pixelHeight() const noexcept {
    const double scaled = std::max(1.0, heightPoints) * std::max(1.0, scaleFactor);
    return static_cast<std::uint32_t>(std::llround(scaled));
  }

  double safeLeft() const noexcept {
    return std::clamp(safeArea.left, 0.0, std::max(0.0, widthPoints));
  }

  double safeRight() const noexcept {
    return std::clamp(widthPoints - safeArea.right, safeLeft(), std::max(0.0, widthPoints));
  }

  double safeTop() const noexcept {
    return std::clamp(safeArea.top, 0.0, std::max(0.0, heightPoints));
  }

  double safeBottom() const noexcept {
    return std::clamp(heightPoints - safeArea.bottom, safeTop(), std::max(0.0, heightPoints));
  }

  bool operator==(const ViewportMetrics &) const = default;
};

} // namespace nodetool::game::platform::ios
