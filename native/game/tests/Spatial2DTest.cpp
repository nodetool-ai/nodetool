#include "boundary/RuntimeJsonCodec.h"
#include "core/Error.h"
#include "physics/World2D.h"
#include <cmath>
#include <iostream>
#include <stdexcept>
using namespace nodetool::game;
namespace {
using Json = nlohmann::json;
void require(bool ok, const char *message) {
  if (!ok) {
    throw std::runtime_error(message);
  }
}
Json entity(const char *id, double x, double y, const char *type = "static",
            double width = 1, double height = 1) {
  return {{"id", id},
          {"transform", {{"x", x}, {"y", y}}},
          {"body2d", {{"type", type}, {"velocity", {{"x", 0}, {"y", 0}}}}},
          {"collider2d", {{"width", width}, {"height", height}}}};
}
World2D makeWorld(const Json &entities) {
  std::vector<RuntimeEntity2D> typed;
  typed.reserve(entities.size());
  for (const auto &item : entities) {
    typed.push_back(boundary::runtimeEntity2DFromJson(item));
  }
  return World2D(typed);
}
SpatialEntityState state(const World2D &world, const char *id) {
  for (const auto &e : world.entitiesTyped()) {
    if (e.id == id) {
      return e;
    }
  }
  throw std::runtime_error("missing entity");
}
void velocity(World2D &w, const char *id, double x, double y) {
  schema::NativeGame2dScriptCommandSetVelocity cmd;
  cmd.kind = "setVelocity";
  cmd.entityId = id;
  cmd.velocity = schema::NativeGame2dVector{x, y};
  w.commandTyped(cmd);
}
double x(const World2D &w, const char *id) {
  return std::get<schema::NativeGame2dTransform>(state(w, id).transform).x;
}
double y(const World2D &w, const char *id) {
  return std::get<schema::NativeGame2dTransform>(state(w, id).transform).y;
}
void near(double a, double b, const char *message) {
  require(std::abs(a - b) < 1e-8, message);
}
} // namespace
int main() {
  try {
    {
      auto w = makeWorld(Json::array({entity("actor", 0, 2, "kinematic"),
                                      entity("wall", 2, 0, "static", 1, 20)}));
      velocity(w, "actor", 600, -60);
      w.stepTyped({});
      near(x(w, "actor"), 1, "swept wall prevents tunneling");
      near(y(w, "actor"), 1, "wall slide retains vertical travel");
      require(state(w, "actor").touching->right, "touching wall");
    }
    {
      auto a = entity("actor", .25, 0, "kinematic");
      auto w = makeWorld(Json::array({a, entity("wall", 1, 0)}));
      velocity(w, "actor", -60, 0);
      w.stepTyped({});
      near(x(w, "actor"), -.75, "overlap allows escape");
      velocity(w, "actor", 60, 0);
      w.stepTyped({});
      near(x(w, "actor"), 0, "reentry blocks");
    }
    {
      auto p = entity("platform", 0, 0, "static", 10, 1);
      p["collider2d"]["oneWay"] = true;
      auto w = makeWorld(Json::array({entity("actor", 0, -2, "kinematic"), p}));
      velocity(w, "actor", 0, 240);
      w.stepTyped({});
      near(y(w, "actor"), 2, "one-way passes from below");
      velocity(w, "actor", 0, -240);
      w.stepTyped({});
      near(y(w, "actor"), 1, "one-way lands from above");
      require(state(w, "actor").touching->down, "one-way grounded");
    }
    {
      auto sensor = entity("sensor", 2, 0);
      sensor["collider2d"]["sensor"] = true;
      auto w = makeWorld(Json::array({entity("actor", 0, 0, "kinematic"), sensor}));
      velocity(w, "actor", 240, 0);
      w.stepTyped({});
      near(x(w, "actor"), 4, "sensor never blocks");
      require(w.contactsTyped().size() == 1 && w.contactsTyped()[0].sensor,
              "swept sensor contact");
      sensor["collider2d"]["mask"] = 0;
      auto masked = makeWorld(Json::array({entity("actor", 0, 0, "kinematic"), sensor}));
      velocity(masked, "actor", 240, 0);
      masked.stepTyped({});
      require(masked.contactsTyped().empty(), "mask suppresses contacts");
    }
    {
      auto platform = entity("platform", 0, 0, "static", 4, 1);
      auto w = makeWorld(Json::array({entity("actor", 0, 1, "kinematic"), platform}));
      velocity(w, "platform", 60, 0);
      w.stepTyped({});
      near(x(w, "actor"), 1, "platform carries rider");
      auto saved = w.snapshotTyped();
      for (int i = 0; i < 10; ++i) {
        w.stepTyped({});
      }
      auto end = w.snapshotTyped();
      w.restoreTyped(saved);
      for (int i = 0; i < 10; ++i) {
        w.stepTyped({});
      }
      require(end == w.snapshotTyped(),
              "midpoint replay identical including contacts");
    }
    {
      auto w = makeWorld(Json::array({entity("actor", 1.5, 0, "kinematic"),
                                      entity("platform", 0, 0), entity("wall", 3, 0)}));
      velocity(w, "platform", 120, 0);
      w.stepTyped({});
      near(x(w, "actor"), 2, "platform push stops at wall during crush");
      require(w.contactsTyped().size() == 2,
              "crush retains wall and platform contacts");
    }
    {
      Json tiles = Json::array();
      for (int i = 0; i < 20000; ++i) {
        tiles.push_back(
            {{"x", i}, {"y", 0}, {"width", 1}, {"height", 1}, {"solid", true}});
      }
      Json map = {{"id", "tiles"},
                  {"transform", {{"x", 0}, {"y", 0}}},
                  {"tilemap", {{"tiles", tiles}}}};
      auto w = makeWorld(Json::array({entity("actor", 0, 1, "kinematic"), map}));
      velocity(w, "actor", 600, 0);
      w.stepTyped({});
      near(x(w, "actor"), 10, "tile seams do not block sliding");
      require(state(w, "actor").touching->down, "tile grounding");
      auto result = w.queryTyped(boundary::spatialQueryFromJson(
          {{"queryId", "ray"},
           {"origin", {{"x", 10}, {"y", 4}}},
           {"direction", {{"x", 0}, {"y", -1}}},
           {"maxDistance", 10}},
          true));
      require(result.hit, "2D ray hit");
    }
    {
      Json bodies = Json::array();
      for (int i = 0; i < 10000; ++i) {
        auto e =
            entity(("a" + std::to_string(i)).c_str(), i * 4, 0, "kinematic");
        bodies.push_back(e);
      }
      auto w = makeWorld(bodies);
      w.stepTyped({});
      require(w.contactsTyped().empty(), "large separated actor set");
    }
    {
      Json parent = {{"id", "parent"}, {"transform", {{"x", 10}, {"y", 3}}}};
      auto wall = entity("wall", 2, 0);
      wall["parentId"] = "parent";
      auto actor = entity("actor", 0, 0, "kinematic");
      actor["parentId"] = "parent";
      auto w = makeWorld(Json::array({actor, wall, parent}));
      velocity(w, "actor", 240, 0);
      w.stepTyped({});
      near(x(w, "actor"), 1,
           "translated parent keeps local output and world collisions");
      auto ray = w.queryTyped(boundary::spatialQueryFromJson(
          {{"queryId", "parent-ray"},
           {"origin", {{"x", 10}, {"y", 3}}},
           {"direction", {{"x", 1}, {"y", 0}}},
           {"maxDistance", 5}},
          true));
      require(ray.hit, "parented ray uses world coordinates");
      w.commandTyped(boundary::physicsCommandFromJson(
          {{"kind", "setPosition"},
           {"entityId", "actor"},
           {"position", {{"x", -2}, {"y", 0}}}},
          true));
      near(x(w, "actor"), -2, "parented command accepts local position");
      auto saved = w.snapshotTyped();
      w.restoreTyped(saved);
      require(saved == w.snapshotTyped(),
              "parented restore retains local positions");
      for (auto field : {"rotation", "scaleX", "scaleY"}) {
        auto bad = parent;
        bad["transform"][field] = 2;
        bool rejected = false;
        try {
          auto invalid = makeWorld(Json::array({actor, wall, bad}));
          (void)invalid;
        } catch (const Error &) {
          rejected = true;
        }
        require(rejected,
                "rotated/scaled physics ancestry rejects before execution");
      }
    }
    {
      Json crowded = Json::array();
      for (int i = 0; i < 8200; ++i) {
        crowded.push_back(entity(("dense" + std::to_string(i)).c_str(), 0, 0));
      }
      crowded.push_back(entity("actor", 0, 0, "kinematic"));
      bool rejected = false;
      try {
        auto invalid = makeWorld(crowded);
        invalid.stepTyped({});
      } catch (const Error &e) {
        rejected = e.code == "resource_limit";
      }
      require(rejected, "dense broadphase rejects bounded candidate overflow");
    }
    // Typed API tests: World2D(span<const RuntimeEntity2D>, ...), stepTyped,
    // commandTyped, reconcileTyped, entitiesTyped, contactsTyped, queryTyped,
    // snapshotTyped, restoreTyped.
    {
      auto makeTypedEntity = [](const std::string &id, double px, double py,
                                schema::NativeGame2dEntityBody2dType bodyType,
                                double w = 1.0, double h = 1.0) {
        RuntimeEntity2D e;
        e.authored.id = id;
        e.authored.transform.x = px;
        e.authored.transform.y = py;
        schema::NativeGame2dEntityBody2d body;
        body.type = bodyType;
        e.authored.body2d = body;
        schema::NativeGame2dEntityCollider2d col;
        col.width = w;
        col.height = h;
        e.authored.collider2d = col;
        return e;
      };
      auto findTyped = [](const World2D &world,
                          const std::string &id) -> SpatialEntityState {
        for (const auto &s : world.entitiesTyped()) {
          if (s.id == id) {
            return s;
          }
        }
        throw std::runtime_error("missing typed entity");
      };

      // Typed construction, gravity, stepTyped with MovementIntent, contactsTyped,
      // entitiesTyped, commandTyped, queryTyped, snapshotTyped/restoreTyped.
      auto actor = makeTypedEntity(
          "actor", 0.0, 2.0, schema::NativeGame2dEntityBody2dType::Kinematic);
      auto floor = makeTypedEntity(
          "floor", 0.0, 0.0, schema::NativeGame2dEntityBody2dType::Static, 20.0,
          1.0);
      auto wall = makeTypedEntity(
          "wall", 3.0, 2.0, schema::NativeGame2dEntityBody2dType::Static, 1.0,
          10.0);
      auto sensor = makeTypedEntity(
          "sensor", 1.5, 2.0, schema::NativeGame2dEntityBody2dType::Static, 0.5,
          4.0);
      sensor.authored.collider2d->sensor = true;

      std::vector<RuntimeEntity2D> scene{actor, floor, wall, sensor};
      World2D world(scene, schema::NativeGame2dVector{0.0, -60.0}, 60.0);
      require(world.is2D(), "World2D reports is2D");

      // Move right via MovementIntent (hits sensor and slides against wall).
      std::map<std::string, MovementIntent> intents;
      MovementIntent moveRight;
      moveRight.move = schema::NativeGame2dVector{300.0, 0.0};
      intents.emplace("actor", moveRight);
      world.stepTyped(intents);

      const auto afterMove = findTyped(world, "actor");
      const auto &afterTransform =
          std::get<schema::NativeGame2dTransform>(afterMove.transform);
      near(afterTransform.x, 2.0, "typed step blocks at wall");
      require(afterTransform.y < 2.0, "typed gravity pulls actor downward");
      require(afterMove.touching.has_value() && afterMove.touching->right,
              "typed touching reports right wall contact");
      require(afterMove.grounded.has_value() && !*afterMove.grounded,
              "typed grounded false while airborne");

      const auto typedContacts = world.contactsTyped();
      require(typedContacts.size() == 2,
              "typed contacts record both sensor and solid wall");
      bool sawSensor = false, sawWall = false;
      for (const auto &c : typedContacts) {
        if (c.a == "actor" && c.b == "sensor" && c.sensor) {
          sawSensor = true;
        }
        if (c.a == "actor" && c.b == "wall" && !c.sensor &&
            c.normalX.has_value() && *c.normalX == -1.0) {
          sawWall = true;
        }
      }
      require(sawSensor && sawWall,
              "typed contacts preserve sensor flag and normals");

      // Typed commandTyped: setPosition and setVelocity.
      schema::NativeGame2dScriptCommandSetPosition setPos;
      setPos.kind = "setPosition";
      setPos.entityId = "actor";
      setPos.position = schema::NativeGame2dVector{0.0, 1.5};
      world.commandTyped(setPos);

      schema::NativeGame2dScriptCommandSetVelocity setVel;
      setVel.kind = "setVelocity";
      setVel.entityId = "actor";
      setVel.velocity = schema::NativeGame2dVector{0.0, -60.0};
      world.commandTyped(setVel);

      world.stepTyped({});
      const auto landed = findTyped(world, "actor");
      const auto &landedT =
          std::get<schema::NativeGame2dTransform>(landed.transform);
      near(landedT.y, 1.0, "typed setVelocity lands on floor");
      require(landed.touching.has_value() && landed.touching->down &&
                  landed.grounded.value_or(false),
              "typed landing sets touching.down and grounded");

      // Reject 3D physics command on World2D.
      bool rejected3dCmd = false;
      try {
        schema::NativeGameScriptCommandApplyImpulse impulse;
        impulse.kind = "applyImpulse";
        impulse.entityId = "actor";
        world.commandTyped(impulse);
      } catch (const Error &e) {
        rejected3dCmd = e.code == "command_error";
      }
      require(rejected3dCmd, "World2D rejects 3D physics command");

      // Typed queryTyped: hit and miss.
      SpatialQuery hitQuery;
      hitQuery.queryId = "ray-wall";
      hitQuery.ownerId = "actor";
      hitQuery.origin = schema::NativeGame2dVector{0.0, 2.0};
      hitQuery.direction = schema::NativeGame2dVector{1.0, 0.0};
      hitQuery.maxDistance = 10.0;
      const auto hitRes = world.queryTyped(hitQuery);
      require(hitRes.hit && hitRes.queryId == "ray-wall" &&
                  hitRes.ownerId == "actor" && hitRes.entityId == "sensor" &&
                  hitRes.fraction.has_value() && hitRes.position.has_value(),
              "typed raycast hits expected entity with ownerId and position");
      const auto &hitPos =
          std::get<schema::NativeGame2dVector>(*hitRes.position);
      near(hitPos.x, 1.25, "typed raycast hit x position");
      near(hitPos.y, 2.0, "typed raycast hit y position");

      SpatialQuery missQuery = hitQuery;
      missQuery.queryId = "ray-miss";
      missQuery.direction = schema::NativeGame2dVector{-1.0, 0.0};
      const auto missRes = world.queryTyped(missQuery);
      require(!missRes.hit && !missRes.entityId.has_value() &&
                  !missRes.position.has_value(),
              "typed raycast miss leaves optional hit fields empty");

      // Typed snapshotTyped / restoreTyped exact replay.
      const auto snapBefore = world.snapshotTyped();
      schema::NativeGame2dScriptCommandSetVelocity slideVel;
      slideVel.kind = "setVelocity";
      slideVel.entityId = "actor";
      slideVel.velocity = schema::NativeGame2dVector{60.0, 0.0};
      world.commandTyped(slideVel);
      for (int i = 0; i < 5; ++i) {
        world.stepTyped({});
      }
      const auto snapEnd = world.snapshotTyped();
      const auto entitiesEnd = world.entitiesTyped();
      const auto contactsEnd = world.contactsTyped();

      world.restoreTyped(snapBefore);
      world.commandTyped(slideVel);
      for (int i = 0; i < 5; ++i) {
        world.stepTyped({});
      }
      require(world.snapshotTyped() == snapEnd &&
                  world.entitiesTyped() == entitiesEnd &&
                  world.contactsTyped() == contactsEnd,
              "typed snapshot/restore replays identically");

      // Reject wrong-dimension snapshot on restoreTyped.
      bool badSnapRejected = false;
      try {
        world.restoreTyped(
            PhysicsSnapshot{schema::OpaqueJson{R"({"dimension":"3d"})"}});
      } catch (const Error &e) {
        badSnapRejected = e.code == "snapshot_error";
      }
      require(badSnapRejected, "restoreTyped rejects non-2D snapshot");

      // Typed reconcileTyped: preserves existing state, adds new entity, drops
      // removed entity.
      const auto beforeReconcile = findTyped(world, "actor");
      auto spawned = makeTypedEntity(
          "spawned", -4.0, 2.0, schema::NativeGame2dEntityBody2dType::Static);
      std::vector<RuntimeEntity> nextScene{actor, floor, spawned};
      world.reconcileTyped(nextScene);

      const auto afterReconcile = findTyped(world, "actor");
      const auto &beforeT =
          std::get<schema::NativeGame2dTransform>(beforeReconcile.transform);
      const auto &afterRecT =
          std::get<schema::NativeGame2dTransform>(afterReconcile.transform);
      near(afterRecT.x, beforeT.x,
           "reconcileTyped preserves surviving actor x");
      near(afterRecT.y, beforeT.y,
           "reconcileTyped preserves surviving actor y");
      require(world.entitiesTyped().size() == 3,
              "reconcileTyped updates entity set");
      const auto spawnedState = findTyped(world, "spawned");
      near(std::get<schema::NativeGame2dTransform>(spawnedState.transform).x,
           -4.0, "reconcileTyped adds new entity");

      // Reject 3D RuntimeEntity in reconcileTyped.
      bool rejected3dReconcile = false;
      try {
        RuntimeEntity3D entity3d;
        entity3d.authored.id = "wrong-dim";
        std::vector<RuntimeEntity> mixed{entity3d};
        world.reconcileTyped(mixed);
      } catch (const Error &e) {
        rejected3dReconcile = e.code == "validation_error";
      }
      require(rejected3dReconcile, "reconcileTyped rejects 3D RuntimeEntity");

      // Typed tilemap seam suppression and parented local coordinates.
      RuntimeEntity2D group;
      group.authored.id = "group";
      group.authored.transform.x = 10.0;
      group.authored.transform.y = 5.0;

      RuntimeEntity2D tileEntity;
      tileEntity.authored.id = "tiles";
      tileEntity.authored.parentId = "group";
      schema::NativeGame2dEntityTilemap tm;
      tm.solid = true;
      for (int i = 0; i < 6; ++i) {
        schema::NativeGame2dEntityTilemapTilesItem tile;
        tile.x = static_cast<double>(i);
        tile.y = 0.0;
        tile.width = 1.0;
        tile.height = 1.0;
        tm.tiles.push_back(tile);
      }
      tileEntity.authored.tilemap = tm;

      auto runner = makeTypedEntity(
          "runner", 0.0, 1.0, schema::NativeGame2dEntityBody2dType::Kinematic);
      runner.authored.parentId = "group";
      runner.velocity = schema::NativeGame2dVector{240.0, 0.0};

      std::vector<RuntimeEntity2D> tileScene{runner, tileEntity, group};
      World2D tileWorld(tileScene, schema::NativeGame2dVector{0.0, 0.0}, 60.0);
      tileWorld.stepTyped({});
      const auto runnerState = findTyped(tileWorld, "runner");
      const auto &runnerT =
          std::get<schema::NativeGame2dTransform>(runnerState.transform);
      near(runnerT.x, 4.0,
           "typed tilemap seams do not block sliding in parented space");
      require(runnerState.grounded.value_or(false),
              "typed tilemap grounds parented actor");

      SpatialQuery tileRay;
      tileRay.queryId = "tile-ray";
      tileRay.origin = schema::NativeGame2dVector{14.0, 8.0};
      tileRay.direction = schema::NativeGame2dVector{0.0, -1.0};
      tileRay.maxDistance = 5.0;
      const auto tileHit = tileWorld.queryTyped(tileRay);
      require(tileHit.hit && tileHit.entityId == "runner",
              "typed raycast uses composed parent world coordinates");
    }
    std::cout << "2D spatial tests passed\n";
    return 0;
  } catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
