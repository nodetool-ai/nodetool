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
void require(bool value, const char* message) { if (!value) { throw std::runtime_error(message); } }
ScriptCall makeCall(const std::string& source, std::uint64_t tick = 0) {
 ScriptCall c;
 c.dimension = "3d";
 c.entityId = "player";
 c.behaviorId = "movement";
 c.sourceDigest = "digest";
 c.source = source;
 c.tick = tick;
 c.state = schema::OpaqueJson{"{}"};
 c.rngState = 42;
 return c;
}
ScriptResult invokeEmpty(ScriptHost& host, const ScriptCall& c) {
 const ScriptWorld world(std::span<const RuntimeEntity>{});
 return host.invokeTyped(c, world);
}
bool sameResult(const ScriptResult& a, const ScriptResult& b) {
 if (a.state != b.state || a.rngState != b.rngState || a.timers != b.timers ||
     a.logs != b.logs || a.hooks != b.hooks || a.commands.size() != b.commands.size()) {
  return false;
 }
 auto cmdJson = [](const ScriptCommandVariant& v) {
  return std::visit([](const auto& c) { return schema::toJson(c); }, v);
 };
 for (std::size_t i = 0; i < a.commands.size(); ++i) {
  if (cmdJson(a.commands[i]) != cmdJson(b.commands[i])) { return false; }
 }
 return true;
}
void rejects(ScriptHost& host, const std::string& source) {
 bool failed=false; try { invokeEmpty(host, makeCall(source)); } catch(const Error& error) { failed=error.code=="SCRIPT_ERROR"||error.code=="SCRIPT_LIMIT"; }
 require(failed,"Expected bounded script failure");
}
void sequentialThreadHandoff() {
 ScriptHost host;
 const std::string source = "i=>({state:{answer:42},commands:[{kind:'score',amount:1}]})";
 host.validateSource(source, "thread-handoff");
 ScriptResult workerResult;
 std::exception_ptr failure;
 std::jthread worker([&] {
  try { workerResult = invokeEmpty(host, makeCall(source)); }
  catch (...) { failure = std::current_exception(); }
 });
 worker.join();
 if (failure) {
  try { std::rethrow_exception(failure); }
  catch (const Error& error) {
   throw std::runtime_error("Sequential ScriptHost thread handoff: " + error.code + ": " + error.what());
  }
 }
 require(Json::parse(workerResult.state.raw).at("answer") == 42,
         "Validated realm executes after sequential worker-thread handoff");
 require(sameResult(invokeEmpty(host, makeCall(source)), workerResult),
         "Worker-owned realm executes after sequential return to the main thread");
 const std::string recursiveSource = "()=>{function f(){return f();}return f();}";
 host.validateSource(recursiveSource, "thread-handoff-stack");
 bool stackLimited = false;
 try { invokeEmpty(host, makeCall(recursiveSource)); }
 catch (const Error& error) {
  stackLimited = error.code == "SCRIPT_ERROR" && std::string(error.what()).find("stack overflow") != std::string::npos;
 }
 require(stackLimited, "Sequential thread handoff preserves the configured stack limit");
 require(sameResult(invokeEmpty(host, makeCall(source)), workerResult),
         "Configured stack limit and normal execution survive thread handoff");
}
void typedScriptHostWorldAndCommands() {
 ScriptHost host;
 // 3D typed ScriptWorld + invokeTyped
 RuntimeEntity3D target3d;
 target3d.authored.id = "target3d";
 target3d.authored.name = "Beacon";
 target3d.authored.transform.position = {1.0, 2.0, 3.0};
 target3d.velocity = Vec3{4.0, 5.0, 6.0};
 target3d.grounded = true;
 RuntimeEntity3D unused3d;
 unused3d.authored.id = "unused3d";
 unused3d.authored.name = "Unused";
 std::vector<RuntimeEntity> entities3d{target3d, unused3d};
 const ScriptWorld world3d{std::span<const RuntimeEntity>(entities3d)};
 require(world3d.findTyped("target3d") != nullptr, "Typed ScriptWorld finds registered 3D entity");
 require(world3d.findTyped("missing") == nullptr, "Typed ScriptWorld returns nullptr for missing ID");

 ScriptCall call3d;
 call3d.dimension = "3d";
 call3d.entityId = "player";
 call3d.behaviorId = "ctrl";
 call3d.scriptId = "ctrl_script";
 call3d.sourceDigest = "digest3d";
 call3d.tick = 5;
 call3d.rngState = 12345;
 call3d.camera.valid = true;
 call3d.camera.position = {0.0, 2.0, 5.0};
 call3d.camera.target = {0.0, 0.0, 0.0};
 call3d.camera.fov = 75.0;
 call3d.props["speed"] = schema::OpaqueJson{"4.5"};
 SpatialQueryResult qr;
 qr.queryId = "q1";
 qr.ownerId = "player";
 qr.hit = true;
 qr.entityId = "target3d";
 qr.distance = 3.5;
 call3d.queryResults.push_back(qr);
 call3d.input = movementInputTyped({{"right", true}, {"forward", true}, {"jump", true}}, false);
 call3d.source =
     "i => {"
     "  const t = i.world.get('target3d');"
     "  const miss = i.world.get('missing');"
     "  log('tick', i.tick);"
     "  return {"
     "    state: {"
     "      targetName: t.name,"
     "      grounded: t.grounded,"
     "      vx: t.velocity[0],"
     "      missNull: miss === null,"
     "      fov: i.camera.fov,"
     "      speed: i.props.speed,"
     "      jump: i.input.jump,"
     "      moveX: i.input.move[0],"
     "      moveZ: i.input.move[2],"
     "      qHit: i.queryResults[0].hit,"
     "      r: Math.random()"
     "    },"
     "    commands: ["
     "      {kind: 'score', amount: 5},"
     "      {kind: 'setPosition', position: [7, 8, 9]},"
     "      {kind: 'save', scope: 'progress', slot: 'slot_1', data: {level: 2}}"
     "    ]"
     "  };"
     "}";

 const ScriptResult res3d = host.invokeTyped(call3d, world3d);
 const Json state3d = Json::parse(res3d.state.raw);
 require(state3d.at("targetName") == "Beacon", "Typed 3D world.get returns entity name");
 require(state3d.at("grounded") == true, "Typed 3D world.get returns grounded flag");
 require(state3d.at("vx") == 4.0, "Typed 3D world.get returns velocity");
 require(state3d.at("missNull") == true, "Typed 3D world.get returns null for unknown ID");
 require(state3d.at("fov") == 75.0, "Typed 3D camera forwarded to script");
 require(state3d.at("speed") == 4.5, "Typed 3D props forwarded to script");
 require(state3d.at("jump") == true && state3d.at("moveX") == 1.0 && state3d.at("moveZ") == -1.0,
         "Typed 3D movement input forwarded to script");
 require(state3d.at("qHit") == true, "Typed 3D queryResults forwarded to script");
 require(res3d.logs.size() == 1 && res3d.logs[0] == "[\"tick\",5]", "Typed 3D logs decoded");
 require(res3d.rngState != call3d.rngState, "Typed 3D RNG state advanced");
 const ScriptResult res3dRepeat = host.invokeTyped(call3d, world3d);
 require(res3dRepeat.rngState == res3d.rngState && res3dRepeat.state == res3d.state,
         "Typed 3D invocation is deterministic");
 require(res3d.commands.size() == 3, "Typed 3D command count");
 {
  const auto* cmd0 = std::get_if<schema::NativeGameScriptCommand>(&res3d.commands[0]);
  require(cmd0 != nullptr, "3D command 0 is NativeGameScriptCommand");
  const auto* score = std::get_if<schema::NativeGameScriptCommandScore>(cmd0);
  require(score != nullptr && score->amount == 5.0, "3D score command decoded");
  const auto* cmd1 = std::get_if<schema::NativeGameScriptCommand>(&res3d.commands[1]);
  require(cmd1 != nullptr, "3D command 1 is NativeGameScriptCommand");
  const auto* setPos = std::get_if<schema::NativeGameScriptCommandSetPosition>(cmd1);
  require(setPos != nullptr && setPos->position == std::array<double, 3>{7.0, 8.0, 9.0},
          "3D setPosition command decoded");
  const auto* cmd2 = std::get_if<schema::NativeGameScriptCommand>(&res3d.commands[2]);
  require(cmd2 != nullptr, "3D command 2 is NativeGameScriptCommand");
  const auto* saveCmd = std::get_if<schema::NativeSaveCommand>(cmd2);
  require(saveCmd != nullptr && saveCmd->scope == schema::NativeSaveScope::Progress && saveCmd->slot == "slot_1",
          "3D save command decoded");
 }

 // 2D typed ScriptWorld + lifecycle + timers + commands
 RuntimeEntity2D hero2d;
 hero2d.authored.id = "hero2d";
 hero2d.authored.name = "Runner";
 hero2d.authored.transform.x = 3.0;
 hero2d.authored.transform.y = 4.0;
 hero2d.animation = "run";
 std::vector<RuntimeEntity> entities2d{hero2d};
 const ScriptWorld world2d{std::span<const RuntimeEntity>(entities2d)};

 ScriptCall call2d;
 call2d.dimension = "2d";
 call2d.entityId = "hero2d";
 call2d.behaviorId = "move2d";
 call2d.scriptId = "move2d_script";
 call2d.tick = 0;
 call2d.lifecycle.start = true;
 call2d.lifecycle.sceneEnter = true;
 ContactEvent trigger;
 trigger.a = "hero2d";
 trigger.b = "gate";
 trigger.sensor = true;
 trigger.phase = "enter";
 call2d.lifecycle.contacts.push_back(trigger);
 call2d.events.push_back(schema::OpaqueJson{"{\"name\":\"ping\"}"});
 call2d.input = movementInputTyped({{"left", true}, {"forward", true}}, true);
 call2d.source =
     "({"
     "  onStart(i) {"
     "    const h = i.world.get('hero2d');"
     "    i.state.calls = ['start:' + h.name + ':' + h.animation];"
     "    after(2, 'alarm');"
     "    every(3, 'pulse');"
     "  },"
     "  onSceneEnter(i) { i.state.calls.push('scene'); },"
     "  onTriggerEnter(i) { i.state.calls.push('trigger:' + i.contact.b); },"
     "  onEvent(i) { i.state.calls.push('event:' + i.event.name); },"
     "  alarm(i) { i.state.calls.push('alarm'); },"
     "  pulse(i) { i.state.calls.push('pulse'); },"
     "  onFixedUpdate(i) { command({kind: 'setVelocity', velocity: {x: i.input.move.x * 10, y: i.input.move.y * 5}}); },"
     "  onUpdate(i) { i.state.calls.push('update'); },"
     "  onDestroy(i) { i.state.calls.push('destroy'); }"
     "})";

 const ScriptResult res2d0 = host.invokeTyped(call2d, world2d);
 require(res2d0.hooks == std::vector<std::string>{"onStart", "onSceneEnter", "onTriggerEnter", "onEvent", "onFixedUpdate", "onUpdate"},
         "Typed 2D lifecycle hooks order");
 require(res2d0.timers.size() == 2, "Typed 2D timers scheduled");
 require(res2d0.timers[0].name == "alarm" && res2d0.timers[0].at == 2 && !res2d0.timers[0].every.has_value(),
         "One-shot timer decoded");
 require(res2d0.timers[1].name == "pulse" && res2d0.timers[1].at == 3 && res2d0.timers[1].every == 3,
         "Repeating timer decoded");
 require(res2d0.commands.size() == 1, "Typed 2D command count");
 {
  const auto* cmd2d = std::get_if<schema::NativeGame2dScriptCommand>(&res2d0.commands[0]);
  require(cmd2d != nullptr, "2D command is NativeGame2dScriptCommand");
  const auto* vel = std::get_if<schema::NativeGame2dScriptCommandSetVelocity>(cmd2d);
  require(vel != nullptr && vel->velocity.x == -10.0 && vel->velocity.y == 5.0,
          "2D setVelocity command decoded");
 }
 const Json state2d0 = Json::parse(res2d0.state.raw);
 require(state2d0.at("calls") == Json::array({"start:Runner:run", "scene", "trigger:gate", "event:ping", "update"}),
         "Typed 2D state and world.get values");

 // Advance to tick 2: alarm fires, pulse remains
 call2d.tick = 2;
 call2d.state = res2d0.state;
 call2d.timers = res2d0.timers;
 call2d.lifecycle = ScriptLifecycle{};
 call2d.lifecycle.started = true;
 call2d.events.clear();
 const ScriptResult res2d2 = host.invokeTyped(call2d, world2d);
 require(res2d2.hooks == std::vector<std::string>{"alarm", "onFixedUpdate", "onUpdate"},
         "Typed 2D timer hook fired at tick 2");
 require(res2d2.timers.size() == 1 && res2d2.timers[0].name == "pulse" && res2d2.timers[0].at == 3,
         "Remaining repeating timer preserved");

 // Destroy lifecycle
 call2d.state = res2d2.state;
 call2d.lifecycle = ScriptLifecycle{};
 call2d.lifecycle.destroy = true;
 const ScriptResult res2dDestroy = host.invokeTyped(call2d, world2d);
 require(res2dDestroy.hooks == std::vector<std::string>{"onDestroy"}, "Typed 2D onDestroy isolated");

 // onLateUpdate lifecycle isolation & validation
 {
  ScriptCall lateCall = makeCall(
      "({"
      "  onStart(i) { i.state.seen = (i.state.seen || []).concat(['start']); after(1, 'alarm'); },"
      "  alarm(i) { i.state.seen = (i.state.seen || []).concat(['alarm']); },"
      "  onFixedUpdate(i) { i.state.seen = (i.state.seen || []).concat(['fixed']); },"
      "  onUpdate(i) { i.state.seen = (i.state.seen || []).concat(['update']); },"
      "  onLateUpdate(i) { i.state.seen = (i.state.seen || []).concat(['late']); command({kind: 'score', amount: 3}); },"
      "  onDestroy(i) { i.state.seen = (i.state.seen || []).concat(['destroy']); }"
      "})",
      0);
  lateCall.lifecycle.start = true;
  const ScriptResult preRes = host.invokeTyped(lateCall, world3d);
  require(preRes.hooks == std::vector<std::string>{"onStart", "onFixedUpdate", "onUpdate"},
          "Normal tick skips onLateUpdate");

  lateCall.tick = 1;
  lateCall.state = preRes.state;
  lateCall.timers = preRes.timers; // alarm is due at tick 1, must NOT run during lateUpdate
  lateCall.lifecycle = ScriptLifecycle{};
  lateCall.lifecycle.lateUpdate = true;
  const ScriptResult lateRes = host.invokeTyped(lateCall, world3d);
  require(lateRes.hooks == std::vector<std::string>{"onLateUpdate"},
          "lateUpdate invokes ONLY onLateUpdate and skips onUpdate/onFixedUpdate/timers");
  require(Json::parse(lateRes.state.raw).at("seen") == Json::array({"start", "fixed", "update", "late"}),
          "onLateUpdate preserves and updates behavior state");
  require(lateRes.timers.size() == 1 && lateRes.timers[0].name == "alarm",
          "onLateUpdate leaves pending timers untouched");
  require(lateRes.commands.size() == 1, "onLateUpdate emits commands");

  // Plain function behaviors must not run during lateUpdate
  ScriptCall fnLate = makeCall("i => ({state: {ran: true}})", 0);
  fnLate.lifecycle.lateUpdate = true;
  const ScriptResult fnLateRes = host.invokeTyped(fnLate, world3d);
  require(fnLateRes.hooks.empty() && fnLateRes.state.raw == "{}",
          "Plain function behavior does not execute during lateUpdate");

  // Non-function onLateUpdate rejected in both validateSource and invokeTyped
  bool validateRejected = false;
  try { host.validateSource("({onLateUpdate: 123})", "bad_late"); }
  catch (const Error& err) { validateRejected = err.code == "SCRIPT_ERROR"; }
  require(validateRejected, "validateSource rejects non-function onLateUpdate");

  ScriptCall badLate = makeCall("({onLateUpdate: 'not-a-fn'})", 0);
  badLate.lifecycle.lateUpdate = true;
  bool invokeRejected = false;
  try { host.invokeTyped(badLate, world3d); }
  catch (const Error& err) { invokeRejected = err.code == "SCRIPT_ERROR"; }
  require(invokeRejected, "invokeTyped rejects non-function onLateUpdate");
 }

 // Error handling in invokeTyped
 ScriptCall badCmd = call3d;
 badCmd.source = "() => ({commands: [{kind: 'setPosition', position: [1, 2]}]})";
 bool rejectedBadCmd = false;
 try { host.invokeTyped(badCmd, world3d); }
 catch (const Error& err) { rejectedBadCmd = err.code == "SCRIPT_ERROR" && err.hasDetails(); }
 require(rejectedBadCmd, "invokeTyped rejects invalid 3D command with details");

 ScriptCall badSave = call3d;
 badSave.source = "() => ({commands: [{kind: 'save', scope: 'progress', slot: 's1', data: {constructor: 1}}]})";
 bool rejectedBadSave = false;
 try { host.invokeTyped(badSave, world3d); }
 catch (const Error& err) { rejectedBadSave = err.code == "resource_limit"; }
 require(rejectedBadSave, "invokeTyped enforces save data validation");

 ScriptCall badDim = call3d;
 badDim.dimension = "4d";
 badDim.source = "() => ({state: {}})";
 bool rejectedBadDim = false;
 try { host.invokeTyped(badDim, world3d); }
 catch (const Error& err) { rejectedBadDim = err.code == "SCRIPT_ERROR"; }
 require(rejectedBadDim, "invokeTyped rejects unsupported dimension");

 ScriptCall guestThrow = call3d;
 guestThrow.source = "() => { throw Error('typed boom'); }";
 bool threwGuest = false;
 try { host.invokeTyped(guestThrow, world3d); }
 catch (const Error& err) { threwGuest = err.code == "SCRIPT_ERROR" && err.hasDetails(); }
 require(threwGuest, "invokeTyped reports guest exception");
 require(host.invokeTyped(call3d, world3d).rngState == res3d.rngState,
         "ScriptHost recovers after invokeTyped guest error");
}

void typedJsonSaveAndMovementInput() {
 // Typed validateSaveSlot overloads (string_view, std::string, string literal, and legacy Json)
 validateSaveSlot(std::string_view{"progress"}, std::string_view{"slot_1-A"});
 validateSaveSlot(std::string{"settings"}, std::string{"main"});
 validateSaveSlot("progress", "autosave");
 validateSaveSlot(Json("progress"), Json("legacy_slot"));

 const auto expectSaveErr = [](auto fn, const char* expectedCode, const char* msg) {
  bool failed = false;
  try { fn(); } catch (const Error& err) { failed = err.code == expectedCode; }
  require(failed, msg);
 };
 expectSaveErr([] { validateSaveSlot("invalid", "slot1"); }, "validation_error", "Reject invalid save scope");
 expectSaveErr([] { validateSaveSlot("progress", ""); }, "validation_error", "Reject empty save slot");
 expectSaveErr([] { validateSaveSlot("progress", std::string(33, 'a')); }, "validation_error", "Reject >32 char save slot");
 expectSaveErr([] { validateSaveSlot("progress", "bad/slot"); }, "validation_error", "Reject non-alnum save slot");

 // Typed validateSaveData(OpaqueJson)
 validateSaveData(schema::OpaqueJson{"{\"level\":3,\"items\":[\"key\"]}"});
 expectSaveErr([] { validateSaveData(schema::OpaqueJson{"[1,2,3]"}); }, "resource_limit", "Reject non-object OpaqueJson save data");
 expectSaveErr([] { validateSaveData(schema::OpaqueJson{""}); }, "resource_limit", "Reject empty OpaqueJson save data");
 expectSaveErr([] { validateSaveData(schema::OpaqueJson{"{\"prototype\":1}"}); }, "resource_limit", "Reject forbidden key in OpaqueJson save data");
 expectSaveErr([] { validateSaveData(schema::OpaqueJson{"{invalid"}); }, "validation_error", "Reject malformed OpaqueJson save data");

 // Typed validateLoadedSaves(span<const LoadedSaveEntry>)
 std::vector<LoadedSaveEntry> validLoaded{
     LoadedSaveEntry{"progress", "slot_1", schema::OpaqueJson{"{\"hp\":100}"}},
     LoadedSaveEntry{"settings", "audio", schema::OpaqueJson{"null"}},
 };
 validateLoadedSaves(validLoaded);
 std::vector<LoadedSaveEntry> tooManyLoaded = validLoaded;
 tooManyLoaded.push_back(LoadedSaveEntry{"progress", "slot_2", schema::OpaqueJson{"{}"}});
 expectSaveErr([&] { validateLoadedSaves(tooManyLoaded); }, "resource_limit", "Reject >2 LoadedSaveEntry items");
 std::vector<LoadedSaveEntry> badSlotLoaded{LoadedSaveEntry{"progress", "bad slot", schema::OpaqueJson{"{}"}}};
 expectSaveErr([&] { validateLoadedSaves(badSlotLoaded); }, "validation_error", "Reject invalid slot in LoadedSaveEntry");
 std::vector<LoadedSaveEntry> badDataLoaded{LoadedSaveEntry{"progress", "slot_1", schema::OpaqueJson{"{\"constructor\":true}"}}};
 expectSaveErr([&] { validateLoadedSaves(badDataLoaded); }, "resource_limit", "Reject forbidden key in LoadedSaveEntry");

 // movementInputTyped (3D and 2D)
 const TickInput in3d = movementInputTyped({{"right", true}, {"forward", true}, {"jump", true}}, false);
 require(in3d.jump && in3d.actions.at("right") && in3d.move.has_value(), "movementInputTyped 3D flags");
 require(std::get<Vec3>(*in3d.move) == Vec3{1.0, 0.0, -1.0}, "movementInputTyped 3D vector");
 const TickInput in2d = movementInputTyped({{"left", true}, {"forward", true}, {"jump", false}}, true);
 require(!in2d.jump && in2d.move.has_value(), "movementInputTyped 2D flags");
 const auto& vec2d = std::get<schema::NativeGame2dVector>(*in2d.move);
 require(vec2d.x == -1.0 && vec2d.y == 1.0, "movementInputTyped 2D vector");
 const TickInput cancelled = movementInputTyped({{"left", true}, {"right", true}, {"forward", true}, {"backward", true}}, true);
 const auto& cancelledVec = std::get<schema::NativeGame2dVector>(*cancelled.move);
 require(cancelledVec.x == 0.0 && cancelledVec.y == 0.0, "movementInputTyped opposing directions cancel");
}

void directJsValueBridgeAndDeterministicBudgets() {
 // 1. Empty state fast-path and special state values
 {
  ScriptHost host;
  ScriptCall emptyObj = makeCall("i => ({commands: [{kind: 'score', amount: 1}]})");
  emptyObj.state = schema::OpaqueJson{"{}"};
  const ScriptResult r1 = invokeEmpty(host, emptyObj);
  require(r1.state.raw == "{}" && r1.state.isEmptyObject(), "Empty state fast-path preserves {}");

  ScriptCall emptyRaw = makeCall("i => ({state: {ok: typeof i.state === 'object' && Object.keys(i.state).length === 0}})");
  emptyRaw.state = schema::OpaqueJson{""};
  require(Json::parse(invokeEmpty(host, emptyRaw).state.raw).at("ok") == true,
          "Empty OpaqueJson state materializes as empty object");

  ScriptCall nullState = makeCall("i => ({commands: []})");
  nullState.state = schema::OpaqueJson{"null"};
  require(invokeEmpty(host, nullState).state.raw == "null", "Null state round-trips verbatim");

  ScriptCall specialState = makeCall(
      "() => ({state: {negZero: -0, quote: 'a\"b\\\\c\\n\\t\\x01', nested: [1, true, null, {k: 'v'}], "
      "custom: {toJSON() { return {serialized: 7}; }}}})");
  const Json parsedSpecial = Json::parse(invokeEmpty(host, specialState).state.raw);
  require(parsedSpecial.at("negZero") == 0 &&
              parsedSpecial.at("quote") == std::string("a\"b\\c\n\t\x01") &&
              parsedSpecial.at("custom").at("serialized") == 7,
          "Direct state serializer handles escapes, -0, and toJSON");

  rejects(host, "() => ({state: {a: undefined}})");
  rejects(host, "() => ({state: {a: Infinity}})");
  rejects(host, "() => ({state: {a: -Infinity}})");
  rejects(host, "() => ({state: {a: 1n}})");
  rejects(host, "() => ({state: {a: Symbol('x')}})");
  rejects(host, "() => { const a = []; a.push(a); return {state: a}; }");
  rejects(host, "() => ({state: {get spin() { while (true) {} }}})");
 }

 // 2. world.get frozen parity and omittedFields_ parity (3D & 2D)
 {
  ScriptHost host;
  RuntimeEntity3D rich3d;
  rich3d.authored.id = "rich3d";
  rich3d.authored.name = "Turret";
  rich3d.authored.parentId = "root";
  rich3d.authored.transform.position = {1.5, 2.5, -3.5};
  rich3d.authored.transform.rotation = {0.0, 0.0, 0.0, 1.0};
  rich3d.authored.transform.scale = {2.0, 2.0, 2.0};
  rich3d.authored.omittedFields_.reset();
  rich3d.authored.omittedFields_.set(2); // omit prefabOverrides
  rich3d.authored.omittedFields_.set(5); // omit assetIds
  schema::NativeGameBody body;
  body.type = schema::NativeGameBodyType::Dynamic;
  body.mass = 4.5;
  body.velocity = {0.5, -1.0, 2.0};
  rich3d.authored.body = body;
  schema::NativeGameColliderOption0 col;
  col.shape = schema::NativeGameColliderOption0Shape::Box;
  col.halfExtents = {1.0, 2.0, 3.0};
  col.sensor = true;
  rich3d.authored.collider = col;
  schema::NativeGameGameplay gp;
  gp.health = 85.0;
  gp.scoreValue = 10.0;
  gp.collectible = false;
  gp.lifetimeTicks = 120;
  rich3d.authored.gameplay = gp;
  schema::NativeGameVisualPrimitive vis;
  vis.kind = "primitive";
  vis.shape = schema::NativeGameVisualPrimitiveShape::Sphere;
  vis.color = {1.0, 0.25, 0.5, 1.0};
  vis.size = {1.0, 1.0, 1.0};
  schema::NativeGameMaterial3D mat;
  mat.color = "#ff00aa";
  mat.metalness = 0.2;
  mat.roughness = 0.6;
  mat.emissive = "#110022";
  vis.material = mat;
  vis.castShadow = true;
  rich3d.authored.visual = vis;
  rich3d.authored.props["nested"] = schema::OpaqueJson{R"({"arr":[1,2],"flag":true})"};
  rich3d.spawnTick = 7;
  rich3d.runtimeAge = 42;
  rich3d.velocity = Vec3{3.0, 4.0, 5.0};
  rich3d.grounded = false;
  schema::NativeGame3dVisualOverride vo3;
  vo3.rotation = {0.0, 0.70710678, 0.0, 0.70710678};
  rich3d.visualOverride = vo3;

  std::vector<RuntimeEntity> ents3d{rich3d};
  const ScriptWorld w3d{std::span<const RuntimeEntity>(ents3d)};
  ScriptCall c3d = makeCall(
      "i => {"
      "  'use strict';"
      "  const e = i.world.get('rich3d');"
      "  const throwsTypeError = fn => { try { fn(); return false; } catch (err) { return err instanceof TypeError; } };"
      "  const frozenChecks = ["
      "    Object.isFrozen(e),"
      "    Object.isFrozen(e.transform),"
      "    Object.isFrozen(e.transform.position),"
      "    Object.isFrozen(e.velocity),"
      "    Object.isFrozen(e.props),"
      "    Object.isFrozen(e.props.nested),"
      "    Object.isFrozen(e.props.nested.arr),"
      "    !('prefabOverrides' in e),"
      "    !('assetIds' in e),"
      "    throwsTypeError(() => { e.name = 'hack'; }),"
      "    throwsTypeError(() => { e.transform.position[0] = 99; }),"
      "    throwsTypeError(() => { e.transform.position.push(1); }),"
      "    throwsTypeError(() => { e.props.nested.flag = false; }),"
      "    throwsTypeError(() => { e.props.nested.arr.push(3); })"
      "  ];"
      "  return {state: {allFrozen: frozenChecks.every(Boolean), entity: e}};"
      "}");
  const Json res3d = Json::parse(host.invokeTyped(c3d, w3d).state.raw);
  require(res3d.at("allFrozen") == true, "3D world.get returns deeply frozen entity respecting omittedFields_");
  require(res3d.at("entity") == boundary::runtimeEntityToJson(RuntimeEntity{rich3d}),
          "3D world.get direct JSValue matches runtimeEntityToJson exactly");

  RuntimeEntity2D rich2d;
  rich2d.authored.id = "rich2d";
  rich2d.authored.name = "Sprinter";
  rich2d.authored.transform.x = 12.0;
  rich2d.authored.transform.y = -4.0;
  rich2d.authored.omittedFields_.reset();
  rich2d.authored.omittedFields_.set(2); // omit prefabOverrides
  schema::NativeGame2dEntityBody2d b2d;
  b2d.type = schema::NativeGame2dEntityBody2dType::Kinematic;
  b2d.velocity.x = 2.0;
  b2d.velocity.y = -1.0;
  b2d.gravityScale = 0.5;
  rich2d.authored.body2d = b2d;
  schema::NativeGame2dEntityCollider2d col2d;
  col2d.width = 1.5;
  col2d.height = 2.5;
  col2d.oneWay = true;
  rich2d.authored.collider2d = col2d;
  rich2d.authored.props["meta"] = schema::OpaqueJson{R"({"tags":["hero"]})"};
  rich2d.spawnTick = 3;
  rich2d.runtimeAge = 9;
  rich2d.velocity = schema::NativeGame2dVector{5.0, -2.0};
  rich2d.touching = schema::NativeFrameEntity2DTouching{false, true, false, true};
  schema::NativeGame2dVisualOverride vo2;
  vo2.tint = "#aabbcc";
  vo2.opacity = 0.8;
  vo2.flipX = true;
  rich2d.visualOverride = vo2;
  rich2d.animation = "dash";
  rich2d.animationTick = 11;

  std::vector<RuntimeEntity> ents2d{rich2d};
  const ScriptWorld w2d{std::span<const RuntimeEntity>(ents2d)};
  ScriptCall c2d = makeCall(
      "i => {"
      "  const e = i.world.get('rich2d');"
      "  const frozen = Object.isFrozen(e) && Object.isFrozen(e.touching) && "
      "    Object.isFrozen(e.props.meta) && Object.isFrozen(e.props.meta.tags) && !('prefabOverrides' in e);"
      "  return {state: {frozen, entity: e}};"
      "}");
  c2d.dimension = "2d";
  const Json res2d = Json::parse(host.invokeTyped(c2d, w2d).state.raw);
  require(res2d.at("frozen") == true, "2D world.get returns deeply frozen entity respecting omittedFields_");
  require(res2d.at("entity") == boundary::runtimeEntityToJson(RuntimeEntity{rich2d}),
          "2D world.get direct JSValue matches runtimeEntityToJson exactly");
 }

 // 3. Direct native command validation & dimension enforcement
 {
  ScriptHost host;
  ScriptCall ok3d = makeCall(
      "i => {"
      "  i.world.query({queryId: 'ray1', origin: [0, 1, 0], direction: [0, -1, 0], maxDistance: 50});"
      "  return {commands: ["
      "    {kind: 'despawn', entityId: undefined},"
      "    {kind: 'move', direction: [1, 0, 0], jump: true},"
      "    {kind: 'emit', name: 'ping', data: {count: 3}},"
      "    {kind: 'audio', assetId: 'bang', volume: 0.5, loop: true},"
      "    {kind: 'ui', id: 'hud1', text: 'HP', value: 80, max: 100, visible: true},"
      "    {kind: 'emitParticles', emitter: 'spark', count: 4},"
      "    {kind: 'setVisual', rotation: [0, 0, 0, 1]},"
      "    {kind: 'spawn', entity: {id: 'sp1', gameplay: {lifetimeTicks: 5}}}"
      "  ]};"
      "}");
  const ScriptResult r3 = invokeEmpty(host, ok3d);
  require(r3.commands.size() == 9, "Direct 3D command sink decodes all valid commands");

  const auto expectCmdError = [&](const std::string& dim, const std::string& src, const char* expectedCode, const char* msg) {
   ScriptCall c = makeCall(src);
   c.dimension = dim;
   bool matched = false;
   try { invokeEmpty(host, c); }
   catch (const Error& err) { matched = (err.code == expectedCode) && err.hasDetails(); }
   require(matched, msg);
  };
  expectCmdError("3d", "() => ({commands: [{kind: 'score', amount: 1, extra: true}]})", "SCRIPT_ERROR", "Reject extra key on command");
  expectCmdError("3d", "() => ({commands: [{kind: 'audio', assetId: 'bang', volume: 1.5}]})", "SCRIPT_ERROR", "Reject out-of-range volume");
  expectCmdError("3d", "() => ({commands: [{kind: 'query', queryId: 'q', origin: [0,0,0], direction: [1,0,0], maxDistance: 0}]})", "SCRIPT_ERROR", "Reject non-positive maxDistance");
  expectCmdError("3d", "() => ({commands: [{kind: 'transition', sceneId: '-bad'}]})", "SCRIPT_ERROR", "Reject invalid identifier pattern");
  expectCmdError("3d", "() => ({commands: [{kind: 'playAnimation', clip: 'run'}]})", "SCRIPT_ERROR", "Reject 2D-only command in 3D");
  expectCmdError("2d", "() => ({commands: [{kind: 'applyImpulse', impulse: [1, 0, 0]}]})", "SCRIPT_ERROR", "Reject 3D-only command in 2D");
  expectCmdError("2d", "() => ({commands: [{kind: 'ui', id: 'x'}]})", "SCRIPT_ERROR", "Reject 3D ui command in 2D");
  expectCmdError("3d", "() => ({commands: [{kind: 'save', slot: 's1', data: {}, extra: 1}]})", "SCRIPT_ERROR", "Reject extra key on save command");
  expectCmdError("3d", "() => { try { command({kind: 'save', slot: 's1', data: {constructor: 1}}); } catch (e) {} return {}; }",
                 "resource_limit", "Save resource_limit cannot be swallowed by guest try/catch");

  // Save depth > 16 rejected with resource_limit
  expectCmdError("3d",
                 "() => { let o = {v: 1}; for (let i = 0; i < 16; ++i) o = {n: o}; "
                 "return {commands: [{kind: 'save', slot: 'deep', data: o}]}; }",
                 "resource_limit", "Save data nesting > 16 rejected with resource_limit");
 }

 // 4. Deterministic interrupt-handler op-count budgets (repeatability & TickBudgetScope)
 {
  require(ScriptHost::interruptBudgetForMs(0.05) == 1, "Fractional 0.05ms maps to 1 interrupt");
  require(ScriptHost::interruptBudgetForMs(0.5) == 10, "Fractional 0.5ms maps to 10 interrupts");
  require(ScriptHost::interruptBudgetForMs(1.0) == 20, "1ms maps to 20 interrupts");
  require(ScriptHost::interruptBudgetForMs(20.0) == 400, "20ms maps to 400 interrupts");

  const std::string loopSrc =
      "() => { let s = 0; for (let k = 0; k < 250000; ++k) { s = (s + k) | 0; } return {state: {s}}; }";
  const ScriptWorld emptyWorld(std::span<const RuntimeEntity>{});

  // Two independent hosts fail at the exact same interrupt count under tight 0.5ms budget.
  ScriptHost hostA;
  ScriptHost hostB;
  bool limitedA = false, limitedB = false;
  try { hostA.invokeTyped(makeCall(loopSrc), emptyWorld, 0.5); }
  catch (const Error& err) { limitedA = err.code == "SCRIPT_LIMIT"; }
  try { hostB.invokeTyped(makeCall(loopSrc), emptyWorld, 0.5); }
  catch (const Error& err) { limitedB = err.code == "SCRIPT_LIMIT"; }
  require(limitedA && limitedB, "Tight op-count budget deterministically rejects heavy loop");
  require(hostA.lastCallInterrupts() == 10 && hostB.lastCallInterrupts() == 10,
          "Independent hosts trip SCRIPT_LIMIT at the exact same interrupt count");

  // With generous 5.0ms budget (100 interrupts), both hosts succeed with identical interrupt counts.
  const ScriptResult okA = hostA.invokeTyped(makeCall(loopSrc), emptyWorld, 5.0);
  const ScriptResult okB = hostB.invokeTyped(makeCall(loopSrc), emptyWorld, 5.0);
  require(okA.state == okB.state && hostA.lastCallInterrupts() > 0 &&
              hostA.lastCallInterrupts() == hostB.lastCallInterrupts(),
          "Deterministic op-count consumption matches across independent hosts");

  // TickBudgetScope accumulates interrupts across multiple calls and trips deterministically.
  const std::string medLoop =
      "() => { let s = 0; for (let k = 0; k < 40000; ++k) { s = (s + k) | 0; } return {state: {s}}; }";
  ScriptHost scopedHost;
  {
   ScriptHost::TickBudgetScope scope(scopedHost, 20);
   (void)scopedHost.invokeTyped(makeCall(medLoop), emptyWorld, 5.0);
   const std::uint64_t afterFirst = scope.consumedInterrupts();
   require(afterFirst > 0 && afterFirst < 20, "First call consumes part of tick interrupt budget");
   bool tickBudgetTripped = false;
   try {
    for (int iter = 0; iter < 5; ++iter) {
     (void)scopedHost.invokeTyped(makeCall(medLoop), emptyWorld, 5.0);
    }
   } catch (const Error& err) {
    tickBudgetTripped = (err.code == "SCRIPT_LIMIT") &&
                        std::string(err.what()).find("Total script phase budget exceeded") != std::string::npos;
   }
   require(tickBudgetTripped, "Cumulative TickBudgetScope deterministically rejects excess total work");
  }
  require(!scopedHost.watchdogTriggered(), "Deterministic op-count budget does not trigger fatal watchdog");
 }
}

void hardeningRegressionsR3AndR9() {
 const ScriptWorld emptyWorld(std::span<const RuntimeEntity>{});

 // R9: Wrapper breakout attempts must be rejected as syntax errors in both validateSource and invokeTyped.
 {
  ScriptHost host;
  const std::vector<std::string> breakouts = {
      "0); }); let n=0; (function(){ return ({})",
      "0); }); let n=0; (function(){ return ({onUpdate(i){i.state.n=++n;}})",
      "0)); let n=0; ((() => ({state:{n:++n}}))",
      "0), (() => { let n=0; return () => () => ({state:{n:++n}}); })(",
      "0); let n=0; (1",
  };
  for (const auto& src : breakouts) {
   bool validateFailed = false;
   try { host.validateSource(src, "breakout"); }
   catch (const Error& err) { validateFailed = (err.code == "SCRIPT_ERROR"); }
   require(validateFailed, "R9: validateSource must reject wrapper breakout syntax");

   bool invokeFailed = false;
   try { host.invokeTyped(makeCall(src), emptyWorld); }
   catch (const Error& err) { invokeFailed = (err.code == "SCRIPT_ERROR"); }
   require(invokeFailed, "R9: invokeTyped must reject wrapper breakout syntax");
  }

  // R9: Factory must not expose `arguments.callee` or writable properties across calls.
  bool calleeFailed = false;
  try {
   (void)host.invokeTyped(
       makeCall("() => { arguments.callee.n = (arguments.callee.n || 0) + 1; return {state: {n: arguments.callee.n}}; }"),
       emptyWorld);
  } catch (const Error& err) {
   calleeFailed = (err.code == "SCRIPT_ERROR");
  }
  require(calleeFailed, "R9: arguments.callee.n on factory arrow wrapper must fail");

  // Even inside a regular function expression returned by the factory, each call creates a fresh closure.
  const ScriptCall fnCalleeCall = makeCall(
      "(function () { arguments.callee.n = (arguments.callee.n || 0) + 1; return {state: {n: arguments.callee.n}}; })");
  const ScriptResult fc1 = host.invokeTyped(fnCalleeCall, emptyWorld);
  const ScriptResult fc2 = host.invokeTyped(fnCalleeCall, emptyWorld);
  require(Json::parse(fc1.state.raw).at("n") == 1 && Json::parse(fc2.state.raw).at("n") == 1,
          "R9: Inner function arguments.callee cannot persist state across calls");
 }

 // R3: QuickJS interrupt_counter resets deterministically before every call, so near-budget
 // scripts produce identical pass/fail outcomes across repeated calls and realm resets.
 {
  const std::string countedLoop =
      "i => { let s = 0; const n = i.props.n; for (let k = 0; k < n; ++k) { s = (s + k) | 0; } return {state: {s}}; }";
  auto callWithN = [&](int n) {
   ScriptCall c = makeCall(countedLoop);
   c.props["n"] = schema::OpaqueJson{std::to_string(n)};
   return c;
  };
  auto succeedsUnderOneInterrupt = [&](ScriptHost& h, int n) -> bool {
   try {
    (void)h.invokeTyped(callWithN(n), emptyWorld, 0.05); // 1 interrupt budget
    return true;
   } catch (const Error& err) {
    require(err.code == "SCRIPT_LIMIT", "R3: Expected SCRIPT_LIMIT on budget exhaustion");
    return false;
   }
  };

  // Binary search the exact 1-interrupt pass/fail threshold on a fresh host.
  int lo = 100;
  int hi = 20000;
  {
   ScriptHost probe;
   require(succeedsUnderOneInterrupt(probe, lo), "R3: Small loop must pass 1-interrupt budget");
   require(!succeedsUnderOneInterrupt(probe, hi), "R3: Large loop must trip 1-interrupt budget");
   while (lo + 1 < hi) {
    const int mid = lo + (hi - lo) / 2;
    ScriptHost stepProbe;
    if (succeedsUnderOneInterrupt(stepProbe, mid)) {
     lo = mid;
    } else {
     hi = mid;
    }
   }
  }
  const int passN = lo;
  const int failN = hi;

  // Without JS_ResetInterruptCounter, running passN repeatedly on the same warm realm
  // would drain the leftover counter and trip SCRIPT_LIMIT on the second call.
  ScriptHost warmHost;
  for (int iter = 0; iter < 10; ++iter) {
   require(succeedsUnderOneInterrupt(warmHost, passN),
           "R3: Near-budget script must pass consistently across repeated warm calls");
   require(warmHost.lastCallInterrupts() == 0, "R3: Passing call under 1-interrupt budget reports 0 interrupts");
  }
  // Half-budget call followed immediately by near-budget call must still pass identically.
  require(succeedsUnderOneInterrupt(warmHost, passN / 2), "R3: Half-budget call succeeds");
  require(succeedsUnderOneInterrupt(warmHost, passN),
          "R3: Near-budget call passes immediately after partial-budget call on same realm");

  // Just-over-budget call fails identically on both the warm realm and a freshly constructed host.
  require(!succeedsUnderOneInterrupt(warmHost, failN), "R3: Over-budget call fails on warm realm");
  require(warmHost.lastCallInterrupts() == 1, "R3: Warm over-budget call trips at interrupt 1");
  ScriptHost freshHost;
  require(!succeedsUnderOneInterrupt(freshHost, failN), "R3: Over-budget call fails on fresh host");
  require(freshHost.lastCallInterrupts() == 1, "R3: Fresh over-budget call trips at interrupt 1");
 }
}
}
int main(int argc, char** argv) {
 try {
  sequentialThreadHandoff();
  if (argc == 2 && std::string(argv[1]) == "--thread-handoff") {
   std::cout << "Sequential ScriptHost thread handoff and stack limit passed\n";
   return 0;
  }
  ScriptHost host;
  const auto first=invokeEmpty(host, makeCall("input => ({state:{score:42,r:Math.random()},commands:[{kind:'score',amount:2}]})"));
  require(Json::parse(first.state.raw)["score"]==42,"Function state");
  require(sameResult(first, invokeEmpty(host, makeCall("input => ({state:{score:42,r:Math.random()},commands:[{kind:'score',amount:2}]})"))),"Seed repeatability");
  auto lifecycle=makeCall("({onStart(i){i.state.calls=['start'];after(2,'alarm');},onSceneEnter(i){i.state.calls.push('scene');},onTriggerEnter(i){i.state.calls.push('trigger');},onEvent(i){i.state.calls.push('event');},alarm(i){i.state.calls.push('alarm');},onFixedUpdate(i){i.state.calls.push('fixed');},onUpdate(i){i.state.calls.push('update');},onDestroy(i){i.state.calls.push('destroy');}})");
  lifecycle.lifecycle.start=true;
  lifecycle.lifecycle.sceneEnter=true;
  ContactEvent sensorEnter;
  sensorEnter.sensor=true;
  sensorEnter.phase="enter";
  lifecycle.lifecycle.contacts.push_back(sensorEnter);
  lifecycle.events.push_back(schema::OpaqueJson{R"({"name":"hello"})"});
  auto output=invokeEmpty(host, lifecycle);
  require(Json::parse(output.state.raw)["calls"]==Json::array({"start","scene","trigger","event","fixed","update"}),"Hook ordering");
  lifecycle.tick=2; lifecycle.state=output.state; lifecycle.timers=output.timers; lifecycle.lifecycle=ScriptLifecycle{}; lifecycle.lifecycle.started=true; lifecycle.events.clear();
  output=invokeEmpty(host, lifecycle);
  require(output.hooks==std::vector<std::string>{"alarm","onFixedUpdate","onUpdate"},"Named timer hook");
  lifecycle.state=output.state; lifecycle.lifecycle=ScriptLifecycle{}; lifecycle.lifecycle.destroy=true;
  require(invokeEmpty(host, lifecycle).hooks==std::vector<std::string>{"onDestroy"},"Destroy isolated");
  RuntimeEntity3D other;
  other.authored.id="other";
  other.authored.name="Target";
  std::vector<RuntimeEntity> lookupEntities{other};
  const ScriptWorld lookupWorld{std::span<const RuntimeEntity>(lookupEntities)};
  const auto lookup=makeCall("i=>({state:{name:i.world.get('other').name}})");
  require(Json::parse(host.invokeTyped(lookup, lookupWorld).state.raw)["name"]=="Target","Targeted lookup");
  rejects(host,"()=>{while(true){}}");
  rejects(host,"(()=>{while(true){}})()");
  rejects(host,"()=>{const a=[];while(true)a.push('x'.repeat(100000));}");
  rejects(host,"()=>{function f(){return f();}return f();}");
  rejects(host,"()=>({get state(){while(true){}}})");
  rejects(host,"()=>{const x={};x.x=x;return {state:x};}");
  rejects(host,"async ()=>({state:{}})");
  rejects(host,"()=>({state:{invalid:NaN}})");
  rejects(host,"()=>({state:{invalid:()=>1}})");
  require(Json::parse(invokeEmpty(host, makeCall("(()=>{globalThis.__nativeRun=()=>'{}';return ()=>({state:{verified:true}});})()")).state.raw)["verified"]==true,"Host dispatcher cannot be replaced");
  rejects(host,"()=>({commands:[{kind:'setPosition',position:[1,2]}]})");
  rejects(host,"()=>({commands:[{kind:'unknown'}]})");
  rejects(host,"()=>{for(let i=0;i<2000;i++)command({kind:'score',amount:1});}");
  rejects(host,"()=>({state:{text:'x'.repeat(100000)}})");
  rejects(host,"()=>({state:std.loadFile('/etc/passwd')})");
  rejects(host,"()=>{throw {toString(){while(true){}}};}");
  host.validateSource("({onUpdate(i){i.state.score=1;}})","valid");
  bool invalid=false; try {host.validateSource("({onUpdate: )","invalid");}catch(const Error&){invalid=true;}
  require(invalid,"Candidate syntax rejection");
  const auto fresh=makeCall("(()=>{let retained=0;return ()=>({state:{count:++retained}});})()");
  require(Json::parse(invokeEmpty(host, fresh).state.raw)["count"]==1 && Json::parse(invokeEmpty(host, fresh).state.raw)["count"]==1,"Fresh realms discard hidden state");
  const auto globalLeak=makeCall("i=>{globalThis.leak=(globalThis.leak||0)+1;Array.prototype.leak=(Array.prototype.leak||0)+1;return {state:{g:globalThis.leak===undefined,a:[].leak===undefined}};}");
  const auto leakRes=invokeEmpty(host, globalLeak);
  require(sameResult(leakRes, invokeEmpty(host, globalLeak)) && Json::parse(leakRes.state.raw)["g"]==true && Json::parse(leakRes.state.raw)["a"]==true,"Reused realms discard global and intrinsic writes");
  require(Json::parse(invokeEmpty(host, makeCall("()=>{class Fail extends Error{constructor(){super('x');this.name='Fail';}} const o={}; o.toString=()=>'own'; return {state:{name:new Fail().name,own:String(o)}};}")).state.raw)==Json({{"name","Fail"},{"own","own"}}),"Instances override frozen prototype members");
  const auto flaky=makeCall("i=>{if(i.tick===1)throw Error('boom');return {state:{ok:true}};}");
  auto failing=flaky; failing.tick=1; bool threw=false; try{invokeEmpty(host, failing);}catch(const Error&){threw=true;}
  require(threw && Json::parse(invokeEmpty(host, flaky).state.raw)["ok"]==true,"Realm recovers after guest error");
  rejects(host,"()=>{while(true){}}");
  require(Json::parse(invokeEmpty(host, flaky).state.raw)["ok"]==true,"Runtime recovers after budget failure");
  typedScriptHostWorldAndCommands();
  typedJsonSaveAndMovementInput();
  directJsValueBridgeAndDeterministicBudgets();
  hardeningRegressionsR3AndR9();
  {
    // M1: ValidatedProgram hook discovery (F11)
    ScriptHost m1Host;
    const ValidatedProgram fnProg =
        m1Host.validateSource("i => ({ state: { ok: true } })", "fn_script", ScriptLanguage::Js);
    require(fnProg.language == ScriptLanguage::Js && fnProg.isCallable && !fnProg.hasOnStart &&
                !fnProg.hasOnUpdate && !fnProg.hasOnLateUpdate && !fnProg.hasOnDestroy,
            "M1: Callable function descriptor should set isCallable=true and hook flags=false");

    const ValidatedProgram fullProg = m1Host.validateSource(
        "({ onStart(i){}, onSceneEnter(i){}, onTriggerEnter(i){}, onTriggerExit(i){}, "
        "onContact(i){}, onEvent(i){}, onFixedUpdate(i){}, onUpdate(i){}, onLateUpdate(i){}, "
        "onDestroy(i){} })",
        "full_hooks", ScriptLanguage::Js);
    require(!fullProg.isCallable && fullProg.hasOnStart && fullProg.hasOnSceneEnter &&
                fullProg.hasOnTriggerEnter && fullProg.hasOnTriggerExit && fullProg.hasOnContact &&
                fullProg.hasOnEvent && fullProg.hasOnFixedUpdate && fullProg.hasOnUpdate &&
                fullProg.hasOnLateUpdate && fullProg.hasOnDestroy,
            "M1: Full lifecycle object descriptor should discover all 10 hooks");

    const ValidatedProgram computedProg = m1Host.validateSource(
        "(() => { const lateKey = 'onLate' + 'Update'; const destroyKey = 'on' + 'Destroy'; "
        "return { [lateKey](i){}, [destroyKey](i){} }; })()",
        "computed_hooks", ScriptLanguage::Js);
    require(!computedProg.isCallable && computedProg.hasOnLateUpdate && computedProg.hasOnDestroy &&
                !computedProg.hasOnUpdate && !computedProg.hasOnStart,
            "M1: Computed property keys [lateKey] and [destroyKey] must be discovered");

    const ValidatedProgram falsePosProg =
        m1Host.validateSource("({ onUpdate(i) { /* onLateUpdate onDestroy */ return { state: { s: "
                              "'onLateUpdate onDestroy' } }; } })",
                              "comment_strings", ScriptLanguage::Js);
    require(
        !falsePosProg.isCallable && falsePosProg.hasOnUpdate && !falsePosProg.hasOnLateUpdate &&
            !falsePosProg.hasOnDestroy,
        "M1: Comments and strings mentioning onLateUpdate/onDestroy must not trigger hook flags");

    // M1: Trusted internal cache key never collides on caller-supplied sourceDigest (F2)
    ScriptCall callA = makeCall("i => ({ state: { val: 42 } })");
    callA.sourceDigest = "shared-digest";
    ScriptCall callB = makeCall("i => ({ state: { val: 99 } })");
    callB.sourceDigest = "shared-digest";
    require(Json::parse(invokeEmpty(m1Host, callA).state.raw).at("val") == 42,
            "M1: First shared-digest call failed");
    require(Json::parse(invokeEmpty(m1Host, callB).state.raw).at("val") == 99,
            "M1: Distinct source with identical sourceDigest must never collide in cache");

    callA.sourceDigest.clear();
    callB.sourceDigest.clear();
    require(Json::parse(invokeEmpty(m1Host, callA).state.raw).at("val") == 42,
            "M1: Empty digest call A failed");
    require(Json::parse(invokeEmpty(m1Host, callB).state.raw).at("val") == 99,
            "M1: Distinct sources with empty sourceDigest must never collide");

    // Sequential good -> bad -> good validation (all empty sourceDigest)
    const auto good1 = m1Host.validateSource("({ onUpdate(i) {} })", "seq", ScriptLanguage::Js);
    require(good1.hasOnUpdate, "M1: Sequential validation good1 failed");
    bool badRejected = false;
    try {
      (void)m1Host.validateSource("({ onUpdate: 123 })", "seq", ScriptLanguage::Js);
    } catch (const Error &err) {
      badRejected = (err.code == "SCRIPT_ERROR");
    }
    require(badRejected, "M1: Sequential validation bad step must fail");
    const auto good2 = m1Host.validateSource("({ onUpdate(i) {} })", "seq", ScriptLanguage::Js);
    require(good2.hasOnUpdate, "M1: Sequential validation good2 must succeed after bad step");

    const auto kBase = ScriptCacheKey::make("src", ScriptLanguage::Js, "v1", "optA", "abi1");
    require(!(kBase == ScriptCacheKey::make("src2", ScriptLanguage::Js, "v1", "optA", "abi1")),
            "CacheKey sourceBytes");
    require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Luau, "v1", "optA", "abi1")),
            "CacheKey language");
    require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Js, "v2", "optA", "abi1")),
            "CacheKey compilerVersion");
    require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Js, "v1", "optB", "abi1")),
            "CacheKey compileOptions");
    require(!(kBase == ScriptCacheKey::make("src", ScriptLanguage::Js, "v1", "optA", "abi2")),
            "CacheKey guestAbi");

    // M1: Explicit Luau language returns explicit SCRIPT_ERROR (never silently runs as JS)
    auto checkLuauError = [](const auto &fn, const char *label) {
      bool caught = false;
      try {
        fn();
      } catch (const Error &err) {
        const std::string msg(err.what());
        caught = (err.code == "SCRIPT_ERROR" && msg.find("Luau") != std::string::npos);
      }
      require(caught, label);
    };
    checkLuauError(
        [&] { (void)m1Host.validateSource("return {}", "luau_s", ScriptLanguage::Luau); },
        "M1: validateSource(Luau) must return explicit SCRIPT_ERROR");
    checkLuauError(
        [&] { (void)m1Host.validateSource("i => ({})", "luau_js_src", ScriptLanguage::Luau); },
        "M1: validateSource(Luau) with valid JS source must never silently run as JS");
    ScriptCall luauCall = makeCall("i => ({ state: { leaked: true } })");
    luauCall.scriptId = "luau_call";
    luauCall.language = "luau";
    checkLuauError([&] { (void)invokeEmpty(m1Host, luauCall); },
                   "M1: invokeTyped(language=luau) must return explicit SCRIPT_ERROR");

    ScriptCall unknownLangCall = makeCall("i => ({})");
    unknownLangCall.language = "python";
    bool unknownRejected = false;
    try {
      (void)invokeEmpty(m1Host, unknownLangCall);
    } catch (const Error &err) {
      unknownRejected = (err.code == "SCRIPT_ERROR");
    }
    require(unknownRejected, "M1: invokeTyped with unknown language must fail with SCRIPT_ERROR");
  }
  std::cout<<"Bounded QuickJS, lifecycle, timers, query transport, replacement admission, typed ScriptHost/JsonSave/PlayerInput passed\n";
  return 0;
 } catch(const std::exception& error) {std::cerr<<error.what()<<'\n';return 1;}
}
