#include "Decals3D.h"
#include <QQuaternion>
#include <QVector3D>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <set>
#include <span>
#include <unordered_map>
#include <utility>
#include <variant>

namespace nodetool::game {
namespace {
struct Bounds {
  QVector3D low{std::numeric_limits<float>::max(),
                std::numeric_limits<float>::max(),
                std::numeric_limits<float>::max()};
  QVector3D high{-std::numeric_limits<float>::max(),
                 -std::numeric_limits<float>::max(),
                 -std::numeric_limits<float>::max()};
  void add(QVector3D point) {
    for (int axis = 0; axis < 3; ++axis) {
      low[axis] = std::min(low[axis], point[axis]);
      high[axis] = std::max(high[axis], point[axis]);
    }
  }
  bool intersects(const Bounds &other) const {
    for (int axis = 0; axis < 3; ++axis) {
      if (high[axis] < other.low[axis] || low[axis] > other.high[axis]) {
        return false;
      }
    }
    return true;
  }
};
struct Projector {
  QMatrix4x4 world, inverse;
  QVector3D size;
  Bounds bounds;
};
struct ClipVertex {
  QVector3D point, normal;
};
void require(bool condition, const std::string &message) {
  if (!condition) {
    throw Error("render", "Decal projection: " + message);
  }
}
void budget(std::size_t count, std::size_t limit, const char *name) {
  if (count > limit) {
    throw Error("resource_limit",
                std::string("Scene decal ") + name + " work limit exceeded");
  }
}
QMatrix4x4 matrix(const Matrix4 &value) {
  return QMatrix4x4(value.data()).transposed();
}
struct MatrixKey {
  std::array<float, 16> values{};
  bool operator==(const MatrixKey &) const = default;
};
struct ReceiverSourceKey {
  std::string modelId;
  std::uintptr_t identity = 0;
  MatrixKey world;
  bool operator==(const ReceiverSourceKey &) const = default;
};
struct ProjectionKey {
  double sizeX = 0;
  double sizeY = 0;
  double sizeZ = 0;
  MatrixKey projector;
  std::string receiverId;
  std::vector<ReceiverSourceKey> sources;
  bool operator==(const ProjectionKey &) const = default;
};
MatrixKey matrixKey(const QMatrix4x4 &value) {
  MatrixKey result;
  const auto data = std::span(value.constData(), 16);
  for (std::size_t i = 0; i < 16; ++i) {
    require(std::isfinite(data[i]), "transform must be finite");
    result.values[i] = data[i];
  }
  return result;
}
Bounds transformedBounds(const Bounds &local, const QMatrix4x4 &transform) {
  Bounds result;
  for (int corner = 0; corner < 8; ++corner) {
    result.add(transform.map({corner & 1 ? local.high.x() : local.low.x(),
                              corner & 2 ? local.high.y() : local.low.y(),
                              corner & 4 ? local.high.z() : local.low.z()}));
  }
  return result;
}
Projector projector(const QMatrix4x4 &transform,
                    const schema::NativeGameDecal3D &settings) {
  require(std::abs(transform.determinant()) > 1e-12F,
          "projector transform is singular");
  QVector3D scale;
  for (int axis = 0; axis < 3; ++axis) {
    scale[axis] = transform.column(axis).toVector3D().length();
  }
  if (transform.determinant() < 0) {
    scale[0] = -scale[0];
  }
  QMatrix3x3 rotation;
  for (int row = 0; row < 3; ++row) {
    for (int column = 0; column < 3; ++column) {
      rotation(row, column) = transform(row, column) / scale[column];
    }
  }
  Projector result;
  result.world.translate(transform.column(3).toVector3D());
  result.world.rotate(QQuaternion::fromRotationMatrix(rotation).normalized());
  result.inverse = result.world.inverted();
  const std::array<double, 3> worldSize{
      settings.size.x * static_cast<double>(std::abs(scale.x())),
      settings.size.y * static_cast<double>(std::abs(scale.y())),
      settings.size.z * static_cast<double>(std::abs(scale.z()))};
  for (int axis = 0; axis < 3; ++axis) {
    require(std::isfinite(worldSize[axis]) && worldSize[axis] > 0 &&
                worldSize[axis] <= 1000000,
            "world extents must be positive and at most 1000000 units");
    result.size[axis] = static_cast<float>(worldSize[axis]);
  }
  Bounds local;
  local.add(-result.size * .5F);
  local.add(result.size * .5F);
  result.bounds = transformedBounds(local, result.world);
  return result;
}
QVector3D normal(const QMatrix3x3 &matrix, QVector3D source) {
  return QVector3D(matrix(0, 0) * source.x() + matrix(0, 1) * source.y() +
                       matrix(0, 2) * source.z(),
                   matrix(1, 0) * source.x() + matrix(1, 1) * source.y() +
                       matrix(1, 2) * source.z(),
                   matrix(2, 0) * source.x() + matrix(2, 1) * source.y() +
                       matrix(2, 2) * source.z())
      .normalized();
}
// Fixed-capacity polygon for clipping. Pushing past the 16-vertex limit
// throws the same render error without writing past the array.
struct ClipPolygon {
  std::array<ClipVertex, 16> vertices;
  std::size_t size = 0;
  void push(const ClipVertex &vertex) {
    require(size < vertices.size(), "clipped polygon exceeds vertex limit");
    vertices[size++] = vertex;
  }
};
void clip(const ClipPolygon &input, ClipPolygon &output, int axis, float sign,
          float extent) {
  output.size = 0;
  if (input.size == 0) {
    return;
  }
  auto previous = input.vertices[input.size - 1];
  auto previousDistance = sign * previous.point[axis] - extent;
  for (std::size_t i = 0; i < input.size; ++i) {
    const auto &current = input.vertices[i];
    const auto distance = sign * current.point[axis] - extent;
    if ((distance <= 0) != (previousDistance <= 0)) {
      const float t = previousDistance / (previousDistance - distance);
      output.push({previous.point + (current.point - previous.point) * t,
                   previous.normal + (current.normal - previous.normal) * t});
    }
    if (distance <= 0) {
      output.push(current);
    }
    previous = current;
    previousDistance = distance;
  }
}
void projectPrimitive(const ModelPrimitive &primitive, const QMatrix4x4 &world,
                      const Projector &projection, DecalWork3D &work,
                      std::vector<DecalVertex3D> &vertices) {
  Bounds localBounds;
  for (const auto &vertex : primitive.vertices) {
    localBounds.add(
        {vertex.position[0], vertex.position[1], vertex.position[2]});
  }
  if (primitive.vertices.empty() ||
      !transformedBounds(localBounds, world).intersects(projection.bounds)) {
    return;
  }
  const auto determinant = world.determinant();
  require(std::abs(determinant) > 1e-12F, "receiver transform is singular");
  const bool mirrored = determinant < 0;
  const auto normalMatrix = world.normalMatrix();
  ClipPolygon polygon;
  ClipPolygon scratch;
  const auto count = primitive.indices.empty() ? primitive.vertices.size()
                                               : primitive.indices.size();
  for (std::size_t offset = 0; offset + 2 < count; offset += 3) {
    budget(++work.sourceTriangles, DecalLimits3D.sourceTriangles,
           "source triangle");
    std::array<const ModelVertex *, 3> source{};
    std::array<QVector3D, 3> points;
    Bounds bounds;
    for (std::size_t corner = 0; corner < 3; ++corner) {
      const auto index = primitive.indices.empty()
                             ? offset + corner
                             : primitive.indices.at(offset + corner);
      source[corner] = &primitive.vertices.at(index);
      const auto &position = source[corner]->position;
      points[corner] = world.map({position[0], position[1], position[2]});
      bounds.add(points[corner]);
    }
    if (!bounds.intersects(projection.bounds)) {
      continue;
    }
    budget(++work.candidateTriangles, DecalLimits3D.candidateTriangles,
           "candidate triangle");
    polygon.size = 0;
    const auto sourcePoint = [&](std::size_t index) {
      const auto &point = source[index]->position;
      return QVector3D(point[0], point[1], point[2]);
    };
    const auto faceNormal = normal(
        normalMatrix, QVector3D::normal(sourcePoint(1) - sourcePoint(0),
                                        sourcePoint(2) - sourcePoint(0)));
    for (std::size_t corner = 0; corner < 3; ++corner) {
      const auto &n = source[corner]->normal;
      QVector3D transformed = normal(normalMatrix, {n[0], n[1], n[2]});
      if (transformed.isNull()) {
        transformed = faceNormal;
      }
      polygon.push({projection.inverse.map(points[corner]), transformed});
    }
    for (int axis = 0; axis < 3 && polygon.size != 0; ++axis) {
      clip(polygon, scratch, axis, 1, projection.size[axis] * .5F);
      clip(scratch, polygon, axis, -1, projection.size[axis] * .5F);
    }
    if (polygon.size < 3) {
      continue;
    }
    const auto append = [&](const ClipVertex &vertex) {
      budget(++work.outputVertices, DecalLimits3D.outputVertices,
             "output vertex");
      const auto point = projection.world.map(vertex.point);
      vertices.push_back({point.x(), point.y(), point.z(), vertex.normal.x(),
                          vertex.normal.y(), vertex.normal.z(),
                          .5F + vertex.point.x() / projection.size.x(),
                          .5F + vertex.point.y() / projection.size.y()});
    };
    for (std::size_t corner = 1; corner + 1 < polygon.size; ++corner) {
      append(polygon.vertices[0]);
      append(polygon.vertices[mirrored ? corner + 1 : corner]);
      append(polygon.vertices[mirrored ? corner : corner + 1]);
    }
  }
}
struct Receiver {
  std::shared_ptr<const PreparedModel> model;
  QMatrix4x4 world;
};
void checkReceiverTriangles(const std::vector<Receiver> &receivers) {
  std::size_t triangles = 0, nodes = 0;
  for (const auto &receiver : receivers) {
    const auto &model = *receiver.model;
    std::vector<int> pending(model.roots.begin(), model.roots.end());
    std::set<int> visited;
    while (!pending.empty()) {
      const auto index = pending.back();
      pending.pop_back();
      budget(++nodes, DecalLimits3D.nodes, "receiver node");
      require(index >= 0 && std::size_t(index) < model.nodes.size() &&
                  visited.insert(index).second,
              "receiver node hierarchy is invalid");
      const auto &node = model.nodes.at(index);
      pending.insert(pending.end(), node.children.begin(), node.children.end());
      if (node.mesh < 0) {
        continue;
      }
      for (const auto &primitive : model.meshes.at(node.mesh)) {
        if (primitive.material >= 0) {
          const auto &material = model.materials.at(primitive.material);
          if (material.alphaMode != "OPAQUE" || material.color[3] < 1) {
            continue;
          }
        }
        const auto count =
            (primitive.indices.empty() ? primitive.vertices.size()
                                       : primitive.indices.size()) /
            3;
        if (count > NativeDecalReceiverTriangleLimit3D - triangles) {
          throw Error(
              "resource_limit",
              "Native decal aggregate receiver triangle cap exceeded (200000)");
        }
        triangles += count;
      }
    }
  }
}
void validateReceiverModelCapabilities(const PreparedModel &model) {
  require(!model.hasGpuInstancing, "receivers must not use instancing");
  require(!model.hasMorphTargets, "receivers must not have morph targets");
  require(!model.hasNonOpaqueMaterial,
          "receivers must use opaque materials without alpha masking");
}
void projectReceiver(const Receiver &receiver, const Projector &projection,
                     DecalWork3D &work, std::vector<DecalVertex3D> &vertices) {
  const auto &model = *receiver.model;
  require(model.animations.empty(),
          "receivers must be static rigid models without animation");
  validateReceiverModelCapabilities(model);
  struct Pending {
    int node = -1;
    QMatrix4x4 parent;
  };
  std::vector<Pending> pending;
  for (auto root = model.roots.rbegin(); root != model.roots.rend(); ++root) {
    pending.push_back({*root, receiver.world});
  }
  std::set<int> visited;
  while (!pending.empty()) {
    const auto current = pending.back();
    pending.pop_back();
    budget(++work.nodes, DecalLimits3D.nodes, "receiver node");
    require(current.node >= 0 &&
                std::size_t(current.node) < model.nodes.size() &&
                visited.insert(current.node).second,
            "receiver node hierarchy is invalid");
    const auto &node = model.nodes.at(current.node);
    require(node.skin < 0, "receivers must not use skinning");
    const auto world = current.parent * matrix(node.local);
    for (auto child = node.children.rbegin(); child != node.children.rend();
         ++child) {
      pending.push_back({*child, world});
    }
    if (node.mesh < 0) {
      continue;
    }
    for (const auto &primitive : model.meshes.at(node.mesh)) {
      if (primitive.material >= 0) {
        const auto &material = model.materials.at(primitive.material);
        require(material.alphaMode == "OPAQUE",
                "receivers must use opaque materials without alpha masking");
        require(material.color[3] >= 1,
                "receiver materials must be fully opaque");
      }
      projectPrimitive(primitive, world, projection, work, vertices);
    }
  }
}
std::size_t authoredOrderOf(const schema::NativeFrame3D &frame,
                            const std::string &id, std::size_t fallback) {
  const auto found = frame.authoredOrder.find(id);
  if (found == frame.authoredOrder.end() || found->second < 0) {
    return fallback;
  }
  return static_cast<std::size_t>(found->second);
}
} // namespace
struct Decals3D::State {
  struct Eligibility {
    // Shared model ownership keeps receiver pointers alive for cache identity.
    std::vector<std::shared_ptr<const PreparedModel>> models;
    std::string code, error;
  };
  struct Entry {
    ProjectionKey key;
    // Shared between the projection cache and returned DecalBatch3D snapshots.
    std::shared_ptr<const std::vector<DecalVertex3D>> vertices;
    // Shared model ownership keeps receiver pointers alive for cache identity.
    std::vector<std::shared_ptr<const PreparedModel>> models;
    bool failed = false;
  };
  std::map<std::string, Entry> entries;
  std::map<std::string, Eligibility> eligibility;
  std::vector<DecalBatch3D> batches;
  std::size_t revision = 0, builds = 0, aggregateChecks = 0;
  DecalWork3D work;
  std::vector<std::string> diagnostics;
  std::set<std::string> reported;
};
Decals3D::Decals3D() : state_(std::make_unique<State>()) {}
Decals3D::~Decals3D() = default;
std::size_t Decals3D::revision() const { return state_->revision; }
std::size_t Decals3D::projectionBuilds() const { return state_->builds; }
std::size_t Decals3D::aggregateChecks() const {
  return state_->aggregateChecks;
}
DecalWork3D Decals3D::lastWork() const { return state_->work; }
const std::vector<std::string> &Decals3D::diagnostics() const {
  return state_->diagnostics;
}
void Decals3D::clear() {
  state_->entries.clear();
  state_->eligibility.clear();
  state_->batches.clear();
  state_->work = {};
  state_->diagnostics.clear();
  state_->reported.clear();
  ++state_->revision;
}
const std::vector<DecalBatch3D> &Decals3D::prepareTyped(
    const schema::NativeFrame3D &frame,
    const std::shared_ptr<const DecalModels3D> &models,
    const DecalTransforms3D &worldTransforms,
    const schema::NativeGame3dDocument *document) {
  auto &state = *state_;
  state.work = {};
  const auto report = [&](const std::string &message) {
    if (state.reported.size() < 64 && state.reported.insert(message).second) {
      state.diagnostics.push_back(message);
    }
  };
  struct ProjectorRef {
    const schema::NativeFrameEntity3D *entity = nullptr;
    const schema::NativeGameDecal3D *decal = nullptr;
    std::size_t authoredOrder = 0;
  };
  std::vector<ProjectorRef> projectors;
  for (std::size_t i = 0; i < frame.entities.size(); ++i) {
    const auto &entity = frame.entities[i];
    if (entity.decal3d.has_value()) {
      projectors.push_back(
          {&entity, &*entity.decal3d, authoredOrderOf(frame, entity.id, i)});
    }
  }
  if (projectors.empty()) {
    // Same outcome as the full pass with no projectors: every cache entry and
    // receiver check is dropped, and the revision moves only if batches did.
    state.entries.clear();
    state.eligibility.clear();
    if (!state.batches.empty()) {
      state.batches.clear();
      ++state.revision;
    }
    return state.batches;
  }
  std::stable_sort(projectors.begin(), projectors.end(),
                   [](const ProjectorRef &a, const ProjectorRef &b) {
                     return a.authoredOrder < b.authoredOrder;
                   });
  if (projectors.size() > 32) {
    report("Scene decal count limit exceeded");
    projectors.resize(32);
  }
  std::unordered_map<std::string, const schema::NativeFrameEntity3D *> entities;
  std::unordered_map<std::string, std::vector<std::string>> children;
  entities.reserve(frame.entities.size());
  for (const auto &entity : frame.entities) {
    entities.emplace(entity.id, &entity);
    if (entity.parentId.has_value()) {
      children[*entity.parentId].push_back(entity.id);
    }
  }
  if (document != nullptr) {
    const std::string &sceneId =
        frame.sceneId.empty() ? document->initialSceneId : frame.sceneId;
    for (const auto &scene : document->scenes) {
      if (scene.id != sceneId) {
        continue;
      }
      for (const auto &entity : scene.entities) {
        if (!entity.parentId.has_value()) {
          continue;
        }
        const auto found = entities.find(entity.id);
        if (found == entities.end() || found->second->parentId.has_value()) {
          continue;
        }
        children[*entity.parentId].push_back(entity.id);
      }
      break;
    }
  }
  auto nextEntries = state.entries;
  std::set<std::string> present;
  std::set<std::string> presentReceivers;
  std::vector<DecalBatch3D> next;
  // Receiver hierarchy walks depend only on the receiver and this frame, so
  // projectors sharing a receiver reuse one description. A failed walk keeps
  // the partial owners and sources it reached and its error, so each projector
  // observes exactly what its own walk would have produced.
  struct ReceiverDescription {
    std::vector<Receiver> receivers;
    std::vector<std::shared_ptr<const PreparedModel>> owners;
    std::vector<ReceiverSourceKey> sources;
    std::string code, error;
  };
  std::unordered_map<std::string, ReceiverDescription> descriptions;
  const auto describeReceiver =
      [&](const std::string &receiverId) -> const ReceiverDescription & {
    const auto [found, inserted] = descriptions.try_emplace(receiverId);
    auto &description = found->second;
    if (!inserted) {
      return description;
    }
    try {
      std::vector<std::string> pending{receiverId};
      std::set<std::string> visited;
      while (!pending.empty()) {
        const auto current = pending.back();
        pending.pop_back();
        require(visited.insert(current).second, "receiver entity parent cycle");
        require(visited.size() <= DecalLimits3D.nodes,
                "receiver entity hierarchy exceeds node limit");
        const auto &definition = *entities.at(current);
        const auto foundChildren = children.find(current);
        if (foundChildren != children.end()) {
          for (auto child = foundChildren->second.rbegin();
               child != foundChildren->second.rend(); ++child) {
            pending.push_back(*child);
          }
        }
        if (!definition.visual.has_value()) {
          continue;
        }
        const auto *visualModel =
            std::get_if<schema::NativeFrameEntity3DVisualModel>(
                &*definition.visual);
        require(visualModel != nullptr &&
                    (visualModel->kind.empty() || visualModel->kind == "model"),
                "receivers must use prepared rigid models");
        require(!visualModel->cameraRelative.value_or(false),
                "receivers cannot be camera relative");
        require(bool(models), "prepared model cache is unavailable");
        const auto &modelId = visualModel->assetId;
        const auto model = models->find(modelId);
        require(model != models->end() && bool(model->second),
                "receiver model is not prepared: " + modelId);
        const auto receiverTransform = worldTransforms.find(current);
        require(receiverTransform != worldTransforms.end(),
                "receiver world transform is missing: " + current);
        description.receivers.push_back(
            {model->second, receiverTransform->second});
        description.owners.push_back(model->second);
        description.sources.push_back(
            {modelId, reinterpret_cast<std::uintptr_t>(model->second.get()),
             matrixKey(receiverTransform->second)});
      }
      require(!description.receivers.empty(),
              "receiver has no rigid model meshes");
    } catch (const Error &error) {
      description.code = error.code;
      description.error = error.what();
    }
    return description;
  };
  for (const auto &projectorRef : projectors) {
    const auto &entity = *projectorRef.entity;
    const auto &settings = *projectorRef.decal;
    const auto &id = entity.id;
    present.insert(id);
    ProjectionKey key;
    bool keyBuilt = false;
    std::vector<std::shared_ptr<const PreparedModel>> owners;
    const auto before = state.work;
    try {
      const auto &receiverId = settings.receiverId;
      presentReceivers.insert(receiverId);
      require(entities.contains(receiverId),
              "receiver entity is missing: " + receiverId);
      const auto projectorTransform = worldTransforms.find(id);
      require(projectorTransform != worldTransforms.end(),
              "projector world transform is missing: " + id);
      key = {settings.size.x,
             settings.size.y,
             settings.size.z,
             matrixKey(projectorTransform->second),
             receiverId,
             {}};
      keyBuilt = true;
      const auto &description = describeReceiver(receiverId);
      owners = description.owners;
      key.sources = description.sources;
      if (!description.error.empty()) {
        throw Error(description.code, description.error);
      }
      const auto &receivers = description.receivers;
      auto previous = nextEntries.find(id);
      if (previous != nextEntries.end() && previous->second.key == key &&
          previous->second.failed) {
        continue;
      }
      if (previous == nextEntries.end() || previous->second.key != key) {
        auto eligibility = state.eligibility.find(receiverId);
        if (eligibility == state.eligibility.end() ||
            eligibility->second.models != owners) {
          State::Eligibility checked{owners, {}, {}};
          ++state.aggregateChecks;
          try {
            checkReceiverTriangles(receivers);
          } catch (const Error &error) {
            checked.code = error.code;
            checked.error = error.what();
          }
          eligibility =
              state.eligibility.insert_or_assign(receiverId, std::move(checked))
                  .first;
        }
        if (!eligibility->second.error.empty()) {
          throw Error(eligibility->second.code, eligibility->second.error);
        }
        auto vertices = std::make_shared<std::vector<DecalVertex3D>>();
        ++state.builds;
        const auto projection = projector(projectorTransform->second, settings);
        for (const auto &receiver : receivers) {
          projectReceiver(receiver, projection, state.work, *vertices);
        }
        ProjectionKey entryKey = std::move(key);
        keyBuilt = false;
        previous = nextEntries
                       .insert_or_assign(id, State::Entry{std::move(entryKey),
                                                          std::move(vertices),
                                                          std::move(owners)})
                       .first;
      } else {
        state.work.outputVertices += previous->second.vertices->size();
        budget(state.work.outputVertices, DecalLimits3D.outputVertices,
               "output vertex");
      }
      const auto renderOrder = static_cast<int>(std::clamp<std::int64_t>(
          settings.renderOrder, std::numeric_limits<int>::min(),
          std::numeric_limits<int>::max()));
      next.push_back({id, settings.assetId, static_cast<float>(settings.opacity),
                      renderOrder, projectorRef.authoredOrder,
                      previous->second.vertices});
    } catch (const Error &error) {
      if (error.code != "render" && error.code != "resource_limit") {
        throw;
      }
      nextEntries.erase(id);
      // A failure that exhausts an otherwise unused budget is intrinsic to
      // this immutable projector/receiver pair. Do not rescan it every frame.
      if (keyBuilt && !owners.empty() && before.nodes == 0 &&
          before.sourceTriangles == 0 && before.candidateTriangles == 0 &&
          before.outputVertices == 0) {
        nextEntries.emplace(
            id,
            State::Entry{std::move(key),
                         std::make_shared<const std::vector<DecalVertex3D>>(),
                         std::move(owners), true});
      }
      report("Decal " + id + ": " + error.what());
    }
  }
  std::erase_if(nextEntries, [&](const auto &entry) {
    return !present.contains(entry.first);
  });
  state.entries = std::move(nextEntries);
  std::erase_if(state.eligibility, [&](const auto &entry) {
    return !presentReceivers.contains(entry.first);
  });
  std::stable_sort(next.begin(), next.end(), [](const auto &a, const auto &b) {
    return a.renderOrder == b.renderOrder ? a.authoredOrder < b.authoredOrder
                                          : a.renderOrder < b.renderOrder;
  });
  const bool changed =
      next.size() != state.batches.size() ||
      !std::equal(next.begin(), next.end(), state.batches.begin(),
                  [](const auto &a, const auto &b) {
                    return a.entityId == b.entityId && a.assetId == b.assetId &&
                           a.opacity == b.opacity &&
                           a.renderOrder == b.renderOrder &&
                           a.authoredOrder == b.authoredOrder &&
                           a.vertices == b.vertices;
                  });
  if (changed) {
    state.batches = std::move(next);
    ++state.revision;
  }
  return state.batches;
}
} // namespace nodetool::game
