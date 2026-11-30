#include "VisualHierarchy3D.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/Error.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <map>
#include <variant>
#include <vector>

namespace nodetool::game {
namespace {
using Vector = std::array<double, 3>;
using Quaternion = std::array<double, 4>;

struct Pose {
  Vector position{0.0, 0.0, 0.0};
  Vector scale{1.0, 1.0, 1.0};
  Quaternion rotation{0.0, 0.0, 0.0, 1.0};
};

template <std::size_t Size>
std::array<double, Size> finiteTuple(const std::array<double, Size> &value) {
  for (const double component : value) {
    if (!std::isfinite(component)) {
      throw Error("validation_error", "Visual transforms must be finite");
    }
  }
  return value;
}

Quaternion multiply(const Quaternion &a, const Quaternion &b) {
  return {
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  };
}

Vector rotate(const Quaternion &q, const Vector &p) {
  const double x = 2.0 * (q[1] * p[2] - q[2] * p[1]);
  const double y = 2.0 * (q[2] * p[0] - q[0] * p[2]);
  const double z = 2.0 * (q[0] * p[1] - q[1] * p[0]);
  return {
      p[0] + q[3] * x + q[1] * z - q[2] * y,
      p[1] + q[3] * y + q[2] * x - q[0] * z,
      p[2] + q[3] * z + q[0] * y - q[1] * x,
  };
}

Vector cross(const Vector &a, const Vector &b) {
  return {
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
  };
}

Vector unit(Vector value, const Vector &fallback) {
  const double length = std::hypot(value[0], value[1], value[2]);
  if (!std::isfinite(length)) {
    throw Error("resource_limit", "Camera basis overflow");
  }
  if (length < 1e-12) {
    return fallback;
  }
  for (auto &component : value) {
    component /= length;
  }
  return value;
}

bool isPhysical(const RuntimeEntity3D &entity) {
  return entity.authored.body.has_value() ||
         entity.authored.collider.has_value() ||
         entity.authored.character.has_value();
}

bool isCameraRelative(const RuntimeEntity3D &entity) {
  if (!entity.authored.visual.has_value()) {
    return false;
  }
  if (const auto *model = std::get_if<schema::NativeGameVisualModel>(&*entity.authored.visual)) {
    return model->cameraRelative.value_or(false);
  }
  return false;
}

Pose localPose(const RuntimeEntity3D &entity) {
  const auto &transform = entity.authored.transform;
  Pose result{
      finiteTuple(transform.position),
      finiteTuple(transform.scale),
      finiteTuple(transform.rotation),
  };
  if (entity.visualOverride.has_value() && !entity.visualOverride->omittedFields_.test(0)) {
    if (isPhysical(entity)) {
      throw Error("validation_error", "Visual rotation cannot override a physics owner");
    }
    result.rotation = finiteTuple(entity.visualOverride->rotation);
  }
  return result;
}

Pose compose(const Pose &parent, const Pose &local) {
  for (std::size_t column = 0; column < 3; ++column) {
    Vector axis{0.0, 0.0, 0.0};
    axis[column] = 1.0;
    const auto rotated = rotate(local.rotation, axis);
    for (std::size_t row = 0; row < 3; ++row) {
      const double magnitude = std::max(std::abs(parent.scale[row]), std::abs(parent.scale[column]));
      if (std::abs(rotated[row] * (parent.scale[row] - parent.scale[column])) > magnitude * 1e-8) {
        throw Error("validation_error",
                    "3D hierarchy rotation crosses differently scaled parent axes",
                    "/transform/rotation");
      }
    }
  }
  Vector scaled{0.0, 0.0, 0.0};
  for (std::size_t i = 0; i < 3; ++i) {
    scaled[i] = local.position[i] * parent.scale[i];
  }
  const auto translated = rotate(parent.rotation, scaled);
  Pose result;
  result.rotation = multiply(parent.rotation, local.rotation);
  for (std::size_t i = 0; i < 3; ++i) {
    result.position[i] = parent.position[i] + translated[i];
    result.scale[i] = parent.scale[i] * local.scale[i];
  }
  const auto finite = [](const auto &tuple) {
    return std::all_of(tuple.begin(), tuple.end(), [](double value) { return std::isfinite(value); });
  };
  if (!finite(result.position) || !finite(result.scale) || !finite(result.rotation)) {
    throw Error("resource_limit", "Visual hierarchy transform overflow");
  }
  return result;
}

schema::NativeGameTransform toTransform(const Pose &pose) {
  schema::NativeGameTransform result;
  result.position = pose.position;
  result.rotation = pose.rotation;
  result.scale = pose.scale;
  result.omittedFields_.reset();
  return result;
}

Pose cameraPose(const schema::NativeGameFixedCamera &camera) {
  Pose result;
  result.position = finiteTuple(camera.position);
  const auto target = finiteTuple(camera.target);
  auto forward = target;
  for (std::size_t i = 0; i < 3; ++i) {
    forward[i] -= result.position[i];
  }
  forward = unit(forward, {0.0, 0.0, -1.0});
  const auto authoredUp = finiteTuple(camera.up.value_or(Vector{0.0, 1.0, 0.0}));
  const auto right = unit(cross(forward, authoredUp), unit(cross(forward, {0.0, 0.0, 1.0}), {1.0, 0.0, 0.0}));
  const auto up = unit(cross(right, forward), {0.0, 1.0, 0.0});
  const double m00 = right[0];
  const double m01 = up[0];
  const double m02 = -forward[0];
  const double m10 = right[1];
  const double m11 = up[1];
  const double m12 = -forward[1];
  const double m20 = right[2];
  const double m21 = up[2];
  const double m22 = -forward[2];
  const double trace = m00 + m11 + m22;
  if (trace > 0.0) {
    const double s = 2.0 * std::sqrt(trace + 1.0);
    result.rotation = {(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4.0};
  } else if (m00 > m11 && m00 > m22) {
    const double s = 2.0 * std::sqrt(1.0 + m00 - m11 - m22);
    result.rotation = {s / 4.0, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s};
  } else if (m11 > m22) {
    const double s = 2.0 * std::sqrt(1.0 + m11 - m00 - m22);
    result.rotation = {(m01 + m10) / s, s / 4.0, (m12 + m21) / s, (m02 - m20) / s};
  } else {
    const double s = 2.0 * std::sqrt(1.0 + m22 - m00 - m11);
    result.rotation = {(m02 + m20) / s, (m12 + m21) / s, s / 4.0, (m10 - m01) / s};
  }
  return result;
}

// --- Legacy JSON boundary helpers ---

template <std::size_t Size>
void validateJsonTuple(const Json &value) {
  if (!value.is_array() || value.size() != Size) {
    throw Error("validation_error", "Invalid visual transform tuple");
  }
  for (std::size_t i = 0; i < Size; ++i) {
    if (!value[i].is_number() || !std::isfinite(value[i].get<double>())) {
      throw Error("validation_error", "Visual transforms must be finite");
    }
  }
}

void validateEntityJson(const Json &entity) {
  const auto &transform = entity.at("transform");
  validateJsonTuple<3>(transform.at("position"));
  validateJsonTuple<3>(transform.at("scale"));
  validateJsonTuple<4>(transform.at("rotation"));
  const bool hasPhysics =
      entity.contains("body") || entity.contains("collider") || entity.contains("character");
  if (!hasPhysics && entity.contains("visualOverride") && entity.at("visualOverride").is_object() &&
      entity.at("visualOverride").contains("rotation")) {
    validateJsonTuple<4>(entity.at("visualOverride").at("rotation"));
  }
}

void validateFallbackCameraJson(const Json &camera) {
  if (!camera.is_object()) {
    return;
  }
  if (camera.contains("position")) {
    validateJsonTuple<3>(camera.at("position"));
  }
  if (camera.contains("target")) {
    validateJsonTuple<3>(camera.at("target"));
  }
  if (camera.contains("up")) {
    validateJsonTuple<3>(camera.at("up"));
  }
}
} // namespace

TypedVisualHierarchy3D resolveVisualHierarchy3DTyped(
    std::span<const RuntimeEntity3D> entities,
    const schema::NativeGameFixedCamera &fallbackCamera,
    std::string_view activeCameraId) {
  if (entities.size() > 100000) {
    throw Error("resource_limit", "Visual hierarchy entity budget exceeded");
  }
  std::map<std::string, std::size_t, std::less<>> ids;
  for (std::size_t i = 0; i < entities.size(); ++i) {
    checkCancellation();
    if (!ids.emplace(entities[i].authored.id, i).second) {
      throw Error("validation_error", "Duplicate visual entity id");
    }
  }
  const auto none = entities.size();
  std::vector<std::size_t> parents(entities.size(), none);
  std::vector<std::size_t> order;
  order.reserve(entities.size());
  std::vector<unsigned char> color(entities.size(), 0);
  std::vector<bool> relative(entities.size(), false);
  std::vector<Pose> poses(entities.size());

  for (std::size_t i = 0; i < entities.size(); ++i) {
    if (entities[i].authored.parentId.has_value()) {
      const auto parent = ids.find(*entities[i].authored.parentId);
      if (parent == ids.end()) {
        throw Error("validation_error", "Visual parent does not exist");
      }
      parents[i] = parent->second;
    }
    relative[i] = isCameraRelative(entities[i]);
    if (relative[i] && (parents[i] != none || isPhysical(entities[i]))) {
      throw Error("validation_error", "Camera-relative visual must be a nonphysical root");
    }
    poses[i] = localPose(entities[i]);
  }

  for (std::size_t start = 0; start < entities.size(); ++start) {
    std::vector<std::size_t> chain;
    auto current = start;
    while (current != none && color[current] != 2) {
      checkCancellation();
      if (color[current] == 1) {
        throw Error("validation_error", "Visual hierarchy contains a cycle");
      }
      color[current] = 1;
      chain.push_back(current);
      current = parents[current];
    }
    while (!chain.empty()) {
      const auto index = chain.back();
      chain.pop_back();
      if (parents[index] != none) {
        relative[index] = relative[index] || relative[parents[index]];
      }
      if (relative[index] && isPhysical(entities[index])) {
        throw Error("validation_error", "Camera-relative branches cannot contain physics owners");
      }
      color[index] = 2;
      order.push_back(index);
    }
  }

  for (const auto index : order) {
    if (!relative[index] && parents[index] != none) {
      poses[index] = compose(poses[parents[index]], poses[index]);
    }
  }

  schema::NativeGameFixedCamera camera = fallbackCamera;
  if (!activeCameraId.empty()) {
    const auto found = ids.find(activeCameraId);
    if (found == ids.end() || relative[found->second] ||
        !entities[found->second].authored.camera3d.has_value()) {
      throw Error("validation_error",
                  "Active camera must select a camera outside camera-relative branches",
                  "/activeCameraId");
    }
    const auto &definition = entities[found->second].authored.camera3d->projection;
    if (definition.kind != "perspective") {
      throw Error("unavailable_capability", "Only perspective entity cameras are supported");
    }
    const auto &pose = poses[found->second];
    const auto forward = rotate(pose.rotation, {0.0, 0.0, -1.0});
    const auto up = rotate(pose.rotation, {0.0, 1.0, 0.0});
    auto target = pose.position;
    for (std::size_t i = 0; i < 3; ++i) {
      target[i] += forward[i];
    }
    camera = schema::NativeGameFixedCamera{};
    camera.position = pose.position;
    camera.target = target;
    camera.up = up;
    camera.fov = definition.omittedFields_.test(1) ? 60.0 : definition.fov;
    camera.near = definition.omittedFields_.test(2) ? 0.05 : definition.near;
    camera.far = definition.omittedFields_.test(3) ? 10000.0 : definition.far;
    camera.omittedFields_.reset();
  }

  const auto cameraRoot = cameraPose(camera);
  for (const auto index : order) {
    if (relative[index]) {
      poses[index] = compose(parents[index] == none ? cameraRoot : poses[parents[index]], poses[index]);
    }
  }

  TypedVisualHierarchy3D result;
  result.entities.assign(entities.begin(), entities.end());
  result.camera = std::move(camera);
  for (std::size_t i = 0; i < result.entities.size(); ++i) {
    checkCancellation();
    const auto resolved = toTransform(poses[i]);
    auto &entity = result.entities[i];
    result.worldTransforms[entity.authored.id] = resolved;
    entity.authored.transform = resolved;
    entity.authored.omittedFields_.reset(3);
    entity.authored.parentId.reset();
    entity.visualOverride.reset();
    if (entity.authored.visual.has_value()) {
      if (auto *model = std::get_if<schema::NativeGameVisualModel>(&*entity.authored.visual)) {
        model->cameraRelative.reset();
      }
    }
  }
  return result;
}

VisualHierarchy3D resolveVisualHierarchy3D(const Json &entities,
                                           const Json &fallbackCamera,
                                           std::string_view activeCameraId) {
  if (!entities.is_array() || entities.size() > 100000) {
    throw Error("resource_limit", "Visual hierarchy entity budget exceeded");
  }
  if (activeCameraId.empty()) {
    validateFallbackCameraJson(fallbackCamera);
  }
  std::vector<RuntimeEntity3D> typedEntities;
  typedEntities.reserve(entities.size());
  for (std::size_t i = 0; i < entities.size(); ++i) {
    checkCancellation();
    validateEntityJson(entities[i]);
    typedEntities.push_back(boundary::runtimeEntity3DFromJson(entities[i]));
  }
  const auto typedFallbackCamera = schema::fromJson_NativeGameFixedCamera(fallbackCamera);
  auto typed = resolveVisualHierarchy3DTyped(typedEntities, typedFallbackCamera, activeCameraId);

  VisualHierarchy3D result{entities, Json::object(), schema::toJson(typed.camera)};
  for (std::size_t i = 0; i < typed.entities.size(); ++i) {
    checkCancellation();
    const auto &entity = typed.entities[i];
    const auto resolvedTransform = schema::toJson(entity.authored.transform);
    result.worldTransforms[entity.authored.id] = resolvedTransform;
    result.entities[i]["transform"] = resolvedTransform;
    result.entities[i].erase("parentId");
    result.entities[i].erase("visualOverride");
    if (result.entities[i].contains("visual") && result.entities[i]["visual"].is_object()) {
      result.entities[i]["visual"].erase("cameraRelative");
    }
  }
  return result;
}
} // namespace nodetool::game
