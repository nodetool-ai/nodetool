#include "boundary/RuntimeJsonCodec.h"
#include "core/JsonSave.h"
#include "core/PlayerInput.h"
#include "scripts/ScriptHost.h"
#include <exception>
#include <iostream>
#include <stdexcept>
#include <thread>
#include <vector>
using namespace nodetool::game;
namespace {
void require(bool value, const char *message) {
  if (!value) {
    throw std::runtime_error(message);
  }
}
ScriptCall makeCall(const std::string &source, std::uint64_t tick = 0) {
  ScriptCall c;
  c.dimension = "3d";
  c.language = "luau";
  c.entityId = "player";
  c.behaviorId = "movement";
  c.scriptId = "movement_script";
  c.sourceDigest = "digest";
  c.source = source;
  c.tick = tick;
  c.state = schema::OpaqueJson{"{}"};
  c.rngState = 42;
  return c;
}
ScriptResult invokeEmpty(ScriptHost &host, const ScriptCall &c) {
  const ScriptWorld world(std::span<const RuntimeEntity>{});
  return host.invokeTyped(c, world);
}
bool sameResult(const ScriptResult &a, const ScriptResult &b) {
  if (a.state != b.state || a.rngState != b.rngState || a.timers != b.timers || a.logs != b.logs ||
      a.hooks != b.hooks || a.commands.size() != b.commands.size()) {
    return false;
  }
  auto cmdJson = [](const ScriptCommandVariant &v) {
    return std::visit([](const auto &c) { return schema::toJson(c); }, v);
  };
  for (std::size_t i = 0; i < a.commands.size(); ++i) {
    if (cmdJson(a.commands[i]) != cmdJson(b.commands[i])) {
      return false;
    }
  }
  return true;
}
void sequentialThreadHandoff() {
  ScriptHost host;
  const std::string source =
      "return function() return { state = { answer = 42 }, commands = { { kind = 'score', amount "
      "= 1 } } } end";
  host.validateSource(source, "thread-handoff", ScriptLanguage::Luau);
  ScriptResult workerResult;
  std::exception_ptr failure;
  std::jthread worker([&] {
    try {
      workerResult = invokeEmpty(host, makeCall(source));
    } catch (...) {
      failure = std::current_exception();
    }
  });
  worker.join();
  if (failure) {
    try {
      std::rethrow_exception(failure);
    } catch (const Error &error) {
      throw std::runtime_error("Sequential ScriptHost thread handoff: " + error.code + ": " +
                               error.what());
    }
  }
  require(Json::parse(workerResult.state.raw).at("answer") == 42,
          "Validated Luau realm executes after sequential worker-thread handoff");
  require(sameResult(invokeEmpty(host, makeCall(source)), workerResult),
          "Worker-owned Luau realm executes after sequential return to the main thread");
  const std::string recursiveSource =
      "return function() local function f(n) return f(n + 1) + 1 end return f(0) end";
  host.validateSource(recursiveSource, "thread-handoff-stack", ScriptLanguage::Luau);
  bool stackLimited = false;
  try {
    invokeEmpty(host, makeCall(recursiveSource));
  } catch (const Error &error) {
    stackLimited = error.code == "SCRIPT_ERROR" &&
                   std::string(error.what()).find("stack overflow") != std::string::npos;
  }
  require(stackLimited, "Sequential thread handoff preserves Luau stack overflow protection");
  require(sameResult(invokeEmpty(host, makeCall(source)), workerResult),
          "Luau stack protection and normal execution survive thread handoff");
}

void typedJsonSaveAndMovementInput() {
  // Typed validateSaveSlot overloads (string_view, std::string, string literal, and legacy Json)
  validateSaveSlot(std::string_view{"progress"}, std::string_view{"slot_1-A"});
  validateSaveSlot(std::string{"settings"}, std::string{"main"});
  validateSaveSlot("progress", "autosave");
  validateSaveSlot(Json("progress"), Json("legacy_slot"));

  const auto expectSaveErr = [](auto fn, const char *expectedCode, const char *msg) {
    bool failed = false;
    try {
      fn();
    } catch (const Error &err) {
      failed = err.code == expectedCode;
    }
    require(failed, msg);
  };
  expectSaveErr([] { validateSaveSlot("invalid", "slot1"); }, "validation_error",
                "Reject invalid save scope");
  expectSaveErr([] { validateSaveSlot("progress", ""); }, "validation_error",
                "Reject empty save slot");
  expectSaveErr([] { validateSaveSlot("progress", std::string(33, 'a')); }, "validation_error",
                "Reject >32 char save slot");
  expectSaveErr([] { validateSaveSlot("progress", "bad/slot"); }, "validation_error",
                "Reject non-alnum save slot");

  // Typed validateSaveData(OpaqueJson)
  validateSaveData(schema::OpaqueJson{"{\"level\":3,\"items\":[\"key\"]}"});
  expectSaveErr([] { validateSaveData(schema::OpaqueJson{"[1,2,3]"}); }, "resource_limit",
                "Reject non-object OpaqueJson save data");
  expectSaveErr([] { validateSaveData(schema::OpaqueJson{""}); }, "resource_limit",
                "Reject empty OpaqueJson save data");
  expectSaveErr([] { validateSaveData(schema::OpaqueJson{"{\"prototype\":1}"}); }, "resource_limit",
                "Reject forbidden key in OpaqueJson save data");
  expectSaveErr([] { validateSaveData(schema::OpaqueJson{"{invalid"}); }, "validation_error",
                "Reject malformed OpaqueJson save data");

  // Typed validateLoadedSaves(span<const LoadedSaveEntry>)
  std::vector<LoadedSaveEntry> validLoaded{
      LoadedSaveEntry{"progress", "slot_1", schema::OpaqueJson{"{\"hp\":100}"}},
      LoadedSaveEntry{"settings", "audio", schema::OpaqueJson{"null"}},
  };
  validateLoadedSaves(validLoaded);
  std::vector<LoadedSaveEntry> tooManyLoaded = validLoaded;
  tooManyLoaded.push_back(LoadedSaveEntry{"progress", "slot_2", schema::OpaqueJson{"{}"}});
  expectSaveErr([&] { validateLoadedSaves(tooManyLoaded); }, "resource_limit",
                "Reject >2 LoadedSaveEntry items");
  std::vector<LoadedSaveEntry> badSlotLoaded{
      LoadedSaveEntry{"progress", "bad slot", schema::OpaqueJson{"{}"}}};
  expectSaveErr([&] { validateLoadedSaves(badSlotLoaded); }, "validation_error",
                "Reject invalid slot in LoadedSaveEntry");
  std::vector<LoadedSaveEntry> badDataLoaded{
      LoadedSaveEntry{"progress", "slot_1", schema::OpaqueJson{"{\"constructor\":true}"}}};
  expectSaveErr([&] { validateLoadedSaves(badDataLoaded); }, "resource_limit",
                "Reject forbidden key in LoadedSaveEntry");

  // movementInputTyped (3D and 2D)
  const TickInput in3d =
      movementInputTyped({{"right", true}, {"forward", true}, {"jump", true}}, false);
  require(in3d.jump && in3d.actions.at("right") && in3d.move.has_value(),
          "movementInputTyped 3D flags");
  require(std::get<Vec3>(*in3d.move) == Vec3{1.0, 0.0, -1.0}, "movementInputTyped 3D vector");
  const TickInput in2d =
      movementInputTyped({{"left", true}, {"forward", true}, {"jump", false}}, true);
  require(!in2d.jump && in2d.move.has_value(), "movementInputTyped 2D flags");
  const auto &vec2d = std::get<schema::NativeGame2dVector>(*in2d.move);
  require(vec2d.x == -1.0 && vec2d.y == 1.0, "movementInputTyped 2D vector");
  const TickInput cancelled = movementInputTyped(
      {{"left", true}, {"right", true}, {"forward", true}, {"backward", true}}, true);
  const auto &cancelledVec = std::get<schema::NativeGame2dVector>(*cancelled.move);
  require(cancelledVec.x == 0.0 && cancelledVec.y == 0.0,
          "movementInputTyped opposing directions cancel");
}

void legacyJsExplicitRejectionAndBudgets() {
  const ScriptWorld emptyWorld(std::span<const RuntimeEntity>{});
  ScriptHost host;

  const auto expectLegacyJsError = [](const auto &fn, const std::string &expectedId,
                                      bool requireDetails, const char *label) {
    bool matched = false;
    try {
      fn();
    } catch (const Error &err) {
      const std::string expectedMsg =
          "Legacy JavaScript script '" + expectedId +
          "' is no longer executed by native-cpp-1; migrate script source to Luau and set "
          "language: \"luau\".";
      matched = (err.code == "SCRIPT_ERROR" && err.path == expectedId &&
                 std::string(err.what()) == expectedMsg && (!requireDetails || err.hasDetails()));
    }
    require(matched, label);
  };

  expectLegacyJsError(
      [&] { (void)host.validateSource("i => ({})", "legacy_js_explicit", ScriptLanguage::Js); },
      "legacy_js_explicit", false,
      "M6: validateSource(ScriptLanguage::Js) rejects legacy JS with actionable Luau error");
  expectLegacyJsError([&] { (void)host.validateSource("i => ({})", "legacy_js_default"); },
                      "legacy_js_default", false,
                      "M6: validateSource default language rejects legacy JS explicitly");
  expectLegacyJsError(
      [&] {
        (void)host.validateSource("i => ({})", "legacy_js_schema",
                                  schema::NativeGameScriptLanguage::Js);
      },
      "legacy_js_schema", false,
      "M6: validateSource(schema::NativeGameScriptLanguage::Js) rejects legacy JS explicitly");

  ScriptCall jsCall = makeCall("i => ({ state: { leaked: true } })");
  jsCall.language = "js";
  jsCall.scriptId = "legacy_invoke";
  expectLegacyJsError([&] { (void)host.invokeTyped(jsCall, emptyWorld); }, "legacy_invoke", true,
                      "M6: invokeTyped(language=js) rejects legacy JS with details and migration "
                      "message");

  // Unknown language fails with SCRIPT_ERROR
  ScriptCall unknownLangCall = makeCall("return {}");
  unknownLangCall.language = "python";
  bool unknownRejected = false;
  try {
    (void)host.invokeTyped(unknownLangCall, emptyWorld);
  } catch (const Error &err) {
    unknownRejected = (err.code == "SCRIPT_ERROR");
  }
  require(unknownRejected, "invokeTyped with unknown language fails with SCRIPT_ERROR");

  // Luau ValidatedProgram hook discovery & sequential good -> bad -> good validation
  const ValidatedProgram fnProg = host.validateSource(
      "return function(ctx) return { state = { ok = true } } end", "fn_luau", ScriptLanguage::Luau);
  require(fnProg.language == ScriptLanguage::Luau && fnProg.isCallable && !fnProg.hasOnStart &&
              !fnProg.hasOnUpdate && !fnProg.hasOnLateUpdate && !fnProg.hasOnDestroy,
          "Luau callable function descriptor sets isCallable=true and hook flags=false");

  const ValidatedProgram fullProg =
      host.validateSource("return { onStart = function() end, onSceneEnter = function() end, "
                          "onTriggerEnter = function() end, onTriggerExit = function() end, "
                          "onContact = function() end, onEvent = function() end, "
                          "onFixedUpdate = function() end, onUpdate = function() end, "
                          "onLateUpdate = function() end, onDestroy = function() end }",
                          "full_luau", ScriptLanguage::Luau);
  require(!fullProg.isCallable && fullProg.hasOnStart && fullProg.hasOnSceneEnter &&
              fullProg.hasOnTriggerEnter && fullProg.hasOnTriggerExit && fullProg.hasOnContact &&
              fullProg.hasOnEvent && fullProg.hasOnFixedUpdate && fullProg.hasOnUpdate &&
              fullProg.hasOnLateUpdate && fullProg.hasOnDestroy,
          "Luau full lifecycle descriptor discovers all 10 hooks");

  const ValidatedProgram falsePosProg =
      host.validateSource("return { onUpdate = function() -- onLateUpdate onDestroy\n"
                          "  return { state = { s = 'onLateUpdate onDestroy' } } end }",
                          "comment_strings_luau", ScriptLanguage::Luau);
  require(!falsePosProg.isCallable && falsePosProg.hasOnUpdate && !falsePosProg.hasOnLateUpdate &&
              !falsePosProg.hasOnDestroy,
          "Comments and strings mentioning onLateUpdate/onDestroy do not trigger Luau hook flags");

  const auto good1 =
      host.validateSource("return { onUpdate = function() end }", "seq_luau", ScriptLanguage::Luau);
  require(good1.hasOnUpdate, "Sequential Luau validation good1 failed");
  bool badRejected = false;
  try {
    (void)host.validateSource("return { onUpdate = 123 }", "seq_luau", ScriptLanguage::Luau);
  } catch (const Error &err) {
    badRejected = (err.code == "SCRIPT_ERROR");
  }
  require(badRejected, "Sequential Luau validation bad step must fail");
  const auto good2 =
      host.validateSource("return { onUpdate = function() end }", "seq_luau", ScriptLanguage::Luau);
  require(good2.hasOnUpdate, "Sequential Luau validation good2 succeeds after bad step");

  // JS syntax tagged as Luau fails cleanly (never silently executed)
  bool jsInLuauRejected = false;
  try {
    (void)host.validateSource("i => ({})", "luau_js_src", ScriptLanguage::Luau);
  } catch (const Error &err) {
    jsInLuauRejected =
        (err.code == "SCRIPT_ERROR" && std::string(err.what()).find("Luau") != std::string::npos);
  }
  require(jsInLuauRejected, "validateSource(Luau) rejects JS syntax cleanly");

  // ScriptCacheKey field sensitivity
  const auto kBase = ScriptCacheKey::make("src", ScriptLanguage::Luau, "v1", "optA", "abi1");
  require(!(kBase == ScriptCacheKey::make("src2", ScriptLanguage::Luau, "v1", "optA", "abi1")),
          "CacheKey sourceBytes");
  require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Js, "v1", "optA", "abi1")),
          "CacheKey language");
  require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Luau, "v2", "optA", "abi1")),
          "CacheKey compilerVersion");
  require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Luau, "v1", "optB", "abi1")),
          "CacheKey compileOptions");
  require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Luau, "v1", "optA", "abi2")),
          "CacheKey guestAbi");

  // Deterministic interrupt budget mapping & TickBudgetScope accumulation in Luau
  require(ScriptHost::interruptBudgetForMs(0.05) == 1, "Fractional 0.05ms maps to 1 interrupt");
  require(ScriptHost::interruptBudgetForMs(0.5) == 10, "Fractional 0.5ms maps to 10 interrupts");
  require(ScriptHost::interruptBudgetForMs(1.0) == 20, "1ms maps to 20 interrupts");
  require(ScriptHost::interruptBudgetForMs(20.0) == 400, "20ms maps to 400 interrupts");

  const std::string medLoop = "return function() local s = 0 for k = 1, 15000 do s += (k % 7) end "
                              "return { state = { s = s } } end";
  ScriptHost scopedHost;
  {
    ScriptHost::TickBudgetScope scope(scopedHost, 12);
    (void)scopedHost.invokeTyped(makeCall(medLoop), emptyWorld, 5.0);
    const std::uint64_t afterFirst = scope.consumedInterrupts();
    require(afterFirst > 0 && afterFirst < 12,
            "First Luau call consumes part of tick interrupt budget");
    bool tickBudgetTripped = false;
    try {
      for (int iter = 0; iter < 10; ++iter) {
        (void)scopedHost.invokeTyped(makeCall(medLoop), emptyWorld, 5.0);
      }
    } catch (const Error &err) {
      tickBudgetTripped =
          (err.code == "SCRIPT_LIMIT") &&
          std::string(err.what()).find("Total script phase budget exceeded") != std::string::npos;
    }
    require(tickBudgetTripped,
            "Cumulative TickBudgetScope deterministically rejects excess Luau work");
  }
  require(!scopedHost.watchdogTriggered(),
          "Deterministic op-count budget does not trigger fatal watchdog");
}
} // namespace
int main(int argc, char **argv) {
  try {
    sequentialThreadHandoff();
    if (argc == 2 && std::string(argv[1]) == "--thread-handoff") {
      std::cout << "Sequential ScriptHost thread handoff and stack limit passed\n";
      return 0;
    }
    typedJsonSaveAndMovementInput();
    legacyJsExplicitRejectionAndBudgets();

    // Comprehensive LuauBackend test suite
    {
      const ScriptWorld emptyWorld(std::span<const RuntimeEntity>{});
      auto makeLuauCall = [](const std::string &source, const std::string &dim = "3d",
                             std::uint64_t tick = 0) {
        ScriptCall c;
        c.dimension = dim;
        c.language = "luau";
        c.entityId = "player";
        c.behaviorId = "ctrl";
        c.scriptId = "luau_test";
        c.sourceDigest = "luau-digest";
        c.source = source;
        c.tick = tick;
        c.state = schema::OpaqueJson{"{}"};
        c.rngState = 42;
        return c;
      };

      // 1. All 19 3D commands (including Luau vector.create on write-side 3D vector fields)
      {
        ScriptHost host;
        const std::string all3dSrc = R"LUA(
return function(ctx)
  ctx.world.query({ queryId = "ray_w", origin = vector.create(0, 1, 0), direction = vector.create(0, -1, 0), maxDistance = 25 })
  return {
    state = { ok = true },
    commands = {
      { kind = "spawn", entity = { id = "sp1", name = "Bullet", transform = { position = {1, 2, 3}, rotation = {0, 0, 0, 1}, scale = {1, 1, 1} }, gameplay = { health = 50, lifetimeTicks = 10 } } },
      { kind = "despawn", entityId = "sp1" },
      { kind = "setPosition", position = vector.create(4, 5, 6), entityId = "player" },
      { kind = "setVelocity", velocity = {7, 8, 9} },
      { kind = "applyImpulse", impulse = vector.create(0, 10, 0) },
      { kind = "move", direction = {1, 0, -1}, jump = true },
      { kind = "emit", name = "ping", data = { count = 3, tag = ctx.null } },
      { kind = "query", queryId = "ray1", origin = {0, 2, 0}, direction = {0, 0, -1}, maxDistance = 50 },
      { kind = "score", amount = 15 },
      { kind = "health", amount = -5, entityId = "player" },
      { kind = "transition", sceneId = "next_scene" },
      { kind = "audio", id = "v1", assetId = "sfx_hit", volume = 0.75, loop = false, bus = "sfx", music = false, position = {1, 2, 3} },
      { kind = "stopAudio", voiceId = "v1" },
      { kind = "particles", count = 16, position = {0, 1, 0} },
      { kind = "save", scope = "progress", slot = "slot_1", data = { level = 2, flag = true, none = ctx.null } },
      { kind = "load", scope = "progress", slot = "slot_1" },
      { kind = "ui", id = "hud_hp", text = "HP", value = 95, max = 100, visible = true },
      { kind = "emitParticles", emitter = "spark", count = 8 },
      { kind = "setVisual", rotation = {0, 0, 0, 1} },
    }
  }
end
)LUA";
        const ScriptResult res = host.invokeTyped(makeLuauCall(all3dSrc, "3d"), emptyWorld);
        require(res.commands.size() == 20, "Luau 3D: all 19 commands + world.query decoded");
        const auto &cSetPos = std::get<schema::NativeGameScriptCommandSetPosition>(
            std::get<schema::NativeGameScriptCommand>(res.commands[3]));
        require(cSetPos.position == Vec3{4.0, 5.0, 6.0},
                "Luau 3D: vector.create accepted for setPosition");
        const auto &cSetVis = std::get<schema::NativeGameScriptCommandSetVisual>(
            std::get<schema::NativeGameScriptCommand>(res.commands[19]));
        require(cSetVis.rotation == Quat{0.0, 0.0, 0.0, 1.0},
                "Luau 3D: setVisual 4-component quaternion decoded");

        // 3D setVisual.rotation MUST reject 3-component Luau vector
        bool rejectedVecQuat = false;
        try {
          (void)host.invokeTyped(
              makeLuauCall("return function() return { commands = { { kind = 'setVisual', rotation "
                           "= vector.create(0, 0, 0) } } } end",
                           "3d"),
              emptyWorld);
        } catch (const Error &err) {
          rejectedVecQuat = (err.code == "SCRIPT_ERROR");
        }
        require(rejectedVecQuat, "Luau 3D: setVisual.rotation must reject 3-float Luau vector");
      }

      // 2. All 17 2D commands
      {
        ScriptHost host;
        const std::string all2dSrc = R"LUA(
return function(ctx)
  return {
    state = { dim = ctx.dimension },
    commands = {
      { kind = "despawn", entityId = "e1" },
      { kind = "emit", name = "hit", data = { dmg = 4 } },
      { kind = "score", amount = 10 },
      { kind = "health", amount = -2 },
      { kind = "transition", sceneId = "stage2" },
      { kind = "stopAudio", voiceId = "bgm" },
      { kind = "spawn", entity = { id = "coin1", transform = { x = 3, y = 4, rotation = 0.5 }, gameplay = { collectible = true } } },
      { kind = "playAnimation", clip = "jump" },
      { kind = "setVisual", visual = { tint = "#ff0000", opacity = 0.5, flipX = true, rotation = 0.25, scaleX = 2, scaleY = 1.5, frame = { x = 0, y = 0, width = 16, height = 16 } } },
      { kind = "setPosition", position = { x = 1, y = 2 } },
      { kind = "setVelocity", velocity = { x = 5, y = -3 } },
      { kind = "move", direction = { x = 1, y = 0 } },
      { kind = "query", queryId = "q2d", origin = { x = 0, y = 0 }, direction = { x = 1, y = 0 }, maxDistance = 12 },
      { kind = "audio", id = "bgm", assetId = "track1", volume = 0.5, loop = true, position = { x = 2, y = 3 } },
      { kind = "particles", count = 8, position = { x = 4, y = 5 } },
      { kind = "save", scope = "settings", slot = "prefs", data = { sfx = 0.8 } },
      { kind = "load", scope = "settings", slot = "prefs" },
    }
  }
end
)LUA";
        const ScriptResult res = host.invokeTyped(makeLuauCall(all2dSrc, "2d"), emptyWorld);
        require(res.commands.size() == 17, "Luau 2D: all 17 commands decoded");
        const auto &cAnim = std::get<schema::NativeGame2dScriptCommandPlayAnimation>(
            std::get<schema::NativeGame2dScriptCommand>(res.commands[7]));
        require(cAnim.clip == "jump", "Luau 2D: playAnimation decoded");
      }

      // 3. Exact lifecycle & timer ordering, same-tick replacement/cancellation/repeat,
      // maxTimers==0
      {
        ScriptHost host;
        const std::string lifeSrc = R"LUA(
return {
  onStart = function(ctx)
    ctx.state.calls = { "start" }
    after(2, "b_timer")
    after(2, "a_timer")
    after(1, "cancel_me")
    cancelTimer("cancel_me")
    every(2, "rep_timer")
    after(5, "b_timer") -- same-tick replacement moves b_timer to tick 5
  end,
  onSceneEnter = function(ctx) table.insert(ctx.state.calls, "scene") end,
  onTriggerEnter = function(ctx) table.insert(ctx.state.calls, "trig_enter:" .. ctx.contact.b) end,
  onTriggerExit = function(ctx) table.insert(ctx.state.calls, "trig_exit:" .. ctx.contact.b) end,
  onContact = function(ctx) table.insert(ctx.state.calls, "contact:" .. ctx.contact.b) end,
  onEvent = function(ctx) table.insert(ctx.state.calls, "event:" .. ctx.event.name) end,
  a_timer = function(ctx) table.insert(ctx.state.calls, "a_timer") end,
  b_timer = function(ctx) table.insert(ctx.state.calls, "b_timer") end,
  rep_timer = function(ctx)
    table.insert(ctx.state.calls, "rep_timer")
    -- Cancel rep_timer inside its own handler: works only because repeat rescheduled BEFORE handler ran!
    cancelTimer("rep_timer")
  end,
  onFixedUpdate = function(ctx) table.insert(ctx.state.calls, "fixed") end,
  onUpdate = function(ctx) table.insert(ctx.state.calls, "update") end,
  onLateUpdate = function(ctx) table.insert(ctx.state.calls, "late") end,
  onDestroy = function(ctx) table.insert(ctx.state.calls, "destroy") end,
}
)LUA";
        const ValidatedProgram prog =
            host.validateSource(lifeSrc, "life_luau", ScriptLanguage::Luau);
        require(prog.language == ScriptLanguage::Luau && !prog.isCallable && prog.hasOnStart &&
                    prog.hasOnSceneEnter && prog.hasOnTriggerEnter && prog.hasOnTriggerExit &&
                    prog.hasOnContact && prog.hasOnEvent && prog.hasOnFixedUpdate &&
                    prog.hasOnUpdate && prog.hasOnLateUpdate && prog.hasOnDestroy,
                "Luau validateSource discovers all 10 lifecycle hooks");

        ScriptCall c = makeLuauCall(lifeSrc, "3d", 0);
        c.lifecycle.start = true;
        c.lifecycle.sceneEnter = true;
        c.lifecycle.contacts.push_back(
            ContactEvent{"contact", "player", "zoneA", true, "enter", {}, {}, {}});
        c.lifecycle.contacts.push_back(
            ContactEvent{"contact", "player", "zoneB", true, "exit", {}, {}, {}});
        c.lifecycle.contacts.push_back(
            ContactEvent{"contact", "player", "wall", false, "stay", {}, {}, {}});
        c.events.push_back(schema::OpaqueJson{R"({"name":"ping"})"});

        const ScriptResult r0 = host.invokeTyped(c, emptyWorld);
        require(r0.hooks == std::vector<std::string>{"onStart", "onSceneEnter", "onTriggerEnter",
                                                     "onTriggerExit", "onContact", "onEvent",
                                                     "onFixedUpdate", "onUpdate"},
                "Luau lifecycle tick 0 exact hook order");
        require(r0.timers.size() == 3, "Luau timers after cancel + replace");

        // Tick 2: a_timer and rep_timer fire in sorted (at, name) order; rep_timer cancels itself
        c.tick = 2;
        c.state = r0.state;
        c.timers = r0.timers;
        c.lifecycle = ScriptLifecycle{};
        c.lifecycle.started = true;
        c.events.clear();
        const ScriptResult r2 = host.invokeTyped(c, emptyWorld);
        require(r2.hooks ==
                    std::vector<std::string>{"a_timer", "rep_timer", "onFixedUpdate", "onUpdate"},
                "Luau timers fire in sorted (at, name) order before onFixedUpdate");
        require(r2.timers.size() == 1 && r2.timers[0].name == "b_timer" && r2.timers[0].at == 5,
                "Luau repeating timer rescheduled before handler ran and was cleanly cancelled "
                "inside handler");

        // onLateUpdate isolated
        c.state = r2.state;
        c.timers = r2.timers;
        c.lifecycle = ScriptLifecycle{};
        c.lifecycle.lateUpdate = true;
        const ScriptResult rLate = host.invokeTyped(c, emptyWorld);
        require(rLate.hooks == std::vector<std::string>{"onLateUpdate"},
                "Luau onLateUpdate isolated");

        // onDestroy isolated
        c.state = rLate.state;
        c.lifecycle = ScriptLifecycle{};
        c.lifecycle.destroy = true;
        const ScriptResult rDestroy = host.invokeTyped(c, emptyWorld);
        require(rDestroy.hooks == std::vector<std::string>{"onDestroy"}, "Luau onDestroy isolated");

        // Callable shorthand skips onLateUpdate & onDestroy
        ScriptCall fnCall =
            makeLuauCall("return function(ctx) return { state = { ran = true } } end");
        fnCall.lifecycle.lateUpdate = true;
        require(host.invokeTyped(fnCall, emptyWorld).state.raw == "{}",
                "Luau callable shorthand skips onLateUpdate");
        fnCall.lifecycle.lateUpdate = false;
        fnCall.lifecycle.destroy = true;
        require(host.invokeTyped(fnCall, emptyWorld).state.raw == "{}",
                "Luau callable shorthand skips onDestroy");

        // maxTimers == 0 strictly enforced
        ScriptCall zeroTimer = makeLuauCall("return function() after(1, 't') end");
        zeroTimer.limits.maxTimers = 0;
        bool zeroTimerRejected = false;
        try {
          (void)host.invokeTyped(zeroTimer, emptyWorld);
        } catch (const Error &err) {
          zeroTimerRejected = (err.code == "SCRIPT_ERROR");
        }
        require(zeroTimerRejected, "Luau strictly enforces maxTimers == 0");
      }

      // 4. Lossless state semantics (ctx.null, ctx.array, ctx.object, -0.0, sortedKeys, scalar, raw
      // traversal)
      {
        ScriptHost host;
        const std::string stateSrc = R"LUA(
return function(ctx)
  local keys = ctx.sortedKeys({ z = 1, a = 2, m = 3 })
  return {
    state = {
      b = -0.0,
      a = ctx.null,
      emptyArr = ctx.array(),
      emptyObj = ctx.object(),
      defaultObj = {},
      list = { 1, ctx.null, "hi\n\"\\x" },
      sorted = keys,
    }
  }
end
)LUA";
        const ScriptResult r = host.invokeTyped(makeLuauCall(stateSrc), emptyWorld);
        require(
            r.state.raw ==
                R"({"a":null,"b":0,"defaultObj":{},"emptyArr":[],"emptyObj":{},"list":[1,null,"hi\n\"\\x"],"sorted":["a","m","z"]})",
            ("Luau lossless sorted JSON state formatting: got " + r.state.raw).c_str());

        // Round-trip empty array & null back into Luau and back out untouched
        ScriptCall rtCall = makeLuauCall("return function(ctx) return {} end");
        rtCall.state = r.state;
        require(host.invokeTyped(rtCall, emptyWorld).state.raw == r.state.raw,
                "Luau round-trips empty [], empty {}, and null losslessly when state omitted");

        // Returning state = ctx.null sets state to "null", scalar root state works
        require(
            host.invokeTyped(makeLuauCall("return function(ctx) return { state = ctx.null } end"),
                             emptyWorld)
                    .state.raw == "null",
            "Luau state = ctx.null serializes to null");
        require(host.invokeTyped(makeLuauCall("return function() return { state = 42 } end"),
                                 emptyWorld)
                        .state.raw == "42",
                "Luau scalar root state serializes cleanly");

        // Raw traversal never invokes guest __index metamethod during serialization
        const std::string metaSrc = R"LUA(
return function()
  local t = setmetatable({ ok = 1 }, {
    __index = function() while true do end end,
    __pairs = function() while true do end end,
  })
  return { state = t }
end
)LUA";
        require(host.invokeTyped(makeLuauCall(metaSrc), emptyWorld).state.raw == R"({"ok":1})",
                "Luau serializer uses raw traversal and ignores guest metamethods");

        // Reject NaN, Inf, cycles, mixed keys, sparse holes, functions
        const std::vector<std::string> badStates = {
            "return function() return { state = { x = 0/0 } } end",
            "return function() return { state = { x = 1/0 } } end",
            "return function() return { state = { x = -1/0 } } end",
            "return function() local t = {} t.self = t return { state = t } end",
            "return function() return { state = { [1] = 'a', [3] = 'c' } } end",
            "return function() return { state = { [1] = 'a', k = 'b' } } end",
            "return function() return { state = { fn = function() end } } end",
        };
        for (const auto &s : badStates) {
          bool rejected = false;
          try {
            (void)host.invokeTyped(makeLuauCall(s), emptyWorld);
          } catch (const Error &err) {
            rejected = (err.code == "SCRIPT_ERROR");
          }
          require(rejected, "Luau must reject invalid state value");
        }
      }

      // 5. ctx.world.get(id) deep-freeze + omittedFields_ exact parity + mutable props/events
      {
        ScriptHost host;
        RuntimeEntity3D rich3d;
        rich3d.authored.id = "rich3d";
        rich3d.authored.name = "Turret";
        rich3d.authored.transform.position = {1.5, 2.5, -3.5};
        rich3d.authored.omittedFields_.reset();
        rich3d.authored.omittedFields_.set(2); // omit prefabOverrides
        rich3d.authored.omittedFields_.set(5); // omit assetIds
        rich3d.authored.props["nested"] = schema::OpaqueJson{R"({"arr":[1,2],"flag":true})"};
        rich3d.velocity = Vec3{3.0, 4.0, 5.0};
        rich3d.grounded = false;
        std::vector<RuntimeEntity> ents3d{rich3d};
        const ScriptWorld w3d{std::span<const RuntimeEntity>(ents3d)};

        ScriptCall c3d = makeLuauCall(R"LUA(
return function(ctx)
  local e = ctx.world.get("rich3d")
  local miss = ctx.world.get("missing")
  local ok1 = pcall(function() e.name = "hack" end)
  local ok2 = pcall(function() e.transform.position[1] = 99 end)
  local ok3 = pcall(function() e.props.nested.flag = false end)
  local ok4 = pcall(function() e.props.nested.arr[1] = 99 end)
  local ok5 = pcall(function() rawset(e, "name", "hack") end)
  local ok6 = pcall(function() setmetatable(e, {}) end)
  -- ctx.props and ctx.events remain detached mutable copies
  ctx.props.speed = 99
  ctx.events[1].mutated = true
  return {
    state = {
      allFrozen = (not ok1) and (not ok2) and (not ok3) and (not ok4) and (not ok5) and (not ok6),
      missNil = (miss == nil),
      omittedOk = (e.prefabOverrides == nil) and (e.assetIds == nil),
      propsMutated = (ctx.props.speed == 99),
      evMutated = (ctx.events[1].mutated == true),
      entity = e,
    }
  }
end
)LUA");
        c3d.props["speed"] = schema::OpaqueJson{"4"};
        c3d.events.push_back(schema::OpaqueJson{R"({"name":"ev"})"});
        const Json out3d = Json::parse(host.invokeTyped(c3d, w3d).state.raw);
        require(out3d.at("allFrozen") == true && out3d.at("missNil") == true &&
                    out3d.at("omittedOk") == true && out3d.at("propsMutated") == true &&
                    out3d.at("evMutated") == true,
                "Luau world.get deep-freeze, omittedFields, miss=nil, and detached mutable "
                "props/events");
        require(out3d.at("entity") == boundary::runtimeEntityToJson(RuntimeEntity{rich3d}),
                "Luau world.get 3D entity matches runtimeEntityToJson exactly");
      }

      // 6. Sandbox security & closure isolation
      {
        ScriptHost host;
        const std::string probeSrc = R"LUA(
return function()
  local blocked = (io == nil) and (os == nil) and (package == nil) and (require == nil)
    and (dofile == nil) and (loadfile == nil) and (loadstring == nil) and (debug == nil)
    and (collectgarbage == nil) and (gcinfo == nil) and (getfenv == nil) and (setfenv == nil)
    and (coroutine == nil) and (math.randomseed == nil)
  local okMath = pcall(function() math.sin = function() return 0 end end)
  return { state = { blocked = blocked, mathFrozen = not okMath } }
end
)LUA";
        const Json probe =
            Json::parse(host.invokeTyped(makeLuauCall(probeSrc), emptyWorld).state.raw);
        require(probe.at("blocked") == true && probe.at("mathFrozen") == true,
                "Luau sandbox strips unsafe globals and freezes math library");

        // Undeclared global write raises SCRIPT_ERROR
        bool globalWriteBlocked = false;
        try {
          (void)host.invokeTyped(makeLuauCall("return function() leakedGlobal = 1 end"),
                                 emptyWorld);
        } catch (const Error &err) {
          globalWriteBlocked = (err.code == "SCRIPT_ERROR" &&
                                std::string(err.what()).find("undeclared global write forbidden") !=
                                    std::string::npos);
        }
        require(globalWriteBlocked, "Luau blocks undeclared global writes with SCRIPT_ERROR");

        // Closure state NEVER leaks across repeated calls sharing source
        const std::string closureSrc = R"LUA(
local counter = 0
return function()
  counter += 1
  return { state = { n = counter } }
end
)LUA";
        const ScriptResult cl1 = host.invokeTyped(makeLuauCall(closureSrc), emptyWorld);
        const ScriptResult cl2 = host.invokeTyped(makeLuauCall(closureSrc), emptyWorld);
        require(Json::parse(cl1.state.raw).at("n") == 1 && Json::parse(cl2.state.raw).at("n") == 1,
                "Luau fresh per-call chunk execution prevents module closure leakage");
      }

      // 7. Failure matrix: save resource_limit even inside pcall, fuel threshold, stack overflow,
      // OOM
      {
        ScriptHost host;
        // Save data violations report resource_limit EVEN IF wrapped in pcall!
        const std::vector<std::string> saveAttacks = {
            "return function() pcall(function() command({ kind = 'save', slot = 's1', data = { "
            "constructor = 1 } }) end) end",
            "return function() pcall(function() command({ kind = 'save', slot = 's1', data = { big "
            "= string.rep('a', 17000) } }) end) end",
            "return function() local o = { v = 1 } for i = 1, 16 do o = { n = o } end "
            "pcall(function() command({ kind = 'save', slot = 's1', data = o }) end) end",
        };
        for (const auto &src : saveAttacks) {
          bool hitLimit = false;
          try {
            (void)host.invokeTyped(makeLuauCall(src), emptyWorld);
          } catch (const Error &err) {
            hitLimit = (err.code == "resource_limit");
          }
          require(hitLimit, "Luau save violation must throw resource_limit even inside pcall");
        }

        // Infinite loop (even inside pcall) -> SCRIPT_LIMIT
        bool infLimited = false;
        try {
          (void)host.invokeTyped(
              makeLuauCall("return function() pcall(function() while true do end end) end"),
              emptyWorld, 0.25);
        } catch (const Error &err) {
          infLimited = (err.code == "SCRIPT_LIMIT");
        }
        require(infLimited, "Luau infinite loop inside pcall still hits SCRIPT_LIMIT");

        // Near-threshold fuel binary search: identical pass/fail on fresh & warm hosts
        const std::string countedLoop =
            "return function(ctx) local s = 0 local n = ctx.props.n for k = 1, n do s += k end "
            "return { state = { s = s } } end";
        auto callN = [&](int n) {
          ScriptCall c = makeLuauCall(countedLoop);
          c.props["n"] = schema::OpaqueJson{std::to_string(n)};
          return c;
        };
        auto passesOne = [&](ScriptHost &h, int n) -> bool {
          try {
            (void)h.invokeTyped(callN(n), emptyWorld, 0.05);
            return true;
          } catch (const Error &err) {
            require(err.code == "SCRIPT_LIMIT", "Luau fuel limit must throw SCRIPT_LIMIT");
            return false;
          }
        };
        int lo = 100;
        int hi = 5000;
        {
          ScriptHost probe;
          require(passesOne(probe, lo), "Luau small loop passes 1-interrupt budget");
          require(!passesOne(probe, hi), "Luau large loop trips 1-interrupt budget");
          while (lo + 1 < hi) {
            const int mid = lo + (hi - lo) / 2;
            ScriptHost stepProbe;
            if (passesOne(stepProbe, mid)) {
              lo = mid;
            } else {
              hi = mid;
            }
          }
        }
        ScriptHost warm;
        for (int i = 0; i < 5; ++i) {
          require(passesOne(warm, lo) && warm.lastCallInterrupts() == 0,
                  "Luau near-threshold loop passes consistently on warm host");
        }
        require(!passesOne(warm, hi) && warm.lastCallInterrupts() == 1,
                "Luau just-over-threshold loop fails deterministically at interrupt 1");

        // Stack overflow -> SCRIPT_ERROR + recovery
        bool overflowHit = false;
        try {
          (void)host.invokeTyped(
              makeLuauCall(
                  "return function() local function f(n) return f(n + 1) + 1 end return f(0) end"),
              emptyWorld);
        } catch (const Error &err) {
          overflowHit = (err.code == "SCRIPT_ERROR" &&
                         std::string(err.what()).find("stack overflow") != std::string::npos);
        }
        require(overflowHit, "Luau stack overflow throws SCRIPT_ERROR");
        require(
            Json::parse(host.invokeTyped(
                                makeLuauCall("return function() return { state = { ok = 1 } } end"),
                                emptyWorld)
                            .state.raw)
                    .at("ok") == 1,
            "Luau recovers cleanly after stack overflow");

        // 16 MiB OOM -> SCRIPT_LIMIT + recovery
        bool oomHit = false;
        try {
          (void)host.invokeTyped(
              makeLuauCall("return function() local t = {} local s = string.rep('x', 8192) "
                           "for i = 1, 10000 do t[i] = s .. tostring(i) end return { state = { n = "
                           "#t } } end"),
              emptyWorld, 100.0);
        } catch (const Error &err) {
          oomHit = (err.code == "SCRIPT_LIMIT");
        }
        require(oomHit, "Luau 16 MiB allocation trips SCRIPT_LIMIT OOM");
        require(
            Json::parse(host.invokeTyped(
                                makeLuauCall("return function() return { state = { ok = 2 } } end"),
                                emptyWorld)
                            .state.raw)
                    .at("ok") == 2,
            "Luau recovers cleanly after 16 MiB OOM");
      }

      // 8. Exact deterministic LCG math.random() bit-for-bit verification
      {
        ScriptHost host;
        ScriptCall luauRng =
            makeLuauCall("return function() return { state = { r1 = math.random(), r2 = "
                         "math.random(), r3 = math.random() } } end");
        luauRng.rngState = 987654321U;
        const ScriptResult luauRes = host.invokeTyped(luauRng, emptyWorld);
        auto nextLcg = [](std::uint32_t &s) {
          s = static_cast<std::uint32_t>(
              (static_cast<std::uint64_t>(s) * 1664525ULL + 1013904223ULL) & 0xFFFFFFFFULL);
          return static_cast<double>(s) / 4294967296.0;
        };
        std::uint32_t expectedRng = 987654321U;
        const double er1 = nextLcg(expectedRng);
        const double er2 = nextLcg(expectedRng);
        const double er3 = nextLcg(expectedRng);
        const Json rngStateJson = Json::parse(luauRes.state.raw);
        require(luauRes.rngState == expectedRng && rngStateJson.at("r1").get<double>() == er1 &&
                    rngStateJson.at("r2").get<double>() == er2 &&
                    rngStateJson.at("r3").get<double>() == er3,
                "Luau math.random() matches deterministic session LCG bit-for-bit");

        // Also test 1-arg and 2-arg integer forms
        const ScriptResult intRng =
            host.invokeTyped(makeLuauCall("return function() return { state = { a = "
                                          "math.random(6), b = math.random(10, 20) } } end"),
                             emptyWorld);
        const Json intState = Json::parse(intRng.state.raw);
        require(intState.at("a").get<int>() >= 1 && intState.at("a").get<int>() <= 6 &&
                    intState.at("b").get<int>() >= 10 && intState.at("b").get<int>() <= 20,
                "Luau math.random(n) and math.random(m, n) produce bounded integers");
      }

      // 9. Trusted ScriptCacheKey non-collision & sequential thread handoff
      {
        ScriptHost host;
        ScriptCall a = makeLuauCall("return function() return { state = { v = 11 } } end");
        a.sourceDigest = "same";
        ScriptCall b = makeLuauCall("return function() return { state = { v = 22 } } end");
        b.sourceDigest = "same";
        require(Json::parse(host.invokeTyped(a, emptyWorld).state.raw).at("v") == 11 &&
                    Json::parse(host.invokeTyped(b, emptyWorld).state.raw).at("v") == 22,
                "Luau trusted cache key never collides on caller-supplied sourceDigest");

        const std::string handoffSrc = "return function() return { state = { answer = 42 } } end";
        host.validateSource(handoffSrc, "luau_handoff", ScriptLanguage::Luau);
        ScriptResult workerResult;
        std::exception_ptr failure;
        std::jthread worker([&] {
          try {
            workerResult = host.invokeTyped(makeLuauCall(handoffSrc), emptyWorld);
          } catch (...) {
            failure = std::current_exception();
          }
        });
        worker.join();
        if (failure) {
          std::rethrow_exception(failure);
        }
        require(Json::parse(workerResult.state.raw).at("answer") == 42,
                "Luau worker-thread handoff succeeded");
        require(sameResult(host.invokeTyped(makeLuauCall(handoffSrc), emptyWorld), workerResult),
                "Luau return-to-GUI handoff succeeded");
        const std::string recLuau =
            "return function() local function f(n) return f(n + 1) + 1 end return f(0) end";
        host.validateSource(recLuau, "luau_handoff_stack", ScriptLanguage::Luau);
        bool handoffOverflow = false;
        try {
          (void)host.invokeTyped(makeLuauCall(recLuau), emptyWorld);
        } catch (const Error &err) {
          handoffOverflow = (err.code == "SCRIPT_ERROR" &&
                             std::string(err.what()).find("stack overflow") != std::string::npos);
        }
        require(handoffOverflow,
                "Luau sequential thread handoff preserves stack overflow protection");
        require(sameResult(host.invokeTyped(makeLuauCall(handoffSrc), emptyWorld), workerResult),
                "Luau recovers cleanly after stack overflow following thread handoff");
      }

      // 10. M3b: Pure-C++ copy-on-write ScriptValue round-trips, limits, and zero-JSON Luau
      // marshaling
      {
        // Singleton zero-allocation pointers
        require(ScriptValue::emptyObjectPtr() == ScriptValue::emptyObjectPtr() &&
                    ScriptValue::emptyObjectPtr()->isEmptyObject() &&
                    ScriptValue::emptyObjectPtr()->toJsonString() == "{}",
                "ScriptValue::emptyObjectPtr returns stable singleton {}");
        require(ScriptValue::emptyArrayPtr() == ScriptValue::emptyArrayPtr() &&
                    ScriptValue::emptyArrayPtr()->isEmptyArray() &&
                    ScriptValue::emptyArrayPtr()->toJsonString() == "[]",
                "ScriptValue::emptyArrayPtr returns stable singleton []");
        require(ScriptValue::nullPtr() == ScriptValue::nullPtr() &&
                    ScriptValue::nullPtr()->isNull() &&
                    ScriptValue::nullPtr()->toJsonString() == "null",
                "ScriptValue::nullPtr returns stable singleton null");

        // Round-trip: null, bool, int64, double, -0.0, UTF-8/surrogates, nested containers, sorted
        // keys
        const std::string richJson =
            "{\"z\":true,\"a\":null,\"negZero\":-0.0,\"int64\":9007199254740993,\"flt\":3.25,"
            "\"str\":\"hello\\n\\t\\\"\\\\\\u0001\\uD83D\\uDE80\",\"arr\":[1,false,[],{}],"
            "\"obj\":{\"b\":2,\"a\":1}}";
        const ScriptValuePtr parsed = ScriptValue::fromJsonString(richJson);
        require(parsed != nullptr && parsed->isObject(), "ScriptValue parses rich JSON object");
        const auto &rootObj = std::get<ScriptObject>(parsed->data);
        require(rootObj.at("int64").isInt() &&
                    std::get<std::int64_t>(rootObj.at("int64").data) == 9007199254740993LL,
                "ScriptValue preserves exact int64 beyond double safe integer");
        require(rootObj.at("flt").isDouble() && std::get<double>(rootObj.at("flt").data) == 3.25,
                "ScriptValue preserves double");
        require(rootObj.at("negZero").toJsonString() == "0",
                "ScriptValue normalizes -0.0 to 0 in canonical JSON");
        require(ScriptValue::fromNumber(-0.0).isInt() &&
                    ScriptValue::fromNumber(-0.0).toJsonString() == "0",
                "ScriptValue::fromNumber normalizes -0.0 to int64 0");

        const std::string canonical = parsed->toJsonString();
        const std::string expectedCanonical =
            "{\"a\":null,\"arr\":[1,false,[],{}],\"flt\":3.25,\"int64\":9007199254740993,"
            "\"negZero\":0,\"obj\":{\"a\":1,\"b\":2},"
            "\"str\":\"hello\\n\\t\\\"\\\\\\u0001\xF0\x9F\x9A\x80\",\"z\":true}";
        require(canonical == expectedCanonical,
                "ScriptValue serializes canonical sorted-key UTF-8 JSON");
        require(parsed->encodedJsonSize() == canonical.size(),
                "ScriptValue::encodedJsonSize matches exact canonical byte length");
        require(parsed->encodedJsonSize(16) == 17,
                "ScriptValue::encodedJsonSize short-circuits cleanly past limit");
        require(*ScriptValue::fromJsonString(canonical) == *parsed,
                "ScriptValue canonical JSON round-trips identically");

        // Depth cap (128 passes, 129 rejected)
        std::string depth128(128, '[');
        depth128.append(128, ']');
        require(ScriptValue::fromJsonString(depth128, 128)->toJsonString() == depth128,
                "ScriptValue accepts nesting up to maxDepth");
        std::string depth129(129, '[');
        depth129.append(129, ']');
        bool depthRejected = false;
        try {
          (void)ScriptValue::fromJsonString(depth129, 128);
        } catch (const Error &err) {
          depthRejected = (err.code == "SCRIPT_ERROR");
        }
        require(depthRejected, "ScriptValue rejects JSON exceeding maxDepth");

        // Byte cap in toJsonString
        bool byteCapHit = false;
        try {
          (void)parsed->toJsonString(16);
        } catch (const Error &err) {
          byteCapHit = (err.code == "SCRIPT_LIMIT");
        }
        require(byteCapHit, "ScriptValue::toJsonString enforces maxBytes with SCRIPT_LIMIT");

        // Unpaired surrogates & non-finite numbers rejected
        bool badSurrogate = false;
        try {
          (void)ScriptValue::fromJsonString("\"\\uD800\"");
        } catch (const Error &err) {
          badSurrogate = (err.code == "SCRIPT_ERROR");
        }
        require(badSurrogate, "ScriptValue rejects unpaired UTF-16 surrogates");

        bool badNonFinite = false;
        try {
          (void)ScriptValue::fromNumber(std::numeric_limits<double>::infinity());
        } catch (const Error &err) {
          badNonFinite = (err.code == "SCRIPT_ERROR");
        }
        require(badNonFinite, "ScriptValue::fromNumber rejects infinity");

        // Canonical zero-JSON direct ScriptValue Luau call
        ScriptHost host;
        ScriptCall luauDirect =
            makeLuauCall("return function(ctx) "
                         "  return { state = { z = ctx.props.factor * 2, a = -0.0, arr = { 1, 2 }, "
                         "    ev = ctx.events[1].name, nilVal = ctx.null, emptyArr = ctx.array(), "
                         "    emptyObj = ctx.object() } } "
                         "end");
        luauDirect.stateValue = ScriptValue::emptyObjectPtr();
        luauDirect.hasPropValues = true;
        luauDirect.propValues["factor"] = std::make_shared<const ScriptValue>(std::int64_t{7});
        luauDirect.hasEventValues = true;
        ScriptObject evObj;
        evObj.emplace("kind", ScriptValue{std::string("emit")});
        evObj.emplace("name", ScriptValue{std::string("go")});
        luauDirect.eventValues.push_back(std::make_shared<const ScriptValue>(std::move(evObj)));
        luauDirect.populateOpaqueState = false;

        host.resetLuauHotPathStats();
        const ScriptResult luauOut = host.invokeTyped(luauDirect, emptyWorld);
        require(host.luauHotPathJsonParses() == 0 && host.luauHotPathJsonStringifies() == 0,
                "Direct ScriptValue Luau call performs 0 JSON parses and 0 JSON stringifies");
        require(
            luauOut.stateValue != nullptr &&
                luauOut.stateValue->toJsonString() ==
                    R"({"a":0,"arr":[1,2],"emptyArr":[],"emptyObj":{},"ev":"go","nilVal":null,"z":14})",
            "Direct ScriptValue Luau state matches canonical sorted-key JSON verbatim");
      }

#if defined(GAME_LUAU_HAS_CODEGEN) && GAME_LUAU_HAS_CODEGEN == 1
      // 11. M3c: Desktop Luau.CodeGen Qualification Suite (F3, F5, F8, F13)
      {
        auto luauCodeGenQualification = [&]() {
          // 11.1 Proven compilation & execution vs interpreter baseline
          const std::string steeringSrc = R"LUA(
return {
  onStart = function(ctx)
    ctx.state.steps = 0
    ctx.state.acc = 0.0
    ctx.state.pulseCount = 0
    ctx.state.rngLog = ctx.array()
    ctx.state.meta = ctx.object()
    after(3, "pulse")
    every(5, "heartbeat")
    log("boot:" .. ctx.entityId)
  end,
  pulse = function(ctx)
    ctx.state.pulseCount = (ctx.state.pulseCount or 0) + 1
    command({ kind = "score", amount = 5 })
  end,
  heartbeat = function(ctx)
    ctx.state.beat = (ctx.state.beat or 0) + 1
    if ctx.state.beat >= 2 then
      cancelTimer("heartbeat")
    end
  end,
  onFixedUpdate = function(ctx)
    local target = ctx.world.get(ctx.props.targetId)
    local tx = 1.0
    local ty = 2.0
    if target and target.transform then
      if target.transform.position then
        tx = target.transform.position[1]
        ty = target.transform.position[2]
      elseif target.transform.x then
        tx = target.transform.x
        ty = target.transform.y
      end
    end
    local sum = 0.0
    for k = 1, 16 do
      local angle = (ctx.tick + k) * 0.125
      sum += math.sqrt(tx * tx + ty * ty + k) + math.sin(angle) * 0.5 - math.cos(angle) * 0.25
    end
    local r = math.random()
    local ri = math.random(10)
    local rr = math.random(5, 15)
    ctx.state.steps = (ctx.state.steps or 0) + 1
    ctx.state.acc = (ctx.state.acc or 0.0) + sum + r
    ctx.state.lastInts = { ri, rr }
    ctx.state.nullCheck = ctx.null
    ctx.state.nested = {
      dir = { tx, ty },
      keys = ctx.sortedKeys({ b = 1, a = 2, c = 3 }),
      tagOk = target ~= nil,
    }
    if ctx.props.is2d then
      command({ kind = "setVelocity", velocity = { x = sum * 0.01, y = r } })
    else
      command({ kind = "setVelocity", velocity = { sum * 0.01, r, -0.5 } })
    end
    command({ kind = "emit", name = "step_done", data = { tick = ctx.tick, ri = ri } })
  end,
  onUpdate = function(ctx)
    ctx.state.updates = (ctx.state.updates or 0) + 1
  end,
  onLateUpdate = function(ctx)
    ctx.state.late = (ctx.state.late or 0) + 1
    log("late:" .. tostring(ctx.tick))
  end,
  onDestroy = function(ctx)
    ctx.state.destroyed = true
    command({ kind = "score", amount = 1 })
  end,
}
)LUA";

          RuntimeEntity3D target3d;
          target3d.authored.id = "target3d";
          target3d.authored.transform.position = {3.25, -1.5, 4.75};
          const std::vector<RuntimeEntity> entities3d{RuntimeEntity{target3d}};
          const ScriptWorld world3d(entities3d);

          RuntimeEntity2D target2d;
          target2d.authored.id = "target2d";
          target2d.authored.transform.x = 2.5;
          target2d.authored.transform.y = -3.75;
          const std::vector<RuntimeEntity> entities2d{RuntimeEntity{target2d}};
          const ScriptWorld world2d(entities2d);

          // 11.1 & 11.2: Exact Interpreter == CodeGen parity across 20 ticks (3D + 2D) + lateUpdate
          // + destroy
          ScriptHost interpHost;
          interpHost.setLuauCodeGenEnabled(false);
          require(!interpHost.luauCodeGenEnabled() && interpHost.luauExecutionMode() == "interp",
                  "CodeGen disabled host must report interp mode");

          ScriptHost cgHost;
          cgHost.setLuauCodeGenEnabled(true);
          require(cgHost.luauCodeGenEnabled() && cgHost.luauExecutionMode() == "codegen",
                  "CodeGen enabled host must report codegen mode on allowlisted desktop");

          auto runTrace = [&](bool is2d, const ScriptWorld &world) {
            schema::OpaqueJson interpState{"{}"};
            schema::OpaqueJson cgState{"{}"};
            std::uint32_t interpRng = 1337U;
            std::uint32_t cgRng = 1337U;
            std::vector<TimerEntry> interpTimers;
            std::vector<TimerEntry> cgTimers;

            for (std::uint64_t tick = 0; tick < 20; ++tick) {
              ScriptCall base = makeLuauCall(steeringSrc, is2d ? "2d" : "3d", tick);
              base.scriptId = is2d ? "steer2d" : "steer3d";
              base.props["targetId"] = schema::OpaqueJson{is2d ? "\"target2d\"" : "\"target3d\""};
              base.props["is2d"] = schema::OpaqueJson{is2d ? "true" : "false"};
              base.lifecycle.start = (tick == 0);
              base.lifecycle.started = (tick > 0);

              ScriptCall ic = base;
              ic.state = interpState;
              ic.rngState = interpRng;
              ic.timers = interpTimers;
              const ScriptResult ir = interpHost.invokeTyped(ic, world);

              ScriptCall cc = base;
              cc.state = cgState;
              cc.rngState = cgRng;
              cc.timers = cgTimers;
              const ScriptResult cr = cgHost.invokeTyped(cc, world);

              require(sameResult(ir, cr),
                      "Luau CodeGen result must match Interpreter bit-for-bit on every tick");

              interpState = ir.state;
              cgState = cr.state;
              interpRng = ir.rngState;
              cgRng = cr.rngState;
              interpTimers = ir.timers;
              cgTimers = cr.timers;

              // Also test onLateUpdate on every 5th tick
              if (tick % 5 == 4) {
                ScriptCall lateBase = base;
                lateBase.lifecycle.start = false;
                lateBase.lifecycle.started = true;
                lateBase.lifecycle.lateUpdate = true;

                ScriptCall il = lateBase;
                il.state = interpState;
                il.rngState = interpRng;
                il.timers = interpTimers;
                const ScriptResult ilr = interpHost.invokeTyped(il, world);

                ScriptCall cl = lateBase;
                cl.state = cgState;
                cl.rngState = cgRng;
                cl.timers = cgTimers;
                const ScriptResult clr = cgHost.invokeTyped(cl, world);

                require(sameResult(ilr, clr),
                        "Luau CodeGen onLateUpdate must match Interpreter bit-for-bit");
                interpState = ilr.state;
                cgState = clr.state;
              }
            }

            // onDestroy parity
            ScriptCall destroyBase = makeLuauCall(steeringSrc, is2d ? "2d" : "3d", 20);
            destroyBase.scriptId = is2d ? "steer2d" : "steer3d";
            destroyBase.lifecycle.started = true;
            destroyBase.lifecycle.destroy = true;

            ScriptCall idCall = destroyBase;
            idCall.state = interpState;
            idCall.rngState = interpRng;
            idCall.timers = interpTimers;
            const ScriptResult idRes = interpHost.invokeTyped(idCall, world);

            ScriptCall cdCall = destroyBase;
            cdCall.state = cgState;
            cdCall.rngState = cgRng;
            cdCall.timers = cgTimers;
            const ScriptResult cdRes = cgHost.invokeTyped(cdCall, world);

            require(sameResult(idRes, cdRes),
                    "Luau CodeGen onDestroy must match Interpreter bit-for-bit");
          };

          runTrace(false, world3d);
          runTrace(true, world2d);

          require(interpHost.luauCodeGenCompiledFunctions() == 0 &&
                      interpHost.luauCodeGenCodeBytes() == 0 &&
                      interpHost.luauCodeGenExecutedCalls() == 0,
                  "Interpreter host must report 0 CodeGen compilations and executions");
          require(cgHost.luauExecutionMode() == "codegen" &&
                      cgHost.luauCodeGenCompiledFunctions() > 0 &&
                      cgHost.luauCodeGenCodeBytes() > 0 && cgHost.luauCodeGenExecutedCalls() >= 50,
                  "CodeGen host must prove native compilation, code bytes, and native execution");

          // 11.3: Interrupt safepoints & near-threshold fuel under CodeGen
          {
            ScriptHost fuelHost;
            fuelHost.setLuauCodeGenEnabled(true);
            bool infHit = false;
            try {
              (void)fuelHost.invokeTyped(
                  makeLuauCall("return function() local x = 0 while true do x += 1 end end"),
                  emptyWorld, 0.25);
            } catch (const Error &err) {
              infHit = (err.code == "SCRIPT_LIMIT");
            }
            require(infHit, "CodeGen infinite loop must terminate with SCRIPT_LIMIT");

            bool pcallInfHit = false;
            try {
              (void)fuelHost.invokeTyped(
                  makeLuauCall(
                      "return function() pcall(function() local x = 0 while true do x += 1 end "
                      "end) end"),
                  emptyWorld, 0.25);
            } catch (const Error &err) {
              pcallInfHit = (err.code == "SCRIPT_LIMIT");
            }
            require(pcallInfHit,
                    "CodeGen infinite loop inside pcall must still terminate with SCRIPT_LIMIT");

            const std::string countedLoop =
                "return function(ctx) local s = 0 local n = ctx.props.n for k = 1, n do s += k end "
                "return { state = { s = s } } end";
            auto callN = [&](int n) {
              ScriptCall c = makeLuauCall(countedLoop);
              c.props["n"] = schema::OpaqueJson{std::to_string(n)};
              return c;
            };
            auto passesOneCg = [&](ScriptHost &h, int n) -> bool {
              try {
                (void)h.invokeTyped(callN(n), emptyWorld, 0.05);
                return true;
              } catch (const Error &err) {
                require(err.code == "SCRIPT_LIMIT", "CodeGen fuel limit must throw SCRIPT_LIMIT");
                return false;
              }
            };
            int lo = 100;
            int hi = 5000;
            {
              ScriptHost probe;
              probe.setLuauCodeGenEnabled(true);
              require(passesOneCg(probe, lo), "CodeGen small loop passes 1-interrupt budget");
              require(!passesOneCg(probe, hi), "CodeGen large loop trips 1-interrupt budget");
              while (lo + 1 < hi) {
                const int mid = lo + (hi - lo) / 2;
                ScriptHost stepProbe;
                stepProbe.setLuauCodeGenEnabled(true);
                if (passesOneCg(stepProbe, mid)) {
                  lo = mid;
                } else {
                  hi = mid;
                }
              }
            }
            ScriptHost warmCg;
            warmCg.setLuauCodeGenEnabled(true);
            for (int i = 0; i < 5; ++i) {
              require(passesOneCg(warmCg, lo) && warmCg.lastCallInterrupts() == 0,
                      "CodeGen near-threshold loop passes consistently on warm host");
            }
            require(warmCg.luauCodeGenExecutedCalls() >= 5,
                    "CodeGen near-threshold loop must actually execute natively");
            require(!passesOneCg(warmCg, hi) && warmCg.lastCallInterrupts() == 1,
                    "CodeGen just-over-threshold loop fails deterministically at interrupt 1");
          }

          // 11.4: Error, OOM, stack overflow, and pcall-wrapped save resource_limit under CodeGen
          {
            ScriptHost errHost;
            errHost.setLuauCodeGenEnabled(true);

            // Runtime guest error + recovery
            bool runtimeErr = false;
            try {
              (void)errHost.invokeTyped(makeLuauCall("return function() error('cg-boom') end"),
                                        emptyWorld);
            } catch (const Error &err) {
              runtimeErr = (err.code == "SCRIPT_ERROR" &&
                            std::string(err.what()).find("cg-boom") != std::string::npos);
            }
            require(runtimeErr, "CodeGen runtime error throws SCRIPT_ERROR");

            // Stack overflow + recovery
            bool stackErr = false;
            try {
              (void)errHost.invokeTyped(
                  makeLuauCall(
                      "return function() local function f(n) return f(n + 1) + 1 end return f(0) "
                      "end"),
                  emptyWorld);
            } catch (const Error &err) {
              stackErr = (err.code == "SCRIPT_ERROR" &&
                          std::string(err.what()).find("stack overflow") != std::string::npos);
            }
            require(stackErr, "CodeGen recursive stack overflow throws SCRIPT_ERROR");
            const auto afterStack = errHost.invokeTyped(
                makeLuauCall("return function() return { state = { ok = 1 } } end"), emptyWorld);
            require(Json::parse(afterStack.state.raw).at("ok") == 1 &&
                        errHost.luauCodeGenExecutedCalls() > 0,
                    "CodeGen recovers cleanly and executes natively after stack overflow");

            // 16 MiB OOM + VM reset + CodeGen re-initialization recovery
            bool oomHit = false;
            try {
              (void)errHost.invokeTyped(
                  makeLuauCall("return function() local t = {} local s = string.rep('x', 8192) "
                               "for i = 1, 10000 do t[i] = s .. tostring(i) end "
                               "return { state = { n = #t } } end"),
                  emptyWorld, 100.0);
            } catch (const Error &err) {
              oomHit = (err.code == "SCRIPT_LIMIT");
            }
            require(oomHit, "CodeGen 16 MiB OOM trips SCRIPT_LIMIT");
            const std::uint64_t callsBeforeRecovery = errHost.luauCodeGenExecutedCalls();
            const auto afterOom = errHost.invokeTyped(
                makeLuauCall("return function() return { state = { ok = 2 } } end"), emptyWorld);
            require(Json::parse(afterOom.state.raw).at("ok") == 2 &&
                        errHost.luauExecutionMode() == "codegen" &&
                        errHost.luauCodeGenCodeBytes() > 0 &&
                        errHost.luauCodeGenExecutedCalls() > callsBeforeRecovery,
                    "CodeGen re-initializes cleanly and executes natively after OOM reset");

            // pcall-wrapped save resource_limit + recovery
            const std::vector<std::string> saveAttacks = {
                "return function() pcall(function() command({ kind = 'save', slot = 's1', data = { "
                "constructor = 1 } }) end) end",
                "return function() pcall(function() command({ kind = 'save', slot = 's1', data = { "
                "big = string.rep('a', 17000) } }) end) end",
                "return function() local o = { v = 1 } for i = 1, 16 do o = { n = o } end "
                "pcall(function() command({ kind = 'save', slot = 's1', data = o }) end) end",
            };
            for (const auto &src : saveAttacks) {
              bool hitResLimit = false;
              try {
                (void)errHost.invokeTyped(makeLuauCall(src), emptyWorld);
              } catch (const Error &err) {
                hitResLimit = (err.code == "resource_limit");
              }
              require(hitResLimit,
                      "CodeGen save violation inside pcall must still throw resource_limit");
            }
            const auto afterSave = errHost.invokeTyped(
                makeLuauCall("return function() return { state = { ok = 3 } } end"), emptyWorld);
            require(Json::parse(afterSave.state.raw).at("ok") == 3,
                    "CodeGen recovers cleanly after pcall-wrapped save resource_limit");
          }

          // 11.5: Sequential thread handoff (GUI -> worker std::jthread -> GUI) under CodeGen
          {
            ScriptHost handoffHost;
            handoffHost.setLuauCodeGenEnabled(true);
            const std::string handoffSrc =
                "return function(ctx) local s = 0 for i = 1, 10 do s += i end "
                "return { state = { answer = s, tick = ctx.tick } } end";
            const std::string recSrc =
                "return function() local function f(n) return f(n + 1) + 1 end return f(0) end";
            handoffHost.validateSource(handoffSrc, "cg_handoff", ScriptLanguage::Luau);
            handoffHost.validateSource(recSrc, "cg_handoff_rec", ScriptLanguage::Luau);
            require(handoffHost.luauCodeGenCompiledFunctions() > 0,
                    "CodeGen compiles during validateSource before thread handoff");

            ScriptResult workerRes;
            bool workerOverflow = false;
            std::exception_ptr workerFailure;
            std::jthread worker([&] {
              try {
                workerRes = handoffHost.invokeTyped(makeLuauCall(handoffSrc, "3d", 7), emptyWorld);
                try {
                  (void)handoffHost.invokeTyped(makeLuauCall(recSrc), emptyWorld);
                } catch (const Error &err) {
                  workerOverflow =
                      (err.code == "SCRIPT_ERROR" &&
                       std::string(err.what()).find("stack overflow") != std::string::npos);
                }
                const ScriptResult workerRecovery =
                    handoffHost.invokeTyped(makeLuauCall(handoffSrc, "3d", 7), emptyWorld);
                require(sameResult(workerRecovery, workerRes),
                        "CodeGen worker recovery after stack overflow must match");
              } catch (...) {
                workerFailure = std::current_exception();
              }
            });
            worker.join();
            if (workerFailure) {
              std::rethrow_exception(workerFailure);
            }
            require(Json::parse(workerRes.state.raw).at("answer") == 55,
                    "CodeGen worker thread handoff produced expected result");
            require(workerOverflow,
                    "CodeGen worker thread handoff preserves stack overflow protection");

            const ScriptResult guiRes =
                handoffHost.invokeTyped(makeLuauCall(handoffSrc, "3d", 7), emptyWorld);
            require(sameResult(guiRes, workerRes),
                    "CodeGen return-to-GUI handoff matches worker result");
            require(handoffHost.luauCodeGenExecutedCalls() >= 3,
                    "CodeGen executed natively across both worker and GUI threads");
          }
        };
        luauCodeGenQualification();
      }
#endif
    }
    std::cout << "Bounded Luau, legacy-JS rejection, lifecycle, timers, query transport, "
                 "replacement admission, typed ScriptHost/JsonSave/PlayerInput passed\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
