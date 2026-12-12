#include "NativeGameJsonCodec.h"
#include "core/Session.h"
#include <algorithm>
#include <iostream>
using namespace nodetool::game;
namespace {
void require(bool condition, const char *message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}
Json document() {
  auto entity = Json{{"id", "moving"},
                     {"body2d", {{"type", "kinematic"}, {"velocity", {{"x", 3}, {"y", 0}}}}}};
  return {{"engine", "native-cpp-1"},
          {"schemaVersion", 5},
          {"dimension", "2d"},
          {"id", "session2d"},
          {"title", "2D"},
          {"initialSceneId", "scene"},
          {"gravity", {{"x", 0}, {"y", 0}}},
          {"scenes", Json::array({Json{{"id", "scene"}, {"entities", Json::array({entity})}}})}};
}
void checkAuthoredOrder(bool twoDimensional) {
  const std::size_t offset = twoDimensional ? 128 : 0;
  const Json controller{{"id", "a"},
                        {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "commands"}}})}};
  Json doc{{"engine", "native-cpp-1"},
           {"schemaVersion", twoDimensional ? 5 : 4},
           {"dimension", twoDimensional ? "2d" : "3d"},
           {"id", "order"},
           {"title", "Order"},
           {"initialSceneId", "a"},
           {"prefabs",
            Json::array({{{"id", "pair"},
                          {"entities", Json::array({{{"id", "leafB"}}, {{"id", "leafA"}}})}}})},
           {"scripts", Json::array({{{"id", "commands"},
                                     {"language", "luau"},
                                     {"source", "return function(ctx) return { commands = "
                                                "ctx.input.commands or ctx.array() } end"}}})},
           {"scenes",
            Json::array(
                {{{"id", "a"},
                  {"entities", Json::array({Json{{"id", "z"}, {"prefabId", "pair"}}, controller})}},
                 {{"id", "b"}, {"entities", Json::array({{{"id", "b2"}}, {{"id", "b1"}}})}}})}};
  Session session(doc);
  const auto original = session.snapshot();
  const auto initial = session.frame();
  const Json expected{
      {"z", offset}, {"z:leafB", offset + 1}, {"z:leafA", offset + 2}, {"a", offset + 3}};
  require(initial.at("authoredOrder") == expected,
          "Authored prefab DFS order precedes simulation ID sorting");
  require(session.generation() == initial.at("generation"),
          "Scalar generation matches committed frame");
  auto step = [&](Json commands) { return session.step({{"commands", std::move(commands)}}); };
  auto spawned = step(Json::array({{{"kind", "spawn"}, {"entity", {{"id", "zRuntime"}}}},
                                   {{"kind", "spawn"}, {"entity", {{"id", "aRuntime"}}}},
                                   {{"kind", "despawn"}, {"entityId", "z:leafB"}}}));
  auto order = expected;
  order["aRuntime"] = offset + 4;
  order["zRuntime"] = offset + 5;
  require(spawned.at("authoredOrder") == order,
          "Authored despawn retains rank and current runtime IDs append in simulation order");
  auto replaced = step(Json::array({{{"kind", "despawn"}, {"entityId", "aRuntime"}},
                                    {{"kind", "spawn"}, {"entity", {{"id", "mRuntime"}}}}}));
  order.erase("aRuntime");
  order["mRuntime"] = offset + 4;
  require(replaced.at("authoredOrder") == order,
          "Runtime order compresses after despawn and reorders new IDs");
  auto removed = step(Json::array({{{"kind", "despawn"}, {"entityId", "zRuntime"}}}));
  order.erase("zRuntime");
  require(removed.at("authoredOrder") == order,
          "Dead runtime IDs never enter cached authored seed");
  const auto beforeFrames = session.snapshot();
  require(session.frame() == removed && session.frame() == removed &&
              session.snapshot() == beforeFrames,
          "Frame locals move without consuming authoritative state");
  const auto next = step(Json::array({{{"kind", "transition"}, {"sceneId", "b"}}}));
  const Json nextOrder{{"b2", offset}, {"b1", offset + 1}};
  require(next.at("authoredOrder") == nextOrder, "Transition derives new scene order");
  const auto savedB = session.snapshot();
  session.restore(savedB);
  require(session.frame().at("authoredOrder") == nextOrder &&
              session.generation() == session.frame().at("generation"),
          "Cold cross-scene restore derives authored seed from document");
  session.restore(original);
  require(session.frame().at("authoredOrder") == expected,
          "Restoring initial scene replaces cross-scene cache");
  const auto beforeCancelledTransition = session.snapshot();
  const auto previousGeneration = session.generation();
  setCancellationCheck([&] {
    if (session.generation() != previousGeneration) {
      throw Error("cancelled", "cancel after scene switch");
    }
  });
  bool cancelledTransition = false;
  try {
    step(Json::array({{{"kind", "transition"}, {"sceneId", "b"}}}));
  } catch (const Error &error) {
    cancelledTransition = error.code == "cancelled";
  }
  setCancellationCheck({});
  require(cancelledTransition && session.snapshot() == beforeCancelledTransition &&
              session.frame().at("authoredOrder") == expected,
          "Post-switch cancellation restores prior scene order and exact checkpoint");
  session.restore(original);
  const auto beforeFailure = session.snapshot();
  bool rejected = false;
  try {
    step(Json::array({{{"kind", "transition"}, {"sceneId", "missing"}}}));
  } catch (const Error &) {
    rejected = true;
  }
  require(rejected && session.snapshot() == beforeFailure &&
              session.frame().at("authoredOrder") == expected,
          "Rejected transition preserves snapshot and derived order");
  auto reordered = doc;
  std::reverse(reordered["scenes"][0]["entities"].begin(),
               reordered["scenes"][0]["entities"].end());
  std::reverse(reordered["prefabs"][0]["entities"].begin(),
               reordered["prefabs"][0]["entities"].end());
  session.reload(reordered);
  const Json reloadedOrder{
      {"a", offset}, {"z", offset + 1}, {"z:leafA", offset + 2}, {"z:leafB", offset + 3}};
  require(session.frame().at("authoredOrder") == reloadedOrder,
          "Same scene ID reload replaces authored and prefab order seed");
}
} // namespace
int main() {
  try {
    checkAuthoredOrder(true);
    checkAuthoredOrder(false);
    {
      auto doc = document();
      doc["scenes"][0]["entities"] = Json::array(
          {{{"id", "aaa"}, {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "early"}}})}},
           {{"id", "actor"}, {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "late"}}})}}});
      doc["scripts"] = Json::array(
          {{{"id", "early"},
            {"language", "luau"},
            {"source", "return { onFixedUpdate = function(ctx) ctx.state.counter = "
                       "(ctx.state.counter or 0) + 1; ctx.random() end }"}},
           {{"id", "late"},
            {"language", "luau"},
            {"source", "return { onFixedUpdate = function(ctx) ctx.state.late = true end }"}}});
      Session cancelled(doc);
      const auto checkpoint = cancelled.snapshot();
      bool interrupted = false;
      setCancellationCheck([&] {
        if (interrupted || cancelled.snapshot().at("states").contains("aaa/b")) {
          interrupted = true;
          throw Error("cancelled", "cancel after staged early behavior");
        }
      });
      std::string code;
      try {
        cancelled.step();
      } catch (const Error &error) {
        code = error.code;
      }
      bool callbackRestored = false;
      try {
        checkCancellation();
      } catch (const Error &) {
        callbackRestored = true;
      }
      setCancellationCheck({});
      require(interrupted && callbackRestored && code == "cancelled",
              "Rollback suppresses cancellation only during recovery");
      require(cancelled.snapshot() == checkpoint && !cancelled.irrecoverable(),
              "2D rollback restores all behavior state and RNG before exposing checkpoint");
      cancelled.restore(checkpoint);
      require(cancelled.step().at("tick") == 1,
              "Recovered 2D session can resume from authenticated checkpoint");
    }
    Document edit(document());
    auto changed = edit.transact({{"requestId", "add-bare"},
                                  {"expectedRevision", 0},
                                  {"operations", Json::array({{{"kind", "addEntity"},
                                                               {"sceneId", "scene"},
                                                               {"entity", {{"id", "bare"}}}}})}});
    require(changed.at("document").at("scenes")[0].at("entities")[1].at("transform").contains("x"),
            "2D transaction defaults");
    Session session(edit.inspect());
    bool wrongMoveRejected = false;
    try {
      session.step({{"move", Json::array({0, 0})}});
    } catch (const Error &error) {
      wrongMoveRejected = error.code == "validation_error" && error.path == "input.move";
    }
    require(wrongMoveRejected && !session.inspect().at("faulted").get<bool>() &&
                session.frame().at("tick") == 0,
            "Wrong-dimensional input produces a structured recoverable error");
    auto initial = session.snapshot();
    const auto stepped = session.step();
    require(stepped.at("entities")[1].at("transform").at("x").get<double>() > 0, "2D movement");
    session.restore(initial);
    auto replay = session.step();
    replay["generation"] = stepped.at("generation");
    require(replay == stepped, "2D snapshot continuation");
    Session foreign(edit.inspect());
    bool rejected = false;
    try {
      foreign.restore(initial);
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected, "Foreign snapshot rejection");
    auto invalid = document();
    invalid["scripts"] = Json::array(
        {{{"id", "script"},
          {"language", "luau"},
          {"source",
           "return function() return { commands = { { kind = 'score', amount = 4 }, { kind = "
           "'applyImpulse', entityId = 'moving', impulse = { 1, 0, 0 } } } } end"}}});
    invalid["scenes"][0]["entities"][0]["behaviors"] =
        Json::array({{{"id", "behavior"}, {"scriptId", "script"}}});
    Session commands(invalid);
    rejected = false;
    try {
      commands.step();
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected && commands.inspect().at("tick") == 0 && commands.inspect().at("score") == 0,
            "Unsupported commands fail atomically");
    auto animated = document();
    animated["healthEntityId"] = "moving";
    animated["assets"] = Json::array({{{"id", "atlas"},
                                       {"kind", "image"},
                                       {"path", "atlas.png"},
                                       {"size", 1},
                                       {"digest", std::string(64, 'a')}}});
    auto &actor = animated["scenes"][0]["entities"][0];
    actor["sprite"] = {{"assetId", "atlas"}, {"width", 1}, {"height", 1}};
    const Json first = {{"x", 0}, {"y", 0}, {"width", 8}, {"height", 8}};
    auto second = first;
    second["x"] = 8;
    actor["animator"] = {
        {"frames", Json::array({first})},
        {"ticksPerFrame", 1},
        {"clips",
         {{"walk",
           {{"frames", Json::array({first, second})}, {"ticksPerFrame", 1}, {"loop", false}}}}}};
    actor["behaviors"] = Json::array({{{"id", "behavior"}, {"scriptId", "anim"}}});
    animated["scripts"] = Json::array(
        {{{"id", "anim"},
          {"language", "luau"},
          {"source", "return { onStart = function(ctx) ctx.command({ kind = 'playAnimation', clip "
                     "= 'walk' }); ctx.command({ kind = 'health', amount = -25 }) end }"}}});
    animated["scenes"][0]["gravity"] = {{"x", 0}, {"y", -60}};
    Session animation(animated);
    auto shown = animation.step();
    require(shown.at("health") == 75, "2D selected health target");
    const auto checkpoint = animation.snapshot();
    const auto immutable = checkpoint.at("entities");
    require(animation.frame() == animation.frame() &&
                animation.snapshot().at("entities") == immutable,
            "Presentation sampling is immutable");
    const auto continuing = animation.step();
    require(continuing.at("entities")[0].at("sprite").at("frame") == second,
            "Selected nonlooping animation frame");
    animation.restore(checkpoint);
    auto resumed = animation.step();
    resumed["generation"] = continuing.at("generation");
    require(resumed == continuing, "Animation, health and gravity replay");
    require(resumed.at("entities")[0].at("transform").at("y").get<double>() < 0,
            "Scene-local gravity");
    auto scenes = document();
    const auto ambient =
        Json{{"ambient", {{"color", "#ffffff"}, {"intensity", 0.3}}}, {"points", Json::array()}};
    auto nextEntity = scenes["scenes"][0]["entities"][0];
    scenes["scenes"].push_back({{"id", "next"},
                                {"entities", Json::array({nextEntity})},
                                {"gravity", {{"x", 0}, {"y", -60}}},
                                {"lighting", ambient},
                                {"backgrounds", Json::array()}});
    scenes["scenes"][0]["entities"][0]["behaviors"] =
        Json::array({{{"id", "travel"}, {"scriptId", "travel"}}});
    scenes["scripts"] = Json::array({{{"id", "travel"},
                                      {"language", "luau"},
                                      {"source", "return function() return { commands = { { kind = "
                                                 "'transition', sceneId = 'next' } } } end"}}});
    Session transition(scenes);
    const auto changedScene = transition.step();
    require(changedScene.at("sceneId") == "next" && changedScene.at("lighting") == ambient &&
                changedScene.at("backgrounds").empty(),
            "Transition selects scene presentation");
    require(transition.step().at("entities")[0].at("transform").at("y").get<double>() < 0,
            "Transition selects scene gravity");
    auto missingHealth = document();
    missingHealth["healthEntityId"] = "missing";
    rejected = false;
    try {
      Document invalidHealth(missingHealth);
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected, "Missing health target rejected at admission");
    auto grouped = document();
    grouped["scenes"][0]["entities"][0]["parentId"] = "group";
    grouped["scenes"][0]["entities"].push_back(
        {{"id", "group"}, {"transform", {{"x", 10}, {"y", 20}}}});
    Document fixedGroup(grouped);
    grouped["scenes"][0]["entities"][1]["body2d"] = {{"type", "kinematic"}};
    rejected = false;
    try {
      Document movingGroup(grouped);
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected, "Moving physics ancestor rejected before commit");
    auto crossing = document();
    crossing["scenes"][0]["entities"] = Json::array(
        {{{"id", "actor"},
          {"transform", {{"x", -1.5}, {"y", 0}}},
          {"body2d", {{"type", "kinematic"}, {"velocity", {{"x", 60}, {"y", 0}}}}},
          {"collider2d", {{"width", 0.5}, {"height", 0.5}}}},
         {{"id", "zone"}, {"collider2d", {{"width", 4}, {"height", 4}, {"sensor", true}}}}});
    Session overlap(crossing);
    const auto enter = overlap.step().at("events");
    const auto stay = overlap.step().at("events");
    const auto changedNormal = overlap.step().at("events");
    require(enter.size() == 1 && enter[0].at("phase") == "enter", "Sensor overlap enters once");
    require(stay.size() == 1 && stay[0].at("phase") == "stay", "Sensor overlap stays");
    require(changedNormal.size() == 1 && changedNormal[0].at("phase") == "stay" &&
                changedNormal[0].at("normalX") != enter[0].at("normalX"),
            "Contact normal changes preserve pair lifecycle");
    for (const auto *dimension : {"2d", "3d"}) {
      auto spawning = document();
      spawning["dimension"] = dimension;
      spawning["schemaVersion"] = std::string(dimension) == "2d" ? 5 : 4;
      if (std::string(dimension) == "3d") {
        spawning.erase("gravity");
      }
      spawning["scripts"] = Json::array(
          {{{"id", "spawn"},
            {"language", "luau"},
            {"source", "return { onStart = function(ctx) ctx.command({ kind = 'health', entityId = "
                       "'parent', amount = -200 }); ctx.command({ kind = 'spawn', entity = { id = "
                       "'child', parentId = 'parent' } }) end }"}}});
      spawning["scenes"][0]["entities"] =
          Json::array({{{"id", "parent"}},
                       {{"id", "spawner"},
                        {"behaviors", Json::array({{{"id", "spawn"}, {"scriptId", "spawn"}}})}}});
      auto &parent = spawning["scenes"][0]["entities"][0];
      if (std::string(dimension) == "2d") {
        parent["body2d"] = {{"type", "kinematic"}, {"velocity", {{"x", 3}, {"y", 0}}}};
      } else {
        parent["body"] = {{"type", "kinematic"}, {"velocity", {3, 0, 0}}};
        parent["collider"] = {{"shape", "sphere"}};
      }
      Session spawned(spawning);
      const auto result = spawned.step();
      const auto committed = spawned.snapshot();
      const auto &runtimeChild = committed.at("entities")[0];
      require(result.at("entities").size() == 3 && runtimeChild.at("id") == "child" &&
                  runtimeChild.at("parentId") == "parent",
              "Spawn can reference a live parent in both dimensions");
      require(result.at("entities")[1].at("gameplay").at("health") == 0,
              "Spawn validation preserves bounded runtime health after overkill");
      const auto &liveTransform = result.at("entities")[1].at("transform");
      require((std::string(dimension) == "2d" ? liveTransform.at("x").get<double>()
                                              : liveTransform.at("position")[0].get<double>()) > 0,
              "Spawn validation preserves runtime movement");
      if (std::string(dimension) == "2d") {
        require(result.at("entities")[0].at("parentId") == "parent" &&
                    result.at("entities")[0].at("transform") == runtimeChild.at("transform"),
                "2D frames retain the child's parent and local transform");
        require(runtimeChild.at("transform").at("x") == 0,
                "2D runtime child remains local to its parent");
      } else {
        require(!result.at("entities")[0].contains("parentId") &&
                    result.at("entities")[0].at("transform") ==
                        result.at("worldTransforms").at("child"),
                "3D frames bake the child's world pose without changing runtime ancestry");
        require(runtimeChild.at("transform").at("position") == Json::array({0, 0, 0}),
                "3D runtime child remains local to its parent");
      }
      require(result.at("worldTransforms").at("child") == result.at("worldTransforms").at("parent"),
              "Identity-local spawned child inherits the live parent's world pose");
      const auto continued = spawned.step();
      require(continued.at("entities").size() == 3, "Spawned child remains in live scene");
      spawned.restore(committed);
      require(spawned.snapshot().at("entities")[0].at("parentId") == "parent",
              "Restore retains the spawned child's runtime ancestry");
      auto replayed = spawned.step();
      replayed["generation"] = continued.at("generation");
      require(replayed == continued, "Spawned hierarchy replays the same local and world poses");
      auto failedSpawn = spawning;
      failedSpawn["scripts"][0]["language"] = "luau";
      failedSpawn["scripts"][0]["source"] =
          "return { onStart = function(ctx) ctx.command({ kind = 'health', entityId = 'parent', "
          "amount = -200 }); ctx.command({ kind = 'spawn', entity = { id = 'child', parentId = "
          "'missing' } }) end }";
      Session failed(failedSpawn);
      const auto beforeFailure = failed.snapshot();
      rejected = false;
      try {
        failed.step();
      } catch (const Error &) {
        rejected = true;
      }
      require(rejected && failed.frame().at("tick") == 0 &&
                  failed.snapshot().at("entities") == beforeFailure.at("entities"),
              "Invalid spawned ancestry rolls back movement and gameplay changes");
    }
    {
      auto cascadeDoc = document();
      cascadeDoc["scripts"] = Json::array(
          {{{"id", "controller"},
            {"language", "luau"},
            {"source", "return { onStart = function(ctx) ctx.command({ kind = 'despawn', entityId "
                       "= 'parent' }) end }"}},
           {{"id", "node"},
            {"language", "luau"},
            {"source",
             "return {\n"
             "  onStart = function(ctx) ctx.state.id = ctx.entityId; after(20, 'noop') end,\n"
             "  onDestroy = function(ctx)\n"
             "    if not ctx.world.get('parent') or not ctx.world.get('child') or not "
             "ctx.world.get('grandchild') then\n"
             "      error('2D hierarchy missing in Phase 1')\n"
             "    end\n"
             "    log(ctx.entityId)\n"
             "    ctx.command({ kind = 'score', amount = 1 })\n"
             "  end,\n"
             "  noop = function() end,\n"
             "}"}}});
      cascadeDoc["scenes"][0]["entities"] =
          Json::array({{{"id", "controller"},
                        {"transform", {{"x", 0}, {"y", 0}}},
                        {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "controller"}}})}},
                       {{"id", "parent"},
                        {"transform", {{"x", 2}, {"y", 0}}},
                        {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "node"}}})}},
                       {{"id", "child"},
                        {"parentId", "parent"},
                        {"transform", {{"x", 0}, {"y", 1}}},
                        {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "node"}}})}},
                       {{"id", "grandchild"},
                        {"parentId", "child"},
                        {"transform", {{"x", 0}, {"y", 1}}},
                        {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "node"}}})}},
                       {{"id", "survivor"}, {"transform", {{"x", -3}, {"y", 0}}}}});
      Session cascade2d(cascadeDoc);
      const auto before = cascade2d.snapshot();
      const auto frame = cascade2d.step();
      require(frame.at("tick") == 1 && frame.at("score") == 3,
              "2D cascade despawn fires onDestroy for parent and descendants on same tick");
      require(frame.at("entities").size() == 2 &&
                  frame.at("entities")[0].at("id") == "controller" &&
                  frame.at("entities")[1].at("id") == "survivor",
              "2D cascade despawn removes subtree without throwing Invalid 2D parent hierarchy");
      require(frame.at("logs").size() == 3 && frame.at("logs")[0].at("entityId") == "grandchild" &&
                  frame.at("logs")[1].at("entityId") == "child" &&
                  frame.at("logs")[2].at("entityId") == "parent",
              "2D cascade onDestroy runs strictly children before parents");
      const auto after = cascade2d.snapshot();
      for (const auto *field : {"states", "timers", "started"}) {
        require(!after.at(field).contains("parent/b") && !after.at(field).contains("child/b") &&
                    !after.at(field).contains("grandchild/b"),
                "2D cascade teardown releases descendant behavior state and timers");
      }
      cascade2d.restore(before);
      auto replayed = cascade2d.step();
      replayed["generation"] = frame.at("generation");
      require(replayed == frame, "2D cascade teardown replays identically from checkpoint");
    }
    {
      // Typed 2D Session API: Session(NativeGameDocument), stepTyped, frameTyped,
      // snapshotTyped, restoreTyped, reloadTyped, and input validation.
      auto raw2d = document();
      raw2d["scenes"][0]["entities"][0]["behaviors"] =
          Json::array({{{"id", "b"}, {"scriptId", "inc"}}});
      raw2d["scripts"] =
          Json::array({{{"id", "inc"},
                        {"language", "luau"},
                        {"source", "return function(ctx) return { state = { n = (ctx.state.n or 0) "
                                   "+ 1 }, commands = { { kind = 'score', amount = 2 } } } end"}}});
      const schema::NativeGameDocument typedDoc =
          schema::fromJson_NativeGameDocument(validateDocument(raw2d));

      Session typed2d(typedDoc, 19);
      const auto init2d = std::get<schema::NativeFrame2D>(typed2d.frameTyped());
      require(init2d.tick == 0 && init2d.dimension == "2d" && init2d.entities.size() == 1,
              "Typed 2D Session constructs and exposes NativeFrame2D");

      // Wrong-dimension TickInput.move rejects without faulting.
      TickInput wrong3dMove;
      wrong3dMove.move = Vec3{1.0, 0.0, 0.0};
      bool wrongRejected = false;
      try {
        typed2d.stepTyped(wrong3dMove);
      } catch (const Error &err) {
        wrongRejected = err.code == "validation_error" && err.path == "input.move";
      }
      require(wrongRejected && !typed2d.inspect().at("faulted").get<bool>() &&
                  std::get<schema::NativeFrame2D>(typed2d.frameTyped()).tick == 0,
              "Typed 2D stepTyped rejects 3D move without faulting");

      const auto first = std::get<schema::NativeFrame2D>(typed2d.stepTyped());
      require(first.tick == 1 && first.score == 2.0 && first.entities[0].transform.x > 0.0 &&
                  first.entities[0].touching.has_value() && first.entities[0].grounded.has_value(),
              "Typed 2D stepTyped advances kinematic body, score, touching, and grounded");

      const SessionSnapshot snap = typed2d.snapshotTyped();
      require(snap.tick == 1 && snap.score == 2.0 && !snap.particlePresentation.has_value(),
              "snapshotTyped captures 2D session without 3D particles");
      const SessionInspection inspected2d = typed2d.inspectTyped();
      const Json inspected2dJson = typed2d.inspect();
      require(inspected2d.tick == 1 && inspected2d.generation == typed2d.generation() &&
                  inspected2d.sceneId == "scene" && inspected2d.entities == 1 &&
                  inspected2d.score == 2.0 && !inspected2d.faulted && !inspected2d.irrecoverable &&
                  inspected2d.dimension == "2d" && inspected2dJson.at("dimension") == "2d" &&
                  inspected2dJson.at("entities") == 1,
              "inspectTyped and inspect report typed 2D session metadata");

      TickInput move2d;
      move2d.move = schema::NativeGame2dVector{6.0, 0.0};
      const auto continuous = std::get<schema::NativeFrame2D>(typed2d.stepTyped(move2d));
      require(continuous.entities[0].transform.x > first.entities[0].transform.x,
              "Typed 2D move intent advances entity");

      typed2d.restoreTyped(snap);
      auto resumed = std::get<schema::NativeFrame2D>(typed2d.stepTyped(move2d));
      resumed.generation = continuous.generation;
      require(resumed == continuous, "Typed 2D restoreTyped + stepTyped replays identically");

      auto alt2d = document();
      alt2d["scenes"][0]["entities"][0]["behaviors"] =
          Json::array({{{"id", "b"}, {"scriptId", "inc"}}});
      alt2d["scripts"] = Json::array(
          {{{"id", "inc"},
            {"language", "luau"},
            {"source",
             "return function() return { commands = { { kind = 'score', amount = 11 } } } end"}}});
      const schema::NativeGameDocument altTyped =
          schema::fromJson_NativeGameDocument(validateDocument(alt2d));
      typed2d.reloadTyped(altTyped);
      const auto afterReload = std::get<schema::NativeFrame2D>(typed2d.stepTyped());
      require(afterReload.tick == 1 && afterReload.score == 11.0,
              "Typed 2D reloadTyped resets tick and installs updated document");

      Session legacy2d(raw2d, 19);
      Session typedRef(typedDoc, 19);
      require(schema::toJson(typedRef.stepTyped(move2d)) ==
                  legacy2d.step({{"move", {{"x", 6.0}, {"y", 0.0}}}}),
              "Typed 2D stepTyped JSON serialization matches legacy step(Json)");
    }
    {
      // M3a: End-to-end 2D Luau gameplay, snapshot/restore, onLateUpdate, and onDestroy
      auto luau2d = document();
      luau2d["assets"] = Json::array({{{"id", "hero_tex"},
                                       {"kind", "image"},
                                       {"digest", std::string(64, 'a')},
                                       {"path", "sprites/hero.png"},
                                       {"size", 64}}});
      luau2d["scenes"][0]["entities"][0]["sprite"] = {
          {"assetId", "hero_tex"}, {"width", 1.0}, {"height", 1.0}};
      luau2d["scenes"][0]["entities"][0]["animator"] = {
          {"frames", Json::array({{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}}})},
          {"ticksPerFrame", 4},
          {"clips",
           {{"run",
             {{"frames", Json::array({{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}}})},
              {"ticksPerFrame", 2}}}}}};
      luau2d["scenes"][0]["entities"][0]["assetIds"] = Json::array({"hero_tex"});
      luau2d["scenes"][0]["entities"][0]["behaviors"] =
          Json::array({{{"id", "ctrl"}, {"scriptId", "runner_luau"}}});
      luau2d["scripts"] = Json::array(
          {{{"id", "runner_luau"},
            {"language", "luau"},
            {"source", "return {\n"
                       "  onStart = function(ctx)\n"
                       "    ctx.state.ticks = 0\n"
                       "    ctx.state.tags = ctx.array()\n"
                       "  end,\n"
                       "  onFixedUpdate = function(ctx)\n"
                       "    ctx.state.ticks = (ctx.state.ticks or 0) + 1\n"
                       "    ctx.command({ kind = 'setVelocity', velocity = { x = 4, y = 0 } })\n"
                       "    ctx.command({ kind = 'playAnimation', clip = 'run' })\n"
                       "    ctx.command({ kind = 'setVisual', visual = { tint = '#ffaa00', "
                       "rotation = 0.25 } })\n"
                       "    ctx.command({ kind = 'score', amount = 3 })\n"
                       "  end,\n"
                       "  onLateUpdate = function(ctx)\n"
                       "    ctx.command({ kind = 'score', amount = 2 })\n"
                       "    if ctx.state.ticks == 2 then\n"
                       "      ctx.command({ kind = 'despawn' })\n"
                       "    end\n"
                       "  end,\n"
                       "  onDestroy = function(ctx)\n"
                       "    ctx.command({ kind = 'score', amount = 7 })\n"
                       "  end,\n"
                       "}"}}});
      Session luau2dSession(luau2d, 23);
      const auto f1 = std::get<schema::NativeFrame2D>(luau2dSession.stepTyped());
      require(f1.score == 5.0 && f1.entities.size() == 1 && f1.entities[0].transform.x > 0.0,
              "M3a 2D Luau tick 1 advances entity and runs onFixedUpdate+onLateUpdate");
      const SessionSnapshot snap = luau2dSession.snapshotTyped();
      const auto f2 = std::get<schema::NativeFrame2D>(luau2dSession.stepTyped());
      require(f2.score == 17.0 && f2.entities.empty(),
              "M3a 2D Luau tick 2 despawns entity and runs onDestroy (+7)");
      luau2dSession.restoreTyped(snap);
      auto f2Replay = std::get<schema::NativeFrame2D>(luau2dSession.stepTyped());
      f2Replay.generation = f2.generation;
      require(f2Replay == f2, "M3a 2D Luau snapshotTyped/restoreTyped replays identically");
    }
    {
      // A4: 2D multiplayer — independent opposing movement, unowned entity isolation,
      // per-viewer cameras & private HUDs, missing input hold<=3 then neutralize,
      // stale sequence rejection, disconnect grace/resume/expiry, and zero hot-path JSON.
      const std::string mgrLuau =
          "return {\n"
          "  onStart = function(ctx)\n"
          "    ctx.state.joins = 0\n"
          "    ctx.state.resumes = 0\n"
          "    ctx.state.leaves = 0\n"
          "  end,\n"
          "  onPlayerJoin = function(ctx) ctx.state.joins = ctx.state.joins + 1 end,\n"
          "  onPlayerResume = function(ctx) ctx.state.resumes = ctx.state.resumes + 1 end,\n"
          "  onPlayerLeave = function(ctx) ctx.state.leaves = ctx.state.leaves + 1 end,\n"
          "}\n";
      const std::string actorLuau =
          "return {\n"
          "  onStart = function(ctx)\n"
          "    ctx.state.dashEdges = 0\n"
          "  end,\n"
          "  onFixedUpdate = function(ctx)\n"
          "    if ctx.input and ctx.input.actionEdges and ctx.input.actionEdges.dash then\n"
          "      ctx.state.dashEdges = ctx.state.dashEdges + 1\n"
          "    end\n"
          "  end\n"
          "}\n";
      Json p0Entity = {{"id", "p0"},
                       {"transform", {{"x", -2.0}, {"y", 0.0}}},
                       {"body2d", {{"type", "kinematic"}}},
                       {"playerSpawn", {{"slot", 0}, {"team", "alpha"}}},
                       {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "actor_luau"}}})}};
      Json p1Entity = {{"id", "p1"},
                       {"transform", {{"x", 2.0}, {"y", 0.0}}},
                       {"body2d", {{"type", "kinematic"}}},
                       {"playerSpawn", {{"slot", 1}, {"team", "beta"}}},
                       {"behaviors", Json::array({{{"id", "b"}, {"scriptId", "actor_luau"}}})}};
      Json npcEntity = {{"id", "npc"},
                        {"transform", {{"x", 0.0}, {"y", 5.0}}},
                        {"body2d", {{"type", "kinematic"}}}};
      Json mgrEntity = {{"id", "mgr"},
                        {"behaviors", Json::array({{{"id", "m"}, {"scriptId", "mgr_luau"}}})}};
      Json mp2dDoc = {
          {"engine", "native-cpp-1"},
          {"schemaVersion", 5},
          {"dimension", "2d"},
          {"id", "mp2d"},
          {"title", "MP2D"},
          {"initialSceneId", "scene"},
          {"gravity", {{"x", 0.0}, {"y", 0.0}}},
          {"multiplayer",
           {{"enabled", true}, {"maxPlayers", 2}, {"reconnectGraceSeconds", 0.05}}},
          {"hud",
           Json::array({{{"kind", "text"},
                         {"id", "role"},
                         {"bounds", {0.05, 0.05, 0.3, 0.12}},
                         {"text", "DEFAULT"}}})},
          {"scripts",
           Json::array({{{"id", "mgr_luau"}, {"language", "luau"}, {"source", mgrLuau}},
                        {{"id", "actor_luau"}, {"language", "luau"}, {"source", actorLuau}}})},
          {"scenes",
           Json::array({{{"id", "scene"},
                         {"entities", Json::array({p0Entity, p1Entity, npcEntity, mgrEntity})}}})}};

      Session mp2d(mp2dDoc, 31);
      mp2d.resetLuauHotPathStats();
      const PlayerId p0 = mp2d.joinPlayer();
      const PlayerId p1 = mp2d.joinPlayer();
      require(mp2d.ownerOfEntity("p0") == p0 && mp2d.ownerOfEntity("p1") == p1 &&
                  !mp2d.ownerOfEntity("npc").has_value(),
              "A4 2D: player spawn ownership bound and npc left unowned");

      auto find2D = [](const schema::NativeFrame2D &f, std::string_view id) {
        for (const auto &e : f.entities) {
          if (e.id == id) {
            return e;
          }
        }
        throw std::runtime_error("Missing entity in 2D frame");
      };

      MultiplayerTickInput t1;
      PlayerInputFrame f0;
      f0.playerId = p0;
      f0.sequence = 1;
      f0.input.move = schema::NativeGame2dVector{6.0, 0.0};
      f0.input.actions["dash"] = true;
      PlayerInputFrame f1;
      f1.playerId = p1;
      f1.sequence = 1;
      f1.input.move = schema::NativeGame2dVector{-6.0, 0.0};
      t1.players = {f0, f1};
      const auto fr1 = std::get<schema::NativeFrame2D>(mp2d.stepMultiplayerTyped(t1));
      require(find2D(fr1, "p0").transform.x > -2.0 && find2D(fr1, "p1").transform.x < 2.0 &&
                  find2D(fr1, "npc").transform.x == 0.0,
              "A4 2D: two players move in opposite directions while unowned npc stays put");
      require(mp2d.luauHotPathJsonParses() == 0 && mp2d.luauHotPathJsonStringifies() == 0,
              "A4 2D: zero Luau hot-path JSON parses/stringifies");

      // Independent 2D viewer cameras and private HUD overrides
      UiWidgetOverride alphaHud;
      alphaHud.text = "ALPHA_HUD";
      UiWidgetOverride betaHud;
      betaHud.text = "BETA_HUD";
      mp2d.setPlayerUiOverride(p0, "role", alphaHud);
      mp2d.setPlayerUiOverride(p1, "role", betaHud);
      const auto v0 = std::get<schema::NativeFrame2D>(mp2d.frameForPlayerTyped(p0));
      const auto v1 = std::get<schema::NativeFrame2D>(mp2d.frameForPlayerTyped(p1));
      require(v0.camera.x < 0.0 && v1.camera.x > 0.0,
              "A4 2D: frameForPlayerTyped centers 2D camera on each viewer's controlled entity");
      require(std::get<schema::NativeGameHudWidgetText>(v0.hud[0]).text == "ALPHA_HUD" &&
                  std::get<schema::NativeGameHudWidgetText>(v1.hud[0]).text == "BETA_HUD",
              "A4 2D: private HUD overrides stay isolated per viewer");

      // Snapshot while dash held, restore, and verify dash edge does not double-fire
      const SessionSnapshot heldSnap = mp2d.snapshotTyped();
      MultiplayerTickInput t2;
      f0.sequence = 2;
      f1.sequence = 2;
      f1.input.actions["dash"] = true;
      t2.players = {f0, f1};
      (void)mp2d.stepMultiplayerTyped(t2);
      mp2d.restoreTyped(heldSnap);
      (void)mp2d.stepMultiplayerTyped(t2);
      const auto postRestoreSnap = mp2d.snapshotTyped();
      require(Json::parse(postRestoreSnap.states.at("p0/b").raw).at("dashEdges") == 1 &&
                  Json::parse(postRestoreSnap.states.at("p1/b").raw).at("dashEdges") == 1,
              "A4 2D: snapshot/restore preserves per-player action edge state");

      // Missing input held <= 3 ticks then neutralized on tick 4
      double prevX = find2D(std::get<schema::NativeFrame2D>(mp2d.frameTyped()), "p0").transform.x;
      for (int m = 1; m <= 3; ++m) {
        const auto fm = std::get<schema::NativeFrame2D>(mp2d.stepMultiplayerTyped(MultiplayerTickInput{}));
        const double curX = find2D(fm, "p0").transform.x;
        require(curX > prevX + 0.01, "A4 2D: missing continuous movement held <= 3 ticks");
        prevX = curX;
      }
      const auto fStop =
          std::get<schema::NativeFrame2D>(mp2d.stepMultiplayerTyped(MultiplayerTickInput{}));
      require(std::abs(find2D(fStop, "p0").transform.x - prevX) < 1e-6,
              "A4 2D: missing movement neutralized on 4th missing tick");

      // Disconnect grace -> resume, then disconnect -> expire (grace = 3 ticks)
      mp2d.disconnectPlayer(p0);
      (void)mp2d.stepMultiplayerTyped(MultiplayerTickInput{});
      mp2d.resumePlayer(p0);
      (void)mp2d.stepMultiplayerTyped(MultiplayerTickInput{});
      mp2d.disconnectPlayer(p0);
      for (int i = 0; i < 4; ++i) {
        (void)mp2d.stepMultiplayerTyped(MultiplayerTickInput{});
      }
      const Json mgrState = Json::parse(mp2d.snapshotTyped().states.at("mgr/m").raw);
      require(mgrState.at("joins") == 2 && mgrState.at("resumes") == 1 &&
                  mgrState.at("leaves") == 1 && !mp2d.roster().contains(p0),
              "A4 2D: lifecycle hooks fire accurately on join, resume, and expiry");

      // A2-F8: Action-only input (absent move) must not leave 2D actor moving indefinitely
      // Case 1: zero gravity -> horizontal and vertical velocity neutralize immediately and stay 0.
      {
        Json e0 = {{"id", "p0"},
                   {"transform", {{"x", 0.0}, {"y", 0.0}}},
                   {"body2d", {{"type", "kinematic"}}},
                   {"playerSpawn", {{"slot", 0}}}};
        Json docZeroG = {
            {"engine", "native-cpp-1"},
            {"schemaVersion", 5},
            {"dimension", "2d"},
            {"id", "a2_f8_zero_g"},
            {"title", "A2-F8 Zero Gravity"},
            {"initialSceneId", "s"},
            {"gravity", {{"x", 0.0}, {"y", 0.0}}},
            {"multiplayer", {{"enabled", true}, {"maxPlayers", 2}}},
            {"scenes", Json::array({{{"id", "s"}, {"entities", Json::array({e0})}}})}};
        Session sZero(docZeroG, 41);
        const PlayerId pid = sZero.joinPlayer(0);

        MultiplayerTickInput moveTick;
        PlayerInputFrame mf;
        mf.playerId = pid;
        mf.sequence = 1;
        mf.input.move = schema::NativeGame2dVector{6.0, 0.0};
        moveTick.players.push_back(mf);
        const auto afterMove = std::get<schema::NativeFrame2D>(sZero.stepMultiplayerTyped(moveTick));
        const double xAfterMove = find2D(afterMove, "p0").transform.x;
        require(xAfterMove > 0.05, "A2-F8: 2D actor moved on move frame");

        // Send action-only input with NO move field.
        MultiplayerTickInput actionOnlyTick;
        PlayerInputFrame af;
        af.playerId = pid;
        af.sequence = 2;
        af.input.actions["fire"] = true;
        actionOnlyTick.players.push_back(af);
        const auto afterAction =
            std::get<schema::NativeFrame2D>(sZero.stepMultiplayerTyped(actionOnlyTick));
        const auto p0AfterAction = find2D(afterAction, "p0");
        require(std::abs(p0AfterAction.transform.x - xAfterMove) < 1e-6 &&
                    p0AfterAction.velocity.has_value() && std::abs(p0AfterAction.velocity->x) < 1e-6,
                "A2-F8: action-only input must neutralize horizontal velocity on 2D actor");

        // Follow with 5 missing ticks and confirm actor stays stopped.
        for (int i = 0; i < 5; ++i) {
          const auto fm =
              std::get<schema::NativeFrame2D>(sZero.stepMultiplayerTyped(MultiplayerTickInput{}));
          require(std::abs(find2D(fm, "p0").transform.x - xAfterMove) < 1e-6,
                  "A2-F8: 2D actor must not drift indefinitely after action-only input");
        }
      }

      // Case 2: vertical gravity -> action-only input neutralizes horizontal velocity while
      // preserving gravity-driven vertical fall velocity.
      {
        Json e0 = {{"id", "p0"},
                   {"transform", {{"x", 0.0}, {"y", 10.0}}},
                   {"body2d", {{"type", "kinematic"}, {"gravityScale", 1.0}}},
                   {"playerSpawn", {{"slot", 0}}}};
        Json docGrav = {
            {"engine", "native-cpp-1"},
            {"schemaVersion", 5},
            {"dimension", "2d"},
            {"id", "a2_f8_grav"},
            {"title", "A2-F8 Vertical Gravity"},
            {"initialSceneId", "s"},
            {"gravity", {{"x", 0.0}, {"y", -9.81}}},
            {"multiplayer", {{"enabled", true}, {"maxPlayers", 2}}},
            {"scenes", Json::array({{{"id", "s"}, {"entities", Json::array({e0})}}})}};
        Session sGrav(docGrav, 43);
        const PlayerId pid = sGrav.joinPlayer(0);

        MultiplayerTickInput moveTick;
        PlayerInputFrame mf;
        mf.playerId = pid;
        mf.sequence = 1;
        mf.input.move = schema::NativeGame2dVector{6.0, -1.0};
        moveTick.players.push_back(mf);
        const auto f1 = std::get<schema::NativeFrame2D>(sGrav.stepMultiplayerTyped(moveTick));
        const double x1 = find2D(f1, "p0").transform.x;
        const double vy1 = find2D(f1, "p0").velocity->y;

        MultiplayerTickInput actionOnlyTick;
        PlayerInputFrame af;
        af.playerId = pid;
        af.sequence = 2;
        af.input.actions["fire"] = true;
        actionOnlyTick.players.push_back(af);
        const auto f2 = std::get<schema::NativeFrame2D>(sGrav.stepMultiplayerTyped(actionOnlyTick));
        const auto p0f2 = find2D(f2, "p0");
        require(std::abs(p0f2.transform.x - x1) < 1e-6 && std::abs(p0f2.velocity->x) < 1e-6,
                "A2-F8: horizontal velocity neutralized under vertical gravity");
        require(p0f2.velocity->y < vy1 - 0.1,
                "A2-F8: gravity-driven vertical velocity preserved when move is absent");
      }
    }
    std::cout << "2D session passed\n";
  } catch (const Error &error) {
    std::cerr << error.path << ": " << error.what() << '\n';
    return 1;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
