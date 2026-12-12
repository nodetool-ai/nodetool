#include "render/ForwardPbrPass3D.h"
#include "render/Effects3D.h"
#include "render/Sky3D.h"
#include <algorithm>
#include <array>
#include <map>
#include <vector>

namespace nodetool::game {

struct ForwardPbrPass3D::State {
  struct BindingKey {
    quint64 baseId = 0;
    quint64 normalId = 0;
    quint64 metallicRoughnessId = 0;
    SceneSamplerKey3D baseSampler;
    SceneSamplerKey3D normalSampler;
    SceneSamplerKey3D metallicRoughnessSampler;
    bool skinned = false;
    bool transparent = false;
    auto operator<=>(const BindingKey &) const = default;
  };

  struct SharedResources {
    quint64 sceneBufferId = 0;
    quint64 materialBufferId = 0;
    quint64 skinPaletteBufferId = 0;
    quint64 directionalDepthId = 0;
    quint64 pointDepthId = 0;
    quint64 envTexId = 0;
    quint64 skySamplerId = 0;
    quint64 dfgTexId = 0;
    quint64 aoTexId = 0;
    quint64 clampSamplerId = 0;
    quint64 shadowSamplerId = 0;
    bool operator==(const SharedResources &) const = default;
  };

  struct TransparentItem {
    float depth = 0;
    SceneDraw3D *draw = nullptr;
    std::size_t particle = 0;
  };

  QRhi *rhi = nullptr;
  QSize size;
  std::unique_ptr<QRhiTexture> hdr;
  std::unique_ptr<QRhiTexture> linearDepth;
  std::unique_ptr<QRhiTexture> depth;
  // Render-pass descriptors and layout-only SRBs are declared before
  // `pipelines` so pipelines are destroyed first and survive resizes and
  // binding invalidation without dangling pointers.
  std::unique_ptr<QRhiRenderPassDescriptor> hdrPass;
  std::unique_ptr<QRhiRenderPassDescriptor> transparentPass;
  std::unique_ptr<QRhiTextureRenderTarget> hdrTarget;
  std::unique_ptr<QRhiTextureRenderTarget> transparentTarget;
  // Indexed by (transparent ? 2 : 0) | (skinned ? 1 : 0).
  std::array<std::unique_ptr<QRhiShaderResourceBindings>, 4> layoutSrbs;
  std::map<BindingKey, std::unique_ptr<QRhiShaderResourceBindings>> bindings;
  std::map<std::uint32_t, std::unique_ptr<QRhiGraphicsPipeline>> pipelines;
  SharedResources boundResources;
  std::vector<TransparentItem> transparentScratch;

  static quint64 resourceId(const QRhiResource *resource) {
    return resource ? resource->globalResourceId() : 0;
  }

  static QRhiTexture *resolveWhiteTexture(const ForwardPbrPassInput3D &input) {
    return input.whiteTexture;
  }

  void syncSharedResources(const ForwardPbrPassInput3D &input,
                           QRhiTexture *envTex, QRhiTexture *aoTex) {
    const SharedResources shared{
        resourceId(input.sceneBuffer),
        resourceId(input.materialBuffer),
        resourceId(input.skinPaletteBuffer),
        resourceId(input.directionalDepth),
        resourceId(input.pointDepth),
        resourceId(envTex),
        resourceId(input.skySampler),
        resourceId(input.dfgTexture),
        resourceId(aoTex),
        resourceId(input.clampSampler),
        resourceId(input.shadowSampler)};
    if (shared != boundResources) {
      bindings.clear();
      boundResources = shared;
    }
  }

  QRhiShaderResourceBindings *layoutSrb(bool skinned, bool transparent) {
    const std::size_t idx = (transparent ? 2U : 0U) | (skinned ? 1U : 0U);
    if (layoutSrbs[idx]) {
      return layoutSrbs[idx].get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    QVarLengthArray<QRhiShaderResourceBinding, 12> entries{
        QRhiShaderResourceBinding::uniformBuffer(
            0,
            QRhiShaderResourceBinding::VertexStage |
                QRhiShaderResourceBinding::FragmentStage,
            nullptr),
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            1,
            QRhiShaderResourceBinding::VertexStage |
                QRhiShaderResourceBinding::FragmentStage,
            nullptr, sizeof(MaterialUniform3D)),
        QRhiShaderResourceBinding::sampledTexture(
            2, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::sampledTexture(
            3, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::sampledTexture(
            4, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::sampledTexture(
            5, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::sampledTexture(
            6, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::sampledTexture(
            7, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::sampledTexture(
            8, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::sampledTexture(
            9, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr)};
    if (skinned) {
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          kSkinPaletteBinding, QRhiShaderResourceBinding::VertexStage, nullptr,
          static_cast<int>(kSkinPaletteBlockBytes)));
    }
    if (!transparent) {
      entries.append(QRhiShaderResourceBinding::sampledTexture(
          kGtaoMapBinding, QRhiShaderResourceBinding::FragmentStage, nullptr,
          nullptr));
    }
    value->setBindings(entries.cbegin(), entries.cend());
    if (!value->create()) {
      throw Error("render", "Scene material layout bindings creation failed");
    }
    layoutSrbs[idx] = std::move(value);
    return layoutSrbs[idx].get();
  }

  QRhiShaderResourceBindings *binding(const ForwardPbrPassInput3D &input,
                                      const SceneDraw3D &draw, bool transparent,
                                      QRhiTexture *envTex, QRhiTexture *aoTex) {
    const BindingKey key{resourceId(draw.baseTexture),
                         resourceId(draw.normalTexture),
                         resourceId(draw.metallicRoughnessTexture),
                         makeSceneSamplerKey(draw.baseSampler),
                         makeSceneSamplerKey(draw.normalSampler),
                         makeSceneSamplerKey(draw.metallicRoughnessSampler),
                         draw.skinned,
                         transparent};
    if (auto found = bindings.find(key); found != bindings.end()) {
      return found->second.get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    QVarLengthArray<QRhiShaderResourceBinding, 12> entries{
        QRhiShaderResourceBinding::uniformBuffer(
            0,
            QRhiShaderResourceBinding::VertexStage |
                QRhiShaderResourceBinding::FragmentStage,
            input.sceneBuffer),
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            1,
            QRhiShaderResourceBinding::VertexStage |
                QRhiShaderResourceBinding::FragmentStage,
            input.materialBuffer, sizeof(MaterialUniform3D)),
        QRhiShaderResourceBinding::sampledTexture(
            2, QRhiShaderResourceBinding::FragmentStage, draw.baseTexture,
            input.samplers->getOrCreate(rhi, draw.baseSampler)),
        QRhiShaderResourceBinding::sampledTexture(
            3, QRhiShaderResourceBinding::FragmentStage, draw.normalTexture,
            input.samplers->getOrCreate(rhi, draw.normalSampler)),
        QRhiShaderResourceBinding::sampledTexture(
            4, QRhiShaderResourceBinding::FragmentStage, input.directionalDepth,
            input.shadowSampler),
        QRhiShaderResourceBinding::sampledTexture(
            5, QRhiShaderResourceBinding::FragmentStage, input.pointDepth,
            input.shadowSampler),
        QRhiShaderResourceBinding::sampledTexture(
            6, QRhiShaderResourceBinding::FragmentStage, envTex,
            input.skySampler),
        QRhiShaderResourceBinding::sampledTexture(
            7, QRhiShaderResourceBinding::FragmentStage, envTex,
            input.skySampler),
        QRhiShaderResourceBinding::sampledTexture(
            8, QRhiShaderResourceBinding::FragmentStage,
            draw.metallicRoughnessTexture,
            input.samplers->getOrCreate(rhi, draw.metallicRoughnessSampler)),
        QRhiShaderResourceBinding::sampledTexture(
            9, QRhiShaderResourceBinding::FragmentStage, input.dfgTexture,
            input.clampSampler)};
    if (draw.skinned) {
      if (!input.skinPaletteBuffer) {
        throw Error("render", "Forward PBR skinned draw missing skin palette");
      }
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          kSkinPaletteBinding, QRhiShaderResourceBinding::VertexStage,
          input.skinPaletteBuffer, static_cast<int>(kSkinPaletteBlockBytes)));
    }
    if (!transparent) {
      entries.append(QRhiShaderResourceBinding::sampledTexture(
          kGtaoMapBinding, QRhiShaderResourceBinding::FragmentStage, aoTex,
          input.clampSampler));
    }
    value->setBindings(entries.cbegin(), entries.cend());
    if (!value->create()) {
      throw Error("render", "Scene material bindings creation failed");
    }
    return bindings.emplace(key, std::move(value)).first->second.get();
  }

  // Pipelines take their layout from device-scoped layout-only SRBs and their
  // format from the persistent render-pass descriptors, so they survive both
  // resolution changes and binding invalidation.
  QRhiGraphicsPipeline *pipeline(const SceneDraw3D &draw, bool transparent,
                                 bool instanced = false) {
    const std::uint32_t key =
        (transparent ? 1U : 0U) | (draw.material.flags[2] > .5F ? 2U : 0U) |
        (draw.decal ? 4U : 0U) | (draw.depthWrite ? 8U : 0U) |
        (draw.additive ? 16U : 0U) | (draw.mirrored ? 32U : 0U) |
        (draw.skinned ? 64U : 0U) | (instanced ? 128U : 0U);
    if (auto found = pipelines.find(key); found != pipelines.end()) {
      return found->second.get();
    }
    auto value =
        std::unique_ptr<QRhiGraphicsPipeline>(rhi->newGraphicsPipeline());
    value->setTopology(QRhiGraphicsPipeline::Triangles);
    value->setFrontFace(draw.mirrored ? QRhiGraphicsPipeline::CW
                                      : QRhiGraphicsPipeline::CCW);
    value->setDepthTest(true);
    value->setDepthWrite(draw.depthWrite && !draw.decal);
    value->setDepthOp(QRhiGraphicsPipeline::LessOrEqual);
    value->setCullMode(draw.material.flags[2] > .5F
                           ? QRhiGraphicsPipeline::None
                           : QRhiGraphicsPipeline::Back);
    if (draw.decal) {
      value->setDepthBias(-2);
      value->setSlopeScaledDepthBias(-2);
    }
    const char *vertexShaderPath =
        draw.skinned
            ? ":/game/shaders/pbr_skinned.vert.qsb"
            : (instanced ? ":/game/shaders/pbr_instanced.vert.qsb"
                         : ":/game/shaders/pbr.vert.qsb");
    value->setShaderStages(
        {{QRhiShaderStage::Vertex, loadSceneShader(vertexShaderPath)},
         {QRhiShaderStage::Fragment,
          loadSceneShader(transparent
                              ? ":/game/shaders/pbr_transparent.frag.qsb"
                              : ":/game/shaders/pbr.frag.qsb")}});
    value->setVertexInputLayout(makeSceneVertexLayout(
        draw.skinned ? SceneVertexStreams3D::Skinned
                     : (instanced ? SceneVertexStreams3D::Instanced
                                  : SceneVertexStreams3D::Static),
        true));
    value->setShaderResourceBindings(layoutSrb(draw.skinned, transparent));
    value->setRenderPassDescriptor(transparent ? transparentPass.get()
                                               : hdrPass.get());
    QRhiGraphicsPipeline::TargetBlend colorBlend;
    colorBlend.enable = transparent || draw.decal;
    colorBlend.srcColor = QRhiGraphicsPipeline::SrcAlpha;
    colorBlend.dstColor = draw.additive
                              ? QRhiGraphicsPipeline::One
                              : QRhiGraphicsPipeline::OneMinusSrcAlpha;
    colorBlend.srcAlpha = QRhiGraphicsPipeline::One;
    colorBlend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    if (transparent) {
      value->setTargetBlends({colorBlend});
    } else {
      QRhiGraphicsPipeline::TargetBlend depthBlend;
      depthBlend.colorWrite = draw.decal ? QRhiGraphicsPipeline::ColorMask{}
                                         : QRhiGraphicsPipeline::R;
      value->setTargetBlends({colorBlend, depthBlend});
    }
    if (!value->create()) {
      throw Error("render", "Scene PBR pipeline creation failed");
    }
    return pipelines.emplace(key, std::move(value)).first->second.get();
  }

  void drawItem(const ForwardPbrPassInput3D &input, SceneDraw3D &value,
                bool transparent, QRhiTexture *envTex, QRhiTexture *aoTex) {
    input.cb->setGraphicsPipeline(pipeline(value, transparent));
    input.cb->setViewport(
        {0, 0, float(size.width()), float(size.height())});
    auto *srb = binding(input, value, transparent, envTex, aoTex);
    if (value.skinned) {
      const QRhiCommandBuffer::DynamicOffset offsets[] = {
          {1, quint32(value.uniform * input.materialStride)},
          {kSkinPaletteBinding, value.skinPaletteOffset}};
      input.cb->setShaderResources(srb, 2, offsets);
      const QRhiCommandBuffer::VertexInput vertexInputs[] = {
          {value.mesh->vertices.get(), 0},
          {value.mesh->skinWeights.get(), 0}};
      input.cb->setVertexInput(0, 2, vertexInputs, value.mesh->indices.get(), 0,
                               QRhiCommandBuffer::IndexUInt32);
    } else {
      const QRhiCommandBuffer::DynamicOffset offset{
          1, quint32(value.uniform * input.materialStride)};
      input.cb->setShaderResources(srb, 1, &offset);
      const QRhiCommandBuffer::VertexInput vertexInput(
          value.mesh->vertices.get(), 0);
      input.cb->setVertexInput(0, 1, &vertexInput, value.mesh->indices.get(), 0,
                               QRhiCommandBuffer::IndexUInt32);
    }
    if (value.mesh->indexCount) {
      input.cb->drawIndexed(value.mesh->indexCount);
    } else {
      input.cb->draw(value.mesh->vertexCount);
    }
  }

  void drawInstancedBatch(const ForwardPbrPassInput3D &input,
                          const SceneInstancedBatch3D &batch,
                          QRhiTexture *envTex, QRhiTexture *aoTex) {
    const auto &rep = (*input.draws)[batch.representativeDraw];
    input.cb->setGraphicsPipeline(pipeline(rep, false, true));
    input.cb->setViewport(
        {0, 0, float(size.width()), float(size.height())});
    const QRhiCommandBuffer::DynamicOffset offset{
        1, quint32(rep.uniform * input.materialStride)};
    input.cb->setShaderResources(binding(input, rep, false, envTex, aoTex), 1,
                                 &offset);
    // Pass per-batch byte offset in VertexInput so firstInstance stays 0 across
    // Metal, Vulkan, OpenGL 3.3 Core, and GLES 3.0.
    const QRhiCommandBuffer::VertexInput vertexInputs[] = {
        {rep.mesh->vertices.get(), 0},
        {input.instanceBuffer, batch.instanceOffsetBytes}};
    input.cb->setVertexInput(0, 2, vertexInputs, rep.mesh->indices.get(), 0,
                             QRhiCommandBuffer::IndexUInt32);
    if (rep.mesh->indexCount) {
      input.cb->drawIndexed(static_cast<quint32>(rep.mesh->indexCount),
                            batch.instanceCount, 0, 0, 0);
    } else {
      input.cb->draw(static_cast<quint32>(rep.mesh->vertexCount),
                     batch.instanceCount, 0, 0);
    }
  }
};

ForwardPbrPass3D::ForwardPbrPass3D() : state_(std::make_unique<State>()) {}
ForwardPbrPass3D::~ForwardPbrPass3D() = default;

void ForwardPbrPass3D::resize(QRhi *rhi, QSize dimensions) {
  auto &s = *state_;
  if (s.rhi != rhi) {
    s = State{};
    s.rhi = rhi;
  } else if (s.size == dimensions && s.hdr && s.linearDepth && s.depth &&
             s.hdrTarget && s.transparentTarget) {
    return;
  }
  // Recreate only resolution-dependent textures and framebuffers; compatible
  // render-pass descriptors, pipelines, and material SRBs survive dynamic
  // resolution changes.
  s.hdrTarget.reset();
  s.transparentTarget.reset();
  s.hdr.reset(rhi->newTexture(QRhiTexture::RGBA16F, dimensions, 1,
                              QRhiTexture::RenderTarget));
  s.linearDepth.reset(rhi->newTexture(QRhiTexture::R32F, dimensions, 1,
                                      QRhiTexture::RenderTarget));
  s.depth.reset(rhi->newTexture(QRhiTexture::D32F, dimensions, 1,
                                QRhiTexture::RenderTarget));
  if (!s.hdr->create() || !s.linearDepth->create() || !s.depth->create()) {
    throw Error("render", "Scene HDR target allocation failed");
  }
  QRhiTextureRenderTargetDescription opaque;
  opaque.setColorAttachments({QRhiColorAttachment(s.hdr.get()),
                              QRhiColorAttachment(s.linearDepth.get())});
  opaque.setDepthTexture(s.depth.get());
  s.hdrTarget.reset(rhi->newTextureRenderTarget(opaque));
  if (!s.hdrPass) {
    s.hdrPass.reset(s.hdrTarget->newCompatibleRenderPassDescriptor());
  }
  s.hdrTarget->setRenderPassDescriptor(s.hdrPass.get());

  QRhiTextureRenderTargetDescription transparent(
      QRhiColorAttachment(s.hdr.get()));
  transparent.setDepthTexture(s.depth.get());
  s.transparentTarget.reset(rhi->newTextureRenderTarget(
      transparent,
      QRhiTextureRenderTarget::PreserveColorContents |
          QRhiTextureRenderTarget::PreserveDepthStencilContents));
  if (!s.transparentPass) {
    s.transparentPass.reset(
        s.transparentTarget->newCompatibleRenderPassDescriptor());
  }
  s.transparentTarget->setRenderPassDescriptor(s.transparentPass.get());
  if (!s.hdrTarget->create() || !s.transparentTarget->create()) {
    throw Error("render", "Scene HDR framebuffer allocation failed");
  }
  s.size = dimensions;
}

void ForwardPbrPass3D::invalidateBindings() { state_->bindings.clear(); }

void ForwardPbrPass3D::invalidatePipelinesAndBindings() {
  state_->pipelines.clear();
  state_->bindings.clear();
}

void ForwardPbrPass3D::reset() { state_ = std::make_unique<State>(); }

MaterialUniform3D
ForwardPbrPass3D::buildMaterialUniform(const ModelMaterial &source,
                                       const QMatrix4x4 &model,
                                       bool receiveShadow) {
  MaterialUniform3D result;
  result.model = model;
  result.normal = model.inverted().transposed();
  result.baseColor = source.color;
  result.emissiveNormal = {source.emissive[0] * source.emissiveStrength,
                           source.emissive[1] * source.emissiveStrength,
                           source.emissive[2] * source.emissiveStrength,
                           source.normalScale};
  result.surface = {source.metallic, source.roughness, source.alphaCutoff,
                    source.alphaMode == "BLEND"  ? 2.F
                    : source.alphaMode == "MASK" ? 1.F
                                                 : 0.F};
  result.flags = {source.normalImage >= 0 ? 1.F : 0.F,
                  receiveShadow ? 1.F : 0.F, source.doubleSided ? 1.F : 0.F, 0};
  const auto linearMip = [](const ModelSampler &sampler) {
    return sampler.magFilter == 9729 &&
           (sampler.minFilter == 9985 || sampler.minFilter == 9987);
  };
  result.sampling = {
      source.image >= 0 && linearMip(source.baseColorSampler) ? 1.F : 0.F,
      source.normalImage >= 0 && linearMip(source.normalSampler) ? 1.F : 0.F,
      source.metallicRoughnessImage >= 0 ? 1.F : 0.F,
      source.metallicRoughnessImage >= 0 &&
              linearMip(source.metallicRoughnessSampler)
          ? 1.F
          : 0.F};
  return result;
}

ModelMaterial ForwardPbrPass3D::buildPrimitiveMaterial(
    const schema::NativeGameVisualPrimitive &visual) {
  ModelMaterial result;
  result.metallic = 0;
  result.roughness = .8F;
  if (visual.material.has_value()) {
    const auto &m = *visual.material;
    result.color = parseLinearColor(m.color, static_cast<float>(m.opacity));
    result.metallic = static_cast<float>(m.metalness);
    result.roughness = static_cast<float>(m.roughness);
    if (m.emissive.has_value()) {
      auto c = parseLinearColor(*m.emissive);
      result.emissive = {c[0], c[1], c[2]};
    }
    switch (m.alphaMode) {
    case schema::NativeGameMaterial3DAlphaMode::Blend:
      result.alphaMode = "BLEND";
      break;
    case schema::NativeGameMaterial3DAlphaMode::Mask:
      result.alphaMode = "MASK";
      break;
    case schema::NativeGameMaterial3DAlphaMode::Opaque:
    default:
      result.alphaMode = "OPAQUE";
      break;
    }
    result.alphaCutoff = static_cast<float>(m.alphaCutoff);
  } else {
    for (std::size_t i = 0; i < 4; ++i) {
      result.color[i] = static_cast<float>(visual.color[i]);
    }
  }
  return result;
}

void ForwardPbrPass3D::packLights(
    SceneUniform3D &scene,
    const std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
    const DecalTransforms3D &worldTransforms) {
  for (const auto *entry : orderedEntities) {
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
    const auto index = static_cast<int>(scene.ambientCount[3]);
    if (index >= kMaxSceneLights) {
      throw Error("resource_limit", "Scene light budget exceeded");
    }
    const auto m = worldTransforms.at(entity.id);
    const auto position = m.map(QVector3D());
    const auto direction = m.mapVector({0, 0, 1}).normalized();
    if (dir) {
      scene.lightPositionRange[index] = {position.x(), position.y(),
                                         position.z(), -1.F};
      auto c = parseLinearColor(dir->color);
      scene.lightColorIntensity[index] = {c[0], c[1], c[2],
                                          static_cast<float>(dir->intensity)};
      scene.lightDirectionDecay[index] = {direction.x(), direction.y(),
                                          direction.z(), 2.F};
      scene.lightShadows[index] = {
          -1, 0, static_cast<float>(dir->shadowNormalBias.value_or(0.0)),
          static_cast<float>(dir->shadowBias.value_or(0.0))};
      scene.ambientCount[3] += 1;
    } else if (pt) {
      scene.lightPositionRange[index] = {position.x(), position.y(),
                                         position.z(),
                                         static_cast<float>(pt->range)};
      auto c = parseLinearColor(pt->color);
      scene.lightColorIntensity[index] = {c[0], c[1], c[2],
                                          static_cast<float>(pt->intensity)};
      scene.lightDirectionDecay[index] = {direction.x(), direction.y(),
                                          direction.z(),
                                          static_cast<float>(pt->decay)};
      scene.lightShadows[index] = {
          -1, 0, static_cast<float>(pt->shadowNormalBias.value_or(0.0)),
          static_cast<float>(pt->shadowBias.value_or(0.0))};
      scene.ambientCount[3] += 1;
    }
  }
}

ForwardPbrPassOutput3D
ForwardPbrPass3D::execute(const ForwardPbrPassInput3D &input,
                          QRhiResourceUpdateBatch *&updates) {
  auto &s = *state_;
  QRhiTexture *whiteTex = State::resolveWhiteTexture(input);
  QRhiTexture *envTex =
      input.skyEnvironment ? input.skyEnvironment : whiteTex;
  QRhiTexture *aoTex = input.gtaoTexture ? input.gtaoTexture : whiteTex;
  s.syncSharedResources(input, envTex, aoTex);

  const bool linearDepthNeeded =
      input.effects != nullptr && input.effects->requiresLinearDepth();
  input.cb->beginPass(s.hdrTarget.get(), input.backgroundColor, {1, 0},
                      updates);
  updates = nullptr;
  if (input.sky->backgroundDrawChangesColor(input.backgroundColor) ||
      linearDepthNeeded) {
    input.sky->drawBackground(input.cb);
  }
  std::size_t drawCalls = 0;
  std::size_t triangles = 0;
  for (auto &draw : *input.draws) {
    if (draw.material.surface[3] < 1.5F && !draw.decal && !draw.instanced) {
      s.drawItem(input, draw, false, envTex, aoTex);
      ++drawCalls;
      triangles += (draw.mesh->indexCount ? draw.mesh->indexCount
                                          : draw.mesh->vertexCount) /
                   3;
    }
  }
  if (input.instancedBatches && input.instanceBuffer) {
    for (const auto &batch : *input.instancedBatches) {
      if (batch.instanceCount == 0) {
        continue;
      }
      const auto &rep = (*input.draws)[batch.representativeDraw];
      s.drawInstancedBatch(input, batch, envTex, aoTex);
      ++drawCalls;
      triangles +=
          static_cast<std::size_t>(batch.instanceCount) *
          static_cast<std::size_t>(
              (rep.mesh->indexCount ? rep.mesh->indexCount
                                    : rep.mesh->vertexCount) /
              3);
    }
  }
  for (auto &draw : *input.draws) {
    if (draw.decal) {
      s.drawItem(input, draw, false, envTex, aoTex);
      ++drawCalls;
      triangles += draw.mesh->vertexCount / 3;
    }
  }
  input.cb->endPass();

  auto &transparent = s.transparentScratch;
  transparent.clear();
  for (auto &draw : *input.draws) {
    if (draw.material.surface[3] > 1.5F && !draw.decal) {
      transparent.push_back({draw.depth, &draw, 0});
    }
  }
  for (std::size_t i = 0; i < input.effects->batches().size(); ++i) {
    transparent.push_back({input.effects->batches()[i].depth, nullptr, i});
  }
  std::stable_sort(
      transparent.begin(), transparent.end(),
      [](const auto &a, const auto &b) { return a.depth > b.depth; });
  if (!transparent.empty()) {
    const auto &particleBatches = input.effects->batches();
    input.cb->beginPass(s.transparentTarget.get(), Qt::black, {1, 0});
    for (std::size_t idx = 0; idx < transparent.size(); ++idx) {
      const auto &item = transparent[idx];
      if (item.draw) {
        s.drawItem(input, *item.draw, true, envTex, aoTex);
        ++drawCalls;
        triangles +=
            (item.draw->mesh->indexCount ? item.draw->mesh->indexCount
                                         : item.draw->mesh->vertexCount) /
            3;
      } else {
        const auto &firstBatch = particleBatches[item.particle];
        const int firstVertex = firstBatch.first;
        int vertexCount = firstBatch.count;
        const bool additive = firstBatch.additive;
        while (idx + 1 < transparent.size() &&
               transparent[idx + 1].draw == nullptr) {
          const auto &nextBatch = particleBatches[transparent[idx + 1].particle];
          if (nextBatch.additive != additive ||
              nextBatch.first != firstVertex + vertexCount) {
            break;
          }
          vertexCount += nextBatch.count;
          ++idx;
        }
        input.effects->drawBatchRange(input.cb, firstVertex, vertexCount,
                                      additive);
        ++drawCalls;
        triangles += static_cast<std::size_t>(vertexCount) / 3;
      }
    }
    input.cb->endPass();
  }

  return ForwardPbrPassOutput3D{
      .hdrTexture = s.hdr.get(),
      .linearDepthTexture = s.linearDepth.get(),
      .depthTexture = s.depth.get(),
      .drawCalls = drawCalls,
      .triangles = triangles,
      .pipelineCount = s.pipelines.size(),
  };
}

QRhiTexture *ForwardPbrPass3D::hdrTexture() const { return state_->hdr.get(); }

QRhiTexture *ForwardPbrPass3D::linearDepthTexture() const {
  return state_->linearDepth.get();
}

QRhiTexture *ForwardPbrPass3D::depthTexture() const {
  return state_->depth.get();
}

QRhiRenderPassDescriptor *ForwardPbrPass3D::hdrPassDescriptor() const {
  return state_->hdrPass.get();
}

QRhiRenderPassDescriptor *ForwardPbrPass3D::transparentPassDescriptor() const {
  return state_->transparentPass.get();
}

std::size_t ForwardPbrPass3D::pipelineCount() const {
  return state_->pipelines.size();
}

} // namespace nodetool::game
