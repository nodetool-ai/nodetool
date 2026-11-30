#pragma once
#include "core/RuntimeTypes.h"
#include "document/Document.h"
#include <map>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game {
struct TypedVisualHierarchy3D {
  std::vector<RuntimeEntity3D> entities;
  std::map<std::string, schema::NativeGameTransform> worldTransforms;
  schema::NativeGameFixedCamera camera;
};

TypedVisualHierarchy3D resolveVisualHierarchy3DTyped(
    std::span<const RuntimeEntity3D> entities,
    const schema::NativeGameFixedCamera &fallbackCamera,
    std::string_view activeCameraId = {});

struct VisualHierarchy3D {
  Json entities;
  Json worldTransforms;
  Json camera;
};

VisualHierarchy3D resolveVisualHierarchy3D(const Json &entities,
                                           const Json &fallbackCamera,
                                           std::string_view activeCameraId = {});
} // namespace nodetool::game
