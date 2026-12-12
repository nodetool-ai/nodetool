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
    static_assert(entityMeta->fields.size() == 21, "Unexpected NativeGameEntity field count");

    constexpr auto mpMeta = reflect::findStructMeta("NativeGameMultiplayerConfig");
    static_assert(mpMeta.has_value(), "NativeGameMultiplayerConfig reflection metadata missing");
    constexpr auto matMeta = reflect::findStructMeta("NativeGamePhysicsMaterial");
    static_assert(matMeta.has_value(), "NativeGamePhysicsMaterial reflection metadata missing");
    constexpr auto jointMeta = reflect::findStructMeta("NativeGameJoint3D");
    static_assert(jointMeta.has_value(), "NativeGameJoint3D reflection metadata missing");
    constexpr auto spawnMeta = reflect::findStructMeta("NativeGamePlayerSpawn");
    static_assert(spawnMeta.has_value(), "NativeGamePlayerSpawn reflection metadata missing");
    constexpr auto repMeta = reflect::findStructMeta("NativeGameReplication");
    static_assert(repMeta.has_value(), "NativeGameReplication reflection metadata missing");
    constexpr auto motorMeta = reflect::findStructMeta("NativeGameCharacterMotor");
    static_assert(motorMeta.has_value(), "NativeGameCharacterMotor reflection metadata missing");
    constexpr auto touchMeta = reflect::findStructMeta("NativeGameTouchControls");
    static_assert(touchMeta.has_value(), "NativeGameTouchControls reflection metadata missing");
    constexpr auto colliderVariantMeta = reflect::findVariantMeta("NativeGameCollider");
    static_assert(colliderVariantMeta.has_value() && colliderVariantMeta->options.size() == 3,
                  "NativeGameCollider must expose primitive, mesh, and compound options");

    // 5. Multiplayer, physics extensions, compound collider, joints, and touchControls round-trip
    {
      const Json mp3dJson = validateDocument(Json{
          {"engine", "native-cpp-1"},
          {"schemaVersion", 4},
          {"dimension", "3d"},
          {"id", "mp-3d"},
          {"title", "Multiplayer 3D"},
          {"initialSceneId", "arena"},
          {"multiplayer",
           {{"enabled", true},
            {"maxPlayers", 4},
            {"tickRate", 60},
            {"snapshotRate", 20},
            {"reconnectGraceSeconds", 30.0},
            {"endpoint", "wss://match.example.com/arena"}}},
          {"physicsMaterials",
           Json::array({{{"id", "ice"},
                         {"friction", 0.05},
                         {"restitution", 0.1},
                         {"linearDamping", 0.02},
                         {"angularDamping", 0.05}}})},
          {"touchControls",
           {{"enabled", true},
            {"layout", "twin_stick"},
            {"deadzone", 0.15},
            {"lookSensitivity", 1.25},
            {"buttons",
             Json::array({{{"action", "jump"},
                           {"label", "Jump"},
                           {"position", {{"x", 0.85}, {"y", 0.8}}}}})}}},
          {"scenes",
           Json::array({{
               {"id", "arena"},
               {"joints",
                Json::array({{{"id", "door_hinge"},
                              {"kind", "hinge"},
                              {"entityA", "door_leaf"},
                              {"entityB", "door_frame"},
                              {"anchorA", {-0.5, 0.0, 0.0}},
                              {"anchorB", {0.5, 0.0, 0.0}},
                              {"axisA", {0.0, 1.0, 0.0}},
                              {"axisB", {0.0, 1.0, 0.0}},
                              {"minAngle", -1.5},
                              {"maxAngle", 1.5},
                              {"motorEnabled", true},
                              {"motorTargetVelocity", 2.0},
                              {"maxMotorTorque", 50.0}}})},
               {"entities",
                Json::array({
                    {{"id", "spawn0"},
                     {"transform", {{"position", {0.0, 1.0, 0.0}}}},
                     {"character",
                      {{"speed", 6.0},
                       {"motor",
                        {{"acceleration", 20.0},
                         {"braking", 15.0},
                         {"airControl", 0.35},
                         {"maxSlopeDegrees", 50.0},
                         {"inheritPlatformVelocity", true}}}}},
                     {"collider", {{"shape", "capsule"}, {"radius", 0.4}, {"halfHeight", 0.6}}},
                     {"playerSpawn", {{"slot", 0}, {"team", "blue"}}},
                     {"replication",
                      {{"replicated", true},
                       {"ownerMode", "player"},
                       {"priority", 10.0},
                       {"properties",
                        Json::array({{{"key", "stamina"},
                                      {"valueType", "number"},
                                      {"audience", "owner"},
                                      {"maxBytes", 16}}})}}}},
                    {{"id", "door_frame"},
                     {"transform", {{"position", {3.0, 1.0, 0.0}}}},
                     {"body", {{"type", "static"}, {"materialId", "ice"}}},
                     {"collider", {{"shape", "box"}, {"halfExtents", {0.1, 1.0, 0.1}}}}},
                    {{"id", "door_leaf"},
                     {"transform", {{"position", {4.0, 1.0, 0.0}}}},
                     {"body",
                      {{"type", "dynamic"},
                       {"mass", 5.0},
                       {"materialId", "ice"},
                       {"friction", 0.2},
                       {"restitution", 0.3},
                       {"linearDamping", 0.05},
                       {"angularDamping", 0.1},
                       {"angularVelocity", {0.0, 0.5, 0.0}},
                       {"ccd", true}}},
                     {"collider",
                      {{"shape", "compound"},
                       {"shapes",
                        Json::array(
                            {{{"shape", "box"},
                              {"position", {0.0, 0.0, 0.0}},
                              {"rotation", {0.0, 0.0, 0.0, 1.0}},
                              {"halfExtents", {0.5, 1.0, 0.08}}},
                             {{"shape", "sphere"},
                              {"position", {0.4, 0.0, 0.1}},
                              {"rotation", {0.0, 0.0, 0.0, 1.0}},
                              {"radius", 0.08}}})}}}},
                })},
           }})},
      });
      const NativeGameDocument parsedMp = fromJson_NativeGameDocument(mp3dJson);
      const auto &mpDoc = std::get<NativeGame3dDocument>(parsedMp);
      require(mpDoc.multiplayer.has_value() && mpDoc.multiplayer->enabled &&
                  mpDoc.multiplayer->maxPlayers == 4 && mpDoc.multiplayer->tickRate == 60,
              "Typed multiplayer config mismatch");
      require(mpDoc.physicsMaterials.has_value() && mpDoc.physicsMaterials->size() == 1 &&
                  mpDoc.physicsMaterials->at(0).id == "ice",
              "Typed physicsMaterials mismatch");
      require(mpDoc.touchControls.has_value() &&
                  mpDoc.touchControls->layout == NativeGameTouchControlsLayout::TwinStick,
              "Typed touchControls mismatch");
      require(mpDoc.scenes[0].joints.has_value() && mpDoc.scenes[0].joints->size() == 1 &&
                  mpDoc.scenes[0].joints->at(0).id == "door_hinge",
              "Typed scene joints mismatch");
      const auto &leaf = mpDoc.scenes[0].entities[2];
      require(leaf.body.has_value() && leaf.body->ccd == true && leaf.body->materialId == "ice",
              "Typed body extensions mismatch");
      require(leaf.collider.has_value() &&
                  std::holds_alternative<NativeGameColliderOption2>(*leaf.collider) &&
                  std::get<NativeGameColliderOption2>(*leaf.collider).shapes.size() == 2,
              "Typed compound collider mismatch");
      require(toJson_NativeGameDocument(parsedMp) == mp3dJson,
              "Multiplayer 3D document round-trip mismatch");
    }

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
