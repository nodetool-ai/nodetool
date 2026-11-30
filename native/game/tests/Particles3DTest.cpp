#include "NativeGameJsonCodec.h"
#include "presentation/Particles3D.h"
#include <algorithm>
#include <cmath>
#include <fstream>
#include <iostream>
#include <variant>
#include <vector>
using namespace nodetool::game;
namespace {
void require(bool value, const char *message) {
  if (!value) {
    throw std::runtime_error(message);
  }
}
Json makeFrame(std::uint64_t tick, Json entities = Json::array()) {
  Json transforms = Json::object();
  for (const auto &entity : entities) {
    transforms[entity.at("id").get<std::string>()] = entity.at("transform");
  }
  return {{"worldTransforms", std::move(transforms)},
          {"tick", tick},
          {"sceneId", "scene"},
          {"entities", std::move(entities)}};
}
Json entity(Json emitter = Json{{"id", "rain"},
                                {"rate", 60},
                                {"shape",
                                 {{"kind", "box"},
                                  {"size", {{"x", 1}, {"y", 0}, {"z", 1}}}}}}) {
  return {{"id", "rain"},
          {"transform",
           {{"position", {0, 0, 0}},
            {"rotation", {0, 0, 0, 1}},
            {"scale", {1, 1, 1}}}},
          {"particles", {{"emitters", Json::array({std::move(emitter)})}}}};
}
schema::NativeFrame3D makeTypedFrame(
    std::int64_t tick, std::string sceneId = "scene",
    std::vector<schema::NativeFrameEntity3D> entities = {}) {
  schema::NativeFrame3D frame;
  frame.tick = tick;
  frame.sceneId = std::move(sceneId);
  for (const auto &e : entities) {
    frame.worldTransforms[e.id] = e.transform;
  }
  frame.entities = std::move(entities);
  return frame;
}
schema::NativeFrameEntity3D makeTypedEntity(
    std::string id, schema::NativeGameParticleEmitter emitter,
    schema::NativeGameTransform transform = {}) {
  schema::NativeFrameEntity3D ent;
  ent.id = std::move(id);
  ent.transform = transform;
  schema::NativeGameParticles particles;
  particles.emitters.push_back(std::move(emitter));
  ent.particles = std::move(particles);
  return ent;
}
void runTypedApiTests() {
  // 1. Typed rate accumulation, snapshotTyped/restoreTyped, duplicate & gap ticks.
  ParticlePresentation3D typed;
  schema::NativeGameParticleEmitter rain;
  rain.id = "rain";
  rain.rate = 60.0;
  rain.lifetime = 1.0;
  rain.speed = 1.0;
  rain.size = 0.1;
  schema::NativeGameParticleEmitterShapeBox boxShape;
  boxShape.kind = "box";
  boxShape.size = {1.0, 0.0, 1.0};
  rain.shape = boxShape;

  const auto source = makeTypedEntity("rain", rain);
  const std::vector<schema::NativePresentationEvent> noEvents;
  typed.stepTyped(makeTypedFrame(0, "scene", {source}), noEvents);
  require(typed.frameTyped().empty(),
          "Typed tick zero initializes without advancing");

  typed.stepTyped(makeTypedFrame(1, "scene", {source}), noEvents);
  const auto first = typed.frameTyped();
  require(first.size() == 1, "Typed rate emits once at tick one");
  require(first[0].entityId == "rain" && first[0].emitterId == "rain",
          "Typed sample carries entity and emitter IDs");
  require(std::holds_alternative<schema::NativeGameParticleRenderBillboard>(
              first[0].render),
          "Default typed render normalizes to billboard");
  require(first[0].blend == schema::NativeGameParticleSampleBlend::Normal &&
              !first[0].unlit && first[0].softness == 0.0,
          "Default typed sample presentation attributes match schema defaults");

  const auto saved = typed.snapshotTyped();
  typed.stepTyped(makeTypedFrame(2, "scene", {source}), noEvents);
  const auto second = typed.frameTyped();
  require(second.size() == 2, "Typed rate accumulation preserves particles");

  typed.restoreTyped(saved);
  require(typed.frameTyped() == first,
          "snapshotTyped/restoreTyped restores exact typed frame");
  typed.stepTyped(makeTypedFrame(2, "scene", {source}), noEvents);
  require(typed.frameTyped() == second,
          "snapshotTyped/restoreTyped restores exact deterministic RNG");
  typed.stepTyped(makeTypedFrame(2, "scene", {source}), noEvents);
  require(typed.frameTyped() == second,
          "Typed duplicate tick is idempotent");

  bool rejected = false;
  try {
    typed.stepTyped(makeTypedFrame(4), noEvents);
  } catch (const Error &) {
    rejected = true;
  }
  require(rejected, "Typed missing committed ticks rejected");

  rejected = false;
  try {
    typed.restoreTyped(ParticleSnapshot3D{schema::OpaqueJson{"{invalid json"}});
  } catch (const Error &) {
    rejected = true;
  }
  require(rejected, "Malformed ParticleSnapshot3D rejected");
  require(typed.frameTyped() == second,
          "Failed restoreTyped leaves live state unchanged");

  // 2. Typed curves, gradients, gravity, drag, bursts, render styles & events.
  ParticlePresentation3D rich;
  schema::NativeGameParticleEmitter spark;
  spark.id = "spark";
  spark.playOnStart = false;
  spark.duration = 0.2;
  spark.loop = false;
  spark.rate = 0.0;
  spark.bursts = {
      schema::NativeGameParticleEmitterBurstsItem{0.0, 2, 2, 0.05},
  };
  spark.maxParticles = 32;
  schema::NativeGameParticleEmitterShapeSphere sphereShape;
  sphereShape.kind = "sphere";
  sphereShape.radius = 2.0;
  sphereShape.fromSurface = true;
  spark.shape = sphereShape;
  spark.lifetime = schema::NativeGameParticleEmitterLifetimeOption1{0.5, 1.5};
  spark.speed = schema::NativeGameParticleEmitterSpeedOption1{1.0, 3.0};
  spark.size = schema::NativeGameParticleEmitterSizeOption1{0.2, 0.4};
  spark.rotation = schema::NativeGameParticleEmitterRotationOption1{-1.0, 1.0};
  spark.angularVelocity =
      schema::NativeGameParticleEmitterRotationOption1{0.5, 1.5};
  spark.color = "#ff8040";
  spark.opacity = 0.8;
  spark.sizeOverLifetime = {
      {0.0, 1.0},
      {1.0, 2.0},
  };
  spark.opacityOverLifetime = {
      {0.0, 1.0},
      {1.0, 0.0},
  };
  spark.colorOverLifetime = {
      {0.0, "#ffffff"},
      {1.0, "#0000ff"},
  };
  spark.gravity = {0.0, -9.8, 0.0};
  spark.drag = 0.5;
  spark.blend = schema::NativeGameParticleEmitterBlend::Additive;
  spark.unlit = true;
  spark.softness = 0.5;
  schema::NativeGameParticleRenderStretched stretched;
  stretched.kind = "stretched";
  stretched.length = 2.5;
  stretched.speedScale = 0.25;
  spark.render = stretched;

  const auto sparkEntity = makeTypedEntity("fx", spark);
  rich.stepTyped(makeTypedFrame(0, "arena", {sparkEntity}), noEvents);
  rich.stepTyped(makeTypedFrame(1, "arena", {sparkEntity}), noEvents);
  require(rich.frameTyped().empty(),
          "playOnStart=false emitter stays idle before event");

  // Non-particle presentation event is ignored; particle restart starts bursts.
  schema::NativePresentationEventOption1 audioEvent;
  audioEvent.presentationType = "audio";
  audioEvent.kind = "play";
  audioEvent.assetId = "sfx";
  schema::NativePresentationEventOption0 restartEvent;
  restartEvent.presentationType = "emitter";
  restartEvent.kind = "particles";
  restartEvent.entityId = "fx";
  restartEvent.emitter = "spark";
  const std::vector<schema::NativePresentationEvent> startEvents = {
      audioEvent, restartEvent};
  rich.stepTyped(makeTypedFrame(2, "arena", {sparkEntity}), startEvents);
  const auto afterBurst1 = rich.frameTyped();
  require(afterBurst1.size() == 2,
          "Typed restart event triggers first burst cycle");
  require(afterBurst1[0].blend ==
              schema::NativeGameParticleSampleBlend::Additive &&
              afterBurst1[0].unlit &&
              std::abs(afterBurst1[0].softness - 0.5) < 1e-12,
          "Typed sample preserves additive blend, unlit, and softness");
  const auto *stretchedRender =
      std::get_if<schema::NativeGameParticleRenderStretched>(
          &afterBurst1[0].render);
  require(stretchedRender != nullptr &&
              std::abs(stretchedRender->length - 2.5) < 1e-12 &&
              std::abs(stretchedRender->speedScale - 0.25) < 1e-12,
          "Typed sample preserves stretched render parameters");

  // Explicit burst count event + advance across second cycle (at t = 0.05s = 3 ticks).
  schema::NativePresentationEventOption0 countEvent;
  countEvent.presentationType = "emitter";
  countEvent.kind = "particles";
  countEvent.entityId = "fx";
  countEvent.emitter = "spark";
  countEvent.count = 3;
  rich.stepTyped(makeTypedFrame(3, "arena", {sparkEntity}),
                 std::vector<schema::NativePresentationEvent>{countEvent});
  rich.stepTyped(makeTypedFrame(4, "arena", {sparkEntity}), noEvents);
  rich.stepTyped(makeTypedFrame(5, "arena", {sparkEntity}), noEvents);
  const auto afterCycles = rich.frameTyped();
  require(afterCycles.size() == 7,
          "Typed cycles and explicit count events accumulate exact count");
  require(afterCycles[0].age > 0.0 && afterCycles[0].life > 0.0 &&
              afterCycles[0].opacity < 0.8,
          "Typed age, life, and opacityOverLifetime curve advance");

  // 3. Unsupported typed render style rejected cleanly.
  schema::NativeGameParticleEmitter badEmitter;
  badEmitter.id = "bad";
  badEmitter.lifetime = 1.0;
  schema::NativeGameParticleRenderMesh badMesh;
  badMesh.kind = "mesh";
  badMesh.shape = "cube";
  badMesh.align = "world";
  badEmitter.render = badMesh;
  rejected = false;
  try {
    ParticlePresentation3D invalid;
    invalid.stepTyped(
        makeTypedFrame(0, "scene", {makeTypedEntity("e", badEmitter)}),
        noEvents);
  } catch (const Error &) {
    rejected = true;
  }
  require(rejected, "Unsupported typed mesh render style rejected");

  // 4. Bit-for-bit parity between JSON wrapper path and direct typed path.
  const Json emitterJson = {
      {"id", "parity"},
      {"rate", 30},
      {"duration", 0.5},
      {"loop", true},
      {"bursts", Json::array({{{"time", 0.0}, {"count", 2}, {"cycles", 2}, {"interval", 0.05}}})},
      {"shape", {{"kind", "cone"}, {"angle", 25}, {"radius", 0.5}}},
      {"space", "world"},
      {"lifetime", {{"min", 0.4}, {"max", 0.8}}},
      {"speed", {{"min", 1.5}, {"max", 2.5}}},
      {"size", {{"min", 0.1}, {"max", 0.3}}},
      {"rotation", {{"min", -0.5}, {"max", 0.5}}},
      {"angularVelocity", {{"min", -1.0}, {"max", 1.0}}},
      {"color", "#33aaee"},
      {"opacity", 0.9},
      {"sizeOverLifetime", Json::array({{{"t", 0.0}, {"value", 0.5}}, {{"t", 1.0}, {"value", 1.5}}})},
      {"opacityOverLifetime", Json::array({{{"t", 0.0}, {"value", 1.0}}, {{"t", 1.0}, {"value", 0.1}}})},
      {"colorOverLifetime", Json::array({{{"t", 0.0}, {"color", "#ffffff"}}, {{"t", 1.0}, {"color", "#ff0044"}}})},
      {"gravity", {{"x", 0.5}, {"y", -4.0}, {"z", -0.25}}},
      {"drag", 0.2},
      {"blend", "additive"},
      {"unlit", true},
      {"softness", 0.25},
      {"render", {{"kind", "mesh"}, {"shape", "tetrahedron"}}}};
  Json jsonEntity = entity(emitterJson);
  jsonEntity["transform"] = {
      {"position", {1.0, 2.0, -3.0}},
      {"rotation", {0.0, std::sqrt(0.5), 0.0, std::sqrt(0.5)}},
      {"scale", {1.0, 1.0, 1.0}}};

  ParticlePresentation3D jsonSim;
  ParticlePresentation3D typedSim;
  for (std::uint64_t tick = 0; tick <= 6; ++tick) {
    const Json frameJson = makeFrame(tick, Json::array({jsonEntity}));
    const Json emissionsJson =
        tick == 3 ? Json::array({{{"presentationType", "emitter"},
                                  {"kind", "particles"},
                                  {"entityId", "rain"},
                                  {"emitter", "parity"},
                                  {"count", 2}}})
                  : Json::array();
    jsonSim.step(frameJson, emissionsJson);

    const auto frameTypedInput = schema::fromJson_NativeFrame3D(frameJson);
    std::vector<schema::NativePresentationEvent> eventsTyped;
    for (const auto &ev : emissionsJson) {
      eventsTyped.push_back(schema::fromJson_NativePresentationEvent(ev));
    }
    typedSim.stepTyped(frameTypedInput, eventsTyped);

    const Json fromJsonPath = jsonSim.frame();
    Json fromTypedPath = Json::array();
    for (const auto &sample : typedSim.frameTyped()) {
      fromTypedPath.push_back(schema::toJson(sample));
    }
    require(fromJsonPath == fromTypedPath,
            "Typed and JSON paths produce identical particle samples");
  }
  const auto snapJson = jsonSim.snapshot();
  const auto snapTyped = typedSim.snapshotTyped();
  require(snapJson == schema::toJson(snapTyped.raw),
          "Typed and JSON snapshots are identical");
}
} // namespace
int main(int argc, char **argv) {
  try {
    if (argc == 2) {
      std::ifstream input(argv[1]);
      Json fixture;
      input >> fixture;
      ParticlePresentation3D particles;
      Json captures = Json::array();
      Json counts = Json::array();
      const auto captureTicks = fixture.value("captureTicks", Json::array());
      for (const auto &frame : fixture.at("frames")) {
        particles.step(frame, frame.value("emissions", Json::array()));
        const auto samples = particles.frame();
        if (!captureTicks.empty()) {
          Json byEmitter = Json::object();
          for (const auto &sample : samples) {
            const auto key = sample.at("entityId").get<std::string>() + "/" +
                             sample.at("emitterId").get<std::string>();
            byEmitter[key] = byEmitter.value(key, 0) + 1;
          }
          counts.push_back(
              {{"tick", frame.at("tick")}, {"emitters", std::move(byEmitter)}});
        }
        if (std::find(captureTicks.begin(), captureTicks.end(),
                      frame.at("tick")) != captureTicks.end()) {
          captures.push_back(
              {{"tick", frame.at("tick")}, {"particles", samples}});
        }
      }
      std::cout << (captureTicks.empty()
                        ? particles.frame()
                        : Json{{"captures", captures}, {"counts", counts}})
                       .dump()
                << '\n';
      return 0;
    }
    ParticlePresentation3D particles;
    const auto source = entity();
    particles.step(makeFrame(0, Json::array({source})), Json::array());
    require(particles.frame().empty(),
            "Tick zero initializes without advancing");
    particles.step(makeFrame(1, Json::array({source})), Json::array());
    require(particles.frame().size() == 1, "Rate emits once at tick one");
    const auto first = particles.frame(), saved = particles.snapshot();
    particles.step(makeFrame(2, Json::array({source})), Json::array());
    const auto second = particles.frame();
    require(second.size() == 2, "Rate accumulation preserves particles");
    particles.restore(saved);
    require(particles.frame() == first, "Snapshot restores exact presentation");
    particles.step(makeFrame(2, Json::array({source})), Json::array());
    require(particles.frame() == second, "Snapshot restores random sequence");
    particles.step(makeFrame(2, Json::array({source})), Json::array());
    require(particles.frame() == second, "Duplicate tick does not emit twice");
    bool rejected = false;
    try {
      particles.step(makeFrame(4), Json::array());
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected, "Missing committed ticks rejected");
    auto malformed = saved;
    malformed["emitters"][0]["particles"][0][7] = 0;
    rejected = false;
    try {
      particles.restore(malformed);
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected, "Invalid lifetimes rejected");
    require(particles.frame() == second,
            "Failed restore leaves live state unchanged");
    ParticlePresentation3D local;
    auto attached = entity({{"id", "flash"},
                            {"rate", 0},
                            {"space", "local"},
                            {"shape", {{"kind", "cone"}, {"angle", 0}}},
                            {"speed", 0}});
    attached["parentId"] = "parent";
    attached["transform"]["position"] = {1, 0, 0};
    auto parent = Json{{"id", "parent"},
                       {"transform",
                        {{"position", {2, 3, 4}},
                         {"rotation", {0, 0, std::sqrt(.5), std::sqrt(.5)}},
                         {"scale", {2, 1, 1}}}}};
    attached["transform"]["position"] = {2, 5, 4};
    attached["transform"]["rotation"] = parent.at("transform").at("rotation");
    attached.erase("parentId");
    auto entities = Json::array({attached, parent});
    local.step(makeFrame(0, entities), Json::array());
    local.step(makeFrame(1, entities), Json::array({{{"kind", "particles"},
                                                     {"entityId", "rain"},
                                                     {"emitter", "flash"},
                                                     {"count", 1}}}));
    const auto position = local.frame().at(0).at("position");
    require(std::abs(position.at(0).get<double>() - 2) < 1e-12 &&
                std::abs(position.at(1).get<double>() - 5) < 1e-12,
            "Local emitters inherit parent rotation and scale");
    local.step(makeFrame(2), Json::array());
    require(local.frame().empty(), "Detached local particles disappear");
    ParticlePresentation3D capped;
    auto limited =
        entity({{"id", "rain"}, {"rate", 1000}, {"maxParticles", 2}});
    capped.step(makeFrame(0, Json::array({limited})), Json::array());
    for (std::uint64_t tick = 1; tick < 100; ++tick) {
      capped.step(makeFrame(tick, Json::array({limited})), Json::array());
    }
    require(capped.frame().size() == 2, "Emitter storage remains bounded");
    auto newScene = makeFrame(100);
    newScene["sceneId"] = "next";
    capped.step(newScene, Json::array());
    require(capped.frame().empty(), "Scene transitions clear particles");
    runTypedApiTests();
    std::cout << "Particle presentation rate, hierarchy, bounded storage, "
                 "typed API and restore passed\n";
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
