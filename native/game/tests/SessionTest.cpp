#include "core/Session.h"
#include "NativeGameJsonCodec.h"
#include <cmath>
#include <functional>
#include <iostream>
using namespace nodetool::game;
namespace {
void require(bool test, const char *message) {
  if (!test) {
    throw std::runtime_error(message);
  }
}
Json entity(std::string id, Json position = Json::array({0, 0, 0})) {
  return {{"id", id}, {"transform", {{"position", position}}}};
}
Json document(Json entities = Json::array(), Json scripts = Json::array()) {
  return {{"schemaVersion", 4},
          {"engine", "native-cpp-1"},
          {"dimension", "3d"},
          {"id", "test"},
          {"title", "Session"},
          {"initialSceneId", "scene"},
          {"scenes", Json::array({{{"id", "scene"}, {"entities", entities}}})},
          {"scripts", scripts}};
}
Json scripted(std::string source, Json extra = Json::object()) {
  auto e = entity("player");
  e["behaviors"] = Json::array({{{"id", "update"}, {"scriptId", "script"}}});
  for (auto it = extra.begin(); it != extra.end(); ++it) {
    e[it.key()] = it.value();
  }
  return document(Json::array({e}),
                  Json::array({{{"id", "script"}, {"language", "luau"}, {"source", source}}}));
}
Json dynamic(std::string id, Json position) {
  auto e = entity(id, position);
  e["body"] = {{"type", "dynamic"}, {"velocity", {1, 0, 0}}};
  e["collider"] = {{"shape", "sphere"}, {"radius", .5}};
  return e;
}
Json ground() {
  auto e = entity("floor", {0, -.5, 0});
  e["collider"] = {{"shape", "box"}, {"halfExtents", {10, .5, 10}}};
  return e;
}
void expectError(const std::function<void()> &f) {
  bool failed = false;
  try {
    f();
  } catch (const std::exception &) {
    failed = true;
  }
  require(failed, "Expected operation to fail");
}
} // namespace
int main() {
  int caseIndex = 0;
  try {
    for (const bool transition : {false, true}) {
      auto doc = scripted(
          std::string("return function(ctx) return { state = { calls = (ctx.state.calls or 0) + 1, "
                      "random = ctx.random() }, commands = { { kind = 'score', amount = 1 }, ") +
          (transition ? "{ kind = 'transition', sceneId = 'next' }" : "{ kind = 'despawn' }") +
          " } } end");
      doc["scenes"].push_back({{"id", "next"}, {"entities", Json::array()}});
      Session function(doc);
      const auto checkpoint = function.snapshot();
      const auto first = function.step();
      require(first.at("score") == 1 && function.step().at("score") == 1,
              "Function updates do not run during destruction");
      const auto completed = function.snapshot();
      function.restore(checkpoint);
      function.step();
      function.step();
      const auto replayed = function.snapshot();
      for (const auto *field :
           {"tick", "rngState", "states", "timers", "started", "entities", "removed", "score"}) {
        require(replayed.at(field) == completed.at(field),
                "Function destruction preserves transaction and RNG replay");
      }
    }
    for (const bool despawn : {false, true}) {
      auto doc = scripted(
          std::string("return { onStart = function(ctx) ctx.state.payload = 'retained'; ") +
          (despawn ? "ctx.command({ kind = 'despawn' }); " : "") +
          "ctx.command({ kind = 'transition', sceneId = 'next' }) end, "
          "onDestroy = function(ctx) if ctx.state.payload ~= 'retained' then error('lost state') "
          "end; "
          "ctx.command({ kind = 'score', amount = 7 }) end }");
      doc["scenes"].push_back({{"id", "next"}, {"entities", Json::array()}});
      Session transition(doc);
      const auto checkpoint = transition.snapshot();
      require(transition.step().at("score") == 7,
              "Outgoing scene destruction runs with preserved state");
      require(transition.step().at("score") == 7, "Despawn plus transition destroys exactly once");
      transition.restore(checkpoint);
      require(transition.step().at("score") == 7, "Outgoing destruction replays from checkpoint");
    }
    {
      auto doc = scripted("return { onStart = function(ctx) ctx.state.payload = 'staged'; "
                          "ctx.command({ kind = 'transition', sceneId = 'next' }) end, "
                          "onDestroy = function(ctx) ctx.command({ kind = 'health', entityId = "
                          "'missing', amount = 1 }) end }");
      doc["scenes"].push_back({{"id", "next"}, {"entities", Json::array()}});
      Session transition(doc);
      const auto checkpoint = transition.snapshot();
      expectError([&] { transition.step(); });
      require(transition.snapshot() == checkpoint,
              "Failed outgoing destruction rolls back entire transition");
    }
    {
      auto controller = entity("controller");
      controller["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "controller"}}});
      auto doc = document(
          Json::array({controller}),
          Json::array(
              {{{"id", "controller"},
                {"language", "luau"},
                {"source",
                 "return { onFixedUpdate = function(ctx) if ctx.tick < 40 then "
                 "ctx.command({ kind = 'spawn', entity = { id = 'ephemeral' .. tostring(ctx.tick), "
                 "behaviors = { { id = 'b', scriptId = 'ephemeral' } } } }) end end }"}},
               {{"id", "ephemeral"},
                {"language", "luau"},
                {"source",
                 "return { onStart = function(ctx) ctx.state.payload = string.rep('x', 4096); "
                 "after(100, 'later'); ctx.command({ kind = 'despawn' }) end, "
                 "onDestroy = function(ctx) ctx.command({ kind = 'score', amount = 1 }) end, "
                 "later = function() end }"}}}));
      Session lifecycle(doc);
      lifecycle.step();
      auto baseline = lifecycle.snapshot();
      for (int i = 0; i < 43; ++i) {
        lifecycle.step();
      }
      const auto saved = lifecycle.snapshot();
      require(saved.at("score") == 40, "Each ephemeral entity destroys once");
      require(saved.dump().size() < baseline.dump().size() + 4096,
              "Checkpoint size retains ID history without accumulating dead state payloads");
      for (const auto *field : {"states", "timers", "started"}) {
        require(saved.at(field).size() == 1 && saved.at(field).contains("controller/b"),
                "Dead behavior state, timers and started keys released");
        require(saved.at(field).dump().size() == baseline.at(field).dump().size(),
                "Lifecycle checkpoint state returns to live baseline");
      }
    }
    {
      auto camera = entity("camera", {0, .65, 0});
      camera["parentId"] = "actor";
      camera["camera3d"] = {
          {"projection", {{"kind", "perspective"}, {"fov", 78}, {"near", .03}, {"far", 160}}},
          {"behavior", {{"kind", "fixed"}}}};
      camera["behaviors"] = Json::array({{{"id", "pose"}, {"scriptId", "pose"}}});
      auto muzzle = entity("muzzle", {0, 0, -1});
      muzzle["parentId"] = "camera";
      auto emitter = entity("emitter");
      emitter["particles"] = {{"emitters", Json::array({{{"id", "spark"},
                                                         {"rate", 60},
                                                         {"maxParticles", 16},
                                                         {"speed", 0},
                                                         {"lifetime", 1}}})}};
      auto doc = document(
          Json::array({entity("actor", {0, 1, 0}), camera, muzzle, emitter}),
          Json::array(
              {{{"id", "pose"},
                {"language", "luau"},
                {"source",
                 "return function(ctx) return { commands = ctx.tick == 0 and { "
                 "{ kind = 'setVisual', rotation = { 0, 0, 0.7071067811865475, 0.7071067811865475 "
                 "} }, "
                 "{ kind = 'ui', id = 'label', text = 'committed' }, "
                 "{ kind = 'emitParticles', entityId = 'emitter', emitter = 'spark', count = 2 } "
                 "} or ctx.array() } end"}}}));
      doc["scenes"][0]["activeCameraId"] = "camera";
      doc["scenes"][0]["environment"] = {
          {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
      doc["presentation"] = {{"aspectRatio", 16. / 9.}, {"hudWidth", 1280}, {"hudHeight", 720}};
      doc["ui"] = {
          {"nodes", Json::array({{{"kind", "text"}, {"id", "label"}, {"text", "initial"}}})}};
      Session presentation(doc);
      const auto original = presentation.snapshot();
      const auto first = presentation.step();
      require(first.at("environment").at("postProcessing").at("toneMapping") == "agx",
              "Committed authored environment");
      require(first.at("ui").at("nodes")[0].at("text") == "committed",
              "UI command commits to frame");
      require(first.at("camera").at("up")[0].get<double>() < -.99,
              "Active camera preserves authored recoil roll");
      require(first.at("camera").at("position")[1] == 1.65, "Active camera uses parent hierarchy");
      require(!first.at("particles").empty(), "Portable particles advance committed tick");
      const auto checkpoint = presentation.snapshot();
      const SessionSnapshot typedCheckpoint = presentation.snapshotTyped();
      require(typedCheckpoint.uiOverrides.contains("label") &&
                  typedCheckpoint.uiOverrides.at("label").text ==
                      std::optional<std::string>{"committed"} &&
                  !typedCheckpoint.uiOverrides.at("label").visible.has_value(),
              "snapshotTyped exposes typed UiWidgetOverride entries");
      const auto continuous = presentation.step();
      presentation.restoreTyped(typedCheckpoint);
      auto resumedTyped = presentation.step();
      require(continuous.at("particles") == resumedTyped.at("particles") &&
                  continuous.at("ui") == resumedTyped.at("ui"),
              "Presentation particles and UI restore identically via restoreTyped");
      presentation.restore(checkpoint);
      const auto resumed = presentation.step();
      require(continuous.at("particles") == resumed.at("particles") &&
                  continuous.at("ui") == resumed.at("ui"),
              "Presentation particles and UI restore exactly");
      presentation.restore(original);
      require(presentation.frame().at("ui").at("nodes")[0].at("text") == "initial" &&
                  presentation.frame().at("particles").empty(),
              "Original presentation snapshot restores initial state");
      require(presentation.snapshot()
                      .at("document")
                      .at("scenes")[0]
                      .at("entities")[1]
                      .at("transform")
                      .at("rotation") == Json::array({0, 0, 0, 1}),
              "Visual override never mutates authored pose");
    }
    for (const auto *dimension : {"3d", "2d"}) {
      auto source = std::string(
          "return function(ctx) return { commands = ctx.tick == 0 and { "
          "{ kind = 'save', scope = 'progress', slot = 'slot', data = { version = 1, level = 2 } "
          "}, "
          "{ kind = 'load', scope = 'settings', slot = 'slot' } "
          "} or ctx.array(), state = { loaded = ctx.input.loaded or ctx.array() } } end");
      auto doc = scripted(source);
      if (std::string(dimension) == "2d") {
        doc["dimension"] = "2d";
        doc["schemaVersion"] = 5;
        doc["scenes"][0]["entities"][0]["transform"] = {{"x", 0}, {"y", 0}};
      }
      Session invalidMove(doc);
      bool accurateInputError = false;
      try {
        invalidMove.step({{"move", std::string(dimension) == "2d" ? Json::array({0, 0})
                                                                  : Json{{"x", 0}, {"y", 0}}}});
      } catch (const Error &error) {
        accurateInputError = error.code == "validation_error" && error.path == "input.move";
      }
      require(accurateInputError && invalidMove.frame().at("tick") == 0 &&
                  !invalidMove.inspect().at("faulted").get<bool>(),
              "Dimensional input errors are structured and do not fault the session");
      Session saves(doc);
      const auto original = saves.snapshot();
      const auto committed = saves.step();
      require(committed.at("hostRequests").size() == 2, "Committed JSON requests");
      require(committed.at("hostRequests")[0].at("sequence") == 0 &&
                  committed.at("hostRequests")[1].at("sequence") == 1,
              "Ordered JSON requests");
      require(committed.at("hostRequests")[0].at("tick") == 1 &&
                  committed.at("hostRequests")[0].at("generation") == committed.at("generation"),
              "Committed request identity");
      require(!saves.snapshot().contains("hostRequests"),
              "Storage requests excluded from snapshot");
      auto loaded = Json::array(
          {{{"scope", "progress"}, {"slot", "slot"}, {"data", {{"version", 1}, {"level", 2}}}}});
      saves.step({{"loaded", loaded}});
      require(saves.snapshot().at("states").at("player/update").at("loaded") == loaded,
              "Recorded load reaches guest input");
      saves.restore(original);
      require(saves.frame().at("hostRequests").empty(), "Restore drops host outputs");
      require(saves.snapshot().at("document").at("scripts")[0].at("source") == source,
              "Source preserved across save and restore");
      for (const auto *commands : {
               "{ { kind = 'save', slot = 'slot', data = { ok = true } }, { kind = 'move', "
               "entityId = 'missing', direction = DIRECTION } }",
               "{ { kind = 'save', slot = 'slot', data = ctx.object(), snapshot = true } }",
               "{ { kind = 'load', slot = 'slot' }, { kind = 'load', slot = 'slot' }, "
               "{ kind = 'load', slot = 'slot' }, { kind = 'load', slot = 'slot' }, "
               "{ kind = 'load', slot = 'slot' } }",
               "{ { kind = 'save', slot = 'slot', data = { huge = string.rep('x', 16384) } } }",
               "{ { kind = 'save', slot = 'slot', data = { constructor = 1 } } }",
           }) {
        auto code = std::string(commands);
        if (const auto pos = code.find("DIRECTION"); pos != std::string::npos) {
          code.replace(pos, 9, std::string(dimension) == "2d" ? "{ x = 1, y = 0 }" : "{ 1, 0, 0 }");
        }
        auto invalid = doc;
        invalid["scripts"][0]["source"] =
            "return function(ctx) return { commands = " + code + " } end";
        Session rejected(invalid);
        expectError([&] { rejected.step(); });
        require(rejected.inspect().at("tick") == 0 && rejected.frame().at("hostRequests").empty(),
                "Failed tick rolls back all save requests");
      }
      expectError(
          [&] { saves.step({{"loaded", Json::array({loaded[0], loaded[0], loaded[0]})}}); });
    }

    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(scripted("return function(ctx) return { state = { n = (ctx.state.n or 0) + 1 }, "
                         "commands = { { kind = 'score', amount = 2 } } } end"));
      auto a = s.step();
      require(a["tick"] == 1 && a["score"] == 2, "script tick");
      auto snap = s.snapshot();
      auto continuous = s.step();
      s.restore(snap);
      auto resumed = s.step();
      require(continuous["score"] == resumed["score"] &&
                  continuous["entities"] == resumed["entities"],
              "script replay");
      require(s.snapshot()["states"]["player/update"]["n"] == 2, "explicit state replay");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto doc = scripted("return function() return { commands = { { kind = 'score', amount = 1 }, "
                          "{ kind = 'score', amount = 1 } } } end");
      doc["scenes"][0]["entities"][0]["behaviors"][0]["maxCommands"] = 1;
      Session s(doc);
      expectError([&] { s.step(); });
      require(s.frame()["tick"] == 0 && s.frame()["score"] == 0,
              "failed script must rollback tick");
      require(s.inspect()["faulted"] == true, "failed session faulted");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(document(Json::array({dynamic("ball", {0, 5, 0}), ground()})));
      for (int i = 0; i < 20; ++i) {
        s.step();
      }
      auto snap = s.snapshot();
      for (int i = 0; i < 20; ++i) {
        s.step();
      }
      auto continuous = s.frame();
      s.restore(snap);
      for (int i = 0; i < 20; ++i) {
        s.step();
      }
      require(s.frame()["entities"] == continuous["entities"], "Jolt world replay");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto c = entity("hero", {0, 1, 0});
      c["character"] = Json::object();
      c["collider"] = {{"shape", "capsule"}};
      Session s(document(Json::array({c, ground()})));
      for (int i = 0; i < 30; ++i) {
        s.step();
      }
      auto snap = s.snapshot();
      for (int i = 0; i < 10; ++i) {
        s.step({{"move", {1, 0, 0}}});
      }
      auto a = s.frame();
      s.restore(snap);
      for (int i = 0; i < 10; ++i) {
        s.step({{"move", {1, 0, 0}}});
      }
      require(a["entities"] == s.frame()["entities"], "virtual character replay");
      require(s.frame()["entities"][1]["transform"]["position"][0].get<double>() > .1,
              "character horizontal movement");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(scripted(
          "return function(ctx) return { commands = ctx.tick == 0 and { { kind = 'query', "
          "queryId = 'ray', origin = { 0, 4, 0 }, direction = { 0, -1, 0 }, maxDistance = 10 } } "
          "or ctx.array(), state = { seen = #ctx.queryResults } } end"));
      auto a = s.step();
      require(a["queryResults"][0]["queryId"] == "ray", "query result");
      s.step();
      require(s.snapshot()["states"]["player/update"]["seen"] == 1, "query arrives next tick");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto actor = entity("actor");
      actor["behaviors"] = Json::array({{{"id", "rays"}, {"scriptId", "rays"}}});
      auto wall = entity("wall", {3, 2, 0});
      const double half = std::sqrt(.5);
      wall["transform"]["rotation"] = {0, 0, std::sin(std::acos(-1.) / 8),
                                       std::cos(std::acos(-1.) / 8)};
      wall["body"] = {{"type", "static"}};
      wall["collider"] = {{"shape", "box"}, {"halfExtents", {.2, 2, 4}}};
      auto script = Json{{"id", "rays"},
                         {"language", "luau"},
                         {"source", "return function(ctx) return { commands = ctx.tick == 0 and { "
                                    "{ kind = 'query', queryId = 'floor', origin = { 0, 4, 0 }, "
                                    "direction = { 0, -1, 0 }, maxDistance = 10 }, "
                                    "{ kind = 'query', queryId = 'wall', origin = { 0, 2, 0 }, "
                                    "direction = { 1, 0, 0 }, maxDistance = 10 }, "
                                    "{ kind = 'query', queryId = 'miss', origin = { 0, 4, 0 }, "
                                    "direction = { 0, 0, 1 }, maxDistance = 10 } "
                                    "} or ctx.array() } end"}};
      Session rays(document(Json::array({actor, wall, ground()}), Json::array({script})));
      const auto saved = rays.snapshot();
      const auto result = rays.step().at("queryResults");
      require(result[0].at("hit") && result[1].at("hit") && !result[2].at("hit"),
              "Floor and rotated wall ray hits");
      require(std::abs(result[0]["normal"][1].get<double>() - 1) < 1e-6,
              "Floor ray normal points up");
      require(std::abs(result[1]["normal"][0].get<double>() + half) < 1e-5 &&
                  std::abs(result[1]["normal"][1].get<double>() + half) < 1e-5,
              "Rotated wall ray normal is world-space");
      for (const auto &hit : {result[0], result[1]}) {
        double length = 0;
        for (const auto &value : hit.at("normal")) {
          length += value.get<double>() * value.get<double>();
        }
        require(std::abs(length - 1) < 1e-6, "Ray hit normal is unit length");
      }
      require(!result[2].contains("normal"), "Miss omits hit normal");
      rays.restore(saved);
      require(rays.step().at("queryResults") == result, "Ray normals survive same-session replay");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(scripted(
          "return { onStart = function(ctx) ctx.state.started = (ctx.state.started or 0) + 1; "
          "after(2, 'timer') end, timer = function(ctx) ctx.state.fired = true end }"));
      s.step();
      auto snap = s.snapshot();
      s.step();
      s.step();
      require(s.snapshot()["states"]["player/update"]["fired"] == true, "timer fires");
      s.restore(snap);
      s.step();
      s.step();
      require(s.snapshot()["states"]["player/update"]["started"] == 1,
              "onStart not duplicated on restore");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(document());
      auto before = s.frame();
      auto broken = s.snapshot();
      broken["build"] = "wrong";
      expectError([&] { s.restore(broken); });
      require(before == s.frame(), "mismatched restore atomic");
      broken = s.snapshot();
      broken.erase("states");
      expectError([&] { s.restore(broken); });
      require(before == s.frame(), "incomplete restore atomic");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(scripted(
          "return function() return { commands = { { kind = 'score', amount = 1 } } } end"));
      s.step();
      auto before = s.frame();
      auto doc = scripted("return { broken syntax");
      expectError([&] { s.reload(doc); });
      require(s.frame() == before, "invalid source reload atomic");
      s.reload(scripted(
          "return function() return { commands = { { kind = 'score', amount = 5 } } } end"));
      require(s.frame()["tick"] == 0, "reload restarts");
      require(s.step()["score"] == 5, "reload installs source");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto doc =
          scripted("return function(ctx) return { commands = ctx.tick == 2 and { { kind = 'spawn', "
                   "entity = { id = 'spawned', transform = { position = { 10, 10, 10 } } } } } or "
                   "ctx.array() } end");
      doc["scenes"][0]["entities"].push_back(dynamic("ball", {0, 5, 0}));
      Session s(doc);
      auto a = s.step();
      auto b = s.step();
      auto c = s.step();
      auto ball = [](const Json &f) {
        for (const auto &e : f["entities"]) {
          if (e["id"] == "ball") {
            return e;
          }
        }
        throw std::runtime_error("ball missing");
      };
      require(ball(c)["velocity"][1].get<double>() < ball(b)["velocity"][1].get<double>(),
              "spawn preserves moving body velocity");
      auto snap = s.snapshot();
      auto d = s.step();
      s.restore(snap);
      require(s.step()["entities"] == d["entities"], "spawn replay");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(scripted(
          "return function() return { commands = { { kind = 'score', amount = 1 } } } end"));
      auto before = s.frame();
      setCancellationCheck([] { throw Error("cancelled", "cancel"); });
      expectError([&] { s.step(); });
      setCancellationCheck({});
      require(s.frame() == before, "cancellation atomic");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto character = entity("hero", {0, 1, 0});
      character["character"] = {{"speed", 3}, {"stepHeight", .3}};
      character["collider"] = {{"shape", "capsule"}, {"radius", .4}, {"halfHeight", .5}};
      auto step = entity("step", {2, .1, 0});
      step["collider"] = {{"shape", "box"}, {"halfExtents", {.6, .1, 2}}};
      Session stairs(document(Json::array({character, ground(), step})));
      for (int i = 0; i < 100; ++i) {
        stairs.step({{"move", {1, 0, 0}}});
      }
      auto hero = [](const Json &f) {
        for (const auto &e : f["entities"]) {
          if (e["id"] == "hero") {
            return e;
          }
        }
        throw std::runtime_error("hero missing");
      };
      require(hero(stairs.frame())["transform"]["position"][0].get<double>() > 3,
              "character climbs allowed step");
      auto wall = entity("ceiling", {2, 1.5, 0});
      wall["collider"] = {{"shape", "box"}, {"halfExtents", {.5, .4, 2}}};
      Session low(document(Json::array({character, ground(), wall})));
      for (int i = 0; i < 80; ++i) {
        low.step({{"move", {1, 0, 0}}});
      }
      require(hero(low.frame())["transform"]["position"][0].get<double>() < 1.5,
              "low ceiling blocks capsule");
      auto sensor = entity("sensor", {1, 1, 0});
      sensor["collider"] = {{"shape", "box"}, {"halfExtents", {.2, 1, 1}}, {"sensor", true}};
      Session triggers(document(Json::array({character, ground(), sensor})));
      bool enter = false, exit = false;
      for (int i = 0; i < 90; ++i) {
        auto f = triggers.step({{"move", {1, 0, 0}}});
        for (const auto &e : f["events"]) {
          if (e.value("sensor", false)) {
            enter |= e.value("phase", std::string{}) == "enter";
            exit |= e.value("phase", std::string{}) == "exit";
          }
        }
      }
      require(enter && exit, "character sensor enter and exit");
      auto platform = entity("platform", {0, -.2, 0});
      platform["collider"] = {{"shape", "box"}, {"halfExtents", {2, .2, 2}}};
      platform["body"] = {{"type", "kinematic"}, {"velocity", {0, .5, 0}}};
      Session elevator(document(Json::array({character, platform})));
      for (int i = 0; i < 90; ++i) {
        elevator.step();
      }
      require(hero(elevator.frame())["transform"]["position"][1].get<double>() > 1.2,
              "character follows moving platform");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto mesh = entity("mesh");
      mesh["collider"] = {{"shape", "mesh"},
                          {"vertices", {{-10, 0, -10}, {0, 0, 10}, {10, 0, -10}}},
                          {"indices", {0, 1, 2}}};
      Session s(document(Json::array({mesh, dynamic("ball", {0, 3, 0})})));
      for (int i = 0; i < 100; ++i) {
        s.step();
      }
      require(s.frame()["entities"][0]["transform"]["position"][1].get<double>() > .4,
              "static prepared mesh collision");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      Session s(document());
      auto saved = s.snapshot();
      auto before = s.frame();
      saved["physics"]["world"] = "00";
      expectError([&] { s.restore(saved); });
      require(s.frame() == before, "tampered opaque bytes rejected before physics");
      saved = s.snapshot();
      saved["physics"]["bodyIds"]["fake"] = 999999;
      expectError([&] { s.restore(saved); });
      require(s.frame() == before, "forged body layout rejected");
      Session other(document());
      expectError([&] { other.restore(s.snapshot()); });
      require(other.frame()["tick"] == 0, "foreign snapshot rejected");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto floor = ground();
      floor["collider"]["layer"] = 1;
      floor["collider"]["mask"] = 0;
      Session s(document(Json::array({floor, dynamic("ball", {0, 2, 0})})));
      for (int i = 0; i < 80; ++i) {
        s.step();
      }
      require(s.frame()["entities"][0]["transform"]["position"][1].get<double>() < 0,
              "collision mask disables floor collision");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto doc = scripted("return function() return { state = { random = math.random() } } end");
      Session s(doc, 77);
      s.step();
      auto first = s.snapshot()["states"];
      s.reload(doc);
      s.step();
      require(first == s.snapshot()["states"], "reload retains authored session seed");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto doc =
          scripted("return function(ctx) return { commands = ctx.tick == 0 and { { kind = 'spawn', "
                   "entity = { id = 'child', behaviors = { { id = 'boot', scriptId = 'childScript' "
                   "} } } } } "
                   "or ctx.array() } end");
      doc["scripts"].push_back(
          {{"id", "childScript"},
           {"language", "luau"},
           {"source", "return { onStart = function(ctx) ctx.state.booted = true end }"}});
      Session s(doc);
      s.step();
      s.step();
      require(s.snapshot()["states"]["child/boot"]["booted"] == true,
              "spawned behavior onStart next tick");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      auto doc = scripted("return function(ctx)\n"
                          "  if ctx.tick == 0 then return { commands = { { kind = 'spawn', entity "
                          "= { id = 'child' } } } }\n"
                          "  elseif ctx.tick == 1 then return { commands = { { kind = 'despawn', "
                          "entityId = 'child' } } }\n"
                          "  elseif ctx.tick == 2 then return { commands = { { kind = 'spawn', "
                          "entity = { id = 'child' } } } }\n"
                          "  else return { commands = ctx.array() } end\n"
                          "end");
      Session s(doc);
      s.step();
      s.step();
      expectError([&] { s.step(); });
      require(s.frame()["tick"] == 2, "stale ID reuse fails before commit");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // 3D parent-child-grandchild cascade despawn: intact Phase 1 queries,
      // same-tick child-before-parent teardown, and no VisualHierarchy3D orphan error.
      auto controller = entity("controller");
      controller["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "controller"}}});
      auto parent = entity("parent", {1, 0, 0});
      parent["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "node"}}});
      auto child = entity("child", {0, 1, 0});
      child["parentId"] = "parent";
      child["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "node"}}});
      auto grandchild = entity("grandchild", {0, 0, 1});
      grandchild["parentId"] = "child";
      grandchild["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "node"}}});
      auto bystander = entity("bystander", {5, 0, 0});
      auto doc = document(
          Json::array({controller, parent, child, grandchild, bystander}),
          Json::array(
              {{{"id", "controller"},
                {"language", "luau"},
                {"source", "return { onStart = function(ctx) ctx.command({ kind = 'despawn', "
                           "entityId = 'parent' }) end }"}},
               {{"id", "node"},
                {"language", "luau"},
                {"source",
                 "return {\n"
                 "  onStart = function(ctx) ctx.state.tag = ctx.entityId; after(50, 'noop') end,\n"
                 "  onDestroy = function(ctx)\n"
                 "    if not ctx.world.get('parent') or not ctx.world.get('child') or not "
                 "ctx.world.get('grandchild') then\n"
                 "      error('hierarchy missing in Phase 1')\n"
                 "    end\n"
                 "    log(ctx.entityId)\n"
                 "    ctx.command({ kind = 'score', amount = 1 })\n"
                 "  end,\n"
                 "  noop = function() end,\n"
                 "}"}}}));
      Session cascade(doc);
      const auto before = cascade.snapshot();
      const auto frame = cascade.step();
      require(frame.at("tick") == 1 && frame.at("score") == 3,
              "3D cascade despawn runs onDestroy for parent and descendants on same tick");
      require(frame.at("entities").size() == 2 && frame.at("entities")[0].at("id") == "bystander" &&
                  frame.at("entities")[1].at("id") == "controller",
              "3D cascade despawn removes parent, child, and grandchild without orphan errors");
      require(frame.at("logs").size() == 3 && frame.at("logs")[0].at("entityId") == "grandchild" &&
                  frame.at("logs")[1].at("entityId") == "child" &&
                  frame.at("logs")[2].at("entityId") == "parent",
              "3D cascade onDestroy runs strictly children before parents");
      const auto after = cascade.snapshot();
      require(after.at("removed").empty(), "Two-phase flush leaves removed queue empty");
      for (const auto *field : {"states", "timers", "started"}) {
        require(!after.at(field).contains("parent/b") && !after.at(field).contains("child/b") &&
                    !after.at(field).contains("grandchild/b"),
                "3D cascade teardown releases all descendant behavior state and timers");
      }
      cascade.restore(before);
      auto replayed = cascade.step();
      replayed["generation"] = frame.at("generation");
      require(replayed == frame, "3D cascade teardown replays identically from checkpoint");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // Multi-round cascading despawns emitted from onDestroy resolve on the same tick.
      auto mkChainEntity = [](int idx) {
        auto e = entity("c" + std::to_string(idx));
        e["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "chain"}}});
        return e;
      };
      Json ents = Json::array();
      for (int i = 0; i < 3; ++i) {
        ents.push_back(mkChainEntity(i));
      }
      auto doc = document(
          ents,
          Json::array({{{"id", "chain"},
                        {"language", "luau"},
                        {"source", "return {\n"
                                   "  onStart = function(ctx) if ctx.entityId == 'c0' then "
                                   "ctx.command({ kind = 'despawn', entityId = 'c0' }) end end,\n"
                                   "  onDestroy = function(ctx)\n"
                                   "    if ctx.entityId == 'c0' then ctx.command({ kind = "
                                   "'despawn', entityId = 'c1' }) end\n"
                                   "    if ctx.entityId == 'c1' then ctx.command({ kind = "
                                   "'despawn', entityId = 'c2' }) end\n"
                                   "    ctx.command({ kind = 'score', amount = 2 })\n"
                                   "  end,\n"
                                   "}"}}}));
      Session multiRound(doc);
      const auto frame = multiRound.step();
      require(frame.at("entities").empty() && frame.at("score") == 6,
              "Multi-round cascading despawns resolve on the same tick");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // Exceeding 16 flush rounds throws resource_limit and rolls back atomically.
      Json ents = Json::array();
      for (int i = 0; i <= 16; ++i) {
        auto e = entity("c" + std::to_string(i));
        e["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "chain"}}});
        ents.push_back(std::move(e));
      }
      auto doc = document(
          ents,
          Json::array({{{"id", "chain"},
                        {"language", "luau"},
                        {"source", "return {\n"
                                   "  onStart = function(ctx) if ctx.entityId == 'c0' then "
                                   "ctx.command({ kind = 'despawn', entityId = 'c0' }) end end,\n"
                                   "  onDestroy = function(ctx)\n"
                                   "    local n = tonumber(string.sub(ctx.entityId, 2))\n"
                                   "    if n < 16 then ctx.command({ kind = 'despawn', entityId = "
                                   "'c' .. tostring(n + 1) }) end\n"
                                   "    ctx.command({ kind = 'score', amount = 1 })\n"
                                   "  end,\n"
                                   "}"}}}));
      Session overflow(doc);
      const auto before = overflow.snapshot();
      std::string code;
      try {
        overflow.step();
      } catch (const Error &err) {
        code = err.code;
      }
      require(code == "resource_limit",
              "Cascading despawns beyond 16 rounds fail with resource_limit");
      require(overflow.snapshot() == before,
              "Flush round overflow rolls back entire tick atomically");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // Phase 1 onDestroy failure rolls back the entire tick atomically.
      auto controller = entity("controller");
      controller["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "controller"}}});
      auto parent = entity("parent");
      auto child = entity("child");
      child["parentId"] = "parent";
      child["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "boom"}}});
      auto doc = document(
          Json::array({controller, parent, child}),
          Json::array(
              {{{"id", "controller"},
                {"language", "luau"},
                {"source",
                 "return { onStart = function(ctx) ctx.command({ kind = 'score', amount = 10 }); "
                 "ctx.command({ kind = 'despawn', entityId = 'parent' }) end }"}},
               {{"id", "boom"},
                {"language", "luau"},
                {"source", "return { onDestroy = function() error('destroy failed') end }"}}}));
      Session failing(doc);
      const auto before = failing.snapshot();
      expectError([&] { failing.step(); });
      require(failing.snapshot() == before,
              "Failed Phase 1 onDestroy rolls back score and hierarchy mutations");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // Typed 3D Session API: Session(NativeGameDocument), stepTyped, frameTyped,
      // snapshotTyped, restoreTyped, reloadTyped, and input validation.
      auto rawDoc =
          scripted("return function(ctx) return { state = { calls = (ctx.state.calls or 0) + 1, "
                   "r = ctx.random() }, commands = { { kind = 'score', amount = 3 } } } end");
      auto hero = entity("hero", {0, 1, 0});
      hero["character"] = Json::object();
      hero["collider"] = {{"shape", "capsule"}};
      rawDoc["scenes"][0]["entities"].push_back(hero);
      rawDoc["scenes"][0]["entities"].push_back(ground());
      const schema::NativeGameDocument typedDoc =
          schema::fromJson_NativeGameDocument(validateDocument(rawDoc));

      Session typedSession(typedDoc, 42);
      const auto initialFrame = typedSession.frameTyped();
      const auto &initial3d = std::get<schema::NativeFrame3D>(initialFrame);
      require(initial3d.tick == 0 && initial3d.dimension == "3d" && initial3d.entities.size() == 3,
              "Typed 3D Session constructs and exposes initial NativeFrame3D");

      // Wrong-dimension TickInput.move rejects without faulting the session.
      TickInput badMove;
      badMove.move = schema::NativeGame2dVector{1.0, 0.0};
      bool rejectedMove = false;
      try {
        typedSession.stepTyped(badMove);
      } catch (const Error &err) {
        rejectedMove = err.code == "validation_error" && err.path == "input.move";
      }
      require(rejectedMove && !typedSession.inspect().at("faulted").get<bool>() &&
                  std::get<schema::NativeFrame3D>(typedSession.frameTyped()).tick == 0,
              "Typed 3D stepTyped rejects 2D move without faulting");

      // Settle hero on ground and exercise typed movement + snapshotTyped/restoreTyped.
      for (int i = 0; i < 20; ++i) {
        typedSession.stepTyped();
      }
      const SessionSnapshot typedSnap = typedSession.snapshotTyped();
      require(typedSnap.tick == 20 && typedSnap.score == 60.0 && typedSnap.entities.size() == 3 &&
                  typedSnap.particlePresentation.has_value(),
              "snapshotTyped captures typed 3D simulation state");
      const SessionInspection inspected3d = typedSession.inspectTyped();
      const Json inspected3dJson = typedSession.inspect();
      require(inspected3d.tick == 20 && inspected3d.generation == typedSession.generation() &&
                  inspected3d.sceneId == "scene" && inspected3d.entities == 3 &&
                  inspected3d.score == 60.0 && !inspected3d.faulted && !inspected3d.irrecoverable &&
                  inspected3d.dimension == "3d",
              "inspectTyped returns typed 3D session metadata");
      require(inspected3dJson.at("tick") == inspected3d.tick &&
                  inspected3dJson.at("generation") == inspected3d.generation &&
                  inspected3dJson.at("sceneId") == inspected3d.sceneId &&
                  inspected3dJson.at("entities") == inspected3d.entities &&
                  inspected3dJson.at("score") == inspected3d.score &&
                  inspected3dJson.at("faulted") == inspected3d.faulted &&
                  inspected3dJson.at("irrecoverable") == inspected3d.irrecoverable &&
                  inspected3dJson.at("dimension") == inspected3d.dimension,
              "inspect() matches inspectTyped() field-for-field");

      TickInput moveRight;
      moveRight.move = Vec3{1.0, 0.0, 0.0};
      const auto continuousFrame = typedSession.stepTyped(moveRight);
      const auto &continuous3d = std::get<schema::NativeFrame3D>(continuousFrame);
      require(continuous3d.tick == 21 && continuous3d.score == 63.0,
              "stepTyped advances tick and script score");

      // Rejecting corrupt restoreTyped is atomic.
      SessionSnapshot brokenSnap = typedSnap;
      brokenSnap.sceneId = "nonexistent";
      expectError([&] { typedSession.restoreTyped(brokenSnap); });
      require(std::get<schema::NativeFrame3D>(typedSession.frameTyped()).tick == 21,
              "Invalid restoreTyped preserves live session state");

      // Restoring valid typed snapshot replays identically (except generation).
      const auto genBeforeRestore = typedSession.generation();
      typedSession.restoreTyped(typedSnap);
      require(typedSession.generation() == genBeforeRestore + 1,
              "restoreTyped increments session generation");
      auto replayed3d = std::get<schema::NativeFrame3D>(typedSession.stepTyped(moveRight));
      replayed3d.generation = continuous3d.generation;
      require(replayed3d == continuous3d,
              "restoreTyped + stepTyped replays identical NativeFrame3D");

      // reloadTyped replaces document atomically and preserves authored seed.
      auto reloadedRaw = scripted(
          "return function() return { commands = { { kind = 'score', amount = 9 } } } end");
      const schema::NativeGameDocument reloadedTyped =
          schema::fromJson_NativeGameDocument(validateDocument(reloadedRaw));
      const auto genBeforeReload = typedSession.generation();
      typedSession.reloadTyped(reloadedTyped);
      require(typedSession.generation() == genBeforeReload + 1,
              "reloadTyped increments session generation");
      const auto afterReload = std::get<schema::NativeFrame3D>(typedSession.stepTyped());
      require(afterReload.tick == 1 && afterReload.score == 9.0,
              "reloadTyped resets tick and installs new typed document");

      // Typed session matches legacy JSON session bit-for-bit on same document & seed.
      Session legacySession(rawDoc, 42);
      Session typedRef(typedDoc, 42);
      require(schema::toJson(typedRef.stepTyped(moveRight)) ==
                  legacySession.step({{"move", {1.0, 0.0, 0.0}}}),
              "stepTyped JSON serialization matches legacy step(Json) output");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // Deterministic fractional maxTickMs per-behavior op-count budget and atomic rollback.
      auto tightDoc = scripted(
          "return function() local s = 0; for k = 1, 200000 do s = (s + k) % 1000000 end; "
          "return { state = { s = s }, commands = { { kind = 'score', amount = 1 } } } end");
      tightDoc["scenes"][0]["entities"][0]["behaviors"][0]["maxTickMs"] = 0.25;
      Session tightSession(tightDoc);
      std::string errCode;
      try {
        tightSession.step();
      } catch (const Error &err) {
        errCode = err.code;
      }
      require(errCode == "SCRIPT_LIMIT" && tightSession.frame().at("tick") == 0 &&
                  tightSession.frame().at("score") == 0 && !tightSession.irrecoverable(),
              "Fractional maxTickMs op-count limit rolls back atomically without marking "
              "irrecoverable");

      // Cumulative per-tick op-count budget across behaviors (each behavior individually under
      // 20ms).
      Json entities = Json::array();
      for (int i = 0; i < 16; ++i) {
        auto e = entity("worker_" + std::to_string(i));
        e["behaviors"] =
            Json::array({{{"id", "work"}, {"scriptId", "heavy"}, {"maxTickMs", 20.0}}});
        entities.push_back(std::move(e));
      }
      // 600,000 loop iterations = ~293 Luau interrupt units per entity (< 400 per-behavior cap),
      // so 16 entities (~4,688 interrupts) exceed the 4,000-interrupt per-tick cap
      // deterministically.
      auto tickCapDoc = document(
          std::move(entities),
          Json::array(
              {{{"id", "heavy"},
                {"language", "luau"},
                {"source",
                 "return function() local s = 0; for k = 1, 600000 do s = (s + k) % 1000000 end; "
                 "return { state = { s = s }, commands = { { kind = 'score', amount = 1 } } } "
                 "end"}}}));
      Session tickCapSession(tickCapDoc);
      std::string capCode;
      std::string capMsg;
      try {
        tickCapSession.step();
      } catch (const Error &err) {
        capCode = err.code;
        capMsg = err.what();
      }
      require(capCode == "SCRIPT_LIMIT" &&
                  capMsg.find("Total script phase budget exceeded") != std::string::npos &&
                  tickCapSession.frame().at("tick") == 0 &&
                  tickCapSession.frame().at("score") == 0 && !tickCapSession.irrecoverable(),
              "Cumulative per-tick interrupt budget rejects excess total work and rolls back "
              "atomically");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // R16 regression: Scene re-entry (A -> B -> A) preserves Session::usedIds_
      // without rejecting authored entities while rejecting duplicate runtime spawn IDs.
      auto heroA = entity("heroA");
      heroA["behaviors"] = Json::array({{{"id", "ctrl"}, {"scriptId", "ctrlA"}}});
      auto heroB = entity("heroB");
      heroB["behaviors"] = Json::array({{{"id", "ctrl"}, {"scriptId", "ctrlB"}}});
      Json multiSceneDoc = {
          {"engine", "native-cpp-1"},
          {"schemaVersion", 4},
          {"dimension", "3d"},
          {"id", "reentry-used-ids"},
          {"title", "Scene re-entry usedIds"},
          {"initialSceneId", "sceneA"},
          {"assets", Json::array()},
          {"scripts",
           Json::array({{{"id", "ctrlA"},
                         {"language", "luau"},
                         {"source", "return { onUpdate = function(ctx)\n"
                                    "  if ctx.tick == 0 then ctx.command({ kind = 'spawn', entity "
                                    "= { id = 'runtime_once' } })\n"
                                    "  elseif ctx.tick == 1 then ctx.command({ kind = "
                                    "'transition', sceneId = 'sceneB' })\n"
                                    "  elseif ctx.tick == 3 then ctx.command({ kind = 'spawn', "
                                    "entity = { id = 'runtime_fresh' } })\n"
                                    "  elseif ctx.tick == 4 then ctx.command({ kind = 'spawn', "
                                    "entity = { id = 'runtime_once' } })\n"
                                    "  end\n"
                                    "end }"}},
                        {{"id", "ctrlB"},
                         {"language", "luau"},
                         {"source",
                          "return { onUpdate = function(ctx) if ctx.tick == 2 then "
                          "ctx.command({ kind = 'transition', sceneId = 'sceneA' }) end end }"}}})},
          {"scenes", Json::array({
                         {{"id", "sceneA"}, {"entities", Json::array({heroA})}},
                         {{"id", "sceneB"}, {"entities", Json::array({heroB})}},
                     })}};
      Session reentry(multiSceneDoc);
      const auto f1 = reentry.step(); // tick 0 -> 1: spawn runtime_once in sceneA
      require(f1.at("sceneId") == "sceneA" && f1.at("entities").size() == 2,
              "Scene A spawns runtime_once on tick 0");
      const auto f2 = reentry.step(); // tick 1 -> 2: transition A -> B
      require(f2.at("sceneId") == "sceneB" && f2.at("entities").size() == 1 &&
                  f2.at("entities")[0].at("id") == "heroB",
              "Transition A -> B loads scene B authored entities");
      const auto f3 = reentry.step(); // tick 2 -> 3: transition B -> A (re-entry!)
      require(f3.at("sceneId") == "sceneA" && f3.at("entities").size() == 1 &&
                  f3.at("entities")[0].at("id") == "heroA",
              "Scene re-entry B -> A reloads authored heroA without usedIds conflict");
      const auto usedAfterReentry = reentry.snapshot().at("usedIds").get<std::set<std::string>>();
      require(usedAfterReentry.contains("heroA") && usedAfterReentry.contains("heroB") &&
                  usedAfterReentry.contains("runtime_once"),
              "Session::usedIds_ persists across A -> B -> A scene transitions");
      const auto f4 = reentry.step(); // tick 3 -> 4: fresh runtime spawn succeeds
      require(f4.at("entities").size() == 2, "Fresh runtime spawn succeeds after scene re-entry");
      const auto beforeDup = reentry.snapshot();
      std::string dupCode;
      try {
        reentry.step(); // tick 4 -> 5: duplicate runtime_once must fail with command_error
      } catch (const Error &err) {
        dupCode = err.code;
      }
      require(dupCode == "command_error",
              "Reusing runtime spawn ID after A -> B -> A fails with command_error");
      require(reentry.snapshot() == beforeDup,
              "Duplicate runtime spawn failure after re-entry rolls back atomically");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // R16 regression: Multi-round hierarchical cascade destruction (nested despawn
      // from onDestroy) and 16-round cap rollback leave zero stale BehaviorRuntimeComponent state.
      auto keeper = entity("keeper");
      keeper["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "keeper"}}});
      auto rootA = entity("rootA");
      rootA["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "cascadeNode"}}});
      auto childA = entity("childA");
      childA["parentId"] = "rootA";
      childA["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "cascadeNode"}}});
      auto rootB = entity("rootB");
      rootB["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "cascadeNode"}}});
      auto childB = entity("childB");
      childB["parentId"] = "rootB";
      childB["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "cascadeNode"}}});
      auto grandB = entity("grandB");
      grandB["parentId"] = "childB";
      grandB["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "cascadeNode"}}});

      auto nestedDoc = document(
          Json::array({keeper, rootA, childA, rootB, childB, grandB}),
          Json::array(
              {{{"id", "keeper"},
                {"language", "luau"},
                {"source",
                 "return {\n"
                 "  onStart = function(ctx) ctx.state.alive = 1; after(30, 'ping') end,\n"
                 "  onUpdate = function(ctx) ctx.state.ticks = (ctx.state.ticks or 0) + 1; "
                 "if ctx.tick == 1 then ctx.command({ kind = 'despawn', entityId = 'rootA' }) end "
                 "end,\n"
                 "  ping = function() end,\n"
                 "}"}},
               {{"id", "cascadeNode"},
                {"language", "luau"},
                {"source", "return {\n"
                           "  onStart = function(ctx) ctx.state.owner = ctx.entityId; after(30, "
                           "'ping') end,\n"
                           "  onDestroy = function(ctx)\n"
                           "    if ctx.entityId == 'childA' and (not ctx.world.get('rootA') or not "
                           "ctx.world.get('childA')) then error('round1 missing') end\n"
                           "    if ctx.entityId == 'rootA' then ctx.command({ kind = 'despawn', "
                           "entityId = 'rootB' }) end\n"
                           "    if ctx.entityId == 'grandB' and (ctx.world.get('rootA') or not "
                           "ctx.world.get('rootB') or not ctx.world.get('childB') or not "
                           "ctx.world.get('grandB')) then error('round2 mismatch') end\n"
                           "    log(ctx.entityId)\n"
                           "    ctx.command({ kind = 'score', amount = 1 })\n"
                           "  end,\n"
                           "  ping = function() end,\n"
                           "}"}}}));
      Session nested(nestedDoc);
      nested.step(); // tick 0 -> 1: populate BehaviorRuntimeComponent state + timers on all 6
                     // entities
      const SessionSnapshot preCascadeSnap = nested.snapshotTyped();
      require(preCascadeSnap.states.size() == 6 && preCascadeSnap.timers.size() == 6 &&
                  preCascadeSnap.started.size() == 6,
              "All 6 entities hold BehaviorRuntimeComponent state before cascade");

      const auto afterCascadeFrame = std::get<schema::NativeFrame3D>(nested.stepTyped());
      require(afterCascadeFrame.entities.size() == 1 &&
                  afterCascadeFrame.entities[0].id == "keeper" && afterCascadeFrame.score == 5.0,
              "Nested multi-round hierarchical cascade destroys both subtrees on same tick");
      require(
          afterCascadeFrame.logs.size() == 5 && afterCascadeFrame.logs[0].entityId == "childA" &&
              afterCascadeFrame.logs[1].entityId == "rootA" &&
              afterCascadeFrame.logs[2].entityId == "grandB" &&
              afterCascadeFrame.logs[3].entityId == "childB" &&
              afterCascadeFrame.logs[4].entityId == "rootB",
          "Nested cascade runs Phase 1 onDestroy in strict child-before-parent order per round");

      const SessionSnapshot postCascadeSnap = nested.snapshotTyped();
      require(
          postCascadeSnap.states.size() == 1 && postCascadeSnap.states.contains("keeper/b") &&
              postCascadeSnap.timers.size() == 1 && postCascadeSnap.timers.contains("keeper/b") &&
              postCascadeSnap.started.size() == 1 && postCascadeSnap.started.at("keeper/b") == true,
          "SceneRegistry cascade leaves zero stale BehaviorRuntimeComponent entries and preserves "
          "survivors");

      // Typed snapshot restore + replay produces identical NativeFrame3D.
      nested.restoreTyped(preCascadeSnap);
      auto replayedCascade = std::get<schema::NativeFrame3D>(nested.stepTyped());
      replayedCascade.generation = afterCascadeFrame.generation;
      require(replayedCascade == afterCascadeFrame,
              "Multi-round SceneRegistry cascade replays identically from typed snapshot");

      // 16-round cap rollback after pre-existing BehaviorRuntimeComponent state.
      Json chainEnts = Json::array();
      for (int i = 0; i <= 16; ++i) {
        auto e = entity("c" + std::to_string(i));
        e["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "capChain"}}});
        chainEnts.push_back(std::move(e));
      }
      auto capDoc = document(
          chainEnts,
          Json::array(
              {{{"id", "capChain"},
                {"language", "luau"},
                {"source", "return {\n"
                           "  onStart = function(ctx) ctx.state.step = 0; after(40, 'ping') end,\n"
                           "  onUpdate = function(ctx) ctx.state.step = (ctx.state.step or 0) + 1; "
                           "if ctx.tick == 1 and ctx.entityId == 'c0' then ctx.command({ kind = "
                           "'despawn', entityId = 'c0' }) end end,\n"
                           "  onDestroy = function(ctx)\n"
                           "    local n = tonumber(string.sub(ctx.entityId, 2))\n"
                           "    if n < 16 then ctx.command({ kind = 'despawn', entityId = 'c' .. "
                           "tostring(n + 1) }) end\n"
                           "  end,\n"
                           "  ping = function() end,\n"
                           "}"}}}));
      Session capRollback(capDoc);
      capRollback.step(); // tick 0 -> 1: populate state & timers on all 17 entities
      const SessionSnapshot beforeCapTyped = capRollback.snapshotTyped();
      const Json beforeCapJson = capRollback.snapshot();
      std::string capErrCode;
      try {
        capRollback.step(); // tick 1 -> 2: 17-round cascade overflows cap
      } catch (const Error &err) {
        capErrCode = err.code;
      }
      require(capErrCode == "resource_limit",
              "17-round cascade with live BehaviorRuntimeComponent throws resource_limit");
      require(
          capRollback.snapshot() == beforeCapJson && capRollback.snapshotTyped() == beforeCapTyped,
          "16-round cap rollback restores exact SceneRegistry and BehaviorRuntimeComponent state");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // R3 regression (#8077): Post-physics onLateUpdate observes updated Jolt transform
      // in the exact same tick (zero 1-frame lag), commits setPosition/setVisual/score,
      // replays identically, and rolls back atomically on failure.
      auto ball = entity("ball", {0, 5, 0});
      ball["body"] = {{"type", "dynamic"}, {"velocity", {0, 0, 0}}};
      ball["collider"] = {{"shape", "sphere"}, {"radius", 0.5}};
      auto follower = entity("follower", {0, 0, 0});
      follower["body"] = {{"type", "kinematic"}};
      follower["collider"] = {{"shape", "sphere"}, {"radius", 0.25}, {"sensor", true}};
      follower["behaviors"] = Json::array({{{"id", "track"}, {"scriptId", "tracker"}}});
      auto rig = entity("rig", {0, 0, 0});
      auto doc =
          document(Json::array({ball, follower, rig}),
                   Json::array({{{"id", "tracker"},
                                 {"language", "luau"},
                                 {"source",
                                  "return {\n"
                                  "  onUpdate = function(ctx)\n"
                                  "    local b = ctx.world.get('ball')\n"
                                  "    ctx.state.preY = b.transform.position[2]\n"
                                  "  end,\n"
                                  "  onLateUpdate = function(ctx)\n"
                                  "    local b = ctx.world.get('ball')\n"
                                  "    local pos = b.transform.position\n"
                                  "    ctx.state.postY = pos[2]\n"
                                  "    ctx.command({ kind = 'setPosition', position = { pos[1], "
                                  "pos[2] + 1.0, pos[3] } })\n"
                                  "    ctx.command({ kind = 'setVisual', entityId = 'rig', "
                                  "rotation = { 0, 0, 0.7071067811865475, 0.7071067811865475 } })\n"
                                  "    ctx.command({ kind = 'score', amount = 2 })\n"
                                  "  end,\n"
                                  "}"}}}));
      Session lateSession(doc);
      const auto initialSnap = lateSession.snapshot();
      const auto frame1 = lateSession.step();
      auto findEntity = [](const Json &f, const std::string &id) -> const Json & {
        for (const auto &e : f.at("entities")) {
          if (e.at("id") == id) {
            return e;
          }
        }
        throw std::runtime_error("Missing entity: " + id);
      };
      const double ballY1 =
          findEntity(frame1, "ball").at("transform").at("position")[1].get<double>();
      const double followerY1 =
          findEntity(frame1, "follower").at("transform").at("position")[1].get<double>();
      const auto &rig1 = findEntity(frame1, "rig");
      const auto trackerState = lateSession.snapshot().at("states").at("follower/track");
      require(ballY1 < 5.0, "Dynamic ball falls under gravity on tick 1");
      require(std::abs(trackerState.at("preY").get<double>() - 5.0) < 1e-6,
              "onUpdate observes pre-physics ball position");
      require(std::abs(trackerState.at("postY").get<double>() - ballY1) < 1e-6,
              "onLateUpdate observes post-physics ball position on the same tick");
      require(std::abs(followerY1 - (ballY1 + 1.0)) < 1e-5,
              "onLateUpdate setPosition commits before frame output with zero 1-frame lag");
      require(std::abs(rig1.at("transform").at("rotation")[2].get<double>() - 0.7071067811865475) <
                      1e-6 &&
                  std::abs(rig1.at("transform").at("rotation")[3].get<double>() -
                           0.7071067811865475) < 1e-6,
              "onLateUpdate setVisual commits resolved rotation before frame output");
      require(frame1.at("score") == 2, "onLateUpdate score commits on same tick");

      // Snapshot replay determinism with onLateUpdate
      lateSession.restore(initialSnap);
      auto replayed1 = lateSession.step();
      replayed1["generation"] = frame1.at("generation");
      require(replayed1 == frame1, "onLateUpdate replays identically from snapshot");

      // Atomic rollback when onLateUpdate throws after physics step
      auto failDoc = doc;
      failDoc["scripts"][0]["language"] = "luau";
      failDoc["scripts"][0]["source"] =
          "return { onUpdate = function(ctx) ctx.state.ran = true end, "
          "onLateUpdate = function() error('late boom') end }";
      Session lateFail(failDoc);
      const auto beforeFail = lateFail.snapshot();
      expectError([&] { lateFail.step(); });
      require(lateFail.snapshot() == beforeFail,
              "Exception in onLateUpdate rolls back physics and script state atomically");

      // M6: Legacy JavaScript scripts (omitted language and explicit language: "js") decode cleanly
      // in Document without modifying source bytes, and are explicitly rejected by Session with an
      // actionable Luau migration diagnostic.
      {
        const auto checkLegacyJsRejection = [](const Json &docJson, const std::string &expectedId,
                                               const std::string &expectedSource,
                                               const char *label) {
          Document preserved(docJson);
          const auto inspected = preserved.inspect();
          require(inspected.at("scripts")[0].at("language") == "js" &&
                      inspected.at("scripts")[0].at("source") == expectedSource,
                  label);
          bool rejected = false;
          try {
            Session legacySession(docJson);
          } catch (const Error &err) {
            const std::string msg(err.what());
            rejected = (err.code == "SCRIPT_ERROR" && err.path == expectedId &&
                        msg.find("Legacy JavaScript script '" + expectedId +
                                 "' is no longer executed by native-cpp-1") != std::string::npos &&
                        msg.find("language: \"luau\"") != std::string::npos);
          }
          require(rejected, label);
        };

        const std::string legacy3dSrc = "i => ({ commands: [{ kind: 'score', amount: 5 }] })";
        auto legacyActor = entity("actor", {0, 0, 0});
        legacyActor["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "legacy_3d"}}});
        auto legacyOmitted3d =
            document(Json::array({legacyActor}),
                     Json::array({{{"id", "legacy_3d"}, {"source", legacy3dSrc}}}));
        checkLegacyJsRejection(legacyOmitted3d, "legacy_3d", legacy3dSrc,
                               "M6: v4 3D omitted-language JS script preserves source and is "
                               "explicitly rejected by Session");

        auto legacyExplicit3d = legacyOmitted3d;
        legacyExplicit3d["scripts"][0]["language"] = "js";
        checkLegacyJsRejection(legacyExplicit3d, "legacy_3d", legacy3dSrc,
                               "M6: v4 3D explicit language=js script preserves source and is "
                               "explicitly rejected by Session");

        const std::string legacy2dSrc = "i => ({ state: { hp: 10 } })";
        Json legacyOmitted2d = {
            {"schemaVersion", 5},
            {"engine", "native-cpp-1"},
            {"dimension", "2d"},
            {"id", "legacy-2d"},
            {"title", "Legacy 2D"},
            {"initialSceneId", "main"},
            {"scenes",
             Json::array(
                 {{{"id", "main"},
                   {"entities",
                    Json::array({{{"id", "hero"},
                                  {"behaviors",
                                   Json::array({{{"id", "b"}, {"scriptId", "legacy_2d"}}})}}})}}})},
            {"scripts", Json::array({{{"id", "legacy_2d"}, {"source", legacy2dSrc}}})},
        };
        checkLegacyJsRejection(legacyOmitted2d, "legacy_2d", legacy2dSrc,
                               "M6: v5 2D omitted-language JS script preserves source and is "
                               "explicitly rejected by Session");

        auto legacyExplicit2d = legacyOmitted2d;
        legacyExplicit2d["scripts"][0]["language"] = "js";
        checkLegacyJsRejection(legacyExplicit2d, "legacy_2d", legacy2dSrc,
                               "M6: v5 2D explicit language=js script preserves source and is "
                               "explicitly rejected by Session");
      }

      // M1/M3a: JS syntax tagged as Luau is routed to Luau and rejected cleanly (never silently run
      // as JS)
      auto luauActor = entity("actor", {0, 0, 0});
      luauActor["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "luau_s"}}});
      auto luauDoc = document(
          Json::array({luauActor}),
          Json::array({{{"id", "luau_s"}, {"language", "luau"}, {"source", "i => ({})"}}}));
      bool luauRejected = false;
      try {
        Session luauSession(luauDoc);
      } catch (const Error &err) {
        luauRejected = (err.code == "SCRIPT_ERROR" &&
                        std::string(err.what()).find("Luau") != std::string::npos);
      }
      require(luauRejected, "M3a: Session rejects invalid JS syntax tagged as Luau");

      // M6: Build fingerprint includes Luau version provenance and drops retired QuickJS
      require(Session::buildIdentity().find("luau0.748") != std::string_view::npos &&
                  Session::buildIdentity().find("quickjs") == std::string_view::npos,
              "M6: Session::buildIdentity() must include luau0.748 and exclude quickjs");

      // F14: Pre-migration save JSON entries load cleanly into migrated Luau games
      {
        auto saveActor = entity("saver", {0, 0, 0});
        saveActor["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "save_luau"}}});
        auto saveDoc = document(
            Json::array({saveActor}),
            Json::array({{{"id", "save_luau"},
                          {"language", "luau"},
                          {"source", "return function(ctx)\n"
                                     "  local loaded = ctx.input.loaded or {}\n"
                                     "  if #loaded > 0 and type(loaded[1].data) == 'table' then\n"
                                     "    ctx.state.restoredVersion = loaded[1].data.version\n"
                                     "    ctx.state.restoredCoins = loaded[1].data.coins\n"
                                     "    return { commands = { { kind = 'score', amount = "
                                     "loaded[1].data.coins } } }\n"
                                     "  end\n"
                                     "  return {}\n"
                                     "end"}}}));
        Session saveSession(saveDoc, 19);
        TickInput loadInput;
        loadInput.loaded.push_back(LoadedSaveEntry{
            "progress", "slot_1",
            schema::OpaqueJson{R"({"version":1,"coins":42,"migratedFrom":"legacy-js"})"}});
        const auto frame = std::get<schema::NativeFrame3D>(saveSession.stepTyped(loadInput));
        require(frame.score == 42.0,
                "F14: Pre-migration LoadedSaveEntry loads cleanly into migrated Luau Session");
        const auto snap = saveSession.snapshot();
        require(snap.at("states").at("saver/b").at("restoredVersion") == 1 &&
                    snap.at("states").at("saver/b").at("restoredCoins") == 42,
                "F14: Migrated Luau script preserves pre-migration save JSON fields");
      }

      // M3a: End-to-end 3D Luau gameplay, snapshot/restore, onLateUpdate, and onDestroy
      auto luauHero = entity("hero", {0, 1, 0});
      luauHero["behaviors"] = Json::array({{{"id", "ctrl"}, {"scriptId", "hero_luau"}}});
      auto luauPlayDoc = document(
          Json::array({luauHero}),
          Json::array(
              {{{"id", "hero_luau"},
                {"language", "luau"},
                {"source", "return {\n"
                           "  onStart = function(ctx)\n"
                           "    ctx.state.steps = 0\n"
                           "    ctx.state.emptyArr = ctx.array()\n"
                           "    ctx.state.marker = ctx.null\n"
                           "  end,\n"
                           "  onFixedUpdate = function(ctx)\n"
                           "    ctx.state.steps = (ctx.state.steps or 0) + 1\n"
                           "    ctx.command({ kind = 'score', amount = 2 })\n"
                           "    ctx.command({ kind = 'setVisual', rotation = {0, 0, 0, 1} })\n"
                           "  end,\n"
                           "  onLateUpdate = function(ctx)\n"
                           "    ctx.command({ kind = 'score', amount = 3 })\n"
                           "    if ctx.state.steps == 2 then\n"
                           "      ctx.command({ kind = 'despawn' })\n"
                           "    end\n"
                           "  end,\n"
                           "  onDestroy = function(ctx)\n"
                           "    ctx.command({ kind = 'score', amount = 10 })\n"
                           "  end,\n"
                           "}"}}}));
      Session luauPlay(luauPlayDoc, 77);
      const auto f1 = luauPlay.step();
      require(f1.at("score") == 5,
              "M3a 3D Luau tick 1: onFixedUpdate (+2) + onLateUpdate (+3) = 5");
      const auto snap1 = luauPlay.snapshot();
      const auto f2 = luauPlay.step();
      require(f2.at("score") == 20, "M3a 3D Luau tick 2: +2 +3 +10 (onDestroy) = 20");
      luauPlay.restore(snap1);
      const auto f2Replay = luauPlay.step();
      require(f2Replay.at("score") == 20 && f2Replay.at("tick") == f2.at("tick"),
              "M3a 3D Luau snapshot/restore replays identically");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // R3 regression (#8077): Honor 3D document & scene gravity in Jolt
      auto makeDropDoc = [](std::optional<Json> docGravity, std::optional<Json> sceneGravity) {
        auto ball = entity("ball", {0, 5, 0});
        ball["body"] = {{"type", "dynamic"}, {"velocity", {0, 0, 0}}};
        ball["collider"] = {{"shape", "sphere"}, {"radius", 0.5}};
        auto doc = document(Json::array({ball}));
        if (docGravity.has_value()) {
          doc["gravity"] = *docGravity;
        }
        if (sceneGravity.has_value()) {
          doc["scenes"][0]["gravity"] = *sceneGravity;
        }
        return doc;
      };
      auto ballYAndVy = [](const Json &frame) {
        const auto &b = frame.at("entities")[0];
        return std::pair<double, double>{b.at("transform").at("position")[1].get<double>(),
                                         b.at("velocity")[1].get<double>()};
      };

      // 1. Default omitted gravity falls at -9.81 m/s^2
      {
        Session defaultGrav(makeDropDoc(std::nullopt, std::nullopt));
        for (int i = 0; i < 15; ++i) {
          defaultGrav.step();
        }
        const auto [y, vy] = ballYAndVy(defaultGrav.frame());
        require(y < 4.8 && vy < -2.0, "Default omitted 3D gravity pulls dynamic body downward");
      }

      // 2. Zero gravity keeps dynamic body stationary
      {
        Session zeroGrav(makeDropDoc(Json::array({0.0, 0.0, 0.0}), std::nullopt));
        for (int i = 0; i < 20; ++i) {
          zeroGrav.step();
        }
        const auto [y, vy] = ballYAndVy(zeroGrav.frame());
        require(std::abs(y - 5.0) < 1e-6 && std::abs(vy) < 1e-6,
                "3D document gravity [0, 0, 0] keeps dynamic body stationary");
      }

      // 3. Upward gravity lifts dynamic body and survives snapshot/restore
      {
        Session upGrav(makeDropDoc(Json::array({0.0, 9.81, 0.0}), std::nullopt));
        for (int i = 0; i < 10; ++i) {
          upGrav.step();
        }
        const auto snap = upGrav.snapshot();
        for (int i = 0; i < 10; ++i) {
          upGrav.step();
        }
        const auto [yCont, vyCont] = ballYAndVy(upGrav.frame());
        require(yCont > 5.3 && vyCont > 2.5,
                "3D document gravity [0, 9.81, 0] accelerates dynamic body upward");
        upGrav.restore(snap);
        for (int i = 0; i < 10; ++i) {
          upGrav.step();
        }
        const auto [yRestored, vyRestored] = ballYAndVy(upGrav.frame());
        require(std::abs(yRestored - yCont) < 1e-6 && std::abs(vyRestored - vyCont) < 1e-6,
                "Custom 3D gravity persists across snapshot restore");
      }

      // 4. Scene-level gravity overrides document-level gravity
      {
        Session sceneOverride(
            makeDropDoc(Json::array({0.0, -9.81, 0.0}), Json::array({0.0, 9.81, 0.0})));
        for (int i = 0; i < 15; ++i) {
          sceneOverride.step();
        }
        const auto [y, vy] = ballYAndVy(sceneOverride.frame());
        require(y > 5.2 && vy > 2.0, "3D scene gravity overrides document gravity");
      }

      // 5. Out-of-bounds gravity is rejected by schema validation
      expectError(
          [&] { Session invalid(makeDropDoc(Json::array({0.0, 5000.0, 0.0}), std::nullopt)); });
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // R1 regression: Cancellation during physics_->stepTyped() rolls back atomically
      // when pre-physics mutations exist, and marks irrecoverable (refusing snapshot/frame)
      // when an uncheckpointed physics step is interrupted mid-flight.
      {
        auto doc = scripted("return function() return { commands = { "
                            "{ kind = 'score', amount = 5 }, "
                            "{ kind = 'health', amount = -10 }, "
                            "{ kind = 'ui', id = 'hud', text = 'mutated' } } } end");
        doc["scenes"][0]["entities"].push_back(dynamic("ball", {0, 5, 0}));
        doc["scenes"][0]["entities"].push_back(ground());
        doc["presentation"] = {{"aspectRatio", 16. / 9.}, {"hudWidth", 1280}, {"hudHeight", 720}};
        doc["ui"] = {
            {"nodes", Json::array({{{"kind", "text"}, {"id", "hud"}, {"text", "initial"}}})}};
        Session s(doc);
        const auto before = s.snapshot();
        int checks = 0;
        // Call 1: start of stepTyped; Call 2: before behavior; Call 3: pre-commit;
        // Call 4: inside PhysicsWorld::stepTyped().
        setCancellationCheck([&] {
          if (++checks == 4) {
            throw Error("cancelled", "cancel during physics step");
          }
        });
        std::string errCode;
        try {
          s.step();
        } catch (const Error &e) {
          errCode = e.code;
        }
        setCancellationCheck({});
        require(errCode == "cancelled" && checks == 4,
                "R1: Cancellation triggered inside physics step");
        require(!s.irrecoverable(),
                "R1: Staged pre-physics mutations capture full checkpoint for atomic rollback");
        require(
            s.snapshot() == before && s.frame().at("score") == 0 &&
                s.frame().at("ui").at("nodes")[0].at("text") == "initial",
            "R1: Cancellation during physics rolls back score, health, UI, and physics atomically");
        s.restore(before);
        const auto resumed = s.step();
        require(resumed.at("tick") == 1 && resumed.at("score") == 5 &&
                    resumed.at("ui").at("nodes")[0].at("text") == "mutated",
                "R1: Restored session after physics cancellation resumes cleanly");
      }
      {
        // Pure unscripted physics tick interrupted inside PhysicsWorld::stepTyped():
        // no full checkpoint was taken, so session must become irrecoverable and refuse
        // snapshot/frame.
        auto hero = entity("hero", {0, 1, 0});
        hero["character"] = Json::object();
        hero["collider"] = {{"shape", "capsule"}};
        Session s(document(Json::array({hero, dynamic("ball", {0, 5, 0}), ground()})));
        int checks = 0;
        // Call 1: start of stepTyped; Call 2: pre-commit; Call 3: inside PhysicsWorld::stepTyped().
        setCancellationCheck([&] {
          if (++checks == 3) {
            throw Error("cancelled", "cancel during uncheckpointed physics step");
          }
        });
        std::string errCode;
        try {
          s.step({{"move", {1, 0, 0}}});
        } catch (const Error &e) {
          errCode = e.code;
        }
        setCancellationCheck({});
        require(errCode == "cancelled" && checks == 3,
                "R1: Unscripted cancellation triggered inside physics step");
        require(s.irrecoverable(),
                "R1: Uncheckpointed physics interruption marks session irrecoverable");
        auto expectFaulted = [](const std::function<void()> &fn, const char *msg) {
          std::string code;
          try {
            fn();
          } catch (const Error &e) {
            code = e.code;
          }
          require(code == "session_faulted", msg);
        };
        expectFaulted([&] { (void)s.snapshot(); },
                      "R1: snapshot() refuses on irrecoverable session");
        expectFaulted([&] { (void)s.snapshotTyped(); },
                      "R1: snapshotTyped() refuses on irrecoverable session");
        expectFaulted([&] { (void)s.frame(); }, "R1: frame() refuses on irrecoverable session");
        expectFaulted([&] { (void)s.frameTyped(); },
                      "R1: frameTyped() refuses on irrecoverable session");
      }
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // R14 regression: applyHealthDelta emplaces NativeGameGameplay (dirtying pools)
      // without structural spawns/despawns; pool order must still sync before gameplay/score
      // iteration so live runs and restored snapshots produce identical order and scores.
      auto ctrl = entity("ctrl");
      ctrl["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "ctrl"}}});
      auto zEnt = entity("z_target", {10, 0, 0}); // No authored gameplay
      auto aEnt = entity("a_target", {12, 0, 0}); // No authored gameplay
      auto hero = entity("hero", {0, 0.5, 0});
      hero["body"] = {{"type", "kinematic"}};
      hero["collider"] = {{"shape", "box"}, {"halfExtents", {2, 2, 2}}};
      // Non-associative IEEE-754 collectible scores within [-1e6, 1e6]:
      // canonical ID order ("c1", "c2", "c3"): ((0.0 + 0.1) + 0.2) + 0.3.
      auto makeCol = [](std::string id, double scoreVal) {
        auto c = entity(std::move(id), {0, 0.5, 0});
        c["collider"] = {{"shape", "box"}, {"halfExtents", {0.5, 0.5, 0.5}}, {"sensor", true}};
        c["gameplay"] = {{"collectible", true}, {"scoreValue", scoreVal}};
        return c;
      };
      auto doc = document(
          Json::array(
              {ctrl, zEnt, aEnt, hero, makeCol("c1", 0.1), makeCol("c2", 0.2), makeCol("c3", 0.3)}),
          Json::array(
              {{{"id", "ctrl"},
                {"language", "luau"},
                {"source",
                 "return { onUpdate = function(ctx)\n"
                 "  if ctx.tick == 0 then\n"
                 "    ctx.command({ kind = 'health', entityId = 'z_target', amount = -15 })\n"
                 "    ctx.command({ kind = 'health', entityId = 'a_target', amount = -5 })\n"
                 "  end\n"
                 "end }"}}}));
      Session live(doc);
      const auto initialSnap = live.snapshot();
      const auto f1 = live.step(); // tick 0 -> 1: emplaces gameplay on z_target then a_target, then
                                   // collects c1/c2/c3
      const auto snapAfter1 = live.snapshot();
      const auto f2 = live.step();
      live.restore(snapAfter1);
      auto f2Restored = live.step();
      f2Restored["generation"] = f2.at("generation");
      const double expectedScore = ((0.0 + 0.1) + 0.2) + 0.3;
      require(f1.at("score").get<double>() == expectedScore,
              "R14: Collectible score summation runs in canonical sorted pool order after "
              "applyHealthDelta");
      require(f2Restored == f2,
              "R14: Post-applyHealthDelta tick matches restored snapshot identically");
      live.restore(initialSnap);
      auto f1Replayed = live.step();
      f1Replayed["generation"] = f1.at("generation");
      require(f1Replayed == f1, "R14: Replay from initial snapshot matches live run identically");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // R15 regression: Failed tick restores previous tick's presentationEvents, hostRequests, and
      // logs instead of wiping them (both for lightweight pre-commit rollback and full-checkpoint
      // rollback).
      auto runR15Check = [](const std::string &failScript, const char *label) {
        auto doc = scripted(failScript);
        doc["assets"] = Json::array({{{"id", "sfx1"},
                                      {"kind", "audio"},
                                      {"path", "sfx1.wav"},
                                      {"size", 1},
                                      {"digest", std::string(64, 'a')}},
                                     {{"id", "sfx2"},
                                      {"kind", "audio"},
                                      {"path", "sfx2.wav"},
                                      {"size", 1},
                                      {"digest", std::string(64, 'b')}}});
        Session s(doc);
        const auto committed = s.step();
        require(committed.at("tick") == 1 && committed.at("logs").size() == 1 &&
                    committed.at("presentationEvents").size() == 1 &&
                    committed.at("hostRequests").size() == 1,
                "R15: Tick 1 commits logs, presentationEvents, and hostRequests");
        expectError([&] { s.step(); });
        const auto afterFail = s.frame();
        require(afterFail.at("tick") == 1 && afterFail.at("logs") == committed.at("logs") &&
                    afterFail.at("presentationEvents") == committed.at("presentationEvents") &&
                    afterFail.at("hostRequests") == committed.at("hostRequests"),
                label);
      };
      // Lightweight rollback (failure during main script phase before commit).
      runR15Check("return { onUpdate = function(ctx)\n"
                  "  if ctx.tick == 0 then\n"
                  "    log('committed-tick-0')\n"
                  "    ctx.command({ kind = 'audio', assetId = 'sfx1', volume = 0.5 })\n"
                  "    ctx.command({ kind = 'save', scope = 'progress', slot = 'slot1', data = { v "
                  "= 1 } })\n"
                  "  else\n"
                  "    log('transient-tick-1')\n"
                  "    error('fail tick 1')\n"
                  "  end\n"
                  "end }",
                  "R15: Lightweight rollback preserves previous tick logs, presentationEvents, and "
                  "hostRequests");
      // Full-checkpoint rollback (failure during post-physics onLateUpdate).
      runR15Check("return {\n"
                  "  onUpdate = function(ctx)\n"
                  "    if ctx.tick == 0 then\n"
                  "      log('committed-tick-0')\n"
                  "      ctx.command({ kind = 'audio', assetId = 'sfx1', volume = 0.5 })\n"
                  "      ctx.command({ kind = 'save', scope = 'progress', slot = 'slot1', data = { "
                  "v = 1 } })\n"
                  "    else\n"
                  "      log('transient-tick-1')\n"
                  "      ctx.command({ kind = 'audio', assetId = 'sfx2', volume = 0.5 })\n"
                  "      ctx.command({ kind = 'save', scope = 'progress', slot = 'slot2', data = { "
                  "v = 2 } })\n"
                  "    end\n"
                  "  end,\n"
                  "  onLateUpdate = function(ctx)\n"
                  "    if ctx.tick == 1 then error('fail lateUpdate tick 1') end\n"
                  "  end,\n"
                  "}",
                  "R15: Full-checkpoint rollback preserves previous tick logs, presentationEvents, "
                  "and hostRequests");
    }
    {
      std::cerr << "Session case " << ++caseIndex << "\n";
      // M3b: Zero-JSON hot-path proof across 60 Luau ticks with nested state, authored props,
      // emit events with nested data, snapshotTyped -> restoreTyped, and rollback safety.
      auto e = entity("luau_actor");
      e["behaviors"] = Json::array(
          {{{"id", "brain"},
            {"scriptId", "luau_brain"},
            {"props", {{"step", 3}, {"label", "probe"}, {"weights", Json::array({1, 2, 3})}}}}});
      const std::string luauSource =
          "return {\n"
          "  onStart = function(ctx)\n"
          "    ctx.state.ticks = 0\n"
          "    ctx.state.received = 0\n"
          "    ctx.state.lastSeq = -1\n"
          "    ctx.state.negZero = -0.0\n"
          "    ctx.state.emptyArr = ctx.array()\n"
          "    ctx.state.emptyObj = ctx.object()\n"
          "    ctx.state.marker = ctx.null\n"
          "    ctx.state.nested = { label = ctx.props.label, sum = 0, history = ctx.array() }\n"
          "  end,\n"
          "  onEvent = function(ctx)\n"
          "    if ctx.event.kind == 'emit' and ctx.event.name == 'pulse' then\n"
          "      ctx.state.received = ctx.state.received + 1\n"
          "      ctx.state.lastSeq = ctx.event.data.seq\n"
          "      ctx.state.nested.sum = ctx.state.nested.sum + ctx.event.data.delta\n"
          "    end\n"
          "  end,\n"
          "  onFixedUpdate = function(ctx)\n"
          "    ctx.state.ticks = ctx.state.ticks + 1\n"
          "    local h = ctx.state.nested.history\n"
          "    if #h < 8 then\n"
          "      h[#h + 1] = ctx.tick\n"
          "    end\n"
          "    if ctx.input.actions and ctx.input.actions.failNow then\n"
          "      ctx.state.ticks = 99999\n"
          "      error('intentional rollback test')\n"
          "    end\n"
          "    ctx.command({\n"
          "      kind = 'emit',\n"
          "      name = 'pulse',\n"
          "      data = { seq = ctx.tick, delta = ctx.props.step + ctx.props.weights[2] }\n"
          "    })\n"
          "    ctx.command({ kind = 'score', amount = 1 })\n"
          "  end\n"
          "}\n";
      auto doc = document(
          Json::array({e}),
          Json::array({{{"id", "luau_brain"}, {"language", "luau"}, {"source", luauSource}}}));
      Session session(doc, 77);
      session.resetLuauHotPathStats();

      SessionSnapshot snapAt30;
      for (int t = 0; t < 60; ++t) {
        const auto frame = session.stepTyped(TickInput{});
        const auto &f3d = std::get<schema::NativeFrame3D>(frame);
        require(f3d.tick == t + 1 && f3d.score == static_cast<double>(t + 1),
                "M3b: Luau 60-tick run advances tick and score cleanly");
        if (t == 29) {
          snapAt30 = session.snapshotTyped();
        }
      }
      require(session.luauHotPathJsonParses() == 0,
              "M3b: 60 Luau ticks with nested state, props & emit events perform 0 JSON parses");
      require(session.luauHotPathJsonStringifies() == 0,
              "M3b: 60 Luau ticks with nested state, props & emit events perform 0 JSON "
              "stringifies");

      const SessionSnapshot snapAt60 = session.snapshotTyped();
      const Json state60 = Json::parse(snapAt60.states.at("luau_actor/brain").raw);
      require(state60.at("ticks") == 60 && state60.at("received") == 59 &&
                  state60.at("lastSeq") == 58 && state60.at("negZero") == 0 &&
                  state60.at("emptyArr").is_array() && state60.at("emptyArr").empty() &&
                  state60.at("emptyObj").is_object() && state60.at("emptyObj").empty() &&
                  state60.at("marker").is_null() && state60.at("nested").at("label") == "probe" &&
                  state60.at("nested").at("sum") == 59 * 5 &&
                  state60.at("nested").at("history") == Json::array({0, 1, 2, 3, 4, 5, 6, 7}),
              "M3b: Snapshot preserves exact nested Luau ScriptValue state");

      // Rollback safety: failing tick does not corrupt committed ScriptValue state
      TickInput failInput;
      failInput.actions["failNow"] = true;
      expectError([&] { (void)session.stepTyped(failInput); });
      const SessionSnapshot afterFailSnap = session.snapshotTyped();
      require(afterFailSnap.tick == snapAt60.tick && afterFailSnap.states == snapAt60.states &&
                  afterFailSnap.events == snapAt60.events,
              "M3b: Failed Luau tick rolls back copy-on-write ScriptValue state and events");

      // Restore typed snapshot from tick 30 and replay 30 ticks -> exact match + 0 hot-path JSON!
      session.restoreTyped(snapAt30);
      session.resetLuauHotPathStats();
      for (int t = 30; t < 60; ++t) {
        (void)session.stepTyped(TickInput{});
      }
      require(session.luauHotPathJsonParses() == 0 && session.luauHotPathJsonStringifies() == 0,
              "M3b: Post-restoreTyped 30 Luau ticks also perform 0 JSON parses and 0 stringifies");
      const SessionSnapshot replayed60 = session.snapshotTyped();
      require(replayed60.tick == snapAt60.tick && replayed60.states == snapAt60.states &&
                  replayed60.events == snapAt60.events && replayed60.score == snapAt60.score,
              "M3b: snapshotTyped -> restoreTyped replays exact nested Luau state and events");
    }
    {
      // A4: 3D multiplayer — 4 players, independent movement, adjacent-tick jumps, cameras,
      // private HUDs, unowned character isolation, sequence/missing-input/look-impulse rules,
      // disconnect grace/resume/expiry, Luau lifecycle hooks (zero hot-path JSON), rollback,
      // snapshot/restore while button held, scene transition epoch, and headless server mode.
      auto makeChar = [](const std::string &id, double x, double z,
                         std::optional<int> spawnSlot, const std::string &scriptId) {
        auto e = entity(id, {x, 1.0, z});
        e["character"] = {{"speed", 6.0}, {"jumpSpeed", 7.0}};
        e["collider"] = {{"shape", "capsule"}, {"radius", 0.4}, {"halfHeight", 0.5}};
        if (spawnSlot.has_value()) {
          e["playerSpawn"] = {{"slot", *spawnSlot}, {"team", *spawnSlot % 2 == 0 ? "red" : "blue"}};
        }
        if (!scriptId.empty()) {
          e["behaviors"] = Json::array({{{"id", "brain"}, {"scriptId", scriptId}}});
        }
        return e;
      };

      const std::string controllerLuau =
          "return {\n"
          "  onStart = function(ctx)\n"
          "    ctx.state.joins = ctx.array()\n"
          "    ctx.state.leaves = ctx.array()\n"
          "    ctx.state.resumes = ctx.array()\n"
          "  end,\n"
          "  onPlayerJoin = function(ctx)\n"
          "    if ctx.player.playerId ~= ctx.event.playerId or ctx.player.slot ~= ctx.event.slot "
          "or ctx.player.entityId ~= ctx.event.entityId then\n"
          "      error('player/event mismatch')\n"
          "    end\n"
          "    table.insert(ctx.state.joins, { id = ctx.player.playerId, slot = ctx.player.slot, "
          "entity = ctx.player.entityId })\n"
          "  end,\n"
          "  onPlayerLeave = function(ctx)\n"
          "    table.insert(ctx.state.leaves, { id = ctx.player.playerId, slot = ctx.player.slot, "
          "entity = ctx.player.entityId })\n"
          "  end,\n"
          "  onPlayerResume = function(ctx)\n"
          "    table.insert(ctx.state.resumes, { id = ctx.player.playerId, slot = ctx.player.slot, "
          "entity = ctx.player.entityId })\n"
          "  end,\n"
          "  onFixedUpdate = function(ctx)\n"
          "    if ctx.tick == 0 then\n"
          "      ctx.command({ kind = 'ui', id = 'banner', text = 'MATCH_LIVE' })\n"
          "      ctx.command({ kind = 'score', amount = 5 })\n"
          "    end\n"
          "  end\n"
          "}\n";

      const std::string playerLuau =
          "return {\n"
          "  onStart = function(ctx)\n"
          "    ctx.state.jumpEdges = 0\n"
          "    ctx.state.fireEdges = 0\n"
          "    ctx.state.sawInput = false\n"
          "  end,\n"
          "  onFixedUpdate = function(ctx)\n"
          "    if ctx.input and ctx.input.move then\n"
          "      ctx.state.sawInput = true\n"
          "    end\n"
          "    if ctx.input and ctx.input.jumpEdge then\n"
          "      ctx.state.jumpEdges = ctx.state.jumpEdges + 1\n"
          "    end\n"
          "    if ctx.input and ctx.input.actionEdges and ctx.input.actionEdges.fire then\n"
          "      ctx.state.fireEdges = ctx.state.fireEdges + 1\n"
          "      ctx.command({ kind = 'score', amount = 10 })\n"
          "    end\n"
          "    if ctx.player then\n"
          "      ctx.command({ kind = 'ui', id = 'status', text = 'P' .. tostring(ctx.player.slot) "
          ".. ':' .. tostring(ctx.state.fireEdges) })\n"
          "    end\n"
          "  end\n"
          "}\n";

      auto ctrl = entity("controller", {0.0, 5.0, 0.0});
      ctrl["behaviors"] = Json::array({{{"id", "mgr"}, {"scriptId", "controller_luau"}}});

      auto mpDoc = document(
          Json::array({ground(), ctrl, makeChar("p0", -4.0, 0.0, 0, "player_luau"),
                       makeChar("p1", 4.0, 0.0, 1, "player_luau"),
                       makeChar("p2", 0.0, -4.0, 2, "player_luau"),
                       makeChar("p3", 0.0, 4.0, 3, "player_luau"),
                       makeChar("npc", 0.0, 0.0, std::nullopt, "player_luau")}),
          Json::array({{{"id", "controller_luau"}, {"language", "luau"}, {"source", controllerLuau}},
                       {{"id", "player_luau"}, {"language", "luau"}, {"source", playerLuau}}}));
      mpDoc["multiplayer"] = {
          {"enabled", true}, {"maxPlayers", 4}, {"snapshotRate", 20}, {"reconnectGraceSeconds", 0.1}};
      mpDoc["camera"] = {{"kind", "firstPerson"},
                         {"targetId", "p0"},
                         {"offset", {0.0, 0.65, 0.0}},
                         {"sensitivity", 0.01}};
      mpDoc["scenes"][0]["environment"] = {
          {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
      mpDoc["presentation"] = {{"aspectRatio", 16. / 9.}, {"hudWidth", 1280}, {"hudHeight", 720}};
      mpDoc["ui"] = {{"nodes",
                      Json::array({{{"id", "banner"}, {"kind", "text"}, {"text", "LOBBY"}},
                                   {{"id", "status"}, {"kind", "text"}, {"text", "IDLE"}}})}};

      Session mp(mpDoc, 101);
      mp.resetLuauHotPathStats();
      require(mp.matchEpoch() == 1, "A4: initial matchEpoch is 1");

      const PlayerId p0 = mp.joinPlayer();
      const PlayerId p1 = mp.joinPlayer();
      const PlayerId p2 = mp.joinPlayer(2);
      const PlayerId p3 = mp.joinPlayer();
      require(p0 == 1 && p1 == 2 && p2 == 3 && p3 == 4, "A4: PlayerIds assigned monotonically");
      require(mp.roster().size() == 4, "A4: roster tracks 4 joined players");
      require(mp.ownerOfEntity("p0") == p0 && mp.ownerOfEntity("p1") == p1 &&
                  mp.ownerOfEntity("p2") == p2 && mp.ownerOfEntity("p3") == p3 &&
                  !mp.ownerOfEntity("npc").has_value(),
              "A4: entity ownership maps spawn slots and leaves npc unowned");

      // Duplicate slot & room-full rejection
      bool roomFullRejected = false;
      try {
        (void)mp.joinPlayer();
      } catch (const Error &e) {
        roomFullRejected = e.code == "room_full";
      }
      require(roomFullRejected, "A4: 5th player rejected when room is full");

      // Let characters settle onto the floor for 10 ticks
      for (int i = 0; i < 10; ++i) {
        (void)mp.stepMultiplayerTyped(MultiplayerTickInput{});
      }
      require(mp.luauHotPathJsonParses() == 0 && mp.luauHotPathJsonStringifies() == 0,
              "A4: multiplayer Luau hooks & input run with zero hot-path JSON");

      auto findEntity3D = [](const schema::NativeFrame3D &f, std::string_view id) {
        for (const auto &e : f.entities) {
          if (e.id == id) {
            return e;
          }
        }
        throw std::runtime_error("Missing entity in 3D frame");
      };
      auto findUiText3D = [](const schema::NativeFrame3D &f, std::string_view id) -> std::string {
        require(f.ui.has_value(), "A4: expected UI frame");
        for (const auto &node : f.ui->nodes) {
          if (const auto *t = std::get_if<schema::NativeGameUiTreeNodesItemText>(&node)) {
            if (t->id == id) {
              return t->text;
            }
          }
        }
        throw std::runtime_error("Missing UI text node");
      };

      const auto beforeMove = std::get<schema::NativeFrame3D>(mp.frameTyped());
      const auto npcStart = findEntity3D(beforeMove, "npc").transform.position;

      // Tick A: 4 players move in opposite directions, p0 jumps + fires, p0 & p1 rotate cameras
      // independently (submitted out of PlayerId order to verify deterministic sorting).
      MultiplayerTickInput tickA;
      {
        PlayerInputFrame f3;
        f3.playerId = p3;
        f3.sequence = 1;
        f3.input.move = Vec3{0.0, 0.0, -1.0};
        tickA.players.push_back(f3);

        PlayerInputFrame f1;
        f1.playerId = p1;
        f1.sequence = 1;
        f1.input.move = Vec3{-1.0, 0.0, 0.0};
        f1.input.jump = false;
        f1.input.look = schema::NativeGame2dVector{-50.0, 20.0};
        tickA.players.push_back(f1);

        PlayerInputFrame f0;
        f0.playerId = p0;
        f0.sequence = 1;
        f0.input.move = Vec3{1.0, 0.0, 0.0};
        f0.input.jump = true;
        f0.input.actions["fire"] = true;
        f0.input.look = schema::NativeGame2dVector{50.0, 0.0};
        tickA.players.push_back(f0);

        PlayerInputFrame f2;
        f2.playerId = p2;
        f2.sequence = 1;
        f2.input.move = Vec3{0.0, 0.0, 1.0};
        tickA.players.push_back(f2);
      }
      const auto afterA = std::get<schema::NativeFrame3D>(mp.stepMultiplayerTyped(tickA));
      const auto p0A = findEntity3D(afterA, "p0");
      const auto p1A = findEntity3D(afterA, "p1");
      const auto p2A = findEntity3D(afterA, "p2");
      const auto p3A = findEntity3D(afterA, "p3");
      const auto npcA = findEntity3D(afterA, "npc");
      require(p0A.transform.position[0] > -4.0 && p1A.transform.position[0] < 4.0 &&
                  p2A.transform.position[2] > -4.0 && p3A.transform.position[2] < 4.0,
              "A4: 4 players move independently in opposite directions");
      require(p0A.velocity.has_value() && (*p0A.velocity)[1] > 1.0,
              "A4: p0 jumps on tick A rising edge");
      require(!p1A.velocity.has_value() || (*p1A.velocity)[1] <= 0.1,
              "A4: p1 does not jump on tick A");
      require(std::abs(npcA.transform.position[0] - npcStart[0]) < 1e-6 &&
                  std::abs(npcA.transform.position[2] - npcStart[2]) < 1e-6,
              "A4: unowned npc stays unaffected by player inputs");

      // Snapshot while p0 holds jump + fire to verify restore preserves rising edge history.
      const SessionSnapshot heldSnap = mp.snapshotTyped();
      const Json heldJsonSnap = mp.snapshot();

      // Tick B (adjacent tick): p0 STILL holds jump+fire (no new edges!), p1 presses jump+fire
      // (fires fresh edges on tick B!).
      MultiplayerTickInput tickB;
      {
        PlayerInputFrame f0;
        f0.playerId = p0;
        f0.sequence = 2;
        f0.input.move = Vec3{1.0, 0.0, 0.0};
        f0.input.jump = true;
        f0.input.actions["fire"] = true;
        tickB.players.push_back(f0);

        PlayerInputFrame f1;
        f1.playerId = p1;
        f1.sequence = 2;
        f1.input.move = Vec3{-1.0, 0.0, 0.0};
        f1.input.jump = true;
        f1.input.actions["fire"] = true;
        tickB.players.push_back(f1);
      }
      const auto afterB = std::get<schema::NativeFrame3D>(mp.stepMultiplayerTyped(tickB));
      const auto p1B = findEntity3D(afterB, "p1");
      require(p1B.velocity.has_value() && (*p1B.velocity)[1] > 1.0,
              "A4: p1 jumps independently on adjacent tick B");

      const SessionSnapshot afterBSnap = mp.snapshotTyped();
      const Json p0StateB = Json::parse(afterBSnap.states.at("p0/brain").raw);
      const Json p1StateB = Json::parse(afterBSnap.states.at("p1/brain").raw);
      const Json npcStateB = Json::parse(afterBSnap.states.at("npc/brain").raw);
      const Json ctrlStateB = Json::parse(afterBSnap.states.at("controller/mgr").raw);
      require(p0StateB.at("jumpEdges") == 1 && p0StateB.at("fireEdges") == 1,
              "A4: p0 held jump/fire did not double-trigger edge on adjacent tick");
      require(p1StateB.at("jumpEdges") == 1 && p1StateB.at("fireEdges") == 1,
              "A4: p1 jump/fire edges fired independently on adjacent tick");
      require(npcStateB.at("sawInput") == false && npcStateB.at("jumpEdges") == 0,
              "A4: unowned npc script receives neutral input");
      require(ctrlStateB.at("joins").size() == 4,
              "A4: onPlayerJoin fired for all 4 joined players");

      // Independent cameras, private HUD overrides, and separate shared vs player scores
      UiWidgetOverride p0Secret;
      p0Secret.text = "P0_SECRET";
      mp.setPlayerUiOverride(p0, "status", p0Secret);
      const auto view0 = std::get<schema::NativeFrame3D>(mp.frameForPlayerTyped(p0));
      const auto view1 = std::get<schema::NativeFrame3D>(mp.frameForPlayerTyped(p1));
      const auto &cam0 = std::get<schema::NativeGameFixedCamera>(view0.camera);
      const auto &cam1 = std::get<schema::NativeGameFixedCamera>(view1.camera);
      require(cam0.position[0] < 0.0 && cam1.position[0] > 0.0,
              "A4: frameForPlayerTyped anchors camera per viewer's controlled entity");
      const double yaw0Before = mp.roster().at(p0).cameraYawPitch->first;
      const double yaw1Before = mp.roster().at(p1).cameraYawPitch->first;
      require(yaw0Before < 0.0 && yaw1Before > 0.0 &&
                  std::abs(cam0.target[0] - cam0.position[0]) > 0.1 &&
                  (cam0.target[0] - cam0.position[0]) * (cam1.target[0] - cam1.position[0]) < 0.0,
              "A4: independent per-player camera look yaw/pitch");
      require(findUiText3D(view0, "banner") == "MATCH_LIVE" &&
                  findUiText3D(view1, "banner") == "MATCH_LIVE",
              "A4: shared UI overrides visible to all viewers");
      require(findUiText3D(view0, "status") == "P0_SECRET" &&
                  findUiText3D(view1, "status") == "P1:1",
              "A4: private UI overrides stay isolated per viewer without leaking");
      require(mp.inspectTyped().score == 5.0 && mp.roster().at(p0).playerScore == 10.0 &&
                  mp.roster().at(p1).playerScore == 10.0 && view0.score == 15.0,
              "A4: shared score stays separate from per-player scores");

      // Missing input held <= 3 ticks then neutralized; look delta never repeated; stale seq rejected
      const double xStartHold = findEntity3D(afterB, "p0").transform.position[0];
      double prevX = xStartHold;
      for (int miss = 1; miss <= 3; ++miss) {
        const auto f = std::get<schema::NativeFrame3D>(mp.stepMultiplayerTyped(MultiplayerTickInput{}));
        const double curX = findEntity3D(f, "p0").transform.position[0];
        require(curX > prevX + 0.01, "A4: missing continuous movement held for <= 3 ticks");
        require(mp.roster().at(p0).missingInputTicks == static_cast<std::uint8_t>(miss),
                "A4: missingInputTicks counts up to 3");
        require(std::abs(mp.roster().at(p0).cameraYawPitch->first - yaw0Before) < 1e-9,
                "A4: look delta impulse is never repeated across missing ticks");
        prevX = curX;
      }
      // 4th missing tick neutralizes movement!
      const auto fNeutral =
          std::get<schema::NativeFrame3D>(mp.stepMultiplayerTyped(MultiplayerTickInput{}));
      const auto p0Neutral = findEntity3D(fNeutral, "p0");
      require(mp.roster().at(p0).missingInputTicks == 4 && p0Neutral.velocity.has_value() &&
                  std::abs((*p0Neutral.velocity)[0]) < 1e-5,
              "A4: missing input neutralized after 3 held ticks");

      // Duplicate & stale sequence rejected (does not move or rotate camera)
      MultiplayerTickInput staleTick;
      PlayerInputFrame staleFrame;
      staleFrame.playerId = p0;
      staleFrame.sequence = 2; // duplicate of lastProcessedSeq == 2
      staleFrame.input.move = Vec3{-1.0, 0.0, 0.0};
      staleFrame.input.look = schema::NativeGame2dVector{99.0, 0.0};
      staleTick.players.push_back(staleFrame);
      const auto fStale = std::get<schema::NativeFrame3D>(mp.stepMultiplayerTyped(staleTick));
      const auto p0Stale = findEntity3D(fStale, "p0");
      require(mp.roster().at(p0).lastProcessedSeq == 2 && p0Stale.velocity.has_value() &&
                  std::abs((*p0Stale.velocity)[0]) < 1e-5 &&
                  std::abs(mp.roster().at(p0).cameraYawPitch->first - yaw0Before) < 1e-9,
              "A4: duplicate/stale input sequence is rejected without moving or turning");

      // Disconnect grace -> resume within window (one roster entry, onPlayerResume fired)
      mp.disconnectPlayer(p0);
      require(mp.roster().at(p0).connectionState == PlayerConnectionState::DisconnectedGrace,
              "A4: disconnectPlayer transitions player to DisconnectedGrace");
      // Slot 0 remains reserved during grace
      bool takenDuringGrace = false;
      try {
        (void)mp.joinPlayer(0);
      } catch (const Error &e) {
        takenDuringGrace = e.code == "room_full" || e.code == "conflict";
      }
      require(takenDuringGrace, "A4: disconnected grace slot stays reserved");
      // Inputs submitted for a DisconnectedGrace player are neutralized
      MultiplayerTickInput graceInput;
      PlayerInputFrame graceFrame;
      graceFrame.playerId = p0;
      graceFrame.sequence = 10;
      graceFrame.input.move = Vec3{1.0, 0.0, 0.0};
      graceInput.players.push_back(graceFrame);
      const auto fGrace = std::get<schema::NativeFrame3D>(mp.stepMultiplayerTyped(graceInput));
      require(std::abs((*findEntity3D(fGrace, "p0").velocity)[0]) < 1e-5,
              "A4: DisconnectedGrace player input is neutralized");
      // Resume within 6-tick grace window
      mp.resumePlayer(p0);
      require(mp.roster().size() == 4 &&
                  mp.roster().at(p0).connectionState == PlayerConnectionState::Connected,
              "A4: resumePlayer restores Connected state with single roster entry");
      (void)mp.stepMultiplayerTyped(MultiplayerTickInput{});
      const Json ctrlAfterResume =
          Json::parse(mp.snapshotTyped().states.at("controller/mgr").raw);
      require(ctrlAfterResume.at("resumes").size() == 1 &&
                  ctrlAfterResume.at("resumes")[0].at("id") == p0 &&
                  ctrlAfterResume.at("leaves").empty(),
              "A4: onPlayerResume fired once on resume within grace window");

      // Disconnect beyond grace window (6 ticks) -> expires and fires onPlayerLeave exactly once
      mp.disconnectPlayer(p0);
      for (int i = 0; i < 8; ++i) {
        (void)mp.stepMultiplayerTyped(MultiplayerTickInput{});
      }
      require(!mp.roster().contains(p0) && !mp.ownerOfEntity("p0").has_value(),
              "A4: expired disconnected player removed from roster and entity ownership released");
      expectError([&] { mp.resumePlayer(p0); });
      const Json ctrlAfterExpire =
          Json::parse(mp.snapshotTyped().states.at("controller/mgr").raw);
      require(ctrlAfterExpire.at("leaves").size() == 1 &&
                  ctrlAfterExpire.at("leaves")[0].at("id") == p0,
              "A4: onPlayerLeave fired exactly once after grace expiry");
      // Slot 0 is now free and reusable, while duplicate slot 1 is still rejected!
      bool dupSlotRejected = false;
      try {
        (void)mp.joinPlayer(1);
      } catch (const Error &e) {
        dupSlotRejected = e.code == "conflict";
      }
      require(dupSlotRejected, "A4: duplicate requested slot rejected with conflict");
      const PlayerId p0Replacement = mp.joinPlayer(0);
      require(mp.roster().at(p0Replacement).spawnSlot == 0 &&
                  mp.ownerOfEntity("p0") == p0Replacement,
              "A4: freed slot 0 can be claimed by a new player after expiry");

      // Restore typed AND JSON snapshot while button held -> preserves roster & edge state!
      for (const bool useJson : {false, true}) {
        if (useJson) {
          mp.restore(heldJsonSnap);
        } else {
          mp.restoreTyped(heldSnap);
        }
        require(mp.roster().size() == 4 && mp.roster().at(p0).previousInput.jump &&
                    mp.roster().at(p0).previousInput.actions.at("fire") &&
                    mp.roster().at(p0).lastProcessedSeq == 1,
                "A4: snapshot/restore preserves roster and held button history");
        (void)mp.stepMultiplayerTyped(tickB);
        const Json p0StateReplayed = Json::parse(mp.snapshotTyped().states.at("p0/brain").raw);
        require(p0StateReplayed.at("jumpEdges") == 1 && p0StateReplayed.at("fireEdges") == 1,
                "A4: restored held button does not spuriously re-trigger jump/action edge");
      }

      // Duplicate playerSpawn.slot in scene rejected explicitly on joinPlayer
      {
        auto dupDoc = document(
            Json::array({ground(), makeChar("a", -1.0, 0.0, 0, ""),
                         makeChar("b", 1.0, 0.0, 0, "")}));
        Session dupSession(dupDoc, 1);
        expectError([&] { (void)dupSession.joinPlayer(); });
      }

      // Script failure after join rolls back atomically (roster, pending onPlayerJoin, tick, state)
      {
        auto failJoinEntity = entity("guard");
        failJoinEntity["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "fail_join"}}});
        auto failDoc = document(
            Json::array({ground(), failJoinEntity, makeChar("hero", 0.0, 0.0, 0, "")}),
            Json::array({{{"id", "fail_join"},
                          {"language", "luau"},
                          {"source",
                           "return { onPlayerJoin = function(ctx) error('join_hook_boom') end }"}}}));
        failDoc["multiplayer"] = {{"enabled", true}, {"maxPlayers", 4}};
        Session failSession(failDoc, 7);
        const PlayerId joinedId = failSession.joinPlayer();
        const SessionSnapshot snapAfterJoin = failSession.snapshotTyped();
        require(snapAfterJoin.pendingPlayerEvents.size() == 1 &&
                    snapAfterJoin.roster.contains(joinedId),
                "A4: pending onPlayerJoin and roster captured in snapshotTyped");
        expectError([&] { (void)failSession.stepMultiplayerTyped(MultiplayerTickInput{}); });
        require(failSession.inspectTyped().faulted, "A4: failed tick marks session faulted");
        const SessionSnapshot afterFail = failSession.snapshotTyped();
        require(afterFail == snapAfterJoin,
                "A4: script failure after join rolls back atomically to exact pre-tick state");
      }

      // Headless server mode skips particle presentation & HUD layout while matching physics state
      {
        auto emitter = entity("sparks", {0.0, 1.0, 0.0});
        emitter["particles"] = {
            {"emitters",
             Json::array({{{"id", "burst"},
                           {"playOnStart", true},
                           {"rate", 30.0},
                           {"lifetime", 1.0},
                           {"speed", 2.0},
                           {"size", 0.2},
                           {"shape", {{"kind", "point"}}},
                           {"color", "#ff8800"}}})}};
        auto hDoc = document(Json::array(
            {ground(), emitter, makeChar("p0", -2.0, 0.0, 0, ""), makeChar("p1", 2.0, 0.0, 1, "")}));
        hDoc["multiplayer"] = {{"enabled", true}, {"maxPlayers", 2}};
        hDoc["scenes"][0]["environment"] = {
            {"postProcessing", {{"toneMapping", "agx"}, {"antialias", "smaa"}}}};
        hDoc["presentation"] = {{"aspectRatio", 16. / 9.}, {"hudWidth", 1280}, {"hudHeight", 720}};
        hDoc["ui"] = {{"nodes", Json::array({{{"id", "hud_lbl"}, {"kind", "text"}, {"text", "HI"}}})}};
        Session fullSession(hDoc, 55);
        Session headlessSession(hDoc, 55);
        const PlayerId fp0 = fullSession.joinPlayer();
        const PlayerId fp1 = fullSession.joinPlayer();
        const PlayerId hp0 = headlessSession.joinPlayer();
        const PlayerId hp1 = headlessSession.joinPlayer();
        require(fp0 == hp0 && fp1 == hp1, "A4: deterministic player IDs across sessions");

        schema::NativeFrame3D lastFull;
        schema::NativeFrame3D lastHeadless;
        for (std::uint32_t seq = 1; seq <= 12; ++seq) {
          MultiplayerTickInput inFull;
          PlayerInputFrame m0;
          m0.playerId = fp0;
          m0.sequence = seq;
          m0.input.move = Vec3{1.0, 0.0, 0.0};
          m0.input.jump = (seq == 5);
          PlayerInputFrame m1;
          m1.playerId = fp1;
          m1.sequence = seq;
          m1.input.move = Vec3{-1.0, 0.0, 0.0};
          inFull.players = {m0, m1};
          inFull.headlessServerMode = false;

          MultiplayerTickInput inHeadless = inFull;
          inHeadless.headlessServerMode = true;

          lastFull = std::get<schema::NativeFrame3D>(fullSession.stepMultiplayerTyped(inFull));
          lastHeadless =
              std::get<schema::NativeFrame3D>(headlessSession.stepMultiplayerTyped(inHeadless));
        }
        require(!lastFull.particles.empty() && lastFull.ui.has_value(),
                "A4: non-headless multiplayer mode steps particles and builds UI");
        require(lastHeadless.particles.empty() && !lastHeadless.ui.has_value() &&
                    lastHeadless.hud.empty(),
                "A4: headlessServerMode skips particle presentation and HUD layout");
        require(lastFull.entities == lastHeadless.entities &&
                    lastFull.events == lastHeadless.events &&
                    fullSession.roster() == headlessSession.roster(),
                "A4: headlessServerMode produces identical physics state and roster");
      }

      // Scene transition increments matchEpoch and rebinds roster to new scene spawn slots
      {
        auto switcher = entity("switcher");
        switcher["behaviors"] = Json::array({{{"id", "sw"}, {"scriptId", "switch_luau"}}});
        auto transDoc = document(
            Json::array({ground(), switcher, makeChar("p0", -2.0, 0.0, 0, "")}),
            Json::array(
                {{{"id", "switch_luau"},
                  {"language", "luau"},
                  {"source",
                   "return { onFixedUpdate = function(ctx) if ctx.tick == 1 then "
                   "ctx.command({ kind = 'transition', sceneId = 'next' }) end end }"}}}));
        transDoc["multiplayer"] = {{"enabled", true}, {"maxPlayers", 2}};
        transDoc["scenes"].push_back(
            {{"id", "next"}, {"entities", Json::array({ground(), makeChar("p0_next", 3.0, 0.0, 0, "")})}});
        Session transSession(transDoc, 9);
        const PlayerId pid = transSession.joinPlayer();
        require(transSession.matchEpoch() == 1 && transSession.ownerOfEntity("p0") == pid,
                "A4: pre-transition matchEpoch and binding");
        (void)transSession.stepMultiplayerTyped(MultiplayerTickInput{});
        (void)transSession.stepMultiplayerTyped(MultiplayerTickInput{});
        require(transSession.matchEpoch() == 2 && transSession.ownerOfEntity("p0_next") == pid &&
                    transSession.roster().at(pid).controlledEntityId == "p0_next",
                "A4: scene transition increments matchEpoch and rebinds roster to new scene");
      }

      // A2-F2: Despawning a hinge endpoint still allows typed/JSON snapshot restore & internal rollback
      {
        auto door = entity("door", {0.5, 1.0, 0.0});
        door["body"] = {{"type", "dynamic"}, {"mass", 2.0}};
        door["collider"] = {{"shape", "box"}, {"halfExtents", {0.5, 1.0, 0.1}}};
        auto ctrl = entity("ctrl");
        ctrl["behaviors"] = Json::array({{{"id", "b"}, {"scriptId", "door_ctrl"}}});
        auto hingeDoc = document(
            Json::array({ground(), door, ctrl}),
            Json::array(
                {{{"id", "door_ctrl"},
                  {"language", "luau"},
                  {"source",
                   "return { onFixedUpdate = function(ctx) "
                   "if ctx.tick == 1 then ctx.command({ kind = 'despawn', entityId = 'door' }) end "
                   "if ctx.input.actions and ctx.input.actions.fail then error('boom') end "
                   "end }"}}}));
        hingeDoc["scenes"][0]["joints"] = Json::array(
            {{{"id", "door_hinge"},
              {"kind", "hinge"},
              {"entityA", "door"},
              {"anchorA", {-0.5, 0.0, 0.0}},
              {"anchorB", {0.0, 1.0, 0.0}},
              {"axisA", {0.0, 1.0, 0.0}},
              {"axisB", {0.0, 1.0, 0.0}}}});

        Session s(hingeDoc, 17);
        (void)s.stepTyped({}); // tick 1 despawns door and detaches door_hinge
        const SessionSnapshot typedSnap = s.snapshotTyped();
        const Json jsonSnap = s.snapshot();

        // Both typed and JSON restores must succeed without complaining about missing door body.
        s.restoreTyped(typedSnap);
        s.restore(jsonSnap);

        // Trigger a script error to exercise internal rollback (restoreInternalCheckpoint).
        TickInput failInput;
        failInput.actions["fail"] = true;
        bool threw = false;
        try {
          (void)s.stepTyped(failInput);
        } catch (const Error &) {
          threw = true;
        }
        require(threw && !s.irrecoverable(),
                "A2-F2: internal rollback after despawning hinge endpoint must stay recoverable");
        s.restoreTyped(typedSnap);
        (void)s.stepTyped({});
        require(s.inspectTyped().tick == 2,
                "A2-F2: session continues cleanly after restoring post-despawn hinge snapshot");
      }

      // A2-F3: Luau ctx.world.get() marshals compound colliders cleanly without bad_variant_access
      {
        auto crate = entity("crate", {0.0, 1.0, 0.0});
        crate["body"] = {{"type", "static"}};
        crate["collider"] = {
            {"shape", "compound"},
            {"shapes",
             Json::array({{{"shape", "box"},
                           {"position", {-0.3, 0.0, 0.0}},
                           {"rotation", {0.0, 0.0, 0.0, 1.0}},
                           {"halfExtents", {0.25, 0.25, 0.25}}},
                          {{"shape", "sphere"},
                           {"position", {0.4, 0.2, 0.0}},
                           {"rotation", {0.0, 0.0, 0.0, 1.0}},
                           {"radius", 0.3}}})},
            {"sensor", false},
            {"layer", 0},
            {"mask", 65535}};
        auto inspector = entity("inspector");
        inspector["behaviors"] = Json::array({{{"id", "chk"}, {"scriptId", "inspect_compound"}}});
        auto compDoc = document(
            Json::array({ground(), crate, inspector}),
            Json::array(
                {{{"id", "inspect_compound"},
                  {"language", "luau"},
                  {"source",
                   "return { onFixedUpdate = function(ctx) "
                   "local e = ctx.world.get('crate') "
                   "assert(e ~= nil and e.collider ~= nil) "
                   "assert(e.collider.shape == 'compound') "
                   "assert(#e.collider.shapes == 2) "
                   "assert(e.collider.shapes[1].shape == 'box') "
                   "assert(math.abs(e.collider.shapes[1].position[1] + 0.3) < 1e-6) "
                   "assert(e.collider.shapes[2].shape == 'sphere') "
                   "assert(math.abs(e.collider.shapes[2].radius - 0.3) < 1e-6) "
                   "ctx.state.ok = true "
                   "end }"}}}));

        Session compSession(compDoc, 19);
        (void)compSession.stepTyped({});
        const Json state = Json::parse(compSession.snapshotTyped().states.at("inspector/chk").raw);
        require(state.value("ok", false),
                "A2-F3: Luau world.get() must marshal compound collider shapes without faulting");
      }

      // A2-F7: Fallback ownership never steals another player's reserved playerSpawn slot
      {
        auto slot1Ent = makeChar("slot1_hero", 2.0, 0.0, 1, "blue");
        slot1Ent.erase("behaviors");
        slot1Ent["replication"] = {{"replicated", true}, {"ownerMode", "player"}};
        auto unslottedNext = makeChar("fallback_next", -2.0, 0.0, -1, "");
        unslottedNext.erase("behaviors");
        unslottedNext.erase("playerSpawn");
        unslottedNext["replication"] = {{"replicated", true}, {"ownerMode", "player"}};
        auto slot1Next = makeChar("slot1_next", 2.0, 0.0, 1, "blue");
        slot1Next.erase("behaviors");
        slot1Next["replication"] = {{"replicated", true}, {"ownerMode", "player"}};

        auto switcher = entity("switcher");
        switcher["behaviors"] = Json::array({{{"id", "sw"}, {"scriptId", "sw_s"}}});
        auto spawnDoc = document(
            Json::array({ground(), slot1Ent, switcher}),
            Json::array({{{"id", "sw_s"},
                          {"language", "luau"},
                          {"source",
                           "return { onFixedUpdate = function(ctx) if ctx.tick == 1 then "
                           "ctx.command({ kind = 'transition', sceneId = 'next' }) end end }"}}}));
        spawnDoc["multiplayer"] = {{"enabled", true}, {"maxPlayers", 2}};
        spawnDoc["scenes"].push_back(
            {{"id", "next"}, {"entities", Json::array({ground(), unslottedNext, slot1Next})}});

        Session spawnSession(spawnDoc, 21);
        const PlayerId p1 = spawnSession.joinPlayer(0);
        const PlayerId p2 = spawnSession.joinPlayer(1);
        require(spawnSession.roster().at(p1).controlledEntityId.empty(),
                "A2-F7: fallback must not claim entity reserved for playerSpawn slot 1");
        require(spawnSession.roster().at(p2).controlledEntityId == "slot1_hero" &&
                    spawnSession.ownerOfEntity("slot1_hero") == p2,
                "A2-F7: player requesting slot 1 must receive its reserved spawn entity");

        // Transition to 'next': slot 1 must bind slot1_next even though p1 iterates first in roster.
        (void)spawnSession.stepMultiplayerTyped(MultiplayerTickInput{});
        (void)spawnSession.stepMultiplayerTyped(MultiplayerTickInput{});
        require(spawnSession.roster().at(p2).controlledEntityId == "slot1_next" &&
                    spawnSession.roster().at(p1).controlledEntityId == "fallback_next",
                "A2-F7: scene transition must bind reserved slots before assigning fallback entities");
      }

      // A2-F9: Per-player script ctx.camera matches rendered child camera3d transform & forward
      {
        auto p0 = makeChar("p0", 1.0, 1.0, 0, "red");
        p0["behaviors"] = Json::array({{{"id", "aim"}, {"scriptId", "read_aim"}}});
        auto childCam = entity("p0_cam", {0.0, 2.5, 1.5});
        childCam["parentId"] = "p0";
        // +90 deg around Y rotates local -Z forward to -X world forward.
        childCam["transform"]["rotation"] = {0.0, 0.7071067811865475, 0.0, 0.7071067811865475};
        childCam["camera3d"] = {{"projection", {{"kind", "perspective"}, {"fov", 75.0}}}};

        auto camDoc = document(
            Json::array({ground(), p0, childCam}),
            Json::array(
                {{{"id", "read_aim"},
                  {"language", "luau"},
                  {"source",
                   "return { onFixedUpdate = function(ctx) "
                   "ctx.state.px = ctx.camera.position[1] "
                   "ctx.state.py = ctx.camera.position[2] "
                   "ctx.state.pz = ctx.camera.position[3] "
                   "ctx.state.fx = ctx.camera.forward[1] "
                   "ctx.state.fy = ctx.camera.forward[2] "
                   "ctx.state.fz = ctx.camera.forward[3] "
                   "ctx.state.fov = ctx.camera.fov "
                   "end }"}}}));
        camDoc.erase("camera");
        camDoc["multiplayer"] = {{"enabled", true}, {"maxPlayers", 2}};

        Session camSession(camDoc, 23);
        const PlayerId pid = camSession.joinPlayer(0);
        const auto renderedBefore =
            std::get<schema::NativeFrame3D>(camSession.frameForPlayerTyped(pid));
        (void)camSession.stepMultiplayerTyped(MultiplayerTickInput{});
        const Json aimState = Json::parse(camSession.snapshotTyped().states.at("p0/aim").raw);

        const auto &renderedCam =
            std::get<schema::NativeGameFixedCamera>(renderedBefore.camera);
        Vec3 renderedFwd{renderedCam.target[0] - renderedCam.position[0],
                         renderedCam.target[1] - renderedCam.position[1],
                         renderedCam.target[2] - renderedCam.position[2]};
        const double fwdLen = std::sqrt(renderedFwd[0] * renderedFwd[0] +
                                        renderedFwd[1] * renderedFwd[1] +
                                        renderedFwd[2] * renderedFwd[2]);
        require(fwdLen > 1e-6, "A2-F9: rendered child camera must have non-zero forward vector");
        renderedFwd[0] /= fwdLen;
        renderedFwd[1] /= fwdLen;
        renderedFwd[2] /= fwdLen;

        require(std::abs(aimState.at("px").get<double>() - renderedCam.position[0]) < 1e-4 &&
                    std::abs(aimState.at("py").get<double>() - renderedCam.position[1]) < 1e-4 &&
                    std::abs(aimState.at("pz").get<double>() - renderedCam.position[2]) < 1e-4 &&
                    std::abs(aimState.at("fx").get<double>() - renderedFwd[0]) < 1e-4 &&
                    std::abs(aimState.at("fy").get<double>() - renderedFwd[1]) < 1e-4 &&
                    std::abs(aimState.at("fz").get<double>() - renderedFwd[2]) < 1e-4 &&
                    std::abs(aimState.at("fov").get<double>() - 75.0) < 1e-4,
                "A2-F9: per-player script ctx.camera must agree with rendered child camera3d");
      }
    }
    std::cout << "Native session simulation, scripting, Jolt, restoration and "
                 "failure cases passed\n";
    return 0;
  } catch (const Error &error) {
    std::cerr << error.code << " " << error.path << " " << error.what() << " " << error.details.raw
              << "\n";
    return 1;
  } catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
