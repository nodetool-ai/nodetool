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

} // namespace

struct Prepass3D::State {
  QRhi *rhi = nullptr;
  QSize size;
  int drawStride = 0;
  std::unique_ptr<QRhiBuffer> sceneBuffer;
  std::unique_ptr<QRhiBuffer> drawBuffer;
  std::unique_ptr<QRhiTexture> entityIdTexture;
  std::unique_ptr<QRhiTexture> depthTexture;
  std::unique_ptr<QRhiTextureRenderTarget> target;
  std::unique_ptr<QRhiRenderPassDescriptor> pass;
  std::map<std::string, std::unique_ptr<QRhiShaderResourceBindings>> bindings;
  std::map<std::uint32_t, std::unique_ptr<QRhiGraphicsPipeline>> pipelines;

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

  void ensureTargets(QSize dimensions) {
    if (size == dimensions && entityIdTexture && depthTexture && target &&
        pass) {
      return;
    }
    pipelines.clear();
    bindings.clear();
    target.reset();
    pass.reset();
    entityIdTexture.reset(rhi->newTexture(
        QRhiTexture::R32UI, dimensions, 1,
        QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    depthTexture.reset(rhi->newTexture(QRhiTexture::D32F, dimensions, 1,
                                       QRhiTexture::RenderTarget));
    if (!entityIdTexture->create() || !depthTexture->create()) {
      throw Error("render", "Prepass target texture allocation failed");
    }
    QRhiTextureRenderTargetDescription description{
        QRhiColorAttachment(entityIdTexture.get())};
    description.setDepthTexture(depthTexture.get());
    target.reset(rhi->newTextureRenderTarget(description));
    pass.reset(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    if (!target->create()) {
      throw Error("render", "Prepass framebuffer creation failed");
    }
    size = dimensions;
  }

  QRhiShaderResourceBindings *binding(const PrepassInput3D &input,
                                      const SceneDraw3D &draw) {
    const std::string key = draw.base + ":" +
                            std::to_string(draw.baseSampler.wrapS) + ":" +
                            std::to_string(draw.baseSampler.wrapT) + ":" +
                            std::to_string(draw.baseSampler.minFilter) + ":" +
                            std::to_string(draw.baseSampler.magFilter) +
                            (draw.skinned ? ":skin" : "");
    if (auto found = bindings.find(key); found != bindings.end()) {
      return found->second.get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    QVarLengthArray<QRhiShaderResourceBinding, 4> entries{
        QRhiShaderResourceBinding::uniformBuffer(
            0, QRhiShaderResourceBinding::VertexStage, sceneBuffer.get()),
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            1,
            QRhiShaderResourceBinding::VertexStage |
                QRhiShaderResourceBinding::FragmentStage,
            drawBuffer.get(), sizeof(PrepassDrawUniform)),
        QRhiShaderResourceBinding::sampledTexture(
            2, QRhiShaderResourceBinding::FragmentStage,
            input.textures->at(draw.base).value.get(),
            input.samplers->getOrCreate(rhi, draw.baseSampler))};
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

  QRhiGraphicsPipeline *pipeline(const PrepassInput3D &input,
                                 const SceneDraw3D &draw) {
    const std::uint32_t key =
        (draw.material.flags[2] > .5F ? 1U : 0U) | (draw.mirrored ? 2U : 0U) |
        (draw.skinned ? 4U : 0U);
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
    value->setShaderStages(
        {{QRhiShaderStage::Vertex,
          loadSceneShader(draw.skinned
                              ? ":/game/shaders/entity_id_skinned.vert.qsb"
                              : ":/game/shaders/entity_id.vert.qsb")},
         {QRhiShaderStage::Fragment,
          loadSceneShader(":/game/shaders/entity_id.frag.qsb")}});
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
    } else {
      layout.setBindings({{sizeof(SceneVertex3D)}});
      layout.setAttributes(
          {{0, 0, QRhiVertexInputAttribute::Float3, 0},
           {0, 2, QRhiVertexInputAttribute::Float2, 6 * sizeof(float)},
           {0, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)}});
    }
    value->setVertexInputLayout(layout);
    value->setShaderResourceBindings(binding(input, draw));
    value->setRenderPassDescriptor(pass.get());
    // Integer attachments (R32UI) require blending disabled across all QRhi
    // backends.
    QRhiGraphicsPipeline::TargetBlend colorBlend;
    colorBlend.enable = false;
    value->setTargetBlends({colorBlend});
    if (!value->create()) {
      throw Error("render", "Prepass graphics pipeline creation failed");
    }
    return pipelines.emplace(key, std::move(value)).first->second.get();
  }
};

Prepass3D::Prepass3D() : state_(std::make_unique<State>()) {}
Prepass3D::~Prepass3D() = default;

void Prepass3D::reset() { state_ = std::make_unique<State>(); }

void Prepass3D::invalidateBindings() {
  state_->pipelines.clear();
  state_->bindings.clear();
}

PrepassOutput3D Prepass3D::execute(const PrepassInput3D &input,
                                   QRhiResourceUpdateBatch *&updates) {
  auto &s = *state_;
  s.ensureInitialized(input.rhi);
  s.ensureTargets(input.size);

  std::vector<const SceneDraw3D *> opaqueDraws;
  if (input.draws) {
    opaqueDraws.reserve(input.draws->size());
    for (const auto &draw : *input.draws) {
      if (draw.entityPickId == 0 || draw.decal ||
          draw.material.surface[3] >= 1.5F) {
        continue;
      }
      opaqueDraws.push_back(&draw);
    }
  }

  if (!updates) {
    updates = input.rhi->nextResourceUpdateBatch();
  }
  PrepassSceneUniform sceneUniform;
  sceneUniform.viewProjection = input.viewProjection;
  updates->updateDynamicBuffer(s.sceneBuffer.get(), 0, sizeof(sceneUniform),
                               &sceneUniform);

  if (!opaqueDraws.empty()) {
    QByteArray drawUniforms(static_cast<qsizetype>(opaqueDraws.size()) *
                                static_cast<qsizetype>(s.drawStride),
                            0);
    for (std::size_t i = 0; i < opaqueDraws.size(); ++i) {
      const auto &draw = *opaqueDraws[i];
      PrepassDrawUniform u;
      u.model = draw.material.model;
      const bool alphaMask =
          draw.material.surface[3] > 0.5F && draw.material.surface[3] < 1.5F;
      u.entityInfo = {draw.entityPickId, alphaMask ? 1U : 0U, 0U, 0U};
      u.alphaParams = {draw.material.baseColor[3], draw.material.surface[2],
                       0.F, 0.F};
      std::memcpy(drawUniforms.data() +
                      static_cast<std::ptrdiff_t>(i) *
                          static_cast<std::ptrdiff_t>(s.drawStride),
                  &u, sizeof(u));
    }
    updates->updateDynamicBuffer(s.drawBuffer.get(), 0, drawUniforms.size(),
                                 drawUniforms.constData());
  }

  PrepassOutput3D output;
  output.entityIdTexture = s.entityIdTexture.get();
  output.depthTexture = s.depthTexture.get();

  input.cb->beginPass(s.target.get(), QColor(0, 0, 0, 0), {1.0F, 0}, updates);
  updates = nullptr;
  for (std::size_t i = 0; i < opaqueDraws.size(); ++i) {
    const auto &draw = *opaqueDraws[i];
    input.cb->setGraphicsPipeline(s.pipeline(input, draw));
    input.cb->setViewport(
        {0, 0, float(s.size.width()), float(s.size.height())});
    if (draw.skinned) {
      const QRhiCommandBuffer::DynamicOffset offsets[] = {
          {1, quint32(static_cast<int>(i) * s.drawStride)},
          {kSkinPaletteBinding, draw.skinPaletteOffset}};
      input.cb->setShaderResources(s.binding(input, draw), 2, offsets);
      const QRhiCommandBuffer::VertexInput vertexInputs[] = {
          {draw.mesh->vertices.get(), 0},
          {draw.mesh->skinWeights.get(), 0}};
      input.cb->setVertexInput(0, 2, vertexInputs, draw.mesh->indices.get(), 0,
                               QRhiCommandBuffer::IndexUInt32);
    } else {
      const QRhiCommandBuffer::DynamicOffset offset{
          1, quint32(static_cast<int>(i) * s.drawStride)};
      input.cb->setShaderResources(s.binding(input, draw), 1, &offset);
      const QRhiCommandBuffer::VertexInput vertexInput(
          draw.mesh->vertices.get(), 0);
      input.cb->setVertexInput(0, 1, &vertexInput, draw.mesh->indices.get(), 0,
                               QRhiCommandBuffer::IndexUInt32);
    }
    if (draw.mesh->indexCount) {
      input.cb->drawIndexed(draw.mesh->indexCount);
    } else {
      input.cb->draw(draw.mesh->vertexCount);
    }
    ++output.drawCalls;
    output.triangles += (draw.mesh->indexCount ? draw.mesh->indexCount
                                               : draw.mesh->vertexCount) /
                        3;
  }
  input.cb->endPass();

  if (input.requestReadback) {
    auto &rbState = *s.readbacks;
    std::erase_if(rbState.pending, [](const auto &entry) {
      return !entry || entry->completed;
    });
    if (rbState.pending.size() < State::kMaxPendingReadbacks) {
      auto snapshot = std::make_shared<State::ReadbackSnapshot>();
      snapshot->yUp = input.rhi->isYUpInFramebuffer();
      if (input.entityIdTable) {
        snapshot->entityIdTable = *input.entityIdTable;
      }
      std::weak_ptr<State::ReadbackState> weakState = s.readbacks;
      std::weak_ptr<State::ReadbackSnapshot> weakSnapshot = snapshot;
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
      rb->readBackTexture(QRhiReadbackDescription(s.entityIdTexture.get()),
                          &snapshot->result);
      input.cb->resourceUpdate(rb);
    }
  }
  return output;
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
