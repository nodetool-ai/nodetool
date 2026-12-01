#pragma once
#include "core/RuntimeTypes.h"
#include <map>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game {
// Thread affinity: value type owned by a single thread per call.
struct TypedVisualHierarchy3D {
  std::vector<RuntimeEntity3D> entities;
  std::map<std::string, schema::NativeGameTransform> worldTransforms;
  schema::NativeGameFixedCamera camera;
};

// Thread affinity: stateless pure function; thread-safe and single-thread per call.
TypedVisualHierarchy3D resolveVisualHierarchy3DTyped(
    std::span<const RuntimeEntity3D> entities,
    const schema::NativeGameFixedCamera &fallbackCamera,
    std::string_view activeCameraId = {});
} // namespace nodetool::game
