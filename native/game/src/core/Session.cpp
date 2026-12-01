#include "Session.h"
#include "JsonSave.h"
#include "NativeGameJsonCodec.h"
#include "VisualHierarchy3D.h"
#include "boundary/RuntimeJsonCodec.h"
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
EM_JS(int, nativeGameEntropy, (unsigned char *destination, int length), {
  if (!globalThis.crypto || !globalThis.crypto.getRandomValues) { return 0; }
  try { globalThis.crypto.getRandomValues(HEAPU8.subarray(destination, destination + length)); return 1; }
  catch (_) { return 0; }
});
#endif
#include "assets/PreparedAssets.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <functional>
#include <random>
#include <set>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <variant>

namespace nodetool::game {
namespace {
constexpr const char *Build =
    "native-cpp-1-jolt5.3.0-layer32-quickjs2025-09-13-snapshot1-camera1-presentation1";
using Vector3 = std::array<double, 3>;
using Quaternion = std::array<double, 4>;

Quaternion multiply(const Quaternion &a, const Quaternion &b) {
  return {
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  };
}

Vector3 rotate(const Quaternion &q, const Vector3 &p) {
  const auto r = multiply(multiply(q, {p[0], p[1], p[2], 0}),
                          {-q[0], -q[1], -q[2], q[3]});
  return {r[0], r[1], r[2]};
}

const std::string &entityIdOf(const RuntimeEntity &entity) noexcept {
  return std::visit(
      [](const auto &e) -> const std::string & { return e.authored.id; },
      entity);
}

const std::optional<std::string> &
entityParentIdOf(const RuntimeEntity &entity) noexcept {
  return std::visit(
      [](const auto &e) -> const std::optional<std::string> & {
        return e.authored.parentId;
      },
      entity);
}

const std::vector<schema::NativeGameBehavior> &
entityBehaviorsOf(const RuntimeEntity &entity) noexcept {
  return std::visit(
      [](const auto &e) -> const std::vector<schema::NativeGameBehavior> & {
        return e.authored.behaviors;
      },
      entity);
}

const std::optional<schema::NativeGameGameplay> &
entityGameplayOf(const RuntimeEntity &entity) noexcept {
  return std::visit(
      [](const auto &e) -> const std::optional<schema::NativeGameGameplay> & {
        return e.authored.gameplay;
      },
      entity);
}

std::uint64_t entityRuntimeAgeOf(const RuntimeEntity &entity) noexcept {
  return std::visit([](const auto &e) { return e.runtimeAge; }, entity);
}

void setEntityRuntimeAge(RuntimeEntity &entity, std::uint64_t age) noexcept {
  std::visit([age](auto &e) { e.runtimeAge = age; }, entity);
}

void setEntitySpawnTick(RuntimeEntity &entity, std::uint64_t tick) noexcept {
  std::visit([tick](auto &e) { e.spawnTick = tick; }, entity);
}

std::string behaviorKey(std::string_view entityId,
                        std::string_view behaviorId) {
  std::string out;
  out.reserve(entityId.size() + 1 + behaviorId.size());
  out.append(entityId);
  out.push_back('/');
  out.append(behaviorId);
  return out;
}

std::string digest(const std::string &text) {
  return assetDigest(std::vector<std::uint8_t>(text.begin(), text.end()));
}

int compareJsonCanonical(const Json &a, const Json &b) noexcept {
  if (a.is_number() && b.is_number()) {
    const double da = a.get<double>();
    const double db = b.get<double>();
    if (da < db) { return -1; }
    if (da > db) { return 1; }
    if (a.type() != b.type()) { return a.type() < b.type() ? -1 : 1; }
    return 0;
  }
  if (a.type() != b.type()) { return a.type() < b.type() ? -1 : 1; }
  switch (a.type()) {
    case Json::value_t::null:
    case Json::value_t::discarded:
      return 0;
    case Json::value_t::boolean: {
      const bool ba = a.get<bool>(), bb = b.get<bool>();
      return ba == bb ? 0 : (ba ? 1 : -1);
    }
    case Json::value_t::string: {
      const auto &sa = a.get_ref<const std::string &>();
      const auto &sb = b.get_ref<const std::string &>();
      if (sa < sb) { return -1; }
      if (sa > sb) { return 1; }
      return 0;
    }
    case Json::value_t::array: {
      const std::size_t n = std::min(a.size(), b.size());
      for (std::size_t i = 0; i < n; ++i) {
        if (const int cmp = compareJsonCanonical(a[i], b[i]); cmp != 0) {
          return cmp;
        }
      }
      if (a.size() < b.size()) { return -1; }
      if (a.size() > b.size()) { return 1; }
      return 0;
    }
    case Json::value_t::object: {
      auto ia = a.begin(), ib = b.begin();
      while (ia != a.end() && ib != b.end()) {
        if (ia.key() < ib.key()) { return -1; }
        if (ia.key() > ib.key()) { return 1; }
        if (const int cmp = compareJsonCanonical(ia.value(), ib.value());
            cmp != 0) {
          return cmp;
        }
        ++ia;
        ++ib;
      }
      if (ia == a.end() && ib == b.end()) { return 0; }
      return ia == a.end() ? -1 : 1;
    }
    default:
      return 0;
  }
}

using EventFieldValue =
    std::variant<std::string_view, double, bool, const schema::OpaqueJson *>;

struct EventFieldList {
  std::array<std::pair<std::string_view, EventFieldValue>, 6> items;
  std::size_t count = 0;
  void push(std::string_view k, EventFieldValue v) noexcept {
    items[count++] = {k, v};
  }
};

EventFieldList extractEventFields(const schema::NativeGameEvent &ev) noexcept {
  EventFieldList out;
  if (const auto *c = std::get_if<schema::NativeGameEventOption0>(&ev)) {
    if (!c->omittedFields_.test(schema::NativeGameEventOption0::kOmitted_a)) {
      out.push("a", std::string_view{c->a});
    }
    if (!c->omittedFields_.test(schema::NativeGameEventOption0::kOmitted_b)) {
      out.push("b", std::string_view{c->b});
    }
    if (c->normalX.has_value()) { out.push("normalX", *c->normalX); }
    if (c->normalY.has_value()) { out.push("normalY", *c->normalY); }
    if (!c->omittedFields_.test(
            schema::NativeGameEventOption0::kOmitted_phase)) {
      out.push("phase", schema::toJsonString(c->phase));
    }
    if (!c->omittedFields_.test(
            schema::NativeGameEventOption0::kOmitted_sensor)) {
      out.push("sensor", c->sensor);
    }
  } else if (const auto *e = std::get_if<schema::NativeGameEventOption1>(&ev)) {
    if (e->data.has_value()) { out.push("data", &*e->data); }
    if (e->entityId.has_value()) {
      out.push("entityId", std::string_view{*e->entityId});
    }
    if (!e->omittedFields_.test(
            schema::NativeGameEventOption1::kOmitted_kind)) {
      out.push("kind", std::string_view{e->kind});
    }
    if (!e->omittedFields_.test(
            schema::NativeGameEventOption1::kOmitted_name)) {
      out.push("name", std::string_view{e->name});
    }
  } else if (const auto *col =
                 std::get_if<schema::NativeGameEventOption2>(&ev)) {
    if (!col->omittedFields_.test(
            schema::NativeGameEventOption2::kOmitted_entityId)) {
      out.push("entityId", std::string_view{col->entityId});
    }
    if (!col->omittedFields_.test(
            schema::NativeGameEventOption2::kOmitted_kind)) {
      out.push("kind", std::string_view{col->kind});
    }
  } else if (const auto *se =
                 std::get_if<schema::NativeGameEventOption3>(&ev)) {
    if (!se->omittedFields_.test(
            schema::NativeGameEventOption3::kOmitted_kind)) {
      out.push("kind", std::string_view{se->kind});
    }
    if (!se->omittedFields_.test(
            schema::NativeGameEventOption3::kOmitted_sceneId)) {
      out.push("sceneId", std::string_view{se->sceneId});
    }
  }
  return out;
}

int compareNativeGameEvent(const schema::NativeGameEvent &a,
                           const schema::NativeGameEvent &b) {
  if (std::holds_alternative<schema::OpaqueJson>(a) ||
      std::holds_alternative<schema::OpaqueJson>(b)) {
    return compareJsonCanonical(schema::toJson(a), schema::toJson(b));
  }
  const auto fa = extractEventFields(a);
  const auto fb = extractEventFields(b);
  const std::size_t n = std::min(fa.count, fb.count);
  for (std::size_t i = 0; i < n; ++i) {
    if (fa.items[i].first < fb.items[i].first) { return -1; }
    if (fa.items[i].first > fb.items[i].first) { return 1; }
    const auto &va = fa.items[i].second;
    const auto &vb = fb.items[i].second;
    if (const auto *sa = std::get_if<std::string_view>(&va)) {
      const auto &sb = std::get<std::string_view>(vb);
      if (*sa < sb) { return -1; }
      if (*sa > sb) { return 1; }
    } else if (const auto *da = std::get_if<double>(&va)) {
      const double db = std::get<double>(vb);
      if (*da < db) { return -1; }
      if (*da > db) { return 1; }
    } else if (const auto *ba = std::get_if<bool>(&va)) {
      const bool bb = std::get<bool>(vb);
      if (*ba != bb) { return *ba ? 1 : -1; }
    } else if (const auto *oa = std::get_if<const schema::OpaqueJson *>(&va)) {
      const auto *ob = std::get<const schema::OpaqueJson *>(vb);
      if ((*oa)->raw != ob->raw) {
        if (const int cmp = compareJsonCanonical(schema::toJson(**oa),
                                                 schema::toJson(*ob));
            cmp != 0) {
          return cmp;
        }
      }
    }
  }
  if (fa.count < fb.count) { return -1; }
  if (fa.count > fb.count) { return 1; }
  return 0;
}

void canonicalNumbers(Json &value) {
  if (value.is_number_float()) {
    const auto number = value.get<double>();
    if (number == 0) {
      value = 0;
    } else if (std::floor(number) == number &&
               std::abs(number) <= 9007199254740991.) {
      value = static_cast<std::int64_t>(number);
    }
  } else if (value.is_structured()) {
    for (auto &child : value) {
      canonicalNumbers(child);
    }
  }
}

std::string authenticate(const std::array<std::uint8_t, 32> &key,
                         const Json &data) {
  std::vector<std::uint8_t> inner(64, 0x36), outer(64, 0x5c);
  for (std::size_t i = 0; i < key.size(); ++i) {
    inner[i] ^= key[i];
    outer[i] ^= key[i];
  }
  auto canonical = data;
  canonicalNumbers(canonical);
  auto text = canonical.dump();
  inner.insert(inner.end(), text.begin(), text.end());
  const auto hash = assetDigest(inner);
  for (std::size_t i = 0; i < hash.size(); i += 2) {
    outer.push_back(
        static_cast<std::uint8_t>(std::stoul(hash.substr(i, 2), nullptr, 16)));
  }
  return assetDigest(outer);
}

struct ContactKey {
  std::string_view first;
  std::string_view second;
  bool sensor = false;
  auto operator<=>(const ContactKey &) const = default;
};

ContactKey contactKeyOf(const ContactEvent &contact) noexcept {
  if (contact.a <= contact.b) { return {contact.a, contact.b, contact.sensor}; }
  return {contact.b, contact.a, contact.sensor};
}

void finiteTree(const Json &value, std::size_t depth = 0) {
  if (depth > 64) {
    throw Error("snapshot_error", "Snapshot nesting exceeds limit");
  }
  if (value.is_number_float() && !std::isfinite(value.get<double>())) {
    throw Error("snapshot_error", "Nonfinite snapshot value");
  }
  if (value.is_structured()) {
    for (const auto &item : value) {
      finiteTree(item, depth + 1);
    }
  }
}

constexpr int kMaxFlushRounds = 16;

// Collects all entities reachable from `roots` via `parentId` links and returns
// their indices in `entities` ordered strictly children-before-parents
// (descending hierarchy depth, then reverse entity ID for deterministic order).
std::vector<std::size_t> collectCascadeDestroyOrder(
    std::span<const RuntimeEntity> entities,
    const std::vector<std::string> &roots) {
  if (roots.empty() || entities.empty()) { return {}; }
  std::unordered_map<std::string_view, std::size_t> byId;
  std::unordered_map<std::string_view, std::vector<std::size_t>> children;
  byId.reserve(entities.size());
  for (std::size_t i = 0; i < entities.size(); ++i) {
    const auto &id = entityIdOf(entities[i]);
    byId.emplace(id, i);
    if (const auto &parentId = entityParentIdOf(entities[i]);
        parentId.has_value()) {
      children[*parentId].push_back(i);
    }
  }
  std::vector<bool> visited(entities.size(), false);
  std::vector<std::size_t> queue;
  for (const auto &rootId : roots) {
    const auto found = byId.find(rootId);
    if (found != byId.end() && !visited[found->second]) {
      visited[found->second] = true;
      queue.push_back(found->second);
    }
  }
  for (std::size_t head = 0; head < queue.size(); ++head) {
    const std::size_t idx = queue[head];
    const auto &id = entityIdOf(entities[idx]);
    if (const auto cIt = children.find(id); cIt != children.end()) {
      for (const std::size_t childIdx : cIt->second) {
        if (!visited[childIdx]) {
          visited[childIdx] = true;
          queue.push_back(childIdx);
        }
      }
    }
  }
  if (queue.empty()) { return {}; }

  std::vector<std::size_t> depths(entities.size(), 0);
  for (const std::size_t idx : queue) {
    std::size_t depth = 0;
    std::size_t cursor = idx;
    while (depth < entities.size()) {
      const auto &parentId = entityParentIdOf(entities[cursor]);
      if (!parentId.has_value()) { break; }
      const auto parentFound = byId.find(*parentId);
      if (parentFound == byId.end()) { break; }
      ++depth;
      cursor = parentFound->second;
    }
    depths[idx] = depth;
  }

  std::sort(queue.begin(), queue.end(), [&](std::size_t a, std::size_t b) {
    if (depths[a] != depths[b]) { return depths[a] > depths[b]; }
    return entityIdOf(entities[a]) > entityIdOf(entities[b]);
  });
  return queue;
}

struct TaggedCommand {
  std::string sourceEntityId;
  ScriptCommandVariant command;
};

bool isTransitionCommand(const ScriptCommandVariant &command) noexcept {
  return std::visit(
      [](const auto &dimCmd) {
        return std::holds_alternative<schema::NativeGameScriptCommandTransition>(
            dimCmd);
      },
      command);
}

std::optional<std::string_view>
findUiWidgetKind(const schema::NativeGame3dDocument &doc,
                 std::string_view widgetId) noexcept {
  if (!doc.ui.has_value()) { return std::nullopt; }
  for (const auto &node : doc.ui->nodes) {
    if (const auto *p =
            std::get_if<schema::NativeGameUiTreeNodesItemPanel>(&node)) {
      if (p->id == widgetId) { return std::string_view{"panel"}; }
    } else if (const auto *t =
                   std::get_if<schema::NativeGameUiTreeNodesItemText>(&node)) {
      if (t->id == widgetId) { return std::string_view{"text"}; }
    } else if (const auto *b =
                   std::get_if<schema::NativeGameUiTreeNodesItemBar>(&node)) {
      if (b->id == widgetId) { return std::string_view{"bar"}; }
    }
  }
  return std::nullopt;
}

bool sceneExistsInDocument(const schema::NativeGameDocument &doc,
                           std::string_view targetSceneId) noexcept {
  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&doc)) {
    return std::any_of(
        doc3d->scenes.begin(), doc3d->scenes.end(),
        [&](const auto &s) { return s.id == targetSceneId; });
  }
  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
    return std::any_of(
        doc2d->scenes.begin(), doc2d->scenes.end(),
        [&](const auto &s) { return s.id == targetSceneId; });
  }
  return false;
}

void validateSaveMapData(const std::map<std::string, schema::OpaqueJson> &data) {
  Json obj = Json::object();
  for (const auto &[k, v] : data) {
    obj[k] = schema::toJson(v);
  }
  validateSaveData(obj);
}

Json serializeRuntimeEntityForSnapshot(const RuntimeEntity &entity) {
  if (const auto *e3d = std::get_if<RuntimeEntity3D>(&entity)) {
    return boundary::runtimeEntity3DToJson(*e3d);
  }
  const auto &e2d = std::get<RuntimeEntity2D>(entity);
  Json out = boundary::runtimeEntity2DToJson(e2d);
  if (e2d.touching.has_value()) {
    out["grounded"] = e2d.touching->down;
  }
  return out;
}

Json serializeContactForSnapshot(const ContactEvent &contact) {
  Json out = {{"a", contact.a}, {"b", contact.b}, {"sensor", contact.sensor}};
  if (!contact.phase.empty()) { out["phase"] = contact.phase; }
  if (contact.normalX.has_value()) { out["normalX"] = *contact.normalX; }
  if (contact.normalY.has_value()) { out["normalY"] = *contact.normalY; }
  if (contact.normal.has_value()) {
    out["normal"] = Json::array(
        {(*contact.normal)[0], (*contact.normal)[1], (*contact.normal)[2]});
  }
  return out;
}

MusicVoiceState
musicEventToVoiceState(const schema::NativePresentationEvent &ev) {
  MusicVoiceState out;
  if (const auto *p =
          std::get_if<schema::NativePresentationEventOption1>(&ev)) {
    out.id = p->id;
    out.assetId = p->assetId;
    out.bus = p->bus;
    out.volume = static_cast<float>(p->volume);
    out.loop = p->loop;
    out.music = p->music;
    out.startTick =
        static_cast<std::uint64_t>(p->startTick.value_or(p->tick));
    if (p->position.has_value()) {
      if (const auto *v3 =
              std::get_if<std::array<double, 3>>(&*p->position)) {
        out.position = std::array<float, 3>{static_cast<float>((*v3)[0]),
                                            static_cast<float>((*v3)[1]),
                                            static_cast<float>((*v3)[2])};
      } else if (const auto *v2 =
                     std::get_if<schema::NativeGame2dVector>(&*p->position)) {
        out.position = std::array<float, 3>{static_cast<float>(v2->x),
                                            static_cast<float>(v2->y), 0.0f};
      }
    }
  }
  return out;
}

schema::NativePresentationEvent
voiceStateToMusicEvent(const MusicVoiceState &v, std::uint64_t generation,
                       bool is2D) {
  schema::NativePresentationEventOption1 p;
  p.generation = static_cast<std::int64_t>(generation);
  p.tick = static_cast<std::int64_t>(v.startTick);
  p.id = v.id;
  p.presentationType = "audio";
  p.kind = "play";
  p.assetId = v.assetId;
  p.volume = static_cast<double>(v.volume);
  p.loop = v.loop;
  p.bus = v.bus;
  p.music = v.music;
  p.startTick = static_cast<std::int64_t>(v.startTick);
  if (v.position.has_value()) {
    if (is2D) {
      schema::NativeGame2dVector pos2d;
      pos2d.x = (*v.position)[0];
      pos2d.y = (*v.position)[1];
      pos2d.omittedFields_.reset();
      p.position = pos2d;
    } else {
      p.position = std::array<double, 3>{(*v.position)[0], (*v.position)[1],
                                         (*v.position)[2]};
    }
  }
  p.omittedFields_.reset();
  return p;
}

schema::NativeFrame2DQueryResultsItem
toFrameQueryResult(const SpatialQueryResult &q) {
  schema::NativeFrame2DQueryResultsItem out;
  out.queryId = q.queryId;
  out.ownerId = q.ownerId;
  out.hit = q.hit;
  out.entityId = q.entityId;
  out.fraction = q.fraction;
  if (q.position.has_value()) {
    if (const auto *v3 = std::get_if<Vec3>(&*q.position)) {
      out.position = *v3;
    } else if (const auto *v2 =
                   std::get_if<schema::NativeGame2dVector>(&*q.position)) {
      out.position = *v2;
    }
  }
  if (q.normal.has_value()) {
    if (const auto *v3 = std::get_if<Vec3>(&*q.normal)) {
      out.normal = *v3;
    }
  }
  out.omittedFields_.reset();
  return out;
}

void mergeVisualOverride2D(schema::NativeGame2dVisualOverride &target,
                           const schema::NativeGame2dVisualOverride &patch) {
  if (patch.frame.has_value()) { target.frame = patch.frame; }
  if (patch.tint.has_value()) { target.tint = patch.tint; }
  if (patch.opacity.has_value()) { target.opacity = patch.opacity; }
  if (patch.flipX.has_value()) { target.flipX = patch.flipX; }
  if (patch.rotation.has_value()) { target.rotation = patch.rotation; }
  if (patch.scaleX.has_value()) { target.scaleX = patch.scaleX; }
  if (patch.scaleY.has_value()) { target.scaleY = patch.scaleY; }
}

bool validBoundedDouble(double value) noexcept {
  return std::isfinite(value) && std::abs(value) <= 1000000.0;
}

void validateTypedInput(const TickInput &input, bool is2D) {
  if (input.move.has_value()) {
    bool valid = false;
    if (is2D) {
      if (const auto *v2 =
              std::get_if<schema::NativeGame2dVector>(&*input.move)) {
        valid = validBoundedDouble(v2->x) && validBoundedDouble(v2->y);
      }
    } else {
      if (const auto *v3 = std::get_if<Vec3>(&*input.move)) {
        valid = validBoundedDouble((*v3)[0]) && validBoundedDouble((*v3)[1]) &&
                validBoundedDouble((*v3)[2]);
      }
    }
    if (!valid) {
      throw Error("validation_error",
                  is2D
                      ? "2D input.move must be an {x,y} object with finite bounded numbers"
                      : "3D input.move must be a three-number tuple with finite bounded numbers",
                  "input.move");
    }
  }
  if (input.look.has_value()) {
    if (!validBoundedDouble(input.look->x) ||
        !validBoundedDouble(input.look->y)) {
      throw Error("validation_error",
                  "input.look must contain finite bounded numbers",
                  "input.look");
    }
  }
  if (!input.loaded.empty()) {
    validateLoadedSaves(input.loaded);
  }
  if (!input.extras.empty()) {
    std::size_t bytes = 0;
    for (const auto &[k, v] : input.extras) {
      bytes += k.size() + v.raw.size();
      if (bytes > 65536) {
        throw Error("validation_error", "Input must be bounded object");
      }
    }
  }
}

void applyHealthDelta(RuntimeEntity &entity, double delta) {
  std::visit(
      [delta](auto &e) {
        auto &gp = e.authored.gameplay;
        if (!gp.has_value()) {
          gp = schema::NativeGameGameplay{};
          gp->omittedFields_.set();
        }
        const double cur =
            gp->omittedFields_.test(schema::NativeGameGameplay::kOmitted_health)
                ? 100.0
                : gp->health;
        gp->health = std::clamp(cur + delta, 0.0, 1'000'000.0);
        gp->omittedFields_.reset(schema::NativeGameGameplay::kOmitted_health);
      },
      entity);
}

void eraseMusicById(std::vector<schema::NativePresentationEvent> &music,
                    std::string_view id) {
  music.erase(
      std::remove_if(music.begin(), music.end(),
                     [&](const schema::NativePresentationEvent &m) {
                       if (const auto *p =
                               std::get_if<schema::NativePresentationEventOption1>(
                                   &m)) {
                         return p->id == id;
                       }
                       return false;
                     }),
      music.end());
}
} // namespace

std::string_view Session::buildIdentity() noexcept { return Build; }

Session::Session(schema::NativeGameDocument document, std::uint32_t seed)
    : Session(schema::toJson_NativeGameDocument(document), seed) {}

Session::Session(Json document, std::uint32_t seed)
    : document_(validateDocument(std::move(document))), rng_(seed),
      seed_(seed) {
#ifdef __EMSCRIPTEN__
  if (!nativeGameEntropy(snapshotKey_.data(),
                         static_cast<int>(snapshotKey_.size()))) {
    throw Error("unavailable_capability",
                "Secure snapshot entropy is unavailable");
  }
#else
  std::random_device random;
  for (auto &value : snapshotKey_) {
    value = static_cast<std::uint8_t>(random());
  }
#endif
  documentDigest_ = digest(document_.dump());
  manifestDigest_ = digest(document_.at("assets").dump());
  typedDocument_ = schema::fromJson_NativeGameDocument(document_);
  is2D_ = std::holds_alternative<schema::NativeGame2dDocument>(typedDocument_);
  if (const auto *doc3d =
          std::get_if<schema::NativeGame3dDocument>(&typedDocument_)) {
    if (doc3d->camera.has_value()) {
      if (const auto *fp =
              std::get_if<schema::NativeGameFirstPersonCamera>(&*doc3d->camera)) {
        firstPersonCamera_ = *fp;
        cameraYawPitch_ = std::pair<double, double>{fp->yaw, fp->pitch};
      }
    }
    for (const auto &s : doc3d->scripts) {
      scripts_.validateSource(s.source, s.id);
      sources_[s.id] = ScriptSource{s.source, digest(s.source)};
    }
    openScene(doc3d->initialSceneId);
    particlePresentation_ = std::make_unique<ParticlePresentation3D>(seed_);
    const auto initialFrame = baseFrameTyped();
    particlePresentation_->stepTyped(
        std::get<schema::NativeFrame3D>(initialFrame), {});
  } else if (const auto *doc2d =
                 std::get_if<schema::NativeGame2dDocument>(&typedDocument_)) {
    for (const auto &s : doc2d->scripts) {
      scripts_.validateSource(s.source, s.id);
      sources_[s.id] = ScriptSource{s.source, digest(s.source)};
    }
    openScene(doc2d->initialSceneId);
  } else {
    throw Error("validation_error", "Unsupported document dimension");
  }
}

void Session::requireRecoverable() const {
  if (irrecoverable_) {
    throw Error("session_faulted",
                "Session recovery failed; create a new session");
  }
}

void Session::createSpatialWorld() {
  if (!is2D_) {
    physics_ = makeSpatialWorldTyped(entities_, false);
    return;
  }
  const auto &doc2d = std::get<schema::NativeGame2dDocument>(typedDocument_);
  schema::NativeGame2dVector gravity =
      doc2d.omittedFields_.test(schema::NativeGame2dDocument::kOmitted_gravity)
          ? schema::NativeGame2dVector{0.0, -9.81}
          : doc2d.gravity;
  for (const auto &scene : doc2d.scenes) {
    if (scene.id == sceneId_ && scene.gravity.has_value()) {
      gravity = *scene.gravity;
      break;
    }
  }
  physics_ = makeSpatialWorldTyped(entities_, true, gravity, 60.0);
}

void Session::cacheAuthoredOrder(const std::string &sceneId,
                                 std::span<const RuntimeEntity> entities) {
  auto nextSceneId = sceneId;
  std::map<std::string, std::size_t> order;
  std::size_t next = is2D_ ? 128 : 0;
  for (const auto &entity : entities) {
    order[entityIdOf(entity)] = next++;
  }
  authoredOrderSeed_.swap(order);
  authoredOrderSceneId_.swap(nextSceneId);
}

void Session::openScene(const std::string &id) {
  sceneId_ = id;
  uiOverrides_.clear();
  entities_ = resolvePrefabsTyped(typedDocument_, id);
  cacheAuthoredOrder(id, entities_);
  std::sort(entities_.begin(), entities_.end(),
            [](const RuntimeEntity &a, const RuntimeEntity &b) {
              return entityIdOf(a) < entityIdOf(b);
            });
  for (const auto &e : entities_) {
    usedIds_.insert(entityIdOf(e));
  }
  createSpatialWorld();
  states_.clear();
  timers_.clear();
  started_.clear();
  contacts_.clear();
  queries_.clear();
  removed_.clear();
}

ScriptResult Session::invokeTyped(const std::string &entityId,
                                  const schema::NativeGameBehavior &behavior,
                                  const TickInput &input,
                                  const ScriptWorld &world,
                                  const ScriptLifecycle &lifecycle) {
  const auto id = behaviorKey(entityId, behavior.id);
  const auto source = sources_.find(behavior.scriptId);
  if (source == sources_.end()) {
    throw Error("script_error", "Missing script");
  }
  ScriptCall call;
  call.dimension = is2D_ ? "2d" : "3d";
  call.camera = scriptCamera_;
  call.entityId = entityId;
  call.behaviorId = behavior.id;
  call.scriptId = behavior.scriptId;
  call.source = source->second.source;
  call.sourceDigest = source->second.digest;
  call.tick = tick_;
  if (const auto st = states_.find(id); st != states_.end()) {
    call.state = st->second;
  } else {
    call.state = schema::OpaqueJson{"{}"};
  }
  call.props = behavior.props;
  for (const auto &event : events_) {
    bool matches = true;
    if (const auto *em = std::get_if<schema::NativeGameEventOption1>(&event)) {
      matches = !em->entityId.has_value() || *em->entityId == entityId;
    } else if (const auto *col =
                   std::get_if<schema::NativeGameEventOption2>(&event)) {
      matches = col->entityId == entityId;
    } else if (const auto *op = std::get_if<schema::OpaqueJson>(&event)) {
      const Json parsed = schema::toJson(*op);
      matches = !parsed.contains("entityId") || parsed.at("entityId") == entityId;
    }
    if (matches) {
      call.events.push_back(schema::OpaqueJson{schema::toJson(event).dump()});
    }
  }
  for (const auto &q : queries_) {
    if (q.ownerId == entityId) {
      call.queryResults.push_back(q);
    }
  }
  call.lifecycle = lifecycle;
  call.rngState = rng_;
  if (const auto tm = timers_.find(id); tm != timers_.end()) {
    call.timers = tm->second;
  }
  call.input = input;
  call.limits.maxCommands = static_cast<int>(behavior.maxCommands);
  call.limits.maxTickMs = std::max(1, static_cast<int>(std::ceil(behavior.maxTickMs)));
  call.limits.maxStateBytes = static_cast<int>(behavior.maxStateBytes);
  call.limits.maxTimers = static_cast<int>(behavior.maxTimers);

  auto result = scripts_.invokeTyped(call, world, behavior.maxTickMs);
  for (const auto &log : result.logs) {
    if (logs_.size() >= 256) {
      throw Error("resource_limit", "Tick log limit exceeded");
    }
    schema::NativeFrame2DLogsItem item;
    item.entityId = entityId;
    item.behaviorId = behavior.id;
    item.tick = static_cast<std::int64_t>(tick_);
    item.message = log;
    item.omittedFields_.reset();
    logs_.push_back(std::move(item));
  }
  states_[id] = result.state;
  timers_[id] = result.timers;
  rng_ = result.rngState;
  started_[id] = true;
  return result;
}

Json Session::step(const Json &input) {
  requireRecoverable();
  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  if (!input.is_object() || (!input.empty() && input.dump().size() > 65536)) {
    throw Error("validation_error", "Input must be bounded object");
  }
  if (!input.empty()) {
    if (input.contains("move")) {
      const auto &move = input.at("move");
      const bool twoDimensional = is2D_;
      const auto validNumber = [](const Json &value) {
        return value.is_number() && std::isfinite(value.get<double>()) &&
               std::abs(value.get<double>()) <= 1000000.;
      };
      bool valid =
          twoDimensional
              ? move.is_object() && move.size() == 2 && move.contains("x") &&
                    move.contains("y") && validNumber(move.at("x")) &&
                    validNumber(move.at("y"))
              : move.is_array() && move.size() == 3 &&
                    std::all_of(move.begin(), move.end(), validNumber);
      if (!valid) {
        throw Error(
            "validation_error",
            twoDimensional
                ? "2D input.move must be an {x,y} object with finite bounded numbers"
                : "3D input.move must be a three-number tuple with finite bounded numbers",
            "input.move");
      }
    }
    if (input.contains("jump") && !input.at("jump").is_boolean()) {
      throw Error("validation_error", "input.jump must be boolean",
                  "input.jump");
    }
    if (input.contains("look")) {
      const auto &look = input.at("look");
      if (!look.is_object() || look.size() != 2 || !look.contains("x") ||
          !look.contains("y")) {
        throw Error("validation_error", "input.look must be an {x,y} object",
                    "input.look");
      }
      for (const auto &value : look) {
        if (!value.is_number() || !std::isfinite(value.get<double>()) ||
            std::abs(value.get<double>()) > 1000000.) {
          throw Error("validation_error",
                      "input.look must contain finite bounded numbers",
                      "input.look");
        }
      }
    }
    finiteTree(input);
    if (input.contains("loaded")) {
      validateLoadedSaves(input.at("loaded"));
    }
  }
  const TickInput typedInput =
      input.empty() ? TickInput{} : boundary::tickInputFromJson(input);
  return schema::toJson(stepTyped(typedInput));
}

schema::NativeFrame Session::stepTyped(const TickInput &input) {
  requireRecoverable();
  using Clock = std::chrono::steady_clock;
  const auto timingStart = recordTimings_ ? Clock::now() : Clock::time_point{};
  auto phaseStart = timingStart;
  const auto measure = [&](const char *name) {
    if (recordTimings_) {
      const auto now = Clock::now();
      timings_[name] =
          std::chrono::duration<double, std::milli>(now - phaseStart).count();
      phaseStart = now;
    }
  };
  if (recordTimings_) {
    timings_ = Json::object();
  }

  if (faulted_) {
    throw Error("session_faulted", "Session requires restore or restart");
  }
  validateTypedInput(input, is2D_);
  measure("inputMs");

  struct TickRollback {
    bool hasFullCheckpoint = false;
    InternalCheckpoint fullCheckpoint;
    bool savedScriptState = false;
    std::map<std::string, schema::OpaqueJson> states;
    std::map<std::string, std::vector<TimerEntry>> timers;
    std::map<std::string, bool> started;
    std::vector<RuntimeEntity> removed;
    std::optional<std::pair<double, double>> cameraYawPitch;
    std::uint32_t rng = 1;
  } rb;
  rb.rng = rng_;
  rb.cameraYawPitch = cameraYawPitch_;
  measure("checkpointMs");

  try {
    checkCancellation();
    if (firstPersonCamera_.has_value() && cameraYawPitch_.has_value()) {
      const auto &camera = *firstPersonCamera_;
      const double lookX = input.look.has_value() ? input.look->x : 0.0;
      const double lookY = input.look.has_value() ? input.look->y : 0.0;
      const double yaw = cameraYawPitch_->first - lookX * camera.sensitivity;
      cameraYawPitch_->first = std::remainder(yaw, 2 * std::acos(-1.));
      cameraYawPitch_->second = std::clamp(
          cameraYawPitch_->second - lookY * camera.sensitivity, camera.minPitch,
          camera.maxPitch);
    }

    bool anyBehaviors = !removed_.empty();
    std::map<std::string, MovementIntent> intents;
    const bool jumpEdge = input.jump && !previousInput_.jump;
    for (const auto &e : entities_) {
      if (!anyBehaviors && !entityBehaviorsOf(e).empty()) {
        anyBehaviors = true;
      }
      if (!is2D_) {
        const auto &e3d = std::get<RuntimeEntity3D>(e);
        if (e3d.authored.character.has_value()) {
          MovementIntent intent;
          intent.move = input.move.value_or(Vec3{0.0, 0.0, 0.0});
          intent.jump = jumpEdge;
          intent.actions = input.actions;
          intents.emplace(e3d.authored.id, std::move(intent));
        }
      } else {
        const auto &e2d = std::get<RuntimeEntity2D>(e);
        if (e2d.authored.body2d.has_value() && input.move.has_value()) {
          MovementIntent intent;
          intent.move = *input.move;
          intent.jump = jumpEdge;
          intent.actions = input.actions;
          intents.emplace(e2d.authored.id, std::move(intent));
        }
      }
    }

    if (anyBehaviors) {
      scriptCamera_ = resolveCameraAimTyped();
    } else {
      scriptCamera_ = ScriptCameraAim{};
    }

    std::vector<schema::NativeSaveRequest> stagedHostRequests;
    ScriptHost::TickBudgetScope scriptBudget(scripts_);
    std::vector<TaggedCommand> commands;
    std::unordered_set<std::string> destroyedThisTick;
    bool leavingScene = false;
    logs_.clear();

    if (anyBehaviors) {
      const ScriptWorld scriptWorld(entities_);
      std::map<std::string, std::vector<ContactEvent>> contactIndex;
      for (const auto &event : events_) {
        if (const auto *c =
                std::get_if<schema::NativeGameEventOption0>(&event)) {
          ContactEvent ce;
          ce.kind = "contact";
          ce.a = c->a;
          ce.b = c->b;
          ce.sensor = c->sensor;
          ce.phase = std::string(schema::toJsonString(c->phase));
          ce.normalX = c->normalX;
          ce.normalY = c->normalY;
          contactIndex[ce.a].push_back(ce);
          contactIndex[ce.b].push_back(std::move(ce));
        }
      }
      rb.states = states_;
      rb.timers = timers_;
      rb.started = started_;
      rb.removed = removed_;
      rb.savedScriptState = true;

      for (const auto &e : removed_) {
        const auto &eid = entityIdOf(e);
        for (const auto &b : entityBehaviorsOf(e)) {
          checkCancellation();
          scriptBudget.checkBudget();
          ScriptLifecycle life;
          life.destroy = true;
          auto result = invokeTyped(eid, b, input, scriptWorld, life);
          for (auto &c : result.commands) {
            commands.push_back(TaggedCommand{eid, std::move(c)});
          }
          const auto k = behaviorKey(eid, b.id);
          states_.erase(k);
          timers_.erase(k);
          started_.erase(k);
          if (commands.size() > 4096) {
            throw Error("resource_limit", "Tick command limit exceeded");
          }
        }
      }
      removed_.clear();

      for (const auto &e : entities_) {
        const auto &eid = entityIdOf(e);
        const auto &behaviors = entityBehaviorsOf(e);
        if (behaviors.empty()) { continue; }
        for (const auto &b : behaviors) {
          checkCancellation();
          scriptBudget.checkBudget();
          const auto k = behaviorKey(eid, b.id);
          const auto stIt = started_.find(k);
          const bool started = (stIt != started_.end() && stIt->second);
          ScriptLifecycle life;
          life.start = !started;
          life.started = started;
          life.sceneEnter = !started;
          if (const auto cIt = contactIndex.find(eid);
              cIt != contactIndex.end()) {
            life.contacts = cIt->second;
          }
          auto result = invokeTyped(eid, b, input, scriptWorld, life);
          for (auto &c : result.commands) {
            commands.push_back(TaggedCommand{eid, std::move(c)});
          }
          if (commands.size() > 4096) {
            throw Error("resource_limit", "Tick command limit exceeded");
          }
        }
      }

      leavingScene = std::any_of(
          commands.begin(), commands.end(),
          [](const TaggedCommand &tc) { return isTransitionCommand(tc.command); });
      if (leavingScene) {
        for (const auto &e : entities_) {
          const auto &eid = entityIdOf(e);
          destroyedThisTick.insert(eid);
          for (const auto &b : entityBehaviorsOf(e)) {
            checkCancellation();
            scriptBudget.checkBudget();
            ScriptLifecycle life;
            life.destroy = true;
            auto result = invokeTyped(eid, b, input, scriptWorld, life);
            for (auto &c : result.commands) {
              commands.push_back(TaggedCommand{eid, std::move(c)});
            }
            if (commands.size() > 4096) {
              throw Error("resource_limit", "Tick command limit exceeded");
            }
          }
        }
      }
      scriptBudget.checkBudget();
    }
    measure("scriptsMs");

    struct PendingSpawn {
      std::variant<schema::NativeGameEntity, schema::NativeGame2dEntity> entity;
    };
    std::vector<PendingSpawn> pendingSpawns;
    std::vector<std::string> pendingDespawnRoots;
    std::vector<SpatialQuery> newQueries;
    std::vector<schema::NativeGameEvent> nextEvents;
    std::vector<schema::NativePresentationEvent> stagedPresentation;
    std::vector<PhysicsCommand> stagedPhysicsCommands;
    std::vector<std::pair<std::size_t, std::function<void(RuntimeEntity &)>>>
        stagedEntityMutations;
    std::vector<std::tuple<std::string, std::string, schema::OpaqueJson>>
        stagedUiEdits;
    std::vector<schema::NativePresentationEvent> stagedMusic = music_;
    bool musicModified = false;
    double stagedScoreDelta = 0.0;
    std::string transition;

    // Index entity positions once for O(1) command validation without mutating entities_.
    std::unordered_map<std::string_view, std::size_t> entityIdx;
    if (!commands.empty()) {
      entityIdx.reserve(entities_.size());
      for (std::size_t i = 0; i < entities_.size(); ++i) {
        entityIdx.emplace(entityIdOf(entities_[i]), i);
      }
    }

    auto processMainCommand = [&](const TaggedCommand &tc) {
      const std::string &srcId = tc.sourceEntityId;
      std::visit(
          [&](const auto &dimCmd) {
            std::visit(
                [&](const auto &cmd) {
                  using T = std::decay_t<decltype(cmd)>;
                  if constexpr (std::is_same_v<T, schema::NativeSaveCommand>) {
                    if (stagedHostRequests.size() >= 4) {
                      throw Error("resource_limit",
                                  "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope),
                                     std::string_view{cmd.slot});
                    validateSaveMapData(cmd.data);
                    schema::NativeSaveRequestSave req;
                    req.kind = "save";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.data = cmd.data;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence =
                        static_cast<std::int64_t>(stagedHostRequests.size());
                    req.omittedFields_.reset();
                    stagedHostRequests.emplace_back(std::move(req));
                  } else if constexpr (std::is_same_v<
                                           T, schema::NativeLoadCommand>) {
                    if (stagedHostRequests.size() >= 4) {
                      throw Error("resource_limit",
                                  "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope),
                                     std::string_view{cmd.slot});
                    schema::NativeSaveRequestLoad req;
                    req.kind = "load";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence =
                        static_cast<std::int64_t>(stagedHostRequests.size());
                    req.omittedFields_.reset();
                    stagedHostRequests.emplace_back(std::move(req));
                  } else if constexpr (std::is_same_v<
                                           T,
                                           schema::NativeGameScriptCommandUi>) {
                    const auto *doc3d =
                        std::get_if<schema::NativeGame3dDocument>(
                            &typedDocument_);
                    const auto widgetKind =
                        doc3d ? findUiWidgetKind(*doc3d, cmd.id) : std::nullopt;
                    if (!widgetKind.has_value()) {
                      throw Error("command_error", "Unknown UI widget",
                                  "ui/" + cmd.id);
                    }
                    if (cmd.text.has_value()) {
                      if (*widgetKind != "text") {
                        throw Error("command_error",
                                    "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      stagedUiEdits.emplace_back(
                          cmd.id, "text",
                          schema::OpaqueJson{Json(*cmd.text).dump()});
                    }
                    if (cmd.value.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error",
                                    "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      stagedUiEdits.emplace_back(
                          cmd.id, "value",
                          schema::OpaqueJson{Json(*cmd.value).dump()});
                    }
                    if (cmd.max.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error",
                                    "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      stagedUiEdits.emplace_back(
                          cmd.id, "max",
                          schema::OpaqueJson{Json(*cmd.max).dump()});
                    }
                    if (cmd.visible.has_value()) {
                      stagedUiEdits.emplace_back(
                          cmd.id, "visible",
                          schema::OpaqueJson{Json(*cmd.visible).dump()});
                    }
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandEmitParticles>) {
                    schema::NativePresentationEventOption0 ev;
                    ev.generation = static_cast<std::int64_t>(generation_);
                    ev.tick = static_cast<std::int64_t>(tick_ + 1);
                    ev.id = std::to_string(tick_ + 1) + ":" +
                            std::to_string(stagedPresentation.size());
                    ev.entityId = cmd.entityId.value_or(srcId);
                    ev.presentationType = "emitter";
                    ev.kind = "particles";
                    ev.emitter = cmd.emitter;
                    ev.count = cmd.count;
                    ev.omittedFields_.reset();
                    stagedPresentation.emplace_back(std::move(ev));
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandMove>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const auto found = entityIdx.find(targetId);
                    if (found == entityIdx.end() ||
                        !std::get<RuntimeEntity3D>(entities_[found->second])
                             .authored.character.has_value()) {
                      throw Error("command_error",
                                  "Movement target is not a character");
                    }
                    MovementIntent mi;
                    mi.move = cmd.direction;
                    mi.jump = cmd.jump.value_or(false);
                    intents[targetId] = std::move(mi);
                  } else if constexpr (
                      std::is_same_v<T,
                                     schema::NativeGame2dScriptCommandMove>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const auto found = entityIdx.find(targetId);
                    if (found == entityIdx.end() ||
                        !std::get<RuntimeEntity2D>(entities_[found->second])
                             .authored.body2d.has_value()) {
                      throw Error("command_error",
                                  "Movement target is not a character");
                    }
                    MovementIntent mi;
                    mi.move = cmd.direction;
                    mi.jump = false;
                    intents[targetId] = std::move(mi);
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandSetPosition> ||
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandSetVelocity> ||
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandApplyImpulse> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSetPosition> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSetVelocity>) {
                    auto copy = cmd;
                    if (!copy.entityId.has_value()) { copy.entityId = srcId; }
                    stagedPhysicsCommands.emplace_back(std::move(copy));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandSetVisual>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const auto found = entityIdx.find(targetId);
                    if (found == entityIdx.end()) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    const std::size_t idx = found->second;
                    const auto &e3d = std::get<RuntimeEntity3D>(entities_[idx]);
                    if (e3d.authored.body.has_value() ||
                        e3d.authored.collider.has_value() ||
                        e3d.authored.character.has_value()) {
                      throw Error(
                          "command_error",
                          "3D visual rotation requires a nonphysical entity");
                    }
                    const auto rotation = cmd.rotation;
                    double norm = 0;
                    for (const auto value : rotation) {
                      norm += value * value;
                    }
                    if (std::abs(norm - 1.0) > 0.0001) {
                      throw Error(
                          "command_error",
                          "Visual rotation quaternion must be normalized");
                    }
                    stagedEntityMutations.emplace_back(
                        idx, [rotation](RuntimeEntity &e) {
                          auto &e3 = std::get<RuntimeEntity3D>(e);
                          schema::NativeGame3dVisualOverride ov;
                          ov.rotation = rotation;
                          ov.omittedFields_.reset();
                          e3.visualOverride = ov;
                        });
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandPlayAnimation>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const auto found = entityIdx.find(targetId);
                    if (found == entityIdx.end()) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    const std::size_t idx = found->second;
                    const auto &e2d = std::get<RuntimeEntity2D>(entities_[idx]);
                    if (!e2d.authored.sprite.has_value()) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    if (!e2d.authored.animator.has_value() ||
                        !e2d.authored.animator->clips.has_value() ||
                        !e2d.authored.animator->clips->contains(cmd.clip)) {
                      throw Error("command_error", "Unknown animation clip");
                    }
                    const std::string clip = cmd.clip;
                    const std::uint64_t nextTick = tick_ + 1;
                    stagedEntityMutations.emplace_back(
                        idx, [clip, nextTick](RuntimeEntity &e) {
                          auto &e2 = std::get<RuntimeEntity2D>(e);
                          e2.animation = clip;
                          e2.animationTick = nextTick;
                        });
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSetVisual>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const auto found = entityIdx.find(targetId);
                    if (found == entityIdx.end()) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    const std::size_t idx = found->second;
                    const auto &e2d = std::get<RuntimeEntity2D>(entities_[idx]);
                    if (!e2d.authored.sprite.has_value()) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    const auto patch = cmd.visual;
                    stagedEntityMutations.emplace_back(
                        idx, [patch](RuntimeEntity &e) {
                          auto &e2 = std::get<RuntimeEntity2D>(e);
                          if (!e2.visualOverride.has_value()) {
                            e2.visualOverride =
                                schema::NativeGame2dVisualOverride{};
                          }
                          mergeVisualOverride2D(*e2.visualOverride, patch);
                        });
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandSpawn> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSpawn>) {
                    pendingSpawns.push_back(PendingSpawn{cmd.entity});
                  } else if constexpr (
                      std::is_same_v<T,
                                     schema::NativeGameScriptCommandDespawn>) {
                    pendingDespawnRoots.push_back(cmd.entityId.value_or(srcId));
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandScore>) {
                    stagedScoreDelta += cmd.amount;
                  } else if constexpr (
                      std::is_same_v<T,
                                     schema::NativeGameScriptCommandHealth>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    const auto found = entityIdx.find(targetId);
                    if (found == entityIdx.end()) {
                      throw Error("command_error", "Unknown health entity");
                    }
                    const double delta = cmd.amount;
                    stagedEntityMutations.emplace_back(
                        found->second, [delta](RuntimeEntity &e) {
                          applyHealthDelta(e, delta);
                        });
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandEmit>) {
                    schema::NativeGameEventOption1 ev;
                    ev.kind = "emit";
                    ev.name = cmd.name;
                    ev.data = cmd.data;
                    ev.entityId = cmd.entityId;
                    ev.omittedFields_.reset();
                    nextEvents.emplace_back(std::move(ev));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandTransition>) {
                    transition = cmd.sceneId;
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandQuery>) {
                    SpatialQuery q;
                    q.queryId = cmd.queryId;
                    q.ownerId = srcId;
                    q.kind = "raycast";
                    q.origin = cmd.origin;
                    q.direction = cmd.direction;
                    q.maxDistance = cmd.maxDistance;
                    newQueries.push_back(std::move(q));
                  } else if constexpr (
                      std::is_same_v<T,
                                     schema::NativeGame2dScriptCommandQuery>) {
                    SpatialQuery q;
                    q.queryId = cmd.queryId;
                    q.ownerId = srcId;
                    q.kind = "raycast";
                    q.origin = cmd.origin;
                    q.direction = cmd.direction;
                    q.maxDistance = cmd.maxDistance;
                    newQueries.push_back(std::move(q));
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandAudio> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandAudio>) {
                    schema::NativePresentationEventOption1 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = cmd.id.value_or(
                        std::to_string(tick_ + 1) + ":" +
                        std::to_string(stagedPresentation.size()));
                    p.entityId = cmd.entityId.value_or(srcId);
                    p.presentationType = "audio";
                    p.kind = "play";
                    p.assetId = cmd.assetId;
                    p.volume = cmd.volume;
                    p.loop = cmd.loop;
                    p.bus = cmd.bus.empty() ? std::string("sfx") : cmd.bus;
                    p.music = cmd.music;
                    if (cmd.position.has_value()) {
                      p.position = *cmd.position;
                    }
                    p.omittedFields_.reset();
                    if (cmd.music) {
                      p.startTick = static_cast<std::int64_t>(tick_ + 1);
                      eraseMusicById(stagedMusic, p.id);
                      if (stagedMusic.size() >= 128) {
                        throw Error("resource_limit",
                                    "Continuing music limit exceeded");
                      }
                      stagedMusic.emplace_back(p);
                      musicModified = true;
                    }
                    stagedPresentation.emplace_back(std::move(p));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandStopAudio>) {
                    schema::NativePresentationEventOption2 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = std::to_string(tick_ + 1) + ":" +
                           std::to_string(stagedPresentation.size());
                    p.entityId = srcId;
                    p.presentationType = "audio";
                    p.kind = "stop";
                    p.voiceId = cmd.voiceId;
                    p.omittedFields_.reset();
                    eraseMusicById(stagedMusic, cmd.voiceId);
                    musicModified = true;
                    stagedPresentation.emplace_back(std::move(p));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandParticles> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandParticles>) {
                    schema::NativePresentationEventOption3 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = std::to_string(tick_ + 1) + ":" +
                           std::to_string(stagedPresentation.size());
                    p.entityId = cmd.entityId.value_or(srcId);
                    p.presentationType = "particles";
                    p.kind = "emit";
                    p.count = cmd.count;
                    if (cmd.position.has_value()) {
                      p.position = *cmd.position;
                    }
                    p.omittedFields_.reset();
                    stagedPresentation.emplace_back(std::move(p));
                  } else {
                    throw Error("command_error", "Unsupported command");
                  }
                },
                dimCmd);
          },
          tc.command);
    };

    for (const auto &tc : commands) {
      processMainCommand(tc);
    }

    // Validate transition target and pre-expand spawns BEFORE mutating entities_ or physics_.
    if (!transition.empty()) {
      if (!sceneExistsInDocument(typedDocument_, transition)) {
        throw Error("command_error", "Unknown target scene");
      }
    }

    std::vector<RuntimeEntity> preExpandedSpawns;
    std::unordered_set<std::string> pendingSpawnIds;
    auto expandSpawn = [&](const auto &spawnEntity) {
      const auto &eid = spawnEntity.id;
      if (usedIds_.contains(eid) || pendingSpawnIds.contains(eid) ||
          std::any_of(entities_.begin(), entities_.end(),
                      [&](const RuntimeEntity &v) {
                        return entityIdOf(v) == eid;
                      })) {
        throw Error("command_error", "Spawn id already exists");
      }
      auto created =
          validateAndExpandSpawnEntityTyped(typedDocument_, entities_, spawnEntity);
      for (auto &item : created) {
        const auto &cid = entityIdOf(item);
        if (usedIds_.contains(cid) || !pendingSpawnIds.insert(cid).second) {
          throw Error("command_error",
                      "Spawn id was already used in this session");
        }
        setEntitySpawnTick(item, tick_ + 1);
        preExpandedSpawns.push_back(std::move(item));
      }
    };
    for (const auto &ps : pendingSpawns) {
      std::visit(expandSpawn, ps.entity);
    }

    checkCancellation();

    // Determine if any post-physics structural flush step can throw (e.g., Phase 1 onDestroy
    // scripts, cascading despawns, active camera despawn, or parented spawn against a despawn).
    bool mightThrowPostPhysics = false;
    {
      std::vector<std::string> candidateDespawnRoots = pendingDespawnRoots;
      for (const auto &e : entities_) {
        const auto &gp = entityGameplayOf(e);
        if (!gp.has_value()) { continue; }
        bool mayDespawn = gp->collectible;
        if (!mayDespawn && gp->lifetimeTicks.has_value()) {
          if (entityRuntimeAgeOf(e) + 1 >=
              static_cast<std::uint64_t>(*gp->lifetimeTicks)) {
            mayDespawn = true;
          }
        }
        if (mayDespawn) {
          candidateDespawnRoots.push_back(entityIdOf(e));
        }
      }
      if (!candidateDespawnRoots.empty()) {
        for (const auto &spawned : preExpandedSpawns) {
          if (entityParentIdOf(spawned).has_value()) {
            mightThrowPostPhysics = true;
            break;
          }
        }
        if (!mightThrowPostPhysics) {
          std::string activeCamId;
          if (!is2D_) {
            if (firstPersonCamera_.has_value()) {
              activeCamId = firstPersonCamera_->targetId;
            } else {
              const auto &doc3d =
                  std::get<schema::NativeGame3dDocument>(typedDocument_);
              for (const auto &scene : doc3d.scenes) {
                if (scene.id == sceneId_) {
                  activeCamId = scene.activeCameraId.value_or(std::string{});
                  break;
                }
              }
            }
          }
          for (const std::size_t idx :
               collectCascadeDestroyOrder(entities_, candidateDespawnRoots)) {
            const auto &e = entities_[idx];
            if (!entityBehaviorsOf(e).empty()) {
              mightThrowPostPhysics = true;
              break;
            }
            if (!activeCamId.empty() && entityIdOf(e) == activeCamId) {
              mightThrowPostPhysics = true;
              break;
            }
          }
        }
      }
    }

    // Only capture a full physics checkpoint lazily when post-validation mutations can still throw
    // (scene transition cancellation, imperative physics commands, or Phase 1 onDestroy flush).
    if (!transition.empty() || !stagedPhysicsCommands.empty() ||
        mightThrowPostPhysics) {
      rb.fullCheckpoint = captureInternalCheckpoint();
      rb.fullCheckpoint.snapshot.rngState = rb.rng;
      rb.fullCheckpoint.snapshot.cameraYawPitch = rb.cameraYawPitch;
      if (rb.savedScriptState) {
        rb.fullCheckpoint.snapshot.states = rb.states;
        rb.fullCheckpoint.snapshot.timers = rb.timers;
        rb.fullCheckpoint.snapshot.started = rb.started;
        rb.fullCheckpoint.snapshot.removed = rb.removed;
      }
      rb.hasFullCheckpoint = true;
    }

    // Commit staged non-physics mutations.
    hostRequests_ = std::move(stagedHostRequests);
    presentation_ = std::move(stagedPresentation);
    if (musicModified) { music_ = std::move(stagedMusic); }
    score_ += stagedScoreDelta;
    for (auto &[widgetId, field, value] : stagedUiEdits) {
      uiOverrides_[widgetId][field] = std::move(value);
    }
    for (const auto &[idx, apply] : stagedEntityMutations) {
      apply(entities_[idx]);
    }
    for (const auto &pc : stagedPhysicsCommands) {
      physics_->commandTyped(pc);
    }
    measure("commandsMs");

    physics_->stepTyped(intents);
    measure("physicsMs");

    const auto spatial = physics_->entitiesTyped();
    std::unordered_map<std::string_view, const SpatialEntityState *> spatialIndex;
    spatialIndex.reserve(spatial.size());
    for (const auto &s : spatial) {
      spatialIndex.emplace(s.id, &s);
    }
    for (auto &e : entities_) {
      const auto found = spatialIndex.find(entityIdOf(e));
      if (found == spatialIndex.end()) { continue; }
      const auto &s = *found->second;
      if (auto *e3d = std::get_if<RuntimeEntity3D>(&e)) {
        if (const auto *t3 =
                std::get_if<schema::NativeGameTransform>(&s.transform)) {
          e3d->authored.transform = *t3;
          e3d->authored.omittedFields_.reset(
              schema::NativeGameEntity::kOmitted_transform);
        }
        if (s.velocity.has_value()) {
          if (const auto *v3 = std::get_if<Vec3>(&*s.velocity)) {
            e3d->velocity = *v3;
          }
        }
        if (s.grounded.has_value()) {
          e3d->grounded = *s.grounded;
        }
      } else if (auto *e2d = std::get_if<RuntimeEntity2D>(&e)) {
        if (const auto *t2 =
                std::get_if<schema::NativeGame2dTransform>(&s.transform)) {
          e2d->authored.transform = *t2;
          e2d->authored.omittedFields_.reset(
              schema::NativeGame2dEntity::kOmitted_transform);
        }
        if (s.velocity.has_value()) {
          if (const auto *v2 =
                  std::get_if<schema::NativeGame2dVector>(&*s.velocity)) {
            e2d->velocity = *v2;
          }
        }
        if (s.touching.has_value()) {
          e2d->touching = *s.touching;
        }
      }
    }
    measure("spatialSyncMs");

    auto touching = physics_->contactsTyped();
    std::set<ContactKey> previousContacts, currentContacts;
    std::set<std::string_view> touchingEntities;
    for (const auto &contact : contacts_) {
      previousContacts.insert(contactKeyOf(contact));
    }
    for (const auto &contact : touching) {
      const auto ck = contactKeyOf(contact);
      currentContacts.insert(ck);
      touchingEntities.insert(contact.a);
      touchingEntities.insert(contact.b);
      schema::NativeGameEventOption0 ev;
      ev.a = contact.a;
      ev.b = contact.b;
      ev.sensor = contact.sensor;
      ev.phase = previousContacts.contains(ck)
                     ? schema::NativeGameEventOption0Phase::Stay
                     : schema::NativeGameEventOption0Phase::Enter;
      ev.normalX = contact.normalX;
      ev.normalY = contact.normalY;
      ev.omittedFields_.reset();
      nextEvents.emplace_back(std::move(ev));
    }
    for (const auto &contact : contacts_) {
      if (!currentContacts.contains(contactKeyOf(contact))) {
        schema::NativeGameEventOption0 ev;
        ev.a = contact.a;
        ev.b = contact.b;
        ev.sensor = contact.sensor;
        ev.phase = schema::NativeGameEventOption0Phase::Exit;
        ev.normalX = contact.normalX;
        ev.normalY = contact.normalY;
        ev.omittedFields_.reset();
        nextEvents.emplace_back(std::move(ev));
      }
    }
    contacts_ = std::move(touching);

    queries_.clear();
    for (const auto &q : newQueries) {
      auto result = physics_->queryTyped(q);
      result.ownerId = q.ownerId;
      queries_.push_back(std::move(result));
    }

    for (auto &e : entities_) {
      const auto &gp = entityGameplayOf(e);
      if (!gp.has_value()) { continue; }
      if (gp->lifetimeTicks.has_value()) {
        const auto age = entityRuntimeAgeOf(e) + 1;
        setEntityRuntimeAge(e, age);
        if (age >= static_cast<std::uint64_t>(*gp->lifetimeTicks)) {
          pendingDespawnRoots.push_back(entityIdOf(e));
        }
      }
      if (gp->collectible && touchingEntities.contains(entityIdOf(e))) {
        score_ += gp->scoreValue;
        pendingDespawnRoots.push_back(entityIdOf(e));
        schema::NativeGameEventOption2 col;
        col.kind = "collected";
        col.entityId = entityIdOf(e);
        col.omittedFields_.reset();
        nextEvents.emplace_back(std::move(col));
      }
    }

    std::size_t totalCommands = commands.size();
    bool structureChanged = !preExpandedSpawns.empty();

    auto applyFlushCommand = [&](const TaggedCommand &tc,
                                 std::vector<std::string> *nextDespawns) {
      const std::string &srcId = tc.sourceEntityId;
      std::visit(
          [&](const auto &dimCmd) {
            std::visit(
                [&](const auto &cmd) {
                  using T = std::decay_t<decltype(cmd)>;
                  if constexpr (std::is_same_v<
                                    T, schema::NativeGameScriptCommandDespawn>) {
                    if (nextDespawns) {
                      nextDespawns->push_back(cmd.entityId.value_or(srcId));
                    }
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandSpawn> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSpawn>) {
                    expandSpawn(cmd.entity);
                    structureChanged = true;
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandScore>) {
                    score_ += cmd.amount;
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandEmit>) {
                    schema::NativeGameEventOption1 ev;
                    ev.kind = "emit";
                    ev.name = cmd.name;
                    ev.data = cmd.data;
                    ev.entityId = cmd.entityId;
                    ev.omittedFields_.reset();
                    nextEvents.emplace_back(std::move(ev));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandTransition>) {
                    if (!sceneExistsInDocument(typedDocument_, cmd.sceneId)) {
                      throw Error("command_error", "Unknown target scene");
                    }
                    transition = cmd.sceneId;
                  } else if constexpr (std::is_same_v<
                                           T, schema::NativeSaveCommand>) {
                    if (hostRequests_.size() >= 4) {
                      throw Error("resource_limit",
                                  "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope),
                                     std::string_view{cmd.slot});
                    validateSaveMapData(cmd.data);
                    schema::NativeSaveRequestSave req;
                    req.kind = "save";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.data = cmd.data;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence =
                        static_cast<std::int64_t>(hostRequests_.size());
                    req.omittedFields_.reset();
                    hostRequests_.emplace_back(std::move(req));
                  } else if constexpr (std::is_same_v<
                                           T, schema::NativeLoadCommand>) {
                    if (hostRequests_.size() >= 4) {
                      throw Error("resource_limit",
                                  "At most four save requests per tick");
                    }
                    validateSaveSlot(schema::toJsonString(cmd.scope),
                                     std::string_view{cmd.slot});
                    schema::NativeSaveRequestLoad req;
                    req.kind = "load";
                    req.scope = cmd.scope;
                    req.slot = cmd.slot;
                    req.generation = static_cast<std::int64_t>(generation_);
                    req.tick = static_cast<std::int64_t>(tick_ + 1);
                    req.sequence =
                        static_cast<std::int64_t>(hostRequests_.size());
                    req.omittedFields_.reset();
                    hostRequests_.emplace_back(std::move(req));
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandUi>) {
                    const auto *doc3d =
                        std::get_if<schema::NativeGame3dDocument>(
                            &typedDocument_);
                    const auto widgetKind =
                        doc3d ? findUiWidgetKind(*doc3d, cmd.id) : std::nullopt;
                    if (!widgetKind.has_value()) {
                      throw Error("command_error", "Unknown UI widget",
                                  "ui/" + cmd.id);
                    }
                    if (cmd.text.has_value()) {
                      if (*widgetKind != "text") {
                        throw Error("command_error",
                                    "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      uiOverrides_[cmd.id]["text"] =
                          schema::OpaqueJson{Json(*cmd.text).dump()};
                    }
                    if (cmd.value.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error",
                                    "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      uiOverrides_[cmd.id]["value"] =
                          schema::OpaqueJson{Json(*cmd.value).dump()};
                    }
                    if (cmd.max.has_value()) {
                      if (*widgetKind != "bar") {
                        throw Error("command_error",
                                    "UI override does not match widget kind",
                                    "ui/" + cmd.id);
                      }
                      uiOverrides_[cmd.id]["max"] =
                          schema::OpaqueJson{Json(*cmd.max).dump()};
                    }
                    if (cmd.visible.has_value()) {
                      uiOverrides_[cmd.id]["visible"] =
                          schema::OpaqueJson{Json(*cmd.visible).dump()};
                    }
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandEmitParticles>) {
                    schema::NativePresentationEventOption0 ev;
                    ev.generation = static_cast<std::int64_t>(generation_);
                    ev.tick = static_cast<std::int64_t>(tick_ + 1);
                    ev.id = std::to_string(tick_ + 1) + ":" +
                            std::to_string(presentation_.size());
                    ev.entityId = cmd.entityId.value_or(srcId);
                    ev.presentationType = "emitter";
                    ev.kind = "particles";
                    ev.emitter = cmd.emitter;
                    ev.count = cmd.count;
                    ev.omittedFields_.reset();
                    presentation_.emplace_back(std::move(ev));
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandAudio> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandAudio>) {
                    schema::NativePresentationEventOption1 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = cmd.id.value_or(
                        std::to_string(tick_ + 1) + ":" +
                        std::to_string(presentation_.size()));
                    p.entityId = cmd.entityId.value_or(srcId);
                    p.presentationType = "audio";
                    p.kind = "play";
                    p.assetId = cmd.assetId;
                    p.volume = cmd.volume;
                    p.loop = cmd.loop;
                    p.bus = cmd.bus.empty() ? std::string("sfx") : cmd.bus;
                    p.music = cmd.music;
                    if (cmd.position.has_value()) {
                      p.position = *cmd.position;
                    }
                    p.omittedFields_.reset();
                    if (cmd.music) {
                      p.startTick = static_cast<std::int64_t>(tick_ + 1);
                      eraseMusicById(music_, p.id);
                      if (music_.size() >= 128) {
                        throw Error("resource_limit",
                                    "Continuing music limit exceeded");
                      }
                      music_.emplace_back(p);
                    }
                    presentation_.emplace_back(std::move(p));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandStopAudio>) {
                    schema::NativePresentationEventOption2 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = std::to_string(tick_ + 1) + ":" +
                           std::to_string(presentation_.size());
                    p.entityId = srcId;
                    p.presentationType = "audio";
                    p.kind = "stop";
                    p.voiceId = cmd.voiceId;
                    p.omittedFields_.reset();
                    eraseMusicById(music_, cmd.voiceId);
                    presentation_.emplace_back(std::move(p));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandParticles> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandParticles>) {
                    schema::NativePresentationEventOption3 p;
                    p.generation = static_cast<std::int64_t>(generation_);
                    p.tick = static_cast<std::int64_t>(tick_ + 1);
                    p.id = std::to_string(tick_ + 1) + ":" +
                           std::to_string(presentation_.size());
                    p.entityId = cmd.entityId.value_or(srcId);
                    p.presentationType = "particles";
                    p.kind = "emit";
                    p.count = cmd.count;
                    if (cmd.position.has_value()) {
                      p.position = *cmd.position;
                    }
                    p.omittedFields_.reset();
                    presentation_.emplace_back(std::move(p));
                  } else if constexpr (
                      std::is_same_v<T,
                                     schema::NativeGameScriptCommandHealth>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    auto found = std::find_if(
                        entities_.begin(), entities_.end(),
                        [&](const RuntimeEntity &v) {
                          return entityIdOf(v) == targetId;
                        });
                    if (found == entities_.end()) {
                      throw Error("command_error", "Unknown health entity");
                    }
                    applyHealthDelta(*found, cmd.amount);
                  } else if constexpr (
                      std::is_same_v<T, schema::NativeGameScriptCommandQuery> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandQuery>) {
                    SpatialQuery q;
                    q.queryId = cmd.queryId;
                    q.ownerId = srcId;
                    q.kind = "raycast";
                    q.origin = cmd.origin;
                    q.direction = cmd.direction;
                    q.maxDistance = cmd.maxDistance;
                    auto result = physics_->queryTyped(q);
                    result.ownerId = srcId;
                    queries_.push_back(std::move(result));
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandSetPosition> ||
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandSetVelocity> ||
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandApplyImpulse> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSetPosition> ||
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSetVelocity>) {
                    auto copy = cmd;
                    if (!copy.entityId.has_value()) { copy.entityId = srcId; }
                    physics_->commandTyped(PhysicsCommand{std::move(copy)});
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGameScriptCommandSetVisual>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    auto found = std::find_if(
                        entities_.begin(), entities_.end(),
                        [&](const RuntimeEntity &v) {
                          return entityIdOf(v) == targetId;
                        });
                    if (found == entities_.end()) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    auto &e3d = std::get<RuntimeEntity3D>(*found);
                    if (e3d.authored.body.has_value() ||
                        e3d.authored.collider.has_value() ||
                        e3d.authored.character.has_value()) {
                      throw Error(
                          "command_error",
                          "3D visual rotation requires a nonphysical entity");
                    }
                    double norm = 0;
                    for (const auto value : cmd.rotation) {
                      norm += value * value;
                    }
                    if (std::abs(norm - 1.0) > 0.0001) {
                      throw Error(
                          "command_error",
                          "Visual rotation quaternion must be normalized");
                    }
                    schema::NativeGame3dVisualOverride ov;
                    ov.rotation = cmd.rotation;
                    ov.omittedFields_.reset();
                    e3d.visualOverride = ov;
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandPlayAnimation>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    auto found = std::find_if(
                        entities_.begin(), entities_.end(),
                        [&](const RuntimeEntity &v) {
                          return entityIdOf(v) == targetId;
                        });
                    if (found == entities_.end()) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    auto &e2d = std::get<RuntimeEntity2D>(*found);
                    if (!e2d.authored.sprite.has_value()) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    if (!e2d.authored.animator.has_value() ||
                        !e2d.authored.animator->clips.has_value() ||
                        !e2d.authored.animator->clips->contains(cmd.clip)) {
                      throw Error("command_error", "Unknown animation clip");
                    }
                    e2d.animation = cmd.clip;
                    e2d.animationTick = tick_ + 1;
                  } else if constexpr (
                      std::is_same_v<
                          T, schema::NativeGame2dScriptCommandSetVisual>) {
                    const std::string &targetId =
                        cmd.entityId.has_value() ? *cmd.entityId : srcId;
                    auto found = std::find_if(
                        entities_.begin(), entities_.end(),
                        [&](const RuntimeEntity &v) {
                          return entityIdOf(v) == targetId;
                        });
                    if (found == entities_.end()) {
                      throw Error("command_error", "Unknown visual entity");
                    }
                    auto &e2d = std::get<RuntimeEntity2D>(*found);
                    if (!e2d.authored.sprite.has_value()) {
                      throw Error("command_error", "Unknown sprite entity");
                    }
                    if (!e2d.visualOverride.has_value()) {
                      e2d.visualOverride = schema::NativeGame2dVisualOverride{};
                    }
                    mergeVisualOverride2D(*e2d.visualOverride, cmd.visual);
                  } else {
                    throw Error("command_error", "Unsupported command");
                  }
                },
                dimCmd);
          },
          tc.command);
    };

    int flushRound = 0;
    while (!pendingDespawnRoots.empty()) {
      const auto toDestroy =
          collectCascadeDestroyOrder(entities_, pendingDespawnRoots);
      pendingDespawnRoots.clear();
      if (toDestroy.empty()) { break; }
      if (flushRound >= kMaxFlushRounds) {
        throw Error("resource_limit", "Structural flush exceeded 16 rounds");
      }
      ++flushRound;

      // Phase 1: invoke onDestroy while the complete hierarchy is still intact and queryable.
      bool roundHasBehaviors = false;
      for (const std::size_t idx : toDestroy) {
        const auto &e = entities_[idx];
        if (destroyedThisTick.contains(entityIdOf(e))) { continue; }
        if (!entityBehaviorsOf(e).empty()) {
          roundHasBehaviors = true;
          break;
        }
      }
      if (roundHasBehaviors) {
        const ScriptWorld flushWorld(entities_);
        std::vector<TaggedCommand> flushCommands;
        for (const std::size_t idx : toDestroy) {
          const auto &e = entities_[idx];
          const auto &eid = entityIdOf(e);
          if (destroyedThisTick.contains(eid)) { continue; }
          const auto &behaviors = entityBehaviorsOf(e);
          if (behaviors.empty()) { continue; }
          for (const auto &b : behaviors) {
            checkCancellation();
            scriptBudget.checkBudget();
            ScriptLifecycle life;
            life.destroy = true;
            auto result = invokeTyped(eid, b, input, flushWorld, life);
            for (auto &c : result.commands) {
              flushCommands.push_back(TaggedCommand{eid, std::move(c)});
              if (++totalCommands > 4096) {
                throw Error("resource_limit", "Tick command limit exceeded");
              }
            }
          }
        }
        scriptBudget.checkBudget();
        for (const auto &c : flushCommands) {
          applyFlushCommand(c, &pendingDespawnRoots);
        }
      }

      // Phase 2: detach and erase children before parents, releasing behavior state/timers/started.
      std::vector<bool> eraseMask(entities_.size(), false);
      for (const std::size_t idx : toDestroy) {
        const auto &e = entities_[idx];
        const auto &eid = entityIdOf(e);
        destroyedThisTick.insert(eid);
        for (const auto &b : entityBehaviorsOf(e)) {
          const auto k = behaviorKey(eid, b.id);
          states_.erase(k);
          timers_.erase(k);
          started_.erase(k);
        }
        eraseMask[idx] = true;
      }
      std::vector<RuntimeEntity> surviving;
      surviving.reserve(entities_.size() - toDestroy.size());
      for (std::size_t i = 0; i < entities_.size(); ++i) {
        if (!eraseMask[i]) { surviving.push_back(std::move(entities_[i])); }
      }
      entities_ = std::move(surviving);
      structureChanged = true;
    }

    if (structureChanged) {
      for (const auto &spawned : preExpandedSpawns) {
        if (const auto &parentId = entityParentIdOf(spawned);
            parentId.has_value()) {
          if (destroyedThisTick.contains(*parentId)) {
            throw Error("command_error",
                        "Spawned entity parent was despawned");
          }
        }
      }
      for (auto &spawned : preExpandedSpawns) {
        usedIds_.insert(entityIdOf(spawned));
        entities_.push_back(std::move(spawned));
      }
      std::sort(entities_.begin(), entities_.end(),
                [](const RuntimeEntity &a, const RuntimeEntity &b) {
                  return entityIdOf(a) < entityIdOf(b);
                });
      physics_->reconcileTyped(entities_);
    }

    if (!transition.empty() && !leavingScene) {
      std::vector<std::string> survivingIds;
      survivingIds.reserve(entities_.size());
      for (const auto &e : entities_) {
        survivingIds.push_back(entityIdOf(e));
      }
      const auto outgoingOrder =
          collectCascadeDestroyOrder(entities_, survivingIds);
      const ScriptWorld outgoingWorld(entities_);
      std::vector<TaggedCommand> outgoingCommands;
      for (const std::size_t idx : outgoingOrder) {
        const auto &e = entities_[idx];
        const auto &eid = entityIdOf(e);
        if (destroyedThisTick.contains(eid)) { continue; }
        const auto &behaviors = entityBehaviorsOf(e);
        if (behaviors.empty()) { continue; }
        for (const auto &b : behaviors) {
          checkCancellation();
          scriptBudget.checkBudget();
          ScriptLifecycle life;
          life.destroy = true;
          auto result = invokeTyped(eid, b, input, outgoingWorld, life);
          for (auto &c : result.commands) {
            outgoingCommands.push_back(TaggedCommand{eid, std::move(c)});
            if (++totalCommands > 4096) {
              throw Error("resource_limit", "Tick command limit exceeded");
            }
          }
        }
      }
      for (const auto &c : outgoingCommands) {
        applyFlushCommand(c, nullptr);
      }
    }

    if (!transition.empty()) {
      openScene(transition);
      ++generation_;
      schema::NativeGameEventOption3 enterEv;
      enterEv.kind = "sceneEnter";
      enterEv.sceneId = transition;
      enterEv.omittedFields_.reset();
      nextEvents.emplace_back(std::move(enterEv));
      presentation_.clear();
      checkCancellation();
    }

    if (nextEvents.size() > 1) {
      std::stable_sort(nextEvents.begin(), nextEvents.end(),
                       [](const schema::NativeGameEvent &a,
                          const schema::NativeGameEvent &b) {
                         return compareNativeGameEvent(a, b) < 0;
                       });
    }
    if (nextEvents.size() > 4096) {
      throw Error("resource_limit", "Tick event limit exceeded");
    }
    events_ = std::move(nextEvents);
    previousInput_ = input;
    ++tick_;
    for (auto &request : hostRequests_) {
      std::visit(
          [&](auto &req) {
            using T = std::decay_t<decltype(req)>;
            if constexpr (std::is_same_v<T, schema::NativeSaveRequestSave> ||
                          std::is_same_v<T, schema::NativeSaveRequestLoad>) {
              req.generation = static_cast<std::int64_t>(generation_);
            }
          },
          request);
    }
    measure("gameplayMs");

    auto presentation = baseFrameTyped();
    if (particlePresentation_) {
      auto &frame3d = std::get<schema::NativeFrame3D>(presentation);
      particlePresentation_->stepTyped(frame3d, presentation_);
      frame3d.particles = particlePresentation_->frameTyped();
    }
    measure("presentationMs");
    if (recordTimings_) {
      timings_["totalMs"] =
          std::chrono::duration<double, std::milli>(Clock::now() - timingStart)
              .count();
    }
    return presentation;
  } catch (...) {
    const bool fatalWatchdog = scripts_.watchdogTriggered();
    try {
      const CancellationRecoveryScope recovery;
      if (rb.hasFullCheckpoint) {
        restoreInternalCheckpoint(rb.fullCheckpoint);
      } else {
        rng_ = rb.rng;
        cameraYawPitch_ = rb.cameraYawPitch;
        if (rb.savedScriptState) {
          states_ = std::move(rb.states);
          timers_ = std::move(rb.timers);
          started_ = std::move(rb.started);
          removed_ = std::move(rb.removed);
        }
        logs_.clear();
        hostRequests_.clear();
        presentation_.clear();
      }
    } catch (...) {
      faulted_ = true;
      irrecoverable_ = true;
      throw Error("session_faulted", "Tick rollback failed");
    }
    faulted_ = true;
    if (fatalWatchdog) {
      irrecoverable_ = true;
    }
    throw;
  }
}

schema::NativeGameFixedCamera Session::resolveFixedCamera3D() const {
  if (is2D_) {
    schema::NativeGameFixedCamera empty;
    empty.omittedFields_.set();
    return empty;
  }
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
  if (firstPersonCamera_.has_value()) {
    const auto &fp = *firstPersonCamera_;
    std::unordered_map<std::string_view, const RuntimeEntity3D *> byId;
    byId.reserve(entities_.size());
    for (const auto &entity : entities_) {
      const auto &e3d = std::get<RuntimeEntity3D>(entity);
      byId.emplace(e3d.authored.id, &e3d);
    }
    const auto found = byId.find(fp.targetId);
    if (found == byId.end()) {
      throw Error("validation_error", "First-person camera target is unavailable",
                  "/camera/targetId");
    }
    const RuntimeEntity3D *target = found->second;
    Vector3 position = target->authored.transform.position;
    while (target->authored.parentId.has_value()) {
      const auto parentIt = byId.find(*target->authored.parentId);
      if (parentIt == byId.end()) {
        throw Error("validation_error", "First-person camera parent is unavailable",
                    "/camera/targetId");
      }
      target = parentIt->second;
      const auto &transform = target->authored.transform;
      for (std::size_t axis = 0; axis < 3; ++axis) {
        position[axis] *= transform.scale[axis];
      }
      position = rotate(transform.rotation, position);
      for (std::size_t axis = 0; axis < 3; ++axis) {
        position[axis] += transform.position[axis];
      }
    }
    for (std::size_t axis = 0; axis < 3; ++axis) {
      position[axis] += fp.offset[axis];
    }
    const double yaw = cameraYawPitch_.has_value() ? cameraYawPitch_->first : fp.yaw;
    const double pitch =
        cameraYawPitch_.has_value() ? cameraYawPitch_->second : fp.pitch;
    const Vector3 forward{-std::sin(yaw) * std::cos(pitch), std::sin(pitch),
                          -std::cos(yaw) * std::cos(pitch)};
    Vector3 destination = position;
    for (std::size_t axis = 0; axis < 3; ++axis) {
      destination[axis] += forward[axis];
    }
    schema::NativeGameFixedCamera result;
    result.position = position;
    result.target = destination;
    result.fov = fp.fov;
    result.near = fp.near;
    result.far = fp.far;
    result.omittedFields_.reset();
    return result;
  }
  if (doc3d.camera.has_value()) {
    if (const auto *fixed =
            std::get_if<schema::NativeGameFixedCamera>(&*doc3d.camera)) {
      return *fixed;
    }
  }
  schema::NativeGameFixedCamera empty;
  empty.omittedFields_.set();
  return empty;
}

ScriptCameraAim Session::resolveCameraAimTyped() const {
  if (is2D_) { return ScriptCameraAim{}; }
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
  std::string activeCameraId;
  for (const auto &scene : doc3d.scenes) {
    if (scene.id == sceneId_ && scene.activeCameraId.has_value()) {
      activeCameraId = *scene.activeCameraId;
      break;
    }
  }
  if (!activeCameraId.empty()) {
    std::vector<RuntimeEntity3D> entities3d;
    entities3d.reserve(entities_.size());
    for (const auto &e : entities_) {
      entities3d.push_back(std::get<RuntimeEntity3D>(e));
    }
    schema::NativeGameFixedCamera emptyFallback;
    emptyFallback.omittedFields_.set();
    const auto resolved =
        resolveVisualHierarchy3DTyped(entities3d, emptyFallback, activeCameraId)
            .camera;
    Vector3 forward;
    double lengthSquared = 0.0;
    for (std::size_t axis = 0; axis < 3; ++axis) {
      forward[axis] = resolved.target[axis] - resolved.position[axis];
      lengthSquared += forward[axis] * forward[axis];
    }
    if (lengthSquared > 0.0) {
      const double invLen = 1.0 / std::sqrt(lengthSquared);
      for (auto &axis : forward) { axis *= invLen; }
    } else {
      forward = {0.0, 0.0, -1.0};
    }
    ScriptCameraAim aim;
    aim.valid = true;
    aim.position = resolved.position;
    aim.target = resolved.target;
    aim.up = resolved.up.value_or(Vec3{0.0, 1.0, 0.0});
    aim.forward = forward;
    aim.fov = resolved.fov;
    aim.near = resolved.near.value_or(0.05);
    aim.far = resolved.far.value_or(10000.0);
    aim.yaw = std::atan2(-forward[0], -forward[2]);
    aim.pitch = std::asin(std::clamp(forward[1], -1.0, 1.0));
    return aim;
  }

  const auto cam = resolveFixedCamera3D();
  ScriptCameraAim aim;
  aim.valid = true;
  aim.position = cam.position;
  aim.target = cam.target;
  aim.up = cam.up.value_or(Vec3{0.0, 1.0, 0.0});
  aim.fov = cam.fov;
  aim.near = cam.near.value_or(0.05);
  aim.far = cam.far.value_or(10000.0);
  if (firstPersonCamera_.has_value()) {
    const double yaw = cameraYawPitch_.has_value()
                           ? cameraYawPitch_->first
                           : firstPersonCamera_->yaw;
    const double pitch = cameraYawPitch_.has_value()
                             ? cameraYawPitch_->second
                             : firstPersonCamera_->pitch;
    aim.yaw = yaw;
    aim.pitch = pitch;
    aim.forward = {-std::sin(yaw) * std::cos(pitch), std::sin(pitch),
                   -std::cos(yaw) * std::cos(pitch)};
  } else {
    Vector3 forward;
    double lengthSquared = 0.0;
    for (std::size_t axis = 0; axis < 3; ++axis) {
      forward[axis] = cam.target[axis] - cam.position[axis];
      lengthSquared += forward[axis] * forward[axis];
    }
    if (lengthSquared > 0.0) {
      const double invLen = 1.0 / std::sqrt(lengthSquared);
      for (auto &axis : forward) { axis *= invLen; }
    } else {
      forward = {0.0, 0.0, -1.0};
    }
    aim.forward = forward;
    aim.yaw = std::atan2(-forward[0], -forward[2]);
    aim.pitch = std::asin(std::clamp(forward[1], -1.0, 1.0));
  }
  return aim;
}

std::uint64_t Session::generation() const {
  requireRecoverable();
  return generation_;
}

schema::NativeFrame Session::frameTyped() const {
  requireRecoverable();
  auto result = baseFrameTyped();
  if (particlePresentation_) {
    std::get<schema::NativeFrame3D>(result).particles =
        particlePresentation_->frameTyped();
  }
  return result;
}

Json Session::frame() const {
  return schema::toJson(frameTyped());
}

schema::NativeFrame Session::baseFrameTyped() const {
  std::map<std::string, std::int64_t> authoredOrder;
  for (const auto &[k, v] : authoredOrderSeed_) {
    authoredOrder.emplace(k, static_cast<std::int64_t>(v));
  }
  std::size_t nextOrder = (is2D_ ? 128 : 0) + authoredOrder.size();
  for (const auto &entity : entities_) {
    const auto &id = entityIdOf(entity);
    if (!authoredOrder.contains(id)) {
      authoredOrder.emplace(id, static_cast<std::int64_t>(nextOrder++));
    }
  }

  std::vector<schema::NativeFrame2DQueryResultsItem> frameQueries;
  frameQueries.reserve(queries_.size());
  for (const auto &q : queries_) {
    frameQueries.push_back(toFrameQueryResult(q));
  }

  if (is2D_) {
    const auto &doc2d = std::get<schema::NativeGame2dDocument>(typedDocument_);
    double health = 100.0;
    const auto healthTarget = doc2d.healthEntityId.value_or(std::string{});
    for (const auto &e : entities_) {
      const auto &e2d = std::get<RuntimeEntity2D>(e);
      if (!healthTarget.empty() ? e2d.authored.id == healthTarget
                                : e2d.authored.body2d.has_value()) {
        health = e2d.authored.gameplay.has_value()
                     ? e2d.authored.gameplay->health
                     : 100.0;
        break;
      }
    }

    schema::NativeFrame2DLighting lighting =
        doc2d.lighting.has_value()
            ? schema::NativeFrame2DLighting{*doc2d.lighting}
            : schema::NativeFrame2DLighting{
                  schema::NativeFrame2DLightingOption1{}};
    std::vector<schema::NativeGame2dSceneBackgroundsItem> backgrounds =
        doc2d.backgrounds;
    for (const auto &scene : doc2d.scenes) {
      if (scene.id == sceneId_) {
        if (scene.lighting.has_value()) { lighting = *scene.lighting; }
        if (scene.backgrounds.has_value()) { backgrounds = *scene.backgrounds; }
        break;
      }
    }

    std::unordered_map<std::string_view, std::size_t> defIndex;
    defIndex.reserve(entities_.size());
    for (std::size_t i = 0; i < entities_.size(); ++i) {
      defIndex.emplace(std::get<RuntimeEntity2D>(entities_[i]).authored.id, i);
    }

    std::vector<bool> resolved(entities_.size(), false);
    std::vector<schema::NativeGame2dTransform> resolvedTransforms(entities_.size());
    std::vector<std::size_t> chain;
    for (std::size_t i = 0; i < entities_.size(); ++i) {
      if (resolved[i]) { continue; }
      chain.clear();
      std::optional<std::size_t> cur = i;
      while (cur.has_value() && !resolved[*cur]) {
        if (chain.size() >= entities_.size()) {
          throw Error("render", "Invalid 2D parent hierarchy");
        }
        chain.push_back(*cur);
        const auto &parentId =
            std::get<RuntimeEntity2D>(entities_[*cur]).authored.parentId;
        if (parentId.has_value() && !parentId->empty()) {
          const auto pIt = defIndex.find(*parentId);
          if (pIt == defIndex.end()) {
            throw Error("render", "Invalid 2D parent hierarchy");
          }
          cur = pIt->second;
        } else {
          cur.reset();
        }
      }
      while (!chain.empty()) {
        const std::size_t idx = chain.back();
        chain.pop_back();
        const auto &definition = std::get<RuntimeEntity2D>(entities_[idx]);
        schema::NativeGame2dTransform local = definition.authored.transform;
        if (definition.visualOverride.has_value()) {
          const auto &ov = *definition.visualOverride;
          if (ov.rotation.has_value()) { local.rotation = *ov.rotation; }
          if (ov.scaleX.has_value()) { local.scaleX = *ov.scaleX; }
          if (ov.scaleY.has_value()) { local.scaleY = *ov.scaleY; }
        }
        local.omittedFields_.reset();
        if (definition.authored.parentId.has_value() &&
            !definition.authored.parentId->empty()) {
          const auto &p = resolvedTransforms[defIndex.at(*definition.authored.parentId)];
          const double angle = p.rotation;
          const double x = local.x * p.scaleX;
          const double y = local.y * p.scaleY;
          local.x = p.x + std::cos(angle) * x - std::sin(angle) * y;
          local.y = p.y + std::sin(angle) * x + std::cos(angle) * y;
          local.rotation = angle + local.rotation;
          local.scaleX = p.scaleX * local.scaleX;
          local.scaleY = p.scaleY * local.scaleY;
        }
        resolvedTransforms[idx] = std::move(local);
        resolved[idx] = true;
      }
    }
    std::map<std::string, schema::NativeGame2dTransform> worldTransforms;
    for (std::size_t i = 0; i < entities_.size(); ++i) {
      worldTransforms.emplace_hint(
          worldTransforms.end(),
          std::get<RuntimeEntity2D>(entities_[i]).authored.id,
          std::move(resolvedTransforms[i]));
    }

    schema::NativeFrame2DCamera camera;
    if (doc2d.camera2d.has_value()) {
      camera.zoom = doc2d.camera2d->zoom;
      camera.width = doc2d.camera2d->width;
      camera.height = doc2d.camera2d->height;
    } else {
      camera.zoom = 1.0;
      camera.width = 16.0;
      camera.height = 9.0;
    }
    camera.x = 0.0;
    camera.y = 0.0;
    camera.omittedFields_.reset();

    bool selectedCamera = false;
    std::vector<schema::NativeFrameEntity2D> shownEntities;
    shownEntities.reserve(entities_.size());
    for (const auto &entity : entities_) {
      const auto &e2d = std::get<RuntimeEntity2D>(entity);
      const auto &a = e2d.authored;
      schema::NativeFrameEntity2D fe;
      fe.id = a.id;
      fe.name = a.name;
      fe.parentId = a.parentId;
      fe.prefabId = a.prefabId;
      fe.prefabOverrides = a.prefabOverrides;
      fe.transform = a.transform;
      fe.body2d = a.body2d;
      fe.collider2d = a.collider2d;
      fe.sprite = a.sprite;
      fe.animator = a.animator;
      fe.tilemap = a.tilemap;
      fe.camera2d = a.camera2d;
      fe.light2d = a.light2d;
      fe.gameplay = a.gameplay;
      fe.props = a.props;
      fe.assetIds = a.assetIds;
      fe.behaviors = a.behaviors;
      fe.omittedFields_ = a.omittedFields_;
      if (e2d.spawnTick != 0) {
        fe.spawnTick = static_cast<std::int64_t>(e2d.spawnTick);
      }
      if (e2d.runtimeAge != 0) {
        fe.runtimeAge = static_cast<std::int64_t>(e2d.runtimeAge);
      }
      fe.velocity = e2d.velocity;
      fe.touching = e2d.touching;
      if (e2d.touching.has_value()) { fe.grounded = e2d.touching->down; }
      fe.animation = e2d.animation;
      if (e2d.animationTick.has_value()) {
        fe.animationTick = static_cast<std::int64_t>(*e2d.animationTick);
      }
      fe.visualOverride = e2d.visualOverride;

      if (fe.animator.has_value() && fe.sprite.has_value()) {
        const std::vector<schema::NativeGame2dEntitySpriteFrame> *framesPtr =
            &fe.animator->frames;
        std::uint64_t ticksPerFrame =
            static_cast<std::uint64_t>(fe.animator->ticksPerFrame);
        bool loop = fe.animator->loop;
        if (e2d.animation.has_value() && fe.animator->clips.has_value()) {
          const auto &clip = fe.animator->clips->at(*e2d.animation);
          framesPtr = &clip.frames;
          ticksPerFrame = static_cast<std::uint64_t>(clip.ticksPerFrame);
          loop = clip.loop;
        }
        if (!framesPtr->empty() && ticksPerFrame > 0) {
          const auto baseTick = e2d.animationTick.value_or(e2d.spawnTick);
          const auto age = tick_ - std::min(tick_, baseTick);
          const auto index = age / ticksPerFrame;
          const auto frameIdx =
              loop ? (index % framesPtr->size())
                   : std::min<std::uint64_t>(index, framesPtr->size() - 1);
          fe.sprite->frame = (*framesPtr)[frameIdx];
        }
      }
      if (fe.sprite.has_value()) {
        if (fe.sprite->faceMotion.has_value() && e2d.velocity.has_value()) {
          const double vx = e2d.velocity->x;
          const bool facesLeft =
              *fe.sprite->faceMotion ==
              schema::NativeGame2dEntitySpriteFaceMotion::Left;
          if (vx != 0.0) {
            fe.sprite->flipX =
                ((vx < 0.0) != facesLeft) || fe.sprite->flipX.value_or(false);
          }
        }
        if (e2d.visualOverride.has_value()) {
          const auto &ov = *e2d.visualOverride;
          if (ov.frame.has_value()) { fe.sprite->frame = *ov.frame; }
          if (ov.tint.has_value()) { fe.sprite->tint = *ov.tint; }
          if (ov.opacity.has_value()) { fe.sprite->opacity = *ov.opacity; }
          if (ov.flipX.has_value()) { fe.sprite->flipX = *ov.flipX; }
        }
      }
      if (!selectedCamera && a.camera2d.has_value()) {
        selectedCamera = true;
        camera.zoom = a.camera2d->zoom;
        camera.width = a.camera2d->width;
        camera.height = a.camera2d->height;
        camera.x = a.transform.x;
        camera.y = a.transform.y;
        const RuntimeEntity2D *cursor = &e2d;
        while (cursor->authored.parentId.has_value()) {
          cursor = &std::get<RuntimeEntity2D>(
              entities_[defIndex.at(*cursor->authored.parentId)]);
          camera.x += cursor->authored.transform.x;
          camera.y += cursor->authored.transform.y;
        }
      }
      shownEntities.push_back(std::move(fe));
    }

    schema::NativeFrame2D frame;
    frame.tick = static_cast<std::int64_t>(tick_);
    frame.generation = static_cast<std::int64_t>(generation_);
    frame.sceneId = sceneId_;
    frame.dimension = "2d";
    frame.entities = std::move(shownEntities);
    frame.events = events_;
    frame.presentationEvents = presentation_;
    frame.hostRequests = hostRequests_;
    frame.queryResults = std::move(frameQueries);
    frame.music = music_;
    frame.score = score_;
    frame.health = health;
    frame.logs = logs_;
    frame.camera = std::move(camera);
    frame.lighting = std::move(lighting);
    frame.backgrounds = std::move(backgrounds);
    frame.hud = doc2d.hud;
    frame.authoredOrder = std::move(authoredOrder);
    frame.worldTransforms = std::move(worldTransforms);
    frame.omittedFields_.reset();
    return frame;
  }

  // 3D frame construction
  const auto &doc3d = std::get<schema::NativeGame3dDocument>(typedDocument_);
  double health = 100.0;
  for (const auto &e : entities_) {
    const auto &e3d = std::get<RuntimeEntity3D>(e);
    if (e3d.authored.character.has_value()) {
      health = e3d.authored.gameplay.has_value()
                   ? e3d.authored.gameplay->health
                   : 100.0;
      break;
    }
  }

  const schema::NativeGameScene *activeScene = nullptr;
  for (const auto &scene : doc3d.scenes) {
    if (scene.id == sceneId_) {
      activeScene = &scene;
      break;
    }
  }
  const std::string activeCameraId =
      activeScene ? activeScene->activeCameraId.value_or(std::string{})
                  : std::string{};

  schema::NativeGameFixedCamera fallbackCamera;
  if (activeCameraId.empty()) {
    fallbackCamera = resolveFixedCamera3D();
  } else {
    fallbackCamera.omittedFields_.set();
  }

  std::vector<RuntimeEntity3D> entities3d;
  entities3d.reserve(entities_.size());
  for (const auto &e : entities_) {
    entities3d.push_back(std::get<RuntimeEntity3D>(e));
  }
  auto resolved = resolveVisualHierarchy3DTyped(entities3d, fallbackCamera,
                                                activeCameraId);

  std::vector<schema::NativeFrameEntity3D> shownEntities;
  shownEntities.reserve(resolved.entities.size());
  for (const auto &e3d : resolved.entities) {
    const auto &a = e3d.authored;
    schema::NativeFrameEntity3D fe;
    fe.id = a.id;
    fe.name = a.name;
    fe.parentId = a.parentId;
    fe.prefabId = a.prefabId;
    fe.prefabOverrides = a.prefabOverrides;
    fe.body = a.body;
    fe.collider = a.collider;
    fe.character = a.character;
    fe.gameplay = a.gameplay;
    if (a.visual.has_value()) {
      fe.visual = std::visit(
          [&](const auto &vis) -> schema::NativeFrameEntity3DVisual {
            using T = std::decay_t<decltype(vis)>;
            if constexpr (std::is_same_v<T, schema::NativeGameVisualModel>) {
              schema::NativeFrameEntity3DVisualModel m;
              m.kind = vis.kind;
              m.assetId = vis.assetId;
              m.cameraRelative = vis.cameraRelative;
              m.castShadow = vis.castShadow;
              m.receiveShadow = vis.receiveShadow;
              m.omittedFields_ = vis.omittedFields_;
              if (a.animator3d.has_value()) {
                const auto &animator = *a.animator3d;
                const auto &clip = animator.clips.at(animator.initialClip);
                m.animation = static_cast<std::int64_t>(std::stoul(clip.substr(5)));
                m.animationTime =
                    static_cast<double>(tick_ -
                                        std::min(tick_, e3d.spawnTick)) /
                    60.0 * animator.playbackRate;
                m.animationLoop = animator.loop;
              }
              return m;
            } else {
              return vis;
            }
          },
          *a.visual);
    }
    fe.camera3d = a.camera3d;
    fe.animator3d = a.animator3d;
    fe.light3d = a.light3d;
    fe.decal3d = a.decal3d;
    fe.particles = a.particles;
    fe.transform = a.transform;
    fe.props = a.props;
    fe.assetIds = a.assetIds;
    fe.behaviors = a.behaviors;
    fe.grounded = e3d.grounded;
    if (e3d.runtimeAge != 0) {
      fe.runtimeAge = static_cast<std::int64_t>(e3d.runtimeAge);
    }
    if (e3d.spawnTick != 0) {
      fe.spawnTick = static_cast<std::int64_t>(e3d.spawnTick);
    }
    fe.velocity = e3d.velocity;
    fe.visualOverride = e3d.visualOverride;
    fe.omittedFields_ = a.omittedFields_;
    shownEntities.push_back(std::move(fe));
  }

  schema::NativeFrame3D frame;
  frame.tick = static_cast<std::int64_t>(tick_);
  frame.generation = static_cast<std::int64_t>(generation_);
  frame.sceneId = sceneId_;
  frame.dimension = "3d";
  frame.entities = std::move(shownEntities);
  frame.events = events_;
  frame.presentationEvents = presentation_;
  frame.hostRequests = hostRequests_;
  frame.queryResults = std::move(frameQueries);
  frame.music = music_;
  frame.score = score_;
  frame.health = health;
  frame.logs = logs_;
  frame.camera = std::move(resolved.camera);
  frame.lighting = schema::NativeFrame3DLighting{};
  frame.backgrounds = {};
  frame.hud = doc3d.hud;
  if (activeScene && activeScene->environment.has_value()) {
    frame.environment = activeScene->environment;
  }
  if (doc3d.presentation.has_value()) {
    frame.presentation = doc3d.presentation;
  }
  if (doc3d.ui.has_value()) {
    schema::NativeGameUiFrame uiFrame;
    uiFrame.safeArea = doc3d.ui->safeArea.value_or(true);
    uiFrame.focusNavigation = false;
    uiFrame.nodes = doc3d.ui->nodes;
    for (auto &node : uiFrame.nodes) {
      std::visit(
          [&](auto &n) {
            using T = std::decay_t<decltype(n)>;
            if constexpr (std::is_same_v<T,
                                         schema::NativeGameUiTreeNodesItemPanel>) {
              if (const auto ovIt = uiOverrides_.find(n.id);
                  ovIt != uiOverrides_.end()) {
                if (const auto fIt = ovIt->second.find("visible");
                    fIt != ovIt->second.end()) {
                  const Json parsed = schema::toJson(fIt->second);
                  n.visible = parsed.get<bool>();
                }
              }
            } else if constexpr (
                std::is_same_v<T, schema::NativeGameUiTreeNodesItemText>) {
              if (const auto ovIt = uiOverrides_.find(n.id);
                  ovIt != uiOverrides_.end()) {
                for (const auto &[fk, fv] : ovIt->second) {
                  const Json parsed = schema::toJson(fv);
                  if (fk == "text") {
                    n.text = parsed.get<std::string>();
                    n.omittedFields_.reset(2);
                  } else if (fk == "visible") {
                    n.visible = parsed.get<bool>();
                  }
                }
              }
            } else if constexpr (
                std::is_same_v<T, schema::NativeGameUiTreeNodesItemBar>) {
              if (const auto ovIt = uiOverrides_.find(n.id);
                  ovIt != uiOverrides_.end()) {
                for (const auto &[fk, fv] : ovIt->second) {
                  const Json parsed = schema::toJson(fv);
                  if (fk == "value") {
                    n.value = parsed.get<double>();
                  } else if (fk == "max") {
                    n.max = parsed.get<double>();
                  } else if (fk == "visible") {
                    n.visible = parsed.get<bool>();
                  }
                }
              }
            }
          },
          node);
    }
    uiFrame.omittedFields_.reset();
    frame.ui = std::move(uiFrame);
  }
  frame.authoredOrder = std::move(authoredOrder);
  frame.worldTransforms = std::move(resolved.worldTransforms);
  frame.omittedFields_.reset();
  return frame;
}

Json Session::inspect() const {
  requireRecoverable();
  auto result = frame();
  result["faulted"] = faulted_;
  return result;
}

Session::InternalCheckpoint Session::captureInternalCheckpoint() const {
  InternalCheckpoint cp;
  cp.snapshot.tick = tick_;
  cp.snapshot.generation = generation_;
  cp.snapshot.rngState = rng_;
  cp.snapshot.seed = seed_;
  cp.snapshot.sceneId = sceneId_;
  cp.snapshot.entities = entities_;
  cp.snapshot.states = states_;
  cp.snapshot.timers = timers_;
  cp.snapshot.started = started_;
  cp.snapshot.contacts = contacts_;
  cp.snapshot.queries = queries_;
  cp.snapshot.previousInput = previousInput_;
  cp.snapshot.removed = removed_;
  cp.snapshot.score = score_;
  cp.snapshot.usedIds = usedIds_;
  cp.snapshot.physics = physics_->snapshotTyped();
  cp.snapshot.cameraYawPitch = cameraYawPitch_;
  cp.snapshot.uiOverrides = uiOverrides_;
  if (particlePresentation_) {
    cp.snapshot.particlePresentation = particlePresentation_->snapshotTyped();
  }
  cp.events = events_;
  cp.music = music_;
  return cp;
}

SessionSnapshot Session::snapshotTyped() const {
  requireRecoverable();
  SessionSnapshot snap;
  snap.tick = tick_;
  snap.generation = generation_;
  snap.rngState = rng_;
  snap.seed = seed_;
  snap.sceneId = sceneId_;
  snap.entities = entities_;
  snap.states = states_;
  snap.timers = timers_;
  snap.started = started_;
  snap.events.reserve(events_.size());
  for (const auto &ev : events_) {
    snap.events.push_back(schema::OpaqueJson{schema::toJson(ev).dump()});
  }
  snap.contacts = contacts_;
  snap.queries = queries_;
  snap.previousInput = previousInput_;
  snap.removed = removed_;
  snap.music.reserve(music_.size());
  for (const auto &m : music_) {
    snap.music.push_back(musicEventToVoiceState(m));
  }
  snap.score = score_;
  snap.usedIds = usedIds_;
  snap.physics = physics_->snapshotTyped();
  snap.cameraYawPitch = cameraYawPitch_;
  snap.uiOverrides = uiOverrides_;
  if (particlePresentation_) {
    snap.particlePresentation = particlePresentation_->snapshotTyped();
  }
  return snap;
}

Json Session::captureCheckpoint() const {
  Json entities = Json::array();
  for (const auto &e : entities_) {
    entities.push_back(serializeRuntimeEntityForSnapshot(e));
  }
  Json states = Json::object();
  for (const auto &[k, v] : states_) {
    states[k] = schema::toJson(v);
  }
  Json timers = Json::object();
  for (const auto &[k, vec] : timers_) {
    Json arr = Json::array();
    for (const auto &t : vec) {
      arr.push_back(boundary::timerEntryToJson(t));
    }
    timers[k] = std::move(arr);
  }
  Json started = Json::object();
  for (const auto &[k, v] : started_) {
    started[k] = v;
  }
  Json events = Json::array();
  for (const auto &ev : events_) {
    events.push_back(schema::toJson(ev));
  }
  Json contacts = Json::array();
  for (const auto &c : contacts_) {
    contacts.push_back(serializeContactForSnapshot(c));
  }
  Json queries = Json::array();
  for (const auto &q : queries_) {
    queries.push_back(boundary::spatialQueryResultToJson(q));
  }
  Json removed = Json::array();
  for (const auto &e : removed_) {
    removed.push_back(serializeRuntimeEntityForSnapshot(e));
  }
  Json music = Json::array();
  for (const auto &m : music_) {
    music.push_back(schema::toJson(m));
  }
  Json cameraState = Json::object();
  if (cameraYawPitch_.has_value()) {
    cameraState = {{"yaw", cameraYawPitch_->first},
                   {"pitch", cameraYawPitch_->second}};
  }
  Json uiOverrides = Json::object();
  for (const auto &[wid, fields] : uiOverrides_) {
    Json obj = Json::object();
    for (const auto &[fk, fv] : fields) {
      obj[fk] = schema::toJson(fv);
    }
    uiOverrides[wid] = std::move(obj);
  }

  Json result = {{"tick", tick_},
                 {"generation", generation_},
                 {"rngState", rng_},
                 {"sceneId", sceneId_},
                 {"entities", std::move(entities)},
                 {"states", std::move(states)},
                 {"timers", std::move(timers)},
                 {"started", std::move(started)},
                 {"events", std::move(events)},
                 {"contacts", std::move(contacts)},
                 {"queries", std::move(queries)},
                 {"previousInput", boundary::tickInputToJson(previousInput_)},
                 {"removed", std::move(removed)},
                 {"music", std::move(music)},
                 {"score", score_},
                 {"seed", seed_},
                 {"usedIds", usedIds_},
                 {"physics", boundary::physicsSnapshotToJson(physics_->snapshotTyped())},
                 {"cameraState", std::move(cameraState)},
                 {"uiOverrides", std::move(uiOverrides)}};
  if (particlePresentation_) {
    result["particlePresentation"] =
        boundary::particleSnapshot3DToJson(particlePresentation_->snapshotTyped());
  }
  return result;
}

Json Session::snapshot() const {
  requireRecoverable();
  auto result = captureCheckpoint();
  result["build"] = Build;
  result["document"] = document_;
  result["documentDigest"] = documentDigest_;
  result["assetManifestDigest"] = manifestDigest_;
  result["restoreScope"] = "same-session";
  result["authentication"] = authenticate(snapshotKey_, result);
  return result;
}

void Session::restoreInternalCheckpoint(const InternalCheckpoint &cp) {
  const auto &s = cp.snapshot;
  seed_ = s.seed;
  usedIds_ = s.usedIds;
  sceneId_ = s.sceneId;
  if (authoredOrderSceneId_ != sceneId_) {
    cacheAuthoredOrder(sceneId_, resolvePrefabsTyped(typedDocument_, sceneId_));
  }
  entities_ = s.entities;
  createSpatialWorld();
  physics_->restoreTyped(s.physics);
  tick_ = s.tick;
  generation_ = s.generation;
  rng_ = s.rngState;
  states_ = s.states;
  timers_ = s.timers;
  started_ = s.started;
  events_ = cp.events;
  contacts_ = s.contacts;
  queries_ = s.queries;
  previousInput_ = s.previousInput;
  cameraYawPitch_ = s.cameraYawPitch;
  removed_ = s.removed;
  score_ = s.score;
  uiOverrides_ = s.uiOverrides;
  if (particlePresentation_ && s.particlePresentation.has_value()) {
    particlePresentation_->restoreTyped(*s.particlePresentation);
  }
  music_ = cp.music;
  presentation_.clear();
  hostRequests_.clear();
  logs_.clear();
  faulted_ = false;
}

void Session::restoreTypedUnchecked(const SessionSnapshot &s) {
  if (!sceneExistsInDocument(typedDocument_, s.sceneId)) {
    throw Error("snapshot_error", "Unknown snapshot scene");
  }
  for (const auto &e : s.entities) {
    const bool entityIs2D = std::holds_alternative<RuntimeEntity2D>(e);
    if (entityIs2D != is2D_) {
      throw Error("snapshot_error", "Snapshot entity dimension mismatch");
    }
  }
  for (const auto &e : s.removed) {
    const bool entityIs2D = std::holds_alternative<RuntimeEntity2D>(e);
    if (entityIs2D != is2D_) {
      throw Error("snapshot_error", "Snapshot removed entity dimension mismatch");
    }
  }
  seed_ = s.seed;
  usedIds_ = s.usedIds;
  sceneId_ = s.sceneId;
  if (authoredOrderSceneId_ != sceneId_) {
    cacheAuthoredOrder(sceneId_, resolvePrefabsTyped(typedDocument_, sceneId_));
  }
  entities_ = s.entities;
  createSpatialWorld();
  physics_->restoreTyped(s.physics);
  tick_ = s.tick;
  generation_ = s.generation;
  rng_ = s.rngState;
  states_ = s.states;
  timers_ = s.timers;
  started_ = s.started;
  events_.clear();
  events_.reserve(s.events.size());
  for (const auto &raw : s.events) {
    events_.push_back(schema::fromJson_NativeGameEvent(schema::toJson(raw)));
  }
  contacts_ = s.contacts;
  queries_ = s.queries;
  previousInput_ = s.previousInput;
  cameraYawPitch_ = s.cameraYawPitch;
  removed_ = s.removed;
  score_ = s.score;
  uiOverrides_ = s.uiOverrides;
  if (particlePresentation_) {
    if (!s.particlePresentation.has_value()) {
      throw Error("snapshot_error", "Missing 3D particle presentation snapshot");
    }
    particlePresentation_->restoreTyped(*s.particlePresentation);
  }
  music_.clear();
  music_.reserve(s.music.size());
  for (const auto &v : s.music) {
    music_.push_back(voiceStateToMusicEvent(v, s.generation, is2D_));
  }
  presentation_.clear();
  hostRequests_.clear();
  logs_.clear();
  faulted_ = false;
}

void Session::restoreTyped(const SessionSnapshot &saved) {
  requireRecoverable();
  Session candidate(document_, saved.seed);
  candidate.restoreTypedUnchecked(saved);
  checkCancellation();
  const auto nextGeneration = generation_ + 1;
  adopt(candidate);
  generation_ = nextGeneration;
}

void Session::restoreUnchecked(const Json &s) {
  seed_ = s.at("seed").get<std::uint32_t>();
  usedIds_ = s.at("usedIds").get<std::set<std::string>>();
  sceneId_ = s.at("sceneId").get<std::string>();
  if (authoredOrderSceneId_ != sceneId_) {
    cacheAuthoredOrder(sceneId_, resolvePrefabsTyped(typedDocument_, sceneId_));
  }
  const auto &rawEntities = s.at("entities");
  if (!rawEntities.is_array()) {
    throw Error("snapshot_error", "Snapshot entities must be an array");
  }
  entities_.clear();
  entities_.reserve(rawEntities.size());
  for (const auto &item : rawEntities) {
    entities_.push_back(boundary::runtimeEntityFromJson(item, is2D_));
  }
  createSpatialWorld();
  physics_->restoreTyped(boundary::physicsSnapshotFromJson(s.at("physics")));
  tick_ = s.at("tick").get<std::uint64_t>();
  generation_ = s.at("generation").get<std::uint64_t>();
  rng_ = s.at("rngState").get<std::uint32_t>();

  states_.clear();
  for (const auto &[k, v] : s.at("states").items()) {
    states_.emplace(k, schema::fromJson_OpaqueJson(v));
  }
  timers_.clear();
  for (const auto &[k, arr] : s.at("timers").items()) {
    std::vector<TimerEntry> list;
    list.reserve(arr.size());
    for (const auto &t : arr) {
      list.push_back(boundary::timerEntryFromJson(t));
    }
    timers_.emplace(k, std::move(list));
  }
  started_.clear();
  for (const auto &[k, v] : s.at("started").items()) {
    started_.emplace(k, v.get<bool>());
  }
  events_.clear();
  for (const auto &ev : s.at("events")) {
    events_.push_back(schema::fromJson_NativeGameEvent(ev));
  }
  contacts_.clear();
  for (const auto &c : s.at("contacts")) {
    contacts_.push_back(boundary::contactEventFromJson(c));
  }
  queries_.clear();
  for (const auto &q : s.at("queries")) {
    queries_.push_back(boundary::spatialQueryResultFromJson(q, is2D_));
  }
  previousInput_ = boundary::tickInputFromJson(s.at("previousInput"));
  const auto &cs = s.at("cameraState");
  if (cs.is_object() && cs.contains("yaw") && cs.contains("pitch")) {
    cameraYawPitch_ = std::pair<double, double>{cs.at("yaw").get<double>(),
                                                cs.at("pitch").get<double>()};
  } else {
    cameraYawPitch_.reset();
  }
  removed_.clear();
  for (const auto &item : s.at("removed")) {
    removed_.push_back(boundary::runtimeEntityFromJson(item, is2D_));
  }
  score_ = s.at("score").get<double>();
  uiOverrides_.clear();
  for (const auto &[wid, fields] : s.at("uiOverrides").items()) {
    for (const auto &[fk, fv] : fields.items()) {
      uiOverrides_[wid][fk] = schema::fromJson_OpaqueJson(fv);
    }
  }
  if (particlePresentation_) {
    particlePresentation_->restoreTyped(
        boundary::particleSnapshot3DFromJson(s.at("particlePresentation")));
  }
  music_.clear();
  for (const auto &m : s.at("music")) {
    music_.push_back(schema::fromJson_NativePresentationEvent(m));
  }
  presentation_.clear();
  hostRequests_.clear();
  logs_.clear();
  faulted_ = false;
}

void Session::restore(const Json &s) {
  requireRecoverable();
  if (s.dump().size() > 16 * 1024 * 1024) {
    throw Error("snapshot_error", "Snapshot exceeds limit");
  }
  finiteTree(s);
  auto envelope = s;
  const auto tag = envelope.at("authentication");
  envelope.erase("authentication");
  if (tag != authenticate(snapshotKey_, envelope)) {
    throw Error("snapshot_error",
                "Snapshot authentication failed or belongs to another session");
  }
  if (s.at("build") != Build || s.at("document") != document_) {
    throw Error("snapshot_error", "Snapshot build or document mismatch");
  }
  Session candidate(document_);
  candidate.restoreUnchecked(s);
  checkCancellation();
  const auto nextGeneration = generation_ + 1;
  adopt(candidate);
  generation_ = nextGeneration;
}

void Session::reload(Json document) {
  requireRecoverable();
  Session candidate(std::move(document), seed_);
  checkCancellation();
  const auto nextGeneration = generation_ + 1;
  adopt(candidate);
  generation_ = nextGeneration;
}

void Session::reloadTyped(schema::NativeGameDocument document) {
  requireRecoverable();
  Session candidate(std::move(document), seed_);
  checkCancellation();
  const auto nextGeneration = generation_ + 1;
  adopt(candidate);
  generation_ = nextGeneration;
}

void Session::adopt(Session &other) noexcept {
  music_.swap(other.music_);
  std::swap(cameraYawPitch_, other.cameraYawPitch_);
  std::swap(scriptCamera_, other.scriptCamera_);
  documentDigest_.swap(other.documentDigest_);
  manifestDigest_.swap(other.manifestDigest_);
  logs_.swap(other.logs_);
  document_.swap(other.document_);
  typedDocument_.swap(other.typedDocument_);
  std::swap(is2D_, other.is2D_);
  std::swap(firstPersonCamera_, other.firstPersonCamera_);
  entities_.swap(other.entities_);
  states_.swap(other.states_);
  timers_.swap(other.timers_);
  started_.swap(other.started_);
  events_.swap(other.events_);
  presentation_.swap(other.presentation_);
  hostRequests_.swap(other.hostRequests_);
  uiOverrides_.swap(other.uiOverrides_);
  particlePresentation_.swap(other.particlePresentation_);
  contacts_.swap(other.contacts_);
  queries_.swap(other.queries_);
  std::swap(previousInput_, other.previousInput_);
  removed_.swap(other.removed_);
  sceneId_.swap(other.sceneId_);
  physics_.swap(other.physics_);
  sources_.swap(other.sources_);
  authoredOrderSeed_.swap(other.authoredOrderSeed_);
  authoredOrderSceneId_.swap(other.authoredOrderSceneId_);
  usedIds_.swap(other.usedIds_);
  std::swap(seed_, other.seed_);
  std::swap(tick_, other.tick_);
  std::swap(generation_, other.generation_);
  std::swap(rng_, other.rng_);
  std::swap(score_, other.score_);
  std::swap(faulted_, other.faulted_);
}
} // namespace nodetool::game
