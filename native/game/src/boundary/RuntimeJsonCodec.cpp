#include "RuntimeJsonCodec.h"
#include "core/Error.h"
#include <algorithm>
#include <array>
#include <cstdint>

namespace nodetool::game::boundary {
namespace {

constexpr std::size_t kMaxPhysicsBytes = std::size_t{16} * 1024 * 1024;
constexpr std::size_t kMaxParticleStateBytes = std::size_t{8} * 1024 * 1024;
constexpr std::size_t kMaxParticleEmitters = 1024;

std::string base64Encode(const std::vector<std::uint8_t> &bytes) {
  static constexpr char kTable[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((bytes.size() + 2) / 3) * 4);
  for (std::size_t i = 0; i < bytes.size(); i += 3) {
    const std::uint32_t b0 = bytes[i];
    const bool has1 = (i + 1) < bytes.size();
    const bool has2 = (i + 2) < bytes.size();
    const std::uint32_t b1 = has1 ? bytes[i + 1] : 0u;
    const std::uint32_t b2 = has2 ? bytes[i + 2] : 0u;
    const std::uint32_t triple = (b0 << 16u) | (b1 << 8u) | b2;
    out.push_back(kTable[(triple >> 18u) & 0x3fu]);
    out.push_back(kTable[(triple >> 12u) & 0x3fu]);
    out.push_back(has1 ? kTable[(triple >> 6u) & 0x3fu] : '=');
    out.push_back(has2 ? kTable[triple & 0x3fu] : '=');
  }
  return out;
}

std::vector<std::uint8_t> base64Decode(const std::string &text) {
  if (text.empty()) {
    return {};
  }
  if ((text.size() % 4) != 0 || text.size() > ((kMaxPhysicsBytes + 2) / 3) * 4) {
    throw Error("snapshot_error", "Invalid physics bytes");
  }
  auto decodeChar = [](char c) -> int {
    if (c >= 'A' && c <= 'Z') {
      return c - 'A';
    }
    if (c >= 'a' && c <= 'z') {
      return c - 'a' + 26;
    }
    if (c >= '0' && c <= '9') {
      return c - '0' + 52;
    }
    if (c == '+') {
      return 62;
    }
    if (c == '/') {
      return 63;
    }
    return -1;
  };
  std::vector<std::uint8_t> out;
  out.reserve((text.size() / 4) * 3);
  for (std::size_t i = 0; i < text.size(); i += 4) {
    const int v0 = decodeChar(text[i]);
    const int v1 = decodeChar(text[i + 1]);
    const bool pad2 = text[i + 2] == '=';
    const bool pad3 = text[i + 3] == '=';
    if (v0 < 0 || v1 < 0) {
      throw Error("snapshot_error", "Invalid physics bytes");
    }
    if ((pad2 && !pad3) || ((pad2 || pad3) && (i + 4) != text.size())) {
      throw Error("snapshot_error", "Invalid physics bytes");
    }
    const int v2 = pad2 ? 0 : decodeChar(text[i + 2]);
    const int v3 = pad3 ? 0 : decodeChar(text[i + 3]);
    if (v2 < 0 || v3 < 0) {
      throw Error("snapshot_error", "Invalid physics bytes");
    }
    const std::uint32_t triple = (static_cast<std::uint32_t>(v0) << 18u) |
                                 (static_cast<std::uint32_t>(v1) << 12u) |
                                 (static_cast<std::uint32_t>(v2) << 6u) |
                                 static_cast<std::uint32_t>(v3);
    out.push_back(static_cast<std::uint8_t>((triple >> 16u) & 0xffu));
    if (!pad2) {
      out.push_back(static_cast<std::uint8_t>((triple >> 8u) & 0xffu));
    }
    if (!pad3) {
      out.push_back(static_cast<std::uint8_t>(triple & 0xffu));
    }
  }
  return out;
}

void validateJsonParticleEmitter(const Json &definition) {
  if (!definition.is_object()) {
    throw Error("unsupported", "Unsupported native particle emitter branch");
  }
  if (definition.contains("sprite") ||
      !definition.value("onDeath", Json::array()).empty() ||
      definition.contains("speedOverLifetime") ||
      !definition.value("color", Json("#ffffff")).is_string()) {
    throw Error("unsupported", "Unsupported native particle emitter branch");
  }
  if (definition.contains("render")) {
    const auto &render = definition.at("render");
    if (!render.is_object() || !render.contains("kind") ||
        !render.at("kind").is_string()) {
      throw Error("unsupported", "Unsupported native particle render style");
    }
  }
}

} // namespace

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
  if (value.contains("angularVelocity") && value.at("angularVelocity").is_array() &&
      value.at("angularVelocity").size() == 3) {
    const auto &av = value.at("angularVelocity");
    out.angularVelocity = Vec3{av[0].get<double>(), av[1].get<double>(), av[2].get<double>()};
  }
  if (value.contains("grounded") && value.at("grounded").is_boolean()) {
    out.grounded = value.at("grounded").get<bool>();
  }
  if (value.contains("visualOverride") && value.at("visualOverride").is_object()) {
    out.visualOverride = schema::fromJson_NativeGame3dVisualOverride(value.at("visualOverride"));
  }
  if (value.contains("ownerPlayerId") && value.at("ownerPlayerId").is_number_unsigned()) {
    out.ownerPlayerId = value.at("ownerPlayerId").get<PlayerId>();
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
  if (entity.angularVelocity.has_value()) {
    out["angularVelocity"] = Json::array(
        {(*entity.angularVelocity)[0], (*entity.angularVelocity)[1], (*entity.angularVelocity)[2]});
  }
  if (entity.grounded.has_value()) { out["grounded"] = *entity.grounded; }
  if (entity.visualOverride.has_value()) { out["visualOverride"] = schema::toJson(*entity.visualOverride); }
  if (entity.ownerPlayerId != kNoPlayerId) { out["ownerPlayerId"] = entity.ownerPlayerId; }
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
  if (value.contains("ownerPlayerId") && value.at("ownerPlayerId").is_number_unsigned()) {
    out.ownerPlayerId = value.at("ownerPlayerId").get<PlayerId>();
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
  if (entity.ownerPlayerId != kNoPlayerId) { out["ownerPlayerId"] = entity.ownerPlayerId; }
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
    if (value.contains("angularVelocity") && value.at("angularVelocity").is_array() &&
        value.at("angularVelocity").size() == 3) {
      const auto &av = value.at("angularVelocity");
      out.angularVelocity = Vec3{av[0].get<double>(), av[1].get<double>(), av[2].get<double>()};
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
  if (state.angularVelocity.has_value()) {
    out["angularVelocity"] = Json::array(
        {(*state.angularVelocity)[0], (*state.angularVelocity)[1], (*state.angularVelocity)[2]});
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

PhysicsSnapshot physicsSnapshotFromJson(const Json &value) {
  if (!value.is_object()) {
    throw Error("snapshot_error", "Invalid physics snapshot");
  }
  if (value.contains("dimension") && value.at("dimension").is_string() &&
      value.at("dimension").get<std::string>() == "2d") {
    if (!value.contains("entities") || !value.at("entities").is_array() ||
        !value.contains("gravity") || !value.contains("tickRate") ||
        !value.at("tickRate").is_number() || !value.contains("contacts") ||
        !value.at("contacts").is_array()) {
      throw Error("snapshot_error", "Invalid 2D spatial snapshot");
    }
    const auto &entitiesJson = value.at("entities");
    if (entitiesJson.size() > 20000) {
      throw Error("resource_limit", "2D entity capacity exceeded");
    }
    PhysicsSnapshot2D snap2d;
    snap2d.entities.reserve(entitiesJson.size());
    for (const auto &entry : entitiesJson) {
      checkCancellation();
      snap2d.entities.push_back(runtimeEntity2DFromJson(entry));
    }
    snap2d.gravity = schema::fromJson_NativeGame2dVector(value.at("gravity"));
    snap2d.tickRate = value.at("tickRate").get<double>();
    snap2d.contacts.reserve(value.at("contacts").size());
    for (const auto &c : value.at("contacts")) {
      snap2d.contacts.push_back(contactEventFromJson(c));
    }
    return PhysicsSnapshot{std::move(snap2d)};
  }

  if (!value.contains("bodyIds") || !value.at("bodyIds").is_object() ||
      !value.contains("nextCharacterId") || !value.contains("world") ||
      !value.at("world").is_string() || !value.contains("characters") ||
      !value.at("characters").is_object()) {
    throw Error("snapshot_error", "Invalid physics snapshot");
  }
  PhysicsSnapshot3D snap3d;
  try {
    for (const auto &[id, rawId] : value.at("bodyIds").items()) {
      snap3d.bodyIds[id] = rawId.get<std::uint32_t>();
    }
    snap3d.nextCharacterId = value.at("nextCharacterId").get<std::uint32_t>();
    snap3d.joltStateBytes = base64Decode(value.at("world").get<std::string>());
    for (const auto &[id, rawChar] : value.at("characters").items()) {
      snap3d.characterStateBytes[id] = base64Decode(rawChar.get<std::string>());
    }
    if (value.contains("contacts") && value.at("contacts").is_array()) {
      for (const auto &c : value.at("contacts")) {
        if (!c.is_array() || c.size() != 3) {
          throw Error("snapshot_error", "Invalid physics contact entry");
        }
        snap3d.activeContacts.push_back(PhysicsContactPair3D{
            c.at(0).get<std::uint32_t>(),
            c.at(1).get<std::uint32_t>(),
            c.at(2).get<bool>(),
        });
      }
    }
  } catch (const Error &) {
    throw;
  } catch (const std::exception &err) {
    throw Error("snapshot_error",
                std::string("Invalid physics snapshot JSON: ") + err.what());
  }
  return PhysicsSnapshot{std::move(snap3d)};
}

Json physicsSnapshotToJson(const PhysicsSnapshot &snapshot) {
  if (const auto *snap3d = std::get_if<PhysicsSnapshot3D>(&snapshot.data)) {
    Json bodyIds = Json::object();
    for (const auto &[id, bodyId] : snap3d->bodyIds) {
      bodyIds[id] = bodyId;
    }
    Json characters = Json::object();
    for (const auto &[id, bytes] : snap3d->characterStateBytes) {
      characters[id] = base64Encode(bytes);
    }
    Json contacts = Json::array();
    for (const auto &c : snap3d->activeContacts) {
      contacts.push_back(Json::array({c.bodyA, c.bodyB, c.sensor}));
    }
    return {
        {"bodyIds", std::move(bodyIds)},
        {"nextCharacterId", snap3d->nextCharacterId},
        {"world", base64Encode(snap3d->joltStateBytes)},
        {"characters", std::move(characters)},
        {"contacts", std::move(contacts)},
    };
  }
  if (const auto *snap2d = std::get_if<PhysicsSnapshot2D>(&snapshot.data)) {
    Json entitiesJson = Json::array();
    for (const auto &entity : snap2d->entities) {
      Json item = runtimeEntity2DToJson(entity);
      if (entity.touching.has_value()) {
        item["grounded"] = entity.touching->down;
      }
      entitiesJson.push_back(std::move(item));
    }
    Json contactsJson = Json::array();
    for (const auto &c : snap2d->contacts) {
      Json item = contactEventToJson(c);
      item.erase("kind");
      contactsJson.push_back(std::move(item));
    }
    return {
        {"dimension", "2d"},
        {"entities", std::move(entitiesJson)},
        {"contacts", std::move(contactsJson)},
        {"gravity", schema::toJson(snap2d->gravity)},
        {"tickRate", snap2d->tickRate},
    };
  }
  return Json::object();
}

ParticleSnapshot3D particleSnapshot3DFromJson(const Json &value) {
  if (!value.is_object() || !value.contains("scene") ||
      !value.at("scene").is_string() || !value.contains("tick") ||
      !value.contains("emitters") || !value.at("emitters").is_array() ||
      value.at("emitters").size() > kMaxParticleEmitters) {
    throw Error("snapshot", "Invalid native particle snapshot");
  }
  if (value.dump().size() > kMaxParticleStateBytes) {
    throw Error("snapshot", "Invalid native particle snapshot");
  }
  ParticleSnapshot3D out;
  try {
    out.scene = value.at("scene").get<std::string>();
    if (!value.at("tick").is_null()) {
      out.tick = value.at("tick").get<std::uint64_t>();
    }
    out.emitters.reserve(value.at("emitters").size());
    for (const auto &entry : value.at("emitters")) {
      if (!entry.is_object()) {
        throw Error("snapshot", "Invalid native particle snapshot");
      }
      ParticleEmitterSnapshot3D emitter;
      emitter.entityId = entry.at("entityId").get<std::string>();
      emitter.emitterId = entry.at("emitterId").get<std::string>();
      const auto &rawDefinition = entry.at("definition");
      validateJsonParticleEmitter(rawDefinition);
      emitter.definition =
          schema::fromJson_NativeGameParticleEmitter(rawDefinition);
      emitter.random = entry.at("random").get<std::uint32_t>();
      emitter.time = entry.at("time").get<double>();
      emitter.accumulator = entry.at("accumulator").get<double>();
      emitter.pending = entry.at("pending").get<std::uint32_t>();
      emitter.attached = entry.at("attached").get<bool>();
      emitter.playing = entry.at("playing").get<bool>();
      emitter.position = entry.at("position").get<Vec3>();
      emitter.rotation = entry.at("rotation").get<Quat>();
      emitter.scale = entry.at("scale").get<Vec3>();
      emitter.particles =
          entry.at("particles").get<std::vector<ParticleData3D>>();
      out.emitters.push_back(std::move(emitter));
    }
  } catch (const Error &) {
    throw;
  } catch (const std::exception &) {
    throw Error("snapshot", "Invalid native particle snapshot");
  }
  return out;
}

Json particleSnapshot3DToJson(const ParticleSnapshot3D &snapshot) {
  Json emitters = Json::array();
  for (const auto &e : snapshot.emitters) {
    emitters.push_back({
        {"entityId", e.entityId},
        {"emitterId", e.emitterId},
        {"definition", schema::toJson(e.definition)},
        {"random", e.random},
        {"time", e.time},
        {"accumulator", e.accumulator},
        {"pending", e.pending},
        {"attached", e.attached},
        {"playing", e.playing},
        {"position", e.position},
        {"rotation", e.rotation},
        {"scale", e.scale},
        {"particles", e.particles},
    });
  }
  Json result = {
      {"scene", snapshot.scene},
      {"tick", snapshot.tick ? Json(*snapshot.tick) : Json(nullptr)},
      {"emitters", std::move(emitters)},
  };
  if (result.dump().size() > kMaxParticleStateBytes) {
    throw Error("resource_limit", "Native particle snapshot budget exceeded");
  }
  return result;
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
  if (value.contains("builds")) {
    const auto &b = value.at("builds");
    if (b.is_number_unsigned()) {
      out.builds = b.get<std::size_t>();
    } else if (b.is_number_integer() && b.get<std::int64_t>() >= 0) {
      out.builds = static_cast<std::size_t>(b.get<std::int64_t>());
    }
  }
  if (value.contains("textureBytes")) {
    const auto &t = value.at("textureBytes");
    if (t.is_number_unsigned()) {
      out.textureBytes = t.get<std::size_t>();
    } else if (t.is_number_integer() && t.get<std::int64_t>() >= 0) {
      out.textureBytes = static_cast<std::size_t>(t.get<std::int64_t>());
    }
  }
  if (value.contains("maxMip") && value.at("maxMip").is_number_integer()) {
    out.maxMip = value.at("maxMip").get<int>();
  }
  if (value.contains("ggxSamples") &&
      value.at("ggxSamples").is_number_integer()) {
    out.ggxSamples = value.at("ggxSamples").get<int>();
  }
  return out;
}

Json skyReportToJson(const SkyReport3D &report) {
  Json out = {{"mode", report.mode},
              {"iblReady", report.iblReady},
              {"intensity", report.intensity}};
  if (!report.error.empty()) { out["error"] = report.error; }
  if (report.builds.has_value()) { out["builds"] = *report.builds; }
  if (report.textureBytes.has_value()) {
    out["textureBytes"] = *report.textureBytes;
  }
  if (report.maxMip.has_value()) { out["maxMip"] = *report.maxMip; }
  if (report.ggxSamples.has_value()) { out["ggxSamples"] = *report.ggxSamples; }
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

  const auto readSize = [&](const char *key, std::optional<std::size_t> &dst) {
    const auto it = value.find(key);
    if (it == value.end()) { return; }
    if (it->is_number_unsigned()) {
      dst = it->get<std::size_t>();
    } else if (it->is_number_integer()) {
      const auto signedVal = it->get<std::int64_t>();
      if (signedVal >= 0) { dst = static_cast<std::size_t>(signedVal); }
    }
  };
  const auto readInt = [&](const char *key, std::optional<int> &dst) {
    const auto it = value.find(key);
    if (it != value.end() && it->is_number_integer()) {
      dst = it->get<int>();
    }
  };
  const auto readDouble = [&](const char *key, std::optional<double> &dst) {
    const auto it = value.find(key);
    if (it != value.end() && it->is_number()) {
      dst = it->get<double>();
    }
  };
  const auto readBool = [&](const char *key, std::optional<bool> &dst) {
    const auto it = value.find(key);
    if (it != value.end() && it->is_boolean()) {
      dst = it->get<bool>();
    }
  };
  const auto readString = [&](const char *key,
                              std::optional<std::string> &dst) {
    const auto it = value.find(key);
    if (it != value.end() && it->is_string()) {
      dst = it->get<std::string>();
    }
  };

  readString("device", out.device);
  readBool("loading", out.loading);
  readInt("width", out.width);
  readInt("height", out.height);
  readSize("vertices", out.vertices);
  readDouble("renderCpuMs", out.renderCpuMs);
  readBool("gpuTimestampsSupported", out.gpuTimestampsSupported);
  readDouble("gpuFrameMs", out.gpuFrameMs);
  if (value.contains("camera") && value.at("camera").is_object()) {
    out.camera = schema::fromJson_NativeGameFixedCamera(value.at("camera"));
  }
  readInt("shadowMapSize", out.shadowMapSize);

  readSize("pointLights", out.pointLights);
  readSize("preparedImages", out.preparedImages);

  readSize("passes", out.passes);
  readSize("targetBytes", out.targetBytes);
  readSize("maxTargetBytes", out.maxTargetBytes);
  readString("smaa", out.smaa);
  readInt("bloomMips", out.bloomMips);
  readSize("shadowTextureBytes", out.shadowTextureBytes);
  readSize("scenePipelineCount", out.scenePipelineCount);
  readSize("sceneMeshCount", out.sceneMeshCount);
  readSize("dynamicMeshAllocations", out.dynamicMeshAllocations);
  readSize("sceneImageTextureCount", out.sceneImageTextureCount);
  readSize("triangles", out.triangles);
  readSize("particleBytes", out.particleBytes);
  if (value.contains("decalDiagnostics") &&
      value.at("decalDiagnostics").is_array()) {
    std::vector<std::string> diags;
    for (const auto &entry : value.at("decalDiagnostics")) {
      if (entry.is_string()) { diags.push_back(entry.get<std::string>()); }
    }
    out.decalDiagnostics = std::move(diags);
  }
  readSize("meshBytes", out.meshBytes);
  readSize("texturePixels", out.texturePixels);
  readSize("imageGpuBytes", out.imageGpuBytes);
  readSize("imageGpuByteBudget", out.imageGpuByteBudget);
  readSize("sceneTriangles", out.sceneTriangles);
  readSize("shadowTriangles", out.shadowTriangles);
  readSize("sceneDrawCalls", out.sceneDrawCalls);
  readSize("shadowDrawCalls", out.shadowDrawCalls);
  readSize("fullscreenDrawCalls", out.fullscreenDrawCalls);
  readSize("totalDrawCalls", out.totalDrawCalls);
  readSize("totalTriangles", out.totalTriangles);
  readString("geometryCountScope", out.geometryCountScope);
  readSize("shadowLayers", out.shadowLayers);
  readInt("lights", out.lights);
  readString("pipeline", out.pipeline);
  readBool("gpuSkinning", out.gpuSkinning);
  readSize("skinnedDraws", out.skinnedDraws);
  readSize("skinnedSkeletons", out.skinnedSkeletons);
  readSize("skinPaletteBytes", out.skinPaletteBytes);
  readSize("instancedBatches", out.instancedBatches);
  readSize("instancedEntities", out.instancedEntities);
  readSize("instanceBufferBytes", out.instanceBufferBytes);
  readBool("gtaoEnabled", out.gtaoEnabled);
  readSize("gtaoTextureBytes", out.gtaoTextureBytes);
  return out;
}

Json renderReportToJson(const RenderReport &report) {
  Json out = Json::object();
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

  const auto writeOpt = [&](const char *key, const auto &opt) {
    if (opt.has_value()) { out[key] = *opt; }
  };

  writeOpt("device", report.device);
  writeOpt("loading", report.loading);
  writeOpt("width", report.width);
  writeOpt("height", report.height);
  writeOpt("vertices", report.vertices);
  writeOpt("renderCpuMs", report.renderCpuMs);
  writeOpt("gpuTimestampsSupported", report.gpuTimestampsSupported);
  writeOpt("gpuFrameMs", report.gpuFrameMs);
  if (report.camera.has_value()) {
    auto cam = *report.camera;
    cam.omittedFields_.reset();
    out["camera"] = schema::toJson_NativeGameFixedCamera(cam);
  }
  writeOpt("shadowMapSize", report.shadowMapSize);

  writeOpt("pointLights", report.pointLights);
  writeOpt("preparedImages", report.preparedImages);

  writeOpt("passes", report.passes);
  writeOpt("targetBytes", report.targetBytes);
  writeOpt("maxTargetBytes", report.maxTargetBytes);
  writeOpt("smaa", report.smaa);
  writeOpt("bloomMips", report.bloomMips);
  writeOpt("shadowTextureBytes", report.shadowTextureBytes);
  writeOpt("scenePipelineCount", report.scenePipelineCount);
  writeOpt("sceneMeshCount", report.sceneMeshCount);
  writeOpt("dynamicMeshAllocations", report.dynamicMeshAllocations);
  writeOpt("sceneImageTextureCount", report.sceneImageTextureCount);
  writeOpt("triangles", report.triangles);
  writeOpt("particleBytes", report.particleBytes);
  if (report.decalDiagnostics.has_value()) {
    Json arr = Json::array();
    for (const auto &entry : *report.decalDiagnostics) {
      arr.push_back(entry);
    }
    out["decalDiagnostics"] = std::move(arr);
  }
  writeOpt("meshBytes", report.meshBytes);
  writeOpt("texturePixels", report.texturePixels);
  writeOpt("imageGpuBytes", report.imageGpuBytes);
  writeOpt("imageGpuByteBudget", report.imageGpuByteBudget);
  writeOpt("sceneTriangles", report.sceneTriangles);
  writeOpt("shadowTriangles", report.shadowTriangles);
  writeOpt("sceneDrawCalls", report.sceneDrawCalls);
  writeOpt("shadowDrawCalls", report.shadowDrawCalls);
  writeOpt("fullscreenDrawCalls", report.fullscreenDrawCalls);
  writeOpt("totalDrawCalls", report.totalDrawCalls);
  writeOpt("totalTriangles", report.totalTriangles);
  writeOpt("geometryCountScope", report.geometryCountScope);
  writeOpt("shadowLayers", report.shadowLayers);
  writeOpt("lights", report.lights);
  writeOpt("pipeline", report.pipeline);
  writeOpt("gpuSkinning", report.gpuSkinning);
  writeOpt("skinnedDraws", report.skinnedDraws);
  writeOpt("skinnedSkeletons", report.skinnedSkeletons);
  writeOpt("skinPaletteBytes", report.skinPaletteBytes);
  writeOpt("instancedBatches", report.instancedBatches);
  writeOpt("instancedEntities", report.instancedEntities);
  writeOpt("instanceBufferBytes", report.instanceBufferBytes);
  writeOpt("gtaoEnabled", report.gtaoEnabled);
  writeOpt("gtaoTextureBytes", report.gtaoTextureBytes);
  return out;
}

Json renderReportToBoundaryJson(const RenderReport &report) {
  Json out = renderReportToJson(report);
  if (report.sky.has_value() && out.contains("sky") && out["sky"].is_object()) {
    if (report.sky->builds.has_value() ||
        report.sky->textureBytes.has_value() ||
        report.sky->maxMip.has_value() ||
        report.sky->ggxSamples.has_value()) {
      out["sky"]["enabled"] = report.sky->iblReady;
    }
  }
  return out;
}

Json tickTimingsToJson(const TickTimings &timings) {
  if (!timings.recorded) {
    return Json::object();
  }
  return {
      {"inputMs", timings.inputMs},
      {"checkpointMs", timings.checkpointMs},
      {"scriptsMs", timings.scriptsMs},
      {"commandsMs", timings.commandsMs},
      {"physicsMs", timings.physicsMs},
      {"spatialSyncMs", timings.spatialSyncMs},
      {"lateUpdateMs", timings.lateUpdateMs},
      {"gameplayMs", timings.gameplayMs},
      {"presentationMs", timings.presentationMs},
      {"totalMs", timings.totalMs},
  };
}

UiWidgetOverride uiWidgetOverrideFromJson(const Json &value) {
  UiWidgetOverride out;
  if (!value.is_object()) { return out; }
  if (value.contains("text") && value.at("text").is_string()) {
    out.text = value.at("text").get<std::string>();
  }
  if (value.contains("value") && value.at("value").is_number()) {
    out.value = value.at("value").get<double>();
  }
  if (value.contains("max") && value.at("max").is_number()) {
    out.max = value.at("max").get<double>();
  }
  if (value.contains("visible") && value.at("visible").is_boolean()) {
    out.visible = value.at("visible").get<bool>();
  }
  return out;
}

Json uiWidgetOverrideToJson(const UiWidgetOverride &overrideValue) {
  Json out = Json::object();
  if (overrideValue.text.has_value()) { out["text"] = *overrideValue.text; }
  if (overrideValue.value.has_value()) { out["value"] = *overrideValue.value; }
  if (overrideValue.max.has_value()) { out["max"] = *overrideValue.max; }
  if (overrideValue.visible.has_value()) {
    out["visible"] = *overrideValue.visible;
  }
  return out;
}

PlayerInputFrame playerInputFrameFromJson(const Json &value) {
  PlayerInputFrame out;
  if (!value.is_object()) {
    return out;
  }
  out.playerId = value.value("playerId", kNoPlayerId);
  out.sequence = value.value("sequence", std::uint32_t{0});
  if (value.contains("input") && value.at("input").is_object()) {
    out.input = tickInputFromJson(value.at("input"));
  }
  return out;
}

Json playerInputFrameToJson(const PlayerInputFrame &frame) {
  return {
      {"playerId", frame.playerId},
      {"sequence", frame.sequence},
      {"input", tickInputToJson(frame.input)},
  };
}

MultiplayerTickInput multiplayerTickInputFromJson(const Json &value) {
  MultiplayerTickInput out;
  if (!value.is_object()) {
    return out;
  }
  out.headlessServerMode = value.value("headlessServerMode", false);
  if (value.contains("players") && value.at("players").is_array()) {
    out.players.reserve(value.at("players").size());
    for (const auto &item : value.at("players")) {
      out.players.push_back(playerInputFrameFromJson(item));
    }
  }
  return out;
}

Json multiplayerTickInputToJson(const MultiplayerTickInput &input) {
  Json players = Json::array();
  for (const auto &p : input.players) {
    players.push_back(playerInputFrameToJson(p));
  }
  return {
      {"players", std::move(players)},
      {"headlessServerMode", input.headlessServerMode},
  };
}

PlayerLifecycleEvent playerLifecycleEventFromJson(const Json &value) {
  if (!value.is_object()) {
    throw Error("snapshot_error", "Invalid player lifecycle event");
  }
  PlayerLifecycleEvent out;
  const auto kind = value.value("kind", std::string("join"));
  if (kind == "join") {
    out.kind = PlayerLifecycleEventKind::Join;
  } else if (kind == "leave") {
    out.kind = PlayerLifecycleEventKind::Leave;
  } else if (kind == "resume") {
    out.kind = PlayerLifecycleEventKind::Resume;
  } else {
    throw Error("snapshot_error", "Unknown player lifecycle event kind");
  }
  out.playerId = value.at("playerId").get<PlayerId>();
  out.spawnSlot = value.value("spawnSlot", std::uint32_t{0});
  out.controlledEntityId = value.value("controlledEntityId", std::string{});
  out.team = value.value("team", std::string{});
  return out;
}

Json playerLifecycleEventToJson(const PlayerLifecycleEvent &event) {
  const char *kind = "join";
  if (event.kind == PlayerLifecycleEventKind::Leave) {
    kind = "leave";
  } else if (event.kind == PlayerLifecycleEventKind::Resume) {
    kind = "resume";
  }
  Json out = {
      {"kind", kind},
      {"playerId", event.playerId},
      {"spawnSlot", event.spawnSlot},
      {"controlledEntityId", event.controlledEntityId},
  };
  if (!event.team.empty()) {
    out["team"] = event.team;
  }
  return out;
}

PlayerRosterEntry playerRosterEntryFromJson(const Json &value) {
  if (!value.is_object()) {
    throw Error("snapshot_error", "Invalid player roster entry");
  }
  PlayerRosterEntry out;
  out.playerId = value.at("playerId").get<PlayerId>();
  out.spawnSlot = value.at("spawnSlot").get<std::uint32_t>();
  out.controlledEntityId = value.value("controlledEntityId", std::string{});
  out.team = value.value("team", std::string{});
  if (value.contains("previousInput") && value.at("previousInput").is_object()) {
    out.previousInput = tickInputFromJson(value.at("previousInput"));
  }
  out.lastProcessedSeq = value.value("lastProcessedSeq", std::uint32_t{0});
  const auto state = value.value("connectionState", std::string("connected"));
  if (state == "connected") {
    out.connectionState = PlayerConnectionState::Connected;
  } else if (state == "disconnectedGrace") {
    out.connectionState = PlayerConnectionState::DisconnectedGrace;
  } else {
    throw Error("snapshot_error", "Unknown player connection state");
  }
  out.reconnectDeadlineTick = value.value("reconnectDeadlineTick", std::uint64_t{0});
  out.missingInputTicks = value.value("missingInputTicks", std::uint8_t{0});
  if (value.contains("cameraYawPitch") && value.at("cameraYawPitch").is_object()) {
    const auto &cam = value.at("cameraYawPitch");
    if (cam.contains("yaw") && cam.contains("pitch")) {
      out.cameraYawPitch =
          std::pair<double, double>{cam.at("yaw").get<double>(), cam.at("pitch").get<double>()};
    }
  }
  out.playerScore = value.value("playerScore", 0.0);
  if (value.contains("privateUiOverrides") && value.at("privateUiOverrides").is_object()) {
    for (const auto &[wid, ov] : value.at("privateUiOverrides").items()) {
      auto parsed = uiWidgetOverrideFromJson(ov);
      if (!parsed.empty()) {
        out.privateUiOverrides.emplace(wid, std::move(parsed));
      }
    }
  }
  return out;
}

Json playerRosterEntryToJson(const PlayerRosterEntry &entry) {
  Json privateUi = Json::object();
  for (const auto &[wid, ov] : entry.privateUiOverrides) {
    if (!ov.empty()) {
      privateUi[wid] = uiWidgetOverrideToJson(ov);
    }
  }
  Json out = {
      {"playerId", entry.playerId},
      {"spawnSlot", entry.spawnSlot},
      {"controlledEntityId", entry.controlledEntityId},
      {"team", entry.team},
      {"previousInput", tickInputToJson(entry.previousInput)},
      {"lastProcessedSeq", entry.lastProcessedSeq},
      {"connectionState", entry.connectionState == PlayerConnectionState::DisconnectedGrace
                              ? "disconnectedGrace"
                              : "connected"},
      {"reconnectDeadlineTick", entry.reconnectDeadlineTick},
      {"missingInputTicks", entry.missingInputTicks},
      {"playerScore", entry.playerScore},
      {"privateUiOverrides", std::move(privateUi)},
  };
  if (entry.cameraYawPitch.has_value()) {
    out["cameraYawPitch"] = {
        {"yaw", entry.cameraYawPitch->first},
        {"pitch", entry.cameraYawPitch->second},
    };
  }
  return out;
}

Json sessionInspectionToJson(const SessionInspection &inspection) {
  return {
      {"tick", inspection.tick},
      {"generation", inspection.generation},
      {"sceneId", inspection.sceneId},
      {"entities", inspection.entities},
      {"score", inspection.score},
      {"faulted", inspection.faulted},
      {"irrecoverable", inspection.irrecoverable},
      {"dimension", inspection.dimension},
  };
}

} // namespace nodetool::game::boundary
