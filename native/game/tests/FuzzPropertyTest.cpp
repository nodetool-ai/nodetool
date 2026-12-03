#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include "document/Document.h"
#include "document/Schema.h"
#include "physics/World2D.h"
#include "scripts/ScriptHost.h"
#include "service/Dispatcher.h"
#include <algorithm>
#include <array>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <limits>
#include <map>
#include <optional>
#include <random>
#include <sstream>
#include <stdexcept>
#include <string>
#include <variant>
#include <vector>

using namespace nodetool::game;

namespace {

void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

Json makeValid3dDoc(const std::string &id = "fuzz-3d", const std::string &title = "Fuzz 3D") {
  return Json{
      {"schemaVersion", 4},
      {"engine", "native-cpp-1"},
      {"dimension", "3d"},
      {"id", id},
      {"title", title},
      {"initialSceneId", "main"},
      {"scenes",
       Json::array({{
           {"id", "main"},
           {"entities", Json::array({{
                            {"id", "actor"},
                            {"transform",
                             {{"position", {0.0, 1.0, 0.0}},
                              {"rotation", {0.0, 0.0, 0.0, 1.0}},
                              {"scale", {1.0, 1.0, 1.0}}}},
                            {"body", {{"type", "dynamic"}, {"velocity", {0.0, 0.0, 0.0}}}},
                            {"collider", {{"shape", "sphere"}, {"radius", 0.5}}},
                        }})},
       }})},
  };
}

Json makeValid2dDoc(const std::string &id = "fuzz-2d", const std::string &title = "Fuzz 2D") {
  return Json{
      {"schemaVersion", 5},
      {"engine", "native-cpp-1"},
      {"dimension", "2d"},
      {"id", id},
      {"title", title},
      {"initialSceneId", "main"},
      {"gravity", {{"x", 0.0}, {"y", -9.81}}},
      {"scenes",
       Json::array({{
           {"id", "main"},
           {"entities",
            Json::array({{
                {"id", "runner"},
                {"transform", {{"x", 0.0}, {"y", 2.0}}},
                {"body2d", {{"type", "kinematic"}, {"velocity", {{"x", 1.0}, {"y", 0.0}}}}},
                {"collider2d", {{"width", 1.0}, {"height", 1.0}}},
            }})},
       }})},
  };
}

Json buildNestedObject(int depth) {
  Json current = 1;
  for (int i = 0; i < depth; ++i) {
    Json wrapper = Json::object();
    wrapper["n"] = std::move(current);
    current = std::move(wrapper);
  }
  return current;
}

Json buildNestedArray(int depth) {
  Json current = 1;
  for (int i = 0; i < depth; ++i) {
    Json wrapper = Json::array();
    wrapper.push_back(std::move(current));
    current = std::move(wrapper);
  }
  return current;
}

Json buildAlternatingNesting(int depth) {
  Json current = "leaf";
  for (int i = 0; i < depth; ++i) {
    if ((i & 1) == 0) {
      Json wrapper = Json::object();
      wrapper["k"] = std::move(current);
      current = std::move(wrapper);
    } else {
      Json wrapper = Json::array();
      wrapper.push_back(std::move(current));
      current = std::move(wrapper);
    }
  }
  return current;
}

Json makeRandomValue(std::mt19937_64 &rng, int maxDepth) {
  if (maxDepth <= 0) {
    switch (rng() % 5) {
    case 0:
      return nullptr;
    case 1:
      return (rng() % 2) == 0;
    case 2:
      return static_cast<std::int64_t>(rng() % 1000) - 500;
    case 3:
      return std::string("val-") + std::to_string(rng() % 100);
    default:
      return static_cast<double>(static_cast<std::int64_t>(rng() % 200) - 100) * 0.25;
    }
  }
  switch (rng() % 7) {
  case 0:
    return nullptr;
  case 1:
    return (rng() % 2) == 0;
  case 2:
    return static_cast<std::int64_t>(rng() % 2000) - 1000;
  case 3:
    return std::string("str_") + std::to_string(rng() % 1000);
  case 4: {
    Json arr = Json::array();
    const std::size_t count = static_cast<std::size_t>(rng() % 4);
    for (std::size_t i = 0; i < count; ++i) {
      arr.push_back(makeRandomValue(rng, maxDepth - 1));
    }
    return arr;
  }
  case 5: {
    Json obj = Json::object();
    const std::size_t count = static_cast<std::size_t>(rng() % 4);
    for (std::size_t i = 0; i < count; ++i) {
      obj["k" + std::to_string(i)] = makeRandomValue(rng, maxDepth - 1);
    }
    return obj;
  }
  default:
    return static_cast<double>(static_cast<std::int64_t>(rng() % 500) - 250) * 0.5;
  }
}

// ============================================================================
// 1. Schema.cpp / validateDocument / validateDocumentTyped Fuzz Suite
// ============================================================================

std::size_t runSchemaFuzzSuite() {
  std::size_t cases = 0;

  // Baseline sanity: valid 3D and 2D documents must pass both APIs.
  {
    const auto v3 = validateDocument(makeValid3dDoc());
    require(v3.at("dimension") == "3d", "Schema sanity: 3D doc failed");
    const auto t3 = validateDocumentTyped(makeValid3dDoc());
    require(std::holds_alternative<schema::NativeGame3dDocument>(t3),
            "Schema sanity: typed 3D doc failed");

    const auto v2 = validateDocument(makeValid2dDoc());
    require(v2.at("dimension") == "2d", "Schema sanity: 2D doc failed");
    const auto t2 = validateDocumentTyped(makeValid2dDoc());
    require(std::holds_alternative<schema::NativeGame2dDocument>(t2),
            "Schema sanity: typed 2D doc failed");
  }

  auto assertBothReject = [&](const Json &doc, const std::string &label) {
    bool rawRejected = false;
    try {
      (void)validateDocument(doc);
    } catch (const Error &err) {
      require(!err.code.empty(),
              "Schema fuzz (" + label + "): empty error code on validateDocument");
      rawRejected = true;
    }
    require(rawRejected, "Schema fuzz (" + label + "): validateDocument unexpectedly accepted");

    bool typedRejected = false;
    try {
      (void)validateDocumentTyped(doc);
    } catch (const Error &err) {
      require(!err.code.empty(),
              "Schema fuzz (" + label + "): empty error code on validateDocumentTyped");
      typedRejected = true;
    }
    require(typedRejected,
            "Schema fuzz (" + label + "): validateDocumentTyped unexpectedly accepted");
    ++cases;
  };

  // 1a. Deep nesting > 128 levels (object, array, alternating, direct schema)
  for (int depth : {130, 145, 160}) {
    {
      auto doc = makeValid3dDoc();
      doc["scenes"][0]["entities"][0]["props"] = {{"deep", buildNestedObject(depth)}};
      assertBothReject(doc, "deep-obj-3d-" + std::to_string(depth));
    }
    {
      auto doc = makeValid3dDoc();
      doc["scenes"][0]["entities"][0]["props"] = {{"deep", buildNestedArray(depth)}};
      assertBothReject(doc, "deep-arr-3d-" + std::to_string(depth));
    }
    {
      auto doc = makeValid2dDoc();
      doc["scenes"][0]["entities"][0]["props"] = {{"deep", buildAlternatingNesting(depth)}};
      assertBothReject(doc, "deep-alt-2d-" + std::to_string(depth));
    }
  }
  {
    const Json recursiveSchema{
        {"$defs",
         {{"node", {{"type", "object"}, {"additionalProperties", {{"$ref", "#/$defs/node"}}}}}}},
        {"$ref", "#/$defs/node"}};
    bool rejected = false;
    try {
      (void)normalizeSchema(recursiveSchema, buildNestedObject(135));
    } catch (const Error &err) {
      require(err.code == "validation_error",
              "Schema fuzz: expected validation_error on direct deep nesting");
      rejected = true;
    }
    require(rejected, "Schema fuzz: normalizeSchema accepted >128 nesting");
    ++cases;
  }

  // 1b. NaN / Inf / -Inf / extreme numbers
  const double qnan = std::numeric_limits<double>::quiet_NaN();
  const double pinf = std::numeric_limits<double>::infinity();
  const double ninf = -std::numeric_limits<double>::infinity();
  const double dmax = std::numeric_limits<double>::max();
  const double dlow = std::numeric_limits<double>::lowest();
  const std::array<double, 7> badNumbers = {qnan, pinf, ninf, dmax, dlow, 1e9, -1e9};
  for (std::size_t i = 0; i < badNumbers.size(); ++i) {
    const double val = badNumbers[i];
    {
      auto doc = makeValid3dDoc();
      doc["scenes"][0]["entities"][0]["transform"]["position"] = {val, 0.0, 0.0};
      assertBothReject(doc, "3d-pos-badnum-" + std::to_string(i));
    }
    {
      auto doc = makeValid3dDoc();
      doc["scenes"][0]["entities"][0]["body"]["velocity"] = {0.0, val, 0.0};
      assertBothReject(doc, "3d-vel-badnum-" + std::to_string(i));
    }
    {
      auto doc = makeValid2dDoc();
      doc["scenes"][0]["entities"][0]["transform"]["x"] = val;
      assertBothReject(doc, "2d-x-badnum-" + std::to_string(i));
    }
    {
      auto doc = makeValid2dDoc();
      doc["gravity"]["y"] = val;
      assertBothReject(doc, "2d-gravity-badnum-" + std::to_string(i));
    }
  }
  for (const Json &badRev : {Json(-1), Json(1.5), Json(qnan), Json(pinf), Json(1e20), Json("0")}) {
    auto doc = makeValid3dDoc();
    doc["revision"] = badRev;
    assertBothReject(doc, "bad-revision");
  }
  for (const Json &badVer : {Json(0), Json(3), Json(5), Json(99), Json(qnan)}) {
    auto doc = makeValid3dDoc();
    doc["schemaVersion"] = badVer;
    assertBothReject(doc, "bad-schema-version-3d");
  }
  for (double badDim : {0.0, -0.5, qnan, pinf}) {
    auto doc = makeValid2dDoc();
    doc["scenes"][0]["entities"][0]["collider2d"]["width"] = badDim;
    assertBothReject(doc, "2d-bad-collider-width");
  }

  // 1c. Missing required fields
  const std::array<const char *, 7> requiredTopKeys = {
      "schemaVersion", "engine", "dimension", "id", "title", "initialSceneId", "scenes"};
  for (const char *key : requiredTopKeys) {
    auto d3 = makeValid3dDoc();
    d3.erase(key);
    assertBothReject(d3, std::string("missing-3d-") + key);

    auto d2 = makeValid2dDoc();
    d2.erase(key);
    assertBothReject(d2, std::string("missing-2d-") + key);
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"] = Json::array();
    assertBothReject(doc, "empty-scenes");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0].erase("id");
    assertBothReject(doc, "missing-scene-id");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0].erase("id");
    assertBothReject(doc, "missing-entity-id");
  }
  {
    auto doc = makeValid3dDoc();
    doc["initialSceneId"] = "nonexistent-scene";
    assertBothReject(doc, "missing-initial-scene-target");
  }
  {
    auto doc = makeValid3dDoc();
    doc["assets"] = Json::array({{{"id", "a1"}, {"kind", "model"}}});
    assertBothReject(doc, "missing-asset-fields");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scripts"] = Json::array({{{"id", "s1"}}});
    assertBothReject(doc, "missing-script-source");
  }

  // 1d. Wrong types (root and nested)
  for (const Json &root : {Json(nullptr), Json(true), Json(false), Json(42), Json(3.14),
                           Json("doc"), Json::array(), Json::object()}) {
    assertBothReject(root, "wrong-root-type");
  }
  {
    const std::array<std::pair<const char *, Json>, 14> fieldTypeCorruptions = {{
        {"schemaVersion", "4"},
        {"engine", 123},
        {"dimension", 3},
        {"id", 999},
        {"title", Json::array({"t"})},
        {"initialSceneId", false},
        {"scenes", Json::object()},
        {"prefabs", "none"},
        {"scripts", 12},
        {"assets", true},
        {"inputActions", 0},
        {"healthEntityId", 7},
        {"camera", Json::array()},
        {"ui", "invalid"},
    }};
    for (const auto &[field, badVal] : fieldTypeCorruptions) {
      auto doc = makeValid3dDoc();
      doc[field] = badVal;
      assertBothReject(doc, std::string("wrong-type-3d-") + field);
    }
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"] = Json::object();
    assertBothReject(doc, "wrong-type-entities");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["transform"] = "identity";
    assertBothReject(doc, "wrong-type-transform-3d");
  }
  {
    auto doc = makeValid2dDoc();
    doc["scenes"][0]["entities"][0]["transform"] = Json::array({0, 0});
    assertBothReject(doc, "wrong-type-transform-2d");
  }
  {
    auto doc = makeValid2dDoc();
    doc["gravity"] = Json::array({0, -9.81});
    assertBothReject(doc, "wrong-type-gravity-2d");
  }

  // 1e. Unknown extra keys
  {
    auto doc = makeValid3dDoc();
    doc["unexpectedRootKey"] = 123;
    assertBothReject(doc, "extra-key-root-3d");
  }
  {
    auto doc = makeValid2dDoc();
    doc["unexpectedRootKey"] = "x";
    assertBothReject(doc, "extra-key-root-2d");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["unknownSceneField"] = true;
    assertBothReject(doc, "extra-key-scene-3d");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["unknownEntityField"] = 1;
    assertBothReject(doc, "extra-key-entity-3d");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["transform"]["extra"] = 0;
    assertBothReject(doc, "extra-key-transform-3d");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["body"]["extra"] = 0;
    assertBothReject(doc, "extra-key-body-3d");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["collider"]["extra"] = 0;
    assertBothReject(doc, "extra-key-collider-3d");
  }
  {
    auto doc = makeValid2dDoc();
    doc["scenes"][0]["entities"][0]["transform"]["z"] = 1.0;
    assertBothReject(doc, "extra-key-transform-2d");
  }
  {
    auto doc = makeValid2dDoc();
    doc["scenes"][0]["entities"][0]["body2d"]["extra"] = true;
    assertBothReject(doc, "extra-key-body2d");
  }
  {
    auto doc = makeValid2dDoc();
    doc["scenes"][0]["entities"][0]["collider2d"]["extra"] = 2;
    assertBothReject(doc, "extra-key-collider2d");
  }

  // 1f. Malformed UTF-8 & control characters
  const std::vector<std::string> badControlAndUtf8 = {
      std::string("a\0b", 3),
      std::string("a\x01"
                  "b"),
      std::string("a\x07"
                  "b"),
      std::string("a\x1b[31m"),
      std::string("a\x1f"
                  "z"),
      std::string("a\x7f"
                  "z"),
      std::string("\x80\x81\x82"),
      std::string("\xc0\xaf"),
      std::string("\xe0\x80\x80"),
      std::string("\xed\xa0\x80"),
      std::string("\xf4\x90\x80\x80"),
      std::string("\xff\xfe"),
      std::string("id\nnewline"),
      std::string("id\twith\ttab"),
      std::string("-leading-dash"),
      std::string("_leading-underscore"),
      std::string("bad space"),
  };
  for (std::size_t i = 0; i < badControlAndUtf8.size(); ++i) {
    auto doc = makeValid3dDoc();
    doc["id"] = badControlAndUtf8[i];
    assertBothReject(doc, "ctrl-utf8-id-" + std::to_string(i));
  }
  for (std::size_t i = 0; i < 6; ++i) {
    auto doc = makeValid2dDoc();
    doc["scenes"][0]["entities"][0]["id"] = badControlAndUtf8[i];
    assertBothReject(doc, "ctrl-utf8-entity-2d-" + std::to_string(i));
  }
  // Raw malformed UTF-8 JSON text must be rejected cleanly by Json::parse.
  for (const std::string &rawJson : {
           std::string("{\"title\":\"\xff\xfe\"}"),
           std::string("{\"title\":\"\xc0\xaf\"}"),
           std::string("{\"title\":\"\xed\xa0\x80\"}"),
           std::string("{\"title\":\"\x01\x02\"}"),
           std::string("{\"id\":\"unterminated"),
       }) {
    bool parseFailed = false;
    try {
      (void)Json::parse(rawJson);
    } catch (const Json::exception &) {
      parseFailed = true;
    }
    require(parseFailed, "Schema fuzz: malformed raw UTF-8 JSON parsed");
    ++cases;
  }

  // 1g. Huge strings & 4 MiB normalized document budget
  {
    for (std::size_t len : {std::size_t(257), std::size_t(1024), std::size_t(16384)}) {
      auto doc = makeValid3dDoc();
      doc["title"] = std::string(len, 'T');
      assertBothReject(doc, "huge-title-" + std::to_string(len));
    }
    for (std::size_t len : {std::size_t(129), std::size_t(512)}) {
      auto doc = makeValid3dDoc();
      doc["id"] = std::string(len, 'a');
      assertBothReject(doc, "huge-id-" + std::to_string(len));
    }
    {
      auto doc = makeValid3dDoc();
      doc["scenes"][0]["name"] = std::string(300, 'S');
      assertBothReject(doc, "huge-scene-name");
    }
    {
      auto doc = makeValid3dDoc();
      doc["scenes"][0]["entities"][0]["props"] = {{std::string(140, 'k'), 1}};
      assertBothReject(doc, "huge-prop-key");
    }
    {
      auto doc = makeValid3dDoc();
      // Single > 4 MiB payload hitting Document.cpp's resource_limit budget.
      doc["scenes"][0]["entities"][0]["props"] = {
          {"blob", std::string(4 * 1024 * 1024 + 1024, 'x')}};
      assertBothReject(doc, "oversized-4mib-document");
    }
  }

  // 1h. Invalid quaternions
  const std::vector<Json> badQuats = {
      Json::array({0.0, 0.0, 0.0, 0.0}),  Json::array({1.0, 1.0, 1.0, 1.0}),
      Json::array({0.0, 0.0, 0.0, 2.0}),  Json::array({0.0, 0.0, 0.0, 0.5}),
      Json::array({0.0, 0.0, 0.0, 1.01}), Json::array({0.0, 0.0, 0.0, 0.99}),
      Json::array({0.0, 0.0, 1.0}),       Json::array({0.0, 0.0, 0.0, 1.0, 0.0}),
      Json::array({qnan, 0.0, 0.0, 1.0}), Json::array({0.0, pinf, 0.0, 0.0}),
      Json::array({0.0, 0.0, ninf, 0.0}), Json::array({"0", 0.0, 0.0, 1.0}),
  };
  for (std::size_t i = 0; i < badQuats.size(); ++i) {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["transform"]["rotation"] = badQuats[i];
    assertBothReject(doc, "bad-quat-" + std::to_string(i));
  }

  // 1i. Cyclic parentId and prefabId chains (3D and 2D)
  for (int cycleLen : {1, 2, 3, 8, 24}) {
    {
      auto doc = makeValid3dDoc();
      Json entities = Json::array();
      for (int i = 0; i < cycleLen; ++i) {
        entities.push_back({{"id", "n" + std::to_string(i)},
                            {"parentId", "n" + std::to_string((i + 1) % cycleLen)}});
      }
      doc["scenes"][0]["entities"] = std::move(entities);
      assertBothReject(doc, "parent-cycle-3d-" + std::to_string(cycleLen));
    }
    {
      auto doc = makeValid2dDoc();
      Json entities = Json::array();
      for (int i = 0; i < cycleLen; ++i) {
        entities.push_back({{"id", "n" + std::to_string(i)},
                            {"parentId", "n" + std::to_string((i + 1) % cycleLen)}});
      }
      doc["scenes"][0]["entities"] = std::move(entities);
      assertBothReject(doc, "parent-cycle-2d-" + std::to_string(cycleLen));
    }
  }
  for (int cycleLen : {1, 2, 5, 10}) {
    auto doc = makeValid3dDoc();
    Json prefabs = Json::array();
    for (int i = 0; i < cycleLen; ++i) {
      prefabs.push_back({{"id", "p" + std::to_string(i)},
                         {"entities", Json::array({{
                                          {"id", "c"},
                                          {"prefabId", "p" + std::to_string((i + 1) % cycleLen)},
                                      }})}});
    }
    doc["prefabs"] = std::move(prefabs);
    assertBothReject(doc, "prefab-cycle-" + std::to_string(cycleLen));
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["parentId"] = "does-not-exist";
    assertBothReject(doc, "missing-parent-ref");
  }
  {
    auto doc = makeValid3dDoc();
    doc["scenes"][0]["entities"][0]["prefabId"] = "does-not-exist";
    assertBothReject(doc, "missing-prefab-ref");
  }

  // 1j. Path-traversal asset paths (3D and 2D)
  const std::vector<std::string> traversalPaths = {
      "",
      "/etc/passwd",
      "/abs/model.glb",
      "../secret.glb",
      "..",
      ".",
      "./models/hero.glb",
      "models/./hero.glb",
      "models/../secret.glb",
      "models/a/b/../../../escape.glb",
      "models\\hero.glb",
      "C:models/hero.glb",
      "C:/windows/system32/cmd.exe",
      "file:///etc/passwd",
      "https://evil.example/a.glb",
  };
  for (std::size_t i = 0; i < traversalPaths.size(); ++i) {
    {
      auto doc = makeValid3dDoc();
      doc["assets"] = Json::array({{{"id", "a0"},
                                    {"kind", "model"},
                                    {"digest", std::string(64, 'a')},
                                    {"path", traversalPaths[i]},
                                    {"size", 64}}});
      assertBothReject(doc, "asset-traversal-3d-" + std::to_string(i));
    }
    if (i < 6) {
      auto doc = makeValid2dDoc();
      doc["assets"] = Json::array({{{"id", "img0"},
                                    {"kind", "image"},
                                    {"digest", std::string(64, 'b')},
                                    {"path", traversalPaths[i]},
                                    {"size", 64}}});
      assertBothReject(doc, "asset-traversal-2d-" + std::to_string(i));
    }
  }

  // 1k. Seeded deterministic randomized mutations (150 cases)
  std::mt19937_64 rng(0x5C8E4A01ULL);
  for (int iter = 0; iter < 150; ++iter) {
    const bool is2D = (iter % 2) == 1;
    Json doc = is2D ? makeValid2dDoc("rand-" + std::to_string(iter))
                    : makeValid3dDoc("rand-" + std::to_string(iter));
    const std::uint64_t mode = rng() % 12;
    switch (mode) {
    case 0: {
      const char *key = requiredTopKeys[rng() % requiredTopKeys.size()];
      doc.erase(key);
      break;
    }
    case 1:
      doc["unknownField_" + std::to_string(rng() % 999)] = makeRandomValue(rng, 2);
      break;
    case 2:
      doc["scenes"][0]["entities"][0]["id"] = std::string("bad\x01id_") + std::to_string(iter);
      break;
    case 3:
      if (is2D) {
        doc["scenes"][0]["entities"][0]["transform"]["y"] = (rng() % 2) == 0 ? qnan : pinf;
      } else {
        doc["scenes"][0]["entities"][0]["transform"]["rotation"] = {
            0.2 * static_cast<double>((rng() % 5) + 1), 0.5, 0.5, 1.5};
      }
      break;
    case 4:
      doc["scenes"][0]["entities"][0]["parentId"] = doc["scenes"][0]["entities"][0]["id"];
      break;
    case 5:
      doc["assets"] = Json::array({{{"id", "badAsset"},
                                    {"kind", is2D ? "image" : "model"},
                                    {"digest", std::string(64, 'c')},
                                    {"path", traversalPaths[rng() % traversalPaths.size()]},
                                    {"size", 16}}});
      break;
    case 6:
      doc["title"] = std::string(260 + static_cast<std::size_t>(rng() % 500), 'Z');
      break;
    case 7:
      doc["revision"] = -static_cast<std::int64_t>((rng() % 100) + 1);
      break;
    case 8:
      doc["scenes"][0]["entities"][0]["props"] = {
          {"nest", buildNestedObject(130 + static_cast<int>(rng() % 20))}};
      break;
    case 9:
      doc["scenes"][0]["entities"][0]["transform"] = makeRandomValue(rng, 1);
      if (doc["scenes"][0]["entities"][0]["transform"].is_object()) {
        doc["scenes"][0]["entities"][0]["transform"]["bogusKey"] = 42;
      }
      break;
    case 10:
      doc["dimension"] = is2D ? "3d" : "2d"; // schemaVersion/dimension mismatch
      break;
    default:
      doc["scenes"][0]["entities"][0]["assetIds"] =
          Json::array({"missingAsset_" + std::to_string(iter)});
      break;
    }
    assertBothReject(doc, "rand-mutation-" + std::to_string(iter));
  }

  require(cases >= 250, "Schema fuzz: expected at least 250 cases, ran " + std::to_string(cases));
  return cases;
}

// ============================================================================
// 2. Worker MsgPack Framing & Dispatcher Fuzz Suite
// ============================================================================

// Mirrors src/host/Worker.cpp framing + MsgPack decode + Dispatcher dispatch.
Json dispatchWorkerFrame(Dispatcher &dispatcher, const std::vector<std::uint8_t> &bytes) {
  std::string requestId;
  try {
    if (bytes.empty() || bytes.size() > MaxRequestBytes) {
      throw Error("protocol_error", "Invalid frame length");
    }
    const Json request = Json::from_msgpack(bytes);
    if (!request.is_object()) {
      throw Error("protocol_error", "Request must be an object");
    }
    requestId = request.value("requestId", std::string{});
    if (requestId.empty() || requestId.size() > 128 || request.value("protocolVersion", 0) != 1) {
      throw Error("protocol_error", "Invalid protocol version or request id");
    }
    return dispatcher.dispatch(request);
  } catch (const Error &error) {
    auto response = failure(requestId, error.code, error.what(), error.path);
    if (error.hasDetails()) {
      response["error"]["details"] = Json::parse(error.details.raw);
    }
    return response;
  } catch (const Json::exception &) {
    return failure(requestId, "protocol_error", "Malformed request payload");
  } catch (const std::exception &) {
    return failure(requestId, "worker_error", "Native worker operation failed");
  }
}

Json makeReq(const std::string &requestId, const std::string &operation,
             Json extra = Json::object()) {
  Json req = std::move(extra);
  req["protocolVersion"] = 1;
  req["requestId"] = requestId;
  req["operation"] = operation;
  return req;
}

void requireStructuredError(const Json &response, const std::string &label) {
  require(response.is_object(), label + ": response must be JSON object");
  require(response.value("status", std::string{}) == "error",
          label + ": expected status 'error', got: " + response.dump());
  require(response.contains("error") && response.at("error").is_object(),
          label + ": missing error object");
  const auto code = response.at("error").value("code", std::string{});
  require(!code.empty(), label + ": error.code must be non-empty");
}

std::size_t runWorkerDispatcherFuzzSuite() {
  std::size_t cases = 0;
  Dispatcher dispatcher;

  // Open and start valid 3D & 2D sessions that MUST survive all fuzz traffic unmutated.
  {
    const auto open3 = dispatcher.dispatch(
        makeReq("setup-open-3d", "open",
                {{"sessionId", "live-3d"}, {"document", makeValid3dDoc("live-3d")}}));
    require(open3.at("status") == "ok", "Dispatcher setup: open 3D failed");
    const auto start3 = dispatcher.dispatch(
        makeReq("setup-start-3d", "start", {{"sessionId", "live-3d"}, {"seed", 42}}));
    require(start3.at("status") == "ok", "Dispatcher setup: start 3D failed");
    const auto step3 =
        dispatcher.dispatch(makeReq("setup-step-3d", "step", {{"sessionId", "live-3d"}}));
    require(step3.at("status") == "ok", "Dispatcher setup: step 3D failed");

    const auto open2 = dispatcher.dispatch(
        makeReq("setup-open-2d", "open",
                {{"sessionId", "live-2d"}, {"document", makeValid2dDoc("live-2d")}}));
    require(open2.at("status") == "ok", "Dispatcher setup: open 2D failed");
    const auto start2 = dispatcher.dispatch(
        makeReq("setup-start-2d", "start", {{"sessionId", "live-2d"}, {"seed", 77}}));
    require(start2.at("status") == "ok", "Dispatcher setup: start 2D failed");
    const auto step2 =
        dispatcher.dispatch(makeReq("setup-step-2d", "step", {{"sessionId", "live-2d"}}));
    require(step2.at("status") == "ok", "Dispatcher setup: step 2D failed");
  }

  const Json baselineInspect3d =
      dispatcher.dispatch(makeReq("base-ins-3d", "inspect", {{"sessionId", "live-3d"}}))
          .at("result");
  const Json baselineFrame3d =
      dispatcher.dispatch(makeReq("base-frm-3d", "frame", {{"sessionId", "live-3d"}})).at("result");
  const Json baselineSnap3d =
      dispatcher.dispatch(makeReq("base-snp-3d", "snapshot", {{"sessionId", "live-3d"}}))
          .at("result");

  const Json baselineInspect2d =
      dispatcher.dispatch(makeReq("base-ins-2d", "inspect", {{"sessionId", "live-2d"}}))
          .at("result");
  const Json baselineFrame2d =
      dispatcher.dispatch(makeReq("base-frm-2d", "frame", {{"sessionId", "live-2d"}})).at("result");
  const Json baselineSnap2d =
      dispatcher.dispatch(makeReq("base-snp-2d", "snapshot", {{"sessionId", "live-2d"}}))
          .at("result");

  auto fuzzJsonRequest = [&](const Json &req, const std::string &label) {
    const auto encoded = Json::to_msgpack(req);
    const Json res = dispatchWorkerFrame(dispatcher, encoded);
    requireStructuredError(res, label);
    ++cases;
  };

  auto fuzzRawMsgPack = [&](const std::vector<std::uint8_t> &raw, const std::string &label) {
    const Json res = dispatchWorkerFrame(dispatcher, raw);
    requireStructuredError(res, label);
    ++cases;
  };

  // 2a. Missing / wrong protocolVersion
  // Note: Json(true) currently coerces to int(1) via nlohmann::json::value("protocolVersion", 0)
  // in Dispatcher.cpp / Worker.cpp; use Json(false) here and report boolean coercion separately.
  fuzzJsonRequest(Json{{"requestId", "pv-missing"}, {"operation", "hello"}},
                  "missing-protocolVersion");
  for (const Json &badPv : {Json(0), Json(-1), Json(2), Json(999), Json("1"), Json(nullptr),
                            Json(false), Json::array(), Json::object()}) {
    fuzzJsonRequest(
        Json{{"protocolVersion", badPv}, {"requestId", "pv-bad"}, {"operation", "hello"}},
        "wrong-protocolVersion");
  }

  // 2b. Missing / empty / oversized / negative / non-string requestId
  fuzzJsonRequest(Json{{"protocolVersion", 1}, {"operation", "hello"}}, "missing-requestId");
  for (const Json &badId :
       {Json(""), Json(std::string(129, 'r')), Json(std::string(512, 'r')), Json(-1), Json(-99999),
        Json(0), Json(42), Json(nullptr), Json(true), Json::array({"r"}), Json::object()}) {
    fuzzJsonRequest(Json{{"protocolVersion", 1}, {"requestId", badId}, {"operation", "hello"}},
                    "bad-requestId");
  }

  // 2c. Non-object top-level MsgPack values
  for (const Json &nonObj : {Json(nullptr), Json(true), Json(false), Json(0), Json(-42), Json(3.14),
                             Json("hello"), Json::array({1, 2, 3})}) {
    fuzzJsonRequest(nonObj, "non-object-request");
  }

  // 2d. Unknown / malformed operations (both without session and against live sessions)
  for (const std::string &badOp :
       {"", "unknownOp", "eval", "exec", "shutdown", "deleteAll", "HELLO"}) {
    fuzzJsonRequest(makeReq("badop-3d-" + badOp, badOp, {{"sessionId", "live-3d"}}),
                    "unknown-op-3d-" + badOp);
    fuzzJsonRequest(makeReq("badop-2d-" + badOp, badOp, {{"sessionId", "live-2d"}}),
                    "unknown-op-2d-" + badOp);
  }
  for (const Json &badOpVal :
       {Json(nullptr), Json(42), Json(true), Json::array(), Json::object()}) {
    fuzzJsonRequest(Json{{"protocolVersion", 1},
                         {"requestId", "non-str-op"},
                         {"operation", badOpVal},
                         {"sessionId", "live-3d"}},
                    "non-string-op");
  }

  // 2e. Invalid sessionId / missing session / duplicate open
  for (const Json &badSid :
       {Json(""), Json(std::string(130, 's')), Json(123), Json(nullptr), Json::array()}) {
    fuzzJsonRequest(makeReq("bad-sid", "inspect", {{"sessionId", badSid}}), "bad-sessionId");
  }
  fuzzJsonRequest(makeReq("dup-open-3d", "open",
                          {{"sessionId", "live-3d"}, {"document", makeValid3dDoc("live-3d")}}),
                  "duplicate-open");
  fuzzJsonRequest(makeReq("missing-sid-op", "inspect", {{"sessionId", "no-such-session"}}),
                  "missing-session");

  // 2f. Invalid transaction operations against live-3d and live-2d
  auto makeBadTxPayloads = [](const std::string &existingEntityId, bool is2D) {
    return std::vector<Json>{
        // Stale / wrong revision
        Json{{"expectedRevision", 99},
             {"operations", Json::array({{{"kind", "setTitle"}, {"title", "Nope"}}})}},
        // Missing / wrong types
        Json{{"expectedRevision", -1},
             {"operations", Json::array({{{"kind", "setTitle"}, {"title", "Nope"}}})}},
        Json{{"expectedRevision", "0"},
             {"operations", Json::array({{{"kind", "setTitle"}, {"title", "Nope"}}})}},
        Json{{"expectedRevision", 0}, {"operations", "not-an-array"}},
        Json{{"expectedRevision", 0}, {"operations", Json::array()}},
        Json{{"operations", Json::array({{{"kind", "setTitle"}, {"title", "NoRev"}}})}},
        Json{{"expectedRevision", 0}},
        // Unknown operation kind
        Json{{"expectedRevision", 0}, {"operations", Json::array({{{"kind", "dropTable"}}})}},
        // Duplicate entity ID
        Json{{"expectedRevision", 0},
             {"operations", Json::array({{{"kind", "addEntity"},
                                          {"sceneId", "main"},
                                          {"entity", {{"id", existingEntityId}}}}})}},
        // Removing only scene
        Json{{"expectedRevision", 0},
             {"operations", Json::array({{{"kind", "removeScene"}, {"sceneId", "main"}}})}},
        // Replacing document with mismatched identity
        Json{{"expectedRevision", 0},
             {"operations", Json::array({{{"kind", "replaceDocument"},
                                          {"document", is2D ? makeValid2dDoc("different-id")
                                                            : makeValid3dDoc("different-id")}}})}},
        // Syntax-error script injection
        Json{{"expectedRevision", 0},
             {"operations",
              Json::array({{{"kind", "setScript"},
                            {"script", {{"id", "badJs"}, {"source", "function( {"}}}}})}},
        // Path-traversal asset injection
        Json{{"expectedRevision", 0},
             {"operations", Json::array({{{"kind", "setAsset"},
                                          {"asset",
                                           {{"id", "badPath"},
                                            {"kind", is2D ? "image" : "model"},
                                            {"digest", std::string(64, 'a')},
                                            {"path", "../../etc/passwd"},
                                            {"size", 16}}}}})}},
        // Batch where first op is valid and second fails (must be atomic!)
        Json{{"expectedRevision", 0},
             {"operations", Json::array({{{"kind", "setTitle"}, {"title", "MustRollback"}},
                                         {{"kind", "removeEntity"},
                                          {"sceneId", "main"},
                                          {"entityId", "does-not-exist"}}})}},
    };
  };
  const auto badTx3d = makeBadTxPayloads("actor", false);
  for (std::size_t i = 0; i < badTx3d.size(); ++i) {
    Json req3 = badTx3d[i];
    req3["sessionId"] = "live-3d";
    fuzzJsonRequest(makeReq("bad-tx-3d-" + std::to_string(i), "transaction", std::move(req3)),
                    "bad-tx-3d-" + std::to_string(i));
  }
  const auto badTx2d = makeBadTxPayloads("runner", true);
  for (std::size_t i = 0; i < badTx2d.size(); ++i) {
    Json req2 = badTx2d[i];
    req2["sessionId"] = "live-2d";
    fuzzJsonRequest(makeReq("bad-tx-2d-" + std::to_string(i), "transaction", std::move(req2)),
                    "bad-tx-2d-" + std::to_string(i));
  }

  // 2g. Invalid restore snapshots against live-3d and live-2d
  Json tamperedSnap3d = baselineSnap3d;
  tamperedSnap3d["tick"] = 999; // invalidates HMAC authentication
  Json tamperedSnap2d = baselineSnap2d;
  tamperedSnap2d["tick"] = 999;

  Json forgedAuthSnap3d = baselineSnap3d;
  forgedAuthSnap3d["authentication"] = "0000000000000000";

  Json deepSnap = Json{{"authentication", "deadbeef"}, {"nested", buildNestedObject(70)}};

  const std::vector<Json> badSnapshots = {
      Json(nullptr),  Json::object(), Json::array(),    Json(42), Json("not-a-snapshot"),
      tamperedSnap3d, tamperedSnap2d, forgedAuthSnap3d,
      baselineSnap2d, // cross-session (2D fed to 3D)
      deepSnap,
  };
  for (std::size_t i = 0; i < badSnapshots.size(); ++i) {
    fuzzJsonRequest(makeReq("bad-restore-3d-" + std::to_string(i), "restore",
                            {{"sessionId", "live-3d"}, {"snapshot", badSnapshots[i]}}),
                    "bad-restore-3d-" + std::to_string(i));
  }
  for (std::size_t i = 0; i < badSnapshots.size(); ++i) {
    const Json &snap = (i == 8) ? baselineSnap3d : badSnapshots[i];
    fuzzJsonRequest(makeReq("bad-restore-2d-" + std::to_string(i), "restore",
                            {{"sessionId", "live-2d"}, {"snapshot", snap}}),
                    "bad-restore-2d-" + std::to_string(i));
  }
  // Missing snapshot field
  fuzzJsonRequest(makeReq("missing-snap-3d", "restore", {{"sessionId", "live-3d"}}),
                  "missing-snapshot-field");

  // 2h. Invalid step inputs & undo/redo on empty history
  for (const Json &badInput :
       {Json(nullptr), Json("bad"), Json::array(), Json{{"move", {1.0, 2.0}}}, // wrong arity for 3D
        Json{{"move", {1e9, 0.0, 0.0}}}, Json{{"jump", "yes"}}, Json{{"look", {1.0, 2.0}}}}) {
    fuzzJsonRequest(makeReq("bad-step-3d", "step", {{"sessionId", "live-3d"}, {"input", badInput}}),
                    "bad-step-3d");
  }
  fuzzJsonRequest(
      makeReq("bad-undo-3d", "undo", {{"sessionId", "live-3d"}, {"expectedRevision", 0}}),
      "empty-undo-3d");
  fuzzJsonRequest(
      makeReq("bad-redo-3d", "redo", {{"sessionId", "live-3d"}, {"expectedRevision", 0}}),
      "empty-redo-3d");
  // RequestId reuse with different payload -> conflict
  fuzzJsonRequest(makeReq("setup-open-3d", "hello"), "requestId-conflict");

  // 2i. Malformed / truncated / random raw MsgPack byte buffers (100+ cases)
  fuzzRawMsgPack({}, "msgpack-empty");
  fuzzRawMsgPack({0xc1}, "msgpack-never-used-0xc1");
  fuzzRawMsgPack({0xde, 0x00, 0x10}, "msgpack-truncated-map16");
  fuzzRawMsgPack({0xdd, 0x00, 0x00, 0x01, 0x00}, "msgpack-truncated-array32");
  fuzzRawMsgPack({0xda, 0x04, 0x00, 'a', 'b'}, "msgpack-truncated-str16");
  fuzzRawMsgPack({0xd9, 0x03, 0xff, 0xfe, 0x80}, "msgpack-invalid-utf8-str");

  // Truncations of a valid encoded MsgPack request
  const auto validEncoded = Json::to_msgpack(makeReq("trunc-src", "hello"));
  for (std::size_t cut = 1; cut < validEncoded.size(); cut += 3) {
    std::vector<std::uint8_t> truncated(validEncoded.begin(),
                                        validEncoded.begin() + static_cast<std::ptrdiff_t>(cut));
    fuzzRawMsgPack(truncated, "msgpack-trunc-" + std::to_string(cut));
  }

  // Deterministic random MsgPack byte storms and random nested maps/arrays
  std::mt19937_64 rng(0xBADC0FFEULL);
  for (int i = 0; i < 80; ++i) {
    const std::size_t len = static_cast<std::size_t>((rng() % 64) + 1);
    std::vector<std::uint8_t> bytes(len);
    for (auto &b : bytes) {
      b = static_cast<std::uint8_t>(rng() & 0xffU);
    }
    fuzzRawMsgPack(bytes, "msgpack-random-bytes-" + std::to_string(i));
  }
  for (int i = 0; i < 40; ++i) {
    Json randObj = Json::object();
    randObj["protocolVersion"] = (rng() % 3 == 0) ? Json(1) : makeRandomValue(rng, 1);
    randObj["requestId"] = "rand-nested-" + std::to_string(i);
    randObj["operation"] = (rng() % 2 == 0) ? Json("transaction") : makeRandomValue(rng, 1);
    randObj["sessionId"] = (rng() % 2 == 0) ? Json("live-3d") : Json("live-2d");
    randObj["payload"] = makeRandomValue(rng, 4);
    if (randObj["operation"] == "transaction") {
      randObj["expectedRevision"] = 0;
      randObj["operations"] = makeRandomValue(rng, 3);
    }
    fuzzJsonRequest(randObj, "msgpack-random-nested-" + std::to_string(i));
  }

  // Verify live-3d and live-2d were NOT mutated or corrupted by any fuzz payload!
  const Json afterInspect3d =
      dispatcher.dispatch(makeReq("verify-ins-3d", "inspect", {{"sessionId", "live-3d"}}))
          .at("result");
  const Json afterFrame3d =
      dispatcher.dispatch(makeReq("verify-frm-3d", "frame", {{"sessionId", "live-3d"}}))
          .at("result");
  require(afterInspect3d == baselineInspect3d, "Worker fuzz mutated live-3d document/revision!");
  require(afterFrame3d == baselineFrame3d, "Worker fuzz mutated live-3d simulation frame!");

  const Json afterInspect2d =
      dispatcher.dispatch(makeReq("verify-ins-2d", "inspect", {{"sessionId", "live-2d"}}))
          .at("result");
  const Json afterFrame2d =
      dispatcher.dispatch(makeReq("verify-frm-2d", "frame", {{"sessionId", "live-2d"}}))
          .at("result");
  require(afterInspect2d == baselineInspect2d, "Worker fuzz mutated live-2d document/revision!");
  require(afterFrame2d == baselineFrame2d, "Worker fuzz mutated live-2d simulation frame!");

  // Confirm both sessions still advance cleanly after the fuzz storm.
  const Json nextStep3 =
      dispatcher.dispatch(makeReq("verify-step-3d", "step", {{"sessionId", "live-3d"}}));
  require(nextStep3.at("status") == "ok" && nextStep3.at("result").at("tick") == 2,
          "live-3d failed to step cleanly after fuzz storm");
  const Json nextStep2 =
      dispatcher.dispatch(makeReq("verify-step-2d", "step", {{"sessionId", "live-2d"}}));
  require(nextStep2.at("status") == "ok" && nextStep2.at("result").at("tick") == 2,
          "live-2d failed to step cleanly after fuzz storm");

  return cases;
}

// ============================================================================
// 3. ScriptHost Sandbox Hardening & Fuzz Suite
// ============================================================================

ScriptCall makeScriptCall(const std::string &source, const std::string &dimension = "3d",
                          const std::string &scriptId = "fuzz_script",
                          const std::string &language = "luau") {
  ScriptCall call;
  call.dimension = dimension;
  call.language = language;
  call.entityId = "actor";
  call.behaviorId = "beh";
  call.scriptId = scriptId;
  call.source = source;
  call.sourceDigest = "fuzz";
  call.tick = 1;
  call.rngState = 12345U;
  call.limits.maxCommands = 32;
  call.limits.maxTickMs = 5;
  call.limits.maxStateBytes = 4096;
  call.limits.maxTimers = 8;
  return call;
}

std::size_t runScriptHostFuzzSuite() {
  std::size_t cases = 0;
  ScriptHost host;
  const std::vector<RuntimeEntity> emptyEntities;
  const ScriptWorld emptyWorld(emptyEntities);

  const std::string sentinelSource =
      "return function(ctx) return { state = { ok = true, r = math.random(), "
      "sandboxClean = (io == nil and os == nil and debug == nil and package == nil and require == "
      "nil and dofile == nil and loadfile == nil and loadstring == nil and coroutine == nil and "
      "newproxy == nil and print == nil and _G == nil and buffer == nil and math.randomseed == "
      "nil), "
      "globalsClean = (leaked == nil and type(command) == 'function' and type(log) == 'function') "
      "}, "
      "commands = { { kind = 'score', amount = 3 } } } end";

  const ScriptResult sentinelBaseline =
      host.invokeTyped(makeScriptCall(sentinelSource, "3d", "sentinel"), emptyWorld);
  {
    const Json st = Json::parse(sentinelBaseline.state.raw);
    require(st.at("ok") == true && st.at("sandboxClean") == true && st.at("globalsClean") == true,
            "ScriptHost Luau sentinel baseline failed: " + sentinelBaseline.state.raw);
  }

  auto verifySentinel = [&](const std::string &afterLabel) {
    const ScriptResult res =
        host.invokeTyped(makeScriptCall(sentinelSource, "3d", "sentinel"), emptyWorld);
    require(res.state == sentinelBaseline.state && res.rngState == sentinelBaseline.rngState &&
                res.commands == sentinelBaseline.commands,
            "ScriptHost Luau invariant violated after " + afterLabel + ": got " + res.state.raw);
  };

  auto assertRejects = [&](const ScriptCall &call, const std::string &label,
                           const std::string &expectedCode = "", double exactMaxTickMs = -1.0) {
    bool threw = false;
    try {
      (void)host.invokeTyped(call, emptyWorld, exactMaxTickMs);
    } catch (const Error &err) {
      require(!err.code.empty(), "ScriptHost fuzz (" + label + "): empty error code");
      if (!expectedCode.empty()) {
        require(err.code == expectedCode, "ScriptHost fuzz (" + label + "): expected " +
                                              expectedCode + ", got " + err.code + " (" +
                                              err.what() + ")");
      }
      threw = true;
    }
    require(threw, "ScriptHost fuzz (" + label + "): hostile snippet succeeded");
    ++cases;
  };

  // 3a. Syntax errors & malformed Luau (20 snippets)
  const std::vector<std::string> syntaxSnippets = {
      "",
      "(",
      "function(",
      "return function() {",
      "return { onUpdate = }",
      "local x = ;",
      "return 'unterminated",
      "return [[unterminated",
      "--[[ unterminated block comment",
      "if true then",
      "for i = 1, 10 do",
      "return 1 + * 2",
      "return { onUpdate = function() local a = {1, 2,,} end }",
      "return function() end end",
      "i => ({ state: {} })",
      "null",
      "return nil",
      "return 42",
      "return 'not-a-behavior'",
      "return { onUpdate = 123 }",
  };
  for (std::size_t i = 0; i < syntaxSnippets.size(); ++i) {
    bool validateRejected = false;
    try {
      host.validateSource(syntaxSnippets[i], "syn_" + std::to_string(i), ScriptLanguage::Luau);
    } catch (const Error &err) {
      require(!err.code.empty(), "validateSource empty error code");
      validateRejected = true;
    }
    require(validateRejected, "validateSource accepted invalid Luau snippet #" + std::to_string(i));
    assertRejects(makeScriptCall(syntaxSnippets[i], "3d", "syn_" + std::to_string(i)),
                  "syntax-" + std::to_string(i));
  }
  verifySentinel("syntax-errors");

  // 3b. Deeply nested expressions & stack exhaustion (12 snippets)
  {
    auto makeParens = [](int n) {
      return "return function() return { state = { x = " +
             std::string(static_cast<std::size_t>(n), '(') + "1" +
             std::string(static_cast<std::size_t>(n), ')') + " } } end";
    };
    auto makeNestedArraysLuau = [](int n) {
      return "return function() return { state = { a = " +
             std::string(static_cast<std::size_t>(n), '{') + "1" +
             std::string(static_cast<std::size_t>(n), '}') + " } } end";
    };
    auto makeNestedTablesLuau = [](int n) {
      std::string out = "return function() return { state = ";
      for (int i = 0; i < n; ++i) {
        out += "{a=";
      }
      out += "1";
      for (int i = 0; i < n; ++i) {
        out += "}";
      }
      out += " } end";
      return out;
    };

    const std::vector<std::string> deepSnippets = {
        makeParens(1100),
        makeParens(1500),
        makeNestedArraysLuau(140),
        makeNestedArraysLuau(260),
        makeNestedTablesLuau(140),
        makeNestedTablesLuau(260),
        "return function() local function f(n) return f(n + 1) + 1 end return { state = { x = "
        "f(0) } } end",
        "return function() local a, b; a = function() return b() end; b = function() return a() "
        "end; return { state = { x = a() } } end",
        "return function() local s = {} for i = 1, 200 do s = { next = s } end return { state = s "
        "} end",
        "return function() local a = { 1 } for i = 1, 200 do a = { a } end return { state = { a = "
        "a } } end",
        "return function() local t = {} setmetatable(t, { __index = function(self, k) return "
        "self[k] end }) return { state = { x = t.a } } end",
        "return function() local t = {} setmetatable(t, { __tostring = function(self) return "
        "tostring(self) end }) return { state = { s = tostring(t) } } end",
    };
    for (std::size_t i = 0; i < deepSnippets.size(); ++i) {
      assertRejects(makeScriptCall(deepSnippets[i], "3d", "deep_" + std::to_string(i)),
                    "deep-" + std::to_string(i));
    }
  }
  verifySentinel("deep-nesting-and-stack");

  // 3c. Infinite loops hitting deterministic op-count SCRIPT_LIMIT (12 snippets)
  {
    const std::vector<std::string> loopSnippets = {
        "return function() while true do end end",
        "return function() repeat until false end",
        "return function() local x = 0 while true do x += 1 end end",
        "return { onUpdate = function() while true do end end }",
        "return { onFixedUpdate = function() local s = 0 for i = 1, 1000000000 do s += i end end }",
        "return { onStart = function() while true do end end }",
        "return function() pcall(function() while true do end end) end",
        "return function() xpcall(function() while true do end end, function() while true do end "
        "end) end",
        "return function() local t = { 1 } for i = 1, 10000000 do t[1] = i end return { state = t "
        "} end",
        "return function() local s = string.rep('a', 32) string.find(s, "
        "'a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?b') end",
        "return function() local x = 1 while x > 0 do x = (x + 1) % 1000000 + 1 end end",
        "return { onUpdate = function() pcall(function() repeat until false end) end }",
    };
    for (std::size_t i = 0; i < loopSnippets.size(); ++i) {
      auto call = makeScriptCall(loopSnippets[i], "3d", "loop_" + std::to_string(i));
      if (i == 5) {
        call.lifecycle.start = true;
      }
      assertRejects(call, "infinite-loop-" + std::to_string(i), "SCRIPT_LIMIT", 0.25);
    }

    // Verify deterministic op-count interrupt limit reproduces identically across two fresh hosts
    {
      const std::string tightLoop = "return function() local s = 0 for i = 1, 500000 do s += i end "
                                    "return { state = { s = s } } end";
      ScriptHost h1;
      ScriptHost h2;
      bool r1 = false;
      bool r2 = false;
      try {
        (void)h1.invokeTyped(makeScriptCall(tightLoop, "3d", "det_loop"), emptyWorld, 0.25);
      } catch (const Error &e) {
        r1 = (e.code == "SCRIPT_LIMIT");
      }
      try {
        (void)h2.invokeTyped(makeScriptCall(tightLoop, "3d", "det_loop"), emptyWorld, 0.25);
      } catch (const Error &e) {
        r2 = (e.code == "SCRIPT_LIMIT");
      }
      require(r1 && r2, "Deterministic Luau loop must hit SCRIPT_LIMIT on both hosts");
      require(h1.lastCallInterrupts() == h2.lastCallInterrupts() &&
                  h1.lastCallInterrupts() == ScriptHost::interruptBudgetForMs(0.25),
              "Luau interrupt counts must be 100% deterministic across fresh hosts");
      ++cases;
    }

    // Verify TickBudgetScope deterministically bounds aggregate loops across calls
    {
      ScriptHost scopedHost;
      const std::string medLoop =
          "return function() local s = 0 for i = 1, 20000 do s += (i % 7) end "
          "return { state = { s = s } } end";
      ScriptHost::TickBudgetScope scope(scopedHost, 6);
      bool hitLimit = false;
      for (int k = 0; k < 20; ++k) {
        try {
          (void)scopedHost.invokeTyped(makeScriptCall(medLoop, "3d", "scoped_loop"), emptyWorld,
                                       5.0);
        } catch (const Error &e) {
          require(e.code == "SCRIPT_LIMIT", "TickBudgetScope must throw SCRIPT_LIMIT");
          hitLimit = true;
          break;
        }
      }
      require(hitLimit, "TickBudgetScope failed to trip aggregate Luau op budget");
      ++cases;
    }
  }
  verifySentinel("infinite-loops");

  // 3d. Sandbox / global / library mutation & host-escape probes (18 snippets)
  {
    const std::vector<std::string> sandboxAttacks = {
        "return function() leaked = 1 return {} end",
        "return function() _ENV.leaked = 1 return {} end",
        "return function() math.sin = nil return {} end",
        "return function() math.random = function() return 0 end return {} end",
        "return function() string.rep = nil return {} end",
        "return function() table.insert = nil return {} end",
        "return function() bit32.band = nil return {} end",
        "return function() utf8.len = nil return {} end",
        "return function() vector.create = nil return {} end",
        "return function() command = nil return {} end",
        "return function() log = nil return {} end",
        "return function() after = nil return {} end",
        "return function() every = nil return {} end",
        "return function() cancelTimer = nil return {} end",
        "return function() return { state = { f = io.open('/etc/passwd') } } end",
        "return function() return { state = { t = os.clock() } } end",
        "return function() return { state = { m = require('os') } } end",
        "return function() return { state = { f = loadstring('return 1')() } } end",
    };
    for (std::size_t i = 0; i < sandboxAttacks.size(); ++i) {
      assertRejects(makeScriptCall(sandboxAttacks[i], "3d", "sandbox_" + std::to_string(i)),
                    "sandbox-" + std::to_string(i), "SCRIPT_ERROR");
    }
  }
  verifySentinel("sandbox-mutations");

  // 3e. Closure & thread isolation across repeated calls (6 snippets)
  {
    const std::vector<std::string> isolationSnippets = {
        "local n = 0 return function() n += 1 return { state = { n = n } } end",
        "local bag = {} return function() table.insert(bag, 1) return { state = { n = #bag } } end",
        "return function() local ok = pcall(function() leaked = 1 end) return { state = { n = ok "
        "and 0 or 1 } } end",
        "return function() local ok = pcall(function() math.sin = nil end) return { state = { n = "
        "ok and 0 or 1 } } end",
        "return function() local ok = pcall(function() rawset(math, 'hack', 1) end) return { state "
        "= { n = ok and 0 or 1 } } end",
        "return function(ctx) local ok = pcall(function() ctx.world.get = nil end) return { state "
        "= { n = ok and 0 or 1 } } end",
    };
    for (std::size_t i = 0; i < isolationSnippets.size(); ++i) {
      const auto call = makeScriptCall(isolationSnippets[i], "3d", "iso_" + std::to_string(i));
      const ScriptResult a = host.invokeTyped(call, emptyWorld);
      const ScriptResult b = host.invokeTyped(call, emptyWorld);
      require(a.state == b.state && Json::parse(a.state.raw).at("n") == 1,
              "Luau closure/sandbox isolation broken on #" + std::to_string(i));
      ++cases;
    }
  }
  verifySentinel("closure-isolation");

  // 3f. Invalid command payloads (3D & 2D, direct & pcall swallowed) (18 snippets)
  {
    const std::vector<std::pair<std::string, std::string>> badCommandSnippets = {
        {"3d", "return function() return { commands = { 42 } } end"},
        {"3d", "return function() return { commands = { 'score' } } end"},
        {"3d", "return function() return { commands = { { kind = 'unknownKind' } } } end"},
        {"3d", "return function() return { commands = { { kind = 'setPosition', position = {1, 2} "
               "} } } end"},
        {"3d", "return function() return { commands = { { kind = 'setPosition', position = {0/0, "
               "0, 0} } } } end"},
        {"3d", "return function() return { commands = { { kind = 'setVelocity', velocity = {1/0, "
               "0, 0} } } } end"},
        {"3d", "return function() return { commands = { { kind = 'score', amount = 0/0 } } } end"},
        {"3d",
         "return function() return { commands = { { kind = 'score', amount = 1, extraKey = 2 } } } "
         "end"},
        {"3d", "return function() return { commands = 'not-a-table' } end"},
        {"3d", "return function() for i = 1, 64 do command({ kind = 'score', amount = 1 }) end "
               "return {} end"},
        {"3d", "return function() pcall(function() command({ kind = 'invalidCmd' }) end) "
               "command({ kind = 'invalidCmd' }) end"},
        {"3d", "return function() return { commands = { { kind = 'save', scope = 'progress', slot "
               "= 's1', data = { 1, 2, 3 } } } } end"},
        {"3d", "return function() pcall(function() command({ kind = 'save', scope = 'progress', "
               "slot = 's1', data = { prototype = 1 } }) end) end"},
        {"3d", "return function() local d = { v = 1 } for i = 1, 20 do d = { c = d } end "
               "pcall(function() command({ kind = 'save', scope = 'progress', slot = 's1', data = "
               "d }) end) end"},
        {"3d", "return function() return { commands = { { kind = 'setVisual', rotation = "
               "vector.create(0, 0, 0) } } } end"},
        {"2d", "return function() return { commands = { { kind = 'setPosition', position = {1, 2, "
               "3} } } } end"},
        {"2d", "return function() return { commands = { { kind = 'setVelocity', velocity = { x = "
               "0/0, y = 0 } } } } end"},
        {"2d", "return function(ctx) ctx.world.query({ origin = { x = 0, y = 0 }, direction = { x "
               "= 0, y = 0 }, maxDistance = -5 }) return {} end"},
    };
    for (std::size_t i = 0; i < badCommandSnippets.size(); ++i) {
      assertRejects(makeScriptCall(badCommandSnippets[i].second, badCommandSnippets[i].first,
                                   "cmd_" + std::to_string(i)),
                    "bad-command-" + std::to_string(i));
    }
  }
  verifySentinel("invalid-commands");

  // 3g. Circular, sparse, mixed-key & non-JSON state tables (14 snippets)
  {
    const std::vector<std::string> badStateSnippets = {
        "return function() local a = {} a.self = a return { state = a } end",
        "return function() local a, b = {}, {} a.b = b b.a = a return { state = a } end",
        "return function() local a = {} a[1] = a return { state = { a = a } } end",
        "return function() local a = { x = { y = {} } } a.x.y.root = a return { state = a } end",
        "return function() return { state = { v = 0/0 } } end",
        "return function() return { state = { v = 1/0 } } end",
        "return function() return { state = { v = -1/0 } } end",
        "return function() return { state = { v = function() return 1 end } } end",
        "return function() return { state = { [1] = 1, [3] = 3 } } end",
        "return function() return { state = { [1] = 1, k = 2 } } end",
        "return function() return { state = { [true] = 1 } } end",
        "return function() return { state = { [0] = 1 } } end",
        "return function() return { state = { [1.5] = 1 } } end",
        "return function() return 42 end",
    };
    for (std::size_t i = 0; i < badStateSnippets.size(); ++i) {
      assertRejects(makeScriptCall(badStateSnippets[i], "3d", "state_" + std::to_string(i)),
                    "bad-state-" + std::to_string(i));
    }
  }
  verifySentinel("circular-and-nonjson-state");

  // 3h. Budget limits on state bytes, logs, timers, and memory (12 snippets)
  {
    const std::vector<std::string> budgetSnippets = {
        "return function() return { state = { s = string.rep('x', 5000) } } end",
        "return function() local t = {} for i = 1, 600 do t[i] = 'abcdefghij' end return { state = "
        "{ arr = t } } end",
        "return function() log(string.rep('L', 5000)) return {} end",
        "return function() for i = 1, 80 do log('line', i) end return {} end",
        "return function() for i = 1, 20 do after(1, 't' .. i) end return {} end",
        "return function() after(0, 'bad') return {} end",
        "return function() after(-5, 'bad') return {} end",
        "return function() after(2000000, 'bad') return {} end",
        "return function() after(1, string.rep('x', 200)) return {} end",
        "return function() every(0, 'bad') return {} end",
        "return function() local t = {} local s = string.rep('x', 8192) for i = 1, 10000 do t[i] = "
        "s .. i end return { state = { n = #t } } end",
        "return function() pcall(function() command({ kind = 'save', slot = 's1', data = { big = "
        "string.rep('a', 17000) } }) end) end",
    };
    for (std::size_t i = 0; i < budgetSnippets.size(); ++i) {
      assertRejects(makeScriptCall(budgetSnippets[i], "3d", "budget_" + std::to_string(i)),
                    "budget-" + std::to_string(i), "", 100.0);
    }
  }
  verifySentinel("budget-limits");

  // 3i. Legacy JavaScript snippets explicitly rejected with SCRIPT_ERROR & Luau migration message
  {
    const std::vector<std::string> legacyJsSnippets = {
        "i => ({ state: { ok: true } })",
        "({ onUpdate(i) { i.state.n = 1; } })",
        "() => { while (true) {} }",
        "async () => ({ state: {} })",
        "() => ({ commands: [{ kind: 'score', amount: 1 }] })",
        "() => { Object.prototype.polluted = 1; return {}; }",
    };
    for (std::size_t i = 0; i < legacyJsSnippets.size(); ++i) {
      const std::string sid = "legacy_js_" + std::to_string(i);
      bool validateRejected = false;
      try {
        (void)host.validateSource(legacyJsSnippets[i], sid, ScriptLanguage::Js);
      } catch (const Error &err) {
        const std::string msg(err.what());
        validateRejected = (err.code == "SCRIPT_ERROR" && err.path == sid &&
                            msg.find("Legacy JavaScript script '" + sid +
                                     "' is no longer executed") != std::string::npos &&
                            msg.find("language: \"luau\"") != std::string::npos);
      }
      require(validateRejected, "M6 fuzz: validateSource(Js) must reject explicitly for " + sid);
      assertRejects(makeScriptCall(legacyJsSnippets[i], "3d", sid, "js"), "legacy-js-" + sid,
                    "SCRIPT_ERROR");
    }
  }
  verifySentinel("legacy-js-rejection");

  // 3j. Seeded deterministic randomized hostile Luau snippet generator (48 snippets)
  {
    std::mt19937_64 luauRng(0x10A0F022ULL);
    for (int i = 0; i < 48; ++i) {
      std::string src;
      switch (luauRng() % 6) {
      case 0: {
        const std::string alphabet = "(){}[]+-*/;=<>.,:\"'\\@#";
        src = "return function() ";
        for (int k = 0; k < 20; ++k) {
          src.push_back(alphabet[luauRng() % alphabet.size()]);
        }
        src += " end";
        break;
      }
      case 1:
        src = "return function() return { state = { p = string.rep('q', " +
              std::to_string(4200 + (luauRng() % 500)) + ") } } end";
        break;
      case 2:
        src = "return function() return { commands = { { kind = 'bogus_" +
              std::to_string(luauRng() % 999) + "', v = " + std::to_string(luauRng() % 100) +
              " } } } end";
        break;
      case 3:
        src = "return function() g_" + std::to_string(luauRng() % 999) + " = 1 end";
        break;
      case 4:
        src = "return function() local o = {} o['k" + std::to_string(luauRng() % 999) +
              "'] = o return { state = o } end";
        break;
      default:
        src = "return function() return { state = { x = " +
              std::string((luauRng() % 2 == 0) ? "0/0" : "1/0") + " } } end";
        break;
      }
      assertRejects(
          makeScriptCall(src, (i % 2 == 0) ? "3d" : "2d", "rand_luau_" + std::to_string(i)),
          "rand-luau-" + std::to_string(i), "", 0.25);
    }
  }
  verifySentinel("randomized-luau-fuzz-suite");

  require(cases >= 150,
          "ScriptHost fuzz: expected at least 150 snippets, ran " + std::to_string(cases));
  return cases;
}

// ============================================================================
// 4. World2D Physics Property-Based Test Suite
// ============================================================================

bool doubleBitsEqual(double a, double b) noexcept {
  return std::bit_cast<std::uint64_t>(a) == std::bit_cast<std::uint64_t>(b);
}

bool spatialStatesByteIdentical(const std::vector<SpatialEntityState> &a,
                                const std::vector<SpatialEntityState> &b) {
  if (a.size() != b.size()) {
    return false;
  }
  for (std::size_t i = 0; i < a.size(); ++i) {
    if (!(a[i] == b[i])) {
      return false;
    }
    const auto &ta = std::get<schema::NativeGame2dTransform>(a[i].transform);
    const auto &tb = std::get<schema::NativeGame2dTransform>(b[i].transform);
    if (!doubleBitsEqual(ta.x, tb.x) || !doubleBitsEqual(ta.y, tb.y) ||
        !doubleBitsEqual(ta.rotation, tb.rotation) || !doubleBitsEqual(ta.scaleX, tb.scaleX) ||
        !doubleBitsEqual(ta.scaleY, tb.scaleY)) {
      return false;
    }
    if (a[i].velocity.has_value() != b[i].velocity.has_value()) {
      return false;
    }
    if (a[i].velocity.has_value()) {
      const auto &va = std::get<schema::NativeGame2dVector>(*a[i].velocity);
      const auto &vb = std::get<schema::NativeGame2dVector>(*b[i].velocity);
      if (!doubleBitsEqual(va.x, vb.x) || !doubleBitsEqual(va.y, vb.y)) {
        return false;
      }
    }
  }
  return true;
}

bool contactsByteIdentical(const std::vector<ContactEvent> &a, const std::vector<ContactEvent> &b) {
  if (a.size() != b.size()) {
    return false;
  }
  for (std::size_t i = 0; i < a.size(); ++i) {
    if (!(a[i] == b[i])) {
      return false;
    }
    if (a[i].normalX.has_value() != b[i].normalX.has_value() ||
        a[i].normalY.has_value() != b[i].normalY.has_value()) {
      return false;
    }
    if (a[i].normalX.has_value() && !doubleBitsEqual(*a[i].normalX, *b[i].normalX)) {
      return false;
    }
    if (a[i].normalY.has_value() && !doubleBitsEqual(*a[i].normalY, *b[i].normalY)) {
      return false;
    }
  }
  return true;
}

bool queryResultsByteIdentical(const SpatialQueryResult &a, const SpatialQueryResult &b) {
  if (!(a == b)) {
    return false;
  }
  if (a.fraction.has_value() && !doubleBitsEqual(*a.fraction, *b.fraction)) {
    return false;
  }
  if (a.position.has_value()) {
    const auto &pa = std::get<schema::NativeGame2dVector>(*a.position);
    const auto &pb = std::get<schema::NativeGame2dVector>(*b.position);
    if (!doubleBitsEqual(pa.x, pb.x) || !doubleBitsEqual(pa.y, pb.y)) {
      return false;
    }
  }
  return true;
}

void assertWorld2DInvariants(const World2D &world, const std::string &ctx) {
  const auto states = world.entitiesTyped();
  for (const auto &st : states) {
    const auto &t = std::get<schema::NativeGame2dTransform>(st.transform);
    require(std::isfinite(t.x) && std::isfinite(t.y), ctx + ": non-finite position on " + st.id);
    require(std::abs(t.x) <= 1000000.0 && std::abs(t.y) <= 1000000.0,
            ctx + ": position out of bounds on " + st.id);
    if (st.velocity.has_value()) {
      const auto &v = std::get<schema::NativeGame2dVector>(*st.velocity);
      require(std::isfinite(v.x) && std::isfinite(v.y), ctx + ": non-finite velocity on " + st.id);
      require(std::abs(v.x) <= 1000000.0 && std::abs(v.y) <= 1000000.0,
              ctx + ": velocity out of bounds on " + st.id);
    }
  }
  for (const auto &c : world.contactsTyped()) {
    if (c.normalX.has_value()) {
      require(std::isfinite(*c.normalX) && std::abs(*c.normalX) <= 1.0001,
              ctx + ": invalid contact normalX");
    }
    if (c.normalY.has_value()) {
      require(std::isfinite(*c.normalY) && std::abs(*c.normalY) <= 1.0001,
              ctx + ": invalid contact normalY");
    }
  }
}

struct World2DTickPlan {
  std::map<std::string, MovementIntent> intents;
  std::vector<PhysicsCommand> commands;
  std::vector<SpatialQuery> raycasts;
};

struct World2DScenario {
  std::vector<RuntimeEntity2D> entities;
  schema::NativeGame2dVector gravity{0.0, -9.81};
  double tickRate = 60.0;
  std::vector<World2DTickPlan> ticks;
};

World2DScenario generateWorld2DScenario(std::mt19937_64 &rng, int scenarioIdx,
                                        bool withTranslatedParent = false) {
  auto randDouble = [&](double lo, double hi) {
    std::uniform_real_distribution<double> dist(lo, hi);
    return dist(rng);
  };

  World2DScenario sc;
  const std::array<double, 3> rates = {30.0, 60.0, 120.0};
  sc.tickRate = rates[rng() % rates.size()];
  switch (rng() % 4) {
  case 0:
    sc.gravity = {0.0, 0.0};
    break;
  case 1:
    sc.gravity = {0.0, -9.81};
    break;
  case 2:
    sc.gravity = {0.0, -28.0};
    break;
  default:
    sc.gravity = {randDouble(-6.0, 6.0), randDouble(-20.0, 5.0)};
    break;
  }

  std::vector<std::string> kinematicIds;
  std::vector<std::string> bodyIds;
  std::vector<std::string> movableIds;

  // Floor & walls to encourage frequent swept collisions
  {
    RuntimeEntity2D floor;
    floor.authored.id = "floor";
    floor.authored.transform.x = 0.0;
    floor.authored.transform.y = -8.0;
    schema::NativeGame2dEntityBody2d body;
    body.type = schema::NativeGame2dEntityBody2dType::Static;
    floor.authored.body2d = body;
    schema::NativeGame2dEntityCollider2d col;
    col.width = 40.0;
    col.height = 2.0;
    floor.authored.collider2d = col;
    sc.entities.push_back(std::move(floor));
  }

  // Optional translated static parent group
  std::optional<std::string> groupParentId;
  if (withTranslatedParent) {
    RuntimeEntity2D parent;
    parent.authored.id = "grp_parent";
    parent.authored.transform.x = randDouble(-5.0, 5.0);
    parent.authored.transform.y = randDouble(-3.0, 3.0);
    sc.entities.push_back(std::move(parent));
    groupParentId = "grp_parent";
  }

  // Optional small tilemap with solid & one-way tiles
  if ((scenarioIdx % 3) == 1) {
    RuntimeEntity2D tm;
    tm.authored.id = "tilemap";
    tm.authored.transform.x = -4.0;
    tm.authored.transform.y = -4.0;
    schema::NativeGame2dEntityTilemap map;
    map.assetId = "tiles_img";
    map.solid = true;
    for (int tx = 0; tx < 4; ++tx) {
      schema::NativeGame2dEntityTilemapTilesItem tile;
      tile.x = static_cast<double>(tx) * 2.0;
      tile.y = 0.0;
      tile.width = 2.0;
      tile.height = 1.0;
      tile.solid = true;
      tile.oneWay = (tx % 2 == 1);
      map.tiles.push_back(tile);
    }
    tm.authored.tilemap = std::move(map);
    sc.entities.push_back(std::move(tm));
  }

  const int entityCount = 6 + static_cast<int>(rng() % 11);
  for (int i = 0; i < entityCount; ++i) {
    RuntimeEntity2D e;
    e.authored.id = "e_" + std::to_string(i);
    const int role = i % 5;

    // Deliberately create overlapping spawns on some actors/platforms
    const bool overlapSpawn = (rng() % 4) == 0;
    e.authored.transform.x = overlapSpawn ? randDouble(-1.5, 1.5) : randDouble(-12.0, 12.0);
    e.authored.transform.y = overlapSpawn ? randDouble(-1.5, 1.5) : randDouble(-5.0, 10.0);

    if (groupParentId.has_value() && i == 0) {
      e.authored.parentId = *groupParentId;
    }

    schema::NativeGame2dEntityBody2d body;
    schema::NativeGame2dEntityCollider2d col;
    col.width = randDouble(0.4, 3.5);
    col.height = randDouble(0.4, 2.5);

    if (role == 0 || role == 1) {
      // Kinematic actor (high-speed on role == 1)
      body.type = schema::NativeGame2dEntityBody2dType::Kinematic;
      body.gravityScale = randDouble(0.0, 2.0);
      const double speedScale = (role == 1) ? 450.0 : 35.0;
      body.velocity.x = randDouble(-speedScale, speedScale);
      body.velocity.y = randDouble(-speedScale, speedScale);
      col.sensor = (rng() % 7) == 0;
      col.category = 1 << (rng() % 3);
      col.mask = ((rng() % 8) == 0) ? 1 : 0xffffffffLL;
      kinematicIds.push_back(e.authored.id);
      bodyIds.push_back(e.authored.id);
      movableIds.push_back(e.authored.id);
    } else if (role == 2) {
      // One-way platform (occasionally moving horizontally/vertically)
      body.type = schema::NativeGame2dEntityBody2dType::Static;
      if ((rng() % 3) == 0) {
        body.velocity.x = randDouble(-20.0, 20.0);
        body.velocity.y = randDouble(-10.0, 10.0);
      }
      col.width = randDouble(2.0, 6.0);
      col.height = 0.5;
      col.oneWay = true;
      bodyIds.push_back(e.authored.id);
      movableIds.push_back(e.authored.id);
    } else if (role == 3) {
      // Static sensor trigger zone
      body.type = schema::NativeGame2dEntityBody2dType::Static;
      col.sensor = true;
      col.category = 1 << (rng() % 3);
      col.mask = 0xffffffffLL;
      movableIds.push_back(e.authored.id);
    } else {
      // Solid static obstacle or moving static platform
      body.type = schema::NativeGame2dEntityBody2dType::Static;
      if ((rng() % 3) == 0) {
        body.velocity.x = randDouble(-30.0, 30.0);
        body.velocity.y = randDouble(-15.0, 15.0);
      }
      bodyIds.push_back(e.authored.id);
      movableIds.push_back(e.authored.id);
    }

    e.authored.body2d = body;
    e.authored.collider2d = col;
    sc.entities.push_back(std::move(e));
  }

  // Generate 12 deterministic ticks of intents, commands, and raycasts
  sc.ticks.resize(12);
  for (int t = 0; t < 12; ++t) {
    auto &plan = sc.ticks[static_cast<std::size_t>(t)];
    for (const auto &kid : kinematicIds) {
      if ((rng() % 3) == 0) {
        MovementIntent intent;
        const double maxSpd = ((rng() % 4) == 0) ? 600.0 : 40.0;
        intent.move =
            schema::NativeGame2dVector{randDouble(-maxSpd, maxSpd), randDouble(-maxSpd, maxSpd)};
        plan.intents.emplace(kid, std::move(intent));
      }
    }
    if (!movableIds.empty() && (rng() % 3) == 0) {
      schema::NativeGame2dScriptCommandSetPosition cmd;
      cmd.kind = "setPosition";
      cmd.entityId = movableIds[rng() % movableIds.size()];
      cmd.position = schema::NativeGame2dVector{randDouble(-15.0, 15.0), randDouble(-6.0, 12.0)};
      plan.commands.push_back(std::move(cmd));
    }
    if (!bodyIds.empty() && (rng() % 2) == 0) {
      schema::NativeGame2dScriptCommandSetVelocity cmd;
      cmd.kind = "setVelocity";
      cmd.entityId = bodyIds[rng() % bodyIds.size()];
      const double vmax = ((rng() % 4) == 0) ? 500.0 : 45.0;
      cmd.velocity = schema::NativeGame2dVector{randDouble(-vmax, vmax), randDouble(-vmax, vmax)};
      plan.commands.push_back(std::move(cmd));
    }
    // Two deterministic raycasts per tick
    for (int r = 0; r < 2; ++r) {
      SpatialQuery q;
      q.queryId = "ray_" + std::to_string(t) + "_" + std::to_string(r);
      q.ownerId = "probe";
      q.origin = schema::NativeGame2dVector{randDouble(-14.0, 14.0), randDouble(-6.0, 12.0)};
      const double angle = randDouble(0.0, 6.283185307179586);
      q.direction = schema::NativeGame2dVector{std::cos(angle), std::sin(angle)};
      q.maxDistance = randDouble(1.0, 40.0);
      plan.raycasts.push_back(std::move(q));
    }
  }
  return sc;
}

void executeTick(World2D &world, const World2DTickPlan &plan,
                 std::vector<SpatialQueryResult> &outRays) {
  for (const auto &cmd : plan.commands) {
    world.commandTyped(cmd);
  }
  world.stepTyped(plan.intents);
  outRays.clear();
  outRays.reserve(plan.raycasts.size());
  for (const auto &ray : plan.raycasts) {
    outRays.push_back(world.queryTyped(ray));
  }
}

std::size_t runWorld2DPropertySuite() {
  constexpr int kScenarioCount = 220;
  std::mt19937_64 rng(0x2D94F00DULL);

  for (int s = 0; s < kScenarioCount; ++s) {
    const auto scenario = generateWorld2DScenario(rng, s);
    World2D worldA(scenario.entities, scenario.gravity, scenario.tickRate);
    World2D worldB(scenario.entities, scenario.gravity, scenario.tickRate);

    const std::string tag = "world2d-scenario-" + std::to_string(s);
    require(spatialStatesByteIdentical(worldA.entitiesTyped(), worldB.entitiesTyped()),
            tag + ": initial states diverged");

    std::vector<SpatialQueryResult> raysA;
    std::vector<SpatialQueryResult> raysB;

    // First half (ticks 0..5): check determinism and invariants on every tick
    for (int t = 0; t < 6; ++t) {
      const auto &plan = scenario.ticks[static_cast<std::size_t>(t)];
      executeTick(worldA, plan, raysA);
      executeTick(worldB, plan, raysB);

      const std::string tickTag = tag + "-t" + std::to_string(t);
      assertWorld2DInvariants(worldA, tickTag);
      require(spatialStatesByteIdentical(worldA.entitiesTyped(), worldB.entitiesTyped()),
              tickTag + ": SpatialEntityStates not byte-identical");
      require(contactsByteIdentical(worldA.contactsTyped(), worldB.contactsTyped()),
              tickTag + ": ContactEvents not byte-identical");
      require(raysA.size() == raysB.size(), tickTag + ": ray count mismatch");
      for (std::size_t r = 0; r < raysA.size(); ++r) {
        require(queryResultsByteIdentical(raysA[r], raysB[r]),
                tickTag + ": raycast result not byte-identical");
        if (raysA[r].hit) {
          require(raysA[r].fraction.has_value() && std::isfinite(*raysA[r].fraction) &&
                      *raysA[r].fraction >= 0.0 && *raysA[r].fraction <= 1.0,
                  tickTag + ": invalid ray hit fraction");
          const auto &p = std::get<schema::NativeGame2dVector>(*raysA[r].position);
          require(std::isfinite(p.x) && std::isfinite(p.y) && std::abs(p.x) <= 1000000.0 &&
                      std::abs(p.y) <= 1000000.0,
                  tickTag + ": ray hit position out of bounds");
        }
      }
    }

    // Take midpoint snapshot on worldA, advance both worlds through ticks 6..11
    const PhysicsSnapshot midpointSnap = worldA.snapshotTyped();
    const auto midpointStates = worldA.entitiesTyped();
    const auto midpointContacts = worldA.contactsTyped();

    std::vector<std::vector<SpatialQueryResult>> tailRaysA(6);
    for (int t = 6; t < 12; ++t) {
      const auto &plan = scenario.ticks[static_cast<std::size_t>(t)];
      executeTick(worldA, plan, tailRaysA[static_cast<std::size_t>(t - 6)]);
      executeTick(worldB, plan, raysB);

      const std::string tickTag = tag + "-t" + std::to_string(t);
      assertWorld2DInvariants(worldA, tickTag);
      require(spatialStatesByteIdentical(worldA.entitiesTyped(), worldB.entitiesTyped()),
              tickTag + ": tail SpatialEntityStates not byte-identical");
      require(contactsByteIdentical(worldA.contactsTyped(), worldB.contactsTyped()),
              tickTag + ": tail ContactEvents not byte-identical");
    }
    const auto expectedFinalStates = worldA.entitiesTyped();
    const auto expectedFinalContacts = worldA.contactsTyped();
    const auto expectedFinalSnap = worldA.snapshotTyped();

    // Restore midpoint snapshot on worldA and replay ticks 6..11; must match bit-for-bit!
    worldA.restoreTyped(midpointSnap);
    require(spatialStatesByteIdentical(worldA.entitiesTyped(), midpointStates),
            tag + ": restored midpoint states mismatch");
    require(contactsByteIdentical(worldA.contactsTyped(), midpointContacts),
            tag + ": restored midpoint contacts mismatch");

    for (int t = 6; t < 12; ++t) {
      const auto &plan = scenario.ticks[static_cast<std::size_t>(t)];
      executeTick(worldA, plan, raysA);
      const auto &expectedRays = tailRaysA[static_cast<std::size_t>(t - 6)];
      require(raysA.size() == expectedRays.size(), tag + ": replayed ray count mismatch");
      for (std::size_t r = 0; r < raysA.size(); ++r) {
        require(queryResultsByteIdentical(raysA[r], expectedRays[r]),
                tag + ": replayed raycast mismatch after restoreTyped");
      }
    }
    require(spatialStatesByteIdentical(worldA.entitiesTyped(), expectedFinalStates), [&] {
      std::ostringstream os;
      os << tag << ": replayed final states mismatch after restoreTyped";
      const auto got = worldA.entitiesTyped();
      for (std::size_t i = 0; i < std::min(got.size(), expectedFinalStates.size()); ++i) {
        if (!spatialStatesByteIdentical({got[i]}, {expectedFinalStates[i]})) {
          const auto &ta = std::get<schema::NativeGame2dTransform>(got[i].transform);
          const auto &tb =
              std::get<schema::NativeGame2dTransform>(expectedFinalStates[i].transform);
          const auto &va = std::get<schema::NativeGame2dVector>(*got[i].velocity);
          const auto &vb = std::get<schema::NativeGame2dVector>(*expectedFinalStates[i].velocity);
          os << " [" << got[i].id << " pos=(" << ta.x << "," << ta.y << ") vs (" << tb.x << ","
             << tb.y << ") vel=(" << va.x << "," << va.y << ") vs (" << vb.x << "," << vb.y
             << ") eq=" << (got[i] == expectedFinalStates[i]) << "]";
          break;
        }
      }
      return os.str();
    }());
    require(contactsByteIdentical(worldA.contactsTyped(), expectedFinalContacts),
            tag + ": replayed final contacts mismatch after restoreTyped");
    require(worldA.snapshotTyped() == expectedFinalSnap,
            tag + ": replayed final snapshot mismatch after restoreTyped");
  }

  // 20 additional translated-parent scenarios verifying exact A==B determinism
  // and bounded restore stability (parented JSON local-space round-trip can
  // incur 1-ULP IEEE-754 rounding on (x - parentX) + parentX).
  constexpr int kParentedScenarios = 20;
  for (int s = 0; s < kParentedScenarios; ++s) {
    const auto scenario = generateWorld2DScenario(rng, s, true);
    World2D worldA(scenario.entities, scenario.gravity, scenario.tickRate);
    World2D worldB(scenario.entities, scenario.gravity, scenario.tickRate);
    std::vector<SpatialQueryResult> raysA;
    std::vector<SpatialQueryResult> raysB;
    const std::string tag = "world2d-parented-" + std::to_string(s);

    for (int t = 0; t < 12; ++t) {
      const auto &plan = scenario.ticks[static_cast<std::size_t>(t)];
      executeTick(worldA, plan, raysA);
      executeTick(worldB, plan, raysB);
      assertWorld2DInvariants(worldA, tag);
      require(spatialStatesByteIdentical(worldA.entitiesTyped(), worldB.entitiesTyped()),
              tag + ": parented A/B states diverged");
      require(contactsByteIdentical(worldA.contactsTyped(), worldB.contactsTyped()),
              tag + ": parented A/B contacts diverged");
    }
    const PhysicsSnapshot snap = worldA.snapshotTyped();
    worldB.restoreTyped(snap);
    assertWorld2DInvariants(worldB, tag + "-restored");
    const auto stA = worldA.entitiesTyped();
    const auto stB = worldB.entitiesTyped();
    require(stA.size() == stB.size(), tag + ": restored entity count mismatch");
    for (std::size_t i = 0; i < stA.size(); ++i) {
      const auto &ta = std::get<schema::NativeGame2dTransform>(stA[i].transform);
      const auto &tb = std::get<schema::NativeGame2dTransform>(stB[i].transform);
      require(std::abs(ta.x - tb.x) <= 1e-12 && std::abs(ta.y - tb.y) <= 1e-12,
              tag + ": restored parented position drift > 1e-12");
    }
  }

  // Negative boundary checks: NaN/Inf/out-of-bounds commands, bad rays, bad snapshots
  {
    RuntimeEntity2D actor;
    actor.authored.id = "actor";
    actor.authored.transform.x = 0.0;
    actor.authored.transform.y = 0.0;
    schema::NativeGame2dEntityBody2d body;
    body.type = schema::NativeGame2dEntityBody2dType::Kinematic;
    actor.authored.body2d = body;
    schema::NativeGame2dEntityCollider2d col;
    col.width = 1.0;
    col.height = 1.0;
    actor.authored.collider2d = col;

    std::vector<RuntimeEntity2D> single{actor};
    World2D w(single);
    const double qnan = std::numeric_limits<double>::quiet_NaN();
    const double pinf = std::numeric_limits<double>::infinity();

    auto expectWorldError = [&](const auto &fn, const std::string &label) {
      bool threw = false;
      try {
        fn();
      } catch (const Error &e) {
        require(!e.code.empty(), label + ": empty error code");
        threw = true;
      }
      require(threw, label + ": expected Error");
    };

    expectWorldError(
        [&] {
          schema::NativeGame2dScriptCommandSetPosition c;
          c.kind = "setPosition";
          c.entityId = "actor";
          c.position = {qnan, 0.0};
          w.commandTyped(c);
        },
        "world2d-nan-setPosition");
    expectWorldError(
        [&] {
          schema::NativeGame2dScriptCommandSetVelocity c;
          c.kind = "setVelocity";
          c.entityId = "actor";
          c.velocity = {pinf, 0.0};
          w.commandTyped(c);
        },
        "world2d-inf-setVelocity");
    expectWorldError(
        [&] {
          schema::NativeGame2dScriptCommandSetPosition c;
          c.kind = "setPosition";
          c.entityId = "actor";
          c.position = {2e6, 0.0};
          w.commandTyped(c);
        },
        "world2d-oob-setPosition");
    expectWorldError(
        [&] {
          SpatialQuery q;
          q.queryId = "bad";
          q.origin = schema::NativeGame2dVector{0.0, 0.0};
          q.direction = schema::NativeGame2dVector{0.0, 0.0};
          q.maxDistance = 10.0;
          (void)w.queryTyped(q);
        },
        "world2d-zero-dir-ray");
    expectWorldError([&] { w.restoreTyped(PhysicsSnapshot{}); }, "world2d-empty-snapshot");
    expectWorldError([&] { w.restoreTyped(PhysicsSnapshot{PhysicsSnapshot3D{}}); },
                     "world2d-wrong-dimension-snapshot");

    assertWorld2DInvariants(w, "world2d-after-negative-checks");
  }

  return static_cast<std::size_t>(kScenarioCount + kParentedScenarios);
}

} // namespace

int main() {
  try {
    const auto start = std::chrono::steady_clock::now();

    const std::size_t schemaCases = runSchemaFuzzSuite();
    const std::size_t workerCases = runWorkerDispatcherFuzzSuite();
    const std::size_t scriptCases = runScriptHostFuzzSuite();
    const std::size_t world2dScenarios = runWorld2DPropertySuite();

    const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                               std::chrono::steady_clock::now() - start)
                               .count();

    std::cout << "FuzzPropertyTest passed in " << elapsedMs << " ms: "
              << "Schema=" << schemaCases << " cases, "
              << "Worker/Dispatcher=" << workerCases << " payloads, "
              << "ScriptHost=" << scriptCases << " snippets, "
              << "World2D=" << world2dScenarios << " scenarios (x12 ticks)\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << "FuzzPropertyTest FAILED: " << error.what() << '\n';
    return 1;
  }
}
