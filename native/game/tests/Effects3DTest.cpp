#include "render/Effects3D.h"
#include "NativeGameJsonCodec.h"
#include <QResource>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <iostream>
#include <memory>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#include <vector>
using namespace nodetool::game;
using Json = nlohmann::json;
static void initializeParticleResources() {
  static bool initialized = false;
  if (!initialized) {
    Q_INIT_RESOURCE(game_pbr_shaders);
    initialized = true;
  }
}
namespace {
void require(bool value, const char *message) {
  if (!value) {
    throw std::runtime_error(message);
  }
}
Json particle(double z = -5) {
  return {{"entityId", "rain"},
          {"emitterId", "rain"},
          {"position", {0, 0, z}},
          {"velocity", {0, -10, 0}},
          {"size", 2},
          {"rotation", 0},
          {"color", {.5, .5, .5}},
          {"opacity", .5},
          {"softness", .5},
          {"render", {{"kind", "billboard"}}}};
}
schema::NativeGameParticleSample typedParticle(double z = -5) {
  schema::NativeGameParticleSample sample;
  sample.entityId = "rain";
  sample.emitterId = "rain";
  sample.position = {0.0, 0.0, z};
  sample.velocity = {0.0, -10.0, 0.0};
  sample.color = {0.5, 0.5, 0.5};
  sample.opacity = 0.5;
  sample.size = 2.0;
  sample.rotation = 0.0;
  sample.softness = 0.5;
  sample.blend = schema::NativeGameParticleSampleBlend::Normal;
  sample.unlit = false;
  sample.render = schema::NativeGameParticleRenderBillboard{"billboard"};
  return sample;
}
bool bitEqual(const ParticleVertex3D &a, const ParticleVertex3D &b) {
  return std::memcmp(&a, &b, sizeof(ParticleVertex3D)) == 0;
}
bool bitEqual(const MeshParticleVertex3D &a, const MeshParticleVertex3D &b) {
  return std::memcmp(&a, &b, sizeof(MeshParticleVertex3D)) == 0;
}
void requireParity(const Effects3D &typed, const Effects3D &legacy,
                   const char *context) {
  require(typed.batches().size() == legacy.batches().size(), context);
  for (std::size_t i = 0; i < typed.batches().size(); ++i) {
    const auto &a = typed.batches()[i];
    const auto &b = legacy.batches()[i];
    require(a.first == b.first && a.count == b.count &&
                std::memcmp(&a.depth, &b.depth, sizeof(float)) == 0 &&
                a.additive == b.additive && a.id == b.id,
            context);
  }
  require(typed.quadVertices().size() == legacy.quadVertices().size(), context);
  for (std::size_t i = 0; i < typed.quadVertices().size(); ++i) {
    require(bitEqual(typed.quadVertices()[i], legacy.quadVertices()[i]),
            context);
  }
  require(typed.meshBatches().size() == legacy.meshBatches().size(), context);
  for (std::size_t i = 0; i < typed.meshBatches().size(); ++i) {
    const auto &a = typed.meshBatches()[i];
    const auto &b = legacy.meshBatches()[i];
    require(std::memcmp(&a.depth, &b.depth, sizeof(float)) == 0 &&
                a.additive == b.additive && a.unlit == b.unlit &&
                a.id == b.id && a.vertices.size() == b.vertices.size(),
            context);
    for (std::size_t j = 0; j < a.vertices.size(); ++j) {
      require(bitEqual(a.vertices[j], b.vertices[j]), context);
    }
  }
}
std::vector<schema::NativeGameParticleSample>
decodeParticlesJson(const Json &frame) {
  std::vector<schema::NativeGameParticleSample> decoded;
  if (!frame.is_object()) {
    return decoded;
  }
  const auto it = frame.find("particles");
  if (it == frame.end() || it->is_null() || !it->is_array()) {
    return decoded;
  }
  decoded.reserve(it->size());
  for (const auto &item : *it) {
    decoded.push_back(schema::fromJson_NativeGameParticleSample(item));
  }
  return decoded;
}
} // namespace
int main() {
  try {
    // Decoded JSON fixture tests
    Effects3D effects;
    ParticleCamera3D camera;
    camera.right = {1, 0, 0};
    camera.up = {0, 1, 0};
    camera.pixelSize = {64, 64};
    effects.prepareGeometryTyped(
        decodeParticlesJson({{"particles", Json::array({particle()})}}), camera);
    require(effects.batches().size() == 1 && effects.batches()[0].count == 6,
            "Billboard emits one quad");
    const auto &vertices = effects.quadVertices();
    require(vertices.size() == 6 && vertices[0].x == -1 &&
                vertices[0].y == -1 && vertices[0].z == -5,
            "Billboard uses camera basis and source size");
    require(std::abs(vertices[0].r - .21404114F) < 1e-7F,
            "Particle RGB converts to linear light");
    require(vertices[0].a == .5F && vertices[0].softness == .5F,
            "Opacity and softness remain resolved");
    auto stretched = particle();
    stretched["size"] = .2;
    stretched["render"] = {
        {"kind", "stretched"}, {"length", 3}, {"speedScale", .1}};
    effects.prepareGeometryTyped(
        decodeParticlesJson({{"particles", Json::array({stretched})}}), camera);
    float minY = 1e9F, maxY = -1e9F;
    for (const auto &v : effects.quadVertices()) {
      minY = std::min(minY, v.y);
      maxY = std::max(maxY, v.y);
    }
    require(std::abs(maxY - minY - 1.6F) < 1e-6F,
            "Stretched quads use speed and authored length");
    camera.transparentDepths = {5};
    effects.prepareGeometryTyped(
        decodeParticlesJson({{"particles",
                              Json::array({particle(-2), particle(-8),
                                           particle(-10)})}}),
        camera);
    require(effects.batches().size() == 2 && effects.batches()[0].count == 12 &&
                effects.batches()[1].count == 6,
            "Model transparency boundaries split globally sorted runs");
    auto debris = particle();
    debris["render"] = {
        {"kind", "mesh"}, {"shape", "tetrahedron"}, {"align", "world"}};
    debris["rotation"] = 1.2;
    effects.prepareGeometryTyped(
        decodeParticlesJson({{"particles", Json::array({debris})}}), camera);
    require(effects.batches().empty() && effects.meshBatches().size() == 1 &&
                effects.meshBatches()[0].vertices.size() == 12,
            "Tetrahedra use the shared lit mesh pass");
    for (const auto &v : effects.meshBatches()[0].vertices) {
      require(std::abs(std::sqrt(v.nx * v.nx + v.ny * v.ny + v.nz * v.nz) - 1) <
                  1e-6F,
              "Debris normals remain unit length");
    }
    debris["render"]["shape"] = "box";
    bool rejected = false;
    try {
      effects.prepareGeometryTyped(
          decodeParticlesJson({{"particles", Json::array({debris})}}), camera);
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected, "Unsupported particle mesh shape rejected");

    // Typed prepareGeometryTyped tests and bit-for-bit parity with decoded Json
    ParticleCamera3D typedCam;
    typedCam.right = {1, 0, 0};
    typedCam.up = {0, 1, 0};
    typedCam.pixelSize = {64, 64};

    Effects3D typedEffects, decodedEffects;
    require(typedEffects.vertexBytes() == 0,
            "Vertex buffer bytes start at zero before GPU prepare");

    // 1. Billboard parity
    {
      const std::vector<schema::NativeGameParticleSample> samples = {
          typedParticle(-5)};
      typedEffects.prepareGeometryTyped(samples, typedCam);
      decodedEffects.prepareGeometryTyped(
          decodeParticlesJson({{"particles", Json::array({particle(-5)})}}),
          typedCam);
      require(typedEffects.batches().size() == 1 &&
                  typedEffects.batches()[0].count == 6 &&
                  !typedEffects.batches()[0].additive &&
                  typedEffects.batches()[0].id == "rain:rain",
              "Typed billboard emits one normal-blended quad");
      requireParity(typedEffects, decodedEffects,
                    "Typed billboard matches decoded Json bit-for-bit");
    }

    // 2. Stretched parity
    {
      auto sample = typedParticle(-5);
      sample.size = 0.2;
      sample.render =
          schema::NativeGameParticleRenderStretched{"stretched", 3.0, 0.1};
      const std::vector<schema::NativeGameParticleSample> samples = {sample};
      typedEffects.prepareGeometryTyped(samples, typedCam);
      decodedEffects.prepareGeometryTyped(
          decodeParticlesJson({{"particles", Json::array({stretched})}}),
          typedCam);
      float sMinY = 1e9F, sMaxY = -1e9F;
      for (const auto &v : typedEffects.quadVertices()) {
        sMinY = std::min(sMinY, v.y);
        sMaxY = std::max(sMaxY, v.y);
      }
      require(std::abs(sMaxY - sMinY - 1.6F) < 1e-6F,
              "Typed stretched quad uses speed and authored length");
      requireParity(typedEffects, decodedEffects,
                    "Typed stretched quad matches decoded Json bit-for-bit");
    }

    // 3. Mesh (lit + unlit) parity
    {
      auto litMesh = typedParticle(-9);
      litMesh.entityId = "rock";
      litMesh.emitterId = "shards";
      litMesh.rotation = 1.2;
      litMesh.unlit = false;
      litMesh.render =
          schema::NativeGameParticleRenderMesh{"mesh", "tetrahedron", "world"};

      auto unlitMesh = typedParticle(-4);
      unlitMesh.entityId = "spark";
      unlitMesh.emitterId = "embers";
      unlitMesh.rotation = 0.5;
      unlitMesh.unlit = true;
      unlitMesh.blend = schema::NativeGameParticleSampleBlend::Additive;
      unlitMesh.render =
          schema::NativeGameParticleRenderMesh{"mesh", "tetrahedron", "world"};

      const std::vector<schema::NativeGameParticleSample> samples = {unlitMesh,
                                                                     litMesh};
      typedEffects.prepareGeometryTyped(samples, typedCam);
      decodedEffects.prepareGeometryTyped(
          decodeParticlesJson(
              {{"particles", Json::array({schema::toJson(unlitMesh),
                                          schema::toJson(litMesh)})}}),
          typedCam);
      require(typedEffects.batches().empty() &&
                  typedEffects.meshBatches().size() == 2 &&
                  typedEffects.meshBatches()[0].vertices.size() == 12 &&
                  !typedEffects.meshBatches()[0].unlit &&
                  !typedEffects.meshBatches()[0].additive &&
                  typedEffects.meshBatches()[0].depth == 9.F &&
                  typedEffects.meshBatches()[1].vertices.size() == 12 &&
                  typedEffects.meshBatches()[1].unlit &&
                  typedEffects.meshBatches()[1].additive &&
                  typedEffects.meshBatches()[1].depth == 4.F,
              "Typed mesh batches sort back-to-front and preserve lit/additive");
      requireParity(typedEffects, decodedEffects,
                    "Typed mesh particles match decoded Json bit-for-bit");
    }

    // 4. Additive vs alpha blending, depth sorting, filtering, transparency
    //    boundaries, and NativeFrame3D convenience overload
    {
      typedCam.transparentDepths = {6.0F};
      auto farAlpha = typedParticle(-10);
      farAlpha.entityId = "far";
      farAlpha.emitterId = "alpha";
      farAlpha.blend = schema::NativeGameParticleSampleBlend::Normal;

      auto farAdditive = typedParticle(-8);
      farAdditive.entityId = "far";
      farAdditive.emitterId = "add";
      farAdditive.blend = schema::NativeGameParticleSampleBlend::Additive;

      auto nearAlpha = typedParticle(-4);
      nearAlpha.entityId = "near";
      nearAlpha.emitterId = "alpha";
      nearAlpha.blend = schema::NativeGameParticleSampleBlend::Normal;

      auto nearStretched = typedParticle(-2);
      nearStretched.entityId = "near";
      nearStretched.emitterId = "streak";
      nearStretched.blend = schema::NativeGameParticleSampleBlend::Normal;
      nearStretched.render =
          schema::NativeGameParticleRenderStretched{"stretched", 2.0, 0.2};

      auto zeroSize = typedParticle(-7);
      zeroSize.size = 0.0;
      auto zeroOpacity = typedParticle(-3);
      zeroOpacity.opacity = 0.0;

      // Intentionally unsorted input order
      const std::vector<schema::NativeGameParticleSample> samples = {
          nearStretched, farAdditive, zeroSize, nearAlpha, zeroOpacity,
          farAlpha};
      typedEffects.prepareGeometryTyped(samples, typedCam);

      Json decodedParticles = Json::array();
      for (const auto &s : samples) {
        decodedParticles.push_back(schema::toJson(s));
      }
      decodedEffects.prepareGeometryTyped(
          decodeParticlesJson({{"particles", decodedParticles}}), typedCam);

      require(typedEffects.batches().size() == 4,
              "Depth, blend mode, render kind and transparency split batches");
      require(typedEffects.batches()[0].id == "far:alpha" &&
                  !typedEffects.batches()[0].additive &&
                  typedEffects.batches()[0].depth == 10.F &&
                  typedEffects.batches()[0].first == 0 &&
                  typedEffects.batches()[0].count == 6,
              "Batch 0 is farthest normal billboard");
      require(typedEffects.batches()[1].id == "far:add" &&
                  typedEffects.batches()[1].additive &&
                  typedEffects.batches()[1].depth == 8.F &&
                  typedEffects.batches()[1].first == 6 &&
                  typedEffects.batches()[1].count == 6,
              "Batch 1 is far additive billboard");
      require(typedEffects.batches()[2].id == "near:alpha" &&
                  !typedEffects.batches()[2].additive &&
                  typedEffects.batches()[2].depth == 4.F &&
                  typedEffects.batches()[2].first == 12 &&
                  typedEffects.batches()[2].count == 6,
              "Batch 2 is near normal billboard across transparency boundary");
      require(typedEffects.batches()[3].id == "near:streak" &&
                  !typedEffects.batches()[3].additive &&
                  typedEffects.batches()[3].depth == 2.F &&
                  typedEffects.batches()[3].first == 18 &&
                  typedEffects.batches()[3].count == 6,
              "Batch 3 is nearest stretched quad");
      requireParity(typedEffects, decodedEffects,
                    "Mixed typed particle scene matches decoded Json bit-for-bit");

      // NativeFrame3D overload parity
      schema::NativeFrame3D frame;
      frame.tick = 42;
      frame.generation = 1;
      frame.sceneId = "test-scene";
      frame.particles = samples;
      Effects3D frameEffects;
      frameEffects.prepareGeometryTyped(frame, typedCam);
      requireParity(frameEffects, typedEffects,
                    "NativeFrame3D prepareGeometryTyped matches span overload");
    }

    // 5. Missing/empty/null particles handling
    {
      decodedEffects.prepareGeometryTyped(decodeParticlesJson(Json::object()),
                                          typedCam);
      require(decodedEffects.batches().empty() &&
                  decodedEffects.meshBatches().empty() &&
                  decodedEffects.quadVertices().empty(),
              "Missing particles key produces empty geometry");
      decodedEffects.prepareGeometryTyped(
          decodeParticlesJson({{"particles", Json::array()}}), typedCam);
      require(decodedEffects.batches().empty() &&
                  decodedEffects.quadVertices().empty(),
              "Empty particles array produces empty geometry");
      decodedEffects.prepareGeometryTyped(
          decodeParticlesJson({{"particles", nullptr}}), typedCam);
      require(decodedEffects.batches().empty() &&
                  decodedEffects.quadVertices().empty(),
              "Null particles field produces empty geometry");
    }

    // 6. Typed error cases: unsupported mesh shape/align, opaque render, budget
    {
      auto badShape = typedParticle();
      badShape.render =
          schema::NativeGameParticleRenderMesh{"mesh", "box", "world"};
      bool caught = false;
      try {
        typedEffects.prepareGeometryTyped(std::span(&badShape, 1), typedCam);
      } catch (const Error &) {
        caught = true;
      }
      require(caught, "Typed unsupported mesh shape rejected");

      auto badAlign = typedParticle();
      badAlign.render = schema::NativeGameParticleRenderMesh{
          "mesh", "tetrahedron", "velocity"};
      caught = false;
      try {
        typedEffects.prepareGeometryTyped(std::span(&badAlign, 1), typedCam);
      } catch (const Error &) {
        caught = true;
      }
      require(caught, "Typed unsupported mesh align rejected");

      auto badRender = typedParticle();
      badRender.render = schema::OpaqueJson{"{\"kind\":\"ribbon\"}"};
      caught = false;
      try {
        typedEffects.prepareGeometryTyped(std::span(&badRender, 1), typedCam);
      } catch (const Error &) {
        caught = true;
      }
      require(caught, "Typed unsupported quad render variant rejected");

      std::vector<schema::NativeGameParticleSample> tooMany(8193,
                                                            typedParticle());
      caught = false;
      try {
        typedEffects.prepareGeometryTyped(tooMany, typedCam);
      } catch (const Error &) {
        caught = true;
      }
      require(caught, "Typed particle draw budget limit enforced");
    }

    // 7. GPU prepareTyped (span & NativeFrame3D) and vertexBytes via Null RHI
    {
      initializeParticleResources();
      QRhiNullInitParams nullParams;
      std::unique_ptr<QRhi> nullRhi(QRhi::create(QRhi::Null, &nullParams));
      require(bool(nullRhi), "Null RHI creation for typed Effects3D tests");

      std::unique_ptr<QRhiTexture> colorTex(nullRhi->newTexture(
          QRhiTexture::RGBA8, {64, 64}, 1, QRhiTexture::RenderTarget));
      require(colorTex->create(), "Null RHI color texture created");
      std::unique_ptr<QRhiTexture> depthTex(
          nullRhi->newTexture(QRhiTexture::R32F, {64, 64}, 1));
      require(depthTex->create(), "Null RHI linear depth texture created");
      std::unique_ptr<QRhiSampler> depthSampler(nullRhi->newSampler(
          QRhiSampler::Nearest, QRhiSampler::Nearest, QRhiSampler::None,
          QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
      require(depthSampler->create(), "Null RHI depth sampler created");

      QRhiTextureRenderTargetDescription rtDesc{
          QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(
          nullRhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(
          target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      require(target->create(), "Null RHI render target created");

      ParticleCamera3D gpuCam;
      gpuCam.right = {1, 0, 0};
      gpuCam.up = {0, 1, 0};
      gpuCam.pixelSize = {64, 64};

      Effects3D gpuEffects;
      QRhiCommandBuffer *cb = nullptr;
      require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
              "Null RHI frame starts");
      auto *updates = nullRhi->nextResourceUpdateBatch();

      // Empty particles skip GPU buffer allocation and depth check
      gpuEffects.prepareTyped(nullRhi.get(), updates, pass.get(),
                              std::span<const schema::NativeGameParticleSample>{},
                              gpuCam);
      require(gpuEffects.vertexBytes() == 0,
              "Empty prepareTyped allocates zero vertex bytes");

      // Non-empty particles without linearDepth throw render error
      auto normalSample = typedParticle(-5);
      auto additiveSample = typedParticle(-3);
      additiveSample.blend = schema::NativeGameParticleSampleBlend::Additive;
      const std::vector<schema::NativeGameParticleSample> gpuSamples = {
          normalSample, additiveSample};
      bool missingDepthCaught = false;
      try {
        gpuEffects.prepareTyped(nullRhi.get(), updates, pass.get(), gpuSamples,
                                gpuCam);
      } catch (const Error &) {
        missingDepthCaught = true;
      }
      require(missingDepthCaught,
              "prepareTyped requires scene linear depth for quad particles");

      // Valid depth/sampler allocates full dynamic vertex buffer and draws
      gpuCam.linearDepth = depthTex.get();
      gpuCam.depthSampler = depthSampler.get();
      gpuEffects.prepareTyped(nullRhi.get(), updates, pass.get(), gpuSamples,
                              gpuCam);
      constexpr std::size_t expectedVertexBytes =
          8192 * 6 * sizeof(ParticleVertex3D);
      require(gpuEffects.vertexBytes() == expectedVertexBytes,
              "prepareTyped allocates expected GPU vertex buffer byte count");
      require(gpuEffects.batches().size() == 2 &&
                  !gpuEffects.batches()[0].additive &&
                  gpuEffects.batches()[1].additive,
              "prepareTyped prepares normal and additive batches");

      cb->beginPass(target.get(), Qt::black, {1.0F, 0}, updates);
      gpuEffects.drawBatch(cb, 0);
      gpuEffects.drawBatch(cb, 1);
      cb->endPass();
      require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
              "Null RHI span prepareTyped frame completes");

      // NativeFrame3D prepareTyped overload + frame caching
      schema::NativeFrame3D frame;
      frame.tick = 10;
      frame.generation = 2;
      frame.sceneId = "main";
      frame.particles = gpuSamples;

      require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
              "Null RHI NativeFrame3D frame starts");
      auto *frameUpdates = nullRhi->nextResourceUpdateBatch();
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.batches().size() == 2 &&
                  gpuEffects.vertexBytes() == expectedVertexBytes,
              "NativeFrame3D prepareTyped populates batches and vertex buffer");
      const auto initialVertices = gpuEffects.quadVertices();
      require(initialVertices.size() == 12,
              "NativeFrame3D prepareTyped emits vertices for both particles");

      // Identical repeat hits cache cleanly without re-uploading
      gpuEffects.prepareTyped(nullRhi.get(), nullptr, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.batches().size() == 2 &&
                  gpuEffects.quadVertices().size() == initialVertices.size(),
              "Identical NativeFrame3D prepareTyped hits cache");
      for (std::size_t i = 0; i < initialVertices.size(); ++i) {
        require(bitEqual(gpuEffects.quadVertices()[i], initialVertices[i]),
                "Cached NativeFrame3D prepareTyped preserves quad vertices");
      }

      // Moving a particle with the exact same tick/generation/scene/pass/camera
      // must invalidate the cache and rebuild quadVertices()
      frame.particles[0].position = {3.5, -1.25, -5.0};
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.quadVertices().size() == 12 &&
                  std::abs(gpuEffects.quadVertices()[0].x - 2.5F) < 1e-6F &&
                  std::abs(gpuEffects.quadVertices()[0].y - (-2.25F)) < 1e-6F &&
                  std::abs(gpuEffects.quadVertices()[0].z - (-5.0F)) < 1e-6F,
              "Moved particle at same tick rebuilds quadVertices()");
      // Identical repeat after particle move hits cache cleanly
      gpuEffects.prepareTyped(nullRhi.get(), nullptr, pass.get(), frame,
                              gpuCam);
      require(std::abs(gpuEffects.quadVertices()[0].x - 2.5F) < 1e-6F,
              "Identical repeat after particle update hits cache");

      // Changing opacity, size, and softness at the same tick invalidates cache
      frame.particles[0].opacity = 0.25;
      frame.particles[0].size = 4.0;
      frame.particles[0].softness = 0.0;
      frame.particles[1].softness = 0.0;
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(std::abs(gpuEffects.quadVertices()[0].x - 1.5F) < 1e-6F &&
                  std::abs(gpuEffects.quadVertices()[0].y - (-3.25F)) < 1e-6F &&
                  std::abs(gpuEffects.quadVertices()[0].a - 0.25F) < 1e-6F &&
                  gpuEffects.quadVertices()[0].softness == 0.0F &&
                  !gpuEffects.requiresLinearDepth(),
              "Opacity/size/softness change at same tick rebuilds quadVertices()");

      // Changing render style, velocity, blend, color, and rotation at the same
      // tick each invalidate the cache
      frame.particles[0].render =
          schema::NativeGameParticleRenderStretched{"stretched", 2.0, 0.2};
      frame.particles[0].velocity = {0.0, 10.0, 0.0};
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      const auto stretchedVertices = gpuEffects.quadVertices();
      frame.particles[0].velocity = {10.0, 0.0, 0.0};
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(!bitEqual(gpuEffects.quadVertices()[0], stretchedVertices[0]),
              "Velocity change at same tick rebuilds stretched quadVertices()");

      frame.particles[0].blend =
          schema::NativeGameParticleSampleBlend::Additive;
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.batches().size() == 2 &&
                  gpuEffects.batches()[0].additive,
              "Blend change at same tick rebuilds batches()");

      frame.particles[0].color = {1.0, 0.0, 0.0};
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.quadVertices()[0].r == 1.0F &&
                  gpuEffects.quadVertices()[0].g == 0.0F &&
                  gpuEffects.quadVertices()[0].b == 0.0F,
              "Color change at same tick rebuilds quadVertices()");

      const auto preRotateVertices = gpuEffects.quadVertices();
      frame.particles[1].rotation = 0.75;
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(!bitEqual(gpuEffects.quadVertices()[6], preRotateVertices[6]),
              "Rotation change at same tick rebuilds quadVertices()");

      // Clearing particles at the same tick invalidates cache and clears batches
      frame.particles.clear();
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.batches().empty() &&
                  gpuEffects.quadVertices().empty(),
              "Clearing particles at same tick invalidates cache");
      // Repeated empty particles hit the O(1) cache path cleanly
      gpuEffects.prepareTyped(nullRhi.get(), nullptr, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.batches().empty(),
              "Repeated empty particles hit cache cleanly");

      // Advancing tick still invalidates cache even with identical particles
      frame.particles = gpuSamples;
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      frame.tick = 11;
      bool tickInvalidated = false;
      try {
        gpuEffects.prepareTyped(nullRhi.get(), nullptr, pass.get(), frame,
                                gpuCam);
      } catch (const Error &) {
        tickInvalidated = true;
      }
      require(tickInvalidated,
              "Advancing tick invalidates NativeFrame3D prepareTyped cache");
      gpuEffects.prepareTyped(nullRhi.get(), frameUpdates, pass.get(), frame,
                              gpuCam);
      require(gpuEffects.batches().size() == 2,
              "NativeFrame3D prepareTyped rebuilds after tick advance");
      cb->resourceUpdate(frameUpdates);
      require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
              "Null RHI NativeFrame3D frame completes");
    }

    std::cout << "3D particle billboard, stretch, transparency, linear color, "
                 "tetrahedron geometry, typed API parity and GPU vertex bytes "
                 "passed\n";
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
