#include "PostFX3D.h"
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
#include <span>
#include <vector>

static void initializePostFXResources() {
  static const bool initialized = [] { Q_INIT_RESOURCE(game_postfx_assets); return true; }();
  (void)initialized;
}
namespace nodetool::game {
namespace {
struct alignas(16) Uniforms {
  std::array<float, 16> clip{};
  std::array<float, 4> metrics{}, p0{}, p1{}, p2{};
  std::array<std::array<float, 4>, 22> weights{};
};
static_assert(sizeof(Uniforms) == 480);
QShader shader(const QString &path) {
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly)) { throw Error("render", "Native postFX shader unavailable: " + path.toStdString()); }
  auto result = QShader::fromSerialized(file.readAll());
  if (!result.isValid()) { throw Error("render", "Native postFX shader invalid"); }
  return result;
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
struct Pass {
  Target output;
  std::unique_ptr<QRhiBuffer> uniform;
  std::unique_ptr<QRhiShaderResourceBindings> bindings;
  std::unique_ptr<QRhiGraphicsPipeline> pipeline;
  std::vector<QRhiTexture *> inputs;
  std::vector<quint64> inputIds;
  SamplerMode samplerMode = SamplerMode::AllLinear;
  QString vertex, fragment;
  void create(QRhi *rhi, QSize size, QRhiTexture::Format format, const QString &vert, const QString &frag) {
    output.create(rhi, size, format); vertex = vert; fragment = frag;
    uniform.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(Uniforms)));
    if (!uniform->create()) { throw Error("render", "Native postFX uniform buffer unavailable"); }
  }
  QRhiTexture *run(QRhi *rhi, QRhiCommandBuffer *cb, QRhiBuffer *vertices,
                   std::span<QRhiTexture *const> textures, QRhiSampler *linear,
                   QRhiSampler *nearest, const Uniforms &data,
                   SamplerMode mode = SamplerMode::AllLinear) {
    bool changed = inputs.size() != textures.size() || samplerMode != mode;
    if (!changed) { for (std::size_t i = 0; i < textures.size(); ++i) { changed = changed || inputIds[i] != textures[i]->globalResourceId(); } }
    if (changed) {
      inputs.assign(textures.begin(), textures.end());
      inputIds.clear(); for (auto *texture : textures) { inputIds.push_back(texture->globalResourceId()); }
      samplerMode = mode;
      if (!bindings) { bindings.reset(rhi->newShaderResourceBindings()); }
      std::vector<QRhiShaderResourceBinding> values;
      values.push_back(QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage, uniform.get()));
      for (std::size_t i = 0; i < textures.size(); ++i) {
        const bool useNearest =
            (mode == SamplerMode::FirstNearest && i == 0) ||
            (mode == SamplerMode::SmaaWeights && i == 2);
        values.push_back(QRhiShaderResourceBinding::sampledTexture(int(i + 1), QRhiShaderResourceBinding::FragmentStage, textures[i], useNearest ? nearest : linear));
      }
      bindings->setBindings(values.cbegin(), values.cend());
      if (!bindings->create()) { throw Error("render", "Native postFX bindings unavailable"); }
    }
    if (!pipeline) {
      pipeline.reset(rhi->newGraphicsPipeline()); pipeline->setTopology(QRhiGraphicsPipeline::Triangles);
      pipeline->setCullMode(QRhiGraphicsPipeline::None); pipeline->setDepthTest(false); pipeline->setDepthWrite(false);
      pipeline->setShaderStages({{QRhiShaderStage::Vertex, shader(vertex)}, {QRhiShaderStage::Fragment, shader(fragment)}});
      QRhiVertexInputLayout layout; layout.setBindings({{5 * sizeof(float)}});
      layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float3, 0}, {0, 1, QRhiVertexInputAttribute::Float2, 3 * sizeof(float)}});
      pipeline->setVertexInputLayout(layout); pipeline->setShaderResourceBindings(bindings.get()); pipeline->setRenderPassDescriptor(output.descriptor.get());
      if (!pipeline->create()) { throw Error("render", "Native postFX pipeline unavailable"); }
    }
    auto *update = rhi->nextResourceUpdateBatch(); update->updateDynamicBuffer(uniform.get(), 0, sizeof(Uniforms), &data);
    cb->beginPass(output.target.get(), QColor(0, 0, 0, 0), {1, 0}, update);
    cb->setGraphicsPipeline(pipeline.get()); cb->setShaderResources(bindings.get());
    const auto size = output.texture->pixelSize(); cb->setViewport({0, 0, float(size.width()), float(size.height())});
    const QRhiCommandBuffer::VertexInput input(vertices, 0); cb->setVertexInput(0, 1, &input); cb->draw(3); cb->endPass();
    return output.texture.get();
  }
};
} // namespace
struct PostFX3D::State {
  QRhi *rhi = nullptr;
  QSize size;
  quint64 bytes = 0;
  std::unique_ptr<QRhiBuffer> vertices;
  std::unique_ptr<QRhiSampler> linear, nearest;
  std::array<std::unique_ptr<QRhiTexture>, 2> lookups;
  Pass add, tone, vignette, edges, weights, blend;
  std::array<Pass, BloomMips> downsample;
  std::array<Pass, BloomMips - 1> upsample;
  int completedPasses = 0;
  PostFXReport3D report;
};
PostFX3D::PostFX3D() : state_(std::make_unique<State>()) { initializePostFXResources(); }
PostFX3D::~PostFX3D() = default;
void PostFX3D::reset() { state_ = std::make_unique<State>(); }
PostFXReport3D PostFX3D::reportTyped() const { return state_->report; }
QRhiTexture *PostFX3D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiTexture *hdrInput, QSize size, const schema::NativeGameEnvironment3D &environment) {
  if (!rhi || !cb || !hdrInput || !size.isValid() || hdrInput->format() != QRhiTexture::RGBA16F || hdrInput->sampleCount() != 1 || hdrInput->pixelSize() != size) { throw Error("render", "Native postFX requires matching single-sample linear RGBA16F input"); }
  if (environment.omittedFields_.test(3)) { throw Error("unavailable_capability", "Native environment requires explicit AgX/SMAA post-processing"); }
  const schema::NativeGameEnvironment3DPostProcessing &post = environment.postProcessing;
  if (!post.enabled || post.toneMapping != "agx" || post.antialias != "smaa") { throw Error("unavailable_capability", "Native postFX supports explicit AgX and SMAA"); }
  if (state_->rhi != rhi || state_->size != size) {
    reset(); auto replacement = std::make_unique<State>(); auto &n = *replacement; n.rhi = rhi; n.size = size;
    const auto computeTargetBytes = [](QSize s) -> quint64 {
      quint64 total = 160ULL * 560ULL * 4ULL + 66ULL * 33ULL * 4ULL;
      const auto addBytes = [&](QSize ts, QRhiTexture::Format fmt) {
        total += quint64(ts.width()) * quint64(ts.height()) * (fmt == QRhiTexture::RGBA8 ? 4ULL : 8ULL);
      };
      QSize mip((s.width() + 1) / 2, (s.height() + 1) / 2);
      for (int i = 0; i < BloomMips; ++i) {
        addBytes(mip, QRhiTexture::RGBA16F);
        if (i < BloomMips - 1) { addBytes(mip, QRhiTexture::RGBA16F); }
        mip = QSize((mip.width() + 1) / 2, (mip.height() + 1) / 2);
      }
      for (int i = 0; i < 5; ++i) { addBytes(s, QRhiTexture::RGBA16F); }
      addBytes(s, QRhiTexture::RGBA8);
      return total;
    };
    n.bytes = computeTargetBytes(size);
    if (size.width() > 8192 || size.height() > 8192 || n.bytes > MaxTargetBytes) { throw Error("resource_limit", "Native postFX target budget exceeded"); }
    if (!rhi->isTextureFormatSupported(QRhiTexture::RGBA16F)) { throw Error("unavailable_capability", "Native postFX requires renderable half-float textures"); }
    n.vertices.reset(rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, 15 * sizeof(float)));
    n.linear.reset(rhi->newSampler(QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None, QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    n.nearest.reset(rhi->newSampler(QRhiSampler::Nearest, QRhiSampler::Nearest, QRhiSampler::None, QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    if (!n.vertices->create() || !n.linear->create() || !n.nearest->create()) { throw Error("render", "Native postFX resources unavailable"); }
    auto *update = rhi->nextResourceUpdateBatch();
    const std::array<float, 15> vertices{-1,-1,0,0,0, 3,-1,0,2,0, -1,3,0,0,2}; update->uploadStaticBuffer(n.vertices.get(), vertices.data());
    const auto manifest = loadSmaaManifest();
    constexpr std::array<const char *, 2> lookupNames{"native-smaa-area.png", "native-smaa-search.png"};
    for (std::size_t i = 0; i < lookupNames.size(); ++i) {
      const auto image = lookup(lookupNames[i], manifest[i]);
      n.lookups[i].reset(rhi->newTexture(QRhiTexture::RGBA8, image.size()));
      if (!n.lookups[i]->create()) { throw Error("render", "Native SMAA lookup texture unavailable"); }
      update->uploadTexture(n.lookups[i].get(), image);
    }
    cb->resourceUpdate(update);
    const QString vert = QStringLiteral(":/game/shaders/postfx.vert.qsb");
    const QString frag = QStringLiteral(":/game/shaders/postfx.frag.qsb");
    const auto make = [&](Pass &pass, QSize targetSize, QRhiTexture::Format format = QRhiTexture::RGBA16F) { pass.create(rhi, targetSize, format, vert, frag); };
    QSize mip((size.width() + 1) / 2, (size.height() + 1) / 2);
    for (int i = 0; i < BloomMips; ++i) {
      make(n.downsample[i], mip);
      if (i < BloomMips - 1) { make(n.upsample[i], mip); }
      mip = QSize((mip.width() + 1) / 2, (mip.height() + 1) / 2);
    }
    make(n.add, size); make(n.tone, size); make(n.vignette, size);
    n.edges.create(rhi, size, QRhiTexture::RGBA16F, QStringLiteral(":/game/shaders/postfx_smaa_edges.vert.qsb"), QStringLiteral(":/game/shaders/postfx_smaa_edges.frag.qsb"));
    n.weights.create(rhi, size, QRhiTexture::RGBA16F, QStringLiteral(":/game/shaders/postfx_smaa_weights.vert.qsb"), QStringLiteral(":/game/shaders/postfx_smaa_weights.frag.qsb"));
    n.blend.create(rhi, size, QRhiTexture::RGBA8, QStringLiteral(":/game/shaders/postfx_smaa_blend.vert.qsb"), QStringLiteral(":/game/shaders/postfx_smaa_blend.frag.qsb"));
    n.bytes = 160ULL * 560ULL * 4ULL + 66ULL * 33ULL * 4ULL;
    const auto count = [&](const Pass &pass) { const auto pixels = pass.output.texture->pixelSize(); n.bytes += quint64(pixels.width()) * quint64(pixels.height()) * (pass.output.texture->format() == QRhiTexture::RGBA8 ? 4ULL : 8ULL); };
    for (const auto *pass : {&n.add, &n.tone, &n.vignette, &n.edges, &n.weights, &n.blend}) { count(*pass); }
    for (int i = 0; i < BloomMips; ++i) {
      count(n.downsample[i]);
      if (i < BloomMips - 1) { count(n.upsample[i]); }
    }
    state_ = std::move(replacement);
  }
  auto &n = *state_; n.completedPasses = 0;
  Uniforms data; const auto correction = rhi->clipSpaceCorrMatrix(); std::memcpy(data.clip.data(), correction.constData(), 64);
  data.metrics[2] = rhi->isYUpInFramebuffer() ? 1.f : 0.f;
  data.p1[1] = static_cast<float>(post.exposure);
  const auto run = [&](Pass &pass, int operation, std::span<QRhiTexture *const> inputs,
                       SamplerMode mode = SamplerMode::AllLinear) {
    const auto targetSize = pass.output.texture->pixelSize(); data.metrics[0] = 1.f / targetSize.width(); data.metrics[1] = 1.f / targetSize.height(); data.p0[0] = float(operation);
    ++n.completedPasses; return pass.run(rhi, cb, n.vertices.get(), inputs, n.linear.get(), n.nearest.get(), data, mode);
  };
  const auto regular = [&](Pass &pass, int operation, std::initializer_list<QRhiTexture *> inputs,
                           SamplerMode mode = SamplerMode::AllLinear) {
    std::array<QRhiTexture *, 2> bound{}; std::fill(bound.begin(), bound.end(), *inputs.begin()); std::copy(inputs.begin(), inputs.end(), bound.begin()); return run(pass, operation, bound, mode);
  };
  auto *color = hdrInput;
  if (post.bloom.has_value()) {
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
      src = regular(n.downsample[i], i == 0 ? 0 : 1, {src});
    }

    data.p0[1] = scatter;
    auto *lower = n.downsample[BloomMips - 1].output.texture.get();
    for (int i = BloomMips - 2; i >= 0; --i) {
      const auto lowerSize = lower->pixelSize();
      data.p0[2] = 1.0f / static_cast<float>(lowerSize.width());
      data.p0[3] = 1.0f / static_cast<float>(lowerSize.height());
      lower = regular(n.upsample[i], 2, {lower, n.downsample[i].output.texture.get()});
    }

    const auto bloomSize = lower->pixelSize();
    data.p0[2] = 1.0f / static_cast<float>(bloomSize.width());
    data.p0[3] = 1.0f / static_cast<float>(bloomSize.height());
    // Use nearest sampling on the 1:1 full-resolution HDR input so IEEE-754
    // bilinear filtering (0.0 * NaN == NaN on llvmpipe) cannot bleed into
    // adjacent pixels before sanitizeHdr runs.
    color = regular(n.add, 3, {hdrInput, lower}, SamplerMode::FirstNearest);
  }
  color = regular(n.tone, 4, {color}, SamplerMode::FirstNearest);
  if (post.vignette.has_value()) {
    const auto &v = *post.vignette;
    data.p2 = {static_cast<float>(v.intensity), static_cast<float>(v.radius), static_cast<float>(v.softness), 0.f};
    color = regular(n.vignette, 5, {color}, SamplerMode::FirstNearest);
  }
  std::array<QRhiTexture *, 1> edgeInputs{color}; auto *edges = run(n.edges, 0, edgeInputs);
  std::array<QRhiTexture *, 3> weightInputs{edges, n.lookups[0].get(), n.lookups[1].get()}; auto *weights = run(n.weights, 0, weightInputs, SamplerMode::SmaaWeights);
  std::array<QRhiTexture *, 2> blendInputs{weights, color}; auto *output = run(n.blend, 0, blendInputs);
  n.report = PostFXReport3D{
      .toneMapping = post.toneMapping,
      .antialias = post.antialias,
      .bloom = post.bloom.has_value(),
      .vignette = post.vignette.has_value(),
      .active = true,
  };
  return output;
}

int PostFX3D::completedPasses() const { return state_->completedPasses; }

std::size_t PostFX3D::targetBytes() const { return state_->bytes; }
} // namespace nodetool::game
