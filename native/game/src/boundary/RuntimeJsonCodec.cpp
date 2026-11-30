#include "RuntimeJsonCodec.h"
#include "core/Error.h"
#include "physics/SpatialWorld.h"

namespace nodetool::game::boundary {

TickInput tickInputFromJson(const Json &value) {
  TickInput out;
  if (!value.is_object()) { return out; }
  for (const auto &[k, v] : value.items()) {
    if (k == "move") {
      if (v.is_array() && v.size() == 3) {
        out.move = Vec3{v[0].get<double>(), v[1].get<double>(), v[2].get<double>()};
      } else if (v.is_object()) {
        out.move = schema::fromJson_NativeGame2dVector(v);
      }
    } else if (k == "jump" && v.is_boolean()) {
      out.jump = v.get<bool>();
    } else if (k == "look" && v.is_object()) {
      out.look = schema::fromJson_NativeGame2dVector(v);
    } else if (k == "actions" && v.is_object()) {
      for (const auto &[ak, av] : v.items()) {
        if (av.is_boolean()) { out.actions[ak] = av.get<bool>(); }
      }
    } else if (k == "loaded" && v.is_array()) {
      for (const auto &entry : v) {
        if (!entry.is_object()) { continue; }
        LoadedSaveEntry item;
        item.scope = entry.value("scope", std::string{});
        item.slot = entry.value("slot", std::string{});
        if (entry.contains("data")) { item.data = schema::fromJson_OpaqueJson(entry.at("data")); }
        out.loaded.push_back(std::move(item));
      }
    } else {
      out.extras[k] = schema::fromJson_OpaqueJson(v);
    }
  }
  return out;
}

Json tickInputToJson(const TickInput &input) {
  Json out = Json::object();
  for (const auto &[k, v] : input.extras) { out[k] = schema::toJson(v); }
  if (input.move.has_value()) {
    if (const auto *v3 = std::get_if<Vec3>(&*input.move)) {
      out["move"] = Json::array({(*v3)[0], (*v3)[1], (*v3)[2]});
    } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&*input.move)) {
      out["move"] = schema::toJson(*v2);
    }
  }
  if (input.jump) { out["jump"] = true; }
  if (input.look.has_value()) { out["look"] = schema::toJson(*input.look); }
  if (!input.actions.empty()) {
    Json a = Json::object();
    for (const auto &[k, v] : input.actions) { a[k] = v; }
    out["actions"] = std::move(a);
  }
  if (!input.loaded.empty()) {
    Json arr = Json::array();
    for (const auto &e : input.loaded) {
      arr.push_back({{"scope", e.scope}, {"slot", e.slot}, {"data", schema::toJson(e.data)}});
    }
    out["loaded"] = std::move(arr);
  }
  return out;
}

MovementIntent movementIntentFromJson(const Json &value, bool is2D) {
  MovementIntent out;
  if (!value.is_object()) {
    if (is2D) { out.move = schema::NativeGame2dVector{}; }
    return out;
  }
  if (value.contains("move")) {
    const auto &m = value.at("move");
    if (is2D && m.is_object()) {
      out.move = schema::fromJson_NativeGame2dVector(m);
    } else if (!is2D && m.is_array() && m.size() == 3) {
      out.move = Vec3{m[0].get<double>(), m[1].get<double>(), m[2].get<double>()};
    }
  } else if (is2D) {
    out.move = schema::NativeGame2dVector{};
  }
  out.jump = value.value("jump", false);
  if (value.contains("actions") && value.at("actions").is_object()) {
    for (const auto &[k, v] : value.at("actions").items()) {
      if (v.is_boolean()) { out.actions[k] = v.get<bool>(); }
    }
  }
  return out;
}

Json movementIntentToJson(const MovementIntent &intent) {
  Json out = {{"jump", intent.jump}};
  if (const auto *v3 = std::get_if<Vec3>(&intent.move)) {
    out["move"] = Json::array({(*v3)[0], (*v3)[1], (*v3)[2]});
  } else if (const auto *v2 = std::get_if<schema::NativeGame2dVector>(&intent.move)) {
    out["move"] = schema::toJson(*v2);
  }
  if (!intent.actions.empty()) {
    Json a = Json::object();
    for (const auto &[k, v] : intent.actions) { a[k] = v; }
    out["actions"] = std::move(a);
  }
  return out;
}

Json movementIntentsToJson(const std::map<std::string, MovementIntent> &intents) {
  Json out = Json::object();
  for (const auto &[id, intent] : intents) { out[id] = movementIntentToJson(intent); }
  return out;
}

RuntimeEntity3D runtimeEntity3DFromJson(const Json &value) {
  RuntimeEntity3D out;
  out.authored = schema::fromJson_NativeGameEntity(value);
  out.spawnTick = value.value("spawnTick", std::uint64_t{0});
  out.runtimeAge = value.value("runtimeAge", std::uint64_t{0});
  if (value.contains("velocity") && value.at("velocity").is_array() && value.at("velocity").size() == 3) {
    const auto &v = value.at("velocity");
    out.velocity = Vec3{v[0].get<double>(), v[1].get<double>(), v[2].get<double>()};
  }
  if (value.contains("grounded") && value.at("grounded").is_boolean()) {
    out.grounded = value.at("grounded").get<bool>();
  }
  if (value.contains("visualOverride") && value.at("visualOverride").is_object()) {
    out.visualOverride = schema::fromJson_NativeGame3dVisualOverride(value.at("visualOverride"));
  }
  return out;
}

Json runtimeEntity3DToJson(const RuntimeEntity3D &entity) {
  Json out = schema::toJson(entity.authored);
  if (entity.spawnTick != 0) { out["spawnTick"] = entity.spawnTick; }
  if (entity.runtimeAge != 0) { out["runtimeAge"] = entity.runtimeAge; }
  if (entity.velocity.has_value()) {
    out["velocity"] = Json::array({(*entity.velocity)[0], (*entity.velocity)[1], (*entity.velocity)[2]});
  }
  if (entity.grounded.has_value()) { out["grounded"] = *entity.grounded; }
  if (entity.visualOverride.has_value()) { out["visualOverride"] = schema::toJson(*entity.visualOverride); }
  return out;
}

RuntimeEntity2D runtimeEntity2DFromJson(const Json &value) {
  RuntimeEntity2D out;
  out.authored = schema::fromJson_NativeGame2dEntity(value);
  out.spawnTick = value.value("spawnTick", std::uint64_t{0});
  out.runtimeAge = value.value("runtimeAge", std::uint64_t{0});
  if (value.contains("velocity") && value.at("velocity").is_object()) {
    out.velocity = schema::fromJson_NativeGame2dVector(value.at("velocity"));
  }
  if (value.contains("touching") && value.at("touching").is_object()) {
    out.touching = schema::fromJson_NativeFrameEntity2DTouching(value.at("touching"));
  }
  if (value.contains("visualOverride") && value.at("visualOverride").is_object()) {
    out.visualOverride = schema::fromJson_NativeGame2dVisualOverride(value.at("visualOverride"));
  }
  if (value.contains("animation") && value.at("animation").is_string()) {
    out.animation = value.at("animation").get<std::string>();
  }
  if (value.contains("animationTick") && value.at("animationTick").is_number_unsigned()) {
    out.animationTick = value.at("animationTick").get<std::uint64_t>();
  }
  return out;
}

Json runtimeEntity2DToJson(const RuntimeEntity2D &entity) {
  Json out = schema::toJson(entity.authored);
  if (entity.spawnTick != 0) { out["spawnTick"] = entity.spawnTick; }
  if (entity.runtimeAge != 0) { out["runtimeAge"] = entity.runtimeAge; }
  if (entity.velocity.has_value()) { out["velocity"] = schema::toJson(*entity.velocity); }
  if (entity.touching.has_value()) { out["touching"] = schema::toJson(*entity.touching); }
  if (entity.visualOverride.has_value()) { out["visualOverride"] = schema::toJson(*entity.visualOverride); }
  if (entity.animation.has_value()) { out["animation"] = *entity.animation; }
  if (entity.animationTick.has_value()) { out["animationTick"] = *entity.animationTick; }
  return out;
}

RuntimeEntity runtimeEntityFromJson(const Json &value, bool is2D) {
  if (is2D) { return runtimeEntity2DFromJson(value); }
  return runtimeEntity3DFromJson(value);
}

Json runtimeEntityToJson(const RuntimeEntity &entity) {
  if (const auto *e3d = std::get_if<RuntimeEntity3D>(&entity)) { return runtimeEntity3DToJson(*e3d); }
  return runtimeEntity2DToJson(std::get<RuntimeEntity2D>(entity));
}

SpatialEntityState spatialEntityStateFromJson(const Json &value, bool is2D) {
  SpatialEntityState out;
  out.id = value.at("id").get<std::string>();
  if (is2D) {
    out.transform = schema::fromJson_NativeGame2dTransform(value.at("transform"));
    if (value.contains("velocity") && value.at("velocity").is_object()) {
      out.velocity = schema::fromJson_NativeGame2dVector(value.at("velocity"));
    }
    if (value.contains("touching") && value.at("touching").is_object()) {
      out.touching = schema::fromJson_NativeFrameEntity2DTouching(value.at("touching"));
    }
  } else {
    out.transform = schema::fromJson_NativeGameTransform(value.at("transform"));
    if (value.contains("velocity") && value.at("velocity").is_array() && value.at("velocity").size() == 3) {
      const auto &v = value.at("velocity");
      out.velocity = Vec3{v[0].get<double>(), v[1].get<double>(), v[2].get<double>()};
    }
  }
  if (value.contains("grounded") && value.at("grounded").is_boolean()) {
    out.grounded = value.at("grounded").get<bool>();
  }
  return out;
}

Json spatialEntityStateToJson(const SpatialEntityState &state) {
  Json out = {{"id", state.id}};
  if (const auto *t3 = std::get_if<schema::NativeGameTransform>(&state.transform)) {
    out["transform"] = schema::toJson(*t3);
  } else {
    out["transform"] = schema::toJson(std::get<schema::NativeGame2dTransform>(state.transform));
  }
  if (state.velocity.has_value()) {
    if (const auto *v3 = std::get_if<Vec3>(&*state.velocity)) {
      out["velocity"] = Json::array({(*v3)[0], (*v3)[1], (*v3)[2]});
    } else {
      out["velocity"] = schema::toJson(std::get<schema::NativeGame2dVector>(*state.velocity));
    }
  }
  if (state.touching.has_value()) { out["touching"] = schema::toJson(*state.touching); }
  if (state.grounded.has_value()) { out["grounded"] = *state.grounded; }
  return out;
}

ContactEvent contactEventFromJson(const Json &value) {
  ContactEvent out;
  out.kind = value.value("kind", std::string("contact"));
  out.a = value.value("a", std::string{});
  out.b = value.value("b", std::string{});
  out.sensor = value.value("sensor", false);
  out.phase = value.value("phase", std::string{});
  if (value.contains("normalX") && value.at("normalX").is_number()) {
    out.normalX = value.at("normalX").get<double>();
  }
  if (value.contains("normalY") && value.at("normalY").is_number()) {
    out.normalY = value.at("normalY").get<double>();
  }
  if (value.contains("normal") && value.at("normal").is_array() && value.at("normal").size() == 3) {
    const auto &n = value.at("normal");
    out.normal = Vec3{n[0].get<double>(), n[1].get<double>(), n[2].get<double>()};
  }
  return out;
}

Json contactEventToJson(const ContactEvent &event) {
  Json out = {{"kind", event.kind}, {"a", event.a}, {"b", event.b}, {"sensor", event.sensor}};
  if (!event.phase.empty()) { out["phase"] = event.phase; }
  if (event.normalX.has_value()) { out["normalX"] = *event.normalX; }
  if (event.normalY.has_value()) { out["normalY"] = *event.normalY; }
  if (event.normal.has_value()) {
    out["normal"] = Json::array({(*event.normal)[0], (*event.normal)[1], (*event.normal)[2]});
  }
  return out;
}

SpatialQuery spatialQueryFromJson(const Json &value, bool is2D) {
  SpatialQuery out;
  out.queryId = value.value("queryId", std::string{});
  out.ownerId = value.value("entityId", value.value("ownerId", std::string{}));
  out.kind = value.value("kind", std::string("raycast"));
  out.maxDistance = value.value("maxDistance", 100.0);
  if (is2D) {
    if (value.contains("origin") && value.at("origin").is_object()) {
      out.origin = schema::fromJson_NativeGame2dVector(value.at("origin"));
    }
    if (value.contains("direction") && value.at("direction").is_object()) {
      out.direction = schema::fromJson_NativeGame2dVector(value.at("direction"));
    }
  } else {
    if (value.contains("origin") && value.at("origin").is_array() && value.at("origin").size() == 3) {
      const auto &o = value.at("origin");
      out.origin = Vec3{o[0].get<double>(), o[1].get<double>(), o[2].get<double>()};
    }
    if (value.contains("direction") && value.at("direction").is_array() && value.at("direction").size() == 3) {
      const auto &d = value.at("direction");
      out.direction = Vec3{d[0].get<double>(), d[1].get<double>(), d[2].get<double>()};
    }
  }
  return out;
}

Json spatialQueryToJson(const SpatialQuery &query) {
  Json out = {{"queryId", query.queryId}, {"entityId", query.ownerId}, {"maxDistance", query.maxDistance}};
  if (const auto *o3 = std::get_if<Vec3>(&query.origin)) {
    out["origin"] = Json::array({(*o3)[0], (*o3)[1], (*o3)[2]});
  } else {
    out["origin"] = schema::toJson(std::get<schema::NativeGame2dVector>(query.origin));
  }
  if (const auto *d3 = std::get_if<Vec3>(&query.direction)) {
    out["direction"] = Json::array({(*d3)[0], (*d3)[1], (*d3)[2]});
  } else {
    out["direction"] = schema::toJson(std::get<schema::NativeGame2dVector>(query.direction));
  }
  return out;
}

SpatialQueryResult spatialQueryResultFromJson(const Json &value, bool is2D) {
  SpatialQueryResult out;
  out.queryId = value.value("queryId", std::string{});
  out.ownerId = value.value("ownerId", std::string{});
  out.hit = value.value("hit", false);
  if (value.contains("entityId") && value.at("entityId").is_string()) {
    out.entityId = value.at("entityId").get<std::string>();
  }
  if (value.contains("fraction") && value.at("fraction").is_number()) {
    out.fraction = value.at("fraction").get<double>();
  }
  if (value.contains("distance") && value.at("distance").is_number()) {
    out.distance = value.at("distance").get<double>();
  }
  if (value.contains("position")) {
    const auto &p = value.at("position");
    if (is2D && p.is_object()) {
      out.position = schema::fromJson_NativeGame2dVector(p);
    } else if (!is2D && p.is_array() && p.size() == 3) {
      out.position = Vec3{p[0].get<double>(), p[1].get<double>(), p[2].get<double>()};
    }
  }
  if (value.contains("normal")) {
    const auto &n = value.at("normal");
    if (is2D && n.is_object()) {
      out.normal = schema::fromJson_NativeGame2dVector(n);
    } else if (!is2D && n.is_array() && n.size() == 3) {
      out.normal = Vec3{n[0].get<double>(), n[1].get<double>(), n[2].get<double>()};
    }
  }
  return out;
}

Json spatialQueryResultToJson(const SpatialQueryResult &result) {
  Json out = {{"queryId", result.queryId}, {"hit", result.hit}};
  if (!result.ownerId.empty()) { out["ownerId"] = result.ownerId; }
  if (result.entityId.has_value()) { out["entityId"] = *result.entityId; }
  if (result.fraction.has_value()) { out["fraction"] = *result.fraction; }
  if (result.distance.has_value()) { out["distance"] = *result.distance; }
  if (result.position.has_value()) {
    if (const auto *p3 = std::get_if<Vec3>(&*result.position)) {
      out["position"] = Json::array({(*p3)[0], (*p3)[1], (*p3)[2]});
    } else {
      out["position"] = schema::toJson(std::get<schema::NativeGame2dVector>(*result.position));
    }
  }
  if (result.normal.has_value()) {
    if (const auto *n3 = std::get_if<Vec3>(&*result.normal)) {
      out["normal"] = Json::array({(*n3)[0], (*n3)[1], (*n3)[2]});
    } else {
      out["normal"] = schema::toJson(std::get<schema::NativeGame2dVector>(*result.normal));
    }
  }
  return out;
}

PhysicsCommand physicsCommandFromJson(const Json &value, bool is2D) {
  const auto kind = value.at("kind").get<std::string>();
  if (is2D) {
    if (kind == "setPosition") { return schema::fromJson_NativeGame2dScriptCommandSetPosition(value); }
    if (kind == "setVelocity") { return schema::fromJson_NativeGame2dScriptCommandSetVelocity(value); }
    throw Error("command_error", "Unsupported 2D physics command: " + kind);
  }
  if (kind == "setPosition") { return schema::fromJson_NativeGameScriptCommandSetPosition(value); }
  if (kind == "setVelocity") { return schema::fromJson_NativeGameScriptCommandSetVelocity(value); }
  if (kind == "applyImpulse") { return schema::fromJson_NativeGameScriptCommandApplyImpulse(value); }
  throw Error("command_error", "Unsupported 3D physics command: " + kind);
}

Json physicsCommandToJson(const PhysicsCommand &command) {
  return std::visit([](const auto &cmd) { return schema::toJson(cmd); }, command);
}

AudioEvent audioEventFromJson(const Json &value) {
  AudioEvent out;
  out.generation = value.value("generation", std::uint64_t{0});
  out.tick = value.value("tick", std::uint64_t{0});
  out.id = value.value("id", std::string{});
  const auto kind = value.value("kind", std::string("play"));
  out.kind = (kind == "stop") ? AudioEventKind::Stop : AudioEventKind::Play;
  out.assetId = value.value("assetId", std::string{});
  out.voiceId = value.value("voiceId", std::string{});
  out.bus = value.value("bus", std::string("sfx"));
  out.volume = value.value("volume", 1.0f);
  out.loop = value.value("loop", false);
  out.music = value.value("music", false);
  if (value.contains("startTick") && value.at("startTick").is_number_unsigned()) {
    out.startTick = value.at("startTick").get<std::uint64_t>();
  }
  if (value.contains("position") && value.at("position").is_array() && value.at("position").size() == 3) {
    const auto &p = value.at("position");
    out.position = std::array<float, 3>{p[0].get<float>(), p[1].get<float>(), p[2].get<float>()};
  }
  return out;
}

Json audioEventToJson(const AudioEvent &event) {
  Json out = {
      {"generation", event.generation},
      {"tick", event.tick},
      {"id", event.id},
      {"kind", event.kind == AudioEventKind::Stop ? "stop" : "play"},
  };
  if (event.kind == AudioEventKind::Stop) {
    if (!event.voiceId.empty()) { out["voiceId"] = event.voiceId; }
  } else {
    out["assetId"] = event.assetId;
    out["bus"] = event.bus;
    out["volume"] = event.volume;
    out["loop"] = event.loop;
    out["music"] = event.music;
    if (event.startTick.has_value()) { out["startTick"] = *event.startTick; }
    if (event.position.has_value()) {
      out["position"] = Json::array({(*event.position)[0], (*event.position)[1], (*event.position)[2]});
    }
  }
  return out;
}

MusicVoiceState musicVoiceStateFromJson(const Json &value) {
  MusicVoiceState out;
  out.id = value.value("id", std::string{});
  out.assetId = value.value("assetId", std::string{});
  out.bus = value.value("bus", std::string("sfx"));
  out.volume = value.value("volume", 1.0f);
  out.loop = value.value("loop", false);
  out.music = value.value("music", true);
  out.startTick = value.value("startTick", std::uint64_t{0});
  out.frame = value.value("frame", 0.0);
  if (value.contains("position") && value.at("position").is_array() && value.at("position").size() == 3) {
    const auto &p = value.at("position");
    out.position = std::array<float, 3>{p[0].get<float>(), p[1].get<float>(), p[2].get<float>()};
  }
  return out;
}

Json musicVoiceStateToJson(const MusicVoiceState &voice) {
  Json out = {
      {"id", voice.id},
      {"assetId", voice.assetId},
      {"bus", voice.bus},
      {"volume", voice.volume},
      {"loop", voice.loop},
      {"music", voice.music},
      {"startTick", voice.startTick},
      {"frame", voice.frame},
  };
  if (voice.position.has_value()) {
    out["position"] = Json::array({(*voice.position)[0], (*voice.position)[1], (*voice.position)[2]});
  }
  return out;
}

AudioDeviceDiagnostic audioDeviceDiagnosticFromJson(const Json &value) {
  AudioDeviceDiagnostic out;
  out.available = value.value("available", false);
  out.backend = value.value("backend", std::string("null"));
  out.sampleRate = value.value("sampleRate", std::uint32_t{48000});
  out.error = value.value("error", std::string{});
  out.bufferedFrames = value.value("bufferedFrames", std::size_t{0});
  out.droppedFrames = value.value("droppedFrames", std::uint64_t{0});
  out.underruns = value.value("underruns", std::uint64_t{0});
  return out;
}

Json audioDeviceDiagnosticToJson(const AudioDeviceDiagnostic &diag) {
  return {
      {"available", diag.available},
      {"backend", diag.backend},
      {"sampleRate", diag.sampleRate},
      {"error", diag.error},
      {"bufferedFrames", diag.bufferedFrames},
      {"droppedFrames", diag.droppedFrames},
      {"underruns", diag.underruns},
  };
}

PlayerAudioReport playerAudioReportFromJson(const Json &value) {
  PlayerAudioReport out;
  out.generation = value.value("generation", std::uint64_t{0});
  out.tick = value.value("tick", std::uint64_t{0});
  out.activeVoices = value.value("activeVoices", value.value("voices", std::size_t{0}));
  if (value.contains("device") && value.at("device").is_object()) {
    out.device = audioDeviceDiagnosticFromJson(value.at("device"));
  }
  if (value.contains("music") && value.at("music").is_array()) {
    for (const auto &m : value.at("music")) { out.music.push_back(musicVoiceStateFromJson(m)); }
  }
  if (value.contains("diagnostics") && value.at("diagnostics").is_array()) {
    for (const auto &d : value.at("diagnostics")) {
      if (d.is_object()) {
        out.diagnostics.push_back(PlayerAudioDiagnostic{
            d.value("code", std::string("audio")),
            d.value("message", std::string{}),
        });
      } else if (d.is_string()) {
        out.diagnostics.push_back(PlayerAudioDiagnostic{"audio", d.get<std::string>()});
      }
    }
  }
  return out;
}

Json playerAudioReportToJson(const PlayerAudioReport &report) {
  Json music = Json::array();
  for (const auto &m : report.music) { music.push_back(musicVoiceStateToJson(m)); }
  Json diagnostics = Json::array();
  for (const auto &d : report.diagnostics) {
    diagnostics.push_back({{"code", d.code}, {"message", d.message}});
  }
  return {
      {"generation", report.generation},
      {"tick", report.tick},
      {"activeVoices", report.activeVoices},
      {"device", audioDeviceDiagnosticToJson(report.device)},
      {"music", std::move(music)},
      {"diagnostics", std::move(diagnostics)},
  };
}

TimerEntry timerEntryFromJson(const Json &value) {
  TimerEntry out;
  out.name = value.value("name", std::string{});
  out.at = value.value("at", std::uint64_t{0});
  if (value.contains("every") && value.at("every").is_number_unsigned()) {
    out.every = value.at("every").get<std::uint64_t>();
  }
  return out;
}

Json timerEntryToJson(const TimerEntry &timer) {
  Json out = {{"name", timer.name}, {"at", timer.at}};
  if (timer.every.has_value()) { out["every"] = *timer.every; }
  return out;
}

SkyReport3D skyReportFromJson(const Json &value) {
  SkyReport3D out;
  out.mode = value.value("mode", std::string("none"));
  out.iblReady = value.value("iblReady", false);
  out.intensity = value.value("intensity", 1.0f);
  out.error = value.value("error", std::string{});
  return out;
}

Json skyReportToJson(const SkyReport3D &report) {
  Json out = {{"mode", report.mode}, {"iblReady", report.iblReady}, {"intensity", report.intensity}};
  if (!report.error.empty()) { out["error"] = report.error; }
  return out;
}

PostFXReport3D postfxReportFromJson(const Json &value) {
  PostFXReport3D out;
  out.toneMapping = value.value("toneMapping", std::string("none"));
  out.antialias = value.value("antialias", std::string("none"));
  out.bloom = value.value("bloom", false);
  out.vignette = value.value("vignette", false);
  out.active = value.value("active", false);
  return out;
}

Json postfxReportToJson(const PostFXReport3D &report) {
  return {
      {"toneMapping", report.toneMapping},
      {"antialias", report.antialias},
      {"bloom", report.bloom},
      {"vignette", report.vignette},
      {"active", report.active},
  };
}

HudLayout3D hudLayoutFromJson(const Json &value) {
  HudLayout3D out;
  out.width = value.value("width", 1280.0);
  out.height = value.value("height", 720.0);
  if (value.contains("nodes") && value.at("nodes").is_array()) {
    for (const auto &n : value.at("nodes")) {
      HudLayoutBox3D box;
      box.id = n.value("id", std::string{});
      box.kind = n.value("kind", std::string{});
      box.x = n.value("x", 0.0);
      box.y = n.value("y", 0.0);
      box.width = n.value("width", 0.0);
      box.height = n.value("height", 0.0);
      box.visible = n.value("visible", true);
      box.text = n.value("text", std::string{});
      box.value = n.value("value", 0.0);
      box.max = n.value("max", 100.0);
      out.nodes.push_back(std::move(box));
    }
  }
  return out;
}

Json hudLayoutToJson(const HudLayout3D &layout) {
  Json nodes = Json::array();
  for (const auto &b : layout.nodes) {
    nodes.push_back({
        {"id", b.id},
        {"kind", b.kind},
        {"x", b.x},
        {"y", b.y},
        {"width", b.width},
        {"height", b.height},
        {"visible", b.visible},
        {"text", b.text},
        {"value", b.value},
        {"max", b.max},
    });
  }
  return {{"width", layout.width}, {"height", layout.height}, {"nodes", std::move(nodes)}};
}

RenderReport renderReportFromJson(const Json &value) {
  RenderReport out;
  if (!value.is_object()) { return out; }
  out.backend = value.value("backend", std::string{});
  out.dimension = value.value("dimension", std::string{});
  out.tick = value.value("tick", std::uint64_t{0});
  out.drawCalls = value.value("drawCalls", std::size_t{0});
  out.entitiesRendered = value.value("entitiesRendered", std::size_t{0});
  out.decalsRendered = value.value("decalsRendered", std::size_t{0});
  out.particleBatches = value.value("particleBatches", std::size_t{0});
  out.error = value.value("error", std::string{});
  if (value.contains("sky") && value.at("sky").is_object()) {
    out.sky = skyReportFromJson(value.at("sky"));
  }
  if (value.contains("postfx") && value.at("postfx").is_object()) {
    out.postfx = postfxReportFromJson(value.at("postfx"));
  }
  return out;
}

Json renderReportToJson(const RenderReport &report) {
  Json out = Json::object();
  for (const auto &[k, v] : report.extras) { out[k] = schema::toJson(v); }
  if (!report.backend.empty()) { out["backend"] = report.backend; }
  if (!report.dimension.empty()) { out["dimension"] = report.dimension; }
  out["tick"] = report.tick;
  out["drawCalls"] = report.drawCalls;
  out["entitiesRendered"] = report.entitiesRendered;
  out["decalsRendered"] = report.decalsRendered;
  out["particleBatches"] = report.particleBatches;
  if (report.sky.has_value()) { out["sky"] = skyReportToJson(*report.sky); }
  if (report.postfx.has_value()) { out["postfx"] = postfxReportToJson(*report.postfx); }
  if (!report.error.empty()) { out["error"] = report.error; }
  return out;
}

} // namespace nodetool::game::boundary

namespace nodetool::game {

void SpatialWorld::stepTyped(const std::map<std::string, MovementIntent> &intents) {
  step(boundary::movementIntentsToJson(intents));
}

void SpatialWorld::commandTyped(const PhysicsCommand &cmd) {
  command(boundary::physicsCommandToJson(cmd));
}

void SpatialWorld::reconcileTyped(std::span<const RuntimeEntity> ents) {
  Json arr = Json::array();
  for (const auto &e : ents) { arr.push_back(boundary::runtimeEntityToJson(e)); }
  reconcile(arr);
}

std::vector<SpatialEntityState> SpatialWorld::entitiesTyped() const {
  const Json arr = entities();
  std::vector<SpatialEntityState> out;
  out.reserve(arr.size());
  const bool twoD = is2D();
  for (const auto &item : arr) {
    out.push_back(boundary::spatialEntityStateFromJson(item, twoD));
  }
  return out;
}

std::vector<ContactEvent> SpatialWorld::contactsTyped() const {
  const Json arr = contacts();
  std::vector<ContactEvent> out;
  out.reserve(arr.size());
  for (const auto &item : arr) { out.push_back(boundary::contactEventFromJson(item)); }
  return out;
}

SpatialQueryResult SpatialWorld::queryTyped(const SpatialQuery &q) const {
  const Json res = query(boundary::spatialQueryToJson(q));
  return boundary::spatialQueryResultFromJson(res, is2D());
}

PhysicsSnapshot SpatialWorld::snapshotTyped() const {
  return PhysicsSnapshot{schema::fromJson_OpaqueJson(snapshot())};
}

void SpatialWorld::restoreTyped(const PhysicsSnapshot &saved) {
  restore(schema::toJson(saved.raw));
}

} // namespace nodetool::game
