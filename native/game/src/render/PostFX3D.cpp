#include "PostFX3D.h"
#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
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
constexpr quint64 MaxTargetBytes = 512ULL * 1024 * 1024;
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
struct Pass {
  Target output;
  std::unique_ptr<QRhiBuffer> uniform;
  std::unique_ptr<QRhiShaderResourceBindings> bindings;
  std::unique_ptr<QRhiGraphicsPipeline> pipeline;
  std::vector<QRhiTexture *> inputs;
  std::vector<quint64> inputIds;
  QString vertex, fragment;
  void create(QRhi *rhi, QSize size, QRhiTexture::Format format, const QString &vert, const QString &frag) {
    output.create(rhi, size, format); vertex = vert; fragment = frag;
    uniform.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(Uniforms)));
    if (!uniform->create()) { throw Error("render", "Native postFX uniform buffer unavailable"); }
  }
  QRhiTexture *run(QRhi *rhi, QRhiCommandBuffer *cb, QRhiBuffer *vertices,
                   std::span<QRhiTexture *const> textures, QRhiSampler *linear,
                   QRhiSampler *nearest, const Uniforms &data, bool smaaWeights = false) {
    bool changed = inputs.size() != textures.size();
    if (!changed) { for (std::size_t i = 0; i < textures.size(); ++i) { changed = changed || inputIds[i] != textures[i]->globalResourceId(); } }
    if (changed) {
      inputs.assign(textures.begin(), textures.end());
      inputIds.clear(); for (auto *texture : textures) { inputIds.push_back(texture->globalResourceId()); }
      if (!bindings) { bindings.reset(rhi->newShaderResourceBindings()); }
      std::vector<QRhiShaderResourceBinding> values;
      values.push_back(QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage, uniform.get()));
      for (std::size_t i = 0; i < textures.size(); ++i) { values.push_back(QRhiShaderResourceBinding::sampledTexture(int(i + 1), QRhiShaderResourceBinding::FragmentStage, textures[i], smaaWeights && i == 2 ? nearest : linear)); }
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
  Pass bright, composite, add, tone, vignette, edges, weights, blend;
  std::array<Pass, 5> horizontal, vertical;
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
    n.bytes = quint64(size.width()) * quint64(size.height()) * 56 + 160 * 560 * 4 + 66 * 33 * 4;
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
    QSize mip((size.width() + 1) / 2, (size.height() + 1) / 2); make(n.bright, mip);
    for (int i = 0; i < 5; ++i) { make(n.horizontal[i], mip); make(n.vertical[i], mip); mip = QSize((mip.width() + 1) / 2, (mip.height() + 1) / 2); }
    make(n.composite, n.bright.output.texture->pixelSize()); make(n.add, size); make(n.tone, size); make(n.vignette, size);
    n.edges.create(rhi, size, QRhiTexture::RGBA16F, QStringLiteral(":/game/shaders/postfx_smaa_edges.vert.qsb"), QStringLiteral(":/game/shaders/postfx_smaa_edges.frag.qsb"));
    n.weights.create(rhi, size, QRhiTexture::RGBA16F, QStringLiteral(":/game/shaders/postfx_smaa_weights.vert.qsb"), QStringLiteral(":/game/shaders/postfx_smaa_weights.frag.qsb"));
    n.blend.create(rhi, size, QRhiTexture::RGBA8, QStringLiteral(":/game/shaders/postfx_smaa_blend.vert.qsb"), QStringLiteral(":/game/shaders/postfx_smaa_blend.frag.qsb"));
    n.bytes = 160 * 560 * 4 + 66 * 33 * 4;
    const auto count = [&](const Pass &pass) { const auto pixels = pass.output.texture->pixelSize(); n.bytes += quint64(pixels.width()) * quint64(pixels.height()) * (pass.output.texture->format() == QRhiTexture::RGBA8 ? 4 : 8); };
    for (const auto *pass : {&n.bright, &n.composite, &n.add, &n.tone, &n.vignette, &n.edges, &n.weights, &n.blend}) { count(*pass); }
    for (int i = 0; i < 5; ++i) { count(n.horizontal[i]); count(n.vertical[i]); }
    state_ = std::move(replacement);
  }
  auto &n = *state_; n.completedPasses = 0;
  Uniforms data; const auto correction = rhi->clipSpaceCorrMatrix(); std::memcpy(data.clip.data(), correction.constData(), 64);
  data.metrics[2] = rhi->isYUpInFramebuffer() ? 1.f : 0.f;
  data.p1[1] = static_cast<float>(post.exposure);
  const auto run = [&](Pass &pass, int operation, std::span<QRhiTexture *const> inputs, bool special = false) {
    const auto targetSize = pass.output.texture->pixelSize(); data.metrics[0] = 1.f / targetSize.width(); data.metrics[1] = 1.f / targetSize.height(); data.p0[0] = float(operation);
    ++n.completedPasses; return pass.run(rhi, cb, n.vertices.get(), inputs, n.linear.get(), n.nearest.get(), data, special);
  };
  const auto regular = [&](Pass &pass, int operation, std::initializer_list<QRhiTexture *> inputs) {
    std::array<QRhiTexture *, 5> bound{}; std::fill(bound.begin(), bound.end(), *inputs.begin()); std::copy(inputs.begin(), inputs.end(), bound.begin()); return run(pass, operation, bound);
  };
  auto *color = hdrInput;
  if (post.bloom.has_value()) {
    const auto &bloom = *post.bloom;
    data.p1[0] = static_cast<float>(bloom.threshold);
    data.p1[2] = static_cast<float>(bloom.intensity);
    data.p1[3] = static_cast<float>(bloom.radius);
    data.p2[3] = static_cast<float>(bloom.softness);
    color = regular(n.bright, 0, {hdrInput}); constexpr std::array<int, 5> kernels{6,10,14,18,22};
    for (int i = 0; i < 5; ++i) {
      const double sigma = double(kernels[i]) / 3.0; data.p0[1] = float(kernels[i]);
      for (int j = 0; j < kernels[i]; ++j) { data.weights[j][0] = static_cast<float>(.39894 * std::exp(-.5 * j * j / (sigma * sigma)) / sigma); }
      data.p0[2] = 1; data.p0[3] = 0; color = regular(n.horizontal[i], 1, {color});
      data.p0[2] = 0; data.p0[3] = 1; color = regular(n.vertical[i], 1, {color});
    }
    color = regular(n.composite, 2, {n.vertical[0].output.texture.get(), n.vertical[1].output.texture.get(), n.vertical[2].output.texture.get(), n.vertical[3].output.texture.get(), n.vertical[4].output.texture.get()});
    color = regular(n.add, 3, {hdrInput, color});
  }
  color = regular(n.tone, 4, {color});
  if (post.vignette.has_value()) {
    const auto &v = *post.vignette;
    data.p2 = {static_cast<float>(v.intensity), static_cast<float>(v.radius), static_cast<float>(v.softness), 0.f};
    color = regular(n.vignette, 5, {color});
  }
  std::array<QRhiTexture *, 1> edgeInputs{color}; auto *edges = run(n.edges, 0, edgeInputs);
  std::array<QRhiTexture *, 3> weightInputs{edges, n.lookups[0].get(), n.lookups[1].get()}; auto *weights = run(n.weights, 0, weightInputs, true);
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

// --- Legacy JSON boundary wrappers (delegated until Wave 3A migrates Scene3D) ---

QRhiTexture *PostFX3D::render(QRhi *rhi, QRhiCommandBuffer *cb, QRhiTexture *hdrInput, QSize size, const Json &environment) {
  return renderTyped(rhi, cb, hdrInput, size, schema::fromJson_NativeGameEnvironment3D(environment));
}

Json PostFX3D::report() const {
  Json out = boundary::postfxReportToJson(reportTyped());
  out["passes"] = state_->completedPasses;
  out["targetBytes"] = state_->bytes;
  out["maxTargetBytes"] = MaxTargetBytes;
  out["smaa"] = "1x-medium";
  out["bloomMips"] = 5;
  return out;
}
} // namespace nodetool::game
