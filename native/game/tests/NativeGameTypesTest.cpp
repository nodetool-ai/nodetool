#include "NativeGameTypes.h"
#include "NativeGameJsonCodec.h"
#include "NativeGameReflection.h"
#include "document/Document.h"
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <string>

using namespace nodetool::game;
using namespace nodetool::game::schema;

namespace {
void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

Json make3dDoc() {
  return validateDocument(Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 4},
      {"dimension", "3d"},
      {"id", "typed-3d"},
      {"title", "Typed 3D Roundtrip"},
      {"initialSceneId", "main"},
      {"scripts",
       Json::array(
           {{{"id", "ai"}, {"language", "luau"}, {"source", "return function() return {} end"}}})},
      {"scenes",
       Json::array({{
           {"id", "main"},
           {"entities",
            Json::array({{
                {"id", "hero"},
                {"name", "Hero"},
                {"transform",
                 {{"position", {1.5, 2.0, -3.5}},
                  {"rotation", {0.0, 0.0, 0.0, 1.0}},
                  {"scale", {1.0, 1.0, 1.0}}}},
                {"body", {{"type", "dynamic"}, {"mass", 2.5}}},
                {"gameplay", {{"health", 80.0}, {"collectible", false}, {"scoreValue", 10.0}}},
                {"visual", {{"kind", "primitive"}, {"shape", "box"}}},
            }})},
       }})}});
}

Json make2dDoc() {
  return validateDocument(Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 5},
      {"dimension", "2d"},
      {"id", "typed-2d"},
      {"title", "Typed 2D Roundtrip"},
      {"initialSceneId", "level1"},
      {"scenes",
       Json::array({{
           {"id", "level1"},
           {"entities",
            Json::array({{
                {"id", "player"},
                {"name", "Player"},
                {"transform",
                 {{"x", 4.0}, {"y", 8.0}, {"rotation", 0.5}, {"scaleX", 1.0}, {"scaleY", 1.0}}},
                {"gameplay", {{"health", 50.0}, {"collectible", true}, {"scoreValue", 25.0}}},
            }})},
       }})}});
}
} // namespace

int main() {
  try {
    // 1. 3D document typed parse & lossless JSON round-trip
    const Json doc3dJson = make3dDoc();
    const NativeGameDocument parsed3d = fromJson_NativeGameDocument(doc3dJson);
    require(std::holds_alternative<NativeGame3dDocument>(parsed3d),
            "Expected NativeGame3dDocument variant");
    const auto &doc3d = std::get<NativeGame3dDocument>(parsed3d);
    require(doc3d.id == "typed-3d", "3D doc id mismatch");
    require(doc3d.scenes.size() == 1 && doc3d.scenes[0].entities.size() == 1,
            "3D scene/entity count mismatch");
    const auto &hero = doc3d.scenes[0].entities[0];
    require(hero.id == "hero" && hero.name == "Hero", "Hero id/name mismatch");
    require(std::abs(hero.transform.position[0] - 1.5) < 1e-9 &&
                std::abs(hero.transform.position[2] - (-3.5)) < 1e-9,
            "Typed Transform3D position mismatch");
    require(hero.body.has_value() && hero.body->type == NativeGameBodyType::Dynamic,
            "Typed Body enum mismatch");
    require(toJson_NativeGameDocument(parsed3d) == doc3dJson,
            "3D document round-trip JSON mismatch");

    // 1b. Typed std::map record parsing on NativeGameAnimator3D
    const Json animJson = {{"clips", {{"idle", "clip:0"}, {"run", "clip:1"}}},
                           {"initialClip", "idle"}};
    const auto anim = fromJson_NativeGameAnimator3D(animJson);
    require(anim.clips.size() == 2 && anim.clips.at("run") == "clip:1",
            "Typed std::map record clips mismatch");
    require(toJson(anim) == animJson, "NativeGameAnimator3D round-trip mismatch");

    // 2. 2D document typed parse & lossless JSON round-trip
    const Json doc2dJson = make2dDoc();
    const NativeGameDocument parsed2d = fromJson_NativeGameDocument(doc2dJson);
    require(std::holds_alternative<NativeGame2dDocument>(parsed2d),
            "Expected NativeGame2dDocument variant");
    const auto &doc2d = std::get<NativeGame2dDocument>(parsed2d);
    require(doc2d.scenes[0].entities[0].transform.x == 4.0 &&
                doc2d.scenes[0].entities[0].transform.y == 8.0,
            "Typed 2D transform mismatch");
    require(toJson_NativeGameDocument(parsed2d) == doc2dJson,
            "2D document round-trip JSON mismatch");

    // 3. Script command discriminated union round-trip
    const Json cmdJson = {
        {"kind", "setVelocity"}, {"entityId", "hero"}, {"velocity", {1.0, 2.0, 3.0}}};
    const auto cmd = fromJson_NativeGameScriptCommand(cmdJson);
    require(!std::holds_alternative<OpaqueJson>(cmd), "Expected typed script command variant");
    require(toJson_NativeGameScriptCommand(cmd) == cmdJson, "Script command round-trip mismatch");

    // 4. Constexpr reflection metadata verification (A3)
    constexpr auto entityMeta = reflect::findStructMeta("NativeGameEntity");
    static_assert(entityMeta.has_value(), "NativeGameEntity reflection metadata missing");
    static_assert(entityMeta->isStrict, "NativeGameEntity should be strict");
    static_assert(entityMeta->fields.size() == 19, "Unexpected NativeGameEntity field count");

    constexpr auto bodyMeta = reflect::findStructMeta("NativeGameBody");
    static_assert(bodyMeta.has_value(), "NativeGameBody reflection metadata missing");
    bool sawKindEnum = false;
    bool sawMassBounds = false;
    for (const auto &f : bodyMeta->fields) {
      if (f.jsonKey == "type") {
        sawKindEnum = (f.kind == reflect::FieldKind::Enum && f.enumValues.size() == 3);
      }
      if (f.jsonKey == "mass") {
        sawMassBounds = (f.kind == reflect::FieldKind::Double && f.hasMin && f.hasMax);
      }
    }
    require(sawKindEnum, "Expected enum values on NativeGameBody.kind reflection");
    require(sawMassBounds, "Expected numeric min/max bounds on NativeGameBody.mass reflection");

    constexpr auto entity2dMeta = reflect::findStructMeta("NativeGame2dEntity");
    static_assert(entity2dMeta.has_value(), "NativeGame2dEntity reflection metadata missing");

    std::cout << "NativeGameTypes & constexpr reflection tests passed ("
              << reflect::allStructs().size() << " reflected structs, "
              << reflect::allEnums().size() << " enums)\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
