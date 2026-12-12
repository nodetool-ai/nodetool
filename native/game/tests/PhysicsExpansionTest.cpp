#include "core/Error.h"
#include "physics/CharacterMotor.h"
#include "physics/SpatialWorld.h"
#include "physics/World.h"
#include "physics/World2D.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <map>
#include <memory>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace nodetool::game;

namespace {

constexpr double kPi = 3.14159265358979323846;

void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

template <typename Fn>
void expectErrorCode(Fn &&fn, const char *expectedCode, const char *message) {
  try {
    fn();
  } catch (const Error &err) {
    if (err.code == expectedCode) {
      return;
    }
    throw std::runtime_error(std::string(message) + " (got code: " + err.code +
                             ", msg: " + err.what() + ")");
  }
  throw std::runtime_error(message);
}

Quat quatFromAxisAngle(Vec3 axis, double radians) {
  const double len = std::sqrt(axis[0] * axis[0] + axis[1] * axis[1] +
                               axis[2] * axis[2]);
  const double half = 0.5 * radians;
  const double s = std::sin(half) / len;
  return Quat{axis[0] * s, axis[1] * s, axis[2] * s, std::cos(half)};
}

double yawFromQuat(const Quat &q) {
  // Signed rotation angle around +Y for a quaternion rotating about +Y.
  const double siny = 2.0 * (q[3] * q[1] + q[0] * q[2]);
  const double cosy = 1.0 - 2.0 * (q[1] * q[1] + q[2] * q[2]);
  return std::atan2(siny, cosy);
}

double quatAngleRadians(const Quat &q) {
  const double w = std::clamp(std::abs(q[3]), 0.0, 1.0);
  return 2.0 * std::acos(w);
}

RuntimeEntity3D makeBoxEntity(const std::string &id,
                              Vec3 position,
                              Vec3 halfExtents,
                              schema::NativeGameBodyType type,
                              std::optional<double> mass = std::nullopt,
                              Quat rotation = {0.0, 0.0, 0.0, 1.0}) {
  RuntimeEntity3D e;
  e.authored.id = id;
  e.authored.transform.position = position;
  e.authored.transform.rotation = rotation;
  schema::NativeGameColliderOption0 col;
  col.shape = schema::NativeGameColliderOption0Shape::Box;
  col.halfExtents = halfExtents;
  e.authored.collider = col;
  schema::NativeGameBody body;
  body.type = type;
  if (mass.has_value()) {
    body.mass = *mass;
  } else {
    body.omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
  }
  e.authored.body = body;
  return e;
}

RuntimeEntity3D makeSphereEntity(const std::string &id,
                                 Vec3 position,
                                 double radius,
                                 schema::NativeGameBodyType type,
                                 std::optional<double> mass = std::nullopt) {
  RuntimeEntity3D e;
  e.authored.id = id;
  e.authored.transform.position = position;
  schema::NativeGameColliderOption0 col;
  col.shape = schema::NativeGameColliderOption0Shape::Sphere;
  col.radius = radius;
  e.authored.collider = col;
  schema::NativeGameBody body;
  body.type = type;
  if (mass.has_value()) {
    body.mass = *mass;
  } else {
    body.omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
  }
  e.authored.body = body;
  return e;
}

RuntimeEntity3D makeCharacterEntity(
    const std::string &id,
    Vec3 position,
    double speed = 6.0,
    double jumpSpeed = 7.0,
    double maxSlopeDegrees = 45.0,
    std::optional<schema::NativeGameCharacterMotor> motor = std::nullopt) {
  RuntimeEntity3D e;
  e.authored.id = id;
  e.authored.transform.position = position;
  schema::NativeGameColliderOption0 col;
  col.shape = schema::NativeGameColliderOption0Shape::Capsule;
  col.radius = 0.35;
  col.halfHeight = 0.55;
  e.authored.collider = col;
  schema::NativeGameCharacter ch;
  ch.speed = speed;
  ch.jumpSpeed = jumpSpeed;
  ch.maxSlopeDegrees = maxSlopeDegrees;
  ch.stepHeight = 0.3;
  ch.motor = motor;
  e.authored.character = ch;
  return e;
}

SpatialEntityState findState(const std::vector<SpatialEntityState> &states,
                             const std::string &id) {
  for (const auto &s : states) {
    if (s.id == id) {
      return s;
    }
  }
  throw std::runtime_error("Missing entity state: " + id);
}

Vec3 posOf(const std::vector<SpatialEntityState> &states,
           const std::string &id) {
  return std::get<schema::NativeGameTransform>(findState(states, id).transform)
      .position;
}

Quat rotOf(const std::vector<SpatialEntityState> &states,
           const std::string &id) {
  return std::get<schema::NativeGameTransform>(findState(states, id).transform)
      .rotation;
}

Vec3 velOf(const std::vector<SpatialEntityState> &states,
           const std::string &id) {
  const auto st = findState(states, id);
  require(st.velocity.has_value(), "Expected velocity on entity " + id);
  return std::get<Vec3>(*st.velocity);
}

bool groundedOf(const std::vector<SpatialEntityState> &states,
                const std::string &id) {
  const auto st = findState(states, id);
  return st.grounded.value_or(false);
}

void testMaterialsReboundAndFriction() {
  schema::NativeGamePhysicsMaterial rubber;
  rubber.id = "rubber";
  rubber.friction = 0.8;
  rubber.restitution = 0.88;

  schema::NativeGamePhysicsMaterial clay;
  clay.id = "clay";
  clay.friction = 0.8;
  clay.restitution = 0.05;

  schema::NativeGamePhysicsMaterial ice;
  ice.id = "ice";
  ice.friction = 0.02;
  ice.restitution = 0.0;

  schema::NativeGamePhysicsMaterial sandpaper;
  sandpaper.id = "sandpaper";
  sandpaper.friction = 1.4;
  sandpaper.restitution = 0.0;

  const std::vector<schema::NativeGamePhysicsMaterial> materials = {
      rubber, clay, ice, sandpaper};

  // 1) Rebound height comparison (low vs high restitution) + per-body override.
  {
    auto floor = makeBoxEntity("floor", {0.0, -0.5, 0.0}, {20.0, 0.5, 20.0},
                               schema::NativeGameBodyType::Static);
    floor.authored.body->restitution = 0.0;

    auto ballLow = makeSphereEntity("ball_low", {-2.0, 4.0, 0.0}, 0.5,
                                    schema::NativeGameBodyType::Dynamic, 1.0);
    ballLow.authored.body->materialId = "clay";

    auto ballHigh = makeSphereEntity("ball_high", {2.0, 4.0, 0.0}, 0.5,
                                     schema::NativeGameBodyType::Dynamic, 1.0);
    ballHigh.authored.body->materialId = "rubber";

    // Per-body override of clay material to high restitution.
    auto ballOverride =
        makeSphereEntity("ball_override", {6.0, 4.0, 0.0}, 0.5,
                         schema::NativeGameBodyType::Dynamic, 1.0);
    ballOverride.authored.body->materialId = "clay";
    ballOverride.authored.body->restitution = 0.88;

    std::vector<RuntimeEntity3D> entities = {floor, ballLow, ballHigh,
                                             ballOverride};
    PhysicsWorld world(entities, {0.0, -9.81, 0.0}, materials);

    bool lowHit = false, highHit = false, overrideHit = false;
    double lowMaxAfter = 0.0, highMaxAfter = 0.0, overrideMaxAfter = 0.0;
    for (int tick = 0; tick < 180; ++tick) {
      world.stepTyped({});
      const auto st = world.entitiesTyped();
      const double yLow = posOf(st, "ball_low")[1];
      const double yHigh = posOf(st, "ball_high")[1];
      const double yOver = posOf(st, "ball_override")[1];
      if (yLow < 0.7) {
        lowHit = true;
      }
      if (yHigh < 0.7) {
        highHit = true;
      }
      if (yOver < 0.7) {
        overrideHit = true;
      }
      if (lowHit) {
        lowMaxAfter = std::max(lowMaxAfter, yLow);
      }
      if (highHit) {
        highMaxAfter = std::max(highMaxAfter, yHigh);
      }
      if (overrideHit) {
        overrideMaxAfter = std::max(overrideMaxAfter, yOver);
      }
    }
    require(lowHit && highHit && overrideHit,
            "All dropped spheres must impact the floor");
    require(highMaxAfter > lowMaxAfter + 1.5,
            "High restitution sphere must rebound substantially higher than low restitution");
    require(std::abs(overrideMaxAfter - highMaxAfter) < 0.05,
            "Per-body restitution override must take precedence over material");
  }

  // 2) Stopping distance comparison (low vs high friction).
  {
    auto floorIce = makeBoxEntity("floor_ice", {0.0, -0.5, -4.0},
                                  {50.0, 0.5, 2.0},
                                  schema::NativeGameBodyType::Static);
    floorIce.authored.body->materialId = "ice";

    auto floorRough = makeBoxEntity("floor_rough", {0.0, -0.5, 4.0},
                                    {50.0, 0.5, 2.0},
                                    schema::NativeGameBodyType::Static);
    floorRough.authored.body->materialId = "sandpaper";

    auto crateIce = makeBoxEntity("crate_ice", {0.0, 0.5, -4.0}, {0.5, 0.5, 0.5},
                                  schema::NativeGameBodyType::Dynamic, 1.0);
    crateIce.authored.body->materialId = "ice";
    crateIce.authored.body->linearDamping = 0.0;
    crateIce.authored.body->velocity = {10.0, 0.0, 0.0};

    auto crateRough =
        makeBoxEntity("crate_rough", {0.0, 0.5, 4.0}, {0.5, 0.5, 0.5},
                      schema::NativeGameBodyType::Dynamic, 1.0);
    crateRough.authored.body->materialId = "sandpaper";
    crateRough.authored.body->linearDamping = 0.0;
    crateRough.authored.body->velocity = {10.0, 0.0, 0.0};

    std::vector<RuntimeEntity3D> entities = {floorIce, floorRough, crateIce,
                                             crateRough};
    PhysicsWorld world(entities, {0.0, -9.81, 0.0}, materials);
    for (int tick = 0; tick < 180; ++tick) {
      world.stepTyped({});
    }
    const auto st = world.entitiesTyped();
    const double xIce = posOf(st, "crate_ice")[0];
    const double xRough = posOf(st, "crate_rough")[0];
    require(xIce > xRough * 2.5,
            "Low-friction crate must travel much farther than high-friction crate");
    require(std::abs(velOf(st, "crate_rough")[0]) < 0.05,
            "High-friction crate must come to rest");
  }
}

void testDampingAndDensityVsExplicitMass() {
  // 1) Linear & angular damping decay in zero gravity.
  {
    auto undamped = makeBoxEntity("undamped", {0.0, 0.0, 0.0}, {0.5, 0.5, 0.5},
                                  schema::NativeGameBodyType::Dynamic, 1.0);
    undamped.authored.body->velocity = {10.0, 0.0, 0.0};
    undamped.authored.body->angularVelocity = {0.0, 8.0, 0.0};
    undamped.authored.body->linearDamping = 0.0;
    undamped.authored.body->angularDamping = 0.0;

    auto damped = makeBoxEntity("damped", {0.0, 0.0, 4.0}, {0.5, 0.5, 0.5},
                                schema::NativeGameBodyType::Dynamic, 1.0);
    damped.authored.body->velocity = {10.0, 0.0, 0.0};
    damped.authored.body->angularVelocity = {0.0, 8.0, 0.0};
    damped.authored.body->linearDamping = 0.9;
    damped.authored.body->angularDamping = 0.9;

    std::vector<RuntimeEntity3D> entities = {undamped, damped};
    PhysicsWorld world(entities, {0.0, 0.0, 0.0});
    for (int tick = 0; tick < 60; ++tick) {
      world.stepTyped({});
    }
    const auto st = world.entitiesTyped();
    const double vUndamped = velOf(st, "undamped")[0];
    const double vDamped = velOf(st, "damped")[0];
    const auto wUndamped = world.angularVelocityTyped("undamped");
    const auto wDamped = world.angularVelocityTyped("damped");
    require(wUndamped.has_value() && wDamped.has_value(),
            "angularVelocityTyped must return values for dynamic bodies");
    require(vUndamped > 9.9 && vDamped < 4.5,
            "Linear damping must decay velocity significantly");
    require((*wUndamped)[1] > 7.9 && (*wDamped)[1] < 3.6,
            "Angular damping must decay spin significantly");
  }

  // 2) Density-derived mass (when mass omitted) vs explicit mass precedence.
  {
    // Box halfExtents (1, 1, 1) -> volume = 8 m^3. Density 2.5 -> mass = 20 kg.
    auto boxByDensity =
        makeBoxEntity("box_density", {0.0, 0.0, 0.0}, {1.0, 1.0, 1.0},
                      schema::NativeGameBodyType::Dynamic, std::nullopt);
    boxByDensity.authored.body->density = 2.5;
    boxByDensity.authored.body->linearDamping = 0.0;

    // Same box + density 2.5, but explicit mass = 4 kg takes precedence!
    auto boxByMass =
        makeBoxEntity("box_explicit", {0.0, 0.0, 5.0}, {1.0, 1.0, 1.0},
                      schema::NativeGameBodyType::Dynamic, 4.0);
    boxByMass.authored.body->density = 2.5;
    boxByMass.authored.body->linearDamping = 0.0;

    // Sphere radius 1.0 -> volume = 4/3 * pi * 1^3 ~= 4.18879. Density 3.0 -> mass ~= 12.56637 kg.
    auto sphereByDensity =
        makeSphereEntity("sphere_density", {0.0, 0.0, 10.0}, 1.0,
                         schema::NativeGameBodyType::Dynamic, std::nullopt);
    sphereByDensity.authored.body->density = 3.0;
    sphereByDensity.authored.body->linearDamping = 0.0;

    // Capsule radius 0.5, halfHeight 1.0 -> V = pi*0.25*2 + 4/3*pi*0.125 = (2/3)*pi ~= 2.094395.
    // Density 5.0 -> mass ~= 10.471975 kg.
    RuntimeEntity3D capByDensity;
    capByDensity.authored.id = "capsule_density";
    capByDensity.authored.transform.position = {0.0, 0.0, 15.0};
    schema::NativeGameColliderOption0 capCol;
    capCol.shape = schema::NativeGameColliderOption0Shape::Capsule;
    capCol.radius = 0.5;
    capCol.halfHeight = 1.0;
    capByDensity.authored.collider = capCol;
    schema::NativeGameBody capBody;
    capBody.type = schema::NativeGameBodyType::Dynamic;
    capBody.omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
    capBody.density = 5.0;
    capBody.linearDamping = 0.0;
    capByDensity.authored.body = capBody;

    std::vector<RuntimeEntity3D> entities = {boxByDensity, boxByMass,
                                             sphereByDensity, capByDensity};
    PhysicsWorld world(entities, {0.0, 0.0, 0.0});

    // Apply identical 20 N*s impulse along +X to every body: dv = J / m.
    for (const char *id :
         {"box_density", "box_explicit", "sphere_density", "capsule_density"}) {
      schema::NativeGameScriptCommandApplyImpulse cmd;
      cmd.kind = "applyImpulse";
      cmd.entityId = id;
      cmd.impulse = {20.0, 0.0, 0.0};
      world.commandTyped(cmd);
    }
    world.stepTyped({});
    const auto st = world.entitiesTyped();
    const double vBoxDensity = velOf(st, "box_density")[0];
    const double vBoxExplicit = velOf(st, "box_explicit")[0];
    const double vSphereDensity = velOf(st, "sphere_density")[0];
    const double vCapDensity = velOf(st, "capsule_density")[0];

    require(std::abs(vBoxDensity - 1.0) < 0.02,
            "Box density mass (20 kg) must give dv ~= 1.0 m/s for 20 N*s impulse");
    require(std::abs(vBoxExplicit - 5.0) < 0.05,
            "Explicit mass (4 kg) must override density and give dv ~= 5.0 m/s");
    const double expectedSphereV = 20.0 / ((4.0 / 3.0) * kPi * 3.0);
    require(std::abs(vSphereDensity - expectedSphereV) < 0.03,
            "Sphere density mass must match 4/3*pi*r^3 * density");
    const double expectedCapV =
        20.0 / ((kPi * 0.25 * 2.0 + (4.0 / 3.0) * kPi * 0.125) * 5.0);
    require(std::abs(vCapDensity - expectedCapV) < 0.03,
            "Capsule density mass must match exact capsule volume * density");
  }
}

void testSpinningBoxAndTorque() {
  auto boxInitialSpin =
      makeBoxEntity("spin_init", {0.0, 0.0, 0.0}, {0.5, 0.5, 0.5},
                    schema::NativeGameBodyType::Dynamic, 2.0);
  boxInitialSpin.authored.body->angularVelocity = {0.0, 3.0, 0.0};
  boxInitialSpin.authored.body->angularDamping = 0.0;

  auto boxTorque =
      makeBoxEntity("spin_torque", {4.0, 0.0, 0.0}, {0.5, 0.5, 0.5},
                    schema::NativeGameBodyType::Dynamic, 2.0);
  boxTorque.authored.body->angularDamping = 0.0;

  auto staticBox =
      makeBoxEntity("static_box", {-4.0, 0.0, 0.0}, {0.5, 0.5, 0.5},
                    schema::NativeGameBodyType::Static);

  std::vector<RuntimeEntity3D> entities = {boxInitialSpin, boxTorque, staticBox};
  PhysicsWorld world(entities, {0.0, 0.0, 0.0});

  const auto initW = world.angularVelocityTyped("spin_init");
  require(initW.has_value() && std::abs((*initW)[1] - 3.0) < 1e-4,
          "Initial angularVelocity must be applied to created body");

  // Apply torque around +Y for 20 ticks.
  for (int tick = 0; tick < 20; ++tick) {
    world.applyTorqueTyped("spin_torque", {0.0, 4.0, 0.0});
    world.stepTyped({});
  }
  const auto st = world.entitiesTyped();
  const double yawInit = yawFromQuat(rotOf(st, "spin_init"));
  const auto wTorque = world.angularVelocityTyped("spin_torque");
  require(std::abs(yawInit - 1.0) < 0.05,
          "Box with omega=3 rad/s should rotate ~1.0 rad in 1/3 s");
  require(wTorque.has_value() && (*wTorque)[1] > 1.0,
          "applyTorqueTyped must accelerate angular velocity around +Y");

  // setAngularVelocityTyped overrides omega cleanly.
  world.setAngularVelocityTyped("spin_torque", {0.0, -5.0, 0.0});
  const auto wOverride = world.angularVelocityTyped("spin_torque");
  require(wOverride.has_value() && std::abs((*wOverride)[1] + 5.0) < 1e-4,
          "setAngularVelocityTyped must update angular velocity");

  // Error checks on static and unknown bodies.
  expectErrorCode([&] { world.applyTorqueTyped("static_box", {0.0, 1.0, 0.0}); },
                  "command_error", "Torque on static body must fail");
  expectErrorCode(
      [&] { world.setAngularVelocityTyped("static_box", {0.0, 1.0, 0.0}); },
      "command_error", "setAngularVelocity on static body must fail");
  require(!world.angularVelocityTyped("missing").has_value(),
          "Unknown entity returns nullopt angularVelocity");
}

void testCcdFastSphereVsThinWall() {
  // Thin wall at x = 0 with thickness 0.04m (halfExtent X = 0.02m).
  auto wall = makeBoxEntity("thin_wall", {0.0, 0.0, 0.0}, {0.02, 5.0, 5.0},
                            schema::NativeGameBodyType::Static);

  // Fast sphere (radius 0.15m) at x = -2.0 moving at +150 m/s (2.5m per tick ->
  // completely skips past the 0.04m wall without CCD!).
  auto bulletCcd =
      makeSphereEntity("bullet_ccd", {-2.0, 0.0, 0.0}, 0.15,
                       schema::NativeGameBodyType::Dynamic, 1.0);
  bulletCcd.authored.body->velocity = {150.0, 0.0, 0.0};
  bulletCcd.authored.body->ccd = true;
  bulletCcd.authored.body->restitution = 0.3;

  std::vector<RuntimeEntity3D> entities = {wall, bulletCcd};
  PhysicsWorld world(entities, {0.0, 0.0, 0.0});

  bool contactedWall = false;
  for (int tick = 0; tick < 10; ++tick) {
    world.stepTyped({});
    const auto st = world.entitiesTyped();
    const double x = posOf(st, "bullet_ccd")[0];
    require(x < 0.0, "CCD sphere must never tunnel past the thin wall at x=0");
    for (const auto &c : world.contactsTyped()) {
      if ((c.a == "bullet_ccd" && c.b == "thin_wall") ||
          (c.b == "bullet_ccd" && c.a == "thin_wall")) {
        contactedWall = true;
      }
    }
  }
  const auto finalPos = posOf(world.entitiesTyped(), "bullet_ccd");
  require(finalPos[0] < -0.1,
          "CCD sphere must remain on the near side of the thin wall");
  require(contactedWall || velOf(world.entitiesTyped(), "bullet_ccd")[0] <= 0.0,
          "CCD sphere must collide/rebound off the thin wall");
}

void testCompoundColliderShape() {
  auto floor = makeBoxEntity("floor", {0.0, -0.5, 0.0}, {20.0, 0.5, 20.0},
                             schema::NativeGameBodyType::Static);

  // Static L-shaped compound collider: vertical stem at x=0, y=1 and horizontal
  // shelf extending to x=+1.5, y=2.0.
  RuntimeEntity3D lShape;
  lShape.authored.id = "l_shelf";
  lShape.authored.transform.position = {0.0, 0.0, 0.0};
  schema::NativeGameColliderOption2 compound;
  compound.shape = "compound";
  {
    schema::NativeGameColliderSubShape stem;
    stem.shape = schema::NativeGameColliderSubShapeShape::Box;
    stem.position = {0.0, 1.0, 0.0};
    stem.halfExtents = {0.25, 1.0, 0.5};
    compound.shapes.push_back(stem);

    schema::NativeGameColliderSubShape arm;
    arm.shape = schema::NativeGameColliderSubShapeShape::Box;
    arm.position = {1.0, 2.0, 0.0};
    arm.halfExtents = {1.0, 0.25, 0.5};
    compound.shapes.push_back(arm);
  }
  lShape.authored.collider = compound;
  schema::NativeGameBody shelfBody;
  shelfBody.type = schema::NativeGameBodyType::Static;
  lShape.authored.body = shelfBody;

  // Dynamic ball dropped above the overhanging arm at x = 1.6, y = 3.5 -> should
  // land on the arm around y = 2.25 + 0.3 = 2.55, NOT fall to the floor at y = 0.3!
  auto ball = makeSphereEntity("ball", {1.6, 3.5, 0.0}, 0.3,
                               schema::NativeGameBodyType::Dynamic, 1.0);

  // Dynamic compound body with density (two 1x1x1 boxes -> total volume 2.0 m^3,
  // density 4.0 -> mass = 8.0 kg).
  RuntimeEntity3D dynCompound;
  dynCompound.authored.id = "dyn_compound";
  dynCompound.authored.transform.position = {-4.0, 2.0, 0.0};
  schema::NativeGameColliderOption2 dynCol;
  dynCol.shape = "compound";
  {
    schema::NativeGameColliderSubShape a;
    a.shape = schema::NativeGameColliderSubShapeShape::Box;
    a.position = {-0.5, 0.0, 0.0};
    a.halfExtents = {0.5, 0.5, 0.5};
    dynCol.shapes.push_back(a);

    schema::NativeGameColliderSubShape b;
    b.shape = schema::NativeGameColliderSubShapeShape::Box;
    b.position = {0.5, 0.0, 0.0};
    b.halfExtents = {0.5, 0.5, 0.5};
    dynCol.shapes.push_back(b);
  }
  dynCompound.authored.collider = dynCol;
  schema::NativeGameBody dynBody;
  dynBody.type = schema::NativeGameBodyType::Dynamic;
  dynBody.omittedFields_.set(schema::NativeGameBody::kOmitted_mass);
  dynBody.density = 4.0;
  dynBody.linearDamping = 0.0;
  dynCompound.authored.body = dynBody;

  std::vector<RuntimeEntity3D> entities = {floor, lShape, ball, dynCompound};
  PhysicsWorld world(entities, {0.0, -9.81, 0.0});

  for (int tick = 0; tick < 90; ++tick) {
    world.stepTyped({});
  }
  const auto st = world.entitiesTyped();
  const double ballY = posOf(st, "ball")[1];
  const double dynY = posOf(st, "dyn_compound")[1];
  require(ballY > 2.35 && ballY < 2.75,
          "Ball dropped above L-shape arm must rest on the compound arm");
  require(dynY > 0.35 && dynY < 0.65,
          "Dynamic compound body must rest stably on the floor");
}

void testCharacterMotorUnitAndIntegration() {
  // 1) Pure deterministic CharacterMotor::step unit tests (zero Jolt dependency).
  {
    schema::NativeGameCharacterMotor cfg;
    cfg.acceleration = 12.0;
    cfg.braking = 24.0;
    cfg.airControl = 0.25;
    cfg.maxSlopeDegrees = 35.0;
    cfg.inheritPlatformVelocity = true;

    constexpr double dt = 1.0 / 60.0;

    // Acceleration from rest.
    const auto r1 = CharacterMotor::step({0.0, 0.0, 0.0}, {1.0, 0.0, 0.0}, true,
                                         false, {0.0, 0.0, 0.0}, cfg, 6.0, 7.0,
                                         dt);
    require(std::abs(r1.velocity[0] - 0.2) < 1e-9,
            "Acceleration step must advance by accel * dt");
    require(std::abs(r1.movedDelta[0] - 0.2 * dt) < 1e-9,
            "movedDelta must equal velocity * dt");

    // Braking to rest.
    const auto rBrake = CharacterMotor::step({6.0, 0.0, 0.0}, {0.0, 0.0, 0.0},
                                             true, false, {0.0, 0.0, 0.0}, cfg,
                                             6.0, 7.0, dt);
    require(std::abs(rBrake.velocity[0] - 5.6) < 1e-9,
            "Braking step must decelerate by braking * dt");

    // Air control scales acceleration by airControl.
    const auto rAir = CharacterMotor::step({0.0, 2.0, 0.0}, {1.0, 0.0, 0.0},
                                           false, false, {0.0, 0.0, 0.0}, cfg,
                                           6.0, 7.0, dt);
    require(std::abs(rAir.velocity[0] - 0.05) < 1e-9,
            "Air control must scale horizontal acceleration by airControl");
    require(rAir.velocity[1] < 2.0, "Gravity must pull airborne character down");

    // Jump impulse on ground + platform velocity inheritance.
    const auto rJump = CharacterMotor::step({3.0, 0.5, 0.0}, {0.0, 0.0, 0.0},
                                            true, true, {3.0, 0.5, 0.0}, cfg,
                                            6.0, 7.0, dt);
    require(std::abs(rJump.velocity[0] - 3.0) < 1e-9,
            "Stationary jump on moving platform must keep horizontal platform speed");
    require(std::abs(rJump.velocity[1] - 7.5) < 1e-9,
            "Jump on rising platform with inheritPlatformVelocity adds jumpSpeed");

    // Slope walkability helper.
    require(CharacterMotor::isWalkableSlope({0.0, 1.0, 0.0}, 35.0),
            "Flat ground is walkable");
    const double rad20 = 20.0 * kPi / 180.0;
    const double rad55 = 55.0 * kPi / 180.0;
    require(CharacterMotor::isWalkableSlope(
                {std::sin(rad20), std::cos(rad20), 0.0}, 35.0),
            "20 degree slope is walkable under 35 degree limit");
    require(!CharacterMotor::isWalkableSlope(
                {std::sin(rad55), std::cos(rad55), 0.0}, 35.0),
            "55 degree slope is rejected under 35 degree limit");
  }

  // 2) Jolt integration: acceleration, braking, and air control.
  {
    auto floor = makeBoxEntity("floor", {0.0, -0.5, 0.0}, {50.0, 0.5, 50.0},
                               schema::NativeGameBodyType::Static);
    schema::NativeGameCharacterMotor motor;
    motor.acceleration = 12.0;
    motor.braking = 24.0;
    motor.airControl = 0.2;
    motor.inheritPlatformVelocity = true;

    auto player =
        makeCharacterEntity("hero", {0.0, 0.9, 0.0}, 6.0, 8.0, 45.0, motor);
    PhysicsWorld world(std::vector<RuntimeEntity3D>{floor, player});

    // Settle on ground.
    for (int i = 0; i < 10; ++i) {
      world.stepTyped({});
    }
    require(groundedOf(world.entitiesTyped(), "hero"),
            "Hero must settle grounded on floor");

    // Accelerate for 15 ticks (0.25s) -> expect ~3.0 m/s, NOT instant 6.0 m/s.
    std::map<std::string, MovementIntent> moveRight;
    moveRight["hero"].move = Vec3{1.0, 0.0, 0.0};
    for (int i = 0; i < 15; ++i) {
      world.stepTyped(moveRight);
    }
    const double vAccel = velOf(world.entitiesTyped(), "hero")[0];
    require(vAccel > 2.5 && vAccel < 3.5,
            "Motor acceleration must ramp smoothly rather than snapping to maxSpeed");

    // Reach maxSpeed after 30 more ticks.
    for (int i = 0; i < 30; ++i) {
      world.stepTyped(moveRight);
    }
    const double vMax = velOf(world.entitiesTyped(), "hero")[0];
    require(std::abs(vMax - 6.0) < 0.1,
            "Motor must reach maxSpeed under sustained input");

    // Release input -> braking decelerates smoothly to 0.
    for (int i = 0; i < 5; ++i) {
      world.stepTyped({});
    }
    const double vMidBrake = velOf(world.entitiesTyped(), "hero")[0];
    require(vMidBrake > 3.0 && vMidBrake < 5.0,
            "Motor braking must decelerate smoothly");
    for (int i = 0; i < 20; ++i) {
      world.stepTyped({});
    }
    require(std::abs(velOf(world.entitiesTyped(), "hero")[0]) < 0.05,
            "Motor braking must come to full stop");

    // Jump straight up, then steer in air for 10 ticks -> velocity change must
    // be limited by airControl (12 * 0.2 * 10/60 = 0.4 m/s).
    std::map<std::string, MovementIntent> jumpOnly;
    jumpOnly["hero"].jump = true;
    world.stepTyped(jumpOnly);
    for (int i = 0; i < 10; ++i) {
      world.stepTyped(moveRight);
    }
    const double vAir = velOf(world.entitiesTyped(), "hero")[0];
    require(vAir > 0.25 && vAir < 0.65,
            "Air control must limit horizontal acceleration while airborne");
  }

  // 3) Slope limit inside Jolt: walkable gentle ramp vs steep ramp.
  {
    const double gentleRad = 20.0 * kPi / 180.0;
    const double steepRad = 55.0 * kPi / 180.0;

    auto gentleRamp = makeBoxEntity(
        "gentle_ramp", {0.0, 0.0, 0.0}, {6.0, 0.25, 3.0},
        schema::NativeGameBodyType::Static, std::nullopt,
        quatFromAxisAngle({0.0, 0.0, 1.0}, gentleRad));

    auto steepRamp = makeBoxEntity(
        "steep_ramp", {0.0, 0.0, 10.0}, {6.0, 0.25, 3.0},
        schema::NativeGameBodyType::Static, std::nullopt,
        quatFromAxisAngle({0.0, 0.0, 1.0}, steepRad));

    schema::NativeGameCharacterMotor motor;
    motor.acceleration = 25.0;
    motor.braking = 25.0;
    motor.maxSlopeDegrees = 30.0;

    auto chGentle = makeCharacterEntity("ch_gentle", {0.0, 1.6, 0.0}, 5.0, 6.0,
                                        45.0, motor);
    auto chSteep = makeCharacterEntity("ch_steep", {0.0, 2.0, 10.0}, 5.0, 6.0,
                                       45.0, motor);

    PhysicsWorld world(std::vector<RuntimeEntity3D>{gentleRamp, steepRamp,
                                                    chGentle, chSteep});
    for (int i = 0; i < 45; ++i) {
      world.stepTyped({});
    }
    const auto st = world.entitiesTyped();
    require(groundedOf(st, "ch_gentle"),
            "Character must be grounded on 20 deg ramp under 30 deg slope limit");
    require(!groundedOf(st, "ch_steep"),
            "Character must NOT be grounded on 55 deg ramp under 30 deg slope limit");
  }

  // 4) Moving kinematic platform carrying a stationary character cleanly.
  {
    auto platform = makeBoxEntity("platform", {0.0, 0.0, 0.0}, {3.0, 0.25, 3.0},
                                  schema::NativeGameBodyType::Kinematic);
    platform.authored.body->velocity = {3.0, 0.0, 0.0};

    schema::NativeGameCharacterMotor motor;
    motor.acceleration = 20.0;
    motor.braking = 40.0;
    motor.inheritPlatformVelocity = true;

    auto rider =
        makeCharacterEntity("rider", {0.0, 1.18, 0.0}, 5.0, 6.0, 45.0, motor);

    PhysicsWorld world(std::vector<RuntimeEntity3D>{platform, rider});

    // Settle onto platform for 15 ticks, then record baseline offset.
    for (int i = 0; i < 15; ++i) {
      world.stepTyped({});
    }
    const auto baseStates = world.entitiesTyped();
    require(groundedOf(baseStates, "rider"),
            "Rider must be grounded on moving platform");
    const double basePlatX = posOf(baseStates, "platform")[0];
    const double baseRiderX = posOf(baseStates, "rider")[0];
    const double baseOffset = baseRiderX - basePlatX;

    // Step 60 more ticks (1.0 second -> platform moves +3.0 meters in X) with NO input.
    for (int i = 0; i < 60; ++i) {
      world.stepTyped({});
    }
    const auto endStates = world.entitiesTyped();
    const double endPlatX = posOf(endStates, "platform")[0];
    const double endRiderX = posOf(endStates, "rider")[0];
    require(std::abs((endPlatX - basePlatX) - 3.0) < 0.05,
            "Kinematic platform must advance by ~3.0 m in 1 second");
    require(std::abs((endRiderX - endPlatX) - baseOffset) < 0.05,
            "Stationary character with motor must ride moving platform cleanly");
    require(groundedOf(endStates, "rider"),
            "Rider must remain grounded on moving platform");
  }
}

void testHingeDoorLimitsAndMotor() {
  // 1) World-anchored hinged door with limits [0, pi/2] driven by motor.
  {
    auto door = makeBoxEntity("door", {0.5, 1.0, 0.0}, {0.5, 1.0, 0.08},
                              schema::NativeGameBodyType::Dynamic, 5.0);
    door.authored.body->angularDamping = 0.05;

    schema::NativeGameJoint3D hinge;
    hinge.id = "door_hinge";
    hinge.kind = "hinge";
    hinge.entityA = "door";
    // entityB omitted -> fixed to world; anchorB omitted -> auto world anchor at (0, 1, 0).
    hinge.anchorA = {-0.5, 0.0, 0.0};
    hinge.axisA = {0.0, 1.0, 0.0};
    hinge.omittedFields_.set(schema::NativeGameJoint3D::kOmitted_anchorB);
    hinge.omittedFields_.set(schema::NativeGameJoint3D::kOmitted_axisB);
    hinge.minAngle = 0.0;
    hinge.maxAngle = kPi * 0.5;
    hinge.motorEnabled = true;
    hinge.motorTargetVelocity = 3.0;
    hinge.maxMotorTorque = 200.0;

    std::vector<RuntimeEntity3D> entities = {door};
    std::vector<schema::NativeGameJoint3D> joints = {hinge};
    PhysicsWorld world(entities, {0.0, -9.81, 0.0}, {}, joints);

    for (int tick = 0; tick < 90; ++tick) {
      world.stepTyped({});
    }
    const auto st = world.entitiesTyped();
    const double angle = quatAngleRadians(rotOf(st, "door"));
    const Vec3 pos = posOf(st, "door");
    // Door center stays ~0.5m from hinge pivot (0, 1, 0) in XZ and does not fall!
    const double radialDist = std::hypot(pos[0], pos[2]);
    require(std::abs(pos[1] - 1.0) < 0.05,
            "Hinged door must stay anchored vertically at y=1");
    require(std::abs(radialDist - 0.5) < 0.05,
            "Hinged door center must orbit pivot at radius 0.5m");
    require(angle > kPi * 0.45 && angle < kPi * 0.55,
            "Motorized door must reach and stop at its maxAngle limit (~pi/2)");

    // Reverse motor to close door back to minAngle = 0.0.
    joints[0].motorTargetVelocity = -3.0;
    world.setJointsTyped(joints);
    for (int tick = 0; tick < 90; ++tick) {
      world.stepTyped({});
    }
    const double closedAngle =
        quatAngleRadians(rotOf(world.entitiesTyped(), "door"));
    require(closedAngle < 0.08,
            "Reversed motor must return door to minAngle limit (~0)");
  }

  // 2) Two-body hinge with off-zero limit range [0.25, 1.0].
  {
    auto frame = makeBoxEntity("frame", {-0.15, 1.0, 0.0}, {0.05, 1.0, 0.05},
                               schema::NativeGameBodyType::Static);
    auto leaf = makeBoxEntity("leaf", {0.5, 1.0, 0.0}, {0.5, 1.0, 0.08},
                              schema::NativeGameBodyType::Dynamic, 4.0);

    schema::NativeGameJoint3D hinge;
    hinge.id = "leaf_hinge";
    hinge.kind = "hinge";
    hinge.entityA = "frame";
    hinge.entityB = "leaf";
    hinge.anchorA = {0.15, 0.0, 0.0};
    hinge.anchorB = {-0.5, 0.0, 0.0};
    hinge.axisA = {0.0, 1.0, 0.0};
    hinge.axisB = {0.0, 1.0, 0.0};
    hinge.minAngle = 0.25;
    hinge.maxAngle = 1.0;
    hinge.motorEnabled = true;
    hinge.motorTargetVelocity = 4.0;
    hinge.maxMotorTorque = 200.0;

    std::vector<RuntimeEntity3D> entities = {frame, leaf};
    std::vector<schema::NativeGameJoint3D> joints = {hinge};
    PhysicsWorld world(entities, {0.0, -9.81, 0.0}, {}, joints);

    for (int tick = 0; tick < 90; ++tick) {
      world.stepTyped({});
    }
    const double angle = quatAngleRadians(rotOf(world.entitiesTyped(), "leaf"));
    require(angle > 0.9 && angle < 1.08,
            "Off-zero hinge limit [0.25, 1.0] must stop at upper limit ~1.0 rad");
  }
}

void testHingeEndpointRemovalAndRollbackDeterminism() {
  auto floor = makeBoxEntity("floor", {0.0, -0.5, 0.0}, {20.0, 0.5, 20.0},
                             schema::NativeGameBodyType::Static);
  auto frame = makeBoxEntity("frame", {-0.15, 2.0, 0.0}, {0.05, 1.0, 0.05},
                             schema::NativeGameBodyType::Static);
  auto door = makeBoxEntity("door", {0.5, 2.0, 0.0}, {0.5, 1.0, 0.08},
                            schema::NativeGameBodyType::Dynamic, 4.0);
  auto crate = makeBoxEntity("crate", {3.0, 0.5, 0.0}, {0.5, 0.5, 0.5},
                             schema::NativeGameBodyType::Dynamic, 2.0);
  crate.authored.body->velocity = {2.5, 0.0, 0.0};

  schema::NativeGameJoint3D hinge;
  hinge.id = "door_hinge";
  hinge.kind = "hinge";
  hinge.entityA = "frame";
  hinge.entityB = "door";
  hinge.anchorA = {0.15, 0.0, 0.0};
  hinge.anchorB = {-0.5, 0.0, 0.0};
  hinge.axisA = {0.0, 1.0, 0.0};
  hinge.axisB = {0.0, 1.0, 0.0};
  hinge.minAngle = -1.2;
  hinge.maxAngle = 1.2;
  hinge.motorEnabled = true;
  hinge.motorTargetVelocity = 2.0;
  hinge.maxMotorTorque = 120.0;

  std::vector<RuntimeEntity3D> fullEntities3d = {floor, frame, door, crate};
  std::vector<RuntimeEntity> fullEntities = {floor, frame, door, crate};
  std::vector<RuntimeEntity> withoutFrame = {floor, door, crate};
  std::vector<schema::NativeGameJoint3D> joints = {hinge};

  PhysicsWorld control(fullEntities3d, {0.0, -9.81, 0.0}, {}, joints);
  PhysicsWorld rolledBack(fullEntities3d, {0.0, -9.81, 0.0}, {}, joints);

  // Step both identically for 20 ticks so the door is actively swinging mid-arc.
  for (int tick = 0; tick < 20; ++tick) {
    control.stepTyped({});
    rolledBack.stepTyped({});
  }

  // Capture pre-tick snapshot before mutating/failing tick.
  const PhysicsSnapshot snap = rolledBack.snapshotTyped();

  // Simulate a failing tick that removes the hinge endpoint `frame` mid-tick
  // and steps (verifying constraint is detached BEFORE body removal).
  rolledBack.reconcileTyped(withoutFrame);
  rolledBack.stepTyped({});
  rolledBack.stepTyped({});
  // Door must now be falling freely since frame & hinge were detached.
  require(posOf(rolledBack.entitiesTyped(), "door")[1] < 1.995,
          "Detached door must fall freely once hinge endpoint is removed");

  // Rollback path A: restore entities on existing PhysicsWorld + restoreTyped(snap).
  rolledBack.reconcileTyped(fullEntities);
  rolledBack.restoreTyped(snap);

  // Rollback path B: fresh PhysicsWorld (as Session::restoreCheckpoint does) + restoreTyped(snap).
  PhysicsWorld freshRestored(fullEntities3d, {0.0, -9.81, 0.0}, {}, joints);
  freshRestored.restoreTyped(snap);

  // Advance control and both restored worlds for 25 more ticks and compare bit-for-bit!
  for (int tick = 0; tick < 25; ++tick) {
    control.stepTyped({});
    rolledBack.stepTyped({});
    freshRestored.stepTyped({});

    const auto stCtrl = control.entitiesTyped();
    const auto stRb = rolledBack.entitiesTyped();
    const auto stFresh = freshRestored.entitiesTyped();
    require(stCtrl == stRb,
            "Reconciled+restored world must match uninterrupted control bit-for-bit");
    require(stCtrl == stFresh,
            "Fresh-restored world must match uninterrupted control bit-for-bit");
    require(control.angularVelocityTyped("door") ==
                rolledBack.angularVelocityTyped("door"),
            "Door angular velocity must match control bit-for-bit after rollback");
    require(control.angularVelocityTyped("door") ==
                freshRestored.angularVelocityTyped("door"),
            "Fresh-restored door angular velocity must match control bit-for-bit");
  }

  // Verify snapshot taken AFTER clearing joints restores zero joints onto a
  // world initialized with joints.
  PhysicsWorld noJointWorld(fullEntities3d, {0.0, -9.81, 0.0}, {}, joints);
  noJointWorld.setJointsTyped({});
  const PhysicsSnapshot zeroJointSnap = noJointWorld.snapshotTyped();

  PhysicsWorld worldWithJoint(fullEntities3d, {0.0, -9.81, 0.0}, {}, joints);
  worldWithJoint.restoreTyped(zeroJointSnap);
  for (int tick = 0; tick < 15; ++tick) {
    noJointWorld.stepTyped({});
    worldWithJoint.stepTyped({});
  }
  require(noJointWorld.entitiesTyped() == worldWithJoint.entitiesTyped(),
          "Restoring 0-joint snapshot must remove joints and match control");

  // Verify corrupt framed snapshot is rejected with snapshot_error.
  PhysicsSnapshot corrupt = snap;
  auto &snap3d = std::get<PhysicsSnapshot3D>(corrupt.data);
  snap3d.joltStateBytes.resize(12); // Truncated right after magic+version.
  expectErrorCode([&] { rolledBack.restoreTyped(corrupt); }, "snapshot_error",
                  "Truncated framed snapshot must throw snapshot_error");
}

void testLegacyDefaultsUnchanged() {
  auto floor = makeBoxEntity("floor", {0.0, -0.5, 0.0}, {20.0, 0.5, 20.0},
                             schema::NativeGameBodyType::Static);
  // Legacy character without motor: horizontal velocity snaps directly to move * speed.
  auto legacyChar =
      makeCharacterEntity("legacy_char", {0.0, 0.9, 0.0}, 5.0, 6.0, 45.0,
                          std::nullopt);
  // Legacy dynamic box with omitted mass (defaults to 1.0) and omitted material/damping/ccd.
  auto legacyBox = makeBoxEntity("legacy_box", {3.0, 2.0, 0.0}, {0.5, 0.5, 0.5},
                                 schema::NativeGameBodyType::Dynamic);

  std::vector<RuntimeEntity3D> entities = {floor, legacyChar, legacyBox};
  PhysicsWorld world(entities);

  // Settle character on floor.
  for (int i = 0; i < 10; ++i) {
    world.stepTyped({});
  }
  std::map<std::string, MovementIntent> intents;
  intents["legacy_char"].move = Vec3{1.0, 0.0, 0.0};
  world.stepTyped(intents);
  const double vx = velOf(world.entitiesTyped(), "legacy_char")[0];
  require(std::abs(vx - 5.0) < 0.05,
          "Legacy character without motor must preserve instant velocity = move * speed");

  // Releasing input snaps horizontal velocity back to 0 in 1 tick.
  world.stepTyped({});
  const double vxStop = velOf(world.entitiesTyped(), "legacy_char")[0];
  require(std::abs(vxStop) < 0.05,
          "Legacy character without motor must preserve instant stop");
}

void testWorld2DMultiCharacterOpposingMovement() {
  auto make2DEntity = [](const std::string &id, double x, double y, double w,
                         double h,
                         schema::NativeGame2dEntityBody2dType type) {
    RuntimeEntity2D e;
    e.authored.id = id;
    e.authored.transform.x = x;
    e.authored.transform.y = y;
    schema::NativeGame2dEntityCollider2d col;
    col.width = w;
    col.height = h;
    e.authored.collider2d = col;
    schema::NativeGame2dEntityBody2d body;
    body.type = type;
    e.authored.body2d = body;
    return e;
  };

  auto floor = make2DEntity("floor", 0.0, -1.0, 40.0, 1.0,
                            schema::NativeGame2dEntityBody2dType::Static);
  auto p1 = make2DEntity("p1", -2.0, 0.0, 1.0, 1.0,
                         schema::NativeGame2dEntityBody2dType::Kinematic);
  auto p2 = make2DEntity("p2", 2.0, 0.0, 1.0, 1.0,
                         schema::NativeGame2dEntityBody2dType::Kinematic);
  auto idle = make2DEntity("idle", 0.0, 0.0, 1.0, 1.0,
                           schema::NativeGame2dEntityBody2dType::Kinematic);

  std::vector<RuntimeEntity> entities = {floor, p1, p2, idle};
  auto world =
      makeSpatialWorldTyped(entities, /*is2D=*/true, {0.0, -9.81}, 60.0);

  // Verify 3D-only helpers fail explicitly on World2D.
  expectErrorCode([&] { world->applyTorqueTyped("p1", {0.0, 1.0, 0.0}); },
                  "command_error", "applyTorqueTyped must throw on World2D");
  expectErrorCode(
      [&] { world->setAngularVelocityTyped("p1", {0.0, 1.0, 0.0}); },
      "command_error", "setAngularVelocityTyped must throw on World2D");
  require(!world->angularVelocityTyped("p1").has_value(),
          "angularVelocityTyped returns nullopt on World2D");
  expectErrorCode([&] { world->setJointsTyped({}); }, "command_error",
                  "setJointsTyped must throw on World2D");

  std::map<std::string, MovementIntent> intents;
  intents["p1"].move = schema::NativeGame2dVector{-4.0, 0.0};
  intents["p2"].move = schema::NativeGame2dVector{5.0, 0.0};

  for (int tick = 0; tick < 30; ++tick) {
    world->stepTyped(intents);
  }
  const auto st = world->entitiesTyped();
  const auto t1 =
      std::get<schema::NativeGame2dTransform>(findState(st, "p1").transform);
  const auto t2 =
      std::get<schema::NativeGame2dTransform>(findState(st, "p2").transform);
  const auto tIdle =
      std::get<schema::NativeGame2dTransform>(findState(st, "idle").transform);

  require(t1.x < -3.9 && t1.x > -4.1,
          "2D player 1 must move left independently by ~-2.0m");
  require(t2.x > 4.4 && t2.x < 4.6,
          "2D player 2 must move right independently by ~+2.5m");
  require(std::abs(tIdle.x) < 1e-6,
          "Uncommanded 2D actor must stay stationary in X");
}

void testValidationErrors() {
  auto floor = makeBoxEntity("floor", {0.0, -0.5, 0.0}, {10.0, 0.5, 10.0},
                             schema::NativeGameBodyType::Static);
  auto box = makeBoxEntity("box", {0.0, 1.0, 0.0}, {0.5, 0.5, 0.5},
                           schema::NativeGameBodyType::Dynamic, 1.0);
  box.authored.body->materialId = "nonexistent";
  expectErrorCode(
      [&] { PhysicsWorld w(std::vector<RuntimeEntity3D>{floor, box}); },
      "validation_error", "Unknown materialId must throw validation_error");

  box.authored.body->materialId = std::nullopt;
  schema::NativeGameJoint3D badJoint;
  badJoint.id = "bad";
  badJoint.kind = "hinge";
  badJoint.entityA = "box";
  badJoint.entityB = "box";
  expectErrorCode(
      [&] {
        PhysicsWorld w(std::vector<RuntimeEntity3D>{floor, box},
                       {0.0, -9.81, 0.0}, {},
                       std::vector<schema::NativeGameJoint3D>{badJoint});
      },
      "validation_error", "Self-referencing hinge must throw validation_error");

  badJoint.entityB = std::nullopt;
  badJoint.minAngle = 1.0;
  badJoint.maxAngle = 0.2;
  expectErrorCode(
      [&] {
        PhysicsWorld w(std::vector<RuntimeEntity3D>{floor, box},
                       {0.0, -9.81, 0.0}, {},
                       std::vector<schema::NativeGameJoint3D>{badJoint});
      },
      "validation_error", "minAngle > maxAngle must throw validation_error");
}

void testA2F1RestoreNoBodyIdAliasing() {
  schema::NativeGameCharacterMotor motor;
  motor.acceleration = 20.0;
  motor.braking = 25.0;
  motor.airControl = 0.35;
  motor.inheritPlatformVelocity = true;

  const auto floor =
      makeBoxEntity("floor", {0.0, -0.5, 0.0}, {10.0, 0.5, 10.0},
                    schema::NativeGameBodyType::Static);
  const auto hero =
      makeCharacterEntity("hero", {0.0, 0.9, 0.0}, 6.0, 7.0, 45.0, motor);

  std::vector<RuntimeEntity3D> initial{floor, hero};
  PhysicsWorld uninterrupted(initial, {0.0, -9.81, 0.0});
  for (int i = 0; i < 10; ++i) {
    uninterrupted.stepTyped({});
  }
  const auto preStates = uninterrupted.entitiesTyped();
  require(findState(preStates, "hero").grounded.value_or(false),
          "A2-F1: character must be grounded on floor before snapshot");

  const PhysicsSnapshot snap = uninterrupted.snapshotTyped();
  const auto &snap3d = std::get<PhysicsSnapshot3D>(snap.data);
  const std::uint32_t originalFloorBodyId = snap3d.bodyIds.at("floor");

  PhysicsWorld restored(initial, {0.0, -9.81, 0.0});
  restored.restoreTyped(snap);

  // Remove the floor and spawn a distant fast-moving kinematic body on both worlds.
  auto farMover =
      makeBoxEntity("far_mover", {20.0, 0.0, 0.0}, {1.0, 1.0, 1.0},
                    schema::NativeGameBodyType::Kinematic);
  farMover.authored.body->velocity = {20.0, 0.0, 0.0};

  const std::vector<RuntimeEntity> withoutFloor{RuntimeEntity{hero}};
  uninterrupted.reconcileTyped(withoutFloor);
  restored.reconcileTyped(withoutFloor);

  const std::vector<RuntimeEntity> withFarMover{RuntimeEntity{hero},
                                                RuntimeEntity{farMover}};
  uninterrupted.reconcileTyped(withFarMover);
  restored.reconcileTyped(withFarMover);

  const auto postRestoredSnap =
      std::get<PhysicsSnapshot3D>(restored.snapshotTyped().data);
  const std::uint32_t replacementBodyId =
      postRestoredSnap.bodyIds.at("far_mover");
  require(replacementBodyId != originalFloorBodyId,
          "A2-F1: restored world must not alias stale despawned floor BodyID");

  uninterrupted.stepTyped({});
  restored.stepTyped({});

  const auto sUnint = findState(uninterrupted.entitiesTyped(), "hero");
  const auto sRest = findState(restored.entitiesTyped(), "hero");
  const auto vUnint = std::get<Vec3>(*sUnint.velocity);
  const auto vRest = std::get<Vec3>(*sRest.velocity);
  const auto pUnint =
      std::get<schema::NativeGameTransform>(sUnint.transform).position;
  const auto pRest =
      std::get<schema::NativeGameTransform>(sRest.transform).position;

  require(std::abs(vRest[0]) < 1e-6 && std::abs(pRest[0]) < 1e-6,
          "A2-F1: restored character must not inherit horizontal velocity from distant body");
  require(std::abs(vRest[0] - vUnint[0]) < 1e-6 &&
              std::abs(pRest[0] - pUnint[0]) < 1e-6 &&
              std::abs(pRest[1] - pUnint[1]) < 1e-6,
          "A2-F1: restored simulation must match uninterrupted simulation exactly");
}

void testA2F4CompoundColliderContactsNoFalseExit() {
  // Compound static sensor with two overlapping child boxes spanning x=[-0.9, 0.1] and [-0.1, 0.9].
  RuntimeEntity3D sensor;
  sensor.authored.id = "compound_sensor";
  sensor.authored.transform.position = {0.0, 0.0, 0.0};
  schema::NativeGameColliderOption2 comp;
  comp.shape = "compound";
  comp.sensor = true;
  schema::NativeGameColliderSubShape leftSub;
  leftSub.shape = schema::NativeGameColliderSubShapeShape::Box;
  leftSub.position = {-0.4, 0.0, 0.0};
  leftSub.halfExtents = {0.5, 0.5, 0.5};
  schema::NativeGameColliderSubShape rightSub;
  rightSub.shape = schema::NativeGameColliderSubShapeShape::Box;
  rightSub.position = {0.4, 0.0, 0.0};
  rightSub.halfExtents = {0.5, 0.5, 0.5};
  comp.shapes = {leftSub, rightSub};
  sensor.authored.collider = comp;
  schema::NativeGameBody staticBody;
  staticBody.type = schema::NativeGameBodyType::Static;
  sensor.authored.body = staticBody;

  auto mover = makeBoxEntity("mover", {-0.5, 0.0, 0.0}, {0.2, 0.2, 0.2},
                             schema::NativeGameBodyType::Dynamic, 1.0);
  mover.authored.body->velocity = {3.0, 0.0, 0.0};

  std::vector<RuntimeEntity3D> initial{sensor, mover};
  PhysicsWorld world(initial, {0.0, 0.0, 0.0});

  auto hasContact = [](const PhysicsWorld &w) {
    for (const auto &c : w.contactsTyped()) {
      if ((c.a == "compound_sensor" && c.b == "mover") ||
          (c.a == "mover" && c.b == "compound_sensor")) {
        return true;
      }
    }
    return false;
  };

  bool entered = false;
  bool leftAfterEnter = false;
  std::optional<PhysicsSnapshot> overlapSnap;
  for (int tick = 0; tick < 20; ++tick) {
    world.stepTyped({});
    const double x = posOf(world.entitiesTyped(), "mover")[0];
    const bool touching = hasContact(world);
    if (touching) {
      entered = true;
    }
    if (entered && x > -0.1 && x < 0.7) {
      if (!touching) {
        leftAfterEnter = true;
      }
      if (!overlapSnap.has_value() && x >= -0.05 && x <= 0.1) {
        overlapSnap = world.snapshotTyped();
      }
    }
  }
  require(entered, "A2-F4: mover must enter compound sensor");
  require(!leftAfterEnter,
          "A2-F4: mover transitioning between compound subshapes must not produce false contact exit");
  require(overlapSnap.has_value(),
          "A2-F4: must capture snapshot while overlapping both compound subshapes");

  // Restore snapshot mid-overlap and verify no false exit as mover exits the first subshape.
  PhysicsWorld restored(initial, {0.0, 0.0, 0.0});
  restored.restoreTyped(*overlapSnap);
  for (int tick = 0; tick < 12; ++tick) {
    restored.stepTyped({});
    const double x = posOf(restored.entitiesTyped(), "mover")[0];
    if (x < 0.7) {
      require(hasContact(restored),
              "A2-F4: restored subshape contact state must not drop contact while still overlapping second child");
    }
  }
}

void testA2F5AsymmetricHingeRangePreserved() {
  // Asymmetric range [-0.5, 4.0] contains 0 and spans 4.5 rad (< 2*pi), exceeding +pi.
  auto makeArm = [](const std::string &id) {
    auto arm = makeBoxEntity(id, {0.5, 1.0, 0.0}, {0.5, 0.1, 0.1},
                             schema::NativeGameBodyType::Dynamic, 1.0);
    arm.authored.body->linearDamping = 0.0;
    arm.authored.body->angularDamping = 0.0;
    return arm;
  };

  schema::NativeGameJoint3D hingePos;
  hingePos.id = "asym_pos";
  hingePos.kind = "hinge";
  hingePos.entityA = "arm";
  hingePos.anchorA = {-0.5, 0.0, 0.0};
  hingePos.anchorB = {0.0, 1.0, 0.0};
  hingePos.axisA = {0.0, 1.0, 0.0};
  hingePos.axisB = {0.0, 1.0, 0.0};
  hingePos.minAngle = -0.5;
  hingePos.maxAngle = 4.0;
  hingePos.motorEnabled = true;
  hingePos.motorTargetVelocity = 3.0;
  hingePos.maxMotorTorque = 200.0;

  std::vector<RuntimeEntity3D> entities{makeArm("arm")};
  PhysicsWorld world(entities, {0.0, 0.0, 0.0}, {},
                     std::vector<schema::NativeGameJoint3D>{hingePos});

  double unwrappedYaw = 0.0;
  double prevYaw = 0.0;
  for (int tick = 0; tick < 180; ++tick) {
    world.stepTyped({});
    const double curYaw = yawFromQuat(rotOf(world.entitiesTyped(), "arm"));
    double delta = curYaw - prevYaw;
    while (delta > kPi) {
      delta -= 2.0 * kPi;
    }
    while (delta < -kPi) {
      delta += 2.0 * kPi;
    }
    unwrappedYaw += delta;
    prevYaw = curYaw;
  }
  // Jolt measures hinge angle of body2 (world) relative to body1 (arm), so hingeAngle = -yaw(arm).
  // Must travel past pi (3.14159) and stop near +4.0 rad (not silently clamped at pi).
  const double hingeAnglePos = -unwrappedYaw;
  require(hingeAnglePos > 3.7 && hingeAnglePos < 4.15,
          "A2-F5: asymmetric hinge [-0.5, 4.0] must travel past pi to ~4.0 rad (got " +
              std::to_string(hingeAnglePos) + ")");

  // Drive in reverse and confirm lower limit stops near -0.5 rad.
  schema::NativeGameJoint3D hingeNeg = hingePos;
  hingeNeg.motorTargetVelocity = -3.0;
  PhysicsWorld worldNeg(entities, {0.0, 0.0, 0.0}, {},
                        std::vector<schema::NativeGameJoint3D>{hingeNeg});
  double unwrappedNegYaw = 0.0;
  double prevNegYaw = 0.0;
  for (int tick = 0; tick < 90; ++tick) {
    worldNeg.stepTyped({});
    const double curYaw = yawFromQuat(rotOf(worldNeg.entitiesTyped(), "arm"));
    double delta = curYaw - prevNegYaw;
    while (delta > kPi) {
      delta -= 2.0 * kPi;
    }
    while (delta < -kPi) {
      delta += 2.0 * kPi;
    }
    unwrappedNegYaw += delta;
    prevNegYaw = curYaw;
  }
  const double hingeAngleNeg = -unwrappedNegYaw;
  require(hingeAngleNeg < -0.4 && hingeAngleNeg > -0.65,
          "A2-F5: asymmetric hinge [-0.5, 4.0] lower limit must stop near -0.5 rad (got " +
              std::to_string(hingeAngleNeg) + ")");
}

void runInteractivePlaygroundBenchmark() {
  schema::NativeGamePhysicsMaterial rubber;
  rubber.id = "rubber";
  rubber.friction = 0.8;
  rubber.restitution = 0.8;

  schema::NativeGamePhysicsMaterial wood;
  wood.id = "wood";
  wood.friction = 0.5;
  wood.restitution = 0.1;

  schema::NativeGamePhysicsMaterial ice;
  ice.id = "ice";
  ice.friction = 0.04;
  ice.restitution = 0.05;

  const std::vector<schema::NativeGamePhysicsMaterial> materials = {
      rubber, wood, ice};

  std::vector<RuntimeEntity3D> entities;
  entities.push_back(makeBoxEntity("ground", {0.0, -0.5, 0.0},
                                   {40.0, 0.5, 40.0},
                                   schema::NativeGameBodyType::Static));
  // Ramp
  entities.push_back(makeBoxEntity(
      "ramp", {-6.0, 0.5, 0.0}, {3.0, 0.2, 2.0},
      schema::NativeGameBodyType::Static, std::nullopt,
      quatFromAxisAngle({0.0, 0.0, 1.0}, 18.0 * kPi / 180.0)));
  // Moving platform
  auto platform = makeBoxEntity("platform", {0.0, 0.3, -6.0}, {2.5, 0.25, 2.5},
                                schema::NativeGameBodyType::Kinematic);
  platform.authored.body->velocity = {2.0, 0.0, 0.0};
  entities.push_back(platform);

  // Hinged door
  entities.push_back(makeBoxEntity("door_frame", {5.85, 1.1, 0.0},
                                   {0.05, 1.0, 0.05},
                                   schema::NativeGameBodyType::Static));
  entities.push_back(makeBoxEntity("door_leaf", {6.5, 1.1, 0.0},
                                   {0.5, 1.0, 0.08},
                                   schema::NativeGameBodyType::Dynamic, 4.0));

  // 8 dynamic crates + 6 spheres across materials
  for (int i = 0; i < 8; ++i) {
    auto crate = makeBoxEntity("crate_" + std::to_string(i),
                               {-3.0 + static_cast<double>(i % 4) * 1.4,
                                0.6 + static_cast<double>(i / 4) * 1.1, 4.0},
                               {0.45, 0.45, 0.45},
                               schema::NativeGameBodyType::Dynamic, std::nullopt);
    crate.authored.body->materialId = (i % 2 == 0) ? "wood" : "ice";
    crate.authored.body->density = 1.5;
    entities.push_back(crate);
  }
  for (int i = 0; i < 6; ++i) {
    auto ball = makeSphereEntity("sphere_" + std::to_string(i),
                                 {-4.0 + static_cast<double>(i) * 1.5, 2.5,
                                  -2.0},
                                 0.35, schema::NativeGameBodyType::Dynamic, 1.2);
    ball.authored.body->materialId = "rubber";
    ball.authored.body->ccd = (i == 0);
    entities.push_back(ball);
  }

  // 2 compound bodies
  for (int i = 0; i < 2; ++i) {
    RuntimeEntity3D comp;
    comp.authored.id = "compound_" + std::to_string(i);
    comp.authored.transform.position = {3.0 + static_cast<double>(i) * 2.0, 1.5,
                                        -3.0};
    schema::NativeGameColliderOption2 c;
    c.shape = "compound";
    schema::NativeGameColliderSubShape s1;
    s1.shape = schema::NativeGameColliderSubShapeShape::Box;
    s1.position = {0.0, 0.0, 0.0};
    s1.halfExtents = {0.5, 0.25, 0.5};
    schema::NativeGameColliderSubShape s2;
    s2.shape = schema::NativeGameColliderSubShapeShape::Box;
    s2.position = {0.4, 0.5, 0.0};
    s2.halfExtents = {0.2, 0.4, 0.4};
    c.shapes = {s1, s2};
    comp.authored.collider = c;
    schema::NativeGameBody b;
    b.type = schema::NativeGameBodyType::Dynamic;
    b.mass = 3.0;
    comp.authored.body = b;
    entities.push_back(comp);
  }

  // 4 players with CharacterMotor
  schema::NativeGameCharacterMotor motor;
  motor.acceleration = 20.0;
  motor.braking = 25.0;
  motor.airControl = 0.35;
  motor.maxSlopeDegrees = 45.0;
  motor.inheritPlatformVelocity = true;
  for (int i = 0; i < 4; ++i) {
    entities.push_back(makeCharacterEntity(
        "player_" + std::to_string(i),
        {-2.0 + static_cast<double>(i) * 1.4, 1.1, -6.0 + static_cast<double>(i % 2) * 4.0},
        6.0, 7.0, 45.0, motor));
  }

  schema::NativeGameJoint3D doorHinge;
  doorHinge.id = "playground_door";
  doorHinge.kind = "hinge";
  doorHinge.entityA = "door_frame";
  doorHinge.entityB = "door_leaf";
  doorHinge.anchorA = {0.15, 0.0, 0.0};
  doorHinge.anchorB = {-0.5, 0.0, 0.0};
  doorHinge.axisA = {0.0, 1.0, 0.0};
  doorHinge.axisB = {0.0, 1.0, 0.0};
  doorHinge.minAngle = -1.4;
  doorHinge.maxAngle = 1.4;
  doorHinge.motorEnabled = true;
  doorHinge.motorTargetVelocity = 1.5;
  doorHinge.maxMotorTorque = 80.0;

  PhysicsWorld world(entities, {0.0, -9.81, 0.0}, materials,
                     std::vector<schema::NativeGameJoint3D>{doorHinge});

  constexpr int kWarmupTicks = 30;
  constexpr int kBenchTicks = 600;
  std::vector<double> samplesMs;
  samplesMs.reserve(kBenchTicks);

  for (int tick = 0; tick < kWarmupTicks + kBenchTicks; ++tick) {
    // Oscillate kinematic platform back and forth smoothly.
    if (tick % 120 == 60) {
      schema::NativeGameScriptCommandSetVelocity cmd;
      cmd.kind = "setVelocity";
      cmd.entityId = "platform";
      cmd.velocity = {-2.0, 0.0, 0.0};
      world.commandTyped(cmd);
    } else if (tick % 120 == 0 && tick > 0) {
      schema::NativeGameScriptCommandSetVelocity cmd;
      cmd.kind = "setVelocity";
      cmd.entityId = "platform";
      cmd.velocity = {2.0, 0.0, 0.0};
      world.commandTyped(cmd);
    }

    std::map<std::string, MovementIntent> intents;
    const double angle = static_cast<double>(tick) * 0.05;
    intents["player_0"].move = Vec3{0.0, 0.0, 0.0}; // Stationary rider on platform
    intents["player_1"].move = Vec3{std::cos(angle), 0.0, std::sin(angle)};
    intents["player_2"].move = Vec3{-std::sin(angle), 0.0, std::cos(angle)};
    intents["player_2"].jump = (tick % 90 == 0);
    intents["player_3"].move = Vec3{0.6, 0.0, -0.4};

    const auto t0 = std::chrono::steady_clock::now();
    world.stepTyped(intents);
    const auto t1 = std::chrono::steady_clock::now();
    if (tick >= kWarmupTicks) {
      const double ms =
          std::chrono::duration<double, std::milli>(t1 - t0).count();
      samplesMs.push_back(ms);
    }
  }

  std::sort(samplesMs.begin(), samplesMs.end());
  auto percentile = [&](double p) {
    const auto idx = static_cast<std::size_t>(
        std::clamp(p * static_cast<double>(samplesMs.size() - 1), 0.0,
                   static_cast<double>(samplesMs.size() - 1)));
    return samplesMs[idx];
  };
  double sum = 0.0;
  for (double v : samplesMs) {
    sum += v;
  }
  const double avg = sum / static_cast<double>(samplesMs.size());
  std::cout << std::fixed << std::setprecision(4)
            << "[benchmark] playground (crates=8, spheres=6, compound=2, ramp=1, "
               "platform=1, hinge=1, chars=4, ticks="
            << kBenchTicks << "): avg=" << avg << "ms p50=" << percentile(0.50)
            << "ms p95=" << percentile(0.95) << "ms p99=" << percentile(0.99)
            << "ms max=" << samplesMs.back() << "ms\n";
}

} // namespace

int main() {
  try {
    testMaterialsReboundAndFriction();
    testDampingAndDensityVsExplicitMass();
    testSpinningBoxAndTorque();
    testCcdFastSphereVsThinWall();
    testCompoundColliderShape();
    testCharacterMotorUnitAndIntegration();
    testHingeDoorLimitsAndMotor();
    testHingeEndpointRemovalAndRollbackDeterminism();
    testLegacyDefaultsUnchanged();
    testWorld2DMultiCharacterOpposingMovement();
    testValidationErrors();
    testA2F1RestoreNoBodyIdAliasing();
    testA2F4CompoundColliderContactsNoFalseExit();
    testA2F5AsymmetricHingeRangePreserved();
    runInteractivePlaygroundBenchmark();
    std::cout << "PhysicsExpansionTest: all checks passed.\n";
    return 0;
  } catch (const std::exception &ex) {
    std::cerr << "PhysicsExpansionTest FAILED: " << ex.what() << "\n";
    return 1;
  }
}
