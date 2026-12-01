#include "render/ShadowPass3D.h"
#include <QByteArray>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <map>
#include <string>
#include <vector>

namespace nodetool::game {

struct ShadowPass3D::State {
  struct ShadowTarget {
    std::unique_ptr<QRhiTextureRenderTarget> target;
    QMatrix4x4 matrix;
    int uniform = 0;
  };

  QRhi *rhi = nullptr;
  std::unique_ptr<QRhiBuffer> passBuffer;
  int passStride = 0;
  std::unique_ptr<QRhiTexture> directionalDepth;
  std::unique_ptr<QRhiTexture> pointDepth;
  std::vector<ShadowTarget> directionalTargets;
  std::vector<ShadowTarget> pointTargets;
  std::unique_ptr<QRhiRenderPassDescriptor> shadowPass;
  std::map<std::string, std::unique_ptr<QRhiShaderResourceBindings>>
      shadowBindings;
  std::map<std::uint32_t, std::unique_ptr<QRhiGraphicsPipeline>>
      shadowPipelines;
  int directionalSize = 1;
  int pointSize = 1;
  std::vector<QMatrix4x4> shadowMatrices;

  bool ensureTargets(int directionalCount, int pointCount, int mapSize) {
    const int localSize = std::min(1024, mapSize);
    if (static_cast<int>(directionalTargets.size()) == directionalCount &&
        static_cast<int>(pointTargets.size()) == pointCount &&
        directionalSize == mapSize && pointSize == localSize) {
      return false;
    }
    shadowPipelines.clear();
    shadowBindings.clear();
    directionalTargets.clear();
    pointTargets.clear();
    shadowPass.reset();
    directionalSize = mapSize;
    pointSize = localSize;
    directionalDepth.reset(
        rhi->newTextureArray(QRhiTexture::D32F, std::max(1, directionalCount),
                             {mapSize, mapSize}, 1, QRhiTexture::RenderTarget));
    pointDepth.reset(rhi->newTextureArray(
        QRhiTexture::D32F, std::max(1, pointCount), {localSize, localSize}, 1,
        QRhiTexture::RenderTarget));
    if (!directionalDepth->create() || !pointDepth->create()) {
      throw Error("render", "Scene shadow arrays allocation failed");
    }
    const auto create = [&](std::vector<ShadowTarget> &targets,
                            QRhiTexture *texture, int count) {
      for (int layer = 0; layer < count; ++layer) {
        QRhiTextureRenderTargetDescription description;
        description.setDepthTexture(texture);
        description.setDepthLayer(layer);
        ShadowTarget result;
        result.target.reset(rhi->newTextureRenderTarget(description));
        if (!shadowPass) {
          shadowPass.reset(result.target->newCompatibleRenderPassDescriptor());
        }
        result.target->setRenderPassDescriptor(shadowPass.get());
        if (!result.target->create()) {
          throw Error("render", "Scene shadow layer target creation failed");
        }
        targets.push_back(std::move(result));
      }
    };
    create(directionalTargets, directionalDepth.get(), directionalCount);
    create(pointTargets, pointDepth.get(), pointCount);
    return true;
  }

  QRhiShaderResourceBindings *
  shadowBinding(const ShadowPassExecuteInput3D &input,
                const SceneDraw3D &draw) {
    const std::string key = draw.base + ":" +
                            std::to_string(draw.baseSampler.wrapS) + ":" +
                            std::to_string(draw.baseSampler.wrapT) + ":" +
                            std::to_string(draw.baseSampler.minFilter) + ":" +
                            std::to_string(draw.baseSampler.magFilter) +
                            (draw.skinned ? ":skin" : "");
    if (shadowBindings.contains(key)) {
      return shadowBindings.at(key).get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    QVarLengthArray<QRhiShaderResourceBinding, 4> entries{
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            1,
            QRhiShaderResourceBinding::VertexStage |
                QRhiShaderResourceBinding::FragmentStage,
            input.materialBuffer, sizeof(MaterialUniform3D)),
        QRhiShaderResourceBinding::sampledTexture(
            2, QRhiShaderResourceBinding::FragmentStage,
            input.textures->at(draw.base).value.get(),
            input.samplers->getOrCreate(rhi, draw.baseSampler)),
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            8, QRhiShaderResourceBinding::VertexStage, passBuffer.get(), 64)};
    if (draw.skinned) {
      if (!input.skinPaletteBuffer) {
        throw Error("render", "Shadow pass skinned draw missing skin palette");
      }
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          kSkinPaletteBinding, QRhiShaderResourceBinding::VertexStage,
          input.skinPaletteBuffer, static_cast<int>(kSkinPaletteBlockBytes)));
    }
    value->setBindings(entries.cbegin(), entries.cend());
    if (!value->create()) {
      throw Error("render", "Scene shadow bindings creation failed");
    }
    return shadowBindings.emplace(key, std::move(value)).first->second.get();
  }

  QRhiGraphicsPipeline *shadowPipeline(const ShadowPassExecuteInput3D &input,
                                       const SceneDraw3D &draw,
                                       bool instanced = false) {
    const std::uint32_t key =
        (draw.material.flags[2] > .5F ? 1U : 0U) | (draw.mirrored ? 2U : 0U) |
        (draw.skinned ? 4U : 0U) | (instanced ? 8U : 0U);
    if (shadowPipelines.contains(key)) {
      return shadowPipelines.at(key).get();
    }
    auto value =
        std::unique_ptr<QRhiGraphicsPipeline>(rhi->newGraphicsPipeline());
    value->setDepthTest(true);
    value->setDepthWrite(true);
    value->setDepthOp(QRhiGraphicsPipeline::LessOrEqual);
    value->setCullMode((key & 1U) != 0U ? QRhiGraphicsPipeline::None
                                        : QRhiGraphicsPipeline::Front);
    value->setFrontFace(draw.mirrored ? QRhiGraphicsPipeline::CW
                                      : QRhiGraphicsPipeline::CCW);
    const char *vertexShaderPath =
        draw.skinned
            ? ":/game/shaders/pbr_shadow_skinned.vert.qsb"
            : (instanced ? ":/game/shaders/pbr_shadow_instanced.vert.qsb"
                         : ":/game/shaders/pbr_shadow.vert.qsb");
    value->setShaderStages(
        {{QRhiShaderStage::Vertex, loadSceneShader(vertexShaderPath)},
         {QRhiShaderStage::Fragment,
          loadSceneShader(":/game/shaders/pbr_shadow.frag.qsb")}});
    QRhiVertexInputLayout layout;
    if (draw.skinned) {
      layout.setBindings(
          {{sizeof(SceneVertex3D)}, {sizeof(SceneSkinVertex3D)}});
      layout.setAttributes(
          {{0, 0, QRhiVertexInputAttribute::Float3, 0},
           {0, 2, QRhiVertexInputAttribute::Float2, 6 * sizeof(float)},
           {0, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)},
           {1, 4, QRhiVertexInputAttribute::Float4, 0},
           {1, 5, QRhiVertexInputAttribute::Float4, 4 * sizeof(float)}});
    } else if (instanced) {
      layout.setBindings(
          {{sizeof(SceneVertex3D)},
           {sizeof(SceneInstanceData3D), QRhiVertexInputBinding::PerInstance,
            1}});
      layout.setAttributes(
          {{0, 0, QRhiVertexInputAttribute::Float3, 0},
           {0, 2, QRhiVertexInputAttribute::Float2, 6 * sizeof(float)},
           {0, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)},
           {1, 4, QRhiVertexInputAttribute::Float4, 0},
           {1, 5, QRhiVertexInputAttribute::Float4, 4 * sizeof(float)},
           {1, 6, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)},
           {1, 7, QRhiVertexInputAttribute::Float4, 12 * sizeof(float)}});
    } else {
      layout.setBindings({{sizeof(SceneVertex3D)}});
      layout.setAttributes(
          {{0, 0, QRhiVertexInputAttribute::Float3, 0},
           {0, 2, QRhiVertexInputAttribute::Float2, 6 * sizeof(float)},
           {0, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)}});
    }
    value->setVertexInputLayout(layout);
    value->setShaderResourceBindings(shadowBinding(input, draw));
    value->setRenderPassDescriptor(shadowPass.get());
    if (!value->create()) {
      throw Error("render", "Scene shadow pipeline creation failed");
    }
    return shadowPipelines.emplace(key, std::move(value)).first->second.get();
  }
};

ShadowPass3D::ShadowPass3D() : state_(std::make_unique<State>()) {}
ShadowPass3D::~ShadowPass3D() = default;

void ShadowPass3D::initialize(QRhi *rhi) {
  state_ = std::make_unique<State>();
  state_->rhi = rhi;
  state_->passStride = rhi->ubufAligned(64);
  state_->passBuffer.reset(rhi->newBuffer(
      QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer,
      kMaxSceneShadows * state_->passStride));
  if (!state_->passBuffer->create()) {
    throw Error("render", "Scene uniform buffer allocation failed");
  }
  state_->directionalDepth.reset(rhi->newTextureArray(
      QRhiTexture::D32F, 1, {1, 1}, 1, QRhiTexture::RenderTarget));
  state_->pointDepth.reset(rhi->newTextureArray(
      QRhiTexture::D32F, 1, {1, 1}, 1, QRhiTexture::RenderTarget));
  if (!state_->directionalDepth->create() || !state_->pointDepth->create()) {
    throw Error("render", "Scene lighting target allocation failed");
  }
}

void ShadowPass3D::reset() { state_ = std::make_unique<State>(); }

void ShadowPass3D::invalidateBindings() {
  state_->shadowPipelines.clear();
  state_->shadowBindings.clear();
}

bool ShadowPass3D::plan(const ShadowPassPlanInput3D &input,
                        SceneUniform3D &scene) {
  auto &s = *state_;
  s.shadowMatrices.clear();
  const auto &environment = *input.environment;
  const auto &settings = environment.shadows;
  if (environment.omittedFields_.test(2) || !settings.enabled) {
    return false;
  }
  const bool hasCascades = settings.cascades.has_value();
  const int cascadeCount =
      (hasCascades && !settings.cascades->omittedFields_.test(0))
          ? static_cast<int>(settings.cascades->count)
          : 1;
  int directionalCount = 0;
  int pointCount = 0;
  int directionalCasters = 0;
  for (const auto *entry : *input.orderedEntities) {
    const auto &entity = *entry;
    if (!entity.light3d.has_value()) {
      continue;
    }
    if (const auto *dir = std::get_if<schema::NativeGameLight3DDirectional>(
            &*entity.light3d)) {
      if (!dir->castShadow) {
        continue;
      }
      directionalCount += cascadeCount;
      ++directionalCasters;
    } else if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(
                   &*entity.light3d)) {
      if (!pt->castShadow.value_or(false)) {
        continue;
      }
      pointCount += 6;
    }
  }
  if (directionalCasters > 1 || directionalCount > 4 || pointCount > 24) {
    throw Error("resource_limit", "Scene shadow caster budget exceeded");
  }
  int mapSize = 1024;
  if (!settings.omittedFields_.test(1)) {
    if (const auto *ms = std::get_if<int64_t>(&settings.mapSize);
        ms && *ms > 0) {
      mapSize = static_cast<int>(*ms);
    }
  }
  const bool rebuilt = s.ensureTargets(directionalCount, pointCount, mapSize);
  const float near = scene.cameraNear[3];
  const float maxCascadeDist =
      (hasCascades && !settings.cascades->omittedFields_.test(2))
          ? static_cast<float>(settings.cascades->maxDistance)
          : scene.targetFar[3];
  const float far = std::min(scene.targetFar[3], maxCascadeDist);
  const float split =
      (hasCascades && !settings.cascades->omittedFields_.test(1))
          ? static_cast<float>(settings.cascades->split)
          : .5F;
  for (int i = 0; i < cascadeCount; ++i) {
    const float fraction = float(i + 1) / cascadeCount;
    scene.cascadeSplits[i] = (near + (far - near) * fraction) * (1 - split) +
                             near * std::pow(far / near, fraction) * split;
  }
  const auto inverseView = input.view.inverted();
  int lightIndex = 0;
  int directionalLayer = 0;
  int pointLayer = 0;
  const auto append = [&](QMatrix4x4 matrix, int layer, bool point,
                          float bias) {
    const int index = static_cast<int>(s.shadowMatrices.size());
    s.shadowMatrices.push_back(matrix);
    // Shaders map clip y to texture v as y*.5+.5. Where clip y points up
    // but texture rows start at the top (Metal, D3D), sample mirrored rows.
    QMatrix4x4 sampling;
    if (s.rhi->isYUpInNDC() && !s.rhi->isYUpInFramebuffer()) {
      sampling.scale(1, -1, 1);
    }
    scene.shadowMatrices[index] = sampling * matrix;
    scene.shadowLayers[index] = {
        float(layer), point ? 1.F : 0.F,
        1.F / float(point ? s.pointSize : s.directionalSize), bias};
    auto &target = (point ? s.pointTargets : s.directionalTargets).at(layer);
    target.matrix = matrix;
    target.uniform = index;
  };
  const float shadowExtent =
      (!settings.omittedFields_.test(2) && settings.extent > 0.0)
          ? static_cast<float>(settings.extent)
          : 20.F;
  for (const auto *entry : *input.orderedEntities) {
    const auto &entity = *entry;
    if (!entity.light3d.has_value()) {
      continue;
    }
    const auto *dir =
        std::get_if<schema::NativeGameLight3DDirectional>(&*entity.light3d);
    const auto *pt =
        std::get_if<schema::NativeGameLight3DPoint>(&*entity.light3d);
    if (!dir && !pt) {
      continue;
    }
    if (lightIndex >= kMaxSceneLights) {
      break;
    }
    const bool castsShadow =
        dir ? dir->castShadow : pt->castShadow.value_or(false);
    if (!castsShadow) {
      ++lightIndex;
      continue;
    }
    const bool point = pt != nullptr;
    const auto lightWorld = input.worldTransforms->at(entity.id);
    const auto position = lightWorld.map(QVector3D());
    const auto direction = lightWorld.mapVector({0, 0, 1}).normalized();
    scene.lightShadows[lightIndex][0] = float(s.shadowMatrices.size());
    scene.lightShadows[lightIndex][1] = point ? 6.F : float(cascadeCount);
    if (point) {
      constexpr std::array<std::array<float, 3>, 6> directions = {
          {{1, 0, 0},
           {-1, 0, 0},
           {0, 1, 0},
           {0, -1, 0},
           {0, 0, 1},
           {0, 0, -1}}};
      constexpr std::array<std::array<float, 3>, 6> ups = {{{0, -1, 0},
                                                            {0, -1, 0},
                                                            {0, 0, 1},
                                                            {0, 0, -1},
                                                            {0, -1, 0},
                                                            {0, -1, 0}}};
      const float range = static_cast<float>(pt->range);
      const float bias = static_cast<float>(pt->shadowBias.value_or(0.0));
      QMatrix4x4 perspective;
      perspective.perspective(90, 1, std::min(.1F, range / 100), range);
      for (int face = 0; face < 6; ++face) {
        QMatrix4x4 look;
        look.lookAt(position,
                    position + QVector3D(directions[face][0],
                                         directions[face][1],
                                         directions[face][2]),
                    QVector3D(ups[face][0], ups[face][1], ups[face][2]));
        append(s.rhi->clipSpaceCorrMatrix() * perspective * look, pointLayer++,
               true, bias);
      }
    } else {
      const float bias = static_cast<float>(dir->shadowBias.value_or(0.0));
      for (int c = 0; c < cascadeCount; ++c) {
        QMatrix4x4 look, ortho;
        if (cascadeCount == 1) {
          look.lookAt(position, position - direction,
                      std::abs(direction.y()) > .99F ? QVector3D(0, 0, 1)
                                                     : QVector3D(0, 1, 0));
          ortho.ortho(-shadowExtent, shadowExtent, -shadowExtent, shadowExtent,
                      .1F, shadowExtent * 4);
        } else {
          const float start = c == 0 ? near : scene.cascadeSplits[c - 1];
          const float end = scene.cascadeSplits[c];
          std::array<QVector3D, 8> corners;
          int k = 0;
          for (const float distance : {start, end}) {
            for (int y : {-1, 1}) {
              for (int x : {-1, 1}) {
                corners[k++] = inverseView.map(
                    {x * distance / input.projection(0, 0),
                     y * distance / input.projection(1, 1), -distance});
              }
            }
          }
          // Match GameCascadedShadows3D's diagonal extent and light-space
          // placement. Bounds are rounded to a full texel before snapping.
          const float diagonal = std::max((corners[4] - corners[7]).length(),
                                          (corners[4] - corners[3]).length());
          const float radius =
              std::ceil(diagonal * .5F * float(s.directionalSize)) /
              float(s.directionalSize);
          const auto up = std::abs(direction.y()) > .999F ? QVector3D(0, 0, 1)
                                                          : QVector3D(0, 1, 0);
          QMatrix4x4 orientation;
          orientation.lookAt({}, -direction, up);
          auto minimum = orientation.map(corners[0]);
          auto maximum = minimum;
          for (const auto &corner : corners) {
            const auto lightSpace = orientation.map(corner);
            for (int axis = 0; axis < 3; ++axis) {
              minimum[axis] = std::min(minimum[axis], lightSpace[axis]);
              maximum[axis] = std::max(maximum[axis], lightSpace[axis]);
            }
          }
          auto center = (minimum + maximum) * .5F;
          const float margin = std::max(100.F, far);
          const float texel = 2 * radius / float(s.directionalSize);
          center.setZ(maximum.z() + margin);
          center.setX(std::floor(center.x() / texel) * texel);
          center.setY(std::floor(center.y() / texel) * texel);
          const auto lightPos = orientation.inverted().map(center);
          look.lookAt(lightPos, lightPos - direction, up);
          ortho.ortho(-radius, radius, -radius, radius, 1, margin + far * 4);
        }
        append(s.rhi->clipSpaceCorrMatrix() * ortho * look, directionalLayer++,
               false, bias);
      }
    }
    ++lightIndex;
  }
  QByteArray passes(static_cast<qsizetype>(s.shadowMatrices.size()) *
                        static_cast<qsizetype>(s.passStride),
                    0);
  for (std::size_t i = 0; i < s.shadowMatrices.size(); ++i) {
    std::memcpy(passes.data() + static_cast<std::ptrdiff_t>(i) *
                                    static_cast<std::ptrdiff_t>(s.passStride),
                s.shadowMatrices[i].constData(), 64);
  }
  if (!passes.isEmpty()) {
    input.updates->updateDynamicBuffer(s.passBuffer.get(), 0, passes.size(),
                                       passes.constData());
  }
  return rebuilt;
}

ShadowPassStats3D ShadowPass3D::execute(const ShadowPassExecuteInput3D &input,
                                        QRhiResourceUpdateBatch *&updates) {
  auto &s = *state_;
  ShadowPassStats3D result;
  if (s.shadowMatrices.empty()) {
    return result;
  }
  for (auto *targets : {&s.directionalTargets, &s.pointTargets}) {
    for (auto &target : *targets) {
      input.cb->beginPass(target.target.get(), Qt::black, {1, 0}, updates);
      updates = nullptr;
      const auto dimensions = target.target->pixelSize();
      for (const auto &draw : *input.draws) {
        if (!draw.cast || draw.decal || draw.instanced) {
          continue;
        }
        input.cb->setGraphicsPipeline(s.shadowPipeline(input, draw));
        input.cb->setViewport(
            {0, 0, float(dimensions.width()), float(dimensions.height())});
        if (draw.skinned) {
          const QRhiCommandBuffer::DynamicOffset offsets[] = {
              {1, quint32(draw.uniform * input.materialStride)},
              {8, quint32(target.uniform * s.passStride)},
              {kSkinPaletteBinding, draw.skinPaletteOffset}};
          input.cb->setShaderResources(s.shadowBinding(input, draw), 3,
                                       offsets);
          const QRhiCommandBuffer::VertexInput vertexInputs[] = {
              {draw.mesh->vertices.get(), 0},
              {draw.mesh->skinWeights.get(), 0}};
          input.cb->setVertexInput(0, 2, vertexInputs, draw.mesh->indices.get(),
                                   0, QRhiCommandBuffer::IndexUInt32);
        } else {
          const QRhiCommandBuffer::DynamicOffset offsets[] = {
              {1, quint32(draw.uniform * input.materialStride)},
              {8, quint32(target.uniform * s.passStride)}};
          input.cb->setShaderResources(s.shadowBinding(input, draw), 2,
                                       offsets);
          const QRhiCommandBuffer::VertexInput vertexInput(
              draw.mesh->vertices.get(), 0);
          input.cb->setVertexInput(0, 1, &vertexInput, draw.mesh->indices.get(),
                                   0, QRhiCommandBuffer::IndexUInt32);
        }
        if (draw.mesh->indexCount) {
          input.cb->drawIndexed(draw.mesh->indexCount);
        } else {
          input.cb->draw(draw.mesh->vertexCount);
        }
        ++result.drawCalls;
        result.triangles += (draw.mesh->indexCount ? draw.mesh->indexCount
                                                   : draw.mesh->vertexCount) /
                            3;
      }
      if (input.instancedBatches && input.instanceBuffer) {
        for (const auto &batch : *input.instancedBatches) {
          if (!batch.cast || batch.instanceCount == 0) {
            continue;
          }
          const auto &draw = (*input.draws)[batch.representativeDraw];
          input.cb->setGraphicsPipeline(s.shadowPipeline(input, draw, true));
          input.cb->setViewport(
              {0, 0, float(dimensions.width()), float(dimensions.height())});
          const QRhiCommandBuffer::DynamicOffset offsets[] = {
              {1, quint32(draw.uniform * input.materialStride)},
              {8, quint32(target.uniform * s.passStride)}};
          input.cb->setShaderResources(s.shadowBinding(input, draw), 2,
                                       offsets);
          const QRhiCommandBuffer::VertexInput vertexInputs[] = {
              {draw.mesh->vertices.get(), 0},
              {input.instanceBuffer, batch.instanceOffsetBytes}};
          input.cb->setVertexInput(0, 2, vertexInputs, draw.mesh->indices.get(),
                                   0, QRhiCommandBuffer::IndexUInt32);
          if (draw.mesh->indexCount) {
            input.cb->drawIndexed(static_cast<quint32>(draw.mesh->indexCount),
                                  batch.instanceCount, 0, 0, 0);
          } else {
            input.cb->draw(static_cast<quint32>(draw.mesh->vertexCount),
                           batch.instanceCount, 0, 0);
          }
          ++result.drawCalls;
          result.triangles +=
              static_cast<std::size_t>(batch.instanceCount) *
              static_cast<std::size_t>(
                  (draw.mesh->indexCount ? draw.mesh->indexCount
                                         : draw.mesh->vertexCount) /
                  3);
        }
      }
      input.cb->endPass();
    }
  }
  return result;
}

QRhiTexture *ShadowPass3D::directionalDepthTexture() const {
  return state_->directionalDepth.get();
}

QRhiTexture *ShadowPass3D::pointDepthTexture() const {
  return state_->pointDepth.get();
}

std::size_t ShadowPass3D::shadowLayerCount() const {
  return state_->shadowMatrices.size();
}

std::size_t ShadowPass3D::pipelineCount() const {
  return state_->shadowPipelines.size();
}

std::size_t ShadowPass3D::textureBytes() const {
  const auto bytesFor = [](const std::unique_ptr<QRhiTexture> &texture) {
    if (!texture) {
      return std::size_t(0);
    }
    return std::size_t(texture->pixelSize().width()) *
           std::size_t(texture->pixelSize().height()) *
           std::size_t(std::max(1, texture->arraySize())) * 4;
  };
  return bytesFor(state_->directionalDepth) + bytesFor(state_->pointDepth);
}

} // namespace nodetool::game
