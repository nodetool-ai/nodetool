#include "NativeGameJsonCodec.h"
#include "browser/BinaryFrame.h"
#include "browser/Bridge.h"
#include "browser/Model.h"
#include "document/Document.h"
#include "network/InMemoryTransport.h"
#include "network/Protocol.h"
#include "server/MatchServer.h"
#include "service/Dispatcher.h"
#include <array>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <new>
#include <span>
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

void writeU32LE(std::vector<std::uint8_t> &buf, std::size_t offset, std::uint32_t v) {
  buf[offset + 0] = static_cast<std::uint8_t>(v & 0xFFu);
  buf[offset + 1] = static_cast<std::uint8_t>((v >> 8u) & 0xFFu);
  buf[offset + 2] = static_cast<std::uint8_t>((v >> 16u) & 0xFFu);
  buf[offset + 3] = static_cast<std::uint8_t>((v >> 24u) & 0xFFu);
}

void writeU64LE(std::vector<std::uint8_t> &buf, std::size_t offset, std::uint64_t v) {
  for (unsigned i = 0; i < 8u; ++i) {
    buf[offset + i] = static_cast<std::uint8_t>((v >> (i * 8u)) & 0xFFu);
  }
}

void expectDecodeBinaryFrameThrows(std::span<const std::uint8_t> data, const char *label) {
  bool threw = false;
  try {
    (void)nodetool::game::browser::decodeBinaryFrame(data);
  } catch (const nodetool::game::Error &) {
    threw = true;
  }
  require(threw, label);
}

void testBinaryFrameParityAndBounds() {
  using namespace nodetool::game;
  using namespace nodetool::game::browser;

  // 1. 3D binary vs JSON exact parity across 15 ticks (physics, camera, entities, HUD, UI,
  //    environment, lights, events, presentationEvents, hostRequests, queryResults, logs).
  {
    const Json doc3d = {
        {"engine", "native-cpp-1"},
        {"schemaVersion", 4},
        {"dimension", "3d"},
        {"id", "bin-parity-3d"},
        {"title", "Binary Parity 3D"},
        {"initialSceneId", "main"},
        {"presentation", {{"aspectRatio", 1.7777777777777777}, {"hudWidth", 1280}, {"hudHeight", 720}}},
        {"hud",
         Json::array({{{"kind", "text"},
                       {"id", "hud-score"},
                       {"bounds", Json::array({0.02, 0.02, 0.25, 0.06})},
                       {"text", "Score {score}"}},
                      {{"kind", "button"},
                       {"id", "hud-restart"},
                       {"bounds", Json::array({0.8, 0.02, 0.16, 0.06})},
                       {"text", "Restart"},
                       {"action", "restart"}}})},
        {"ui",
         {{"safeArea", true},
          {"nodes",
           Json::array({{{"kind", "panel"},
                         {"id", "panel-root"},
                         {"width", 200},
                         {"height", 60},
                         {"visible", true},
                         {"color", "#112233"}},
                        {{"kind", "text"},
                         {"id", "lbl"},
                         {"parent", "panel-root"},
                         {"text", "Ready"},
                         {"align", "center"}},
                        {{"kind", "bar"},
                         {"id", "hp"},
                         {"parent", "panel-root"},
                         {"width", 160},
                         {"height", 16},
                         {"value", 80},
                         {"max", 100},
                         {"direction", "leftToRight"}}})}}},
        {"scenes",
         Json::array({{{"id", "main"},
                       {"environment",
                        {{"background", "#182030"},
                         {"ambient", {{"color", "#ffffff"}, {"intensity", 0.5}}},
                         {"shadows", {{"enabled", true}, {"mapSize", 1024}, {"extent", 20.0}}},
                         {"postProcessing",
                          {{"enabled", true},
                           {"exposure", 1.1},
                           {"toneMapping", "agx"},
                           {"antialias", "smaa"}}}}},
                       {"entities",
                        Json::array({{{"id", "floor"},
                                      {"body", {{"type", "static"}}},
                                      {"transform", {{"position", Json::array({0, -0.5, 0})}}},
                                      {"collider",
                                       {{"shape", "box"}, {"halfExtents", Json::array({20, 0.5, 20})}}},
                                      {"visual",
                                       {{"kind", "primitive"},
                                        {"shape", "box"},
                                        {"size", Json::array({40, 1, 40})},
                                        {"color", Json::array({0.3, 0.4, 0.5, 1.0})},
                                        {"material",
                                         {{"color", "#445566"},
                                          {"metalness", 0.1},
                                          {"roughness", 0.8},
                                          {"opacity", 1.0}}}}}},
                                     {{"id", "sun"},
                                      {"transform", {{"position", Json::array({5, 10, 5})}}},
                                      {"light3d",
                                       {{"kind", "directional"},
                                        {"color", "#fff8ee"},
                                        {"intensity", 2.0},
                                        {"castShadow", true}}}},
                                     {{"id", "crate"},
                                      {"transform", {{"position", Json::array({2.5, 1.0, 0})}}},
                                      {"body", {{"type", "dynamic"}, {"mass", 2.0}}},
                                      {"collider",
                                       {{"shape", "box"}, {"halfExtents", Json::array({0.5, 0.5, 0.5})}}},
                                      {"visual",
                                       {{"kind", "primitive"},
                                        {"shape", "box"},
                                        {"color", Json::array({0.7, 0.5, 0.3, 1.0})}}}},
                                     {{"id", "hero"},
                                      {"transform", {{"position", Json::array({0, 1.0, 0})}}},
                                      {"character", {{"speed", 5.0}, {"jumpSpeed", 6.0}}},
                                      {"collider",
                                       {{"shape", "capsule"}, {"radius", 0.4}, {"halfHeight", 0.5}}},
                                      {"visual",
                                       {{"kind", "primitive"},
                                        {"shape", "capsule"},
                                        {"color", Json::array({0.9, 0.3, 0.2, 1.0})}}},
                                      {"gameplay", {{"health", 95}, {"scoreValue", 10}}},
                                      {"behaviors",
                                       Json::array({{{"id", "b3d"}, {"scriptId", "s3d"}}})}}})}}})},
        {"scripts",
         Json::array({{{"id", "s3d"},
                       {"language", "luau"},
                       {"source",
                        "return { onFixedUpdate = function(ctx) "
                        "command({ kind = 'score', amount = 2 }) "
                        "command({ kind = 'query', queryId = 'ray1', origin = {0, 4, 0}, direction = {0, -1, 0}, maxDistance = 10 }) "
                        "if ctx.tick == 2 then "
                        "  command({ kind = 'emit', name = 'ping', data = { step = ctx.tick } }) "
                        "  command({ kind = 'ui', id = 'lbl', text = 'Tick2' }) "
                        "  command({ kind = 'save', scope = 'progress', slot = 's1', data = { ok = true } }) "
                        "  log('hello3d') "
                        "end "
                        "end }"}}})}};

    const auto hJson = ng_create();
    const auto hBin = ng_create();
    require(hJson != 0 && hBin != 0, "create 3D parity contexts");

    auto openJ = Json{{"protocolVersion", 1}, {"requestId", "j-open3"}, {"operation", "open"},
                      {"sessionId", "s3"}, {"document", doc3d}};
    auto startJ = Json{{"protocolVersion", 1}, {"requestId", "j-start3"}, {"operation", "start"},
                       {"sessionId", "s3"}, {"seed", 42}};
    const auto startJsonFrame = dispatch(hJson, openJ);
    if (startJsonFrame.at("status") != "ok") {
      std::cerr << "open3D error: " << startJsonFrame.dump() << '\n';
    }
    require(startJsonFrame.at("status") == "ok", "json 3D open");
    const auto startBinOpen = dispatch(hBin, openJ);
    require(startBinOpen.at("status") == "ok", "bin 3D open");
    const auto jStartRes = dispatch(hJson, startJ);
    require(jStartRes.at("status") == "ok", "json 3D start");
    require(dispatch(hBin, startJ).at("status") == "ok", "bin 3D start");

    // Check ng_frame_binary matches JSON start frame exactly.
    require(ng_frame_binary(hBin, "s3", 2) == 0, "ng_frame_binary 3D ok");
    require(ng_binary_frame_seq(hBin) == 1u, "ng_frame_binary 3D seq 1");
    {
      const auto *ptr = ng_binary_frame_pointer(hBin);
      const auto len = ng_binary_frame_length(hBin);
      require(ptr != nullptr && len >= kBinaryFrameHeaderBytes, "binary 3D start frame range");
      std::uint64_t decodedSeq = 0;
      const auto decoded = decodeBinaryFrame(std::span<const std::uint8_t>(ptr, len), &decodedSeq);
      require(decodedSeq == 1u, "decoded 3D start frameSeq matches");
      const auto decodedJson = schema::toJson(decoded);
      require(decodedJson == jStartRes.at("result"), "3D start frame binary vs JSON parity");
    }

    std::vector<std::uint8_t> inputBytes;
    std::vector<std::uint8_t> lastGood3DFrame;
    for (int t = 0; t < 15; ++t) {
      TickInput ti;
      ti.move = Vec3{t < 8 ? 0.75 : -0.25, 0.0, 0.5};
      ti.jump = (t == 1 || t == 7);
      ti.look = schema::NativeGame2dVector{0.05 * t, -0.02};
      ti.actions["fire"] = (t % 3 == 0);
      encodeBinaryTickInput("s3", ti, inputBytes);

      const Json stepReq = {
          {"protocolVersion", 1},
          {"requestId", "j-step3-" + std::to_string(t)},
          {"operation", "step"},
          {"sessionId", "s3"},
          {"input",
           {{"move", Json::array({t < 8 ? 0.75 : -0.25, 0.0, 0.5})},
            {"jump", ti.jump},
            {"look", {{"x", 0.05 * t}, {"y", -0.02}}},
            {"actions", {{"fire", t % 3 == 0}}}}}};
      const auto jRes = dispatch(hJson, stepReq);
      require(jRes.at("status") == "ok", "json 3D step ok");

      require(ng_step_binary(hBin, inputBytes.data(),
                             static_cast<std::uint32_t>(inputBytes.size())) == 0,
              "binary 3D step ok");
      require(ng_binary_frame_seq(hBin) == static_cast<std::uint32_t>(t + 2),
              "binary 3D frameSeq monotonic");
      const auto *ptr = ng_binary_frame_pointer(hBin);
      const auto len = ng_binary_frame_length(hBin);
      require(ptr != nullptr && len >= kBinaryFrameHeaderBytes, "binary 3D step frame range");
      if (t == 2) {
        lastGood3DFrame.assign(ptr, ptr + len);
      }
      std::uint64_t decodedSeq = 0;
      const auto decoded = decodeBinaryFrame(std::span<const std::uint8_t>(ptr, len), &decodedSeq);
      require(decodedSeq == static_cast<std::uint64_t>(t + 2), "decoded 3D step seq");
      const auto decodedJson = schema::toJson(decoded);
      require(decodedJson == jRes.at("result"), "3D step frame exact binary vs JSON parity");
    }

    // 2. Malformed / truncated / out-of-range / NaN buffer rejection on a valid 3D binary frame.
    require(!lastGood3DFrame.empty(), "captured valid 3D binary frame");
    // Truncated header
    expectDecodeBinaryFrameThrows(
        std::span<const std::uint8_t>(lastGood3DFrame.data(), kBinaryFrameHeaderBytes - 1),
        "reject truncated binary header");
    // Bad magic
    {
      auto bad = lastGood3DFrame;
      writeU32LE(bad, 0, 0xDEADBEEFu);
      expectDecodeBinaryFrameThrows(bad, "reject bad magic");
    }
    // Unsupported version
    {
      auto bad = lastGood3DFrame;
      writeU32LE(bad, 4, 99u);
      expectDecodeBinaryFrameThrows(bad, "reject unsupported version");
    }
    // Invalid dimension
    {
      auto bad = lastGood3DFrame;
      writeU32LE(bad, 8, 4u);
      expectDecodeBinaryFrameThrows(bad, "reject invalid dimension");
    }
    // NaN score
    {
      auto bad = lastGood3DFrame;
      writeU64LE(bad, 40, std::bit_cast<std::uint64_t>(std::numeric_limits<double>::quiet_NaN()));
      expectDecodeBinaryFrameThrows(bad, "reject NaN score");
    }
    // +Inf health
    {
      auto bad = lastGood3DFrame;
      writeU64LE(bad, 48, std::bit_cast<std::uint64_t>(std::numeric_limits<double>::infinity()));
      expectDecodeBinaryFrameThrows(bad, "reject Inf health");
    }
    // Mismatched totalBytes
    {
      auto bad = lastGood3DFrame;
      writeU32LE(bad, 60, static_cast<std::uint32_t>(bad.size() + 16));
      expectDecodeBinaryFrameThrows(bad, "reject mismatched totalBytes");
    }
    // Bad section stride (Entities section = index 5, descriptor at 64 + 5*16 = 144, stride at +8)
    {
      auto bad = lastGood3DFrame;
      writeU32LE(bad, 64 + 5 * 16 + 8, kStrideEntity3D + 4);
      expectDecodeBinaryFrameThrows(bad, "reject bad entity stride");
    }
    // Out-of-bounds section offset (Entities offset = 64 + 5*16 = 144)
    {
      auto bad = lastGood3DFrame;
      writeU32LE(bad, 64 + 5 * 16, static_cast<std::uint32_t>(bad.size()));
      expectDecodeBinaryFrameThrows(bad, "reject out-of-bounds section offset");
    }
    // Out-of-bounds string index (sceneIdStrIdx at offset 56)
    {
      auto bad = lastGood3DFrame;
      writeU32LE(bad, 56, 999999u);
      expectDecodeBinaryFrameThrows(bad, "reject out-of-bounds string index");
    }
    // Binary input validation failures
    {
      TickInput badMoveDim;
      badMoveDim.move = schema::NativeGame2dVector{1.0, 0.0};
      encodeBinaryTickInput("s3", badMoveDim, inputBytes);
      require(ng_step_binary(hBin, inputBytes.data(),
                             static_cast<std::uint32_t>(inputBytes.size())) == 1,
              "reject 2D move on 3D session");
      require(ng_binary_frame_length(hBin) == 0 && ng_binary_error_length(hBin) > 0,
              "failed binary step clears frame and records error");
    }
    {
      TickInput good;
      good.move = Vec3{1.0, 0.0, 0.0};
      encodeBinaryTickInput("s3", good, inputBytes);
      // Corrupt move[0] (offset 16 in NGBI header) to NaN
      writeU64LE(inputBytes, 16,
                 std::bit_cast<std::uint64_t>(std::numeric_limits<double>::quiet_NaN()));
      require(ng_step_binary(hBin, inputBytes.data(),
                             static_cast<std::uint32_t>(inputBytes.size())) == 1,
              "reject NaN in binary tick input");
    }
    require(ng_step_binary(hBin, nullptr, 10) == 1, "reject null binary input");
    require(ng_step_binary(99999u, inputBytes.data(), 10) == -1, "reject invalid handle");

    // Packet hook bounds checks
    {
      const std::array<std::uint8_t, 8> pkt = {1, 2, 3, 4, 5, 6, 7, 8};
      require(ng_pop_packet(hBin) == 0 && ng_packet_length(hBin) == 0, "empty outbound packet pop");
      require(ng_push_packet(hBin, nullptr, 8) == 1, "reject null packet");
      require(ng_push_packet(hBin, pkt.data(), 0) == 1, "reject zero-length packet");
      require(ng_push_packet(hBin, pkt.data(), static_cast<std::uint32_t>(kBinaryMaxPacketBytes + 1)) == 1,
              "reject oversize packet");
      for (int i = 0; i < 64; ++i) {
        require(ng_push_packet(hBin, pkt.data(), static_cast<std::uint32_t>(pkt.size())) == 0,
                "enqueue packet within queue cap");
      }
      require(ng_push_packet(hBin, pkt.data(), static_cast<std::uint32_t>(pkt.size())) == 1,
              "reject packet when queue cap reached");
      require(ng_push_packet(99999u, pkt.data(), 8) == -1, "push packet rejects invalid handle");
      require(ng_pop_packet(99999u) == -1, "pop packet rejects invalid handle");
    }

    ng_destroy(hJson);
    ng_destroy(hBin);
  }

  // 3. 2D binary vs JSON exact parity across 15 ticks (sprites, animator, tilemap, camera2d,
  //    lighting, backgrounds, HUD, contacts, events, logs).
  {
    const Json doc2d = {
        {"engine", "native-cpp-1"},
        {"schemaVersion", 5},
        {"dimension", "2d"},
        {"id", "bin-parity-2d"},
        {"title", "Binary Parity 2D"},
        {"initialSceneId", "stage"},
        {"gravity", {{"x", 0}, {"y", 0}}},
        {"hud",
         Json::array({{{"kind", "text"},
                       {"id", "score2d"},
                       {"bounds", Json::array({0.02, 0.02, 0.3, 0.06})},
                       {"text", "Score {score}"}}})},
        {"lighting",
         {{"ambient", {{"color", "#334455"}, {"intensity", 0.6}}},
          {"points",
           Json::array({{{"x", 2.0},
                         {"y", 1.0},
                         {"color", "#ffeeaa"},
                         {"intensity", 1.2},
                         {"radius", 6.0},
                         {"falloff", 1.5}}})}}},
        {"backgrounds",
         Json::array({{{"id", "bg1"},
                       {"assetId", "sky"},
                       {"width", 16.0},
                       {"height", 9.0},
                       {"layer", -100},
                       {"origin", {{"x", 0}, {"y", 0}}},
                       {"parallax", {{"x", 0.5}, {"y", 0.25}}},
                       {"scrollRate", {{"x", 0.1}, {"y", 0.0}}},
                       {"mode", "repeat"}}})},
        {"assets",
         Json::array({{{"id", "sky"},
                       {"kind", "image"},
                       {"digest", std::string(64, 'a')},
                       {"path", "sky.png"},
                       {"size", 64}},
                      {{"id", "hero_sheet"},
                       {"kind", "image"},
                       {"digest", std::string(64, 'b')},
                       {"path", "hero.png"},
                       {"size", 64}}})},
        {"scenes",
         Json::array({{{"id", "stage"},
                       {"entities",
                        Json::array({{{"id", "zone"},
                                      {"transform", {{"x", 0.5}, {"y", 0}}},
                                      {"collider2d", {{"width", 2.0}, {"height", 2.0}, {"sensor", true}}}},
                                     {{"id", "map"},
                                      {"transform", {{"x", 0}, {"y", -2}}},
                                      {"tilemap",
                                       {{"assetId", "hero_sheet"},
                                        {"layer", -1},
                                        {"tiles",
                                         Json::array({{{"x", 0}, {"y", 0}, {"width", 1}, {"height", 1}, {"solid", true}}})}}}},
                                     {{"id", "runner"},
                                      {"transform", {{"x", 0}, {"y", 0}}},
                                      {"body2d", {{"type", "kinematic"}}},
                                      {"collider2d", {{"width", 0.5}, {"height", 0.5}}},
                                      {"camera2d", {{"zoom", 1.5}, {"width", 16}, {"height", 9}}},
                                      {"light2d", {{"color", "#ffffff"}, {"intensity", 1.0}, {"radius", 4.0}}},
                                      {"sprite",
                                       {{"assetId", "hero_sheet"},
                                        {"width", 1.0},
                                        {"height", 1.0},
                                        {"layer", 2},
                                        {"tint", "#ffffff"},
                                        {"opacity", 0.9}}},
                                      {"animator",
                                       {{"ticksPerFrame", 2},
                                        {"loop", true},
                                        {"frames",
                                         Json::array({{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}},
                                                      {{"x", 16}, {"y", 0}, {"width", 16}, {"height", 16}}})}}},
                                      {"behaviors",
                                       Json::array({{{"id", "b2d"}, {"scriptId", "s2d"}}})}}})}}})},
        {"scripts",
         Json::array({{{"id", "s2d"},
                       {"language", "luau"},
                       {"source",
                        "return { onFixedUpdate = function(ctx) "
                        "command({ kind = 'setVelocity', velocity = { x = 0.5, y = 0.0 } }) "
                        "command({ kind = 'score', amount = 1 }) "
                        "if ctx.tick == 3 then log('hello2d') end "
                        "end }"}}})}};

    const auto hJson = ng_create();
    const auto hBin = ng_create();
    require(hJson != 0 && hBin != 0, "create 2D parity contexts");

    auto openJ = Json{{"protocolVersion", 1}, {"requestId", "j-open2"}, {"operation", "open"},
                      {"sessionId", "s2"}, {"document", doc2d}};
    auto startJ = Json{{"protocolVersion", 1}, {"requestId", "j-start2"}, {"operation", "start"},
                       {"sessionId", "s2"}, {"seed", 7}};
    require(dispatch(hJson, openJ).at("status") == "ok", "json 2D open");
    require(dispatch(hBin, openJ).at("status") == "ok", "bin 2D open");
    const auto jStartRes = dispatch(hJson, startJ);
    require(jStartRes.at("status") == "ok", "json 2D start");
    require(dispatch(hBin, startJ).at("status") == "ok", "bin 2D start");

    require(ng_frame_binary(hBin, "s2", 2) == 0, "ng_frame_binary 2D ok");
    {
      const auto decoded = decodeBinaryFrame(std::span<const std::uint8_t>(
          ng_binary_frame_pointer(hBin), ng_binary_frame_length(hBin)));
      require(schema::toJson(decoded) == jStartRes.at("result"),
              "2D start frame binary vs JSON parity");
    }

    std::vector<std::uint8_t> inputBytes;
    for (int t = 0; t < 15; ++t) {
      TickInput ti;
      ti.move = schema::NativeGame2dVector{0.5, 0.0};
      ti.jump = (t == 2);
      encodeBinaryTickInput("s2", ti, inputBytes);

      const Json stepReq = {
          {"protocolVersion", 1},
          {"requestId", "j-step2-" + std::to_string(t)},
          {"operation", "step"},
          {"sessionId", "s2"},
          {"input", {{"move", {{"x", 0.5}, {"y", 0.0}}}, {"jump", ti.jump}}}};
      const auto jRes = dispatch(hJson, stepReq);
      require(jRes.at("status") == "ok", "json 2D step ok");

      require(ng_step_binary(hBin, inputBytes.data(),
                             static_cast<std::uint32_t>(inputBytes.size())) == 0,
              "binary 2D step ok");
      const auto decoded = decodeBinaryFrame(std::span<const std::uint8_t>(
          ng_binary_frame_pointer(hBin), ng_binary_frame_length(hBin)));
      require(schema::toJson(decoded) == jRes.at("result"),
              "2D step frame exact binary vs JSON parity");
    }

    ng_destroy(hJson);
    ng_destroy(hBin);
  }
}

void testBrowserBridgeMultiplayerAndFixtures() {
  using namespace nodetool::game;
  using namespace nodetool::game::browser;
  using namespace nodetool::game::net;
  using namespace nodetool::game::server;

  // 1. NGMP v1 canonical byte-fixture parity (PROTOCOL.md Fixtures 1 & 2).
  {
    Packet pingPkt;
    pingPkt.header.flags = kPacketFlagReliable;
    pingPkt.header.matchEpoch = 1u;
    pingPkt.header.sequence = 7u;
    pingPkt.header.tick = 42u;
    pingPkt.payload = PingMessage{0x0102030405060708ULL};
    const auto pingBytes = encodePacket(pingPkt);
    const std::vector<std::uint8_t> expectedPing = {
        0x4e, 0x47, 0x4d, 0x50, 0x01, 0x00, 0x0a, 0x00, 0x01, 0x00, 0x00, 0x00,
        0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00,
        0x2a, 0x00, 0x00, 0x00, 0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01};
    require(pingBytes == expectedPing, "NGMP Ping byte-fixture parity");
    const auto decodedPing = decodePacket(pingBytes);
    require(decodedPing.ok() && std::holds_alternative<PingMessage>(decodedPing.packet->payload) &&
                std::get<PingMessage>(decodedPing.packet->payload).clientSendMs ==
                    0x0102030405060708ULL,
            "NGMP Ping decode roundtrip");

    Packet inputPkt;
    inputPkt.header.flags = kPacketFlagReliable;
    inputPkt.header.matchEpoch = 2u;
    inputPkt.header.sequence = 15u;
    inputPkt.header.tick = 120u;
    InputFrameMessage inMsg;
    inMsg.playerId = 1u;
    inMsg.inputSeq = 9u;
    inMsg.move = {1.0f, 0.0f, -0.5f};
    inMsg.look = {0.25f, -0.25f};
    inMsg.inputFlags = net::kInputFlagJump;
    inMsg.actionsBitmask = 0x00000003u;
    inMsg.actions = {ActionInput{"interact", true}};
    inputPkt.payload = inMsg;
    const auto inputBytes = encodePacket(inputPkt);
    const std::vector<std::uint8_t> expectedInput = {
        0x4e, 0x47, 0x4d, 0x50, 0x01, 0x00, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00,
        0x2e, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x0f, 0x00, 0x00, 0x00,
        0x78, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x80, 0x3f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xbf,
        0x00, 0x00, 0x80, 0x3e, 0x00, 0x00, 0x80, 0xbe, 0x01, 0x03, 0x00, 0x00,
        0x00, 0x01, 0x00, 0x08, 0x00, 0x69, 0x6e, 0x74, 0x65, 0x72, 0x61, 0x63,
        0x74, 0x01};
    require(inputBytes == expectedInput, "NGMP InputFrame byte-fixture parity");
    const auto decodedInput = decodePacket(inputBytes);
    require(decodedInput.ok() &&
                std::holds_alternative<InputFrameMessage>(decodedInput.packet->payload) &&
                std::get<InputFrameMessage>(decodedInput.packet->payload) == inMsg,
            "NGMP InputFrame decode roundtrip");
  }

  // 2. End-to-end Bridge + MultiplayerClient <-> live MatchServer via ng_push_packet/ng_pop_packet.
  {
    auto doc = MatchServer::loadDocumentFromFile(GAME_PLAYGROUND_FIXTURE);
    {
      auto &d3 = std::get<schema::NativeGame3dDocument>(doc);
      schema::NativeGameMultiplayerConfig mp;
      mp.enabled = true;
      mp.maxPlayers = 4;
      mp.tickRate = 60;
      mp.snapshotRate = 20;
      mp.reconnectGraceSeconds = 30.0;
      mp.omittedFields_.reset();
      d3.multiplayer = mp;
    }
    const Json docJson = schema::toJson(doc);

    InMemoryNetworkHub hub;
    MatchServerConfig serverCfg;
    serverCfg.maxPlayers = 4;
    serverCfg.tickRate = 60;
    serverCfg.snapshotRate = 20;
    serverCfg.reconnectGraceMs = 30000;
    auto sim = std::make_unique<SessionMatchSimulation>(doc, 7u);
    MatchServer server(serverCfg, std::move(sim), hub.server());

    const auto hBrowser = ng_create();
    require(hBrowser != 0, "create multiplayer bridge context");

    // Pre-connect diagnostics should report inactive cleanly.
    require(ng_mp_diagnostics(hBrowser, 1000.0) == 0, "pre-connect diagnostics ok");
    const auto preDiag =
        Json::parse(std::string_view(ng_response_pointer(hBrowser), ng_response_length(hBrowser)));
    require(preDiag.at("active") == false && preDiag.at("connected") == false,
            "pre-connect diagnostics inactive");
    require(ng_mp_poll(hBrowser, 1000.0, 1.0 / 60.0) == 1, "poll before connect rejected");
    require(ng_mp_connect(99999u, "{}", 2) == -1, "mp_connect invalid handle");

    // Open document in bridge so digests, colliders, visuals, and camera are derived automatically.
    const auto openRes = dispatch(hBrowser, Json{{"protocolVersion", 1},
                                                 {"requestId", "mp-open"},
                                                 {"operation", "open"},
                                                 {"sessionId", "browser"},
                                                 {"document", docJson}});
    require(openRes.at("status") == "ok", "bridge open multiplayer playground document");

    auto wireClient = hub.connectClient(1000u);
    const std::string connectCfg =
        Json{{"sessionId", "browser"}, {"nowMs", 1000.0}, {"pingIntervalMs", 100}}.dump();
    require(ng_mp_connect(hBrowser, connectCfg.data(),
                          static_cast<std::uint32_t>(connectCfg.size())) == 0,
            "ng_mp_connect ok");

    auto pumpBrowserToServer = [&](InMemoryClientTransport &wire) {
      int sent = 0;
      while (ng_pop_packet(hBrowser) == 1) {
        const auto *ptr = ng_packet_pointer(hBrowser);
        const auto len = ng_packet_length(hBrowser);
        require(ptr != nullptr && len > 0, "popped outbound NGMP packet valid");
        require(wire.send(wire.connectionId(), PacketChannel::ReliableOrdered,
                          std::span<const std::uint8_t>(ptr, len)),
                "forward outbound packet to server");
        ++sent;
      }
      return sent;
    };

    auto pumpServerToBrowser = [&](InMemoryClientTransport &wire, std::uint64_t nowMs) {
      wire.poll(nowMs);
      int received = 0;
      for (const auto &ev : wire.drainEvents()) {
        if (ev.kind == NetworkEventKind::PacketReceived && !ev.payload.empty()) {
          require(ng_push_packet(hBrowser, ev.payload.data(),
                                 static_cast<std::uint32_t>(ev.payload.size())) == 0,
                  "push inbound NGMP packet into bridge");
          ++received;
        }
      }
      return received;
    };

    // Initial JoinRequest must be queued immediately by ng_mp_connect.
    require(pumpBrowserToServer(*wireClient) == 1, "initial JoinRequest emitted");

    std::uint64_t nowMs = 1000u;
    // Pump join handshake + baseline + Pong clock sync.
    for (int i = 0; i < 12; ++i) {
      nowMs += 17u;
      (void)server.stepOnce(nowMs);
      (void)pumpServerToBrowser(*wireClient, nowMs);
      require(ng_mp_poll(hBrowser, static_cast<double>(nowMs), 1.0 / 60.0) == 0,
              "ng_mp_poll during join ok");
      (void)pumpBrowserToServer(*wireClient);
    }

    require(ng_mp_diagnostics(hBrowser, static_cast<double>(nowMs)) == 0, "joined diagnostics ok");
    const auto joinedDiag =
        Json::parse(std::string_view(ng_response_pointer(hBrowser), ng_response_length(hBrowser)));
    require(joinedDiag.at("active") == true && joinedDiag.at("connected") == true,
            "bridge client joined MatchServer");
    const std::uint32_t assignedPlayerId = joinedDiag.at("playerId").get<std::uint32_t>();
    const std::string controlledId = joinedDiag.at("controlledEntityId").get<std::string>();
    require(assignedPlayerId >= 1u && !controlledId.empty(),
            "bridge client assigned playerId and controlledEntityId");
    require(joinedDiag.at("baselinesReceived").get<std::uint64_t>() >= 1u,
            "bridge client received baseline snapshot");

    // Verify NGBF v1 binary frame emitted by ng_mp_poll is valid and visually enriched.
    require(ng_binary_frame_length(hBrowser) >= kBinaryFrameHeaderBytes,
            "mp_poll produced valid NGBF v1 frame");
    const auto initialFrame = decodeBinaryFrame(std::span<const std::uint8_t>(
        ng_binary_frame_pointer(hBrowser), ng_binary_frame_length(hBrowser)));
    const auto *f3Initial = std::get_if<schema::NativeFrame3D>(&initialFrame);
    require(f3Initial != nullptr && !f3Initial->entities.empty(),
            "decoded multiplayer NGBF 3D frame has entities");
    double initialX = 0.0;
    bool foundControlledWithVisual = false;
    for (const auto &ent : f3Initial->entities) {
      if (ent.id == controlledId) {
        initialX = ent.transform.position[0];
        foundControlledWithVisual = ent.visual.has_value();
      }
    }
    require(foundControlledWithVisual,
            "enriched multiplayer NGBF frame preserves authored visual metadata");

    // Submit 24 binary inputs moving +X and jumping, pumping server ticks and verifying prediction + reconciliation.
    std::vector<std::uint8_t> binInput;
    double predictedXAfterInput = initialX;
    for (int step = 0; step < 24; ++step) {
      nowMs += 17u;
      TickInput ti;
      ti.move = Vec3{1.0, 0.0, 0.0};
      ti.jump = (step == 2);
      encodeBinaryTickInput("browser", ti, binInput);
      require(ng_mp_submit_input(hBrowser, binInput.data(),
                                 static_cast<std::uint32_t>(binInput.size()),
                                 static_cast<double>(nowMs), 1.0 / 60.0) == 0,
              "ng_mp_submit_input ok");
      require(ng_binary_frame_length(hBrowser) >= kBinaryFrameHeaderBytes,
              "ng_mp_submit_input emits immediate predicted NGBF frame");
      const auto predFrame = decodeBinaryFrame(std::span<const std::uint8_t>(
          ng_binary_frame_pointer(hBrowser), ng_binary_frame_length(hBrowser)));
      const auto &pred3D = std::get<schema::NativeFrame3D>(predFrame);
      for (const auto &ent : pred3D.entities) {
        if (ent.id == controlledId) {
          predictedXAfterInput = ent.transform.position[0];
        }
      }
      (void)pumpBrowserToServer(*wireClient);
      (void)server.stepOnce(nowMs);
      (void)pumpServerToBrowser(*wireClient, nowMs);
      require(ng_mp_poll(hBrowser, static_cast<double>(nowMs), 1.0 / 60.0) == 0,
              "ng_mp_poll after input ok");
      (void)pumpBrowserToServer(*wireClient);
    }

    require(predictedXAfterInput > initialX + 0.25,
            "local player predicted and moved forward along +X");
    require(ng_mp_diagnostics(hBrowser, static_cast<double>(nowMs)) == 0,
            "post-input diagnostics ok");
    const auto playDiag =
        Json::parse(std::string_view(ng_response_pointer(hBrowser), ng_response_length(hBrowser)));
    require(playDiag.at("lastAckedInputSeq").get<std::uint32_t>() > 0u,
            "server acknowledged submitted binary inputs");
    require(playDiag.at("deltasReceived").get<std::uint64_t>() >= 1u,
            "client applied authoritative delta snapshots");
    require(playDiag.at("downstreamBytesPerSec").get<std::uint64_t>() > 0u,
            "downstreamBytesPerSec diagnostic populated");
    require(playDiag.at("serverTick").get<std::uint32_t>() >= 20u,
            "serverTick diagnostic advancing");
    const std::uint64_t baselinesBeforeSuspend =
        playDiag.at("baselinesReceived").get<std::uint64_t>();

    // Suspend with transport disconnect, advance server during grace period, then reconnect and resume!
    nowMs += 17u;
    require(ng_mp_suspend(hBrowser, static_cast<double>(nowMs), 1u) == 0, "ng_mp_suspend ok");
    (void)pumpBrowserToServer(*wireClient);
    wireClient->disconnect(wireClient->connectionId(), DisconnectReason::TransportError,
                           "browser_suspend");
    for (int i = 0; i < 6; ++i) {
      nowMs += 17u;
      (void)server.stepOnce(nowMs);
    }
    require(ng_mp_diagnostics(hBrowser, static_cast<double>(nowMs)) == 0,
            "suspended diagnostics ok");
    const auto suspDiag =
        Json::parse(std::string_view(ng_response_pointer(hBrowser), ng_response_length(hBrowser)));
    require(suspDiag.at("connectionState") == "suspended" && suspDiag.at("connected") == false,
            "diagnostics reflect suspended state");

    // Reconnect on a new transport wire using stored reconnectToken (same playerId, no duplicate!).
    auto reconnectedWire = hub.connectClient(nowMs);
    require(ng_mp_resume(hBrowser, static_cast<double>(nowMs), 1u) == 0,
            "ng_mp_resume with reconnected transport ok");
    require(pumpBrowserToServer(*reconnectedWire) >= 1, "reconnect JoinRequest emitted");
    for (int i = 0; i < 12; ++i) {
      nowMs += 17u;
      (void)server.stepOnce(nowMs);
      (void)pumpServerToBrowser(*reconnectedWire, nowMs);
      require(ng_mp_poll(hBrowser, static_cast<double>(nowMs), 1.0 / 60.0) == 0,
              "ng_mp_poll after resume ok");
      (void)pumpBrowserToServer(*reconnectedWire);
    }

    require(ng_mp_diagnostics(hBrowser, static_cast<double>(nowMs)) == 0,
            "resumed diagnostics ok");
    const auto resumedDiag =
        Json::parse(std::string_view(ng_response_pointer(hBrowser), ng_response_length(hBrowser)));
    require(resumedDiag.at("connected") == true &&
                resumedDiag.at("connectionState") == "joined" &&
                resumedDiag.at("playerId").get<std::uint32_t>() == assignedPlayerId,
            "reconnected browser client preserved playerId and rejoined");
    require(server.joinedPlayerCount() == 1u,
            "reconnect created zero duplicate player roster entries");
    require(resumedDiag.at("baselinesReceived").get<std::uint64_t>() > baselinesBeforeSuspend,
            "reconnect received fresh authoritative baseline");
    require(ng_binary_frame_length(hBrowser) >= kBinaryFrameHeaderBytes,
            "resumed client emits valid NGBF v1 frame");
    const auto resumedFrame = decodeBinaryFrame(std::span<const std::uint8_t>(
        ng_binary_frame_pointer(hBrowser), ng_binary_frame_length(hBrowser)));
    require(std::holds_alternative<schema::NativeFrame3D>(resumedFrame),
            "resumed NGBF v1 frame decodes as 3D");

    // Verify explicit transport disconnect notification updates diagnostics cleanly.
    require(ng_mp_disconnect(hBrowser, 8u) == 0, "ng_mp_disconnect ok");
    nowMs += 17u;
    require(ng_mp_poll(hBrowser, static_cast<double>(nowMs), 1.0 / 60.0) == 0,
            "poll after disconnect ok");
    require(ng_mp_diagnostics(hBrowser, static_cast<double>(nowMs)) == 0,
            "disconnected diagnostics ok");
    const auto discDiag =
        Json::parse(std::string_view(ng_response_pointer(hBrowser), ng_response_length(hBrowser)));
    require(discDiag.at("connected") == false &&
                discDiag.at("connectionState") == "disconnected",
            "transport disconnect transitions state to disconnected");

    // A3-F7: ClientRequested disconnect (reason 1) resets native mpClient immediately.
    require(ng_mp_disconnect(hBrowser, 1u) == 0, "ng_mp_disconnect client requested ok");
    require(ng_mp_diagnostics(hBrowser, static_cast<double>(nowMs)) == 0,
            "client-reset diagnostics ok");
    const auto resetDiag =
        Json::parse(std::string_view(ng_response_pointer(hBrowser), ng_response_length(hBrowser)));
    require(resetDiag.at("active") == false && resetDiag.at("connected") == false &&
                resetDiag.at("connectionState") == "disconnected",
            "A3-F7: ClientRequested disconnect clears active native multiplayer client");
    require(ng_mp_poll(hBrowser, static_cast<double>(nowMs + 16u), 1.0 / 60.0) == 1,
            "A3-F7: mpPoll rejects after ClientRequested reset");

    ng_destroy(hBrowser);
    server.shutdown(nowMs + 10u);
  }

  // A3-F12: NGBF v1 preserves playerSpawn, replication, and character.motor in both 3D and 2D frames.
  {
    schema::NativeFrame3D frame3d;
    frame3d.dimension = "3d";
    frame3d.tick = 7;
    frame3d.generation = 2;
    frame3d.sceneId = "mp-scene";
    schema::NativeFrameEntity3D ent3d;
    ent3d.id = "player_1";
    ent3d.name = "Hero";
    schema::NativeGameCharacter ch;
    ch.speed = 6.5;
    ch.jumpSpeed = 8.0;
    ch.maxSlopeDegrees = 42.0;
    ch.stepHeight = 0.4;
    schema::NativeGameCharacterMotor motor;
    motor.acceleration = 24.0;
    motor.braking = 18.0;
    motor.airControl = 0.35;
    motor.maxSlopeDegrees = 40.0;
    motor.inheritPlatformVelocity = true;
    ch.motor = motor;
    ent3d.character = ch;
    schema::NativeGamePlayerSpawn ps;
    ps.slot = 2;
    ps.team = "blue";
    ent3d.playerSpawn = ps;
    schema::NativeGameReplication rep;
    rep.replicated = true;
    rep.ownerMode = schema::NativeGameReplicationOwnerMode::Player;
    rep.priority = 5.5;
    schema::NativeGameReplicationProperty rp;
    rp.key = "score";
    rp.valueType = schema::NativeGameReplicationPropertyValueType::Number;
    rp.audience = schema::NativeGameReplicationPropertyAudience::Owner;
    rp.maxBytes = 128;
    rep.properties = std::vector<schema::NativeGameReplicationProperty>{rp};
    ent3d.replication = rep;
    frame3d.entities.push_back(ent3d);

    std::vector<std::uint8_t> encoded3d;
    encodeBinaryFrame(frame3d, 11u, encoded3d);
    const auto decoded3dVar = decodeBinaryFrame(encoded3d);
    const auto &dec3d = std::get<schema::NativeFrame3D>(decoded3dVar);
    require(dec3d.entities.size() == 1u, "A3-F12 3D entity count");
    const auto &de3 = dec3d.entities[0];
    require(de3.character.has_value() && de3.character->motor.has_value(),
            "A3-F12 3D character.motor preserved");
    require(de3.character->motor->acceleration == 24.0 &&
                de3.character->motor->braking == 18.0 &&
                de3.character->motor->airControl == 0.35 &&
                de3.character->motor->maxSlopeDegrees == 40.0 &&
                de3.character->motor->inheritPlatformVelocity == true,
            "A3-F12 3D character.motor fields match");
    require(de3.playerSpawn.has_value() && de3.playerSpawn->slot == 2 &&
                de3.playerSpawn->team == std::optional<std::string>("blue"),
            "A3-F12 3D playerSpawn preserved");
    require(de3.replication.has_value() && de3.replication->replicated == true &&
                de3.replication->ownerMode == schema::NativeGameReplicationOwnerMode::Player &&
                de3.replication->priority == 5.5 &&
                de3.replication->properties.has_value() &&
                de3.replication->properties->size() == 1u &&
                (*de3.replication->properties)[0].key == "score" &&
                (*de3.replication->properties)[0].audience ==
                    schema::NativeGameReplicationPropertyAudience::Owner &&
                (*de3.replication->properties)[0].maxBytes == 128,
            "A3-F12 3D replication preserved");

    schema::NativeFrame2D frame2d;
    frame2d.dimension = "2d";
    frame2d.tick = 9;
    frame2d.generation = 3;
    frame2d.sceneId = "mp-scene-2d";
    schema::NativeFrameEntity2D ent2d;
    ent2d.id = "p2d";
    ent2d.name = "Hero2D";
    ent2d.playerSpawn = ps;
    ent2d.replication = rep;
    frame2d.entities.push_back(ent2d);
    std::vector<std::uint8_t> encoded2d;
    encodeBinaryFrame(frame2d, 12u, encoded2d);
    const auto decoded2dVar = decodeBinaryFrame(encoded2d);
    const auto &dec2d = std::get<schema::NativeFrame2D>(decoded2dVar);
    require(dec2d.entities.size() == 1u && dec2d.entities[0].playerSpawn == ps &&
                dec2d.entities[0].replication == rep,
            "A3-F12 2D playerSpawn and replication preserved");
  }

  // A3-F13: Emitted multiplayer events keep kind="emit", name=<event kind>, and data=<detail JSON>.
  {
    schema::NativeFrame3D frame3d;
    frame3d.dimension = "3d";
    frame3d.tick = 3;
    frame3d.generation = 1;
    frame3d.sceneId = "ev-scene";
    schema::NativeGameEventOption1 ev;
    ev.kind = "emit";
    ev.name = "checkpoint";
    ev.entityId = "gate_1";
    ev.data = schema::OpaqueJson{Json("blue").dump()};
    frame3d.events.emplace_back(ev);
    std::vector<std::uint8_t> encoded;
    encodeBinaryFrame(frame3d, 13u, encoded);
    const auto decoded = std::get<schema::NativeFrame3D>(decodeBinaryFrame(encoded));
    require(decoded.events.size() == 1u, "A3-F13 event count");
    const auto *em = std::get_if<schema::NativeGameEventOption1>(&decoded.events[0]);
    require(em != nullptr && em->kind == "emit" && em->name == "checkpoint" &&
                em->entityId == std::optional<std::string>("gate_1") &&
                em->data.has_value() && em->data->raw == "\"blue\"",
            "A3-F13 emit event preserves event kind in name and detail in data");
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
    testBinaryFrameParityAndBounds();
    testBrowserBridgeMultiplayerAndFixtures();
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
