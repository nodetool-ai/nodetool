#include "render/GameViewport.h"
#include <QBuffer>
#include <QGuiApplication>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QSGRendererInterface>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
#include <cmath>
#include <iostream>
#include <limits>
#include <utility>
using namespace nodetool::game;
namespace {
#if QT_CONFIG(vulkan)
QVulkanInstance *vulkanInstance = nullptr;
#endif
void check(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}
QImage capture(GameViewport &item, QQuickRenderControl &control,
               QQuickWindow &window, QSize size) {
  item.setParentItem(window.contentItem());
  item.setSize(size);
  window.resize(size);
  if (!control.initialize()) {
    throw Error("render", "QQuickRenderControl could not initialize the "
                          "requested graphics backend");
  }
  auto *rhi = control.rhi();
  std::unique_ptr<QRhiTexture> texture(rhi->newTexture(
      QRhiTexture::RGBA8, size, 1,
      QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
  std::unique_ptr<QRhiRenderBuffer> depth(
      rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
  if (!texture->create() || !depth->create()) {
    throw Error("render", "Capture target allocation failed");
  }
  QRhiTextureRenderTargetDescription description{
      QRhiColorAttachment(texture.get())};
  description.setDepthStencilBuffer(depth.get());
  std::unique_ptr<QRhiTextureRenderTarget> target(
      rhi->newTextureRenderTarget(description));
  std::unique_ptr<QRhiRenderPassDescriptor> pass(
      target->newCompatibleRenderPassDescriptor());
  target->setRenderPassDescriptor(pass.get());
  if (!target->create()) {
    throw Error("render", "Capture render target creation failed");
  }
  window.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(target.get()));
  QRhiReadbackResult readback;
  const std::size_t count = 4;
  for (std::size_t frame = 0; frame < count; ++frame) {
    item.update();
    QCoreApplication::processEvents();
    control.polishItems();
    control.beginFrame();
    control.sync();
    control.render();
    if (frame + 1 == count) {
      auto *update = rhi->nextResourceUpdateBatch();
      update->readBackTexture({texture.get()}, &readback);
      control.commandBuffer()->resourceUpdate(update);
    }
    control.endFrame();
    if (!item.renderError().isEmpty()) {
      throw Error("render", item.renderError().toStdString());
    }
  }
  rhi->finish();
  if (readback.data.isEmpty()) {
    throw Error("render", "Capture returned no pixels, backend " +
                              std::to_string(int(rhi->backend())) + " device " +
                              rhi->driverInfo().deviceName.toStdString());
  }
  auto image =
      QImage(reinterpret_cast<const uchar *>(readback.data.constData()),
             readback.pixelSize.width(), readback.pixelSize.height(),
             QImage::Format_RGBA8888)
          .copy();
  if (rhi->isYUpInFramebuffer()) {
    image = image.flipped(Qt::Vertical);
  }
  window.setRenderTarget({});
  control.invalidate();
  return image;
}
std::shared_ptr<PreparedModel> quad(ModelMaterial material,
                                    std::array<float, 4> color = {1, 1, 1, 1}) {
  auto model = std::make_shared<PreparedModel>();
  model->source = {{"nodes", AssetJson::array({AssetJson::object()})}};
  model->materials.push_back(material);
  ModelPrimitive primitive;
  primitive.material = 0;
  primitive.hasVertexColors = true;
  for (const auto position : std::array<std::array<float, 3>, 4>{
           {{-1, -1, 0}, {1, -1, 0}, {1, 1, 0}, {-1, 1, 0}}}) {
    ModelVertex vertex;
    vertex.position = position;
    vertex.normal = {0, 0, 1};
    vertex.color = color;
    primitive.vertices.push_back(vertex);
  }
  primitive.indices = {0, 1, 2, 0, 2, 3};
  model->meshes = {{primitive}};
  ModelNode node;
  node.local = identityMatrix();
  node.mesh = 0;
  model->nodes.push_back(node);
  model->roots = {0};
  return model;
}
schema::NativeGameEnvironment3D environment() {
  schema::NativeGameEnvironment3D env;
  env.background = "#000000";
  env.ambient.color = "#ffffff";
  env.ambient.intensity = 1.0;
  env.sky = schema::NativeGameEnvironment3DSkyColor{.kind = "color"};
  env.shadows.enabled = false;
  env.postProcessing.enabled = true;
  env.postProcessing.toneMapping = "agx";
  env.postProcessing.antialias = "smaa";
  env.postProcessing.exposure = 1.0;
  return env;
}
QImage render(const std::shared_ptr<PreparedModel> &model, bool pbr = true,
              bool shadows = false, bool caster = true,
              bool surfaceLight = false) {
  auto models = std::make_shared<RenderModels>();
  (*models)["quad"] = model;
  schema::NativeFrame3D frame;
  frame.dimension = "3d";
  frame.tick = 0;
  schema::NativeGameFixedCamera cam;
  cam.position = {0.0, 0.0, 4.0};
  cam.target = {0.0, 0.0, 0.0};
  cam.near = 0.1;
  cam.far = 20.0;
  frame.camera = cam;
  if (caster) {
    schema::NativeFrameEntity3D entity;
    entity.id = "quad";
    schema::NativeFrameEntity3DVisualModel visual;
    visual.kind = "model";
    visual.assetId = "quad";
    entity.visual = visual;
    frame.entities.push_back(std::move(entity));
  }
  if (pbr) {
    frame.environment = environment();
  }
  if (surfaceLight) {
    frame.environment->ambient.intensity = 0.1;
    schema::NativeFrameEntity3D lightEntity;
    lightEntity.id = "surface-light";
    lightEntity.transform.rotation = {0.0, 0.14943813, 0.0, 0.98877108};
    schema::NativeGameLight3DDirectional light;
    light.kind = "directional";
    light.color = "#ffffff";
    light.intensity = 2.0;
    light.castShadow = false;
    lightEntity.light3d = light;
    frame.entities.push_back(std::move(lightEntity));
  }
  if (shadows) {
    frame.environment->ambient.intensity = 0.05;
    frame.environment->shadows.enabled = true;
    frame.environment->shadows.mapSize = int64_t{512};
    schema::NativeGameEnvironment3DShadowsCascades cascades;
    cascades.count = 2;
    cascades.maxDistance = 20.0;
    frame.environment->shadows.cascades = cascades;
    ModelMaterial receiver;
    receiver.metallic = 0;
    receiver.doubleSided = true;
    (*models)["receiver"] = quad(receiver);
    schema::NativeFrameEntity3D receiverEntity;
    receiverEntity.id = "receiver";
    receiverEntity.transform.position = {0.0, 0.0, -1.0};
    receiverEntity.transform.scale = {3.0, 3.0, 1.0};
    schema::NativeFrameEntity3DVisualModel receiverVisual;
    receiverVisual.kind = "model";
    receiverVisual.assetId = "receiver";
    receiverVisual.castShadow = false;
    receiverEntity.visual = receiverVisual;
    frame.entities.push_back(std::move(receiverEntity));
    schema::NativeFrameEntity3D lightEntity;
    lightEntity.id = "light";
    lightEntity.transform.rotation = {0.0, 0.38268343, 0.0, 0.92387953};
    schema::NativeGameLight3DDirectional light;
    light.kind = "directional";
    light.color = "#ffffff";
    light.intensity = 3.0;
    light.castShadow = true;
    lightEntity.light3d = light;
    frame.entities.push_back(std::move(lightEntity));
  }
  auto mailbox = std::make_shared<FrameMailbox>();
  mailbox->publishTyped(schema::NativeFrame{std::move(frame)});
  QQuickRenderControl control;
  QQuickWindow window(&control);
#if QT_CONFIG(vulkan)
  if (vulkanInstance) {
    window.setVulkanInstance(vulkanInstance);
  }
#endif
  schema::NativeGame3dDocument doc;
  doc.dimension = "3d";
  GameViewport viewport;
  viewport.setDocumentTyped(schema::NativeGameDocument{std::move(doc)});
  viewport.setModels(models);
  viewport.setImages(std::make_shared<RenderImages>());
  viewport.setFonts(std::make_shared<RenderFonts>());
  viewport.setMailbox(mailbox);
  const auto image = capture(viewport, control, window, {128, 128});
  if (shadows) {
    const auto &report = viewport.reportTyped();
    const int shadowLayers = std::stoi(report.extras.at("shadowLayers").raw);
    const int shadowDrawCalls =
        std::stoi(report.extras.at("shadowDrawCalls").raw);
    check(shadowLayers > 0, "Shadow fixture must allocate shadow layers");
    check(shadowDrawCalls == (caster ? shadowLayers : 0),
          "Shadow fixture must submit its caster for every shadow layer");
  }
  return image;
}
int distance(const QImage &a, const QImage &b, bool receiverOnly = false) {
  int difference = 0;
  for (int y = 0; y < a.height(); ++y) {
    for (int x = 0; x < a.width(); ++x) {
      if (receiverOnly && x >= 32 && x <= 96) {
        continue;
      }
      const auto p = a.pixelColor(x, y), q = b.pixelColor(x, y);
      difference += std::abs(p.red() - q.red()) +
                    std::abs(p.green() - q.green()) +
                    std::abs(p.blue() - q.blue());
    }
  }
  return difference;
}
std::shared_ptr<PreparedModel> metallicRoughnessQuad(ModelMaterial material,
                                                    const QImage &map) {
  material.metallicRoughnessImage = 0;
  material.metallicRoughnessSampler = {33071, 33071, 9728, 9728};
  auto model = quad(material);
  for (auto &vertex : model->meshes[0][0].vertices) {
    vertex.uv = {(vertex.position[0] + 1) * .5F,
                 (vertex.position[1] + 1) * .5F};
  }
  QByteArray encoded;
  QBuffer buffer(&encoded);
  check(buffer.open(QIODevice::WriteOnly) && map.save(&buffer, "PNG"),
        "Metallic-roughness test map must encode");
  ModelImage image;
  image.bytes.assign(encoded.begin(), encoded.end());
  image.mimeType = "image/png";
  model->images.push_back(std::move(image));
  return model;
}
void metallicRoughnessChecks() {
  ModelMaterial material;
  material.color = {.7F, .35F, .12F, 1};
  material.metallic = .7F;
  material.roughness = .8F;
  material.doubleSided = true;
  QImage uniform(1, 1, QImage::Format_RGBA8888);
  uniform.fill(QColor(255, 255, 255, 255));
  const auto absent = render(quad(material), true, false, true, true);
  check(distance(absent, render(metallicRoughnessQuad(material, uniform), true,
                                false, true, true)) == 0,
        "White metallic-roughness map must preserve absent-map pixels exactly");
  uniform.fill(QColor(21, 128, 64, 37));
  const auto mapped = render(metallicRoughnessQuad(material, uniform), true,
                             false, true, true);
  auto equivalent = material;
  equivalent.roughness *= 128.F / 255.F;
  equivalent.metallic *= 64.F / 255.F;
  check(distance(mapped, render(quad(equivalent), true, false, true, true)) <= 8,
        "Linear G roughness and B metalness must multiply factors exactly once");
  uniform.fill(QColor(230, 128, 64, 244));
  check(distance(mapped, render(metallicRoughnessQuad(material, uniform), true,
                                false, true, true)) == 0,
        "Metallic-roughness sampling must ignore red and alpha channels");
  QImage varying(2, 1, QImage::Format_RGBA8888);
  varying.setPixelColor(0, 0, QColor(0, 32, 224, 255));
  varying.setPixelColor(1, 0, QColor(0, 224, 32, 255));
  const auto varied = render(metallicRoughnessQuad(material, varying), true,
                             false, true, true);
  auto left = material, right = material;
  left.roughness *= 32.F / 255.F; left.metallic *= 224.F / 255.F;
  right.roughness *= 224.F / 255.F; right.metallic *= 32.F / 255.F;
  const auto leftReference = render(quad(left), true, false, true, true);
  const auto rightReference = render(quad(right), true, false, true, true);
  check(distance(leftReference, rightReference) > 100,
        "Metallic-roughness fixture must respond to distinct factors");
  for (const auto [x, reference] :
       {std::pair{48, &leftReference}, std::pair{80, &rightReference}}) {
    const auto actual = varied.pixelColor(x, 64), expected = reference->pixelColor(x, 64);
    check(std::abs(actual.red() - expected.red()) <= 1 &&
              std::abs(actual.green() - expected.green()) <= 1 &&
              std::abs(actual.blue() - expected.blue()) <= 1,
          "Varying metallic-roughness map must follow mesh UVs and its sampler");
  }
}
} // namespace
int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  try {
#if QT_CONFIG(vulkan)
    QVulkanInstance vulkan;
    if (qgetenv("QSG_RHI_BACKEND") == "vulkan") {
      QQuickWindow::setGraphicsApi(QSGRendererInterface::Vulkan);
      check(vulkan.create(), "Material test Vulkan instance unavailable");
      vulkanInstance = &vulkan;
    }
#endif
    metallicRoughnessChecks();
    ModelMaterial material;
    material.metallic = 0;
    material.doubleSided = true;
    material.color = {.8F, .6F, .4F, .8F};
    auto colored = quad(material, {.25F, .5F, 1.F, .5F});
    auto multiplied = material;
    multiplied.color = {.2F, .3F, .4F, .4F};
    for (const bool pbr : {false, true}) {
      const auto a = render(colored, pbr), b = render(quad(multiplied), pbr);
      check(distance(a, b) <= 8,
            "Vertex RGB must multiply linear base color once");
      check(a.pixelColor(64, 64).blue() > 20,
            "Color fixture must draw visible pixels");
    }
    auto gradientMaterial = material;
    gradientMaterial.color = {1, 1, 1, 1};
    auto gradient = quad(gradientMaterial);
    auto &gradientVertices = gradient->meshes[0][0].vertices;
    for (auto &vertex : gradientVertices) {
      vertex.color = vertex.position[0] < 0 ? std::array<float, 4>{1, 0, 0, 1}
                                            : std::array<float, 4>{0, 0, 1, 1};
    }
    for (const bool pbr : {false, true}) {
      const auto image = render(gradient, pbr);
      const auto left = image.pixelColor(48, 64);
      const auto middle = image.pixelColor(64, 64);
      const auto right = image.pixelColor(80, 64);
      check(left.red() > left.blue() + 15 && right.blue() > right.red() + 15,
            "Per-vertex RGB must vary across the primitive");
      check(middle.red() > 20 && middle.blue() > 20,
            "Per-vertex RGB must interpolate between endpoints");
    }
    for (auto &vertex : gradientVertices) {
      vertex.color = {1, 1, 1, vertex.position[0] < 0 ? 0.F : 1.F};
    }
    gradient->materials[0].alphaMode = "BLEND";
    const auto blendedGradient = render(gradient);
    check(blendedGradient.pixelColor(80, 64).red() >
              blendedGradient.pixelColor(48, 64).red() + 15,
          "Per-vertex BLEND alpha must interpolate across the primitive");
    gradient->materials[0].alphaMode = "MASK";
    const auto maskedGradient = render(gradient);
    check(maskedGradient.pixelColor(48, 64).red() < 5 &&
              maskedGradient.pixelColor(80, 64).red() > 20,
          "Interpolated vertex alpha must cross the MASK cutoff");
    const auto opaque = render(colored);
    for (auto &vertex : colored->meshes[0][0].vertices) {
      vertex.color[3] = 0;
    }
    check(distance(opaque, render(colored)) == 0,
          "OPAQUE must ignore vertex alpha");
    colored->materials[0].alphaMode = "MASK";
    const auto masked = render(colored),
               background = render(colored, true, false, false);
    check(distance(masked, background) == 0,
          "MASK must discard multiplied vertex alpha");
    colored->materials[0].alphaMode = "BLEND";
    for (auto &vertex : colored->meshes[0][0].vertices) {
      vertex.color[3] = .5F;
    }
    multiplied.alphaMode = "BLEND";
    check(distance(render(colored), render(quad(multiplied))) <= 8,
          "BLEND must multiply vertex and material alpha once");
    auto emission = material;
    emission.color = {0, 0, 0, 1};
    emission.emissive = {.1F, .08F, .03F};
    emission.emissiveStrength = 2.8F;
    auto equivalent = emission;
    equivalent.emissive = {.28F, .224F, .084F};
    equivalent.emissiveStrength = 1;
    check(distance(render(quad(emission)), render(quad(equivalent))) <= 8,
          "Emissive strength must scale factor once");
    emission.emissive = {1, 1, 1};
    emission.emissiveStrength = std::numeric_limits<float>::max();
    const auto extreme = render(quad(emission));
    check(extreme.pixelColor(64, 64).red() > 240,
          "Extreme finite emission must survive half-float output without NaN "
          "black");
    auto maskMaterial = material;
    maskMaterial.alphaMode = "MASK";
    auto shadowCaster = quad(maskMaterial, {1, 1, 1, 0});
    const auto noCaster = render(shadowCaster, true, true, false);
    check(distance(render(shadowCaster, true, true), noCaster) <= 8,
          "MASK shadow must use vertex alpha");
    for (auto &vertex : shadowCaster->meshes[0][0].vertices) {
      vertex.color[3] = 1;
    }
    const auto opaqueCaster = render(shadowCaster, true, true);
    check(distance(opaqueCaster, noCaster, true) > 100,
          "Shadow fixture must respond to an opaque caster");
    std::cout
        << "Material RGB, alpha, emission and shadow pixel checks passed\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
