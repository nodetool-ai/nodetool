#include "render/EditorOverlayPass3D.h"
#include "core/Error.h"
#include "render/Scene3DPassTypes.h"
#include <QColor>
#include <QQuaternion>
#include <QVector>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <map>
#include <numbers>
#include <rhi/qshader.h>
#include <set>
#include <string>
#include <utility>
#include <vector>

static void initializeOverlay3DShaders() {
  static const bool initialized = [] {
    Q_INIT_RESOURCE(game_shaders);
    return true;
  }();
  (void)initialized;
}

namespace nodetool::game {
namespace {

constexpr std::size_t kInitialVertexCapacity = 4096;
constexpr std::size_t kMaxOverlayVertices3D = 262'144;
constexpr int kCircleSegments = 24;
constexpr std::size_t kMaxMeshColliderEdges = 2048;

struct Color4 {
  float r = 1.0F;
  float g = 1.0F;
  float b = 1.0F;
  float a = 1.0F;
};

constexpr Color4 kGridMinor{0.32F, 0.35F, 0.40F, 0.35F};
constexpr Color4 kGridMajor{0.44F, 0.48F, 0.54F, 0.50F};
constexpr Color4 kGridAxisX{0.78F, 0.28F, 0.28F, 0.72F};
constexpr Color4 kGridAxisZ{0.28F, 0.50F, 0.84F, 0.72F};
constexpr Color4 kColliderSolid{0.28F, 0.86F, 0.48F, 0.88F};
constexpr Color4 kColliderSensor{0.24F, 0.84F, 0.76F, 0.88F};
constexpr Color4 kLightPrimary{0.98F, 0.80F, 0.28F, 0.92F};
constexpr Color4 kCameraFrustum{0.35F, 0.82F, 0.98F, 0.92F};
constexpr Color4 kSelectionBox{0.22F, 0.80F, 1.00F, 0.96F};
constexpr Color4 kAxisRed{0.878F, 0.322F, 0.322F, 1.0F};   // #e05252
constexpr Color4 kAxisGreen{0.322F, 0.769F, 0.416F, 1.0F}; // #52c46a
constexpr Color4 kAxisBlue{0.310F, 0.557F, 0.969F, 1.0F};  // #4f8ef7
constexpr Color4 kAxisHover{0.961F, 0.773F, 0.259F, 1.0F}; // #f5c542

struct alignas(16) OverlayCameraUniform {
  std::array<float, 16> viewProjection{};
};
static_assert(sizeof(OverlayCameraUniform) == 64);

QVector3D toVec3(const std::array<double, 3> &v) {
  return {static_cast<float>(v[0]), static_cast<float>(v[1]), static_cast<float>(v[2])};
}

QMatrix4x4 transformMatrix(const schema::NativeGameTransform &t) {
  QMatrix4x4 m;
  m.translate(toVec3(t.position));
  m.rotate(QQuaternion(static_cast<float>(t.rotation[3]), static_cast<float>(t.rotation[0]),
                       static_cast<float>(t.rotation[1]), static_cast<float>(t.rotation[2])));
  m.scale(toVec3(t.scale));
  return m;
}

void resolveWorldMatrices(const schema::NativeFrame3D &frame,
                          std::map<std::string, QMatrix4x4> &out) {
  std::map<std::string, const schema::NativeFrameEntity3D *> entities;
  std::set<std::string> resolved;
  for (const auto &entity : frame.entities) {
    entities.emplace(entity.id, &entity);
    const auto committed = frame.worldTransforms.find(entity.id);
    if (committed != frame.worldTransforms.end()) {
      out.emplace(entity.id, transformMatrix(committed->second));
      resolved.insert(entity.id);
    } else {
      out.emplace(entity.id, transformMatrix(entity.transform));
    }
  }
  for (const auto &entity : frame.entities) {
    std::string id = entity.id;
    if (resolved.contains(id)) {
      continue;
    }
    std::vector<std::string> chain;
    const schema::NativeFrameEntity3D *cursor = &entity;
    bool validChain = true;
    while (!resolved.contains(id)) {
      if (!cursor->parentId.has_value()) {
        resolved.insert(id);
        break;
      }
      if (chain.size() >= entities.size()) {
        validChain = false;
        break;
      }
      chain.push_back(id);
      id = *cursor->parentId;
      const auto found = entities.find(id);
      if (found == entities.end()) {
        validChain = false;
        break;
      }
      cursor = found->second;
    }
    if (!validChain) {
      for (const auto &entryId : chain) {
        resolved.insert(entryId);
      }
      continue;
    }
    auto composed = out.at(id);
    for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
      composed *= transformMatrix(entities.at(*it)->transform);
      out.at(*it) = composed;
      resolved.insert(*it);
    }
  }
}

void pushLine(std::vector<EditorOverlayVertex3D> &out, const QVector3D &a, const QVector3D &b,
              Color4 color) {
  if (out.size() + 2 > kMaxOverlayVertices3D) {
    return;
  }
  out.push_back({a.x(), a.y(), a.z(), color.r, color.g, color.b, color.a});
  out.push_back({b.x(), b.y(), b.z(), color.r, color.g, color.b, color.a});
}

void pushTransformedBox(std::vector<EditorOverlayVertex3D> &out, const QMatrix4x4 &m,
                        const QVector3D &halfExtents, Color4 color) {
  const float hx = std::max(0.01F, std::abs(halfExtents.x()));
  const float hy = std::max(0.01F, std::abs(halfExtents.y()));
  const float hz = std::max(0.01F, std::abs(halfExtents.z()));
  const std::array<QVector3D, 8> c = {
      m.map(QVector3D(-hx, -hy, -hz)), m.map(QVector3D(hx, -hy, -hz)),
      m.map(QVector3D(hx, hy, -hz)),   m.map(QVector3D(-hx, hy, -hz)),
      m.map(QVector3D(-hx, -hy, hz)),  m.map(QVector3D(hx, -hy, hz)),
      m.map(QVector3D(hx, hy, hz)),    m.map(QVector3D(-hx, hy, hz)),
  };
  constexpr std::array<std::pair<int, int>, 12> edges = {{{0, 1},
                                                          {1, 2},
                                                          {2, 3},
                                                          {3, 0},
                                                          {4, 5},
                                                          {5, 6},
                                                          {6, 7},
                                                          {7, 4},
                                                          {0, 4},
                                                          {1, 5},
                                                          {2, 6},
                                                          {3, 7}}};
  for (const auto &[i, j] : edges) {
    pushLine(out, c[static_cast<std::size_t>(i)], c[static_cast<std::size_t>(j)], color);
  }
}

void pushCircle(std::vector<EditorOverlayVertex3D> &out, const QVector3D &center,
                const QVector3D &u, const QVector3D &v, float radius, int segments, Color4 color) {
  if (segments < 3 || radius <= 0.0F) {
    return;
  }
  const float step = 2.0F * std::numbers::pi_v<float> / float(segments);
  QVector3D prev = center + u * radius;
  for (int i = 1; i <= segments; ++i) {
    const float angle = step * float(i);
    const QVector3D next = center + (u * std::cos(angle) + v * std::sin(angle)) * radius;
    pushLine(out, prev, next, color);
    prev = next;
  }
}

void pushTransformedCircle(std::vector<EditorOverlayVertex3D> &out, const QMatrix4x4 &m,
                           const QVector3D &localCenter, const QVector3D &localU,
                           const QVector3D &localV, float radius, int segments, Color4 color) {
  if (segments < 3 || radius <= 0.0F) {
    return;
  }
  const float step = 2.0F * std::numbers::pi_v<float> / float(segments);
  QVector3D prev = m.map(localCenter + localU * radius);
  for (int i = 1; i <= segments; ++i) {
    const float angle = step * float(i);
    const QVector3D next =
        m.map(localCenter + (localU * std::cos(angle) + localV * std::sin(angle)) * radius);
    pushLine(out, prev, next, color);
    prev = next;
  }
}

void pushTransformedArc(std::vector<EditorOverlayVertex3D> &out, const QMatrix4x4 &m,
                        const QVector3D &localCenter, const QVector3D &localU,
                        const QVector3D &localV, float radius, float startAngle, float endAngle,
                        int segments, Color4 color) {
  if (segments < 1 || radius <= 0.0F) {
    return;
  }
  const float step = (endAngle - startAngle) / float(segments);
  QVector3D prev =
      m.map(localCenter + (localU * std::cos(startAngle) + localV * std::sin(startAngle)) * radius);
  for (int i = 1; i <= segments; ++i) {
    const float angle = startAngle + step * float(i);
    const QVector3D next =
        m.map(localCenter + (localU * std::cos(angle) + localV * std::sin(angle)) * radius);
    pushLine(out, prev, next, color);
    prev = next;
  }
}

QVector3D safeNormalize(const QVector3D &v, const QVector3D &fallback) {
  if (v.lengthSquared() > 1e-10F) {
    return v.normalized();
  }
  return fallback;
}

Color4 parseLightTint(const std::string &hex, float alpha) {
  QColor c(QString::fromStdString(hex));
  if (!c.isValid()) {
    return Color4{kLightPrimary.r, kLightPrimary.g, kLightPrimary.b, alpha};
  }
  const float r = std::max(0.35F, static_cast<float>(c.redF()));
  const float g = std::max(0.35F, static_cast<float>(c.greenF()));
  const float b = std::max(0.35F, static_cast<float>(c.blueF()));
  return Color4{r, g, b, alpha};
}

void appendGrid(std::vector<EditorOverlayVertex3D> &out) {
  constexpr int kHalfExtent = 10;
  constexpr float kExtent = static_cast<float>(kHalfExtent);
  for (int i = -kHalfExtent; i <= kHalfExtent; ++i) {
    const float coord = static_cast<float>(i);
    if (i == 0) {
      pushLine(out, QVector3D(-kExtent, 0.0F, 0.0F), QVector3D(kExtent, 0.0F, 0.0F), kGridAxisX);
      pushLine(out, QVector3D(0.0F, 0.0F, -kExtent), QVector3D(0.0F, 0.0F, kExtent), kGridAxisZ);
      continue;
    }
    const Color4 color = (i % 5 == 0) ? kGridMajor : kGridMinor;
    pushLine(out, QVector3D(coord, 0.0F, -kExtent), QVector3D(coord, 0.0F, kExtent), color);
    pushLine(out, QVector3D(-kExtent, 0.0F, coord), QVector3D(kExtent, 0.0F, coord), color);
  }
}

void appendCollider(std::vector<EditorOverlayVertex3D> &out,
                    const schema::NativeGameCollider &collider, const QMatrix4x4 &m) {
  if (const auto *prim = std::get_if<schema::NativeGameColliderOption0>(&collider)) {
    const Color4 color = prim->sensor ? kColliderSensor : kColliderSolid;
    switch (prim->shape) {
    case schema::NativeGameColliderOption0Shape::Box: {
      pushTransformedBox(out, m, toVec3(prim->halfExtents), color);
      break;
    }
    case schema::NativeGameColliderOption0Shape::Sphere: {
      const float r = std::max(0.01F, static_cast<float>(prim->radius));
      pushTransformedCircle(out, m, {0, 0, 0}, {1, 0, 0}, {0, 1, 0}, r, kCircleSegments, color);
      pushTransformedCircle(out, m, {0, 0, 0}, {1, 0, 0}, {0, 0, 1}, r, kCircleSegments, color);
      pushTransformedCircle(out, m, {0, 0, 0}, {0, 1, 0}, {0, 0, 1}, r, kCircleSegments, color);
      break;
    }
    case schema::NativeGameColliderOption0Shape::Capsule: {
      const float r = std::max(0.01F, static_cast<float>(prim->radius));
      const float hh = std::max(0.0F, static_cast<float>(prim->halfHeight));
      pushTransformedCircle(out, m, {0, hh, 0}, {1, 0, 0}, {0, 0, 1}, r, kCircleSegments, color);
      pushTransformedCircle(out, m, {0, -hh, 0}, {1, 0, 0}, {0, 0, 1}, r, kCircleSegments, color);
      pushLine(out, m.map(QVector3D(r, -hh, 0)), m.map(QVector3D(r, hh, 0)), color);
      pushLine(out, m.map(QVector3D(-r, -hh, 0)), m.map(QVector3D(-r, hh, 0)), color);
      pushLine(out, m.map(QVector3D(0, -hh, r)), m.map(QVector3D(0, hh, r)), color);
      pushLine(out, m.map(QVector3D(0, -hh, -r)), m.map(QVector3D(0, hh, -r)), color);
      const float pi = std::numbers::pi_v<float>;
      pushTransformedArc(out, m, {0, hh, 0}, {1, 0, 0}, {0, 1, 0}, r, 0.0F, pi, kCircleSegments / 2,
                         color);
      pushTransformedArc(out, m, {0, hh, 0}, {0, 0, 1}, {0, 1, 0}, r, 0.0F, pi, kCircleSegments / 2,
                         color);
      pushTransformedArc(out, m, {0, -hh, 0}, {1, 0, 0}, {0, -1, 0}, r, 0.0F, pi,
                         kCircleSegments / 2, color);
      pushTransformedArc(out, m, {0, -hh, 0}, {0, 0, 1}, {0, -1, 0}, r, 0.0F, pi,
                         kCircleSegments / 2, color);
      break;
    }
    }
    return;
  }
  if (const auto *mesh = std::get_if<schema::NativeGameColliderOption1>(&collider)) {
    const Color4 color = mesh->sensor ? kColliderSensor : kColliderSolid;
    const std::size_t triCount = mesh->indices.size() / 3;
    std::size_t edgesEmitted = 0;
    for (std::size_t t = 0; t < triCount && edgesEmitted < kMaxMeshColliderEdges; ++t) {
      const auto i0 = mesh->indices[t * 3 + 0];
      const auto i1 = mesh->indices[t * 3 + 1];
      const auto i2 = mesh->indices[t * 3 + 2];
      if (i0 < 0 || i1 < 0 || i2 < 0 || static_cast<std::size_t>(i0) >= mesh->vertices.size() ||
          static_cast<std::size_t>(i1) >= mesh->vertices.size() ||
          static_cast<std::size_t>(i2) >= mesh->vertices.size()) {
        continue;
      }
      const QVector3D v0 = m.map(toVec3(mesh->vertices[std::size_t(i0)]));
      const QVector3D v1 = m.map(toVec3(mesh->vertices[std::size_t(i1)]));
      const QVector3D v2 = m.map(toVec3(mesh->vertices[std::size_t(i2)]));
      pushLine(out, v0, v1, color);
      pushLine(out, v1, v2, color);
      pushLine(out, v2, v0, color);
      edgesEmitted += 3;
    }
  }
}

void appendLight(std::vector<EditorOverlayVertex3D> &out, const schema::NativeGameLight3D &light,
                 const QMatrix4x4 &m) {
  const QVector3D origin = m.map(QVector3D(0, 0, 0));
  if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(&light)) {
    const Color4 coreColor = parseLightTint(pt->color, 0.95F);
    const Color4 ringColor = parseLightTint(pt->color, 0.48F);
    const float marker = 0.22F;
    pushLine(out, origin - QVector3D(marker, 0, 0), origin + QVector3D(marker, 0, 0), coreColor);
    pushLine(out, origin - QVector3D(0, marker, 0), origin + QVector3D(0, marker, 0), coreColor);
    pushLine(out, origin - QVector3D(0, 0, marker), origin + QVector3D(0, 0, marker), coreColor);
    const float radius = std::clamp(static_cast<float>(pt->range), 0.35F, 40.0F);
    pushCircle(out, origin, {1, 0, 0}, {0, 1, 0}, radius, kCircleSegments, ringColor);
    pushCircle(out, origin, {1, 0, 0}, {0, 0, 1}, radius, kCircleSegments, ringColor);
    pushCircle(out, origin, {0, 1, 0}, {0, 0, 1}, radius, kCircleSegments, ringColor);
    return;
  }
  if (const auto *dir = std::get_if<schema::NativeGameLight3DDirectional>(&light)) {
    const Color4 color = parseLightTint(dir->color, 0.92F);
    const QVector3D right = safeNormalize(m.mapVector({1, 0, 0}), {1, 0, 0});
    const QVector3D up = safeNormalize(m.mapVector({0, 1, 0}), {0, 1, 0});
    // ForwardPbrPass3D reads light direction toward sun as +Z, so rays travel
    // along -Z.
    const QVector3D rayDir = safeNormalize(m.mapVector({0, 0, -1}), {0, 0, -1});
    const float sunRadius = 0.32F;
    const float rayLen = 1.6F;
    pushCircle(out, origin, right, up, sunRadius, 16, color);
    const std::array<QVector3D, 4> offsets = {right * (sunRadius * 0.7F),
                                              -right * (sunRadius * 0.7F), up * (sunRadius * 0.7F),
                                              -up * (sunRadius * 0.7F)};
    for (const auto &off : offsets) {
      const QVector3D start = origin + off;
      const QVector3D tip = start + rayDir * rayLen;
      pushLine(out, start, tip, color);
    }
    const QVector3D centerTip = origin + rayDir * (rayLen * 1.15F);
    pushLine(out, origin, centerTip, color);
    pushLine(out, centerTip, centerTip - rayDir * 0.25F + right * 0.12F, color);
    pushLine(out, centerTip, centerTip - rayDir * 0.25F - right * 0.12F, color);
  }
}

void appendCameraFrustum(std::vector<EditorOverlayVertex3D> &out,
                         const schema::NativeGameCamera3D &cam, const QMatrix4x4 &m) {
  const float fovDeg = std::clamp(static_cast<float>(cam.projection.fov), 10.0F, 150.0F);
  const float halfTan = std::tan(fovDeg * 0.5F * std::numbers::pi_v<float> / 180.0F);
  constexpr float kAspect = 16.0F / 9.0F;
  constexpr float kNearDist = 0.25F;
  constexpr float kFarDist = 2.0F;

  const QVector3D origin = m.map(QVector3D(0, 0, 0));
  const QVector3D right = safeNormalize(m.mapVector({1, 0, 0}), {1, 0, 0});
  const QVector3D up = safeNormalize(m.mapVector({0, 1, 0}), {0, 1, 0});
  const QVector3D forward = safeNormalize(m.mapVector({0, 0, -1}), {0, 0, -1});

  const auto makeCorners = [&](float dist) -> std::array<QVector3D, 4> {
    const float h = dist * halfTan;
    const float w = h * kAspect;
    const QVector3D c = origin + forward * dist;
    return {c - right * w - up * h, c + right * w - up * h, c + right * w + up * h,
            c - right * w + up * h};
  };

  const auto nearC = makeCorners(kNearDist);
  const auto farC = makeCorners(kFarDist);
  for (std::size_t i = 0; i < 4; ++i) {
    const std::size_t next = (i + 1) % 4;
    pushLine(out, nearC[i], nearC[next], kCameraFrustum);
    pushLine(out, farC[i], farC[next], kCameraFrustum);
    pushLine(out, origin, nearC[i], kCameraFrustum);
    pushLine(out, nearC[i], farC[i], kCameraFrustum);
  }
  // Small up-indicator triangle above far top edge.
  const float farH = kFarDist * halfTan;
  const float farW = farH * kAspect;
  const QVector3D farCenter = origin + forward * kFarDist;
  const QVector3D triLeft = farCenter - right * (farW * 0.25F) + up * farH;
  const QVector3D triRight = farCenter + right * (farW * 0.25F) + up * farH;
  const QVector3D triApex = farCenter + up * (farH + farW * 0.22F);
  pushLine(out, triLeft, triApex, kCameraFrustum);
  pushLine(out, triRight, triApex, kCameraFrustum);
}

QVector3D estimateEntityHalfExtents(const schema::NativeFrameEntity3D &entity) {
  if (entity.visual.has_value()) {
    if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual)) {
      float hx = std::max(0.05F, static_cast<float>(std::abs(prim->size[0])) * 0.5F);
      float hy = std::max(0.05F, static_cast<float>(std::abs(prim->size[1])) * 0.5F);
      float hz = std::max(0.05F, static_cast<float>(std::abs(prim->size[2])) * 0.5F);
      if (prim->shape == schema::NativeGameVisualPrimitiveShape::Capsule) {
        hy *= 1.5F;
      }
      return {hx, hy, hz};
    }
  }
  if (entity.collider.has_value()) {
    if (const auto *col = std::get_if<schema::NativeGameColliderOption0>(&*entity.collider)) {
      switch (col->shape) {
      case schema::NativeGameColliderOption0Shape::Box:
        return toVec3(col->halfExtents);
      case schema::NativeGameColliderOption0Shape::Sphere: {
        const float r = std::max(0.05F, static_cast<float>(col->radius));
        return {r, r, r};
      }
      case schema::NativeGameColliderOption0Shape::Capsule: {
        const float r = std::max(0.05F, static_cast<float>(col->radius));
        const float hh = std::max(0.0F, static_cast<float>(col->halfHeight));
        return {r, hh + r, r};
      }
      }
    }
  }
  return {0.5F, 0.5F, 0.5F};
}

void appendGizmo(std::vector<EditorOverlayVertex3D> &out, const EditorGizmoBasis3D &basis,
                 const EditorOverlayState &overlay) {
  const std::array<QVector3D, 3> axes = {basis.axisX, basis.axisY, basis.axisZ};
  const std::array<Color4, 3> baseColors = {kAxisRed, kAxisGreen, kAxisBlue};
  const auto axisColor = [&](int axisIndex) -> Color4 {
    if (overlay.hoveredAxis == axisIndex + 1) {
      return kAxisHover;
    }
    return baseColors[static_cast<std::size_t>(axisIndex)];
  };

  if (overlay.transformTool == "rotate") {
    const float radius = basis.scale * 0.85F;
    // X ring in YZ plane, Y ring in XZ plane, Z ring in XY plane.
    pushCircle(out, basis.origin, basis.axisY, basis.axisZ, radius, kCircleSegments, axisColor(0));
    pushCircle(out, basis.origin, basis.axisX, basis.axisZ, radius, kCircleSegments, axisColor(1));
    pushCircle(out, basis.origin, basis.axisX, basis.axisY, radius, kCircleSegments, axisColor(2));
    return;
  }

  const bool isScale = (overlay.transformTool == "scale");
  for (int i = 0; i < 3; ++i) {
    const QVector3D &u = axes[static_cast<std::size_t>(i)];
    const QVector3D &v = axes[static_cast<std::size_t>((i + 1) % 3)];
    const QVector3D &w = axes[static_cast<std::size_t>((i + 2) % 3)];
    const Color4 color = axisColor(i);
    if (isScale) {
      const QVector3D shaftEnd = basis.origin + u * (basis.scale * 0.92F);
      pushLine(out, basis.origin, shaftEnd, color);
      const QVector3D cubeCenter = basis.origin + u * basis.scale;
      const float hs = basis.scale * 0.075F;
      const std::array<QVector3D, 8> corners = {
          cubeCenter - u * hs - v * hs - w * hs, cubeCenter + u * hs - v * hs - w * hs,
          cubeCenter + u * hs + v * hs - w * hs, cubeCenter - u * hs + v * hs - w * hs,
          cubeCenter - u * hs - v * hs + w * hs, cubeCenter + u * hs - v * hs + w * hs,
          cubeCenter + u * hs + v * hs + w * hs, cubeCenter - u * hs + v * hs + w * hs,
      };
      constexpr std::array<std::pair<int, int>, 12> edges = {{{0, 1},
                                                              {1, 2},
                                                              {2, 3},
                                                              {3, 0},
                                                              {4, 5},
                                                              {5, 6},
                                                              {6, 7},
                                                              {7, 4},
                                                              {0, 4},
                                                              {1, 5},
                                                              {2, 6},
                                                              {3, 7}}};
      for (const auto &[a, b] : edges) {
        pushLine(out, corners[static_cast<std::size_t>(a)], corners[static_cast<std::size_t>(b)],
                 color);
      }
    } else {
      const QVector3D tip = basis.origin + u * basis.scale;
      const QVector3D headBase = basis.origin + u * (basis.scale * 0.80F);
      const float headRadius = basis.scale * 0.08F;
      pushLine(out, basis.origin, tip, color);
      const std::array<QVector3D, 4> basePts = {
          headBase + v * headRadius, headBase + w * headRadius, headBase - v * headRadius,
          headBase - w * headRadius};
      for (std::size_t k = 0; k < 4; ++k) {
        pushLine(out, tip, basePts[k], color);
        pushLine(out, basePts[k], basePts[(k + 1) % 4], color);
      }
    }
  }
}

EditorGizmoBasis3D gizmoBasisFromMatrix(const QMatrix4x4 &m, const EditorOverlayState &overlay,
                                        const QVector3D &cameraPosition) {
  EditorGizmoBasis3D basis;
  basis.origin = m.map(QVector3D(0.0F, 0.0F, 0.0F));
  const float distance = (basis.origin - cameraPosition).length();
  basis.scale = std::clamp(distance * 0.16F, 0.35F, 50.0F);
  if (overlay.coordinateSpace == "local") {
    basis.axisX = safeNormalize(m.mapVector({1.0F, 0.0F, 0.0F}), QVector3D(1.0F, 0.0F, 0.0F));
    basis.axisY = safeNormalize(m.mapVector({0.0F, 1.0F, 0.0F}), QVector3D(0.0F, 1.0F, 0.0F));
    basis.axisZ = safeNormalize(m.mapVector({0.0F, 0.0F, 1.0F}), QVector3D(0.0F, 0.0F, 1.0F));
  }
  return basis;
}

// Builds world lines (grid, colliders, lights, cameras, selection) into
// `worldLines` and gizmo lines into `gizmoLines`, clearing both first. Each
// list is capped at kMaxOverlayVertices3D by pushLine. `resolved` holds world
// matrices already resolved from `frame` with the same rules as
// resolveWorldMatrices; when null they are resolved here once and shared by
// the entity lines and the gizmo.
void buildOverlayLines(const schema::NativeFrame3D &frame, const EditorOverlayState &overlay,
                       const QVector3D &cameraPosition,
                       const std::map<std::string, QMatrix4x4> *resolved,
                       std::vector<EditorOverlayVertex3D> &worldLines,
                       std::vector<EditorOverlayVertex3D> &gizmoLines) {
  worldLines.clear();
  gizmoLines.clear();
  if (overlay.mask == OverlayNone) {
    return;
  }
  if ((overlay.mask & OverlayGrid) != 0U) {
    appendGrid(worldLines);
  }
  const bool needEntities = (overlay.mask & (OverlayColliders | OverlayLights | OverlayCameras |
                                             OverlaySelection | OverlayGizmo)) != 0U;
  if (!needEntities) {
    return;
  }
  std::map<std::string, QMatrix4x4> local;
  if (resolved == nullptr) {
    resolveWorldMatrices(frame, local);
    resolved = &local;
  }
  const auto &worldMatrices = *resolved;

  for (const auto &entity : frame.entities) {
    const auto found = worldMatrices.find(entity.id);
    if (found == worldMatrices.end()) {
      continue;
    }
    const QMatrix4x4 &m = found->second;

    if ((overlay.mask & OverlayColliders) != 0U && entity.collider.has_value()) {
      appendCollider(worldLines, *entity.collider, m);
    }
    if ((overlay.mask & OverlayLights) != 0U && entity.light3d.has_value()) {
      appendLight(worldLines, *entity.light3d, m);
    }
    if ((overlay.mask & OverlayCameras) != 0U && entity.camera3d.has_value()) {
      appendCameraFrustum(worldLines, *entity.camera3d, m);
    }
    if ((overlay.mask & OverlaySelection) != 0U && !overlay.selectedEntityId.empty() &&
        entity.id == overlay.selectedEntityId) {
      const QVector3D he = estimateEntityHalfExtents(entity);
      pushTransformedBox(worldLines, m, QVector3D(he.x() + 0.03F, he.y() + 0.03F, he.z() + 0.03F),
                         kSelectionBox);
    }
  }

  if ((overlay.mask & OverlayGizmo) != 0U && !overlay.selectedEntityId.empty()) {
    const auto selected = worldMatrices.find(overlay.selectedEntityId);
    if (selected != worldMatrices.end()) {
      appendGizmo(gizmoLines, gizmoBasisFromMatrix(selected->second, overlay, cameraPosition),
                  overlay);
    }
  }
}

} // namespace

struct EditorOverlayPass3D::State {
  QRhi *rhi = nullptr;
  int samples = 0;
  bool targetHasDepth = false;
  QVector<quint32> renderPassFormat;
  std::unique_ptr<QRhiBuffer> uniformBuffer;
  std::unique_ptr<QRhiBuffer> vertexBuffer;
  std::size_t vertexCapacity = 0;
  std::unique_ptr<QRhiShaderResourceBindings> bindings;
  // Owned compatible render pass descriptor declared before pipelines so
  // retained pipelines never reference an ephemeral caller output descriptor.
  std::unique_ptr<QRhiRenderPassDescriptor> passDescriptor;
  std::unique_ptr<QRhiGraphicsPipeline> depthPipeline;
  std::unique_ptr<QRhiGraphicsPipeline> overlayPipeline;

  // Reusable bounded staging: world lines are built directly into
  // uploadScratch and the gizmo lines are appended after them.
  std::vector<EditorOverlayVertex3D> uploadScratch;
  std::vector<EditorOverlayVertex3D> gizmoScratch;
  // The world lines last staged into vertexBuffer at offset 0, for the
  // resolved-transform path that skips re-uploading unchanged world lines.
  std::vector<EditorOverlayVertex3D> uploadedWorld;
  bool uploadedWorldValid = false;
  quint32 worldVertexCount = 0;
  quint32 gizmoVertexOffset = 0;
  quint32 gizmoVertexCount = 0;

  void releaseAll() {
    depthPipeline.reset();
    overlayPipeline.reset();
    passDescriptor.reset();
    bindings.reset();
    vertexBuffer.reset();
    uniformBuffer.reset();
    vertexCapacity = 0;
    samples = 0;
    targetHasDepth = false;
    renderPassFormat.clear();
    worldVertexCount = 0;
    gizmoVertexOffset = 0;
    gizmoVertexCount = 0;
    uploadedWorldValid = false;
    rhi = nullptr;
  }

  void ensurePipelines(QRhi *device, QRhiRenderTarget *output, bool hasDepthAttachment) {
    if (rhi != device) {
      releaseAll();
      rhi = device;
    }
    if (!uniformBuffer) {
      uniformBuffer.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer,
                                         sizeof(OverlayCameraUniform)));
      if (!uniformBuffer->create()) {
        throw Error("render", "Editor overlay uniform buffer creation failed");
      }
    }
    if (!bindings) {
      bindings.reset(rhi->newShaderResourceBindings());
      bindings->setBindings({QRhiShaderResourceBinding::uniformBuffer(
          0, QRhiShaderResourceBinding::VertexStage, uniformBuffer.get())});
      if (!bindings->create()) {
        throw Error("render", "Editor overlay shader bindings creation failed");
      }
    }
    auto *rpDesc = output->renderPassDescriptor();
    const auto rpFormat = rpDesc ? rpDesc->serializedFormat() : QVector<quint32>{};
    const int sampleCount = output->sampleCount();
    const bool rpChanged = (samples != sampleCount) || (renderPassFormat != rpFormat) ||
                           (targetHasDepth != hasDepthAttachment) || !passDescriptor;
    if (rpChanged) {
      depthPipeline.reset();
      overlayPipeline.reset();
      passDescriptor.reset(rpDesc ? rpDesc->newCompatibleRenderPassDescriptor() : nullptr);
      samples = sampleCount;
      renderPassFormat = rpFormat;
      targetHasDepth = hasDepthAttachment;
    }

    const auto createLinePipeline = [&](bool depthTest) {
      initializeOverlay3DShaders();
      std::unique_ptr<QRhiGraphicsPipeline> p(rhi->newGraphicsPipeline());
      p->setTopology(QRhiGraphicsPipeline::Lines);
      p->setDepthTest(depthTest);
      p->setDepthWrite(false);
      p->setCullMode(QRhiGraphicsPipeline::None);
      p->setSampleCount(sampleCount);
      p->setShaderStages(
          {{QRhiShaderStage::Vertex, loadSceneShader(":/game/shaders/editor_overlay.vert.qsb")},
           {QRhiShaderStage::Fragment,
            loadSceneShader(":/game/shaders/editor_overlay.frag.qsb")}});
      QRhiVertexInputLayout layout;
      layout.setBindings({{sizeof(EditorOverlayVertex3D)}});
      layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float3, 0},
                            {0, 1, QRhiVertexInputAttribute::Float4, 3 * sizeof(float)}});
      p->setVertexInputLayout(layout);
      p->setShaderResourceBindings(bindings.get());
      p->setRenderPassDescriptor(passDescriptor.get());
      QRhiGraphicsPipeline::TargetBlend blend;
      blend.enable = true;
      blend.srcColor = QRhiGraphicsPipeline::SrcAlpha;
      blend.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      blend.srcAlpha = QRhiGraphicsPipeline::One;
      blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      p->setTargetBlends({blend});
      if (!p->create()) {
        throw Error("render", "Editor overlay pipeline creation failed");
      }
      return p;
    };

    if (!overlayPipeline) {
      overlayPipeline = createLinePipeline(false);
    }
    if (hasDepthAttachment && !depthPipeline) {
      depthPipeline = createLinePipeline(true);
    }
  }

  // Returns true when a new buffer was created, whose contents are undefined.
  bool ensureVertexBuffer(std::size_t requiredVertices) {
    if (vertexBuffer && vertexCapacity >= requiredVertices) {
      return false;
    }
    std::size_t newCap = std::max(kInitialVertexCapacity, vertexCapacity);
    while (newCap < requiredVertices && newCap < kMaxOverlayVertices3D) {
      newCap = std::min(kMaxOverlayVertices3D, newCap * 2);
    }
    newCap = std::min(kMaxOverlayVertices3D, std::max(newCap, requiredVertices));
    uploadedWorldValid = false;
    vertexBuffer.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                       static_cast<quint32>(newCap * sizeof(EditorOverlayVertex3D))));
    if (!vertexBuffer->create()) {
      throw Error("render", "Editor overlay vertex buffer creation failed");
    }
    vertexCapacity = newCap;
    return true;
  }

  bool prepare(QRhi *device, QRhiRenderTarget *output, QRhiResourceUpdateBatch *update,
               const QMatrix4x4 &viewProjection, const QVector3D &cameraPosition,
               const schema::NativeFrame3D &frame, const EditorOverlayState &overlay,
               bool hasDepthAttachment, const std::map<std::string, QMatrix4x4> *resolved) {
    worldVertexCount = 0;
    gizmoVertexOffset = 0;
    gizmoVertexCount = 0;
    if (overlay.mask == OverlayNone || !device || !output || !update) {
      return false;
    }

    buildOverlayLines(frame, overlay, cameraPosition, resolved, uploadScratch, gizmoScratch);
    const std::size_t worldCount = std::min(uploadScratch.size(), kMaxOverlayVertices3D);
    const std::size_t gizmoCount = std::min(gizmoScratch.size(), kMaxOverlayVertices3D - worldCount);
    const std::size_t totalVertices = worldCount + gizmoCount;
    if (totalVertices == 0) {
      return false;
    }

    ensurePipelines(device, output, hasDepthAttachment);
    const bool freshBuffer = ensureVertexBuffer(totalVertices);

    uploadScratch.resize(worldCount);
    uploadScratch.insert(uploadScratch.end(), gizmoScratch.begin(),
                         gizmoScratch.begin() + static_cast<std::ptrdiff_t>(gizmoCount));

    worldVertexCount = static_cast<quint32>(worldCount);
    gizmoVertexOffset = static_cast<quint32>(worldCount);
    gizmoVertexCount = static_cast<quint32>(gizmoCount);

    OverlayCameraUniform cam{};
    std::copy_n(viewProjection.constData(), 16, cam.viewProjection.begin());
    update->updateDynamicBuffer(uniformBuffer.get(), 0, sizeof(cam), &cam);

    constexpr std::size_t kStride = sizeof(EditorOverlayVertex3D);
    if (resolved == nullptr) {
      // Standalone path: always stages the whole range.
      uploadedWorldValid = false;
      update->updateDynamicBuffer(vertexBuffer.get(), 0,
                                  static_cast<quint32>(uploadScratch.size() * kStride),
                                  uploadScratch.data());
      return true;
    }
    const bool worldUnchanged =
        !freshBuffer && uploadedWorldValid && uploadedWorld.size() == worldCount &&
        (worldCount == 0 ||
         std::memcmp(uploadedWorld.data(), uploadScratch.data(), worldCount * kStride) == 0);
    if (!worldUnchanged && worldCount > 0) {
      update->updateDynamicBuffer(vertexBuffer.get(), 0, static_cast<quint32>(worldCount * kStride),
                                  uploadScratch.data());
    }
    if (!worldUnchanged) {
      uploadedWorld.assign(uploadScratch.begin(),
                           uploadScratch.begin() + static_cast<std::ptrdiff_t>(worldCount));
      uploadedWorldValid = true;
    }
    if (gizmoCount > 0) {
      update->updateDynamicBuffer(vertexBuffer.get(), static_cast<quint32>(worldCount * kStride),
                                  static_cast<quint32>(gizmoCount * kStride),
                                  uploadScratch.data() + worldCount);
    }
    return true;
  }
};

EditorOverlayPass3D::EditorOverlayPass3D() : state_(std::make_unique<State>()) {}
EditorOverlayPass3D::~EditorOverlayPass3D() = default;

void EditorOverlayPass3D::releaseResources() {
  if (state_) {
    state_->releaseAll();
  }
}

void EditorOverlayPass3D::invalidateUploadCache() {
  if (state_) {
    state_->uploadedWorldValid = false;
  }
}

std::optional<EditorGizmoBasis3D>
EditorOverlayPass3D::computeGizmoBasis(const schema::NativeFrame3D &frame,
                                       const EditorOverlayState &overlay,
                                       const QVector3D &cameraPosition) {
  if (overlay.selectedEntityId.empty()) {
    return std::nullopt;
  }
  std::map<std::string, QMatrix4x4> worldMatrices;
  resolveWorldMatrices(frame, worldMatrices);
  const auto it = worldMatrices.find(overlay.selectedEntityId);
  if (it == worldMatrices.end()) {
    return std::nullopt;
  }
  return gizmoBasisFromMatrix(it->second, overlay, cameraPosition);
}

EditorOverlayGeometry3D EditorOverlayPass3D::buildGeometry(
    const schema::NativeGame3dDocument &document, const schema::NativeFrame3D &frame,
    const EditorOverlayState &overlay, const QVector3D &cameraPosition) {
  (void)document;
  EditorOverlayGeometry3D geom;
  buildOverlayLines(frame, overlay, cameraPosition, nullptr, geom.worldLines, geom.gizmoLines);
  return geom;
}

bool EditorOverlayPass3D::prepare(QRhi *rhi, QRhiRenderTarget *output,
                                  QRhiResourceUpdateBatch *update, const QMatrix4x4 &viewProjection,
                                  const QVector3D &cameraPosition,
                                  const schema::NativeGame3dDocument &document,
                                  const schema::NativeFrame3D &frame,
                                  const EditorOverlayState &overlay, bool targetHasDepth) {
  (void)document;
  return state_->prepare(rhi, output, update, viewProjection, cameraPosition, frame, overlay,
                         targetHasDepth, nullptr);
}

bool EditorOverlayPass3D::prepare(QRhi *rhi, QRhiRenderTarget *output,
                                  QRhiResourceUpdateBatch *update, const QMatrix4x4 &viewProjection,
                                  const QVector3D &cameraPosition,
                                  const schema::NativeFrame3D &frame,
                                  const EditorOverlayState &overlay, bool targetHasDepth,
                                  const std::map<std::string, QMatrix4x4> &worldTransforms) {
  return state_->prepare(rhi, output, update, viewProjection, cameraPosition, frame, overlay,
                         targetHasDepth, &worldTransforms);
}

void EditorOverlayPass3D::recordDraw(QRhiCommandBuffer *cb, QSize viewportSize) const {
  const auto &s = *state_;
  if (!cb || !s.vertexBuffer || !s.bindings || !s.overlayPipeline) {
    return;
  }
  const QRhiViewport viewport(0.0F, 0.0F, static_cast<float>(viewportSize.width()),
                              static_cast<float>(viewportSize.height()));
  const QRhiCommandBuffer::VertexInput vbufInput(s.vertexBuffer.get(), 0);

  if (s.worldVertexCount > 0) {
    QRhiGraphicsPipeline *worldPipe =
        (s.targetHasDepth && s.depthPipeline) ? s.depthPipeline.get() : s.overlayPipeline.get();
    cb->setGraphicsPipeline(worldPipe);
    cb->setViewport(viewport);
    cb->setShaderResources(s.bindings.get());
    cb->setVertexInput(0, 1, &vbufInput);
    cb->draw(s.worldVertexCount, 1, 0);
  }
  if (s.gizmoVertexCount > 0) {
    cb->setGraphicsPipeline(s.overlayPipeline.get());
    cb->setViewport(viewport);
    cb->setShaderResources(s.bindings.get());
    cb->setVertexInput(0, 1, &vbufInput);
    cb->draw(s.gizmoVertexCount, 1, s.gizmoVertexOffset);
  }
}

} // namespace nodetool::game
