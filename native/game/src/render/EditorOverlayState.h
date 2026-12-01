#pragma once
#include <cstdint>
#include <string>

namespace nodetool::game {

enum EditorOverlayBits : std::uint32_t {
  OverlayNone = 0u,
  OverlayGrid = 1u << 0,
  OverlayColliders = 1u << 1,
  OverlayLights = 1u << 2,
  OverlayCameras = 1u << 3,
  OverlaySelection = 1u << 4,
  OverlayGizmo = 1u << 5,
};

struct EditorOverlayState {
  std::uint32_t mask = OverlayNone;
  std::string activeSceneId;
  std::string selectedEntityId;
  std::string transformTool = "translate"; // "translate" | "rotate" | "scale"
  std::string coordinateSpace = "world";   // "world" | "local"
  int hoveredAxis = 0;                     // 0=none, 1=X, 2=Y, 3=Z

  bool operator==(const EditorOverlayState &) const = default;
};

} // namespace nodetool::game
