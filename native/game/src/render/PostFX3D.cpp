#include "PostFX3D.h"
#include "Scene3DPassTypes.h"
#include "core/Error.h"
#include <QColor>
#include <QCryptographicHash>
#include <QFile>
#include <QImage>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMatrix4x4>
#include <QResource>
#include <rhi/qrhi.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <initializer_list>
#include <span>
#include <vector>

static void initializePostFXResources() {
  static const bool initialized = [] { Q_INIT_RESOURCE(game_postfx_assets); return true; }();
  (void)initialized;
}
namespace nodetool::game {
namespace {
// Matches the std140 block in shaders/postfx_uniforms.glsl.
struct alignas(16) Uniforms {
  std::array<float, 16> clip{};
  std::array<float, 4> metrics{}, p0{}, p1{}, p2{};
};
static_assert(sizeof(Uniforms) == 128);

// postfx.frag operations. Final color fuses bloom addition, exposure/AgX/sRGB
// and vignette; feature bits are added to FinalColor.
constexpr int OpKarisDownsample = 0;
constexpr int OpBoxDownsample = 1;
constexpr int OpTentUpsample = 2;
constexpr int OpFinalColor = 3;
constexpr int FinalWithBloom = 1;
constexpr int FinalWithVignette = 2;

constexpr std::uint64_t SmaaLookupBytes = 160ULL * 560ULL * 4ULL + 66ULL * 33ULL * 4ULL;

QSize halfSize(QSize size) { return {(size.width() + 1) / 2, (size.height() + 1) / 2}; }

std::uint64_t bytesPerPixel(QRhiTexture::Format format) {
  switch (format) {
  case QRhiTexture::RG8: return 2;
  case QRhiTexture::RGBA8: return 4;
  default: return 8; // RGBA16F
  }
}

bool bloomContributes(const schema::NativeGameEnvironment3DPostProcessing &post) {
  return post.bloom.has_value() && std::isfinite(post.bloom->intensity) && post.bloom->intensity > 0.0;
}

bool vignetteContributes(const schema::NativeGameEnvironment3DPostProcessing &post) {
  return post.vignette.has_value() && std::isfinite(post.vignette->intensity) && post.vignette->intensity > 0.0;
}

// SMAA edges are binary R/G values, exactly representable in RG8. GLSL 300 es
// and 330 backends all render to RG8; the RGBA16F fallback keeps older drivers.
QRhiTexture::Format edgeFormatFor(const QRhi *rhi) {
  return rhi && rhi->isTextureFormatSupported(QRhiTexture::RG8, QRhiTexture::RenderTarget)
             ? QRhiTexture::RG8
             : QRhiTexture::RGBA16F;
}

// Every texture one PostFX frame uses. Admission, allocation and reporting all
// read this plan.
struct TargetPlan {
  QSize size;
  bool bloom = false;
  QRhiTexture::Format edgeFormat = QRhiTexture::RGBA16F;
  // Downsample target sizes; upsample i reuses mips[i] for i < BloomMips - 1.
  std::array<QSize, PostFX3D::BloomMips> mips{};
  std::uint64_t bytes = 0;

  [[nodiscard]] bool sameTargets(const TargetPlan &other) const {
    return size == other.size && bloom == other.bloom && edgeFormat == other.edgeFormat;
  }
};

TargetPlan makeTargetPlan(QSize size, const schema::NativeGameEnvironment3DPostProcessing &post,
                          QRhiTexture::Format edgeFormat) {
  TargetPlan plan;
  plan.size = size;
  plan.bloom = bloomContributes(post);
  plan.edgeFormat = edgeFormat;
  if (!size.isValid()) { return plan; }
  plan.bytes = SmaaLookupBytes;
  const auto add = [&](QSize target, QRhiTexture::Format format) {
    plan.bytes += std::uint64_t(std::max(target.width(), 0)) *
                  std::uint64_t(std::max(target.height(), 0)) * bytesPerPixel(format);
  };
  if (plan.bloom) {
    QSize mip = halfSize(size);
    for (int i = 0; i < PostFX3D::BloomMips; ++i) {
      plan.mips[std::size_t(i)] = mip;
      add(mip, QRhiTexture::RGBA16F);
      if (i < PostFX3D::BloomMips - 1) { add(mip, QRhiTexture::RGBA16F); }
      mip = halfSize(mip);
    }
  }
  add(size, QRhiTexture::RGBA16F); // final color
  add(size, edgeFormat);           // SMAA edges
  add(size, QRhiTexture::RGBA16F); // SMAA weights
  add(size, QRhiTexture::RGBA8);   // SMAA output
  return plan;
}

QByteArray resource(const QString &path) {
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly)) { throw Error("render", "Native postFX builtin unavailable"); }
  return file.readAll();
}
struct SmaaLookupSpec {
  QByteArray pngDigest;
  QByteArray rgbaDigest;
  int width = 0;
  int height = 0;
};
SmaaLookupSpec parseSmaaLookupSpec(const QJsonObject &lookups, const char *name) {
  const auto entry = lookups.value(QString::fromLatin1(name));
  if (!entry.isObject()) { throw Error("asset", "SMAA builtin manifest entry unavailable"); }
  const auto obj = entry.toObject();
  const auto pngDigest = obj.value(QStringLiteral("pngDigest"));
  const auto rgbaDigest = obj.value(QStringLiteral("rgbaDigest"));
  const auto width = obj.value(QStringLiteral("width"));
  const auto height = obj.value(QStringLiteral("height"));
  if (!pngDigest.isString() || !rgbaDigest.isString() || !width.isDouble() || !height.isDouble()) {
    throw Error("asset", "SMAA builtin manifest entry invalid");
  }
  return SmaaLookupSpec{
      pngDigest.toString().toLatin1(),
      rgbaDigest.toString().toLatin1(),
      width.toInt(),
      height.toInt(),
  };
}
std::array<SmaaLookupSpec, 2> loadSmaaManifest() {
  const auto manifestBytes = resource(QStringLiteral(":/game/native-smaa.json"));
  QJsonParseError parseError{};
  const auto doc = QJsonDocument::fromJson(manifestBytes, &parseError);
  if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
    throw Error("asset", "SMAA builtin manifest invalid");
  }
  const auto lookupsValue = doc.object().value(QStringLiteral("lookups"));
  if (!lookupsValue.isObject()) {
    throw Error("asset", "SMAA builtin manifest lookups unavailable");
  }
  const auto lookups = lookupsValue.toObject();
  return {
      parseSmaaLookupSpec(lookups, "native-smaa-area.png"),
      parseSmaaLookupSpec(lookups, "native-smaa-search.png"),
  };
}
QImage lookup(const char *name, const SmaaLookupSpec &expected) {
  const auto bytes = resource(QStringLiteral(":/game/") + QString::fromLatin1(name));
  if (QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex() != expected.pngDigest) {
    throw Error("asset", "SMAA builtin PNG integrity mismatch");
  }
  const auto image = QImage::fromData(bytes, "PNG").convertToFormat(QImage::Format_RGBA8888);
  if (image.isNull() || image.width() != expected.width || image.height() != expected.height) {
    throw Error("asset", "SMAA builtin dimensions mismatch");
  }
  const auto raw = QByteArray::fromRawData(reinterpret_cast<const char *>(image.constBits()), image.sizeInBytes());
  if (QCryptographicHash::hash(raw, QCryptographicHash::Sha256).toHex() != expected.rgbaDigest) {
    throw Error("asset", "SMAA builtin decoded integrity mismatch");
  }
  return image;
}
struct Target {
  std::unique_ptr<QRhiTexture> texture;
  std::unique_ptr<QRhiRenderPassDescriptor> descriptor;
  std::unique_ptr<QRhiTextureRenderTarget> target;
  void create(QRhi *rhi, QSize size, QRhiTexture::Format format) {
    texture.reset(rhi->newTexture(format, size, 1, QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    if (!texture->create()) { throw Error("render", "Native postFX texture allocation failed"); }
    target.reset(rhi->newTextureRenderTarget(QRhiTextureRenderTargetDescription(QRhiColorAttachment(texture.get()))));
    descriptor.reset(target->newCompatibleRenderPassDescriptor()); target->setRenderPassDescriptor(descriptor.get());
    if (!target->create()) { throw Error("render", "Native postFX render target unavailable"); }
  }
};
enum class SamplerMode { AllLinear, FirstNearest, SmaaWeights };

// Uniform buffer slots, one per pass so per-pass parameters survive until the
// GPU executes the frame.
constexpr std::size_t DownsampleSlot = 0;
constexpr std::size_t UpsampleSlot = DownsampleSlot + PostFX3D::BloomMips;
constexpr std::size_t FinalSlot = UpsampleSlot + PostFX3D::BloomMips - 1;
constexpr std::size_t EdgesSlot = FinalSlot + 1;
constexpr std::size_t WeightsSlot = EdgesSlot + 1;
constexpr std::size_t BlendSlot = WeightsSlot + 1;
constexpr std::size_t UniformSlots = BlendSlot + 1;

// A graphics pipeline with the render-pass descriptor and layout bindings it
// was created against. It stays valid for every render target whose descriptor
// is compatible, so size changes keep it.
struct Pipeline {
  QShader vertex, fragment;
  int textureCount = 0;
  std::unique_ptr<QRhiRenderPassDescriptor> descriptor;
  std::unique_ptr<QRhiShaderResourceBindings> layout;
  std::unique_ptr<QRhiGraphicsPipeline> pipeline;
  void release() { pipeline.reset(); layout.reset(); descriptor.reset(); }
};

struct Device {
  QRhi *rhi = nullptr;
  std::unique_ptr<QRhiBuffer> vertices;
  std::unique_ptr<QRhiSampler> linear, nearest;
  std::array<std::unique_ptr<QRhiTexture>, 2> lookups;
  std::array<std::unique_ptr<QRhiBuffer>, UniformSlots> uniforms;
  // Bloom, final color: RGBA16F. Edges, weights and blend have own shaders.
  Pipeline regular, edges, weights, blend;

  void ensurePipeline(Pipeline &p, QRhiTextureRenderTarget *target) {
    if (p.pipeline && target->renderPassDescriptor()->isCompatible(p.descriptor.get())) { return; }
    p.release();
    p.descriptor.reset(target->newCompatibleRenderPassDescriptor());
    // Layout-only bindings on device-lifetime resources; per-pass bindings with
    // the same binding points, types and stages are layout compatible.
    std::vector<QRhiShaderResourceBinding> values;
    values.push_back(QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage, uniforms[0].get()));
    for (int i = 0; i < p.textureCount; ++i) {
      values.push_back(QRhiShaderResourceBinding::sampledTexture(i + 1, QRhiShaderResourceBinding::FragmentStage, lookups[0].get(), linear.get()));
    }
    p.layout.reset(rhi->newShaderResourceBindings());
    p.layout->setBindings(values.cbegin(), values.cend());
    if (!p.layout->create()) { throw Error("render", "Native postFX bindings unavailable"); }
    p.pipeline.reset(rhi->newGraphicsPipeline()); p.pipeline->setTopology(QRhiGraphicsPipeline::Triangles);
    p.pipeline->setCullMode(QRhiGraphicsPipeline::None); p.pipeline->setDepthTest(false); p.pipeline->setDepthWrite(false);
    p.pipeline->setShaderStages({{QRhiShaderStage::Vertex, p.vertex}, {QRhiShaderStage::Fragment, p.fragment}});
    QRhiVertexInputLayout layout; layout.setBindings({{5 * sizeof(float)}});
    layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float3, 0}, {0, 1, QRhiVertexInputAttribute::Float2, 3 * sizeof(float)}});
    p.pipeline->setVertexInputLayout(layout); p.pipeline->setShaderResourceBindings(p.layout.get());
    p.pipeline->setRenderPassDescriptor(p.descriptor.get());
    if (!p.pipeline->create()) { throw Error("render", "Native postFX pipeline unavailable"); }
  }
};

std::unique_ptr<Device> createDevice(QRhi *rhi, QRhiCommandBuffer *cb) {
  auto device = std::make_unique<Device>();
  auto &d = *device;
  d.rhi = rhi;
  d.regular = {loadSceneShader(":/game/shaders/postfx.vert.qsb"), loadSceneShader(":/game/shaders/postfx.frag.qsb"), 2, {}, {}, {}};
  d.edges = {loadSceneShader(":/game/shaders/postfx_smaa_edges.vert.qsb"), loadSceneShader(":/game/shaders/postfx_smaa_edges.frag.qsb"), 1, {}, {}, {}};
  d.weights = {loadSceneShader(":/game/shaders/postfx_smaa_weights.vert.qsb"), loadSceneShader(":/game/shaders/postfx_smaa_weights.frag.qsb"), 3, {}, {}, {}};
  d.blend = {loadSceneShader(":/game/shaders/postfx_smaa_blend.vert.qsb"), loadSceneShader(":/game/shaders/postfx_smaa_blend.frag.qsb"), 2, {}, {}, {}};
  d.vertices.reset(rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, 15 * sizeof(float)));
  d.linear.reset(rhi->newSampler(QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None, QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
  d.nearest.reset(rhi->newSampler(QRhiSampler::Nearest, QRhiSampler::Nearest, QRhiSampler::None, QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
  if (!d.vertices->create() || !d.linear->create() || !d.nearest->create()) { throw Error("render", "Native postFX resources unavailable"); }
  for (auto &uniform : d.uniforms) {
    uniform.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(Uniforms)));
    if (!uniform->create()) { throw Error("render", "Native postFX uniform buffer unavailable"); }
  }
  const auto manifest = loadSmaaManifest();
  constexpr std::array<const char *, 2> lookupNames{"native-smaa-area.png", "native-smaa-search.png"};
  std::array<QImage, 2> images;
  for (std::size_t i = 0; i < lookupNames.size(); ++i) {
    images[i] = lookup(lookupNames[i], manifest[i]);
    d.lookups[i].reset(rhi->newTexture(QRhiTexture::RGBA8, images[i].size()));
    if (!d.lookups[i]->create()) { throw Error("render", "Native SMAA lookup texture unavailable"); }
  }
  auto *update = rhi->nextResourceUpdateBatch();
  const std::array<float, 15> vertices{-1,-1,0,0,0, 3,-1,0,2,0, -1,3,0,0,2}; update->uploadStaticBuffer(d.vertices.get(), vertices.data());
  for (std::size_t i = 0; i < images.size(); ++i) { update->uploadTexture(d.lookups[i].get(), images[i]); }
  cb->resourceUpdate(update);
  return device;
}

// One draw into a size-dependent target. Bindings are rebuilt only when an
// input texture or the sampler mode changes.
struct Pass {
  Target output;
  std::unique_ptr<QRhiShaderResourceBindings> bindings;
  std::vector<quint64> inputIds;
  SamplerMode samplerMode = SamplerMode::AllLinear;
  QRhiTexture *run(Device &d, QRhiCommandBuffer *cb, Pipeline &pipeline, QRhiBuffer *uniform,
                   std::span<QRhiTexture *const> textures, const Uniforms &data,
                   SamplerMode mode) {
    bool changed = !bindings || inputIds.size() != textures.size() || samplerMode != mode;
    if (!changed) { for (std::size_t i = 0; i < textures.size(); ++i) { changed = changed || inputIds[i] != textures[i]->globalResourceId(); } }
    if (changed) {
      inputIds.clear(); for (auto *texture : textures) { inputIds.push_back(texture->globalResourceId()); }
      samplerMode = mode;
      if (!bindings) { bindings.reset(d.rhi->newShaderResourceBindings()); }
      std::vector<QRhiShaderResourceBinding> values;
      values.push_back(QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage, uniform));
      for (std::size_t i = 0; i < textures.size(); ++i) {
        const bool useNearest =
            (mode == SamplerMode::FirstNearest && i == 0) ||
            (mode == SamplerMode::SmaaWeights && i == 2);
        values.push_back(QRhiShaderResourceBinding::sampledTexture(int(i + 1), QRhiShaderResourceBinding::FragmentStage, textures[i], useNearest ? d.nearest.get() : d.linear.get()));
      }
      bindings->setBindings(values.cbegin(), values.cend());
      if (!bindings->create()) { throw Error("render", "Native postFX bindings unavailable"); }
    }
    auto *update = d.rhi->nextResourceUpdateBatch(); update->updateDynamicBuffer(uniform, 0, sizeof(Uniforms), &data);
    cb->beginPass(output.target.get(), QColor(0, 0, 0, 0), {1, 0}, update);
    cb->setGraphicsPipeline(pipeline.pipeline.get()); cb->setShaderResources(bindings.get());
    const auto size = output.texture->pixelSize(); cb->setViewport({0, 0, float(size.width()), float(size.height())});
    const QRhiCommandBuffer::VertexInput input(d.vertices.get(), 0); cb->setVertexInput(0, 1, &input); cb->draw(3); cb->endPass();
    return output.texture.get();
  }
};

// Size- and feature-dependent targets from one TargetPlan.
struct Targets {
  TargetPlan plan;
  std::array<Pass, PostFX3D::BloomMips> downsample;
  std::array<Pass, PostFX3D::BloomMips - 1> upsample;
  Pass finalColor, edges, weights, blend;
};

std::unique_ptr<Targets> createTargets(Device &d, const TargetPlan &plan) {
  auto targets = std::make_unique<Targets>();
  auto &t = *targets;
  t.plan = plan;
  if (plan.bloom) {
    for (int i = 0; i < PostFX3D::BloomMips; ++i) {
      const auto index = std::size_t(i);
      t.downsample[index].output.create(d.rhi, plan.mips[index], QRhiTexture::RGBA16F);
      d.ensurePipeline(d.regular, t.downsample[index].output.target.get());
      if (i < PostFX3D::BloomMips - 1) {
        t.upsample[index].output.create(d.rhi, plan.mips[index], QRhiTexture::RGBA16F);
        d.ensurePipeline(d.regular, t.upsample[index].output.target.get());
      }
    }
  }
  t.finalColor.output.create(d.rhi, plan.size, QRhiTexture::RGBA16F);
  d.ensurePipeline(d.regular, t.finalColor.output.target.get());
  t.edges.output.create(d.rhi, plan.size, plan.edgeFormat);
  d.ensurePipeline(d.edges, t.edges.output.target.get());
  t.weights.output.create(d.rhi, plan.size, QRhiTexture::RGBA16F);
  d.ensurePipeline(d.weights, t.weights.output.target.get());
  t.blend.output.create(d.rhi, plan.size, QRhiTexture::RGBA8);
  d.ensurePipeline(d.blend, t.blend.output.target.get());
  return targets;
}
} // namespace

struct PostFX3D::State {
  std::unique_ptr<Device> device;
  std::unique_ptr<Targets> targets;
  std::uint64_t bytes = 0;
  int completedPasses = 0;
  PostFXReport3D report;
};
PostFX3D::PostFX3D() : state_(std::make_unique<State>()) { initializePostFXResources(); }
PostFX3D::~PostFX3D() = default;
void PostFX3D::reset() { state_ = std::make_unique<State>(); }
PostFXReport3D PostFX3D::reportTyped() const { return state_->report; }

std::uint64_t PostFX3D::requiredTargetBytes(QSize size, const schema::NativeGameEnvironment3D &environment,
                                            const QRhi *rhi) {
  return makeTargetPlan(size, environment.postProcessing, edgeFormatFor(rhi)).bytes;
}

QRhiTexture *PostFX3D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiTexture *hdrInput, QSize size, const schema::NativeGameEnvironment3D &environment) {
  if (!rhi || !cb || !hdrInput || !size.isValid() || hdrInput->format() != QRhiTexture::RGBA16F || hdrInput->sampleCount() != 1 || hdrInput->pixelSize() != size) { throw Error("render", "Native postFX requires matching single-sample linear RGBA16F input"); }
  if (environment.omittedFields_.test(3)) { throw Error("unavailable_capability", "Native environment requires explicit AgX/SMAA post-processing"); }
  const schema::NativeGameEnvironment3DPostProcessing &post = environment.postProcessing;
  if (!post.enabled || post.toneMapping != "agx" || post.antialias != "smaa") { throw Error("unavailable_capability", "Native postFX supports explicit AgX and SMAA"); }
  auto &n = *state_;
  const bool sameDevice = n.device && n.device->rhi == rhi;
  const auto plan = makeTargetPlan(size, post, edgeFormatFor(rhi));
  if (!sameDevice || !n.targets || !n.targets->plan.sameTargets(plan)) {
    if (size.width() > 8192 || size.height() > 8192 || plan.bytes > MaxTargetBytes) { throw Error("resource_limit", "Native postFX target budget exceeded"); }
    if (!rhi->isTextureFormatSupported(QRhiTexture::RGBA16F)) { throw Error("unavailable_capability", "Native postFX requires renderable half-float textures"); }
    n.targets.reset();
    n.bytes = 0;
    if (!sameDevice) {
      n.device.reset();
      n.device = createDevice(rhi, cb);
    }
    n.targets = createTargets(*n.device, plan);
    n.bytes = plan.bytes;
  }
  auto &d = *n.device;
  auto &t = *n.targets;
  n.completedPasses = 0;
  Uniforms data; const auto correction = rhi->clipSpaceCorrMatrix(); std::memcpy(data.clip.data(), correction.constData(), 64);
  data.metrics[2] = rhi->isYUpInFramebuffer() ? 1.f : 0.f;
  data.p1[1] = static_cast<float>(post.exposure);
  const auto run = [&](Pass &pass, Pipeline &pipeline, std::size_t slot, int operation,
                       std::span<QRhiTexture *const> inputs, SamplerMode mode = SamplerMode::AllLinear) {
    const auto targetSize = pass.output.texture->pixelSize(); data.metrics[0] = 1.f / targetSize.width(); data.metrics[1] = 1.f / targetSize.height(); data.p0[0] = float(operation);
    ++n.completedPasses; return pass.run(d, cb, pipeline, d.uniforms[slot].get(), inputs, data, mode);
  };
  const auto regular = [&](Pass &pass, std::size_t slot, int operation, std::initializer_list<QRhiTexture *> inputs,
                           SamplerMode mode = SamplerMode::AllLinear) {
    std::array<QRhiTexture *, 2> bound{}; std::fill(bound.begin(), bound.end(), *inputs.begin()); std::copy(inputs.begin(), inputs.end(), bound.begin()); return run(pass, d.regular, slot, operation, bound, mode);
  };
  const bool bloomActive = plan.bloom;
  const bool vignetteActive = vignetteContributes(post);
  int finalOperation = OpFinalColor;
  QRhiTexture *bloomTexture = hdrInput;
  if (bloomActive) {
    const auto &bloom = *post.bloom;
    const float radius = std::clamp(static_cast<float>(bloom.radius), 0.0f, 1.0f);
    const float scatter = 0.4f + (0.95f - 0.4f) * radius;
    float pyramidGain = 1.0f;
    float scatterPower = 1.0f;
    for (int i = 1; i < BloomMips; ++i) {
      scatterPower *= scatter;
      pyramidGain += scatterPower;
    }
    data.p1[0] = static_cast<float>(bloom.threshold);
    data.p1[2] = static_cast<float>(bloom.intensity) / pyramidGain;
    data.p1[3] = radius;
    data.p2[3] = static_cast<float>(bloom.softness);

    auto *src = hdrInput;
    for (int i = 0; i < BloomMips; ++i) {
      const auto srcSize = src->pixelSize();
      data.p0[2] = 1.0f / static_cast<float>(srcSize.width());
      data.p0[3] = 1.0f / static_cast<float>(srcSize.height());
      src = regular(t.downsample[std::size_t(i)], DownsampleSlot + std::size_t(i), i == 0 ? OpKarisDownsample : OpBoxDownsample, {src});
    }

    data.p0[1] = scatter;
    auto *lower = t.downsample[BloomMips - 1].output.texture.get();
    for (int i = BloomMips - 2; i >= 0; --i) {
      const auto lowerSize = lower->pixelSize();
      data.p0[2] = 1.0f / static_cast<float>(lowerSize.width());
      data.p0[3] = 1.0f / static_cast<float>(lowerSize.height());
      lower = regular(t.upsample[std::size_t(i)], UpsampleSlot + std::size_t(i), OpTentUpsample, {lower, t.downsample[std::size_t(i)].output.texture.get()});
    }

    const auto bloomSize = lower->pixelSize();
    data.p0[2] = 1.0f / static_cast<float>(bloomSize.width());
    data.p0[3] = 1.0f / static_cast<float>(bloomSize.height());
    bloomTexture = lower;
    finalOperation += FinalWithBloom;
  }
  if (vignetteActive) {
    const auto &v = *post.vignette;
    data.p2 = {static_cast<float>(v.intensity), static_cast<float>(v.radius), static_cast<float>(v.softness), 0.f};
    finalOperation += FinalWithVignette;
  }
  // Nearest sampling on the 1:1 full-resolution HDR input so IEEE-754 bilinear
  // filtering (0.0 * NaN == NaN on llvmpipe) cannot bleed into adjacent pixels
  // before sanitizeHdr runs.
  auto *color = regular(t.finalColor, FinalSlot, finalOperation, {hdrInput, bloomTexture}, SamplerMode::FirstNearest);
  std::array<QRhiTexture *, 1> edgeInputs{color}; auto *edges = run(t.edges, d.edges, EdgesSlot, 0, edgeInputs);
  std::array<QRhiTexture *, 3> weightInputs{edges, d.lookups[0].get(), d.lookups[1].get()}; auto *weights = run(t.weights, d.weights, WeightsSlot, 0, weightInputs, SamplerMode::SmaaWeights);
  std::array<QRhiTexture *, 2> blendInputs{weights, color}; auto *output = run(t.blend, d.blend, BlendSlot, 0, blendInputs);
  n.report = PostFXReport3D{
      .toneMapping = post.toneMapping,
      .antialias = post.antialias,
      .bloom = bloomActive,
      .vignette = vignetteActive,
      .active = true,
  };
  return output;
}

int PostFX3D::completedPasses() const { return state_->completedPasses; }

std::size_t PostFX3D::targetBytes() const { return static_cast<std::size_t>(state_->bytes); }
} // namespace nodetool::game
