#include "core/Session.h"
#include "physics/World.h"
#include <algorithm>
#include <cmath>
#include <iostream>
using namespace nodetool::game;
namespace {
void require(bool value, const char *message) {
  if (!value) {
    throw std::runtime_error(message);
  }
}
void near(double actual, double expected) {
  require(std::abs(actual - expected) < 1e-6, "Camera coordinate mismatch");
}
Json document() {
  return {
      {"schemaVersion", 4},
      {"engine", "native-cpp-1"},
      {"dimension", "3d"},
      {"id", "camera"},
      {"title", "Camera"},
      {"initialSceneId", "scene"},
      {"camera", {{"kind", "firstPerson"}, {"targetId", "player"}}},
      {"scenes",
       Json::array({{{"id", "scene"},
                     {"entities",
                      Json::array({{{"id", "player"},
                                    {"body", {{"type", "kinematic"}}},
                                    {"collider", {{"shape", "sphere"}, {"radius", .1}}},
                                    {"transform", {{"position", {2, 3, 4}}}},
                                    {"behaviors",
                                     Json::array({{{"id", "aim"}, {"scriptId", "aim"}}})}}})}}})},
      {"scripts",
       Json::array({{{"id", "aim"},
                     {"language", "luau"},
                     {"source", "return function(ctx) return { state = { camera = ctx.camera }, "
                                "commands = ctx.tick == 0 and { { kind = 'setPosition', entityId = "
                                "'player', position = { 5, 6, 7 } } } or ctx.array() } end"}}})}};
}
void rejects(Json value, const std::string &label) {
  try {
    Document invalid(value);
  } catch (const Error &error) {
    if (error.code != "validation_error") {
      throw std::runtime_error(label + ": unexpected " + error.code + ": " + error.what());
    }
    return;
  }
  throw std::runtime_error("Invalid camera document was admitted: " + label);
}

template <class Fn>
void expectErrorCode(Fn &&fn, const std::string &expectedCode, const char *message) {
  try {
    fn();
  } catch (const Error &error) {
    if (error.code != expectedCode) {
      throw std::runtime_error(std::string(message) + ": expected " + expectedCode + ", got " +
                               error.code + " (" + error.what() + ")");
    }
    return;
  }
  throw std::runtime_error(message);
}

RuntimeEntity3D makeBoxEntity(const std::string &id, Vec3 pos, Vec3 halfExtents,
                              schema::NativeGameBodyType type, bool sensor = false,
                              double mass = 1.0) {
  RuntimeEntity3D e;
  e.authored.id = id;
  e.authored.transform.position = pos;
  e.authored.transform.rotation = {0.0, 0.0, 0.0, 1.0};
  e.authored.transform.scale = {1.0, 1.0, 1.0};
  schema::NativeGameBody body;
  body.type = type;
  body.mass = mass;
  e.authored.body = body;
  schema::NativeGameColliderOption0 col;
  col.shape = schema::NativeGameColliderOption0Shape::Box;
  col.halfExtents = halfExtents;
  col.sensor = sensor;
  e.authored.collider = col;
  return e;
}

RuntimeEntity3D makeCharacterEntity(const std::string &id, Vec3 pos, double speed = 5.0,
                                    double jumpSpeed = 6.0) {
  RuntimeEntity3D e;
  e.authored.id = id;
  e.authored.transform.position = pos;
  e.authored.transform.rotation = {0.0, 0.0, 0.0, 1.0};
  e.authored.transform.scale = {1.0, 1.0, 1.0};
  schema::NativeGameCharacter ch;
  ch.speed = speed;
  ch.jumpSpeed = jumpSpeed;
  ch.maxSlopeDegrees = 45.0;
  ch.stepHeight = 0.3;
  e.authored.character = ch;
  schema::NativeGameColliderOption0 col;
  col.shape = schema::NativeGameColliderOption0Shape::Capsule;
  col.radius = 0.4;
  col.halfHeight = 0.6;
  e.authored.collider = col;
  return e;
}

const SpatialEntityState &findState(const std::vector<SpatialEntityState> &states,
                                    const std::string &id) {
  auto it = std::find_if(states.begin(), states.end(),
                         [&](const SpatialEntityState &s) { return s.id == id; });
  require(it != states.end(), "Missing spatial entity state");
  return *it;
}

void testTypedPhysicsWorld() {
  // 1. Direct typed construction + makeSpatialWorldTyped(!is2D)
  RuntimeEntity3D ground = makeBoxEntity("ground", {0.0, -0.5, 0.0}, {20.0, 0.5, 20.0},
                                         schema::NativeGameBodyType::Static);
  RuntimeEntity3D hero = makeCharacterEntity("hero", {0.0, 1.5, 0.0});
  RuntimeEntity3D crate = makeBoxEntity("crate", {-4.0, 2.0, 0.0}, {0.5, 0.5, 0.5},
                                        schema::NativeGameBodyType::Dynamic, false, 2.0);
  RuntimeEntity3D mover = makeBoxEntity("mover", {0.0, 2.0, -5.0}, {0.5, 0.5, 0.5},
                                        schema::NativeGameBodyType::Kinematic);
  RuntimeEntity3D sensor = makeBoxEntity("sensor", {1.2, 1.0, 0.0}, {0.3, 1.0, 1.0},
                                         schema::NativeGameBodyType::Static, true);
  RuntimeEntity3D meshFloor;
  meshFloor.authored.id = "mesh_floor";
  meshFloor.authored.transform.position = {10.0, 0.5, 0.0};
  meshFloor.authored.body = schema::NativeGameBody{.type = schema::NativeGameBodyType::Static};
  meshFloor.authored.collider = schema::NativeGameColliderOption1{
      .shape = "mesh",
      .vertices = {{-2.0, 0.0, -2.0}, {2.0, 0.0, -2.0}, {2.0, 0.0, 2.0}, {-2.0, 0.0, 2.0}},
      .indices = {0, 3, 2, 0, 2, 1},
  };
  RuntimeEntity3D decor;
  decor.authored.id = "decor";
  decor.authored.transform.position = {7.0, 8.0, 9.0};

  std::vector<RuntimeEntity> runtimeEntities = {ground, hero,      crate, mover,
                                                sensor, meshFloor, decor};
  auto world = makeSpatialWorldTyped(runtimeEntities, /*is2D=*/false);
  require(!world->is2D(), "makeSpatialWorldTyped(false) must produce 3D world");

  // Direct PhysicsWorld(span<const RuntimeEntity3D>) constructor sanity check
  std::vector<RuntimeEntity3D> directEntities = {ground, hero};
  PhysicsWorld directWorld(directEntities);
  require(directWorld.entitiesTyped().size() == 2, "Direct typed PhysicsWorld entity count");

  // 2. stepTyped settles hero onto ground and drops dynamic crate
  std::map<std::string, MovementIntent> emptyIntents;
  for (int i = 0; i < 60; ++i) {
    world->stepTyped(emptyIntents);
  }
  auto settled = world->entitiesTyped();
  const auto &heroSettled = findState(settled, "hero");
  require(heroSettled.grounded.value_or(false), "Character settles on ground via stepTyped");
  const auto &crateSettled = findState(settled, "crate");
  const auto &cratePos = std::get<schema::NativeGameTransform>(crateSettled.transform).position;
  require(cratePos[1] < 1.0 && cratePos[1] > 0.3, "Dynamic crate falls and rests on ground");
  const auto &decorSettled = findState(settled, "decor");
  require(std::get<schema::NativeGameTransform>(decorSettled.transform).position ==
              Vec3{7.0, 8.0, 9.0},
          "Non-physics entity transform preserved untouched");

  // 3. contactsTyped detects body-ground solid contact
  const auto initialContacts = world->contactsTyped();
  bool crateGroundContact = false;
  for (const auto &c : initialContacts) {
    if (((c.a == "crate" && c.b == "ground") || (c.a == "ground" && c.b == "crate")) && !c.sensor) {
      crateGroundContact = true;
    }
  }
  require(crateGroundContact, "contactsTyped reports crate-ground solid contact");

  // 4. snapshotTyped / restoreTyped exact deterministic replay with movement + sensor contact
  const PhysicsSnapshot checkpoint = world->snapshotTyped();
  std::map<std::string, MovementIntent> walkRight;
  walkRight["hero"] = MovementIntent{.move = Vec3{1.0, 0.0, 0.0}, .jump = false};
  bool sawSensorEnter = false;
  for (int i = 0; i < 40; ++i) {
    world->stepTyped(walkRight);
    for (const auto &c : world->contactsTyped()) {
      if (((c.a == "hero" && c.b == "sensor") || (c.a == "sensor" && c.b == "hero")) && c.sensor) {
        sawSensorEnter = true;
      }
    }
  }
  require(sawSensorEnter, "Character walks into sensor and contactsTyped reports sensor=true");
  const auto afterWalkStates = world->entitiesTyped();
  const auto afterWalkContacts = world->contactsTyped();
  const auto &heroMovedPos =
      std::get<schema::NativeGameTransform>(findState(afterWalkStates, "hero").transform).position;
  require(heroMovedPos[0] > 1.0, "stepTyped moved character along +X");

  // Restore checkpoint and replay identically
  world->restoreTyped(checkpoint);
  for (int i = 0; i < 40; ++i) {
    world->stepTyped(walkRight);
  }
  require(world->entitiesTyped() == afterWalkStates,
          "snapshotTyped/restoreTyped replayed identical SpatialEntityState");
  require(world->contactsTyped() == afterWalkContacts,
          "snapshotTyped/restoreTyped replayed identical ContactEvent list");

  // Corrupt snapshot rejection must be atomic
  const auto beforeCorrupt = world->entitiesTyped();
  expectErrorCode(
      [&] {
        PhysicsSnapshot3D corrupt;
        corrupt.joltStateBytes = {0xde, 0xad, 0xbe, 0xef};
        world->restoreTyped(PhysicsSnapshot{std::move(corrupt)});
      },
      "snapshot_error", "Corrupt PhysicsSnapshot bytes must throw snapshot_error");
  require(world->entitiesTyped() == beforeCorrupt,
          "Failed restoreTyped must not mutate live physics world");

  // 5. commandTyped: setPosition, setVelocity, applyImpulse + error checks
  world->commandTyped(schema::NativeGameScriptCommandSetPosition{
      .kind = "setPosition", .entityId = "mover", .position = {2.0, 3.0, -5.0}});
  world->commandTyped(schema::NativeGameScriptCommandSetVelocity{
      .kind = "setVelocity", .entityId = "mover", .velocity = {0.0, 1.0, 0.0}});
  world->commandTyped(schema::NativeGameScriptCommandApplyImpulse{
      .kind = "applyImpulse", .entityId = "crate", .impulse = {0.0, 20.0, 0.0}});
  world->stepTyped(emptyIntents);
  const auto afterCmd = world->entitiesTyped();
  const auto &moverState = findState(afterCmd, "mover");
  require(std::get<schema::NativeGameTransform>(moverState.transform).position[0] > 1.9,
          "commandTyped setPosition moved kinematic body");
  require(std::get<Vec3>(*findState(afterCmd, "crate").velocity)[1] > 5.0,
          "commandTyped applyImpulse accelerated dynamic body");

  expectErrorCode(
      [&] {
        world->commandTyped(schema::NativeGameScriptCommandSetVelocity{
            .kind = "setVelocity", .entityId = "ground", .velocity = {1.0, 0.0, 0.0}});
      },
      "command_error", "setVelocity on static body must fail");
  expectErrorCode(
      [&] {
        world->commandTyped(schema::NativeGameScriptCommandApplyImpulse{
            .kind = "applyImpulse", .entityId = "hero", .impulse = {0.0, 5.0, 0.0}});
      },
      "command_error", "applyImpulse on virtual character must fail");
  expectErrorCode(
      [&] {
        world->commandTyped(schema::NativeGameScriptCommandSetPosition{
            .kind = "setPosition", .entityId = "missing", .position = {0.0, 0.0, 0.0}});
      },
      "command_error", "commandTyped on unknown entity must fail");
  expectErrorCode(
      [&] {
        world->commandTyped(schema::NativeGame2dScriptCommandSetPosition{
            .kind = "setPosition", .entityId = "mover", .position = {.x = 1.0, .y = 2.0}});
      },
      "command_error", "2D command in 3D PhysicsWorld must fail");

  // 6. queryTyped: raycast hit (mesh & box) and miss, preserving ownerId
  const auto groundHit = world->queryTyped(SpatialQuery{
      .queryId = "down",
      .ownerId = "hero",
      .kind = "raycast",
      .origin = Vec3{0.0, 5.0, 0.0},
      .direction = Vec3{0.0, -1.0, 0.0},
      .maxDistance = 10.0,
  });
  require(groundHit.hit && groundHit.queryId == "down" && groundHit.ownerId == "hero",
          "queryTyped hit preserves queryId and ownerId");
  require(groundHit.entityId.value_or("") == "ground", "queryTyped reports hit entityId");
  require(groundHit.normal.has_value(), "queryTyped hit reports surface normal");
  const auto &gNormal = std::get<Vec3>(*groundHit.normal);
  near(gNormal[0], 0.0);
  near(gNormal[1], 1.0);
  near(gNormal[2], 0.0);

  const auto meshHit = world->queryTyped(SpatialQuery{
      .queryId = "mesh_ray",
      .ownerId = "hero",
      .kind = "raycast",
      .origin = Vec3{10.0, 3.0, 0.0},
      .direction = Vec3{0.0, -1.0, 0.0},
      .maxDistance = 10.0,
  });
  require(meshHit.hit && meshHit.entityId.value_or("") == "mesh_floor",
          "queryTyped hits static prepared triangle mesh");

  const auto miss = world->queryTyped(SpatialQuery{
      .queryId = "sky",
      .ownerId = "hero",
      .kind = "raycast",
      .origin = Vec3{0.0, 5.0, 0.0},
      .direction = Vec3{0.0, 1.0, 0.0},
      .maxDistance = 10.0,
  });
  require(!miss.hit && !miss.entityId.has_value() && !miss.normal.has_value(),
          "queryTyped miss omits hit fields");

  // 7. reconcileTyped: spawn new entity and despawn old entity while keeping live hero
  const auto heroPosBeforeReconcile =
      std::get<schema::NativeGameTransform>(findState(world->entitiesTyped(), "hero").transform)
          .position;
  RuntimeEntity3D spawned = makeBoxEntity("spawned", {0.0, 4.0, 6.0}, {0.5, 0.5, 0.5},
                                          schema::NativeGameBodyType::Dynamic);
  std::vector<RuntimeEntity> reconciled = {ground, hero, spawned};
  world->reconcileTyped(reconciled);
  const auto afterReconcile = world->entitiesTyped();
  require(afterReconcile.size() == 3, "reconcileTyped updated entity count");
  require(
      std::get<schema::NativeGameTransform>(findState(afterReconcile, "hero").transform).position ==
          heroPosBeforeReconcile,
      "reconcileTyped preserves live character position");
  const auto spawnedHit = world->queryTyped(SpatialQuery{
      .queryId = "spawned_check",
      .origin = Vec3{0.0, 8.0, 6.0},
      .direction = Vec3{0.0, -1.0, 0.0},
      .maxDistance = 10.0,
  });
  require(spawnedHit.hit && spawnedHit.entityId.value_or("") == "spawned",
          "reconcileTyped added new body to Jolt world");
  const auto removedMiss = world->queryTyped(SpatialQuery{
      .queryId = "removed_mesh",
      .origin = Vec3{10.0, 3.0, 0.0},
      .direction = Vec3{0.0, -1.0, 0.0},
      .maxDistance = 10.0,
  });
  require(!removedMiss.hit || removedMiss.entityId.value_or("") != "mesh_floor",
          "reconcileTyped removed despawned body from Jolt world");
}
} // namespace
int main() {
  try {
    auto authored = document();
    Session session(authored);
    auto initial = session.snapshot();
    near(session.frame()["camera"]["position"][1], 3.65);
    auto first = session.step({{"look", {{"x", 100}, {"y", -50}}}});
    near(first["camera"]["position"][0], 5);
    near(first["camera"]["position"][1], 6.65);
    near(first["camera"]["near"], .03);
    near(first["camera"]["far"], 160);
    const auto aim = session.snapshot()["states"]["player/aim"]["camera"];
    near(aim["yaw"], -.2);
    near(aim["pitch"], .1);
    near(aim["forward"][0], std::sin(.2) * std::cos(.1));
    near(aim["position"][0], 2);
    session.restore(initial);
    auto replay = session.step({{"look", {{"x", 100}, {"y", -50}}}});
    replay["generation"] = first["generation"];
    require(replay == first, "Camera snapshot continuation diverged");
    session.step({{"look", {{"x", 0}, {"y", -1000000}}}});
    near(session.snapshot()["cameraState"]["pitch"], 1.3);
    const auto beforeInvalid = session.snapshot();
    bool badInput = false;
    try {
      session.step({{"look", {1, 2}}});
    } catch (const Error &error) {
      badInput = error.path == "input.look";
    }
    require(badInput && beforeInvalid == session.snapshot(), "Malformed look mutated camera state");
    session.reload(authored);
    near(session.snapshot()["cameraState"]["yaw"], 0);
    auto fault = authored;
    fault["scripts"][0]["language"] = "luau";
    fault["scripts"][0]["source"] = "return function() error('camera rollback') end";
    Session failed(fault);
    bool faulted = false;
    try {
      failed.step({{"look", {{"x", 100}, {"y", 100}}}});
    } catch (const Error &) {
      faulted = true;
    }
    require(faulted, "Fault fixture unexpectedly succeeded");
    near(failed.snapshot()["cameraState"]["yaw"], 0);
    near(failed.snapshot()["cameraState"]["pitch"], 0);
    auto invalid = authored;
    invalid["camera"]["targetId"] = "missing";
    rejects(invalid, "missing first-person target");
    invalid = authored;
    invalid["camera"]["near"] = 200;
    rejects(invalid, "first-person clip planes");
    invalid = authored;
    invalid["camera"]["minPitch"] = .1;
    rejects(invalid, "first-person pitch limits");
    invalid = authored;
    invalid["camera"] = {{"near", 20000}};
    rejects(invalid, "fixed effective clip planes");
    auto viewmodel = authored;
    viewmodel["assets"] = Json::array({{{"id", "rifle"},
                                        {"kind", "model"},
                                        {"path", "rifle.glb"},
                                        {"size", 0},
                                        {"digest", std::string(64, '0')}}});
    viewmodel["scenes"][0]["entities"].push_back(
        {{"id", "rifle"},
         {"visual", {{"kind", "model"}, {"assetId", "rifle"}, {"cameraRelative", true}}},
         {"transform", {{"position", {.3, -.2, -1}}}}});
    Session rifle(viewmodel);
    auto rendered = rifle.frame()["entities"];
    auto model = *std::find_if(rendered.begin(), rendered.end(),
                               [](const Json &entity) { return entity.at("id") == "rifle"; });
    near(model["transform"]["position"][0], 2.3);
    near(model["transform"]["position"][1], 3.45);
    near(model["transform"]["position"][2], 3);
    require(!model["visual"].contains("cameraRelative"),
            "Resolved visual retained camera-relative marker");
    require(rifle.snapshot()["entities"][1]["transform"]["position"] == Json::array({.3, -.2, -1}),
            "Viewmodel mutated simulation transform");
    auto turned = rifle.step({{"look", {{"x", -500}, {"y", 0}}}})["entities"];
    model = *std::find_if(turned.begin(), turned.end(),
                          [](const Json &entity) { return entity.at("id") == "rifle"; });
    near(model["transform"]["position"][0], 5 + .3 * std::cos(1.) - std::sin(1.));
    near(model["transform"]["position"][2], 7 - .3 * std::sin(1.) - std::cos(1.));
    for (const auto *component : {"body", "collider", "character"}) {
      invalid = viewmodel;
      invalid["scenes"][0]["entities"][1][component] =
          component == std::string("body")       ? Json{{"type", "static"}}
          : component == std::string("collider") ? Json{{"shape", "box"}}
                                                 : Json::object();
      rejects(invalid, std::string("camera-relative ") + component);
    }
    invalid = viewmodel;
    invalid["scenes"][0]["entities"][1]["parentId"] = "player";
    rejects(invalid, "camera-relative root has parent");
    auto relativeChild = viewmodel;
    relativeChild["scenes"][0]["entities"].push_back(
        {{"id", "child"}, {"parentId", "rifle"}, {"transform", {{"position", {0, 0, 1}}}}});
    Session childSession(relativeChild);
    const auto childFrame = childSession.frame();
    const auto &childTransform = childFrame.at("worldTransforms").at("child");
    near(childTransform["position"][0], 2.3);
    near(childTransform["position"][1], 3.45);
    near(childTransform["position"][2], 4);
    invalid = viewmodel;
    invalid["scenes"][0]["entities"][1]["transform"]["position"] = {0, 0, 0};
    invalid["scenes"][0]["entities"].push_back(
        {{"id", "physical-child"}, {"parentId", "rifle"}, {"body", {{"type", "static"}}}});
    rejects(invalid, "camera-relative root has physical child");
    auto fixed = authored;
    fixed["camera"] = {{"position", {6, 5, 8}}, {"target", {0, 0, 0}}, {"fov", 60}};
    Session fixedSession(fixed);
    const auto fixedCamera = fixedSession.frame()["camera"];
    require(fixedSession.step({{"look", {{"x", 500}, {"y", 500}}}})["camera"] == fixedCamera,
            "Fixed camera consumed look");
    testTypedPhysicsWorld();
    std::cout << "First-person aim, clipping, viewmodel admission, rollback, replay, and typed "
                 "PhysicsWorld passed\n";
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
