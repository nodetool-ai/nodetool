#include "document/Document.h"
#include <chrono>
#include <cmath>
#include <fstream>
#include <iostream>
#include <limits>
#include <stdexcept>
using namespace nodetool::game;
namespace {
void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}
Json minimal() {
  return {{"schemaVersion", 4},
          {"engine", "native-cpp-1"},
          {"dimension", "3d"},
          {"id", "test"},
          {"title", "Test"},
          {"initialSceneId", "main"},
          {"scenes", {{{"id", "main"}}}}};
}
void rejects(const auto &action, const std::string &code = "validation_error") {
  try {
    action();
  } catch (const Error &error) {
    require(error.code == code, "Unexpected error " + error.code);
    return;
  }
  throw std::runtime_error("Invalid operation succeeded");
}
} // namespace
int main() {
  try {
    std::ifstream fixturesFile(GAME_ADMISSION_FIXTURES);
    const auto fixtures = Json::parse(fixturesFile);
    require(!fixtures.empty(), "Admission fixtures missing");
    for (const auto &fixture : fixtures) {
      bool valid = true;
      try {
        validateDocument(fixture.at("document"));
      } catch (const Error &) {
        valid = false;
      }
      require(valid == fixture.at("valid").get<bool>(),
              "Admission mismatch: " + fixture.at("name").get<std::string>());
      bool typedValid = true;
      try {
        const auto typedDoc = validateDocumentTyped(fixture.at("document"));
        require(!std::holds_alternative<schema::OpaqueJson>(typedDoc),
                "Typed admission produced OpaqueJson");
      } catch (const Error &) {
        typedValid = false;
      }
      require(typedValid == fixture.at("valid").get<bool>(),
              "Typed admission mismatch: " + fixture.at("name").get<std::string>());
    }
    const Json exclusiveBounds{
        {"type", "number"}, {"exclusiveMinimum", 0}, {"exclusiveMaximum", 10}};
    rejects([&] { normalizeSchema(exclusiveBounds, 0); });
    rejects([&] { normalizeSchema(exclusiveBounds, -1); });
    rejects([&] { normalizeSchema(exclusiveBounds, 10); });
    rejects([&] { normalizeSchema(exclusiveBounds, 11); });
    require(normalizeSchema(exclusiveBounds, 5) == 5, "Exclusive numeric interior rejected");
    {
      auto authored = minimal();
      authored["scenes"][0]["environment"] = {
          {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
      auto &entities = authored["scenes"][0]["entities"] = Json::array();
      for (int i = 0; i < 33; ++i) {
        entities.push_back(
            {{"id", "light-" + std::to_string(i)},
             {"light3d",
              {{"kind", "point"}, {"color", "#ffffff"}, {"intensity", 1}, {"range", 10}}}});
      }
      rejects([&] { validateDocument(authored); }, "resource_limit");
      entities.erase(entities.begin() + 32);
      validateDocument(authored);
      auto duplicateSuns = authored;
      duplicateSuns["scenes"][0]["entities"] = Json::array({{{"id", "sun1"},
                                                             {"light3d",
                                                              {{"kind", "directional"},
                                                               {"color", "#ffffff"},
                                                               {"intensity", 1},
                                                               {"castShadow", true}}}},
                                                            {{"id", "sun2"},
                                                             {"light3d",
                                                              {{"kind", "directional"},
                                                               {"color", "#ffffff"},
                                                               {"intensity", 1},
                                                               {"castShadow", true}}}}});
      rejects([&] { validateDocument(duplicateSuns); }, "resource_limit");
      authored["scenes"][0]["environment"]["postProcessing"]["enabled"] = false;
      rejects([&] { validateDocument(authored); });
      authored["scenes"][0]["environment"]["postProcessing"]["enabled"] = true;
      authored["scenes"][0]["activeCameraId"] = "missing";
      rejects([&] { validateDocument(authored); });
      authored["scenes"][0].erase("activeCameraId");
      authored["scenes"][0].erase("environment");
      rejects([&] { validateDocument(authored); });
    }
    {
      auto hierarchy = minimal();
      hierarchy["scenes"][0]["entities"] =
          Json::array({{{"id", "parent"}, {"transform", {{"scale", {2, 1, 1}}}}},
                       {{"id", "child"}, {"parentId", "parent"}}});
      validateDocument(hierarchy);
      hierarchy["scenes"][0]["entities"][1]["transform"] = {
          {"rotation", {0, std::sin(.39269908169872414), 0, std::cos(.39269908169872414)}}};
      rejects([&] { validateDocument(hierarchy); });
      hierarchy["scenes"][0]["entities"][1]["transform"]["rotation"] = {
          0, std::sin(.7853981633974483), 0, std::cos(.7853981633974483)};
      rejects([&] { validateDocument(hierarchy); });
      hierarchy["scenes"][0]["entities"][0]["transform"]["scale"] = {2, 2, 2};
      validateDocument(hierarchy);
    }
    const auto normalized = validateDocument(minimal());
    require(normalized.at("revision") == 0, "Missing default revision");
    require(normalized.at("scenes")[0].at("entities").empty(), "Missing entity defaults");
    Document document(minimal());
    auto transaction = [](int revision, Json operations) {
      return Json{
          {"requestId", "request"}, {"expectedRevision", revision}, {"operations", operations}};
    };
    const auto entity = Json{{"id", "player"}};
    document.transact(
        transaction(0, {{{"kind", "addEntity"}, {"sceneId", "main"}, {"entity", entity}}}));
    require(document.inspect().at("revision") == 1, "Revision did not advance");
    rejects(
        [&] { document.transact(transaction(0, {{{"kind", "setTitle"}, {"title", "stale"}}})); },
        "conflict");
    const auto before = document.inspect();
    rejects([&] {
      document.transact(transaction(
          1, {{{"kind", "setTitle"}, {"title", "bad"}},
              {{"kind", "removeEntity"}, {"sceneId", "main"}, {"entityId", "missing"}}}));
    });
    require(document.inspect() == before, "Failed batch partially committed");
    document.transact(transaction(1, {{{"kind", "cloneEntity"},
                                       {"sceneId", "main"},
                                       {"entityId", "player"},
                                       {"newId", "clone"}}}));
    require(document.inspect().at("scenes")[0].at("entities").size() == 2, "Clone missing");
    document.undo(2);
    require(document.inspect().at("revision") == 3 &&
                document.inspect().at("scenes")[0].at("entities").size() == 1,
            "Undo failed");
    document.redo(3);
    require(document.inspect().at("revision") == 4 &&
                document.inspect().at("scenes")[0].at("entities").size() == 2,
            "Redo failed");
    const auto committed = document.inspect();
    int checks = 0;
    setCancellationCheck([&] {
      if (++checks >= 5) {
        throw Error("cancelled", "Cancelled by test");
      }
    });
    rejects(
        [&] {
          document.transact(transaction(4, {{{"kind", "setTitle"}, {"title", "Cancelled"}}}));
        },
        "cancelled");
    setCancellationCheck({});
    require(document.inspect() == committed, "Cancelled transaction changed state");
    auto bad = normalized;
    bad["scenes"][0]["entities"] = {{{"id", "a"}, {"parentId", "b"}},
                                    {{"id", "b"}, {"parentId", "a"}}};
    rejects([&] { validateDocument(bad); });
    bad = normalized;
    bad["scenes"][0]["entities"] = {{{"id", "a"}, {"assetIds", {"missing"}}}};
    rejects([&] { validateDocument(bad); });
    bad = normalized;
    bad["prefabs"] = {{{"id", "loop"}, {"entities", {{{"id", "child"}, {"prefabId", "loop"}}}}}};
    rejects([&] { validateDocument(bad); });
    auto prefab = normalized;
    prefab["prefabs"] = {{{"id", "tree"}, {"entities", {{{"id", "leaf"}}}}}};
    prefab["scenes"][0]["entities"] = {{{"id", "instance"}, {"prefabId", "tree"}}};
    prefab["scenes"][0]["entities"][0]["prefabOverrides"] = {
        {{"entityId", "leaf"}, {"name", "Overridden leaf"}, {"props", {{"health", 50}}}}};
    const auto expanded = resolvePrefabs(validateDocument(prefab), "main");
    require(expanded.size() == 2 && expanded[1].at("id") == "instance:leaf" &&
                expanded[1].at("parentId") == "instance",
            "Prefab expansion failed");
    require(expanded[1].at("name") == "Overridden leaf" &&
                expanded[1].at("props").at("health") == 50,
            "Prefab override not applied");
    auto collision = prefab;
    collision["scenes"][0]["entities"].push_back(Json{{"id", "instance:leaf"}});
    rejects([&] { validateDocument(collision); });
    Document prefabDraft(prefab);
    const auto prefabBefore = prefabDraft.inspect();
    rejects([&] {
      prefabDraft.transact(transaction(
          0,
          {{{"kind", "addEntity"}, {"sceneId", "main"}, {"entity", {{"id", "instance:leaf"}}}}}));
    });
    require(prefabDraft.inspect() == prefabBefore, "Expanded identity collision committed a draft");
    auto expansionLimit = normalized;
    for (int depth = 0; depth < 17; ++depth) {
      Json children = Json::array();
      for (const auto *id : {"left", "right"}) {
        Json child{{"id", id}};
        if (depth > 0) {
          child["prefabId"] = "p" + std::to_string(depth - 1);
        }
        children.push_back(std::move(child));
      }
      expansionLimit["prefabs"].push_back(
          Json{{"id", "p" + std::to_string(depth)}, {"entities", children}});
    }
    expansionLimit["scenes"][0]["entities"] = {{{"id", "root"}, {"prefabId", "p16"}}};
    rejects([&] { validateDocument(expansionLimit); }, "resource_limit");
    auto invalidOverride = prefab;
    invalidOverride["scenes"][0]["entities"][0]["prefabOverrides"][0]["entityId"] = "missing";
    rejects([&] { validateDocument(invalidOverride); });
    invalidOverride = prefab;
    invalidOverride["scenes"][0]["entities"][0]["prefabOverrides"][0]["assetIds"] = {"missing"};
    rejects([&] { validateDocument(invalidOverride); });
    auto physicsDocument = normalized;
    physicsDocument["scenes"][0]["entities"] = {{{"id", "physical"},
                                                 {"collider", {{"shape", "box"}}},
                                                 {"body", {{"type", "dynamic"}}},
                                                 {"character", Json::object()}}};
    rejects([&] { validateDocument(physicsDocument); });
    physicsDocument["scenes"][0]["entities"][0].erase("character");
    physicsDocument["scenes"][0]["entities"][0]["transform"] = {{"scale", {2, 1, 1}}};
    rejects([&] { validateDocument(physicsDocument); });
    physicsDocument["scenes"][0]["entities"][0]["transform"] = Json::object();
    physicsDocument["scenes"][0]["entities"][0]["parentId"] = "anchor";
    physicsDocument["scenes"][0]["entities"].push_back(
        Json{{"id", "anchor"}, {"transform", {{"position", {1, 0, 0}}}}});
    rejects([&] { validateDocument(physicsDocument); });
    physicsDocument["scenes"][0]["entities"][1]["transform"] = Json::object();
    require(validateDocument(physicsDocument).at("scenes")[0].at("entities").size() == 2,
            "Identity physics hierarchy rejected");
    physicsDocument["scenes"][0]["entities"][1]["collider"] = {{"shape", "box"}};
    rejects([&] { validateDocument(physicsDocument); });
    auto physicalPrefab = prefab;
    physicalPrefab["prefabs"][0]["entities"][0]["collider"] = {{"shape", "box"}};
    require(validateDocument(physicalPrefab).at("scenes").size() == 1,
            "Identity prefab anchor rejected");
    physicalPrefab["scenes"][0]["entities"][0]["transform"] = {{"position", {1, 0, 0}}};
    rejects([&] { validateDocument(physicalPrefab); });
    auto visualHierarchy = normalized;
    visualHierarchy["scenes"][0]["entities"] = {
        {{"id", "anchor"}, {"transform", {{"scale", {2, 2, 2}}}}},
        {{"id", "visual"}, {"parentId", "anchor"}}};
    require(validateDocument(visualHierarchy).at("scenes")[0].at("entities").size() == 2,
            "Visual hierarchy rejected");
    auto meshDocument = normalized;
    meshDocument["scenes"][0]["entities"] = {{{"id", "mesh"},
                                              {"collider",
                                               {{"shape", "mesh"},
                                                {"vertices", {{0, 0, 0}, {1, 0, 0}, {0, 1, 0}}},
                                                {"indices", {0, 1, 2}}}}}};
    require(validateDocument(meshDocument).at("scenes")[0].at("entities").size() == 1,
            "Valid static mesh rejected");
    meshDocument["scenes"][0]["entities"][0]["body"] = {{"type", "dynamic"}};
    rejects([&] { validateDocument(meshDocument); });
    meshDocument["scenes"][0]["entities"][0].erase("body");
    meshDocument["scenes"][0]["entities"][0]["collider"]["indices"] = {0, 1, 3};
    rejects([&] { validateDocument(meshDocument); });
    meshDocument["scenes"][0]["entities"][0]["collider"]["indices"] = {0, 1, 2, 0};
    rejects([&] { validateDocument(meshDocument); });
    auto large = normalized;
    auto &entities = large["scenes"][0]["entities"];
    for (int i = 0; i < 10000; ++i) {
      Json value{{"id", "e" + std::to_string(i)}};
      if (i > 0) {
        value["parentId"] = "e" + std::to_string(i - 1);
      }
      entities.push_back(value);
    }
    require(validateDocument(large).at("scenes")[0].at("entities").size() == 10000,
            "Large hierarchy failed");

    // --- Typed API tests (Wave 2G) ---
    {
      // 1. validateDocumentTyped (3D & 2D)
      const auto typed3d = validateDocumentTyped(minimal());
      require(std::holds_alternative<schema::NativeGame3dDocument>(typed3d),
              "Expected 3D typed document");
      require(std::get<schema::NativeGame3dDocument>(typed3d).revision == 0,
              "Expected typed 3D revision 0");

      const Json minimal2d = {
          {"schemaVersion", 5},
          {"engine", "native-cpp-1"},
          {"dimension", "2d"},
          {"id", "test2d"},
          {"title", "Test 2D"},
          {"initialSceneId", "level1"},
          {"assets",
           {{{"id", "heroTex"},
             {"kind", "image"},
             {"digest", std::string(64, 'a')},
             {"path", "sprites/hero.png"},
             {"size", 128}},
            {{"id", "sfx"},
             {"kind", "audio"},
             {"digest", std::string(64, 'b')},
             {"path", "audio/hit.wav"},
             {"size", 64}}}},
          {"scripts",
           {{{"id", "ai"}, {"language", "luau"}, {"source", "return function() return {} end"}}}},
          {"scenes", {{{"id", "level1"}}}}};
      const auto typed2d = validateDocumentTyped(minimal2d);
      require(std::holds_alternative<schema::NativeGame2dDocument>(typed2d),
              "Expected 2D typed document");
      require(std::get<schema::NativeGame2dDocument>(typed2d).id == "test2d",
              "Expected typed 2D id");
    }
    {
      // 2. resolvePrefabsTyped (3D nested prefabs with overrides & cycle detection)
      auto doc3d = std::get<schema::NativeGame3dDocument>(validateDocumentTyped(minimal()));
      schema::NativeGameScript script;
      script.id = "ai";
      script.language = schema::NativeGameScriptLanguage::Luau;
      script.source = "return function() return {} end";
      doc3d.scripts.push_back(script);

      schema::NativeGameAsset modelAsset;
      modelAsset.id = "mesh0";
      modelAsset.kind = schema::NativeGameAssetKind::Model;
      modelAsset.digest = std::string(64, 'c');
      modelAsset.path = "models/leaf.glb";
      modelAsset.size = 512;
      doc3d.assets.push_back(modelAsset);

      schema::NativeGameEntity leaf;
      leaf.id = "leaf";
      leaf.name = "Leaf";
      leaf.props["base"] = schema::OpaqueJson{"true"};
      leaf.props["health"] = schema::OpaqueJson{"10"};
      schema::NativeGamePrefab innerPrefab;
      innerPrefab.id = "inner";
      innerPrefab.entities.push_back(leaf);

      schema::NativeGameEntity branch;
      branch.id = "branch";
      branch.name = "Branch";
      branch.prefabId = "inner";
      schema::NativeGamePrefabOverride innerOv;
      innerOv.entityId = "leaf";
      innerOv.name = "InnerLeaf";
      innerOv.props = std::map<std::string, schema::OpaqueJson>{
          {"health", schema::OpaqueJson{"25"}}, {"tag", schema::OpaqueJson{"\"green\""}}};
      branch.prefabOverrides.push_back(innerOv);
      schema::NativeGamePrefab outerPrefab;
      outerPrefab.id = "outer";
      outerPrefab.entities.push_back(branch);

      doc3d.prefabs.push_back(innerPrefab);
      doc3d.prefabs.push_back(outerPrefab);

      schema::NativeGameEntity root;
      root.id = "tree";
      root.prefabId = "outer";
      schema::NativeGamePrefabOverride outerOv;
      outerOv.entityId = "branch";
      outerOv.name = "BigBranch";
      outerOv.transform = schema::NativeGameTransform{.position = {1.0, 2.0, 3.0}};
      outerOv.props =
          std::map<std::string, schema::OpaqueJson>{{"strength", schema::OpaqueJson{"99"}}};
      outerOv.assetIds = std::vector<std::string>{"mesh0"};
      schema::NativeGameBehavior bh;
      bh.id = "b0";
      bh.scriptId = "ai";
      outerOv.behaviors = std::vector<schema::NativeGameBehavior>{bh};
      root.prefabOverrides.push_back(outerOv);
      doc3d.scenes[0].entities.push_back(root);

      const auto expanded3d = resolvePrefabsTyped(schema::NativeGameDocument{doc3d}, "main");
      require(expanded3d.size() == 3, "Expected 3 expanded 3D entities");
      const auto &e0 = std::get<RuntimeEntity3D>(expanded3d[0]).authored;
      const auto &e1 = std::get<RuntimeEntity3D>(expanded3d[1]).authored;
      const auto &e2 = std::get<RuntimeEntity3D>(expanded3d[2]).authored;
      require(e0.id == "tree" && !e0.prefabId.has_value() && e0.prefabOverrides.empty(),
              "Root 3D prefab state mismatch");
      require(e1.id == "tree:branch" && e1.parentId == std::optional<std::string>("tree") &&
                  e1.name == "BigBranch",
              "Outer override 3D mismatch");
      require(e1.transform.position == std::array<double, 3>{1.0, 2.0, 3.0},
              "Outer transform override 3D mismatch");
      require(e1.props.at("strength").raw == "99" && e1.assetIds.size() == 1 &&
                  e1.behaviors.size() == 1,
              "Outer props/assets/behaviors override mismatch");
      require(e2.id == "tree:branch:leaf" &&
                  e2.parentId == std::optional<std::string>("tree:branch") &&
                  e2.name == "InnerLeaf",
              "Nested 3D override mismatch");
      require(e2.props.at("base").raw == "true" && e2.props.at("health").raw == "25" &&
                  e2.props.at("tag").raw == "\"green\"",
              "Nested 3D props merge mismatch");

      rejects([&] { resolvePrefabsTyped(schema::NativeGameDocument{doc3d}, "missing"); });

      // Cycle detection in 3D prefabs (A -> B -> A)
      auto cyclic3d = doc3d;
      schema::NativeGameEntity c1;
      c1.id = "c1";
      c1.prefabId = "cycleB";
      schema::NativeGameEntity c2;
      c2.id = "c2";
      c2.prefabId = "cycleA";
      cyclic3d.prefabs.push_back(schema::NativeGamePrefab{.id = "cycleA", .entities = {c1}});
      cyclic3d.prefabs.push_back(schema::NativeGamePrefab{.id = "cycleB", .entities = {c2}});
      rejects([&] { resolvePrefabsTyped(schema::NativeGameDocument{cyclic3d}, "main"); });
    }
    {
      // 3. resolvePrefabsTyped (2D nested prefabs with overrides & cycle detection)
      schema::NativeGame2dDocument doc2d;
      doc2d.schemaVersion = 5;
      doc2d.engine = "native-cpp-1";
      doc2d.dimension = "2d";
      doc2d.id = "prefab2d";
      doc2d.title = "Prefab 2D";
      doc2d.initialSceneId = "s0";
      doc2d.scenes.push_back(schema::NativeGame2dScene{.id = "s0"});

      schema::NativeGame2dEntity gem;
      gem.id = "gem";
      gem.name = "Gem";
      gem.props["value"] = schema::OpaqueJson{"5"};
      gem.props["color"] = schema::OpaqueJson{"\"blue\""};
      doc2d.prefabs.push_back(schema::NativeGame2dPrefab{.id = "gemPrefab", .entities = {gem}});

      schema::NativeGame2dEntity chest;
      chest.id = "chest";
      chest.prefabId = "gemPrefab";
      schema::NativeGame2dPrefabOverride gemOv;
      gemOv.entityId = "gem";
      gemOv.name = "Ruby";
      gemOv.props =
          std::map<std::string, schema::OpaqueJson>{{"color", schema::OpaqueJson{"\"red\""}}};
      chest.prefabOverrides.push_back(gemOv);
      doc2d.prefabs.push_back(schema::NativeGame2dPrefab{.id = "chestPrefab", .entities = {chest}});

      schema::NativeGame2dEntity room;
      room.id = "room";
      room.prefabId = "chestPrefab";
      schema::NativeGame2dPrefabOverride chestOv;
      chestOv.entityId = "chest";
      chestOv.transform = schema::NativeGame2dTransform{
          .x = 12.0, .y = -4.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
      room.prefabOverrides.push_back(chestOv);
      doc2d.scenes[0].entities.push_back(room);

      const auto expanded2d = resolvePrefabsTyped(schema::NativeGameDocument{doc2d}, "s0");
      require(expanded2d.size() == 3, "Expected 3 expanded 2D entities");
      const auto &r0 = std::get<RuntimeEntity2D>(expanded2d[0]).authored;
      const auto &r1 = std::get<RuntimeEntity2D>(expanded2d[1]).authored;
      const auto &r2 = std::get<RuntimeEntity2D>(expanded2d[2]).authored;
      require(r0.id == "room" && !r0.prefabId.has_value(), "2D root prefab not cleared");
      require(r1.id == "room:chest" && r1.parentId == std::optional<std::string>("room") &&
                  r1.transform.x == 12.0 && r1.transform.y == -4.0,
              "2D outer override mismatch");
      require(r2.id == "room:chest:gem" &&
                  r2.parentId == std::optional<std::string>("room:chest") && r2.name == "Ruby" &&
                  r2.props.at("value").raw == "5" && r2.props.at("color").raw == "\"red\"",
              "2D nested override mismatch");

      // Self-cycle detection in 2D
      auto cyclic2d = doc2d;
      schema::NativeGame2dEntity selfRef;
      selfRef.id = "n";
      selfRef.prefabId = "selfLoop";
      cyclic2d.prefabs.push_back(
          schema::NativeGame2dPrefab{.id = "selfLoop", .entities = {selfRef}});
      rejects([&] { resolvePrefabsTyped(schema::NativeGameDocument{cyclic2d}, "s0"); });
    }
    {
      // 4. validateAndExpandSpawnEntityTyped (3D and 2D)
      auto doc3d = std::get<schema::NativeGame3dDocument>(validateDocumentTyped(minimal()));
      schema::NativeGameEntity cratePart;
      cratePart.id = "lid";
      cratePart.name = "Lid";
      cratePart.props["open"] = schema::OpaqueJson{"false"};
      doc3d.prefabs.push_back(schema::NativeGamePrefab{.id = "crate", .entities = {cratePart}});
      const schema::NativeGameDocument game3d{doc3d};

      std::vector<RuntimeEntity> live3d;
      RuntimeEntity3D liveParent;
      liveParent.authored.id = "hero";
      live3d.push_back(liveParent);

      // Simple valid 3D spawn with live parent
      schema::NativeGameEntity sword;
      sword.id = "sword";
      sword.parentId = "hero";
      const auto spawnedSword = validateAndExpandSpawnEntityTyped(game3d, live3d, sword);
      require(spawnedSword.size() == 1 &&
                  std::get<RuntimeEntity3D>(spawnedSword[0]).authored.id == "sword" &&
                  std::get<RuntimeEntity3D>(spawnedSword[0]).authored.parentId ==
                      std::optional<std::string>("hero"),
              "3D child spawn failed");

      // 3D prefab spawn with override
      schema::NativeGameEntity crateInst;
      crateInst.id = "c1";
      crateInst.prefabId = "crate";
      schema::NativeGamePrefabOverride crateOv;
      crateOv.entityId = "lid";
      crateOv.name = "OpenLid";
      crateOv.props =
          std::map<std::string, schema::OpaqueJson>{{"open", schema::OpaqueJson{"true"}}};
      crateInst.prefabOverrides.push_back(crateOv);
      const auto spawnedCrate = validateAndExpandSpawnEntityTyped(game3d, live3d, crateInst);
      require(spawnedCrate.size() == 2, "3D prefab spawn count mismatch");
      require(std::get<RuntimeEntity3D>(spawnedCrate[0]).authored.id == "c1" &&
                  !std::get<RuntimeEntity3D>(spawnedCrate[0]).authored.prefabId.has_value(),
              "3D prefab spawn root mismatch");
      require(std::get<RuntimeEntity3D>(spawnedCrate[1]).authored.id == "c1:lid" &&
                  std::get<RuntimeEntity3D>(spawnedCrate[1]).authored.parentId ==
                      std::optional<std::string>("c1") &&
                  std::get<RuntimeEntity3D>(spawnedCrate[1]).authored.name == "OpenLid" &&
                  std::get<RuntimeEntity3D>(spawnedCrate[1]).authored.props.at("open").raw ==
                      "true",
              "3D prefab spawn child mismatch");

      // Reject duplicate live ID, missing parent, self-parent, unnormalized quaternion, bad
      // override target, overrides without prefabId
      schema::NativeGameEntity dup3d;
      dup3d.id = "hero";
      rejects([&] { validateAndExpandSpawnEntityTyped(game3d, live3d, dup3d); });
      schema::NativeGameEntity missingParent3d;
      missingParent3d.id = "orphan";
      missingParent3d.parentId = "ghost";
      rejects([&] { validateAndExpandSpawnEntityTyped(game3d, live3d, missingParent3d); });
      schema::NativeGameEntity selfParent3d;
      selfParent3d.id = "self";
      selfParent3d.parentId = "self";
      rejects([&] { validateAndExpandSpawnEntityTyped(game3d, live3d, selfParent3d); });
      schema::NativeGameEntity badQuat;
      badQuat.id = "badq";
      badQuat.transform.rotation = {0.0, 0.0, 0.0, 2.0};
      rejects([&] { validateAndExpandSpawnEntityTyped(game3d, live3d, badQuat); });
      auto badOv = crateInst;
      badOv.prefabOverrides[0].entityId = "nonexistent";
      rejects([&] { validateAndExpandSpawnEntityTyped(game3d, live3d, badOv); });
      auto ovNoPrefab = crateInst;
      ovNoPrefab.prefabId.reset();
      rejects([&] { validateAndExpandSpawnEntityTyped(game3d, live3d, ovNoPrefab); });

      // 2D spawn tests
      schema::NativeGame2dDocument doc2d;
      doc2d.schemaVersion = 5;
      doc2d.engine = "native-cpp-1";
      doc2d.dimension = "2d";
      doc2d.id = "spawn2d";
      doc2d.title = "Spawn 2D";
      doc2d.initialSceneId = "s0";
      doc2d.scenes.push_back(schema::NativeGame2dScene{.id = "s0"});
      schema::NativeGame2dAsset imgAsset;
      imgAsset.id = "tex0";
      imgAsset.kind = schema::NativeGameAssetKind::Image;
      imgAsset.digest = std::string(64, 'd');
      imgAsset.path = "sprites/coin.png";
      imgAsset.size = 64;
      doc2d.assets.push_back(imgAsset);
      schema::NativeGame2dEntity coinPart;
      coinPart.id = "sparkle";
      coinPart.sprite =
          schema::NativeGame2dEntitySprite{.assetId = "tex0", .width = 1.0, .height = 1.0};
      doc2d.prefabs.push_back(schema::NativeGame2dPrefab{.id = "coin", .entities = {coinPart}});
      const schema::NativeGameDocument game2d{doc2d};

      std::vector<RuntimeEntity> live2d;
      RuntimeEntity2D livePlayer2d;
      livePlayer2d.authored.id = "player";
      live2d.push_back(livePlayer2d);

      // Dimension mismatch rejected
      rejects([&] { validateAndExpandSpawnEntityTyped(game2d, live2d, sword); });
      schema::NativeGame2dEntity e2dCheck;
      e2dCheck.id = "x2d";
      rejects([&] { validateAndExpandSpawnEntityTyped(game3d, live3d, e2dCheck); });

      // Valid 2D prefab spawn parented to live entity
      schema::NativeGame2dEntity coinInst;
      coinInst.id = "coin1";
      coinInst.parentId = "player";
      coinInst.prefabId = "coin";
      const auto spawned2d = validateAndExpandSpawnEntityTyped(game2d, live2d, coinInst);
      require(spawned2d.size() == 2, "2D prefab spawn count mismatch");
      require(std::get<RuntimeEntity2D>(spawned2d[0]).authored.id == "coin1" &&
                  std::get<RuntimeEntity2D>(spawned2d[0]).authored.parentId ==
                      std::optional<std::string>("player"),
              "2D spawn root mismatch");
      require(std::get<RuntimeEntity2D>(spawned2d[1]).authored.id == "coin1:sparkle" &&
                  std::get<RuntimeEntity2D>(spawned2d[1]).authored.parentId ==
                      std::optional<std::string>("coin1"),
              "2D spawn child mismatch");

      // Reject duplicate 2D ID, missing parent, rotated 2D physics, missing image asset
      schema::NativeGame2dEntity dup2d;
      dup2d.id = "player";
      rejects([&] { validateAndExpandSpawnEntityTyped(game2d, live2d, dup2d); });
      schema::NativeGame2dEntity orphan2d;
      orphan2d.id = "orphan";
      orphan2d.parentId = "missing";
      rejects([&] { validateAndExpandSpawnEntityTyped(game2d, live2d, orphan2d); });
      schema::NativeGame2dEntity rotatedPhys;
      rotatedPhys.id = "rot";
      rotatedPhys.transform.rotation = 0.5;
      rotatedPhys.body2d =
          schema::NativeGame2dEntityBody2d{.type = schema::NativeGame2dEntityBody2dType::Static};
      rejects([&] { validateAndExpandSpawnEntityTyped(game2d, live2d, rotatedPhys); });
      schema::NativeGame2dEntity badSprite;
      badSprite.id = "bs";
      badSprite.sprite =
          schema::NativeGame2dEntitySprite{.assetId = "missingTex", .width = 1.0, .height = 1.0};
      rejects([&] { validateAndExpandSpawnEntityTyped(game2d, live2d, badSprite); });
    }
    {
      // 5. Document(NativeGameDocument), typed(), transactTyped, undoTyped, redoTyped (3D & 2D)
      schema::NativeGame3dDocument initial3d;
      initial3d.schemaVersion = 4;
      initial3d.engine = "native-cpp-1";
      initial3d.dimension = "3d";
      initial3d.id = "typed-doc";
      initial3d.title = "Typed Initial";
      initial3d.initialSceneId = "main";
      initial3d.scenes.push_back(schema::NativeGameScene{.id = "main"});

      Document typedDoc(schema::NativeGameDocument{initial3d});
      require(std::holds_alternative<schema::NativeGame3dDocument>(typedDoc.typed()),
              "Document::typed() 3D variant mismatch");
      require(std::get<schema::NativeGame3dDocument>(typedDoc.typed()).revision == 0,
              "Document::typed() initial revision mismatch");
      require(std::get<schema::NativeGame3dDocument>(typedDoc.typed()).title == "Typed Initial",
              "Document::typed() initial title mismatch");

      schema::NativeGameTransaction tx1;
      tx1.requestId = "req-1";
      tx1.expectedRevision = 0;
      schema::NativeGameOperationSetTitle titleOp;
      titleOp.title = "Typed Updated"; // omit kind intentionally to verify normalization
      schema::NativeGameOperationAddEntity addOp;
      addOp.sceneId = "main";
      addOp.entity.id = "hero";
      tx1.operations.push_back(titleOp);
      tx1.operations.push_back(addOp);

      const auto res1 = typedDoc.transactTyped(tx1);
      require(res1.revision == 1, "transactTyped revision did not advance");
      require(std::get<schema::NativeGame3dDocument>(typedDoc.typed()).revision == 1,
              "typed() revision out of sync after transactTyped");
      require(std::get<schema::NativeGame3dDocument>(typedDoc.typed()).title == "Typed Updated",
              "typed() title out of sync");
      require(std::get<schema::NativeGame3dDocument>(typedDoc.typed()).scenes[0].entities.size() ==
                  1,
              "typed() entity missing after transactTyped");
      require(typedDoc.inspect().at("revision") == 1 &&
                  typedDoc.inspect().at("title") == "Typed Updated",
              "inspect() out of sync after transactTyped");
      require(std::get<std::vector<schema::NativeGameOperation>>(res1.operations).size() == 2,
              "transactTyped operations count mismatch");
      require(std::get<std::vector<schema::NativeGameOperation>>(res1.inverseOperations).size() ==
                  1,
              "transactTyped inverseOperations count mismatch");

      // Stale expectedRevision rejected and leaves typed() unchanged
      rejects([&] { typedDoc.transactTyped(tx1); }, "conflict");
      require(std::get<schema::NativeGame3dDocument>(typedDoc.typed()).revision == 1,
              "Conflict mutated typed()");

      // Wrong dimension transaction rejected
      schema::NativeGame2dTransaction wrongDimTx;
      wrongDimTx.requestId = "wrong-dim";
      wrongDimTx.expectedRevision = 1;
      wrongDimTx.operations.push_back(schema::NativeGameOperationSetTitle{.title = "Nope"});
      rejects([&] { typedDoc.transactTyped(wrongDimTx); });

      // Interop: JSON transact also updates typed()
      typedDoc.transact(transaction(1, {{{"kind", "cloneEntity"},
                                         {"sceneId", "main"},
                                         {"entityId", "hero"},
                                         {"newId", "hero2"}}}));
      require(
          std::get<schema::NativeGame3dDocument>(typedDoc.typed()).revision == 2 &&
              std::get<schema::NativeGame3dDocument>(typedDoc.typed()).scenes[0].entities.size() ==
                  2,
          "JSON transact did not sync typed()");

      // undoTyped & redoTyped
      const auto undone = typedDoc.undoTyped(2);
      require(
          undone.revision == 3 &&
              std::get<schema::NativeGame3dDocument>(typedDoc.typed()).revision == 3 &&
              std::get<schema::NativeGame3dDocument>(typedDoc.typed()).scenes[0].entities.size() ==
                  1 &&
              typedDoc.inspect().at("scenes")[0].at("entities").size() == 1,
          "undoTyped failed");
      const auto redone = typedDoc.redoTyped(3);
      require(
          redone.revision == 4 &&
              std::get<schema::NativeGame3dDocument>(typedDoc.typed()).revision == 4 &&
              std::get<schema::NativeGame3dDocument>(typedDoc.typed()).scenes[0].entities.size() ==
                  2 &&
              typedDoc.inspect().at("scenes")[0].at("entities").size() == 2,
          "redoTyped failed");
      rejects([&] { typedDoc.redoTyped(4); });

      // 2D Document typed transaction + undo + redo
      schema::NativeGame2dDocument initial2d;
      initial2d.schemaVersion = 5;
      initial2d.engine = "native-cpp-1";
      initial2d.dimension = "2d";
      initial2d.id = "typed-doc-2d";
      initial2d.title = "Typed 2D";
      initial2d.initialSceneId = "stage";
      initial2d.scenes.push_back(schema::NativeGame2dScene{.id = "stage"});
      Document typedDoc2d(schema::NativeGameDocument{initial2d});
      require(std::holds_alternative<schema::NativeGame2dDocument>(typedDoc2d.typed()),
              "2D Document::typed() variant mismatch");

      schema::NativeGame2dTransaction tx2d;
      tx2d.requestId = "req2d-1";
      tx2d.expectedRevision = 0;
      schema::NativeGame2dOperationAddEntity add2d;
      add2d.sceneId = "stage";
      add2d.entity.id = "sprite0";
      tx2d.operations.push_back(add2d);
      const auto res2d = typedDoc2d.transactTyped(tx2d);
      require(res2d.revision == 1 && std::get<schema::NativeGame2dDocument>(typedDoc2d.typed())
                                             .scenes[0]
                                             .entities.size() == 1,
              "2D transactTyped failed");
      typedDoc2d.undoTyped(1);
      require(
          std::get<schema::NativeGame2dDocument>(typedDoc2d.typed()).revision == 2 &&
              std::get<schema::NativeGame2dDocument>(typedDoc2d.typed()).scenes[0].entities.empty(),
          "2D undoTyped failed");
      typedDoc2d.redoTyped(2);
      require(std::get<schema::NativeGame2dDocument>(typedDoc2d.typed()).revision == 3 &&
                  std::get<schema::NativeGame2dDocument>(typedDoc2d.typed())
                          .scenes[0]
                          .entities.size() == 1,
              "2D redoTyped failed");
    }
    {
      // 6. Unified canAttachComponent validator on expanded scenes (3D & 2D)
      using schema::components::AuthoredComponentId;

      auto doc3d = std::get<schema::NativeGame3dDocument>(validateDocumentTyped(minimal()));

      // Prefab with plain leaf and prefab with physical leaf
      schema::NativeGameEntity plainLeaf;
      plainLeaf.id = "leaf";
      doc3d.prefabs.push_back(
          schema::NativeGamePrefab{.id = "plainPrefab", .entities = {plainLeaf}});

      schema::NativeGameEntity physLeaf;
      physLeaf.id = "core";
      schema::NativeGameColliderOption0 boxCollider;
      boxCollider.shape = schema::NativeGameColliderOption0Shape::Box;
      physLeaf.collider = boxCollider;
      doc3d.prefabs.push_back(schema::NativeGamePrefab{.id = "physPrefab", .entities = {physLeaf}});

      schema::NativeGameEntity basic;
      basic.id = "basic";

      schema::NativeGameEntity hasBody;
      hasBody.id = "hasBody";
      hasBody.body = schema::NativeGameBody{.type = schema::NativeGameBodyType::Dynamic};

      schema::NativeGameEntity hasChar;
      hasChar.id = "hasChar";
      hasChar.character = schema::NativeGameCharacter{};

      schema::NativeGameEntity hasMeshCol;
      hasMeshCol.id = "hasMeshCol";
      schema::NativeGameColliderOption1 meshCol;
      meshCol.shape = "mesh";
      meshCol.vertices = {{0, 0, 0}, {1, 0, 0}, {0, 1, 0}};
      meshCol.indices = {0, 1, 2};
      hasMeshCol.collider = meshCol;

      schema::NativeGameEntity primVisual;
      primVisual.id = "primVisual";
      schema::NativeGameVisualPrimitive prim;
      prim.kind = "primitive";
      prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
      primVisual.visual = prim;

      schema::NativeGameEntity modelVisual;
      modelVisual.id = "modelVisual";
      schema::NativeGameVisualModel model;
      model.kind = "model";
      model.assetId = "heroModel";
      modelVisual.visual = model;

      schema::NativeGameEntity scaledEnt;
      scaledEnt.id = "scaledEnt";
      scaledEnt.transform.scale = {2.0, 1.0, 1.0};

      schema::NativeGameEntity camRelRoot;
      camRelRoot.id = "camRelRoot";
      schema::NativeGameVisualModel camModel;
      camModel.kind = "model";
      camModel.assetId = "heroModel";
      camModel.cameraRelative = true;
      camRelRoot.visual = camModel;
      camRelRoot.prefabId = "plainPrefab";

      schema::NativeGameEntity movedAnchor;
      movedAnchor.id = "movedAnchor";
      movedAnchor.transform.position = {1.0, 0.0, 0.0};
      movedAnchor.prefabId = "plainPrefab";

      schema::NativeGameEntity physAnchor;
      physAnchor.id = "physAnchor";
      physAnchor.body = schema::NativeGameBody{.type = schema::NativeGameBodyType::Static};
      physAnchor.prefabId = "plainPrefab";

      schema::NativeGameEntity shellRoot;
      shellRoot.id = "shellRoot";
      shellRoot.prefabId = "physPrefab";

      schema::NativeGameEntity cleanRoot;
      cleanRoot.id = "cleanRoot";
      cleanRoot.prefabId = "plainPrefab";

      doc3d.scenes[0].entities = {basic,       hasBody,     hasChar,   hasMeshCol,
                                  primVisual,  modelVisual, scaledEnt, camRelRoot,
                                  movedAnchor, physAnchor,  shellRoot, cleanRoot};

      const schema::NativeGameDocument game3dNoEnv{doc3d};

      // Dimension mismatch (3D rejects 2D components)
      require(
          !canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Body2D).allowed,
          "3D must reject Body2D");
      require(!canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Collider2D)
                   .allowed,
              "3D must reject Collider2D");
      require(
          !canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Sprite2D).allowed,
          "3D must reject Sprite2D");
      require(
          !canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Tilemap2D).allowed,
          "3D must reject Tilemap2D");
      require(
          !canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Camera2D).allowed,
          "3D must reject Camera2D");

      // Required / non-addable / unknown / missing scene or entity
      require(!canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Transform3D)
                   .allowed,
              "Transform3D must not be addable");
      require(!canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::PrefabInstance)
                   .allowed,
              "PrefabInstance must not be addable");
      require(!canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Count).allowed,
              "Unknown component must be rejected");
      require(!canAttachComponent(game3dNoEnv, "missing", "basic", AuthoredComponentId::Gameplay)
                   .allowed,
              "Missing scene must be rejected");
      require(!canAttachComponent(game3dNoEnv, "main", "missing", AuthoredComponentId::Gameplay)
                   .allowed,
              "Missing entity must be rejected");

      // Already attached & basic allowed
      require(canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Body3D).allowed,
              "Basic 3D entity should allow Body3D");
      require(
          canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Gameplay).allowed,
          "Basic 3D entity should allow Gameplay");
      const auto dupBody =
          canAttachComponent(game3dNoEnv, "main", "hasBody", AuthoredComponentId::Body3D);
      require(!dupBody.allowed && !dupBody.reason.empty(),
              "Already attached Body3D must be rejected with reason");

      // Mutual exclusion: Body3D vs Character3D & mesh collider vs Character3D
      require(!canAttachComponent(game3dNoEnv, "main", "hasBody", AuthoredComponentId::Character3D)
                   .allowed,
              "Body3D entity must reject Character3D");
      require(canAttachComponent(game3dNoEnv, "main", "hasBody", AuthoredComponentId::Collider3D)
                  .allowed,
              "Body3D entity should allow Collider3D");
      require(
          !canAttachComponent(game3dNoEnv, "main", "hasChar", AuthoredComponentId::Body3D).allowed,
          "Character3D entity must reject Body3D");
      require(canAttachComponent(game3dNoEnv, "main", "hasChar", AuthoredComponentId::Collider3D)
                  .allowed,
              "Character3D entity should allow Collider3D");
      require(
          !canAttachComponent(game3dNoEnv, "main", "hasMeshCol", AuthoredComponentId::Character3D)
               .allowed,
          "Mesh collider entity must reject Character3D");
      require(canAttachComponent(game3dNoEnv, "main", "hasMeshCol", AuthoredComponentId::Body3D)
                  .allowed,
              "Mesh collider entity should allow Body3D");

      // RequiresEnvironment gate without scene.environment
      require(
          !canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Light3D).allowed,
          "Light3D requires scene.environment");
      require(!canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Particles3D)
                   .allowed,
              "Particles3D requires scene.environment");
      require(
          !canAttachComponent(game3dNoEnv, "main", "basic", AuthoredComponentId::Decal3D).allowed,
          "Decal3D requires scene.environment");
      require(
          !canAttachComponent(game3dNoEnv, "main", "modelVisual", AuthoredComponentId::Animator3D)
               .allowed,
          "Animator3D requires scene.environment");

      // With scene.environment present
      auto doc3dWithEnv = doc3d;
      doc3dWithEnv.scenes[0].environment = schema::NativeGameEnvironment3D{};
      const schema::NativeGameDocument game3dWithEnv{doc3dWithEnv};
      require(
          canAttachComponent(game3dWithEnv, "main", "basic", AuthoredComponentId::Light3D).allowed,
          "Light3D should be allowed with environment");
      require(canAttachComponent(game3dWithEnv, "main", "basic", AuthoredComponentId::Particles3D)
                  .allowed,
              "Particles3D should be allowed with environment");
      require(
          canAttachComponent(game3dWithEnv, "main", "basic", AuthoredComponentId::Decal3D).allowed,
          "Decal3D should be allowed with environment");
      // Animator3D model Visual3D requirement
      require(!canAttachComponent(game3dWithEnv, "main", "basic", AuthoredComponentId::Animator3D)
                   .allowed,
              "Animator3D requires visual");
      require(
          !canAttachComponent(game3dWithEnv, "main", "primVisual", AuthoredComponentId::Animator3D)
               .allowed,
          "Animator3D requires model visual, not primitive");
      require(
          canAttachComponent(game3dWithEnv, "main", "modelVisual", AuthoredComponentId::Animator3D)
              .allowed,
          "Animator3D should be allowed on model visual with environment");

      // 3D geometry & bidirectional hierarchy physics checks across expanded prefabs
      require(!canAttachComponent(game3dWithEnv, "main", "scaledEnt", AuthoredComponentId::Body3D)
                   .allowed,
              "Non-identity scale must reject Body3D");
      require(
          !canAttachComponent(game3dWithEnv, "main", "scaledEnt", AuthoredComponentId::Collider3D)
               .allowed,
          "Non-identity scale must reject Collider3D");
      require(canAttachComponent(game3dWithEnv, "main", "scaledEnt", AuthoredComponentId::Visual3D)
                  .allowed,
              "Non-identity scale should allow Visual3D");

      require(!canAttachComponent(game3dWithEnv, "main", "camRelRoot", AuthoredComponentId::Body3D)
                   .allowed,
              "cameraRelative entity must reject Body3D");
      require(!canAttachComponent(game3dWithEnv, "main", "camRelRoot:leaf",
                                  AuthoredComponentId::Collider3D)
                   .allowed,
              "Expanded child of cameraRelative root must reject Collider3D");

      require(!canAttachComponent(game3dWithEnv, "main", "movedAnchor:leaf",
                                  AuthoredComponentId::Body3D)
                   .allowed,
              "Expanded child of non-identity ancestor must reject Body3D");
      require(!canAttachComponent(game3dWithEnv, "main", "movedAnchor:leaf",
                                  AuthoredComponentId::Character3D)
                   .allowed,
              "Expanded child of non-identity ancestor must reject Character3D");
      require(canAttachComponent(game3dWithEnv, "main", "movedAnchor:leaf",
                                 AuthoredComponentId::Visual3D)
                  .allowed,
              "Expanded child of non-identity ancestor should allow Visual3D");

      require(!canAttachComponent(game3dWithEnv, "main", "physAnchor:leaf",
                                  AuthoredComponentId::Collider3D)
                   .allowed,
              "Expanded child of physical ancestor must reject Collider3D");
      require(
          !canAttachComponent(game3dWithEnv, "main", "physAnchor:leaf", AuthoredComponentId::Body3D)
               .allowed,
          "Expanded child of physical ancestor must reject Body3D");

      // Bidirectional descendant check: ancestor of physical prefab child cannot become physical
      require(!canAttachComponent(game3dWithEnv, "main", "shellRoot", AuthoredComponentId::Body3D)
                   .allowed,
              "Ancestor of physical prefab child must reject Body3D");
      require(
          !canAttachComponent(game3dWithEnv, "main", "shellRoot", AuthoredComponentId::Collider3D)
               .allowed,
          "Ancestor of physical prefab child must reject Collider3D");
      require(
          !canAttachComponent(game3dWithEnv, "main", "shellRoot", AuthoredComponentId::Character3D)
               .allowed,
          "Ancestor of physical prefab child must reject Character3D");
      require(canAttachComponent(game3dWithEnv, "main", "shellRoot", AuthoredComponentId::Visual3D)
                  .allowed,
              "Ancestor of physical prefab child should allow Visual3D");

      // Clean identity prefab root and leaf both allow physics
      require(canAttachComponent(game3dWithEnv, "main", "cleanRoot", AuthoredComponentId::Body3D)
                  .allowed,
              "Clean prefab root should allow Body3D");
      require(canAttachComponent(game3dWithEnv, "main", "cleanRoot:leaf",
                                 AuthoredComponentId::Collider3D)
                  .allowed,
              "Clean prefab leaf should allow Collider3D");

      // 2D canAttachComponent tests across expanded prefabs
      schema::NativeGame2dDocument doc2d;
      doc2d.schemaVersion = 5;
      doc2d.engine = "native-cpp-1";
      doc2d.dimension = "2d";
      doc2d.id = "attach-2d";
      doc2d.title = "Attach 2D";
      doc2d.initialSceneId = "stage";
      doc2d.scenes.push_back(schema::NativeGame2dScene{.id = "stage"});

      schema::NativeGame2dEntity child2d;
      child2d.id = "child";
      doc2d.prefabs.push_back(schema::NativeGame2dPrefab{.id = "p2d", .entities = {child2d}});

      schema::NativeGame2dEntity plain2d;
      plain2d.id = "plain";

      schema::NativeGame2dEntity rotatedSelf;
      rotatedSelf.id = "rotatedSelf";
      rotatedSelf.transform.rotation = 0.5;

      schema::NativeGame2dEntity scaledRoot;
      scaledRoot.id = "scaledRoot";
      scaledRoot.transform.scaleX = 2.0;
      scaledRoot.prefabId = "p2d";

      schema::NativeGame2dEntity kinematicRoot;
      kinematicRoot.id = "kinematicRoot";
      kinematicRoot.body2d =
          schema::NativeGame2dEntityBody2d{.type = schema::NativeGame2dEntityBody2dType::Kinematic};
      kinematicRoot.prefabId = "p2d";

      schema::NativeGame2dEntity velocityRoot;
      velocityRoot.id = "velocityRoot";
      velocityRoot.body2d = schema::NativeGame2dEntityBody2d{
          .type = schema::NativeGame2dEntityBody2dType::Static, .velocity = {.x = 3.0, .y = 0.0}};
      velocityRoot.prefabId = "p2d";

      schema::NativeGame2dEntity staticRoot;
      staticRoot.id = "staticRoot";
      staticRoot.body2d =
          schema::NativeGame2dEntityBody2d{.type = schema::NativeGame2dEntityBody2dType::Static};
      staticRoot.prefabId = "p2d";

      doc2d.scenes[0].entities = {plain2d,       rotatedSelf,  scaledRoot,
                                  kinematicRoot, velocityRoot, staticRoot};
      const schema::NativeGameDocument game2d{doc2d};

      // Dimension mismatch (2D rejects 3D components) & non-addable
      require(!canAttachComponent(game2d, "stage", "plain", AuthoredComponentId::Body3D).allowed,
              "2D must reject Body3D");
      require(!canAttachComponent(game2d, "stage", "plain", AuthoredComponentId::Light3D).allowed,
              "2D must reject Light3D");
      require(
          !canAttachComponent(game2d, "stage", "plain", AuthoredComponentId::Transform2D).allowed,
          "Transform2D must not be addable");
      require(!canAttachComponent(game2d, "stage", "plain", AuthoredComponentId::PrefabInstance)
                   .allowed,
              "PrefabInstance must not be addable in 2D");
      require(
          !canAttachComponent(game2d, "stage", "staticRoot", AuthoredComponentId::Body2D).allowed,
          "Already attached Body2D must be rejected");

      // Self rotation rejects Body2D/Collider2D/Tilemap2D/Camera2D, allows Sprite2D/Light2D
      require(
          !canAttachComponent(game2d, "stage", "rotatedSelf", AuthoredComponentId::Body2D).allowed,
          "Rotated 2D entity must reject Body2D");
      require(!canAttachComponent(game2d, "stage", "rotatedSelf", AuthoredComponentId::Collider2D)
                   .allowed,
              "Rotated 2D entity must reject Collider2D");
      require(!canAttachComponent(game2d, "stage", "rotatedSelf", AuthoredComponentId::Tilemap2D)
                   .allowed,
              "Rotated 2D entity must reject Tilemap2D");
      require(!canAttachComponent(game2d, "stage", "rotatedSelf", AuthoredComponentId::Camera2D)
                   .allowed,
              "Rotated 2D entity must reject Camera2D");
      require(
          canAttachComponent(game2d, "stage", "rotatedSelf", AuthoredComponentId::Sprite2D).allowed,
          "Rotated 2D entity should allow Sprite2D");
      require(
          canAttachComponent(game2d, "stage", "rotatedSelf", AuthoredComponentId::Light2D).allowed,
          "Rotated 2D entity should allow Light2D");

      // Scaled ancestor across expanded prefab rejects Body2D/Collider2D/Tilemap2D/Camera2D
      require(!canAttachComponent(game2d, "stage", "scaledRoot:child", AuthoredComponentId::Body2D)
                   .allowed,
              "Expanded child of scaled 2D ancestor must reject Body2D");
      require(
          !canAttachComponent(game2d, "stage", "scaledRoot:child", AuthoredComponentId::Collider2D)
               .allowed,
          "Expanded child of scaled 2D ancestor must reject Collider2D");
      require(
          !canAttachComponent(game2d, "stage", "scaledRoot:child", AuthoredComponentId::Tilemap2D)
               .allowed,
          "Expanded child of scaled 2D ancestor must reject Tilemap2D");
      require(
          !canAttachComponent(game2d, "stage", "scaledRoot:child", AuthoredComponentId::Camera2D)
               .allowed,
          "Expanded child of scaled 2D ancestor must reject Camera2D");
      require(canAttachComponent(game2d, "stage", "scaledRoot:child", AuthoredComponentId::Sprite2D)
                  .allowed,
              "Expanded child of scaled 2D ancestor should allow Sprite2D");

      // Kinematic / moving ancestor across expanded prefab rejects Body2D/Collider2D/Tilemap2D,
      // allows Camera2D/Sprite2D
      require(
          !canAttachComponent(game2d, "stage", "kinematicRoot:child", AuthoredComponentId::Body2D)
               .allowed,
          "Expanded child of kinematic ancestor must reject Body2D");
      require(!canAttachComponent(game2d, "stage", "kinematicRoot:child",
                                  AuthoredComponentId::Collider2D)
                   .allowed,
              "Expanded child of kinematic ancestor must reject Collider2D");
      require(!canAttachComponent(game2d, "stage", "kinematicRoot:child",
                                  AuthoredComponentId::Tilemap2D)
                   .allowed,
              "Expanded child of kinematic ancestor must reject Tilemap2D");
      require(
          canAttachComponent(game2d, "stage", "kinematicRoot:child", AuthoredComponentId::Camera2D)
              .allowed,
          "Expanded child of kinematic ancestor should allow Camera2D");
      require(!canAttachComponent(game2d, "stage", "velocityRoot:child",
                                  AuthoredComponentId::Collider2D)
                   .allowed,
              "Expanded child of moving-velocity ancestor must reject Collider2D");

      // Clean static ancestor allows Body2D/Collider2D/Tilemap2D/Camera2D on expanded child
      require(canAttachComponent(game2d, "stage", "staticRoot:child", AuthoredComponentId::Body2D)
                  .allowed,
              "Expanded child of static 2D ancestor should allow Body2D");
      require(
          canAttachComponent(game2d, "stage", "staticRoot:child", AuthoredComponentId::Collider2D)
              .allowed,
          "Expanded child of static 2D ancestor should allow Collider2D");
      require(
          canAttachComponent(game2d, "stage", "staticRoot:child", AuthoredComponentId::Tilemap2D)
              .allowed,
          "Expanded child of static 2D ancestor should allow Tilemap2D");
      require(canAttachComponent(game2d, "stage", "staticRoot:child", AuthoredComponentId::Camera2D)
                  .allowed,
              "Expanded child of static 2D ancestor should allow Camera2D");
    }
    {
      // 7. Undo/redo history budget enforcement (64-entry cap & 8 MiB byte cap) and O(1) cached
      // performance
      Document capDoc(minimal());
      std::uint64_t rev = 0;
      for (int i = 1; i <= 70; ++i) {
        schema::NativeGameTransaction tx;
        tx.requestId = "cap-" + std::to_string(i);
        tx.expectedRevision = static_cast<int64_t>(rev);
        tx.operations.push_back(
            schema::NativeGameOperationSetTitle{.title = "Rev " + std::to_string(i)});
        const auto res = capDoc.transactTyped(tx);
        rev = res.revision;
      }
      require(rev == 70, "Expected 70 committed revisions");

      // Exactly 64 undos should succeed (revisions 0..5 evicted)
      int undoCount = 0;
      while (true) {
        try {
          const auto res = capDoc.undoTyped(rev);
          rev = res.revision;
          ++undoCount;
        } catch (const Error &err) {
          require(err.code == "validation_error",
                  "Expected validation_error when history exhausted");
          break;
        }
      }
      require(undoCount == 64,
              "Expected exactly 64 undo entries retained, got " + std::to_string(undoCount));
      require(std::get<schema::NativeGame3dDocument>(capDoc.typed()).title == "Rev 6",
              "Oldest retained title mismatch after 64 undos");
      // Verify lazy inspect() re-encodes from typed_ accurately
      require(capDoc.inspect().at("title") == "Rev 6" && capDoc.inspect().at("revision") == rev,
              "Lazy inspect() mismatch after undoTyped");

      // Redo all 64 back to Rev 70
      int redoCount = 0;
      while (true) {
        try {
          const auto res = capDoc.redoTyped(rev);
          rev = res.revision;
          ++redoCount;
        } catch (const Error &err) {
          require(err.code == "validation_error", "Expected validation_error when redo exhausted");
          break;
        }
      }
      require(redoCount == 64, "Expected exactly 64 redo steps");
      require(std::get<schema::NativeGame3dDocument>(capDoc.typed()).title == "Rev 70",
              "Title mismatch after 64 redos");
      require(capDoc.inspect().at("title") == "Rev 70" && capDoc.inspect().at("revision") == rev,
              "Lazy inspect() mismatch after redoTyped");

      // 8 MiB byte cap test (~3 MiB document -> max 2 entries in 8 MiB budget)
      auto bigJson = minimal();
      const std::string oneMeg(1000000, 'x');
      bigJson["scripts"] = Json::array({
          {{"id", "s1"}, {"language", "luau"}, {"source", oneMeg}},
          {{"id", "s2"}, {"language", "luau"}, {"source", oneMeg}},
          {{"id", "s3"}, {"language", "luau"}, {"source", oneMeg}},
      });
      Document bigDoc(std::move(bigJson));
      std::uint64_t bigRev = 0;
      for (int i = 1; i <= 4; ++i) {
        schema::NativeGameTransaction tx;
        tx.requestId = "big-" + std::to_string(i);
        tx.expectedRevision = static_cast<int64_t>(bigRev);
        tx.operations.push_back(
            schema::NativeGameOperationSetTitle{.title = "Big " + std::to_string(i)});
        bigRev = bigDoc.transactTyped(tx).revision;
      }
      int bigUndos = 0;
      while (true) {
        try {
          bigRev = bigDoc.undoTyped(bigRev).revision;
          ++bigUndos;
        } catch (const Error &err) {
          require(err.code == "validation_error",
                  "Expected validation_error when byte-capped history exhausted");
          break;
        }
      }
      require(bigUndos == 2,
              "Expected 8 MiB history budget to retain exactly 2 ~3 MiB entries, got " +
                  std::to_string(bigUndos));
      require(std::get<schema::NativeGame3dDocument>(bigDoc.typed()).title == "Big 2",
              "Byte-capped undo state mismatch");

      // 64-edit loop latency check on a ~500 KB document (no O(N^2) history re-serialization)
      auto mediumJson = minimal();
      mediumJson["scripts"] = Json::array(
          {{{"id", "payload"}, {"language", "luau"}, {"source", std::string(500000, 'a')}}});
      Document perfDoc(std::move(mediumJson));
      const auto startTime = std::chrono::steady_clock::now();
      std::uint64_t perfRev = 0;
      for (int i = 1; i <= 64; ++i) {
        schema::NativeGameTransaction tx;
        tx.requestId = "perf-" + std::to_string(i);
        tx.expectedRevision = static_cast<int64_t>(perfRev);
        tx.operations.push_back(
            schema::NativeGameOperationSetTitle{.title = "Perf " + std::to_string(i)});
        perfRev = perfDoc.transactTyped(tx).revision;
      }
      const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                                 std::chrono::steady_clock::now() - startTime)
                                 .count();
      require(perfRev == 64 && elapsedMs < 15000,
              "64 commits on 500 KB document took unexpectedly long: " + std::to_string(elapsedMs) +
                  " ms");
      std::cout << "64 commits on 500 KB document completed in " << elapsedMs << " ms\n";
    }
    {
      // 8. Pure C++ validateDocumentTyped(NativeGameDocument) & full 3D/2D transactTyped coverage
      auto makeTyped3d = [] {
        schema::NativeGame3dDocument d;
        d.schemaVersion = 4;
        d.engine = "native-cpp-1";
        d.dimension = "3d";
        d.id = "pure3d";
        d.title = "Pure 3D";
        d.initialSceneId = "main";
        d.scenes.push_back(schema::NativeGameScene{.id = "main"});
        return d;
      };
      auto makeTyped2d = [] {
        schema::NativeGame2dDocument d;
        d.schemaVersion = 5;
        d.engine = "native-cpp-1";
        d.dimension = "2d";
        d.id = "pure2d";
        d.title = "Pure 2D";
        d.initialSceneId = "stage";
        d.gravity = {.x = 0.0, .y = -9.81};
        d.scenes.push_back(schema::NativeGame2dScene{.id = "stage"});
        return d;
      };

      // Direct typed validation accepts valid 3D & 2D structs
      const auto validated3d = validateDocumentTyped(schema::NativeGameDocument{makeTyped3d()});
      require(std::holds_alternative<schema::NativeGame3dDocument>(validated3d),
              "Direct typed 3D validation failed");
      const auto validated2d = validateDocumentTyped(schema::NativeGameDocument{makeTyped2d()});
      require(std::holds_alternative<schema::NativeGame2dDocument>(validated2d),
              "Direct typed 2D validation failed");

      // Direct typed validation rejects invalid 3D structs
      {
        auto badVer = makeTyped3d();
        badVer.schemaVersion = 3;
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badVer}); });

        auto badEngine = makeTyped3d();
        badEngine.engine = "other";
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badEngine}); });

        auto badInitial = makeTyped3d();
        badInitial.initialSceneId = "missing";
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badInitial}); });

        auto badQuat = makeTyped3d();
        schema::NativeGameEntity e;
        e.id = "e1";
        e.transform.rotation = {0.0, 0.0, 0.0, 2.0};
        badQuat.scenes[0].entities.push_back(e);
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badQuat}); });

        auto badPath = makeTyped3d();
        schema::NativeGameAsset a;
        a.id = "m1";
        a.kind = schema::NativeGameAssetKind::Model;
        a.digest = std::string(64, 'a');
        a.path = "../escape.glb";
        a.size = 16;
        badPath.assets.push_back(a);
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badPath}); });

        auto oversized = makeTyped3d();
        schema::NativeGameEntity bigE;
        bigE.id = "big";
        bigE.props["blob"] =
            schema::OpaqueJson{"\"" + std::string(4 * 1024 * 1024 + 128, 'x') + "\""};
        oversized.scenes[0].entities.push_back(bigE);
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{oversized}); },
                "resource_limit");

        // Document(NativeGameDocument) rejects invalid typed struct directly
        rejects([&] { Document invalidDoc{schema::NativeGameDocument{badQuat}}; });
      }

      // Direct typed validation rejects invalid 2D structs
      {
        auto badSprite = makeTyped2d();
        schema::NativeGame2dEntity s;
        s.id = "s1";
        s.sprite =
            schema::NativeGame2dEntitySprite{.assetId = "missingImg", .width = 1.0, .height = 1.0};
        badSprite.scenes[0].entities.push_back(s);
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badSprite}); });

        auto badRotPhys = makeTyped2d();
        schema::NativeGame2dEntity p;
        p.id = "p1";
        p.transform.rotation = 0.25;
        p.body2d =
            schema::NativeGame2dEntityBody2d{.type = schema::NativeGame2dEntityBody2dType::Static};
        badRotPhys.scenes[0].entities.push_back(p);
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badRotPhys}); });
      }

      // 3D transactTyped across all operation variants + atomic rollback on invalid batch &
      // cancellation
      {
        Document doc3d(schema::NativeGameDocument{makeTyped3d()});
        schema::NativeGameAsset asset3d;
        asset3d.id = "crateMesh";
        asset3d.kind = schema::NativeGameAssetKind::Model;
        asset3d.digest = std::string(64, 'b');
        asset3d.path = "models/crate.glb";
        asset3d.size = 256;
        schema::NativeGameScript script3d;
        script3d.id = "ctrl";
        script3d.language = schema::NativeGameScriptLanguage::Luau;
        script3d.source = "return function() return {} end";
        schema::NativeGameEntity prefabLeaf;
        prefabLeaf.id = "leaf";
        schema::NativeGamePrefab prefab3d;
        prefab3d.id = "cratePrefab";
        prefab3d.entities.push_back(prefabLeaf);
        schema::NativeGameScene bonusScene;
        bonusScene.id = "bonus";
        schema::NativeGameEntity hero;
        hero.id = "hero";
        hero.name = "Hero";
        schema::NativeGameEntity updatedHero = hero;
        updatedHero.name = "SuperHero";
        schema::NativeGameInputAction jumpAct;
        jumpAct.id = "jump";
        jumpAct.bindings = {"Space"};

        schema::NativeGameTransaction txAdd;
        txAdd.requestId = "ops3d-1";
        txAdd.expectedRevision = 0;
        txAdd.operations = {
            schema::NativeGameOperationSetTitle{.title = "Pure 3D v2"},
            schema::NativeGameOperationSetAsset{.asset = asset3d},
            schema::NativeGameOperationSetScript{.script = script3d},
            schema::NativeGameOperationAddPrefab{.prefab = prefab3d},
            schema::NativeGameOperationAddScene{.scene = bonusScene},
            schema::NativeGameOperationAddEntity{.sceneId = "main", .entity = hero},
            schema::NativeGameOperationUpdateEntity{.sceneId = "main", .entity = updatedHero},
            schema::NativeGameOperationCloneEntity{
                .sceneId = "main", .entityId = "hero", .newId = "heroClone"},
            schema::NativeGameOperationSetInputActions{.inputActions = {jumpAct}},
        };
        const auto r1 = doc3d.transactTyped(txAdd);
        require(r1.revision == 1, "3D batch transactTyped revision mismatch");
        const auto &cur1 = std::get<schema::NativeGame3dDocument>(doc3d.typed());
        require(cur1.title == "Pure 3D v2" && cur1.scenes.size() == 2 && cur1.prefabs.size() == 1 &&
                    cur1.scripts.size() == 1 && cur1.assets.size() == 1 &&
                    cur1.inputActions.size() == 1 && cur1.scenes[0].entities.size() == 2 &&
                    cur1.scenes[0].entities[0].name == "SuperHero" &&
                    cur1.scenes[0].entities[1].id == "heroClone",
                "3D batch transactTyped state mismatch");
        require(doc3d.inspect().at("title") == "Pure 3D v2" && doc3d.inspect().at("revision") == 1,
                "3D inspect() after pure transactTyped mismatch");

        // Atomic rejection: valid setTitle paired with invalid entity or missing scene removal
        // leaves state intact
        const auto snapBeforeInvalid = doc3d.typed();
        const auto jsonBeforeInvalid = doc3d.inspect();
        schema::NativeGameTransaction badBatch;
        badBatch.requestId = "ops3d-bad";
        badBatch.expectedRevision = 1;
        schema::NativeGameEntity badEnt;
        badEnt.id = "bad";
        badEnt.transform.rotation = {0.0, 0.0, 0.0, 3.0};
        badBatch.operations = {
            schema::NativeGameOperationSetTitle{.title = "Should Not Commit"},
            schema::NativeGameOperationAddEntity{.sceneId = "main", .entity = badEnt},
        };
        rejects([&] { (void)doc3d.transactTyped(badBatch); });
        require(doc3d.typed() == snapBeforeInvalid && doc3d.inspect() == jsonBeforeInvalid,
                "Failed 3D transactTyped mutated document state");

        // Remove operations
        schema::NativeGameTransaction txRemove;
        txRemove.requestId = "ops3d-2";
        txRemove.expectedRevision = 1;
        txRemove.operations = {
            schema::NativeGameOperationRemoveEntity{.sceneId = "main", .entityId = "heroClone"},
            schema::NativeGameOperationRemoveScene{.sceneId = "bonus"},
            schema::NativeGameOperationRemovePrefab{.prefabId = "cratePrefab"},
            schema::NativeGameOperationRemoveScript{.scriptId = "ctrl"},
            schema::NativeGameOperationRemoveAsset{.assetId = "crateMesh"},
        };
        const auto r2 = doc3d.transactTyped(txRemove);
        require(r2.revision == 2, "3D remove batch revision mismatch");
        const auto &cur2 = std::get<schema::NativeGame3dDocument>(doc3d.typed());
        require(cur2.scenes.size() == 1 && cur2.scenes[0].entities.size() == 1 &&
                    cur2.prefabs.empty() && cur2.scripts.empty() && cur2.assets.empty(),
                "3D remove batch state mismatch");

        // replaceDocument: reject identity change, accept same-id replacement
        auto wrongIdDoc = makeTyped3d();
        wrongIdDoc.id = "different";
        schema::NativeGameTransaction txWrongReplace;
        txWrongReplace.requestId = "ops3d-wrong-replace";
        txWrongReplace.expectedRevision = 2;
        txWrongReplace.operations = {
            schema::NativeGameOperationReplaceDocument{.document = wrongIdDoc}};
        rejects([&] { (void)doc3d.transactTyped(txWrongReplace); });
        require(std::get<schema::NativeGame3dDocument>(doc3d.typed()).revision == 2,
                "Wrong replace mutated revision");

        auto okReplaceDoc = makeTyped3d();
        okReplaceDoc.title = "Replaced 3D";
        schema::NativeGameTransaction txOkReplace;
        txOkReplace.requestId = "ops3d-ok-replace";
        txOkReplace.expectedRevision = 2;
        txOkReplace.operations = {
            schema::NativeGameOperationReplaceDocument{.document = okReplaceDoc}};
        const auto r3 = doc3d.transactTyped(txOkReplace);
        require(
            r3.revision == 3 &&
                std::get<schema::NativeGame3dDocument>(doc3d.typed()).title == "Replaced 3D" &&
                std::get<schema::NativeGame3dDocument>(doc3d.typed()).scenes[0].entities.empty(),
            "3D replaceDocument failed");

        // Cancellation during pure transactTyped leaves state untouched
        const auto snapBeforeCancel = doc3d.typed();
        int cancelTicks = 0;
        setCancellationCheck([&] {
          if (++cancelTicks >= 3) {
            throw Error("cancelled", "Cancelled typed tx");
          }
        });
        schema::NativeGameTransaction txCancel;
        txCancel.requestId = "ops3d-cancel";
        txCancel.expectedRevision = 3;
        txCancel.operations = {schema::NativeGameOperationSetTitle{.title = "Cancelled"}};
        rejects([&] { (void)doc3d.transactTyped(txCancel); }, "cancelled");
        setCancellationCheck({});
        require(doc3d.typed() == snapBeforeCancel, "Cancelled typed transaction mutated state");
      }

      // 2D transactTyped across all operation variants + atomic rollback on invalid batch
      {
        Document doc2d(schema::NativeGameDocument{makeTyped2d()});
        schema::NativeGame2dAsset tex2d;
        tex2d.id = "heroTex";
        tex2d.kind = schema::NativeGameAssetKind::Image;
        tex2d.digest = std::string(64, 'c');
        tex2d.path = "sprites/hero.png";
        tex2d.size = 64;
        schema::NativeGameScript script2d;
        script2d.id = "move2d";
        script2d.language = schema::NativeGameScriptLanguage::Luau;
        script2d.source = "return function() return {} end";
        schema::NativeGame2dEntity coinPart;
        coinPart.id = "part";
        schema::NativeGame2dPrefab prefab2d;
        prefab2d.id = "coin";
        prefab2d.entities.push_back(coinPart);
        schema::NativeGame2dScene scene2;
        scene2.id = "stage2";
        schema::NativeGame2dEntity player;
        player.id = "player";
        player.sprite =
            schema::NativeGame2dEntitySprite{.assetId = "heroTex", .width = 1.0, .height = 1.0};
        schema::NativeGame2dEntity updatedPlayer = player;
        updatedPlayer.name = "Hero2D";
        schema::NativeGameInputAction dashAct;
        dashAct.id = "dash";
        dashAct.bindings = {"ShiftLeft"};

        schema::NativeGame2dTransaction tx2dAdd;
        tx2dAdd.requestId = "ops2d-1";
        tx2dAdd.expectedRevision = 0;
        tx2dAdd.operations = {
            schema::NativeGameOperationSetTitle{.title = "Pure 2D v2"},
            schema::NativeGame2dOperationSetAsset{.asset = tex2d},
            schema::NativeGameOperationSetScript{.script = script2d},
            schema::NativeGame2dOperationAddPrefab{.prefab = prefab2d},
            schema::NativeGame2dOperationAddScene{.scene = scene2},
            schema::NativeGame2dOperationAddEntity{.sceneId = "stage", .entity = player},
            schema::NativeGame2dOperationUpdateEntity{.sceneId = "stage", .entity = updatedPlayer},
            schema::NativeGameOperationCloneEntity{
                .sceneId = "stage", .entityId = "player", .newId = "player2"},
            schema::NativeGameOperationSetInputActions{.inputActions = {dashAct}},
        };
        const auto r2d1 = doc2d.transactTyped(tx2dAdd);
        require(r2d1.revision == 1, "2D batch transactTyped revision mismatch");
        const auto &cur2d1 = std::get<schema::NativeGame2dDocument>(doc2d.typed());
        require(cur2d1.title == "Pure 2D v2" && cur2d1.scenes.size() == 2 &&
                    cur2d1.prefabs.size() == 1 && cur2d1.scripts.size() == 1 &&
                    cur2d1.assets.size() == 1 && cur2d1.inputActions.size() == 1 &&
                    cur2d1.scenes[0].entities.size() == 2 &&
                    cur2d1.scenes[0].entities[0].name == "Hero2D" &&
                    cur2d1.scenes[0].entities[1].id == "player2",
                "2D batch transactTyped state mismatch");

        // Atomic rollback: removing an asset still referenced by sprites must reject the entire
        // batch
        const auto snap2dBefore = doc2d.typed();
        schema::NativeGame2dTransaction bad2dBatch;
        bad2dBatch.requestId = "ops2d-bad";
        bad2dBatch.expectedRevision = 1;
        bad2dBatch.operations = {
            schema::NativeGameOperationSetTitle{.title = "Should Roll Back"},
            schema::NativeGameOperationRemoveAsset{.assetId = "heroTex"},
        };
        rejects([&] { (void)doc2d.transactTyped(bad2dBatch); });
        require(doc2d.typed() == snap2dBefore, "Failed 2D transactTyped mutated document state");

        // Clean removals + replaceDocument
        schema::NativeGame2dTransaction tx2dRemove;
        tx2dRemove.requestId = "ops2d-2";
        tx2dRemove.expectedRevision = 1;
        tx2dRemove.operations = {
            schema::NativeGameOperationRemoveEntity{.sceneId = "stage", .entityId = "player"},
            schema::NativeGameOperationRemoveEntity{.sceneId = "stage", .entityId = "player2"},
            schema::NativeGameOperationRemoveScene{.sceneId = "stage2"},
            schema::NativeGameOperationRemovePrefab{.prefabId = "coin"},
            schema::NativeGameOperationRemoveScript{.scriptId = "move2d"},
            schema::NativeGameOperationRemoveAsset{.assetId = "heroTex"},
        };
        const auto r2d2 = doc2d.transactTyped(tx2dRemove);
        require(r2d2.revision == 2, "2D remove batch revision mismatch");

        auto replace2d = makeTyped2d();
        replace2d.title = "Replaced 2D";
        schema::NativeGame2dTransaction tx2dReplace;
        tx2dReplace.requestId = "ops2d-replace";
        tx2dReplace.expectedRevision = 2;
        tx2dReplace.operations = {
            schema::NativeGame2dOperationReplaceDocument{.document = replace2d}};
        const auto r2d3 = doc2d.transactTyped(tx2dReplace);
        require(r2d3.revision == 3 &&
                    std::get<schema::NativeGame2dDocument>(doc2d.typed()).title == "Replaced 2D",
                "2D replaceDocument failed");
      }
    }

    // M1: Script language schema defaults (F1), explicit luau round-trip, and mixed-language
    // transactions
    {
      // v4 3D: omitted language defaults to "js", explicit "luau" round-trips
      auto doc3dJson = minimal();
      doc3dJson["scripts"] = Json::array({
          {{"id", "legacy_js"}, {"source", "i => ({})"}},
          {{"id", "hero_luau"}, {"language", "luau"}, {"source", "return {}"}},
      });
      const auto norm3d = validateDocument(doc3dJson);
      require(norm3d.at("scripts")[0].at("language") == "js",
              "M1: Omitted v4 3D script language must normalize to js");
      require(norm3d.at("scripts")[0].at("source") == "i => ({})",
              "M6: Omitted v4 3D legacy JS script source must be preserved untouched");
      require(norm3d.at("scripts")[1].at("language") == "luau",
              "M1: Explicit v4 3D luau language must round-trip in JSON");
      const auto typed3d = validateDocumentTyped(doc3dJson);
      const auto &d3 = std::get<schema::NativeGame3dDocument>(typed3d);
      require(d3.scripts.size() == 2 &&
                  d3.scripts[0].language == schema::NativeGameScriptLanguage::Js &&
                  d3.scripts[0].source == "i => ({})" &&
                  d3.scripts[1].language == schema::NativeGameScriptLanguage::Luau,
              "M1: Typed v4 3D script languages and preserved legacy source mismatch");
      require(Document(typed3d).inspect() == norm3d,
              "M1: Typed v4 3D mixed-language document round-trip mismatch");

      // v5 2D: omitted language defaults to "js", explicit "luau" round-trips
      Json doc2dJson = {
          {"schemaVersion", 5},
          {"engine", "native-cpp-1"},
          {"dimension", "2d"},
          {"id", "lang-2d"},
          {"title", "Lang 2D"},
          {"initialSceneId", "main"},
          {"scenes", {{{"id", "main"}}}},
          {"scripts", Json::array({
                          {{"id", "legacy_2d"}, {"source", "i => ({})"}},
                          {{"id", "luau_2d"}, {"language", "luau"}, {"source", "return {}"}},
                      })},
      };
      const auto norm2d = validateDocument(doc2dJson);
      require(norm2d.at("scripts")[0].at("language") == "js",
              "M1: Omitted v5 2D script language must normalize to js");
      require(norm2d.at("scripts")[0].at("source") == "i => ({})",
              "M6: Omitted v5 2D legacy JS script source must be preserved untouched");
      require(norm2d.at("scripts")[1].at("language") == "luau",
              "M1: Explicit v5 2D luau language must round-trip in JSON");
      const auto typed2d = validateDocumentTyped(doc2dJson);
      const auto &d2 = std::get<schema::NativeGame2dDocument>(typed2d);
      require(d2.scripts.size() == 2 &&
                  d2.scripts[0].language == schema::NativeGameScriptLanguage::Js &&
                  d2.scripts[0].source == "i => ({})" &&
                  d2.scripts[1].language == schema::NativeGameScriptLanguage::Luau,
              "M1: Typed v5 2D script languages and preserved legacy source mismatch");

      // Invalid language rejected
      auto badLang = doc3dJson;
      badLang["scripts"][0]["language"] = "python";
      rejects([&] { (void)validateDocument(badLang); });

      // setScript + undo + redo preserve language across mixed-language edits
      Document langDoc(doc3dJson);
      langDoc.transact(Json{
          {"requestId", "tx-lang-1"},
          {"expectedRevision", 0},
          {"operations",
           Json::array({
               {{"kind", "setScript"},
                {"script", {{"id", "added_default"}, {"source", "i => ({})"}}}},
               {{"kind", "setScript"},
                {"script", {{"id", "added_luau"}, {"language", "luau"}, {"source", "return {}"}}}},
           })},
      });
      const auto afterSet = langDoc.inspect();
      require(afterSet.at("scripts").size() == 4 &&
                  afterSet.at("scripts")[2].at("language") == "js" &&
                  afterSet.at("scripts")[3].at("language") == "luau",
              "M1: setScript transaction must default omitted language to js and preserve luau");
      langDoc.undo(1);
      require(langDoc.inspect().at("scripts").size() == 2 &&
                  langDoc.inspect().at("scripts")[1].at("language") == "luau",
              "M1: undo must restore prior script language set");
      langDoc.redo(2);
      require(langDoc.inspect().at("scripts").size() == 4 &&
                  langDoc.inspect().at("scripts")[3].at("language") == "luau",
              "M1: redo must restore luau script language");
    }

    // Phase 0: Multiplayer, 3D physics extensions, compound colliders, joints, and touch controls
    {
      auto baseMp3d = [&]() {
        auto d = minimal();
        d["multiplayer"] = {
            {"enabled", true},
            {"maxPlayers", 4},
            {"tickRate", 60},
            {"snapshotRate", 20},
            {"reconnectGraceSeconds", 30.0},
            {"endpoint", "wss://match.example.com/room1"},
        };
        d["physicsMaterials"] = Json::array({
            {{"id", "ice"},
             {"friction", 0.05},
             {"restitution", 0.1},
             {"linearDamping", 0.02},
             {"angularDamping", 0.04}},
            {{"id", "rubber"}, {"friction", 1.2}, {"restitution", 0.85}},
        });
        d["touchControls"] = {
            {"enabled", true},
            {"layout", "twin_stick"},
            {"deadzone", 0.15},
            {"lookSensitivity", 1.2},
            {"buttons",
             Json::array({{{"action", "jump"},
                           {"label", "Jump"},
                           {"position", {{"x", 0.85}, {"y", 0.8}}}}})},
        };
        d["scenes"][0]["entities"] = Json::array({
            {{"id", "p0"},
             {"transform", {{"position", {0.0, 1.0, 0.0}}}},
             {"character",
              {{"speed", 5.0},
               {"motor",
                {{"acceleration", 20.0},
                 {"braking", 16.0},
                 {"airControl", 0.4},
                 {"maxSlopeDegrees", 50.0},
                 {"inheritPlatformVelocity", true}}}}},
             {"collider", {{"shape", "capsule"}, {"radius", 0.4}, {"halfHeight", 0.5}}},
             {"playerSpawn", {{"slot", 0}, {"team", "red"}}},
             {"replication",
              {{"replicated", true},
               {"ownerMode", "player"},
               {"priority", 5.0},
               {"properties",
                Json::array({{{"key", "ammo"},
                              {"valueType", "number"},
                              {"audience", "owner"},
                              {"maxBytes", 16}}})}}}},
            {{"id", "p1"},
             {"transform", {{"position", {2.0, 1.0, 0.0}}}},
             {"playerSpawn", {{"slot", 1}, {"team", "blue"}}}},
            {{"id", "frame"},
             {"transform", {{"position", {5.0, 1.0, 0.0}}}},
             {"body", {{"type", "static"}, {"materialId", "ice"}}},
             {"collider", {{"shape", "box"}, {"halfExtents", {0.2, 1.0, 0.2}}}}},
            {{"id", "door"},
             {"transform", {{"position", {6.0, 1.0, 0.0}}}},
             {"body",
              {{"type", "dynamic"},
               {"density", 400.0},
               {"materialId", "rubber"},
               {"friction", 0.3},
               {"restitution", 0.2},
               {"linearDamping", 0.05},
               {"angularDamping", 0.1},
               {"angularVelocity", {0.0, 0.2, 0.0}},
               {"ccd", true}}},
             {"collider",
              {{"shape", "compound"},
               {"shapes",
                Json::array({{{"shape", "box"},
                              {"position", {0.0, 0.0, 0.0}},
                              {"rotation", {0.0, 0.0, 0.0, 1.0}},
                              {"halfExtents", {0.5, 1.0, 0.1}}},
                             {{"shape", "sphere"},
                              {"position", {0.4, 0.0, 0.1}},
                              {"rotation", {0.0, 0.0, 0.0, 1.0}},
                              {"radius", 0.08}}})}}}},
        });
        d["scenes"][0]["joints"] = Json::array({
            {{"id", "door_hinge"},
             {"kind", "hinge"},
             {"entityA", "door"},
             {"entityB", "frame"},
             {"anchorA", {-0.5, 0.0, 0.0}},
             {"anchorB", {0.5, 0.0, 0.0}},
             {"axisA", {0.0, 1.0, 0.0}},
             {"axisB", {0.0, 1.0, 0.0}},
             {"minAngle", -1.5},
             {"maxAngle", 1.5},
             {"motorEnabled", true},
             {"motorTargetVelocity", 1.5},
             {"maxMotorTorque", 25.0}},
        });
        return d;
      };

      // Valid full 3D multiplayer + physics + joints + touchControls document passes
      const auto valid3d = validateDocumentTyped(baseMp3d());
      const auto &doc3d = std::get<schema::NativeGame3dDocument>(valid3d);
      require(doc3d.scenes[0].entities[3].body.has_value() &&
                  doc3d.scenes[0].entities[3].body->omittedFields_.test(
                      schema::NativeGameBody::kOmitted_mass),
              "Density-only body must preserve kOmitted_mass so runtime derives mass from density");

      // Legacy single-player document keeps zero multiplayer/physicsMaterials/touchControls/joints
      const auto legacyNorm = validateDocument(minimal());
      require(!legacyNorm.contains("multiplayer") && !legacyNorm.contains("physicsMaterials") &&
                  !legacyNorm.contains("touchControls") &&
                  !legacyNorm.at("scenes")[0].contains("joints"),
              "Legacy single-player document must not gain optional multiplayer/physics fields");

      // Invalid physics material reference rejected
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][2]["body"]["materialId"] = "nonexistent";
        rejects([&] { (void)validateDocument(bad); });
      }
      // Duplicate physics material id rejected
      {
        auto bad = baseMp3d();
        bad["physicsMaterials"].push_back({{"id", "ice"}, {"friction", 0.1}, {"restitution", 0.0}});
        rejects([&] { (void)validateDocument(bad); });
      }
      // Invalid material ranges rejected (negative friction, restitution > 1, damping < 0 or > 1)
      {
        auto bad = baseMp3d();
        bad["physicsMaterials"][0]["friction"] = -0.1;
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["physicsMaterials"][0]["restitution"] = 1.1;
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["physicsMaterials"][0]["linearDamping"] = 1.5;
        rejects([&] { (void)validateDocument(bad); });
      }
      // Invalid body ranges rejected (negative density, negative friction, restitution > 1, NaN)
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][3]["body"]["density"] = 0.0;
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][3]["body"]["friction"] = -1.0;
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][3]["body"]["restitution"] = -0.01;
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto badTyped = doc3d;
        badTyped.scenes[0].entities[3].body->friction = std::numeric_limits<double>::quiet_NaN();
        rejects([&] { (void)validateDocumentTyped(schema::NativeGameDocument{badTyped}); });
      }
      // Density on non-volume mesh collider WITHOUT explicit mass rejected
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"].push_back(Json{
            {"id", "meshNoMass"},
            {"body", {{"type", "static"}, {"density", 500.0}}},
            {"collider",
             {{"shape", "mesh"},
              {"vertices", Json::array({{0.0, 0.0, 0.0}, {1.0, 0.0, 0.0}, {0.0, 0.0, 1.0}})},
              {"indices", Json::array({0, 1, 2})}}},
        });
        rejects([&] { (void)validateDocument(bad); });
      }
      // Density on mesh collider WITH explicit mass is allowed (explicit mass takes precedence)
      {
        auto ok = baseMp3d();
        ok["scenes"][0]["entities"].push_back(Json{
            {"id", "meshWithMass"},
            {"body", {{"type", "static"}, {"mass", 10.0}, {"density", 500.0}}},
            {"collider",
             {{"shape", "mesh"},
              {"vertices", Json::array({{0.0, 0.0, 0.0}, {1.0, 0.0, 0.0}, {0.0, 0.0, 1.0}})},
              {"indices", Json::array({0, 1, 2})}}},
        });
        const auto res = validateDocumentTyped(ok);
        const auto &d = std::get<schema::NativeGame3dDocument>(res);
        require(!d.scenes[0].entities.back().body->omittedFields_.test(
                    schema::NativeGameBody::kOmitted_mass),
                "Explicit mass must not set kOmitted_mass");
      }
      // Density without explicit mass and with NO collider rejected
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"].push_back(Json{
            {"id", "noColliderDensity"},
            {"body", {{"type", "dynamic"}, {"density", 100.0}}},
        });
        rejects([&] { (void)validateDocument(bad); });
      }
      // Invalid hinge joint cases rejected
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["joints"][0]["minAngle"] = 2.0;
        bad["scenes"][0]["joints"][0]["maxAngle"] = 1.0;
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["joints"][0]["axisA"] = {0.0, 0.0, 0.0};
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["joints"][0]["entityB"] = "door"; // self-joint
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["joints"][0]["entityA"] = "missing_entity";
        rejects([&] { (void)validateDocument(bad); });
      }
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["joints"][0]["entityB"] = "p0"; // character entity cannot be hinged
        rejects([&] { (void)validateDocument(bad); });
      }
      // World-anchored hinge (entityB omitted) is valid
      {
        auto ok = baseMp3d();
        ok["scenes"][0]["joints"][0].erase("entityB");
        (void)validateDocument(ok);
      }
      // Duplicate playerSpawn.slot rejected when multiplayer.enabled is true
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][1]["playerSpawn"]["slot"] = 0;
        rejects([&] { (void)validateDocument(bad); });
      }
      // playerSpawn.slot >= multiplayer.maxPlayers rejected when multiplayer.enabled is true
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][1]["playerSpawn"]["slot"] = 4;
        rejects([&] { (void)validateDocument(bad); });
      }
      // Duplicate playerSpawn.slot allowed when multiplayer.enabled is false
      {
        auto ok = baseMp3d();
        ok["multiplayer"]["enabled"] = false;
        ok["scenes"][0]["entities"][1]["playerSpawn"]["slot"] = 0;
        (void)validateDocument(ok);
      }
      // Invalid compound collider sub-shape rotation (unnormalized) rejected
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][3]["collider"]["shapes"][0]["rotation"] = {0.0, 0.0, 0.0, 2.0};
        rejects([&] { (void)validateDocument(bad); });
      }
      // Duplicate replicated property key rejected
      {
        auto bad = baseMp3d();
        bad["scenes"][0]["entities"][0]["replication"]["properties"].push_back(
            {{"key", "ammo"}, {"valueType", "number"}, {"audience", "all"}});
        rejects([&] { (void)validateDocument(bad); });
      }
      // Invalid endpoint URL rejected
      {
        auto bad = baseMp3d();
        bad["multiplayer"]["endpoint"] = "ftp://invalid.example.com";
        rejects([&] { (void)validateDocument(bad); });
      }
      // 2D multiplayer + touchControls + playerSpawn slot validation
      {
        Json doc2dMp = {
            {"schemaVersion", 5},
            {"engine", "native-cpp-1"},
            {"dimension", "2d"},
            {"id", "mp-2d"},
            {"title", "Multiplayer 2D"},
            {"initialSceneId", "main"},
            {"multiplayer",
             {{"enabled", true},
              {"maxPlayers", 2},
              {"snapshotRate", 20},
              {"reconnectGraceSeconds", 15}}},
            {"touchControls",
             {{"enabled", true}, {"layout", "dpad_buttons"}, {"deadzone", 0.2}}},
            {"scenes",
             Json::array({{
                 {"id", "main"},
                 {"entities",
                  Json::array({
                      {{"id", "p0"},
                       {"playerSpawn", {{"slot", 0}}},
                       {"replication", {{"replicated", true}, {"ownerMode", "player"}}}},
                      {{"id", "p1"}, {"playerSpawn", {{"slot", 1}}}},
                  })},
             }})},
        };
        (void)validateDocument(doc2dMp);

        auto dup2d = doc2dMp;
        dup2d["scenes"][0]["entities"][1]["playerSpawn"]["slot"] = 0;
        rejects([&] { (void)validateDocument(dup2d); });

        auto oob2d = doc2dMp;
        oob2d["scenes"][0]["entities"][1]["playerSpawn"]["slot"] = 2;
        rejects([&] { (void)validateDocument(oob2d); });
      }
    }

    std::cout << "Document transactions, history, references, prefabs, large hierarchy and typed "
                 "APIs passed\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
