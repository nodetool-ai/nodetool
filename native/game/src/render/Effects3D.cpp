#include "Effects3D.h"
#include "render/Scene3DPassTypes.h"
#include <QVector>
#include <QVector2D>
#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <type_traits>
#include <variant>
namespace nodetool::game {
namespace {
constexpr std::size_t MaxParticles = 8192, MaxVertices = MaxParticles * 6;
using Vertex = ParticleVertex3D;
float linear(double value) {
  return static_cast<float>(
      value <= .04045 ? value / 12.92 : std::pow((value + .055) / 1.055, 2.4));
}
QVector3D vector(const std::array<double, 3> &value) {
  return {static_cast<float>(value[0]), static_cast<float>(value[1]),
          static_cast<float>(value[2])};
}
struct Sample {
  const schema::NativeGameParticleSample *value;
  float depth;
};
enum class RenderKind : std::uint8_t { Billboard, Stretched, Mesh };
struct BatchKey {
  RenderKind kind = RenderKind::Billboard;
  bool additive = false;
  bool unlit = false;
  std::size_t boundary = 0;
  bool operator==(const BatchKey &) const = default;
};

// 64-bit FNV-1a over the exact bytes of every particle field, with lengths and
// variant tags so adjacent fields cannot alias.
class ParticleHasher {
public:
  void bytes(const void *data, std::size_t size) noexcept {
    const auto *p = static_cast<const unsigned char *>(data);
    for (std::size_t i = 0; i < size; ++i) {
      hash_ = (hash_ ^ p[i]) * 0x100000001b3ULL;
    }
  }
  void u64(std::uint64_t value) noexcept { bytes(&value, sizeof(value)); }
  void f64(double value) noexcept { u64(std::bit_cast<std::uint64_t>(value)); }
  void vec3(const std::array<double, 3> &value) noexcept {
    f64(value[0]);
    f64(value[1]);
    f64(value[2]);
  }
  void str(const std::string &value) noexcept {
    u64(static_cast<std::uint64_t>(value.size()));
    bytes(value.data(), value.size());
  }
  [[nodiscard]] std::uint64_t value() const noexcept { return hash_; }

private:
  std::uint64_t hash_ = 0xcbf29ce484222325ULL;
};

std::uint64_t
hashParticles(std::span<const schema::NativeGameParticleSample> particles) {
  if (particles.empty()) {
    return 0;
  }
  ParticleHasher hasher;
  hasher.u64(static_cast<std::uint64_t>(particles.size()));
  for (const auto &p : particles) {
    hasher.str(p.entityId);
    hasher.str(p.emitterId);
    hasher.vec3(p.position);
    hasher.vec3(p.velocity);
    hasher.vec3(p.color);
    hasher.f64(p.opacity);
    hasher.f64(p.size);
    hasher.f64(p.rotation);
    hasher.f64(p.softness);
    hasher.u64(static_cast<std::uint64_t>(p.blend));
    hasher.u64(p.unlit ? 1ULL : 0ULL);
    hasher.u64(static_cast<std::uint64_t>(p.render.index()));
    std::visit(
        [&](const auto &render) {
          using T = std::decay_t<decltype(render)>;
          if constexpr (std::is_same_v<
                            T, schema::NativeGameParticleRenderBillboard>) {
            hasher.str(render.kind);
          } else if constexpr (std::is_same_v<
                                   T,
                                   schema::NativeGameParticleRenderStretched>) {
            hasher.str(render.kind);
            hasher.f64(render.length);
            hasher.f64(render.speedScale);
          } else if constexpr (std::is_same_v<
                                   T, schema::NativeGameParticleRenderMesh>) {
            hasher.str(render.kind);
            hasher.str(render.shape);
            hasher.str(render.align);
          } else if constexpr (std::is_same_v<T, schema::OpaqueJson>) {
            hasher.str(render.raw);
          }
        },
        p.render);
  }
  return hasher.value();
}
} // namespace
struct Effects3D::State {
  QRhi *rhi = nullptr;
  quint64 depthId = 0;
  quint64 samplerId = 0;
  QVector<quint32> passFormat;
  std::unique_ptr<QRhiBuffer> vertices, uniforms;
  // Device-lifetime layout-only SRB declared before pipelines so resizing and
  // rebuilding `bindings` never leaves pipeline SRB pointers dangling.
  std::unique_ptr<QRhiShaderResourceBindings> layoutSrb;
  std::unique_ptr<QRhiShaderResourceBindings> bindings;
  std::array<std::unique_ptr<QRhiGraphicsPipeline>, 2> pipelines;
  std::vector<Vertex> data;
  std::vector<ParticleBatch3D> draws;
  std::vector<MeshParticleBatch3D> meshes;
  QSize size;
  bool cached = false;
  bool softParticles = false;
  std::uint64_t tick = 0, generation = 0;
  std::string scene;
  std::size_t cachedParticleCount = 0;
  std::uint64_t cachedParticlesHash = 0;
  ParticleCamera3D previousCamera;
  quint64 cachedDepthId = 0;
  quint64 cachedSamplerId = 0;
  quint64 cachedPassId = 0;

  static quint64 resourceId(const QRhiResource *res) noexcept {
    return res ? res->globalResourceId() : 0;
  }

  bool matchesCache(std::uint64_t nextTick, std::uint64_t nextGeneration,
                    const std::string &nextScene, std::size_t nextParticleCount,
                    std::uint64_t nextParticlesHash,
                    QRhiRenderPassDescriptor *nextPass,
                    const ParticleCamera3D &camera) const {
    const auto &previous = previousCamera;
    return cached && tick == nextTick && generation == nextGeneration &&
           scene == nextScene && cachedParticleCount == nextParticleCount &&
           cachedParticlesHash == nextParticlesHash &&
           cachedPassId == resourceId(nextPass) &&
           cachedDepthId == resourceId(camera.linearDepth) &&
           cachedSamplerId == resourceId(camera.depthSampler) &&
           previous.view == camera.view &&
           previous.viewProjection == camera.viewProjection &&
           previous.pixelSize == camera.pixelSize &&
           previous.position == camera.position &&
           previous.right == camera.right && previous.up == camera.up &&
           previous.fogColor == camera.fogColor &&
           previous.fogSettings == camera.fogSettings &&
           previous.transparentDepths == camera.transparentDepths;
  }

  void remember(std::uint64_t nextTick, std::uint64_t nextGeneration,
                const std::string &nextScene, std::size_t nextParticleCount,
                std::uint64_t nextParticlesHash,
                QRhiRenderPassDescriptor *nextPass,
                const ParticleCamera3D &camera) {
    cached = true;
    tick = nextTick;
    generation = nextGeneration;
    scene = nextScene;
    cachedParticleCount = nextParticleCount;
    cachedParticlesHash = nextParticlesHash;
    previousCamera = camera;
    cachedDepthId = resourceId(camera.linearDepth);
    cachedSamplerId = resourceId(camera.depthSampler);
    cachedPassId = resourceId(nextPass);
  }

  void upload(QRhi *targetRhi, QRhiResourceUpdateBatch *updates,
              QRhiRenderPassDescriptor *targetPass,
              const ParticleCamera3D &camera) {
    if (data.empty()) {
      return;
    }
    if (!camera.linearDepth || !camera.depthSampler) {
      throw Error("render", "Particle pass requires scene linear depth");
    }
    if (!updates) {
      throw Error("render", "Particle pass requires resource update batch");
    }
    if (!vertices) {
      vertices.reset(
          targetRhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                               static_cast<int>(MaxVertices * sizeof(Vertex))));
      uniforms.reset(targetRhi->newBuffer(
          QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, 48 * sizeof(float)));
      if (!vertices->create() || !uniforms->create()) {
        throw Error("render", "Particle buffer allocation failed");
      }
    }
    if (!layoutSrb) {
      layoutSrb.reset(targetRhi->newShaderResourceBindings());
      layoutSrb->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0,
               QRhiShaderResourceBinding::VertexStage |
                   QRhiShaderResourceBinding::FragmentStage,
               nullptr),
           QRhiShaderResourceBinding::sampledTexture(
               1, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr)});
      if (!layoutSrb->create()) {
        throw Error("render", "Particle layout bindings unavailable");
      }
    }
    const quint64 nextDepthId = resourceId(camera.linearDepth);
    const quint64 nextSamplerId = resourceId(camera.depthSampler);
    if (!bindings || depthId != nextDepthId || samplerId != nextSamplerId) {
      bindings.reset();
      depthId = nextDepthId;
      samplerId = nextSamplerId;
      bindings.reset(targetRhi->newShaderResourceBindings());
      bindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0,
               QRhiShaderResourceBinding::VertexStage |
                   QRhiShaderResourceBinding::FragmentStage,
               uniforms.get()),
           QRhiShaderResourceBinding::sampledTexture(
               1, QRhiShaderResourceBinding::FragmentStage, camera.linearDepth,
               camera.depthSampler)});
      if (!bindings->create()) {
        throw Error("render", "Particle bindings unavailable");
      }
    }
    const auto nextPassFormat =
        targetPass ? targetPass->serializedFormat() : QVector<quint32>{};
    if (!pipelines[0] || !pipelines[1] || passFormat != nextPassFormat) {
      passFormat = nextPassFormat;
      const auto vertShader =
          loadSceneShader(":/game/shaders/particles.vert.qsb");
      const auto fragShader =
          loadSceneShader(":/game/shaders/particles.frag.qsb");
      for (int i = 0; i < 2; ++i) {
        auto &pipeline = pipelines[i];
        pipeline.reset(targetRhi->newGraphicsPipeline());
        pipeline->setShaderStages({{QRhiShaderStage::Vertex, vertShader},
                                   {QRhiShaderStage::Fragment, fragShader}});
        QRhiVertexInputLayout layout;
        layout.setBindings({{sizeof(Vertex)}});
        layout.setAttributes(
            {{0, 0, QRhiVertexInputAttribute::Float3, 0},
             {0, 1, QRhiVertexInputAttribute::Float2, 3 * sizeof(float)},
             {0, 2, QRhiVertexInputAttribute::Float4, 5 * sizeof(float)},
             {0, 3, QRhiVertexInputAttribute::Float, 9 * sizeof(float)}});
        pipeline->setVertexInputLayout(layout);
        pipeline->setTopology(QRhiGraphicsPipeline::Triangles);
        pipeline->setCullMode(QRhiGraphicsPipeline::None);
        pipeline->setDepthTest(true);
        pipeline->setDepthWrite(false);
        pipeline->setDepthOp(QRhiGraphicsPipeline::LessOrEqual);
        pipeline->setTargetBlends({makePremultipliedTargetBlend(i != 0)});
        pipeline->setShaderResourceBindings(layoutSrb.get());
        pipeline->setRenderPassDescriptor(targetPass);
        if (!pipeline->create()) {
          throw Error("render", "Particle pipeline unavailable");
        }
      }
    }
    std::array<float, 48> uniformData{};
    std::copy_n(camera.viewProjection.constData(), 16, uniformData.begin());
    std::copy_n(camera.view.constData(), 16, uniformData.begin() + 16);
    uniformData[32] = static_cast<float>(camera.pixelSize.width());
    uniformData[33] = static_cast<float>(camera.pixelSize.height());
    uniformData[34] = 0;
    for (int i = 0; i < 4; ++i) {
      uniformData[36 + i] = camera.fogColor[i];
      uniformData[40 + i] = camera.fogSettings[i];
    }
    uniformData[44] = camera.position.x();
    uniformData[45] = camera.position.y();
    uniformData[46] = camera.position.z();
    updates->updateDynamicBuffer(uniforms.get(), 0, sizeof(uniformData),
                                 uniformData.data());
    updates->updateDynamicBuffer(vertices.get(), 0,
                                 static_cast<int>(data.size() * sizeof(Vertex)),
                                 data.data());
  }
};
Effects3D::Effects3D() : state_(std::make_unique<State>()) {}
Effects3D::~Effects3D() = default;
void Effects3D::prepareGeometryTyped(
    std::span<const schema::NativeGameParticleSample> particles,
    const ParticleCamera3D &camera) {
  auto &s = *state_;
  s.cached = false;
  s.softParticles = false;
  s.data.clear();
  s.draws.clear();
  s.meshes.clear();
  s.size = camera.pixelSize;
  if (particles.size() > MaxParticles) {
    throw Error("resource_limit", "Particle draw budget exceeded");
  }
  std::vector<Sample> sorted;
  sorted.reserve(particles.size());
  for (const auto &p : particles) {
    if (p.size <= 0.0 || p.opacity <= 0.0) {
      continue;
    }
    const auto position = vector(p.position);
    const auto view = camera.view * QVector4D(position, 1);
    sorted.push_back({&p, -view.z()});
  }
  std::stable_sort(
      sorted.begin(), sorted.end(),
      [](const auto &a, const auto &b) { return a.depth > b.depth; });
  std::vector<float> boundaries = camera.transparentDepths;
  std::sort(boundaries.begin(), boundaries.end(), std::greater<float>());
  std::size_t boundary = 0;
  std::optional<BatchKey> previousKey;
  const std::array<QVector2D, 6> corners = {
      QVector2D(-.5F, -.5F), QVector2D(.5F, -.5F), QVector2D(-.5F, .5F),
      QVector2D(.5F, -.5F),  QVector2D(.5F, .5F),  QVector2D(-.5F, .5F)};
  const std::array<QVector3D, 4> tetra = {
      QVector3D(1, 1, 1).normalized() * .5F,
      QVector3D(-1, -1, 1).normalized() * .5F,
      QVector3D(-1, 1, -1).normalized() * .5F,
      QVector3D(1, -1, -1).normalized() * .5F};
  constexpr std::array<std::array<int, 3>, 4> faces = {
      {{2, 1, 0}, {0, 3, 2}, {1, 3, 0}, {2, 3, 1}}};
  for (const auto &sample : sorted) {
    const auto &p = *sample.value;
    const auto position = vector(p.position);
    const auto *billboard =
        std::get_if<schema::NativeGameParticleRenderBillboard>(&p.render);
    const auto *stretchedRender =
        std::get_if<schema::NativeGameParticleRenderStretched>(&p.render);
    const auto *meshRender =
        std::get_if<schema::NativeGameParticleRenderMesh>(&p.render);
    const bool mesh = meshRender != nullptr;
    const bool additive =
        p.blend == schema::NativeGameParticleSampleBlend::Additive;
    const bool unlit = p.unlit;
    while (boundary < boundaries.size() &&
           sample.depth <= boundaries[boundary]) {
      ++boundary;
    }
    const RenderKind renderKind =
        mesh ? RenderKind::Mesh
             : (stretchedRender != nullptr ? RenderKind::Stretched
                                           : RenderKind::Billboard);
    const BatchKey key{renderKind, additive, mesh && unlit, boundary};
    const float red = linear(p.color[0]), green = linear(p.color[1]),
                blue = linear(p.color[2]),
                opacity = static_cast<float>(std::min(1.0, p.opacity)),
                size = static_cast<float>(p.size),
                angle = static_cast<float>(p.rotation);
    if (mesh) {
      if (meshRender->shape != "tetrahedron" || meshRender->align != "world") {
        throw Error("unsupported", "Unsupported particle mesh render style");
      }
      if (!previousKey.has_value() || *previousKey != key) {
        s.meshes.push_back({{},
                            sample.depth,
                            additive,
                            unlit,
                            p.entityId + ":" + p.emitterId});
      }
      auto &vertices = s.meshes.back().vertices;
      const float c = std::cos(angle), sn = std::sin(angle);
      const auto rotateY = [&](const QVector3D &v) {
        return QVector3D(c * v.x() + sn * v.z(), v.y(),
                         -sn * v.x() + c * v.z());
      };
      for (const auto &face : faces) {
        const auto normal =
            rotateY(QVector3D::crossProduct(tetra[face[1]] - tetra[face[0]],
                                            tetra[face[2]] - tetra[face[0]])
                        .normalized());
        for (const auto index : face) {
          const auto point = position + rotateY(tetra[index]) * size;
          vertices.push_back({point.x(), point.y(), point.z(), normal.x(),
                              normal.y(), normal.z(), red, green, blue,
                              opacity});
        }
      }
    } else {
      if (billboard == nullptr && stretchedRender == nullptr) {
        throw Error("unsupported", "Unsupported particle quad render style");
      }
      if (!previousKey.has_value() || *previousKey != key) {
        s.draws.push_back({static_cast<int>(s.data.size()), 0, sample.depth,
                           additive, p.entityId + ":" + p.emitterId});
      }
      const float softness = static_cast<float>(p.softness);
      s.softParticles = s.softParticles || softness > 0.F;
      const auto pushCorner = [&](const QVector2D &corner,
                                  const QVector2D &offset) {
        const auto point =
            position + camera.right * offset.x() + camera.up * offset.y();
        s.data.push_back({point.x(), point.y(), point.z(), corner.x() + .5F,
                          corner.y() + .5F, red, green, blue, opacity,
                          softness});
      };
      if (stretchedRender != nullptr) {
        const auto velocity = vector(p.velocity);
        const auto viewVelocity = camera.view * QVector4D(velocity, 0);
        QVector2D along(viewVelocity.x(), viewVelocity.y());
        if (along.length() <= 1e-5F) {
          along = {0, 1};
        } else {
          along.normalize();
        }
        const QVector2D across(along.y(), -along.x());
        const float length = static_cast<float>(stretchedRender->length);
        const float speedScale =
            static_cast<float>(stretchedRender->speedScale);
        const float stretched = std::max(
            size * length + velocity.length() * speedScale, 1e-4F);
        for (const auto &corner : corners) {
          pushCorner(corner, across * corner.x() * size +
                                 along * corner.y() * stretched);
        }
      } else {
        const float c = std::cos(angle), sn = std::sin(angle);
        for (const auto &corner : corners) {
          pushCorner(corner, QVector2D(c * corner.x() - sn * corner.y(),
                                       sn * corner.x() + c * corner.y()) *
                                 size);
        }
      }
      s.draws.back().count += 6;
    }
    previousKey = key;
  }
}
void Effects3D::prepareGeometryTyped(const schema::NativeFrame3D &frame,
                                     const ParticleCamera3D &camera) {
  prepareGeometryTyped(frame.particles, camera);
}
void Effects3D::prepareTyped(
    QRhi *rhi, QRhiResourceUpdateBatch *updates, QRhiRenderPassDescriptor *pass,
    std::span<const schema::NativeGameParticleSample> particles,
    const ParticleCamera3D &camera) {
  if (state_->rhi != rhi) {
    state_ = std::make_unique<State>();
    state_->rhi = rhi;
  }
  prepareGeometryTyped(particles, camera);
  state_->upload(rhi, updates, pass, camera);
}
void Effects3D::prepareTyped(QRhi *rhi, QRhiResourceUpdateBatch *updates,
                             QRhiRenderPassDescriptor *pass,
                             const schema::NativeFrame3D &frame,
                             const ParticleCamera3D &camera) {
  if (state_->rhi != rhi) {
    state_ = std::make_unique<State>();
    state_->rhi = rhi;
  }
  auto &s = *state_;
  const auto tick = static_cast<std::uint64_t>(frame.tick);
  const auto generation = static_cast<std::uint64_t>(frame.generation);
  const std::size_t particleCount = frame.particles.size();
  const std::uint64_t particlesHash =
      particleCount <= MaxParticles ? hashParticles(frame.particles) : 0;
  if (s.matchesCache(tick, generation, frame.sceneId, particleCount,
                     particlesHash, pass, camera)) {
    return;
  }
  prepareGeometryTyped(frame.particles, camera);
  s.upload(rhi, updates, pass, camera);
  s.remember(tick, generation, frame.sceneId, particleCount, particlesHash, pass,
             camera);
}
const std::vector<ParticleBatch3D> &Effects3D::batches() const {
  return state_->draws;
}
const std::vector<MeshParticleBatch3D> &Effects3D::meshBatches() const {
  return state_->meshes;
}
const std::vector<ParticleVertex3D> &Effects3D::quadVertices() const {
  return state_->data;
}
bool Effects3D::particlesRequireLinearDepth(
    std::span<const schema::NativeGameParticleSample> particles) noexcept {
  for (const auto &p : particles) {
    if (p.size <= 0.0 || p.opacity <= 0.0) {
      continue;
    }
    if (!std::holds_alternative<schema::NativeGameParticleRenderMesh>(
            p.render) &&
        static_cast<float>(p.softness) > 0.F) {
      return true;
    }
  }
  return false;
}
bool Effects3D::requiresLinearDepth() const { return state_->softParticles; }
std::size_t Effects3D::vertexBytes() const {
  return state_->vertices ? MaxVertices * sizeof(Vertex) : 0;
}
void Effects3D::drawBatch(QRhiCommandBuffer *commands,
                          std::size_t index) const {
  const auto &batch = state_->draws.at(index);
  drawBatchRange(commands, batch.first, batch.count, batch.additive);
}
void Effects3D::drawBatchRange(QRhiCommandBuffer *commands, int firstVertex,
                               int vertexCount, bool additive) const {
  if (vertexCount <= 0) {
    return;
  }
  const auto &s = *state_;
  commands->setGraphicsPipeline(s.pipelines[additive ? 1 : 0].get());
  commands->setViewport({0, 0, static_cast<float>(s.size.width()),
                         static_cast<float>(s.size.height())});
  commands->setShaderResources(s.bindings.get());
  const QRhiCommandBuffer::VertexInput input(s.vertices.get(), 0);
  commands->setVertexInput(0, 1, &input);
  commands->draw(static_cast<quint32>(vertexCount), 1,
                 static_cast<quint32>(firstVertex));
}
} // namespace nodetool::game
