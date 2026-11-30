#include "Effects3D.h"
#include "NativeGameJsonCodec.h"
#include <QFile>
#include <QVector2D>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <functional>
#include <optional>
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
QShader shader(const char *path) {
  QFile file(QString::fromUtf8(path));
  if (!file.open(QIODevice::ReadOnly)) {
    throw Error("render", "Particle shader unavailable");
  }
  auto result = QShader::fromSerialized(file.readAll());
  if (!result.isValid()) {
    throw Error("render", "Invalid particle shader");
  }
  return result;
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
std::vector<schema::NativeGameParticleSample>
decodeParticles(const Json &frame) {
  std::vector<schema::NativeGameParticleSample> decoded;
  if (!frame.is_object()) {
    return decoded;
  }
  const auto it = frame.find("particles");
  if (it == frame.end() || it->is_null() || !it->is_array()) {
    return decoded;
  }
  if (it->size() > MaxParticles) {
    throw Error("resource_limit", "Particle draw budget exceeded");
  }
  decoded.reserve(it->size());
  for (const auto &item : *it) {
    decoded.push_back(schema::fromJson_NativeGameParticleSample(item));
  }
  return decoded;
}
} // namespace
struct Effects3D::State {
  QRhi *rhi = nullptr;
  QRhiTexture *depth = nullptr;
  QRhiSampler *sampler = nullptr;
  QRhiRenderPassDescriptor *pass = nullptr;
  std::unique_ptr<QRhiBuffer> vertices, uniforms;
  std::unique_ptr<QRhiShaderResourceBindings> bindings;
  std::array<std::unique_ptr<QRhiGraphicsPipeline>, 2> pipelines;
  std::vector<Vertex> data;
  std::vector<ParticleBatch3D> draws;
  std::vector<MeshParticleBatch3D> meshes;
  QSize size;
  bool cached = false;
  std::uint64_t tick = 0, generation = 0;
  std::string scene;
  ParticleCamera3D previousCamera;
  QRhiRenderPassDescriptor *cachedPass = nullptr;

  bool matchesCache(std::uint64_t nextTick, std::uint64_t nextGeneration,
                    const std::string &nextScene,
                    QRhiRenderPassDescriptor *nextPass,
                    const ParticleCamera3D &camera) const {
    const auto &previous = previousCamera;
    return cached && tick == nextTick && generation == nextGeneration &&
           scene == nextScene && cachedPass == nextPass &&
           previous.linearDepth == camera.linearDepth &&
           previous.depthSampler == camera.depthSampler &&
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
                const std::string &nextScene,
                QRhiRenderPassDescriptor *nextPass,
                const ParticleCamera3D &camera) {
    cached = true;
    tick = nextTick;
    generation = nextGeneration;
    scene = nextScene;
    previousCamera = camera;
    cachedPass = nextPass;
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
    if (depth != camera.linearDepth || sampler != camera.depthSampler ||
        pass != targetPass) {
      for (auto &pipeline : pipelines) {
        pipeline.reset();
      }
      bindings.reset();
      depth = camera.linearDepth;
      sampler = camera.depthSampler;
      pass = targetPass;
    }
    if (!bindings) {
      bindings.reset(targetRhi->newShaderResourceBindings());
      bindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0,
               QRhiShaderResourceBinding::VertexStage |
                   QRhiShaderResourceBinding::FragmentStage,
               uniforms.get()),
           QRhiShaderResourceBinding::sampledTexture(
               1, QRhiShaderResourceBinding::FragmentStage, depth, sampler)});
      if (!bindings->create()) {
        throw Error("render", "Particle bindings unavailable");
      }
      for (int i = 0; i < 2; ++i) {
        auto &pipeline = pipelines[i];
        pipeline.reset(targetRhi->newGraphicsPipeline());
        pipeline->setShaderStages(
            {{QRhiShaderStage::Vertex,
              shader(":/game/shaders/particles.vert.qsb")},
             {QRhiShaderStage::Fragment,
              shader(":/game/shaders/particles.frag.qsb")}});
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
        QRhiGraphicsPipeline::TargetBlend blend;
        blend.enable = true;
        blend.srcColor = QRhiGraphicsPipeline::One;
        blend.dstColor = i ? QRhiGraphicsPipeline::One
                           : QRhiGraphicsPipeline::OneMinusSrcAlpha;
        blend.srcAlpha = QRhiGraphicsPipeline::One;
        blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
        pipeline->setTargetBlends({blend});
        pipeline->setShaderResourceBindings(bindings.get());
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
    const auto velocity = vector(p.velocity);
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
      const auto viewVelocity = camera.view * QVector4D(velocity, 0);
      QVector2D along(viewVelocity.x(), viewVelocity.y());
      if (along.length() <= 1e-5F) {
        along = {0, 1};
      } else {
        along.normalize();
      }
      const QVector2D across(along.y(), -along.x());
      const float length =
          stretchedRender != nullptr
              ? static_cast<float>(stretchedRender->length)
              : 1.F;
      const float speedScale =
          stretchedRender != nullptr
              ? static_cast<float>(stretchedRender->speedScale)
              : .1F;
      const float stretched =
                      std::max(size * length + velocity.length() * speedScale,
                               1e-4F),
                  c = std::cos(angle), sn = std::sin(angle);
      const float softness = static_cast<float>(p.softness);
      for (const auto &corner : corners) {
        const auto offset =
            stretchedRender != nullptr
                ? across * corner.x() * size + along * corner.y() * stretched
                : QVector2D(c * corner.x() - sn * corner.y(),
                            sn * corner.x() + c * corner.y()) *
                      size;
        const auto point =
            position + camera.right * offset.x() + camera.up * offset.y();
        s.data.push_back({point.x(), point.y(), point.z(), corner.x() + .5F,
                          corner.y() + .5F, red, green, blue, opacity,
                          softness});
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
  if (s.matchesCache(tick, generation, frame.sceneId, pass, camera)) {
    return;
  }
  prepareGeometryTyped(frame.particles, camera);
  s.upload(rhi, updates, pass, camera);
  s.remember(tick, generation, frame.sceneId, pass, camera);
}
void Effects3D::prepareGeometry(const Json &frame,
                                const ParticleCamera3D &camera) {
  const auto particles = decodeParticles(frame);
  prepareGeometryTyped(particles, camera);
}
void Effects3D::prepare(QRhi *rhi, QRhiResourceUpdateBatch *updates,
                        QRhiRenderPassDescriptor *pass, const Json &frame,
                        const ParticleCamera3D &camera) {
  if (state_->rhi != rhi) {
    state_ = std::make_unique<State>();
    state_->rhi = rhi;
  }
  auto &s = *state_;
  const auto tick = frame.value("tick", std::uint64_t{0}),
             generation = frame.value("generation", std::uint64_t{0});
  const auto scene = frame.value("sceneId", std::string());
  if (s.matchesCache(tick, generation, scene, pass, camera)) {
    return;
  }
  const auto particles = decodeParticles(frame);
  prepareGeometryTyped(particles, camera);
  s.upload(rhi, updates, pass, camera);
  s.remember(tick, generation, scene, pass, camera);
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
std::size_t Effects3D::vertexBytes() const {
  return state_->vertices ? MaxVertices * sizeof(Vertex) : 0;
}
void Effects3D::drawBatch(QRhiCommandBuffer *commands,
                          std::size_t index) const {
  const auto &s = *state_;
  const auto &batch = s.draws.at(index);
  commands->setGraphicsPipeline(s.pipelines[batch.additive ? 1 : 0].get());
  commands->setViewport({0, 0, static_cast<float>(s.size.width()),
                         static_cast<float>(s.size.height())});
  commands->setShaderResources(s.bindings.get());
  const QRhiCommandBuffer::VertexInput input(s.vertices.get(), 0);
  commands->setVertexInput(0, 1, &input);
  commands->draw(batch.count, 1, batch.first);
}
} // namespace nodetool::game
