#include "render/ShadowPass3D.h"
#include <QByteArray>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <map>
#include <vector>

namespace nodetool::game {
namespace {

// World-space axis-aligned bounds. `valid` is false for geometry whose
// extent is unknown, which is then never culled.
struct ShadowBounds {
  std::array<float, 3> min{};
  std::array<float, 3> max{};
  bool valid = false;
};

bool alphaMasked(const SceneDraw3D &draw) {
  return draw.material.surface[3] > .5F && draw.material.surface[3] < 1.5F;
}

// Bounds of the local box [lo, hi] under an affine column-major matrix.
ShadowBounds transformBounds(const std::array<float, 16> &m, const QVector3D &lo,
                             const QVector3D &hi) {
  ShadowBounds result;
  if (!(lo.x() <= hi.x() && lo.y() <= hi.y() && lo.z() <= hi.z())) {
    return result;
  }
  for (int row = 0; row < 3; ++row) {
    float minimum = m[12 + row];
    float maximum = minimum;
    for (int column = 0; column < 3; ++column) {
      const float factor = m[column * 4 + row];
      const float a = factor * lo[column];
      const float b = factor * hi[column];
      minimum += std::min(a, b);
      maximum += std::max(a, b);
    }
    result.min[row] = minimum;
    result.max[row] = maximum;
  }
  result.valid = std::isfinite(result.min[0]) && std::isfinite(result.min[1]) &&
                 std::isfinite(result.min[2]) && std::isfinite(result.max[0]) &&
                 std::isfinite(result.max[1]) && std::isfinite(result.max[2]);
  return result;
}

void merge(ShadowBounds &into, const ShadowBounds &other) {
  if (!other.valid) {
    into.valid = false;
    return;
  }
  for (int axis = 0; axis < 3; ++axis) {
    into.min[axis] = std::min(into.min[axis], other.min[axis]);
    into.max[axis] = std::max(into.max[axis], other.max[axis]);
  }
}

// True when every corner of the box lies strictly outside one clip plane of
// the target's light-space volume (standard OpenGL [-w, w] clip cube before
// backend clip-space correction), so the rasterizer would emit no fragment.
// The margin keeps boxes that merely touch a plane.
bool outsideClipVolume(const std::array<float, 16> &m,
                       const ShadowBounds &box) {
  std::array<int, 6> outside{};
  for (int corner = 0; corner < 8; ++corner) {
    const float x = (corner & 1) != 0 ? box.max[0] : box.min[0];
    const float y = (corner & 2) != 0 ? box.max[1] : box.min[1];
    const float z = (corner & 4) != 0 ? box.max[2] : box.min[2];
    const float cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const float cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const float cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const float cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    const float margin = 1e-4F * (std::abs(cw) + 1.F);
    outside[0] += cx - cw > margin ? 1 : 0;
    outside[1] += -cx - cw > margin ? 1 : 0;
    outside[2] += cy - cw > margin ? 1 : 0;
    outside[3] += -cy - cw > margin ? 1 : 0;
    outside[4] += cz - cw > margin ? 1 : 0;
    outside[5] += -cz - cw > margin ? 1 : 0;
  }
  return std::ranges::any_of(outside, [](int count) { return count == 8; });
}

std::array<float, 16> columnMajor(const QMatrix4x4 &matrix) {
  std::array<float, 16> result{};
  std::copy_n(matrix.constData(), 16, result.begin());
  return result;
}

} // namespace

struct ShadowPass3D::State {
  struct ShadowTarget {
    std::unique_ptr<QRhiTextureRenderTarget> target;
    std::array<float, 16> matrix{};
    int uniform = 0;
  };

  // Typed binding key: base texture resource ID, sampler tuple, skin palette.
  struct BindingKey {
    quint64 textureId = 0;
    SceneSamplerKey3D sampler;
    bool skinned = false;
    auto operator<=>(const BindingKey &) const = default;
  };

  // One caster submission resolved once per frame and replayed per target.
  struct Item {
    const SceneDraw3D *draw = nullptr;
    QRhiGraphicsPipeline *pipeline = nullptr;
    QRhiShaderResourceBindings *bindings = nullptr;
    ShadowBounds bounds;
    quint32 instanceOffsetBytes = 0;
    quint32 instanceCount = 0;
    bool instanced = false;
  };

  // Resources referenced by every shadow SRB. A change drops the bindings.
  struct SharedResources {
    quint64 materialBufferId = 0;
    quint64 skinPaletteBufferId = 0;
    bool operator==(const SharedResources &) const = default;
  };

  QRhi *rhi = nullptr;
  std::unique_ptr<QRhiBuffer> passBuffer;
  int passStride = 0;
  std::unique_ptr<QRhiTexture> directionalDepth;
  std::unique_ptr<QRhiTexture> pointDepth;
  // Every shadow target is a single D32F layer, so one descriptor and two
  // layout-only SRBs serve all pipelines across resizes and binding clears.
  // Declared before directionalTargets/pointTargets so render targets are
  // destroyed before the render pass descriptor they reference.
  std::unique_ptr<QRhiRenderPassDescriptor> shadowPass;
  std::vector<ShadowTarget> directionalTargets;
  std::vector<ShadowTarget> pointTargets;
  std::unique_ptr<QRhiShaderResourceBindings> layoutStatic;
  std::unique_ptr<QRhiShaderResourceBindings> layoutSkinned;
  std::map<BindingKey, std::unique_ptr<QRhiShaderResourceBindings>>
      shadowBindings;
  std::map<std::uint32_t, std::unique_ptr<QRhiGraphicsPipeline>>
      shadowPipelines;
  SharedResources boundResources;
  int directionalSize = 1;
  int pointSize = 1;
  std::vector<QMatrix4x4> shadowMatrices;
  std::vector<Item> items;

  // Reallocates one shadow class. An inactive class keeps a 1x1 single-layer
  // placeholder so the forward pass always has a valid array to sample.
  bool ensureClass(std::unique_ptr<QRhiTexture> &texture,
                   std::vector<ShadowTarget> &targets, int &currentSize,
                   int count, int requestedSize) {
    const int size = count > 0 ? requestedSize : 1;
    if (texture && static_cast<int>(targets.size()) == count &&
        currentSize == size) {
      return false;
    }
    targets.clear();
    texture.reset(rhi->newTextureArray(QRhiTexture::D32F, std::max(1, count),
                                       {size, size}, 1,
                                       QRhiTexture::RenderTarget));
    if (!texture->create()) {
      throw Error("render", "Scene shadow arrays allocation failed");
    }
    currentSize = size;
    for (int layer = 0; layer < count; ++layer) {
      QRhiTextureRenderTargetDescription description;
      description.setDepthTexture(texture.get());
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
    return true;
  }

  bool ensureTargets(int directionalCount, int pointCount, int mapSize) {
    const bool directional = ensureClass(directionalDepth, directionalTargets,
                                         directionalSize, directionalCount,
                                         mapSize);
    const bool point = ensureClass(pointDepth, pointTargets, pointSize,
                                   pointCount, std::min(1024, mapSize));
    return directional || point;
  }

  QRhiShaderResourceBindings *layoutSrb(bool skinned) {
    auto &slot = skinned ? layoutSkinned : layoutStatic;
    if (slot) {
      return slot.get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    QVarLengthArray<QRhiShaderResourceBinding, 4> entries{
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            1,
            QRhiShaderResourceBinding::VertexStage |
                QRhiShaderResourceBinding::FragmentStage,
            nullptr, sizeof(MaterialUniform3D)),
        QRhiShaderResourceBinding::sampledTexture(
            2, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            8, QRhiShaderResourceBinding::VertexStage, nullptr, 64)};
    if (skinned) {
      entries.append(QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
          kSkinPaletteBinding, QRhiShaderResourceBinding::VertexStage, nullptr,
          static_cast<int>(kSkinPaletteBlockBytes)));
    }
    value->setBindings(entries.cbegin(), entries.cend());
    if (!value->create()) {
      throw Error("render", "Scene shadow layout bindings creation failed");
    }
    slot = std::move(value);
    return slot.get();
  }

  QRhiShaderResourceBindings *
  shadowBinding(const ShadowPassExecuteInput3D &input, const SceneDraw3D &draw,
                QRhiTexture *fallbackTexture) {
    // Only alpha-masked materials sample the base map, so every other
    // material shares one canonical binding.
    const bool masked = alphaMasked(draw) || fallbackTexture == nullptr;
    const ModelSampler fallbackSampler;
    const ModelSampler &sampler = masked ? draw.baseSampler : fallbackSampler;
    QRhiTexture *texture = masked ? draw.baseTexture : fallbackTexture;
    const BindingKey key{texture ? texture->globalResourceId() : 0,
                         makeSceneSamplerKey(sampler), draw.skinned};
    if (auto found = shadowBindings.find(key); found != shadowBindings.end()) {
      return found->second.get();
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
            2, QRhiShaderResourceBinding::FragmentStage, texture,
            input.samplers->getOrCreate(rhi, sampler)),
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

  // Pipelines take their layout from device-scoped layout-only SRBs, so they
  // outlive binding invalidation and shadow array reallocation.
  QRhiGraphicsPipeline *shadowPipeline(const SceneDraw3D &draw,
                                       bool instanced) {
    const std::uint32_t key =
        (draw.material.flags[2] > .5F ? 1U : 0U) | (draw.mirrored ? 2U : 0U) |
        (draw.skinned ? 4U : 0U) | (instanced ? 8U : 0U);
    if (auto found = shadowPipelines.find(key);
        found != shadowPipelines.end()) {
      return found->second.get();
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
    value->setVertexInputLayout(makeSceneVertexLayout(
        draw.skinned ? SceneVertexStreams3D::Skinned
                     : (instanced ? SceneVertexStreams3D::Instanced
                                  : SceneVertexStreams3D::Static),
        false));
    value->setShaderResourceBindings(layoutSrb(draw.skinned));
    value->setRenderPassDescriptor(shadowPass.get());
    if (!value->create()) {
      throw Error("render", "Scene shadow pipeline creation failed");
    }
    return shadowPipelines.emplace(key, std::move(value)).first->second.get();
  }

  void buildItems(const ShadowPassExecuteInput3D &input) {
    items.clear();
    const SharedResources shared{
        input.materialBuffer ? input.materialBuffer->globalResourceId() : 0,
        input.skinPaletteBuffer ? input.skinPaletteBuffer->globalResourceId()
                                : 0};
    if (shared != boundResources) {
      shadowBindings.clear();
      boundResources = shared;
    }
    QRhiTexture *fallbackTexture = input.whiteTexture;
    for (const auto &draw : *input.draws) {
      if (!draw.cast || draw.decal || draw.instanced) {
        continue;
      }
      Item item;
      item.draw = &draw;
      item.bindings = shadowBinding(input, draw, fallbackTexture);
      item.pipeline = shadowPipeline(draw, false);
      // Skinned vertices move away from the bind-pose bounds.
      if (!draw.skinned) {
        item.bounds = transformBounds(draw.material.model.values,
                                      draw.mesh->boundsMin, draw.mesh->boundsMax);
      }
      items.push_back(item);
    }
    if (!input.instancedBatches || !input.instanceBuffer) {
      return;
    }
    for (const auto &batch : *input.instancedBatches) {
      if (batch.castInstanceCount == 0) {
        continue;
      }
      const auto &draw = (*input.draws)[batch.representativeDraw];
      Item item;
      item.draw = &draw;
      item.bindings = shadowBinding(input, draw, fallbackTexture);
      item.pipeline = shadowPipeline(draw, true);
      item.instanced = true;
      item.instanceOffsetBytes = batch.instanceOffsetBytes;
      item.instanceCount = batch.castInstanceCount;
      const std::size_t first =
          batch.instanceOffsetBytes / sizeof(SceneInstanceData3D);
      if (input.instanceData &&
          first + batch.castInstanceCount <= input.instanceData->size()) {
        for (quint32 i = 0; i < batch.castInstanceCount; ++i) {
          const auto bounds = transformBounds(
              (*input.instanceData)[first + i].model.values,
              draw.mesh->boundsMin, draw.mesh->boundsMax);
          if (i == 0) {
            item.bounds = bounds;
          } else {
            merge(item.bounds, bounds);
          }
          if (!item.bounds.valid) {
            break;
          }
        }
      }
      items.push_back(item);
    }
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
  state_->items.clear();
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
  // Profile policy can drop point-light shadow maps; the lights keep their
  // packed indices and illumination.
  const auto pointCastsShadow = [&](const schema::NativeGameLight3DPoint &pt) {
    return input.localPointShadowsEnabled && pt.castShadow.value_or(false);
  };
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
      if (!pointCastsShadow(*pt)) {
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
  const auto append = [&](QMatrix4x4 lightViewProj, int layer, bool point,
                          float bias) {
    const QMatrix4x4 matrix = s.rhi->clipSpaceCorrMatrix() * lightViewProj;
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
    target.matrix = columnMajor(lightViewProj);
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
    const bool castsShadow = dir ? dir->castShadow : pointCastsShadow(*pt);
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
        append(perspective * look, pointLayer++, true, bias);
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
        append(ortho * look, directionalLayer++, false, bias);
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
  s.buildItems(input);
  for (auto *targets : {&s.directionalTargets, &s.pointTargets}) {
    for (auto &target : *targets) {
      input.cb->beginPass(target.target.get(), Qt::black, {1, 0}, updates);
      updates = nullptr;
      const auto dimensions = target.target->pixelSize();
      const QRhiViewport viewport(0, 0, float(dimensions.width()),
                                  float(dimensions.height()));
      const auto passOffset = quint32(target.uniform * s.passStride);
      for (const auto &item : s.items) {
        if (item.bounds.valid &&
            outsideClipVolume(target.matrix, item.bounds)) {
          continue;
        }
        const auto &draw = *item.draw;
        input.cb->setGraphicsPipeline(item.pipeline);
        input.cb->setViewport(viewport);
        const auto materialOffset = quint32(draw.uniform * input.materialStride);
        if (draw.skinned) {
          const QRhiCommandBuffer::DynamicOffset offsets[] = {
              {1, materialOffset},
              {8, passOffset},
              {kSkinPaletteBinding, draw.skinPaletteOffset}};
          input.cb->setShaderResources(item.bindings, 3, offsets);
          const QRhiCommandBuffer::VertexInput vertexInputs[] = {
              {draw.mesh->vertices.get(), 0},
              {draw.mesh->skinWeights.get(), 0}};
          input.cb->setVertexInput(0, 2, vertexInputs, draw.mesh->indices.get(),
                                   0, QRhiCommandBuffer::IndexUInt32);
        } else {
          const QRhiCommandBuffer::DynamicOffset offsets[] = {
              {1, materialOffset}, {8, passOffset}};
          input.cb->setShaderResources(item.bindings, 2, offsets);
          if (item.instanced) {
            // The batch byte offset keeps firstInstance at 0 on every backend.
            const QRhiCommandBuffer::VertexInput vertexInputs[] = {
                {draw.mesh->vertices.get(), 0},
                {input.instanceBuffer, item.instanceOffsetBytes}};
            input.cb->setVertexInput(0, 2, vertexInputs,
                                     draw.mesh->indices.get(), 0,
                                     QRhiCommandBuffer::IndexUInt32);
          } else {
            const QRhiCommandBuffer::VertexInput vertexInput(
                draw.mesh->vertices.get(), 0);
            input.cb->setVertexInput(0, 1, &vertexInput,
                                     draw.mesh->indices.get(), 0,
                                     QRhiCommandBuffer::IndexUInt32);
          }
        }
        const quint32 instances = item.instanced ? item.instanceCount : 1;
        if (draw.mesh->indexCount) {
          input.cb->drawIndexed(static_cast<quint32>(draw.mesh->indexCount),
                                instances, 0, 0, 0);
        } else {
          input.cb->draw(static_cast<quint32>(draw.mesh->vertexCount),
                         instances, 0, 0);
        }
        ++result.drawCalls;
        result.triangles +=
            static_cast<std::size_t>(instances) *
            static_cast<std::size_t>((draw.mesh->indexCount
                                          ? draw.mesh->indexCount
                                          : draw.mesh->vertexCount) /
                                     3);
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
