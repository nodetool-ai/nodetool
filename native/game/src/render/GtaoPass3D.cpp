#include "render/GtaoPass3D.h"
#include <QColor>
#include <algorithm>
#include <cmath>
#include <numbers>

namespace nodetool::game {
namespace {

struct alignas(16) GtaoUniform {
  SceneGpuMatrix3D correction;
  SceneVec4 resolution{};
  SceneVec4 proj{};
  SceneVec4 settings{};
  SceneVec4 backend{};
};
static_assert(sizeof(GtaoUniform) == 128);

QSize clampGtaoTargetSize(QSize requested, std::size_t bytesPerPixel) {
  int w = std::max(1, requested.width());
  int h = std::max(1, requested.height());
  const int maxDim = std::max(w, h);
  if (maxDim > GtaoPass3D::kMaxTargetDimension) {
    const double scale =
        static_cast<double>(GtaoPass3D::kMaxTargetDimension) / maxDim;
    w = std::max(1, static_cast<int>(std::floor(w * scale)));
    h = std::max(1, static_cast<int>(std::floor(h * scale)));
  }
  const std::size_t twoTargetsBytes =
      2ULL * static_cast<std::size_t>(w) * static_cast<std::size_t>(h) *
      bytesPerPixel;
  if (twoTargetsBytes > GtaoPass3D::kMaxTargetBytes) {
    const double scale = std::sqrt(
        static_cast<double>(GtaoPass3D::kMaxTargetBytes) /
        static_cast<double>(twoTargetsBytes));
    w = std::max(1, static_cast<int>(std::floor(w * scale)));
    h = std::max(1, static_cast<int>(std::floor(h * scale)));
  }
  return QSize(w, h);
}

} // namespace

struct GtaoPass3D::State {
  QRhi *rhi = nullptr;
  QSize targetSize;
  QRhiTexture::Format aoFormat = QRhiTexture::R8;
  std::size_t bytesPerPixel = 1;
  std::size_t allocatedBytes = 0;

  std::unique_ptr<QRhiBuffer> uniformBuffer;
  std::unique_ptr<QRhiSampler> depthSampler;
  std::unique_ptr<QRhiSampler> aoSampler;
  // Layout-only SRBs and compatible render-pass descriptors outlive resizes
  // and binding invalidations, and are declared before pipelines so pipelines
  // are destroyed first.
  std::unique_ptr<QRhiShaderResourceBindings> gtaoLayoutSrb;
  std::unique_ptr<QRhiShaderResourceBindings> denoiseLayoutSrb;
  std::unique_ptr<QRhiRenderPassDescriptor> rawPass;
  std::unique_ptr<QRhiRenderPassDescriptor> denoisePass;

  std::unique_ptr<QRhiTexture> rawAoTexture;
  std::unique_ptr<QRhiTexture> denoisedAoTexture;
  std::unique_ptr<QRhiTextureRenderTarget> rawTarget;
  std::unique_ptr<QRhiTextureRenderTarget> denoiseTarget;

  quint64 boundDepthId = 0;
  quint64 boundRawAoId = 0;
  QSize boundDepthSize;
  std::unique_ptr<QRhiShaderResourceBindings> gtaoBindings;
  std::unique_ptr<QRhiShaderResourceBindings> denoiseBindings;
  std::unique_ptr<QRhiGraphicsPipeline> gtaoPipeline;
  std::unique_ptr<QRhiGraphicsPipeline> denoisePipeline;

  void ensureInitialized(QRhi *device) {
    if (rhi == device && uniformBuffer && depthSampler && aoSampler &&
        gtaoLayoutSrb && denoiseLayoutSrb) {
      return;
    }
    *this = State{};
    rhi = device;
    if (rhi->isTextureFormatSupported(QRhiTexture::R8,
                                      QRhiTexture::RenderTarget)) {
      aoFormat = QRhiTexture::R8;
      bytesPerPixel = 1;
    } else {
      aoFormat = QRhiTexture::RGBA8;
      bytesPerPixel = 4;
    }
    uniformBuffer.reset(rhi->newBuffer(
        QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(GtaoUniform)));
    // Nearest filtering is required for D32F depth sampling on GLES 3.0 and
    // prevents depth interpolation artifacts across silhouettes on all backends.
    depthSampler.reset(rhi->newSampler(
        QRhiSampler::Nearest, QRhiSampler::Nearest, QRhiSampler::None,
        QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    aoSampler.reset(rhi->newSampler(
        QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
        QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    gtaoLayoutSrb.reset(rhi->newShaderResourceBindings());
    gtaoLayoutSrb->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(
             0,
             QRhiShaderResourceBinding::VertexStage |
                 QRhiShaderResourceBinding::FragmentStage,
             nullptr),
         QRhiShaderResourceBinding::sampledTexture(
             1, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr)});
    denoiseLayoutSrb.reset(rhi->newShaderResourceBindings());
    denoiseLayoutSrb->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(
             0,
             QRhiShaderResourceBinding::VertexStage |
                 QRhiShaderResourceBinding::FragmentStage,
             nullptr),
         QRhiShaderResourceBinding::sampledTexture(
             1, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr),
         QRhiShaderResourceBinding::sampledTexture(
             2, QRhiShaderResourceBinding::FragmentStage, nullptr, nullptr)});
    if (!uniformBuffer->create() || !depthSampler->create() ||
        !aoSampler->create() || !gtaoLayoutSrb->create() ||
        !denoiseLayoutSrb->create()) {
      throw Error("render", "GTAO shared GPU resource allocation failed");
    }
  }

  // Size changes recreate only resolution-dependent textures, framebuffers,
  // and SRBs; compatible render-pass descriptors and pipelines survive.
  void ensureTargets(QSize requestedSize) {
    const QSize clamped = clampGtaoTargetSize(requestedSize, bytesPerPixel);
    if (targetSize == clamped && rawAoTexture && denoisedAoTexture &&
        rawTarget && denoiseTarget && rawPass && denoisePass) {
      return;
    }
    gtaoBindings.reset();
    denoiseBindings.reset();
    boundDepthId = 0;
    boundRawAoId = 0;
    boundDepthSize = {};
    rawTarget.reset();
    denoiseTarget.reset();

    rawAoTexture.reset(
        rhi->newTexture(aoFormat, clamped, 1, QRhiTexture::RenderTarget));
    denoisedAoTexture.reset(
        rhi->newTexture(aoFormat, clamped, 1, QRhiTexture::RenderTarget));
    if (!rawAoTexture->create() || !denoisedAoTexture->create()) {
      throw Error("render", "GTAO target texture allocation failed");
    }

    QRhiTextureRenderTargetDescription rawDesc{
        QRhiColorAttachment(rawAoTexture.get())};
    rawTarget.reset(rhi->newTextureRenderTarget(rawDesc));
    if (!rawPass) {
      rawPass.reset(rawTarget->newCompatibleRenderPassDescriptor());
    }
    rawTarget->setRenderPassDescriptor(rawPass.get());

    QRhiTextureRenderTargetDescription denoiseDesc{
        QRhiColorAttachment(denoisedAoTexture.get())};
    denoiseTarget.reset(rhi->newTextureRenderTarget(denoiseDesc));
    if (!denoisePass) {
      denoisePass.reset(denoiseTarget->newCompatibleRenderPassDescriptor());
    }
    denoiseTarget->setRenderPassDescriptor(denoisePass.get());

    if (!rawTarget->create() || !denoiseTarget->create()) {
      throw Error("render", "GTAO framebuffer creation failed");
    }

    targetSize = clamped;
    allocatedBytes = 2ULL * static_cast<std::size_t>(clamped.width()) *
                     static_cast<std::size_t>(clamped.height()) *
                     bytesPerPixel;
  }

  void ensureBindingsAndPipelines(QRhiTexture *depthTexture) {
    if (!gtaoPipeline || !denoisePipeline) {
      const QShader fullscreenVert =
          loadSceneShader(":/game/shaders/scene_copy.vert.qsb");

      const auto buildPipeline = [&](std::unique_ptr<QRhiGraphicsPipeline> &pipe,
                                     const char *fragPath,
                                     QRhiShaderResourceBindings *srb,
                                     QRhiRenderPassDescriptor *rp) {
        pipe.reset(rhi->newGraphicsPipeline());
        pipe->setTopology(QRhiGraphicsPipeline::Triangles);
        pipe->setDepthTest(false);
        pipe->setDepthWrite(false);
        pipe->setCullMode(QRhiGraphicsPipeline::None);
        pipe->setShaderStages(
            {{QRhiShaderStage::Vertex, fullscreenVert},
             {QRhiShaderStage::Fragment, loadSceneShader(fragPath)}});
        pipe->setShaderResourceBindings(srb);
        pipe->setRenderPassDescriptor(rp);
        QRhiGraphicsPipeline::TargetBlend blend;
        blend.enable = false;
        pipe->setTargetBlends({blend});
        if (!pipe->create()) {
          throw Error("render", "GTAO graphics pipeline creation failed");
        }
      };

      buildPipeline(gtaoPipeline, ":/game/shaders/gtao.frag.qsb",
                    gtaoLayoutSrb.get(), rawPass.get());
      buildPipeline(denoisePipeline, ":/game/shaders/gtao_denoise.frag.qsb",
                    denoiseLayoutSrb.get(), denoisePass.get());
    }

    const quint64 depthId = depthTexture->globalResourceId();
    const quint64 rawAoId = rawAoTexture->globalResourceId();
    const QSize depthSize = depthTexture->pixelSize();
    if (boundDepthId == depthId && boundRawAoId == rawAoId &&
        boundDepthSize == depthSize && gtaoBindings && denoiseBindings) {
      return;
    }
    gtaoBindings.reset(rhi->newShaderResourceBindings());
    gtaoBindings->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(
             0,
             QRhiShaderResourceBinding::VertexStage |
                 QRhiShaderResourceBinding::FragmentStage,
             uniformBuffer.get()),
         QRhiShaderResourceBinding::sampledTexture(
             1, QRhiShaderResourceBinding::FragmentStage, depthTexture,
             depthSampler.get())});

    denoiseBindings.reset(rhi->newShaderResourceBindings());
    denoiseBindings->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(
             0,
             QRhiShaderResourceBinding::VertexStage |
                 QRhiShaderResourceBinding::FragmentStage,
             uniformBuffer.get()),
         QRhiShaderResourceBinding::sampledTexture(
             1, QRhiShaderResourceBinding::FragmentStage, rawAoTexture.get(),
             aoSampler.get()),
         QRhiShaderResourceBinding::sampledTexture(
             2, QRhiShaderResourceBinding::FragmentStage, depthTexture,
             depthSampler.get())});
    if (!gtaoBindings->create() || !denoiseBindings->create()) {
      throw Error("render", "GTAO shader resource bindings creation failed");
    }
    boundDepthId = depthId;
    boundRawAoId = rawAoId;
    boundDepthSize = depthSize;
  }
};

GtaoPass3D::GtaoPass3D() : state_(std::make_unique<State>()) {}
GtaoPass3D::~GtaoPass3D() = default;

void GtaoPass3D::reset() { state_ = std::make_unique<State>(); }

void GtaoPass3D::invalidateBindings() {
  state_->gtaoBindings.reset();
  state_->denoiseBindings.reset();
  state_->boundDepthId = 0;
  state_->boundRawAoId = 0;
  state_->boundDepthSize = {};
}

GtaoPassOutput3D GtaoPass3D::execute(const GtaoPassInput3D &input,
                                     QRhiResourceUpdateBatch *&updates) {
  if (!input.rhi || !input.cb || !input.depthTexture ||
      input.size.width() <= 0 || input.size.height() <= 0) {
    throw Error("render", "GTAO pass requires valid RHI, depth, and size");
  }
  auto &s = *state_;
  s.ensureInitialized(input.rhi);
  s.ensureTargets(input.size);
  s.ensureBindingsAndPipelines(input.depthTexture);

  const float clampedFov = std::clamp(input.fovDegrees, 1.0F, 175.0F);
  const float aspect =
      static_cast<float>(input.size.width()) /
      static_cast<float>(std::max(1, input.size.height()));
  const float tanHalfFovY =
      std::tan(0.5F * clampedFov * (std::numbers::pi_v<float> / 180.0F));
  const float tanHalfFovX = tanHalfFovY * aspect;
  const float nearPlane = std::max(input.nearPlane, 1e-4F);
  const float farPlane = std::max(input.farPlane, nearPlane + 1e-2F);

  GtaoUniform u;
  u.correction = input.rhi->clipSpaceCorrMatrix();
  u.resolution = {static_cast<float>(s.targetSize.width()),
                  static_cast<float>(s.targetSize.height()),
                  1.0F / static_cast<float>(s.targetSize.width()),
                  1.0F / static_cast<float>(s.targetSize.height())};
  u.proj = {tanHalfFovX, tanHalfFovY, nearPlane, farPlane};
  u.settings = {std::max(input.radius, 0.05F), std::max(input.strength, 0.01F),
                std::clamp(input.falloffStart, 0.0F, 0.95F),
                input.depthIsLinear ? 1.0F : 0.0F};
  u.backend = {input.rhi->isYUpInFramebuffer() ? 1.0F : 0.0F, 0.0F, 0.0F, 0.0F};

  if (!updates) {
    updates = input.rhi->nextResourceUpdateBatch();
  }
  updates->updateDynamicBuffer(s.uniformBuffer.get(), 0, sizeof(u), &u);

  const QRhiViewport viewport(0.0F, 0.0F,
                              static_cast<float>(s.targetSize.width()),
                              static_cast<float>(s.targetSize.height()));

  // Pass 1: Horizon-based GTAO occlusion -> rawAoTexture.
  input.cb->beginPass(s.rawTarget.get(), QColor(255, 255, 255, 255), {1.0F, 0},
                      updates);
  updates = nullptr;
  input.cb->setGraphicsPipeline(s.gtaoPipeline.get());
  input.cb->setViewport(viewport);
  input.cb->setShaderResources(s.gtaoBindings.get());
  input.cb->draw(3);
  input.cb->endPass();

  // Pass 2: 5x5 bilateral depth-aware denoise -> denoisedAoTexture.
  input.cb->beginPass(s.denoiseTarget.get(), QColor(255, 255, 255, 255),
                      {1.0F, 0});
  input.cb->setGraphicsPipeline(s.denoisePipeline.get());
  input.cb->setViewport(viewport);
  input.cb->setShaderResources(s.denoiseBindings.get());
  input.cb->draw(3);
  input.cb->endPass();

  return GtaoPassOutput3D{
      .aoTexture = s.denoisedAoTexture.get(),
      .targetSize = s.targetSize,
      .textureBytes = s.allocatedBytes,
      .passCount = 2,
  };
}

QRhiTexture *GtaoPass3D::aoTexture() const {
  return state_->denoisedAoTexture.get();
}

QRhiTexture *GtaoPass3D::rawAoTexture() const {
  return state_->rawAoTexture.get();
}

QSize GtaoPass3D::targetSize() const { return state_->targetSize; }

std::size_t GtaoPass3D::textureBytes() const { return state_->allocatedBytes; }

std::size_t GtaoPass3D::pipelineCount() const {
  return (state_->gtaoPipeline ? 1U : 0U) +
         (state_->denoisePipeline ? 1U : 0U);
}

} // namespace nodetool::game
