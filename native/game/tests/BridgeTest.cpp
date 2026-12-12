#include "NativeGameJsonCodec.h"
#include "browser/BinaryFrame.h"
#include "browser/Bridge.h"
#include "browser/Model.h"
#include "document/Document.h"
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
