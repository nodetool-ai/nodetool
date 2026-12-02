#include "browser/Bridge.h"
#include "browser/Model.h"
#include "document/Document.h"
#include "service/Dispatcher.h"
#include <array>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <new>
#include <string>
#include <utility>
#include <vector>
using nodetool::game::Json;
namespace {
bool failNextAllocation = false;
void require(bool value, const char *message) {
  if (!value) {
    throw std::runtime_error(message);
  }
}
Json dispatch(std::uint32_t handle, const Json &request) {
  const auto text = request.dump();
  require(ng_dispatch(handle, text.data(), text.size()) >= 0, "dispatch handle");
  return Json::parse(std::string_view(ng_response_pointer(handle), ng_response_length(handle)));
}

struct ScopedTempDir {
  std::filesystem::path path;
  explicit ScopedTempDir(const std::string &prefix) {
    const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
    path = std::filesystem::temp_directory_path() / (prefix + "-" + std::to_string(stamp));
    std::filesystem::create_directories(path);
  }
  ~ScopedTempDir() {
    std::error_code ec;
    std::filesystem::remove_all(path, ec);
  }
  ScopedTempDir(const ScopedTempDir &) = delete;
  ScopedTempDir &operator=(const ScopedTempDir &) = delete;
};

void writeBinaryFile(const std::filesystem::path &path, const std::vector<std::uint8_t> &bytes) {
  std::ofstream out(path, std::ios::binary);
  require(bool(out), "open temp test file");
  out.write(reinterpret_cast<const char *>(bytes.data()),
            static_cast<std::streamsize>(bytes.size()));
  require(bool(out), "write temp test file");
}

void testTypedBrowserModel() {
  using namespace nodetool::game;

  // 1. Boundary JSON -> typed BrowserModelRequest decoding and validation.
  {
    const Json envelope{
        {"protocolVersion", 1},
        {"requestId", "model-req-1"},
        {"operation", "prepareModel"},
        {"id", "hero"},
        {"manifest",
         Json::array(
             {{{"id", "hero"},
               {"kind", "model"},
               {"digest", std::string(64, 'a')},
               {"path", "hero.gltf"},
               {"size", 128},
               {"dependencies", Json::array({"buf"})},
               {"importSettings", {{"maxVertices", 1000}, {"maxIndices", 3000}, {"maxNodes", 64}}}},
              {{"id", "buf"},
               {"kind", "buffer"},
               {"digest", std::string(64, 'b')},
               {"path", "hero.bin"},
               {"size", 36}}})}};
    const auto decoded = browserModelRequestFromJson(envelope);
    require(decoded.id == "hero", "typed request id");
    require(decoded.manifest.size() == 2, "typed request manifest count");
    require(decoded.manifest[0].dependencies == std::vector<std::string>{"buf"},
            "typed request dependencies");
    require(decoded.manifest[0].importSettings.has_value() &&
                decoded.manifest[0].importSettings->maxVertices == 1000 &&
                decoded.manifest[0].importSettings->maxIndices == 3000 &&
                decoded.manifest[0].importSettings->maxNodes == 64,
            "typed request importSettings");
    require(decoded.manifest[1].size == 36 && decoded.manifest[1].dependencies.empty() &&
                !decoded.manifest[1].importSettings.has_value(),
            "typed request optional fields");

    bool rejectedNegativeSize = false;
    try {
      browserModelRequestFromJson({{"id", "hero"},
                                   {"manifest", Json::array({{{"id", "hero"},
                                                              {"kind", "model"},
                                                              {"digest", std::string(64, 'a')},
                                                              {"path", "hero.gltf"},
                                                              {"size", -1}}})}});
    } catch (const Error &error) {
      rejectedNegativeSize = error.code == "validation_error";
    }
    require(rejectedNegativeSize, "negative manifest size rejected");

    bool rejectedNonArrayManifest = false;
    try {
      browserModelRequestFromJson({{"id", "hero"}, {"manifest", Json::object()}});
    } catch (const Error &error) {
      rejectedNonArrayManifest = error.code == "validation_error";
    }
    require(rejectedNonArrayManifest, "non-array manifest rejected");
  }

  // 2. Typed PreparedModel -> BrowserModelResult conversion & JSON boundary encoding.
  {
    PreparedModel prepared;
    ModelPrimitive coloredPrim;
    ModelVertex v0;
    v0.position = {1.0f, 2.0f, 3.0f};
    v0.normal = {0.0f, 1.0f, 0.0f};
    v0.uv = {0.25f, 0.75f};
    v0.color = {0.5f, 0.25f, 0.75f, 1.0f};
    v0.joints = {1, 2, 0, 0};
    v0.weights = {0.6f, 0.4f, 0.0f, 0.0f};
    coloredPrim.vertices.push_back(v0);
    coloredPrim.indices = {0};
    coloredPrim.material = 0;
    coloredPrim.hasVertexColors = true;

    ModelPrimitive plainPrim;
    plainPrim.vertices.push_back(v0);
    plainPrim.indices = {0};
    plainPrim.material = 1;
    plainPrim.hasVertexColors = false;
    prepared.meshes.push_back({coloredPrim, plainPrim});

    ModelMaterial emissiveMat;
    emissiveMat.color = {0.8f, 0.7f, 0.6f, 1.0f};
    emissiveMat.metallic = 0.2f;
    emissiveMat.roughness = 0.4f;
    emissiveMat.emissive = {0.1f, 0.2f, 0.3f};
    emissiveMat.emissiveStrength = 2.5f;
    emissiveMat.image = 0;
    emissiveMat.metallicRoughnessImage = 0;
    emissiveMat.metallicRoughnessSampler = ModelSampler{33071, 33071, 9728, 9728};
    emissiveMat.doubleSided = true;

    ModelMaterial defaultMat;
    defaultMat.emissiveStrength = 1.0f;
    defaultMat.metallicRoughnessImage = -1;
    prepared.materials = {emissiveMat, defaultMat};

    ModelImage verifiedImage;
    verifiedImage.bytes = {137, 80, 78, 71};
    verifiedImage.mimeType = "image/png";
    verifiedImage.source = ModelImageSource{"tex0", 16, 4, std::string(64, 'c')};
    prepared.images.push_back(verifiedImage);

    ModelNode node;
    node.local = identityMatrix();
    node.mesh = 0;
    node.skin = 0;
    prepared.nodes.push_back(node);
    prepared.roots = {0};

    ModelSkin skin;
    skin.joints = {0};
    skin.inverseBind = {identityMatrix()};
    prepared.skins.push_back(skin);

    ModelAnimation anim;
    anim.name = "idle";
    anim.duration = 1.5f;
    anim.channels.push_back(
        AnimationChannel{0, "translation", "LINEAR", {0.0f, 1.5f}, {{0, 0, 0, 0}, {1, 0, 0, 0}}});
    prepared.animations.push_back(anim);
    prepared.sourceJson = Json{{"asset", {{"version", "2.0"}}}}.dump();

    const auto typedResult = buildBrowserModelResult(prepared);
    require(typedResult.meshes.size() == 1 && typedResult.meshes[0].size() == 2,
            "typed result meshes");
    require(typedResult.images.size() == 1 && typedResult.images[0].mimeType == "image/png" &&
                typedResult.images[0].source.assetId == "tex0" &&
                typedResult.images[0].source.offset == 16 &&
                typedResult.images[0].source.length == 4,
            "typed result verified image descriptor");
    require(typedResult.roots == std::vector<int>{0} && typedResult.animations.size() == 1 &&
                typedResult.animations[0].name == "idle",
            "typed result hierarchy and animation");

    const auto encoded = browserModelResultToJson(typedResult);
    require(encoded.at("meshes")[0][0].at("vertices")[0].contains("color"),
            "vertex colors emitted when enabled");
    require(!encoded.at("meshes")[0][1].at("vertices")[0].contains("color"),
            "vertex colors omitted when disabled");
    require(encoded.at("materials")[0].at("emissiveStrength") == 2.5f &&
                encoded.at("materials")[0].at("metallicRoughnessImage") == 0 &&
                encoded.at("materials")[0].at("metallicRoughnessSampler").at("wrapS") == 33071,
            "optional material fields emitted when active");
    require(!encoded.at("materials")[1].contains("emissiveStrength") &&
                !encoded.at("materials")[1].contains("metallicRoughnessImage") &&
                !encoded.at("materials")[1].contains("metallicRoughnessSampler"),
            "optional material fields omitted when default");
    require(!encoded.at("images")[0].contains("bytes") &&
                encoded.at("images")[0].at("source").at("assetId") == "tex0",
            "descriptor-only image wire encoding");
    require(encoded.at("source").at("asset").at("version") == "2.0", "source graph preserved");

    // Missing verified source must fail validation in buildBrowserModelResult.
    PreparedModel missingSource;
    missingSource.images.push_back(ModelImage{{1, 2, 3}, "image/png", std::nullopt});
    bool rejectedUnverifiedImage = false;
    try {
      (void)buildBrowserModelResult(missingSource);
    } catch (const Error &error) {
      rejectedUnverifiedImage = error.code == "validation_error";
    }
    require(rejectedUnverifiedImage, "unverified image source rejected");
  }

  // 3. End-to-end typed preparation against a real filesystem root with digest verification.
  {
    ScopedTempDir temp("nodetool-browser-model-test");
    const std::array<float, 9> positions = {0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f};
    std::vector<std::uint8_t> binBytes(sizeof(positions));
    std::memcpy(binBytes.data(), positions.data(), sizeof(positions));

    const Json gltf{
        {"asset", {{"version", "2.0"}}},
        {"nodes", Json::array({{{"mesh", 0}}})},
        {"meshes",
         Json::array({{{"primitives", Json::array({{{"attributes", {{"POSITION", 0}}}}})}}})},
        {"buffers", Json::array({{{"uri", "triangle.bin"}, {"byteLength", 36}}})},
        {"bufferViews", Json::array({{{"buffer", 0}, {"byteLength", 36}}})},
        {"accessors",
         Json::array(
             {{{"bufferView", 0}, {"componentType", 5126}, {"count", 3}, {"type", "VEC3"}}})}};
    const auto gltfText = gltf.dump();
    std::vector<std::uint8_t> gltfBytes(gltfText.begin(), gltfText.end());

    writeBinaryFile(temp.path / "triangle.gltf", gltfBytes);
    writeBinaryFile(temp.path / "triangle.bin", binBytes);

    BrowserModelRequest request;
    request.id = "model";
    request.manifest = {
        BrowserAssetManifestEntry{"model",
                                  "model",
                                  assetDigest(gltfBytes),
                                  "triangle.gltf",
                                  gltfBytes.size(),
                                  {"vertices"},
                                  std::nullopt},
        BrowserAssetManifestEntry{"vertices",
                                  "buffer",
                                  assetDigest(binBytes),
                                  "triangle.bin",
                                  binBytes.size(),
                                  {},
                                  std::nullopt},
    };

    const auto prepared = prepareBrowserModelTyped(request, temp.path);
    require(prepared.meshes.size() == 1 && prepared.meshes[0].size() == 1 &&
                prepared.meshes[0][0].vertices.size() == 3,
            "typed glTF preparation vertex count");
    require(prepared.nodes.size() == 1 && prepared.nodes[0].mesh == 0,
            "typed glTF preparation node");
    require(std::abs(prepared.meshes[0][0].vertices[1].position[0] - 1.0f) < 1e-5f,
            "typed glTF preparation vertex coordinates");

    const auto wire = browserModelResultToJson(prepared);
    require(wire.at("meshes")[0][0].at("vertices").size() == 3 &&
                wire.at("nodes")[0].at("mesh") == 0,
            "typed glTF preparation JSON boundary encoding");

    // Corrupting the buffer file must fail digest verification.
    writeBinaryFile(temp.path / "triangle.bin", std::vector<std::uint8_t>(36, 0));
    bool rejectedTamperedBuffer = false;
    try {
      (void)prepareBrowserModelTyped(request, temp.path);
    } catch (const std::exception &) {
      rejectedTamperedBuffer = true;
    }
    require(rejectedTamperedBuffer, "typed glTF preparation rejects digest mismatch");

#ifndef __EMSCRIPTEN__
    bool rejectedDefaultBrowserRoot = false;
    try {
      (void)prepareBrowserModelTyped(request);
    } catch (const Error &error) {
      rejectedDefaultBrowserRoot = error.code == "unavailable_capability";
    }
    require(rejectedDefaultBrowserRoot, "default browser root unavailable outside Emscripten");
#endif
  }
}
} // namespace
void *operator new(std::size_t size) {
  if (std::exchange(failNextAllocation, false)) {
    throw std::bad_alloc();
  }
  if (auto *memory = std::malloc(size == 0 ? 1 : size)) {
    return memory;
  }
  throw std::bad_alloc();
}
void operator delete(void *memory) noexcept { std::free(memory); }
void operator delete(void *memory, std::size_t) noexcept { std::free(memory); }
int main() {
  try {
    testTypedBrowserModel();
    {
      nodetool::game::Dispatcher dispatcher;
      unsigned sequence = 0;
      auto request = [&](const std::string &operation) {
        return Json{{"protocolVersion", 1},
                    {"requestId", "recovery-" + std::to_string(++sequence)},
                    {"operation", operation},
                    {"sessionId", "fault"}};
      };
      const Json recoveryDoc = {
          {"engine", "native-cpp-1"},
          {"schemaVersion", 5},
          {"dimension", "2d"},
          {"id", "fault"},
          {"title", "Fault"},
          {"initialSceneId", "scene"},
          {"scenes",
           Json::array({{{"id", "scene"},
                         {"entities",
                          Json::array({{{"id", "actor"},
                                        {"behaviors",
                                         Json::array({{{"id", "go"}, {"scriptId", "go"}}})}}})}},
                        {{"id", "next"}, {"entities", Json::array({{{"id", "other"}}})}}})},
          {"scripts", Json::array({{{"id", "go"},
                                    {"language", "luau"},
                                    {"source", "return function(ctx) return { commands = { { kind "
                                               "= 'transition', sceneId = 'next' } } } end"}}})}};
      auto probeRequest = [&](const std::string &operation) {
        return Json{{"protocolVersion", 1},
                    {"requestId", "probe-" + std::to_string(++sequence)},
                    {"operation", operation},
                    {"sessionId", "probe"}};
      };
      auto probeOpen = probeRequest("open");
      probeOpen["document"] = recoveryDoc;
      require(dispatcher.dispatch(probeOpen).at("status") == "ok", "recovery probe open");
      require(dispatcher.dispatch(probeRequest("start")).at("status") == "ok",
              "recovery probe start");
      unsigned totalChecks = 0;
      nodetool::game::setCancellationCheck([&] { ++totalChecks; });
      require(dispatcher.dispatch(probeRequest("step")).at("status") == "ok",
              "recovery probe step");
      nodetool::game::setCancellationCheck({});
      require(totalChecks >= 2, "recovery probe observed post-checkpoint cancellation point");
      require(dispatcher.dispatch(probeRequest("close")).at("status") == "ok",
              "recovery probe close");

      auto open = request("open");
      open["document"] = recoveryDoc;
      require(dispatcher.dispatch(open).at("status") == "ok", "recovery test open");
      require(dispatcher.dispatch(request("start")).at("status") == "ok", "recovery test start");
      const auto cancellation = std::make_exception_ptr(
          nodetool::game::Error("cancelled", "cancel with failed allocation during recovery"));
      unsigned checks = 0;
      nodetool::game::setCancellationCheck([&] {
        if (++checks == totalChecks) {
          failNextAllocation = true;
          std::rethrow_exception(cancellation);
        }
      });
      const auto failed = dispatcher.dispatch(request("step"));
      nodetool::game::setCancellationCheck({});
      require(!failNextAllocation && failed.at("error").at("code") == "session_faulted",
              "Actual recovery allocation failure faults session");
      for (const auto *operation : {"snapshot", "inspect", "frame", "step", "restore", "reload"}) {
        bool missing = false;
        try {
          dispatcher.dispatch(request(operation));
        } catch (const nodetool::game::Error &error) {
          missing = error.code == "not_found";
        }
        require(missing, "Irrecoverable session is evicted before any later access");
      }
      open["requestId"] = "recovery-reopen";
      require(dispatcher.dispatch(open).at("status") == "ok",
              "Eviction releases document identity for fresh session");
    }
    {
      unsigned calls = 0;
      nodetool::game::setCancellationCheck([&] {
        ++calls;
        throw nodetool::game::Error("cancelled", "installed callback");
      });
      {
        const nodetool::game::CancellationRecoveryScope outer;
        try {
          const nodetool::game::CancellationRecoveryScope inner;
          throw std::runtime_error("nested recovery");
        } catch (const std::runtime_error &) {
        }
        nodetool::game::checkCancellation();
      }
      bool restored = false;
      try {
        nodetool::game::checkCancellation();
      } catch (const nodetool::game::Error &) {
        restored = true;
      }
      nodetool::game::setCancellationCheck({});
      require(restored && calls == 1,
              "Nested recovery exception restores installed cancellation callback");
    }
    auto a = ng_create(), b = ng_create();
    require(a && b && a != b, "independent contexts");
    for (const auto dimension : {"2d", "3d"}) {
      const auto id = std::string(dimension);
      Json document{{"engine", "native-cpp-1"},
                    {"schemaVersion", id == "2d" ? 5 : 4},
                    {"id", id},
                    {"title", id},
                    {"initialSceneId", "scene"},
                    {"scenes", Json::array({{{"id", "scene"},
                                             {"entities", Json::array({{{"id", "box"}}})}}})}};
      document["dimension"] = id;
      auto request = [&](std::string operation) {
        return Json{{"protocolVersion", 1},
                    {"requestId", id + operation},
                    {"operation", operation},
                    {"sessionId", id}};
      };
      auto open = request("open");
      open["document"] = document;
      require(dispatch(a, open).at("status") == "ok", "open dimension");
      require(dispatch(a, open) == dispatch(a, open), "idempotent retry");
      require(dispatch(a, request("start")).at("status") == "ok", "start dimension");
      auto snapshot = dispatch(a, request("snapshot")).at("result");
      require(dispatch(a, request("step")).at("status") == "ok", "step dimension");
      auto restore = request("restore");
      restore["snapshot"] = snapshot;
      require(dispatch(a, restore).at("status") == "ok", "same session restore");
      require(dispatch(b, open).at("status") == "ok", "foreign open");
      require(dispatch(b, request("start")).at("status") == "ok", "foreign start");
      require(dispatch(b, restore).at("status") == "error", "foreign snapshot rejected");
      restore["requestId"] = id + "tamper";
      restore["snapshot"]["tick"] = 999;
      require(dispatch(a, restore).at("status") == "error", "tampered snapshot rejected");
      require(dispatch(a, request("close")).at("status") == "ok", "close dimension");
    }
#ifndef __EMSCRIPTEN__
    const auto prepareError = dispatch(a, {{"protocolVersion", 1},
                                           {"requestId", "prep-host"},
                                           {"operation", "prepareModel"},
                                           {"manifest", Json::array()},
                                           {"id", "model"}});
    require(prepareError.at("status") == "error" &&
                prepareError.at("error").at("code") == "unavailable_capability",
            "bridge prepareModel unavailable outside Emscripten");
#endif
    const std::string malformed = "{\"x\":\"\xff\"}";
    require(ng_dispatch(a, malformed.data(), malformed.size()) == 1, "invalid UTF8 rejected");
    require(ng_dispatch(a, "x", 16 * 1024 * 1024 + 1) == 1, "oversize rejected before read");
    const std::string deeplyNested = std::string(130, '[') + std::string(130, ']');
    require(ng_dispatch(a, deeplyNested.data(), deeplyNested.size()) == 1,
            "excessive JSON nesting rejected");
    const auto nestingError =
        Json::parse(std::string_view(ng_response_pointer(a), ng_response_length(a)));
    require(nestingError.at("error").at("code") == "resource_limit",
            "excessive JSON nesting returns resource_limit");
    ng_destroy(a);
    require(ng_dispatch(a, "{}", 2) == -1 && !ng_response_pointer(a) && ng_response_length(a) == 0,
            "stale handle rejected");
    require(dispatch(b, {{"protocolVersion", 1}, {"requestId", "hello"}, {"operation", "hello"}})
                    .at("status") == "ok",
            "second context survives");
    ng_destroy(b);
    std::cout << "Bridge conformance passed for 2D and 3D\n";
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
