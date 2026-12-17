#include "render/Prepass3D.h"
#include <QByteArray>
#include <QColor>
#include <algorithm>
#include <array>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::game {
namespace {

struct alignas(16) PrepassSceneUniform {
  SceneGpuMatrix3D viewProjection;
};
static_assert(sizeof(PrepassSceneUniform) == 64);

struct alignas(16) PrepassDrawUniform {
  SceneGpuMatrix3D model;
  std::array<std::uint32_t, 4> entityInfo{};
  SceneVec4 alphaParams{};
};
static_assert(sizeof(PrepassDrawUniform) == 96);

bool alphaMasked(const SceneDraw3D &draw) {
  return draw.material.surface[3] > 0.5F && draw.material.surface[3] < 1.5F;
}

bool prepassEligible(const SceneDraw3D &draw) {
  return draw.entityPickId != 0 && !draw.decal &&
         draw.material.surface[3] < 1.5F;
}

} // namespace

struct Prepass3D::State {
  // Typed binding key: base texture resource ID, sampler tuple and layout flags.
  struct BindingKey {
    quint64 textureId = 0;
    SceneSamplerKey3D sampler;
    bool skinned = false;
    bool depthOnly = false;
    auto operator<=>(const BindingKey &) const = default;
  };

  // Resources referenced by the bindings. A change drops the bindings.
  struct SharedResources {
    quint64 skinPaletteBufferId = 0;
    quint64 materialBufferId = 0;
    bool operator==(const SharedResources &) const = default;
  };

  QRhi *rhi = nullptr;
  QSize size;
  int drawStride = 0;
  std::unique_ptr<QRhiBuffer> sceneBuffer;
  std::unique_ptr<QRhiBuffer> drawBuffer;
  std::unique_ptr<QRhiTexture> entityIdTexture;
  std::unique_ptr<QRhiTexture> depthTexture;
  // Render-pass descriptors and layout-only SRBs are declared before
  // `pipelines` so pipelines are destroyed first and survive resizes /
  // binding invalidation without dangling pointers.
  // R32UI + D32F target for entity picking.
  std::unique_ptr<QRhiRenderPassDescriptor> pass;
  std::unique_ptr<QRhiTextureRenderTarget> target;
  // D32F-only target for frames that need prepass depth alone.
  std::unique_ptr<QRhiRenderPassDescriptor> depthPass;
  std::unique_ptr<QRhiTextureRenderTarget> depthTarget;
  // Indexed by (depthOnly ? 2 : 0) | (skinned ? 1 : 0).
  std::array<std::unique_ptr<QRhiShaderResourceBindings>, 4> layoutSrbs;
  std::map<BindingKey, std::unique_ptr<QRhiShaderResourceBindings>> bindings;
  std::map<std::uint32_t, std::unique_ptr<QRhiGraphicsPipeline>> pipelines;
  SharedResources boundResources;
  std::vector<const SceneDraw3D *> drawScratch;

  struct ReadbackSnapshot {
    QRhiReadbackResult result;
    bool yUp = false;
    std::vector<std::string> entityIdTable;
    bool completed = false;
  };
  static constexpr std::size_t kMaxPendingReadbacks = 16;

  // Shared ownership is required so QRhiReadbackResult::completed callbacks
  // capture a weak_ptr to ReadbackState and their ReadbackSnapshot without raw
  // pointer lifetime hazards or reference cycles.
  struct ReadbackState {
    QRhi *rhi = nullptr;
    QByteArray completedData;
    QSize completedPixelSize;
    bool completedYUp = false;
    std::vector<std::string> completedEntityIdTable;
    std::vector<std::shared_ptr<ReadbackSnapshot>> pending;

    ReadbackState() = default;
    ReadbackState(const ReadbackState &) = delete;
    ReadbackState &operator=(const ReadbackState &) = delete;
    ReadbackState(ReadbackState &&) = delete;
    ReadbackState &operator=(ReadbackState &&) = delete;

    ~ReadbackState() {
      const bool hasUnfinished = std::any_of(
          pending.begin(), pending.end(),
          [](const auto &entry) { return entry && !entry->completed; });
      if (hasUnfinished && rhi && !rhi->isRecordingFrame()) {
        rhi->finish();
      }
    }
  };
  std::shared_ptr<ReadbackState> readbacks = std::make_shared<ReadbackState>();

  void ensureInitialized(QRhi *device) {
    if (rhi == device && sceneBuffer && drawBuffer) {
      return;
    }
    *this = State{};
    rhi = device;
    readbacks->rhi = device;
    drawStride = rhi->ubufAligned(sizeof(PrepassDrawUniform));
    sceneBuffer.reset(rhi->newBuffer(QRhiBuffer::Dynamic,
                                     QRhiBuffer::UniformBuffer,
                                     sizeof(PrepassSceneUniform)));
    drawBuffer.reset(rhi->newBuffer(QRhiBuffer::Dynamic,
                                    QRhiBuffer::UniformBuffer,
                                    kMaxSceneDraws * drawStride));
    if (!sceneBuffer->create() || !drawBuffer->create()) {
      throw Error("render", "Prepass uniform buffer allocation failed");
    }
  }

  // Size changes recreate only the resolution-dependent textures and
  // framebuffers. Compatible render-pass descriptors, pipelines, and
  // bindings (which reference only buffers and material textures) stay intact.
  void ensureTargets(QSize dimensions, bool withEntityIds) {
    const bool resized = size != dimensions;
    if (resized || !depthTexture) {
      target.reset();
      depthTarget.reset();
      entityIdTexture.reset();
      depthTexture.reset(rhi->newTexture(QRhiTexture::D32F, dimensions, 1,
                                         QRhiTexture::RenderTarget));
      if (!depthTexture->create()) {
        throw Error("render", "Prepass target texture allocation failed");
      }
      size = dimensions;
    }
    if (withEntityIds && !target) {
      entityIdTexture.reset(rhi->newTexture(
          QRhiTexture::R32UI, dimensions, 1,
          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      if (!entityIdTexture->create()) {
        throw Error("render", "Prepass target texture allocation failed");
      }
      QRhiTextureRenderTargetDescription description{
          QRhiColorAttachment(entityIdTexture.get())};
      description.setDepthTexture(depthTexture.get());
      target.reset(rhi->newTextureRenderTarget(description));
      if (!pass) {
        pass.reset(target->newCompatibleRenderPassDescriptor());
      }
      target->setRenderPassDescriptor(pass.get());
      if (!target->create()) {
        throw Error("render", "Prepass framebuffer creation failed");
      }
    }
    if (!withEntityIds && !depthTarget) {
      QRhiTextureRenderTargetDescription description;
      description.setDepthTexture(depthTexture.get());
      depthTarget.reset(rhi->newTextureRenderTarget(description));
      if (!depthPass) {
        depthPass.reset(depthTarget->newCompatibleRenderPassDescriptor());
      }
      depthTarget->setRenderPassDescriptor(depthPass.get());
      if (!depthTarget->create()) {
        throw Error("render", "Prepass framebuffer creation failed");
      }
    }
  }

  QRhiShaderResourceBindings *layoutSrb(bool depthOnly, bool skinned) {
    const std::size_t idx = (depthOnly ? 2U : 0U) | (skinned ? 1U : 0U);
    if (layoutSrbs[idx]) {
      return layoutSrbs[idx].get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    QVarLengthArray<QRhiShaderResourceBinding, 4> entries;
    if (depthOnly) {
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          1,
          QRhiShaderResourceBinding::VertexStage |
              QRhiShaderResourceBinding::FragmentStage,
          nullptr, sizeof(MaterialUniform3D)));
      entries.append(QRhiShaderResourceBinding::uniformBuffer(
          8, QRhiShaderResourceBinding::VertexStage, nullptr));
    } else {
      entries.append(QRhiShaderResourceBinding::uniformBuffer(
          0, QRhiShaderResourceBinding::VertexStage, nullptr));
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          1,
          QRhiShaderResourceBinding::VertexStage |
              QRhiShaderResourceBinding::FragmentStage,
          nullptr, sizeof(PrepassDrawUniform)));
    }
    entries.append(QRhiShaderResourceBinding::sampledTexture(
        2, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr));
    if (skinned) {
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          kSkinPaletteBinding, QRhiShaderResourceBinding::VertexStage, nullptr,
          static_cast<int>(kSkinPaletteBlockBytes)));
    }
    value->setBindings(entries.cbegin(), entries.cend());
    if (!value->create()) {
      throw Error("render", "Prepass layout bindings creation failed");
    }
    layoutSrbs[idx] = std::move(value);
    return layoutSrbs[idx].get();
  }

  // Entity-ID mode binds the prepass scene/draw uniforms (entity_id.*).
  // Depth-only mode reuses the opaque shadow shaders (pbr_shadow.*): binding
  // 1 is the scene material buffer and binding 8 the view-projection.
  QRhiShaderResourceBindings *binding(const PrepassInput3D &input,
                                      const SceneDraw3D &draw, bool depthOnly,
                                      QRhiTexture *fallbackTexture) {
    // Only alpha-masked materials sample the base map, so every other
    // material shares one canonical binding.
    const bool ownBase = alphaMasked(draw) || fallbackTexture == nullptr;
    const ModelSampler fallbackSampler;
    const ModelSampler &sampler = ownBase ? draw.baseSampler : fallbackSampler;
    QRhiTexture *texture = ownBase ? draw.baseTexture : fallbackTexture;
    const BindingKey key{texture ? texture->globalResourceId() : 0,
                         makeSceneSamplerKey(sampler), draw.skinned, depthOnly};
    if (auto found = bindings.find(key); found != bindings.end()) {
      return found->second.get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    QVarLengthArray<QRhiShaderResourceBinding, 4> entries;
    if (depthOnly) {
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          1,
          QRhiShaderResourceBinding::VertexStage |
              QRhiShaderResourceBinding::FragmentStage,
          input.materialBuffer, sizeof(MaterialUniform3D)));
      entries.append(QRhiShaderResourceBinding::uniformBuffer(
          8, QRhiShaderResourceBinding::VertexStage, sceneBuffer.get()));
    } else {
      entries.append(QRhiShaderResourceBinding::uniformBuffer(
          0, QRhiShaderResourceBinding::VertexStage, sceneBuffer.get()));
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          1,
          QRhiShaderResourceBinding::VertexStage |
              QRhiShaderResourceBinding::FragmentStage,
          drawBuffer.get(), sizeof(PrepassDrawUniform)));
    }
    entries.append(QRhiShaderResourceBinding::sampledTexture(
        2, QRhiShaderResourceBinding::FragmentStage, texture,
        input.samplers->getOrCreate(rhi, sampler)));
    if (draw.skinned) {
      if (!input.skinPaletteBuffer) {
        throw Error("render", "Prepass skinned draw missing skin palette");
      }
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          kSkinPaletteBinding, QRhiShaderResourceBinding::VertexStage,
          input.skinPaletteBuffer, static_cast<int>(kSkinPaletteBlockBytes)));
    }
    value->setBindings(entries.cbegin(), entries.cend());
    if (!value->create()) {
      throw Error("render", "Prepass shader bindings creation failed");
    }
    return bindings.emplace(key, std::move(value)).first->second.get();
  }

  // Pipelines take their layout from device-scoped layout-only SRBs, so they
  // outlive binding invalidation and resizes.
  QRhiGraphicsPipeline *pipeline(const SceneDraw3D &draw, bool depthOnly,
                                 bool instanced) {
    const std::uint32_t key =
        (draw.material.flags[2] > .5F ? 1U : 0U) | (draw.mirrored ? 2U : 0U) |
        (draw.skinned ? 4U : 0U) | (depthOnly ? 8U : 0U) |
        (instanced ? 16U : 0U);
    if (auto found = pipelines.find(key); found != pipelines.end()) {
      return found->second.get();
    }
    auto value =
        std::unique_ptr<QRhiGraphicsPipeline>(rhi->newGraphicsPipeline());
    value->setTopology(QRhiGraphicsPipeline::Triangles);
    value->setDepthTest(true);
    value->setDepthWrite(true);
    value->setDepthOp(QRhiGraphicsPipeline::LessOrEqual);
    value->setCullMode((key & 1U) != 0U ? QRhiGraphicsPipeline::None
                                        : QRhiGraphicsPipeline::Back);
    value->setFrontFace(draw.mirrored ? QRhiGraphicsPipeline::CW
                                      : QRhiGraphicsPipeline::CCW);
    const char *vertexShaderPath = nullptr;
    const char *fragmentShaderPath = nullptr;
    if (depthOnly) {
      vertexShaderPath =
          draw.skinned ? ":/game/shaders/pbr_shadow_skinned.vert.qsb"
          : instanced  ? ":/game/shaders/pbr_shadow_instanced.vert.qsb"
                       : ":/game/shaders/pbr_shadow.vert.qsb";
      fragmentShaderPath = ":/game/shaders/pbr_shadow.frag.qsb";
    } else {
      vertexShaderPath =
          draw.skinned ? ":/game/shaders/entity_id_skinned.vert.qsb"
          : instanced  ? ":/game/shaders/entity_id_instanced.vert.qsb"
                       : ":/game/shaders/entity_id.vert.qsb";
      fragmentShaderPath = ":/game/shaders/entity_id.frag.qsb";
    }
    value->setShaderStages(
        {{QRhiShaderStage::Vertex, loadSceneShader(vertexShaderPath)},
         {QRhiShaderStage::Fragment, loadSceneShader(fragmentShaderPath)}});
    const SceneVertexStreams3D streams =
        draw.skinned ? SceneVertexStreams3D::Skinned
        : instanced
            ? (depthOnly ? SceneVertexStreams3D::Instanced
                         : SceneVertexStreams3D::InstancedWithEntityId)
            : SceneVertexStreams3D::Static;
    value->setVertexInputLayout(makeSceneVertexLayout(streams, false));
    value->setShaderResourceBindings(layoutSrb(depthOnly, draw.skinned));
    value->setRenderPassDescriptor(depthOnly ? depthPass.get() : pass.get());
    if (!depthOnly) {
      // Integer attachments (R32UI) require blending disabled across all
      // QRhi backends.
      value->setTargetBlends({makeOpaqueTargetBlend()});
    }
    if (!value->create()) {
      throw Error("render", "Prepass graphics pipeline creation failed");
    }
    return pipelines.emplace(key, std::move(value)).first->second.get();
  }

  void syncSharedResources(const PrepassInput3D &input) {
    const SharedResources shared{
        input.skinPaletteBuffer ? input.skinPaletteBuffer->globalResourceId()
                                : 0,
        input.materialBuffer ? input.materialBuffer->globalResourceId() : 0};
    if (shared != boundResources) {
      bindings.clear();
      boundResources = shared;
    }
  }

  static QRhiTexture *resolveFallbackTexture(const PrepassInput3D &input) {
    return input.whiteTexture;
  }

  static std::size_t triangleCount(const SceneDraw3D &draw) {
    return static_cast<std::size_t>(
        (draw.mesh->indexCount ? draw.mesh->indexCount
                               : draw.mesh->vertexCount) /
        3);
  }

  void drawMesh(const PrepassInput3D &input, const SceneDraw3D &draw,
                quint32 instances) {
    if (draw.mesh->indexCount) {
      input.cb->drawIndexed(static_cast<quint32>(draw.mesh->indexCount),
                            instances, 0, 0, 0);
    } else {
      input.cb->draw(static_cast<quint32>(draw.mesh->vertexCount), instances,
                     0, 0);
    }
  }

  void bindStatic(const PrepassInput3D &input, const SceneDraw3D &draw,
                  QRhiShaderResourceBindings *srb, quint32 uniformOffset) {
    if (draw.skinned) {
      const QRhiCommandBuffer::DynamicOffset offsets[] = {
          {1, uniformOffset}, {kSkinPaletteBinding, draw.skinPaletteOffset}};
      input.cb->setShaderResources(srb, 2, offsets);
      const QRhiCommandBuffer::VertexInput vertexInputs[] = {
          {draw.mesh->vertices.get(), 0}, {draw.mesh->skinWeights.get(), 0}};
      input.cb->setVertexInput(0, 2, vertexInputs, draw.mesh->indices.get(), 0,
                               QRhiCommandBuffer::IndexUInt32);
    } else {
      const QRhiCommandBuffer::DynamicOffset offset{1, uniformOffset};
      input.cb->setShaderResources(srb, 1, &offset);
      const QRhiCommandBuffer::VertexInput vertexInput(
          draw.mesh->vertices.get(), 0);
      input.cb->setVertexInput(0, 1, &vertexInput, draw.mesh->indices.get(), 0,
                               QRhiCommandBuffer::IndexUInt32);
    }
  }

  // Depth-only mode: per-draw model matrices and alpha parameters come from
  // the scene material buffer, and instanced batches are drawn instanced.
  void executeDepthOnly(const PrepassInput3D &input, PrepassOutput3D &output) {
    const QRhiViewport viewport(0, 0, float(size.width()),
                                float(size.height()));
    QRhiTexture *fallbackTexture = resolveFallbackTexture(input);
    for (const auto &draw : *input.draws) {
      if (draw.instanced || !prepassEligible(draw)) {
        continue;
      }
      auto *srb = binding(input, draw, true, fallbackTexture);
      input.cb->setGraphicsPipeline(pipeline(draw, true, false));
      input.cb->setViewport(viewport);
      bindStatic(input, draw, srb,
                 quint32(draw.uniform * input.materialStride));
      drawMesh(input, draw, 1);
      ++output.drawCalls;
      output.triangles += triangleCount(draw);
    }
    if (!input.instancedBatches) {
      return;
    }
    for (const auto &batch : *input.instancedBatches) {
      if (batch.instanceCount == 0) {
        continue;
      }
      const auto &draw = (*input.draws)[batch.representativeDraw];
      auto *srb = binding(input, draw, true, fallbackTexture);
      input.cb->setGraphicsPipeline(pipeline(draw, true, true));
      input.cb->setViewport(viewport);
      const QRhiCommandBuffer::DynamicOffset offset{
          1, quint32(draw.uniform * input.materialStride)};
      input.cb->setShaderResources(srb, 1, &offset);
      // The batch byte offset keeps firstInstance at 0 on every backend.
      const QRhiCommandBuffer::VertexInput vertexInputs[] = {
          {draw.mesh->vertices.get(), 0},
          {input.instanceBuffer, batch.instanceOffsetBytes}};
      input.cb->setVertexInput(0, 2, vertexInputs, draw.mesh->indices.get(), 0,
                               QRhiCommandBuffer::IndexUInt32);
      drawMesh(input, draw, batch.instanceCount);
      ++output.drawCalls;
      output.triangles +=
          static_cast<std::size_t>(batch.instanceCount) * triangleCount(draw);
    }
  }

  void executeEntityIds(const PrepassInput3D &input,
                        QRhiResourceUpdateBatch *updates,
                        PrepassOutput3D &output) {
    drawScratch.clear();
    const bool useInstancing =
        input.draws != nullptr && input.instanceBuffer != nullptr &&
        input.instancedBatches != nullptr && !input.instancedBatches->empty() &&
        std::none_of(input.draws->begin(), input.draws->end(),
                     [](const auto &draw) {
                       return draw.instanced && !prepassEligible(draw);
                     });
    std::size_t nonInstancedCount = 0;
    if (input.draws) {
      for (const auto &draw : *input.draws) {
        if (useInstancing && draw.instanced) {
          continue;
        }
        if (prepassEligible(draw)) {
          drawScratch.push_back(&draw);
        }
      }
      nonInstancedCount = drawScratch.size();
      if (useInstancing) {
        for (const auto &batch : *input.instancedBatches) {
          if (batch.instanceCount == 0) {
            continue;
          }
          drawScratch.push_back(&(*input.draws)[batch.representativeDraw]);
        }
      }
    }
    if (!drawScratch.empty()) {
      QByteArray drawUniforms(static_cast<qsizetype>(drawScratch.size()) *
                                  static_cast<qsizetype>(drawStride),
                              0);
      for (std::size_t i = 0; i < drawScratch.size(); ++i) {
        const auto &draw = *drawScratch[i];
        PrepassDrawUniform u;
        u.model = draw.material.model;
        u.entityInfo = {draw.entityPickId, alphaMasked(draw) ? 1U : 0U, 0U, 0U};
        u.alphaParams = {draw.material.baseColor[3], draw.material.surface[2],
                         0.F, 0.F};
        std::memcpy(drawUniforms.data() +
                        static_cast<std::ptrdiff_t>(i) *
                            static_cast<std::ptrdiff_t>(drawStride),
                    &u, sizeof(u));
      }
      updates->updateDynamicBuffer(drawBuffer.get(), 0, drawUniforms.size(),
                                   drawUniforms.constData());
    }
    input.cb->beginPass(target.get(), QColor(0, 0, 0, 0), {1.0F, 0}, updates);
    const QRhiViewport viewport(0, 0, float(size.width()),
                                float(size.height()));
    QRhiTexture *fallbackTexture = resolveFallbackTexture(input);
    for (std::size_t i = 0; i < nonInstancedCount; ++i) {
      const auto &draw = *drawScratch[i];
      auto *srb = binding(input, draw, false, fallbackTexture);
      input.cb->setGraphicsPipeline(pipeline(draw, false, false));
      input.cb->setViewport(viewport);
      bindStatic(input, draw, srb,
                 quint32(static_cast<int>(i) * drawStride));
      drawMesh(input, draw, 1);
      ++output.drawCalls;
      output.triangles += triangleCount(draw);
    }
    if (useInstancing) {
      std::size_t uniformSlot = nonInstancedCount;
      for (const auto &batch : *input.instancedBatches) {
        if (batch.instanceCount == 0) {
          continue;
        }
        const auto &draw = (*input.draws)[batch.representativeDraw];
        auto *srb = binding(input, draw, false, fallbackTexture);
        input.cb->setGraphicsPipeline(pipeline(draw, false, true));
        input.cb->setViewport(viewport);
        const QRhiCommandBuffer::DynamicOffset offset{
            1, quint32(static_cast<int>(uniformSlot++) * drawStride)};
        input.cb->setShaderResources(srb, 1, &offset);
        // The batch byte offset keeps firstInstance at 0 on every backend.
        const QRhiCommandBuffer::VertexInput vertexInputs[] = {
            {draw.mesh->vertices.get(), 0},
            {input.instanceBuffer, batch.instanceOffsetBytes}};
        input.cb->setVertexInput(0, 2, vertexInputs, draw.mesh->indices.get(),
                                 0, QRhiCommandBuffer::IndexUInt32);
        drawMesh(input, draw, batch.instanceCount);
        ++output.drawCalls;
        output.triangles +=
            static_cast<std::size_t>(batch.instanceCount) * triangleCount(draw);
      }
    }
    input.cb->endPass();
  }

  void queueReadback(const PrepassInput3D &input) {
    auto &rbState = *readbacks;
    std::erase_if(rbState.pending, [](const auto &entry) {
      return !entry || entry->completed;
    });
    if (rbState.pending.size() >= kMaxPendingReadbacks) {
      return;
    }
    auto snapshot = std::make_shared<ReadbackSnapshot>();
    snapshot->yUp = input.rhi->isYUpInFramebuffer();
    if (input.entityIdTable) {
      snapshot->entityIdTable = *input.entityIdTable;
    }
    std::weak_ptr<ReadbackState> weakState = readbacks;
    std::weak_ptr<ReadbackSnapshot> weakSnapshot = snapshot;
    snapshot->result.completed = [weakState, weakSnapshot]() {
      auto snap = weakSnapshot.lock();
      if (!snap || snap->completed) {
        return;
      }
      snap->completed = true;
      if (auto st = weakState.lock()) {
        st->completedData = snap->result.data;
        st->completedPixelSize = snap->result.pixelSize;
        st->completedYUp = snap->yUp;
        st->completedEntityIdTable = std::move(snap->entityIdTable);
      }
    };
    rbState.pending.push_back(snapshot);
    auto *rb = input.rhi->nextResourceUpdateBatch();
    rb->readBackTexture(QRhiReadbackDescription(entityIdTexture.get()),
                        &snapshot->result);
    input.cb->resourceUpdate(rb);
  }
};

Prepass3D::Prepass3D() : state_(std::make_unique<State>()) {}
Prepass3D::~Prepass3D() = default;

void Prepass3D::reset() { state_ = std::make_unique<State>(); }

void Prepass3D::invalidateBindings() { state_->bindings.clear(); }

PrepassOutput3D Prepass3D::execute(const PrepassInput3D &input,
                                   QRhiResourceUpdateBatch *&updates) {
  auto &s = *state_;
  s.ensureInitialized(input.rhi);
  // Depth-only mode needs the scene materials; instanced batch members must
  // all be prepass-eligible so batches cover exactly the entity-ID draw set.
  bool depthOnly = !input.writeEntityIds && input.materialBuffer != nullptr &&
                   input.materialStride > 0 && input.draws != nullptr;
  if (depthOnly) {
    depthOnly = std::none_of(
        input.draws->begin(), input.draws->end(), [&](const auto &draw) {
          return draw.instanced &&
                 (!prepassEligible(draw) || !input.instancedBatches ||
                  !input.instanceBuffer);
        });
  }
  s.ensureTargets(input.size, !depthOnly);
  s.syncSharedResources(input);

  if (!updates) {
    updates = input.rhi->nextResourceUpdateBatch();
  }
  PrepassSceneUniform sceneUniform;
  sceneUniform.viewProjection = input.viewProjection;
  updates->updateDynamicBuffer(s.sceneBuffer.get(), 0, sizeof(sceneUniform),
                               &sceneUniform);

  PrepassOutput3D output;
  output.depthTexture = s.depthTexture.get();
  if (depthOnly) {
    input.cb->beginPass(s.depthTarget.get(), QColor(0, 0, 0, 0), {1.0F, 0},
                        updates);
    updates = nullptr;
    s.executeDepthOnly(input, output);
    input.cb->endPass();
    return output;
  }

  output.entityIdTexture = s.entityIdTexture.get();
  s.executeEntityIds(input, updates, output);
  updates = nullptr;
  if (input.requestReadback) {
    s.queueReadback(input);
  }
  return output;
}

std::optional<QRhiReadbackDescription>
Prepass3D::pointReadback(int pixelX, int pixelY, bool yUpInFramebuffer) const {
  const auto *texture = state_->entityIdTexture.get();
  if (!texture) {
    return std::nullopt;
  }
  const QSize pixels = texture->pixelSize();
  if (pixelX < 0 || pixelY < 0 || pixelX >= pixels.width() ||
      pixelY >= pixels.height()) {
    return std::nullopt;
  }
  QRhiReadbackDescription description(state_->entityIdTexture.get());
  description.setRect(
      QRect(pixelX, yUpInFramebuffer ? pixels.height() - 1 - pixelY : pixelY,
            1, 1));
  return description;
}

std::uint32_t Prepass3D::readEntityIndex(int pixelX, int pixelY) const {
  const auto &rbState = *state_->readbacks;
  if (rbState.completedData.isEmpty()) {
    return 0;
  }
  const int width = rbState.completedPixelSize.width();
  const int height = rbState.completedPixelSize.height();
  if (width <= 0 || height <= 0 || pixelX < 0 || pixelY < 0 ||
      pixelX >= width || pixelY >= height) {
    return 0;
  }
  const int texY = rbState.completedYUp ? (height - 1 - pixelY) : pixelY;
  const std::size_t totalBytes =
      static_cast<std::size_t>(rbState.completedData.size());
  const std::size_t rowBytes = totalBytes / static_cast<std::size_t>(height);
  const std::size_t offset =
      static_cast<std::size_t>(texY) * rowBytes +
      static_cast<std::size_t>(pixelX) * sizeof(std::uint32_t);
  if (offset + sizeof(std::uint32_t) > totalBytes) {
    return 0;
  }
  std::uint32_t value = 0;
  std::memcpy(&value, rbState.completedData.constData() + offset,
              sizeof(std::uint32_t));
  return value;
}

std::optional<std::string> Prepass3D::pickEntityId(int pixelX,
                                                   int pixelY) const {
  const std::uint32_t index = readEntityIndex(pixelX, pixelY);
  const auto &table = state_->readbacks->completedEntityIdTable;
  if (index == 0 || index >= table.size()) {
    return std::nullopt;
  }
  return table[index];
}

QRhiTexture *Prepass3D::entityIdTexture() const {
  return state_->entityIdTexture.get();
}

QRhiTexture *Prepass3D::depthTexture() const {
  return state_->depthTexture.get();
}

bool Prepass3D::hasReadbackData() const {
  return !state_->readbacks->completedData.isEmpty();
}

std::size_t Prepass3D::pipelineCount() const {
  return state_->pipelines.size();
}

} // namespace nodetool::game
